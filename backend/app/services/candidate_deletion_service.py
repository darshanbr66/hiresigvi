"""Permanent deletion of candidates and applications (HR "Delete").

Three cases, one code path:

- Deleting a candidate removes the candidate and *every* application of
  theirs, however many there are.
- Deleting an application that is the candidate's only (active) one removes
  the candidate too — a candidate with no application left would be an
  orphan in the pipeline.
- Deleting one of several applications removes only that application and the
  data that belongs to it alone; the candidate's profile, their other
  applications and any stored file another row still uses are kept.

Removed for each deleted application: the application and, through the
database's own ON DELETE CASCADE, its status history, AI screening runs,
assessment invitations (with answers, results, monitoring events and their
notifications), notes, academic documents and education checks; explicitly,
its resume rows, interviews, campus-affiliation verifications, AI match
results computed for it, calendar events linked to it (with their reminder
notifications), its program enrollment (only when no contractual/financial
record hangs off it — see `program_blockers`), the apply-flow draft it was
submitted from, and the in-app "interview assigned" notifications naming it.

Removed additionally when the candidate goes: the candidate row and,
through CASCADE, their candidate-level notes, AI match results, resume
embeddings and derived resume profile; explicitly, calendar events linked to
the candidate, their reapply grants, unsubmitted apply-flow drafts,
email-verification state and the stored 10th-marks-card file.

The Activity audit log is kept — who did what, when and why stays — but when
a candidate is deleted their identifying details (name, email, mobile) are
redacted from it (`_redact_audit_log`), and the deletion entry itself names
no one. Deleting one of several applications leaves the audit text alone:
the person is still a candidate.

Tenant isolation is enforced twice, like everywhere else: every statement
filters on the caller's `organization_id`, on top of RLS. An id from another
organization is a 404, indistinguishable from one that never existed.

All database work is one transaction, committed here; stored files are only
removed after that commit succeeds, and only if no remaining row references
them. A failure part-way leaves every row and file exactly as it was. A file
that can't be removed after the commit is recorded as a `FileCleanupTask`
(plus a FILE_CLEANUP_FAILED lifecycle event) for a safe retry — from the
Super Admin control center, the background loop, or
scripts/purge_legacy_soft_deleted.py `retry-files` — not surfaced: the rows
are already gone.

Candidate lifecycle (app/services/candidate_lifecycle_service.py): a whole-
candidate deletion records CANDIDATE_DELETED on the person's pseudonymous
lifecycle — and, when the organization's automatic-permission switch is on,
a reapply permission grant — inside the deletion's own transaction, so a
deletion that is refused or rolled back never moves a counter. A refused
deletion (`program_records_exist`) is recorded as DELETION_FAILED afterwards.
"""

import logging
import re
import uuid
from collections.abc import AsyncIterator, Iterable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field

from sqlalchemy import ColumnElement, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import AppError, ConflictError, NotFoundError
from app.db.rls import set_tenant_context
from app.integrations.storage import get_resume_storage_for_provider
from app.models.activity import Activity
from app.models.application import Application
from app.models.application_draft import (
    AcademicDocument,
    ApplicationDraft,
    EducationVerificationRun,
)
from app.models.assessment import AssessmentInvitation
from app.models.calendar_event import CalendarEvent
from app.models.candidate import Candidate
from app.models.candidate_reapply_grant import CandidateReapplyGrant
from app.models.candidate_resume_profile import CandidateResumeProfile
from app.models.email_verification import EmailVerification
from app.models.institution import CampusAffiliationVerification
from app.models.interview import ApplicationInterview
from app.models.job import Job
from app.models.lifecycle import (
    FileCleanupStatus,
    FileCleanupTask,
    LifecycleActorType,
    LifecycleEventType,
    LifecycleOutcome,
)
from app.models.match_result import MatchResult
from app.models.note import Note
from app.models.notification import Notification
from app.models.program import (
    ProgramEnrollment,
    ProgramFeePayment,
    ProgramFundingRevision,
    ProgramInternship,
    RecruitmentProgram,
    ScholarshipDisbursement,
    TrainingMilestone,
)
from app.models.resume import Resume
from app.models.resume_chunk import ResumeChunk
from app.models.scholarship import ScholarshipApplication
from app.models.user import User
from app.services import activity_service, candidate_lifecycle_service

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class StoredFile:
    """A stored file a deleted row referenced. `storage_path` is opaque
    (`<organization_id>/<uuid>.<ext>` on disk, an ObjectId in GridFS): it
    names no person, so it is safe to log for a retry."""

    storage_provider: str
    storage_path: str
    kind: str  # resume | academic_document | tenth_marks_card | scholarship_resume


@dataclass(frozen=True)
class DeletionResult:
    candidate_id: uuid.UUID
    #: True when the candidate profile itself was removed (always for a
    #: candidate delete; for an application delete, when it was their only one).
    candidate_deleted: bool
    deleted_application_ids: list[uuid.UUID] = field(default_factory=list)


# --- public API --------------------------------------------------------------------------


async def delete_candidate(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate_id: uuid.UUID,
    actor: User | None,
    reason: str,
) -> DeletionResult:
    """Scenario A: the candidate and all of their applications. `actor` is
    None only for the one-off legacy cleanup script."""
    candidate = await _lock_candidate(db, organization_id, candidate_id)
    if candidate is None:
        raise NotFoundError("Candidate not found.")
    async with _recording_refusal(db, organization_id, candidate_id, actor):
        return await _delete_whole_candidate(
            db, organization_id=organization_id, candidate=candidate, actor=actor, reason=reason
        )


