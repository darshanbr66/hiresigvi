"""Deleting scholarship applications (docs/scholarships.md § 3a): HR's delete
hides an application, an Org Admin's removes it for good, and neither touches
anything else. Through the real API, checked against the database."""

import importlib.util
import uuid
from pathlib import Path
from typing import Any

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.config import get_settings
from app.db.rls import rls_bypass
from app.models.activity import Activity
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.lifecycle import FileCleanupTask
from app.models.notification import Notification
from app.models.program import (
    ProgramEnrollment,
    ProgramFundingRevision,
    ScholarshipDisbursement,
)
from app.models.resume import Resume
from app.models.scholarship import ScholarshipApplication
from app.services import activity_service, candidate_deletion_service
from tests.conftest import RecordingEmailProvider
from tests.org_setup import bootstrap_org, staff_headers
from tests.public_apply import _request_code_at
from tests.scholarship_setup import (
    HR_BASE,
    PUBLIC_BASE,
    apply,
    error_code,
    published_scholarship,
    set_status,
)
from tests.test_application_submission_location import _VERSIONS, _run_migration
from tests.test_program_funding_training import _legacy_approve, _selected
from tests.test_programs import _act

pytestmark = pytest.mark.usefixtures("super_admin")


@pytest.fixture(autouse=True)
def _temporary_resume_storage(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    recording_email: RecordingEmailProvider,
    otp_settings: Any,
) -> None:
    # One person applies more than once here: no wait between email codes.
    otp_settings(email_otp_resend_cooldown_seconds=0)
    monkeypatch.setattr(get_settings(), "resume_storage_dir", str(tmp_path))


def _url(s: dict, a: dict, suffix: str = "") -> str:
    return f"{HR_BASE}/{s['id']}/applications/{a['id']}{suffix}"


async def _purge(client: AsyncClient, headers: dict, s: dict, a: dict) -> int:
    return (await client.delete(_url(s, a, "/permanent"), headers=headers)).status_code


async def _listed(client: AsyncClient, headers: dict, s: dict, **params: Any) -> list[str]:
    response = await client.get(f"{HR_BASE}/{s['id']}/applications", params=params, headers=headers)
    assert response.status_code == 200, response.text
    return [row["id"] for row in response.json()]


async def _row(db: AsyncSession, model: type, row_id: str | uuid.UUID) -> dict | None:
    """The stored row, column by column, whatever the session has cached."""
    table = model.__table__
    async with rls_bypass(db):
        row = (
            await db.execute(select(table).where(table.c.id == uuid.UUID(str(row_id))))
        ).mappings().first()
    return dict(row) if row else None


async def _rows(db: AsyncSession, model: type, **where: Any) -> list[dict]:
    table = model.__table__
    async with rls_bypass(db):
        result = await db.execute(
            select(table).where(*(table.c[k] == v for k, v in where.items())).order_by(table.c.id)
        )
        return [dict(r) for r in result.mappings()]


def _files(tmp_path: Path) -> list[Path]:
    return sorted(p for p in tmp_path.rglob("*") if p.is_file())


async def _move(client: AsyncClient, headers: dict, s: dict, a: dict, *statuses: str) -> None:
    for status in statuses:
        moved = await client.post(_url(s, a, "/status"), json={"status": status}, headers=headers)
        assert moved.status_code == 200, moved.text


# --- a recruiter's delete ---


