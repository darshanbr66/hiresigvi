"""Platform administration: runtime settings and the platform audit trail.

`PlatformSetting` holds the switches the SUPER_ADMIN control center flips
(app/services/platform_settings_service.py owns the registry of what may be
stored here, each with a default used while no row exists). A row with
`organization_id` NULL is platform-wide; otherwise it applies to that one
organization. Tenants may *read* the platform-wide rows and their own (the
apply flow needs them); only the RLS bypass — i.e. a SUPER_ADMIN request —
may write.

`PlatformAuditEvent` is the platform-level audit trail (logins of platform
administrators, setting changes, grants/revocations, retries, organization
and account status changes). Append-only, enforced by a trigger that
refuses every UPDATE and DELETE; readable and writable only under the RLS
bypass. Organization-level audit stays in `activities`.
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Index, String, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.db.base import Base
from app.db.mixins import TimestampMixin, UUIDPrimaryKeyMixin


class PlatformSetting(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "platform_settings"
    __table_args__ = (
        Index(
            "uq_platform_settings_platform_key",
            "key",
            unique=True,
            postgresql_where=text("organization_id IS NULL"),
        ),
        Index(
            "uq_platform_settings_org_key",
            "organization_id",
            "key",
            unique=True,
            postgresql_where=text("organization_id IS NOT NULL"),
        ),
    )

    organization_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=True
    )
    key: Mapped[str] = mapped_column(String(100), nullable=False)
    value: Mapped[Any] = mapped_column(JSONB, nullable=False)
    updated_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )


class PlatformAuditEvent(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "platform_audit_events"
    __table_args__ = (
        Index("ix_platform_audit_events_occurred", "occurred_at"),
        Index("ix_platform_audit_events_action", "action", "occurred_at"),
        Index("ix_platform_audit_events_org", "organization_id", "occurred_at"),
    )

    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    # Plain ids and snapshots, no foreign keys: an append-only row must never
    # be changed by an ON DELETE action.
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    #: Staff account email at the time (never a candidate's).
    actor_email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    organization_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    target_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    target_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    outcome: Mapped[str] = mapped_column(String(16), nullable=False, server_default="SUCCESS")
    details: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, server_default=text("'{}'::jsonb")
    )
    client_ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
