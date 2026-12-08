"""Super Admin control center — request and response shapes.

No response here carries a credential, a full HMAC fingerprint, or a
candidate's personal data: lifecycle records are shown by their random
reference (`LC-…`) and a short fingerprint prefix only.
"""

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.organization import OrganizationStatus

_ORM = ConfigDict(from_attributes=True)


# --- organizations ----------------------------------------------------------------------


class AdminOrganization(BaseModel):
    model_config = _ORM

    id: uuid.UUID
    name: str
    slug: str
    status: OrganizationStatus
    careers_contact_email: str | None
    created_at: datetime


class OrganizationStatsResponse(BaseModel):
    organization: AdminOrganization
    users: int
    active_users: int
    candidates: int
    applications: int
    open_jobs: int
    pending_file_cleanups: int


class OrganizationStatusRequest(BaseModel):
    status: OrganizationStatus


# --- lifecycle --------------------------------------------------------------------------


class LifecycleTotalsResponse(BaseModel):
    identities: int
    total_applications: int
    total_deletions: int
    total_reapplications: int
    total_reapply_permissions_granted: int
    permissions_open: int
    reapply_blocked: int


class OrganizationLifecycleTotals(LifecycleTotalsResponse):
    organization_id: uuid.UUID
    organization_name: str
    organization_slug: str


class LifecycleIdentityResponse(BaseModel):
    id: uuid.UUID
    reference: str
    #: First 8 hex characters of the email fingerprint — enough to tell
    #: records apart, useless for recomputing anything.
    fingerprint_prefix: str
    has_phone_fingerprint: bool
    profile_exists: bool
    current_candidate_id: uuid.UUID | None
    legacy_candidate_id: uuid.UUID | None = None
    total_applications: int
    total_deletions: int
    total_reapplications: int
    total_reapply_permissions_granted: int
    reapply_permission: str
    first_application_at: datetime | None
    last_application_at: datetime | None
    last_deleted_at: datetime | None
    last_event_at: datetime
    created_at: datetime


class LifecycleSearchRequest(BaseModel):
    """A POST body, so an email address or mobile number typed into the
    search never appears in a URL or an access log. Both are matched by
    fingerprint only — exact, never stored."""

    query: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, max_length=320)
    phone: str | None = Field(default=None, max_length=32)
    permission: Literal["NONE", "PENDING", "GRANTED", "REVOKED", "USED"] | None = None
    deleted_only: bool = False
    date_from: datetime | None = None
    date_to: datetime | None = None
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=25, ge=1, le=200)


class LifecycleEventResponse(BaseModel):
    id: uuid.UUID
    identity_id: uuid.UUID | None
    reference: str | None
    event_type: str
    occurred_at: datetime
    actor_type: str
    actor_user_id: uuid.UUID | None
    actor_email: str | None
    outcome: str
    candidate_ref: uuid.UUID | None
    application_ref: uuid.UUID | None
    details: dict[str, Any]


class LifecycleIdentityDetail(BaseModel):
    identity: LifecycleIdentityResponse
    events: list[LifecycleEventResponse]


class PermissionChangeResponse(BaseModel):
    identity: LifecycleIdentityResponse
    changed: bool


class LegacyCandidateResponse(BaseModel):
    """A profile archived by the earlier soft-delete. Name and id are shown
    to platform administrators only (this surface); nothing here is stored
    in the lifecycle tables."""

    candidate_id: uuid.UUID
    full_name: str
    deleted_at: datetime
    application_count: int
    #: PENDING when no lifecycle exists yet: refused until granted.
    reapply_permission: str
    #: eligible | recovered (already applied again) | live_profile_exists
    eligibility: str
    identity: LifecycleIdentityResponse | None


class FileCleanupTaskResponse(BaseModel):
    model_config = _ORM

    id: uuid.UUID
    storage_provider: str
    storage_path: str
    file_kind: str
    identity_id: uuid.UUID | None
    candidate_ref: uuid.UUID | None
    status: str
    outcome: str | None
    attempts: int
    last_error_type: str | None
    last_attempt_at: datetime
    resolved_at: datetime | None
    created_at: datetime


class CleanupRetryResponse(BaseModel):
    task: FileCleanupTaskResponse
    outcome: str | None
    error_type: str | None


class BackfillResponse(BaseModel):
    created: int


class LegacyItemResponse(BaseModel):
    kind: str
    candidate_id: uuid.UUID
    application_count: int
    archived_application_count: int
    related_counts: dict[str, int]
    file_count: int
    shared_file_count: int
    blocked_by_program_records: bool


class LegacyRecordsResponse(BaseModel):
    items: list[LegacyItemResponse]
    note: str


# --- settings ---------------------------------------------------------------------------


class SettingResponse(BaseModel):
    key: str
    scope: str
    tone: str
    label: str
    description: str
    effect: str
    default: bool
    value: bool
    is_default: bool
    organization_id: uuid.UUID | None
    updated_at: datetime | None
    updated_by_email: str | None
    available: bool
    unavailable_reason: str | None


class SettingUpdateRequest(BaseModel):
    value: bool
    organization_id: uuid.UUID | None = None


# --- users and roles --------------------------------------------------------------------