async def delete_application(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    application_id: uuid.UUID,
    actor: User | None,
    reason: str,
) -> DeletionResult:
    """Scenarios B and C: the application — and the candidate with it when
    no other active application of theirs remains."""
    candidate = await _lock_candidate_of_application(db, organization_id, application_id)
    # Applications archived by the earlier soft-delete are already gone as
    # far as HR is concerned; they don't keep a candidate alive.
    other_active = int(
        await db.scalar(
            select(func.count(Application.id)).where(
                Application.organization_id == organization_id,
                Application.candidate_id == candidate.id,
                Application.id != application_id,
                Application.deleted_at.is_(None),
            )
        )
        or 0
    )
    if other_active == 0:
        async with _recording_refusal(db, organization_id, candidate.id, actor):
            return await _delete_last_application(
                db,
                organization_id=organization_id,
                candidate=candidate,
                application_id=application_id,
                actor=actor,
                reason=reason,
            )
    return await _delete_one_application(
        db,
        organization_id=organization_id,
        candidate=candidate,
        application_id=application_id,
        actor=actor,
        reason=reason,
    )


async def _delete_last_application(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate: Candidate,
    application_id: uuid.UUID,
    actor: User | None,
    reason: str,
) -> DeletionResult:
    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="APPLICATION_DELETED",
        entity_type="application",
        entity_id=application_id,
        # Redacted with the rest of the candidate's audit trail below.
        entity_label=await _application_label(db, candidate, application_id),
        description=(
            "Application was permanently deleted. It was the candidate's only "
            "application, so the candidate was deleted too."
        ),
        reason=reason,
    )
    return await _delete_whole_candidate(
        db,
        organization_id=organization_id,
        candidate=candidate,
        actor=actor,
        reason=reason,
        scope="application",
    )


@asynccontextmanager
async def _recording_refusal(
    db: AsyncSession, organization_id: uuid.UUID, candidate_id: uuid.UUID, actor: User | None
) -> AsyncIterator[None]:
    """A whole-candidate deletion the service refuses (e.g.
    `program_records_exist`) is rolled back — nothing was deleted, no counter
    moved — and then recorded as a DELETION_FAILED lifecycle event in a
    transaction of its own before the refusal reaches the caller."""
    try:
        yield
    except AppError as exc:
        await db.rollback()
        await set_tenant_context(db, organization_id)
        try:
            if actor is not None:
                # The rollback expired it; async sessions can't lazy-load.
                await db.refresh(actor)
            await candidate_lifecycle_service.record_deletion_failure(
                db,
                organization_id=organization_id,
                candidate_id=candidate_id,
                actor=actor,
                error_code=exc.code,
            )
            await db.commit()
            await set_tenant_context(db, organization_id)
        except Exception:
            await db.rollback()
            await set_tenant_context(db, organization_id)
            logger.exception("Could not record a refused candidate deletion")
        raise


async def purge_archived_application(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    application_id: uuid.UUID,
    actor: User | None,
    reason: str,
) -> DeletionResult:
    """Legacy cleanup only: permanently removes an application archived by
    the earlier soft-delete whose candidate is still active. Never removes
    the candidate, even if no other application remains — a candidate with
    no application is a normal, visible state for HR."""
    candidate = await _lock_candidate_of_application(db, organization_id, application_id)
    archived = await db.scalar(
        select(Application.id).where(
            Application.id == application_id, Application.deleted_at.is_not(None)
        )
    )
    if archived is None or candidate.deleted_at is not None:
        raise ConflictError(
            "Only an archived application of an active candidate is purged this way.",
            code="not_an_archived_application",
        )
    return await _delete_one_application(
        db,
        organization_id=organization_id,
        candidate=candidate,
        application_id=application_id,
        actor=actor,
        reason=reason,
    )


# --- program records ---------------------------------------------------------------------

#: Every record type that blocks a deletion (HTTP 409 `program_records_exist`):
#: code -> the words HR reads.
PROGRAM_RECORD_TYPES: dict[str, str] = {
    "agreement_sent": "a sent agreement",
    "agreement_document": "an uploaded agreement document",
    "funding_revisions": "funding proposals or decisions",
    "training_milestones": "training milestones",
    "scholarship_disbursements": "scholarship disbursements",
    "fee_payments": "fee payments",
    "internships": "internship records",
}

_PROGRAM_RECORD_MODELS: dict[
    str,
    type[ProgramFundingRevision]
    | type[TrainingMilestone]
    | type[ScholarshipDisbursement]
    | type[ProgramFeePayment]
    | type[ProgramInternship],
] = {
    "funding_revisions": ProgramFundingRevision,
    "training_milestones": TrainingMilestone,
    "scholarship_disbursements": ScholarshipDisbursement,
    "fee_payments": ProgramFeePayment,
    "internships": ProgramInternship,
}


@dataclass(frozen=True)
class ProgramBlocker:
    program_id: uuid.UUID
    program_title: str
    application_id: uuid.UUID
    #: Keys of PROGRAM_RECORD_TYPES, in that order.
    record_types: tuple[str, ...]


async def program_blockers(
    db: AsyncSession, organization_id: uuid.UUID, application_ids: Iterable[uuid.UUID]
) -> list[ProgramBlocker]:
    """Read-only: the recruitment-program enrollments of these applications
    that hold contractual or financial records the organization must keep
    (an agreement sent or uploaded, or any funding, training milestone,
    scholarship disbursement, fee payment or internship record). An
    enrollment with none of them is not a blocker."""
    ids = list(application_ids)
    if not ids:
        return []
    rows = (
        await db.execute(
            select(ProgramEnrollment, RecruitmentProgram.title)
            .join(RecruitmentProgram, RecruitmentProgram.id == ProgramEnrollment.program_id)
            .where(
                ProgramEnrollment.organization_id == organization_id,
                ProgramEnrollment.application_id.in_(ids),
            )
        )
    ).all()
    blockers = []
    for enrollment, title in rows:
        found = set()
        if enrollment.agreement_sent_at is not None:
            found.add("agreement_sent")
        if enrollment.agreement_document_storage_path is not None:
            found.add("agreement_document")
        for code, model in _PROGRAM_RECORD_MODELS.items():
            hit = await db.scalar(
                select(model.id).where(model.enrollment_id == enrollment.id).limit(1)
            )
            if hit is not None:
                found.add(code)
        if found:
            blockers.append(
                ProgramBlocker(
                    program_id=enrollment.program_id,
                    program_title=title,
                    application_id=enrollment.application_id,
                    record_types=tuple(c for c in PROGRAM_RECORD_TYPES if c in found),
                )
            )
    return blockers


