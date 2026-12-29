"""Scholarships — HR API (docs/scholarships.md).

Permissions: `scholarship.read` to view scholarships and their applications,
`scholarship.manage` to create, edit, publish/close/archive, delete (only
when nothing must be kept — `scholarship_service.delete_scholarship`) and to
record review decisions and delete an application from the applicant list;
`scholarship.application_purge` (Org Admin) to see deleted applications and
to delete one permanently. Every lookup is scoped to the caller's organization in the
service (and by RLS); route handlers hold no business logic.
"""

import uuid

from fastapi import APIRouter, Depends, Query, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import granted_permission_codes, require_permission
from app.core.exceptions import ForbiddenError, NotFoundError
from app.db.session import get_db
from app.integrations.storage import StorageError, get_resume_storage_for_provider
from app.models.candidate import EducationLevel
from app.models.scholarship import (
    Scholarship,
    ScholarshipApplication,
    ScholarshipApplicationStatus,
    ScholarshipPublicationStatus,
)
from app.models.user import User
from app.schemas.scholarship import (
    ScholarshipApplicationDetail,
    ScholarshipApplicationStatusChangeRequest,
    ScholarshipApplicationSummary,
    ScholarshipCreateRequest,
    ScholarshipResponse,
    ScholarshipStatusChangeRequest,
    ScholarshipSummary,
    ScholarshipUpdateRequest,
)
from app.services import scholarship_application_deletion_service, scholarship_service
from app.services.resume_export_service import content_disposition

router = APIRouter(prefix="/scholarships", tags=["recruiter-scholarships"])

_READ = require_permission("scholarship.read")
_MANAGE = require_permission("scholarship.manage")
_PURGE_CODE = "scholarship.application_purge"
_PURGE = require_permission(_PURGE_CODE)


def _org(user: User) -> uuid.UUID:
    assert user.organization_id is not None
    return user.organization_id


async def _sees_deleted(db: AsyncSession, user: User) -> bool:
    """Whether deleted applications exist as far as this user is concerned."""
    return _PURGE_CODE in await granted_permission_codes(db, user)


async def _response(db: AsyncSession, scholarship: Scholarship) -> ScholarshipResponse:
    counts = await scholarship_service.application_counts(
        db, scholarship.organization_id, [scholarship.id]
    )
    accepting, _ = scholarship_service.accepting_applications(scholarship)
    return ScholarshipResponse(
        id=scholarship.id,
        title=scholarship.title,
        description=scholarship.description,
        eligible_education_levels=[
            EducationLevel(v) for v in scholarship.eligible_education_levels
        ],
        eligible_study_years=scholarship.eligible_study_years,
        max_amount=scholarship.max_amount,
        currency=scholarship.currency,
        award_frequency=scholarship.award_frequency,
        opens_at=scholarship.opens_at,
        closes_at=scholarship.closes_at,
        terms=scholarship.terms,
        terms_version=scholarship.terms_version,
        status=scholarship.status,
        published_at=scholarship.published_at,
        created_at=scholarship.created_at,
        updated_at=scholarship.updated_at,
        publication_problems=scholarship_service.publication_problems(scholarship),
        accepting_applications=accepting,
        application_count=counts.get(scholarship.id, 0),
    )


async def _detail(
    db: AsyncSession, application: ScholarshipApplication
) -> ScholarshipApplicationDetail:
    return ScholarshipApplicationDetail.model_validate(
        {
            **ScholarshipApplicationSummary.model_validate(application).model_dump(),
            "terms_text_accepted": application.terms_text_accepted,
            "terms_accepted_at": application.terms_accepted_at,
            "email_verified_at": application.email_verified_at,
            "resume_filename": application.resume_filename,
            "resume_content_type": application.resume_content_type,
            "resume_size_bytes": application.resume_size_bytes,
            "status_changed_at": application.status_changed_at,
            "status_changed_by_name": await scholarship_service.user_name(
                db, application.status_changed_by_user_id
            ),
            "review_note": application.review_note,
        }
    )


