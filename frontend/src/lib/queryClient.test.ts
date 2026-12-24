import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiClient } from "./apiClient";
import { getConnectivity, resetConnectivityForTests, startConnectivity } from "./connectivity";
import { createQueryClient, queryRetryDelay, shouldRetryQuery } from "./queryClient";

describe("shouldRetryQuery", () => {
  it.each([400, 401, 403, 404, 409, 422, 429])("never retries a %i", (status) => {
    expect(shouldRetryQuery(0, new ApiError("x", status, "some_code"))).toBe(false);
  });

  it("retries a connectivity failure up to 3 times", () => {
    const down = new ApiError("x", 0, "network_error");
    expect([0, 1, 2, 3].map((n) => shouldRetryQuery(n, down))).toEqual([true, true, true, false]);
    expect(shouldRetryQuery(0, new ApiError("x", 0, "timeout"))).toBe(true);
    // A proxy's 502/503/504 page (no API envelope) is an outage too.
    expect(shouldRetryQuery(0, new ApiError("x", 503, "unknown_error"))).toBe(true);
  });

  it("retries a server error twice, except what retrying can't change", () => {
    const failed = new ApiError("x", 500, "internal_error");
    expect([0, 1, 2].map((n) => shouldRetryQuery(n, failed))).toEqual([true, true, false]);
    expect(shouldRetryQuery(0, new ApiError("x", 503, "maintenance_mode"))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError("x", 503, "service_unavailable"))).toBe(false);
  });

  it("backs off 1s, 2s, 4s, capped at 8s", () => {
    expect([0, 1, 2, 3, 6].map(queryRetryDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 8_000]);
  });
});

/**
 * The real query client, API client and connectivity module against a
 * stubbed backend that can be stopped and started.
 */
describe("queries and mutations during an outage", () => {
  let stop: () => void;
  const backend = { up: true, requests: [] as string[] };

  beforeEach(() => {
    vi.useFakeTimers();
    // The connectivity re-check waits are jittered ±20% (Math.random). Pin
    // the jitter to its midpoint so the probe schedule — and so when the
    // recovery below is noticed — is exact: 30s between checks during a
    // long outage, never up to 36s. connectivity.test covers the jitter.
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
    resetConnectivityForTests();
    stop = startConnectivity();
    backend.up = true;
    backend.requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = String(url).replace(/^https?:\/\/[^/]+/, "");
        backend.requests.push(`${init?.method ?? "GET"} ${path}`);
        if (!backend.up) throw new TypeError("Failed to fetch");
        return new Response(JSON.stringify({ ok: true, path }), { status: 200 });
      }),
    );
  });

  afterEach(() => {
    stop();
    resetConnectivityForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const dataRequests = () => backend.requests.filter((r) => !r.endsWith("/healthz"));

  it("pauses a query while the API is down (no error, no request storm) and resumes it", async () => {
    const client = createQueryClient();
    client.mount();
    backend.up = false;

    const observerResult: { status?: string; fetchStatus?: string } = {};
    const { QueryObserver } = await import("@tanstack/react-query");
    const observer = new QueryObserver(client, {
      queryKey: ["jobs"],
      queryFn: () => apiClient.get("/api/v1/recruiter/jobs", "token"),
      refetchInterval: 5_000,
    });
    const unsubscribe = observer.subscribe((result) => {
      observerResult.status = result.status;
      observerResult.fetchStatus = result.fetchStatus;
    });

    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(getConnectivity().status).toBe("unreachable");
    // Paused, not failed: the page shows no error for it.
    expect(observerResult.status).toBe("pending");
    expect(observerResult.fetchStatus).toBe("paused");
    // The failed first attempt (plus at most one retry before the outage
    // was confirmed) — the 5s poll sent nothing in three minutes.
    expect(dataRequests().length).toBeLessThanOrEqual(2);

    backend.up = true;
    // The next check is at most 30s away (jitter pinned above).
    await vi.advanceTimersByTimeAsync(31_000);
    expect(getConnectivity().status).toBe("online");
    expect(observerResult.status).toBe("success");

    unsubscribe();
    client.unmount();
  });

  it("fails a mutation at once during an outage and never sends it again on recovery", async () => {
    const client = createQueryClient();
    client.mount();
    backend.up = false;

    const mutation = client.getMutationCache().build(client, {
      mutationFn: () => apiClient.post("/api/v1/recruiter/jobs", { title: "Engineer" }, "token"),
    });
    const outcome = mutation.execute(undefined).then(
      () => "sent",
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(0);
    const error = await outcome;

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe("network");
    expect(backend.requests.filter((r) => r.startsWith("POST"))).toHaveLength(1);

    backend.up = true;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(getConnectivity().status).toBe("online");
    // Still exactly one POST: nothing was replayed.
    expect(backend.requests.filter((r) => r.startsWith("POST"))).toHaveLength(1);
    client.unmount();
  });
});
