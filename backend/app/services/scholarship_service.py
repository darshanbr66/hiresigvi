"""Scholarships — HR side (docs/scholarships.md).

Creating, editing and publishing scholarships, and reviewing applications.
Every query is scoped to the caller's organization (on top of RLS); an id
from another organization is a 404, indistinguishable from one that never
existed.

Nothing here invents a business value: amounts, eligibility, dates and
terms are only ever what HR entered.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError, NotFoundError, UnprocessableError
from app.models.scholarship import (
    AwardFrequency,
    Scholarship,
    ScholarshipApplication,
    ScholarshipApplicationStatus,
    ScholarshipPublicationStatus,
)
from app.models.user import User
from app.schemas.scholarship import ScholarshipCreateRequest, ScholarshipUpdateRequest
from app.services import activity_service
from app.workflows import scholarship_workflow

_NOT_FOUND = "Scholarship not found."
_APPLICATION_NOT_FOUND = "Scholarship application not found."

#: What an applicant sees and accepts. Changing any of these once anyone
#: could have seen or accepted them moves the scholarship to the next terms
#: version, so every acceptance names the exact offer accepted.
DISCLOSED_FIELDS = (
    "eligible_education_levels",
    "eligible_study_years",
    "max_amount",
    "currency",
    "award_frequency",
    "terms",
)

#: "Up to ₹1,50,000 per year" — the period the maximum amount applies to.
AWARD_PERIOD_LABELS: dict[AwardFrequency, str] = {
    AwardFrequency.ONE_TIME: "one-time",
    AwardFrequency.MONTHLY: "per month",
    AwardFrequency.QUARTERLY: "per quarter",
    AwardFrequency.PER_SEMESTER: "per semester",
    AwardFrequency.ANNUALLY: "per year",
}


def _now() -> datetime:
    return datetime.now(UTC)


def _blank(value: str | None) -> bool:
    return value is None or not value.strip()


# --- rules ---


def publication_problems(scholarship: Scholarship) -> list[str]:
    """What the scholarship still needs before candidates can see it —
    exactly the HR form's required fields. Empty = publishable."""
    problems: list[str] = []
    if _blank(scholarship.title) or _blank(scholarship.description):
        problems.append("Add the scholarship name and description.")
    if not scholarship.eligible_education_levels:
        problems.append("Choose at least one eligible education level.")
    if scholarship.max_amount is None or _blank(scholarship.currency):
        problems.append("Enter the maximum scholarship amount and its currency.")
    if scholarship.award_frequency is None:
        problems.append("Choose the award frequency.")
    # Both dates are optional: no opening date opens applications as soon as
    # the scholarship is published, no closing date keeps them open until HR
    # closes it. The order is checked only when both are set.
    if (
        scholarship.opens_at is not None
        and scholarship.closes_at is not None
        and scholarship.closes_at <= scholarship.opens_at
    ):
        problems.append("Applications must close after they open.")
    if _blank(scholarship.terms):
        problems.append("Add the commitments and candidate terms applicants must accept.")
    return problems


def accepting_applications(
    scholarship: Scholarship, now: datetime | None = None
) -> tuple[bool, str | None]:
    """Whether a candidate can apply right now, and if not, why (shown to
    the candidate)."""
    now = now or _now()
    if scholarship.status != ScholarshipPublicationStatus.PUBLISHED:
        return False, "Applications for this scholarship are closed."
    if scholarship.opens_at is not None and now < scholarship.opens_at:
        return False, "Applications for this scholarship haven't opened yet."
    if scholarship.closes_at is not None and now >= scholarship.closes_at:
        return False, "The application deadline for this scholarship has passed."
    return True, None


AVAILABILITY_OPEN = "OPEN"
AVAILABILITY_OPENING_SOON = "OPENING_SOON"
AVAILABILITY_CLOSED = "CLOSED"


def availability(scholarship: Scholarship, now: datetime | None = None) -> str:
    """What the public page shows for a listed scholarship: OPEN (accepting
    now), OPENING_SOON (published, before its opening date) or CLOSED (closed
    by HR, or past its closing date). Computed on the server so the page
    never depends on the visitor's clock."""
    now = now or _now()
    if scholarship.status == ScholarshipPublicationStatus.PUBLISHED:
        if scholarship.opens_at is not None and now < scholarship.opens_at:
            return AVAILABILITY_OPENING_SOON
        if scholarship.closes_at is None or now < scholarship.closes_at:
            return AVAILABILITY_OPEN
    return AVAILABILITY_CLOSED