def _join_words(words: list[str]) -> str:
    return words[0] if len(words) == 1 else f"{', '.join(words[:-1])} and {words[-1]}"


def _program_conflict(blockers: list[ProgramBlocker], *, scope: str) -> ConflictError:
    programs = "; ".join(
        f'"{b.program_title}" ({_join_words([PROGRAM_RECORD_TYPES[c] for c in b.record_types])})'
        for b in blockers
    )
    plural = "s" if len(blockers) > 1 else ""
    return ConflictError(
        f"This {scope} can't be deleted. The candidate is enrolled in the recruitment "
        f"program{plural} {programs}. These contractual and financial records must be kept, "
        "so nothing was deleted.",
        code="program_records_exist",
        data={
            "programs": [
                {
                    "program_id": str(b.program_id),
                    "program_title": b.program_title,
                    "application_id": str(b.application_id),
                    "record_types": list(b.record_types),
                }
                for b in blockers
            ]
        },
    )


# --- internals ---------------------------------------------------------------------------


async def _lock_candidate(
    db: AsyncSession, organization_id: uuid.UUID, candidate_id: uuid.UUID
) -> Candidate | None:
    candidate: Candidate | None = await db.scalar(
        select(Candidate)
        .where(Candidate.organization_id == organization_id, Candidate.id == candidate_id)
        .with_for_update()
    )
    return candidate


async def _lock_candidate_of_application(
    db: AsyncSession, organization_id: uuid.UUID, application_id: uuid.UUID
) -> Candidate:
    """Locking the candidate serializes concurrent deletes of their
    applications: two HR users each deleting one of a candidate's two
    applications must not both conclude "another one remains". 404 for an
    unknown / other-tenant application, or one deleted meanwhile."""
    candidate_id = await db.scalar(
        select(Application.candidate_id).where(
            Application.organization_id == organization_id, Application.id == application_id
        )
    )
    candidate = await _lock_candidate(db, organization_id, candidate_id) if candidate_id else None
    still_there = await db.scalar(
        select(Application.id).where(
            Application.organization_id == organization_id,
            Application.id == application_id,
            Application.candidate_id == candidate_id,
        )
    )
    if candidate is None or still_there is None:
        raise NotFoundError("Application not found.")
    return candidate


async def _application_label(
    db: AsyncSession, candidate: Candidate, application_id: uuid.UUID
) -> str:
    job_title = await db.scalar(
        select(Job.title)
        .join(Application, Application.job_id == Job.id)
        .where(Application.id == application_id)
    )
    return f"{candidate.full_name} — {job_title}"


async def _delete_one_application(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate: Candidate,
    application_id: uuid.UUID,
    actor: User | None,
    reason: str,
) -> DeletionResult:
    label = await _application_label(db, candidate, application_id)
    purged = await _purge_applications(
        db,
        organization_id=organization_id,
        candidate=candidate,
        application_ids=[application_id],
        scope="application",
    )
    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="APPLICATION_DELETED",
        entity_type="application",
        entity_id=application_id,
        entity_label=label,
        description=(
            "Application was permanently deleted. The candidate's profile and other "
            "applications were kept."
        ),
        reason=reason,
    )
    await commit_and_remove_files(db, organization_id, candidate.id, purged.files)
    return DeletionResult(
        candidate_id=candidate.id,
        candidate_deleted=False,
        deleted_application_ids=[application_id],
    )


async def _delete_whole_candidate(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate: Candidate,
    actor: User | None,
    reason: str,
    scope: str = "candidate",
) -> DeletionResult:
    candidate_id = candidate.id
    identity = _Identity(candidate.full_name, candidate.email, candidate.phone)
    # Before anything is removed: a candidate whose applications predate
    # lifecycle tracking has their lifecycle seeded from them here.
    lifecycle = (
        await candidate_lifecycle_service.ensure_identity(
            db, organization_id=organization_id, candidate=candidate
        )
    ).identity
    # Every application, including any archived by the earlier soft-delete.
    application_ids = list(
        await db.scalars(
            select(Application.id).where(
                Application.organization_id == organization_id,
                Application.candidate_id == candidate_id,
            )
        )
    )
    purged = await _purge_applications(
        db,
        organization_id=organization_id,
        candidate=candidate,
        application_ids=application_ids,
        whole_candidate=True,
        scope=scope,
    )
    files = list(purged.files)
    if candidate.tenth_marks_card_storage_path and candidate.tenth_marks_card_storage_provider:
        files.append(
            StoredFile(
                candidate.tenth_marks_card_storage_provider,
                candidate.tenth_marks_card_storage_path,
                "tenth_marks_card",
            )
        )

    await db.execute(
        delete(CandidateReapplyGrant).where(
            CandidateReapplyGrant.organization_id == organization_id,
            CandidateReapplyGrant.candidate_id == candidate_id,
        )
    )
    await db.execute(
        delete(EmailVerification).where(
            EmailVerification.organization_id == organization_id,
            func.lower(EmailVerification.email) == identity.email.lower(),
        )
    )
    # CASCADE: candidate-level notes, match results, resume chunks/profile,
    # any academic document still tied to the candidate.
    await db.execute(
        delete(Candidate).where(
            Candidate.organization_id == organization_id, Candidate.id == candidate_id
        )
    )

    count = len(application_ids)
    await candidate_lifecycle_service.record_candidate_deletion(
        db,
        identity=lifecycle,
        candidate_id=candidate_id,
        application_count=count,
        actor=actor,
    )
    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="CANDIDATE_DELETED",
        entity_type="candidate",
        entity_id=candidate_id,
        entity_label=REDACTED_NAME,
        description=(
            f"A candidate was permanently deleted with {count} "
            f"application{'s' if count != 1 else ''} and all related data. Their identifying "
            "details were removed from the audit log."
        ),
        reason=reason,
    )
    await _redact_audit_log(
        db,
        organization_id=organization_id,
        identity=identity,
        candidate_id=candidate_id,
        application_ids=application_ids,
        removed_entities=purged.removed_entities,
    )
    await commit_and_remove_files(db, organization_id, candidate_id, files, lifecycle.id)
    return DeletionResult(
        candidate_id=candidate_id, candidate_deleted=True, deleted_application_ids=application_ids
    )


