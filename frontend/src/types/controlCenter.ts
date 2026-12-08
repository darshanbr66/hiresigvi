/** Super Admin control center — mirrors backend/app/schemas/platform_admin.py. */

export type OrganizationStatus = "ACTIVE" | "SUSPENDED";

export interface AdminOrganization {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  careers_contact_email: string | null;
  created_at: string;
}

export interface OrganizationStats {
  organization: AdminOrganization;
  users: number;
  active_users: number;
  candidates: number;
  applications: number;
  open_jobs: number;
  pending_file_cleanups: number;
}

export interface LifecycleTotals {
  identities: number;
  total_applications: number;
  total_deletions: number;
  total_reapplications: number;
  total_reapply_permissions_granted: number;
  permissions_open: number;
  reapply_blocked: number;
}

export interface OrganizationLifecycleTotals extends LifecycleTotals {
  organization_id: string;
  organization_name: string;
  organization_slug: string;
}

export type ReapplyPermission = "NONE" | "PENDING" | "GRANTED" | "REVOKED" | "USED";

export interface LifecycleIdentity {
  id: string;
  reference: string;
  fingerprint_prefix: string;
  has_phone_fingerprint: boolean;
  profile_exists: boolean;
  current_candidate_id: string | null;
  /** The archived (legacy soft-deleted) profile this record covers. */
  legacy_candidate_id?: string | null;
  total_applications: number;
  total_deletions: number;
  total_reapplications: number;
  total_reapply_permissions_granted: number;
  reapply_permission: ReapplyPermission;
  first_application_at: string | null;
  last_application_at: string | null;
  last_deleted_at: string | null;
  last_event_at: string;
  created_at: string;
}

export interface LifecycleSearch {
  query?: string;
  email?: string;
  phone?: string;
  permission?: ReapplyPermission;
  deleted_only?: boolean;
  date_from?: string;
  date_to?: string;
  offset: number;
  limit: number;
}

export interface LifecycleEvent {
  id: string;
  identity_id: string | null;
  reference: string | null;
  event_type: string;
  occurred_at: string;
  actor_type: string;
  actor_user_id: string | null;
  actor_email: string | null;
  outcome: "SUCCESS" | "FAILURE";
  candidate_ref: string | null;
  application_ref: string | null;
  details: Record<string, unknown>;
}

export interface LifecycleIdentityDetail {
  identity: LifecycleIdentity;
  events: LifecycleEvent[];
}

export type LegacyEligibility = "eligible" | "recovered" | "live_profile_exists";

/** A profile archived by the earlier soft-delete (Super Admin only). */
export interface LegacyCandidate {
  candidate_id: string;
  full_name: string;
  deleted_at: string;
  application_count: number;
  reapply_permission: string;
  eligibility: LegacyEligibility;
  identity: LifecycleIdentity | null;
}

export interface PermissionChange {
  identity: LifecycleIdentity;
  changed: boolean;
}

export interface FileCleanupTask {
  id: string;
  storage_provider: string;
  storage_path: string;
  file_kind: string;
  identity_id: string | null;
  candidate_ref: string | null;
  status: "PENDING" | "RESOLVED";
  outcome: string | null;
  attempts: number;
  last_error_type: string | null;
  last_attempt_at: string;
  resolved_at: string | null;
  created_at: string;
}

export interface CleanupRetry {
  task: FileCleanupTask;
  outcome: string | null;
  error_type: string | null;
}

export interface LegacyItem {
  kind: string;
  candidate_id: string;
  application_count: number;
  archived_application_count: number;
  related_counts: Record<string, number>;
  file_count: number;
  shared_file_count: number;
  blocked_by_program_records: boolean;
}

export interface LegacyRecords {
  items: LegacyItem[];
  note: string;
}

export interface Setting {
  key: string;
  scope: "PLATFORM" | "ORGANIZATION";
  tone: "NORMAL" | "RESTRICTIVE";
  label: string;
  description: string;
  effect: string;
  default: boolean;
  value: boolean;
  is_default: boolean;
  organization_id: string | null;
  updated_at: string | null;
  updated_by_email: string | null;
  available: boolean;
  unavailable_reason: string | null;
}

export interface AdminUser {
  id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  is_platform_admin: boolean;
  organization_id: string | null;
  organization_name: string | null;
  organization_slug: string | null;
  roles: string[];
  last_login_at: string | null;
  created_at: string;
}

export interface Role {
  name: string;
  description: string | null;
  is_platform_role: boolean;
  permissions: string[];
  user_count: number;
}

