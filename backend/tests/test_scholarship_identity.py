"""Scholarships — Phase 1 review items (docs/scholarships.md § 2 and § 6):

- verification codes are isolated by purpose: scholarship and job
  application codes for the same organization and address never cancel or
  stand in for each other;
- a lost status link is replaced only after the address is verified, and
  the old link works until then;
- a person HR permanently deleted can't apply for a scholarship without
  permission to return (the careers site's rule);
- a candidate with scholarship applications can't be permanently deleted,
  with a clear error and nothing removed.
"""

import re
import uuid
from pathlib import Path

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.rls import rls_bypass
from app.models.candidate import Candidate
from app.models.lifecycle import CandidateLifecycleEvent, CandidateLifecycleIdentity
from app.models.organization import Organization
from app.models.scholarship import ScholarshipApplication
from app.services import screening_service
from tests.conftest import (
    SUPER_ADMIN_EMAIL,
    SUPER_ADMIN_PASSWORD,
    RecordingEmailProvider,
    login,
)
from tests.public_apply import _request_code_at, apply_publicly, phone_for, verify_email
from tests.scholarship_setup import (
    HR_BASE,
    PUBLIC_BASE,
    applicant_form,
    apply,
    error_code,
    published_scholarship,
    submit,
    verify_for,
)
from tests.test_candidate_intake import _StubScreeningProvider
from tests.test_public_applications import _bootstrap_org_with_open_job

pytestmark = pytest.mark.usefixtures("super_admin")

STATUS_BASE = "/api/v1/public/scholarship-applications"
_CODE = re.compile(r"verification code: (\d{6})")


@pytest.fixture(autouse=True)
def _environment(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    otp_settings,
    recording_email: RecordingEmailProvider,
) -> None:
    monkeypatch.setattr(get_settings(), "resume_storage_dir", str(tmp_path))
    # The careers flow screens every submission: a stub model, never a real one.
    provider = _StubScreeningProvider("MATCH")
    monkeypatch.setattr(screening_service, "get_llm_provider", lambda: provider)
    otp_settings(email_otp_resend_cooldown_seconds=0, email_otp_max_sends_per_hour=50)


async def _org(client: AsyncClient, slug: str) -> dict:
    """An organization with an open careers job (for the job-application
    side of the tests) and a published scholarship."""
    ctx = await _bootstrap_org_with_open_job(client, slug)
    ctx["scholarship"] = await published_scholarship(client, ctx["admin_headers"])
    return ctx


def _last_code(recorder: RecordingEmailProvider) -> str | None:
    for email in reversed(recorder.sent):
        match = _CODE.search(email.subject)
        if match:
            return match.group(1)
    return None


def _links_base(slug: str) -> str:
    return f"/api/v1/public/organizations/{slug}/scholarship-applications/tracking-links"


async def _org_id(db: AsyncSession, slug: str) -> uuid.UUID:
    """This test's own organization. Tests run against a real database that
    may hold other organizations' rows, so every lookup is scoped to it."""
    async with rls_bypass(db):
        org_id = await db.scalar(select(Organization.id).where(Organization.slug == slug))
    assert org_id is not None
    return org_id


async def _candidate_id(db: AsyncSession, slug: str, email: str) -> object:
    org_id = await _org_id(db, slug)
    async with rls_bypass(db):
        return await db.scalar(
            select(Candidate.id).where(
                Candidate.organization_id == org_id,
                Candidate.email == email,
                Candidate.deleted_at.is_(None),
            )
        )


# --- 3. verification codes are isolated by purpose ---


async def test_a_scholarship_code_never_cancels_a_job_application_code(
    client: AsyncClient,
) -> None:
    ctx = await _org(client, "iso-job-first")
    s = ctx["scholarship"]
    email = "both@iso.dev"

    job_token = await verify_email(client, ctx["slug"], email)
    # Requested and verified while the job token is still unused.
    scholarship_token = await verify_for(client, s["id"], email)

    job = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email, token=job_token)
    assert job.status_code == 201, job.text
    scholarship = await submit(client, s["id"], applicant_form(email, token=scholarship_token))
    assert scholarship.status_code == 201, scholarship.text


