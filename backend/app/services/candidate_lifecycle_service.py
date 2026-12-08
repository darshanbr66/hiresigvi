"""Candidate lifecycle tracking: one pseudonymous record per person per
organization that survives the person's permanent deletion
(app/models/lifecycle.py explains the model).

Hooks — the only places counters move, each inside the caller's own
transaction, so a failed operation can never leave a counter changed:

- `record_application`: every new Application
  (application_service.create_application). The first one of a lifecycle is
  APPLICATION_SUBMITTED; every later one REAPPLICATION_SUBMITTED.
  total_applications counts both.
- `record_candidate_deletion`: a permanent candidate deletion
  (candidate_deletion_service). With the organization's "automatic
  reapplication permission" switch on, the deletion also grants permission
  to apply again (REAPPLY_PERMISSION_GRANTED, actor SYSTEM).
- `record_hr_reapply_grant`: HR's "Grant Reapply Permission"
  (reapply_service.grant_reapply_permission).
- `grant_permission` / `revoke_permission`: the SUPER_ADMIN control center.

Every counted event carries an idempotency key derived from the thing that
happened (the application id, the deleted candidate id), and the counter is
moved only when the event row was actually inserted — so a replayed request
or hook can never count twice.

Identity: the person is recognised by the HMAC fingerprint of their
normalized email address — the same identity key the apply flow uses (one
profile per email per organization). The mobile number's fingerprint is
kept alongside so a deleted person who returns with only the same mobile
number is still subject to their lifecycle's reapply permission; it is never
used to merge two lifecycles.
"""

import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, func, or_, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.exceptions import ConflictError, NotFoundError
from app.core.phone import canonical_phone_or_none
from app.core.runtime_settings import (
    AUTO_REAPPLY_PERMISSION,
    DEVELOPER_REAPPLY_OVERRIDE,
    get_platform_flag,
)
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.candidate_reapply_grant import CandidateReapplyGrant
from app.models.lifecycle import (
    BLOCKING_PERMISSIONS,
    CandidateLifecycleEvent,
    CandidateLifecycleIdentity,
    LifecycleActorType,
    LifecycleEventType,
    LifecycleOutcome,
    ReapplyPermission,
)
from app.models.user import User
from app.services import activity_service, platform_audit_service, platform_settings_service

#: Bumped (with a re-fingerprinting job) only if the HMAC key ever rotates.
FINGERPRINT_KEY_VERSION = 1
RETENTION_PURGE_SETTING = "app.lifecycle_retention_purge"


# --- fingerprints -----------------------------------------------------------------------


def _hmac_key() -> bytes:
    settings = get_settings()
    if settings.lifecycle_identity_hmac_key is not None:
        return settings.lifecycle_identity_hmac_key.get_secret_value().strip().encode()
    if settings.is_production:  # also refused at startup (Settings validator)
        raise RuntimeError("LIFECYCLE_IDENTITY_HMAC_KEY is not configured.")
    # Development/test only: a stable key derived from the JWT secret, with
    # its own label so it can never coincide with any other use of it.
    return hmac.new(
        settings.jwt_secret_key.encode(), b"zphirex.lifecycle-identity.v1", hashlib.sha256
    ).digest()


def _fingerprint(kind: str, value: str) -> str:
    return hmac.new(_hmac_key(), f"{kind}:{value}".encode(), hashlib.sha256).hexdigest()


def email_fingerprint(email: str) -> str:
    return _fingerprint("email", email.strip().lower())


def phone_fingerprint(phone: str | None) -> str | None:
    canonical = canonical_phone_or_none(phone)
    return _fingerprint("phone", canonical) if canonical else None


def _new_reference() -> str:
    return f"LC-{secrets.token_hex(5).upper()}"


def actor_type_for(actor: User | None) -> LifecycleActorType:
    if actor is None:
        return LifecycleActorType.SYSTEM
    return (
        LifecycleActorType.SUPER_ADMIN if actor.organization_id is None else LifecycleActorType.USER
    )


# --- identities and events ----------------------------------------------------------------


@dataclass(frozen=True)
class EnsuredIdentity:
    identity: CandidateLifecycleIdentity
    #: The identity had no live candidate before (a person returning after a
    #: deletion), or was just created.
    returning: bool


