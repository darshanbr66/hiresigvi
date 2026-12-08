"""Super Admin control center: overview, organizations, settings, users,
diagnostics and the platform audit trail — SUPER_ADMIN only.

Handlers only translate HTTP to service calls (CLAUDE.md § 5); every
change is audited by the service it calls (or here, for the few that are
pure reads of a service elsewhere, such as a manual job run).
"""

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_super_admin
from app.api.v1.admin.deps import admin_mutation, request_ip, scope_to_organization
from app.core import calendar_reminders as background_loop
from app.core.config import get_settings
from app.core.exceptions import NotFoundError
from app.core.runtime_settings import (
    AUTO_RETRY_FILE_CLEANUP,
    BACKGROUND_PROCESSING,
    MAINTENANCE_MODE,
    get_platform_flag,
)
from app.db import mongo
from app.db.session import get_db
from app.integrations.email import email_provider_status
from app.models.lifecycle import CandidateLifecycleEvent, CandidateLifecycleIdentity, LifecycleOutcome
from app.models.organization import Organization
from app.models.platform import PlatformAuditEvent
from app.models.user import User
from app.schemas.platform_admin import (
    AdminOrganization,
    AdminUserResponse,
    AuditEventResponse,
    BackupResponse,
    CleanupSummaryResponse,
    ConnectivityResponse,
    DatabaseResponse,
    EmailProviderResponse,
    EmailResponse,
    JobsResponse,
    LifecycleTotalsResponse,
    OrganizationLifecycleTotals,
    OrganizationOverviewResponse,
    OrganizationStatsResponse,
    OrganizationStatusRequest,
    OverviewResponse,
    PlatformCountsResponse,
    PlatformErrorEntry,
    RoleResponse,
    SettingResponse,
    SettingUpdateRequest,
    StorageResponse,
    UserRoleRequest,
    UserStatusRequest,
)
from app.services import (
    candidate_lifecycle_service,
    organization_service,
    platform_admin_service,
    platform_audit_service,
    platform_diagnostics_service,
    platform_settings_service,
)
from app.services.platform_settings_service import SettingState

router = APIRouter(tags=["admin-control-center"])


# --- helpers --------------------------------------------------------------------------------


def _stats(stats: platform_admin_service.OrganizationStats) -> OrganizationStatsResponse:
    return OrganizationStatsResponse(
        organization=AdminOrganization.model_validate(stats.organization),
        users=stats.users,
        active_users=stats.active_users,
        candidates=stats.candidates,
        applications=stats.applications,
        open_jobs=stats.open_jobs,
        pending_file_cleanups=stats.pending_file_cleanups,
    )


def _setting(state: SettingState) -> SettingResponse:
    d = state.definition
    return SettingResponse(
        key=d.key,
        scope=d.scope.value,
        tone=d.tone.value,
        label=d.label,
        description=d.description,
        effect=d.effect,
        default=d.default,
        value=state.value,
        is_default=state.is_default,
        organization_id=state.organization_id,
        updated_at=state.updated_at,
        updated_by_email=state.updated_by_email,
        available=state.available,
        unavailable_reason=state.unavailable_reason,
    )


def _user(entry: platform_admin_service.UserEntry) -> AdminUserResponse:
    user = entry.user
    return AdminUserResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        is_active=user.is_active,
        is_platform_admin=user.organization_id is None,
        organization_id=user.organization_id,
        organization_name=entry.organization_name,
        organization_slug=entry.organization_slug,
        roles=entry.roles,
        last_login_at=user.last_login_at,
        created_at=user.created_at,
    )


async def _email(db: AsyncSession, since: datetime, organization_id: uuid.UUID | None = None) -> EmailResponse:
    delivery = await platform_diagnostics_service.email_delivery(
        db, since=since, organization_id=organization_id
    )
    return EmailResponse(
        provider=EmailProviderResponse.model_validate(email_provider_status()),
        since=since,
        sent=delivery.sent,
        failed=delivery.failed,
        uncertain=delivery.uncertain,
        recent_failures=[f.__dict__ for f in delivery.recent_failures],  # type: ignore[misc]
        queue=(
            "No email queue: messages are sent synchronously when they are triggered, so "
            "nothing is ever pending. Failures are recorded in the organization's activity log."
        ),
    )


# --- overview ------------------------------------------------------------------------------


