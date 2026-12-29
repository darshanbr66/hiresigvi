import re
import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import (
    ColumnElement,
    SQLColumnExpression,
    exists,
    func,
    literal,
    or_,
    select,
    union_all,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError
from app.models.activity import Activity
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.candidate_resume_profile import CandidateResumeProfile
from app.models.job import Job
from app.models.scholarship import ScholarshipApplication
from app.models.screening import ScreeningRun
from app.models.user import User
from app.schemas.candidate import (
    CandidateCreateRequest,
    CandidateProfileFields,
    CandidateUpdateRequest,
)
from app.schemas.candidate_history import (
    CandidateApplicationHistory,
    CandidateHistoryResponse,
    CandidateTimelineEntry,
)
from app.schemas.screening import ScreeningRunResponse
from app.services import activity_service, screening_service


def _identity_conflict(exc: IntegrityError) -> ConflictError:
    """Maps a unique/check violation on `candidates` to a clear 409 — which
    identity key collided is safe to say to staff (they can see every
    candidate in their organization anyway)."""
    detail = str(exc.orig)
    if "uq_candidates_org_phone" in detail:
        return ConflictError(
            "A candidate with this mobile number already exists in this organization."
        )
    if "ck_candidates_verified_identity_complete" in detail:
        return ConflictError(
            "This candidate verified their email through the careers site: mobile number, "
            "date of birth, place of birth and languages cannot be removed."
        )
    return ConflictError("A candidate with this email already exists in this organization.")


async def create_candidate(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    payload: CandidateCreateRequest,
    actor: User | None = None,
) -> Candidate:
    # Look before inserting. A unique-violation on flush leaves the session
    # unable to run any further query, so the collision has to be found
    # *before* it happens for the response to name the existing profile —
    # which is what lets staff add the resume/role there instead of hunting
    # for it (and is why a duplicate is never created).
    by_email, by_phone = await find_identity_matches(
        db, organization_id=organization_id, email=payload.email, phone=payload.phone
    )
    existing = by_email or by_phone
    if existing is not None:
        conflict = (
            ConflictError(
                "A candidate with this mobile number already exists in this organization."
            )
            if by_email is None
            else ConflictError(
                "A candidate with this email already exists in this organization."
            )
        )
        # A soft-deleted profile still owns the email/mobile, but pointing
        # staff at a deleted record would be a dead end.
        if existing.deleted_at is None:
            conflict.data = {"existing_candidate_id": str(existing.id)}
        raise conflict

    profile = payload.model_dump(include=set(CandidateProfileFields.model_fields))
    profile["languages"] = profile.get("languages") or []
    candidate = Candidate(
        organization_id=organization_id,
        email=payload.email,
        full_name=payload.full_name,
        phone=payload.phone,
        source=payload.source,
        **profile,
    )
    db.add(candidate)
    try:
        await db.flush()
    except IntegrityError as exc:
        # Only reachable by losing a race with a concurrent create: the
        # pre-check above catches every ordinary collision. A failed flush
        # deactivates the whole session transaction (a SAVEPOINT does not
        # contain it), so nothing may be queried here — the request ends on
        # this 409 and `get_db` rolls back.
        raise _identity_conflict(exc) from exc

    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="CANDIDATE_CREATED",
        entity_type="candidate",
        entity_id=candidate.id,
        entity_label=f"{candidate.full_name} ({candidate.email})",
        description=f"Candidate {candidate.full_name} was added.",
    )
    return candidate


async def get_candidate_by_email(
    db: AsyncSession, *, organization_id: uuid.UUID, email: str
) -> Candidate | None:
    result = await db.execute(
        select(Candidate).where(
            Candidate.organization_id == organization_id,
            Candidate.email == email,
            Candidate.deleted_at.is_(None),
        )
    )
    return result.scalar_one_or_none()