async def test_a_job_application_code_never_cancels_a_scholarship_code(
    client: AsyncClient,
) -> None:
    ctx = await _org(client, "iso-sch-first")
    s = ctx["scholarship"]
    email = "both@iso2.dev"

    scholarship_token = await verify_for(client, s["id"], email)
    job_token = await verify_email(client, ctx["slug"], email)

    scholarship = await submit(client, s["id"], applicant_form(email, token=scholarship_token))
    assert scholarship.status_code == 201, scholarship.text
    job = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email, token=job_token)
    assert job.status_code == 201, job.text


async def test_codes_and_tokens_only_work_for_their_own_purpose(client: AsyncClient) -> None:
    ctx = await _org(client, "iso-purpose")
    s = ctx["scholarship"]

    # A scholarship code can't be entered on the job-application step...
    _, scholarship_code = await _request_code_at(
        client, f"{PUBLIC_BASE}/{s['id']}", "c@purpose.dev"
    )
    assert scholarship_code is not None
    wrong_flow = await client.post(
        f"/api/v1/public/organizations/{ctx['slug']}/email-verification/verify",
        json={"email": "c@purpose.dev", "code": scholarship_code},
    )
    assert wrong_flow.status_code == 422
    assert error_code(wrong_flow) == "otp_invalid"

    # ...and a job verification token can't submit a scholarship application.
    job_token = await verify_email(client, ctx["slug"], "d@purpose.dev")
    refused = await submit(client, s["id"], applicant_form("d@purpose.dev", token=job_token))
    assert refused.status_code == 422
    assert error_code(refused) == "email_not_verified"


# --- 4. replacing a status link requires verification ---


async def test_status_link_replacement_requires_a_verified_email(
    client: AsyncClient, recording_email: RecordingEmailProvider
) -> None:
    ctx = await _org(client, "links-verified")
    s = ctx["scholarship"]
    old_token = (await apply(client, s["id"], "owner@links.dev"))["tracking_token"]
    base = _links_base(ctx["slug"])
    recording_email.sent.clear()

    # Unauthorized requests: an address with no application gets nothing,
    # and the answer is identical either way.
    for email in ("stranger@links.dev", "owner@links.dev"):
        response = await client.post(f"{base}/request", json={"email": email})
        assert response.status_code == 202 and response.content == b""
    [code_email] = recording_email.sent
    assert code_email.to == ["owner@links.dev"]
    code = _last_code(recording_email)
    assert code is not None
    # Requesting a code alone changes nothing: the old link still works.
    assert (await client.get(f"{STATUS_BASE}/{old_token}")).status_code == 200

    # Failed verification: nothing is replaced.
    wrong = "000000" if code != "000000" else "111111"
    failed = await client.post(f"{base}/verify", json={"email": "owner@links.dev", "code": wrong})
    assert failed.status_code == 422
    assert error_code(failed) == "otp_incorrect"
    stranger = await client.post(
        f"{base}/verify", json={"email": "stranger@links.dev", "code": code}
    )
    assert stranger.status_code == 422
    assert (await client.get(f"{STATUS_BASE}/{old_token}")).status_code == 200

    # Successful replacement: a new link, and only now does the old one stop working.
    replaced = await client.post(f"{base}/verify", json={"email": "OWNER@links.dev", "code": code})
    assert replaced.status_code == 200, replaced.text
    [link] = replaced.json()["links"]
    assert link["scholarship_id"] == s["id"]
    new_token = link["tracking_token"]
    assert new_token != old_token
    assert (await client.get(f"{STATUS_BASE}/{old_token}")).status_code == 404
    assert (await client.get(f"{STATUS_BASE}/{new_token}")).status_code == 200

    # The code is single-use.
    reused = await client.post(f"{base}/verify", json={"email": "owner@links.dev", "code": code})
    assert reused.status_code == 422
    assert (await client.get(f"{STATUS_BASE}/{new_token}")).status_code == 200

    activity = await client.get(
        "/api/v1/recruiter/activities",
        params={"action": "SCHOLARSHIP_STATUS_LINK_REPLACED"},
        headers=ctx["admin_headers"],
    )
    assert len(activity.json()) == 1