@dataclass
class _Purged:
    files: list[StoredFile]
    #: Other rows removed with the applications whose audit entries may carry
    #: the candidate's details in staff-typed text: entity type -> id -> title.
    removed_entities: dict[str, dict[uuid.UUID, str]]


async def _purge_applications(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate: Candidate,
    application_ids: list[uuid.UUID],
    scope: str,
    whole_candidate: bool = False,
) -> _Purged:
    """Deletes the applications' rows (and, with `whole_candidate`, the
    candidate's other owned rows) in the current transaction. Returns every
    stored file those rows referenced; whether each is really unused is
    decided after the commit."""
    # First: it may refuse, and must do so before anything is deleted.
    blockers = await program_blockers(db, organization_id, application_ids)
    if blockers:
        raise _program_conflict(blockers, scope=scope)
    if application_ids:
        await db.execute(
            delete(ProgramEnrollment).where(
                ProgramEnrollment.organization_id == organization_id,
                ProgramEnrollment.application_id.in_(application_ids),
            )
        )
    files: list[StoredFile] = []

    for model in (ApplicationInterview, CampusAffiliationVerification):
        await db.execute(
            delete(model).where(
                model.organization_id == organization_id,
                model.application_id.in_(application_ids),
            )
        )
    # AI match results computed for these applications. Candidate-level ones
    # (no application) go with the candidate through CASCADE.
    await db.execute(
        delete(MatchResult).where(
            MatchResult.organization_id == organization_id,
            MatchResult.application_id.in_(application_ids),
        )
    )

    # Calendar events about these applications (or, for a whole candidate,
    # about the candidate): HR's scheduling entries whose title and
    # description typically name the person. Not audit, contractual or
    # financial records — the deletion of each is in the Activity log.
    event_filter: ColumnElement[bool] = CalendarEvent.application_id.in_(application_ids)
    if whole_candidate:
        event_filter = event_filter | (CalendarEvent.candidate_id == candidate.id)
    events: dict[uuid.UUID, str] = {
        row.id: row.title
        for row in await db.execute(
            select(CalendarEvent.id, CalendarEvent.title).where(
                CalendarEvent.organization_id == organization_id, event_filter
            )
        )
    }
    event_ids = list(events)
    if event_ids:
        await db.execute(
            delete(Notification).where(
                Notification.organization_id == organization_id,
                Notification.related_entity_type == "CALENDAR_EVENT",
                Notification.related_entity_id.in_(event_ids),
            )
        )
        await db.execute(
            delete(CalendarEvent).where(
                CalendarEvent.organization_id == organization_id,
                CalendarEvent.id.in_(event_ids),
            )
        )
    # "Interview assigned" notices name the candidate; they point at the
    # application through a generic reference, not a FK, so no cascade.
    await db.execute(
        delete(Notification).where(
            Notification.organization_id == organization_id,
            Notification.related_entity_type == "APPLICATION",
            Notification.related_entity_id.in_(application_ids),
        )
    )
    # Notes cascade with their application/candidate; remembered for the audit.
    note_filter: ColumnElement[bool] = Note.application_id.in_(application_ids)
    if whole_candidate:
        note_filter = note_filter | (Note.candidate_id == candidate.id)
    notes: dict[uuid.UUID, str] = {
        row.id: row.title or ""
        for row in await db.execute(
            select(Note.id, Note.title).where(Note.organization_id == organization_id, note_filter)
        )
    }

    # Resumes. An HR job match shares the stored file of the resume it was
    # matched from (resume_service.link_existing_resume) and was never
    # chunked itself: when a removed row has such a surviving sibling, the
    # embeddings move onto it rather than being cascaded away.
    resumes = list(
        await db.scalars(
            select(Resume).where(
                Resume.organization_id == organization_id,
                Resume.application_id.in_(application_ids),
            )
        )
    )
    removed_resume_ids = [r.id for r in resumes]
    for resume in resumes:
        files.append(StoredFile(resume.storage_provider, resume.storage_path, "resume"))
        if whole_candidate:
            continue
        survivor_id = await db.scalar(
            select(Resume.id)
            .where(
                Resume.organization_id == organization_id,
                Resume.candidate_id == candidate.id,
                Resume.storage_provider == resume.storage_provider,
                Resume.storage_path == resume.storage_path,
                Resume.id.not_in(removed_resume_ids),
            )
            .order_by(Resume.created_at)
            .limit(1)
        )
        if survivor_id is not None:
            await db.execute(
                update(ResumeChunk)
                .where(ResumeChunk.resume_id == resume.id)
                .values(resume_id=survivor_id)
            )
    if removed_resume_ids:
        # Derived from a removed resume: recomputed on demand from what remains.
        await db.execute(
            delete(CandidateResumeProfile).where(
                CandidateResumeProfile.organization_id == organization_id,
                CandidateResumeProfile.candidate_id == candidate.id,
                CandidateResumeProfile.source_resume_id.in_(removed_resume_ids),
            )
        )
        await db.execute(
            delete(Resume).where(
                Resume.organization_id == organization_id, Resume.id.in_(removed_resume_ids)
            )
        )

    # Apply-flow drafts: those the applications were submitted from and,
    # for a whole candidate, any other draft under their email (it holds
    # their name, mobile number and education details).
    draft_filter: ColumnElement[bool] = ApplicationDraft.submitted_application_id.in_(
        application_ids
    )
    if whole_candidate:
        draft_filter = draft_filter | (
            func.lower(ApplicationDraft.email) == candidate.email.lower()
        )
    draft_ids = list(
        await db.scalars(
            select(ApplicationDraft.id).where(
                ApplicationDraft.organization_id == organization_id, draft_filter
            )
        )
    )

    # Academic documents (one stored file per row) of the applications, of
    # the drafts and, for a whole candidate, of the candidate.
    document_filter: ColumnElement[bool] = AcademicDocument.application_id.in_(application_ids)
    if draft_ids:
        document_filter = document_filter | AcademicDocument.draft_id.in_(draft_ids)
    if whole_candidate:
        document_filter = document_filter | (AcademicDocument.candidate_id == candidate.id)
    documents = list(
        await db.scalars(
            select(AcademicDocument).where(
                AcademicDocument.organization_id == organization_id, document_filter
            )
        )
    )
    files.extend(
        StoredFile(d.storage_provider, d.storage_path, "academic_document") for d in documents
    )
    if documents:
        await db.execute(
            delete(AcademicDocument).where(
                AcademicDocument.organization_id == organization_id,
                AcademicDocument.id.in_([d.id for d in documents]),
            )
        )
    if draft_ids:
        # Checks run on an unsubmitted draft have no application to cascade from.
        await db.execute(
            delete(EducationVerificationRun).where(
                EducationVerificationRun.organization_id == organization_id,
                EducationVerificationRun.draft_id.in_(draft_ids),
                EducationVerificationRun.application_id.is_(None),
            )
        )
        await db.execute(
            delete(ApplicationDraft).where(
                ApplicationDraft.organization_id == organization_id,
                ApplicationDraft.id.in_(draft_ids),
            )
        )

    if application_ids:
        await db.execute(
            delete(Application).where(
                Application.organization_id == organization_id,
                Application.candidate_id == candidate.id,
                Application.id.in_(application_ids),
            )
        )
    return _Purged(files=files, removed_entities={"calendar_event": events, "note": notes})


