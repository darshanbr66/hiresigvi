"""Recruiter-facing Application CRUD + status workflow. `organization_id` is
always taken from the authenticated caller, never from the request
(docs/security.md § 2). Status changes go through
app/workflows/application_workflow.py exclusively — see
docs/recruitment-workflow.md."""

import uuid
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from app.api.deps import require_permission
from app.core.exceptions import NotFoundError
from app.db.session import get_db
from app.integrations.storage import StorageError, get_resume_storage_for_provider
from app.models.application import Application, ApplicationSource, ApplicationStatus
from app.models.candidate import CandidateType
from app.models.user import User
from app.schemas.application import (
    AcademicDocumentSummary,
    AIScreeningOverrideRequest,
    ApplicationCreateRequest,
    ApplicationDeleteRequest,
    ApplicationDocumentsResponse,
    ApplicationEducationResponse,
    ApplicationResponse,
    ApplicationSortField,
    ApplicationStatusChangeRequest,
    EducationCheckEntry,
    EducationDocumentEntry,
    SortDirection,
)
from app.schemas.assessment import AssessmentInvitationResponse, AssessmentResultResponse
from app.schemas.candidate import DeletionResultResponse
from app.schemas.email import (
    EmailComposeRequest,
    EmailComposeResponse,
    EmailDraftRequest,
    EmailPreviewResponse,
    EmailSendResponse,
)
from app.schemas.public_assessment import MonitoringEventResponse
from app.schemas.resume_export import (
    ResumeExportLimits,
    ResumeExportPreviewResponse,
    ResumeExportRequest,
)
from app.schemas.submission_context import SubmissionSystemInfo
from app.services import (
    application_document_service,
    application_draft_service,
    application_service,
    assessment_service,
    candidate_deletion_service,
    email_composer,
    resume_export_service,
)
from app.services.application_document_service import EducationDocumentKind
from app.services.education import catalog as education_catalog
from app.services.education import specializations

router = APIRouter(prefix="/applications", tags=["recruiter-applications"])


def _float(value: Decimal | None) -> float | None:
    return float(value) if value is not None else None


def to_response(application: Application) -> ApplicationResponse:
    return ApplicationResponse(
        id=application.id,
        organization_id=application.organization_id,
        candidate_id=application.candidate_id,
        candidate_full_name=application.candidate.full_name,
        candidate_email=application.candidate.email,
        candidate_phone=application.candidate.phone,
        job_id=application.job_id,
        job_title=application.job.title,
        job_employment_type=application.job.employment_type,
        campus_drive_id=application.campus_drive_id,
        status=application.status,
        source=application.source,
        is_self_service=application.is_self_service,
        education_verification_status=application.education_verification_status,
        eligibility_review_required=application.eligibility_review_required,
        applied_at=application.applied_at,
        created_at=application.created_at,
        updated_at=application.updated_at,
        resume_id=application.resume.id if application.resume else None,
        resume_filename=application.resume.original_filename if application.resume else None,
        deleted_at=application.deleted_at,
        submission_location_status=application.submission_location_status,
        submission_city=application.submission_city,
        submission_state=application.submission_state,
        submission_country=application.submission_country,
        submission_latitude=_float(application.submission_latitude),
        submission_longitude=_float(application.submission_longitude),
        submission_system_info=(
            SubmissionSystemInfo.model_validate(application.submission_system_info)
            if application.submission_system_info
            else None
        ),
    )


@router.post("", response_model=ApplicationResponse, status_code=status.HTTP_201_CREATED)
async def create_application(
    payload: ApplicationCreateRequest,
    current_user: User = Depends(require_permission("application.create")),
    db: AsyncSession = Depends(get_db),
) -> ApplicationResponse:
    assert current_user.organization_id is not None
    application = await application_service.create_application(
        db,
        organization_id=current_user.organization_id,
        candidate_id=payload.candidate_id,
        job_id=payload.job_id,
        source=payload.source,
        actor_user_id=current_user.id,
    )
    return to_response(application)


# Upper bound on one page. The Applications page asks for 25; anything the
# caller sends beyond this is rejected rather than silently clamped.
MAX_PAGE_SIZE = 100