export interface AuditEvent {
  id: string;
  occurred_at: string;
  actor_user_id: string | null;
  actor_email: string | null;
  action: string;
  organization_id: string | null;
  target_type: string | null;
  target_id: string | null;
  outcome: "SUCCESS" | "FAILURE";
  details: Record<string, unknown>;
  client_ip: string | null;
}

export interface TableStat {
  name: string;
  live_rows: number;
  total_bytes: number;
  last_autovacuum: string | null;
  last_autoanalyze: string | null;
}

export interface DatabaseDiagnostics {
  connected: boolean;
  server_version: string | null;
  database_size_bytes: number | null;
  current_revision: string | null;
  head_revision: string | null;
  migrations_up_to_date: boolean | null;
  pgvector_installed: boolean;
  pgvector_version: string | null;
  pool: Record<string, number | string | null>;
  tables: TableStat[];
  error_type: string | null;
}

export interface CleanupSummary {
  pending: number;
  resolved: number;
  exhausted: number;
}

export interface StorageDiagnostics {
  active_provider: string;
  mongodb_configured: boolean;
  mongodb_connected: boolean;
  mongodb_database: string | null;
  gridfs_bucket: string;
  gridfs_files: number | null;
  gridfs_chunks: number | null;
  gridfs_total_bytes: number | null;
  references_by_provider: Record<string, number>;
  gridfs_references: number;
  orphans_checked: boolean;
  orphan_files: number | null;
  orphan_bytes: number | null;
  orphan_sample: string[];
  missing_files: number | null;
  missing_sample: string[];
  orphan_scan_truncated: boolean;
  cleanup: CleanupSummary;
  error_type: string | null;
}

export interface BackupStatus {
  state: "not_configured" | "missing" | "unreadable" | "ok" | "stale" | "failed" | "offsite_failed";
  status_file_configured: boolean;
  detail: string;
  report: Record<string, unknown>;
  reported_at: string | null;
}

export interface JobStats {
  name: string;
  description: string;
  interval_seconds: number;
  runs: number;
  failures: number;
  skipped: number;
  last_started_at: string | null;
  last_finished_at: string | null;
  last_outcome: "success" | "failed" | "skipped" | null;
  last_error_type: string | null;
  last_result: number | null;
  running: boolean;
}

export interface JobsDiagnostics {
  loop_running: boolean;
  loop_started_at: string | null;
  last_tick_at: string | null;
  jobs: JobStats[];
  pending_reminders: number;
  overdue_reminders: number;
  cleanup: CleanupSummary;
  queue_backend: string;
  background_processing_enabled: boolean;
  auto_file_cleanup_enabled: boolean;
}

export interface EmailProviderStatus {
  primary_provider: string;
  primary_configured: boolean;
  primary_missing: string[];
  fallback_provider: string;
  fallback_configured: boolean;
  fallback_missing: string[];
  fallback_problem: string | null;
  fallback_enabled: boolean;
  active_mode: string;
  sender_address: string | null;
}

export interface EmailFailure {
  occurred_at: string;
  action: string;
  organization_name: string | null;
  organization_slug: string | null;
}

export interface EmailDiagnostics {
  provider: EmailProviderStatus;
  since: string;
  sent: number;
  failed: number;
  uncertain: number;
  recent_failures: EmailFailure[];
  queue: string;
}

export interface PlatformCounts {
  organizations: number;
  active_organizations: number;
  suspended_organizations: number;
  candidates: number;
  applications: number;
  users: number;
  active_users: number;
  super_admins: number;
  open_jobs: number;
}

export interface PlatformErrorEntry {
  source: "audit" | "lifecycle";
  occurred_at: string;
  action: string;
  organization_id: string | null;
  organization_slug: string | null;
  reference: string | null;
  error: string | null;
}

export interface Overview {
  counts: PlatformCounts;
  lifecycle: LifecycleTotals;
  lifecycle_by_organization: OrganizationLifecycleTotals[];
  cleanup: CleanupSummary;
  jobs_failed: number;
  jobs_pending: number;
  email: EmailDiagnostics;
  connectivity: {
    database: "ok" | "unreachable";
    mongodb: "ok" | "unreachable" | "not_configured";
    redis: "not_deployed";
    maintenance_mode: boolean;
  };
  backup_state: BackupStatus["state"];
  latest_errors: PlatformErrorEntry[];
  latest_admin_activity: AuditEvent[];
}

export interface OrganizationOverview {
  stats: OrganizationStats;
  lifecycle: LifecycleTotals;
  settings: Setting[];
  email_sent_30d: number;
  email_failed_30d: number;
}
