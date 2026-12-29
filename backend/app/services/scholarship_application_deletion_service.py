"""Deleting a scholarship application (docs/scholarships.md § 3a).

Two separate operations, each on exactly one application:

- `delete_application` (HR, `scholarship.manage`): the application leaves
  the applicant lists and counts. The row, its resume and its history stay,
  so it still counts as the applicant's one application to the scholarship.
- `purge_application` (Org Admin, `scholarship.application_purge`): the
  application row, the in-app notifications about it and its own resume file
  are removed for good, whether or not HR had deleted it before.

Neither touches the candidate's profile, their job applications, program
enrollments (with their awards, disbursements and fee records) or their
other scholarship applications: nothing here refers to those tables, and no
table refers to a scholarship application. The resume file goes only when no
remaining row of any kind points at it, and only after the commit
(`candidate_deletion_service.commit_and_remove_files`).

A SELECTED application is the organization's record of an award, so it is
never permanently deleted.
"""

from datetime import UTC, datetime

from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError
from app.models.notification import Notification
from app.models.scholarship import (
    Scholarship,
    ScholarshipApplication,
    ScholarshipApplicationStatus,
)
from app.models.user import User
from app.services import activity_service, candidate_deletion_service

ENTITY_TYPE = "scholarship_application"


def _blocked(reason: str) -> ConflictError:
    return ConflictError(
        f"This application can't be permanently deleted: {reason} Nothing was deleted.",
        code="scholarship_application_delete_blocked",
    )


def _label(application: ScholarshipApplication, scholarship: Scholarship) -> str:
    return f"{application.full_name} — {scholarship.title}"


async def delete_application(
    db: AsyncSession, *, actor: User, scholarship: Scholarship, application: ScholarshipApplication
) -> None:
    """Takes the application (locked by the caller, not deleted yet) out of
    the applicant lists. The caller's request transaction commits."""
    application.deleted_at = datetime.now(UTC)
    application.deleted_by_user_id = actor.id
    await db.flush()
    await activity_service.record_activity(
        db,
        organization_id=application.organization_id,
        actor=actor,
        action="SCHOLARSHIP_APPLICATION_DELETED",
        entity_type=ENTITY_TYPE,
        entity_id=application.id,
        entity_label=_label(application, scholarship),
        description=(
            f'{application.full_name}\'s application to "{scholarship.title}" was deleted '
            "from the applicant list. An Org Admin can still see it."
        ),
    )


async def purge_application(
    db: AsyncSession, *, actor: User, scholarship: Scholarship, application: ScholarshipApplication
) -> None:
    """Permanently deletes the application (locked by the caller) or raises
    `ConflictError` saying why it must be kept. Commits: the stored file may
    only go once the deletion is certain."""
    if application.status == ScholarshipApplicationStatus.SELECTED:
        raise _blocked(
            "the applicant was selected for this scholarship, and award records must be kept. "
            "If the selection was recorded by mistake, move the application back to "
            "Under review first."
        )

    organization_id = application.organization_id
    application_id, candidate_id = application.id, application.candidate_id
    name, label = application.full_name, _label(application, scholarship)
    resume = candidate_deletion_service.StoredFile(
        application.resume_storage_provider, application.resume_storage_path, "scholarship_resume"
    )
    try:
        async with db.begin_nested():
            await db.execute(
                delete(ScholarshipApplication).where(
                    ScholarshipApplication.organization_id == organization_id,
                    ScholarshipApplication.id == application_id,
                )
            )
    except IntegrityError as exc:
        # A record type added later refers to it: the savepoint rolled back.
        raise _blocked("other records still refer to it and must be kept.") from exc
    await db.execute(
        delete(Notification).where(
            Notification.organization_id == organization_id,
            Notification.related_entity_type == ENTITY_TYPE,
            Notification.related_entity_id == application_id,
        )
    )
    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="SCHOLARSHIP_APPLICATION_PERMANENTLY_DELETED",
        entity_type=ENTITY_TYPE,
        entity_id=application_id,
        entity_label=label,
        description=(
            f'{name}\'s application to "{scholarship.title}" was permanently deleted. '
            "The candidate's profile and other applications were kept."
        ),
    )
    await candidate_deletion_service.commit_and_remove_files(
        db, organization_id, candidate_id, [resume]
    )