# Hard ceilings for user-typed numbers — far beyond any real value, they only
# exist to reject nonsense (and keep the integers well inside the column type).
_MAX_YEARS = 80
_MAX_NOTICE_DAYS = 365
_TEXT = 255


@router.get("", response_model=list[ApplicationResponse])
async def list_applications(
    response: Response,
    job_id: uuid.UUID | None = Query(default=None),
    candidate_id: uuid.UUID | None = Query(default=None),
    application_status: ApplicationStatus | None = Query(default=None, alias="status"),
    campus_drive_id: uuid.UUID | None = Query(default=None),
    institution_id: uuid.UUID | None = Query(default=None),
    program_id: uuid.UUID | None = Query(default=None),
    source: ApplicationSource | None = Query(default=None),
    q: str | None = Query(
        default=None,
        max_length=100,
        description="Words matched against candidate name, email, phone and job title.",
    ),
    candidate_type: CandidateType | None = Query(default=None),
    current_title: str | None = Query(default=None, max_length=_TEXT),
    current_company: str | None = Query(default=None, max_length=_TEXT),
    location: str | None = Query(default=None, max_length=_TEXT),
    preferred_location: str | None = Query(default=None, max_length=_TEXT),
    qualification: str | None = Query(default=None, max_length=_TEXT),
    min_experience: int | None = Query(default=None, ge=0, le=_MAX_YEARS),
    max_experience: int | None = Query(default=None, ge=0, le=_MAX_YEARS),
    max_notice_period_days: int | None = Query(default=None, ge=0, le=_MAX_NOTICE_DAYS),
    immediate_joiner: bool | None = Query(default=None),
    applied_from: date | None = Query(default=None),
    applied_to: date | None = Query(default=None),
    sort_by: ApplicationSortField = Query(default=ApplicationSortField.CREATED_AT),
    sort_dir: SortDirection = Query(default=SortDirection.DESC),
    limit: int | None = Query(default=None, ge=1, le=MAX_PAGE_SIZE),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    current_user: User = Depends(require_permission("application.read")),
    db: AsyncSession = Depends(get_db),
) -> list[ApplicationResponse]:
    """The organization's applications, filtered, sorted and paged in the
    database. All filters combine with AND and paging is applied after
    filtering. The body stays a plain list (existing callers rely on it); the
    number of applications matching the filters — ignoring `limit`/`offset` —
    is returned in the `X-Total-Count` header. Without `limit`, every match is
    returned. Inverted ranges are a 422."""
    assert current_user.organization_id is not None
    filters = application_service.ApplicationFilters(
        job_id=job_id,
        candidate_id=candidate_id,
        status=application_status,
        campus_drive_id=campus_drive_id,
        institution_id=institution_id,
        program_id=program_id,
        source=source,
        search=q,
        candidate_type=candidate_type,
        current_title=current_title,
        current_company=current_company,
        location=location,
        preferred_location=preferred_location,
        qualification=qualification,
        min_experience=min_experience,
        max_experience=max_experience,
        max_notice_period_days=max_notice_period_days,
        immediate_joiner=immediate_joiner,
        applied_from=applied_from,
        applied_to=applied_to,
    )
    applications = await application_service.list_applications(
        db,
        current_user.organization_id,
        filters=filters,
        sort_by=sort_by,
        sort_direction=sort_dir,
        limit=limit,
        offset=offset,
    )
    # An unpaged request already holds every match; only a page needs a count.
    total = (
        len(applications)
        if limit is None
        else await application_service.count_applications(db, current_user.organization_id, filters)
    )
    response.headers["X-Total-Count"] = str(total)
    return [to_response(application) for application in applications]