async def _lock(
    db: AsyncSession, organization_id: uuid.UUID, fingerprint: str
) -> CandidateLifecycleIdentity | None:
    identity: CandidateLifecycleIdentity | None = await db.scalar(
        select(CandidateLifecycleIdentity)
        .where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            CandidateLifecycleIdentity.email_fingerprint == fingerprint,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return identity


async def append_event(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    identity_id: uuid.UUID | None,
    event_type: LifecycleEventType,
    actor: User | None = None,
    actor_type: LifecycleActorType | None = None,
    outcome: LifecycleOutcome = LifecycleOutcome.SUCCESS,
    candidate_ref: uuid.UUID | None = None,
    application_ref: uuid.UUID | None = None,
    details: dict[str, Any] | None = None,
    idempotency_key: str | None = None,
) -> bool:
    """Inserts one event; returns False (and inserts nothing) when an event
    with the same idempotency key already exists."""
    values = {
        "organization_id": organization_id,
        "identity_id": identity_id,
        "event_type": event_type.value,
        "actor_type": (actor_type or actor_type_for(actor)).value,
        "actor_user_id": actor.id if actor else None,
        "outcome": outcome.value,
        "candidate_ref": candidate_ref,
        "application_ref": application_ref,
        "details": details or {},
        "idempotency_key": idempotency_key,
        # Wall-clock time, not the transaction's start (`now()`): events
        # written in one transaction (a deletion and its automatic grant)
        # keep the order they happened in.
        "occurred_at": func.clock_timestamp(),
    }
    statement = pg_insert(CandidateLifecycleEvent).values(**values)
    if idempotency_key is not None:
        statement = statement.on_conflict_do_nothing(
            index_elements=["organization_id", "idempotency_key"],
            index_where=text("idempotency_key IS NOT NULL"),
        )
    inserted = await db.scalar(statement.returning(CandidateLifecycleEvent.id))
    return inserted is not None


async def ensure_identity(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate: Candidate,
    exclude_application_id: uuid.UUID | None = None,
) -> EnsuredIdentity:
    """The candidate's lifecycle identity, locked for this transaction —
    created on first need. A candidate who already had applications before
    lifecycle tracking existed is seeded from them (LIFECYCLE_BACKFILLED),
    excluding `exclude_application_id` (the application being recorded right
    now). Links the identity to this live candidate profile.

    A profile archived by the earlier soft-delete is never linked as the
    live one (it could otherwise take the link from the person's new
    profile): its lifecycle is `ensure_legacy_identity`'s."""
    if candidate.deleted_at is not None:
        legacy = await ensure_legacy_identity(
            db, organization_id=organization_id, candidate=candidate
        )
        return EnsuredIdentity(identity=legacy, returning=False)
    fingerprint = email_fingerprint(candidate.email)
    phone_fp = phone_fingerprint(candidate.phone)
    # The lifecycle already linked to this very profile wins: HR may have
    # corrected the profile's email since, and that must not fork the
    # person's history into a second lifecycle.
    identity = await db.scalar(
        select(CandidateLifecycleIdentity)
        .where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            CandidateLifecycleIdentity.current_candidate_id == candidate.id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
        .limit(1)
    )
    if identity is not None and identity.email_fingerprint != fingerprint:
        taken = await db.scalar(
            select(CandidateLifecycleIdentity.id).where(
                CandidateLifecycleIdentity.organization_id == organization_id,
                CandidateLifecycleIdentity.email_fingerprint == fingerprint,
            )
        )
        if taken is None:
            identity.email_fingerprint = fingerprint
    if identity is None:
        identity = await _lock(db, organization_id, fingerprint)
    created = False
    if identity is None:
        new_id = await db.scalar(
            pg_insert(CandidateLifecycleIdentity)
            .values(
                organization_id=organization_id,
                email_fingerprint=fingerprint,
                phone_fingerprint=phone_fp,
                fingerprint_key_version=FINGERPRINT_KEY_VERSION,
                reference=_new_reference(),
                current_candidate_id=candidate.id,
            )
            .on_conflict_do_nothing(index_elements=["organization_id", "email_fingerprint"])
            .returning(CandidateLifecycleIdentity.id)
        )
        created = new_id is not None
        identity = await _lock(db, organization_id, fingerprint)
        assert identity is not None
        if created:
            await _backfill(db, identity, candidate, exclude_application_id)

    returning = created or identity.current_candidate_id != candidate.id
    identity.current_candidate_id = candidate.id
    if phone_fp is not None:
        identity.phone_fingerprint = phone_fp
    await db.flush()
    return EnsuredIdentity(identity=identity, returning=returning)


async def _backfill(
    db: AsyncSession,
    identity: CandidateLifecycleIdentity,
    candidate: Candidate,
    exclude_application_id: uuid.UUID | None,
) -> None:
    conditions = [
        Application.organization_id == identity.organization_id,
        Application.candidate_id == candidate.id,
    ]
    if exclude_application_id is not None:
        conditions.append(Application.id != exclude_application_id)
    count, first, last = (
        await db.execute(
            select(
                func.count(Application.id),
                func.min(Application.applied_at),
                func.max(Application.applied_at),
            ).where(*conditions)
        )
    ).one()
    if not count:
        return
    identity.total_applications = int(count)
    identity.total_reapplications = int(count) - 1
    identity.first_application_at = first
    identity.last_application_at = last
    await append_event(
        db,
        organization_id=identity.organization_id,
        identity_id=identity.id,
        event_type=LifecycleEventType.LIFECYCLE_BACKFILLED,
        actor_type=LifecycleActorType.SYSTEM,
        candidate_ref=candidate.id,
        details={"existing_applications": int(count)},
        idempotency_key=f"backfill:{identity.id}",
    )


async def ensure_legacy_identity(
    db: AsyncSession, *, organization_id: uuid.UUID, candidate: Candidate
) -> CandidateLifecycleIdentity:
    """The lifecycle covering a profile archived by the earlier soft-delete
    (`deleted_at` set), locked — created on first need. The archived
    profile's applications and its deletion are counted once
    (LIFECYCLE_BACKFILLED, idempotent per profile); until a platform
    administrator grants permission the person stays refused (PENDING).
    Never links the archived profile as the live one, and never changes the
    profile itself. Caller commits."""
    if candidate.deleted_at is None:
        raise ValueError("ensure_legacy_identity needs an archived (soft-deleted) profile")
    identity: CandidateLifecycleIdentity | None = await db.scalar(
        select(CandidateLifecycleIdentity)
        .where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            or_(
                CandidateLifecycleIdentity.legacy_candidate_id == candidate.id,
                # A lifecycle an earlier backfill linked to this archived
                # profile as if it were live: repaired below.
                CandidateLifecycleIdentity.current_candidate_id == candidate.id,
            ),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
        .limit(1)
    )
    fingerprint = email_fingerprint(candidate.email)
    if identity is None:
        identity = await _lock(db, organization_id, fingerprint)
    if identity is None:
        await db.execute(
            pg_insert(CandidateLifecycleIdentity)
            .values(
                organization_id=organization_id,
                email_fingerprint=fingerprint,
                phone_fingerprint=phone_fingerprint(candidate.phone),
                fingerprint_key_version=FINGERPRINT_KEY_VERSION,
                reference=_new_reference(),
                legacy_candidate_id=candidate.id,
            )
            .on_conflict_do_nothing(index_elements=["organization_id", "email_fingerprint"])
        )
        identity = await _lock(db, organization_id, fingerprint)
        assert identity is not None

    if identity.current_candidate_id == candidate.id:
        identity.current_candidate_id = None
    if identity.legacy_candidate_id is None:
        identity.legacy_candidate_id = candidate.id
    if identity.phone_fingerprint is None:
        identity.phone_fingerprint = phone_fingerprint(candidate.phone)

    count, first, last = (
        await db.execute(
            select(
                func.count(Application.id),
                func.min(Application.applied_at),
                func.max(Application.applied_at),
            ).where(
                Application.organization_id == organization_id,
                Application.candidate_id == candidate.id,
            )
        )
    ).one()
    seeded = await append_event(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        event_type=LifecycleEventType.LIFECYCLE_BACKFILLED,
        actor_type=LifecycleActorType.SYSTEM,
        candidate_ref=candidate.id,
        details={
            "legacy_soft_deleted": True,
            "existing_applications": int(count),
            "deleted_at": candidate.deleted_at.isoformat(),
        },
        idempotency_key=f"legacy:{candidate.id}",
    )
    if seeded:
        if identity.total_applications == 0 and count:
            identity.total_applications = int(count)
            identity.total_reapplications = int(count) - 1
            identity.first_application_at = first
            identity.last_application_at = last
        identity.total_deletions += 1
        identity.last_deleted_at = max(
            filter(None, (identity.last_deleted_at, candidate.deleted_at))
        )
        identity.last_event_at = datetime.now(UTC)
        if (
            identity.current_candidate_id is None
            and identity.reapply_permission == ReapplyPermission.NONE
        ):
            identity.reapply_permission = ReapplyPermission.PENDING
    await db.flush()
    return identity


async def legacy_reapply_allowed(
    db: AsyncSession, *, organization_id: uuid.UUID, candidate: Candidate
) -> bool:
    """Whether the person behind this archived profile may apply again: a
    platform administrator granted it (legacy recovery) and it is unspent."""
    if candidate.deleted_at is None:
        return False
    permission = await db.scalar(
        select(CandidateLifecycleIdentity.reapply_permission).where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            CandidateLifecycleIdentity.legacy_candidate_id == candidate.id,
            CandidateLifecycleIdentity.current_candidate_id.is_(None),
        )
    )
    return permission == ReapplyPermission.GRANTED


