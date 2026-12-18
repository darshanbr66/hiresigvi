"""Scholarships — candidate side, no login (docs/scholarships.md): what
the public can see, email verification, every submission rule (window,
terms version, eligibility, verified email, mobile number, PDF resume,
duplicates), the confirmation email, and the private status link."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import hash_opaque_token
from app.db.rls import rls_bypass
from app.integrations.email import EmailError
from app.models.candidate import Candidate, CandidateSource
from app.models.organization import Organization
from app.models.scholarship import ScholarshipApplication
from tests.conftest import RecordingEmailProvider
from tests.org_setup import bootstrap_org
from tests.public_apply import _request_code_at
from tests.scholarship_setup import (
    HR_BASE,
    PUBLIC_BASE,
    applicant_form,
    apply,
    create_scholarship,
    error_code,
    published_scholarship,
    set_status,
    submit,
    verify_for,
)

pytestmark = pytest.mark.usefixtures("super_admin")

STATUS_BASE = "/api/v1/public/scholarship-applications"


@pytest.fixture(autouse=True)
def _temporary_resume_storage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, recording_email: RecordingEmailProvider
) -> None:
    """Uploaded resumes go to a per-test folder, never the real uploads/;
    every email goes to the recorder."""
    monkeypatch.setattr(get_settings(), "resume_storage_dir", str(tmp_path))


def _listing(slug: str) -> str:
    return f"/api/v1/public/organizations/{slug}/scholarships"


async def _application_rows(db: AsyncSession, slug: str) -> list[ScholarshipApplication]:
    """The applications of this test's own organization (by its unique slug).
    Tests run against a real database that may already hold other
    organizations' applications, so a test only ever counts its own."""
    async with rls_bypass(db):
        return list(
            (
                await db.scalars(
                    select(ScholarshipApplication)
                    .join(Organization, Organization.id == ScholarshipApplication.organization_id)
                    .where(Organization.slug == slug)
                )
            ).all()
        )


# --- what the public can see ---


async def test_the_public_page_lists_published_and_closed_scholarships(client: AsyncClient) -> None:
    a = await bootstrap_org(client, "pub-list-a")
    b = await bootstrap_org(client, "pub-list-b", name="Beta Corp")
    h = a["headers"]
    published = await published_scholarship(client, h, title="Open Award")
    draft = await create_scholarship(client, h, title="Draft Award")
    closed = await published_scholarship(client, h, title="Closed Award")
    await set_status(client, h, closed["id"], "CLOSED")
    archived = await published_scholarship(client, h, title="Archived Award")
    await set_status(client, h, archived["id"], "CLOSED")
    await set_status(client, h, archived["id"], "ARCHIVED")
    soon = datetime.now(UTC) + timedelta(days=3)
    await published_scholarship(
        client,
        h,
        title="Upcoming Award",
        opens_at=soon.isoformat(),
        closes_at=(soon + timedelta(days=30)).isoformat(),
    )
    await published_scholarship(client, b["headers"], title="Beta Award")

    # Drafts, archived ones and other organizations' never appear. Open
    # first, then opening soon, then closed — each with its availability.
    listed = (await client.get(_listing(a["slug"]))).json()
    assert [(s["title"], s["availability"]) for s in listed] == [
        ("Open Award", "OPEN"),
        ("Upcoming Award", "OPENING_SOON"),
        ("Closed Award", "CLOSED"),
    ]
    assert [s["accepting_applications"] for s in listed] == [True, False, False]
    assert listed[0]["max_amount"] == "150000.00"
    assert listed[0]["award_frequency"] == "ANNUALLY"
    assert "status" not in listed[0] and "created_by_user_id" not in listed[0]
    assert (await client.get(_listing("no-such-org"))).status_code == 404

    view = (await client.get(f"{PUBLIC_BASE}/{published['id']}")).json()
    assert view["organization_slug"] == a["slug"]
    assert view["terms_version"] == 1
    assert view["accepting_applications"] is True

    # A closed scholarship's page still opens (old links), but says so.
    closed_view = (await client.get(f"{PUBLIC_BASE}/{closed['id']}")).json()
    assert closed_view["accepting_applications"] is False
    assert closed_view["not_accepting_reason"]
    # Drafts and archived ones look exactly like unknown ids.
    for hidden in (draft["id"], archived["id"], "00000000-0000-0000-0000-000000000000"):
        assert (await client.get(f"{PUBLIC_BASE}/{hidden}")).status_code == 404


