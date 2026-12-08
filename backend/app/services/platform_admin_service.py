"""Super Admin control center: platform-wide figures, organizations and
staff accounts.

Every function here runs inside a SUPER_ADMIN request. Platform-wide reads
(the overview, the organization and user directories) run under the RLS
bypass `get_current_super_admin` turns on; organization-scoped work is done
by the caller after `api/v1/admin/deps.scope_to_organization` has replaced
the bypass with that one organization's tenant context. Every change is
recorded on the platform audit trail (platform_audit_service) and, where
the organization has its own Activity log, there too.

Nothing here returns candidate personal data: candidates are only ever
counted.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from typing import Any, cast

from sqlalchemy import ColumnElement, CursorResult, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.core.exceptions import ConflictError, NotFoundError
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.job import Job
from app.models.lifecycle import FileCleanupStatus, FileCleanupTask
from app.models.organization import Organization, OrganizationStatus
from app.models.rbac import Permission, Role, RolePermission, UserRole
from app.models.user import User, UserRefreshToken
from app.services import activity_service, platform_audit_service, user_service

SUPER_ADMIN_ROLE = "SUPER_ADMIN"


# --- organizations ---------------------------------------------------------------------


@dataclass(frozen=True)
class OrganizationStats:
    organization: Organization
    users: int
    active_users: int
    candidates: int
    applications: int
    open_jobs: int
    pending_file_cleanups: int


async def _count_by_org(
    db: AsyncSession, column: InstrumentedAttribute[Any], *where: ColumnElement[bool]
) -> dict[uuid.UUID, int]:
    rows = await db.execute(select(column, func.count()).where(*where).group_by(column))
    return {org_id: int(n) for org_id, n in rows}


async def organization_directory(
    db: AsyncSession, *, query: str | None = None, status: str | None = None
) -> list[OrganizationStats]:
    """Every organization with its operational counts. Caller holds the
    RLS bypass."""
    conditions: list[ColumnElement[bool]] = []
    if query:
        term = f"%{query.strip().lower()}%"
        conditions.append(
            or_(func.lower(Organization.name).like(term), func.lower(Organization.slug).like(term))
        )
    if status:
        conditions.append(Organization.status == status)
    organizations = list(
        await db.scalars(select(Organization).where(*conditions).order_by(Organization.name))
    )
    users = await _count_by_org(db, User.organization_id, User.organization_id.is_not(None))
    active = await _count_by_org(
        db, User.organization_id, User.organization_id.is_not(None), User.is_active.is_(True)
    )
    candidates = await _count_by_org(db, Candidate.organization_id, Candidate.deleted_at.is_(None))
    applications = await _count_by_org(
        db, Application.organization_id, Application.deleted_at.is_(None)
    )
    jobs = await _count_by_org(
        db, Job.organization_id, Job.status == "OPEN", Job.deleted_at.is_(None)
    )
    cleanups = await _count_by_org(
        db,
        FileCleanupTask.organization_id,
        FileCleanupTask.status == FileCleanupStatus.PENDING.value,
    )
    return [
        OrganizationStats(
            organization=org,
            users=users.get(org.id, 0),
            active_users=active.get(org.id, 0),
            candidates=candidates.get(org.id, 0),
            applications=applications.get(org.id, 0),
            open_jobs=jobs.get(org.id, 0),
            pending_file_cleanups=cleanups.get(org.id, 0),
        )
        for org in organizations
    ]


async def get_organization(db: AsyncSession, organization_id: uuid.UUID) -> Organization:
    organization = await db.get(Organization, organization_id)
    if organization is None:
        raise NotFoundError("Organization not found.")
    return organization


async def set_organization_status(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    status: OrganizationStatus,
    actor: User,
    client_ip: str | None,
) -> Organization:
    """Suspending closes the organization's careers site and apply flow
    (its slug answers 404) and signs its staff out of the platform: sign-in
    and every authenticated request are refused (auth_service), and their
    refresh tokens are revoked here. No data is touched. Reactivating
    restores access. Setting the status it already has changes nothing."""
    organization = await db.get(Organization, organization_id, with_for_update=True)
    if organization is None:
        raise NotFoundError("Organization not found.")
    previous = organization.status
    if previous == status:
        return organization
    organization.status = status
    revoked = 0
    if status == OrganizationStatus.SUSPENDED:
        result = await db.execute(
            update(UserRefreshToken)
            .where(
                UserRefreshToken.user_id.in_(
                    select(User.id).where(User.organization_id == organization_id)
                ),
                UserRefreshToken.revoked_at.is_(None),
            )
            .values(revoked_at=func.now())
        )
        revoked = cast(CursorResult[Any], result).rowcount or 0
    await db.flush()
    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="ORGANIZATION_SUSPENDED"
        if status == OrganizationStatus.SUSPENDED
        else "ORGANIZATION_REACTIVATED",
        entity_type="organization",
        entity_id=organization_id,
        entity_label=organization.name,
        description=(
            "A platform administrator suspended this organization's access to the platform."
            if status == OrganizationStatus.SUSPENDED
            else "A platform administrator restored this organization's access to the platform."
        ),
    )
    await platform_audit_service.record(
        db,
        action="ORGANIZATION_STATUS_CHANGED",
        actor=actor,
        organization_id=organization_id,
        target_type="organization",
        target_id=organization.slug,
        details={"from": previous.value, "to": status.value, "sessions_revoked": revoked},
        client_ip=client_ip,
    )
    return organization


# --- users and roles -------------------------------------------------------------------


@dataclass(frozen=True)
class UserEntry:
    user: User
    roles: list[str]
    organization_name: str | None
    organization_slug: str | None


@dataclass(frozen=True)
class UserFilters:
    query: str | None = None
    organization_id: uuid.UUID | None = None
    super_admins_only: bool = False
    role: str | None = None
    is_active: bool | None = None


async def list_users(
    db: AsyncSession, filters: UserFilters, *, offset: int, limit: int
) -> tuple[list[UserEntry], int]:
    """Staff accounts across the platform (never a password hash or token).
    Caller holds the RLS bypass."""
    conditions: list[ColumnElement[bool]] = []
    if filters.query:
        term = f"%{filters.query.strip().lower()}%"
        conditions.append(or_(func.lower(User.email).like(term), func.lower(User.full_name).like(term)))
    if filters.super_admins_only:
        conditions.append(User.organization_id.is_(None))
    elif filters.organization_id:
        conditions.append(User.organization_id == filters.organization_id)
    if filters.role:
        conditions.append(
            User.id.in_(
                select(UserRole.user_id)
                .join(Role, Role.id == UserRole.role_id)
                .where(Role.name == filters.role)
            )
        )
    if filters.is_active is not None:
        conditions.append(User.is_active.is_(filters.is_active))
    total = int(await db.scalar(select(func.count(User.id)).where(*conditions)) or 0)
    rows = list(
        await db.execute(
            select(User, Organization.name, Organization.slug)
            .outerjoin(Organization, Organization.id == User.organization_id)
            .where(*conditions)
            .order_by(User.organization_id.is_not(None), Organization.name, User.full_name)
            .offset(offset)
            .limit(limit)
        )
    )
    roles = await _roles_of(db, [user.id for user, _, _ in rows])
    return [
        UserEntry(user=user, roles=roles.get(user.id, []), organization_name=name, organization_slug=slug)
        for user, name, slug in rows
    ], total


async def _roles_of(db: AsyncSession, user_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    if not user_ids:
        return {}
    result: dict[uuid.UUID, list[str]] = {}
    for user_id, name in await db.execute(
        select(UserRole.user_id, Role.name)
        .join(Role, Role.id == UserRole.role_id)
        .where(UserRole.user_id.in_(user_ids))
        .order_by(Role.name)
    ):
        result.setdefault(user_id, []).append(name)
    return result


async def _active_super_admins(db: AsyncSession, *, exclude: uuid.UUID | None = None) -> int:
    conditions = [
        User.organization_id.is_(None),
        User.is_active.is_(True),
        Role.name == SUPER_ADMIN_ROLE,
    ]
    if exclude is not None:
        conditions.append(User.id != exclude)
    return int(
        await db.scalar(
            select(func.count(func.distinct(User.id)))
            .select_from(User)
            .join(UserRole, UserRole.user_id == User.id)
            .join(Role, Role.id == UserRole.role_id)
            .where(*conditions)
        )
        or 0
    )


async def set_user_active(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    active: bool,
    actor: User,
    reason: str | None,
    client_ip: str | None,
) -> UserEntry:
    """Deactivates or reactivates a staff account. A tenant account goes
    through the organization's own rules (user_service — e.g. never the
    organization's last Org Admin). A platform administrator account can
    never be the caller's own, nor the last active Super Admin. Deactivating
    also revokes the account's refresh tokens."""
    target = await db.get(User, user_id, with_for_update=True)
    if target is None:
        raise NotFoundError("User not found.")
    if target.is_active == active:
        raise ConflictError(
            "This account is already active." if active else "This account is already deactivated.",
            code="no_change",
        )
    if target.organization_id is None:
        if target.id == actor.id:
            raise ConflictError("You cannot deactivate your own account.", code="own_account")
        if not active and await _active_super_admins(db, exclude=target.id) < 1:
            raise ConflictError(
                "This is the last active platform administrator account and cannot be "
                "deactivated.",
                code="last_super_admin",
            )
        target.is_active = active
        await db.flush()
    elif active:
        await user_service.reactivate_user(db, actor=actor, target=target, can_manage_admins=True)
    else:
        await user_service.deactivate_user(
            db, actor=actor, target=target, reason=reason, can_manage_admins=True
        )
    if not active:
        await user_service_revoke_tokens(db, target.id)
    await platform_audit_service.record(
        db,
        action="USER_REACTIVATED" if active else "USER_DEACTIVATED",
        actor=actor,
        organization_id=target.organization_id,
        target_type="user",
        target_id=target.id,
        details={"email": target.email, "reason": reason} if reason else {"email": target.email},
        client_ip=client_ip,
    )
    return await _entry(db, target)


