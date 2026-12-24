"""Permanent candidate/application deletion over HTTP
(app/services/candidate_deletion_service.py).

Uses the real self-service flow (verified email, stored resume file,
submission-time AI screening with a stubbed verdict) and the real HR job
match (which shares the resume's stored file), so the records deleted are
exactly the ones real applications create.

- A: deleting a candidate removes them and every application (1 or many)
- B: deleting a candidate's only application removes the candidate too
- C: deleting one of several applications keeps the candidate, the other
     applications and any file another application still uses
- authorization (401/403), tenant isolation (404, nothing touched),
  unknown ids (404) and all-or-nothing rollback on failure
"""

import logging
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError
from app.db.rls import rls_bypass, set_tenant_context
from app.integrations.storage import StorageError, get_resume_storage_for_provider
from app.models.application import Application, ApplicationStatusHistory
from app.models.application_draft import AcademicDocument, ApplicationDraft
from app.models.calendar_event import CalendarEvent
from app.models.candidate import Candidate
from app.models.email_verification import EmailVerification
from app.models.institution import CampusAffiliationVerification, CampusDriveRosterEntry
from app.models.match_result import MatchResult
from app.models.note import Note
from app.models.program import ProgramEnrollment
from app.models.resume import Resume
from app.models.resume_chunk import EMBEDDING_DIMENSIONS, ResumeChunk
from app.models.screening import ScreeningRun
from app.services import activity_service, candidate_deletion_service, screening_service
from tests.conftest import login, make_minimal_pdf
from tests.org_setup import bootstrap_org, open_job
from tests.public_apply import apply_publicly, apply_to_campus_drive, phone_for
from tests.test_candidate_intake import _StubScreeningProvider
from tests.test_institutions_campus import _active_drive, _institution
from tests.test_program_funding_training import _propose, _selected
from tests.test_programs import _enrollment, _published, apply_to_program
from tests.test_public_applications import _bootstrap_org_with_open_job

pytestmark = pytest.mark.asyncio

StoredFile = tuple[str, str]


@pytest.fixture(autouse=True)
def _ai_matches(monkeypatch: pytest.MonkeyPatch, otp_settings) -> None:
    provider = _StubScreeningProvider("MATCH")
    monkeypatch.setattr(screening_service, "get_llm_provider", lambda: provider)
    otp_settings(email_otp_resend_cooldown_seconds=0, email_otp_max_sends_per_hour=50)


# --- helpers -----------------------------------------------------------------------------


async def _apply(client: AsyncClient, ctx: dict, email: str, **kw: Any) -> None:
    response = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email, **kw)
    assert response.status_code == 201, response.text


async def _candidate_id(db: AsyncSession, email: str) -> uuid.UUID:
    async with rls_bypass(db):
        candidate_id = await db.scalar(select(Candidate.id).where(Candidate.email == email))
    assert candidate_id is not None
    return candidate_id


async def _second_job(client: AsyncClient, ctx: dict, title: str = "Platform Engineer") -> str:
    job = await client.post(
        "/api/v1/recruiter/jobs",
        json={"title": title, "description": "Runs the platform on Python."},
        headers=ctx["admin_headers"],
    )
    assert job.status_code == 201, job.text
    opened = await client.patch(
        f"/api/v1/recruiter/jobs/{job.json()['id']}",
        json={"status": "OPEN"},
        headers=ctx["admin_headers"],
    )
    assert opened.status_code == 200, opened.text
    return str(job.json()["id"])


async def _match(client: AsyncClient, ctx: dict, candidate_id: uuid.UUID, job_id: str) -> str:
    """An HR job match: a second application sharing the resume's stored file."""
    matched = await client.post(
        f"/api/v1/recruiter/candidates/{candidate_id}/job-matches",
        json={"job_id": job_id, "reason": "Also a fit for this role."},
        headers=ctx["admin_headers"],
    )
    assert matched.status_code == 201, matched.text
    return str(matched.json()["id"])


async def _add_note(client: AsyncClient, ctx: dict, application_id: uuid.UUID | str) -> None:
    note = await client.post(
        f"/api/v1/recruiter/applications/{application_id}/notes",
        json={"body": "Strong backend profile."},
        headers=ctx["admin_headers"],
    )
    assert note.status_code == 201, note.text


