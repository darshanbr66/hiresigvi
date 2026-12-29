"""Applying for an internship from the careers site
(docs/recruitment-workflow.md § 6a): one request with the applicant's
contact details and resume — no draft, background or education steps.

Only what is asked differs from any other careers-site application. The
submission itself is the shared one (public_application_service.
submit_application), so email verification, the identity and duplicate
rules, resume checks and storage, AI screening, the confirmation email and
everything recruiters see are the same.
"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError
from app.integrations.storage import ResumeStorage
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.job import EmploymentType
from app.models.organization import Organization
from app.schemas.candidate import InternshipApplicantProfile
from app.services import public_application_service, submission_context_service
from app.services.public_application_service import SubmissionResult
from app.services.submission_context_service import SubmissionContext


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
    submission_context: SubmissionContext | None = None,
) -> SubmissionResult:
    """Refuses any job that isn't an internship: the short form must never be
    a way around the details another role requires."""
    job = await public_application_service.load_job(
        db, job_id, organization_id=organization.id, campus_drive=None
    )
    if job.employment_type != EmploymentType.INTERNSHIP:
        raise NotFoundError("This internship is not accepting applications.")

    async def record_context(
        _session: AsyncSession, application: Application, _candidate: Candidate
    ) -> None:
        submission_context_service.record(application, submission_context)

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
        on_created=record_context,
    )
