import type {
  ApplicationResponse,
  SubmissionLocationStatus,
  SubmissionSystemInfo,
} from "../../../types/recruitment";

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
 * for tests); the zone name/offset is not shown.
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
      timeZone,
    }),
  };
}

type LocationFields = Pick<
  ApplicationResponse,
  "submission_location_status" | "submission_city" | "submission_state" | "submission_country"
>;

/** How a place was obtained, for the statuses that can have one. */
const PLACE_SOURCE: Partial<Record<SubmissionLocationStatus, string>> = {
  RESOLVED: "Approximate location from the candidate's IP address",
  LEGACY_BROWSER_GPS: "City shared by the candidate's browser (earlier opt-in flow)",
};

export interface SubmissionLocationDisplay {
  /** The most specific place known ("Mysuru, Karnataka", "Karnataka,
   * India", "India"). */
  text: string;
  /** One line on how it was obtained. */
  explanation: string;
}

/**
 * The one mapping used by the Applications table and the detail page.
 * Returns null unless a place was recorded: no location, a failed or
 * unavailable lookup, or no public IP all show nothing (no placeholder).
 */
export function submissionLocationDisplay(application: LocationFields): SubmissionLocationDisplay | null {
  const status = application.submission_location_status;
  const explanation = status ? PLACE_SOURCE[status] : undefined;
  if (!explanation) return null;
  const parts = [application.submission_city, application.submission_state, application.submission_country]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  if (parts.length === 0) return null;
  // City + state when there is a city; otherwise state + country, or the
  // country alone. The table stays one compact line.
  return { text: parts.slice(0, 2).join(", "), explanation };
}

// "desktop" is any desktop-class browser: a laptop and a desktop PC look
// the same to the browser, so the label claims neither.
const DEVICE_LABEL: Record<string, string> = { desktop: "Computer", mobile: "Mobile", tablet: "Tablet" };

export function deviceTypeLabel(deviceType: string | null | undefined): string | null {
  return deviceType ? (DEVICE_LABEL[deviceType] ?? null) : null;
}

/** The browser and its major version ("Chrome 131"). */
export function browserLabel(info: SubmissionSystemInfo | null | undefined): string | null {
  if (!info?.browser_name) return null;
  const major = info.browser_version?.split(".")[0];
  return major ? `${info.browser_name} ${major}` : info.browser_name;
}

/** One compact line for the table: "Windows 11 · Chrome 131 · Computer". */
export function systemSummary(info: SubmissionSystemInfo | null | undefined): string | null {
  if (!info) return null;
  const parts = [info.operating_system, browserLabel(info), deviceTypeLabel(info.device_type)].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length ? parts.join(" · ") : null;
}