async def test_recruiter_delete_hides_the_application_and_keeps_everything(
    client: AsyncClient, db_session: AsyncSession, tmp_path: Path
) -> None:
    ctx = await bootstrap_org(client, "sad-soft")
    recruiter = await staff_headers(client, ctx, "RECRUITER")
    manager = await staff_headers(client, ctx, "HIRING_MANAGER")
    s = await published_scholarship(client, ctx["headers"])
    gone = await apply(client, s["id"], "asha@sad.dev")
    kept = await apply(client, s["id"], "ravi@sad.dev", full_name="Ravi Iyer")
    before = await _row(db_session, ScholarshipApplication, gone["id"])
    assert before is not None
    candidate = await _row(db_session, Candidate, before["candidate_id"])
    files = _files(tmp_path)

    response = await client.delete(_url(s, gone), headers=recruiter)
    assert response.status_code == 204, response.text

    # Out of every normal list and count, for everyone.
    for headers in (recruiter, manager, ctx["headers"]):
        assert await _listed(client, headers, s) == [kept["id"]]
        assert await _listed(client, headers, s, status="SUBMITTED") == [kept["id"]]
        detail = (await client.get(f"{HR_BASE}/{s['id']}", headers=headers)).json()
        assert detail["application_count"] == 1
        summaries = (await client.get(HR_BASE, headers=headers)).json()
        assert [x["application_count"] for x in summaries] == [1]

    # As far as the recruiter is concerned it no longer exists.
    for path in (_url(s, gone), _url(s, gone, "/resume"), f"{HR_BASE}/applications/{gone['id']}"):
        assert (await client.get(path, headers=recruiter)).status_code == 404
    moved = await client.post(
        _url(s, gone, "/status"), json={"status": "UNDER_REVIEW"}, headers=recruiter
    )
    assert moved.status_code == 404
    assert (await client.delete(_url(s, gone), headers=recruiter)).status_code == 404

    # Nothing stored changed but the deletion mark.
    after = await _row(db_session, ScholarshipApplication, gone["id"])
    assert after is not None and after["deleted_at"] is not None
    assert after["deleted_by_user_id"] is not None
    ignored = {"deleted_at", "deleted_by_user_id", "updated_at"}
    assert {k: v for k, v in after.items() if k not in ignored} == {
        k: v for k, v in before.items() if k not in ignored
    }
    assert await _row(db_session, Candidate, before["candidate_id"]) == candidate
    assert _files(tmp_path) == files

    # The Org Admin still finds it.
    assert await _listed(client, ctx["headers"], s, deleted="true") == [gone["id"]]
    opened = await client.get(_url(s, gone), headers=ctx["headers"])
    assert opened.status_code == 200 and opened.json()["deleted_at"] is not None
    assert (await client.get(_url(s, gone, "/resume"), headers=ctx["headers"])).status_code == 200


async def test_a_deleted_application_still_counts_as_the_applicants_one_application(
    client: AsyncClient,
) -> None:
    ctx = await bootstrap_org(client, "sad-reapply")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    assert (await client.delete(_url(s, a), headers=ctx["headers"])).status_code == 204

    base = f"{PUBLIC_BASE}/{s['id']}"
    _, code = await _request_code_at(client, base, "asha@sad.dev")
    again = await client.post(
        f"{base}/email-verification/verify", json={"email": "asha@sad.dev", "code": code}
    )
    assert again.status_code == 409 and error_code(again) == "already_applied"
    # The applicant's own private link is unaffected.
    status = await client.get(f"/api/v1/public/scholarship-applications/{a['tracking_token']}")
    assert status.status_code == 200 and status.json()["status"] == "SUBMITTED"

    # The scholarship can't be deleted from under it.
    assert (await set_status(client, ctx["headers"], s["id"], "CLOSED")).status_code == 200
    refused = await client.delete(f"{HR_BASE}/{s['id']}", headers=ctx["headers"])
    assert refused.status_code == 409 and error_code(refused) == "scholarship_delete_blocked"

    # Permanently deleted, it no longer stands in the way.
    assert await _purge(client, ctx["headers"], s, a) == 204
    link = await client.get(f"/api/v1/public/scholarship-applications/{a['tracking_token']}")
    assert link.status_code == 404
    assert (await client.delete(f"{HR_BASE}/{s['id']}", headers=ctx["headers"])).status_code == 204


# --- permanent deletion ---


