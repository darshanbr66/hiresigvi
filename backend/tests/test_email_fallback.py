"""Resend first, Hostinger SMTP only after a *definite* Resend failure, and
nothing after an ambiguous one (app/integrations/email/fallback.py). Both
providers are faked: Resend's HTTP API with `httpx.MockTransport`
(`resend_api`), the SMTP server with the fake `smtplib` connection from
tests/test_email_smtp.py. No real email is sent.
"""

import logging
import re

import httpx
import pytest
from httpx import AsyncClient
from pydantic import SecretStr

from app.core.config import get_settings
from app.integrations import email as email_module
from app.integrations.email import (
    EmailDeliveryUncertainError,
    EmailError,
    FallbackEmailProvider,
)
from app.models.user import User
from app.services import notification_service
from tests.conftest import DUMMY_RESEND_KEY, OFFICIAL_EMAIL_FROM
from tests.public_apply import apply_publicly
from tests.test_email_smtp import fake_smtp  # noqa: F401  (fixture)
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

_DUMMY_PASSWORD = "dummy-smtp-password-not-real"
_SECRET_BODY = "CONFIDENTIAL-BODY-TEXT"


@pytest.fixture
def both_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    """Resend + the Hostinger SMTP fallback, with test-only credentials."""
    settings = get_settings().model_copy(
        update={
            "resend_api_key": SecretStr(DUMMY_RESEND_KEY),
            "email_from": OFFICIAL_EMAIL_FROM,
            "smtp_host": "smtp.hostinger.com",
            "smtp_port": 465,
            "smtp_username": "zpr@zodiacpatent.com",
            "smtp_password": SecretStr(_DUMMY_PASSWORD),
            "smtp_from_email": "zpr@zodiacpatent.com",
            "smtp_from_name": "Zodiac Patent",
            "smtp_use_tls": False,
            "smtp_use_ssl": True,
        }
    )
    monkeypatch.setattr(email_module, "get_settings", lambda: settings)


async def _send(**overrides: object) -> None:
    await notification_service.send_email(
        **{
            "to": ["candidate@example.test"],
            "subject": "Your application",
            "html": f"<p>{_SECRET_BODY}</p>",
            "text": _SECRET_BODY,
            "reply_to": "zpr@zodiacpatent.com",
            **overrides,
        }
    )


def _resend_status(status: int, name: str) -> object:
    def respond(request: httpx.Request) -> httpx.Response:
        key = request.headers["Authorization"].removeprefix("Bearer ")
        return httpx.Response(status, json={"name": name, "message": f"key {key} detail"})

    return respond


async def test_the_fallback_provider_is_selected_when_both_are_configured(
    both_configured,
) -> None:
    assert isinstance(email_module.get_email_provider(), FallbackEmailProvider)