async def legacy_identity_for(
    db: AsyncSession, *, organization_id: uuid.UUID, candidate_id: uuid.UUID
) -> CandidateLifecycleIdentity | None:
    identity: CandidateLifecycleIdentity | None = await db.scalar(
        select(CandidateLifecycleIdentity).where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            CandidateLifecycleIdentity.legacy_candidate_id == candidate_id,
        )
    )
    return identity


async def record_application(
    db: AsyncSession,
    *,
    application: Application,
    candidate: Candidate,
    actor_user_id: uuid.UUID | None,
) -> CandidateLifecycleIdentity:
    ensured = await ensure_identity(
        db,
        organization_id=application.organization_id,
        candidate=candidate,
        exclude_application_id=application.id,
    )
    identity = ensured.identity
    is_reapplication = identity.total_applications >= 1
    actor = await db.get(User, actor_user_id) if actor_user_id else None
    inserted = await append_event(
        db,
        organization_id=application.organization_id,
        identity_id=identity.id,
        event_type=(
            LifecycleEventType.REAPPLICATION_SUBMITTED
            if is_reapplication
            else LifecycleEventType.APPLICATION_SUBMITTED
        ),
        actor=actor,
        actor_type=None if actor else LifecycleActorType.CANDIDATE,
        candidate_ref=candidate.id,
        application_ref=application.id,
        details={
            "job_id": str(application.job_id),
            "source": str(application.source),
            "self_service": application.is_self_service,
            "campus_drive_id": str(application.campus_drive_id)
            if application.campus_drive_id
            else None,
        },
        idempotency_key=f"application:{application.id}",
    )
    if not inserted:
        return identity
    now = datetime.now(UTC)
    identity.total_applications += 1
    if is_reapplication:
        identity.total_reapplications += 1
    identity.first_application_at = identity.first_application_at or now
    identity.last_application_at = now
    identity.last_event_at = now
    # A reapply permission is spent by the application it allowed: the
    # person's own next application, or their first one after a deletion.
    if identity.reapply_permission == ReapplyPermission.GRANTED and (
        application.is_self_service or ensured.returning
    ):
        identity.reapply_permission = ReapplyPermission.USED
    elif identity.reapply_permission in BLOCKING_PERMISSIONS and ensured.returning:
        # Only reachable through a staff-side application (HR adds the person
        # back by hand), which the self-service refusal does not cover: the
        # lifecycle is live again, so the deletion-time restriction ends.
        identity.reapply_permission = ReapplyPermission.NONE
    await db.flush()
    return identity