# --- scholarships ---


async def get_scholarship(
    db: AsyncSession, organization_id: uuid.UUID, scholarship_id: uuid.UUID
) -> Scholarship:
    scholarship = await db.scalar(
        select(Scholarship).where(
            Scholarship.organization_id == organization_id, Scholarship.id == scholarship_id
        )
    )
    if scholarship is None:
        raise NotFoundError(_NOT_FOUND)
    return scholarship


async def list_scholarships(
    db: AsyncSession,
    organization_id: uuid.UUID,
    *,
    status: ScholarshipPublicationStatus | None = None,
) -> list[Scholarship]:
    query = (
        select(Scholarship)
        .where(Scholarship.organization_id == organization_id)
        .order_by(Scholarship.created_at.desc())
    )
    if status is not None:
        query = query.where(Scholarship.status == status)
    return list((await db.scalars(query)).all())


async def application_counts(
    db: AsyncSession,
    organization_id: uuid.UUID,
    scholarship_ids: list[uuid.UUID] | None = None,
    *,
    include_deleted: bool = False,
) -> dict[uuid.UUID, int]:
    query = (
        select(ScholarshipApplication.scholarship_id, func.count())
        .where(ScholarshipApplication.organization_id == organization_id)
        .group_by(ScholarshipApplication.scholarship_id)
    )
    if scholarship_ids is not None:
        query = query.where(ScholarshipApplication.scholarship_id.in_(scholarship_ids))
    if not include_deleted:
        query = query.where(ScholarshipApplication.deleted_at.is_(None))
    return {row[0]: row[1] for row in (await db.execute(query)).all()}


async def has_applications(db: AsyncSession, scholarship: Scholarship) -> bool:
    found = await db.scalar(
        select(ScholarshipApplication.id)
        .where(
            ScholarshipApplication.organization_id == scholarship.organization_id,
            ScholarshipApplication.scholarship_id == scholarship.id,
        )
        .limit(1)
    )
    return found is not None


def _apply_values(scholarship: Scholarship, values: dict[str, Any]) -> None:
    for field, value in values.items():
        if field == "eligible_education_levels":
            value = [str(level) for level in (value or [])]
        elif field == "eligible_study_years":
            value = list(value or [])
        setattr(scholarship, field, value)


def _require_publishable(scholarship: Scholarship) -> None:
    problems = publication_problems(scholarship)
    if problems:
        raise UnprocessableError(
            "This scholarship can't be published yet: " + " ".join(problems),
            code="scholarship_incomplete",
            data={"problems": problems},
        )


def _require_valid_window(scholarship: Scholarship) -> None:
    if (
        scholarship.opens_at is not None
        and scholarship.closes_at is not None
        and scholarship.closes_at <= scholarship.opens_at
    ):
        raise UnprocessableError(
            "Applications must close after they open.", code="scholarship_invalid_window"
        )


async def create_scholarship(
    db: AsyncSession, *, actor: User, payload: ScholarshipCreateRequest
) -> Scholarship:
    """A new DRAFT, terms version 1. Nothing is copied from anywhere — every
    value is what HR entered. Dates left out stay empty: no opening date means
    applications open on publishing, no closing date means they stay open."""
    assert actor.organization_id is not None
    scholarship = Scholarship(
        organization_id=actor.organization_id,
        created_by_user_id=actor.id,
        status=ScholarshipPublicationStatus.DRAFT,
        terms_version=1,
        eligible_education_levels=[],
        eligible_study_years=[],
    )
    values = payload.model_dump(exclude_unset=True)
    _apply_values(scholarship, values)
    _require_valid_window(scholarship)
    db.add(scholarship)
    await db.flush()
    await activity_service.record_activity(
        db,
        organization_id=scholarship.organization_id,
        actor=actor,
        action="SCHOLARSHIP_CREATED",
        entity_type="scholarship",
        entity_id=scholarship.id,
        entity_label=scholarship.title,
        description=f'Scholarship "{scholarship.title}" was created as a draft.',
    )
    return scholarship