async def find_identity_matches(
    db: AsyncSession, *, organization_id: uuid.UUID, email: str | None, phone: str | None
) -> tuple[Candidate | None, Candidate | None]:
    """The candidates (soft-deleted included; a live profile preferred) owning this email
    (case-insensitively) and this normalized mobile number — separately, so
    the self-service flow can tell "the same person returning" (email match,
    mobile theirs or new) from "someone else's mobile number". Either may be
    None (not looked up)."""
    by_email = None
    if email:
        by_email = await db.scalar(
            select(Candidate)
            .where(
                Candidate.organization_id == organization_id,
                func.lower(Candidate.email) == email.lower(),
            )
            # A live profile wins over an archived one with the same email
            # (legacy recovery: the returning person's new profile).
            .order_by(Candidate.deleted_at.is_not(None), Candidate.created_at.desc())
            .limit(1)
        )
    by_phone = None
    if phone:
        by_phone = await db.scalar(
            select(Candidate)
            .where(Candidate.organization_id == organization_id, Candidate.phone == phone)
            .order_by(Candidate.deleted_at.is_not(None), Candidate.created_at.desc())
            .limit(1)
        )
    return by_email, by_phone


async def list_candidates(db: AsyncSession, organization_id: uuid.UUID) -> list[Candidate]:
    result = await db.execute(
        select(Candidate)
        .where(Candidate.organization_id == organization_id, Candidate.deleted_at.is_(None))
        .order_by(Candidate.created_at.desc())
    )
    return list(result.scalars().all())


# A search box is typed by a person: cap how many words are honored so a
# pasted paragraph can't build an enormous query (as the Applications list).
_MAX_SEARCH_TERMS = 5


def _escape_like(term: str) -> str:
    """`%`, `_` and the escape character are literal characters in what a
    person types, not wildcards."""
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _contains(column: SQLColumnExpression[Any], term: str) -> ColumnElement[bool]:
    return column.ilike(f"%{_escape_like(term)}%", escape="\\")


def _search_word_clause(word: str) -> ColumnElement[bool]:
    """One search word matches a candidate when it is part of their name,
    email, phone, current title, company, location, or one of their
    resume-extracted skills."""
    skill = func.jsonb_array_elements_text(CandidateResumeProfile.skills).table_valued("value")
    clauses = [
        _contains(Candidate.full_name, word),
        _contains(Candidate.email, word),
        _contains(Candidate.phone, word),
        _contains(Candidate.current_title, word),
        _contains(Candidate.current_company, word),
        _contains(Candidate.location, word),
        # Correlated to the row's own (outer-joined) resume profile.
        exists(select(literal(1)).select_from(skill).where(_contains(skill.c.value, word))),
    ]
    # Phones are stored as typed ("+91 98765-43210") but searched by digits,
    # so spacing and punctuation on either side don't matter.
    digits = re.sub(r"\D", "", word)
    if len(digits) >= 3:
        clauses.append(func.regexp_replace(Candidate.phone, "[^0-9]", "", "g").like(f"%{digits}%"))
    return or_(*clauses)


def _list_conditions(organization_id: uuid.UUID, search: str | None) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = [
        Candidate.organization_id == organization_id,
        Candidate.deleted_at.is_(None),
    ]
    words = (search or "").split()[:_MAX_SEARCH_TERMS]
    conditions.extend(_search_word_clause(word) for word in words)
    return conditions


def _with_profile(query: Any) -> Any:
    return query.outerjoin(
        CandidateResumeProfile,
        (CandidateResumeProfile.candidate_id == Candidate.id)
        & (CandidateResumeProfile.organization_id == Candidate.organization_id),
    )


