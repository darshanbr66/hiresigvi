/**
 * Copy for the public ZPHIREX homepage (PublicHomePage.tsx), Zodiac Patent's
 * front door for candidates, students and visitors.
 *
 * Opportunities: Open Roles opens the careers page's All view (`view=all`:
 * every published role and program); Scholarships opens the public
 * scholarship page (`/org/<slug>/scholarship`); Internships opens the
 * careers page's Internships view (`view=internships`). Campus Hiring and
 * Training Programs are not open yet: shown as inactive "Coming Soon"
 * entries that go nowhere (`comingSoon`). Listings come from live data only.
 *
 * Company copy is limited to what Zodiac Patent states on its official
 * website (zodiacpatent.com: home and About pages): its services, its
 * tagline and its years in the field. No figures, clients or awards.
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
 * `all` is its All view (it lists everything for it); `internships` is its
 * Internships view; `scholarship` is the organization's public scholarship
 * page. */
export type OpportunityDestination = "jobs" | "all" | "internships" | "scholarship";

export interface OpportunityCard {
  id: string;
  destination: OpportunityDestination;
  glyph: OpportunityGlyphName;
  title: string;
  /** The one-line description on the hero card. */
  text: string;
  /** The longer line in Ways to join's "On the way" list; `text` if unset. */
  detail?: string;
  /** The link text; for a `comingSoon` card, the status shown instead. */
  cta: string;
  /** Not open yet: the same card and styling, but inactive — no
   * destination, so click, Enter/Space and touch do nothing — with `cta`
   * ("Coming Soon") where the link text was. */
  comingSoon?: true;
}

/** The hero's five cards, in this order: the three open opportunities first
 * (Open Roles, Scholarships, Internships), then the two not open yet. In the
 * two-column grid the last card, alone on its row, spans both columns. */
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
    id: "scholarship",
    destination: "scholarship",
    glyph: "scholarship",
    title: "Scholarships",
    text: "Discover financial support for your education.",
    cta: "View Scholarships",
  },
  {
    id: "internships",
    destination: "internships",
    glyph: "internships",
    title: "Internships",
    text: "Explore internship opportunities.",
    cta: "View Internships",
  },
  {
    id: "campus",
    destination: "jobs",
    glyph: "campus",
    title: "Campus Hiring",
    text: "Opportunities for students and graduates.",
    detail: "Explore opportunities for students and campus candidates.",
    cta: "Coming Soon",
    comingSoon: true,
  },
  {
    id: "programs",
    destination: "jobs",
    glyph: "programs",
    title: "Training Programs",
    text: "Build skills through training programs.",
    detail: "Discover training and trainee opportunities.",
    cta: "Coming Soon",
    comingSoon: true,
  },
];

export const HERO = {
  label: "Careers at Zodiac Patent",
  titleLead: "Precision behind",
  titleAccent: "every invention.",
  subtitle: "U.S. patent drafting, quality control and intellectual property support — build your career with us.",
};

/** Open Roles, expanded in the "Ways to join" section. */
export const OPEN_ROLES_FEATURE = {
  title: "Open Roles",
  text: "Every role Zodiac Patent is hiring for right now, each with its details and an online application.",
  cta: "View Open Roles",
};

export const SCHOLARSHIP_SPOTLIGHT = {
  label: "Scholarships",
  titleLead: "Fund your studies.",
  titleAccent: "Grow your career with Zodiac Patent.",
  text: "Financial support for students who want to build their career with Zodiac Patent. Read each scholarship's eligibility, dates and terms, then apply online. No account needed.",
  cta: "View Scholarships",
};

/** Zodiac Patent's own words (zodiacpatent.com): the About page tagline and
 * the services on its home page, numbered like a patent specification's
 * paragraphs. */
export const ABOUT = {
  label: "About Zodiac Patent",
  title: "The people who solve critical issues with U.S. patents.",
  lead: "Zodiac Patent is a U.S. patent quality control partner. We have worked with U.S. patent law firms since 2004.",
  cta: "Visit zodiacpatent.com",
};

export interface PracticeArea {
  /** The paragraph number, as in a patent specification: [0001]. */
  ref: string;
  title: string;
  text: string;
}

export const PRACTICE_AREAS: PracticeArea[] = [
  {
    ref: "0001",
    title: "U.S. patent application drafting",
    text: "A rigorous drafting process with multiple quality checkpoints, and especially close attention to drawings.",
  },
  {
    ref: "0002",
    title: "U.S. patent quality control",
    text: "Finding and correcting antecedent basis errors, word support errors, dependency errors and more.",
  },
  {
    ref: "0003",
    title: "U.S. patent litigation support",
    text: "Patent infringement search and analysis, and patent validity and invalidity searches.",
  },
];

export interface HomePhoto {
  /** The path without the `-<width>.webp` suffix. */
  base: string;
  widths: number[];
  /** The largest file's pixel size: its aspect ratio sizes the frame. */
  width: number;
  height: number;
  alt: string;
}

/** The generated replacement photographs (docs/IMAGE_REPLACEMENT_SPEC.md),
 * each kept as a PNG master in /images/d/ beside its WebP widths. `hero` is
 * square so FIG. 1's reference lines stay on the parts they point at; the
 * rest are full 3:2 frames that CSS crops per layout. `students` is shared
 * with the scholarship page (ScholarshipPage.tsx), from the same files. */
export const HOME_PHOTOS = {
  hero: {
    base: "/images/d/home/fig1-gear-train",
    widths: [800, 1254],
    width: 1254,
    height: 1254,
    alt: "A 3D-printed gear-train prototype on a workbench",
  },
  review: {
    base: "/images/d/home/drawing-review",
    widths: [900, 1536],
    width: 1536,
    height: 1024,
    alt: "Colleagues reviewing a technical drawing together",
  },
  drafting: {
    base: "/images/d/home/drafting",
    widths: [900, 1536],
    width: 1536,
    height: 1024,
    alt: "A hand drafting a technical drawing with a fine pen",
  },
  students: {
    base: "/images/d/home/students-together",
    widths: [900, 1536],
    width: 1536,
    height: 1024,
    alt: "Students working together",
  },
} satisfies Record<string, HomePhoto>;
