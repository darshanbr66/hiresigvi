import { describe, expect, it } from "vitest";
import { formatAppliedAt, submissionCity, submissionLocationDisplay } from "./applicationDisplay";

describe("formatAppliedAt", () => {
  it("shows the stored instant's date, weekday and time in the given timezone, zone named", () => {
    // 20:45 UTC on Monday is 02:15 on Tuesday in India.
    const iso = "2026-12-14T20:45:00+00:00";
    expect(formatAppliedAt(iso, { locale: "en-GB", timeZone: "Asia/Kolkata" })).toEqual({
      date: "15 Dec 2026",
      weekday: "Tue",
      time: expect.stringMatching(/^0?2:15 GMT\+5:30$/),
    });
    expect(formatAppliedAt(iso, { locale: "en-GB", timeZone: "UTC" })).toMatchObject({
      date: "14 Dec 2026",
      weekday: "Mon",
      time: expect.stringMatching(/^20:45 UTC$/),
    });
  });
});

describe("submissionCity", () => {
  it("is the city only, and null when it wasn't resolved", () => {
    expect(submissionCity({ submission_city: "Mysuru" })).toBe("Mysuru");
    expect(submissionCity({ submission_city: null })).toBeNull();
    expect(submissionCity({ submission_city: "  " })).toBeNull();
    expect(submissionCity({})).toBeNull();
  });
});

describe("submissionLocationDisplay", () => {
  const text = (source: Parameters<typeof submissionLocationDisplay>[0]["submission_location_source"], city?: string | null) =>
    submissionLocationDisplay({ submission_location_source: source, submission_city: city })?.text ?? null;

  it("maps every outcome to the city or one of three labels", () => {
    expect(text("BROWSER_GPS", "Mysuru")).toBe("Mysuru");
    expect(text("NOT_SHARED")).toBe("Not shared");
    expect(text("PERMISSION_DENIED")).toBe("Not shared");
    expect(text("UNAVAILABLE")).toBe("Unavailable");
    expect(text("GEOCODING_FAILED")).toBe("Not available");
    // Shared but no city: never another place in its place.
    expect(text("BROWSER_GPS", null)).toBe("Not available");
    expect(text(null)).toBeNull();
  });

  it("marks only a real city as a city, and explains each outcome", () => {
    expect(submissionLocationDisplay({ submission_location_source: "BROWSER_GPS", submission_city: "Mysuru" })).toEqual({
      text: "Mysuru",
      isCity: true,
      explanation: "Shared by the candidate",
    });
    const denied = submissionLocationDisplay({ submission_location_source: "PERMISSION_DENIED" })!;
    expect(denied.isCity).toBe(false);
    expect(denied.explanation).toMatch(/declined/);
    expect(submissionLocationDisplay({ submission_location_source: "UNAVAILABLE" })!.explanation).toMatch(/timed out/);
  });
});