async def record_candidate_deletion(
    db: AsyncSession,
    *,
    identity: CandidateLifecycleIdentity,
    candidate_id: uuid.UUID,
    application_count: int,
    actor: User | None,
) -> None:
    """Inside the deletion's own transaction, before it commits.

    Purging a profile archived by the earlier soft-delete records the purge
    but counts nothing: that deletion was counted when the archived profile
    joined the lifecycle (`ensure_legacy_identity`), and its permission
    stays whatever a platform administrator decided."""
    organization_id = identity.organization_id
    legacy_purge = identity.legacy_candidate_id == candidate_id
    inserted = await append_event(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        event_type=LifecycleEventType.CANDIDATE_DELETED,
        actor=actor,
        candidate_ref=candidate_id,
        details={"applications_deleted": application_count, "legacy_purge": legacy_purge},
        idempotency_key=f"candidate_deleted:{candidate_id}",
    )
    if identity.current_candidate_id == candidate_id:
        identity.current_candidate_id = None
    if not inserted or legacy_purge:
        await db.flush()
        return
    now = datetime.now(UTC)
    identity.total_deletions += 1
    identity.last_deleted_at = now
    identity.last_event_at = now
    auto_grant = await platform_settings_service.get_bool(
        db, AUTO_REAPPLY_PERMISSION, organization_id
    )
    if auto_grant:
        granted = await append_event(
            db,
            organization_id=organization_id,
            identity_id=identity.id,
            event_type=LifecycleEventType.REAPPLY_PERMISSION_GRANTED,
            actor_type=LifecycleActorType.SYSTEM,
            candidate_ref=candidate_id,
            details={"trigger": "automatic_after_deletion"},
            idempotency_key=f"auto_reapply_grant:{candidate_id}",
        )
        if granted:
            identity.total_reapply_permissions_granted += 1
        identity.reapply_permission = ReapplyPermission.GRANTED
    else:
        identity.reapply_permission = ReapplyPermission.PENDING
    await db.flush()


