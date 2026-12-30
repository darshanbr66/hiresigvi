import { apiClient } from "../../lib/apiClient";
import {
  appendSystemInfo,
  type ClientSystemInfo,
} from "./apply/systemInfo";
import type {
  ApplicantStatus,
  ApplicantStatusQuery,
  EmailVerificationConfirmed,
  EmailVerificationRequested,
  JobApplicationFormValues,
  PublicApplicationResult,
  PublicJobDetail,
  PublicJobSummary,
  PublicOrganizationSummary,
} from "../../types/careers";
import type {
  AnswerSubmission,
  MonitoringEventCreate,
  PublicInvitationView,
  PublicSubmissionResult,
} from "../../types/assessment";
import type {
  PublicCampusDriveApplicationResult,
  PublicCampusDriveResult,
} from "../../types/publicCampusDrive";
import type {
  ApplicantBackground,
  DraftAuth,
  DraftView,
  EducationDetails,
  QualificationOptions,
} from "../../types/applyFlow";
import type {
  ProgramDeclaration,
  PublicProgramApplicationResult,
  PublicProgramResult,
  PublicProgramSummary,
} from "../../types/program";

export function listOpenJobs(slug: string) {
  return apiClient.get<PublicJobSummary[]>(`/api/v1/public/organizations/${slug}/jobs`);
}

export function getOpenJob(slug: string, jobId: string) {
  return apiClient.get<PublicJobDetail>(`/api/v1/public/organizations/${slug}/jobs/${jobId}`);
}

export function getPublicOrganization(slug: string) {
  return apiClient.get<PublicOrganizationSummary>(`/api/v1/public/organizations/${slug}`);
}

/** `jobId`: the job being applied for, so a candidate who already applied
 * to it gets no code. */
export function requestEmailCode(slug: string, email: string, jobId?: string) {
  return apiClient.post<EmailVerificationRequested>(
    `/api/v1/public/organizations/${slug}/email-verification/request`,
    jobId ? { email, job_id: jobId } : { email },
  );
}

export function verifyEmailCode(slug: string, email: string, code: string, jobId?: string) {
  return apiClient.post<EmailVerificationConfirmed>(
    `/api/v1/public/organizations/${slug}/email-verification/verify`,
    jobId ? { email, code, job_id: jobId } : { email, code },
  );
}

/** The apply form's early check, before any code is sent: only a yes/no. */
export function checkApplicantStatus(slug: string, query: ApplicantStatusQuery) {
  return apiClient.post<ApplicantStatus>(
    `/api/v1/public/organizations/${slug}/applicant-status`,
    query,
  );
}

export function checkCampusApplicantStatus(token: string, query: ApplicantStatusQuery) {
  return apiClient.post<ApplicantStatus>(`/api/v1/public/campus-drive/${token}/applicant-status`, query);
}

/** The complete one-request application form — used by a recruitment
 * program (careers-site jobs and campus drives use the progressive,
 * draft-based flow below). */
function buildApplicationFormData(
  values: JobApplicationFormValues,
  resume: File,
  verificationToken: string,
  marksCard: File | null,
): FormData {
  const formData = new FormData();
  // Only non-empty values are sent — the backend treats an absent field as
  // "not provided", while an empty string would fail number/enum parsing.
  const append = (name: string, value: string) => {
    const trimmed = value.trim();
    if (trimmed) formData.append(name, trimmed);
  };

  append("full_name", values.full_name);
  append("email", values.email);
  formData.append("email_verification_token", verificationToken);
  append("phone", values.phone);
  append("date_of_birth", values.date_of_birth);
  append("place_of_birth", values.place_of_birth);
  for (const language of values.languages) append("languages", language);
  formData.append("candidate_type", values.candidate_type);
  if (values.candidate_type === "EXPERIENCED") {
    append("years_experience", values.years_experience);
    append("current_title", values.current_title);
    append("current_company", values.current_company);
    if (values.immediate_joiner) {
      formData.append("immediate_joiner", "true");
    } else {
      append("notice_period_days", values.notice_period_days);
    }
  }
  append("current_location", values.current_location);
  append("preferred_location", values.preferred_location);
  append("qualification", values.qualification);
  append("linkedin_url", values.linkedin_url);
  append("github_url", values.github_url);
  append("tenth_marks_percentage", values.tenth_marks_percentage);
  formData.append("resume", resume);
  if (marksCard) formData.append("tenth_marks_card", marksCard);
  return formData;
}

