import type { PublicJobSummary } from "../../../types/careers";
import { WORK_MODE_LABELS, type WorkMode } from "../../../types/recruitment";
import { monthsLabel } from "../jobFacts";

export { monthsLabel };

/**
 * Search, filters and summary facts for the careers page's Internships view
 * (`?view=internships`). Everything here runs over the open internships the
 * public jobs API returned — the API has no search or paging of its own, so
 * filtering happens on the loaded list and only the result is paged.
 *
 * A filter is offered only when the published internships carry that detail
 * (e.g. no Pay filter when no listing states paid/unpaid), and every summary
 * fact is computed from the listings — nothing is assumed when a recruiter
 * left a field blank.
 */

/** Internships per page of the listing (two columns, five rows on desktop). */
export const INTERNSHIPS_PAGE_SIZE = 10;

/**
 * The Internships experience's visible text, in one place for content
 * review. Capitalization follows the rest of the site: the page heading is
 * Title Case (as the homepage's section names are), while buttons, links,
 * labels and messages on the careers site are sentence case — "Apply now",
 * "View role", "Back to open roles". (The homepage card's "View Internships"
 * lives in homeContent.ts with the other homepage CTAs, Title Case like
 * them.)
 */
export const INTERNSHIP_COPY = {
  eyebrowSuffix: "Internships",
  title: "Internship Opportunities",
  text: "Gain hands-on experience in intellectual property. Explore our open internships, review the details and apply online — no account required.",
  glanceLabel: "Internships at a glance",
  loading: "Loading internships",
  loadError: "Could not load internships.",
  empty: "No internships open right now",
  emptyText: "Check back soon — new internships are posted regularly.",
  emptyAction: "View open roles",
  noMatch: "No internships match your search",
  noMatchText: "Try a different search term or clear the filters to see every open internship.",
  searchLabel: "Search internships",
  searchPlaceholder: "Search by title, team or location",
  filterWorkMode: "Work mode",
  filterDuration: "Duration",
  filterPay: "Pay",
  filterAny: "Any",
  paid: "Paid",
  unpaid: "Unpaid",
  clearFilters: "Clear filters",
  listLabel: "Open internships",
  detailsLabel: "Internship details",
  kickerFallback: "Internship",
  stipend: "Stipend",
  posted: "Posted",
  viewDetails: "View details",
  applyNow: "Apply now",
  backLink: "Back to internships",
  summaryOpen: { one: "Open internship", other: "Open internships" },
  summaryPaid: "Paid",
  summaryPaidAll: "All",
  summaryDuration: "Duration",
  summaryWorkMode: { one: "Work mode", other: "Work modes" },
  stepsTitle: "How to apply",
  steps: [
    {
      id: "choose",
      title: "Choose an internship",
      text: "Open an internship to read its description, duration and other details.",
    },
    {
      id: "verify",
      title: "Verify your email",
      text: "Confirm your email address with a one-time code. No account or password is needed.",
    },
    {
      id: "apply",
      title: "Complete your application",
      text: "Add your background and education, upload your resume, then review and submit.",
    },
  ],
} as const;

export type PayFilter = "" | "paid" | "unpaid";

export interface InternshipFilters {
  query: string;
  workMode: WorkMode | "";
  pay: PayFilter;
  /** Months as a string ("" = any), the value of the Duration select. */
  duration: string;
}

export const EMPTY_FILTERS: InternshipFilters = {
  query: "",
  workMode: "",
  pay: "",
  duration: "",
};

export function hasActiveFilters(filters: InternshipFilters): boolean {
  return filters.query.trim() !== "" || filters.workMode !== "" || filters.pay !== "" || filters.duration !== "";
}

/** Newest first, so a just-published internship leads the list. */
export function sortInternships(jobs: PublicJobSummary[]): PublicJobSummary[] {
  return [...jobs].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function filterInternships(jobs: PublicJobSummary[], filters: InternshipFilters): PublicJobSummary[] {
  const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return jobs.filter((job) => {
    if (filters.workMode && job.work_mode !== filters.workMode) return false;
    if (filters.pay === "paid" && job.is_paid !== true) return false;
    if (filters.pay === "unpaid" && job.is_paid !== false) return false;
    if (filters.duration && String(job.duration_months ?? "") !== filters.duration) return false;
    if (terms.length > 0) {
      const haystack = [job.title, job.department, job.location].filter(Boolean).join(" ").toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) return false;
    }
    return true;
  });
}

/** The choices each filter offers, taken from the listings themselves. */
export function filterOptions(jobs: PublicJobSummary[]) {
  const workModes = (Object.keys(WORK_MODE_LABELS) as WorkMode[]).filter((mode) =>
    jobs.some((job) => job.work_mode === mode),
  );
  const durations = [...new Set(jobs.map((job) => job.duration_months).filter((m): m is number => !!m))].sort(
    (a, b) => a - b,
  );
  // Like Work mode and Duration (two or more values), Pay is offered only
  // when it would narrow the list: some listing states paid/unpaid and the
  // listings don't all say the same (all paid, say, leaves nothing to pick).
  const payStates = new Set(jobs.map((job) => job.is_paid ?? null));
  const offersPay = payStates.size > 1 && (payStates.has(true) || payStates.has(false));
  return { workModes, durations, offersPay };
}


/** The facts beside the hero heading: counts and ranges over what is
 * published, each shown only when at least one listing states it. */
export function internshipSummary(jobs: PublicJobSummary[]): { label: string; value: string }[] {
  const facts: { label: string; value: string }[] = [
    {
      label: jobs.length === 1 ? INTERNSHIP_COPY.summaryOpen.one : INTERNSHIP_COPY.summaryOpen.other,
      value: String(jobs.length),
    },
  ];
  const paid = jobs.filter((job) => job.is_paid === true).length;
  if (paid > 0)
    facts.push({
      label: INTERNSHIP_COPY.summaryPaid,
      value: paid === jobs.length ? INTERNSHIP_COPY.summaryPaidAll : String(paid),
    });
  const durations = jobs.map((job) => job.duration_months).filter((m): m is number => !!m);
  if (durations.length > 0) {
    const min = Math.min(...durations);
    const max = Math.max(...durations);
    facts.push({
      label: INTERNSHIP_COPY.summaryDuration,
      value: min === max ? monthsLabel(min) : `${min}–${max} months`,
    });
  }
  const { workModes } = filterOptions(jobs);
  if (workModes.length > 0) {
    facts.push({
      label: workModes.length === 1 ? INTERNSHIP_COPY.summaryWorkMode.one : INTERNSHIP_COPY.summaryWorkMode.other,
      value: workModes.map((mode) => WORK_MODE_LABELS[mode]).join(" · "),
    });
  }
  return facts;
}