async def record_deletion_failure(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate_id: uuid.UUID,
    actor: User | None,
    error_code: str,
) -> None:
    """After a refused/failed deletion has been rolled back: records the
    attempt (no counter changes). The caller commits."""
    candidate = await db.get(Candidate, candidate_id)
    identity_id = None
    if candidate is not None and candidate.organization_id == organization_id:
        identity_id = (
            await ensure_identity(db, organization_id=organization_id, candidate=candidate)
        ).identity.id
    await append_event(
        db,
        organization_id=organization_id,
        identity_id=identity_id,
        event_type=LifecycleEventType.DELETION_FAILED,
        actor=actor,
        outcome=LifecycleOutcome.FAILURE,
        candidate_ref=candidate_id,
        details={"error_code": error_code},
    )


async def record_hr_reapply_grant(
    db: AsyncSession, *, organization_id: uuid.UUID, candidate: Candidate, actor: User
) -> None:
    identity = (
        await ensure_identity(db, organization_id=organization_id, candidate=candidate)
    ).identity
    await append_event(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        event_type=LifecycleEventType.REAPPLY_PERMISSION_GRANTED,
        actor=actor,
        candidate_ref=candidate.id,
        details={"trigger": "hr_grant_reapply_permission"},
    )
    identity.total_reapply_permissions_granted += 1
    identity.reapply_permission = ReapplyPermission.GRANTED
    identity.last_event_at = datetime.now(UTC)
    await db.flush()


# --- enforcement --------------------------------------------------------------------------


async def find_blocking_identity(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    email: str | None,
    phone: str | None,
) -> CandidateLifecycleIdentity | None:
    """A deleted lifecycle — matched by this email's or this mobile number's
    fingerprint, with no live candidate profile — whose reapply permission
    does not allow a new application (PENDING: not granted yet; REVOKED)."""
    matches = []
    if email:
        matches.append(CandidateLifecycleIdentity.email_fingerprint == email_fingerprint(email))
    phone_fp = phone_fingerprint(phone)
    if phone_fp:
        matches.append(CandidateLifecycleIdentity.phone_fingerprint == phone_fp)
    if not matches:
        return None
    identity: CandidateLifecycleIdentity | None = await db.scalar(
        select(CandidateLifecycleIdentity)
        .where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            or_(*matches),
            CandidateLifecycleIdentity.current_candidate_id.is_(None),
            CandidateLifecycleIdentity.total_deletions > 0,
            CandidateLifecycleIdentity.reapply_permission.in_(
                [p.value for p in BLOCKING_PERMISSIONS]
            ),
        )
        .limit(1)
    )
    return identity


async def record_blocked_attempt(
    db: AsyncSession, *, identity: CandidateLifecycleIdentity, job_id: uuid.UUID
) -> None:
    await append_event(
        db,
        organization_id=identity.organization_id,
        identity_id=identity.id,
        event_type=LifecycleEventType.REAPPLY_BLOCKED,
        actor_type=LifecycleActorType.CANDIDATE,
        outcome=LifecycleOutcome.FAILURE,
        details={"job_id": str(job_id), "permission": identity.reapply_permission},
    )


def reapply_not_permitted_error(contact_email: str | None) -> ConflictError:
    contact = (
        f"please contact our recruitment team at {contact_email}"
        if contact_email
        else "please contact our recruitment team"
    )
    return ConflictError(
        "An earlier application with these details was removed, and a new application needs "
        f"our recruitment team's permission first — {contact}.",
        code="reapply_not_permitted",
    )


# --- control center: grant / revoke ------------------------------------------------------