async def test_not_accepting_before_opening_or_once_closed(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "pub-window")
    soon = datetime.now(UTC) + timedelta(days=2)
    upcoming = await published_scholarship(
        client,
        ctx["headers"],
        opens_at=soon.isoformat(),
        closes_at=(soon + timedelta(days=9)).isoformat(),
    )
    view = (await client.get(f"{PUBLIC_BASE}/{upcoming['id']}")).json()
    assert view["accepting_applications"] is False

    response, code = await _request_code_at(
        client, f"{PUBLIC_BASE}/{upcoming['id']}", "early@window.dev"
    )
    assert response.status_code == 409
    assert error_code(response) == "scholarship_not_accepting"
    assert code is None  # no email was sent

    open_now = await published_scholarship(client, ctx["headers"], title="Open now")
    token = await verify_for(client, open_now["id"], "late@window.dev")
    await set_status(client, ctx["headers"], open_now["id"], "CLOSED")
    late = await submit(client, open_now["id"], applicant_form("late@window.dev", token=token))
    assert late.status_code == 409
    assert error_code(late) == "scholarship_not_accepting"


# --- applying ---


async def test_verified_application_is_recorded_and_confirmed(
    client: AsyncClient, db_session: AsyncSession, recording_email: RecordingEmailProvider
) -> None:
    ctx = await bootstrap_org(client, "pub-apply", name="Zenith Labs")
    s = await published_scholarship(client, ctx["headers"])

    result = await apply(client, s["id"], "Asha.Student@Apply.dev", full_name="Asha Student")
    assert result["scholarship_title"] == "Merit Scholarship"
    assert result["confirmation_email_status"] == "SENT"
    token = result["tracking_token"]

    [row] = await _application_rows(db_session, ctx["slug"])
    assert row.email == "asha.student@apply.dev"
    assert row.status.value == "SUBMITTED"
    assert row.terms_version_accepted == 1
    assert row.terms_text_accepted == "I confirm the information I provide is accurate."
    assert row.phone.startswith("+91")
    # Only a hash of the private link token is stored.
    assert row.tracking_token_hash == hash_opaque_token(token)
    assert token not in row.tracking_token_hash

    async with rls_bypass(db_session):
        candidate = await db_session.get(Candidate, row.candidate_id)
    assert candidate is not None
    assert candidate.source == CandidateSource.PORTAL
    assert candidate.full_name == "Asha Student"

    [email] = recording_email.sent
    assert email.to == ["asha.student@apply.dev"]
    assert email.subject == "Application received – Merit Scholarship"
    assert f"/org/{ctx['slug']}/scholarship/applications/{token}" in email.text
    for decision_word in ("selected", "congratulations", "awarded"):
        assert decision_word not in email.text.lower()


@pytest.mark.parametrize(
    ("overrides", "status", "code"),
    [
        ({"education_level": "PHD"}, 422, "not_eligible"),
        ({"phone": "12345"}, 422, None),
        ({"phone": "+91 00000 00000"}, 422, "invalid_phone"),
        ({"terms_accepted": "false"}, 422, None),
        ({"study_year": "11"}, 422, None),
        ({"full_name": ""}, 422, None),
        ({"verification_token": "not-a-real-token"}, None, None),
    ],
)
async def test_submission_rules(
    client: AsyncClient,
    db_session: AsyncSession,
    overrides: dict,
    status: int | None,
    code: str | None,
) -> None:
    ctx = await bootstrap_org(client, "pub-rules")
    s = await published_scholarship(client, ctx["headers"])
    token = await verify_for(client, s["id"], "rules@rules.dev")
    response = await submit(
        client, s["id"], applicant_form("rules@rules.dev", token=token, **overrides)
    )
    if status is None:
        assert 400 <= response.status_code < 500, response.text
    else:
        assert response.status_code == status, response.text
    if code is not None:
        assert error_code(response) == code
    assert await _application_rows(db_session, ctx["slug"]) == []


@pytest.mark.parametrize("terms_accepted", [None, "", "0", "no", "off", "false"])
async def test_submission_without_explicit_acceptance_is_refused(
    client: AsyncClient, db_session: AsyncSession, terms_accepted: str | None
) -> None:
    """A direct API call can't skip the terms: missing or any "not accepted"
    value is refused by the server, and nothing is stored."""
    ctx = await bootstrap_org(client, "pub-consent")
    s = await published_scholarship(client, ctx["headers"])
    token = await verify_for(client, s["id"], "consent@consent.dev")
    form = applicant_form("consent@consent.dev", token=token)
    if terms_accepted is None:
        del form["terms_accepted"]
    else:
        form["terms_accepted"] = terms_accepted
    response = await submit(client, s["id"], form)
    assert response.status_code == 422, response.text
    assert await _application_rows(db_session, ctx["slug"]) == []

    # The same application with the terms accepted goes through, and the
    # acceptance (version, exact wording, time) is stored with it.
    accepted = await submit(client, s["id"], applicant_form("consent@consent.dev", token=token))
    assert accepted.status_code == 201, accepted.text
    [row] = await _application_rows(db_session, ctx["slug"])
    assert row.terms_version_accepted == s["terms_version"]
    assert row.terms_text_accepted == (s["terms"] or "")
    assert row.terms_accepted_at is not None


