"""Pre-production validation of the Super Admin control center, beyond the
scenarios in test_platform_control_center.py: authorization on every admin
route, database-level tenant confinement, the admin rate limit, every
runtime switch (effect, audit, persistence across a restart), HMAC identity
matching, and reapply enforcement at submission time.
"""

import re
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.admin import deps as admin_deps
from app.core import calendar_reminders
from app.core.runtime_settings import (
    AUTO_RETRY_FILE_CLEANUP,
    BACKGROUND_PROCESSING,
    DEFINITIONS,
    SMTP_FALLBACK,
    SettingScope,
    get_platform_flag,
    refresh_platform_flags,
    reset_platform_flags,
)
from app.db.rls import rls_bypass, set_rls_bypass, set_tenant_context
from app.integrations import email as email_module
from app.integrations.email.fallback import FallbackEmailProvider
from app.integrations.email.resend_provider import ResendEmailProvider
from app.main import app
from app.models.candidate import Candidate
from app.models.lifecycle import CandidateLifecycleEvent, CandidateLifecycleIdentity
from app.services import candidate_lifecycle_service
from tests.public_apply import _org_base, apply_publicly, request_code, verify_email
from tests.test_platform_control_center import (  # noqa: F401 - _ai_matches is an autouse fixture
    ADMIN,
    _ai_matches,
    _apply,
    _counts,
    _delete,
    _identity,
    _set,
    _setup,
)

pytestmark = pytest.mark.asyncio


# --- authorization on every admin route ---------------------------------------------------


def _admin_routes() -> list[tuple[str, str]]:
    routes = []
    for path, operations in app.openapi()["paths"].items():
        if not path.startswith("/api/v1/admin"):
            continue
        concrete = re.sub(r"\{[^}]*(id)\}", str(uuid.uuid4()), path)
        concrete = re.sub(r"\{[^}]+\}", "x", concrete)
        routes.extend((method.upper(), concrete) for method in operations)
    return routes


async def test_every_admin_route_refuses_anonymous_callers_and_tenant_staff(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "val-authz")
    routes = _admin_routes()
    assert len(routes) >= 37  # the whole /api/v1/admin surface, not a sample

    for method, path in routes:
        anonymous = await client.request(method, path, json={})
        assert anonymous.status_code == 401, (method, path, anonymous.status_code)
        org_admin = await client.request(method, path, json={}, headers=ctx["admin_headers"])
        assert org_admin.status_code == 403, (method, path, org_admin.status_code)


async def test_no_admin_route_accepts_raw_sql_or_arbitrary_queries() -> None:
    for method, path in _admin_routes():
        assert not re.search(r"sql|query|execute|shell|command", path, re.I), (method, path)
    schemas = app.openapi()["components"]["schemas"]
    for name, schema in schemas.items():
        for field in schema.get("properties", {}):
            assert field.lower() not in {"sql", "statement", "raw_query"}, (name, field)


# --- database-level tenant confinement ---------------------------------------------------


