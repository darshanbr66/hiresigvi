"""Super Admin control center (app/api/v1/admin/control_center.py,
app/api/v1/admin/lifecycle.py) and the candidate lifecycle it manages
(app/services/candidate_lifecycle_service.py).

Every scenario goes through the real HTTP flows: self-service applications
(verified email, stored resume, stubbed AI verdict), HR deletion, and the
control center's own endpoints.
"""

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError
from app.db.rls import rls_bypass
from app.integrations.storage import StorageError
from app.models.candidate import Candidate
from app.models.lifecycle import CandidateLifecycleEvent, FileCleanupTask
from app.services import (
    candidate_deletion_service,
    candidate_lifecycle_service,
    screening_service,
)
from tests.conftest import SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, login
from tests.org_setup import staff_headers
from tests.public_apply import _org_base, apply_publicly, phone_for, request_code
from tests.test_candidate_intake import _StubScreeningProvider
from tests.test_public_applications import _bootstrap_org_with_open_job

pytestmark = pytest.mark.asyncio

ADMIN = "/api/v1/admin"


@pytest.fixture(autouse=True)
def _ai_matches(monkeypatch: pytest.MonkeyPatch, otp_settings) -> None:
    provider = _StubScreeningProvider("MATCH")
    monkeypatch.setattr(screening_service, "get_llm_provider", lambda: provider)
    otp_settings(email_otp_resend_cooldown_seconds=0, email_otp_max_sends_per_hour=50)


# --- helpers -----------------------------------------------------------------------------


async def _super(client: AsyncClient) -> dict:
    tokens = await login(client, email=SUPER_ADMIN_EMAIL, password=SUPER_ADMIN_PASSWORD)
    return {"Authorization": f"Bearer {tokens['access_token']}"}


async def _org_id(client: AsyncClient, sa: dict, slug: str) -> str:
    response = await client.get(f"{ADMIN}/organizations/by-slug/{slug}", headers=sa)
    assert response.status_code == 200, response.text
    return response.json()["id"]


async def _setup(client: AsyncClient, slug: str) -> dict:
    ctx = await _bootstrap_org_with_open_job(client, slug)
    ctx["sa"] = await _super(client)
    ctx["org_id"] = await _org_id(client, ctx["sa"], slug)
    return ctx


async def _apply(client: AsyncClient, ctx: dict, email: str, **kw: Any) -> None:
    response = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email, **kw)
    assert response.status_code == 201, response.text


async def _candidate_id(db: AsyncSession, email: str) -> uuid.UUID:
    async with rls_bypass(db):
        candidate_id = await db.scalar(select(Candidate.id).where(Candidate.email == email))
    assert candidate_id is not None
    return candidate_id


async def _delete(client: AsyncClient, ctx: dict, db: AsyncSession, email: str) -> None:
    candidate_id = await _candidate_id(db, email)
    response = await client.post(
        f"/api/v1/recruiter/candidates/{candidate_id}/delete",
        json={"reason": "Requested by the candidate."},
        headers=ctx["admin_headers"],
    )
    assert response.status_code == 200, response.text


async def _identity(client: AsyncClient, ctx: dict, email: str) -> dict:
    response = await client.post(
        f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/identities/search",
        json={"email": email},
        headers=ctx["sa"],
    )
    assert response.status_code == 200, response.text
    (identity,) = response.json()
    return identity


def _counts(identity: dict) -> tuple[int, int, int, int]:
    return (
        identity["total_applications"],
        identity["total_deletions"],
        identity["total_reapplications"],
        identity["total_reapply_permissions_granted"],
    )


async def _set(client: AsyncClient, ctx: dict, key: str, value: bool, *, org: bool) -> dict:
    body: dict[str, Any] = {"value": value}
    if org:
        body["organization_id"] = ctx["org_id"]
    response = await client.put(f"{ADMIN}/settings/{key}", json=body, headers=ctx["sa"])
    assert response.status_code == 200, response.text
    return response.json()