async def _lock_identity(
    db: AsyncSession, organization_id: uuid.UUID, identity_id: uuid.UUID
) -> CandidateLifecycleIdentity:
    identity: CandidateLifecycleIdentity | None = await db.scalar(
        select(CandidateLifecycleIdentity)
        .where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            CandidateLifecycleIdentity.id == identity_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if identity is None:
        raise NotFoundError("Lifecycle record not found.")
    return identity


@dataclass(frozen=True)
class PermissionChange:
    identity: CandidateLifecycleIdentity
    #: False when the request changed nothing (already in that state).
    changed: bool


async def grant_permission(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    identity_id: uuid.UUID,
    actor: User,
    client_ip: str | None = None,
) -> PermissionChange:
    """SUPER_ADMIN grant. For a deleted lifecycle: the person may apply
    again. For a live candidate inside the reapply window: a one-time early
    reapply (a CandidateReapplyGrant, honoured by reapply_service) — only
    while the "developer reapplication override" switch is on. Granting what
    is already granted changes nothing and counts nothing."""
    from app.services import reapply_service

    identity = await _lock_identity(db, organization_id, identity_id)
    if identity.reapply_permission == ReapplyPermission.GRANTED:
        return PermissionChange(identity=identity, changed=False)

    cooldown_override = False
    if identity.current_candidate_id is not None:
        if not get_platform_flag(DEVELOPER_REAPPLY_OVERRIDE):
            raise ConflictError(
                "This candidate's profile still exists. Granting them an early reapplication "
                "needs the Developer reapplication override switch (Platform Settings).",
                code="developer_override_disabled",
            )
        eligibility = await reapply_service.check_eligibility(
            db, organization_id=organization_id, candidate_id=identity.current_candidate_id
        )
        if eligibility.allowed:
            raise ConflictError(
                "This candidate can already apply again — there is no restriction to lift.",
                code="reapply_not_restricted",
            )
        db.add(
            CandidateReapplyGrant(
                organization_id=organization_id,
                candidate_id=identity.current_candidate_id,
                granted_by_user_id=actor.id,
                reason="Granted by a platform administrator (control center override).",
            )
        )
        cooldown_override = True
    elif identity.total_deletions == 0:
        raise ConflictError(
            "There is no reapplication restriction to lift for this record.",
            code="reapply_not_restricted",
        )

    await append_event(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        event_type=LifecycleEventType.REAPPLY_PERMISSION_GRANTED,
        actor=actor,
        candidate_ref=identity.current_candidate_id or identity.legacy_candidate_id,
        details={
            "trigger": "control_center",
            "cooldown_override": cooldown_override,
            "legacy_recovery": identity.legacy_candidate_id is not None
            and identity.current_candidate_id is None,
        },
    )
    identity.total_reapply_permissions_granted += 1
    identity.reapply_permission = ReapplyPermission.GRANTED
    identity.last_event_at = datetime.now(UTC)
    await db.flush()
    await platform_audit_service.record(
        db,
        action="REAPPLY_PERMISSION_GRANTED",
        actor=actor,
        organization_id=organization_id,
        target_type="lifecycle_identity",
        target_id=identity.reference,
        details={
            "cooldown_override": cooldown_override,
            "legacy_candidate_id": str(identity.legacy_candidate_id)
            if identity.legacy_candidate_id and identity.current_candidate_id is None
            else None,
        },
        client_ip=client_ip,
    )
    return PermissionChange(identity=identity, changed=True)


async def revoke_permission(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    identity_id: uuid.UUID,
    actor: User,
    client_ip: str | None = None,
) -> PermissionChange:
    """Withdraws an unspent grant. A live candidate's open early-reapply
    grant is closed (stamped used, never deleted — grants are audit
    records); a deleted person is refused again until a new grant."""
    identity = await _lock_identity(db, organization_id, identity_id)
    if identity.reapply_permission == ReapplyPermission.REVOKED:
        return PermissionChange(identity=identity, changed=False)
    if identity.reapply_permission != ReapplyPermission.GRANTED:
        raise ConflictError(
            "There is no unused reapply permission to revoke.", code="nothing_to_revoke"
        )
    if identity.current_candidate_id is not None:
        open_grant = await db.scalar(
            select(CandidateReapplyGrant)
            .where(
                CandidateReapplyGrant.organization_id == organization_id,
                CandidateReapplyGrant.candidate_id == identity.current_candidate_id,
                CandidateReapplyGrant.used_at.is_(None),
            )
            .with_for_update()
        )
        if open_grant is not None:
            open_grant.used_at = datetime.now(UTC)
            await activity_service.record_activity(
                db,
                organization_id=organization_id,
                actor=None,
                action="CANDIDATE_REAPPLY_GRANT_REVOKED",
                entity_type="candidate",
                entity_id=identity.current_candidate_id,
                entity_label=None,
                description=(
                    "A platform administrator withdrew the candidate's early reapply grant."
                ),
            )
    await append_event(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        event_type=LifecycleEventType.REAPPLY_PERMISSION_REVOKED,
        actor=actor,
        candidate_ref=identity.current_candidate_id or identity.legacy_candidate_id,
        details={
            "trigger": "control_center",
            "legacy_recovery": identity.legacy_candidate_id is not None
            and identity.current_candidate_id is None,
        },
    )
    identity.reapply_permission = ReapplyPermission.REVOKED
    identity.last_event_at = datetime.now(UTC)
    await db.flush()
    await platform_audit_service.record(
        db,
        action="REAPPLY_PERMISSION_REVOKED",
        actor=actor,
        organization_id=organization_id,
        target_type="lifecycle_identity",
        target_id=identity.reference,
        details={
            "legacy_candidate_id": str(identity.legacy_candidate_id)
            if identity.legacy_candidate_id and identity.current_candidate_id is None
            else None
        },
        client_ip=client_ip,
    )
    return PermissionChange(identity=identity, changed=True)


# --- control center: reads ----------------------------------------------------------------


@dataclass(frozen=True)
class LifecycleTotals:
    identities: int
    total_applications: int
    total_deletions: int
    total_reapplications: int
    total_reapply_permissions_granted: int
    permissions_open: int
    reapply_blocked: int


async def totals(db: AsyncSession, organization_id: uuid.UUID | None) -> LifecycleTotals:
    """One organization's totals — or, with None, the platform's (caller
    holds the RLS bypass)."""
    ident = CandidateLifecycleIdentity
    conditions = [] if organization_id is None else [ident.organization_id == organization_id]
    row = (
        await db.execute(
            select(
                func.count(ident.id),
                func.coalesce(func.sum(ident.total_applications), 0),
                func.coalesce(func.sum(ident.total_deletions), 0),
                func.coalesce(func.sum(ident.total_reapplications), 0),
                func.coalesce(func.sum(ident.total_reapply_permissions_granted), 0),
                func.count(ident.id).filter(
                    ident.reapply_permission == ReapplyPermission.GRANTED.value
                ),
                func.count(ident.id).filter(
                    ident.current_candidate_id.is_(None),
                    ident.total_deletions > 0,
                    ident.reapply_permission.in_([p.value for p in BLOCKING_PERMISSIONS]),
                ),
            ).where(*conditions)
        )
    ).one()
    return LifecycleTotals(*(int(v) for v in row))


@dataclass(frozen=True)
class IdentityFilters:
    query: str | None = None
    email: str | None = None
    phone: str | None = None
    permission: str | None = None
    deleted_only: bool = False
    date_from: datetime | None = None
    date_to: datetime | None = None


async def list_identities(
    db: AsyncSession,
    organization_id: uuid.UUID,
    filters: IdentityFilters,
    *,
    offset: int,
    limit: int,
) -> tuple[list[CandidateLifecycleIdentity], int]:
    """`email` / `phone` are matched by fingerprint — exact, and never
    stored or logged: the only way to find a deleted person by their
    details without keeping those details."""
    ident = CandidateLifecycleIdentity
    conditions: list[Any] = [ident.organization_id == organization_id]
    if filters.query:
        term = filters.query.strip()
        conditions.append(
            or_(
                func.upper(ident.reference).startswith(term.upper()),
                ident.email_fingerprint.startswith(term.lower()),
            )
        )
    if filters.email:
        conditions.append(ident.email_fingerprint == email_fingerprint(filters.email))
    if filters.phone:
        phone_fp = phone_fingerprint(filters.phone)
        conditions.append(ident.phone_fingerprint == phone_fp if phone_fp else text("false"))
    if filters.permission:
        conditions.append(ident.reapply_permission == filters.permission)
    if filters.deleted_only:
        conditions.append(ident.total_deletions > 0)
    if filters.date_from:
        conditions.append(ident.last_event_at >= filters.date_from)
    if filters.date_to:
        conditions.append(ident.last_event_at <= filters.date_to)
    total = int(await db.scalar(select(func.count(ident.id)).where(*conditions)) or 0)
    rows = await db.scalars(
        select(ident)
        .where(*conditions)
        .order_by(ident.last_event_at.desc(), ident.id)
        .offset(offset)
        .limit(limit)
    )
    return list(rows), total


async def get_identity(
    db: AsyncSession, organization_id: uuid.UUID, identity_id: uuid.UUID
) -> CandidateLifecycleIdentity:
    identity: CandidateLifecycleIdentity | None = await db.scalar(
        select(CandidateLifecycleIdentity).where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            CandidateLifecycleIdentity.id == identity_id,
        )
    )
    if identity is None:
        raise NotFoundError("Lifecycle record not found.")
    return identity