@router.post("/resume-export/preview", response_model=ResumeExportPreviewResponse)
async def preview_resume_export(
    payload: ResumeExportRequest,
    current_user: User = Depends(require_permission("application.resume.export")),
    db: AsyncSession = Depends(get_db),
) -> ResumeExportPreviewResponse:
    """What a bulk resume download of the selection would contain: the
    matching applications, how many have a resume and how many don't, the
    resumes' total size, and whether that is within the export limits.
    Counted from stored metadata; no file is opened. A selection resolves
    only to this organization's live applications — other IDs simply don't
    match. 422 for an unknown timezone or an inverted date range."""
    assert current_user.organization_id is not None
    preview = await resume_export_service.preview(
        db, current_user.organization_id, payload.selection
    )
    return ResumeExportPreviewResponse(
        matching_applications=preview.matching_applications,
        resumes_available=preview.resumes_available,
        resumes_missing=preview.resumes_missing,
        total_size_bytes=preview.total_size_bytes,
        limits=ResumeExportLimits(
            max_files=preview.limits.max_files, max_bytes=preview.limits.max_bytes
        ),
        exceeds_file_limit=preview.exceeds_file_limit,
        exceeds_size_limit=preview.exceeds_size_limit,
        exceeds_limits=preview.exceeds_limits,
        delivery=preview.delivery,
    )