async def user_service_revoke_tokens(db: AsyncSession, user_id: uuid.UUID) -> None:
    from app.services import auth_service

    await auth_service.revoke_all_refresh_tokens(db, user_id)


async def change_role(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    role_name: str,
    actor: User,
    client_ip: str | None,
) -> UserEntry:
    """Changes a tenant account's role (the organization's own rules apply
    — never removing its last Org Admin). Platform administrator accounts
    have no tenant role to change; SUPER_ADMIN itself can't be granted to a
    tenant account."""
    target = await db.get(User, user_id, with_for_update=True)
    if target is None:
        raise NotFoundError("User not found.")
    if target.organization_id is None:
        raise ConflictError(
            "Platform administrator accounts have no organization role.", code="platform_account"
        )
    if role_name == SUPER_ADMIN_ROLE:
        raise ConflictError(
            "SUPER_ADMIN can't be granted to an organization account.", code="invalid_role"
        )
    previous = await user_service.get_user_role_names(db, target.id)
    await user_service.change_user_role(
        db, actor=actor, target=target, new_role_name=role_name, can_manage_admins=True
    )
    if role_name not in previous:
        await platform_audit_service.record(
            db,
            action="USER_ROLE_CHANGED",
            actor=actor,
            organization_id=target.organization_id,
            target_type="user",
            target_id=target.id,
            details={"email": target.email, "from": previous, "to": [role_name]},
            client_ip=client_ip,
        )
    return await _entry(db, target)


