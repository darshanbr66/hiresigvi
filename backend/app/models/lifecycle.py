"""Candidate lifecycle: what survives a candidate's permanent deletion.

A `Candidate` row (and everything personal hanging off it) is removed for
good when HR deletes it (app/services/candidate_deletion_service.py). What
the platform keeps is this pseudonymous, append-only record of the person's
*lifecycle* in one organization — how many times they applied, were
deleted, were given permission to apply again — so that:

- reapplication after a deletion can be allowed or refused on purpose
  (`reapply_permission`), and
- the four lifecycle counters stay correct across any number of
  apply/delete cycles.

No personal data is stored here. The person is recognised by keyed HMAC
fingerprints of their normalized, verified email address and mobile number
(app/services/candidate_lifecycle_service.py § fingerprints): without the
platform's key a fingerprint cannot be reversed or recomputed from a
guessed address. Fingerprints are still treated as sensitive — only the
SUPER_ADMIN control center reads them, and only a short prefix is ever
returned to a browser. Retention: docs/security.md § Candidate lifecycle.

`CandidateLifecycleEvent` is append-only, enforced by a database trigger
(migration 578329bbdc45): UPDATE is always refused; DELETE only inside the
retention purge, which sets `app.lifecycle_retention_purge`.
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.db.base import Base
from app.db.mixins import TenantScopedMixin, TimestampMixin, UUIDPrimaryKeyMixin


class ReapplyPermission(StrEnum):
    #: Never deleted: the ordinary rules (one application per job, reapply
    #: window) apply to the live candidate profile.
    NONE = "NONE"
    #: Deleted, and no permission to apply again yet (automatic granting
    #: was off). New applications with this identity are refused.
    PENDING = "PENDING"
    #: May apply again. For a live candidate, also lifts the reapply window
    #: once (through a CandidateReapplyGrant).
    GRANTED = "GRANTED"
    #: A grant was withdrawn by a platform administrator: refused again.
    REVOKED = "REVOKED"
    #: The permission was spent by an application.
    USED = "USED"


#: States in which a deleted identity may *not* start a new application.
BLOCKING_PERMISSIONS = (ReapplyPermission.PENDING, ReapplyPermission.REVOKED)


class LifecycleEventType(StrEnum):
    APPLICATION_SUBMITTED = "APPLICATION_SUBMITTED"
    REAPPLICATION_SUBMITTED = "REAPPLICATION_SUBMITTED"
    CANDIDATE_DELETED = "CANDIDATE_DELETED"
    DELETION_FAILED = "DELETION_FAILED"
    REAPPLY_PERMISSION_GRANTED = "REAPPLY_PERMISSION_GRANTED"
    REAPPLY_PERMISSION_REVOKED = "REAPPLY_PERMISSION_REVOKED"
    REAPPLY_BLOCKED = "REAPPLY_BLOCKED"
    FILE_CLEANUP_FAILED = "FILE_CLEANUP_FAILED"
    FILE_CLEANUP_RETRIED = "FILE_CLEANUP_RETRIED"
    #: Created for a candidate who already had applications before lifecycle
    #: tracking existed; `details` carries the counts taken over.
    LIFECYCLE_BACKFILLED = "LIFECYCLE_BACKFILLED"


class LifecycleActorType(StrEnum):
    USER = "USER"
    SUPER_ADMIN = "SUPER_ADMIN"
    CANDIDATE = "CANDIDATE"
    SYSTEM = "SYSTEM"


class LifecycleOutcome(StrEnum):
    SUCCESS = "SUCCESS"
    FAILURE = "FAILURE"


def _in(column: str, values: type[StrEnum]) -> str:
    return f"{column} IN ({', '.join(repr(v.value) for v in values)})"


class CandidateLifecycleIdentity(UUIDPrimaryKeyMixin, TenantScopedMixin, TimestampMixin, Base):
    __tablename__ = "candidate_lifecycle_identities"
    __table_args__ = (
        Index(
            "uq_lifecycle_identities_org_email_fp",
            "organization_id",
            "email_fingerprint",
            unique=True,
        ),
        Index("ix_lifecycle_identities_org_phone_fp", "organization_id", "phone_fingerprint"),
        Index("uq_lifecycle_identities_org_reference", "organization_id", "reference", unique=True),
        Index("ix_lifecycle_identities_org_last_event", "organization_id", "last_event_at"),
        # One lifecycle per legacy soft-deleted profile (legacy recovery).
        Index(
            "uq_lifecycle_identities_org_legacy_candidate",
            "organization_id",
            "legacy_candidate_id",
            unique=True,
            postgresql_where=text("legacy_candidate_id IS NOT NULL"),
        ),
        CheckConstraint(
            "total_applications >= 0 AND total_deletions >= 0 AND total_reapplications >= 0 "
            "AND total_reapply_permissions_granted >= 0",
            name="ck_lifecycle_identities_counters_non_negative",
        ),
        CheckConstraint(
            _in("reapply_permission", ReapplyPermission),
            name="ck_lifecycle_identities_reapply_permission",
        ),
    )

    #: HMAC-SHA256 (hex) of the normalized email — the identity key.
    email_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    #: HMAC-SHA256 (hex) of the E.164 mobile number, when known.
    phone_fingerprint: Mapped[str | None] = mapped_column(String(64), nullable=True)
    #: Which HMAC key produced the fingerprints (for a future key rotation).
    fingerprint_key_version: Mapped[int] = mapped_column(
        SmallInteger, nullable=False, server_default="1"
    )
    #: Random, human-quotable handle ("LC-7F3A9C21") shown in the control
    #: center instead of anything personal.
    reference: Mapped[str] = mapped_column(String(16), nullable=False)
    #: The live candidate profile, while there is one.
    current_candidate_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("candidates.id", ondelete="SET NULL"), nullable=True
    )
    #: The archived profile left by the earlier soft-delete (deleted_at set),
    #: when this lifecycle is that person's. Kept as history only: never made
    #: live again — a permitted return creates a new profile instead.
    legacy_candidate_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("candidates.id", ondelete="SET NULL"), nullable=True
    )

    total_applications: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    total_deletions: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    total_reapplications: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    total_reapply_permissions_granted: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default="0"
    )
    reapply_permission: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default=ReapplyPermission.NONE.value
    )

    first_application_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_application_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_event_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class CandidateLifecycleEvent(UUIDPrimaryKeyMixin, TenantScopedMixin, Base):
    __tablename__ = "candidate_lifecycle_events"
    __table_args__ = (
        Index("ix_lifecycle_events_org_occurred", "organization_id", "occurred_at"),
        Index("ix_lifecycle_events_identity_occurred", "identity_id", "occurred_at"),
        Index("ix_lifecycle_events_org_type", "organization_id", "event_type"),
        # Replaying the same operation (a retried request, a re-run hook)
        # can never record it twice — nor bump a counter twice.
        Index(
            "uq_lifecycle_events_org_idempotency",
            "organization_id",
            "idempotency_key",
            unique=True,
            postgresql_where=text("idempotency_key IS NOT NULL"),
        ),
        CheckConstraint(_in("event_type", LifecycleEventType), name="ck_lifecycle_events_type"),
        CheckConstraint(_in("actor_type", LifecycleActorType), name="ck_lifecycle_events_actor"),
        CheckConstraint(_in("outcome", LifecycleOutcome), name="ck_lifecycle_events_outcome"),
    )

    identity_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("candidate_lifecycle_identities.id", ondelete="CASCADE"),
        nullable=True,
    )
    event_type: Mapped[str] = mapped_column(String(40), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    actor_type: Mapped[str] = mapped_column(String(16), nullable=False)
    # Plain ids, no foreign keys: an append-only row must never be touched
    # by an ON DELETE action when the user/candidate/application goes.
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    outcome: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default=LifecycleOutcome.SUCCESS.value
    )
    candidate_ref: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    application_ref: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    #: Non-personal context only: job id, counts, error codes, setting state.
    details: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    idempotency_key: Mapped[str | None] = mapped_column(String(200), nullable=True)


class FileCleanupStatus(StrEnum):
    PENDING = "PENDING"
    RESOLVED = "RESOLVED"


class FileCleanupTask(UUIDPrimaryKeyMixin, TenantScopedMixin, TimestampMixin, Base):
    """A stored file that should have been removed with a deleted
    candidate/application but could not be (e.g. GridFS unreachable). The
    rows that referenced it are already gone; a retry removes the file only
    if nothing references it by then
    (candidate_deletion_service.retry_file_removal)."""

    __tablename__ = "file_cleanup_tasks"
    __table_args__ = (
        # One open task per stored file: a second failure updates it.
        Index(
            "uq_file_cleanup_tasks_open_file",
            "organization_id",
            "storage_provider",
            "storage_path",
            unique=True,
            postgresql_where=text("status = 'PENDING'"),
        ),
        Index("ix_file_cleanup_tasks_status", "status", "created_at"),
        CheckConstraint(_in("status", FileCleanupStatus), name="ck_file_cleanup_tasks_status"),
    )

    storage_provider: Mapped[str] = mapped_column(String(50), nullable=False)
    #: Opaque (an ObjectId in GridFS, `<org>/<uuid>.<ext>` on disk): names no one.
    storage_path: Mapped[str] = mapped_column(String(500), nullable=False)
    file_kind: Mapped[str] = mapped_column(String(50), nullable=False)
    identity_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("candidate_lifecycle_identities.id", ondelete="SET NULL"),
        nullable=True,
    )
    candidate_ref: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default=FileCleanupStatus.PENDING.value
    )
    #: removed / already_missing / kept_referenced, once resolved.
    outcome: Mapped[str | None] = mapped_column(String(32), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    last_error_type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    last_attempt_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