@router.post("/resume-export")
async def download_resume_export(
    payload: ResumeExportRequest,
    current_user: User = Depends(require_permission("application.resume.export")),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Downloads the selection's resumes: one resume in its original format,
    several as a ZIP built while it is sent, with `_download_report.csv`
    listing what could not be included. The selection is resolved again
    here, so a preview that has gone stale can't widen it; the limits apply
    to it as it stands now (422 `export_too_large`). 404 `no_resumes` when
    nothing has a resume, 404 `resume_file_unavailable` when the only
    resume's file can't be read, 429 while the user already has a download
    running. Every download is recorded in the activity log."""
    assert current_user.organization_id is not None
    organization_id = current_user.organization_id
    export = await resume_export_service.prepare_export(db, organization_id, payload.selection)
    counts = {
        "X-Export-File-Count": str(len(export.files)),
        "X-Export-Missing-Count": str(export.missing_total),
    }
    resume_export_service.claim_export_slot(current_user.id)
    try:
        single = (
            await resume_export_service.read_single(export) if export.delivery == "single" else None
        )
        await resume_export_service.record_export(
            db,
            organization_id=organization_id,
            actor=current_user,
            export=export,
            selection=payload.selection,
        )
        # Committed before streaming starts: nothing touches the database
        # once the response is under way.
        await db.commit()
    except BaseException:
        resume_export_service.release_export_slot(current_user.id)
        raise

    if single is not None:
        resume_export_service.release_export_slot(current_user.id)
        return Response(
            content=single.content,
            media_type=single.content_type,
            headers={
                "Content-Disposition": resume_export_service.content_disposition(single.filename),
                **counts,
            },
        )
    return StreamingResponse(
        resume_export_service.stream_zip(export, current_user.id),
        media_type="application/zip",
        headers={
            "Content-Disposition": resume_export_service.content_disposition(
                resume_export_service.zip_filename(export)
            ),
            **counts,
        },
        # Also frees the slot if the stream never started.
        background=BackgroundTask(resume_export_service.release_export_slot, current_user.id),
    )


@router.get("/{application_id}", response_model=ApplicationResponse)
async def get_application(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("application.read")),
    db: AsyncSession = Depends(get_db),
) -> ApplicationResponse:
    application = await application_service.get_application(db, application_id)
    if application is None:
        raise NotFoundError("Application not found.")
    return to_response(application)


@router.post("/{application_id}/delete", response_model=DeletionResultResponse)
async def delete_application(
    application_id: uuid.UUID,
    payload: ApplicationDeleteRequest,
    current_user: User = Depends(require_permission("application.delete")),
    db: AsyncSession = Depends(get_db),
) -> DeletionResultResponse:
    """Permanently deletes the application; when it was the candidate's only
    one, the candidate and all their data go too (`candidate_deleted`).
    404 for an unknown / other-tenant application; 409
    `program_records_exist` when program records must be kept."""
    assert current_user.organization_id is not None
    result = await candidate_deletion_service.delete_application(
        db,
        organization_id=current_user.organization_id,
        application_id=application_id,
        actor=current_user,
        reason=payload.reason,
    )
    return DeletionResultResponse(
        candidate_id=result.candidate_id,
        candidate_deleted=result.candidate_deleted,
        deleted_application_ids=result.deleted_application_ids,
    )


@router.get("/{application_id}/resume")
async def download_resume(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("application.read")),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    application = await application_service.get_application(db, application_id)
    if application is None or application.resume is None:
        raise NotFoundError("No resume found for this application.")

    resume = application.resume
    try:
        storage = get_resume_storage_for_provider(resume.storage_provider)
        chunks = await storage.open_stream(resume.storage_path)
    except StorageError as exc:
        raise NotFoundError("The resume file could not be found in storage.") from exc

    safe_name = resume.original_filename.replace('"', "")
    return StreamingResponse(
        chunks,
        media_type=resume.content_type,
        headers={
            "Content-Disposition": f'attachment; filename="{safe_name}"',
            "Content-Length": str(resume.size_bytes),
        },
    )


@router.get("/{application_id}/education", response_model=ApplicationEducationResponse)
async def get_application_education(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("screening.read")),
    db: AsyncSession = Depends(get_db),
) -> ApplicationEducationResponse:
    """The academic document a self-service applicant uploaded and every AI
    consistency check of it — the reviewer's view for a MANUAL_REVIEW
    application. Needs `screening.read`: it carries AI observations."""
    application = await application_service.get_application(db, application_id)
    if application is None:
        raise NotFoundError("Application not found.")
    document, runs = await application_draft_service.application_documents(db, application.id)
    candidate = application.candidate
    eligibility = application.education_eligibility or {}
    qualification_key = application.education_qualification_key or (
        document.qualification_key if document is not None else None
    )
    _verification, manual_review_reason = application_document_service.academic_verification(
        uploaded=document is not None,
        education_status=application.education_verification_status,
        latest_run=(
            await application_document_service.latest_check(db, application.id)
            if document is not None
            else None
        ),
    )
    return ApplicationEducationResponse(
        education_verification_status=application.education_verification_status,
        eligibility_review_required=application.eligibility_review_required,
        qualification=candidate.qualification,
        highest_qualification=education_catalog.qualification_label(qualification_key),
        specialization_category=specializations.category_label(
            application.education_specialization_category
        ),
        specialization=specializations.specialization_label(
            application.education_specialization
        ),
        job_fields_of_study=list(eligibility.get("fields_of_study") or []),
        job_field_mandatory=bool(eligibility.get("field_mandatory")),
        matched_field_of_study=eligibility.get("matched_field"),
        eligibility_review_reasons=[
            reason["message"] for reason in eligibility.get("reasons") or [] if "message" in reason
        ],
        institution=candidate.institution_name,
        qualification_year=candidate.qualification_year,
        document=(
            AcademicDocumentSummary(
                filename=document.original_filename,
                content_type=document.content_type,
                size_bytes=document.size_bytes,
                uploaded_at=document.created_at,
            )
            if document is not None
            else None
        ),
        manual_review_reason=manual_review_reason,
        checks=[
            EducationCheckEntry(
                outcome=run.outcome,
                reason_code=run.reason_code,
                confidence=run.confidence,
                candidate_message=run.candidate_message,
                selected_qualification=education_catalog.qualification_label(
                    run.qualification_key
                ),
                selected_specialization_category=specializations.category_label(
                    run.specialization_category
                ),
                selected_specialization=specializations.specialization_label(run.specialization),
                provider=run.provider,
                model=run.model,
                created_at=run.created_at,
                **{
                    key: (run.analysis or {}).get(key)
                    for key in (
                        "document_type",
                        "detected_level",
                        "degree_text",
                        "branch_text",
                        "institution_text",
                        "name_on_document",
                        "notes",
                    )
                },
            )
            for run in runs
        ],
    )


@router.get("/{application_id}/education/document")
async def download_academic_document(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("application.read")),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    application = await application_service.get_application(db, application_id)
    if application is None:
        raise NotFoundError("Application not found.")
    document, _runs = await application_draft_service.application_documents(db, application.id)
    if document is None:
        raise NotFoundError("No academic document found for this application.")
    try:
        storage = get_resume_storage_for_provider(document.storage_provider)
        chunks = await storage.open_stream(document.storage_path)
    except StorageError as exc:
        raise NotFoundError("The academic document could not be found in storage.") from exc
    safe_name = document.original_filename.replace('"', "")
    return StreamingResponse(
        chunks,
        media_type=document.content_type,
        headers={
            "Content-Disposition": f'attachment; filename="{safe_name}"',
            "Content-Length": str(document.size_bytes),
        },
    )


@router.get("/{application_id}/documents", response_model=ApplicationDocumentsResponse)
async def list_education_documents(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("application.read")),
    db: AsyncSession = Depends(get_db),
) -> ApplicationDocumentsResponse:
    """The application's education documents (academic document, 10th
    marks card): metadata and availability only."""
    application = await application_service.get_application(db, application_id)
    if application is None:
        raise NotFoundError("Application not found.")
    documents = await application_document_service.list_documents(db, application)
    return ApplicationDocumentsResponse(
        documents=[
            EducationDocumentEntry(
                kind=document.kind.value,
                label=document.label,
                description=document.description,
                required=document.required,
                uploaded=document.uploaded,
                available=document.available,
                filename=document.filename,
                content_type=document.content_type,
                size_bytes=document.size_bytes,
                uploaded_at=document.uploaded_at,
                verification=document.verification.value if document.verification else None,
                verification_reason=document.verification_reason,
            )
            for document in documents
        ]
    )


@router.get("/{application_id}/documents/{kind}")
async def download_education_document(
    application_id: uuid.UUID,
    kind: EducationDocumentKind,
    _: User = Depends(require_permission("application.read")),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Streams one education document — the same access rule and mechanism
    as the resume download."""
    application = await application_service.get_application(db, application_id)
    if application is None:
        raise NotFoundError("Application not found.")
    opened = await application_document_service.open_document(db, application, kind)
    safe_name = opened.filename.replace('"', "")
    headers = {"Content-Disposition": f'attachment; filename="{safe_name}"'}
    if opened.size_bytes is not None:
        headers["Content-Length"] = str(opened.size_bytes)
    return StreamingResponse(opened.chunks, media_type=opened.content_type, headers=headers)


