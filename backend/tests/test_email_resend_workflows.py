"""Every email the application sends, end to end through the Resend provider
against a mocked Resend API (tests/conftest.py `resend_api`) — no real email
is ever sent:

* automatic: the verification code and the welcome email (careers apply flow);
* manual: every one of the eight application email templates, and a general
  email with Cc/Bcc (HR clicks Send).

Each must reach Resend from the official sender, with the organization's
recruitment contact — or, without one, the official address — as Reply-To
and contact; never the sending staff member's login address.
"""

import re

import pytest
from httpx import AsyncClient

from app.models.user import User
from tests.conftest import DUMMY_RESEND_KEY
from tests.public_apply import apply_publicly
from tests.test_candidate_intake import _set_contact
from tests.test_email_workflow import (
    _assigned_assessment,
    _compose,
    _draft,
    _email_url,
    _extract_token,
    _public_apply,
)
from tests.test_general_email import _URL as _GENERAL_URL
from tests.test_general_email import _compose as _compose_general
from tests.test_general_email import _draft as _general_draft
from tests.test_general_email import _org
from tests.test_public_applications import _bootstrap_org_with_open_job

OFFICIAL_FROM = "Zodiac Patent <zpr@zodiacpatent.com>"
OFFICIAL_ADDRESS = "zpr@zodiacpatent.com"
_RESEND_URL = "https://api.resend.com/emails"


def _assert_delivered_by_resend(api, payload: dict, *, reply_to: str) -> None:
    assert all(str(r.url) == _RESEND_URL for r in api.requests)
    assert all(r.headers["Authorization"] == f"Bearer {DUMMY_RESEND_KEY}" for r in api.requests)
    assert payload["from"] == OFFICIAL_FROM
    assert payload["reply_to"] == reply_to
    # The contact the footer names is the same address.
    assert f"mailto:{reply_to}" in payload["html"]
    # Every placeholder was filled; nothing of the retired brand.
    for part in (payload["subject"], payload["html"], payload["text"]):
        assert "{{" not in part and "}}" not in part
        assert "sigvitas" not in part.lower()


async def test_the_verification_code_email_goes_through_resend(
    client: AsyncClient, super_admin: User, resend_api
) -> None:
    api = resend_api(configure=True)
    ctx = await _bootstrap_org_with_open_job(client, "resend-otp")

    response = await client.post(
        f"/api/v1/public/organizations/{ctx['slug']}/email-verification/request",
        json={"email": "otp.candidate@example.com"},
    )

    assert response.status_code == 202, response.text
    (payload,) = api.payloads
    assert payload["to"] == ["otp.candidate@example.com"]
    code = re.fullmatch(r"Your Acme Corp verification code: (\d{6})", payload["subject"])
    assert code is not None
    assert f"Code: {code.group(1)}" in payload["text"]
    assert "Valid for: 10 minutes" in payload["text"]
    _assert_delivered_by_resend(api, payload, reply_to=OFFICIAL_ADDRESS)


async def test_the_welcome_email_goes_through_resend_with_the_organizations_contact(
    client: AsyncClient, super_admin: User, resend_api
) -> None:
    api = resend_api(configure=True)
    ctx = await _bootstrap_org_with_open_job(client, "resend-welcome")
    await _set_contact(client, ctx["slug"], "careers@acme.example")

    response = await apply_publicly(
        client, ctx["slug"], ctx["job_id"], email="welcome@example.com", full_name="Wendy Welcome"
    )

    assert response.status_code == 201, response.text
    (payload,) = api.payloads  # the code itself went to the helper's recorder
    assert payload["to"] == ["welcome@example.com"]
    assert "Acme Corp" in payload["subject"]
    assert "Wendy Welcome" in payload["text"]
    _assert_delivered_by_resend(api, payload, reply_to="careers@acme.example")