async def _state(db: AsyncSession, candidate_id: uuid.UUID) -> dict[str, Any]:
    """Every record a deletion is meant to touch, for one candidate. Plain
    values only — bulk deletes expire the ORM rows they remove."""
    async with rls_bypass(db):
        db.expire_all()
        candidate = await db.get(Candidate, candidate_id)
        app_ids = set(
            await db.scalars(select(Application.id).where(Application.candidate_id == candidate_id))
        )
        resumes = sorted(
            (r.id, r.application_id, r.storage_provider, r.storage_path)
            for r in await db.scalars(select(Resume).where(Resume.candidate_id == candidate_id))
        )

        async def count(model: Any, *where: Any) -> int:
            return int(await db.scalar(select(func.count()).select_from(model).where(*where)) or 0)

        by_app = (lambda m: m.application_id.in_(app_ids)) if app_ids else (lambda m: False)
        return {
            "candidate_exists": candidate is not None,
            "marks_card": (
                (
                    candidate.tenth_marks_card_storage_provider,
                    candidate.tenth_marks_card_storage_path,
                )
                if candidate is not None and candidate.tenth_marks_card_storage_path
                else None
            ),
            "application_ids": app_ids,
            "resumes": resumes,
            "screening_runs": await count(ScreeningRun, by_app(ScreeningRun)),
            "status_history": await count(
                ApplicationStatusHistory, by_app(ApplicationStatusHistory)
            ),
            "notes": await count(Note, or_(Note.candidate_id == candidate_id, by_app(Note))),
            "chunks": await count(ResumeChunk, ResumeChunk.candidate_id == candidate_id),
            "academic_documents": await count(
                AcademicDocument,
                or_(AcademicDocument.candidate_id == candidate_id, by_app(AcademicDocument)),
            ),
        }


async def _orphans_for(db: AsyncSession, candidate_id: uuid.UUID, app_ids: set[uuid.UUID]) -> dict:
    """Rows still pointing at a deleted candidate or its applications."""
    async with rls_bypass(db):
        ids = list(app_ids) or [uuid.uuid4()]

        async def count(model: Any, *where: Any) -> int:
            return int(await db.scalar(select(func.count()).select_from(model).where(*where)) or 0)

        return {
            "applications": await count(Application, Application.id.in_(ids)),
            "resumes": await count(Resume, Resume.candidate_id == candidate_id),
            "screening_runs": await count(ScreeningRun, ScreeningRun.application_id.in_(ids)),
            "status_history": await count(
                ApplicationStatusHistory, ApplicationStatusHistory.application_id.in_(ids)
            ),
            "notes": await count(
                Note, or_(Note.candidate_id == candidate_id, Note.application_id.in_(ids))
            ),
            "chunks": await count(ResumeChunk, ResumeChunk.candidate_id == candidate_id),
            "drafts": await count(
                ApplicationDraft, ApplicationDraft.submitted_application_id.in_(ids)
            ),
            "academic_documents": await count(
                AcademicDocument,
                or_(
                    AcademicDocument.candidate_id == candidate_id,
                    AcademicDocument.application_id.in_(ids),
                ),
            ),
        }


def _files(state: dict[str, Any]) -> set[StoredFile]:
    return {(provider, path) for _id, _app, provider, path in state["resumes"]}


async def _exists(file: StoredFile) -> bool:
    return await get_resume_storage_for_provider(file[0]).exists(file[1])


async def _delete_candidate(
    client: AsyncClient, headers: dict, candidate_id: uuid.UUID | str, reason: str = "Duplicate."
):
    return await client.post(
        f"/api/v1/recruiter/candidates/{candidate_id}/delete",
        json={"reason": reason},
        headers=headers,
    )


async def _delete_application(
    client: AsyncClient, headers: dict, application_id: uuid.UUID | str, reason: str = "Duplicate."
):
    return await client.post(
        f"/api/v1/recruiter/applications/{application_id}/delete",
        json={"reason": reason},
        headers=headers,
    )


async def _activities(client: AsyncClient, ctx: dict) -> list[dict[str, Any]]:
    body = (
        await client.get("/api/v1/recruiter/activities?limit=200", headers=ctx["admin_headers"])
    ).json()
    return body["items"] if isinstance(body, dict) else body


def _assert_no_orphans(orphans: dict[str, int]) -> None:
    assert orphans == {key: 0 for key in orphans}, orphans


def _assert_not_mentioned(activities: list[dict[str, Any]], *identifiers: str) -> None:
    for activity in activities:
        text = " ".join(
            activity[k] or "" for k in ("entity_label", "description", "reason")
        ).lower()
        for identifier in identifiers:
            assert identifier.lower() not in text, (identifier, activity)


# --- Scenario A: delete a candidate ------------------------------------------------------


