import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addResumeGate,
  checkConnectivity,
  getConnectivity,
  reportApiReachable,
  reportConnectivityProblem,
  resetConnectivityForTests,
  startConnectivity,
  waitUntilReachable,
} from "./connectivity";

/** A stand-in for the backend: `/healthz` answers 200 while `up`, and a
 * stopped server refuses the connection (fetch rejects). */
function stubBackend() {
  const backend = { up: true, healthChecks: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).endsWith("/healthz")) backend.healthChecks += 1;
      if (!backend.up) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }),
  );
  return backend;
}

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}

function setBrowserOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("connectivity", () => {
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    // Re-check waits are jittered ±20%; pin the jitter to its midpoint so
    // the schedule the tests count against is exact (2s, 4s, 8s, 15s, then
    // 30s). The jitter's range has its own test below.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    resetConnectivityForTests();
    stop = startConnectivity();
  });

  afterEach(() => {
    stop();
    resetConnectivityForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("jitters each re-check wait by at most ±20%", async () => {
    const backend = stubBackend();
    backend.up = false;
    const waitAfterFirstFailure = async (random: number) => {
      vi.mocked(Math.random).mockReturnValue(random);
      resetConnectivityForTests();
      stop();
      stop = startConnectivity();
      reportConnectivityProblem();
      await advance(0);
      expect(getConnectivity().status).toBe("unreachable");
      return (getConnectivity().nextCheckAt as number) - Date.now();
    };

    expect(await waitAfterFirstFailure(0)).toBe(1_600);
    expect(await waitAfterFirstFailure(0.5)).toBe(2_000);
    expect(await waitAfterFirstFailure(0.999999)).toBe(2_400);
  });

  it("stays online when one request fails but /healthz answers (no false outage)", async () => {
    const backend = stubBackend();

    reportConnectivityProblem();
    await advance(0);

    expect(backend.healthChecks).toBe(1);
    expect(getConnectivity().status).toBe("online");
    expect(getConnectivity().recoveredAt).toBeNull();
  });

  it("checks once however many requests fail together", async () => {
    const backend = stubBackend();
    backend.up = false;

    for (let i = 0; i < 6; i++) reportConnectivityProblem();
    await advance(0);

    expect(backend.healthChecks).toBe(1);
    expect(getConnectivity().status).toBe("unreachable");
    // Already known to be down: more failures don't add checks.
    reportConnectivityProblem();
    await advance(0);
    expect(backend.healthChecks).toBe(1);
  });

  it("re-checks with backoff while down, and recovers when the API is back", async () => {
    const backend = stubBackend();
    backend.up = false;
    reportConnectivityProblem();
    await advance(0);
    expect(getConnectivity().status).toBe("unreachable");

    // Backoff 2s, 4s, 8s, 15s (jitter pinned): 4 more checks by 29s, not dozens.
    await advance(36_000);
    expect(backend.healthChecks).toBe(5);
    // Then every ~30s.
    await advance(36_000);
    expect(backend.healthChecks).toBe(6);

    backend.up = true;
    await advance(36_000);
    expect(getConnectivity().status).toBe("online");
    expect(getConnectivity().recoveredAt).not.toBeNull();
    const checks = backend.healthChecks;
    await advance(120_000);
    expect(backend.healthChecks).toBe(checks); // no probing once online
  });

  it("checks immediately on Retry now", async () => {
    const backend = stubBackend();
    backend.up = false;
    reportConnectivityProblem();
    await advance(0);

    backend.up = true;
    await checkConnectivity();

    expect(backend.healthChecks).toBe(2);
    expect(getConnectivity().status).toBe("online");
  });

  it("does not probe while the tab is hidden, and checks as soon as it is visible", async () => {
    const backend = stubBackend();
    backend.up = false;
    reportConnectivityProblem();
    await advance(0);
    setVisibility("hidden");

    await advance(5 * 60_000);
    expect(backend.healthChecks).toBe(1); // a timer that comes due while hidden skips its probe

    backend.up = true;
    setVisibility("visible");
    await advance(0);
    expect(getConnectivity().status).toBe("online");
  });

  it("goes offline with the browser (no probes) and checks when it is back online", async () => {
    const backend = stubBackend();

    setBrowserOnline(false);
    expect(getConnectivity().status).toBe("offline");
    await advance(5 * 60_000);
    expect(backend.healthChecks).toBe(0);

    setBrowserOnline(true);
    await advance(0);
    expect(backend.healthChecks).toBe(1);
    expect(getConnectivity().status).toBe("online");
  });

  it("drives TanStack Query's onlineManager, so queries pause while the API is down", async () => {
    const backend = stubBackend();
    const unsubscribe = onlineManager.subscribe(() => {});
    expect(onlineManager.isOnline()).toBe(true);

    backend.up = false;
    reportConnectivityProblem();
    await advance(0);
    expect(onlineManager.isOnline()).toBe(false);

    backend.up = true;
    await checkConnectivity();
    expect(onlineManager.isOnline()).toBe(true);
    unsubscribe();
  });

  it("runs resume gates before reporting the API as back", async () => {
    const backend = stubBackend();
    backend.up = false;
    reportConnectivityProblem();
    await advance(0);

    const order: string[] = [];
    addResumeGate(async () => {
      order.push(`gate while ${getConnectivity().status}`);
    });
    void waitUntilReachable().then(() => order.push("reachable"));

    backend.up = true;
    await checkConnectivity();
    await advance(0);

    expect(order).toEqual(["gate while unreachable", "reachable"]);
  });

  it("treats a real API response as proof it is reachable", async () => {
    const backend = stubBackend();
    backend.up = false;
    reportConnectivityProblem();
    await advance(0);
    expect(getConnectivity().status).toBe("unreachable");

    reportApiReachable();
    await advance(0);
    expect(getConnectivity().status).toBe("online");
  });
});