export function getAssessmentInvitation(token: string) {
  return apiClient.get<PublicInvitationView>(`/api/v1/public/assessment/${token}`);
}

export function startAssessment(token: string) {
  return apiClient.post<PublicInvitationView>(`/api/v1/public/assessment/${token}/start`);
}

export function submitAssessment(token: string, answers: AnswerSubmission[]) {
  return apiClient.post<PublicSubmissionResult>(`/api/v1/public/assessment/${token}/submit`, {
    answers,
  });
}

export function sendMonitoringEvents(token: string, events: MonitoringEventCreate[]) {
  return apiClient.post<void>(`/api/v1/public/assessment/${token}/events`, { events });
}

export function getCampusDriveByToken(token: string) {
  return apiClient.get<PublicCampusDriveResult>(`/api/v1/public/campus-drive/${token}`);
}

export function requestCampusEmailCode(token: string, email: string) {
  return apiClient.post<EmailVerificationRequested>(
    `/api/v1/public/campus-drive/${token}/email-verification/request`,
    { email },
  );
}

export function verifyCampusEmailCode(token: string, email: string, code: string) {
  return apiClient.post<EmailVerificationConfirmed>(
    `/api/v1/public/campus-drive/${token}/email-verification/verify`,
    { email, code },
  );
}

// --- Recruitment programs (same identity rules as the careers site) ---

export function listPublicPrograms(slug: string) {
  return apiClient.get<PublicProgramSummary[]>(`/api/v1/public/organizations/${slug}/programs`);
}

export function getPublicProgram(programId: string) {
  return apiClient.get<PublicProgramResult>(`/api/v1/public/programs/${programId}`);
}

export function checkProgramApplicantStatus(programId: string, query: ApplicantStatusQuery) {
  return apiClient.post<ApplicantStatus>(`/api/v1/public/programs/${programId}/applicant-status`, query);
}

export function requestProgramEmailCode(programId: string, email: string) {
  return apiClient.post<EmailVerificationRequested>(
    `/api/v1/public/programs/${programId}/email-verification/request`,
    { email },
  );
}

export function verifyProgramEmailCode(programId: string, email: string, code: string) {
  return apiClient.post<EmailVerificationConfirmed>(
    `/api/v1/public/programs/${programId}/email-verification/verify`,
    { email, code },
  );
}

/** The careers-site form plus the program's education declaration and
 * terms acceptance. Returned in the careers-site result shape so the same
 * confirmation screen is shown. */
export async function applyToProgram(
  programId: string,
  values: JobApplicationFormValues,
  resume: File,
  verificationToken: string,
  marksCard: File | null,
  declaration: ProgramDeclaration,
  systemInfo: ClientSystemInfo | null = null,
): Promise<PublicApplicationResult> {
  const formData = buildApplicationFormData(values, resume, verificationToken, marksCard);
  appendSystemInfo(formData, systemInfo);
  formData.append("education_level", declaration.education_level);
  if (declaration.study_year.trim()) formData.append("study_year", declaration.study_year.trim());
  formData.append("specialization", declaration.specialization.trim());
  if (declaration.institution_id) {
    formData.append("institution_id", declaration.institution_id);
  } else if (declaration.institution_name.trim()) {
    formData.append("institution_name", declaration.institution_name.trim());
  }
  if (declaration.expected_completion_date) {
    formData.append("expected_completion_date", declaration.expected_completion_date);
  }
  if (declaration.cgpa.trim()) formData.append("cgpa", declaration.cgpa.trim());
  if (declaration.percentage_score.trim()) {
    formData.append("percentage_score", declaration.percentage_score.trim());
  }
  formData.append("terms_version", declaration.terms_version);
  formData.append("terms_accepted", declaration.terms_accepted ? "true" : "false");
  const result = await apiClient.postForm<PublicProgramApplicationResult>(
    `/api/v1/public/programs/${programId}/apply`,
    formData,
  );
  return {
    id: result.id,
    job_title: result.program_title,
    candidate_email: result.candidate_email,
    confirmation_email_sent: result.confirmation_email_sent,
    confirmation_email_status: result.confirmation_email_status,
    careers_contact_email: result.careers_contact_email,
    submitted_at: result.submitted_at,
  };
}

// --- Internships: one page, one request ---