async def update_scholarship(
    db: AsyncSession, *, actor: User, scholarship: Scholarship, payload: ScholarshipUpdateRequest
) -> Scholarship:
    """Partial update. A published scholarship must stay publishable. Once
    the scholarship has been published (or anyone has applied), a change to
    what applicants accept gets the next terms version — so an application
    made against the old wording is refused and every acceptance names the
    exact terms."""
    if scholarship.status == ScholarshipPublicationStatus.ARCHIVED:
        raise UnprocessableError(
            "An archived scholarship can't be edited.", code="scholarship_archived"
        )
    values = payload.model_dump(exclude_unset=True)
    if not values:
        return scholarship

    before = {field: getattr(scholarship, field) for field in DISCLOSED_FIELDS}
    _apply_values(scholarship, values)
    if scholarship.status == ScholarshipPublicationStatus.PUBLISHED:
        _require_publishable(scholarship)
    else:
        _require_valid_window(scholarship)

    changed = [field for field in DISCLOSED_FIELDS if getattr(scholarship, field) != before[field]]
    version_note = ""
    if changed and (
        scholarship.status != ScholarshipPublicationStatus.DRAFT
        or await has_applications(db, scholarship)
    ):
        scholarship.terms_version += 1
        version_note = f" Terms are now version {scholarship.terms_version}."
    await db.flush()
    await activity_service.record_activity(
        db,
        organization_id=scholarship.organization_id,
        actor=actor,
        action="SCHOLARSHIP_UPDATED",
        entity_type="scholarship",
        entity_id=scholarship.id,
        entity_label=scholarship.title,
        description=(
            f'Scholarship "{scholarship.title}" was edited '
            f"({', '.join(sorted(values))}).{version_note}"
        ),
    )
    return scholarship


async def change_status(
    db: AsyncSession, *, actor: User, scholarship: Scholarship, status: ScholarshipPublicationStatus
) -> Scholarship:
    if status == scholarship.status:
        return scholarship
    scholarship_workflow.require_scholarship_transition(scholarship.status, status)
    if status == ScholarshipPublicationStatus.PUBLISHED:
        _require_publishable(scholarship)
        if scholarship.published_at is None:
            scholarship.published_at = _now()
    previous = scholarship.status
    scholarship.status = status
    await db.flush()
    await activity_service.record_activity(
        db,
        organization_id=scholarship.organization_id,
        actor=actor,
        action=f"SCHOLARSHIP_{status.value}",
        entity_type="scholarship",
        entity_id=scholarship.id,
        entity_label=scholarship.title,
        description=(
            f'Scholarship "{scholarship.title}" moved from {previous.value.lower()} '
            f"to {status.value.lower()}."
        ),
    )
    return scholarship


async def _deletion_state(db: AsyncSession, scholarship: Scholarship) -> tuple[list[str], int]:
    """Why this scholarship can't be permanently deleted (empty = it can),
    and how many applications it has. A published scholarship is open to
    candidates right now; an application (with its resume and the exact
    terms accepted) is a record the organization must keep."""
    reasons: list[str] = []
    if scholarship.status == ScholarshipPublicationStatus.PUBLISHED:
        reasons.append("it is published, so candidates can open it and apply right now")
    # Deleted applications count too: they are still stored records.
    count = (
        await application_counts(
            db, scholarship.organization_id, [scholarship.id], include_deleted=True
        )
    ).get(scholarship.id, 0)
    if count:
        noun = "application has" if count == 1 else "applications have"
        reasons.append(
            f"{count} {noun} been submitted to it, and applicants' details, resumes and "
            "accepted terms must be kept"
        )
    return reasons, count


def _delete_advice(status: ScholarshipPublicationStatus, application_count: int) -> str:
    if not application_count:
        return "Close it first, then delete it."
    if status == ScholarshipPublicationStatus.ARCHIVED:
        return "It is already archived, which keeps its applications."
    if status == ScholarshipPublicationStatus.PUBLISHED:
        return "Close it and then archive it instead: archiving keeps every application."
    return "Archive it instead: archiving keeps every application."


async def delete_scholarship(db: AsyncSession, *, actor: User, scholarship: Scholarship) -> None:
    """Permanently deletes a scholarship nobody has applied to and that is
    not open to candidates; otherwise raises `ConflictError` saying why and
    what to do instead. The row is locked first, so an application racing
    the deletion either lands before it (and blocks it) or fails after it;
    the `RESTRICT` foreign key from applications is the backstop. The
    Activity log keeps the scholarship's history and records the deletion."""
    await db.execute(
        select(Scholarship.id)
        .where(
            Scholarship.organization_id == scholarship.organization_id,
            Scholarship.id == scholarship.id,
        )
        .with_for_update()
    )
    reasons, application_count = await _deletion_state(db, scholarship)
    if reasons:
        raise ConflictError(
            f"This scholarship can't be deleted: {'; '.join(reasons)}. "
            f"{_delete_advice(scholarship.status, application_count)}",
            code="scholarship_delete_blocked",
            data={
                "reasons": reasons,
                "application_count": application_count,
            },
        )

    organization_id, scholarship_id, title = (
        scholarship.organization_id,
        scholarship.id,
        scholarship.title,
    )
    await db.delete(scholarship)
    await db.flush()
    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="SCHOLARSHIP_DELETED",
        entity_type="scholarship",
        entity_id=scholarship_id,
        entity_label=title,
        description=f'Scholarship "{title}" was permanently deleted.',
    )


