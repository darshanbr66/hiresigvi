"""Legacy candidate recovery (app/services/legacy_recovery_service.py).

A "legacy" profile is one archived by the earlier soft-delete: the
candidate row and its applications still exist, with `deleted_at` set, and
no lifecycle record (it predates lifecycle tracking). Fixtures create such a
profile through the real apply flow, then archive it the way the old
soft-delete did. All names and addresses are synthetic.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.rls import rls_bypass
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.lifecycle import CandidateLifecycleEvent, CandidateLifecycleIdentity
from app.services import candidate_deletion_service, candidate_lifecycle_service
from app.services.candidate_lifecycle_service import RETENTION_PURGE_SETTING
from tests.public_apply import _org_base, apply_publicly, phone_for, request_code, verify_email
from tests.test_platform_control_center import (  # noqa: F401 - _ai_matches is an autouse fixture
    ADMIN,
    _ai_matches,
    _apply,
    _setup,
)

pytestmark = pytest.mark.asyncio

ARCHIVED_AT = datetime(2026, 10, 30, 10, 0, tzinfo=UTC)


# --- helpers -----------------------------------------------------------------------------


async def _legacy(
    client: AsyncClient,
    ctx: dict,
    db: AsyncSession,
    email: str,
    *,
    full_name: str = "Legacy Person",
    keep_lifecycle: bool = False,
) -> uuid.UUID:
    """A profile with one application, archived like the earlier
    soft-delete did (deleted_at set, nothing removed). Without
    `keep_lifecycle` its lifecycle rows are removed too, as for anyone
    archived before lifecycle tracking existed."""
    await _apply(client, ctx, email, full_name=full_name)
    async with rls_bypass(db):
        candidate_id = await db.scalar(
            select(Candidate.id).where(
                Candidate.organization_id == uuid.UUID(ctx["org_id"]), Candidate.email == email
            )
        )
        assert candidate_id is not None
        await db.execute(
            update(Candidate).where(Candidate.id == candidate_id).values(deleted_at=ARCHIVED_AT)
        )
        if not keep_lifecycle:
            await db.execute(text(f"SELECT set_config('{RETENTION_PURGE_SETTING}', 'on', true)"))
            await db.execute(
                text(
                    "DELETE FROM candidate_lifecycle_identities "
                    "WHERE organization_id = :org AND current_candidate_id = :cid"
                ),
                {"org": uuid.UUID(ctx["org_id"]), "cid": candidate_id},
            )
            await db.execute(text(f"SELECT set_config('{RETENTION_PURGE_SETTING}', 'off', true)"))
    await db.commit()
    return candidate_id


def _base(ctx: dict) -> str:
    return f"{ADMIN}/organizations/{ctx['org_id']}/lifecycle/legacy-candidates"


async def _list(client: AsyncClient, ctx: dict) -> list[dict]:
    response = await client.get(_base(ctx), headers=ctx["sa"])
    assert response.status_code == 200, response.text
    return response.json()


async def _grant(client: AsyncClient, ctx: dict, candidate_id: uuid.UUID) -> dict:
    response = await client.post(f"{_base(ctx)}/{candidate_id}/grant", headers=ctx["sa"])
    assert response.status_code == 200, response.text
    return response.json()


async def _revoke(client: AsyncClient, ctx: dict, candidate_id: uuid.UUID) -> dict:
    response = await client.post(f"{_base(ctx)}/{candidate_id}/revoke", headers=ctx["sa"])
    assert response.status_code == 200, response.text
    return response.json()


def _counts(identity: dict) -> tuple[int, int, int, int]:
    return (
        identity["total_applications"],
        identity["total_deletions"],
        identity["total_reapplications"],
        identity["total_reapply_permissions_granted"],
    )


async def _profiles(db: AsyncSession, org_id: str, email: str) -> list[Candidate]:
    """The person's profiles: archived ones first, then live, oldest first.
    `created_at` alone can't order them: it is the transaction's start time,
    and a test creates every profile inside one transaction, so the two
    profiles of a returning person tie and come back in arbitrary order."""
    async with rls_bypass(db):
        return list(
            await db.scalars(
                select(Candidate)
                .where(Candidate.organization_id == uuid.UUID(org_id), Candidate.email == email)
                .order_by(Candidate.deleted_at.is_(None), Candidate.created_at, Candidate.id)
                .execution_options(populate_existing=True)
            )
        )


async def _applications(db: AsyncSession, candidate_id: uuid.UUID) -> int:
    async with rls_bypass(db):
        return int(
            await db.scalar(
                select(func.count(Application.id)).where(Application.candidate_id == candidate_id)
            )
            or 0
        )


async def _events(db: AsyncSession, identity_id: str) -> list[CandidateLifecycleEvent]:
    async with rls_bypass(db):
        return list(
            await db.scalars(
                select(CandidateLifecycleEvent)
                .where(CandidateLifecycleEvent.identity_id == uuid.UUID(identity_id))
                .order_by(CandidateLifecycleEvent.occurred_at)
            )
        )


async def _audit(client: AsyncClient, ctx: dict, action: str) -> list[dict]:
    response = await client.get(
        f"{ADMIN}/audit", params={"action": action, "limit": 100}, headers=ctx["sa"]
    )
    assert response.status_code == 200, response.text
    return [e for e in response.json() if e["organization_id"] == ctx["org_id"]]


# --- discovery -----------------------------------------------------------------------------


async def test_archived_profiles_are_listed_read_only_with_their_details(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-list")
    legacy_id = await _legacy(client, ctx, db_session, "old.one@example.com", full_name="Asha Old")
    await _apply(client, ctx, "live.one@example.com")  # live: not legacy

    items = await _list(client, ctx)

    assert [i["candidate_id"] for i in items] == [str(legacy_id)]
    (item,) = items
    assert item["full_name"] == "Asha Old"
    assert datetime.fromisoformat(item["deleted_at"]) == ARCHIVED_AT
    assert item["application_count"] == 1
    assert item["reapply_permission"] == "PENDING"
    assert item["eligibility"] == "eligible"
    assert item["identity"] is None
    # Listing creates nothing.
    async with rls_bypass(db_session):
        assert (
            await db_session.scalar(
                select(func.count(CandidateLifecycleIdentity.id)).where(
                    CandidateLifecycleIdentity.legacy_candidate_id == legacy_id
                )
            )
            == 0
        )


async def test_legacy_recovery_is_super_admin_only(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-authz")
    legacy_id = await _legacy(client, ctx, db_session, "authz@example.com")
    for method, path in (
        ("GET", _base(ctx)),
        ("POST", f"{_base(ctx)}/{legacy_id}/grant"),
        ("POST", f"{_base(ctx)}/{legacy_id}/revoke"),
    ):
        assert (await client.request(method, path)).status_code == 401
        staff = await client.request(method, path, headers=ctx["admin_headers"])
        assert staff.status_code == 403


# --- without permission ----------------------------------------------------------------------


async def test_without_permission_the_person_is_refused_at_every_step(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-blocked")
    email = "blocked.legacy@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email)

    code_request, _ = await request_code(client, ctx["slug"], email)
    assert code_request.status_code == 409, code_request.text
    by_phone = await client.post(
        f"{_org_base(ctx['slug'])}/applicant-status",
        json={"phone": phone_for(email), "job_id": ctx["job_id"]},
    )
    assert by_phone.json()["already_applied"] is True

    profiles = await _profiles(db_session, ctx["org_id"], email)
    assert [p.id for p in profiles] == [legacy_id]
    assert profiles[0].deleted_at == ARCHIVED_AT


# --- grant / revoke ----------------------------------------------------------------------------


async def test_grant_counts_the_legacy_history_once_and_is_recorded(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-grant")
    legacy_id = await _legacy(client, ctx, db_session, "granted@example.com")

    result = await _grant(client, ctx, legacy_id)

    assert result["changed"] is True
    identity = result["identity"]
    # One archived application, its deletion, one grant.
    assert _counts(identity) == (1, 1, 0, 1)
    assert identity["reapply_permission"] == "GRANTED"
    assert identity["legacy_candidate_id"] == str(legacy_id)
    assert identity["current_candidate_id"] is None
    assert identity["profile_exists"] is False

    events = await _events(db_session, identity["id"])
    assert [e.event_type for e in events] == ["LIFECYCLE_BACKFILLED", "REAPPLY_PERMISSION_GRANTED"]
    assert events[0].details["legacy_soft_deleted"] is True
    assert events[1].candidate_ref == legacy_id
    assert events[1].details["legacy_recovery"] is True
    assert events[1].actor_user_id == super_admin.id

    (audit,) = await _audit(client, ctx, "REAPPLY_PERMISSION_GRANTED")
    assert audit["actor_email"] == super_admin.email
    assert audit["target_id"] == identity["reference"]
    assert audit["details"]["legacy_candidate_id"] == str(legacy_id)

    # Idempotent: a second grant changes and counts nothing.
    again = await _grant(client, ctx, legacy_id)
    assert again["changed"] is False
    assert _counts(again["identity"]) == (1, 1, 0, 1)
    assert len(await _audit(client, ctx, "REAPPLY_PERMISSION_GRANTED")) == 1
    (item,) = await _list(client, ctx)
    assert item["reapply_permission"] == "GRANTED"
    # The archived profile itself is untouched.
    (profile,) = await _profiles(db_session, ctx["org_id"], "granted@example.com")
    assert profile.id == legacy_id and profile.deleted_at == ARCHIVED_AT


async def test_revoking_refuses_the_person_again_even_with_a_code_from_before(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-revoke")
    email = "revoked@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email)
    await _grant(client, ctx, legacy_id)
    token = await verify_email(client, ctx["slug"], email)  # allowed while granted

    result = await _revoke(client, ctx, legacy_id)

    assert result["changed"] is True
    assert result["identity"]["reapply_permission"] == "REVOKED"
    assert _counts(result["identity"]) == (1, 1, 0, 1)
    refused = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email, token=token)
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "reapply_not_permitted"
    fresh, _ = await request_code(client, ctx["slug"], email)
    assert fresh.status_code == 409
    assert [p.id for p in await _profiles(db_session, ctx["org_id"], email)] == [legacy_id]

    kinds = [e.event_type for e in await _events(db_session, result["identity"]["id"])]
    assert kinds[-2:] == ["REAPPLY_PERMISSION_REVOKED", "REAPPLY_BLOCKED"]
    (audit,) = await _audit(client, ctx, "REAPPLY_PERMISSION_REVOKED")
    assert audit["details"]["legacy_candidate_id"] == str(legacy_id)


async def test_revoking_without_a_record_changes_nothing(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-revoke-none")
    legacy_id = await _legacy(client, ctx, db_session, "never@example.com")
    response = await client.post(f"{_base(ctx)}/{legacy_id}/revoke", headers=ctx["sa"])
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "nothing_to_revoke"


# --- returning with permission -------------------------------------------------------------


async def test_with_permission_the_person_returns_as_a_new_profile_and_the_archive_stays(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-return")
    email = "returning@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email, full_name="Ravi Return")
    await _grant(client, ctx, legacy_id)

    # Same email and mobile number as the archived profile.
    response = await apply_publicly(
        client, ctx["slug"], ctx["job_id"], email=email, full_name="Ravi Return"
    )
    assert response.status_code == 201, response.text

    archived, live = await _profiles(db_session, ctx["org_id"], email)
    assert archived.id == legacy_id
    assert archived.deleted_at == ARCHIVED_AT  # never revived
    assert await _applications(db_session, legacy_id) == 1  # history kept
    assert live.deleted_at is None and live.id != legacy_id
    assert live.phone == archived.phone == phone_for(email)
    assert await _applications(db_session, live.id) == 1

    (item,) = await _list(client, ctx)
    assert item["eligibility"] == "recovered"
    assert item["reapply_permission"] == "USED"
    identity = item["identity"]
    assert _counts(identity) == (2, 1, 1, 1)
    assert identity["current_candidate_id"] == str(live.id)
    assert identity["legacy_candidate_id"] == str(legacy_id)
    kinds = [e.event_type for e in await _events(db_session, identity["id"])]
    assert kinds == [
        "LIFECYCLE_BACKFILLED",
        "REAPPLY_PERMISSION_GRANTED",
        "REAPPLICATION_SUBMITTED",
    ]

    # No second profile and no duplicate application: the same job again
    # is refused, and the live profile is the one the flow now finds.
    again, _ = await request_code(client, ctx["slug"], email)
    assert again.status_code == 409, again.text
    assert again.json()["error"]["code"] == "already_applied"
    assert len(await _profiles(db_session, ctx["org_id"], email)) == 2
    assert await _applications(db_session, live.id) == 1
    # A grant is spent: granting again is refused, the person is back.
    regrant = await client.post(f"{_base(ctx)}/{legacy_id}/grant", headers=ctx["sa"])
    assert regrant.status_code == 409
    assert regrant.json()["error"]["code"] == "already_recovered"


async def test_a_returning_person_may_change_their_mobile_number(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-new-phone")
    email = "newphone@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email)
    await _grant(client, ctx, legacy_id)

    response = await apply_publicly(
        client, ctx["slug"], ctx["job_id"], email=email, phone="+919000000123"
    )

    assert response.status_code == 201, response.text
    _, live = await _profiles(db_session, ctx["org_id"], email)
    assert live.phone == "+919000000123"


# --- duplicate email / mobile ------------------------------------------------------------------


async def test_duplicate_mobile_numbers_are_still_refused(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-dup-phone")
    email = "dup.legacy@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email)
    await _apply(client, ctx, "someone.else@example.com")
    await _grant(client, ctx, legacy_id)

    # The returning person can't take a live profile's mobile number…
    taken = await apply_publicly(
        client,
        ctx["slug"],
        ctx["job_id"],
        email=email,
        phone=phone_for("someone.else@example.com"),
    )
    assert taken.status_code == 409, taken.text
    # …and nobody else can use the archived profile's number, granted or not.
    other = await apply_publicly(
        client, ctx["slug"], ctx["job_id"], email="impostor@example.com", phone=phone_for(email)
    )
    assert other.status_code == 409, other.text
    assert [p.id for p in await _profiles(db_session, ctx["org_id"], email)] == [legacy_id]
    assert await _profiles(db_session, ctx["org_id"], "impostor@example.com") == []


async def test_live_profiles_stay_unique_per_email_and_mobile(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-unique")
    email = "unique@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email)
    await _grant(client, ctx, legacy_id)
    assert (
        await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    ).status_code == 201

    # The database refuses a second live profile with that email or mobile.
    org = uuid.UUID(ctx["org_id"])
    async with rls_bypass(db_session):
        for values in (
            {"email": email, "phone": None},
            {"email": "other.unique@example.com", "phone": phone_for(email)},
        ):
            with pytest.raises(IntegrityError):
                async with db_session.begin_nested():
                    db_session.add(
                        Candidate(organization_id=org, full_name="Second", languages=[], **values)
                    )
                    await db_session.flush()
    # Staff can't add one either.
    added = await client.post(
        "/api/v1/recruiter/candidates",
        json={"email": email, "full_name": "Second Copy"},
        headers=ctx["admin_headers"],
    )
    assert added.status_code == 409


async def test_staff_cannot_add_a_profile_over_an_unrecovered_archive(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-staff")
    email = "staff.legacy@example.com"
    await _legacy(client, ctx, db_session, email)
    added = await client.post(
        "/api/v1/recruiter/candidates",
        json={"email": email, "full_name": "Staff Re-add"},
        headers=ctx["admin_headers"],
    )
    assert added.status_code == 409


# --- organization isolation ---------------------------------------------------------------------


async def test_legacy_recovery_is_confined_to_its_organization(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    a = await _setup(client, "lg-iso-a")
    b = await _setup(client, "lg-iso-b")
    email = "two.orgs@example.com"
    legacy_a = await _legacy(client, a, db_session, email)

    assert await _list(client, b) == []
    for action in ("grant", "revoke"):
        crossed = await client.post(f"{_base(b)}/{legacy_a}/{action}", headers=a["sa"])
        assert crossed.status_code == 404, crossed.text

    await _grant(client, a, legacy_a)
    # A grant in A lets the person back into A only; B never knew them and
    # treats them as a new applicant regardless.
    assert (await apply_publicly(client, b["slug"], b["job_id"], email=email)).status_code == 201
    async with rls_bypass(db_session):
        in_b = await db_session.scalar(
            select(CandidateLifecycleIdentity).where(
                CandidateLifecycleIdentity.organization_id == uuid.UUID(b["org_id"])
            )
        )
    assert in_b is not None and in_b.legacy_candidate_id is None
    assert in_b.reapply_permission == "NONE"


# --- history, repairs, later purge ----------------------------------------------------------------


async def test_a_record_an_earlier_backfill_linked_as_live_is_repaired_not_double_counted(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-repair")
    email = "mislinked@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email, keep_lifecycle=True)

    (item,) = await _list(client, ctx)
    assert (item["eligibility"], item["reapply_permission"]) == ("eligible", "PENDING")

    identity = (await _grant(client, ctx, legacy_id))["identity"]

    assert identity["current_candidate_id"] is None
    assert identity["legacy_candidate_id"] == str(legacy_id)
    assert _counts(identity) == (1, 1, 0, 1)  # the application counted once
    assert identity["reapply_permission"] == "GRANTED"


async def test_purging_the_archive_later_keeps_the_returned_person_linked(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    """The normal deletion policy, applied explicitly later
    (scripts/purge_legacy_soft_deleted.py → delete_candidate): the archived
    rows go, the person's new profile and lifecycle stay as they are."""
    ctx = await _setup(client, "lg-purge")
    email = "purged.later@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email)
    await _grant(client, ctx, legacy_id)
    assert (
        await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    ).status_code == 201
    _, live = await _profiles(db_session, ctx["org_id"], email)
    (before,) = await _list(client, ctx)

    async with rls_bypass(db_session):
        await candidate_deletion_service.delete_candidate(
            db_session,
            organization_id=uuid.UUID(ctx["org_id"]),
            candidate_id=legacy_id,
            actor=None,
            reason="Legacy cleanup (test).",
        )

    assert [p.id for p in await _profiles(db_session, ctx["org_id"], email)] == [live.id]
    assert await _applications(db_session, live.id) == 1
    async with rls_bypass(db_session):
        identity = await db_session.scalar(
            select(CandidateLifecycleIdentity)
            .where(CandidateLifecycleIdentity.id == uuid.UUID(before["identity"]["id"]))
            .execution_options(populate_existing=True)
        )
    assert identity is not None
    assert identity.current_candidate_id == live.id
    assert identity.legacy_candidate_id is None  # the archived row is gone
    counted: Any = (
        identity.total_applications,
        identity.total_deletions,
        identity.total_reapplications,
        identity.total_reapply_permissions_granted,
    )
    assert counted == _counts(before["identity"]) == (2, 1, 1, 1)
    purge = (await _events(db_session, str(identity.id)))[-1]
    assert (purge.event_type, purge.details["legacy_purge"]) == ("CANDIDATE_DELETED", True)


async def test_the_lifecycle_backfill_still_leaves_archived_profiles_alone(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-backfill")
    legacy_id = await _legacy(client, ctx, db_session, "bf@example.com")
    org = uuid.UUID(ctx["org_id"])
    async with rls_bypass(db_session):
        created = await candidate_lifecycle_service.backfill_organization(db_session, org)
    assert created == 0
    (item,) = await _list(client, ctx)
    assert item["candidate_id"] == str(legacy_id) and item["identity"] is None


async def test_reapplying_through_an_archived_profile_never_shifts_time_of_archiving(
    client: AsyncClient, db_session: AsyncSession, super_admin
) -> None:
    ctx = await _setup(client, "lg-time")
    email = "time@example.com"
    legacy_id = await _legacy(client, ctx, db_session, email)
    identity = (await _grant(client, ctx, legacy_id))["identity"]
    assert datetime.fromisoformat(identity["last_deleted_at"]) == ARCHIVED_AT
    assert datetime.fromisoformat(identity["last_event_at"]) > ARCHIVED_AT + timedelta(days=1)
