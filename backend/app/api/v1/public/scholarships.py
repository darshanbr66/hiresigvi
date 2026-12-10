"""Scholarships — candidate-facing API, no authentication
(docs/scholarships.md).

The listing is per organization (by slug); a scholarship's page, email
verification and apply flow are addressed by the scholarship's id, and the
backend resolves the organization from it. Status tracking is by the
applicant's private link token. Abuse-prone endpoints share the candidate
intake rate limiters. Route handlers hold no business logic.
"""

import uuid
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile, status
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.public.candidate_intake import (
    CandidateIntakeRateLimiters,
    enforce,
    get_candidate_intake_rate_limiters,
)
from app.core.config import get_settings
from app.core.exceptions import AppError
from app.db.session import get_db
from app.integrations.storage import ResumeStorage, get_resume_storage
from app.models.candidate import EducationLevel
from app.models.organization import Organization
from app.models.scholarship import Scholarship
from app.schemas.public import EmailVerificationRequested
from app.schemas.scholarship import (
    PublicScholarshipApplicationResult,
    PublicScholarshipApplicationStatus,
    PublicScholarshipSummary,
    PublicScholarshipView,
    ScholarshipApplicantDeclaration,
    ScholarshipEmailVerificationConfirm,
    ScholarshipEmailVerificationConfirmed,
    ScholarshipEmailVerificationRequest,
    ScholarshipTrackingLink,
    ScholarshipTrackingLinkRequest,
    ScholarshipTrackingLinks,
    ScholarshipTrackingLinkVerify,
)
from app.services import notification_service, public_scholarship_service, scholarship_service
from app.workflows import scholarship_workflow

listing_router = APIRouter(prefix="/organizations/{slug}", tags=["public-scholarships"])
router = APIRouter(prefix="/scholarships", tags=["public-scholarships"])
status_router = APIRouter(prefix="/scholarship-applications", tags=["public-scholarships"])


def _summary_fields(scholarship: Scholarship) -> dict[str, Any]:
    accepting, _ = scholarship_service.accepting_applications(scholarship)
    return {
        "id": scholarship.id,
        "title": scholarship.title,
        "description": scholarship.description,
        "eligible_education_levels": [
            EducationLevel(v) for v in scholarship.eligible_education_levels
        ],
        "eligible_study_years": scholarship.eligible_study_years,
        "max_amount": scholarship.max_amount,
        "currency": scholarship.currency,
        "award_frequency": scholarship.award_frequency,
        "opens_at": scholarship.opens_at,
        "closes_at": scholarship.closes_at,
        "terms": scholarship.terms,
        "accepting_applications": accepting,
        "availability": scholarship_service.availability(scholarship),
    }


def _contact(organization: Organization) -> str | None:
    return notification_service.contact_email_for(organization)


@listing_router.get("/scholarships", response_model=list[PublicScholarshipSummary])
async def list_scholarships(
    slug: str, db: AsyncSession = Depends(get_db)
) -> list[PublicScholarshipSummary]:
    organization = await public_scholarship_service.resolve_organization(db, slug)
    scholarships = await public_scholarship_service.list_published(db, organization)
    return [PublicScholarshipSummary(**_summary_fields(s)) for s in scholarships]