# --- audit-log redaction ------------------------------------------------------------------

REDACTED_NAME = "[deleted candidate]"
REDACTED_EMAIL = "[deleted email]"
REDACTED_PHONE = "[deleted phone]"
#: Entries about removed calendar events / notes: their label is a
#: staff-typed title that may name the person in any form.
REDACTED_TITLE = "[removed with a deleted candidate]"


@dataclass(frozen=True)
class _Identity:
    full_name: str
    email: str
    phone: str | None

    def redact(self, text: str | None) -> str | None:
        if not text:
            return text
        text = re.sub(re.escape(self.email), REDACTED_EMAIL, text, flags=re.IGNORECASE)
        if self.phone:
            text = text.replace(self.phone, REDACTED_PHONE)
        name = self.full_name.strip()
        if len(name) >= 2:
            text = re.sub(
                rf"(?<!\w){re.escape(name)}(?!\w)", REDACTED_NAME, text, flags=re.IGNORECASE
            )
        # "Name (email)" labels.
        return text.replace(f"{REDACTED_NAME} ({REDACTED_EMAIL})", REDACTED_NAME)


#: Audit entity types whose entries are about a row that names the candidate
#: (by our own format, or in a staff-typed title), with the table of that row.
_ORPHANABLE: dict[
    str,
    type[Application] | type[CalendarEvent] | type[Note] | type[ScholarshipApplication],
] = {
    "application": Application,
    "scholarship_application": ScholarshipApplication,
    "calendar_event": CalendarEvent,
    "note": Note,
}
#: Of those, the ones whose label is a staff-typed title (replaced outright).
_TITLED = frozenset({"calendar_event", "note"})


async def _redact_audit_log(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    identity: _Identity,
    candidate_id: uuid.UUID,
    application_ids: list[uuid.UUID],
    removed_entities: dict[str, dict[uuid.UUID, str]],
) -> None:
    """Keeps every audit entry (action, actor, time, entity ids, reason) and
    removes the deleted candidate's name, email and mobile number from the
    text of the entries that can carry them:

    - entries about the candidate or any of their applications (by id);
    - entries about calendar events / notes removed with them (by id): the
      staff-typed title is replaced outright, also inside the description;
    - entries about an application, calendar event or note that no longer
      exists (removed earlier, e.g. with one of several applications) whose
      text names the candidate. A namesake's entries can only match if their
      row is gone too — nothing about an existing row is touched this way;
    - any entry containing the candidate's email or mobile (e.g. emails HR
      sent them).
    """
    texts = (Activity.entity_label, Activity.description, Activity.reason)
    conditions: list[ColumnElement[bool]] = [
        (Activity.entity_type == "candidate") & (Activity.entity_id == candidate_id),
        *(t.ilike(f"%{_escape_like(identity.email)}%", escape="\\") for t in texts),
    ]
    if identity.phone:
        conditions += [t.contains(identity.phone, autoescape=True) for t in texts]
    if application_ids:
        conditions.append(
            (Activity.entity_type == "application") & Activity.entity_id.in_(application_ids)
        )
    for entity_type, removed in removed_entities.items():
        if removed:
            conditions.append(
                (Activity.entity_type == entity_type) & Activity.entity_id.in_(list(removed))
            )
    name = identity.full_name.strip()
    if len(name) >= 2:
        names_them = or_(*(t.ilike(f"%{_escape_like(name)}%", escape="\\") for t in texts))
        for entity_type, model in _ORPHANABLE.items():
            conditions.append(
                (Activity.entity_type == entity_type)
                & Activity.entity_id.is_not(None)
                & Activity.entity_id.not_in(select(model.id))
                & names_them
            )

    activities = list(
        await db.scalars(
            select(Activity).where(Activity.organization_id == organization_id, or_(*conditions))
        )
    )
    # Titled entries whose row is gone (removed now or earlier).
    gone: set[tuple[str, uuid.UUID]] = set()
    for entity_type in _TITLED:
        ids = {a.entity_id for a in activities if a.entity_type == entity_type and a.entity_id}
        if ids:
            model = _ORPHANABLE[entity_type]
            existing = set(await db.scalars(select(model.id).where(model.id.in_(ids))))
            gone |= {(entity_type, i) for i in ids - existing}
    titles = [t for removed in removed_entities.values() for t in removed.values() if t.strip()]

    for activity in activities:
        if activity.entity_id is not None and (activity.entity_type, activity.entity_id) in gone:
            activity.entity_label = REDACTED_TITLE
            description = activity.description
            for title in titles:
                description = description.replace(title, REDACTED_TITLE) if description else None
            activity.description = identity.redact(description)
        else:
            activity.entity_label = identity.redact(activity.entity_label)
            activity.description = identity.redact(activity.description)
        activity.reason = identity.redact(activity.reason)
    await db.flush()


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