async def test_status_link_codes_are_separate_from_application_codes(
    client: AsyncClient, recording_email: RecordingEmailProvider
) -> None:
    a = await _org(client, "links-sep-a")
    b = await _org(client, "links-sep-b")
    old_token = (await apply(client, a["scholarship"]["id"], "sep@links.dev"))["tracking_token"]

    # Another organization never sends a code for this organization's applications.
    recording_email.sent.clear()
    await client.post(f"{_links_base(b['slug'])}/request", json={"email": "sep@links.dev"})
    assert recording_email.sent == []

    # A scholarship *application* code can't replace links.
    _, application_code = await _request_code_at(
        client, f"{PUBLIC_BASE}/{a['scholarship']['id']}", "sep@links.dev"
    )
    refused = await client.post(
        f"{_links_base(a['slug'])}/verify",
        json={"email": "sep@links.dev", "code": application_code},
    )
    assert refused.status_code == 422
    assert error_code(refused) == "otp_invalid"
    assert (await client.get(f"{STATUS_BASE}/{old_token}")).status_code == 200


# --- 5. no reapplying after permanent deletion without permission ---


async def _super(client: AsyncClient) -> dict:
    tokens = await login(client, email=SUPER_ADMIN_EMAIL, password=SUPER_ADMIN_PASSWORD)
    return {"Authorization": f"Bearer {tokens['access_token']}"}


async def _set_auto_grant(client: AsyncClient, slug: str, value: bool) -> None:
    sa = await _super(client)
    org = await client.get(f"/api/v1/admin/organizations/by-slug/{slug}", headers=sa)
    response = await client.put(
        "/api/v1/admin/settings/lifecycle.auto_reapply_permission",
        json={"value": value, "organization_id": org.json()["id"]},
        headers=sa,
    )
    assert response.status_code == 200, response.text


async def _apply_for_job_then_delete(
    client: AsyncClient, db: AsyncSession, ctx: dict, email: str
) -> None:
    job = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    assert job.status_code == 201, job.text
    candidate_id = await _candidate_id(db, ctx["slug"], email)
    deleted = await client.post(
        f"/api/v1/recruiter/candidates/{candidate_id}/delete",
        json={"reason": "Requested by the candidate."},
        headers=ctx["admin_headers"],
    )
    assert deleted.status_code == 200, deleted.text