async def test_study_year_eligibility(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "pub-years")
    s = await published_scholarship(client, ctx["headers"], eligible_study_years=[3, 4])
    token = await verify_for(client, s["id"], "year@years.dev")
    second_year = await submit(
        client, s["id"], applicant_form("year@years.dev", token=token, study_year="2")
    )
    assert second_year.status_code == 422
    assert error_code(second_year) == "not_eligible"
    third_year = await submit(
        client, s["id"], applicant_form("year@years.dev", token=token, study_year="3")
    )
    assert third_year.status_code == 201, third_year.text


async def test_unverified_email_is_refused(client: AsyncClient, db_session: AsyncSession) -> None:
    ctx = await bootstrap_org(client, "pub-unverified")
    s = await published_scholarship(client, ctx["headers"])
    # A token proven for one address can't be used for another.
    token = await verify_for(client, s["id"], "owner@unverified.dev")
    response = await submit(
        client, s["id"], applicant_form("someone.else@unverified.dev", token=token)
    )
    assert 400 <= response.status_code < 500
    assert await _application_rows(db_session, ctx["slug"]) == []


@pytest.mark.parametrize(
    ("files", "code"),
    [
        (
            {"resume": ("resume.docx", b"PK\x03\x04 not a pdf", "application/octet-stream")},
            "invalid_file_type",
        ),
        # Named .pdf, but the content isn't one: refused by its magic bytes.
        (
            {"resume": ("resume.pdf", b"this is plain text, not a PDF", "application/pdf")},
            "invalid_file_type",
        ),
    ],
)
async def test_resume_must_be_a_real_pdf(
    client: AsyncClient, db_session: AsyncSession, files: dict, code: str
) -> None:
    ctx = await bootstrap_org(client, "pub-resume")
    s = await published_scholarship(client, ctx["headers"])
    token = await verify_for(client, s["id"], "cv@resume.dev")
    response = await submit(client, s["id"], applicant_form("cv@resume.dev", token=token), files)
    assert response.status_code in (400, 422), response.text
    assert error_code(response) == code
    assert await _application_rows(db_session, ctx["slug"]) == []