@pytest.mark.parametrize("deleted_by_recruiter_first", [False, True])
async def test_org_admin_permanently_deletes_only_that_application(
    client: AsyncClient,
    db_session: AsyncSession,
    tmp_path: Path,
    deleted_by_recruiter_first: bool,
) -> None:
    ctx = await bootstrap_org(client, "sad-purge")
    recruiter = await staff_headers(client, ctx, "RECRUITER")
    s = await published_scholarship(client, ctx["headers"])
    other = await published_scholarship(client, ctx["headers"], title="Other Scholarship")
    gone = await apply(client, s["id"], "asha@sad.dev")
    same_person = await apply(client, other["id"], "asha@sad.dev")
    someone_else = await apply(client, s["id"], "ravi@sad.dev", full_name="Ravi Iyer")

    row = await _row(db_session, ScholarshipApplication, gone["id"])
    assert row is not None
    candidate = await _row(db_session, Candidate, row["candidate_id"])
    others = [
        await _row(db_session, ScholarshipApplication, a["id"]) for a in (same_person, someone_else)
    ]
    assert others[0] is not None and others[0]["candidate_id"] == row["candidate_id"]
    assert len(await _rows(db_session, Notification, related_entity_id=uuid.UUID(gone["id"]))) == 2

    if deleted_by_recruiter_first:
        assert (await client.delete(_url(s, gone), headers=recruiter)).status_code == 204
    response = await client.delete(_url(s, gone, "/permanent"), headers=ctx["headers"])
    assert response.status_code == 204, response.text

    assert await _row(db_session, ScholarshipApplication, gone["id"]) is None
    assert await _rows(db_session, Notification, related_entity_id=uuid.UUID(gone["id"])) == []
    assert await _listed(client, ctx["headers"], s, deleted="true") == []
    assert (await client.get(_url(s, gone), headers=ctx["headers"])).status_code == 404
    assert (
        await client.delete(_url(s, gone, "/permanent"), headers=ctx["headers"])
    ).status_code == 404

    # Only its own resume file went; everyone else's record is byte for byte the same.
    assert len(_files(tmp_path)) == 2
    assert await _row(db_session, Candidate, row["candidate_id"]) == candidate
    assert [
        await _row(db_session, ScholarshipApplication, a["id"]) for a in (same_person, someone_else)
    ] == others
    for scholarship, a in ((other, same_person), (s, someone_else)):
        resume = await client.get(_url(scholarship, a, "/resume"), headers=ctx["headers"])
        assert resume.status_code == 200 and resume.content.startswith(b"%PDF")


