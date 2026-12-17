/**
 * Copy for the public ZPHIREX homepage — a compact opportunity picker for
 * Zodiac Patent candidates (many arrive from a newspaper advertisement and
 * just need to choose a path). Five cards, nothing else: no marketing
 * sections, no long copy. Open Roles opens the careers page's All view
 * (`view=all`: every published role and program); Scholarships opens the
 * public scholarship page (`/org/<slug>/scholarship`). Internships, Campus Hiring
 * and Training Programs are not open yet: shown as inactive "Coming Soon"
 * cards that go nowhere (`comingSoon`). Listings come from live data only.
 */

export const ORGANIZATION_NAME = "Zodiac Patent";
export const OFFICIAL_SITE_URL = "https://zodiacpatent.com/";

/** Zodiac Patent's official logo, downloaded unaltered from the official
 * website (zodiacpatent.com/wp-content/uploads/2021/09/Group-322.png). Its
 * wordmark is white, so it is shown on dark backgrounds only. */
export const ORGANIZATION_LOGO_SRC = "/brand/zodiac-patent-logo.png";

/** The same logo for light backgrounds: identical artwork with only the
 * white wordmark recoloured charcoal (#1b2228), the badge untouched (see
 * docs/scholarships.md § 9). Replace with an official dark-wordmark logo if
 * the organization provides one. */
export const ORGANIZATION_LOGO_ON_LIGHT_SRC = "/brand/zodiac-patent-logo-on-light.png";

export type OpportunityGlyphName = "jobs" | "internships" | "campus" | "programs" | "scholarship";

/** Where a card opens: `jobs` is the careers page's Open Roles filter;
 * `all` is its All view (it lists everything for it); `scholarship` is the
 * organization's public scholarship page. */
export type OpportunityDestination = "jobs" | "all" | "scholarship";

export interface OpportunityCard {
  id: string;
  destination: OpportunityDestination;
  glyph: OpportunityGlyphName;
  title: string;
  text: string;
  /** The link text; for a `comingSoon` card, the status shown instead. */
  cta: string;
  /** Not open yet: the same card and styling, but inactive — no
   * destination, so click, Enter/Space and touch do nothing — with `cta`
   * ("Coming Soon") where the link text was. */
  comingSoon?: true;
}

export const OPPORTUNITIES: OpportunityCard[] = [
  {
    id: "open-roles",
    destination: "all",
    glyph: "jobs",
    title: "Open Roles",
    text: "Explore current job opportunities.",
    cta: "View Open Roles",
  },
  {
    id: "internships",
    destination: "jobs",
    glyph: "internships",
    title: "Internships",
    text: "Explore internship opportunities.",
    cta: "Coming Soon",
    comingSoon: true,
  },
  {
    id: "campus",
    destination: "jobs",
    glyph: "campus",
    title: "Campus Hiring",
    text: "Explore opportunities for students and campus candidates.",
    cta: "Coming Soon",
    comingSoon: true,
  },
  {
    id: "programs",
    destination: "jobs",
    glyph: "programs",
    title: "Training Programs",
    text: "Discover training and trainee opportunities.",
    cta: "Coming Soon",
    comingSoon: true,
  },
  {
    id: "scholarship",
    destination: "scholarship",
    glyph: "scholarship",
    title: "Scholarships",
    text: "Explore scholarship opportunities.",
    cta: "View Scholarships",
  },
];
