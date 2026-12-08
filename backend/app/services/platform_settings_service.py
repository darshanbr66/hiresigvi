"""Reading and changing the control-center switches
(app/core/runtime_settings.py holds what each switch is and does).

Reads (`get_bool`) run in whatever RLS context the caller has: the
`platform_settings` policies let every tenant read the platform-wide rows
and its own. Writes are SUPER_ADMIN only — the table's write policy needs
the RLS bypass, which only `get_current_super_admin` turns on — and every
change is recorded in the platform audit trail.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError, UnprocessableError
from app.core.runtime_settings import (
    DEFINITIONS,
    SMTP_FALLBACK,
    SettingDefinition,
    SettingScope,
    set_platform_flag,
)
from app.db.rls import rls_bypass_restoring
from app.models.platform import PlatformSetting
from app.models.user import User
from app.services import platform_audit_service


def _definition(key: str) -> SettingDefinition:
    definition = DEFINITIONS.get(key)
    if definition is None:
        raise NotFoundError("Unknown setting.")
    return definition


async def _row(
    db: AsyncSession, key: str, organization_id: uuid.UUID | None
) -> PlatformSetting | None:
    org_filter = (
        PlatformSetting.organization_id.is_(None)
        if organization_id is None
        else PlatformSetting.organization_id == organization_id
    )
    row: PlatformSetting | None = await db.scalar(
        select(PlatformSetting).where(PlatformSetting.key == key, org_filter)
    )
    return row


async def get_bool(
    db: AsyncSession, key: str, organization_id: uuid.UUID | None = None
) -> bool:
    definition = _definition(key)
    if definition.scope is SettingScope.ORGANIZATION and organization_id is None:
        raise ValueError(f"{key} is an organization setting: organization_id is required.")
    row = await _row(
        db, key, organization_id if definition.scope is SettingScope.ORGANIZATION else None
    )
    return definition.default if row is None else bool(row.value)


@dataclass(frozen=True)
class SettingState:
    definition: SettingDefinition
    organization_id: uuid.UUID | None
    value: bool
    is_default: bool
    updated_at: datetime | None
    updated_by_email: str | None
    #: False when the switch can't have any effect in this deployment.
    available: bool
    unavailable_reason: str | None


def _availability(key: str) -> tuple[bool, str | None]:
    if key == SMTP_FALLBACK:
        from app.integrations.email import email_provider_status

        status = email_provider_status()
        if not (status.primary_configured and status.fallback_configured):
            return False, "Needs both Resend and SMTP configured on the server."
    return True, None


async def _state(
    db: AsyncSession, definition: SettingDefinition, organization_id: uuid.UUID | None
) -> SettingState:
    row = await _row(db, definition.key, organization_id)
    updated_by = await db.get(User, row.updated_by_user_id) if row and row.updated_by_user_id else None
    available, reason = _availability(definition.key)
    return SettingState(
        definition=definition,
        organization_id=organization_id,
        value=definition.default if row is None else bool(row.value),
        is_default=row is None,
        updated_at=row.updated_at if row else None,
        updated_by_email=updated_by.email if updated_by else None,
        available=available,
        unavailable_reason=reason,
    )


async def list_states(
    db: AsyncSession, *, organization_id: uuid.UUID | None
) -> list[SettingState]:
    """Platform switches, plus the organization's own when one is given.
    Caller holds the RLS bypass (SUPER_ADMIN)."""
    states = []
    for definition in DEFINITIONS.values():
        if definition.scope is SettingScope.PLATFORM:
            states.append(await _state(db, definition, None))
        elif organization_id is not None:
            states.append(await _state(db, definition, organization_id))
    return states


async def set_bool(
    db: AsyncSession,
    *,
    key: str,
    value: bool,
    organization_id: uuid.UUID | None,
    actor: User,
    client_ip: str | None,
) -> SettingState:
    """Persists one switch and audits it, in one committed transaction; a
    platform switch takes effect in this process at once. Setting a switch
    to the value it already has changes nothing and records nothing."""
    definition = _definition(key)
    if definition.scope is SettingScope.ORGANIZATION and organization_id is None:
        raise UnprocessableError("Select an organization for this setting.", code="organization_required")
    if definition.scope is SettingScope.PLATFORM:
        organization_id = None

    async with rls_bypass_restoring(db):
        row = await _row(db, key, organization_id)
        if row is not None:
            await db.refresh(row, with_for_update=True)
        previous = definition.default if row is None else bool(row.value)
        if previous != value or row is None:
            if row is None:
                row = PlatformSetting(
                    organization_id=organization_id,
                    key=key,
                    value=value,
                    updated_by_user_id=actor.id,
                )
                db.add(row)
            else:
                row.value = value
                row.updated_by_user_id = actor.id
            await db.flush()
        if previous != value:
            await platform_audit_service.record(
                db,
                action="SETTING_CHANGED",
                actor=actor,
                organization_id=organization_id,
                target_type="setting",
                target_id=key,
                details={"key": key, "from": previous, "to": value},
                client_ip=client_ip,
            )
        state = await _state(db, definition, organization_id)
    await db.commit()
    if definition.scope is SettingScope.PLATFORM:
        set_platform_flag(key, value)
    return state
