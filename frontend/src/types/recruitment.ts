/**
 * Mirrors backend/app/schemas/{job,candidate,application}.py (Phase 3).
 */

import type { ScreeningRunResponse } from "./screening";

export type JobStatus = "DRAFT" | "OPEN" | "ON_HOLD" | "CLOSED" | "WITHDRAWN";

export const JOB_STATUSES: JobStatus[] = ["DRAFT", "OPEN", "ON_HOLD", "CLOSED", "WITHDRAWN"];

/** Mirrors app/models/job.py::EmploymentType. */
export type EmploymentType = "INTERNSHIP" | "PART_TIME" | "FULL_TIME";

export const EMPLOYMENT_TYPES: EmploymentType[] = ["INTERNSHIP", "PART_TIME", "FULL_TIME"];

export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  INTERNSHIP: "Internship",
  PART_TIME: "Part-time",
  FULL_TIME: "Full-time",
};

export type WorkMode = "ON_SITE" | "HYBRID" | "REMOTE";

export const WORK_MODE_LABELS: Record<WorkMode, string> = {
  ON_SITE: "On-site",
  HYBRID: "Hybrid",
  REMOTE: "Remote",
};

export type CompensationPeriod = "HOURLY" | "MONTHLY" | "ANNUAL";

export const COMPENSATION_PERIOD_LABELS: Record<CompensationPeriod, string> = {
  HOURLY: "per hour",
  MONTHLY: "per month",
  ANNUAL: "per year",
};

/** The optional, type-specific job details (backend/app/schemas/job.py::
 * _EmploymentDetails). Money is a decimal string, as the API sends it. */
export interface EmploymentDetails {
  work_mode: WorkMode | null;
  duration_months: number | null;
  is_paid: boolean | null;
  compensation_min: string | null;
  compensation_max: string | null;
  compensation_currency: string | null;
  compensation_period: CompensationPeriod | null;
  hours_per_week: number | null;
  work_schedule: string | null;
  min_experience_years: number | null;
  max_experience_years: number | null;
  eligibility_criteria: string | null;
  conversion_to_full_time: boolean | null;
  expected_joining_date: string | null;
  employment_terms: string | null;
}

export type EmploymentDetailField = keyof EmploymentDetails;

const COMMON_TYPE_FIELDS: EmploymentDetailField[] = [
  "work_mode",
  "compensation_min",
  "compensation_max",
  "compensation_currency",
  "compensation_period",
  "eligibility_criteria",
];

/** Mirrors app/models/job.py::EMPLOYMENT_TYPE_FIELDS — which details apply
 * to each type. The server rejects a value outside the type's set. */
export const EMPLOYMENT_TYPE_FIELDS: Record<EmploymentType, EmploymentDetailField[]> = {
  INTERNSHIP: [...COMMON_TYPE_FIELDS, "duration_months", "is_paid", "conversion_to_full_time"],
  PART_TIME: [
    ...COMMON_TYPE_FIELDS,
    "duration_months",
    "hours_per_week",
    "work_schedule",
    "min_experience_years",
    "max_experience_years",
    "employment_terms",
  ],
  FULL_TIME: [
    ...COMMON_TYPE_FIELDS,
    "min_experience_years",
    "max_experience_years",
    "expected_joining_date",
    "employment_terms",
  ],
};