# --- stored files -------------------------------------------------------------------------


async def is_file_referenced(
    db: AsyncSession, organization_id: uuid.UUID, storage_provider: str, storage_path: str
) -> bool:
    """Whether any remaining row still points at this stored file."""
    checks = (
        select(Resume.id).where(
            Resume.organization_id == organization_id,
            Resume.storage_provider == storage_provider,
            Resume.storage_path == storage_path,
        ),
        select(AcademicDocument.id).where(
            AcademicDocument.organization_id == organization_id,
            AcademicDocument.storage_provider == storage_provider,
            AcademicDocument.storage_path == storage_path,
        ),
        select(Candidate.id).where(
            Candidate.organization_id == organization_id,
            Candidate.tenth_marks_card_storage_provider == storage_provider,
            Candidate.tenth_marks_card_storage_path == storage_path,
        ),
        select(ProgramEnrollment.id).where(
            ProgramEnrollment.organization_id == organization_id,
            ProgramEnrollment.agreement_document_storage_provider == storage_provider,
            ProgramEnrollment.agreement_document_storage_path == storage_path,
        ),
        select(ScholarshipApplication.id).where(
            ScholarshipApplication.organization_id == organization_id,
            ScholarshipApplication.resume_storage_provider == storage_provider,
            ScholarshipApplication.resume_storage_path == storage_path,
        ),
    )
    for query in checks:
        if await db.scalar(query.limit(1)) is not None:
            return True
    return False


async def commit_and_remove_files(
    db: AsyncSession,
    organization_id: uuid.UUID,
    candidate_id: uuid.UUID,
    files: list[StoredFile],
    identity_id: uuid.UUID | None = None,
) -> None:
    """Commits the deletion, then removes the stored files it orphaned —
    never one that another row still references. Also used by
    scholarship_application_deletion_service."""
    await db.commit()
    # RLS tenant context is transaction-scoped (SET LOCAL): re-apply it for
    # the reference checks and anything the request still reads.
    await set_tenant_context(db, organization_id)
    seen: set[tuple[str, str]] = set()
    for file in files:
        key = (file.storage_provider, file.storage_path)
        if key in seen:
            continue
        seen.add(key)
        try:
            # Checked after the commit, so a row committed in the meantime
            # that shares the file (e.g. a new HR job match) keeps it.
            if await is_file_referenced(db, organization_id, *key):
                continue
            await get_resume_storage_for_provider(file.storage_provider).delete(file.storage_path)
        except Exception as exc:
            # Everything a retry needs, nothing that identifies the person:
            # ids, the opaque storage location and the error class only (no
            # filename, name, email or exception text).
            logger.error(
                "Stored file of a deleted candidate/application could not be removed",
                extra={
                    "extra_fields": {
                        "event": "candidate_file_cleanup_failed",
                        "organization_id": str(organization_id),
                        "candidate_id": str(candidate_id),
                        "file_kind": file.kind,
                        "storage_provider": file.storage_provider,
                        "storage_path": file.storage_path,
                        "error_type": type(exc).__name__,
                    }
                },
            )
            await _record_cleanup_failure(
                db,
                organization_id=organization_id,
                candidate_id=candidate_id,
                identity_id=identity_id,
                file=file,
                error_type=type(exc).__name__,
            )


async def _record_cleanup_failure(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    candidate_id: uuid.UUID,
    identity_id: uuid.UUID | None,
    file: StoredFile,
    error_type: str,
) -> None:
    """Persists a failed file removal for a later, safe retry: one open
    FileCleanupTask per stored file (a repeated failure bumps `attempts`)
    and a FILE_CLEANUP_FAILED lifecycle event. Its own transaction — the
    deletion itself is already committed. Never raises: the deletion
    succeeded, and the structured log line above is the last resort."""
    try:
        await db.rollback()
        await set_tenant_context(db, organization_id)
        task = await db.scalar(
            select(FileCleanupTask).where(
                FileCleanupTask.organization_id == organization_id,
                FileCleanupTask.storage_provider == file.storage_provider,
                FileCleanupTask.storage_path == file.storage_path,
                FileCleanupTask.status == FileCleanupStatus.PENDING.value,
            )
        )
        if task is None:
            task = FileCleanupTask(
                organization_id=organization_id,
                storage_provider=file.storage_provider,
                storage_path=file.storage_path,
                file_kind=file.kind,
                identity_id=identity_id,
                candidate_ref=candidate_id,
                last_error_type=error_type[:100],
            )
            db.add(task)
        else:
            task.attempts += 1
            task.last_error_type = error_type[:100]
            task.last_attempt_at = func.now()
        await db.flush()
        await candidate_lifecycle_service.append_event(
            db,
            organization_id=organization_id,
            identity_id=identity_id,
            event_type=LifecycleEventType.FILE_CLEANUP_FAILED,
            actor_type=LifecycleActorType.SYSTEM,
            outcome=LifecycleOutcome.FAILURE,
            candidate_ref=candidate_id,
            details={
                "file_kind": file.kind,
                "storage_provider": file.storage_provider,
                "cleanup_task_id": str(task.id),
                "error_type": error_type[:100],
            },
        )
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("Could not record a failed file cleanup")
    finally:
        await set_tenant_context(db, organization_id)