def _invitation_to_response(
    invitation, candidate_full_name: str
) -> AssessmentInvitationResponse:
    return AssessmentInvitationResponse(
        id=invitation.id,
        assessment_id=invitation.assessment_id,
        assessment_title=invitation.assessment.title,
        application_id=invitation.application_id,
        candidate_full_name=candidate_full_name,
        status=invitation.status,
        expires_at=invitation.expires_at,
        started_at=invitation.started_at,
        submitted_at=invitation.submitted_at,
        emailed_at=invitation.emailed_at,
        attempt_number=invitation.attempt_number,
        retest_reason=invitation.retest_reason,
        result=AssessmentResultResponse.model_validate(invitation.result) if invitation.result else None,
    )


@router.get("/{application_id}/assessment", response_model=AssessmentInvitationResponse | None)
async def get_application_assessment(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("assessment.read")),
    db: AsyncSession = Depends(get_db),
) -> AssessmentInvitationResponse | None:
    invitation = await assessment_service.get_invitation_for_application(db, application_id)
    if invitation is None:
        return None
    application = await application_service.get_application(db, application_id)
    return _invitation_to_response(invitation, application.candidate.full_name if application else "")


@router.get("/{application_id}/assessment/attempts", response_model=list[AssessmentInvitationResponse])
async def list_application_assessment_attempts(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("assessment.read")),
    db: AsyncSession = Depends(get_db),
) -> list[AssessmentInvitationResponse]:
    """Full retest history for this application, oldest attempt first —
    the original attempt is never overwritten or removed (CLAUDE.md § 3)."""
    application = await application_service.get_application(db, application_id)
    attempts = await assessment_service.list_attempts_for_application(db, application_id)
    candidate_name = application.candidate.full_name if application else ""
    return [_invitation_to_response(a, candidate_name) for a in attempts]


@router.get(
    "/{application_id}/assessment/events",
    response_model=list[MonitoringEventResponse],
)
async def list_application_assessment_events(
    application_id: uuid.UUID,
    _: User = Depends(require_permission("assessment.read")),
    db: AsyncSession = Depends(get_db),
) -> list[MonitoringEventResponse]:
    """Observed browser-monitoring events for this application's current
    (latest) attempt — "Assessment Activity" on the application detail
    page (ZPHIREX platform overhaul § 7). Permission-gated exactly like
    the assessment/result data above; never exposed to the candidate."""
    invitation = await assessment_service.get_invitation_for_application(db, application_id)
    if invitation is None:
        return []
    events = await assessment_service.list_monitoring_events(db, invitation.id)
    return [MonitoringEventResponse.model_validate(e) for e in events]