async def test_an_application_email_goes_through_resend_never_replying_to_the_sender(
    client: AsyncClient, super_admin: User, resend_api
) -> None:
    api = resend_api(configure=True)
    ctx = await _bootstrap_org_with_open_job(client, "resend-manual")
    application_id = await _public_apply(client, ctx, email="manual@example.com")
    headers = ctx["admin_headers"]
    composed = (await _compose(client, headers, application_id, "REJECTION")).json()

    response = await client.post(
        _email_url(application_id, "send"), json=_draft(composed), headers=headers
    )

    assert response.status_code == 200, response.text
    (payload,) = api.payloads
    assert payload["to"] == ["manual@example.com"]
    assert payload["subject"] == composed["subject"]
    assert payload["subject"].startswith("Application Update – ")
    # The org has no contact of its own: replies go to the official address,
    # not the admin who clicked Send.
    assert "admin@resend-manual.dev" not in str(payload)
    _assert_delivered_by_resend(api, payload, reply_to=OFFICIAL_ADDRESS)


async def test_a_general_email_goes_through_resend_with_cc_and_bcc(
    client: AsyncClient, super_admin: User, resend_api
) -> None:
    api = resend_api(configure=True)
    ctx = await _org(client, "resend-general")
    composed = (await _compose_general(client, ctx["headers"], "GENERAL")).json()
    draft = _general_draft(
        composed, to=["partner@example.com"], cc=["cc@example.com"], bcc=["bcc@example.com"]
    )

    response = await client.post(f"{_GENERAL_URL}/send", json=draft, headers=ctx["headers"])

    assert response.status_code == 200, response.text
    (payload,) = api.payloads
    assert (payload["to"], payload["cc"], payload["bcc"]) == (
        ["partner@example.com"],
        ["cc@example.com"],
        ["bcc@example.com"],
    )
    assert payload["subject"] == "A message from Acme Corp"
    _assert_delivered_by_resend(api, payload, reply_to=OFFICIAL_ADDRESS)


# Required details for the templates that need them; the rest compose clean.
_TEMPLATE_INPUTS: dict[str, dict[str, str]] = {
    "INTERVIEW_INVITATION": {
        "interview_date": "2026-09-25",
        "interview_time": "14:30",
        "interview_mode": "Phone call",
    },
    "SCHOLARSHIP_UPDATE": {"scholarship_update": "Your scholarship has been approved."},
    "TRAINING_ENROLLMENT": {"training_start_date": "2026-10-01", "training_duration": "6 months"},
}
_ALL_TEMPLATES = (
    "APPLICATION_RECEIVED",
    "INTERVIEW_INVITATION",
    "ASSESSMENT_INVITATION",
    "NEXT_STEPS",
    "REJECTION",
    "SCHOLARSHIP_UPDATE",
    "TRAINING_ENROLLMENT",
    "GENERAL",
)


@pytest.mark.parametrize("template_key", _ALL_TEMPLATES)
async def test_every_application_template_goes_through_resend_unchanged(
    client: AsyncClient, super_admin: User, resend_api, template_key: str
) -> None:
    """All eight HR application templates: what HR composed is exactly what
    reaches Resend — subject and wording untouched — from the official
    sender, replying to the official address."""
    slug = f"resend-tpl-{template_key.lower().replace('_', '-')}"
    if template_key == "ASSESSMENT_INVITATION":
        ctx = await _assigned_assessment(client, slug)
        headers, application_id = ctx["headers"], ctx["application_id"]
    else:
        ctx = await _bootstrap_org_with_open_job(client, slug)
        headers = ctx["admin_headers"]
        application_id = await _public_apply(client, ctx, email="tpl@example.com")
    api = resend_api(configure=True)
    composed = (
        await _compose(
            client, headers, application_id, template_key, _TEMPLATE_INPUTS.get(template_key)
        )
    ).json()
    assert composed["missing_required"] == [], composed["missing_required"]

    response = await client.post(
        _email_url(application_id, "send"), json=_draft(composed), headers=headers
    )

    assert response.status_code == 200, response.text
    (payload,) = api.payloads
    assert payload["subject"] == composed["subject"]
    # Body wording as composed: every paragraph of the edited text is in the email.
    for paragraph in (p.strip() for p in composed["body"].split("\n\n")):
        if paragraph and "Start the assessment" not in paragraph:
            assert paragraph.splitlines()[0] in payload["text"]
    _assert_delivered_by_resend(api, payload, reply_to=OFFICIAL_ADDRESS)
    if template_key == "ASSESSMENT_INVITATION":
        link = payload["text"].split("Start the assessment: ")[1].split()[0]
        token = _extract_token(link)
        assert (await client.get(f"/api/v1/public/assessment/{token}")).status_code == 200
