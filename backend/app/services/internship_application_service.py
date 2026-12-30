"""Applying for an internship from the careers site
(docs/recruitment-workflow.md § 6a): one request with the applicant's
contact details, resume and the marksheet of their highest relevant
qualification — no draft, background or education steps.

Only what is asked differs from any other careers-site application. The
submission itself is the shared one (public_application_service.
submit_application), so email verification, the identity and duplicate
rules, resume checks and storage, AI screening, the confirmation email and
everything recruiters see are the same.

The marksheet is stored as the application's academic document
(`academic_documents`), with its type check as an
`education_verification_runs` row, so recruiter access, deletion and storage
diagnostics already cover it.
"""

import hashlib
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import AppError, NotFoundError
from app.core.logging import get_logger
from app.db.rls import set_tenant_context
from app.integrations.storage import ResumeStorage, StorageError
from app.models.application import Application
from app.models.application_draft import (
    AcademicDocument,
    EducationVerificationOutcome,
    EducationVerificationRun,
)
from app.models.candidate import Candidate
from app.models.job import EmploymentType, Job
from app.models.organization import Organization
from app.schemas.candidate import InternshipApplicantProfile
from app.services import (
    activity_service,
    candidate_document_service,
    email_verification_service,
    public_application_service,
    resume_service,
    submission_context_service,
)
from app.services.application_draft_service import DOCUMENT_KIND
from app.services.candidate_document_service import MarksCardUpload, StoredFileRef
from app.services.education import catalog, marksheet_check
from app.services.education.marksheet_check import MarksheetCheck
from app.services.public_application_service import SubmissionResult
from app.services.submission_context_service import SubmissionContext

logger = get_logger(__name__)

RECEIVED_MESSAGE = "Your marksheet has been received."


async def _load_internship(
    db: AsyncSession, *, organization: Organization, job_id: uuid.UUID
) -> Job:
    """Refuses any job that isn't an internship: the short form must never be
    a way around the details another role requires."""
    job = await public_application_service.load_job(
        db, job_id, organization_id=organization.id, campus_drive=None
    )
    if job.employment_type != EmploymentType.INTERNSHIP:
        raise NotFoundError("This internship is not accepting applications.")
    return job


def validate_marksheet(*, filename: str, content: bytes) -> MarksCardUpload:
    """The academic document's format, signature and size rules. The codes
    are prefixed so the form can tell this file from the resume."""
    try:
        return candidate_document_service.validate_academic_document(
            filename=filename, content=content, label="marksheet"
        )
    except AppError as exc:
        raise AppError(exc.message, code=f"marksheet_{exc.code}") from exc


async def check_marksheet(
    db: AsyncSession,
    *,
    organization: Organization,
    job_id: uuid.UUID,
    email: str,
    verification_token: str,
    marksheet_filename: str,
    marksheet_bytes: bytes,
) -> None:
    """The marksheet step of the form: raises for a file the submission
    would refuse. Nothing is stored; the submission checks again on its own
    (`check_marksheet_once`)."""
    await _load_internship(db, organization=organization, job_id=job_id)
    marksheet = validate_marksheet(filename=marksheet_filename, content=marksheet_bytes)
    await _require_verified(
        db, organization=organization, email=email, verification_token=verification_token
    )
    await marksheet_check.check_marksheet_once(organization.id, marksheet)


async def _require_verified(
    db: AsyncSession, *, organization: Organization, email: str, verification_token: str
) -> None:
    await email_verification_service.require_verified_token(
        db,
        organization_id=organization.id,
        email=email_verification_service.normalize_email(email),
        token=verification_token,
    )