export interface JobResponse extends Partial<EmploymentDetails> {
  id: string;
  organization_id: string;
  title: string;
  department: string | null;
  location: string | null;
  /** null only for a recruitment program's carrier job. */
  employment_type: EmploymentType | null;
  description: string;
  description_visible: boolean;
  status: JobStatus;
  openings_count: number;
  created_by: string;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface JobDeleteRequest {
  reason: string;
}

export interface JobCreateRequest extends Partial<EmploymentDetails> {
  title: string;
  department?: string | null;
  location?: string | null;
  employment_type?: EmploymentType;
  description: string;
  description_visible?: boolean;
  openings_count?: number;
}

export interface JobUpdateRequest extends Partial<EmploymentDetails> {
  title?: string;
  department?: string | null;
  location?: string | null;
  /** Can be changed, never cleared. */
  employment_type?: EmploymentType;
  description?: string;
  description_visible?: boolean;
  openings_count?: number;
  status?: JobStatus;
}

export type CandidateSource = "PORTAL" | "RECRUITER_ADDED" | "CAMPUS_IMPORT" | "REFERRAL" | "OTHER";

export type CandidateType = "FRESHER" | "EXPERIENCED";

export interface CandidateResponse {
  id: string;
  organization_id: string;
  email: string;
  full_name: string;
  phone: string | null;
  location: string | null;
  current_title: string | null;
  current_company: string | null;
  preferred_location: string | null;
  years_experience: number | null;
  candidate_type: CandidateType | null;
  notice_period_days: number | null;
  immediate_joiner: boolean | null;
  qualification: string | null;
  linkedin_url: string | null;
  github_url: string | null;
  date_of_birth: string | null;
  place_of_birth: string | null;
  languages: string[];
  /** Set when the candidate verified their email with a one-time code. */
  email_verified_at: string | null;
  source: CandidateSource;
  is_active: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

/** A row of GET /recruiter/candidates: the profile plus the skills
 * extracted from the candidate's current resume (empty when none). */
export interface CandidateListItem extends CandidateResponse {
  skills: string[];
}

/** One page of GET /recruiter/candidates?page=…; `total` counts every
 * candidate matching the search. */
export interface CandidateListPage {
  items: CandidateListItem[];
  total: number;
  page: number;
  page_size: number;
}

export interface CandidateCreateRequest {
  email: string;
  full_name: string;
  phone?: string | null;
  location?: string | null;
  current_title?: string | null;
  years_experience?: number | null;
}

export type ApplicationStatus =
  | "APPLIED"
  | "AI_SCREENED_OUT"
  | "UNDER_REVIEW"
  | "SCREENING"
  | "ASSESSMENT_INVITED"
  | "ASSESSMENT_STARTED"
  | "ASSESSMENT_COMPLETED"
  | "SHORTLISTED"
  | "INTERVIEW"
  | "SELECTED"
  | "REJECTED"
  | "HIRED";

export const APPLICATION_STATUSES: ApplicationStatus[] = [
  "APPLIED",
  "AI_SCREENED_OUT",
  "UNDER_REVIEW",
  "SCREENING",
  "ASSESSMENT_INVITED",
  "ASSESSMENT_STARTED",
  "ASSESSMENT_COMPLETED",
  "SHORTLISTED",
  "INTERVIEW",
  "SELECTED",
  "REJECTED",
  "HIRED",
];

/** Mirrors app/workflows/application_workflow.py's TRANSITIONS table, minus
 * what a person can't pick from a status menu: AI_SCREENED_OUT is set only
 * by the automatic screening, and leaving it for review is the dedicated
 * "Override AI decision" action (reason required), not a plain status move. */
export const APPLICATION_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  APPLIED: ["UNDER_REVIEW", "REJECTED"],
  AI_SCREENED_OUT: ["REJECTED"],
  UNDER_REVIEW: ["SCREENING", "REJECTED"],
  SCREENING: ["ASSESSMENT_INVITED", "SHORTLISTED", "REJECTED"],
  ASSESSMENT_INVITED: ["ASSESSMENT_STARTED", "REJECTED"],
  ASSESSMENT_STARTED: ["ASSESSMENT_COMPLETED", "REJECTED"],
  ASSESSMENT_COMPLETED: ["SHORTLISTED", "REJECTED"],
  SHORTLISTED: ["INTERVIEW", "REJECTED"],
  INTERVIEW: ["SELECTED", "REJECTED"],
  SELECTED: ["HIRED"],
  REJECTED: [],
  HIRED: [],
};

export interface ApplicationResponse {
  id: string;
  organization_id: string;
  candidate_id: string;
  candidate_full_name: string;
  candidate_email: string;
  candidate_phone: string | null;
  job_id: string;
  job_title: string;
  campus_drive_id: string | null;
  status: ApplicationStatus;
  source: string;
  applied_at: string;
  created_at: string;
  updated_at: string;
  resume_id: string | null;
  resume_filename: string | null;
  deleted_at: string | null;
  /** The academic-document check of a self-service application: VERIFIED,
   * MANUAL_REVIEW (HR reviews the document), or null (no check made). */
  education_verification_status?: "VERIFIED" | "MANUAL_REVIEW" | null;
  /** The job's qualification requirements were ambiguous at submission. */
  eligibility_review_required?: boolean;
  /** How the submission location was (or wasn't) obtained; null = not
   * recorded (staff-added, imported, or before capture existed). Not the
   * candidate's profile location. */
  submission_location_status?: SubmissionLocationStatus | null;
  /** Approximate, from the client's IP address (never exposed): where the
   * IP is registered, not where the candidate is. */
  submission_city?: string | null;
  submission_state?: string | null;
  submission_country?: string | null;
  submission_latitude?: number | null;
  submission_longitude?: number | null;
  /** As the candidate's browser reported it; unverified. */
  submission_system_info?: SubmissionSystemInfo | null;
}

/** How an application's submission location was (or wasn't) obtained. */
export type SubmissionLocationStatus =
  | "RESOLVED"
  | "NOT_FOUND"
  | "NO_CLIENT_IP"
  | "UNAVAILABLE"
  | "LEGACY_BROWSER_GPS";

/** Browser/device details of a submission; every field optional. */
export interface SubmissionSystemInfo {
  operating_system?: string | null;
  browser_name?: string | null;
  browser_version?: string | null;
  device_type?: "desktop" | "mobile" | "tablet" | string | null;
  screen_resolution?: string | null;
  browser_language?: string | null;
  timezone?: string | null;
  cpu_cores?: number | null;
  device_memory_gb?: number | null;
}

/** GET /recruiter/applications/{id}/education — the uploaded academic
 * document and every AI consistency check of it (advisory only). */
export interface ApplicationEducation {
  education_verification_status: "VERIFIED" | "MANUAL_REVIEW" | null;
  eligibility_review_required: boolean;
  /** The candidate profile's qualification text (shared across applications). */
  qualification: string | null;
  /** This application's Education-step selections, as labels — null for
   * applications submitted before they were recorded. */
  highest_qualification: string | null;
  specialization_category: string | null;
  specialization: string | null;
  /** The job's fields of study as recorded at submission; whether the JD
   * made them mandatory; the one the specialization matched. */
  job_fields_of_study: string[];
  job_field_mandatory: boolean;
  matched_field_of_study: string | null;
  /** Why HR is asked to check eligibility (empty for older flags). */
  eligibility_review_reasons: string[];
  institution: string | null;
  qualification_year: number | null;
  document: { filename: string; content_type: string; size_bytes: number; uploaded_at: string } | null;
  /** Why the document needs manual verification (plain language from the
   * latest check's outcome); null when AI verified or not uploaded. */
  manual_review_reason: string | null;
  checks: {
    outcome: "MATCH" | "MISMATCH" | "UNCLEAR" | "FAILED";
    reason_code: string;
    confidence: number | null;
    candidate_message: string;
    /** What the document was checked against (labels). */
    selected_qualification: string | null;
    selected_specialization_category: string | null;
    selected_specialization: string | null;
    document_type: string | null;
    detected_level: string | null;
    degree_text: string | null;
    branch_text: string | null;
    institution_text: string | null;
    name_on_document: string | null;
    notes: string | null;
    provider: string | null;
    model: string | null;
    created_at: string;
  }[];
}

export type EducationDocumentKind = "academic-document" | "tenth-marks-card";

/** One education document on an application — metadata only; the file is
 * fetched through the authorized download endpoint. */
export interface EducationDocument {
  kind: EducationDocumentKind;
  label: string;
  description: string;
  required: boolean;
  /** The application has a record of this document. */
  uploaded: boolean;
  /** Its file can be read from storage right now. */
  available: boolean;
  filename: string | null;
  content_type: string | null;
  size_bytes: number | null;
  uploaded_at: string | null;
  /** Academic document only; null for the (never checked) 10th marks card. */
  verification: DocumentVerification | null;
  /** Why manual verification is required (plain language), else null. */
  verification_reason: string | null;
}

/** Where the academic document's verification stands. */
export type DocumentVerification =
  | "AI_VERIFIED"
  | "MANUAL_VERIFICATION_REQUIRED"
  | "NOT_UPLOADED"
  /** An internship's marksheet: only its document type was recognized. */
  | "MARKSHEET_IDENTIFIED";

export interface EducationDocumentsResponse {
  documents: EducationDocument[];
}

export interface ApplicationCreateRequest {
  candidate_id: string;
  job_id: string;
}

export type ApplicationSource =
  | "PORTAL"
  | "RECRUITER_ADDED"
  | "CAMPUS_IMPORT"
  | "REFERRAL"
  | "OTHER"
  | "HR_MATCH";

/** Mirrors backend/app/schemas/candidate_history.py. */
export interface CandidateApplicationHistory {
  application_id: string;
  job_id: string;
  job_title: string;
  source: ApplicationSource;
  status: ApplicationStatus;
  applied_at: string;
  /** The candidate's own self-service application (vs. an HR match). */
  is_original: boolean;
  deleted_at: string | null;
  screenings: ScreeningRunResponse[];
}

export interface CandidateTimelineEntry {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  actor_name: string | null;
  description: string | null;
  reason: string | null;
  created_at: string;
}

export interface CandidateHistoryResponse {
  candidate_id: string;
  applications: CandidateApplicationHistory[];
  timeline: CandidateTimelineEntry[];
}

export interface ApplicationDeleteRequest {
  reason: string;
}

/** Mirrors backend/app/schemas/candidate.py § DeletionResultResponse — what a
 * candidate or application delete permanently removed. `candidate_deleted`
 * is true for a candidate delete, and for an application delete when it was
 * the candidate's only application. */
export interface DeletionResultResponse {
  candidate_id: string;
  candidate_deleted: boolean;
  deleted_application_ids: string[];
}


/** Mirrors backend/app/schemas/candidate.py § ReapplyGrantResponse — a
 * single-use grant from the earlier "Allow Reapply" action. No longer
 * issued, but one still open is honoured and shown. */
export interface ReapplyGrantResponse {
  id: string;
  candidate_id: string;
  granted_by_user_id: string | null;
  granted_by_name: string | null;
  reason: string;
  created_at: string;
  used_at: string | null;
  used_by_application_id: string | null;
}

/** When the candidate may self-apply again. `eligible_from`/
 * `last_self_applied_at` are null for someone with no self-service
 * history, who is never restricted. */
export interface ReapplyStatusResponse {
  candidate_id: string;
  cooldown_months: number;
  last_self_applied_at: string | null;
  eligible_from: string | null;
  can_self_apply_now: boolean;
  open_grant: ReapplyGrantResponse | null;
}

/** One match in HR's "Reapply Permission" lookup (backend:
 * ReapplySearchResult). `can_self_apply_now` false = still inside the
 * reapply window, so the grant is on offer. */
export interface ReapplySearchResult {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  last_self_applied_at: string | null;
  eligible_from: string | null;
  can_self_apply_now: boolean;
}

export interface ReapplyPermissionGrantedResponse {
  candidate_id: string;
  full_name: string;
  email: string;
  cleared_application_count: number;
}

/** Result of HR adding a resume + applying role for a candidate.
 * `attached_to_existing` = the resume filled in a resume-less application
 * this candidate already had for that role, rather than creating one. */
export interface HrApplicationWithResumeResponse {
  application: ApplicationResponse;
  screening: ScreeningRunResponse | null;
  attached_to_existing: boolean;
}
