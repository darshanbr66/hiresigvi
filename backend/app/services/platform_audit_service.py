"""The platform audit trail (app/models/platform.py § PlatformAuditEvent).

Records what platform administrators do — and what happens to their
accounts (logins, failed logins) — independently of any one organization's
Activity log. Append-only at the database level; the table is only reachable
under the RLS bypass, so writes here use `rls_bypass_restoring` and never
change the RLS state of the request that called them.

Never put candidate personal data in `details`: ids, keys, counts,
before/after values of switches and error codes only.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.rls import rls_bypass_restoring
from app.models.platform import PlatformAuditEvent
from app.models.user import User


async def record(
    db: AsyncSession,
    *,
    action: str,
    actor: User | None,
    organization_id: uuid.UUID | None = None,
    target_type: str | None = None,
    target_id: str | uuid.UUID | None = None,
    outcome: str = "SUCCESS",
    details: dict[str, Any] | None = None,
    client_ip: str | None = None,
) -> None:
    async with rls_bypass_restoring(db):
        db.add(
            PlatformAuditEvent(
                actor_user_id=actor.id if actor else None,
                actor_email=actor.email if actor else None,
                action=action,
                organization_id=organization_id,
                target_type=target_type,
                target_id=str(target_id) if target_id is not None else None,
                outcome=outcome,
                details=details or {},
                client_ip=client_ip,
            )
        )
        await db.flush()


@dataclass(frozen=True)
class AuditFilters:
    action: str | None = None
    actor: str | None = None
    organization_id: uuid.UUID | None = None
    outcome: str | None = None
    date_from: datetime | None = None
    date_to: datetime | None = None


async def list_events(
    db: AsyncSession, filters: AuditFilters, *, offset: int, limit: int
) -> tuple[list[PlatformAuditEvent], int]:
    """Caller must already hold the RLS bypass (a SUPER_ADMIN request)."""
    conditions = []
    if filters.action:
        conditions.append(PlatformAuditEvent.action == filters.action)
    if filters.actor:
        actor = filters.actor.strip()
        actor_conditions = [func.lower(PlatformAuditEvent.actor_email).contains(actor.lower())]
        try:
            actor_conditions.append(PlatformAuditEvent.actor_user_id == uuid.UUID(actor))
        except ValueError:
            pass
        conditions.append(or_(*actor_conditions))
    if filters.organization_id:
        conditions.append(PlatformAuditEvent.organization_id == filters.organization_id)
    if filters.outcome:
        conditions.append(PlatformAuditEvent.outcome == filters.outcome)
    if filters.date_from:
        conditions.append(PlatformAuditEvent.occurred_at >= filters.date_from)
    if filters.date_to:
        conditions.append(PlatformAuditEvent.occurred_at <= filters.date_to)
    total = int(
        await db.scalar(select(func.count(PlatformAuditEvent.id)).where(*conditions)) or 0
    )
    rows = await db.scalars(
        select(PlatformAuditEvent)
        .where(*conditions)
        .order_by(PlatformAuditEvent.occurred_at.desc(), PlatformAuditEvent.id)
        .offset(offset)
        .limit(limit)
    )
    return list(rows), total


async def distinct_actions(db: AsyncSession) -> list[str]:
    rows = await db.scalars(
        select(PlatformAuditEvent.action).distinct().order_by(PlatformAuditEvent.action)
    )
    return list(rows)
