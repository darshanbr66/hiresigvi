/**
 * Paths of the scholarship landing page (`/org/<slug>/scholarship`; see
 * app/routes.tsx).
 *
 * The page carries no hardcoded scholarship content: every scholarship,
 * amount, eligibility rule, date and term comes from the Scholarships API
 * (docs/scholarships.md), as HR publishes it — for any organization.
 */

/** The path segment. */
export const SCHOLARSHIP_SEGMENT = "scholarship";

/** The misspelled segment the page was first published under. Links using it
 * (including tracking links already emailed to applicants) are redirected to
 * the same page under `SCHOLARSHIP_SEGMENT`; nothing new may link to it. */
export const LEGACY_SCHOLARSHIP_SEGMENT = "scolorship";

export function scholarshipPath(slug: string): string {
  return `/org/${slug}/${SCHOLARSHIP_SEGMENT}`;
}

/** One scholarship's application form. */
export function scholarshipApplyPath(slug: string, scholarshipId: string): string {
  return `${scholarshipPath(slug)}/apply/${scholarshipId}`;
}

/** An application's private status page (the tracking link). */
export function scholarshipStatusPath(slug: string, token: string): string {
  return `${scholarshipPath(slug)}/applications/${token}`;
}

/** Where an applicant who lost their tracking link asks for a new one. */
export function scholarshipFindApplicationPath(slug: string): string {
  return `${scholarshipPath(slug)}/applications`;
}
