"""Candidate lifecycle and reapplication permissions — SUPER_ADMIN only.

Organization-scoped routes run under that organization's tenant context
(`scope_to_organization`): RLS confines them to the selected organization.
The platform-wide totals run under the bypass.
"""

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_super_admin
from app.api.v1.admin.deps import admin_mutation, request_ip, scope_to_organization
from app.db.rls import rls_bypass_restoring
from app.db.session import get_db
from app.models.lifecycle import (
    CandidateLifecycleEvent,
    CandidateLifecycleIdentity,
    FileCleanupTask,
)
from app.models.organization import Organization
from app.models.user import User
from app.schemas.platform_admin import (
    BackfillResponse,
    CleanupRetryResponse,
    FileCleanupTaskResponse,
    LegacyCandidateResponse,
    LegacyItemResponse,
    LegacyRecordsResponse,
    LifecycleEventResponse,
    LifecycleIdentityDetail,
    LifecycleIdentityResponse,
    LifecycleSearchRequest,
    LifecycleTotalsResponse,
    OrganizationLifecycleTotals,
    PermissionChangeResponse,
)
from app.services import (
    candidate_deletion_service,
    candidate_lifecycle_service,
    legacy_recovery_service,
    platform_audit_service,
)

router = APIRouter(tags=["admin-lifecycle"])
_ORG = "/organizations/{organization_id}/lifecycle"


def identity_response(identity: CandidateLifecycleIdentity) -> LifecycleIdentityResponse:
    return LifecycleIdentityResponse(
        id=identity.id,
        reference=identity.reference,
        fingerprint_prefix=identity.email_fingerprint[:8],
        has_phone_fingerprint=identity.phone_fingerprint is not None,
        profile_exists=identity.current_candidate_id is not None,
        current_candidate_id=identity.current_candidate_id,
        legacy_candidate_id=identity.legacy_candidate_id,
        total_applications=identity.total_applications,
        total_deletions=identity.total_deletions,
        total_reapplications=identity.total_reapplications,
        total_reapply_permissions_granted=identity.total_reapply_permissions_granted,
        reapply_permission=identity.reapply_permission,
        first_application_at=identity.first_application_at,
        last_application_at=identity.last_application_at,
        last_deleted_at=identity.last_deleted_at,
        last_event_at=identity.last_event_at,
        created_at=identity.created_at,
    )


