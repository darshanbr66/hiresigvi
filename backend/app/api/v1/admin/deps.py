"""Dependencies shared by the Super Admin control center routes.

- `admin_mutation`: SUPER_ADMIN, plus a per-account budget on changes
  (ADMIN_MUTATION_LIMIT_PER_MINUTE) — a runaway script or a stolen session
  can't flip switches or grant permissions in bulk.
- `scope_to_organization`: for every organization-scoped page. The
  SUPER_ADMIN dependency turns the RLS bypass on for the whole request; this
  turns it back *off* and sets that one organization's tenant context, so
  everything the request reads or writes is confined to the selected
  organization by PostgreSQL itself, not only by the services' own filters
  (docs/security.md § Super Admin control center). Platform audit writes
  re-enter the bypass briefly (`rls_bypass_restoring`).
"""

import uuid
from functools import lru_cache

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_super_admin
from app.core.config import get_settings
from app.core.exceptions import NotFoundError, TooManyRequestsError
from app.core.rate_limit import SlidingWindowRateLimiter, client_key
from app.db.rls import set_rls_bypass, set_tenant_context
from app.db.session import get_db
from app.models.organization import Organization
from app.models.user import User


@lru_cache
def mutation_limiter() -> SlidingWindowRateLimiter:
    return SlidingWindowRateLimiter(limit=get_settings().admin_mutation_limit_per_minute)


async def admin_mutation(user: User = Depends(get_current_super_admin)) -> User:
    limiter = mutation_limiter()
    if not limiter.allow(str(user.id)):
        raise TooManyRequestsError(
            "Too many administrative changes in a short time. Wait a minute and try again.",
            code="admin_rate_limited",
            retry_after=limiter.retry_after(str(user.id)),
        )
    return user


def request_ip(request: Request) -> str:
    return client_key(request)


async def scope_to_organization(
    organization_id: uuid.UUID,
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> Organization:
    organization = await db.get(Organization, organization_id)  # still under the bypass
    if organization is None:
        raise NotFoundError("Organization not found.")
    await set_rls_bypass(db, enabled=False)
    await set_tenant_context(db, organization.id)
    return organization