async def test_resume_is_required_and_size_limited(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    ctx = await bootstrap_org(client, "pub-resume-size")
    s = await published_scholarship(client, ctx["headers"])
    token = await verify_for(client, s["id"], "big@resume.dev")
    form = applicant_form("big@resume.dev", token=token)

    missing = await client.post(f"{PUBLIC_BASE}/{s['id']}/apply", data=form)
    assert missing.status_code == 422

    monkeypatch.setattr(get_settings(), "max_resume_size_mb", 1)
    too_big = await submit(
        client,
        s["id"],
        form,
        {"resume": ("resume.pdf", b"%PDF-1.4" + b"0" * (1024 * 1024), "application/pdf")},
    )
    assert too_big.status_code in (400, 413, 422)
    assert error_code(too_big) == "file_too_large"
    assert list(tmp_path.rglob("*.pdf")) == []  # nothing stored for refused uploads


async def test_terms_changed_after_page_load_must_be_accepted_again(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "pub-terms")
    s = await published_scholarship(client, ctx["headers"])
    token = await verify_for(client, s["id"], "terms@terms.dev")
    await client.patch(
        f"{HR_BASE}/{s['id']}", json={"terms": "New commitment wording."}, headers=ctx["headers"]
    )

    stale = await submit(
        client, s["id"], applicant_form("terms@terms.dev", token=token, terms_version=1)
    )
    assert stale.status_code == 409
    assert error_code(stale) == "terms_outdated"

    view = (await client.get(f"{PUBLIC_BASE}/{s['id']}")).json()
    assert view["terms_version"] == 2 and view["terms"] == "New commitment wording."
    fresh = await submit(
        client, s["id"], applicant_form("terms@terms.dev", token=token, terms_version=2)
    )
    assert fresh.status_code == 201, fresh.text
    detail = (
        await client.get(
            f"{HR_BASE}/{s['id']}/applications/{fresh.json()['id']}", headers=ctx["headers"]
        )
    ).json()
    assert detail["terms_version_accepted"] == 2
    assert detail["terms_text_accepted"] == "New commitment wording."


async def test_one_application_per_person_per_scholarship(
    client: AsyncClient, db_session: AsyncSession, otp_settings
) -> None:
    otp_settings(email_otp_resend_cooldown_seconds=0)
    ctx = await bootstrap_org(client, "pub-dupes")
    first = await published_scholarship(client, ctx["headers"], title="First Award")
    second = await published_scholarship(client, ctx["headers"], title="Second Award")
    await apply(client, first["id"], "same@dupes.dev")

    # Told only after proving they own the address.
    response, code = await _request_code_at(
        client, f"{PUBLIC_BASE}/{first['id']}", "same@dupes.dev"
    )
    assert response.status_code == 202 and code is not None
    again = await client.post(
        f"{PUBLIC_BASE}/{first['id']}/email-verification/verify",
        json={"email": "same@dupes.dev", "code": code},
    )
    assert again.status_code == 409
    assert error_code(again) == "already_applied"

    # A different scholarship of the same organization is fine, on the same Candidate.
    await apply(client, second["id"], "same@dupes.dev")
    rows = await _application_rows(db_session, ctx["slug"])
    assert len(rows) == 2
    assert len({r.candidate_id for r in rows}) == 1
    async with rls_bypass(db_session):
        candidates = await db_session.scalar(
            select(func.count())
            .select_from(Candidate)
            .join(Organization, Organization.id == Candidate.organization_id)
            .where(Organization.slug == ctx["slug"], Candidate.email == "same@dupes.dev")
        )
    assert candidates == 1


async def test_mobile_number_of_another_person_is_refused(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ctx = await bootstrap_org(client, "pub-phone")
    s = await published_scholarship(client, ctx["headers"])
    first = await apply(client, s["id"], "first@phone.dev")
    taken = (await _application_rows(db_session, ctx["slug"]))[0].phone
    assert first

    token = await verify_for(client, s["id"], "second@phone.dev")
    refused = await submit(
        client, s["id"], applicant_form("second@phone.dev", token=token, phone=taken)
    )
    assert refused.status_code == 409
    assert error_code(refused) == "phone_already_registered"
    # The verification is burnt: it can't be replayed to probe more numbers.
    replay = await submit(client, s["id"], applicant_form("second@phone.dev", token=token))
    assert 400 <= replay.status_code < 500 and replay.status_code != 409
    assert len(await _application_rows(db_session, ctx["slug"])) == 1


async def test_a_failed_confirmation_email_never_loses_the_application(
    client: AsyncClient, db_session: AsyncSession, recording_email: RecordingEmailProvider
) -> None:
    ctx = await bootstrap_org(client, "pub-email-down")
    s = await published_scholarship(client, ctx["headers"])
    token = await verify_for(client, s["id"], "down@email.dev")
    recording_email.error = EmailError("provider unavailable")

    response = await submit(client, s["id"], applicant_form("down@email.dev", token=token))
    assert response.status_code == 201, response.text
    assert response.json()["confirmation_email_status"] == "FAILED"
    assert len(await _application_rows(db_session, ctx["slug"])) == 1
    activity = await client.get(
        "/api/v1/recruiter/activities",
        params={"action": "SCHOLARSHIP_CONFIRMATION_EMAIL_FAILED"},
        headers=ctx["headers"],
    )
    assert len(activity.json()) == 1


# --- the private status link ---


async def test_status_link_shows_only_its_own_application(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "pub-status", name="Zenith Labs")
    h = ctx["headers"]
    s = await published_scholarship(client, h)
    asha = await apply(client, s["id"], "asha@status.dev", full_name="Asha Student")
    ravi = await apply(client, s["id"], "ravi@status.dev", full_name="Ravi Kumar")

    seen = (await client.get(f"{STATUS_BASE}/{asha['tracking_token']}")).json()
    assert seen["applicant_name"] == "Asha Student"
    assert seen["status"] == "SUBMITTED"
    assert seen["organization_name"] == "Zenith Labs"
    assert "email" not in seen and "phone" not in seen and "review_note" not in seen
    assert (await client.get(f"{STATUS_BASE}/{ravi['tracking_token']}")).json()[
        "applicant_name"
    ] == "Ravi Kumar"

    path = f"{HR_BASE}/{s['id']}/applications/{asha['id']}/status"
    await client.post(path, json={"status": "UNDER_REVIEW"}, headers=h)
    await client.post(path, json={"status": "SHORTLISTED", "note": "Strong record"}, headers=h)
    # The shortlist is internal: the applicant still sees "under review".
    assert (await client.get(f"{STATUS_BASE}/{asha['tracking_token']}")).json()[
        "status"
    ] == "UNDER_REVIEW"
    await client.post(path, json={"status": "SELECTED"}, headers=h)
    assert (await client.get(f"{STATUS_BASE}/{asha['tracking_token']}")).json()[
        "status"
    ] == "SELECTED"

    # A one-character change to a real token. The replacement must differ
    # from the last character, or the "tampered" token is the real one.
    real = asha["tracking_token"]
    tampered = real[:-1] + ("B" if real.endswith("A") else "A")
    assert tampered != real
    for bogus in ("not-a-token", "x" * 300, tampered):
        assert (await client.get(f"{STATUS_BASE}/{bogus}")).status_code == 404