async def test_a_deleted_person_without_permission_cannot_apply(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ctx = await _org(client, "reapply-blocked")
    await _set_auto_grant(client, ctx["slug"], False)
    s = ctx["scholarship"]
    await _apply_for_job_then_delete(client, db_session, ctx, "gone@reapply.dev")

    # By email: refused as soon as the address is proven (no token issued).
    _, code = await _request_code_at(client, f"{PUBLIC_BASE}/{s['id']}", "gone@reapply.dev")
    verified = await client.post(
        f"{PUBLIC_BASE}/{s['id']}/email-verification/verify",
        json={"email": "gone@reapply.dev", "code": code},
    )
    assert verified.status_code == 409
    assert error_code(verified) == "reapply_not_permitted"

    # By mobile number under a new email: refused on submission, token spent,
    # and recorded on the person's lifecycle.
    token = await verify_for(client, s["id"], "new.address@reapply.dev")
    refused = await submit(
        client,
        s["id"],
        applicant_form("new.address@reapply.dev", token=token, phone=phone_for("gone@reapply.dev")),
    )
    assert refused.status_code == 409
    assert error_code(refused) == "reapply_not_permitted"
    replay = await submit(client, s["id"], applicant_form("new.address@reapply.dev", token=token))
    assert replay.status_code == 422 and error_code(replay) == "email_not_verified"

    org_id = await _org_id(db_session, ctx["slug"])
    async with rls_bypass(db_session):
        applications = await db_session.scalars(
            select(ScholarshipApplication).where(ScholarshipApplication.organization_id == org_id)
        )
        assert applications.all() == []
        events = (
            await db_session.scalars(
                select(CandidateLifecycleEvent).where(
                    CandidateLifecycleEvent.organization_id == org_id,
                    CandidateLifecycleEvent.event_type == "REAPPLY_BLOCKED",
                )
            )
        ).all()
    assert [e.details.get("scholarship_id") for e in events] == [s["id"]]


async def _identity(client: AsyncClient, slug: str, email: str) -> dict:
    """The person's lifecycle as the Super Admin control center shows it."""
    sa = await _super(client)
    org = await client.get(f"/api/v1/admin/organizations/by-slug/{slug}", headers=sa)
    response = await client.post(
        f"/api/v1/admin/organizations/{org.json()['id']}/lifecycle/identities/search",
        json={"email": email},
        headers=sa,
    )
    assert response.status_code == 200, response.text
    (identity,) = response.json()
    return dict(identity)


def _counts(identity: dict) -> tuple[int, int, int, int]:
    """(applications, deletions, reapplications, permissions granted)."""
    return (
        identity["total_applications"],
        identity["total_deletions"],
        identity["total_reapplications"],
        identity["total_reapply_permissions_granted"],
    )


async def _return_events(db: AsyncSession, identity_id: str) -> list[CandidateLifecycleEvent]:
    async with rls_bypass(db):
        return list(
            (
                await db.scalars(
                    select(CandidateLifecycleEvent)
                    .where(
                        CandidateLifecycleEvent.identity_id == uuid.UUID(identity_id),
                        CandidateLifecycleEvent.event_type.in_(
                            ["APPLICATION_SUBMITTED", "REAPPLICATION_SUBMITTED"]
                        ),
                    )
                    .order_by(CandidateLifecycleEvent.occurred_at)
                )
            ).all()
        )


async def test_a_return_through_a_scholarship_spends_the_permission_once(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ctx = await _org(client, "reapply-granted")
    await _set_auto_grant(client, ctx["slug"], True)
    email = "back@reapply.dev"
    await _apply_for_job_then_delete(client, db_session, ctx, email)
    before = await _identity(client, ctx["slug"], email)
    assert before["reapply_permission"] == "GRANTED"
    assert _counts(before) == (1, 1, 0, 1)

    # The return: allowed, and it spends the one-time permission exactly as
    # a careers return does (linked to the new profile, counted as the
    # reapplication).
    first = await apply(client, ctx["scholarship"]["id"], email)
    returned = await _identity(client, ctx["slug"], email)
    assert returned["reapply_permission"] == "USED"
    assert _counts(returned) == (2, 1, 1, 1)
    candidate_id = await _candidate_id(db_session, ctx["slug"], email)
    async with rls_bypass(db_session):
        linked = await db_session.get(CandidateLifecycleIdentity, uuid.UUID(returned["id"]))
    assert linked is not None and linked.current_candidate_id == candidate_id
    original, event = await _return_events(db_session, returned["id"])
    assert original.event_type == "APPLICATION_SUBMITTED"  # the job application
    assert event.event_type == "REAPPLICATION_SUBMITTED"
    assert event.details["scholarship_application_id"] == first["id"]

    # Repeated use: the person is a live candidate again, so a second
    # scholarship needs no permission and spends nothing more.
    second = await published_scholarship(client, ctx["admin_headers"], title="Second Award")
    await apply(client, second["id"], email)
    after_second = await _identity(client, ctx["slug"], email)
    assert after_second["reapply_permission"] == "USED"
    assert _counts(after_second) == (2, 1, 1, 1)
    assert len(await _return_events(db_session, returned["id"])) == 2

    # Careers behaviour afterwards is unchanged: an ordinary application by a
    # live candidate, counted by careers' own hook, permission stays USED.
    job = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    assert job.status_code == 201, job.text
    after_job = await _identity(client, ctx["slug"], email)
    assert after_job["reapply_permission"] == "USED"
    assert _counts(after_job) == (3, 1, 2, 1)


async def test_a_spent_permission_cannot_be_spent_again(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """The careers return spends the permission; a scholarship application
    afterwards finds nothing left to spend (and needs nothing)."""
    ctx = await _org(client, "reapply-careers-first")
    await _set_auto_grant(client, ctx["slug"], True)
    email = "careers.first@reapply.dev"
    await _apply_for_job_then_delete(client, db_session, ctx, email)

    job = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    assert job.status_code == 201, job.text
    spent = await _identity(client, ctx["slug"], email)
    assert spent["reapply_permission"] == "USED"
    assert _counts(spent) == (2, 1, 1, 1)

    await apply(client, ctx["scholarship"]["id"], email)
    unchanged = await _identity(client, ctx["slug"], email)
    assert unchanged["reapply_permission"] == "USED"
    assert _counts(unchanged) == (2, 1, 1, 1)
    events = await _return_events(db_session, spent["id"])
    assert [e.event_type for e in events] == ["APPLICATION_SUBMITTED", "REAPPLICATION_SUBMITTED"]
    assert all("scholarship_application_id" not in e.details for e in events)


async def test_hr_reapply_grant_for_a_job_is_not_spent_by_a_scholarship(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """GRANTED on a *live* candidate is HR's "Grant Reapply Permission" for
    the job reapply window. A scholarship never uses that window, so it
    never spends the grant; the next careers application still does."""
    ctx = await _org(client, "reapply-hr-grant")
    email = "live@reapply.dev"
    first = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    assert first.status_code == 201, first.text
    candidate_id = await _candidate_id(db_session, ctx["slug"], email)
    grant = await client.post(
        f"/api/v1/recruiter/candidates/{candidate_id}/grant-reapply",
        headers=ctx["admin_headers"],
    )
    assert grant.status_code == 200, grant.text
    assert (await _identity(client, ctx["slug"], email))["reapply_permission"] == "GRANTED"

    await apply(client, ctx["scholarship"]["id"], email)
    assert (await _identity(client, ctx["slug"], email))["reapply_permission"] == "GRANTED"

    again = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    assert again.status_code == 201, again.text
    assert (await _identity(client, ctx["slug"], email))["reapply_permission"] == "USED"


# --- 1. candidates with scholarship applications can't be permanently deleted ---


async def test_candidate_deletion_is_refused_clearly_and_nothing_is_removed(
    client: AsyncClient, db_session: AsyncSession, tmp_path: Path
) -> None:
    ctx = await _org(client, "delete-refused")
    s = ctx["scholarship"]
    email = "kept@delete.dev"
    # A job application and a scholarship application for the same person.
    job = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    assert job.status_code == 201, job.text
    applied = await apply(client, s["id"], email)
    candidate_id = await _candidate_id(db_session, ctx["slug"], email)
    stored = list(tmp_path.rglob("*"))

    for path, body in (
        (f"/api/v1/recruiter/candidates/{candidate_id}/delete", {"reason": "Requested."}),
        # Deleting their only job application would delete the candidate too.
        (f"/api/v1/recruiter/applications/{job.json()['id']}/delete", {"reason": "Requested."}),
    ):
        refused = await client.post(path, json=body, headers=ctx["admin_headers"])
        assert refused.status_code == 409, refused.text
        assert error_code(refused) == "scholarship_applications_exist"
        assert "scholarship applications" in refused.json()["error"]["message"]

    # Nothing was deleted: the candidate, both applications and every file.
    assert await _candidate_id(db_session, ctx["slug"], email) == candidate_id
    assert (
        await client.get(
            f"/api/v1/recruiter/applications/{job.json()['id']}", headers=ctx["admin_headers"]
        )
    ).status_code == 200
    assert (
        await client.get(
            f"{HR_BASE}/{s['id']}/applications/{applied['id']}", headers=ctx["admin_headers"]
        )
    ).status_code == 200
    assert list(tmp_path.rglob("*")) == stored