@dataclass(frozen=True)
class EventFilters:
    identity_id: uuid.UUID | None = None
    event_types: tuple[str, ...] = ()
    outcome: str | None = None
    date_from: datetime | None = None
    date_to: datetime | None = None


async def list_events(
    db: AsyncSession,
    organization_id: uuid.UUID,
    filters: EventFilters,
    *,
    offset: int,
    limit: int,
) -> tuple[list[tuple[CandidateLifecycleEvent, str | None]], int]:
    """Events with their identity's reference."""
    E = CandidateLifecycleEvent  # noqa: N806
    conditions: list[Any] = [E.organization_id == organization_id]
    if filters.identity_id:
        conditions.append(E.identity_id == filters.identity_id)
    if filters.event_types:
        conditions.append(E.event_type.in_(filters.event_types))
    if filters.outcome:
        conditions.append(E.outcome == filters.outcome)
    if filters.date_from:
        conditions.append(E.occurred_at >= filters.date_from)
    if filters.date_to:
        conditions.append(E.occurred_at <= filters.date_to)
    total = int(await db.scalar(select(func.count(E.id)).where(*conditions)) or 0)
    rows = await db.execute(
        select(E, CandidateLifecycleIdentity.reference)
        .outerjoin(CandidateLifecycleIdentity, CandidateLifecycleIdentity.id == E.identity_id)
        .where(*conditions)
        .order_by(E.occurred_at.desc(), E.id)
        .offset(offset)
        .limit(limit)
    )
    return [(event, reference) for event, reference in rows], total