@router.get("", response_model=list[ScholarshipSummary])
async def list_scholarships(
    scholarship_status: ScholarshipPublicationStatus | None = Query(default=None, alias="status"),
    current_user: User = Depends(_READ),
    db: AsyncSession = Depends(get_db),
) -> list[ScholarshipSummary]:
    organization_id = _org(current_user)
    scholarships = await scholarship_service.list_scholarships(
        db, organization_id, status=scholarship_status
    )
    counts = await scholarship_service.application_counts(db, organization_id)
    return [
        ScholarshipSummary(
            id=s.id,
            title=s.title,
            status=s.status,
            max_amount=s.max_amount,
            currency=s.currency,
            award_frequency=s.award_frequency,
            opens_at=s.opens_at,
            closes_at=s.closes_at,
            accepting_applications=scholarship_service.accepting_applications(s)[0],
            application_count=counts.get(s.id, 0),
            created_at=s.created_at,
        )
        for s in scholarships
    ]


@router.post("", response_model=ScholarshipResponse, status_code=status.HTTP_201_CREATED)
async def create_scholarship(
    payload: ScholarshipCreateRequest,
    current_user: User = Depends(_MANAGE),
    db: AsyncSession = Depends(get_db),
) -> ScholarshipResponse:
    scholarship = await scholarship_service.create_scholarship(
        db, actor=current_user, payload=payload
    )
    return await _response(db, scholarship)


@router.get("/applications/{application_id}", response_model=ScholarshipApplicationDetail)
async def find_application(
    application_id: uuid.UUID,
    current_user: User = Depends(_READ),
    db: AsyncSession = Depends(get_db),
) -> ScholarshipApplicationDetail:
    """An application by its id alone — where an in-app notification links."""
    application = await scholarship_service.find_application(
        db,
        _org(current_user),
        application_id,
        include_deleted=await _sees_deleted(db, current_user),
    )
    return await _detail(db, application)


@router.get("/{scholarship_id}", response_model=ScholarshipResponse)
async def get_scholarship(
    scholarship_id: uuid.UUID,
    current_user: User = Depends(_READ),
    db: AsyncSession = Depends(get_db),
) -> ScholarshipResponse:
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    return await _response(db, scholarship)


@router.patch("/{scholarship_id}", response_model=ScholarshipResponse)
async def update_scholarship(
    scholarship_id: uuid.UUID,
    payload: ScholarshipUpdateRequest,
    current_user: User = Depends(_MANAGE),
    db: AsyncSession = Depends(get_db),
) -> ScholarshipResponse:
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    scholarship = await scholarship_service.update_scholarship(
        db, actor=current_user, scholarship=scholarship, payload=payload
    )
    return await _response(db, scholarship)


