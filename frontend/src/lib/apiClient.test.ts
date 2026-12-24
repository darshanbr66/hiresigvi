import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, REQUEST_TIMEOUT_MS, apiClient, timeoutFor } from "./apiClient";
import {
  MUTATION_TIMEOUT_MESSAGE,
  NETWORK_MESSAGE,
  OFFLINE_MESSAGE,
  SERVER_MESSAGE,
  TIMEOUT_MESSAGE,
} from "./apiErrors";
import { getConnectivity, resetConnectivityForTests } from "./connectivity";

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("apiClient.getPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns the page and the total from X-Total-Count, and authenticates", async () => {
    const fetchMock = stubFetch(
      new Response(JSON.stringify([{ id: "a" }, { id: "b" }]), {
        status: 200,
        headers: { "X-Total-Count": "137" },
      }),
    );

    const page = await apiClient.getPage<{ id: string }>("/api/v1/x?limit=2", "tok");

    expect(page).toEqual({ items: [{ id: "a" }, { id: "b" }], total: 137 });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(init.credentials).toBe("include");
  });

  it("falls back to the page size when the header is missing or garbled", async () => {
    stubFetch(new Response(JSON.stringify([1, 2, 3]), { status: 200 }));
    expect((await apiClient.getPage("/x", "t")).total).toBe(3);

    stubFetch(new Response(JSON.stringify([1, 2]), { status: 200, headers: { "X-Total-Count": "lots" } }));
    expect((await apiClient.getPage("/x", "t")).total).toBe(2);
  });

  it("reports the server's error like every other call", async () => {
    const body = { error: { code: "validation_error", message: "Bad range.", request_id: null } };
    stubFetch(new Response(JSON.stringify(body), { status: 422 }));

    const failure = apiClient.getPage("/x", "t");
    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await expect(failure).rejects.toMatchObject({
      status: 422,
      code: "validation_error",
      message: "Bad range.",
    });
  });
});

describe("apiClient error normalization", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports a failure to connect as a friendly network error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const failure = apiClient.get("/x", "t");
    await expect(failure).rejects.toMatchObject({ status: 0, code: "network_error", kind: "network" });
    await expect(failure).rejects.not.toMatchObject({ message: "Failed to fetch" });
  });

  it("never shows a non-JSON error page", async () => {
    stubFetch(new Response("<html>502 Bad Gateway</html>", { status: 502 }));
    await expect(apiClient.post("/x", {}, "t")).rejects.toMatchObject({
      status: 502,
      message: "We couldn't complete this request. Please try again.",
    });
  });

  it("keeps the server's text and request id for diagnostics", async () => {
    const body = { error: { code: "http_error", message: "Not Found", request_id: "req-1" } };
    stubFetch(new Response(JSON.stringify(body), { status: 404 }));
    const error = (await apiClient.get("/x", "t").catch((e: unknown) => e)) as ApiError;
    expect(error.serverMessage).toBe("Not Found");
    expect(error.requestId).toBe("req-1");
    expect(error.message).not.toBe("Not Found");
  });

  it("exposes field issues in plain wording for forms", async () => {
    const body = {
      error: {
        code: "validation_error",
        message: "email: Field required",
        request_id: null,
        details: [{ field: "email", message: "Field required" }],
      },
    };
    stubFetch(new Response(JSON.stringify(body), { status: 422 }));
    const error = (await apiClient.postForm("/x", new FormData()).catch((e: unknown) => e)) as ApiError;
    expect(error.fieldIssues).toEqual([{ field: "email", message: "This field is required." }]);
    expect(error.message).toBe("Email: This field is required.");
  });
});

describe("apiClient time limits", () => {
  it("chooses a limit by what the call does", () => {
    expect(timeoutFor("/api/v1/recruiter/jobs", "read")).toBe(REQUEST_TIMEOUT_MS.read);
    expect(timeoutFor("/api/v1/recruiter/jobs", "write")).toBe(REQUEST_TIMEOUT_MS.write);
    expect(timeoutFor("/api/v1/recruiter/applications/export", "download")).toBe(REQUEST_TIMEOUT_MS.download);
    expect(timeoutFor("/api/v1/public/org/acme/apply", "upload")).toBe(REQUEST_TIMEOUT_MS.upload);
    expect(timeoutFor("/api/v1/recruiter/ai/query", "write")).toBe(REQUEST_TIMEOUT_MS.ai);
    expect(timeoutFor("/api/v1/public/ai/chat", "write")).toBe(REQUEST_TIMEOUT_MS.ai);
    expect(timeoutFor("/api/v1/recruiter/applications/a1/screening", "write")).toBe(REQUEST_TIMEOUT_MS.ai);
    expect(timeoutFor("/api/v1/public/org/acme/apply/draft/education/recheck", "write")).toBe(REQUEST_TIMEOUT_MS.ai);
  });

  it("never times out the session endpoints (an abandoned refresh could revoke the session)", () => {
    expect(timeoutFor("/api/v1/recruiter/auth/refresh", "write")).toBeNull();
    expect(timeoutFor("/api/v1/recruiter/auth/login", "write")).toBeNull();
    expect(timeoutFor("/api/v1/recruiter/auth/logout", "write")).toBeNull();
    // Only those three: /auth/me is an ordinary read.
    expect(timeoutFor("/api/v1/recruiter/auth/me", "read")).toBe(REQUEST_TIMEOUT_MS.read);
  });
});

