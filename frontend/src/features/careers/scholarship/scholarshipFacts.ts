/**
 * Wording for the scholarship landing page, derived only from what HR
 * published (PublicScholarshipSummary) — nothing here invents eligibility,
 * dates or benefits.
 */
import { EDUCATION_LEVEL_LABELS, type PublicScholarshipSummary } from "../../../types/scholarship";
import { formatDate } from "../../scholarships/format";
import { MAX_RESUME_MB } from "../apply/validation";

/** What the application form asks for — the fields of ScholarshipApplyPage,
 * in its order. Kept in step with that form; the form is the authority. */
export const REQUIREMENTS: string[] = [
  "Your full name, email address and mobile number",
  "A one-time code sent to your email, to verify it",
  "Your current education level and year of study",
  "Your college or university and specialization",
  `Your resume as a PDF, up to ${MAX_RESUME_MB} MB`,
  "Acceptance of the scholarship's terms and commitments",
];

/** "1", "1 and 2", "1, 2 and 3". */
function joinNumbers(values: number[]): string {
  if (values.length <= 1) return values.join("");
  return `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
}

/** "Year 1 of study", "Years 1 and 2 of study"; null when any year may apply. */
export function studyYearsText(years: number[]): string | null {
  if (years.length === 0) return null;
  const sorted = [...years].sort((a, b) => a - b);
  return `${sorted.length === 1 ? "Year" : "Years"} ${joinNumbers(sorted)} of study`;
}

/** The education levels the scholarship is open to, as labels. */
export function levelLabels(s: PublicScholarshipSummary): string[] {
  return s.eligible_education_levels.map((level) => EDUCATION_LEVEL_LABELS[level]);
}

/** When the candidate can apply, as of the server's verdict. */
export function windowText(s: PublicScholarshipSummary): string {
  if (s.availability === "OPENING_SOON") return s.opens_at ? `Opens ${formatDate(s.opens_at)}` : "Opening soon";
  if (s.availability === "CLOSED") return "Applications closed";
  return s.closes_at ? `Apply by ${formatDate(s.closes_at)}` : "Applications open";
}

/**
 * Who the program as a whole reaches: the education levels any scholarship
 * is open to (in the labels' canonical order), and the years of study —
 * "Any year of study" as soon as one scholarship names no year.
 */
export function programReach(scholarships: PublicScholarshipSummary[]): { levels: string[]; years: string } {
  const levelSet = new Set(scholarships.flatMap((s) => s.eligible_education_levels));
  const levels = (Object.keys(EDUCATION_LEVEL_LABELS) as (keyof typeof EDUCATION_LEVEL_LABELS)[])
    .filter((level) => levelSet.has(level))
    .map((level) => EDUCATION_LEVEL_LABELS[level]);
  const anyYear = scholarships.some((s) => s.eligible_study_years.length === 0);
  const years = anyYear
    ? "Any year of study"
    : (studyYearsText([...new Set(scholarships.flatMap((s) => s.eligible_study_years))]) ?? "Any year of study");
  return { levels, years };
}

/** The earliest closing date among the scholarships open now, if any. */
export function nextDeadline(scholarships: PublicScholarshipSummary[]): string | null {
  const dates = scholarships
    .filter((s) => s.accepting_applications && s.closes_at)
    .map((s) => s.closes_at as string)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
  return dates[0] ?? null;
}

/** The earliest announced opening date among scholarships opening soon. */
export function nextOpening(scholarships: PublicScholarshipSummary[]): string | null {
  const dates = scholarships
    .filter((s) => s.availability === "OPENING_SOON" && s.opens_at)
    .map((s) => s.opens_at as string)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
  return dates[0] ?? null;
}
