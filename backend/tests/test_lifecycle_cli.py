"""`python -m app.cli backfill-lifecycle` and `purge-lifecycle-retention`
(app/cli.py), run against this test's rolled-back transaction through the
commands' injectable session factory — the same code path an operator runs,
with every per-organization commit turned into a savepoint release.
"""

import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import cli
from app.db.rls import rls_bypass
from app.models.candidate import Candidate
from app.models.lifecycle import (
    CandidateLifecycleEvent,
    CandidateLifecycleIdentity,
    LifecycleEventType,
    ReapplyPermission,
)
from app.services import candidate_lifecycle_service
from app.services.candidate_lifecycle_service import RETENTION_PURGE_SETTING, email_fingerprint
from app.services.reapply_service import add_months
from tests.test_platform_control_center import _apply, _delete, _setup

pytestmark = pytest.mark.asyncio

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


def _sessions(db: AsyncSession) -> Callable[[], AbstractAsyncContextManager[AsyncSession]]:
    @asynccontextmanager
    async def factory() -> AsyncIterator[AsyncSession]:
        yield db

    return factory


async def _identity(db: AsyncSession, org_id: str, email: str) -> CandidateLifecycleIdentity | None:
    async with rls_bypass(db):
        return await db.scalar(
            select(CandidateLifecycleIdentity)
            .where(
                CandidateLifecycleIdentity.organization_id == uuid.UUID(org_id),
                CandidateLifecycleIdentity.email_fingerprint == email_fingerprint(email),
            )
            .execution_options(populate_existing=True)
        )


async def _identity_count(db: AsyncSession, org_id: str) -> int:
    async with rls_bypass(db):
        return int(
            await db.scalar(
                select(func.count(CandidateLifecycleIdentity.id)).where(
                    CandidateLifecycleIdentity.organization_id == uuid.UUID(org_id)
                )
            )
            or 0
        )


async def _event_count(db: AsyncSession, identity_id: uuid.UUID) -> int:
    async with rls_bypass(db):
        return int(
            await db.scalar(
                select(func.count(CandidateLifecycleEvent.id)).where(
                    CandidateLifecycleEvent.identity_id == identity_id
                )
            )
            or 0
        )


async def _forget_lifecycle(db: AsyncSession, org_id: str) -> None:
    """Makes the organization look like it predates lifecycle tracking:
    candidates and applications stay, lifecycle rows go (through the same
    flag the retention purge uses — nothing else may delete events)."""
    async with rls_bypass(db):
        await db.execute(text(f"SELECT set_config('{RETENTION_PURGE_SETTING}', 'on', true)"))
        await db.execute(
            text("DELETE FROM candidate_lifecycle_identities WHERE organization_id = :org"),
            {"org": uuid.UUID(org_id)},
        )
        await db.execute(text(f"SELECT set_config('{RETENTION_PURGE_SETTING}', 'off', true)"))
    await db.commit()


async def _add_candidate(client: AsyncClient, ctx: dict, email: str) -> None:
    """Recruiter-added: a candidate with no application, hence no lifecycle."""
    response = await client.post(
        "/api/v1/recruiter/candidates",
        json={"email": email, "full_name": "Recruiter Added"},
        headers=ctx["admin_headers"],
    )
    assert response.status_code == 201, response.text


async def _age(db: AsyncSession, identity_id: uuid.UUID, last_event_at: datetime) -> None:
    async with rls_bypass(db):
        await db.execute(
            update(CandidateLifecycleIdentity)
            .where(CandidateLifecycleIdentity.id == identity_id)
            .values(last_event_at=last_event_at)
        )
    await db.commit()


# --- backfill-lifecycle ------------------------------------------------------------------


async def test_backfill_seeds_missing_records_from_existing_applications_and_is_idempotent(
    client: AsyncClient, db_session: AsyncSession, super_admin, capsys
) -> None:
    ctx = await _setup(client, "cli-backfill")
    await _apply(client, ctx, "early@example.com")
    await _forget_lifecycle(db_session, ctx["org_id"])
    await _add_candidate(client, ctx, "added@example.com")
    assert await _identity_count(db_session, ctx["org_id"]) == 0

    first = await cli.backfill_lifecycle("cli-backfill", session_factory=_sessions(db_session))

    assert first == {"cli-backfill": 2}
    early = await _identity(db_session, ctx["org_id"], "early@example.com")
    added = await _identity(db_session, ctx["org_id"], "added@example.com")
    assert early is not None and added is not None
    # Seeded from the application that already existed.
    assert (early.total_applications, early.total_deletions, early.total_reapplications) == (
        1,
        0,
        0,
    )
    assert early.current_candidate_id is not None
    async with rls_bypass(db_session):
        kinds = list(
            await db_session.scalars(
                select(CandidateLifecycleEvent.event_type).where(
                    CandidateLifecycleEvent.identity_id == early.id
                )
            )
        )
    assert kinds == [LifecycleEventType.LIFECYCLE_BACKFILLED]
    # No application → a record with nothing counted, and no event.
    assert added.total_applications == 0
    assert await _event_count(db_session, added.id) == 0
    assert "cli-backfill: created or linked 2 lifecycle record(s)." in capsys.readouterr().out

    events_before = await _event_count(db_session, early.id)
    second = await cli.backfill_lifecycle("cli-backfill", session_factory=_sessions(db_session))

    assert second == {"cli-backfill": 0}
    assert await _identity_count(db_session, ctx["org_id"]) == 2
    assert await _event_count(db_session, early.id) == events_before