describe("apiClient failures without a response", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetConnectivityForTests();
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
  });

  afterEach(() => {
    resetConnectivityForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A server that accepts the request and never answers (until aborted). */
  function hangingFetch() {
    const fetchMock = vi.fn(
      (url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          if (String(url).endsWith("/healthz")) {
            resolve(new Response("{}", { status: 200 }));
            return;
          }
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("gives up on a hung read after the read limit, as a timeout", async () => {
    hangingFetch();
    const failure = apiClient.get("/api/v1/recruiter/jobs", "t").catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS.read - 1);
    let settled = false;
    void failure.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const error = (await failure) as ApiError;
    expect(error).toMatchObject({ status: 0, code: "timeout", kind: "timeout", message: TIMEOUT_MESSAGE });
    expect(error.isConnectivityFailure).toBe(true);
  });

  it("says a timed-out change may have gone through, so the user checks before resubmitting", async () => {
    hangingFetch();
    const failure = apiClient.post("/api/v1/recruiter/jobs", { title: "x" }, "t").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS.write);
    expect(await failure).toMatchObject({ code: "timeout", message: MUTATION_TIMEOUT_MESSAGE });
  });

  it("waits for a session refresh however long it takes", async () => {
    const fetchMock = hangingFetch();
    let settled = false;
    void apiClient.post("/api/v1/recruiter/auth/refresh").finally(() => (settled = true)).catch(() => {});

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(settled).toBe(false);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.signal).toBeUndefined();
  });

  it("reports the browser being offline as offline, not as a server problem", async () => {
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => false });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const error = (await apiClient.get("/x", "t").catch((e: unknown) => e)) as ApiError;
    expect(error).toMatchObject({ status: 0, code: "offline", kind: "offline", message: OFFLINE_MESSAGE });
  });

  it("asks the connectivity check about a failed connection, but not about an answered 4xx", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith("/healthz")) throw new TypeError("Failed to fetch");
      if (String(url).endsWith("/missing")) {
        return new Response(JSON.stringify({ error: { code: "not_found", message: "Gone.", request_id: null } }), {
          status: 404,
        });
      }
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchMock);
    const healthChecks = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/healthz")).length;

    await apiClient.get("/missing", "t").catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(healthChecks()).toBe(0);
    expect(getConnectivity().status).toBe("online");

    await apiClient.get("/x", "t").catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(healthChecks()).toBe(1);
    expect(getConnectivity().status).toBe("unreachable");
  });

  it("treats a proxy's 502/503/504 page as a possible outage, but not one the API wrote", () => {
    expect(new ApiError("x", 503, "unknown_error").isConnectivityFailure).toBe(true);
    expect(new ApiError("x", 502, "unknown_error").isConnectivityFailure).toBe(true);
    expect(new ApiError("x", 503, "maintenance_mode").isConnectivityFailure).toBe(false);
    expect(new ApiError("x", 502, "bad_gateway").isConnectivityFailure).toBe(false);
    expect(new ApiError("x", 500, "internal_error").isConnectivityFailure).toBe(false);
    expect(new ApiError("x", 500, "unknown_error").isConnectivityFailure).toBe(false);
  });

  it("shows a 500 with the API envelope as a server error, never as a connection problem", async () => {
    const body = { error: { code: "internal_error", message: "An unexpected error occurred.", request_id: "r1" } };
    stubFetch(new Response(JSON.stringify(body), { status: 500 }));
    const error = (await apiClient.get("/x", "t").catch((e: unknown) => e)) as ApiError;
    expect(error).toMatchObject({ status: 500, kind: "server", message: SERVER_MESSAGE, requestId: "r1" });
    expect(error.message).not.toBe(NETWORK_MESSAGE);
  });
});
