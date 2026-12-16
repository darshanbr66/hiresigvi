import { afterEach, describe, expect, it, vi } from "vitest";
import { HINTS_TIMEOUT_MS, appendSystemInfo, collectSystemInfo } from "./systemInfo";

const BRANDS = [
  { brand: "Not_A Brand", version: "24" },
  { brand: "Google Chrome", version: "131" },
];

describe("collectSystemInfo", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("reads what the browser exposes, with full client hints", async () => {
    const getHighEntropyValues = vi.fn(async () => ({
      platformVersion: "15.0.0",
      fullVersionList: [{ brand: "Google Chrome", version: "131.0.6778.86" }],
    }));
    const info = await collectSystemInfo({
      screen: { width: 1920, height: 1080 },
      navigator: {
        language: "en-IN",
        hardwareConcurrency: 8,
        deviceMemory: 8,
        maxTouchPoints: 0,
        userAgentData: { brands: BRANDS, mobile: false, platform: "Windows", getHighEntropyValues },
      },
      timeZone: () => "Asia/Kolkata",
    });
    expect(info).toEqual({
      screen_width: 1920,
      screen_height: 1080,
      language: "en-IN",
      timezone: "Asia/Kolkata",
      cpu_cores: 8,
      device_memory_gb: 8,
      touch_points: 0,
      ua_platform: "Windows",
      ua_mobile: false,
      ua_platform_version: "15.0.0",
      ua_brands: [{ brand: "Google Chrome", version: "131.0.6778.86" }],
    });
    // Only these two high-entropy hints: no model, architecture or bitness.
    expect(getHighEntropyValues).toHaveBeenCalledWith(["platformVersion", "fullVersionList"]);
  });

  it("leaves out what a browser doesn't expose (Firefox, Safari)", async () => {
    const info = await collectSystemInfo({
      screen: { width: 390, height: 844 },
      navigator: { language: "en-GB", hardwareConcurrency: 4, maxTouchPoints: 5 },
      timeZone: () => "Europe/London",
    });
    expect(info).toEqual({
      screen_width: 390,
      screen_height: 844,
      language: "en-GB",
      timezone: "Europe/London",
      cpu_cores: 4,
      touch_points: 5,
    });
  });

  it("never waits more than the cap for client hints, and never rejects", async () => {
    vi.useFakeTimers();
    const pending = collectSystemInfo({
      navigator: {
        userAgentData: { brands: BRANDS, platform: "Windows", getHighEntropyValues: () => new Promise(() => {}) },
      },
    });
    await vi.advanceTimersByTimeAsync(HINTS_TIMEOUT_MS);
    expect(await pending).toEqual({ ua_platform: "Windows", ua_brands: BRANDS });

    vi.useRealTimers();
    const rejecting = await collectSystemInfo({
      navigator: { userAgentData: { getHighEntropyValues: () => Promise.reject(new Error("denied")) } },
    });
    expect(rejecting).toEqual({});
    const throwing = await collectSystemInfo({
      timeZone: () => {
        throw new Error("no Intl");
      },
    });
    expect(throwing).toEqual({});
  });

  it("asks for no permission and stores nothing in the browser", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const geolocation = vi.fn(() => undefined);
    Object.defineProperty(navigator, "geolocation", { configurable: true, get: geolocation });
    await collectSystemInfo();
    expect(setItem).not.toHaveBeenCalled();
    expect(geolocation).not.toHaveBeenCalled();
  });
});

describe("appendSystemInfo", () => {
  it("sends the information as one JSON field, and nothing when empty", () => {
    const form = new FormData();
    appendSystemInfo(form, { language: "en-IN", cpu_cores: 8 });
    expect(JSON.parse(form.get("client_info") as string)).toEqual({ language: "en-IN", cpu_cores: 8 });

    const empty = new FormData();
    appendSystemInfo(empty, {});
    appendSystemInfo(empty, null);
    expect([...empty.keys()]).toEqual([]);
  });
});
