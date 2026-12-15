/**
 * Where the candidate is applying from: the city only (docs/security.md § 6b).
 *
 * - The browser is asked for a position only after the candidate explicitly
 *   chooses to share it, never on page load and never silently.
 * - The city is looked up right here in the browser with BigDataCloud's free
 *   client-side reverse geocoding (no API key, no account). Its fair-use
 *   policy requires the call to come from the device that obtained the
 *   position, so the coordinates never reach our server. They live only in
 *   this function's scope and are discarded once the city is known: never
 *   kept in state, localStorage, sessionStorage or the submit request.
 * - Refusing, an unsupported browser, a timeout, "Not now" or a failed
 *   lookup never blocks submitting: each is reported as its own outcome.
 * - There is no IP-geolocation fallback, and a city is never guessed. The
 *   lookup is never made without coordinates, because BigDataCloud would
 *   then fall back to IP geolocation.
 */

export type SubmissionLocationSource =
  | "BROWSER_GPS"
  | "PERMISSION_DENIED"
  | "UNAVAILABLE"
  | "NOT_SHARED"
  | "GEOCODING_FAILED";

/** What the submit request reports. It mirrors the backend's
 * `SubmissionLocationInput`, and a city comes only with BROWSER_GPS. */
export interface SubmissionLocationReport {
  source: SubmissionLocationSource;
  city?: string;
}

export const NOT_SHARED: SubmissionLocationReport = { source: "NOT_SHARED" };

export const REVERSE_GEOCODE_URL = "https://api.bigdatacloud.net/data/reverse-geocode-client";

const GEOLOCATION_OPTIONS: PositionOptions = {
  enableHighAccuracy: false,
  timeout: 15_000,
  // A position up to 5 minutes old is just as good for "which city".
  maximumAge: 5 * 60_000,
};
const LOOKUP_TIMEOUT_MS = 8_000;

// GeolocationPositionError.PERMISSION_DENIED (not referenced through the
// global, which some environments don't define).
const PERMISSION_DENIED_CODE = 1;

const MAX_CITY_LENGTH = 120;
// Letters with their combining marks (so Indic scripts work), digits,
// spaces and the punctuation real place names use. This mirrors the
// backend's app/schemas/application_location.py, so an accepted name never
// fails at submission.
const CITY_PATTERN = /^[\p{L}\p{M}\p{N} .,'’()-]+$/u;
const HAS_LETTER = /\p{L}/u;

/** The city as the backend will accept it, or null. */
export function cleanCity(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.split(/\s+/).filter(Boolean).join(" ");
  if (!cleaned || cleaned.length > MAX_CITY_LENGTH) return null;
  if (!CITY_PATTERN.test(cleaned) || !HAS_LETTER.test(cleaned)) return null;
  return cleaned;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "json">>;

interface LocationEnvironment {
  geolocation?: Pick<Geolocation, "getCurrentPosition"> | null;
  /** `window.isSecureContext`: browsers only offer geolocation over HTTPS
   * (and localhost). */
  isSecureContext?: boolean;
  fetch?: Fetch;
  lookupTimeoutMs?: number;
}

function defaultEnvironment(): LocationEnvironment {
  if (typeof window === "undefined") return {};
  return {
    geolocation: typeof navigator !== "undefined" ? navigator.geolocation : null,
    isSecureContext: window.isSecureContext,
    fetch: (input, init) => window.fetch(input, init),
  };
}

type Position = { latitude: number; longitude: number };

function currentPosition(
  geolocation: Pick<Geolocation, "getCurrentPosition">,
): Promise<Position | SubmissionLocationSource> {
  return new Promise((resolve) => {
    try {
      geolocation.getCurrentPosition(
        (position) => {
          const { latitude, longitude } = position.coords;
          resolve(
            Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : "UNAVAILABLE",
          );
        },
        (error) => resolve(error.code === PERMISSION_DENIED_CODE ? "PERMISSION_DENIED" : "UNAVAILABLE"),
        GEOLOCATION_OPTIONS,
      );
    } catch {
      resolve("UNAVAILABLE");
    }
  });
}

async function lookUpCity(position: Position, fetchImpl: Fetch, timeoutMs: number): Promise<string | null> {
  const url = new URL(REVERSE_GEOCODE_URL);
  url.searchParams.set("latitude", String(position.latitude));
  url.searchParams.set("longitude", String(position.longitude));
  url.searchParams.set("localityLanguage", "en");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url.toString(), {
      signal: controller.signal,
      // No cookies or referrer sent along to the third party.
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    // `city` only, never a suburb, district or state in its place.
    return body && typeof body === "object" ? cleanCity((body as { city?: unknown }).city) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks the browser for the device's position and turns it into a city.
 * Call it only from the candidate's explicit "Share my location" action.
 * It always resolves and never rejects: a refusal or failure is an outcome
 * to report, not an error. The result never contains coordinates.
 */
export async function requestSubmissionLocation(
  environment: LocationEnvironment = defaultEnvironment(),
): Promise<SubmissionLocationReport> {
  const { geolocation, fetch: fetchImpl } = environment;
  if (!geolocation || environment.isSecureContext === false) return { source: "UNAVAILABLE" };
  const position = await currentPosition(geolocation);
  if (typeof position === "string") return { source: position };
  const city = fetchImpl ? await lookUpCity(position, fetchImpl, environment.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS) : null;
  return city ? { source: "BROWSER_GPS", city } : { source: "GEOCODING_FAILED" };
}

/** Adds the report to the submit form as the backend's `location_*`
 * fields. */
export function appendSubmissionLocation(formData: FormData, report: SubmissionLocationReport): void {
  formData.append("location_source", report.source);
  if (report.source === "BROWSER_GPS" && report.city) formData.append("location_city", report.city);
}