@router.delete("/{scholarship_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_scholarship(
    scholarship_id: uuid.UUID,
    current_user: User = Depends(_MANAGE),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Permanent deletion; 409 with the reasons when applications exist or
    the scholarship is published (archive or close it instead)."""
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    await scholarship_service.delete_scholarship(db, actor=current_user, scholarship=scholarship)


@router.post("/{scholarship_id}/status", response_model=ScholarshipResponse)
async def change_scholarship_status(
    scholarship_id: uuid.UUID,
    payload: ScholarshipStatusChangeRequest,
    current_user: User = Depends(_MANAGE),
    db: AsyncSession = Depends(get_db),
) -> ScholarshipResponse:
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    scholarship = await scholarship_service.change_status(
        db, actor=current_user, scholarship=scholarship, status=payload.status
    )
    return await _response(db, scholarship)


@router.get("/{scholarship_id}/applications", response_model=list[ScholarshipApplicationSummary])
async def list_applications(
    scholarship_id: uuid.UUID,
    application_status: ScholarshipApplicationStatus | None = Query(default=None, alias="status"),
    deleted: bool = Query(default=False),
    current_user: User = Depends(_READ),
    db: AsyncSession = Depends(get_db),
) -> list[ScholarshipApplicationSummary]:
    """The applicants. `deleted=true` lists the deleted ones instead (Org Admin)."""
    if deleted and not await _sees_deleted(db, current_user):
        raise ForbiddenError("You do not have permission to perform this action.")
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    applications = await scholarship_service.list_applications(
        db, scholarship, status=application_status, deleted=deleted
    )
    return [ScholarshipApplicationSummary.model_validate(a) for a in applications]


@router.get(
    "/{scholarship_id}/applications/{application_id}", response_model=ScholarshipApplicationDetail
)
async def get_application(
    scholarship_id: uuid.UUID,
    application_id: uuid.UUID,
    current_user: User = Depends(_READ),
    db: AsyncSession = Depends(get_db),
) -> ScholarshipApplicationDetail:
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    application = await scholarship_service.get_application(
        db,
        scholarship,
        application_id,
        include_deleted=await _sees_deleted(db, current_user),
    )
    return await _detail(db, application)


@router.post(
    "/{scholarship_id}/applications/{application_id}/status",
    response_model=ScholarshipApplicationDetail,
)
async def change_application_status(
    scholarship_id: uuid.UUID,
    application_id: uuid.UUID,
    payload: ScholarshipApplicationStatusChangeRequest,
    current_user: User = Depends(_MANAGE),
    db: AsyncSession = Depends(get_db),
) -> ScholarshipApplicationDetail:
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    application = await scholarship_service.get_application(
        db,
        scholarship,
        application_id,
        include_deleted=await _sees_deleted(db, current_user),
        for_update=True,
    )
    application = await scholarship_service.change_application_status(
        db,
        actor=current_user,
        scholarship=scholarship,
        application=application,
        status=payload.status,
        note=payload.note,
    )
    return await _detail(db, application)


@router.delete(
    "/{scholarship_id}/applications/{application_id}", status_code=status.HTTP_204_NO_CONTENT
)
async def delete_application(
    scholarship_id: uuid.UUID,
    application_id: uuid.UUID,
    current_user: User = Depends(_MANAGE),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Takes the application out of the applicant list; 404 if it already is."""
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    application = await scholarship_service.get_application(
        db, scholarship, application_id, for_update=True
    )
    await scholarship_application_deletion_service.delete_application(
        db, actor=current_user, scholarship=scholarship, application=application
    )


@router.delete(
    "/{scholarship_id}/applications/{application_id}/permanent",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def purge_application(
    scholarship_id: uuid.UUID,
    application_id: uuid.UUID,
    current_user: User = Depends(_PURGE),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Permanent deletion, of a listed or an already deleted application; 409
    `scholarship_application_delete_blocked` when it must be kept."""
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    application = await scholarship_service.get_application(
        db, scholarship, application_id, include_deleted=True, for_update=True
    )
    await scholarship_application_deletion_service.purge_application(
        db, actor=current_user, scholarship=scholarship, application=application
    )


@router.get("/{scholarship_id}/applications/{application_id}/resume")
async def download_resume(
    scholarship_id: uuid.UUID,
    application_id: uuid.UUID,
    current_user: User = Depends(_READ),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Streams the applicant's resume PDF. Authorization is decided from
    Postgres (organization-scoped lookup) before storage is touched; the
    storage path is never returned to any client."""
    scholarship = await scholarship_service.get_scholarship(db, _org(current_user), scholarship_id)
    application = await scholarship_service.get_application(
        db,
        scholarship,
        application_id,
        include_deleted=await _sees_deleted(db, current_user),
    )
    try:
        storage = get_resume_storage_for_provider(application.resume_storage_provider)
        chunks = await storage.open_stream(application.resume_storage_path)
    except StorageError as exc:
        raise NotFoundError(
            "This applicant's resume file is missing from storage, so it can't be opened. "
            "Ask the applicant to send their resume again."
        ) from exc
    return StreamingResponse(
        chunks,
        media_type=application.resume_content_type,
        headers={
            # The applicant's original filename, exact in `filename*` (a
            # non-ASCII name can't go in a plain header value at all).
            "Content-Disposition": content_disposition(application.resume_filename),
            "Content-Length": str(application.resume_size_bytes),
        },
    )
