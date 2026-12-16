import { describe, expect, it } from "vitest";
import {
  browserLabel,
  formatAppliedAt,
  submissionLocationDisplay,
  systemSummary,
} from "./applicationDisplay";

describe("formatAppliedAt", () => {
  it("shows the stored instant's date, weekday and time in the given timezone, without the offset", () => {
    // 20:45 UTC on Monday is 02:15 on Tuesday in India.
    const iso = "2026-12-14T20:45:00+00:00";
    expect(formatAppliedAt(iso, { locale: "en-GB", timeZone: "Asia/Kolkata" })).toEqual({
      date: "15 Dec 2026",
      weekday: "Tue",
      time: expect.stringMatching(/^0?2:15$/),
    });
    expect(formatAppliedAt(iso, { locale: "en-GB", timeZone: "UTC" })).toMatchObject({
      date: "14 Dec 2026",
      weekday: "Mon",
      time: expect.stringMatching(/^20:45$/),
    });
  });
});

describe("submissionLocationDisplay", () => {
  it("shows the most specific place known, in one compact line", () => {
    const resolved = { submission_location_status: "RESOLVED" as const };
    expect(
      submissionLocationDisplay({
        ...resolved,
        submission_city: "Mysuru",
        submission_state: "Karnataka",
        submission_country: "India",
      }),
    ).toEqual({ text: "Mysuru, Karnataka", explanation: expect.stringMatching(/IP address/) });
    expect(submissionLocationDisplay({ ...resolved, submission_state: "Karnataka", submission_country: "India" })?.text).toBe(
      "Karnataka, India",
    );
    expect(submissionLocationDisplay({ ...resolved, submission_country: "India" })?.text).toBe("India");
    expect(
      submissionLocationDisplay({ submission_location_status: "LEGACY_BROWSER_GPS", submission_city: "Pune" })?.text,
    ).toBe("Pune");
  });

  it("is null, so nothing is shown, whenever there is no place", () => {
    for (const status of ["NOT_FOUND", "NO_CLIENT_IP", "UNAVAILABLE"] as const) {
      expect(submissionLocationDisplay({ submission_location_status: status })).toBeNull();
    }
    // A place on a status that can't have one, or blank names, show nothing too.
    expect(submissionLocationDisplay({ submission_location_status: "NO_CLIENT_IP", submission_city: "Pune" })).toBeNull();
    expect(
      submissionLocationDisplay({ submission_location_status: "RESOLVED", submission_city: "  ", submission_country: "" }),
    ).toBeNull();
    expect(submissionLocationDisplay({ submission_location_status: null })).toBeNull();
    expect(submissionLocationDisplay({})).toBeNull();
  });
});

describe("systemSummary", () => {
  it("is OS · browser major version · device type, leaving out what is unknown", () => {
    expect(
      systemSummary({
        operating_system: "Windows 11",
        browser_name: "Chrome",
        browser_version: "131.0.6778.86",
        device_type: "desktop",
      }),
    ).toBe("Windows 11 · Chrome 131 · Computer");
    expect(systemSummary({ browser_name: "Safari", device_type: "mobile" })).toBe("Safari · Mobile");
    expect(systemSummary({ device_type: "toaster" })).toBeNull();
    expect(systemSummary(null)).toBeNull();
    expect(browserLabel({ browser_name: "Firefox" })).toBe("Firefox");
  });
});