async def test_organization_scope_is_enforced_by_postgres_rls(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    a = await _setup(client, "val-rls-a")
    b = await _setup(client, "val-rls-b")
    await _apply(client, a, "rls@example.com")
    org_a, org_b = uuid.UUID(a["org_id"]), uuid.UUID(b["org_id"])

    # Exactly what scope_to_organization does: bypass off, B's context on.
    await set_rls_bypass(db_session, enabled=False)
    await set_tenant_context(db_session, org_b)
    seen = await db_session.scalar(
        select(func.count(CandidateLifecycleIdentity.id)).where(
            CandidateLifecycleIdentity.organization_id == org_a
        )
    )
    events = await db_session.scalar(
        select(func.count(CandidateLifecycleEvent.id)).where(
            CandidateLifecycleEvent.organization_id == org_a
        )
    )
    assert (seen, events) == (0, 0)  # filtered by the database, not the query

    # And it can't write into another tenant either.
    with pytest.raises(DBAPIError):
        async with db_session.begin_nested():
            await db_session.execute(
                text(
                    "INSERT INTO candidate_lifecycle_identities "
                    "(organization_id, email_fingerprint, reference, fingerprint_key_version) "
                    "VALUES (:org, :fp, :ref, 1)"
                ),
                {"org": org_a, "fp": "f" * 64, "ref": "LC-RLSTEST1"},
            )


async def test_the_application_role_cannot_bypass_rls() -> None:
    from app.db.session import engine

    async with engine.connect() as connection:
        super_, bypass = (
            await connection.execute(
                text("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
            )
        ).one()
        forced = (
            await connection.execute(
                text(
                    "SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class "
                    "WHERE relname IN ('candidate_lifecycle_identities', "
                    "'candidate_lifecycle_events', 'file_cleanup_tasks', "
                    "'platform_settings', 'platform_audit_events')"
                )
            )
        ).scalar()
    assert (super_, bypass, forced) == (False, False, True)


# --- admin rate limit --------------------------------------------------------------------


async def test_admin_changes_are_rate_limited_per_account(
    client: AsyncClient, db_session: AsyncSession, super_admin, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = await _setup(client, "val-rate")
    settings = admin_deps.get_settings().model_copy(update={"admin_mutation_limit_per_minute": 2})
    monkeypatch.setattr(admin_deps, "get_settings", lambda: settings)
    admin_deps.mutation_limiter.cache_clear()

    url = f"{ADMIN}/settings/{BACKGROUND_PROCESSING}"
    assert (await client.put(url, json={"value": False}, headers=ctx["sa"])).status_code == 200
    assert (await client.put(url, json={"value": True}, headers=ctx["sa"])).status_code == 200
    refused = await client.put(url, json={"value": False}, headers=ctx["sa"])

    assert refused.status_code == 429
    assert refused.json()["error"]["code"] == "admin_rate_limited"
    assert 1 <= int(refused.headers["retry-after"]) <= 60
    assert get_platform_flag(BACKGROUND_PROCESSING) is True  # the refused change did nothing
    # Reads are not budgeted.
    assert (await client.get(f"{ADMIN}/settings", headers=ctx["sa"])).status_code == 200


# --- runtime switches --------------------------------------------------------------------


async def test_every_switch_is_audited_once_and_survives_an_api_restart(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "val-switches")
    assert len(DEFINITIONS) == 7
    flipped: dict[str, bool] = {}
    for key, definition in DEFINITIONS.items():
        org = definition.scope is SettingScope.ORGANIZATION
        state = await _set(client, ctx, key, not definition.default, org=org)
        assert state["value"] is (not definition.default)
        flipped[key] = not definition.default
        # Setting the same value again changes and records nothing.
        await _set(client, ctx, key, not definition.default, org=org)

    audit = await client.get(
        f"{ADMIN}/audit",
        params={"action": "SETTING_CHANGED", "limit": 100},
        headers=ctx["sa"],
    )
    entries = [e for e in audit.json() if e["actor_email"] == super_admin.email]
    assert sorted(e["target_id"] for e in entries) == sorted(DEFINITIONS)
    for entry in entries:
        assert entry["details"]["to"] is flipped[entry["target_id"]]
        assert entry["details"]["from"] is DEFINITIONS[entry["target_id"]].default

    # "Restart": a fresh process starts from defaults, then loads the
    # database (main.py lifespan / every background tick).
    reset_platform_flags()
    assert get_platform_flag(BACKGROUND_PROCESSING) is True
    await refresh_platform_flags(db_session)
    for key, definition in DEFINITIONS.items():
        if definition.scope is SettingScope.PLATFORM:
            assert get_platform_flag(key) is flipped[key], key
    listed = await client.get(
        f"{ADMIN}/settings", params={"organization_id": ctx["org_id"]}, headers=ctx["sa"]
    )
    assert {s["key"]: s["value"] for s in listed.json()} == flipped


async def test_a_rejected_switch_change_leaves_state_and_audit_untouched(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "val-reject")
    # Organization switch without an organization; unknown key; bad body.
    assert (
        await client.put(
            f"{ADMIN}/settings/lifecycle.auto_reapply_permission",
            json={"value": False},
            headers=ctx["sa"],
        )
    ).status_code == 422
    assert (
        await client.put(f"{ADMIN}/settings/nope", json={"value": True}, headers=ctx["sa"])
    ).status_code == 404
    assert (
        await client.put(
            f"{ADMIN}/settings/{SMTP_FALLBACK}", json={"value": "maybe"}, headers=ctx["sa"]
        )
    ).status_code == 422
    audit = await client.get(
        f"{ADMIN}/audit", params={"action": "SETTING_CHANGED"}, headers=ctx["sa"]
    )
    assert [e for e in audit.json() if e["actor_email"] == super_admin.email] == []
    assert get_platform_flag(SMTP_FALLBACK) is True


@asynccontextmanager
async def _same_session(db: AsyncSession) -> AsyncIterator[AsyncSession]:
    yield db


async def test_background_switches_stop_the_jobs_they_name(
    client: AsyncClient, db_session: AsyncSession, super_admin, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = await _setup(client, "val-jobs")
    monkeypatch.setattr(calendar_reminders, "AsyncSessionLocal", lambda: _same_session(db_session))
    stats = calendar_reminders.job_stats

    # Background processing off: every job is skipped — loaded from the
    # database by the tick itself, as another process would.
    await _set(client, ctx, BACKGROUND_PROCESSING, False, org=False)
    reset_platform_flags()
    runs, skipped = stats["calendar_reminders"].runs, stats["calendar_reminders"].skipped
    await calendar_reminders.tick()
    assert stats["calendar_reminders"].runs == runs
    assert stats["calendar_reminders"].skipped == skipped + 1

    # Background on, automatic cleanup retry off: reminders run, cleanup skipped.
    await _set(client, ctx, BACKGROUND_PROCESSING, True, org=False)
    await _set(client, ctx, AUTO_RETRY_FILE_CLEANUP, False, org=False)
    monkeypatch.setattr(calendar_reminders, "_tick", calendar_reminders._CLEANUP_EVERY_TICKS - 1)
    cleanup_runs, cleanup_skipped = (
        stats["file_cleanup_retry"].runs,
        stats["file_cleanup_retry"].skipped,
    )
    await calendar_reminders.tick()
    assert stats["calendar_reminders"].runs == runs + 1
    assert stats["file_cleanup_retry"].runs == cleanup_runs
    assert stats["file_cleanup_retry"].skipped == cleanup_skipped + 1

    # Both on: the cleanup job runs.
    await _set(client, ctx, AUTO_RETRY_FILE_CLEANUP, True, org=False)
    monkeypatch.setattr(calendar_reminders, "_tick", calendar_reminders._CLEANUP_EVERY_TICKS - 1)
    await calendar_reminders.tick()
    assert stats["file_cleanup_retry"].runs == cleanup_runs + 1


async def test_smtp_fallback_switch_decides_whether_smtp_backs_up_resend(
    client: AsyncClient, db_session: AsyncSession, super_admin, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = await _setup(client, "val-smtp")
    configured = email_module.get_settings().model_copy(
        update={
            "resend_api_key": "re_test_key_not_real",
            "email_from": "Test <noreply@example.com>",
            "smtp_host": "smtp.example.com",
            "smtp_port": 465,
            "smtp_username": "user@example.com",
            "smtp_password": "not-a-real-password",
            "smtp_from_email": "noreply@example.com",
            "smtp_use_ssl": True,
            "smtp_use_tls": False,
        }
    )
    configured = configured.model_validate(configured.model_dump())  # SecretStr coercion
    monkeypatch.setattr(email_module, "get_settings", lambda: configured)

    assert isinstance(email_module.get_email_provider(), FallbackEmailProvider)
    await _set(client, ctx, SMTP_FALLBACK, False, org=False)
    assert isinstance(email_module.get_email_provider(), ResendEmailProvider)
    status = await client.get(f"{ADMIN}/system/email", headers=ctx["sa"])
    assert status.json()["provider"]["fallback_enabled"] is False
    # Secrets are never part of the status.
    assert "re_test_key_not_real" not in status.text and "not-a-real-password" not in status.text


# --- HMAC identity -------------------------------------------------------------------------


def test_fingerprints_normalize_and_depend_on_the_secret_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fp = candidate_lifecycle_service.email_fingerprint
    assert fp("  Person@Example.COM ") == fp("person@example.com")
    assert fp("person@example.com") != fp("person2@example.com")
    assert len(fp("person@example.com")) == 64
    assert "person" not in fp("person@example.com")
    phone = candidate_lifecycle_service.phone_fingerprint
    assert phone("+91 98765 43210") == phone("+919876543210")
    assert phone(None) is None

    before = fp("person@example.com")
    other = candidate_lifecycle_service.get_settings().model_copy(
        update={"lifecycle_identity_hmac_key": "x" * 48}
    )
    other = other.model_validate(other.model_dump())
    monkeypatch.setattr(candidate_lifecycle_service, "get_settings", lambda: other)
    assert fp("person@example.com") != before


async def test_the_same_person_is_tracked_separately_in_each_organization(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    a = await _setup(client, "val-two-a")
    b = await _setup(client, "val-two-b")
    await _set(client, a, "lifecycle.auto_reapply_permission", False, org=True)
    email = "both@example.com"
    await _apply(client, a, email)
    await _apply(client, b, email)
    async with rls_bypass(db_session):
        in_a_id = await db_session.scalar(
            select(Candidate.id).where(
                Candidate.organization_id == uuid.UUID(a["org_id"]), Candidate.email == email
            )
        )
    deleted = await client.post(
        f"/api/v1/recruiter/candidates/{in_a_id}/delete",
        json={"reason": "Requested by the candidate."},
        headers=a["admin_headers"],
    )
    assert deleted.status_code == 200, deleted.text

    in_a, in_b = await _identity(client, a, email), await _identity(client, b, email)
    assert in_a["id"] != in_b["id"]
    assert (in_a["reapply_permission"], _counts(in_a)) == ("PENDING", (1, 1, 0, 0))
    assert (in_b["reapply_permission"], _counts(in_b)) == ("NONE", (1, 0, 0, 0))
    # Blocked in A (refused at the first step), while B is unaffected.
    blocked, _ = await request_code(client, a["slug"], email)
    assert blocked.status_code == 409, blocked.text
    assert (await _identity(client, b, email))["reapply_permission"] == "NONE"


# --- reapply enforcement through the whole apply flow -----------------------------------------


async def test_every_step_of_the_apply_flow_refuses_a_blocked_person(
    client: AsyncClient,
    db_session: AsyncSession,
    super_admin,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ctx = await _setup(client, "val-flow")
    await _set(client, ctx, "lifecycle.auto_reapply_permission", False, org=True)
    await _set(client, ctx, "reapply.cooldown_enforced", False, org=True)
    email = "flow@example.com"
    await _apply(client, ctx, email)
    # Obtained while the profile is still live:
    old_token = await verify_email(client, ctx["slug"], email)
    pending, pending_code = await request_code(client, ctx["slug"], email)
    assert pending.status_code == 202 and pending_code is not None
    await _delete(client, ctx, db_session, email)
    before = await _identity(client, ctx, email)
    assert (before["reapply_permission"], _counts(before)) == ("PENDING", (1, 1, 0, 0))

    # 1. Deletion revoked every outstanding verification of that email.
    stale = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email, token=old_token)
    assert stale.status_code == 422, stale.text
    assert stale.json()["error"]["code"] == "email_not_verified"
    late = await client.post(
        f"{_org_base(ctx['slug'])}/email-verification/verify",
        json={"email": email, "code": pending_code},
    )
    assert late.status_code in (409, 422), late.text

    # 2. A new code is refused outright.
    fresh, _ = await request_code(client, ctx["slug"], email)
    assert fresh.status_code == 409, fresh.text

    # 3. The submission guard on its own: let verification through (as if
    #    the earlier steps had been raced), and submission still refuses.
    real = candidate_lifecycle_service.find_blocking_identity

    async def only_at_submission(db, *, organization_id, email, phone):  # type: ignore[no-untyped-def]
        if phone is None:  # the request/verify steps look up by email only
            return None
        return await real(db, organization_id=organization_id, email=email, phone=phone)

    monkeypatch.setattr(candidate_lifecycle_service, "find_blocking_identity", only_at_submission)
    token = await verify_email(client, ctx["slug"], email)
    monkeypatch.setattr(candidate_lifecycle_service, "find_blocking_identity", real)
    refused = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email, token=token)

    assert refused.status_code == 409, refused.text
    after = await _identity(client, ctx, email)
    assert _counts(after) == (1, 1, 0, 0)  # nothing counted for a refused attempt
    assert after["reapply_permission"] == "PENDING"
    assert after["profile_exists"] is False  # no profile was created
    async with rls_bypass(db_session):
        kinds = [
            str(k)
            for k in await db_session.scalars(
                select(CandidateLifecycleEvent.event_type).where(
                    CandidateLifecycleEvent.identity_id == uuid.UUID(after["id"])
                )
            )
        ]
    assert "REAPPLY_BLOCKED" in kinds
