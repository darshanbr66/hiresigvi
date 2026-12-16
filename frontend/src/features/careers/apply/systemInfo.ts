/**
 * The browser and device information sent with an application
 * (docs/security.md § 6b): screen size, language, time zone, CPU core
 * count, device memory, touch support and the browser's user-agent client
 * hints. The server derives the operating system, browser and device type
 * from these and the User-Agent header.
 *
 * Nothing is requested from the candidate, no permission prompt is shown,
 * and nothing is stored in the browser. No device identifiers (serial
 * numbers, device model, canvas/audio fingerprints) are read. Collecting
 * never fails or blocks: whatever a browser doesn't expose is left out, and
 * the only asynchronous part (high-entropy client hints) is capped at
 * HINTS_TIMEOUT_MS.
 */

export interface ClientBrand {
  brand: string;
  version: string;
}

/** Mirrors the backend's `ClientSystemInfo`; every field optional. */
export interface ClientSystemInfo {
  screen_width?: number;
  screen_height?: number;
  language?: string;
  timezone?: string;
  cpu_cores?: number;
  device_memory_gb?: number;
  touch_points?: number;
  ua_platform?: string;
  ua_platform_version?: string;
  ua_mobile?: boolean;
  ua_brands?: ClientBrand[];
}

export const HINTS_TIMEOUT_MS = 300;

interface UserAgentData {
  brands?: ClientBrand[];
  mobile?: boolean;
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<{
    platformVersion?: string;
    fullVersionList?: ClientBrand[];
  }>;
}

interface SystemEnvironment {
  screen?: Pick<Screen, "width" | "height"> | null;
  navigator?: Partial<
    Pick<Navigator, "language" | "hardwareConcurrency" | "maxTouchPoints">
  > & { deviceMemory?: number; userAgentData?: UserAgentData };
  timeZone?: () => string | undefined;
}

function defaultEnvironment(): SystemEnvironment {
  if (typeof window === "undefined") return {};
  return {
    screen: window.screen,
    navigator: window.navigator as SystemEnvironment["navigator"],
    timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

function timeout<T>(ms: number): Promise<T | undefined> {
  return new Promise((resolve) => setTimeout(() => resolve(undefined), ms));
}

/** Always resolves; never rejects. */
export async function collectSystemInfo(
  environment: SystemEnvironment = defaultEnvironment(),
): Promise<ClientSystemInfo> {
  const info: ClientSystemInfo = {};
  const nav = environment.navigator;
  try {
    info.screen_width = positiveInt(environment.screen?.width);
    info.screen_height = positiveInt(environment.screen?.height);
    if (typeof nav?.language === "string" && nav.language) info.language = nav.language;
    const zone = environment.timeZone?.();
    if (zone) info.timezone = zone;
    info.cpu_cores = positiveInt(nav?.hardwareConcurrency);
    if (typeof nav?.deviceMemory === "number" && nav.deviceMemory > 0) info.device_memory_gb = nav.deviceMemory;
    if (typeof nav?.maxTouchPoints === "number" && nav.maxTouchPoints >= 0) info.touch_points = nav.maxTouchPoints;

    const ua = nav?.userAgentData;
    if (ua) {
      if (typeof ua.platform === "string" && ua.platform) info.ua_platform = ua.platform;
      if (typeof ua.mobile === "boolean") info.ua_mobile = ua.mobile;
      if (Array.isArray(ua.brands)) info.ua_brands = ua.brands.slice(0, 10);
      if (typeof ua.getHighEntropyValues === "function") {
        const high = await Promise.race([
          ua.getHighEntropyValues(["platformVersion", "fullVersionList"]).catch(() => undefined),
          timeout<undefined>(HINTS_TIMEOUT_MS),
        ]);
        if (high?.platformVersion) info.ua_platform_version = high.platformVersion;
        if (Array.isArray(high?.fullVersionList)) info.ua_brands = high.fullVersionList.slice(0, 10);
      }
    }
  } catch {
    // A browser that throws on any of these just reports less.
  }
  for (const key of Object.keys(info) as (keyof ClientSystemInfo)[]) {
    if (info[key] === undefined) delete info[key];
  }
  return info;
}

/** Adds the information to the submit form as `client_info`. */
export function appendSystemInfo(formData: FormData, info: ClientSystemInfo | null): void {
  if (info && Object.keys(info).length > 0) formData.append("client_info", JSON.stringify(info));
}