@listing_router.post(
    "/scholarship-applications/tracking-links/request", status_code=status.HTTP_202_ACCEPTED
)
async def request_tracking_link_code(
    slug: str,
    payload: ScholarshipTrackingLinkRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> Response:
    """Always 202 with no body: whether the address has applied is never
    revealed. Existing links keep working."""
    enforce(limiters.otp_request, request)
    organization = await public_scholarship_service.resolve_organization(db, slug)
    await public_scholarship_service.request_status_link_code(
        db, organization=organization, email=str(payload.email)
    )
    return Response(status_code=status.HTTP_202_ACCEPTED)


@listing_router.post(
    "/scholarship-applications/tracking-links/verify", response_model=ScholarshipTrackingLinks
)
async def verify_tracking_link_code(
    slug: str,
    payload: ScholarshipTrackingLinkVerify,
    request: Request,
    db: AsyncSession = Depends(get_db),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> ScholarshipTrackingLinks:
    """A correct code replaces the address's status links and returns the
    new ones; the old links stop working only now."""
    enforce(limiters.otp_verify, request)
    organization = await public_scholarship_service.resolve_organization(db, slug)
    links = await public_scholarship_service.verify_status_link_code(
        db, organization=organization, email=str(payload.email), code=payload.code
    )
    return ScholarshipTrackingLinks(
        links=[
            ScholarshipTrackingLink(
                scholarship_id=link.scholarship_id,
                scholarship_title=link.scholarship_title,
                tracking_token=link.tracking_token,
            )
            for link in links
        ]
    )


@router.get("/{scholarship_id}", response_model=PublicScholarshipView)
async def get_scholarship(
    scholarship_id: uuid.UUID, db: AsyncSession = Depends(get_db)
) -> PublicScholarshipView:
    scholarship, organization = await public_scholarship_service.get_visible_scholarship(
        db, scholarship_id
    )
    _, reason = scholarship_service.accepting_applications(scholarship)
    return PublicScholarshipView(
        **_summary_fields(scholarship),
        terms_version=scholarship.terms_version,
        not_accepting_reason=reason,
        organization_name=organization.name,
        organization_slug=organization.slug,
        careers_contact_email=_contact(organization),
    )


@router.post(
    "/{scholarship_id}/email-verification/request",
    response_model=EmailVerificationRequested,
    status_code=status.HTTP_202_ACCEPTED,
)
async def request_email_verification(
    scholarship_id: uuid.UUID,
    payload: ScholarshipEmailVerificationRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> EmailVerificationRequested:
    enforce(limiters.otp_request, request)
    sent = await public_scholarship_service.request_email_code(
        db, scholarship_id=scholarship_id, email=str(payload.email)
    )
    return EmailVerificationRequested(
        expires_in_seconds=sent.expires_in_seconds,
        resend_available_in_seconds=sent.resend_available_in_seconds,
        delivery_confirmed=sent.delivery_confirmed,
    )


@router.post(
    "/{scholarship_id}/email-verification/verify",
    response_model=ScholarshipEmailVerificationConfirmed,
)
async def verify_email(
    scholarship_id: uuid.UUID,
    payload: ScholarshipEmailVerificationConfirm,
    request: Request,
    db: AsyncSession = Depends(get_db),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> ScholarshipEmailVerificationConfirmed:
    enforce(limiters.otp_verify, request)
    issued = await public_scholarship_service.verify_email_code(
        db, scholarship_id=scholarship_id, email=str(payload.email), code=payload.code
    )
    return ScholarshipEmailVerificationConfirmed(
        verification_token=issued.token, expires_at=issued.expires_at
    )


async def applicant_declaration(
    full_name: str = Form(...),
    email: str = Form(...),
    phone: str = Form(...),
    education_level: str = Form(...),
    study_year: str = Form(...),
    institution_name: str = Form(...),
    specialization: str = Form(...),
    terms_version: str = Form(...),
    terms_accepted: str = Form(...),
    verification_token: str = Form(...),
) -> ScholarshipApplicantDeclaration:
    """The multipart form fields, validated by the declaration schema (so
    the errors read the same as a JSON request's)."""
    try:
        return ScholarshipApplicantDeclaration.model_validate(
            {
                "full_name": full_name,
                "email": email,
                "phone": phone,
                "education_level": education_level,
                "study_year": study_year,
                "institution_name": institution_name,
                "specialization": specialization,
                "terms_version": terms_version,
                "terms_accepted": terms_accepted,
                "verification_token": verification_token,
            }
        )
    except ValidationError as exc:
        raise RequestValidationError(
            [
                {**e, "loc": ("body", *e["loc"])}
                for e in exc.errors(include_url=False, include_context=False, include_input=False)
            ]
        ) from exc


@router.post(
    "/{scholarship_id}/apply",
    response_model=PublicScholarshipApplicationResult,
    status_code=status.HTTP_201_CREATED,
)
async def apply(
    scholarship_id: uuid.UUID,
    request: Request,
    declaration: ScholarshipApplicantDeclaration = Depends(applicant_declaration),
    resume: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    storage: ResumeStorage = Depends(get_resume_storage),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> PublicScholarshipApplicationResult:
    enforce(limiters.otp_verify, request)
    max_bytes = get_settings().max_resume_size_mb * 1024 * 1024
    content = await resume.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise AppError(
            f"Resume must be smaller than {get_settings().max_resume_size_mb}MB.",
            code="file_too_large",
        )
    result = await public_scholarship_service.apply(
        db,
        storage,
        scholarship_id=scholarship_id,
        declaration=declaration,
        resume_filename=resume.filename or "resume.pdf",
        resume_bytes=content,
    )
    return PublicScholarshipApplicationResult(
        id=result.application.id,
        scholarship_title=result.scholarship.title,
        submitted_at=result.application.submitted_at,
        tracking_token=result.tracking_token,
        confirmation_email_status=result.confirmation_email_status,
        careers_contact_email=_contact(result.organization),
    )


@status_router.get("/{token}", response_model=PublicScholarshipApplicationStatus)
async def get_application_status(
    token: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
    limiters: CandidateIntakeRateLimiters = Depends(get_candidate_intake_rate_limiters),
) -> PublicScholarshipApplicationStatus:
    enforce(limiters.otp_verify, request)
    (
        application,
        scholarship,
        organization,
    ) = await public_scholarship_service.get_application_by_token(db, token)
    return PublicScholarshipApplicationStatus(
        scholarship_id=scholarship.id,
        scholarship_title=scholarship.title,
        organization_name=organization.name,
        organization_slug=organization.slug,
        applicant_name=application.full_name,
        status=scholarship_workflow.APPLICANT_VISIBLE_STATUS[application.status],
        submitted_at=application.submitted_at,
        terms_version_accepted=application.terms_version_accepted,
        careers_contact_email=_contact(organization),
    )
