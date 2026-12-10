/**
 * Paths of the scholarship landing page (`/org/<slug>/scolorship` — the
 * route's spelling is intentional and is the published URL; see
 * app/routes.tsx).
 *
 * The page carries no hardcoded scholarship content: every scholarship,
 * amount, eligibility rule, date and term comes from the Scholarships API
 * (docs/scholarships.md), as HR publishes it — for any organization.
 */

/** The path segment, spelled as published. */
export const SCHOLARSHIP_SEGMENT = "scolorship";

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