async def _actor_emails(db: AsyncSession, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    """Staff emails for event actors — platform administrators included,
    whose rows the tenant context can't see."""
    if not ids:
        return {}
    async with rls_bypass_restoring(db):
        rows = await db.execute(select(User.id, User.email).where(User.id.in_(ids)))
        return {user_id: email for user_id, email in rows}


async def event_responses(
    db: AsyncSession, rows: list[tuple[CandidateLifecycleEvent, str | None]]
) -> list[LifecycleEventResponse]:
    emails = await _actor_emails(db, {e.actor_user_id for e, _ in rows if e.actor_user_id})
    return [
        LifecycleEventResponse(
            id=event.id,
            identity_id=event.identity_id,
            reference=reference,
            event_type=event.event_type,
            occurred_at=event.occurred_at,
            actor_type=event.actor_type,
            actor_user_id=event.actor_user_id,
            actor_email=emails.get(event.actor_user_id) if event.actor_user_id else None,
            outcome=event.outcome,
            candidate_ref=event.candidate_ref,
            application_ref=event.application_ref,
            details=event.details,
        )
        for event, reference in rows
    ]


# --- platform-wide ------------------------------------------------------------------------


@router.get("/lifecycle/totals", response_model=list[OrganizationLifecycleTotals])
async def lifecycle_totals_by_organization(
    _: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> list[OrganizationLifecycleTotals]:
    organizations = list(await db.scalars(select(Organization).order_by(Organization.name)))
    result = []
    for org in organizations:
        totals = await candidate_lifecycle_service.totals(db, org.id)
        result.append(
            OrganizationLifecycleTotals(
                organization_id=org.id,
                organization_name=org.name,
                organization_slug=org.slug,
                **totals.__dict__,
            )
        )
    return result


# --- one organization ---------------------------------------------------------------------


@router.get(f"{_ORG}/totals", response_model=LifecycleTotalsResponse)
async def organization_totals(
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> LifecycleTotalsResponse:
    totals = await candidate_lifecycle_service.totals(db, organization.id)
    return LifecycleTotalsResponse(**totals.__dict__)


@router.post(f"{_ORG}/identities/search", response_model=list[LifecycleIdentityResponse])
async def search_identities(
    payload: LifecycleSearchRequest,
    response: Response,
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> list[LifecycleIdentityResponse]:
    """POST so a typed email/mobile never lands in a URL or access log;
    both are matched by fingerprint. Total in `X-Total-Count`."""
    identities, total = await candidate_lifecycle_service.list_identities(
        db,
        organization.id,
        candidate_lifecycle_service.IdentityFilters(
            query=payload.query,
            email=payload.email,
            phone=payload.phone,
            permission=payload.permission,
            deleted_only=payload.deleted_only,
            date_from=payload.date_from,
            date_to=payload.date_to,
        ),
        offset=payload.offset,
        limit=payload.limit,
    )
    response.headers["X-Total-Count"] = str(total)
    return [identity_response(i) for i in identities]


@router.get(f"{_ORG}/identities/{{identity_id}}", response_model=LifecycleIdentityDetail)
async def get_identity(
    identity_id: uuid.UUID,
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> LifecycleIdentityDetail:
    identity = await candidate_lifecycle_service.get_identity(db, organization.id, identity_id)
    events, _ = await candidate_lifecycle_service.list_events(
        db,
        organization.id,
        candidate_lifecycle_service.EventFilters(identity_id=identity.id),
        offset=0,
        limit=500,
    )
    return LifecycleIdentityDetail(
        identity=identity_response(identity), events=await event_responses(db, events)
    )


@router.post(
    f"{_ORG}/identities/{{identity_id}}/grant", response_model=PermissionChangeResponse
)
async def grant_reapply_permission(
    identity_id: uuid.UUID,
    request: Request,
    actor: User = Depends(admin_mutation),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> PermissionChangeResponse:
    """Idempotent: granting what is already granted returns `changed:
    false` and counts nothing. 409 `developer_override_disabled` for a live
    profile while the override switch is off; `reapply_not_restricted` when
    there is nothing to lift."""
    change = await candidate_lifecycle_service.grant_permission(
        db,
        organization_id=organization.id,
        identity_id=identity_id,
        actor=actor,
        client_ip=request_ip(request),
    )
    return PermissionChangeResponse(
        identity=identity_response(change.identity), changed=change.changed
    )


@router.post(
    f"{_ORG}/identities/{{identity_id}}/revoke", response_model=PermissionChangeResponse
)
async def revoke_reapply_permission(
    identity_id: uuid.UUID,
    request: Request,
    actor: User = Depends(admin_mutation),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> PermissionChangeResponse:
    change = await candidate_lifecycle_service.revoke_permission(
        db,
        organization_id=organization.id,
        identity_id=identity_id,
        actor=actor,
        client_ip=request_ip(request),
    )
    return PermissionChangeResponse(
        identity=identity_response(change.identity), changed=change.changed
    )


# --- legacy candidate recovery ---------------------------------------------------------------


def _legacy_response(item: legacy_recovery_service.LegacyCandidate) -> LegacyCandidateResponse:
    return LegacyCandidateResponse(
        candidate_id=item.candidate_id,
        full_name=item.full_name,
        deleted_at=item.deleted_at,
        application_count=item.application_count,
        reapply_permission=item.reapply_permission,
        eligibility=item.eligibility,
        identity=identity_response(item.identity) if item.identity is not None else None,
    )


@router.get(f"{_ORG}/legacy-candidates", response_model=list[LegacyCandidateResponse])
async def list_legacy_candidates(
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> list[LegacyCandidateResponse]:
    """Profiles archived by the earlier soft-delete in this organization.
    Read-only."""
    items = await legacy_recovery_service.list_legacy_candidates(db, organization.id)
    return [_legacy_response(item) for item in items]


@router.post(
    f"{_ORG}/legacy-candidates/{{candidate_id}}/grant", response_model=PermissionChangeResponse
)
async def grant_legacy_reapply_permission(
    candidate_id: uuid.UUID,
    request: Request,
    actor: User = Depends(admin_mutation),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> PermissionChangeResponse:
    """Lets the person behind an archived profile apply again once, as a new
    profile; the archived one is never revived. Idempotent. 404 for a
    profile that isn't archived in this organization; 409 `already_recovered`
    / `live_profile_exists`."""
    change = await legacy_recovery_service.grant(
        db,
        organization_id=organization.id,
        candidate_id=candidate_id,
        actor=actor,
        client_ip=request_ip(request),
    )
    return PermissionChangeResponse(
        identity=identity_response(change.identity), changed=change.changed
    )


@router.post(
    f"{_ORG}/legacy-candidates/{{candidate_id}}/revoke", response_model=PermissionChangeResponse
)
async def revoke_legacy_reapply_permission(
    candidate_id: uuid.UUID,
    request: Request,
    actor: User = Depends(admin_mutation),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> PermissionChangeResponse:
    change = await legacy_recovery_service.revoke(
        db,
        organization_id=organization.id,
        candidate_id=candidate_id,
        actor=actor,
        client_ip=request_ip(request),
    )
    return PermissionChangeResponse(
        identity=identity_response(change.identity), changed=change.changed
    )


@router.get(f"{_ORG}/events", response_model=list[LifecycleEventResponse])
async def list_events(
    response: Response,
    event_type: list[str] = Query(default=[]),
    outcome: str | None = None,
    identity_id: uuid.UUID | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> list[LifecycleEventResponse]:
    rows, total = await candidate_lifecycle_service.list_events(
        db,
        organization.id,
        candidate_lifecycle_service.EventFilters(
            identity_id=identity_id,
            event_types=tuple(event_type),
            outcome=outcome,
            date_from=date_from,
            date_to=date_to,
        ),
        offset=offset,
        limit=limit,
    )
    response.headers["X-Total-Count"] = str(total)
    return await event_responses(db, rows)


@router.get(f"{_ORG}/cleanup-tasks", response_model=list[FileCleanupTaskResponse])
async def list_cleanup_tasks(
    response: Response,
    status: str | None = Query(default=None, pattern="^(PENDING|RESOLVED)$"),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=200),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> list[FileCleanupTaskResponse]:
    conditions = [FileCleanupTask.organization_id == organization.id]
    if status:
        conditions.append(FileCleanupTask.status == status)
    total = int(await db.scalar(select(func.count(FileCleanupTask.id)).where(*conditions)) or 0)
    tasks = await db.scalars(
        select(FileCleanupTask)
        .where(*conditions)
        .order_by(FileCleanupTask.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    response.headers["X-Total-Count"] = str(total)
    return [FileCleanupTaskResponse.model_validate(t) for t in tasks]


@router.post(f"{_ORG}/cleanup-tasks/{{task_id}}/retry", response_model=CleanupRetryResponse)
async def retry_cleanup_task(
    task_id: uuid.UUID,
    request: Request,
    actor: User = Depends(admin_mutation),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> CleanupRetryResponse:
    """Removes the stored file only if no row references it any more;
    a task already resolved is returned unchanged (safe to repeat)."""
    result = await candidate_deletion_service.retry_cleanup_task(
        db, organization_id=organization.id, task_id=task_id, actor=actor
    )
    await platform_audit_service.record(
        db,
        action="FILE_CLEANUP_RETRIED",
        actor=actor,
        organization_id=organization.id,
        target_type="file_cleanup_task",
        target_id=task_id,
        outcome="SUCCESS" if result.outcome else "FAILURE",
        details={"result": result.outcome, "error_type": result.error_type},
        client_ip=request_ip(request),
    )
    return CleanupRetryResponse(
        task=FileCleanupTaskResponse.model_validate(result.task),
        outcome=result.outcome,
        error_type=result.error_type,
    )


@router.post(f"{_ORG}/backfill", response_model=BackfillResponse)
async def backfill(
    request: Request,
    actor: User = Depends(admin_mutation),
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> BackfillResponse:
    """Creates the lifecycle record of every existing candidate that has
    none yet, seeded from their applications. Idempotent; deletes
    nothing."""
    created = await candidate_lifecycle_service.backfill_organization(db, organization.id)
    await platform_audit_service.record(
        db,
        action="LIFECYCLE_BACKFILLED",
        actor=actor,
        organization_id=organization.id,
        target_type="organization",
        target_id=organization.slug,
        details={"created": created},
        client_ip=request_ip(request),
    )
    return BackfillResponse(created=created)


@router.get(f"{_ORG}/legacy-records", response_model=LegacyRecordsResponse)
async def legacy_records(
    organization: Organization = Depends(scope_to_organization),
    db: AsyncSession = Depends(get_db),
) -> LegacyRecordsResponse:
    """Read-only: what the earlier soft-delete left behind (ids and counts
    only). Never purged from here — see the note."""
    items = await candidate_deletion_service.plan_legacy_cleanup(db, organization.id)
    return LegacyRecordsResponse(
        items=[
            LegacyItemResponse(
                kind=item.kind,
                candidate_id=item.candidate_id,
                application_count=len(item.application_ids),
                archived_application_count=len(item.archived_application_ids),
                related_counts=item.related_counts,
                file_count=len(item.files),
                shared_file_count=sum(1 for f in item.files if f.shared),
                blocked_by_program_records=bool(item.blockers),
            )
            for item in items
        ],
        note=(
            "Legacy soft-deleted records are kept exactly as they are. They are removed only "
            "by scripts/purge_legacy_soft_deleted.py (dry-run first, after a fresh PostgreSQL "
            "and MongoDB backup), never automatically or from this page."
        ),
    )
