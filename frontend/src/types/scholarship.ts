/**
 * Scholarships — an independent module (docs/scholarships.md), separate from
 * recruitment programs. Mirrors backend/app/schemas/scholarship.py.
 *
 * `EducationLevel` is the platform's candidate education level (the same
 * backend enum the Candidate record uses); its type and labels are only
 * read from types/program.ts, nothing of the Programs module is used.
 */
import type { EducationLevel } from "./program";

export type { EducationLevel };
export { EDUCATION_LEVEL_LABELS } from "./program";

export type ScholarshipStatus = "DRAFT" | "PUBLISHED" | "CLOSED" | "ARCHIVED";
export type AwardFrequency = "ONE_TIME" | "MONTHLY" | "QUARTERLY" | "PER_SEMESTER" | "ANNUALLY";
export type ScholarshipApplicationStatus =
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "SHORTLISTED"
  | "SELECTED"
  | "NOT_SELECTED";
/** What the public page shows, computed by the server. */
export type ScholarshipAvailability = "OPEN" | "OPENING_SOON" | "CLOSED";

export const SCHOLARSHIP_STATUS_LABELS: Record<ScholarshipStatus, string> = {
  DRAFT: "Draft",
  PUBLISHED: "Published",
  CLOSED: "Closed",
  ARCHIVED: "Archived",
};

export const AWARD_FREQUENCY_LABELS: Record<AwardFrequency, string> = {
  ONE_TIME: "One-time",
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
  PER_SEMESTER: "Per semester",
  ANNUALLY: "Annually",
};

/** "Up to ₹1,50,000 per year" — the amount is per award period. */
export const AWARD_PERIOD_SUFFIX: Record<AwardFrequency, string> = {
  ONE_TIME: "one-time",
  MONTHLY: "per month",
  QUARTERLY: "per quarter",
  PER_SEMESTER: "per semester",
  ANNUALLY: "per year",
};

export const APPLICATION_STATUS_LABELS: Record<ScholarshipApplicationStatus, string> = {
  SUBMITTED: "Submitted",
  UNDER_REVIEW: "Under review",
  SHORTLISTED: "Shortlisted",
  SELECTED: "Selected",
  NOT_SELECTED: "Not selected",
};

export const AVAILABILITY_LABELS: Record<ScholarshipAvailability, string> = {
  OPEN: "Open",
  OPENING_SOON: "Opening soon",
  CLOSED: "Closed",
};

/** The HR form — exactly the approved fields. */
export interface ScholarshipFields {
  title?: string | null;
  description?: string | null;
  eligible_education_levels?: EducationLevel[] | null;
  eligible_study_years?: number[] | null;
  max_amount?: string | null;
  currency?: string | null;
  award_frequency?: AwardFrequency | null;
  opens_at?: string | null;
  closes_at?: string | null;
  terms?: string | null;
}

export interface ScholarshipResponse {
  id: string;
  title: string;
  description: string;
  eligible_education_levels: EducationLevel[];
  eligible_study_years: number[];
  max_amount: string | null;
  currency: string | null;
  award_frequency: AwardFrequency | null;
  opens_at: string | null;
  closes_at: string | null;
  terms: string | null;
  terms_version: number;
  status: ScholarshipStatus;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  publication_problems: string[];
  accepting_applications: boolean;
  application_count: number;
}

export interface ScholarshipSummary {
  id: string;
  title: string;
  status: ScholarshipStatus;
  max_amount: string | null;
  currency: string | null;
  award_frequency: AwardFrequency | null;
  opens_at: string | null;
  closes_at: string | null;
  accepting_applications: boolean;
  application_count: number;
  created_at: string;
}

export interface ScholarshipApplicationSummary {
  id: string;
  scholarship_id: string;
  candidate_id: string;
  status: ScholarshipApplicationStatus;
  full_name: string;
  email: string;
  phone: string;
  education_level: EducationLevel;
  study_year: number;
  institution_name: string;
  specialization: string;
  terms_version_accepted: number;
  submitted_at: string;
  /** Only ever set for an Org Admin. */
  deleted_at?: string | null;
}

export interface ScholarshipApplicationDetail extends ScholarshipApplicationSummary {
  terms_text_accepted: string;
  terms_accepted_at: string;
  email_verified_at: string;
  resume_filename: string;
  resume_content_type: string;
  resume_size_bytes: number;
  status_changed_at: string | null;
  status_changed_by_name: string | null;
  review_note: string | null;
}

// --- public (candidate-facing) ---

export interface PublicScholarshipSummary {
  id: string;
  title: string;
  description: string;
  eligible_education_levels: EducationLevel[];
  eligible_study_years: number[];
  max_amount: string | null;
  currency: string | null;
  award_frequency: AwardFrequency | null;
  opens_at: string | null;
  closes_at: string | null;
  terms: string | null;
  accepting_applications: boolean;
  availability: ScholarshipAvailability;
}

export interface PublicScholarshipView extends PublicScholarshipSummary {
  terms_version: number;
  not_accepting_reason: string | null;
  organization_name: string;
  organization_slug: string;
  careers_contact_email: string | null;
}

export interface ScholarshipEmailVerified {
  verification_token: string;
  expires_at: string;
}

/** The applicant's answers; `resume` travels as the multipart file. */
export interface ScholarshipApplicantDeclaration {
  full_name: string;
  email: string;
  phone: string;
  education_level: EducationLevel;
  study_year: number;
  institution_name: string;
  specialization: string;
  terms_version: number;
  terms_accepted: boolean;
  verification_token: string;
}

export interface PublicScholarshipApplicationResult {
  id: string;
  scholarship_title: string;
  submitted_at: string;
  tracking_token: string;
  confirmation_email_status: "SENT" | "FAILED" | "UNCERTAIN";
  careers_contact_email: string | null;
}

/** What the applicant sees: SHORTLISTED is internal and arrives as UNDER_REVIEW. */
export interface PublicScholarshipApplicationStatus {
  scholarship_id: string;
  scholarship_title: string;
  organization_name: string;
  organization_slug: string;
  applicant_name: string;
  status: ScholarshipApplicationStatus;
  submitted_at: string;
  terms_version_accepted: number;
  careers_contact_email: string | null;
}

export interface ScholarshipTrackingLink {
  scholarship_id: string;
  scholarship_title: string;
  tracking_token: string;
}