async def test_job_application_awards_and_disbursements_are_untouched(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """The same person also holds a program award with a paid disbursement."""
    ctx = await bootstrap_org(client, "sad-award")
    program, eid, app_id = await _selected(
        client, ctx, email="asha@sad.dev", funding_requires_independent_approval=False
    )
    await _legacy_approve(db_session, eid)
    paid = await _act(client, ctx, program["id"], eid, "disbursements",
                      {"amount": "20000", "status": "PAID", "paid_on": "2027-01-01"})
    assert paid.status_code == 200, paid.text

    s = await published_scholarship(client, ctx["headers"])
    # The same person: the profile already holds the mobile given to the program.
    job_application = await _row(db_session, Application, app_id)
    assert job_application is not None
    profile = await _row(db_session, Candidate, job_application["candidate_id"])
    assert profile is not None
    extra = {"phone": profile["phone"]} if profile["phone"] else {}
    a = await apply(client, s["id"], "asha@sad.dev", **extra)
    scholarship_row = await _row(db_session, ScholarshipApplication, a["id"])
    assert scholarship_row is not None
    assert scholarship_row["candidate_id"] == job_application["candidate_id"]

    async def snapshot() -> list:
        assert job_application is not None
        candidate_id = job_application["candidate_id"]
        return [
            await _row(db_session, Candidate, candidate_id),
            await _rows(db_session, Application, candidate_id=candidate_id),
            await _rows(db_session, Resume, candidate_id=candidate_id),
            await _row(db_session, ProgramEnrollment, eid),
            await _rows(db_session, ProgramFundingRevision, enrollment_id=uuid.UUID(eid)),
            await _rows(db_session, ScholarshipDisbursement, enrollment_id=uuid.UUID(eid)),
        ]

    before = await snapshot()
    assert before[1] and before[5]
    assert (await client.delete(_url(s, a), headers=ctx["headers"])).status_code == 204
    assert await snapshot() == before
    assert await _purge(client, ctx["headers"], s, a) == 204
    assert await snapshot() == before


async def test_a_selected_application_is_an_award_record_and_is_kept(
    client: AsyncClient, db_session: AsyncSession, tmp_path: Path
) -> None:
    ctx = await bootstrap_org(client, "sad-selected")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    await _move(client, ctx["headers"], s, a, "UNDER_REVIEW", "SHORTLISTED", "SELECTED")

    for _ in range(2):  # listed, then deleted from the list: kept either way
        refused = await client.delete(_url(s, a, "/permanent"), headers=ctx["headers"])
        assert refused.status_code == 409
        assert error_code(refused) == "scholarship_application_delete_blocked"
        assert "award records must be kept" in refused.json()["error"]["message"]
        row = await _row(db_session, ScholarshipApplication, a["id"])
        assert row is not None and row["status"] == "SELECTED"
        assert len(_files(tmp_path)) == 1
        await client.delete(_url(s, a), headers=ctx["headers"])

    # The advice in the message works, even once it has left the list.
    await _move(client, ctx["headers"], s, a, "UNDER_REVIEW")
    assert await _purge(client, ctx["headers"], s, a) == 204


async def test_a_record_that_refers_to_the_application_blocks_the_deletion(
    client: AsyncClient, db_session: AsyncSession, tmp_path: Path
) -> None:
    """Nothing refers to one today; a table added later is respected."""
    ctx = await bootstrap_org(client, "sad-fk")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    await db_session.execute(
        text(
            "CREATE TABLE test_award_record (application_id uuid NOT NULL "
            "REFERENCES scholarship_applications(id) ON DELETE RESTRICT)"
        )
    )
    await db_session.execute(
        text("INSERT INTO test_award_record VALUES (:id)"), {"id": uuid.UUID(a["id"])}
    )
    refused = await client.delete(_url(s, a, "/permanent"), headers=ctx["headers"])
    assert refused.status_code == 409
    assert "other records still refer to it" in refused.json()["error"]["message"]
    assert await _listed(client, ctx["headers"], s) == [a["id"]]
    assert len(_files(tmp_path)) == 1


# --- files ---


async def test_a_resume_another_record_uses_is_kept(
    client: AsyncClient, db_session: AsyncSession, tmp_path: Path
) -> None:
    ctx = await bootstrap_org(client, "sad-shared")
    s = await published_scholarship(client, ctx["headers"])
    other = await published_scholarship(client, ctx["headers"], title="Other Scholarship")
    first = await apply(client, s["id"], "asha@sad.dev")
    second = await apply(client, other["id"], "asha@sad.dev")
    row = await _row(db_session, ScholarshipApplication, first["id"])
    assert row is not None
    async with rls_bypass(db_session):
        await db_session.execute(
            text("UPDATE scholarship_applications SET resume_storage_path = :p WHERE id = :id"),
            {"p": row["resume_storage_path"], "id": uuid.UUID(second["id"])},
        )
    db_session.expire_all()
    files = _files(tmp_path)

    assert (
        await client.delete(_url(s, first, "/permanent"), headers=ctx["headers"])
    ).status_code == 204
    assert _files(tmp_path) == files
    resume = await client.get(_url(other, second, "/resume"), headers=ctx["headers"])
    assert resume.status_code == 200 and resume.content.startswith(b"%PDF")


async def test_a_file_that_cannot_be_removed_is_queued_for_retry(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = await bootstrap_org(client, "sad-cleanup")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    row = await _row(db_session, ScholarshipApplication, a["id"])
    assert row is not None

    def unavailable(_provider: str) -> None:
        raise OSError("storage unavailable")

    monkeypatch.setattr(candidate_deletion_service, "get_resume_storage_for_provider", unavailable)
    assert await _purge(client, ctx["headers"], s, a) == 204
    assert await _row(db_session, ScholarshipApplication, a["id"]) is None
    [task] = await _rows(db_session, FileCleanupTask, candidate_ref=row["candidate_id"])
    assert task["storage_path"] == row["resume_storage_path"]
    assert task["file_kind"] == "scholarship_resume" and task["status"] == "PENDING"


# --- who may delete ---


async def test_only_an_org_admin_deletes_permanently_and_only_hr_deletes_at_all(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ctx = await bootstrap_org(client, "sad-perms")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    recruiter = await staff_headers(client, ctx, "RECRUITER")

    assert (await client.delete(_url(s, a, "/permanent"), headers=recruiter)).status_code == 403
    for role in ("HIRING_MANAGER", "INTERVIEWER"):
        headers = await staff_headers(client, ctx, role)
        assert (await client.delete(_url(s, a), headers=headers)).status_code == 403
        assert (await client.delete(_url(s, a, "/permanent"), headers=headers)).status_code == 403
    for suffix in ("", "/permanent"):
        assert (await client.delete(_url(s, a, suffix))).status_code == 401
    # Nor may a recruiter see, or permanently remove, what was deleted.
    listing = await client.get(
        f"{HR_BASE}/{s['id']}/applications", params={"deleted": "true"}, headers=recruiter
    )
    assert listing.status_code == 403
    row = await _row(db_session, ScholarshipApplication, a["id"])
    assert row is not None and row["deleted_at"] is None

    assert (await client.delete(_url(s, a), headers=recruiter)).status_code == 204
    assert (await client.delete(_url(s, a, "/permanent"), headers=recruiter)).status_code == 403
    assert await _row(db_session, ScholarshipApplication, a["id"]) is not None


async def test_another_organization_or_scholarship_is_not_found(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ours = await bootstrap_org(client, "sad-tenant-a")
    theirs = await bootstrap_org(client, "sad-tenant-b", name="Beta Corp")
    s = await published_scholarship(client, ours["headers"])
    sibling = await published_scholarship(client, ours["headers"], title="Sibling")
    foreign = await published_scholarship(client, theirs["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")

    for suffix in ("", "/permanent"):
        for scholarship, headers in (
            (s, theirs["headers"]),  # another organization
            (foreign, theirs["headers"]),  # their scholarship, our application
            (sibling, ours["headers"]),  # the wrong scholarship of ours
        ):
            response = await client.delete(_url(scholarship, a, suffix), headers=headers)
            assert response.status_code == 404, response.text
    row = await _row(db_session, ScholarshipApplication, a["id"])
    assert row is not None and row["deleted_at"] is None


# --- audit and consistency ---


async def test_both_deletions_are_audited(client: AsyncClient, db_session: AsyncSession) -> None:
    ctx = await bootstrap_org(client, "sad-audit")
    recruiter = await staff_headers(client, ctx, "RECRUITER")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    assert (await client.delete(_url(s, a), headers=recruiter)).status_code == 204
    assert await _purge(client, ctx["headers"], s, a) == 204

    entries = {
        e["action"]: e
        for e in await _rows(db_session, Activity, entity_id=uuid.UUID(a["id"]))
        if "DELETED" in e["action"]
    }
    assert set(entries) == {
        "SCHOLARSHIP_APPLICATION_DELETED",
        "SCHOLARSHIP_APPLICATION_PERMANENTLY_DELETED",
    }
    soft = entries["SCHOLARSHIP_APPLICATION_DELETED"]
    hard = entries["SCHOLARSHIP_APPLICATION_PERMANENTLY_DELETED"]
    assert soft["actor_name"] == "Recruiter User" and hard["actor_name"] == "Acme Admin"
    for entry in (soft, hard):
        assert entry["actor_user_id"] is not None and entry["created_at"] is not None
        assert entry["entity_type"] == "scholarship_application"
        assert entry["entity_label"] == "Asha Student — Merit Scholarship"


@pytest.mark.parametrize("suffix", ["", "/permanent"])
async def test_a_failure_part_way_changes_nothing(
    client: AsyncClient,
    db_session: AsyncSession,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    suffix: str,
) -> None:
    ctx = await bootstrap_org(client, "sad-rollback")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    before = await _row(db_session, ScholarshipApplication, a["id"])
    app_id = uuid.UUID(a["id"])
    notifications = await _rows(db_session, Notification, related_entity_id=app_id)
    entries = len(await _rows(db_session, Activity, entity_id=app_id))
    assert notifications

    async def broken(*_: Any, **__: Any) -> None:
        raise RuntimeError("audit log unavailable")

    with monkeypatch.context() as patched:
        patched.setattr(activity_service, "record_activity", broken)
        failed = await client.delete(_url(s, a, suffix), headers=ctx["headers"])
    assert failed.status_code == 500

    assert await _row(db_session, ScholarshipApplication, a["id"]) == before
    assert await _rows(db_session, Notification, related_entity_id=app_id) == notifications
    assert len(await _rows(db_session, Activity, entity_id=app_id)) == entries
    assert len(_files(tmp_path)) == 1


async def test_deleting_the_candidate_later_redacts_the_scholarship_audit_trail(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """While the application exists the candidate can't be deleted; once it is
    gone they can, and their name leaves its audit entries too."""
    ctx = await bootstrap_org(client, "sad-redact")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    row = await _row(db_session, ScholarshipApplication, a["id"])
    assert row is not None
    assert await _purge(client, ctx["headers"], s, a) == 204
    deleted = await client.post(
        f"/api/v1/recruiter/candidates/{row['candidate_id']}/delete",
        json={"reason": "Requested by the candidate."},
        headers=ctx["headers"],
    )
    assert deleted.status_code == 200, deleted.text
    async with rls_bypass(db_session):
        naming = await db_session.scalar(
            select(func.count())
            .select_from(Activity)
            .where(
                Activity.entity_type == "scholarship_application",
                Activity.entity_id == uuid.UUID(a["id"]),
                (Activity.entity_label.contains("Asha Student"))
                | (Activity.description.contains("Asha Student")),
            )
        )
    assert naming == 0


async def test_the_public_page_is_unaffected(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sad-public")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")
    assert await _purge(client, ctx["headers"], s, a) == 204
    assert (await client.get(f"{PUBLIC_BASE}/{s['id']}")).status_code == 200


# --- the migration ---


async def test_the_migration_reverses_unless_a_deleted_application_would_reappear(
    client: AsyncClient, db_session: AsyncSession, db_connection: AsyncConnection
) -> None:
    path = _VERSIONS / "c6d7e8f9a0b1_scholarship_application_deletion.py"
    ctx = await bootstrap_org(client, "sad-migration")
    s = await published_scholarship(client, ctx["headers"])
    a = await apply(client, s["id"], "asha@sad.dev")

    await _run_migration(db_connection, path, "downgrade")
    await _run_migration(db_connection, path, "upgrade")
    row = await _row(db_session, ScholarshipApplication, a["id"])
    assert row is not None and row["deleted_at"] is None  # existing rows stay listed

    assert (await client.delete(_url(s, a), headers=ctx["headers"])).status_code == 204
    # Called directly: `_run_migration`'s cleanup would fail on the aborted
    # transaction and hide the refusal.
    spec = importlib.util.spec_from_file_location("scholarship_deletion_migration", path)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    def downgrade(connection: Any) -> None:
        with Operations.context(MigrationContext.configure(connection)):
            migration.downgrade()

    with pytest.raises(DBAPIError, match="Deleted scholarship applications exist"):
        async with db_connection.begin_nested():
            await db_connection.run_sync(downgrade)
    # Still in place, and the upgrade granted permanent deletion again.
    assert await _purge(client, ctx["headers"], s, a) == 204