async def test_when_resend_succeeds_smtp_is_never_called(
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    api = resend_api()

    await _send()

    assert len(api.requests) == 1
    assert fake_smtp.instances == []
    payload = api.json()
    assert payload["from"] == "Zodiac Patent <zpr@zodiacpatent.com>"
    assert payload["reply_to"] == "zpr@zodiacpatent.com"


# Resend definitely did not send these: an error *response*, or no
# connection was ever made.
_DEFINITE_FAILURES = [
    pytest.param(_resend_status(500, "application_error"), id="500"),
    pytest.param(_resend_status(503, "service_unavailable"), id="503-unavailable"),
    pytest.param(_resend_status(401, "invalid_api_key"), id="401-rejected-key"),
    pytest.param(_resend_status(429, "rate_limit_exceeded"), id="429-rate-limit"),
    pytest.param(httpx.ConnectError("unreachable"), id="connect-error"),
    pytest.param(httpx.ConnectTimeout("connect timed out"), id="connect-timeout"),
]
# The request may have reached Resend and been accepted: outcome unknown.
_AMBIGUOUS_FAILURES = [
    pytest.param(httpx.ReadTimeout("read timed out"), id="read-timeout"),
    pytest.param(httpx.WriteTimeout("write timed out"), id="write-timeout"),
    pytest.param(httpx.ReadError("connection reset"), id="read-error"),
    pytest.param(httpx.WriteError("broken pipe"), id="write-error"),
    pytest.param(httpx.RemoteProtocolError("server disconnected"), id="disconnected"),
]


def _events(caplog: pytest.LogCaptureFixture, event: str) -> list[logging.LogRecord]:
    return [r for r in caplog.records if getattr(r, "extra_fields", {}).get("event") == event]


@pytest.mark.parametrize("failure", _DEFINITE_FAILURES)
async def test_a_definite_resend_failure_is_delivered_once_by_smtp(
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
    failure: object,
) -> None:
    api = resend_api(failure)

    with caplog.at_level(logging.INFO):
        await _send(cc=["cc@example.test"], bcc=["bcc@example.test"])

    # One attempt each — Resend is never retried, SMTP never repeated.
    assert len(api.requests) == 1
    (connection,) = fake_smtp.instances
    assert (connection.host, connection.port, connection.ssl) == ("smtp.hostinger.com", 465, True)
    assert connection.calls == ["login", "send_message"]
    message = connection.sent
    assert message["From"] == "Zodiac Patent <zpr@zodiacpatent.com>"
    assert message["Reply-To"] == "zpr@zodiacpatent.com"
    assert (message["To"], message["Cc"], message["Bcc"]) == (
        "candidate@example.test",
        "cc@example.test",
        "bcc@example.test",
    )
    assert message["Subject"] == "Your application"

    (fallback,) = _events(caplog, "email_fallback_to_smtp")
    assert fallback.extra_fields["resend_outcome_ambiguous"] is False  # type: ignore[attr-defined]
    assert _events(caplog, "email_sent_via_smtp_fallback")
    for secret in (DUMMY_RESEND_KEY, _DUMMY_PASSWORD, _SECRET_BODY, "candidate@example.test"):
        assert secret not in caplog.text


async def test_when_both_fail_the_send_fails_once_each_without_leaking_secrets(
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
) -> None:
    import smtplib

    api = resend_api(_resend_status(401, "invalid_api_key"))
    fake_smtp.login_error = smtplib.SMTPAuthenticationError(
        535, f"bad password {_DUMMY_PASSWORD} for zpr@zodiacpatent.com".encode()
    )

    with caplog.at_level(logging.INFO), pytest.raises(EmailError) as raised:
        await _send()

    assert len(api.requests) == 1
    assert len(fake_smtp.instances) == 1
    assert str(raised.value) == (
        "The email could not be sent. Resend: The email service rejected the configured API "
        "key. SMTP fallback: The email server rejected the configured SMTP credentials."
    )
    assert any(
        getattr(r, "extra_fields", {}).get("event") == "email_delivery_failed_all_providers"
        for r in caplog.records
    )
    for secret in (DUMMY_RESEND_KEY, _DUMMY_PASSWORD, _SECRET_BODY):
        assert secret not in caplog.text
        assert secret not in str(raised.value)


@pytest.mark.parametrize("failure", _AMBIGUOUS_FAILURES)
async def test_an_ambiguous_resend_failure_is_uncertain_and_never_sent_by_smtp(
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
    failure: object,
) -> None:
    """Resend may already be delivering it: SMTP is not tried (that could
    send a second copy), Resend is not retried, and the outcome is reported
    as uncertain — neither success nor a definite failure."""
    api = resend_api(failure)

    with caplog.at_level(logging.INFO), pytest.raises(EmailDeliveryUncertainError) as raised:
        await _send()

    assert len(api.requests) == 1
    assert fake_smtp.instances == []
    assert "may or may not have been sent" in str(raised.value)
    (uncertain,) = _events(caplog, "email_delivery_uncertain")
    assert uncertain.extra_fields["resend_outcome_ambiguous"] is True  # type: ignore[attr-defined]
    assert not _events(caplog, "email_fallback_to_smtp")
    for secret in (DUMMY_RESEND_KEY, _DUMMY_PASSWORD, _SECRET_BODY, "candidate@example.test"):
        assert secret not in caplog.text
        assert secret not in str(raised.value)


async def test_an_ambiguous_timeout_is_uncertain_with_resend_alone_too(
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    api = resend_api(httpx.ReadTimeout("read timed out"), configure=True)

    with pytest.raises(EmailDeliveryUncertainError):
        await _send()

    assert len(api.requests) == 1
    assert fake_smtp.instances == []


async def test_an_smtp_failure_after_a_definite_resend_failure_is_not_retried(
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    """SMTP timing out may also mean the server accepted it: nothing is
    retried — neither SMTP nor Resend — and the send is reported failed."""
    api = resend_api(httpx.ConnectError("unreachable"))
    fake_smtp.login_error = TimeoutError("timed out")

    with pytest.raises(EmailError) as raised:
        await _send()

    assert not isinstance(raised.value, EmailDeliveryUncertainError)
    assert len(api.requests) == 1
    assert len(fake_smtp.instances) == 1


# --- the workflows, end to end ----------------------------------------------------------


async def test_a_candidate_still_gets_the_verification_code_when_resend_is_down(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    api = resend_api(_resend_status(503, "service_unavailable"))
    ctx = await _bootstrap_org_with_open_job(client, "fallback-otp")

    response = await client.post(
        f"/api/v1/public/organizations/{ctx['slug']}/email-verification/request",
        json={"email": "otp@example.com"},
    )

    assert response.status_code == 202, response.text
    assert len(api.requests) == 1
    (connection,) = fake_smtp.instances
    message = connection.sent
    assert message["To"] == "otp@example.com"
    assert message["Subject"].startswith("Your Acme Corp verification code: ")
    assert message["From"] == "Zodiac Patent <zpr@zodiacpatent.com>"
    assert message["Reply-To"] == "zpr@zodiacpatent.com"
    assert "{{" not in message.get_body(preferencelist=("html",)).get_content()


async def test_an_hr_email_failing_on_both_providers_is_reported_and_audited(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    resend_api(_resend_status(500, "application_error"))
    fake_smtp.login_error = OSError("connection refused")
    ctx = await _bootstrap_org_with_open_job(client, "fallback-both-down")
    application_id = await _public_apply(client, ctx)
    headers = ctx["admin_headers"]
    composed = (await _compose(client, headers, application_id, "REJECTION")).json()

    response = await client.post(
        _email_url(application_id, "send"), json=_draft(composed), headers=headers
    )

    assert response.status_code == 502, response.text
    error = response.json()["error"]
    assert error["code"] == "email_delivery_failed"
    assert "Resend:" in error["message"] and "SMTP fallback:" in error["message"]
    activities = (await client.get("/api/v1/recruiter/activities", headers=headers)).json()
    actions = {a["action"] for a in activities}
    assert "CANDIDATE_EMAIL_FAILED" in actions
    assert "CANDIDATE_EMAIL_SENT" not in actions


# --- uncertain delivery, end to end: never reported as sent or as failed -----------------


def _actions(activities: list[dict]) -> set[str]:
    return {a["action"] for a in activities}


async def test_an_uncertain_verification_code_is_kept_valid_and_reported_unconfirmed(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    api = resend_api(httpx.ReadTimeout("read timed out"))
    ctx = await _bootstrap_org_with_open_job(client, "uncertain-otp")
    url = f"/api/v1/public/organizations/{ctx['slug']}/email-verification"

    response = await client.post(f"{url}/request", json={"email": "otp@example.com"})

    assert response.status_code == 202, response.text
    assert response.json()["delivery_confirmed"] is False
    assert len(api.requests) == 1
    assert fake_smtp.instances == []
    # If it did arrive, the code works: the code sent to Resend verifies.
    code = re.search(r"verification code: (\d{6})", api.json()["subject"])
    assert code is not None
    verified = await client.post(
        f"{url}/verify", json={"email": "otp@example.com", "code": code.group(1)}
    )
    assert verified.status_code == 200, verified.text


async def test_a_confirmed_verification_code_says_so(
    client: AsyncClient, super_admin: User, both_configured, resend_api
) -> None:
    resend_api()
    ctx = await _bootstrap_org_with_open_job(client, "confirmed-otp")

    response = await client.post(
        f"/api/v1/public/organizations/{ctx['slug']}/email-verification/request",
        json={"email": "otp@example.com"},
    )

    assert response.status_code == 202, response.text
    assert response.json()["delivery_confirmed"] is True


@pytest.mark.parametrize(
    ("failure", "status", "activity"),
    [
        (None, "SENT", "CANDIDATE_WELCOME_EMAIL_SENT"),
        (httpx.ReadTimeout("read timed out"), "UNCERTAIN", "CANDIDATE_WELCOME_EMAIL_UNCERTAIN"),
        (_resend_status(500, "application_error"), "FAILED", "CANDIDATE_WELCOME_EMAIL_FAILED"),
    ],
    ids=["sent", "uncertain", "failed"],
)
async def test_the_welcome_email_outcome_is_reported_and_audited_exactly(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
    failure: object,
    status: str,
    activity: str,
) -> None:
    resend_api(failure)
    if status == "FAILED":
        fake_smtp.login_error = OSError("connection refused")
    ctx = await _bootstrap_org_with_open_job(client, f"welcome-{status.lower()}")

    response = await apply_publicly(client, ctx["slug"], ctx["job_id"], email="w@example.com")

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["confirmation_email_status"] == status
    assert body["confirmation_email_sent"] is (status == "SENT")
    expected_smtp = 1 if status == "FAILED" else 0
    assert len(fake_smtp.instances) == expected_smtp
    activities = await client.get("/api/v1/recruiter/activities", headers=ctx["admin_headers"])
    welcome = {a for a in _actions(activities.json()) if a.startswith("CANDIDATE_WELCOME_EMAIL")}
    assert welcome == {activity}


async def test_an_uncertain_hr_email_is_reported_as_uncertain_not_sent_or_failed(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
    caplog: pytest.LogCaptureFixture,
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "uncertain-hr")
    application_id = await _public_apply(client, ctx)
    headers = ctx["admin_headers"]
    composed = (await _compose(client, headers, application_id, "REJECTION")).json()
    api = resend_api(httpx.ReadTimeout("read timed out"))

    with caplog.at_level(logging.INFO):
        response = await client.post(
            _email_url(application_id, "send"), json=_draft(composed), headers=headers
        )

    assert response.status_code == 504, response.text
    error = response.json()["error"]
    assert error["code"] == "email_delivery_uncertain"
    assert "may or may not have been sent" in error["message"]
    assert len(api.requests) == 1
    assert fake_smtp.instances == []
    actions = _actions((await client.get("/api/v1/recruiter/activities", headers=headers)).json())
    assert "CANDIDATE_EMAIL_UNCERTAIN" in actions
    assert not actions & {"CANDIDATE_EMAIL_SENT", "CANDIDATE_EMAIL_FAILED"}
    for secret in (DUMMY_RESEND_KEY, _DUMMY_PASSWORD):
        assert secret not in response.text
        assert secret not in caplog.text


async def test_an_uncertain_assessment_email_keeps_the_link_it_may_have_delivered(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    """The candidate may now hold the fresh link, so it stays valid; but
    `emailed_at` is not set — the email was never confirmed."""
    ctx = await _assigned_assessment(client, "uncertain-assess")
    headers, application_id = ctx["headers"], ctx["application_id"]
    composed = (await _compose(client, headers, application_id, "ASSESSMENT_INVITATION")).json()
    api = resend_api(httpx.ReadTimeout("read timed out"))

    response = await client.post(
        _email_url(application_id, "send"), json=_draft(composed), headers=headers
    )

    assert response.status_code == 504, response.text
    link = api.json()["text"].split("Start the assessment: ")[1].split()[0]
    token = _extract_token(link)
    assert (await client.get(f"/api/v1/public/assessment/{token}")).status_code == 200
    invitation = (
        await client.get(
            f"/api/v1/recruiter/applications/{application_id}/assessment", headers=headers
        )
    ).json()
    assert invitation["emailed_at"] is None
    assert fake_smtp.instances == []


async def test_an_uncertain_general_email_is_reported_as_uncertain(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    ctx = await _org(client, "uncertain-general")
    composed = (await _compose_general(client, ctx["headers"], "GENERAL")).json()
    draft = _general_draft(
        composed, to=["partner@example.com"], cc=["cc@example.com"], bcc=["bcc@example.com"]
    )
    api = resend_api(httpx.ReadTimeout("read timed out"))

    response = await client.post(f"{_GENERAL_URL}/send", json=draft, headers=ctx["headers"])

    assert response.status_code == 504, response.text
    assert response.json()["error"]["code"] == "email_delivery_uncertain"
    assert len(api.requests) == 1
    assert fake_smtp.instances == []
    activities = (await client.get("/api/v1/recruiter/activities", headers=ctx["headers"])).json()
    actions = _actions(activities)
    assert "GENERAL_EMAIL_UNCERTAIN" in actions
    assert not actions & {"GENERAL_EMAIL_SENT", "GENERAL_EMAIL_FAILED"}


async def test_a_general_email_with_cc_and_bcc_is_delivered_by_smtp_when_resend_is_down(
    client: AsyncClient,
    super_admin: User,
    both_configured,
    resend_api,
    fake_smtp,  # noqa: F811
) -> None:
    ctx = await _org(client, "fallback-general")
    composed = (await _compose_general(client, ctx["headers"], "GENERAL")).json()
    draft = _general_draft(
        composed, to=["partner@example.com"], cc=["cc@example.com"], bcc=["bcc@example.com"]
    )
    resend_api(_resend_status(503, "service_unavailable"))

    response = await client.post(f"{_GENERAL_URL}/send", json=draft, headers=ctx["headers"])

    assert response.status_code == 200, response.text
    (connection,) = fake_smtp.instances
    message = connection.sent
    assert (message["To"], message["Cc"], message["Bcc"]) == (
        "partner@example.com",
        "cc@example.com",
        "bcc@example.com",
    )
    assert message["From"] == "Zodiac Patent <zpr@zodiacpatent.com>"
    assert message["Reply-To"] == "zpr@zodiacpatent.com"
