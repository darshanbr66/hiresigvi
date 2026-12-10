"""Scholarship workflow rules — docs/scholarships.md § Workflow.

Per CLAUDE.md § 2 ("Workflow state != ad hoc strings") both status
dimensions have their legal transitions here, in one place. Every change is
an explicit HR action; nothing moves on its own (closing dates stop new
applications, they never change a status).
"""

from app.core.exceptions import ConflictError
from app.models.scholarship import ScholarshipApplicationStatus, ScholarshipPublicationStatus

_S = ScholarshipPublicationStatus
_A = ScholarshipApplicationStatus

#: A closed scholarship can be reopened; an archived one is final.
SCHOLARSHIP_TRANSITIONS: dict[
    ScholarshipPublicationStatus, frozenset[ScholarshipPublicationStatus]
] = {
    _S.DRAFT: frozenset({_S.PUBLISHED, _S.ARCHIVED}),
    _S.PUBLISHED: frozenset({_S.CLOSED}),
    _S.CLOSED: frozenset({_S.PUBLISHED, _S.ARCHIVED}),
    _S.ARCHIVED: frozenset(),
}

#: Review moves forward one step at a time; "not selected" is possible from
#: any open state and can be reopened for review. A selection can be
#: withdrawn back to review (e.g. recorded by mistake) — never silently.
APPLICATION_TRANSITIONS: dict[
    ScholarshipApplicationStatus, frozenset[ScholarshipApplicationStatus]
] = {
    _A.SUBMITTED: frozenset({_A.UNDER_REVIEW, _A.NOT_SELECTED}),
    _A.UNDER_REVIEW: frozenset({_A.SHORTLISTED, _A.NOT_SELECTED}),
    _A.SHORTLISTED: frozenset({_A.SELECTED, _A.NOT_SELECTED, _A.UNDER_REVIEW}),
    _A.SELECTED: frozenset({_A.UNDER_REVIEW}),
    _A.NOT_SELECTED: frozenset({_A.UNDER_REVIEW}),
}

#: What the applicant sees on their status page. Shortlisting is internal.
APPLICANT_VISIBLE_STATUS: dict[ScholarshipApplicationStatus, str] = {
    _A.SUBMITTED: "SUBMITTED",
    _A.UNDER_REVIEW: "UNDER_REVIEW",
    _A.SHORTLISTED: "UNDER_REVIEW",
    _A.SELECTED: "SELECTED",
    _A.NOT_SELECTED: "NOT_SELECTED",
}

#: Scholarship states a candidate can see (CLOSED: shown, not accepting).
PUBLICLY_VISIBLE: frozenset[ScholarshipPublicationStatus] = frozenset({_S.PUBLISHED, _S.CLOSED})


def _label(value: object) -> str:
    return str(value).replace("_", " ").lower()


def require_scholarship_transition(
    current: ScholarshipPublicationStatus, target: ScholarshipPublicationStatus
) -> None:
    if target not in SCHOLARSHIP_TRANSITIONS[current]:
        raise ConflictError(
            f"A scholarship can't move from {_label(current)} to {_label(target)}.",
            code="invalid_scholarship_transition",
        )


def require_application_transition(
    current: ScholarshipApplicationStatus, target: ScholarshipApplicationStatus
) -> None:
    if target not in APPLICATION_TRANSITIONS[current]:
        raise ConflictError(
            f"An application can't move from {_label(current)} to {_label(target)}.",
            code="invalid_scholarship_application_transition",
        )
