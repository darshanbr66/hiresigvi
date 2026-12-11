"""Scholarships — candidate side, no login (docs/scholarships.md).

Browsing an organization's published scholarships, applying with a verified
email and a resume PDF, and checking an application's status through the
private link the applicant was emailed.

Shared infrastructure only: email verification (`email_verification_service`),
the Candidate record (`candidate_service`), file storage (`ResumeStorage`),
in-app notifications, email delivery and the activity log. Nothing here
touches recruitment programs or the job application pipeline.

The organization is always resolved from the scholarship (or the slug) on
the server — nothing the candidate sends can redirect an application to
another organization or scholarship.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import NoReturn

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.exceptions import AppError, ConflictError, NotFoundError, UnprocessableError
from app.core.logging import get_logger
from app.core.phone import InvalidPhoneNumberError, normalize_phone
from app.core.security import generate_opaque_token, hash_opaque_token
from app.db.rls import rls_bypass, set_tenant_context
from app.email_templates.system import render_scholarship_application_email
from app.integrations.email import EmailDeliveryUncertainError, EmailError
from app.integrations.storage import ResumeStorage, StorageError
from app.models.candidate import Candidate, CandidateSource, EducationLevel
from app.models.email_verification import EmailVerification, EmailVerificationPurpose
from app.models.lifecycle import (
    CandidateLifecycleIdentity,
    LifecycleActorType,
    LifecycleEventType,
    LifecycleOutcome,
    ReapplyPermission,
)
from app.models.organization import Organization
from app.models.scholarship import (
    Scholarship,
    ScholarshipApplication,
)
from app.schemas.scholarship import ScholarshipApplicantDeclaration
from app.services import (
    activity_service,
    candidate_lifecycle_service,
    candidate_service,
    email_verification_service,
    in_app_notification_service,
    notification_service,
    organization_service,
    resume_service,
    scholarship_service,
)
from app.workflows import scholarship_workflow

logger = get_logger(__name__)

_APPLY_PURPOSE = EmailVerificationPurpose.SCHOLARSHIP_APPLICATION
_LINK_PURPOSE = EmailVerificationPurpose.SCHOLARSHIP_STATUS_LINK

_NOT_FOUND = "This scholarship could not be found."
_STATUS_NOT_FOUND = "This application link is not valid. Request a new link below."

EMAIL_SENT = "SENT"
EMAIL_FAILED = "FAILED"
EMAIL_UNCERTAIN = "UNCERTAIN"


@dataclass(frozen=True)
class ApplicationSubmitted:
    application: ScholarshipApplication
    scholarship: Scholarship
    organization: Organization
    tracking_token: str
    confirmation_email_status: str


def _now() -> datetime:
    return datetime.now(UTC)


def _contact_suffix(organization: Organization) -> str:
    contact = notification_service.contact_email_for(organization)
    return f" Please contact {contact}." if contact else ""


# --- browsing ---


async def resolve_organization(db: AsyncSession, slug: str) -> Organization:
    organization = await organization_service.get_organization_by_slug(db, slug)
    if organization is None:
        raise NotFoundError("Organization not found.")
    await set_tenant_context(db, organization.id)
    return organization


_AVAILABILITY_ORDER = {
    scholarship_service.AVAILABILITY_OPEN: 0,
    scholarship_service.AVAILABILITY_OPENING_SOON: 1,
    scholarship_service.AVAILABILITY_CLOSED: 2,
}


async def list_published(db: AsyncSession, organization: Organization) -> list[Scholarship]:
    """The organization's scholarships as the public page lists them:
    published ones and ones HR closed (shown as Closed until HR archives
    them). Drafts and archived ones never appear. Open first, then opening
    soon, then closed; within each, the soonest closing date first."""
    result = await db.scalars(
        select(Scholarship)
        .where(
            Scholarship.organization_id == organization.id,
            Scholarship.status.in_(scholarship_workflow.PUBLICLY_VISIBLE),
        )
        .order_by(Scholarship.closes_at.asc().nulls_last(), Scholarship.created_at.asc())
    )
    now = _now()
    return sorted(
        result.all(),
        key=lambda s: _AVAILABILITY_ORDER[scholarship_service.availability(s, now)],
    )


async def get_visible_scholarship(
    db: AsyncSession, scholarship_id: uuid.UUID
) -> tuple[Scholarship, Organization]:
    """A published or closed scholarship and its organization. A draft or
    archived one behaves exactly like an unknown id."""
    async with rls_bypass(db):
        scholarship = await db.get(Scholarship, scholarship_id)
    if scholarship is None or scholarship.status not in scholarship_workflow.PUBLICLY_VISIBLE:
        raise NotFoundError(_NOT_FOUND)
    await set_tenant_context(db, scholarship.organization_id)
    organization = await db.get(Organization, scholarship.organization_id)
    if organization is None:  # FK RESTRICT makes this unreachable in practice
        raise NotFoundError(_NOT_FOUND)
    return scholarship, organization


def _require_accepting(scholarship: Scholarship) -> None:
    accepting, reason = scholarship_service.accepting_applications(scholarship)
    if not accepting:
        raise ConflictError(
            reason or "Not accepting applications.", code="scholarship_not_accepting"
        )


# --- email verification ---


async def request_email_code(
    db: AsyncSession, *, scholarship_id: uuid.UUID, email: str
) -> email_verification_service.CodeSent:
    scholarship, organization = await get_visible_scholarship(db, scholarship_id)
    _require_accepting(scholarship)
    return await email_verification_service.request_code(
        db, organization=organization, email=email, purpose=_APPLY_PURPOSE
    )


async def _deleted_person_block(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    by_email: Candidate | None,
    email: str,
    phone: str | None,
) -> tuple[bool, CandidateLifecycleIdentity | None]:
    """The careers site's rule for people HR permanently deleted, applied
    read-only through the lifecycle service (public_application_service is
    not changed): refused unless their reapply permission allows a return.

    - No profile with this email: a deleted lifecycle matched by email or
      mobile fingerprint whose permission is still PENDING or REVOKED.
    - An archived (legacy soft-deleted) profile with this email: refused
      unless a platform administrator granted a return.

    Returns (blocked, the lifecycle identity to record the attempt on)."""
    if by_email is None:
        identity = await candidate_lifecycle_service.find_blocking_identity(
            db, organization_id=organization_id, email=email, phone=phone
        )
        return identity is not None, identity
    if by_email.deleted_at is not None:
        if await candidate_lifecycle_service.legacy_reapply_allowed(
            db, organization_id=organization_id, candidate=by_email
        ):
            return False, None
        legacy = await candidate_lifecycle_service.legacy_identity_for(
            db, organization_id=organization_id, candidate_id=by_email.id
        )
        return True, legacy
    return False, None


def _reapply_not_permitted(organization: Organization) -> ConflictError:
    return candidate_lifecycle_service.reapply_not_permitted_error(
        notification_service.contact_email_for(organization)
    )


async def _already_applied(
    db: AsyncSession, scholarship: Scholarship, candidate_id: uuid.UUID
) -> bool:
    found = await db.scalar(
        select(ScholarshipApplication.id).where(
            ScholarshipApplication.organization_id == scholarship.organization_id,
            ScholarshipApplication.scholarship_id == scholarship.id,
            ScholarshipApplication.candidate_id == candidate_id,
        )
    )
    return found is not None


def _already_applied_error(organization: Organization) -> ConflictError:
    return ConflictError(
        "You have already applied for this scholarship." + _contact_suffix(organization),
        code="already_applied",
    )


async def verify_email_code(
    db: AsyncSession, *, scholarship_id: uuid.UUID, email: str, code: str
) -> email_verification_service.IssuedToken:
    """Checks the code. Only once the applicant has proven they own the
    address are they told they already applied to this scholarship, or
    that a permanently deleted profile needs permission first (the
    submission enforces both again)."""
    scholarship, organization = await get_visible_scholarship(db, scholarship_id)
    _require_accepting(scholarship)
    issued = await email_verification_service.verify_code(
        db, organization_id=organization.id, email=email, code=code, purpose=_APPLY_PURPOSE
    )
    email = email_verification_service.normalize_email(email)
    by_email, _ = await candidate_service.find_identity_matches(
        db, organization_id=organization.id, email=email, phone=None
    )
    blocked, _ = await _deleted_person_block(
        db, organization_id=organization.id, by_email=by_email, email=email, phone=None
    )
    if blocked:
        raise _reapply_not_permitted(organization)
    if (
        by_email is not None
        and by_email.deleted_at is None
        and await _already_applied(db, scholarship, by_email.id)
    ):
        raise _already_applied_error(organization)
    return issued


# --- applying ---


def _eligibility_problem(
    scholarship: Scholarship, declaration: ScholarshipApplicantDeclaration
) -> str | None:
    if declaration.education_level.value not in scholarship.eligible_education_levels:
        return "This scholarship isn't open to your education level."
    if (
        scholarship.eligible_study_years
        and declaration.study_year not in scholarship.eligible_study_years
    ):
        return "This scholarship isn't open to your year of study."
    return None


async def _refuse_and_burn(
    db: AsyncSession, verification: EmailVerification, error: ConflictError
) -> NoReturn:
    """Burns the verification token (so one verified email can't be replayed
    to probe other people's mobile numbers), commits that, then refuses."""
    await email_verification_service.consume(db, verification)
    await db.commit()
    raise error


async def _resolve_candidate(
    db: AsyncSession,
    *,
    organization: Organization,
    declaration: ScholarshipApplicantDeclaration,
    email: str,
    phone: str,
    verification: EmailVerification,
    scholarship_id: uuid.UUID,
) -> tuple[Candidate, bool]:
    """The applicant's Candidate record and whether it was created now:
    their live profile in this organization (matched by email), or a new
    one. Never overwrites what a returning candidate's profile already
    says — the application keeps its own copy of what was submitted.

    Identity rules are the careers site's: a mobile number held by any
    other profile (archived ones included) is refused, and so is a person
    HR permanently deleted who has no permission to return."""
    by_email, by_phone = await candidate_service.find_identity_matches(
        db, organization_id=organization.id, email=email, phone=phone
    )
    if by_phone is not None and (by_email is None or by_phone.id != by_email.id):
        await _refuse_and_burn(
            db,
            verification,
            ConflictError(
                "This mobile number is already registered with another email address."
                + _contact_suffix(organization),
                code="phone_already_registered",
            ),
        )
    blocked, identity = await _deleted_person_block(
        db, organization_id=organization.id, by_email=by_email, email=email, phone=phone
    )
    if blocked:
        if identity is not None:
            await candidate_lifecycle_service.append_event(
                db,
                organization_id=organization.id,
                identity_id=identity.id,
                event_type=LifecycleEventType.REAPPLY_BLOCKED,
                actor_type=LifecycleActorType.CANDIDATE,
                outcome=LifecycleOutcome.FAILURE,
                details={
                    "scholarship_id": str(scholarship_id),
                    "permission": identity.reapply_permission,
                },
            )
        await _refuse_and_burn(db, verification, _reapply_not_permitted(organization))
    if by_email is not None and by_email.deleted_at is None:
        candidate = by_email
        if candidate.phone is None:
            candidate.phone = phone
        if candidate.education_level is None:
            candidate.education_level = EducationLevel(declaration.education_level)
            candidate.current_study_year = declaration.study_year
        if candidate.specialization is None:
            candidate.specialization = declaration.specialization
        if candidate.institution_name is None and candidate.institution_id is None:
            candidate.institution_name = declaration.institution_name
        return candidate, False

    # Not `email_verified_at`: on a Candidate that marks a completed careers
    # self-service identity (date/place of birth, languages), which a
    # scholarship applicant doesn't provide. The verification is recorded on
    # the scholarship application instead.
    candidate = Candidate(
        organization_id=organization.id,
        email=email,
        full_name=declaration.full_name,
        phone=phone,
        education_level=EducationLevel(declaration.education_level),
        current_study_year=declaration.study_year,
        specialization=declaration.specialization,
        institution_name=declaration.institution_name,
        source=CandidateSource.PORTAL,
    )
    db.add(candidate)
    await db.flush()
    return candidate, True


async def _spend_return_permission(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate: Candidate,
    scholarship: Scholarship,
    application: ScholarshipApplication,
) -> None:
    """The careers rule for a permission to return after permanent deletion
    (candidate_lifecycle_service.record_application): it is one-time and is
    spent by the application it allowed — the person's first application
    after the deletion, which also links their lifecycle to the new profile.

    Applied here only to that return: a new profile whose email belongs to
    a deleted lifecycle (no live profile) holding GRANTED. A GRANTED on a
    *live* candidate is HR's "Grant Reapply Permission", which lifts the job
    reapply window for a job application; a scholarship never uses that
    window, so it never spends that grant. Careers code is not changed:
    this uses the lifecycle service's public functions in this request's
    transaction, and is idempotent per scholarship application."""
    returning = await db.scalar(
        select(CandidateLifecycleIdentity.id).where(
            CandidateLifecycleIdentity.organization_id == organization_id,
            CandidateLifecycleIdentity.email_fingerprint
            == candidate_lifecycle_service.email_fingerprint(candidate.email),
            CandidateLifecycleIdentity.current_candidate_id.is_(None),
            CandidateLifecycleIdentity.total_deletions > 0,
            CandidateLifecycleIdentity.reapply_permission == ReapplyPermission.GRANTED,
        )
    )
    if returning is None:
        return
    # Locks the lifecycle and links it to the new profile, as a careers
    # return does.
    ensured = await candidate_lifecycle_service.ensure_identity(
        db, organization_id=organization_id, candidate=candidate
    )
    identity = ensured.identity
    if identity.id != returning or identity.reapply_permission != ReapplyPermission.GRANTED:
        return
    is_reapplication = identity.total_applications >= 1
    inserted = await candidate_lifecycle_service.append_event(
        db,
        organization_id=organization_id,
        identity_id=identity.id,
        event_type=(
            LifecycleEventType.REAPPLICATION_SUBMITTED
            if is_reapplication
            else LifecycleEventType.APPLICATION_SUBMITTED
        ),
        actor_type=LifecycleActorType.CANDIDATE,
        candidate_ref=candidate.id,
        details={
            "scholarship_id": str(scholarship.id),
            "scholarship_application_id": str(application.id),
            "source": "SCHOLARSHIP",
            "self_service": True,
        },
        idempotency_key=f"scholarship_application:{application.id}",
    )
    if not inserted:
        return
    now = _now()
    identity.total_applications += 1
    if is_reapplication:
        identity.total_reapplications += 1
    identity.first_application_at = identity.first_application_at or now
    identity.last_application_at = now
    identity.last_event_at = now
    identity.reapply_permission = ReapplyPermission.USED
    await db.flush()


async def apply(
    db: AsyncSession,
    storage: ResumeStorage,
    *,
    scholarship_id: uuid.UUID,
    declaration: ScholarshipApplicantDeclaration,
    resume_filename: str,
    resume_bytes: bytes,
) -> ApplicationSubmitted:
    """Submits an application. Every rule is checked here, whatever the
    page allowed: the scholarship is accepting, the terms shown are the
    current version, the applicant is eligible, the email is verified, the
    mobile number isn't someone else's, the resume is a real PDF, and this
    person hasn't applied to this scholarship before.

    The application, the HR notifications and the audit entry commit
    together; the confirmation email is sent afterwards and its failure
    never undoes the submission."""
    scholarship, organization = await get_visible_scholarship(db, scholarship_id)
    _require_accepting(scholarship)
    if declaration.terms_version != scholarship.terms_version:
        raise ConflictError(
            "The scholarship's terms have changed since you opened this page. Please review "
            "the updated terms and accept them again.",
            code="terms_outdated",
        )
    problem = _eligibility_problem(scholarship, declaration)
    if problem is not None:
        raise UnprocessableError(problem, code="not_eligible")
    try:
        phone = normalize_phone(declaration.phone)
    except InvalidPhoneNumberError as exc:
        raise UnprocessableError(str(exc), code="invalid_phone") from exc
    resume_service.validate_resume_upload(
        filename=resume_filename, content=resume_bytes, pdf_only=True
    )

    email = email_verification_service.normalize_email(str(declaration.email))
    verification = await email_verification_service.require_verified_token(
        db,
        organization_id=organization.id,
        email=email,
        token=declaration.verification_token,
        purpose=_APPLY_PURPOSE,
    )
    candidate, created = await _resolve_candidate(
        db,
        organization=organization,
        declaration=declaration,
        email=email,
        phone=phone,
        verification=verification,
        scholarship_id=scholarship.id,
    )
    if await _already_applied(db, scholarship, candidate.id):
        raise _already_applied_error(organization)

    try:
        saved = await storage.save(
            organization_id=organization.id,
            candidate_id=candidate.id,
            application_id=None,
            original_filename=resume_filename,
            content_type="application/pdf",
            content=resume_bytes,
            document_kind="scholarship_resume",
        )
    except StorageError as exc:
        raise UnprocessableError(
            "Your resume could not be stored. Please try again.", code="resume_storage_failed"
        ) from exc

    token = generate_opaque_token()
    now = _now()
    application = ScholarshipApplication(
        organization_id=organization.id,
        scholarship_id=scholarship.id,
        candidate_id=candidate.id,
        full_name=declaration.full_name,
        email=email,
        phone=phone,
        education_level=EducationLevel(declaration.education_level),
        study_year=declaration.study_year,
        institution_name=declaration.institution_name,
        specialization=declaration.specialization,
        resume_storage_provider=saved.storage_provider,
        resume_storage_path=saved.storage_path,
        resume_filename=resume_filename[:500],
        resume_content_type="application/pdf",
        resume_size_bytes=saved.size_bytes,
        terms_version_accepted=scholarship.terms_version,
        terms_text_accepted=scholarship.terms or "",
        terms_accepted_at=now,
        email_verified_at=verification.verified_at or now,
        tracking_token_hash=hash_opaque_token(token),
        submitted_at=now,
    )
    try:
        try:
            async with db.begin_nested():
                db.add(application)
                await db.flush()
        except IntegrityError as exc:
            # A concurrent submission by the same person won the race.
            raise _already_applied_error(organization) from exc
        await email_verification_service.consume(db, verification)
        if created:
            await _spend_return_permission(
                db,
                organization_id=organization.id,
                candidate=candidate,
                scholarship=scholarship,
                application=application,
            )
        await activity_service.record_activity(
            db,
            organization_id=organization.id,
            actor=None,
            action="SCHOLARSHIP_APPLICATION_SUBMITTED",
            entity_type="scholarship_application",
            entity_id=application.id,
            entity_label=f"{application.full_name} — {scholarship.title}",
            description=(
                f'{application.full_name} applied for the scholarship "{scholarship.title}" '
                f"and accepted terms version {scholarship.terms_version}."
            ),
        )
        await in_app_notification_service.notify_scholarship_application(
            db,
            organization_id=organization.id,
            application_id=application.id,
            scholarship_title=scholarship.title,
            candidate_name=application.full_name,
        )
        await db.commit()
    except BaseException:
        await db.rollback()
        await _delete_stored_resume(storage, saved.storage_path)
        raise
    # A commit ends the transaction-local tenant context (app/db/rls.py).
    await set_tenant_context(db, organization.id)

    email_status = await _send_confirmation(
        db, organization=organization, scholarship=scholarship, application=application, token=token
    )
    await db.commit()
    return ApplicationSubmitted(
        application=application,
        scholarship=scholarship,
        organization=organization,
        tracking_token=token,
        confirmation_email_status=email_status,
    )


async def _delete_stored_resume(storage: ResumeStorage, storage_path: str) -> None:
    try:
        await storage.delete(storage_path)
    except Exception as exc:  # noqa: BLE001 — cleanup must never mask the real error
        logger.warning(
            "Could not remove the resume of a failed scholarship application",
            extra={"extra_fields": {"error_type": type(exc).__name__}},
        )


def tracking_url(organization: Organization, token: str) -> str:
    base = get_settings().frontend_base_url.rstrip("/")
    return f"{base}/org/{organization.slug}/scholarship/applications/{token}"


async def _send_confirmation(
    db: AsyncSession,
    *,
    organization: Organization,
    scholarship: Scholarship,
    application: ScholarshipApplication,
    token: str,
) -> str:
    """Best-effort: the outcome is recorded in the activity log and
    returned, never raised."""
    contact = notification_service.contact_email_for(organization)
    rendered = render_scholarship_application_email(
        company_name=organization.name,
        candidate_name=application.full_name,
        scholarship_title=scholarship.title,
        tracking_url=tracking_url(organization, token),
        contact_email=contact,
    )
    label = f"{application.full_name} — {scholarship.title}"
    what = "confirmation email"
    try:
        await notification_service.send_email(
            to=[application.email],
            subject=rendered.subject,
            html=rendered.html,
            text=rendered.text,
            reply_to=contact,
            kind="scholarship_application_confirmation",
        )
    except EmailDeliveryUncertainError:
        outcome, description, reason = (
            EMAIL_UNCERTAIN,
            f"The scholarship {what} to {application.full_name} may or may not have been "
            "delivered: the email service did not confirm it in time.",
            None,
        )
    except EmailError as exc:
        outcome, description, reason = (
            EMAIL_FAILED,
            f"The scholarship {what} to {application.full_name} could not be sent.",
            str(exc)[:500],
        )
    else:
        outcome, description, reason = (
            EMAIL_SENT,
            f'Scholarship {what} sent to {application.full_name} ("{rendered.subject}").',
            None,
        )
    await activity_service.record_activity(
        db,
        organization_id=organization.id,
        actor=None,
        action=f"SCHOLARSHIP_CONFIRMATION_EMAIL_{outcome}",
        entity_type="scholarship_application",
        entity_id=application.id,
        entity_label=label,
        description=description,
        reason=reason,
    )
    return outcome


# --- status tracking ---


async def get_application_by_token(
    db: AsyncSession, token: str
) -> tuple[ScholarshipApplication, Scholarship, Organization]:
    """The application behind a private tracking link — only ever that one
    application. An unknown token is a 404."""
    if not token or len(token) > 200:
        raise NotFoundError(_STATUS_NOT_FOUND)
    async with rls_bypass(db):
        application = await db.scalar(
            select(ScholarshipApplication).where(
                ScholarshipApplication.tracking_token_hash == hash_opaque_token(token)
            )
        )
    if application is None:
        raise NotFoundError(_STATUS_NOT_FOUND)
    await set_tenant_context(db, application.organization_id)
    scholarship = await db.get(Scholarship, application.scholarship_id)
    organization = await db.get(Organization, application.organization_id)
    if scholarship is None or organization is None:  # FK RESTRICT: unreachable
        raise NotFoundError(_STATUS_NOT_FOUND)
    return application, scholarship, organization


@dataclass(frozen=True)
class StatusLink:
    scholarship_id: uuid.UUID
    scholarship_title: str
    tracking_token: str


async def request_status_link_code(
    db: AsyncSession, *, organization: Organization, email: str
) -> None:
    """Step 1 of replacing a lost status link: emails a one-time code to
    the address — only if it has scholarship applications here. Existing
    links are untouched. The caller answers identically whatever happens
    (no application, throttled, delivery failure), so the response never
    reveals whether the address applied."""
    email = email_verification_service.normalize_email(email)
    has_applications = await db.scalar(
        select(ScholarshipApplication.id)
        .where(
            ScholarshipApplication.organization_id == organization.id,
            ScholarshipApplication.email == email,
        )
        .limit(1)
    )
    if has_applications is None:
        return
    try:
        await email_verification_service.request_code(
            db, organization=organization, email=email, purpose=_LINK_PURPOSE
        )
    except AppError as exc:
        logger.info(
            "Scholarship status-link code not sent",
            extra={"extra_fields": {"code": exc.code}},
        )


async def verify_status_link_code(
    db: AsyncSession, *, organization: Organization, email: str, code: str
) -> list[StatusLink]:
    """Step 2: only a correct code replaces the links. Each of the
    address's scholarship applications here gets a new private link; the
    previous one stops working when this commits — never before. A wrong
    or expired code changes nothing (the old links keep working)."""
    issued = await email_verification_service.verify_code(
        db, organization_id=organization.id, email=email, code=code, purpose=_LINK_PURPOSE
    )
    email = email_verification_service.normalize_email(email)
    verification = await email_verification_service.require_verified_token(
        db, organization_id=organization.id, email=email, token=issued.token, purpose=_LINK_PURPOSE
    )
    await email_verification_service.consume(db, verification)

    applications = (
        await db.scalars(
            select(ScholarshipApplication)
            .where(
                ScholarshipApplication.organization_id == organization.id,
                ScholarshipApplication.email == email,
            )
            .order_by(ScholarshipApplication.submitted_at.asc())
        )
    ).all()
    links: list[StatusLink] = []
    for application in applications:
        scholarship = await db.get(Scholarship, application.scholarship_id)
        if scholarship is None:  # FK RESTRICT: unreachable
            continue
        token = generate_opaque_token()
        application.tracking_token_hash = hash_opaque_token(token)
        links.append(StatusLink(scholarship.id, scholarship.title, token))
        await activity_service.record_activity(
            db,
            organization_id=organization.id,
            actor=None,
            action="SCHOLARSHIP_STATUS_LINK_REPLACED",
            entity_type="scholarship_application",
            entity_id=application.id,
            entity_label=f"{application.full_name} — {scholarship.title}",
            description=(
                f"{application.full_name} verified their email and replaced the private "
                "status link; the previous link no longer works."
            ),
        )
    await db.flush()
    return links