async def _events(client: AsyncClient, ctx: dict, identity_id: str) -> list[dict]:
    response = await client.get(
        f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/identities/{identity_id}",
        headers=ctx["sa"],
    )
    assert response.status_code == 200, response.text
    return response.json()["events"]


# --- 1-7, 16: counters across apply/delete cycles ----------------------------------------


async def test_lifecycle_counters_follow_repeated_apply_and_delete_cycles(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-cycles")
    email = "cycle@example.com"

    await _apply(client, ctx, email, full_name="Casey Cycle")
    assert _counts(await _identity(client, ctx, email)) == (1, 0, 0, 0)

    await _delete(client, ctx, db_session, email)
    identity = await _identity(client, ctx, email)
    assert _counts(identity) == (1, 1, 0, 1)
    assert identity["reapply_permission"] == "GRANTED"
    assert identity["profile_exists"] is False

    await _apply(client, ctx, email, full_name="Casey Cycle")  # same verified identity
    identity = await _identity(client, ctx, email)
    assert _counts(identity) == (2, 1, 1, 1)
    assert identity["reapply_permission"] == "USED"

    await _delete(client, ctx, db_session, email)
    assert _counts(await _identity(client, ctx, email)) == (2, 2, 1, 2)

    await _apply(client, ctx, email, full_name="Casey Cycle")
    identity = await _identity(client, ctx, email)
    assert _counts(identity) == (3, 2, 2, 2)

    # 16: the history survived both deletions, append-only and in order.
    types = [e["event_type"] for e in reversed(await _events(client, ctx, identity["id"]))]
    assert types == [
        "APPLICATION_SUBMITTED",
        "CANDIDATE_DELETED",
        "REAPPLY_PERMISSION_GRANTED",
        "REAPPLICATION_SUBMITTED",
        "CANDIDATE_DELETED",
        "REAPPLY_PERMISSION_GRANTED",
        "REAPPLICATION_SUBMITTED",
    ]


async def test_retained_lifecycle_history_holds_no_personal_data(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-no-pii")
    email = "private.person@example.com"
    await _apply(client, ctx, email, full_name="Priya Private")
    await _delete(client, ctx, db_session, email)

    async with rls_bypass(db_session):
        dumped = " ".join(
            str(row)
            for row in (
                await db_session.execute(
                    text(
                        "SELECT row_to_json(i)::text FROM candidate_lifecycle_identities i "
                        "UNION ALL SELECT row_to_json(e)::text FROM candidate_lifecycle_events e"
                    )
                )
            ).scalars()
        ).lower()
    for identifier in (email, "priya", phone_for(email), phone_for(email).lstrip("+")):
        assert identifier.lower() not in dumped
    identity = await _identity(client, ctx, email)
    # A browser only ever sees a short prefix of the fingerprint.
    assert len(identity["fingerprint_prefix"]) == 8
    assert "email_fingerprint" not in identity


async def test_lifecycle_events_are_append_only(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-append-only")
    await _apply(client, ctx, "append@example.com")
    async with rls_bypass(db_session):
        event_id = await db_session.scalar(select(CandidateLifecycleEvent.id).limit(1))
        with pytest.raises(DBAPIError, match="append-only"):
            async with db_session.begin_nested():
                await db_session.execute(
                    text("UPDATE candidate_lifecycle_events SET outcome = 'FAILURE' WHERE id = :id"),
                    {"id": event_id},
                )
        with pytest.raises(DBAPIError, match="append-only"):
            async with db_session.begin_nested():
                await db_session.execute(
                    text("DELETE FROM candidate_lifecycle_events WHERE id = :id"), {"id": event_id}
                )


# --- 8, 9: manual grant and revocation -----------------------------------------------------


async def test_without_automatic_permission_a_deleted_person_needs_a_manual_grant(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-manual-grant")
    await _set(client, ctx, "lifecycle.auto_reapply_permission", False, org=True)
    email = "manual@example.com"
    await _apply(client, ctx, email)
    await _delete(client, ctx, db_session, email)

    identity = await _identity(client, ctx, email)
    assert identity["reapply_permission"] == "PENDING"
    assert _counts(identity) == (1, 1, 0, 0)

    # Refused at the first step — by email, and by mobile number alone.
    response, _ = await request_code(client, ctx["slug"], email)
    assert response.status_code == 409
    early = await client.post(
        f"{_org_base(ctx['slug'])}/applicant-status",
        json={"phone": phone_for(email), "job_id": ctx["job_id"]},
    )
    assert early.status_code == 200, early.text
    assert early.json()["already_applied"] is True

    grant = await client.post(
        f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/identities/{identity['id']}/grant",
        headers=ctx["sa"],
    )
    assert grant.status_code == 200, grant.text
    assert grant.json()["changed"] is True
    assert grant.json()["identity"]["reapply_permission"] == "GRANTED"
    # Idempotent: a second click changes and counts nothing (18).
    again = await client.post(
        f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/identities/{identity['id']}/grant",
        headers=ctx["sa"],
    )
    assert again.json()["changed"] is False
    assert _counts(again.json()["identity"]) == (1, 1, 0, 1)

    await _apply(client, ctx, email)
    assert _counts(await _identity(client, ctx, email)) == (2, 1, 1, 1)


async def test_revoking_a_grant_blocks_the_person_again(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-revoke")
    email = "revoked@example.com"
    await _apply(client, ctx, email)
    await _delete(client, ctx, db_session, email)
    identity = await _identity(client, ctx, email)
    assert identity["reapply_permission"] == "GRANTED"

    base = f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/identities/{identity['id']}"
    revoked = await client.post(f"{base}/revoke", headers=ctx["sa"])
    assert revoked.status_code == 200, revoked.text
    assert revoked.json()["identity"]["reapply_permission"] == "REVOKED"
    response, _ = await request_code(client, ctx["slug"], email)
    assert response.status_code == 409

    history = await _events(client, ctx, identity["id"])
    revocation = next(e for e in history if e["event_type"] == "REAPPLY_PERMISSION_REVOKED")
    assert revocation["actor_type"] == "SUPER_ADMIN"
    assert revocation["actor_email"] == SUPER_ADMIN_EMAIL
    audit = (await client.get(f"{ADMIN}/audit?action=REAPPLY_PERMISSION_REVOKED", headers=ctx["sa"])).json()
    assert audit and audit[0]["target_id"] == identity["reference"]

    # Re-granted: may apply again.
    assert (await client.post(f"{base}/grant", headers=ctx["sa"])).status_code == 200
    await _apply(client, ctx, email)


# --- 10: cooldown override ---------------------------------------------------------------


async def test_early_reapply_for_a_live_candidate_needs_the_developer_override(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-override")
    email = "window@example.com"
    await _apply(client, ctx, email)
    identity = await _identity(client, ctx, email)
    grant_url = f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/identities/{identity['id']}/grant"

    refused = await client.post(grant_url, headers=ctx["sa"])
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "developer_override_disabled"

    # HR can never reach the control center's grant.
    assert (await client.post(grant_url, headers=ctx["admin_headers"])).status_code == 403

    await _set(client, ctx, "reapply.developer_override", True, org=False)
    granted = await client.post(grant_url, headers=ctx["sa"])
    assert granted.status_code == 200, granted.text
    assert granted.json()["identity"]["reapply_permission"] == "GRANTED"


async def test_cooldown_switch_lifts_the_reapply_window_for_one_organization(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-cooldown")
    email = "cooldown@example.com"
    await _apply(client, ctx, email)
    candidate_id = await _candidate_id(db_session, email)
    status_url = f"/api/v1/recruiter/candidates/{candidate_id}/reapply-status"
    assert (await client.get(status_url, headers=ctx["admin_headers"])).json()["can_self_apply_now"] is False
    await _set(client, ctx, "reapply.cooldown_enforced", False, org=True)
    assert (await client.get(status_url, headers=ctx["admin_headers"])).json()["can_self_apply_now"] is True


# --- 11, 12: authorization and organization isolation ------------------------------------


async def test_control_center_is_super_admin_only(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-authz")
    recruiter = await staff_headers(client, {"slug": ctx["slug"], "headers": ctx["admin_headers"]}, "RECRUITER")
    paths = [
        ("GET", f"{ADMIN}/overview"),
        ("GET", f"{ADMIN}/users"),
        ("GET", f"{ADMIN}/audit"),
        ("GET", f"{ADMIN}/system/database"),
        ("GET", f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/totals"),
        ("PUT", f"{ADMIN}/settings/platform.maintenance_mode"),
    ]
    for method, path in paths:
        body = {"value": True} if method == "PUT" else None
        assert (await client.request(method, path, json=body)).status_code == 401, path
        for headers in (ctx["admin_headers"], recruiter):
            response = await client.request(method, path, json=body, headers=headers)
            assert response.status_code == 403, (path, response.text)
    assert (await client.get(f"{ADMIN}/overview", headers=ctx["sa"])).status_code == 200


async def test_lifecycle_records_are_scoped_to_the_selected_organization(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    a = await _setup(client, "lc-iso-a")
    b = await _setup(client, "lc-iso-b")
    await _apply(client, a, "isolated@example.com")
    identity = await _identity(client, a, "isolated@example.com")

    # Org B's scope never sees org A's record — by id, by email or in totals.
    other = f"{ADMIN}/organizations/{b['org_id']}/lifecycle"
    assert (await client.get(f"{other}/identities/{identity['id']}", headers=a["sa"])).status_code == 404
    assert (
        await client.post(f"{other}/identities/{identity['id']}/grant", headers=a["sa"])
    ).status_code == 404
    found = await client.post(
        f"{other}/identities/search", json={"email": "isolated@example.com"}, headers=a["sa"]
    )
    assert found.json() == []
    assert (await client.get(f"{other}/totals", headers=a["sa"])).json()["total_applications"] == 0


# --- 14, 15: file cleanup ------------------------------------------------------------------


async def test_a_failed_file_cleanup_is_tracked_and_retried_safely(
    client: AsyncClient,
    db_session: AsyncSession,
    super_admin,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ctx = await _setup(client, "lc-cleanup")
    email = "cleanup@example.com"
    await _apply(client, ctx, email)

    class _DownStorage:
        async def delete(self, storage_path: str) -> None:
            raise StorageError("unavailable")

    real = candidate_deletion_service.get_resume_storage_for_provider
    monkeypatch.setattr(
        candidate_deletion_service, "get_resume_storage_for_provider", lambda _p: _DownStorage()
    )
    await _delete(client, ctx, db_session, email)
    monkeypatch.setattr(candidate_deletion_service, "get_resume_storage_for_provider", real)

    base = f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle"
    tasks = (await client.get(f"{base}/cleanup-tasks?status=PENDING", headers=ctx["sa"])).json()
    # The resume and the apply flow's academic document.
    assert sorted(t["file_kind"] for t in tasks) == ["academic_document", "resume"]
    assert {t["last_error_type"] for t in tasks} == {"StorageError"}
    identity = await _identity(client, ctx, email)
    failed = [e for e in await _events(client, ctx, identity["id"]) if e["event_type"] == "FILE_CLEANUP_FAILED"]
    assert len(failed) == 2
    # The failed file removals never touched the counters.
    assert _counts(identity) == (1, 1, 0, 1)

    for task in tasks:
        retried = await client.post(f"{base}/cleanup-tasks/{task['id']}/retry", headers=ctx["sa"])
        assert retried.status_code == 200, retried.text
        assert retried.json()["outcome"] == "removed"
        assert retried.json()["task"]["status"] == "RESOLVED"
        # Repeating it is harmless: nothing happens to a resolved task.
        again = await client.post(f"{base}/cleanup-tasks/{task['id']}/retry", headers=ctx["sa"])
        assert again.json()["task"]["attempts"] == retried.json()["task"]["attempts"]
    assert (await client.get(f"{base}/cleanup-tasks?status=PENDING", headers=ctx["sa"])).json() == []


async def test_a_cleanup_retry_keeps_a_file_another_row_still_references(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-cleanup-shared")
    await _apply(client, ctx, "shared@example.com")
    candidate_id = await _candidate_id(db_session, "shared@example.com")
    async with rls_bypass(db_session):
        from app.models.resume import Resume

        resume = await db_session.scalar(select(Resume).where(Resume.candidate_id == candidate_id))
        assert resume is not None
        task = FileCleanupTask(
            organization_id=uuid.UUID(ctx["org_id"]),
            storage_provider=resume.storage_provider,
            storage_path=resume.storage_path,
            file_kind="resume",
        )
        db_session.add(task)
        await db_session.flush()
    response = await client.post(
        f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/cleanup-tasks/{task.id}/retry",
        headers=ctx["sa"],
    )
    assert response.json()["outcome"] == "kept_referenced"


# --- 17, 18: failures and duplicates -------------------------------------------------------


async def test_a_refused_deletion_changes_no_counter_and_is_recorded(
    client: AsyncClient,
    db_session: AsyncSession,
    super_admin,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ctx = await _setup(client, "lc-refused")
    email = "refused@example.com"
    await _apply(client, ctx, email)

    async def _blocked(*_a: Any, **_k: Any) -> None:
        raise ConflictError("Program records must be kept.", code="program_records_exist")

    monkeypatch.setattr(candidate_deletion_service, "_purge_applications", _blocked)
    candidate_id = await _candidate_id(db_session, email)
    response = await client.post(
        f"/api/v1/recruiter/candidates/{candidate_id}/delete",
        json={"reason": "Duplicate."},
        headers=ctx["admin_headers"],
    )
    assert response.status_code == 409
    identity = await _identity(client, ctx, email)
    assert _counts(identity) == (1, 0, 0, 0)
    assert identity["profile_exists"] is True
    failed = [e for e in await _events(client, ctx, identity["id"]) if e["event_type"] == "DELETION_FAILED"]
    assert failed and failed[0]["details"]["error_code"] == "program_records_exist"


async def test_replaying_an_application_hook_never_counts_twice(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-replay")
    await _apply(client, ctx, "replay@example.com")
    candidate_id = await _candidate_id(db_session, "replay@example.com")
    async with rls_bypass(db_session):
        from app.models.application import Application

        candidate = await db_session.get(Candidate, candidate_id)
        application = await db_session.scalar(
            select(Application).where(Application.candidate_id == candidate_id)
        )
        assert candidate is not None and application is not None
        await candidate_lifecycle_service.record_application(
            db_session, application=application, candidate=candidate, actor_user_id=None
        )
    assert _counts(await _identity(client, ctx, "replay@example.com")) == (1, 0, 0, 0)


# --- 19: settings ------------------------------------------------------------------------


async def test_settings_persist_and_are_audited_once(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-settings")
    changed = await _set(client, ctx, "lifecycle.auto_reapply_permission", False, org=True)
    assert changed["value"] is False and changed["is_default"] is False
    await _set(client, ctx, "lifecycle.auto_reapply_permission", False, org=True)  # no-op
    listed = (await client.get(f"{ADMIN}/settings?organization_id={ctx['org_id']}", headers=ctx["sa"])).json()
    assert next(s for s in listed if s["key"] == "lifecycle.auto_reapply_permission")["value"] is False
    audit = (await client.get(f"{ADMIN}/audit?action=SETTING_CHANGED", headers=ctx["sa"])).json()
    assert len(audit) == 1 and audit[0]["details"] == {
        "key": "lifecycle.auto_reapply_permission",
        "from": True,
        "to": False,
    }
    # An organization switch needs an organization; unknown keys don't exist.
    missing = await client.put(
        f"{ADMIN}/settings/lifecycle.auto_reapply_permission", json={"value": True}, headers=ctx["sa"]
    )
    assert missing.status_code == 422
    unknown = await client.put(f"{ADMIN}/settings/no.such.switch", json={"value": True}, headers=ctx["sa"])
    assert unknown.status_code == 404


async def test_maintenance_mode_closes_public_and_staff_apis_but_not_the_control_center(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-maintenance")
    await _set(client, ctx, "platform.maintenance_mode", True, org=False)
    public = await client.get(f"/api/v1/public/organizations/{ctx['slug']}/jobs")
    assert public.status_code == 503 and public.json()["error"]["code"] == "maintenance_mode"
    assert (await client.get("/api/v1/recruiter/jobs", headers=ctx["admin_headers"])).status_code == 503
    # Sign-in and the control center keep working, so it can be switched off.
    assert (await _super(client))["Authorization"]
    assert (await client.get(f"{ADMIN}/overview", headers=ctx["sa"])).status_code == 200
    await _set(client, ctx, "platform.maintenance_mode", False, org=False)
    assert (await client.get("/api/v1/recruiter/jobs", headers=ctx["admin_headers"])).status_code == 200


# --- organizations and accounts ----------------------------------------------------------


async def test_suspending_an_organization_closes_its_access_until_reactivated(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lc-suspend")
    url = f"{ADMIN}/organizations/{ctx['org_id']}/status"
    assert (await client.post(url, json={"status": "SUSPENDED"}, headers=ctx["sa"])).status_code == 200

    assert (await client.get("/api/v1/recruiter/jobs", headers=ctx["admin_headers"])).status_code == 403
    login_response = await client.post(
        "/api/v1/recruiter/auth/login",
        json={"email": f"admin@{ctx['slug']}.dev", "password": "AcmeAdminPass1"},
    )
    assert login_response.status_code == 403
    assert login_response.json()["error"]["code"] == "organization_suspended"
    assert (await client.get(f"/api/v1/public/organizations/{ctx['slug']}/jobs")).status_code == 404
    # The control center still finds it by slug.
    assert (await client.get(f"{ADMIN}/organizations/by-slug/{ctx['slug']}", headers=ctx["sa"])).status_code == 200

    assert (await client.post(url, json={"status": "ACTIVE"}, headers=ctx["sa"])).status_code == 200
    assert (await client.get(f"/api/v1/public/organizations/{ctx['slug']}/jobs")).status_code == 200


async def test_the_last_super_admin_cannot_be_deactivated(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    sa = await _super(client)
    admins = (await client.get(f"{ADMIN}/users?super_admins_only=true&is_active=true", headers=sa)).json()
    own = next(u for u in admins if u["email"] == SUPER_ADMIN_EMAIL)
    response = await client.post(f"{ADMIN}/users/{own['id']}/status", json={"active": False}, headers=sa)
    assert response.status_code == 409
    assert response.json()["error"]["code"] in ("own_account", "last_super_admin")


async def test_super_admin_logins_are_audited(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    failed = await client.post(
        "/api/v1/recruiter/auth/login", json={"email": SUPER_ADMIN_EMAIL, "password": "wrong-password"}
    )
    assert failed.status_code == 401
    sa = await _super(client)
    actions = [e["action"] for e in (await client.get(f"{ADMIN}/audit", headers=sa)).json()]
    assert "SUPER_ADMIN_LOGIN" in actions
    assert "SUPER_ADMIN_LOGIN_FAILED" in actions


async def test_diagnostics_never_expose_credentials(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    from app.core.config import get_settings

    settings = get_settings()
    sa = await _super(client)
    for path in ("system/database", "system/storage", "system/backups", "system/jobs", "system/email", "overview"):
        response = await client.get(f"{ADMIN}/{path}", headers=sa)
        assert response.status_code == 200, (path, response.text)
        body = response.text
        # Names of missing settings may appear ("smtp_password"); values never.
        assert "mongodb://" not in body and "mongodb+srv://" not in body
        assert settings.jwt_secret_key not in body
        for secret in (settings.smtp_password, settings.resend_api_key):
            value = secret.get_secret_value() if hasattr(secret, "get_secret_value") else secret
            if value:
                assert value not in body
    database = (await client.get(f"{ADMIN}/system/database", headers=sa)).json()
    assert database["connected"] is True and database["migrations_up_to_date"] is True
    backups = (await client.get(f"{ADMIN}/system/backups", headers=sa)).json()
    assert backups["state"] in ("not_configured", "missing")
