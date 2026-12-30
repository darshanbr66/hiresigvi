"""Internship applications (docs/recruitment-workflow.md § 6a): the careers
site's one-page form, submitted in one request. The email is verified first
with the shared `/organizations/{slug}/email-verification/*` endpoints
(candidate_intake.py); every rule lives in
app/services/internship_application_service.py.
"""

import uuid

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from pydantic import EmailStr, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.public.candidate_intake import (
    CandidateIntakeRateLimiters,
    enforce,
    get_candidate_intake_rate_limiters,
    resolve_organization,
)
from app.api.v1.public.submission_context import submission_context
from app.core.config import get_settings
from app.core.exceptions import AppError
from app.db.session import get_db
from app.integrations.storage import ResumeStorage, get_resume_storage
from app.schemas.candidate import InternshipApplicantProfile
from app.schemas.public import MarksheetAccepted, PublicApplicationResult
from app.services import internship_application_service
from app.services.submission_context_service import SubmissionContext

router = APIRouter(
    prefix="/organizations/{slug}/jobs/{job_id}", tags=["public-internship-applications"]
)


async def _read_upload(upload: UploadFile, *, max_mb: int, what: str, code: str) -> bytes:
    """At most one byte past the limit is read: an oversized upload is
    rejected without being held in memory in full."""
    content = await upload.read(max_mb * 1024 * 1024 + 1)
    if len(content) > max_mb * 1024 * 1024:
        raise AppError(f"{what} must be smaller than {max_mb}MB.", code=code)
    return content


async def _read_marksheet(marksheet: UploadFile) -> bytes:
    return await _read_upload(
        marksheet,
        max_mb=get_settings().max_academic_document_size_mb,
        what="The marksheet",
        code="marksheet_file_too_large",
    )


@router.post("/internship-application/marksheet-check", response_model=MarksheetAccepted)
async def check_marksheet(
    slug: str,
    job_id: uuid.UUID,
    request: Request,
    email: EmailStr = Form(...),
    email_verification_token: str = Form(..., min_length=1, max_length=200),
    marksheet: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> MarksheetAccepted:
    enforce(limiters.document_check, request)
    marksheet_bytes = await _read_marksheet(marksheet)
    organization = await resolve_organization(db, slug)
    await internship_application_service.check_marksheet(
        db,
        organization=organization,
        job_id=job_id,
        email=str(email),
        verification_token=email_verification_token,
        marksheet_filename=marksheet.filename or "",
        marksheet_bytes=marksheet_bytes,
    )
    return MarksheetAccepted()


@router.post(
    "/internship-application", response_model=PublicApplicationResult, status_code=201
)
async def apply_for_internship(
    slug: str,
    job_id: uuid.UUID,
    request: Request,
    full_name: str = Form(..., min_length=1),
    email: EmailStr = Form(...),
    email_verification_token: str = Form(..., min_length=1, max_length=200),
    phone: str = Form(..., min_length=1, max_length=32),
    resume: UploadFile = File(...),
    marksheet: UploadFile = File(...),
    context: SubmissionContext = Depends(submission_context),
    db: AsyncSession = Depends(get_db),
    storage: ResumeStorage = Depends(get_resume_storage),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> PublicApplicationResult:
    enforce(limiters.apply, request)
    try:
        profile = InternshipApplicantProfile(full_name=full_name, phone=phone)
    except ValidationError as exc:
        # The same 422 envelope as FastAPI's own form validation.
        raise RequestValidationError(
            [
                {**error, "loc": ("body", *error["loc"])}
                for error in exc.errors(
                    include_url=False, include_context=False, include_input=False
                )
            ]
        ) from exc
    resume_bytes = await _read_upload(
        resume, max_mb=get_settings().max_resume_size_mb, what="Resume", code="file_too_large"
    )
    marksheet_bytes = await _read_marksheet(marksheet)

    organization = await resolve_organization(db, slug)
    result = await internship_application_service.submit(
        db,
        storage,
        organization=organization,
        job_id=job_id,
        email=str(email),
        verification_token=email_verification_token,
        profile=profile,
        resume_filename=resume.filename or "resume.pdf",
        resume_bytes=resume_bytes,
        marksheet_filename=marksheet.filename or "",
        marksheet_bytes=marksheet_bytes,
        submission_context=context,
    )
    application = result.application
    return PublicApplicationResult(
        id=application.id,
        job_title=application.job.title,
        candidate_email=application.candidate.email,
        confirmation_email_sent=result.confirmation_email_sent,
        confirmation_email_status=result.confirmation_email_status,
        careers_contact_email=organization.careers_contact_email,
        submitted_at=application.applied_at,
    )
