/** Super Admin control center API (backend/app/api/v1/admin/*). Every call
 * is re-authorized server-side; nothing here is trusted for access control. */

import { apiClient } from "../../../lib/apiClient";
import type {
  AdminOrganization,
  AdminUser,
  AuditEvent,
  BackupStatus,
  CleanupRetry,
  DatabaseDiagnostics,
  EmailDiagnostics,
  FileCleanupTask,
  JobsDiagnostics,
  LegacyCandidate,
  LegacyRecords,
  LifecycleEvent,
  LifecycleIdentity,
  LifecycleIdentityDetail,
  LifecycleSearch,
  LifecycleTotals,
  OrganizationOverview,
  OrganizationStats,
  OrganizationStatus,
  Overview,
  PermissionChange,
  Role,
  Setting,
  StorageDiagnostics,
} from "../../../types/controlCenter";

const BASE = "/api/v1/admin";

/** `?a=1&b=x` from defined, non-empty values (arrays repeat the key). */
export function query(params: Record<string, string | number | boolean | string[] | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) value.forEach((v) => search.append(key, v));
    else search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

const org = (organizationId: string) => `${BASE}/organizations/${organizationId}`;

export const controlCenterApi = {
  overview: (token: string, range: { date_from?: string; date_to?: string } = {}) =>
    apiClient.get<Overview>(`${BASE}/overview${query(range)}`, token),

  // organizations
  directory: (token: string, params: { q?: string; status?: OrganizationStatus } = {}) =>
    apiClient.get<OrganizationStats[]>(`${BASE}/organizations/directory${query(params)}`, token),
  bySlug: (token: string, slug: string) =>
    apiClient.get<AdminOrganization>(`${BASE}/organizations/by-slug/${encodeURIComponent(slug)}`, token),
  recordSelection: (token: string, organizationId: string) =>
    apiClient.post<void>(`${org(organizationId)}/select`, undefined, token),
  setStatus: (token: string, organizationId: string, status: OrganizationStatus) =>
    apiClient.post<AdminOrganization>(`${org(organizationId)}/status`, { status }, token),
  organizationOverview: (token: string, organizationId: string) =>
    apiClient.get<OrganizationOverview>(`${org(organizationId)}/overview`, token),

  // lifecycle
  lifecycleTotals: (token: string, organizationId: string) =>
    apiClient.get<LifecycleTotals>(`${org(organizationId)}/lifecycle/totals`, token),
  searchIdentities: (token: string, organizationId: string, search: LifecycleSearch) =>
    apiClient.postPage<LifecycleIdentity>(`${org(organizationId)}/lifecycle/identities/search`, search, token),
  identity: (token: string, organizationId: string, identityId: string) =>
    apiClient.get<LifecycleIdentityDetail>(`${org(organizationId)}/lifecycle/identities/${identityId}`, token),
  grant: (token: string, organizationId: string, identityId: string) =>
    apiClient.post<PermissionChange>(`${org(organizationId)}/lifecycle/identities/${identityId}/grant`, undefined, token),
  revoke: (token: string, organizationId: string, identityId: string) =>
    apiClient.post<PermissionChange>(`${org(organizationId)}/lifecycle/identities/${identityId}/revoke`, undefined, token),
  events: (
    token: string,
    organizationId: string,
    params: { event_type?: string[]; outcome?: string; date_from?: string; date_to?: string; offset: number; limit: number },
  ) => apiClient.getPage<LifecycleEvent>(`${org(organizationId)}/lifecycle/events${query(params)}`, token),
  cleanupTasks: (token: string, organizationId: string, params: { status?: string; offset: number; limit: number }) =>
    apiClient.getPage<FileCleanupTask>(`${org(organizationId)}/lifecycle/cleanup-tasks${query(params)}`, token),
  retryCleanup: (token: string, organizationId: string, taskId: string) =>
    apiClient.post<CleanupRetry>(`${org(organizationId)}/lifecycle/cleanup-tasks/${taskId}/retry`, undefined, token),
  backfill: (token: string, organizationId: string) =>
    apiClient.post<{ created: number }>(`${org(organizationId)}/lifecycle/backfill`, undefined, token),
  legacyCandidates: (token: string, organizationId: string) =>
    apiClient.get<LegacyCandidate[]>(`${org(organizationId)}/lifecycle/legacy-candidates`, token),
  legacyGrant: (token: string, organizationId: string, candidateId: string) =>
    apiClient.post<PermissionChange>(
      `${org(organizationId)}/lifecycle/legacy-candidates/${candidateId}/grant`,
      undefined,
      token,
    ),
  legacyRevoke: (token: string, organizationId: string, candidateId: string) =>
    apiClient.post<PermissionChange>(
      `${org(organizationId)}/lifecycle/legacy-candidates/${candidateId}/revoke`,
      undefined,
      token,
    ),
  legacyRecords: (token: string, organizationId: string) =>
    apiClient.get<LegacyRecords>(`${org(organizationId)}/lifecycle/legacy-records`, token),

  // settings
  settings: (token: string, organizationId?: string) =>
    apiClient.get<Setting[]>(`${BASE}/settings${query({ organization_id: organizationId })}`, token),
  updateSetting: (token: string, key: string, value: boolean, organizationId: string | null) =>
    apiClient.put<Setting>(
      `${BASE}/settings/${encodeURIComponent(key)}`,
      { value, organization_id: organizationId },
      token,
    ),

  // users and roles
  users: (
    token: string,
    params: { q?: string; organization_id?: string; super_admins_only?: boolean; role?: string; is_active?: boolean; offset: number; limit: number },
  ) => apiClient.getPage<AdminUser>(`${BASE}/users${query(params)}`, token),
  setUserActive: (token: string, userId: string, active: boolean, reason?: string) =>
    apiClient.post<AdminUser>(`${BASE}/users/${userId}/status`, { active, reason: reason || null }, token),
  setUserRole: (token: string, userId: string, role: string) =>
    apiClient.put<AdminUser>(`${BASE}/users/${userId}/role`, { role }, token),
  roles: (token: string) => apiClient.get<Role[]>(`${BASE}/roles`, token),

  // audit
  audit: (
    token: string,
    params: { action?: string; actor?: string; organization_id?: string; outcome?: string; date_from?: string; date_to?: string; offset: number; limit: number },
  ) => apiClient.getPage<AuditEvent>(`${BASE}/audit${query(params)}`, token),
  auditActions: (token: string) => apiClient.get<string[]>(`${BASE}/audit/actions`, token),

  // diagnostics
  database: (token: string) => apiClient.get<DatabaseDiagnostics>(`${BASE}/system/database`, token),
  storage: (token: string, checkOrphans = false) =>
    apiClient.get<StorageDiagnostics>(`${BASE}/system/storage${query({ check_orphans: checkOrphans || undefined })}`, token),
  backups: (token: string) => apiClient.get<BackupStatus>(`${BASE}/system/backups`, token),
  jobs: (token: string) => apiClient.get<JobsDiagnostics>(`${BASE}/system/jobs`, token),
  runJob: (token: string, name: string) =>
    apiClient.post<JobsDiagnostics>(`${BASE}/system/jobs/${encodeURIComponent(name)}/run`, undefined, token),
  email: (token: string, params: { days?: number; organization_id?: string } = {}) =>
    apiClient.get<EmailDiagnostics>(`${BASE}/system/email${query(params)}`, token),
};