async def retry_file_removal(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    storage_provider: str,
    storage_path: str,
    execute: bool,
) -> str:
    """Safe retry for a file a deletion could not remove: removes it only if
    no row references it. Returns the outcome: `kept_referenced`,
    `already_missing`, `would_remove` (dry run) or `removed`."""
    if await is_file_referenced(db, organization_id, storage_provider, storage_path):
        return "kept_referenced"
    storage = get_resume_storage_for_provider(storage_provider)
    if not await storage.exists(storage_path):
        return "already_missing"
    if not execute:
        return "would_remove"
    await storage.delete(storage_path)
    return "removed"


#: The background loop stops retrying a task after this many attempts; the
#: manual Retry action in the control center has no limit.
AUTO_RETRY_MAX_ATTEMPTS = 5


@dataclass(frozen=True)
class CleanupRetryResult:
    task: FileCleanupTask
    #: removed / already_missing / kept_referenced, or None while it failed again.
    outcome: str | None
    error_type: str | None


async def retry_cleanup_task(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    task_id: uuid.UUID,
    actor: User | None,
) -> CleanupRetryResult:
    """Retries one PENDING FileCleanupTask (`retry_file_removal`, executed)
    and records the attempt (FILE_CLEANUP_RETRIED). The task row is locked,
    so two concurrent retries cannot both act on it; a task that is already
    RESOLVED is returned unchanged. Caller commits."""
    task: FileCleanupTask | None = await db.scalar(
        select(FileCleanupTask)
        .where(FileCleanupTask.organization_id == organization_id, FileCleanupTask.id == task_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if task is None:
        raise NotFoundError("Cleanup task not found.")
    if task.status == FileCleanupStatus.RESOLVED.value:
        return CleanupRetryResult(task=task, outcome=task.outcome, error_type=None)

    outcome: str | None
    error_type: str | None = None
    try:
        outcome = await retry_file_removal(
            db,
            organization_id=organization_id,
            storage_provider=task.storage_provider,
            storage_path=task.storage_path,
            execute=True,
        )
    except Exception as exc:
        outcome = None
        error_type = type(exc).__name__[:100]

    task.attempts += 1
    task.last_attempt_at = func.now()
    if outcome is None:
        task.last_error_type = error_type
    else:
        task.status = FileCleanupStatus.RESOLVED.value
        task.outcome = outcome
        task.resolved_at = func.now()
    await db.flush()
    await db.refresh(task)
    await candidate_lifecycle_service.append_event(
        db,
        organization_id=organization_id,
        identity_id=task.identity_id,
        event_type=LifecycleEventType.FILE_CLEANUP_RETRIED,
        actor=actor,
        actor_type=None if actor else LifecycleActorType.SYSTEM,
        outcome=LifecycleOutcome.SUCCESS if outcome else LifecycleOutcome.FAILURE,
        candidate_ref=task.candidate_ref,
        details={
            "cleanup_task_id": str(task.id),
            "file_kind": task.file_kind,
            "result": outcome or "failed",
            "error_type": error_type,
            "attempt": task.attempts,
        },
    )
    return CleanupRetryResult(task=task, outcome=outcome, error_type=error_type)


async def auto_retry_pending_cleanups(db: AsyncSession, *, limit: int = 20) -> int:
    """Background loop: retries PENDING tasks below AUTO_RETRY_MAX_ATTEMPTS,
    across every organization. The caller holds the RLS bypass for the
    lookup; each retry then runs in its own transaction scoped to the task's
    own organization (the bypass is transaction-local and ends with the
    first commit). Returns how many were attempted."""
    tasks = list(
        await db.execute(
            select(FileCleanupTask.id, FileCleanupTask.organization_id)
            .where(
                FileCleanupTask.status == FileCleanupStatus.PENDING.value,
                FileCleanupTask.attempts < AUTO_RETRY_MAX_ATTEMPTS,
            )
            .order_by(FileCleanupTask.last_attempt_at)
            .limit(limit)
        )
    )
    await db.commit()
    for task_id, organization_id in tasks:
        try:
            await set_tenant_context(db, organization_id)
            await retry_cleanup_task(
                db, organization_id=organization_id, task_id=task_id, actor=None
            )
            await db.commit()
        except Exception:
            await db.rollback()
            logger.exception("Automatic file cleanup retry failed")
    return len(tasks)


# --- legacy soft-deleted rows: dry-run plan -----------------------------------------------


@dataclass(frozen=True)
class PlannedFile:
    storage_provider: str
    storage_path: str
    kind: str
    #: Also referenced by a row this item does not remove — kept at execution.
    shared: bool


@dataclass(frozen=True)
class LegacyCleanupItem:
    #: "soft_deleted_candidate": the candidate and all their applications go.
    #: "archived_application": only this archived application of an active
    #: candidate goes; the candidate stays.
    kind: str
    candidate_id: uuid.UUID
    application_ids: list[uuid.UUID]
    archived_application_ids: list[uuid.UUID]
    related_counts: dict[str, int]
    files: list[PlannedFile]
    blockers: list[ProgramBlocker]


async def plan_legacy_cleanup(
    db: AsyncSession, organization_id: uuid.UUID
) -> list[LegacyCleanupItem]:
    """Read-only. Everything the earlier soft-delete left behind in one
    organization: each soft-deleted candidate (with all their applications)
    and each archived application of an active candidate, with the related
    rows that would go, the stored files involved (and whether another row
    shares them) and any program records that block the deletion."""
    items: list[LegacyCleanupItem] = []
    soft_deleted = list(
        await db.scalars(
            select(Candidate)
            .where(Candidate.organization_id == organization_id, Candidate.deleted_at.is_not(None))
            .order_by(Candidate.deleted_at, Candidate.id)
        )
    )
    for candidate in soft_deleted:
        apps = list(
            await db.execute(
                select(Application.id, Application.deleted_at).where(
                    Application.organization_id == organization_id,
                    Application.candidate_id == candidate.id,
                )
            )
        )
        items.append(
            await _plan_item(
                db,
                organization_id,
                kind="soft_deleted_candidate",
                candidate=candidate,
                application_ids=[a.id for a in apps],
                archived_ids=[a.id for a in apps if a.deleted_at is not None],
            )
        )
    archived = list(
        await db.execute(
            select(Application.id, Candidate)
            .join(Candidate, Candidate.id == Application.candidate_id)
            .where(
                Application.organization_id == organization_id,
                Application.deleted_at.is_not(None),
                Candidate.deleted_at.is_(None),
            )
            .order_by(Application.deleted_at, Application.id)
        )
    )
    for application_id, candidate in archived:
        items.append(
            await _plan_item(
                db,
                organization_id,
                kind="archived_application",
                candidate=candidate,
                application_ids=[application_id],
                archived_ids=[application_id],
            )
        )
    return items


async def _count(db: AsyncSession, model: type, *where: ColumnElement[bool]) -> int:
    return int(await db.scalar(select(func.count()).select_from(model).where(*where)) or 0)


async def _plan_item(
    db: AsyncSession,
    organization_id: uuid.UUID,
    *,
    kind: str,
    candidate: Candidate,
    application_ids: list[uuid.UUID],
    archived_ids: list[uuid.UUID],
) -> LegacyCleanupItem:
    whole = kind == "soft_deleted_candidate"
    org = organization_id
    resumes = list(
        await db.scalars(
            select(Resume).where(
                Resume.organization_id == org, Resume.application_id.in_(application_ids)
            )
        )
    )
    doc_filter: ColumnElement[bool] = AcademicDocument.application_id.in_(application_ids)
    if whole:
        doc_filter = doc_filter | (AcademicDocument.candidate_id == candidate.id)
    documents = list(
        await db.scalars(
            select(AcademicDocument).where(AcademicDocument.organization_id == org, doc_filter)
        )
    )
    resume_ids = [r.id for r in resumes]
    document_ids = [d.id for d in documents]

    async def shared(provider: str, path: str) -> bool:
        """Referenced by any row this item would not remove."""
        outside = (
            select(Resume.id).where(
                Resume.organization_id == org,
                Resume.storage_provider == provider,
                Resume.storage_path == path,
                Resume.id.not_in(resume_ids or [uuid.uuid4()]),
            ),
            select(AcademicDocument.id).where(
                AcademicDocument.organization_id == org,
                AcademicDocument.storage_provider == provider,
                AcademicDocument.storage_path == path,
                AcademicDocument.id.not_in(document_ids or [uuid.uuid4()]),
            ),
            select(Candidate.id).where(
                Candidate.organization_id == org,
                Candidate.tenth_marks_card_storage_provider == provider,
                Candidate.tenth_marks_card_storage_path == path,
                *([Candidate.id != candidate.id] if whole else []),
            ),
            select(ProgramEnrollment.id).where(
                ProgramEnrollment.organization_id == org,
                ProgramEnrollment.agreement_document_storage_provider == provider,
                ProgramEnrollment.agreement_document_storage_path == path,
            ),
        )
        for query in outside:
            if await db.scalar(query.limit(1)) is not None:
                return True
        return False

    raw = [(r.storage_provider, r.storage_path, "resume") for r in resumes] + [
        (d.storage_provider, d.storage_path, "academic_document") for d in documents
    ]
    if (
        whole
        and candidate.tenth_marks_card_storage_path
        and candidate.tenth_marks_card_storage_provider
    ):
        raw.append(
            (
                candidate.tenth_marks_card_storage_provider,
                candidate.tenth_marks_card_storage_path,
                "tenth_marks_card",
            )
        )
    files = []
    for provider, path, file_kind in dict.fromkeys(raw):
        files.append(PlannedFile(provider, path, file_kind, await shared(provider, path)))

    by_app = application_ids or [uuid.uuid4()]
    events: ColumnElement[bool] = CalendarEvent.application_id.in_(by_app)
    if whole:
        events = events | (CalendarEvent.candidate_id == candidate.id)
    notes: ColumnElement[bool] = Note.application_id.in_(by_app)
    if whole:
        notes = notes | (Note.candidate_id == candidate.id)
    counts = {
        "applications": len(application_ids),
        "assessment_invitations": await _count(
            db, AssessmentInvitation, AssessmentInvitation.application_id.in_(by_app)
        ),
        "interviews": await _count(
            db, ApplicationInterview, ApplicationInterview.application_id.in_(by_app)
        ),
        "notes": await _count(db, Note, notes),
        "calendar_events": await _count(
            db, CalendarEvent, CalendarEvent.organization_id == org, events
        ),
        "resumes": len(resumes),
        "academic_documents": len(documents),
    }
    return LegacyCleanupItem(
        kind=kind,
        candidate_id=candidate.id,
        application_ids=application_ids,
        archived_application_ids=archived_ids,
        related_counts=counts,
        files=files,
        blockers=await program_blockers(db, org, application_ids),
    )
