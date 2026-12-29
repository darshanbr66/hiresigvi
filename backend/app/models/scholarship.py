"""Scholarships — an independent domain (docs/scholarships.md).

A `Scholarship` is an organization's published offer: who may apply, the
maximum award per award period, how often it is paid, the application
window and the terms applicants accept. A `ScholarshipApplication` is one
person's application to one scholarship, with the education they declared,
their resume and the exact terms they accepted.

Nothing here is shared with recruitment programs or the job application
pipeline: an applicant is a tenant-scoped `Candidate` (the reusable person
record, CLAUDE.md § 2 "Candidate != Application"), and everything about the
scholarship application itself lives on `ScholarshipApplication`.

Status values are governed by app/workflows/scholarship_workflow.py.
"""

import uuid
from datetime import datetime
from decimal import Decimal
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.db.base import Base
from app.db.mixins import TenantScopedMixin, TimestampMixin, UUIDPrimaryKeyMixin
from app.models.candidate import Candidate, EducationLevel


class ScholarshipPublicationStatus(StrEnum):
    DRAFT = "DRAFT"
    PUBLISHED = "PUBLISHED"
    CLOSED = "CLOSED"
    ARCHIVED = "ARCHIVED"


class AwardFrequency(StrEnum):
    """How often the award is paid. The maximum amount is per award period
    ("Up to ₹1,50,000 per year" for ANNUALLY)."""

    ONE_TIME = "ONE_TIME"
    MONTHLY = "MONTHLY"
    QUARTERLY = "QUARTERLY"
    PER_SEMESTER = "PER_SEMESTER"
    ANNUALLY = "ANNUALLY"


class ScholarshipApplicationStatus(StrEnum):
    SUBMITTED = "SUBMITTED"
    UNDER_REVIEW = "UNDER_REVIEW"
    SHORTLISTED = "SHORTLISTED"
    SELECTED = "SELECTED"
    NOT_SELECTED = "NOT_SELECTED"


class Scholarship(UUIDPrimaryKeyMixin, TenantScopedMixin, TimestampMixin, Base):
    """A draft may be incomplete — every offer field is nullable — and the
    service lists what still blocks publishing
    (`scholarship_service.publication_problems`)."""

    __tablename__ = "scholarships"
    __table_args__ = (
        CheckConstraint("max_amount IS NULL OR max_amount > 0", name="max_amount_positive"),
        CheckConstraint(
            "opens_at IS NULL OR closes_at IS NULL OR closes_at > opens_at", name="window_order"
        ),
        CheckConstraint("terms_version >= 1", name="terms_version_positive"),
        Index("ix_scholarships_organization_id_status", "organization_id", "status"),
    )

    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    #: `EducationLevel` values (validated by the schemas). Empty = not set
    #: yet; publishing needs at least one.
    eligible_education_levels: Mapped[list[str]] = mapped_column(
        ARRAY(String(30)), nullable=False, default=list, server_default="{}"
    )
    #: Empty = any year of study.
    eligible_study_years: Mapped[list[int]] = mapped_column(
        ARRAY(Integer), nullable=False, default=list, server_default="{}"
    )
    #: The maximum award per award period (`award_frequency`).
    max_amount: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    award_frequency: Mapped[AwardFrequency | None] = mapped_column(
        Enum(AwardFrequency, name="scholarship_award_frequency", native_enum=True), nullable=True
    )
    opens_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    closes_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: The commitments and terms applicants must accept.
    terms: Mapped[str | None] = mapped_column(Text, nullable=True)
    #: Server-managed: bumped whenever what applicants accept changes once
    #: anyone could have seen or accepted it (`scholarship_service`).
    terms_version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default="1"
    )
    status: Mapped[ScholarshipPublicationStatus] = mapped_column(
        Enum(ScholarshipPublicationStatus, name="scholarship_publication_status", native_enum=True),
        nullable=False,
        default=ScholarshipPublicationStatus.DRAFT,
        server_default=ScholarshipPublicationStatus.DRAFT.value,
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )


class ScholarshipApplication(UUIDPrimaryKeyMixin, TenantScopedMixin, TimestampMixin, Base):
    """One person's application to one scholarship. The applicant's details,
    declared education and accepted terms are stored as submitted — a later
    change to the candidate's profile or to the scholarship never rewrites
    what this application says."""

    __tablename__ = "scholarship_applications"
    __table_args__ = (
        # One application per person per scholarship.
        UniqueConstraint(
            "scholarship_id",
            "candidate_id",
            name="uq_scholarship_applications_scholarship_candidate",
        ),
        Index("ix_scholarship_applications_scholarship_id_status", "scholarship_id", "status"),
        Index("ix_scholarship_applications_candidate_id", "candidate_id"),
        Index(
            "uq_scholarship_applications_tracking_token_hash", "tracking_token_hash", unique=True
        ),
        CheckConstraint("study_year >= 1 AND study_year <= 10", name="study_year_range"),
        CheckConstraint("resume_size_bytes > 0", name="resume_size_positive"),
    )

    scholarship_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("scholarships.id", ondelete="RESTRICT"), nullable=False
    )
    #: RESTRICT, not CASCADE: permanent candidate deletion
    #: (candidate_deletion_service) doesn't know about scholarship
    #: applications yet, so a cascade could silently remove them (and orphan
    #: their resume files). Until it does, deleting such a candidate is
    #: refused by the database instead (docs/scholarships.md § Known gaps).
    candidate_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("candidates.id", ondelete="RESTRICT"), nullable=False
    )
    status: Mapped[ScholarshipApplicationStatus] = mapped_column(
        Enum(ScholarshipApplicationStatus, name="scholarship_application_status", native_enum=True),
        nullable=False,
        default=ScholarshipApplicationStatus.SUBMITTED,
        server_default=ScholarshipApplicationStatus.SUBMITTED.value,
    )

    # --- the applicant, as submitted ---
    full_name: Mapped[str] = mapped_column(Text, nullable=False)
    email: Mapped[str] = mapped_column(String(320), nullable=False)
    #: E.164 (app/core/phone.py).
    phone: Mapped[str] = mapped_column(String(32), nullable=False)
    education_level: Mapped[EducationLevel] = mapped_column(
        Enum(EducationLevel, name="education_level", native_enum=True),
        nullable=False,
    )
    study_year: Mapped[int] = mapped_column(Integer, nullable=False)
    institution_name: Mapped[str] = mapped_column(String(255), nullable=False)
    specialization: Mapped[str] = mapped_column(String(150), nullable=False)

    # --- resume (bytes in ResumeStorage; never a raw path to a client) ---
    resume_storage_provider: Mapped[str] = mapped_column(String(50), nullable=False)
    resume_storage_path: Mapped[str] = mapped_column(String(1000), nullable=False)
    resume_filename: Mapped[str] = mapped_column(String(500), nullable=False)
    resume_content_type: Mapped[str] = mapped_column(String(150), nullable=False)
    resume_size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)

    # --- consent and proof ---
    terms_version_accepted: Mapped[int] = mapped_column(Integer, nullable=False)
    #: The exact wording accepted (scholarship terms at that version).
    terms_text_accepted: Mapped[str] = mapped_column(Text, nullable=False)
    terms_accepted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    email_verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    #: SHA-256 of the applicant's private status-tracking token; the token
    #: itself is only ever emailed (CLAUDE.md § 4.4 hash-at-rest).
    tracking_token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    submitted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    # --- review ---
    status_changed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    status_changed_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    #: HR's note on the latest review decision — internal, never shown to
    #: the applicant.
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)

    # --- deletion (scholarship_application_deletion_service) ---
    #: Set when HR deleted the application: it leaves every list and count,
    #: and only an Org Admin can still open or permanently delete it.
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_by_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    scholarship: Mapped[Scholarship] = relationship(Scholarship, lazy="raise")
    candidate: Mapped[Candidate] = relationship(Candidate, lazy="raise")