/** Whether the internship form can use this marksheet; refused with a
 * `marksheet_*` error otherwise. The submission checks it again. */
export function checkInternshipMarksheet(slug: string, jobId: string, auth: DraftAuth, marksheet: File) {
  const formData = new FormData();
  formData.append("email", auth.email);
  formData.append("email_verification_token", auth.email_verification_token);
  formData.append("marksheet", marksheet);
  return apiClient.postForm<{ accepted: boolean }>(
    `/api/v1/public/organizations/${slug}/jobs/${jobId}/internship-application/marksheet-check`,
    formData,
  );
}

/** The internship application: contact details, the verified email's token,
 * the resume and the marksheet. Nothing else is asked or sent (apart from the browser
 * details every careers-site application records). */
export function applyForInternship(
  slug: string,
  jobId: string,
  applicant: { full_name: string; phone: string } & DraftAuth,
  files: { resume: File; marksheet: File },
  onProgress: (fraction: number) => void,
  systemInfo: ClientSystemInfo | null = null,
) {
  const formData = new FormData();
  formData.append("full_name", applicant.full_name);
  formData.append("email", applicant.email);
  formData.append("email_verification_token", applicant.email_verification_token);
  formData.append("phone", applicant.phone);
  formData.append("resume", files.resume);
  formData.append("marksheet", files.marksheet);
  appendSystemInfo(formData, systemInfo);
  return apiClient.postFormWithProgress<PublicApplicationResult>(
    `/api/v1/public/organizations/${slug}/jobs/${jobId}/internship-application`,
    formData,
    onProgress,
  );
}

// --- Progressive apply flow (careers-site jobs and campus drive links) ---
// `base` is the job's or the drive's public path (applyFlowBase). Every draft
// call carries the email + the verification token; the server, not the
// browser, decides what is verified.

export function applyFlowBase(
  target: { slug: string; jobId: string } | { campusToken: string },
): string {
  return "campusToken" in target
    ? `/api/v1/public/campus-drive/${target.campusToken}`
    : `/api/v1/public/organizations/${target.slug}/jobs/${target.jobId}`;
}

export function getQualificationOptions(base: string) {
  return apiClient.get<QualificationOptions>(`${base}/qualification-options`);
}

export function startApplicationDraft(base: string, auth: DraftAuth, fullName: string, phone: string) {
  return apiClient.post<DraftView>(`${base}/apply/draft`, { ...auth, full_name: fullName, phone });
}

export function saveDraftBackground(base: string, auth: DraftAuth, background: ApplicantBackground) {
  return apiClient.put<DraftView>(`${base}/apply/draft/background`, { ...auth, background });
}

export function saveDraftEducation(base: string, auth: DraftAuth, education: EducationDetails) {
  return apiClient.put<DraftView>(`${base}/apply/draft/education`, { ...auth, education });
}

export function uploadAcademicDocument(
  base: string,
  auth: DraftAuth,
  file: File,
  onProgress: (fraction: number) => void,
) {
  const formData = new FormData();
  formData.append("email", auth.email);
  formData.append("email_verification_token", auth.email_verification_token);
  formData.append("document", file);
  return apiClient.postFormWithProgress<DraftView>(
    `${base}/apply/draft/education/document`,
    formData,
    onProgress,
  );
}

export function recheckAcademicDocument(base: string, auth: DraftAuth) {
  return apiClient.post<DraftView>(`${base}/apply/draft/education/recheck`, auth);
}

export function requestEducationManualReview(base: string, auth: DraftAuth) {
  return apiClient.post<DraftView>(`${base}/apply/draft/education/manual-review`, auth);
}

/** Step 6: the resume (and optional 10th marks card), plus where the
 * candidate is applying from — everything else comes from the draft the
 * server holds. */
export function submitApplicationDraft(
  base: string,
  auth: DraftAuth,
  resume: File,
  marksCard: File | null,
  onProgress: (fraction: number) => void,
  systemInfo: ClientSystemInfo | null = null,
) {
  const formData = new FormData();
  formData.append("email", auth.email);
  formData.append("email_verification_token", auth.email_verification_token);
  formData.append("resume", resume);
  if (marksCard) formData.append("tenth_marks_card", marksCard);
  appendSystemInfo(formData, systemInfo);
  return apiClient.postFormWithProgress<PublicApplicationResult | PublicCampusDriveApplicationResult>(
    `${base}/apply`,
    formData,
    onProgress,
  );
}
