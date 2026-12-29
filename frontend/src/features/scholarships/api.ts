/**
 * Scholarships API — recruiter (CMS + review) and public (landing page,
 * apply, tracking). Independent of the Programs module's endpoints.
 */
import { apiClient } from "../../lib/apiClient";
import type { EmailVerificationRequested } from "../../types/careers";
import type {
  PublicScholarshipApplicationResult,
  PublicScholarshipApplicationStatus,
  PublicScholarshipSummary,
  PublicScholarshipView,
  ScholarshipApplicantDeclaration,
  ScholarshipApplicationDetail,
  ScholarshipApplicationStatus,
  ScholarshipApplicationSummary,
  ScholarshipEmailVerified,
  ScholarshipFields,
  ScholarshipResponse,
  ScholarshipStatus,
  ScholarshipSummary,
  ScholarshipTrackingLink,
} from "../../types/scholarship";

// --- recruiter ---

const HR = "/api/v1/recruiter/scholarships";

export function listScholarships(token: string, status?: ScholarshipStatus) {
  return apiClient.get<ScholarshipSummary[]>(status ? `${HR}?status=${status}` : HR, token);
}

export function getScholarship(id: string, token: string) {
  return apiClient.get<ScholarshipResponse>(`${HR}/${id}`, token);
}

export function createScholarship(payload: ScholarshipFields, token: string) {
  return apiClient.post<ScholarshipResponse>(HR, payload, token);
}

export function updateScholarship(id: string, payload: ScholarshipFields, token: string) {
  return apiClient.patch<ScholarshipResponse>(`${HR}/${id}`, payload, token);
}

/** Permanent deletion. The server refuses (409, with the reasons) a
 * scholarship that is published or that anyone has applied to. */
export function deleteScholarship(id: string, token: string) {
  return apiClient.delete(`${HR}/${id}`, token);
}

export function changeScholarshipStatus(id: string, status: ScholarshipStatus, token: string) {
  return apiClient.post<ScholarshipResponse>(`${HR}/${id}/status`, { status }, token);
}

export function listScholarshipApplications(
  id: string,
  token: string,
  status?: ScholarshipApplicationStatus,
  /** The deleted applications instead (Org Admin only). */
  deleted = false,
) {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (deleted) params.set("deleted", "true");
  const search = params.toString();
  const path = `${HR}/${id}/applications`;
  return apiClient.get<ScholarshipApplicationSummary[]>(search ? `${path}?${search}` : path, token);
}

/** Takes an application out of the applicant list. */
export function deleteScholarshipApplication(id: string, applicationId: string, token: string) {
  return apiClient.delete(`${HR}/${id}/applications/${applicationId}`, token);
}

/** Permanent deletion (Org Admin only). The server refuses (409, with the
 * reason) an application that must be kept. */
export function purgeScholarshipApplication(id: string, applicationId: string, token: string) {
  return apiClient.delete(`${HR}/${id}/applications/${applicationId}/permanent`, token);
}

export function getScholarshipApplication(id: string, applicationId: string, token: string) {
  return apiClient.get<ScholarshipApplicationDetail>(`${HR}/${id}/applications/${applicationId}`, token);
}

/** An application by id alone — where an in-app notification links. */
export function findScholarshipApplication(applicationId: string, token: string) {
  return apiClient.get<ScholarshipApplicationDetail>(`${HR}/applications/${applicationId}`, token);
}

export function changeScholarshipApplicationStatus(
  id: string,
  applicationId: string,
  payload: { status: ScholarshipApplicationStatus; note?: string | null },
  token: string,
) {
  return apiClient.post<ScholarshipApplicationDetail>(
    `${HR}/${id}/applications/${applicationId}/status`,
    payload,
    token,
  );
}

export function downloadScholarshipResume(id: string, applicationId: string, token: string) {
  return apiClient.getBlob(`${HR}/${id}/applications/${applicationId}/resume`, token);
}

// --- public ---

const PUBLIC = "/api/v1/public";

export function listPublicScholarships(slug: string) {
  return apiClient.get<PublicScholarshipSummary[]>(
    `${PUBLIC}/organizations/${encodeURIComponent(slug)}/scholarships`,
  );
}

export function getPublicScholarship(id: string) {
  return apiClient.get<PublicScholarshipView>(`${PUBLIC}/scholarships/${id}`);
}

export function requestScholarshipEmailCode(id: string, email: string) {
  return apiClient.post<EmailVerificationRequested>(
    `${PUBLIC}/scholarships/${id}/email-verification/request`,
    { email },
  );
}

export function verifyScholarshipEmailCode(id: string, email: string, code: string) {
  return apiClient.post<ScholarshipEmailVerified>(
    `${PUBLIC}/scholarships/${id}/email-verification/verify`,
    { email, code },
  );
}

export function applyForScholarship(
  id: string,
  declaration: ScholarshipApplicantDeclaration,
  resume: File,
  onProgress: (fraction: number) => void,
) {
  const form = new FormData();
  for (const [key, value] of Object.entries(declaration)) form.append(key, String(value));
  form.append("resume", resume);
  return apiClient.postFormWithProgress<PublicScholarshipApplicationResult>(
    `${PUBLIC}/scholarships/${id}/apply`,
    form,
    onProgress,
  );
}

export function getScholarshipApplicationStatus(token: string) {
  return apiClient.get<PublicScholarshipApplicationStatus>(
    `${PUBLIC}/scholarship-applications/${encodeURIComponent(token)}`,
  );
}

/** Always answers 202 with no body (whether the address applied is never
 * revealed). The shared client parses every non-204 body as JSON, so the
 * empty body's parse failure is the expected success here; API errors
 * (ApiError: rate limit, network) still propagate. */
export async function requestTrackingLinkCode(slug: string, email: string): Promise<void> {
  try {
    await apiClient.post<unknown>(
      `${PUBLIC}/organizations/${encodeURIComponent(slug)}/scholarship-applications/tracking-links/request`,
      { email },
    );
  } catch (err) {
    if (err instanceof SyntaxError) return;
    throw err;
  }
}

export function verifyTrackingLinkCode(slug: string, email: string, code: string) {
  return apiClient.post<{ links: ScholarshipTrackingLink[] }>(
    `${PUBLIC}/organizations/${encodeURIComponent(slug)}/scholarship-applications/tracking-links/verify`,
    { email, code },
  );
}
