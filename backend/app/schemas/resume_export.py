"""Bulk resume download: which applications' resumes to export, and the
preview of what that selection would contain
(app/services/resume_export_service.py).

A selection is either explicit application IDs or the Applications list's
filters — never both. Unknown fields are rejected, so a body mixing the two
modes is a 422 rather than one half being silently ignored.
"""

import uuid
from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.application import ApplicationSource, ApplicationStatus
from app.models.candidate import CandidateType

#: The most application IDs one request may name. Larger than any export
#: limit on purpose: the preview can then still tell HR that a selection is
#: over the limit, rather than the request simply failing validation.
MAX_SELECTED_APPLICATION_IDS = 1000

# The same bounds the Applications list endpoint applies to its query
# parameters (app/api/v1/recruiter/applications.py).
_MAX_YEARS = 80
_MAX_NOTICE_DAYS = 365
_TEXT = 255


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ResumeExportFilters(_Strict):
    """The Applications list's filters (`GET /applications`), with the same
    names and bounds. `applied_from` / `applied_to` are whole calendar days,
    both inclusive, in the selection's `timezone`."""

    job_id: uuid.UUID | None = None
    candidate_id: uuid.UUID | None = None
    status: ApplicationStatus | None = None
    campus_drive_id: uuid.UUID | None = None
    institution_id: uuid.UUID | None = None
    program_id: uuid.UUID | None = None
    source: ApplicationSource | None = None
    q: str | None = Field(default=None, max_length=100)
    candidate_type: CandidateType | None = None
    current_title: str | None = Field(default=None, max_length=_TEXT)
    current_company: str | None = Field(default=None, max_length=_TEXT)
    location: str | None = Field(default=None, max_length=_TEXT)
    preferred_location: str | None = Field(default=None, max_length=_TEXT)
    qualification: str | None = Field(default=None, max_length=_TEXT)
    min_experience: int | None = Field(default=None, ge=0, le=_MAX_YEARS)
    max_experience: int | None = Field(default=None, ge=0, le=_MAX_YEARS)
    max_notice_period_days: int | None = Field(default=None, ge=0, le=_MAX_NOTICE_DAYS)
    immediate_joiner: bool | None = None
    applied_from: date | None = None
    applied_to: date | None = None


class ApplicationIdsSelection(_Strict):
    """Applications HR ticked one by one. Duplicates count once; IDs that
    aren't this organization's live applications are simply not matched."""

    mode: Literal["ids"]
    application_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_SELECTED_APPLICATION_IDS)


class ApplicationFiltersSelection(_Strict):
    """Every application matching the filters, except
    `exclude_application_ids` (rows HR unticked after "select all
    matching"). `timezone` is the browser's IANA zone (e.g. "Asia/Kolkata")
    that the date range's days are counted in; it defaults to UTC, the
    Applications list's own day boundaries."""

    mode: Literal["filters"]
    filters: ResumeExportFilters = Field(default_factory=ResumeExportFilters)
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    exclude_application_ids: list[uuid.UUID] = Field(
        default_factory=list, max_length=MAX_SELECTED_APPLICATION_IDS
    )


ResumeExportSelection = Annotated[
    ApplicationIdsSelection | ApplicationFiltersSelection, Field(discriminator="mode")
]


class ResumeExportRequest(_Strict):
    selection: ResumeExportSelection


class ResumeExportLimits(BaseModel):
    max_files: int
    max_bytes: int


class ResumeExportPreviewResponse(BaseModel):
    """What downloading the selection would produce, counted from the
    resumes' stored metadata (the files themselves are not opened).

    `delivery`: "single" — exactly one resume, sent in its original format;
    "zip" — several, sent as one archive; "none" — nothing to download.
    """

    matching_applications: int
    resumes_available: int
    resumes_missing: int
    total_size_bytes: int
    limits: ResumeExportLimits
    exceeds_file_limit: bool
    exceeds_size_limit: bool
    exceeds_limits: bool
    delivery: Literal["single", "zip", "none"]