async def _entry(db: AsyncSession, user: User) -> UserEntry:
    organization = await db.get(Organization, user.organization_id) if user.organization_id else None
    return UserEntry(
        user=user,
        roles=await user_service.get_user_role_names(db, user.id),
        organization_name=organization.name if organization else None,
        organization_slug=organization.slug if organization else None,
    )


@dataclass(frozen=True)
class RoleEntry:
    name: str
    description: str | None
    is_platform_role: bool
    permissions: list[str]
    user_count: int


async def role_matrix(db: AsyncSession) -> list[RoleEntry]:
    """The system roles and the permissions each grants (read-only: role
    definitions are code-reviewed seed data, changed only by migration)."""
    roles = list(await db.scalars(select(Role).where(Role.organization_id.is_(None)).order_by(Role.name)))
    permissions: dict[uuid.UUID, list[str]] = {}
    for role_id, code in await db.execute(
        select(RolePermission.role_id, Permission.code)
        .join(Permission, Permission.id == RolePermission.permission_id)
        .order_by(Permission.code)
    ):
        permissions.setdefault(role_id, []).append(code)
    counts = dict(
        (role_id, int(n))
        for role_id, n in await db.execute(
            select(UserRole.role_id, func.count(UserRole.user_id)).group_by(UserRole.role_id)
        )
    )
    return [
        RoleEntry(
            name=role.name,
            description=getattr(role, "description", None),
            is_platform_role=role.name == SUPER_ADMIN_ROLE,
            permissions=permissions.get(role.id, []),
            user_count=counts.get(role.id, 0),
        )
        for role in roles
    ]


# --- overview ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PlatformCounts:
    organizations: int
    active_organizations: int
    suspended_organizations: int
    candidates: int
    applications: int
    users: int
    active_users: int
    super_admins: int
    open_jobs: int


async def platform_counts(
    db: AsyncSession, *, date_from: datetime | None = None, date_to: datetime | None = None
) -> PlatformCounts:
    """Live counts (soft-deleted legacy rows excluded). `date_from`/`date_to`
    restrict candidates and applications to those created in the range.
    Caller holds the RLS bypass."""

    async def count(column: InstrumentedAttribute[Any], *where: ColumnElement[bool]) -> int:
        return int(await db.scalar(select(func.count(column)).where(*where)) or 0)

    candidate_range = []
    application_range = []
    if date_from:
        candidate_range.append(Candidate.created_at >= date_from)
        application_range.append(Application.applied_at >= date_from)
    if date_to:
        candidate_range.append(Candidate.created_at <= date_to)
        application_range.append(Application.applied_at <= date_to)
    return PlatformCounts(
        organizations=await count(Organization.id),
        active_organizations=await count(
            Organization.id, Organization.status == OrganizationStatus.ACTIVE
        ),
        suspended_organizations=await count(
            Organization.id, Organization.status == OrganizationStatus.SUSPENDED
        ),
        candidates=await count(Candidate.id, Candidate.deleted_at.is_(None), *candidate_range),
        applications=await count(
            Application.id, Application.deleted_at.is_(None), *application_range
        ),
        users=await count(User.id, User.organization_id.is_not(None)),
        active_users=await count(
            User.id, User.organization_id.is_not(None), User.is_active.is_(True)
        ),
        super_admins=await _active_super_admins(db),
        open_jobs=await count(Job.id, Job.status == "OPEN", Job.deleted_at.is_(None)),
    )