class AdminUserResponse(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str
    is_active: bool
    is_platform_admin: bool
    organization_id: uuid.UUID | None
    organization_name: str | None
    organization_slug: str | None
    roles: list[str]
    last_login_at: datetime | None
    created_at: datetime


class UserStatusRequest(BaseModel):
    active: bool
    reason: str | None = Field(default=None, max_length=500)


class UserRoleRequest(BaseModel):
    role: str = Field(min_length=1, max_length=100)


class RoleResponse(BaseModel):
    name: str
    description: str | None
    is_platform_role: bool
    permissions: list[str]
    user_count: int


# --- audit ------------------------------------------------------------------------------


class AuditEventResponse(BaseModel):
    model_config = _ORM

    id: uuid.UUID
    occurred_at: datetime
    actor_user_id: uuid.UUID | None
    actor_email: str | None
    action: str
    organization_id: uuid.UUID | None
    target_type: str | None
    target_id: str | None
    outcome: str
    details: dict[str, Any]
    client_ip: str | None


# --- diagnostics ------------------------------------------------------------------------


class TableStatResponse(BaseModel):
    model_config = _ORM

    name: str
    live_rows: int
    total_bytes: int
    last_autovacuum: datetime | None
    last_autoanalyze: datetime | None


class DatabaseResponse(BaseModel):
    model_config = _ORM

    connected: bool
    server_version: str | None
    database_size_bytes: int | None
    current_revision: str | None
    head_revision: str | None
    migrations_up_to_date: bool | None
    pgvector_installed: bool
    pgvector_version: str | None
    pool: dict[str, Any]
    tables: list[TableStatResponse]
    error_type: str | None


class CleanupSummaryResponse(BaseModel):
    model_config = _ORM

    pending: int
    resolved: int
    exhausted: int


class StorageResponse(BaseModel):
    model_config = _ORM

    active_provider: str
    mongodb_configured: bool
    mongodb_connected: bool
    mongodb_database: str | None
    gridfs_bucket: str
    gridfs_files: int | None
    gridfs_chunks: int | None
    gridfs_total_bytes: int | None
    references_by_provider: dict[str, int]
    gridfs_references: int
    orphans_checked: bool
    orphan_files: int | None
    orphan_bytes: int | None
    orphan_sample: list[str]
    missing_files: int | None
    missing_sample: list[str]
    orphan_scan_truncated: bool
    cleanup: CleanupSummaryResponse
    error_type: str | None


class BackupResponse(BaseModel):
    model_config = _ORM

    state: str
    status_file_configured: bool
    detail: str
    report: dict[str, Any]
    reported_at: datetime | None


class JobStatsResponse(BaseModel):
    model_config = _ORM

    name: str
    description: str
    interval_seconds: int
    runs: int
    failures: int
    skipped: int
    last_started_at: datetime | None
    last_finished_at: datetime | None
    last_outcome: str | None
    last_error_type: str | None
    last_result: int | None
    running: bool


class JobsResponse(BaseModel):
    model_config = _ORM

    loop_running: bool
    loop_started_at: datetime | None
    last_tick_at: datetime | None
    jobs: list[JobStatsResponse]
    pending_reminders: int
    overdue_reminders: int
    cleanup: CleanupSummaryResponse
    queue_backend: str
    background_processing_enabled: bool
    auto_file_cleanup_enabled: bool


class EmailFailureResponse(BaseModel):
    model_config = _ORM

    occurred_at: datetime
    action: str
    organization_name: str | None
    organization_slug: str | None


class EmailProviderResponse(BaseModel):
    model_config = _ORM

    primary_provider: str
    primary_configured: bool
    primary_missing: list[str]
    fallback_provider: str
    fallback_configured: bool
    fallback_missing: list[str]
    fallback_problem: str | None
    fallback_enabled: bool
    active_mode: str
    sender_address: str | None


class EmailResponse(BaseModel):
    provider: EmailProviderResponse
    since: datetime
    sent: int
    failed: int
    uncertain: int
    recent_failures: list[EmailFailureResponse]
    queue: str


# --- overview ---------------------------------------------------------------------------


class PlatformCountsResponse(BaseModel):
    model_config = _ORM

    organizations: int
    active_organizations: int
    suspended_organizations: int
    candidates: int
    applications: int
    users: int
    active_users: int
    super_admins: int
    open_jobs: int


class ConnectivityResponse(BaseModel):
    database: Literal["ok", "unreachable"]
    mongodb: Literal["ok", "unreachable", "not_configured"]
    redis: Literal["not_deployed"]
    maintenance_mode: bool


class PlatformErrorEntry(BaseModel):
    #: "audit" (platform audit trail) or "lifecycle" (candidate lifecycle).
    source: str
    occurred_at: datetime
    action: str
    organization_id: uuid.UUID | None
    organization_slug: str | None
    reference: str | None
    error: str | None


class OverviewResponse(BaseModel):
    counts: PlatformCountsResponse
    lifecycle: LifecycleTotalsResponse
    lifecycle_by_organization: list[OrganizationLifecycleTotals]
    cleanup: CleanupSummaryResponse
    jobs_failed: int
    jobs_pending: int
    email: EmailResponse
    connectivity: ConnectivityResponse
    backup_state: str
    latest_errors: list["PlatformErrorEntry"]
    latest_admin_activity: list[AuditEventResponse]


class OrganizationOverviewResponse(BaseModel):
    stats: OrganizationStatsResponse
    lifecycle: LifecycleTotalsResponse
    settings: list[SettingResponse]
    email_sent_30d: int
    email_failed_30d: int