# --- maintenance ----------------------------------------------------------------------------


async def backfill_organization(db: AsyncSession, organization_id: uuid.UUID) -> int:
    """Creates the lifecycle identity of every live candidate of the
    organization that has none yet (seeded from their applications).
    Idempotent. Returns how many were created or re-linked. Caller commits.

    Legacy soft-deleted candidates are skipped: they are not live profiles
    (and are already refused on reapplying while archived). Purging one
    later through scripts/purge_legacy_soft_deleted.py goes through the
    normal deletion path, which creates and counts their lifecycle then."""
    have = select(CandidateLifecycleIdentity.current_candidate_id).where(
        CandidateLifecycleIdentity.organization_id == organization_id,
        CandidateLifecycleIdentity.current_candidate_id.is_not(None),
    )
    candidates = list(
        await db.scalars(
            select(Candidate).where(
                Candidate.organization_id == organization_id,
                Candidate.deleted_at.is_(None),
                Candidate.id.not_in(have),
            )
        )
    )
    created = 0
    for candidate in candidates:
        ensured = await ensure_identity(db, organization_id=organization_id, candidate=candidate)
        created += int(ensured.returning)
    return created


async def purge_expired(
    db: AsyncSession, organization_id: uuid.UUID, *, now: datetime | None = None, execute: bool
) -> int:
    """Retention: removes lifecycle identities (and, through the cascade,
    their events) with no live candidate whose last event is older than
    LIFECYCLE_RETENTION_MONTHS. The only path allowed to delete lifecycle
    events (the table's trigger checks the transaction-local flag set here).
    Returns how many identities were (or, without `execute`, would be)
    removed. Caller commits."""
    from app.services.reapply_service import add_months

    now = now or datetime.now(UTC)
    months = get_settings().lifecycle_retention_months
    cutoff = add_months(now, -months)
    conditions = [
        CandidateLifecycleIdentity.organization_id == organization_id,
        CandidateLifecycleIdentity.current_candidate_id.is_(None),
        CandidateLifecycleIdentity.last_event_at < cutoff,
    ]
    count = int(
        await db.scalar(select(func.count(CandidateLifecycleIdentity.id)).where(*conditions)) or 0
    )
    if execute and count:
        await db.execute(text(f"SELECT set_config('{RETENTION_PURGE_SETTING}', 'on', true)"))
        try:
            ids = list(await db.scalars(select(CandidateLifecycleIdentity.id).where(*conditions)))
            await db.execute(
                delete(CandidateLifecycleEvent).where(CandidateLifecycleEvent.identity_id.in_(ids))
            )
            await db.execute(
                delete(CandidateLifecycleIdentity).where(CandidateLifecycleIdentity.id.in_(ids))
            )
        finally:
            await db.execute(text(f"SELECT set_config('{RETENTION_PURGE_SETTING}', 'off', true)"))
    return count