async def submit(
    db: AsyncSession,
    storage: ResumeStorage,
    *,
    organization: Organization,
    job_id: uuid.UUID,
    email: str,
    verification_token: str,
    profile: InternshipApplicantProfile,
    resume_filename: str,
    resume_bytes: bytes,
    marksheet_filename: str,
    marksheet_bytes: bytes,
    submission_context: SubmissionContext | None = None,
) -> SubmissionResult:
    job = await _load_internship(db, organization=organization, job_id=job_id)
    # Cheap checks and the verified email come before the AI call, so only a
    # verified applicant with usable files can cause one.
    resume_service.validate_resume_upload(
        filename=resume_filename, content=resume_bytes, pdf_only=True
    )
    marksheet = validate_marksheet(filename=marksheet_filename, content=marksheet_bytes)
    await _require_verified(
        db, organization=organization, email=email, verification_token=verification_token
    )
    # Refuses a clearly unrelated file; the verification stays usable, so
    # the applicant only has to pick the right one.
    check = await marksheet_check.check_marksheet_once(organization.id, marksheet)
    stored: StoredFileRef | None = None

    async def on_created(
        session: AsyncSession, application: Application, candidate: Candidate
    ) -> None:
        nonlocal stored
        submission_context_service.record(application, submission_context)
        try:
            saved = await storage.save(
                organization_id=organization.id,
                candidate_id=candidate.id,
                application_id=application.id,
                original_filename=marksheet.filename,
                content_type=marksheet.content_type,
                content=marksheet.content,
                document_kind=DOCUMENT_KIND,
            )
        except StorageError as exc:
            raise AppError(str(exc), code="storage_error") from exc
        stored = StoredFileRef(saved.storage_provider, saved.storage_path)
        await _record_marksheet(
            session,
            application=application,
            candidate=candidate,
            job=job,
            upload=marksheet,
            stored=stored,
            size_bytes=saved.size_bytes,
            check=check,
        )

    try:
        return await public_application_service.submit_application(
            db,
            storage,
            organization=organization,
            job_id=job.id,
            email=email,
            verification_token=verification_token,
            profile=profile,
            resume_filename=resume_filename,
            resume_content_type="application/pdf",
            resume_bytes=resume_bytes,
            on_created=on_created,
        )
    except BaseException:
        if stored is not None:
            await _discard_unless_recorded(db, organization.id, stored)
        raise


async def _record_marksheet(
    db: AsyncSession,
    *,
    application: Application,
    candidate: Candidate,
    job: Job,
    upload: MarksCardUpload,
    stored: StoredFileRef,
    size_bytes: int,
    check: MarksheetCheck,
) -> None:
    document = AcademicDocument(
        organization_id=application.organization_id,
        candidate_id=candidate.id,
        application_id=application.id,
        qualification_key=catalog.HIGHEST_RELEVANT_KEY,
        storage_provider=stored.storage_provider,
        storage_path=stored.storage_path,
        original_filename=upload.filename[:500],
        content_type=upload.content_type,
        size_bytes=size_bytes,
        sha256=hashlib.sha256(upload.content).hexdigest(),
    )
    db.add(document)
    await db.flush()
    db.add(
        EducationVerificationRun(
            organization_id=application.organization_id,
            application_id=application.id,
            academic_document_id=document.id,
            qualification_key=catalog.HIGHEST_RELEVANT_KEY,
            outcome=check.outcome,
            reason_code=check.reason_code,
            confidence=check.analysis.confidence if check.analysis else None,
            candidate_message=RECEIVED_MESSAGE,
            analysis=check.analysis.model_dump(mode="json") if check.analysis else None,
            provider=check.provider,
            model=check.model,
            error_message=check.error,
        )
    )
    if check.outcome != EducationVerificationOutcome.MATCH:
        await activity_service.record_activity(
            db,
            organization_id=application.organization_id,
            actor=None,
            action="EDUCATION_MANUAL_REVIEW_REQUIRED",
            entity_type="application",
            entity_id=application.id,
            entity_label=f"{candidate.full_name} — {job.title}",
            description=(
                "The marksheet could not be identified automatically with confidence; "
                "please review it manually."
            ),
        )
    await db.flush()


async def _discard_unless_recorded(
    db: AsyncSession, organization_id: uuid.UUID, stored: StoredFileRef
) -> None:
    """After a failed submission: removes the marksheet's file, unless the
    failure came after the application was committed — then it is that
    application's document. Never masks the original error."""
    try:
        await db.rollback()
        await set_tenant_context(db, organization_id)
        recorded = await db.scalar(
            select(AcademicDocument.id).where(
                AcademicDocument.storage_provider == stored.storage_provider,
                AcademicDocument.storage_path == stored.storage_path,
            )
        )
    except Exception:
        logger.exception("Could not tell whether a marksheet was recorded; its file is kept")
        return
    if recorded is None:
        await candidate_document_service.discard(stored)