async def test_deleting_a_candidate_with_one_application_removes_all_their_data(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-one")
    await _apply(
        client,
        ctx,
        "one@example.com",
        full_name="Olive One",
        marks_card=("marks.pdf", make_minimal_pdf("10th marks"), "application/pdf"),
    )
    await _apply(client, ctx, "bystander@example.com", full_name="Ben Bystander")
    candidate_id = await _candidate_id(db_session, "one@example.com")
    bystander_id = await _candidate_id(db_session, "bystander@example.com")

    before = await _state(db_session, candidate_id)
    (application_id,) = before["application_ids"]
    await _add_note(client, ctx, application_id)
    files = _files(before)
    assert before["screening_runs"] == 1 and before["status_history"] >= 1
    assert before["marks_card"] is not None
    files.add(before["marks_card"])
    assert all([await _exists(f) for f in files])
    bystander_before = await _state(db_session, bystander_id)

    response = await _delete_candidate(
        client, ctx["admin_headers"], candidate_id, "Asked to be removed."
    )
    assert response.status_code == 200, response.text
    assert response.json() == {
        "candidate_id": str(candidate_id),
        "candidate_deleted": True,
        "deleted_application_ids": [str(application_id)],
    }

    after = await _state(db_session, candidate_id)
    assert after["candidate_exists"] is False
    _assert_no_orphans(await _orphans_for(db_session, candidate_id, {application_id}))
    for file in files:
        assert not await _exists(file), file
    async with rls_bypass(db_session):
        assert (
            await db_session.scalar(
                select(func.count())
                .select_from(EmailVerification)
                .where(EmailVerification.email == "one@example.com")
            )
            == 0
        )

    # Gone from every HR view; the id is now simply unknown.
    headers = ctx["admin_headers"]
    assert (
        await client.get(f"/api/v1/recruiter/candidates/{candidate_id}", headers=headers)
    ).status_code == 404
    listed = (await client.get("/api/v1/recruiter/applications", headers=headers)).json()
    assert str(application_id) not in [a["id"] for a in listed]
    assert str(candidate_id) not in [
        c["id"] for c in (await client.get("/api/v1/recruiter/candidates", headers=headers)).json()
    ]

    # Another candidate is untouched.
    bystander_after = await _state(db_session, bystander_id)
    assert bystander_after == bystander_before
    assert all([await _exists(f) for f in _files(bystander_after)])

    # The audit log records the deletion (who, when, why) without naming anyone.
    activities = await _activities(client, ctx)
    (entry,) = [a for a in activities if a["action"] == "CANDIDATE_DELETED"]
    assert entry["entity_id"] == str(candidate_id)
    assert entry["entity_label"] == "[deleted candidate]"
    assert entry["reason"] == "Asked to be removed."
    assert entry["actor_name"] == "Acme Admin"
    # Every earlier entry about them is kept, with their details redacted...
    created = [
        a
        for a in activities
        if a["action"] == "APPLICATION_CREATED" and a["entity_id"] == str(application_id)
    ]
    assert len(created) == 1
    assert created[0]["entity_label"].startswith("[deleted candidate] — ")
    _assert_not_mentioned(activities, "Olive One", "one@example.com", phone_for("one@example.com"))
    # ...while another candidate's entries are untouched.
    assert any("Ben Bystander" in (a["entity_label"] or "") for a in activities)

    # Deleting again: the candidate no longer exists.
    again = await _delete_candidate(client, headers, candidate_id)
    assert again.status_code == 404


async def test_deleting_a_candidate_with_several_applications_removes_every_application(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-many")
    await _apply(client, ctx, "many@example.com", full_name="Mia Many")
    candidate_id = await _candidate_id(db_session, "many@example.com")
    matched_a = await _match(client, ctx, candidate_id, await _second_job(client, ctx, "Job B"))
    matched_b = await _match(client, ctx, candidate_id, await _second_job(client, ctx, "Job C"))
    await _add_note(client, ctx, matched_a)

    before = await _state(db_session, candidate_id)
    assert len(before["application_ids"]) == 3
    assert {matched_a, matched_b} <= {str(i) for i in before["application_ids"]}
    assert len(before["resumes"]) == 3
    files = _files(before)
    assert len(files) == 1  # one stored file shared by all three resume rows

    response = await _delete_candidate(client, ctx["admin_headers"], candidate_id)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["candidate_deleted"] is True
    assert {uuid.UUID(i) for i in body["deleted_application_ids"]} == before["application_ids"]

    assert (await _state(db_session, candidate_id))["candidate_exists"] is False
    _assert_no_orphans(await _orphans_for(db_session, candidate_id, before["application_ids"]))
    for file in files:
        assert not await _exists(file)
    listed = (
        await client.get("/api/v1/recruiter/applications", headers=ctx["admin_headers"])
    ).json()
    assert not {str(i) for i in before["application_ids"]} & {a["id"] for a in listed}


# --- Scenario B: delete the only application ---------------------------------------------


async def test_deleting_the_only_application_also_deletes_the_candidate(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-only-app")
    await _apply(client, ctx, "solo@example.com", full_name="Sol Solo")
    candidate_id = await _candidate_id(db_session, "solo@example.com")
    before = await _state(db_session, candidate_id)
    (application_id,) = before["application_ids"]
    await _add_note(client, ctx, application_id)
    files = _files(before)

    response = await _delete_application(client, ctx["admin_headers"], application_id)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "candidate_id": str(candidate_id),
        "candidate_deleted": True,
        "deleted_application_ids": [str(application_id)],
    }

    assert (await _state(db_session, candidate_id))["candidate_exists"] is False
    _assert_no_orphans(await _orphans_for(db_session, candidate_id, {application_id}))
    for file in files:
        assert not await _exists(file)

    actions = [a["action"] for a in await _activities(client, ctx)]
    assert "APPLICATION_DELETED" in actions and "CANDIDATE_DELETED" in actions

    again = await _delete_application(client, ctx["admin_headers"], application_id)
    assert again.status_code == 404


# --- Scenario C: delete one of several applications --------------------------------------


async def test_deleting_one_of_several_applications_keeps_the_candidate_and_the_rest(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-one-of-many")
    await _apply(client, ctx, "keep@example.com", full_name="Kim Keep")
    candidate_id = await _candidate_id(db_session, "keep@example.com")
    matched = await _match(client, ctx, candidate_id, await _second_job(client, ctx))
    before = await _state(db_session, candidate_id)
    (original_id,) = before["application_ids"] - {uuid.UUID(matched)}
    await _add_note(client, ctx, original_id)
    await _add_note(client, ctx, matched)
    (shared_file,) = _files(before)
    # Embeddings are skipped without an embedding provider; seed the one
    # chunk the original resume row would hold (the HR match never has any).
    (original_resume,) = [r for r in before["resumes"] if r[1] == original_id]
    async with rls_bypass(db_session):
        candidate = await db_session.get(Candidate, candidate_id)
        assert candidate is not None
        db_session.add(
            ResumeChunk(
                organization_id=candidate.organization_id,
                resume_id=original_resume[0],
                candidate_id=candidate_id,
                chunk_index=0,
                content="Python, FastAPI, PostgreSQL",
                token_count=4,
                embedding=[0.0] * EMBEDDING_DIMENSIONS,
            )
        )
        await db_session.flush()
    chunks_before = (await _state(db_session, candidate_id))["chunks"]
    assert chunks_before == 1

    # Delete the original self-service application — the one whose resume row
    # holds the embeddings and whose stored file the HR match shares.
    response = await _delete_application(client, ctx["admin_headers"], original_id)
    assert response.status_code == 200, response.text
    assert response.json() == {
        "candidate_id": str(candidate_id),
        "candidate_deleted": False,
        "deleted_application_ids": [str(original_id)],
    }

    after = await _state(db_session, candidate_id)
    assert after["candidate_exists"] is True
    assert after["application_ids"] == {uuid.UUID(matched)}
    (kept_resume,) = after["resumes"]
    assert kept_resume[1] == uuid.UUID(matched)
    assert await _exists(shared_file)  # still referenced by the kept application
    assert after["chunks"] == chunks_before  # embeddings moved onto the kept resume row
    assert after["notes"] == 1  # the kept application's note only
    _assert_no_orphans(
        {
            k: v
            for k, v in (await _orphans_for(db_session, candidate_id, {original_id})).items()
            if k in {"applications", "screening_runs", "status_history", "drafts"}
        }
    )

    headers = ctx["admin_headers"]
    assert (
        await client.get(f"/api/v1/recruiter/candidates/{candidate_id}", headers=headers)
    ).status_code == 200
    assert (
        await client.get(f"/api/v1/recruiter/applications/{matched}", headers=headers)
    ).status_code == 200
    download = await client.get(f"/api/v1/recruiter/applications/{matched}/resume", headers=headers)
    assert download.status_code == 200

    # Deleting the remaining (now only) application takes the candidate and
    # finally the file with it.
    last = await _delete_application(client, headers, matched)
    assert last.status_code == 200, last.text
    assert last.json()["candidate_deleted"] is True
    assert (await _state(db_session, candidate_id))["candidate_exists"] is False
    assert not await _exists(shared_file)


# --- authorization, tenancy, unknown ids -------------------------------------------------


async def _interviewer_headers(client: AsyncClient, ctx: dict) -> dict:
    email = f"interviewer@{ctx['slug']}.dev"
    created = await client.post(
        "/api/v1/recruiter/users",
        json={
            "email": email,
            "password": "SomePassword1",
            "full_name": "Ivy Interviewer",
            "role": "INTERVIEWER",
        },
        headers=ctx["admin_headers"],
    )
    assert created.status_code == 201, created.text
    tokens = await login(client, email=email, password="SomePassword1")
    return {"Authorization": f"Bearer {tokens['access_token']}"}


async def test_unauthenticated_and_unauthorized_users_cannot_delete(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-authz")
    await _apply(client, ctx, "guarded@example.com", full_name="Gus Guarded")
    candidate_id = await _candidate_id(db_session, "guarded@example.com")
    before = await _state(db_session, candidate_id)
    (application_id,) = before["application_ids"]
    interviewer = await _interviewer_headers(client, ctx)

    assert (await _delete_candidate(client, {}, candidate_id)).status_code == 401
    assert (await _delete_application(client, {}, application_id)).status_code == 401
    assert (await _delete_candidate(client, interviewer, candidate_id)).status_code == 403
    assert (await _delete_application(client, interviewer, application_id)).status_code == 403

    assert await _state(db_session, candidate_id) == before
    assert all([await _exists(f) for f in _files(before)])


async def test_cross_organization_deletion_is_rejected_and_touches_nothing(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    org_a = await _bootstrap_org_with_open_job(client, "cand-del-tenant-a")
    org_b = await _bootstrap_org_with_open_job(client, "cand-del-tenant-b")
    await _apply(client, org_b, "victim@example.com", full_name="Vic Victim")
    candidate_id = await _candidate_id(db_session, "victim@example.com")
    before = await _state(db_session, candidate_id)
    (application_id,) = before["application_ids"]

    by_candidate = await _delete_candidate(client, org_a["admin_headers"], candidate_id)
    assert by_candidate.status_code == 404
    assert by_candidate.json()["error"]["message"] == "Candidate not found."
    by_application = await _delete_application(client, org_a["admin_headers"], application_id)
    assert by_application.status_code == 404
    assert by_application.json()["error"]["message"] == "Application not found."

    assert await _state(db_session, candidate_id) == before
    assert all([await _exists(f) for f in _files(before)])


async def test_unknown_ids_are_not_found(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-unknown")
    missing = uuid.uuid4()
    assert (await _delete_candidate(client, ctx["admin_headers"], missing)).status_code == 404
    assert (await _delete_application(client, ctx["admin_headers"], missing)).status_code == 404


async def test_a_reason_is_required(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-reason")
    await _apply(client, ctx, "reason@example.com", full_name="Rae Reason")
    candidate_id = await _candidate_id(db_session, "reason@example.com")
    (application_id,) = (await _state(db_session, candidate_id))["application_ids"]
    assert (
        await _delete_candidate(client, ctx["admin_headers"], candidate_id, "")
    ).status_code == 422
    assert (
        await _delete_application(client, ctx["admin_headers"], application_id, "")
    ).status_code == 422
    assert (await _state(db_session, candidate_id))["candidate_exists"] is True


# --- all or nothing ----------------------------------------------------------------------


@pytest.mark.parametrize("target", ["candidate", "only_application", "one_of_several"])
async def test_a_failure_part_way_leaves_every_row_and_file_in_place(
    client: AsyncClient,
    db_session: AsyncSession,
    super_admin,
    monkeypatch: pytest.MonkeyPatch,
    target: str,
) -> None:
    ctx = await _bootstrap_org_with_open_job(
        client, f"cand-del-rollback-{target.replace('_', '-')}"
    )
    await _apply(client, ctx, "rollback@example.com", full_name="Rita Rollback")
    candidate_id = await _candidate_id(db_session, "rollback@example.com")
    if target == "one_of_several":
        await _match(client, ctx, candidate_id, await _second_job(client, ctx))
    before = await _state(db_session, candidate_id)
    some_application = sorted(before["application_ids"])[0]

    # Fails on the last audit write — after every delete statement has been
    # issued, just before the commit.
    failing_action = "APPLICATION_DELETED" if target == "one_of_several" else "CANDIDATE_DELETED"
    record_activity = activity_service.record_activity

    async def fail(*args: Any, **kwargs: Any) -> Any:
        if kwargs.get("action") == failing_action:
            raise RuntimeError("audit write failed")
        return await record_activity(*args, **kwargs)

    monkeypatch.setattr(activity_service, "record_activity", fail)
    if target == "candidate":
        response = await _delete_candidate(client, ctx["admin_headers"], candidate_id)
    else:
        response = await _delete_application(client, ctx["admin_headers"], some_application)
    monkeypatch.undo()
    # The failure is answered as the generic 500 (app/core/middleware.py::
    # UnhandledErrorMiddleware), never with its own text.
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "internal_error"
    assert "audit write failed" not in response.text

    assert await _state(db_session, candidate_id) == before
    assert all([await _exists(f) for f in _files(before)])


# --- related records: calendar events, AI match results, audit redaction -----------------


async def _event(client: AsyncClient, ctx: dict, title: str, **links: Any) -> str:
    response = await client.post(
        "/api/v1/recruiter/calendar/events",
        json={
            "title": title,
            "event_type": "INTERVIEW",
            "start_at": "2027-03-01T10:00:00Z",
            "end_at": "2027-03-01T11:00:00Z",
            "timezone": "UTC",
            **{k: str(v) for k, v in links.items()},
        },
        headers=ctx["admin_headers"],
    )
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


async def _match_result(
    db: AsyncSession, candidate_id: uuid.UUID, application_id: uuid.UUID | None
) -> uuid.UUID:
    async with rls_bypass(db):
        candidate = await db.get(Candidate, candidate_id)
        assert candidate is not None
        job_id = await db.scalar(
            select(Application.job_id).where(Application.candidate_id == candidate_id).limit(1)
        )
        row = MatchResult(
            organization_id=candidate.organization_id,
            candidate_id=candidate_id,
            job_id=job_id,
            application_id=application_id,
            provider="stub",
            model="stub",
        )
        db.add(row)
        await db.flush()
        return row.id


async def _exists_row(db: AsyncSession, model: Any, row_id: uuid.UUID | str) -> bool:
    async with rls_bypass(db):
        db.expire_all()
        return await db.get(model, uuid.UUID(str(row_id))) is not None


async def test_calendar_events_match_results_and_audit_text_follow_what_was_deleted(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-related")
    await _apply(client, ctx, "cal@example.com", full_name="Cal Calendar")
    candidate_id = await _candidate_id(db_session, "cal@example.com")
    matched = await _match(client, ctx, candidate_id, await _second_job(client, ctx))
    (original_id,) = (await _state(db_session, candidate_id))["application_ids"] - {
        uuid.UUID(matched)
    }
    about_application = await _event(
        client, ctx, "Interview with Cal Calendar", application_id=original_id
    )
    about_candidate = await _event(client, ctx, "Call Cal", candidate_id=candidate_id)
    unrelated = await _event(client, ctx, "Team sync")
    match_for_application = await _match_result(db_session, candidate_id, original_id)
    candidate_level_match = await _match_result(db_session, candidate_id, None)

    # C: one of two applications — only what belongs to it goes.
    response = await _delete_application(client, ctx["admin_headers"], original_id)
    assert response.status_code == 200, response.text
    assert not await _exists_row(db_session, CalendarEvent, about_application)
    assert await _exists_row(db_session, CalendarEvent, about_candidate)
    assert await _exists_row(db_session, CalendarEvent, unrelated)
    assert not await _exists_row(db_session, MatchResult, match_for_application)
    assert await _exists_row(db_session, MatchResult, candidate_level_match)
    # The person is still a candidate: their audit trail still names them.
    activities = await _activities(client, ctx)
    (deleted_entry,) = [a for a in activities if a["action"] == "APPLICATION_DELETED"]
    assert deleted_entry["entity_label"].startswith("Cal Calendar — ")

    # A: the candidate — everything about them goes, the unrelated event stays.
    response = await _delete_candidate(client, ctx["admin_headers"], candidate_id)
    assert response.status_code == 200, response.text
    assert not await _exists_row(db_session, CalendarEvent, about_candidate)
    assert await _exists_row(db_session, CalendarEvent, unrelated)
    assert not await _exists_row(db_session, MatchResult, candidate_level_match)

    activities = await _activities(client, ctx)
    # Includes the earlier APPLICATION_DELETED entry of the application that
    # no longer existed, and the calendar entries of the removed events.
    _assert_not_mentioned(
        activities, "Cal Calendar", "cal@example.com", phone_for("cal@example.com")
    )
    event_labels = {
        a["entity_id"]: a["entity_label"]
        for a in activities
        if a["entity_type"] == "calendar_event"
    }
    assert event_labels[about_application] == "[removed with a deleted candidate]"
    assert event_labels[about_candidate] == "[removed with a deleted candidate]"
    assert event_labels[unrelated] == "Team sync"
    # Every entry is kept — only its text changed.
    assert {a["action"] for a in activities} >= {
        "APPLICATION_CREATED",
        "APPLICATION_DELETED",
        "CANDIDATE_DELETED",
        "CANDIDATE_MATCHED_TO_JOB",
    }


# --- program records: 409 ----------------------------------------------------------------


async def test_program_records_block_deletion_with_a_clear_message_and_nothing_changes(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await bootstrap_org(client, "cand-del-program-blocked")
    program, eid, app_id = await _selected(client, ctx, email="prog@example.com")
    await _propose(client, ctx, program["id"], eid, ctx["headers"])  # a funding proposal
    candidate_id = await _candidate_id(db_session, "prog@example.com")
    before = await _state(db_session, candidate_id)

    for response, scope in (
        (await _delete_candidate(client, ctx["headers"], candidate_id), "candidate"),
        (await _delete_application(client, ctx["headers"], app_id), "application"),
    ):
        assert response.status_code == 409, response.text
        error = response.json()["error"]
        assert error["code"] == "program_records_exist"
        assert error["message"] == (
            f"This {scope} can't be deleted. The candidate is enrolled in the recruitment "
            f'program "{program["title"]}" (funding proposals or decisions). These contractual '
            "and financial records must be kept, so nothing was deleted."
        )
        (blocking,) = error["data"]["programs"]
        assert blocking["program_id"] == program["id"]
        assert blocking["application_id"] == app_id
        assert blocking["record_types"] == ["funding_revisions"]

    assert await _state(db_session, candidate_id) == before
    assert await _exists_row(db_session, ProgramEnrollment, eid)
    assert not any(
        a["action"] in {"CANDIDATE_DELETED", "APPLICATION_DELETED"}
        for a in await _activities(client, {"admin_headers": ctx["headers"]})
    )


async def test_an_enrollment_without_program_records_is_deleted_with_its_application(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await bootstrap_org(client, "cand-del-program-free")
    program = await _published(client, ctx, affiliation_verification_method="NONE")
    applied = await apply_to_program(client, program["id"], email="free.prog@example.com")
    assert applied.status_code == 201, applied.text
    enrollment = await _enrollment(client, ctx, program["id"])
    candidate_id = await _candidate_id(db_session, "free.prog@example.com")

    response = await _delete_candidate(client, ctx["headers"], candidate_id)
    assert response.status_code == 200, response.text
    assert not await _exists_row(db_session, ProgramEnrollment, enrollment["id"])
    assert (await _state(db_session, candidate_id))["candidate_exists"] is False


# --- previously soft-deleted rows: dry-run plan and purge --------------------------------


async def test_legacy_plan_reports_without_changing_anything_and_the_purge_matches_it(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-legacy")
    await _apply(client, ctx, "legacy@example.com", full_name="Leo Legacy")
    await _apply(client, ctx, "active@example.com", full_name="Ada Active")
    legacy_id = await _candidate_id(db_session, "legacy@example.com")
    active_id = await _candidate_id(db_session, "active@example.com")
    matched = uuid.UUID(await _match(client, ctx, active_id, await _second_job(client, ctx)))
    (archived_id,) = (await _state(db_session, active_id))["application_ids"] - {matched}

    # What the earlier soft-delete left behind.
    async with rls_bypass(db_session):
        legacy = await db_session.get(Candidate, legacy_id)
        archived = await db_session.get(Application, archived_id)
        assert legacy is not None and archived is not None
        organization_id = legacy.organization_id
        legacy.deleted_at = archived.deleted_at = func.now()
        await db_session.flush()
    legacy_before = await _state(db_session, legacy_id)
    active_before = await _state(db_session, active_id)
    (legacy_application,) = legacy_before["application_ids"]

    # Legacy leftovers are no longer in the pipeline.
    listed = (
        await client.get("/api/v1/recruiter/applications", headers=ctx["admin_headers"])
    ).json()
    assert {str(legacy_application), str(archived_id)}.isdisjoint({a["id"] for a in listed})

    await set_tenant_context(db_session, organization_id)
    plan = await candidate_deletion_service.plan_legacy_cleanup(db_session, organization_id)
    by_kind = {item.kind: item for item in plan}
    assert len(plan) == 2
    whole = by_kind["soft_deleted_candidate"]
    assert whole.candidate_id == legacy_id
    assert whole.application_ids == [legacy_application]
    assert whole.archived_application_ids == []
    assert whole.related_counts["applications"] == 1 and whole.related_counts["resumes"] == 1
    # The resume and the apply flow's academic document; nothing else uses them.
    assert sorted(f.kind for f in whole.files) == ["academic_document", "resume"]
    assert not any(f.shared for f in whole.files)
    assert whole.blockers == []
    single = by_kind["archived_application"]
    assert (single.candidate_id, single.application_ids) == (active_id, [archived_id])
    files_by_kind = {f.kind: f for f in single.files}
    shared_file = files_by_kind["resume"]
    assert shared_file.shared is True  # the HR match still uses it -> kept
    assert files_by_kind["academic_document"].shared is False

    # The plan changed nothing.
    assert await _state(db_session, legacy_id) == legacy_before
    assert await _state(db_session, active_id) == active_before

    # The purge the script performs for each item.
    await candidate_deletion_service.delete_candidate(
        db_session,
        organization_id=organization_id,
        candidate_id=legacy_id,
        actor=None,
        reason="Legacy",
    )
    await candidate_deletion_service.purge_archived_application(
        db_session,
        organization_id=organization_id,
        application_id=archived_id,
        actor=None,
        reason="Legacy",
    )
    assert (await _state(db_session, legacy_id))["candidate_exists"] is False
    for file in _files(legacy_before):
        assert not await _exists(file)
    active_after = await _state(db_session, active_id)
    assert active_after["candidate_exists"] is True  # never removed by the purge
    assert active_after["application_ids"] == {matched}
    assert await _exists((shared_file.storage_provider, shared_file.storage_path))
    assert await candidate_deletion_service.plan_legacy_cleanup(db_session, organization_id) == []

    # Only archived applications are purged this way.
    with pytest.raises(ConflictError):
        await candidate_deletion_service.purge_archived_application(
            db_session,
            organization_id=organization_id,
            application_id=matched,
            actor=None,
            reason="Legacy",
        )


# --- file removal failures ---------------------------------------------------------------


async def test_a_failed_file_removal_is_logged_for_retry_without_personal_details(
    client: AsyncClient,
    db_session: AsyncSession,
    super_admin,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-file-retry")
    await _apply(client, ctx, "retry@example.com", full_name="Rory Retry")
    candidate_id = await _candidate_id(db_session, "retry@example.com")
    before = await _state(db_session, candidate_id)
    (file,) = _files(before)

    class _DownStorage:
        async def delete(self, storage_path: str) -> None:
            raise StorageError("retry@example.com: storage unavailable")

    monkeypatch.setattr(
        candidate_deletion_service, "get_resume_storage_for_provider", lambda _p: _DownStorage()
    )
    with caplog.at_level(logging.ERROR, logger="app.services.candidate_deletion_service"):
        response = await _delete_candidate(client, ctx["admin_headers"], candidate_id)
    monkeypatch.undo()

    assert response.status_code == 200, response.text  # the rows are gone regardless
    assert (await _state(db_session, candidate_id))["candidate_exists"] is False
    assert await _exists(file)
    (record,) = [
        r
        for r in caplog.records
        if getattr(r, "extra_fields", {}).get("event") == "candidate_file_cleanup_failed"
        and r.extra_fields["file_kind"] == "resume"  # type: ignore[attr-defined]
    ]
    fields = record.extra_fields  # type: ignore[attr-defined]
    assert fields["candidate_id"] == str(candidate_id)
    # Local storage paths are "<organization_id>/<uuid>.<ext>".
    assert file[1].startswith(f"{fields['organization_id']}/")
    assert (fields["storage_provider"], fields["storage_path"]) == file
    assert fields["file_kind"] == "resume"
    assert fields["error_type"] == "StorageError"
    logged = f"{record.getMessage()} {fields}".lower()
    for identifier in ("rory", "retry@example.com", phone_for("retry@example.com"), "resume.pdf"):
        assert identifier.lower() not in logged

    # The retry the log points at: safe, idempotent.
    org_id = uuid.UUID(fields["organization_id"])
    await set_tenant_context(db_session, org_id)
    retry = candidate_deletion_service.retry_file_removal
    kwargs = {"organization_id": org_id, "storage_provider": file[0], "storage_path": file[1]}
    assert await retry(db_session, execute=False, **kwargs) == "would_remove"
    assert await _exists(file)
    assert await retry(db_session, execute=True, **kwargs) == "removed"
    assert not await _exists(file)
    assert await retry(db_session, execute=True, **kwargs) == "already_missing"


async def test_a_retry_never_removes_a_file_a_row_still_references(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "cand-del-file-kept")
    await _apply(client, ctx, "kept@example.com", full_name="Kai Kept")
    candidate_id = await _candidate_id(db_session, "kept@example.com")
    (file,) = _files(await _state(db_session, candidate_id))
    async with rls_bypass(db_session):
        candidate = await db_session.get(Candidate, candidate_id)
        assert candidate is not None
        organization_id = candidate.organization_id
    await set_tenant_context(db_session, organization_id)
    outcome = await candidate_deletion_service.retry_file_removal(
        db_session,
        organization_id=organization_id,
        storage_provider=file[0],
        storage_path=file[1],
        execute=True,
    )
    assert outcome == "kept_referenced"
    assert await _exists(file)


# --- campus-drive roster: independent of candidate deletion ------------------------------


async def test_the_campus_drive_roster_entry_survives_candidate_deletion(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    """The roster is the college's student list, managed by HR on the drive
    page — not part of the candidate's application data. Deleting the
    candidate removes their application and its affiliation verification,
    never the roster entry."""
    ctx = await bootstrap_org(client, "cand-del-roster")
    job = await open_job(client, ctx)
    institution = await _institution(client, ctx)
    drive, token = await _active_drive(
        client,
        ctx,
        job,
        institution_id=institution["id"],
        affiliation_verification_method="STUDENT_LIST",
    )
    added = await client.post(
        f"/api/v1/recruiter/campus-drives/{drive['id']}/roster",
        json={"entries": [{"email": "rosa@example.com", "student_identifier": "CS21B007"}]},
        headers=ctx["headers"],
    )
    assert added.status_code == 200, added.text
    applied = await apply_to_campus_drive(client, token, email="rosa@example.com")
    assert applied.status_code == 201, applied.text
    candidate_id = await _candidate_id(db_session, "rosa@example.com")
    (application_id,) = (await _state(db_session, candidate_id))["application_ids"]

    response = await _delete_candidate(client, ctx["headers"], candidate_id)

    assert response.status_code == 200, response.text
    assert (await _state(db_session, candidate_id))["candidate_exists"] is False
    async with rls_bypass(db_session):
        db_session.expire_all()
        verifications = await db_session.scalar(
            select(func.count())
            .select_from(CampusAffiliationVerification)
            .where(CampusAffiliationVerification.application_id == application_id)
        )
        roster = list(
            await db_session.scalars(
                select(CampusDriveRosterEntry).where(
                    CampusDriveRosterEntry.campus_drive_id == uuid.UUID(drive["id"])
                )
            )
        )
    assert verifications == 0
    assert [(r.email, r.student_identifier) for r in roster] == [("rosa@example.com", "CS21B007")]