async def list_candidates_with_skills(
    db: AsyncSession,
    organization_id: uuid.UUID,
    *,
    search: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> list[tuple[Candidate, list[str]]]:
    """`list_candidates`, each with the skills deterministically extracted
    from their current resume (`candidate_resume_profiles.skills`, the same
    taxonomy labels matching uses) — empty when no resume has been
    profiled. The skills are resume-derived, never typed in by anyone.

    Searching and paging happen in the database (paging after the search),
    so a page loads only its own rows and skills. Every search word must
    match (`_search_word_clause`). With `limit` unset every match is
    returned, which the candidate pickers elsewhere rely on."""
    query = (
        _with_profile(select(Candidate, CandidateResumeProfile.skills))
        .where(*_list_conditions(organization_id, search))
        # `id` makes the order total, so pages never repeat or skip rows
        # when candidates share a creation time.
        .order_by(Candidate.created_at.desc(), Candidate.id.asc())
    )
    if limit is not None:
        query = query.limit(limit).offset(offset)
    result = await db.execute(query)
    return [
        (candidate, [skill for skill in (skills or []) if isinstance(skill, str)])
        for candidate, skills in result.all()
    ]


async def count_candidates(
    db: AsyncSession, organization_id: uuid.UUID, *, search: str | None = None
) -> int:
    """How many candidates match `search`, ignoring paging: the total the
    pager is built from. (A candidate has at most one resume profile, so
    the join never counts anyone twice.)"""
    query = _with_profile(select(func.count(Candidate.id)).select_from(Candidate)).where(
        *_list_conditions(organization_id, search)
    )
    return int(await db.scalar(query) or 0)


async def get_candidate(db: AsyncSession, candidate_id: uuid.UUID) -> Candidate | None:
    """RLS scopes this to the caller's own tenant — a cross-tenant id
    returns None exactly as if the row didn't exist (docs/security.md § 2)."""
    return await db.get(Candidate, candidate_id)


async def email_verified_times(
    db: AsyncSession, organization_id: uuid.UUID, candidates: Sequence[Candidate]
) -> dict[uuid.UUID, datetime]:
    """When each candidate last proved they own their email address, for
    those who have — what recruiters are shown.

    `Candidate.email_verified_at` alone would call internship and
    scholarship applicants unverified: it is only set on a profile that also
    has date/place of birth and languages
    (ck_candidates_verified_identity_complete), which they aren't asked for.
    Their one-time code is on record as the CANDIDATE_EMAIL_VERIFIED
    activity or on the scholarship application."""
    times = {c.id: c.email_verified_at for c in candidates if c.email_verified_at is not None}
    missing = [c.id for c in candidates if c.id not in times]
    if not missing:
        return times
    recorded = union_all(
        select(Activity.entity_id.label("candidate_id"), Activity.created_at.label("at")).where(
            Activity.organization_id == organization_id,
            Activity.action == "CANDIDATE_EMAIL_VERIFIED",
            Activity.entity_type == "candidate",
            Activity.entity_id.in_(missing),
        ),
        select(ScholarshipApplication.candidate_id, ScholarshipApplication.email_verified_at).where(
            ScholarshipApplication.organization_id == organization_id,
            ScholarshipApplication.candidate_id.in_(missing),
        ),
    ).subquery()
    rows = await db.execute(
        select(recorded.c.candidate_id, func.max(recorded.c.at)).group_by(recorded.c.candidate_id)
    )
    for candidate_id, verified_at in rows.all():
        times[candidate_id] = verified_at
    return times


async def update_candidate(
    db: AsyncSession, candidate: Candidate, payload: CandidateUpdateRequest, *, actor: User
) -> Candidate:
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        return candidate
    if "languages" in updates and updates["languages"] is None:
        updates["languages"] = []

    for field, value in updates.items():
        setattr(candidate, field, value)
    try:
        async with db.begin_nested():
            await db.flush()
    except IntegrityError as exc:
        raise _identity_conflict(exc) from exc

    await activity_service.record_activity(
        db,
        organization_id=candidate.organization_id,
        actor=actor,
        action="CANDIDATE_UPDATED",
        entity_type="candidate",
        entity_id=candidate.id,
        entity_label=f"{candidate.full_name} ({candidate.email})",
        description=f"Candidate {candidate.full_name} was updated.",
    )
    return candidate


# Deleting a candidate is permanent and takes their applications with it:
# app/services/candidate_deletion_service.py.


#: The candidate-journey audit actions shown on the candidate page — a
#: deliberately narrow slice of the organization's audit log (which itself
#: stays ORG_ADMIN-only), scoped to this one candidate and their applications.
CANDIDATE_TIMELINE_ACTIONS: frozenset[str] = frozenset(
    {
        "CANDIDATE_CREATED",
        "CANDIDATE_REGISTERED",
        "CANDIDATE_EMAIL_VERIFIED",
        "CANDIDATE_UPDATED",
        "CANDIDATE_MATCHED_TO_JOB",
        "CANDIDATE_REAPPLIED",
        "CANDIDATE_REAPPLY_PERMISSION_GRANTED",
        # Written by the earlier single-use "Allow Reapply" grant; kept so
        # existing history still shows.
        "CANDIDATE_REAPPLY_GRANTED",
        "CANDIDATE_REAPPLY_GRANT_USED",
        "CANDIDATE_RESUME_ADDED",
        "DUPLICATE_APPLICATION_BLOCKED",
        "SELF_REAPPLY_BLOCKED",
        "APPLICATION_CREATED",
        "APPLICATION_STATUS_CHANGED",
        "AI_SCREENING_COMPLETED",
        "AI_SCREENING_FAILED",
        "AI_SCREENED_OUT",
        "AI_SCREENING_OVERRIDDEN",
        "CANDIDATE_WELCOME_EMAIL_SENT",
        "CANDIDATE_WELCOME_EMAIL_FAILED",
        "CANDIDATE_WELCOME_EMAIL_UNCERTAIN",
    }
)


async def get_candidate_history(
    db: AsyncSession, candidate: Candidate
) -> CandidateHistoryResponse:
    """Three set-based queries (applications+jobs, screening runs, timeline),
    no per-application round trips."""
    app_rows = (
        await db.execute(
            select(Application, Job.title)
            .join(Job, Job.id == Application.job_id)
            .where(Application.candidate_id == candidate.id)
            .order_by(Application.applied_at, Application.id)
        )
    ).all()
    applications = [row[0] for row in app_rows]
    application_ids = [a.id for a in applications]

    runs_by_application: dict[uuid.UUID, list[ScreeningRunResponse]] = {}
    if application_ids:
        runs = (
            await db.execute(
                select(ScreeningRun)
                .where(ScreeningRun.application_id.in_(application_ids))
                .order_by(*screening_service.NEWEST_FIRST)
            )
        ).scalars()
        for run in runs:
            runs_by_application.setdefault(run.application_id, []).append(
                ScreeningRunResponse.model_validate(run)
            )

    # The first self-service application is the candidate's "original" one
    # (later self-service ones are reapplies).
    original_id = next((a.id for a in applications if a.is_self_service), None)
    history = [
        CandidateApplicationHistory(
            application_id=application.id,
            job_id=application.job_id,
            job_title=job_title,
            source=application.source,
            status=application.status,
            applied_at=application.applied_at,
            is_original=application.id == original_id,
            is_self_service=application.is_self_service,
            deleted_at=application.deleted_at,
            screenings=runs_by_application.get(application.id, []),
        )
        for application, job_title in app_rows
    ]

    entity_filter = (Activity.entity_type == "candidate") & (Activity.entity_id == candidate.id)
    if application_ids:
        entity_filter = entity_filter | (
            (Activity.entity_type == "application") & Activity.entity_id.in_(application_ids)
        )
    activities = (
        await db.execute(
            select(Activity)
            .where(
                Activity.organization_id == candidate.organization_id,
                Activity.action.in_(CANDIDATE_TIMELINE_ACTIONS),
                entity_filter,
            )
            .order_by(Activity.created_at.desc(), Activity.id)
            .limit(200)
        )
    ).scalars()
    return CandidateHistoryResponse(
        candidate_id=candidate.id,
        applications=history,
        timeline=[CandidateTimelineEntry.model_validate(a) for a in activities],
    )