@router.get("/overview", response_model=OverviewResponse)
async def overview(
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> OverviewResponse:
    """Platform-wide figures from live data. `date_from`/`date_to` narrow
    the candidate/application counts and the email window (default: the
    last 7 days for email)."""
    counts = await platform_admin_service.platform_counts(db, date_from=date_from, date_to=date_to)
    totals = await candidate_lifecycle_service.totals(db, None)
    organizations = list(await db.scalars(select(Organization).order_by(Organization.name)))
    by_org = []
    for org in organizations:
        org_totals = await candidate_lifecycle_service.totals(db, org.id)
        by_org.append(
            OrganizationLifecycleTotals(
                organization_id=org.id,
                organization_name=org.name,
                organization_slug=org.slug,
                **org_totals.__dict__,
            )
        )
    jobs = await platform_diagnostics_service.jobs(db)
    slugs = {org.id: org.slug for org in organizations}

    errors: list[PlatformErrorEntry] = []
    for event in await db.scalars(
        select(PlatformAuditEvent)
        .where(PlatformAuditEvent.outcome == "FAILURE")
        .order_by(PlatformAuditEvent.occurred_at.desc())
        .limit(10)
    ):
        errors.append(
            PlatformErrorEntry(
                source="audit",
                occurred_at=event.occurred_at,
                action=event.action,
                organization_id=event.organization_id,
                organization_slug=slugs.get(event.organization_id) if event.organization_id else None,
                reference=event.target_id,
                error=(event.details or {}).get("error_type"),
            )
        )
    for event, reference in await db.execute(
        select(CandidateLifecycleEvent, CandidateLifecycleIdentity.reference)
        .outerjoin(
            CandidateLifecycleIdentity,
            CandidateLifecycleIdentity.id == CandidateLifecycleEvent.identity_id,
        )
        .where(
            CandidateLifecycleEvent.outcome == LifecycleOutcome.FAILURE.value,
            CandidateLifecycleEvent.event_type != "REAPPLY_BLOCKED",
        )
        .order_by(CandidateLifecycleEvent.occurred_at.desc())
        .limit(10)
    ):
        errors.append(
            PlatformErrorEntry(
                source="lifecycle",
                occurred_at=event.occurred_at,
                action=event.event_type,
                organization_id=event.organization_id,
                organization_slug=slugs.get(event.organization_id),
                reference=reference,
                error=(event.details or {}).get("error_type")
                or (event.details or {}).get("error_code"),
            )
        )
    errors.sort(key=lambda e: e.occurred_at, reverse=True)
    latest_admin = await db.scalars(
        select(PlatformAuditEvent).order_by(PlatformAuditEvent.occurred_at.desc()).limit(10)
    )
    mongodb = "not_configured"
    if get_settings().mongodb_uri:
        mongodb = "ok" if await mongo.ping_mongo() else "unreachable"
    return OverviewResponse(
        counts=PlatformCountsResponse.model_validate(counts),
        lifecycle=LifecycleTotalsResponse(**totals.__dict__),
        lifecycle_by_organization=by_org,
        cleanup=CleanupSummaryResponse.model_validate(jobs.cleanup),
        jobs_failed=sum(1 for j in jobs.jobs if j.last_outcome == "failed") + jobs.cleanup.pending,
        jobs_pending=jobs.pending_reminders + jobs.cleanup.pending,
        email=await _email(db, date_from or datetime.now(UTC) - timedelta(days=7)),
        connectivity=ConnectivityResponse(
            database="ok" if await platform_diagnostics_service.database_reachable() else "unreachable",
            mongodb=mongodb,  # type: ignore[arg-type]
            redis="not_deployed",
            maintenance_mode=get_platform_flag(MAINTENANCE_MODE),
        ),
        backup_state=platform_diagnostics_service.backups().state,
        latest_errors=errors[:10],
        latest_admin_activity=[AuditEventResponse.model_validate(e) for e in latest_admin],
    )


# --- organizations --------------------------------------------------------------------------


@router.get("/organizations/directory", response_model=list[OrganizationStatsResponse])
async def organization_directory(
    q: str | None = Query(default=None, max_length=100),
    status: str | None = Query(default=None, pattern="^(ACTIVE|SUSPENDED)$"),
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> list[OrganizationStatsResponse]:
    return [
        _stats(s)
        for s in await platform_admin_service.organization_directory(db, query=q, status=status)
    ]


@router.get("/organizations/by-slug/{slug}", response_model=AdminOrganization)
async def organization_by_slug(
    slug: str,
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> AdminOrganization:
    """Exact slug (or a recorded former slug); suspended organizations included."""
    organization = await organization_service.get_organization_by_slug(
        db, slug.strip().lower(), include_suspended=True
    )
    if organization is None:
        raise NotFoundError("No organization has this slug.")
    return AdminOrganization.model_validate(organization)


@router.post("/organizations/{organization_id}/select", status_code=204)
async def select_organization(
    organization_id: uuid.UUID,
    request: Request,
    actor: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Records that the administrator switched the control center to this
    organization (audit trail only; selection itself is client state)."""
    organization = await platform_admin_service.get_organization(db, organization_id)
    await platform_audit_service.record(
        db,
        action="ORGANIZATION_SELECTED",
        actor=actor,
        organization_id=organization.id,
        target_type="organization",
        target_id=organization.slug,
        client_ip=request_ip(request),
    )
    return Response(status_code=204)


@router.post("/organizations/{organization_id}/status", response_model=AdminOrganization)
async def set_organization_status(
    organization_id: uuid.UUID,
    payload: OrganizationStatusRequest,
    request: Request,
    actor: User = Depends(admin_mutation),
    db: AsyncSession = Depends(get_db),
) -> AdminOrganization:
    organization = await platform_admin_service.set_organization_status(
        db,
        organization_id=organization_id,
        status=payload.status,
        actor=actor,
        client_ip=request_ip(request),
    )
    return AdminOrganization.model_validate(organization)


@router.get("/organizations/{organization_id}/overview", response_model=OrganizationOverviewResponse)
async def organization_overview(
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> OrganizationOverviewResponse:
    """One organization's figures, read under its own tenant context."""
    directory = await platform_admin_service.organization_directory(db, query=organization.slug)
    stats = next(s for s in directory if s.organization.id == organization.id)
    totals = await candidate_lifecycle_service.totals(db, organization.id)
    settings = await platform_settings_service.list_states(db, organization_id=organization.id)
    delivery = await platform_diagnostics_service.email_delivery(
        db, since=datetime.now(UTC) - timedelta(days=30), organization_id=organization.id
    )
    return OrganizationOverviewResponse(
        stats=_stats(stats),
        lifecycle=LifecycleTotalsResponse(**totals.__dict__),
        settings=[_setting(s) for s in settings],
        email_sent_30d=delivery.sent,
        email_failed_30d=delivery.failed + delivery.uncertain,
    )


# --- settings -----------------------------------------------------------------------------


@router.get("/settings", response_model=list[SettingResponse])
async def list_settings(
    organization_id: uuid.UUID | None = None,
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> list[SettingResponse]:
    """The platform switches, plus the organization's own when one is given."""
    if organization_id is not None:
        await platform_admin_service.get_organization(db, organization_id)
    states = await platform_settings_service.list_states(db, organization_id=organization_id)
    return [_setting(s) for s in states]


@router.put("/settings/{key}", response_model=SettingResponse)
async def update_setting(
    key: str,
    payload: SettingUpdateRequest,
    request: Request,
    actor: User = Depends(admin_mutation),
    db: AsyncSession = Depends(get_db),
) -> SettingResponse:
    """Persists and audits one switch; a platform switch takes effect at
    once. Setting the current value again changes and records nothing."""
    if payload.organization_id is not None:
        await platform_admin_service.get_organization(db, payload.organization_id)
    state = await platform_settings_service.set_bool(
        db,
        key=key,
        value=payload.value,
        organization_id=payload.organization_id,
        actor=actor,
        client_ip=request_ip(request),
    )
    return _setting(state)


# --- users and roles ----------------------------------------------------------------------


@router.get("/users", response_model=list[AdminUserResponse])
async def list_users(
    response: Response,
    q: str | None = Query(default=None, max_length=100),
    organization_id: uuid.UUID | None = None,
    super_admins_only: bool = False,
    role: str | None = Query(default=None, max_length=100),
    is_active: bool | None = None,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> list[AdminUserResponse]:
    entries, total = await platform_admin_service.list_users(
        db,
        platform_admin_service.UserFilters(
            query=q,
            organization_id=organization_id,
            super_admins_only=super_admins_only,
            role=role,
            is_active=is_active,
        ),
        offset=offset,
        limit=limit,
    )
    response.headers["X-Total-Count"] = str(total)
    return [_user(e) for e in entries]


@router.post("/users/{user_id}/status", response_model=AdminUserResponse)
async def set_user_status(
    user_id: uuid.UUID,
    payload: UserStatusRequest,
    request: Request,
    actor: User = Depends(admin_mutation),
    db: AsyncSession = Depends(get_db),
) -> AdminUserResponse:
    """409 `last_super_admin` / `own_account` for platform accounts; an
    organization's own rules (never its last Org Admin) for tenant ones."""
    entry = await platform_admin_service.set_user_active(
        db,
        user_id=user_id,
        active=payload.active,
        actor=actor,
        reason=payload.reason,
        client_ip=request_ip(request),
    )
    return _user(entry)


@router.put("/users/{user_id}/role", response_model=AdminUserResponse)
async def set_user_role(
    user_id: uuid.UUID,
    payload: UserRoleRequest,
    request: Request,
    actor: User = Depends(admin_mutation),
    db: AsyncSession = Depends(get_db),
) -> AdminUserResponse:
    entry = await platform_admin_service.change_role(
        db, user_id=user_id, role_name=payload.role, actor=actor, client_ip=request_ip(request)
    )
    return _user(entry)


@router.get("/roles", response_model=list[RoleResponse])
async def list_roles(
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> list[RoleResponse]:
    return [RoleResponse(**r.__dict__) for r in await platform_admin_service.role_matrix(db)]


# --- audit ----------------------------------------------------------------------------------


@router.get("/audit", response_model=list[AuditEventResponse])
async def list_audit(
    response: Response,
    action: str | None = Query(default=None, max_length=80),
    actor: str | None = Query(default=None, max_length=320),
    organization_id: uuid.UUID | None = None,
    outcome: str | None = Query(default=None, pattern="^(SUCCESS|FAILURE)$"),
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> list[AuditEventResponse]:
    events, total = await platform_audit_service.list_events(
        db,
        platform_audit_service.AuditFilters(
            action=action,
            actor=actor,
            organization_id=organization_id,
            outcome=outcome,
            date_from=date_from,
            date_to=date_to,
        ),
        offset=offset,
        limit=limit,
    )
    response.headers["X-Total-Count"] = str(total)
    return [AuditEventResponse.model_validate(e) for e in events]


@router.get("/audit/actions", response_model=list[str])
async def list_audit_actions(
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> list[str]:
    return await platform_audit_service.distinct_actions(db)


# --- diagnostics ----------------------------------------------------------------------------


@router.get("/system/database", response_model=DatabaseResponse)
async def database_diagnostics(
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> DatabaseResponse:
    return DatabaseResponse.model_validate(await platform_diagnostics_service.database(db))


@router.get("/system/storage", response_model=StorageResponse)
async def storage_diagnostics(
    check_orphans: bool = False,
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> StorageResponse:
    """`check_orphans=true` compares GridFS with PostgreSQL's references
    (read-only; nothing is deleted)."""
    return StorageResponse.model_validate(
        await platform_diagnostics_service.storage(db, check_orphans=check_orphans)
    )


@router.get("/system/backups", response_model=BackupResponse)
async def backup_status(_: User = Depends(get_current_super_admin)) -> BackupResponse:
    return BackupResponse.model_validate(platform_diagnostics_service.backups())


@router.get("/system/jobs", response_model=JobsResponse)
async def jobs_status(
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> JobsResponse:
    jobs = await platform_diagnostics_service.jobs(db)
    return JobsResponse(
        loop_running=jobs.loop_running,
        loop_started_at=jobs.loop_started_at,
        last_tick_at=jobs.last_tick_at,
        jobs=[j.__dict__ for j in jobs.jobs],
        pending_reminders=jobs.pending_reminders,
        overdue_reminders=jobs.overdue_reminders,
        cleanup=CleanupSummaryResponse.model_validate(jobs.cleanup),
        queue_backend=jobs.queue_backend,
        background_processing_enabled=get_platform_flag(BACKGROUND_PROCESSING),
        auto_file_cleanup_enabled=get_platform_flag(AUTO_RETRY_FILE_CLEANUP),
    )


_RUNNABLE_JOBS = {
    "calendar_reminders": background_loop._reminders,
    "file_cleanup_retry": background_loop._file_cleanup,
}


@router.post("/system/jobs/{name}/run", response_model=JobsResponse)
async def run_job_now(
    name: str,
    request: Request,
    actor: User = Depends(admin_mutation),
    db: AsyncSession = Depends(get_db),
) -> JobsResponse:
    """Runs one background job now, in its own session (both jobs are
    idempotent: a reminder fires once, a cleanup re-checks references)."""
    job = _RUNNABLE_JOBS.get(name)
    if job is None:
        raise NotFoundError("Unknown background job.")
    await background_loop.run_job(name, job)
    stats = background_loop.job_stats[name]
    await platform_audit_service.record(
        db,
        action="BACKGROUND_JOB_RUN",
        actor=actor,
        target_type="background_job",
        target_id=name,
        outcome="SUCCESS" if stats.last_outcome == "success" else "FAILURE",
        details={"result": stats.last_result, "error_type": stats.last_error_type},
        client_ip=request_ip(request),
    )
    return await jobs_status(actor, db)


@router.get("/system/email", response_model=EmailResponse)
async def email_status(
    days: int = Query(default=7, ge=1, le=365),
    organization_id: uuid.UUID | None = None,
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> EmailResponse:
    return await _email(db, datetime.now(UTC) - timedelta(days=days), organization_id)