@router.post("/{application_id}/status", response_model=ApplicationResponse)
async def change_application_status(
    application_id: uuid.UUID,
    payload: ApplicationStatusChangeRequest,
    current_user: User = Depends(require_permission("application.status.change")),
    db: AsyncSession = Depends(get_db),
) -> ApplicationResponse:
    application = await application_service.get_application(db, application_id)
    if application is None:
        raise NotFoundError("Application not found.")
    updated = await application_service.change_status(
        db,
        application,
        to_status=payload.to_status,
        actor_user_id=current_user.id,
        reason=payload.reason,
    )

    # Deliberately no email here: candidate email is manual-only, sent from
    # the explicit "Send Email" action (`POST .../email/send`).
    return to_response(updated)


@router.post("/{application_id}/ai-override", response_model=ApplicationResponse)
async def override_ai_screening(
    application_id: uuid.UUID,
    payload: AIScreeningOverrideRequest,
    current_user: User = Depends(require_permission("application.status.change")),
    db: AsyncSession = Depends(get_db),
) -> ApplicationResponse:
    """HR has final authority: moves an AI-screened-out application back into
    review (UNDER_REVIEW). The reason is required and audited."""
    application = await application_service.get_application(db, application_id)
    if application is None:
        raise NotFoundError("Application not found.")
    updated = await application_service.override_ai_screening(
        db, application, actor=current_user, reason=payload.reason
    )
    return to_response(updated)


@router.post("/{application_id}/email/compose", response_model=EmailComposeResponse)
async def compose_email(
    application_id: uuid.UUID,
    payload: EmailComposeRequest,
    current_user: User = Depends(require_permission("application.email.send")),
    db: AsyncSession = Depends(get_db),
) -> EmailComposeResponse:
    """Loads a predefined template for this application — candidate, job,
    company and recruiter details filled in — as an editable subject/body.
    Nothing is sent."""
    composed = await email_composer.compose_email(
        db, application_id=application_id, actor=current_user, request=payload
    )
    return EmailComposeResponse(
        template_key=composed.template_key,
        subject=composed.subject,
        body=composed.body,
        variables=composed.variables,
        missing_required=composed.missing_required,
    )


@router.post("/{application_id}/email/preview", response_model=EmailPreviewResponse)
async def preview_email(
    application_id: uuid.UUID,
    payload: EmailDraftRequest,
    current_user: User = Depends(require_permission("application.email.send")),
    db: AsyncSession = Depends(get_db),
) -> EmailPreviewResponse:
    """Renders the (possibly edited) draft exactly as it would be sent.
    Nothing is sent."""
    previewed = await email_composer.preview_email(
        db, application_id=application_id, actor=current_user, draft=payload
    )
    return EmailPreviewResponse(
        to=previewed.to,
        reply_to=previewed.reply_to,
        subject=previewed.rendered.subject,
        html=previewed.rendered.html,
        text=previewed.rendered.text,
        has_call_to_action=previewed.has_call_to_action,
    )


@router.post("/{application_id}/email/send", response_model=EmailSendResponse)
async def send_email(
    application_id: uuid.UUID,
    payload: EmailDraftRequest,
    current_user: User = Depends(require_permission("application.email.send")),
    db: AsyncSession = Depends(get_db),
) -> EmailSendResponse:
    """The only way a candidate is emailed: an explicit action by an
    authorized recruiter/admin (never triggered by applying, assigning an
    assessment, or a status change). Delivery is never faked: no email
    configuration -> 503 `email_not_configured`; Resend and the SMTP
    fallback failing or refusing -> 502 `email_delivery_failed`; delivery
    not confirmed in time (it may or may not have been sent) -> 504
    `email_delivery_uncertain`. Every outcome is recorded in Activities."""
    sent = await email_composer.send_email(
        db, application_id=application_id, actor=current_user, draft=payload
    )
    return EmailSendResponse(sent=True, to=sent.to, subject=sent.rendered.subject)
