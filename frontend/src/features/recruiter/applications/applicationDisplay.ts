import type { ApplicationResponse, SubmissionLocationSource } from "../../../types/recruitment";

export interface AppliedAtParts {
  /** e.g. "15 Dec 2026" */
  date: string;
  /** e.g. "Tue" */
  weekday: string;
  /** e.g. "2:32 PM GMT+5:30" — includes the zone so it is never ambiguous. */
  time: string;
}

/**
 * `applied_at` is a timezone-aware instant (`timestamptz`, sent as ISO 8601
 * with an offset). It is shown in the viewer's own timezone (or `timeZone`,
 * for tests), with the zone named, so a recruiter never has to guess.
 */
export function formatAppliedAt(
  iso: string,
  options: { locale?: string; timeZone?: string } = {},
): AppliedAtParts {
  const instant = new Date(iso);
  const { locale, timeZone } = options;
  return {
    date: instant.toLocaleDateString(locale, {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone,
    }),
    weekday: instant.toLocaleDateString(locale, { weekday: "short", timeZone }),
    time: instant.toLocaleTimeString(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      timeZone,
    }),
  };
}

/** The city an application was submitted from, or null when it wasn't
 * identified. Only the city: never a district, state or country in its
 * place, and never the candidate's profile location. */
export function submissionCity(
  application: Pick<ApplicationResponse, "submission_city">,
): string | null {
  const city = application.submission_city?.trim();
  return city ? city : null;
}

/** What recruiters see for each outcome when there is no city. */
export const SUBMISSION_LOCATION_STATUS_LABEL: Record<
  Exclude<SubmissionLocationSource, "BROWSER_GPS">,
  string
> = {
  NOT_SHARED: "Not shared",
  PERMISSION_DENIED: "Not shared",
  UNAVAILABLE: "Unavailable",
  GEOCODING_FAILED: "Not available",
};

/** How each outcome came about, for a tooltip. */
export const SUBMISSION_LOCATION_EXPLANATION: Record<SubmissionLocationSource, string> = {
  BROWSER_GPS: "Shared by the candidate",
  PERMISSION_DENIED: "The candidate declined the browser's location prompt",
  UNAVAILABLE: "The candidate's browser couldn't provide a location, or timed out",
  NOT_SHARED: "The candidate chose not to share their location",
  GEOCODING_FAILED: "Shared by the candidate, but the city couldn't be identified",
};

export interface SubmissionLocationDisplay {
  /** The city, or the outcome label. */
  text: string;
  isCity: boolean;
  /** One line on how it came about. */
  explanation: string;
}

/**
 * The one mapping used by both the Applications table and the detail page:
 *
 * - city identified (BROWSER_GPS): the city name;
 * - NOT_SHARED / PERMISSION_DENIED: "Not shared";
 * - UNAVAILABLE: "Unavailable";
 * - GEOCODING_FAILED (or BROWSER_GPS without a city): "Not available".
 *
 * Returns null when no location was recorded at all (staff-added, imported,
 * or submitted before location capture existed); the caller shows "—".
 */
export function submissionLocationDisplay(
  application: Pick<ApplicationResponse, "submission_location_source" | "submission_city">,
): SubmissionLocationDisplay | null {
  const source = application.submission_location_source;
  if (!source) return null;
  const explanation = SUBMISSION_LOCATION_EXPLANATION[source];
  if (source === "BROWSER_GPS") {
    const city = submissionCity(application);
    return city
      ? { text: city, isCity: true, explanation }
      : { text: "Not available", isCity: false, explanation: "Shared by the candidate; city not identified" };
  }
  return { text: SUBMISSION_LOCATION_STATUS_LABEL[source], isCity: false, explanation };
}