async def test_backfill_only_touches_the_named_organization(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    one = await _setup(client, "cli-only-one")
    two = await _setup(client, "cli-only-two")
    await _add_candidate(client, one, "one@example.com")
    await _add_candidate(client, two, "two@example.com")

    result = await cli.backfill_lifecycle(" CLI-Only-One ", session_factory=_sessions(db_session))

    assert result == {"cli-only-one": 1}
    assert await _identity(db_session, one["org_id"], "one@example.com") is not None
    assert await _identity(db_session, two["org_id"], "two@example.com") is None


async def test_backfill_refuses_an_unknown_organization_and_changes_nothing(
    client: AsyncClient, db_session: AsyncSession, super_admin, capsys
) -> None:
    ctx = await _setup(client, "cli-known")
    await _add_candidate(client, ctx, "waiting@example.com")

    with pytest.raises(SystemExit) as exit_info:
        await cli.backfill_lifecycle("no-such-org", session_factory=_sessions(db_session))

    assert exit_info.value.code == 1
    assert "'no-such-org' was not found" in capsys.readouterr().err
    assert await _identity_count(db_session, ctx["org_id"]) == 0


async def test_backfill_relinks_a_returning_person_instead_of_duplicating_them(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    """A deleted person whom HR later adds again by hand: the backfill
    links the new profile to their existing lifecycle — one record, history
    and counters intact — never a second record for the same person."""
    ctx = await _setup(client, "cli-relink")
    await _apply(client, ctx, "back@example.com")
    await _delete(client, ctx, db_session, "back@example.com")
    before = await _identity(db_session, ctx["org_id"], "back@example.com")
    assert before is not None and before.current_candidate_id is None
    counters = (
        before.total_applications,
        before.total_deletions,
        before.total_reapply_permissions_granted,
    )
    events = await _event_count(db_session, before.id)

    await _add_candidate(client, ctx, "back@example.com")
    result = await cli.backfill_lifecycle("cli-relink", session_factory=_sessions(db_session))

    assert result == {"cli-relink": 1}
    assert await _identity_count(db_session, ctx["org_id"]) == 1
    after = await _identity(db_session, ctx["org_id"], "back@example.com")
    assert after is not None and after.id == before.id
    async with rls_bypass(db_session):
        live = await db_session.scalar(
            select(Candidate.id).where(Candidate.email == "back@example.com")
        )
    assert after.current_candidate_id == live
    assert (
        after.total_applications,
        after.total_deletions,
        after.total_reapply_permissions_granted,
    ) == counters
    assert await _event_count(db_session, after.id) == events
    # Re-running is a no-op.
    assert await cli.backfill_lifecycle("cli-relink", session_factory=_sessions(db_session)) == {
        "cli-relink": 0
    }


async def test_backfill_failure_in_one_organization_rolls_back_only_that_one(
    client: AsyncClient,
    db_session: AsyncSession,
    super_admin,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    bad = await _setup(client, "cli-fail-a")
    good = await _setup(client, "cli-fail-b")
    await _add_candidate(client, bad, "bad@example.com")
    await _add_candidate(client, good, "good@example.com")
    real = candidate_lifecycle_service.backfill_organization

    async def failing(db: AsyncSession, organization_id: uuid.UUID) -> int:
        created = await real(db, organization_id)  # real work first, then fail
        if str(organization_id) == bad["org_id"]:
            raise RuntimeError("simulated failure")
        return created

    monkeypatch.setattr(candidate_lifecycle_service, "backfill_organization", failing)

    with pytest.raises(SystemExit) as exit_info:
        await cli.backfill_lifecycle(None, session_factory=_sessions(db_session))

    assert exit_info.value.code == 1
    assert "cli-fail-a: failed (RuntimeError); nothing changed there." in capsys.readouterr().err
    assert await _identity(db_session, bad["org_id"], "bad@example.com") is None
    assert await _identity(db_session, good["org_id"], "good@example.com") is not None


async def test_backfill_never_deletes_or_relabels_legacy_soft_deleted_candidates(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "cli-legacy")
    await _add_candidate(client, ctx, "legacy@example.com")
    async with rls_bypass(db_session):
        await db_session.execute(
            update(Candidate)
            .where(Candidate.email == "legacy@example.com")
            .values(deleted_at=datetime.now(UTC))
        )
    await db_session.commit()

    result = await cli.backfill_lifecycle("cli-legacy", session_factory=_sessions(db_session))

    async with rls_bypass(db_session):
        legacy = await db_session.scalar(
            select(Candidate).where(Candidate.email == "legacy@example.com")
        )
    assert legacy is not None and legacy.deleted_at is not None  # untouched
    # Not a live profile, so no record claims it is one.
    assert result == {"cli-legacy": 0}
    assert await _identity(db_session, ctx["org_id"], "legacy@example.com") is None


# --- purge-lifecycle-retention -----------------------------------------------------------


async def _deleted_person(
    client: AsyncClient, ctx: dict, db: AsyncSession, email: str
) -> uuid.UUID:
    await _apply(client, ctx, email)
    await _delete(client, ctx, db, email)
    identity = await _identity(db, ctx["org_id"], email)
    assert identity is not None and identity.current_candidate_id is None
    return identity.id


async def test_retention_dry_run_reports_without_removing_and_execute_is_idempotent(
    client: AsyncClient, db_session: AsyncSession, super_admin, capsys
) -> None:
    ctx = await _setup(client, "cli-retention")
    identity_id = await _deleted_person(client, ctx, db_session, "old@example.com")
    await _age(db_session, identity_id, add_months(NOW, -40))
    assert await _event_count(db_session, identity_id) > 0

    dry = await cli.purge_lifecycle_retention(False, session_factory=_sessions(db_session), now=NOW)

    assert dry["cli-retention"] == 1
    assert "cli-retention: would remove 1 expired lifecycle record(s)." in capsys.readouterr().out
    assert await _identity(db_session, ctx["org_id"], "old@example.com") is not None
    assert await _event_count(db_session, identity_id) > 0

    executed = await cli.purge_lifecycle_retention(
        True, session_factory=_sessions(db_session), now=NOW
    )

    assert executed["cli-retention"] == 1
    assert await _identity(db_session, ctx["org_id"], "old@example.com") is None
    assert await _event_count(db_session, identity_id) == 0

    again = await cli.purge_lifecycle_retention(
        True, session_factory=_sessions(db_session), now=NOW
    )
    assert again["cli-retention"] == 0


async def test_retention_boundary_and_live_profiles(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    """Older than the cutoff: removed. Exactly at it, or newer: kept. A
    record whose candidate still exists: kept however old."""
    ctx = await _setup(client, "cli-boundary")
    cutoff = add_months(NOW, -36)
    expired = await _deleted_person(client, ctx, db_session, "expired@example.com")
    at_cutoff = await _deleted_person(client, ctx, db_session, "edge@example.com")
    recent = await _deleted_person(client, ctx, db_session, "recent@example.com")
    await _apply(client, ctx, "live@example.com")
    live = await _identity(db_session, ctx["org_id"], "live@example.com")
    assert live is not None
    await _age(db_session, expired, cutoff - timedelta(seconds=1))
    await _age(db_session, at_cutoff, cutoff)
    await _age(db_session, recent, cutoff + timedelta(days=1))
    await _age(db_session, live.id, add_months(NOW, -60))

    result = await cli.purge_lifecycle_retention(
        True, session_factory=_sessions(db_session), now=NOW
    )

    assert result["cli-boundary"] == 1
    assert await _identity(db_session, ctx["org_id"], "expired@example.com") is None
    for email in ("edge@example.com", "recent@example.com", "live@example.com"):
        assert await _identity(db_session, ctx["org_id"], email) is not None, email


async def test_retention_failure_leaves_the_organization_untouched(
    client: AsyncClient,
    db_session: AsyncSession,
    super_admin,
    monkeypatch: pytest.MonkeyPatch,
    capsys,
) -> None:
    ctx = await _setup(client, "cli-retention-fail")
    identity_id = await _deleted_person(client, ctx, db_session, "kept@example.com")
    await _age(db_session, identity_id, add_months(NOW, -40))
    real = candidate_lifecycle_service.purge_expired

    async def failing(db: AsyncSession, organization_id: uuid.UUID, **kw: object) -> int:
        removed = await real(db, organization_id, **kw)  # type: ignore[arg-type]
        if str(organization_id) == ctx["org_id"]:
            raise RuntimeError("simulated failure")
        return removed

    monkeypatch.setattr(candidate_lifecycle_service, "purge_expired", failing)

    with pytest.raises(SystemExit) as exit_info:
        await cli.purge_lifecycle_retention(True, session_factory=_sessions(db_session), now=NOW)

    assert exit_info.value.code == 1
    assert "cli-retention-fail: failed (RuntimeError)" in capsys.readouterr().err
    assert await _identity(db_session, ctx["org_id"], "kept@example.com") is not None
    assert await _event_count(db_session, identity_id) > 0


async def test_retention_purges_an_expired_record_whatever_its_permission(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    """A record still awaiting permission is purged on age like any other —
    retention is about how long personal-data-free history is kept, not a
    decision about the person."""
    ctx = await _setup(client, "cli-pending")
    identity_id = await _deleted_person(client, ctx, db_session, "pending@example.com")
    async with rls_bypass(db_session):
        await db_session.execute(
            update(CandidateLifecycleIdentity)
            .where(CandidateLifecycleIdentity.id == identity_id)
            .values(reapply_permission=ReapplyPermission.PENDING)
        )
    await _age(db_session, identity_id, add_months(NOW, -37))

    result = await cli.purge_lifecycle_retention(
        True, session_factory=_sessions(db_session), now=NOW
    )

    assert result["cli-pending"] == 1
