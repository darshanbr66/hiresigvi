import type { PublicProgramSummary } from "../../types/program";
import { CAREERS_ORG_SLUG } from "../public/careersOrg";

/**
 * Copy for the scholarship landing page (`/org/<slug>/scolorship` — the
 * route's spelling is intentional and is the published URL; see
 * app/routes.tsx).
 *
 * Only facts management has approved are stated here: the two tracks, who
 * is eligible, the yearly grant ceilings and the two commitments. Weekly
 * hours, eligible specializations, payment schedule and selection criteria
 * are deliberately absent until management confirms them — do not add them
 * here as guesses.
 */

/** The path segment, spelled as published. */
export const SCHOLARSHIP_SEGMENT = "scolorship";

export function scholarshipPath(slug: string): string {
  return `/org/${slug}/${SCHOLARSHIP_SEGMENT}`;
}

export interface ScholarshipTrack {
  id: string;
  title: string;
  eligibility: string;
  /** The yearly grant ceiling, as shown in large type. */
  grant: string;
  /** The same ceiling in lakh, for the reader who thinks in lakh. */
  grantShort: string;
}

export interface ScholarshipCommitment {
  id: string;
  title: string;
  text: string;
}

export const SCHOLARSHIP_TRACKS: ScholarshipTrack[] = [
  {
    id: "patent-writer",
    title: "Patent Writer",
    eligibility: "M.Tech 1st-year students",
    grant: "₹1,50,000",
    grantShort: "₹1.5 lakh",
  },
  {
    id: "patent-illustrator",
    title: "Patent Illustrator",
    eligibility: "M.Tech 1st-year students",
    grant: "₹1,20,000",
    grantShort: "₹1.2 lakh",
  },
];

/** In the order a scholar meets them: apply, study, join. */
export const SCHOLARSHIP_JOURNEY: ScholarshipCommitment[] = [
  {
    id: "eligibility",
    title: "Apply in your first year of M.Tech",
    text: "Both scholarships are open to students in the first year of their M.Tech.",
  },
  {
    id: "during",
    title: "Contribute while you study",
    text: "Scholars contribute several hours every week to Zodiac Patent throughout their M.Tech studies.",
  },
  {
    id: "after",
    title: "Join full-time after your M.Tech",
    text: "Scholars commit to working full-time with Zodiac Patent for at least 2 years after completing their M.Tech.",
  },
];

/** The organizations that publish a scholarship page. Only the organization
 * this deployment serves has one; any other slug gets a "no scholarship"
 * state rather than another organization's offer. */
export function hasScholarshipPage(slug: string): boolean {
  return slug === CAREERS_ORG_SLUG;
}

/** The published programs a scholarship applicant can apply to: those open
 * to M.Tech students and currently accepting applications. Applications go
 * through the existing program flow (`/programs/<id>`), which carries
 * eligibility review and scholarship decisions — never through the ordinary
 * job application. */
export function scholarshipPrograms(programs: PublicProgramSummary[]): PublicProgramSummary[] {
  return programs.filter(
    (program) => program.accepting_applications && program.eligible_education_levels.includes("MTECH"),
  );
}
