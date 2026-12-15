import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REVERSE_GEOCODE_URL,
  appendSubmissionLocation,
  cleanCity,
  requestSubmissionLocation,
} from "./submissionLocation";

function geolocation(respond: (success: PositionCallback, failure: PositionErrorCallback) => void) {
  return {
    getCurrentPosition: vi.fn(
      (success: PositionCallback, failure?: PositionErrorCallback | null, _options?: PositionOptions) =>
        respond(success, failure as PositionErrorCallback),
    ),
  };
}

const AT_MYSURU = geolocation((success) =>
  success({
    coords: { latitude: 12.29581, longitude: 76.639381, accuracy: 18.4 },
    timestamp: 1,
  } as GeolocationPosition),
);

function lookup(body: unknown, ok = true) {
  return vi.fn(async (_url: string, _init?: RequestInit) => ({ ok, json: async () => body }));
}

describe("requestSubmissionLocation", () => {
  afterEach(() => vi.restoreAllMocks());

  it("resolves the city in the browser and returns only the city", async () => {
    const fetch = lookup({ city: "Mysuru", locality: "Lakshmipuram", principalSubdivision: "Karnataka" });
    const report = await requestSubmissionLocation({ geolocation: AT_MYSURU, isSecureContext: true, fetch });
    expect(report).toEqual({ source: "BROWSER_GPS", city: "Mysuru" });
    // No coordinates leave this function.
    expect(JSON.stringify(report)).not.toMatch(/12\.29|76\.63|latitude|longitude/);

    const [url, init] = fetch.mock.calls[0];
    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(REVERSE_GEOCODE_URL);
    expect(parsed.searchParams.get("latitude")).toBe("12.29581");
    expect(parsed.searchParams.get("longitude")).toBe("76.639381");
    expect(parsed.searchParams.get("localityLanguage")).toBe("en");
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    expect(AT_MYSURU.getCurrentPosition.mock.calls[0][2]).toMatchObject({ enableHighAccuracy: false });
  });

  it("never writes anything to browser storage", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    await requestSubmissionLocation({ geolocation: AT_MYSURU, isSecureContext: true, fetch: lookup({ city: "Mysuru" }) });
    expect(setItem).not.toHaveBeenCalled();
  });

  it.each([
    ["no city known (never the locality or state instead)", { city: "", locality: "Hosahalli", principalSubdivision: "Karnataka" }],
    ["a city that isn't a name", { city: "<b>x</b>" }],
    ["a malformed body", "not json"],
    ["an empty body", null],
  ])("is GEOCODING_FAILED for %s", async (_label, body) => {
    expect(
      await requestSubmissionLocation({ geolocation: AT_MYSURU, isSecureContext: true, fetch: lookup(body) }),
    ).toEqual({ source: "GEOCODING_FAILED" });
  });

  it("is GEOCODING_FAILED when the lookup errors, is refused or times out", async () => {
    const env = { geolocation: AT_MYSURU, isSecureContext: true };
    const failing = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await requestSubmissionLocation({ ...env, fetch: failing })).toEqual({ source: "GEOCODING_FAILED" });
    // e.g. 402: BigDataCloud refusing the call.
    expect(await requestSubmissionLocation({ ...env, fetch: lookup({}, false) })).toEqual({
      source: "GEOCODING_FAILED",
    });

    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    expect(await requestSubmissionLocation({ ...env, fetch: hanging, lookupTimeoutMs: 5 })).toEqual({
      source: "GEOCODING_FAILED",
    });
  });

  it("reports a refused prompt as PERMISSION_DENIED, without any lookup", async () => {
    const fetch = lookup({ city: "Mysuru" });
    const geo = geolocation((_s, failure) => failure({ code: 1 } as GeolocationPositionError));
    expect(await requestSubmissionLocation({ geolocation: geo, isSecureContext: true, fetch })).toEqual({
      source: "PERMISSION_DENIED",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([2, 3])("reports error code %i (no fix / timeout) as UNAVAILABLE, without any lookup", async (code) => {
    const fetch = lookup({ city: "Mysuru" });
    const geo = geolocation((_s, failure) => failure({ code } as GeolocationPositionError));
    expect(await requestSubmissionLocation({ geolocation: geo, isSecureContext: true, fetch })).toEqual({
      source: "UNAVAILABLE",
    });
    // Never called without coordinates, which would make it use the IP.
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is UNAVAILABLE without a geolocation API or on an insecure page, without asking", async () => {
    expect((await requestSubmissionLocation({ geolocation: null })).source).toBe("UNAVAILABLE");
    const geo = geolocation(() => undefined);
    expect((await requestSubmissionLocation({ geolocation: geo, isSecureContext: false })).source).toBe("UNAVAILABLE");
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
  });

  it("is UNAVAILABLE when the browser throws instead of calling back", async () => {
    const geo = {
      getCurrentPosition: vi.fn(() => {
        throw new Error("blocked by policy");
      }),
    };
    expect((await requestSubmissionLocation({ geolocation: geo, isSecureContext: true })).source).toBe("UNAVAILABLE");
  });
});

describe("cleanCity", () => {
  it("accepts the names the backend accepts, and nothing else", () => {
    expect(cleanCity("  Bengaluru   (Bangalore) ")).toBe("Bengaluru (Bangalore)");
    expect(cleanCity("St. John's")).toBe("St. John's");
    expect(cleanCity("मैसूरु")).toBe("मैसूरु");
    expect(cleanCity("")).toBeNull();
    expect(cleanCity("1234")).toBeNull();
    expect(cleanCity("a_b")).toBeNull();
    expect(cleanCity("M".repeat(121))).toBeNull();
    expect(cleanCity(42)).toBeNull();
  });
});

describe("appendSubmissionLocation", () => {
  it("sends the status, and the city only with an identified location", () => {
    const shared = new FormData();
    appendSubmissionLocation(shared, { source: "BROWSER_GPS", city: "Mysuru" });
    expect(Object.fromEntries(shared.entries())).toEqual({ location_source: "BROWSER_GPS", location_city: "Mysuru" });

    for (const source of ["NOT_SHARED", "GEOCODING_FAILED", "PERMISSION_DENIED", "UNAVAILABLE"] as const) {
      const form = new FormData();
      appendSubmissionLocation(form, { source });
      expect(Object.fromEntries(form.entries())).toEqual({ location_source: source });
    }
  });
});
