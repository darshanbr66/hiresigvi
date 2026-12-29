"""Request/response shapes for the Scholarships module (docs/scholarships.md).

The HR form is exactly: name, description, eligible education levels,
eligible years of study (optional), maximum amount per award period,
currency, award frequency, opening and closing dates, and the candidate
terms. A draft may leave any of them empty except the name and description;
the server lists what still blocks publishing.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    field_validator,
    model_validator,
)

from app.models.candidate import EducationLevel
from app.models.scholarship import (
    AwardFrequency,
    ScholarshipApplicationStatus,
    ScholarshipPublicationStatus,
)

MAX_STUDY_YEAR = 10


def _currency(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    code = value.strip().upper()
    if len(code) != 3 or not code.isalpha():
        raise ValueError("Use a three-letter ISO currency code, e.g. INR.")
    return code


def _study_years(value: list[int] | None) -> list[int] | None:
    if value is None:
        return None
    if any(not 1 <= year <= MAX_STUDY_YEAR for year in value):
        raise ValueError(f"Each year of study must be between 1 and {MAX_STUDY_YEAR}.")
    return sorted(set(value))


# --- HR (recruiter) ---


class _ScholarshipFields(BaseModel):
    eligible_education_levels: list[EducationLevel] | None = None
    eligible_study_years: list[int] | None = None
    max_amount: Decimal | None = Field(default=None, gt=0, max_digits=12, decimal_places=2)
    currency: str | None = None
    award_frequency: AwardFrequency | None = None
    opens_at: AwareDatetime | None = None
    closes_at: AwareDatetime | None = None
    terms: str | None = Field(default=None, max_length=20000)

    @field_validator("currency")
    @classmethod
    def _check_currency(cls, value: str | None) -> str | None:
        return _currency(value)

    @field_validator("eligible_study_years")
    @classmethod
    def _check_years(cls, value: list[int] | None) -> list[int] | None:
        return _study_years(value)

    @field_validator("eligible_education_levels")
    @classmethod
    def _dedupe_levels(cls, value: list[EducationLevel] | None) -> list[EducationLevel] | None:
        return list(dict.fromkeys(value)) if value is not None else None

    @field_validator("terms")
    @classmethod
    def _blank_terms(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @model_validator(mode="after")
    def _window(self) -> "_ScholarshipFields":
        if self.opens_at and self.closes_at and self.closes_at <= self.opens_at:
            raise ValueError("Applications must close after they open.")
        return self


class ScholarshipCreateRequest(_ScholarshipFields):
    title: str = Field(min_length=1, max_length=255)
    description: str = Field(min_length=1, max_length=20000)

    @field_validator("title", "description")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Must not be blank.")
        return value.strip()


class ScholarshipUpdateRequest(_ScholarshipFields):
    """A partial update: only the fields sent change. The name and
    description can be changed but never cleared."""

    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, min_length=1, max_length=20000)

    @field_validator("title", "description")
    @classmethod
    def _not_blank(cls, value: str | None) -> str:
        if value is None or not value.strip():
            raise ValueError("Must not be blank.")
        return value.strip()


class ScholarshipStatusChangeRequest(BaseModel):
    status: ScholarshipPublicationStatus


class ScholarshipResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    description: str
    eligible_education_levels: list[EducationLevel]
    eligible_study_years: list[int]
    max_amount: Decimal | None
    currency: str | None
    award_frequency: AwardFrequency | None
    opens_at: datetime | None
    closes_at: datetime | None
    terms: str | None
    terms_version: int
    status: ScholarshipPublicationStatus
    published_at: datetime | None
    created_at: datetime
    updated_at: datetime
    #: What must still be filled in before it can be published (empty = ready).
    publication_problems: list[str]
    accepting_applications: bool
    application_count: int


class ScholarshipSummary(BaseModel):
    id: uuid.UUID
    title: str
    status: ScholarshipPublicationStatus
    max_amount: Decimal | None
    currency: str | None
    award_frequency: AwardFrequency | None
    opens_at: datetime | None
    closes_at: datetime | None
    accepting_applications: bool
    application_count: int
    created_at: datetime


class ScholarshipApplicationSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    scholarship_id: uuid.UUID
    candidate_id: uuid.UUID
    status: ScholarshipApplicationStatus
    full_name: str
    email: str
    phone: str
    education_level: EducationLevel
    study_year: int
    institution_name: str
    specialization: str
    terms_version_accepted: int
    submitted_at: datetime
    #: Only ever set for an Org Admin; nobody else is served a deleted application.
    deleted_at: datetime | None = None


class ScholarshipApplicationDetail(ScholarshipApplicationSummary):
    terms_text_accepted: str
    terms_accepted_at: datetime
    email_verified_at: datetime
    resume_filename: str
    resume_content_type: str
    resume_size_bytes: int
    status_changed_at: datetime | None
    status_changed_by_name: str | None
    review_note: str | None


class ScholarshipApplicationStatusChangeRequest(BaseModel):
    status: ScholarshipApplicationStatus
    #: Internal note on the decision — never shown to the applicant.
    note: str | None = Field(default=None, max_length=5000)


# --- Public (candidate) ---


class PublicScholarshipSummary(BaseModel):
    id: uuid.UUID
    title: str
    description: str
    eligible_education_levels: list[EducationLevel]
    eligible_study_years: list[int]
    max_amount: Decimal | None
    currency: str | None
    award_frequency: AwardFrequency | None
    opens_at: datetime | None
    closes_at: datetime | None
    terms: str | None
    accepting_applications: bool
    #: OPEN, OPENING_SOON or CLOSED — what the public page shows.
    availability: Literal["OPEN", "OPENING_SOON", "CLOSED"]


class PublicScholarshipView(PublicScholarshipSummary):
    terms_version: int
    #: Why applications aren't accepted right now (null when they are).
    not_accepting_reason: str | None
    organization_name: str
    organization_slug: str
    careers_contact_email: str | None


class ScholarshipEmailVerificationRequest(BaseModel):
    email: EmailStr


class ScholarshipEmailVerificationConfirm(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=12)


class ScholarshipEmailVerificationConfirmed(BaseModel):
    verification_token: str
    expires_at: datetime


class ScholarshipApplicantDeclaration(BaseModel):
    """The applicant's details as submitted with the apply form (multipart,
    alongside the resume PDF)."""

    full_name: str = Field(min_length=1, max_length=200)
    email: EmailStr
    phone: str = Field(min_length=6, max_length=32)
    education_level: EducationLevel
    study_year: int = Field(ge=1, le=MAX_STUDY_YEAR)
    institution_name: str = Field(min_length=1, max_length=255)
    specialization: str = Field(min_length=1, max_length=150)
    #: The terms version shown to the applicant; refused if it's no longer current.
    terms_version: int = Field(ge=1)
    terms_accepted: bool
    verification_token: str = Field(min_length=1, max_length=200)

    @field_validator("full_name", "institution_name", "specialization")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Must not be blank.")
        return " ".join(value.split())

    @field_validator("terms_accepted")
    @classmethod
    def _accepted(cls, value: bool) -> bool:
        if not value:
            raise ValueError("You must accept the scholarship terms to apply.")
        return value


class PublicScholarshipApplicationResult(BaseModel):
    id: uuid.UUID
    scholarship_title: str
    submitted_at: datetime
    #: The applicant's private status-tracking token (also emailed). Shown
    #: once; only its hash is stored.
    tracking_token: str
    #: "SENT" | "FAILED" | "UNCERTAIN" — the confirmation email's outcome.
    confirmation_email_status: str
    careers_contact_email: str | None


class PublicScholarshipApplicationStatus(BaseModel):
    scholarship_id: uuid.UUID
    scholarship_title: str
    organization_name: str
    organization_slug: str
    applicant_name: str
    #: SUBMITTED | UNDER_REVIEW | SELECTED | NOT_SELECTED (shortlisting is internal).
    status: str
    submitted_at: datetime
    terms_version_accepted: int
    careers_contact_email: str | None


class ScholarshipTrackingLinkRequest(BaseModel):
    """Step 1 of replacing a lost status link: send a code to this address."""

    email: EmailStr


class ScholarshipTrackingLinkVerify(BaseModel):
    """Step 2: the code proves ownership; only then are links replaced."""

    email: EmailStr
    code: str = Field(min_length=4, max_length=12)


class ScholarshipTrackingLink(BaseModel):
    scholarship_id: uuid.UUID
    scholarship_title: str
    tracking_token: str


class ScholarshipTrackingLinks(BaseModel):
    links: list[ScholarshipTrackingLink]