# --- applications (HR review) ---


async def list_applications(
    db: AsyncSession,
    scholarship: Scholarship,
    *,
    status: ScholarshipApplicationStatus | None = None,
    deleted: bool = False,
) -> list[ScholarshipApplication]:
    """The applicant list; `deleted=True` lists only the deleted ones instead
    (the route allows that to Org Admins only)."""
    query = (
        select(ScholarshipApplication)
        .where(
            ScholarshipApplication.organization_id == scholarship.organization_id,
            ScholarshipApplication.scholarship_id == scholarship.id,
            ScholarshipApplication.deleted_at.is_not(None)
            if deleted
            else ScholarshipApplication.deleted_at.is_(None),
        )
        .order_by(ScholarshipApplication.submitted_at.desc())
    )
    if status is not None:
        query = query.where(ScholarshipApplication.status == status)
    return list((await db.scalars(query)).all())


async def get_application(
    db: AsyncSession,
    scholarship: Scholarship,
    application_id: uuid.UUID,
    *,
    include_deleted: bool = False,
    for_update: bool = False,
) -> ScholarshipApplication:
    """A deleted application is a 404 unless `include_deleted`. `for_update`
    locks the row and re-reads it, so a deletion and a review decision racing
    each other are decided one after the other, on current data."""
    query = select(ScholarshipApplication).where(
        ScholarshipApplication.organization_id == scholarship.organization_id,
        ScholarshipApplication.scholarship_id == scholarship.id,
        ScholarshipApplication.id == application_id,
    )
    if for_update:
        query = query.with_for_update().execution_options(populate_existing=True)
    application: ScholarshipApplication | None = await db.scalar(query)
    if application is None or (application.deleted_at is not None and not include_deleted):
        raise NotFoundError(_APPLICATION_NOT_FOUND)
    return application


async def find_application(
    db: AsyncSession,
    organization_id: uuid.UUID,
    application_id: uuid.UUID,
    *,
    include_deleted: bool = False,
) -> ScholarshipApplication:
    """An application of this organization by its id alone (an in-app
    notification knows only the application). Another organization's is a
    404."""
    application = await db.scalar(
        select(ScholarshipApplication).where(
            ScholarshipApplication.organization_id == organization_id,
            ScholarshipApplication.id == application_id,
        )
    )
    if application is None or (application.deleted_at is not None and not include_deleted):
        raise NotFoundError(_APPLICATION_NOT_FOUND)
    return application


async def change_application_status(
    db: AsyncSession,
    *,
    actor: User,
    scholarship: Scholarship,
    application: ScholarshipApplication,
    status: ScholarshipApplicationStatus,
    note: str | None,
) -> ScholarshipApplication:
    """An explicit HR review decision. Nothing is emailed to the applicant
    (HR contacts candidates directly); the applicant sees the outcome on
    their status page."""
    scholarship_workflow.require_application_transition(application.status, status)
    previous = application.status
    application.status = status
    application.status_changed_at = _now()
    application.status_changed_by_user_id = actor.id
    application.review_note = note.strip() if note and note.strip() else None
    await db.flush()
    await activity_service.record_activity(
        db,
        organization_id=application.organization_id,
        actor=actor,
        action="SCHOLARSHIP_APPLICATION_STATUS_CHANGED",
        entity_type="scholarship_application",
        entity_id=application.id,
        entity_label=f"{application.full_name} — {scholarship.title}",
        description=(
            f'{application.full_name}\'s application to "{scholarship.title}" moved from '
            f"{previous.value.replace('_', ' ').lower()} to "
            f"{status.value.replace('_', ' ').lower()}."
        ),
        reason=application.review_note,
    )
    return application


async def user_name(db: AsyncSession, user_id: uuid.UUID | None) -> str | None:
    if user_id is None:
        return None
    user = await db.get(User, user_id)
    return user.full_name if user is not None else None
