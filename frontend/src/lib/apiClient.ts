/**
 * Thin fetch wrapper — the one place that knows the backend base URL and
 * how to turn a non-2xx response into a typed error. Feature code calls
 * through this (or a feature-specific service built on top of it), never
 * `fetch` directly, so audience base paths and error handling stay
 * consistent (see docs/api.md).
 *
 * `credentials: "include"` on every call so the recruiter refresh-token
 * cookie (httpOnly, set by the backend) is sent/received automatically —
 * see docs/architecture.md § 4.
 *
 * Every call has a time limit (`timeoutFor`), and a failure that may mean
 * the API as a whole is down is reported to lib/connectivity.ts, which
 * checks and decides (docs/developer-guide.md § Error handling).
 */

import { API_BASE_URL } from "./apiConfig";
import {
  MUTATION_TIMEOUT_MESSAGE,
  NETWORK_ERROR_CODE,
  NETWORK_MESSAGE,
  OFFLINE_ERROR_CODE,
  OFFLINE_MESSAGE,
  TIMEOUT_ERROR_CODE,
  TIMEOUT_MESSAGE,
  UNKNOWN_ERROR_CODE,
  friendlyMessage,
  humanizeDetails,
  isConnectivityFailure,
  kindFor,
  parseRetryAfter,
  type ApiErrorKind,
} from "./apiErrors";
import { reportApiReachable, reportConnectivityProblem } from "./connectivity";

/** Time limits, by what a call does. A limit only bounds the wait for the
 * response to start; a download already under way is never cut off. */
export const REQUEST_TIMEOUT_MS = {
  /** GET and read-only POSTs (searches). */
  read: 30_000,
  /** Creates, updates, deletes. */
  write: 60_000,
  /** File downloads/exports, which the server may assemble first. */
  download: 120_000,
  /** AI work: screening, the AI workspace, the Zodi assistant, education
   * document checks. The backend's own provider limits (45s, with
   * fallbacks to further providers) add up to well over a minute. */
  ai: 180_000,
  /** Multipart uploads; the public application submit also screens. */
  upload: 300_000,
} as const;

/**
 * The session endpoints have no client time limit. Every refresh rotates the
 * refresh-token cookie, and presenting an already-rotated token revokes the
 * whole session family (features/auth/AuthContext.tsx). Abandoning a refresh
 * the server may still complete could lose the new cookie and sign the user
 * out everywhere, so these wait for the server's answer however long it takes.
 */
const UNTIMED_PATHS = /\/auth\/(refresh|login|logout)$/;
const AI_PATHS = /\/ai\/|\/screening$|\/education\/recheck$/;

type CallKind = "read" | "write" | "download" | "upload";

export function timeoutFor(path: string, kind: CallKind): number | null {
  const bare = path.split("?")[0];
  if (UNTIMED_PATHS.test(bare)) return null;
  if (kind === "upload") return REQUEST_TIMEOUT_MS.upload;
  if (AI_PATHS.test(bare)) return REQUEST_TIMEOUT_MS.ai;
  if (kind === "download") return REQUEST_TIMEOUT_MS.download;
  return kind === "write" ? REQUEST_TIMEOUT_MS.write : REQUEST_TIMEOUT_MS.read;
}

function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** The error for a request that got no response. */
function noResponseError(timedOut: boolean, kind: CallKind): ApiError {
  if (browserOffline()) return new ApiError(OFFLINE_MESSAGE, 0, OFFLINE_ERROR_CODE);
  if (timedOut) {
    const message = kind === "write" || kind === "upload" ? MUTATION_TIMEOUT_MESSAGE : TIMEOUT_MESSAGE;
    return new ApiError(message, 0, TIMEOUT_ERROR_CODE);
  }
  return new ApiError(NETWORK_MESSAGE, 0, NETWORK_ERROR_CODE);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: { field: string; message: string }[];
  /** Structured context the backend attached to this error (the envelope's
   * `error.data`) — e.g. the id of the candidate a create collided with, or
   * the date a reapply window opens. Shape varies by `code`. */
  readonly data: Record<string, unknown> | null;
  /** The server's own message, before `friendlyMessage` (for diagnostics;
   * show `message`). */
  readonly serverMessage: string;
  /** The backend's request id, for support/log correlation. */
  readonly requestId: string | null;
  /** For a 429: whole seconds until a retry may succeed, from the
   * response's `Retry-After` header (`null` when it didn't say). */
  readonly retryAfterSeconds: number | null;

  constructor(
    message: string,
    status: number,
    code: string,
    details: { field: string; message: string }[] = [],
    data: Record<string, unknown> | null = null,
    extra: { serverMessage?: string; requestId?: string | null; retryAfterSeconds?: number | null } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.data = data;
    this.serverMessage = extra.serverMessage ?? message;
    this.requestId = extra.requestId ?? null;
    this.retryAfterSeconds = extra.retryAfterSeconds ?? null;
  }

  /** What kind of failure this is (validation, auth, permission, …). */
  get kind(): ApiErrorKind {
    return kindFor(this.status, this.code);
  }

  /** True when this may mean the API as a whole is unavailable (no
   * response, a timeout, a gateway error with no API envelope) rather than
   * the API refusing this one request. */
  get isConnectivityFailure(): boolean {
    return isConnectivityFailure(this.status, this.code);
  }

  /** Field-level problems from a validation error, in plain wording. */
  get fieldIssues(): { field: string; message: string }[] {
    return humanizeDetails(this.details);
  }
}

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    request_id: string | null;
    details?: { field: string; message: string }[];
    data?: Record<string, unknown>;
  };
}

interface RequestOptions {
  accessToken?: string;
  body?: unknown;
}

/** `fetch` with a time limit. A request that gets no response becomes an
 * ApiError with status 0 (offline, timeout or network) instead of the
 * browser's raw "Failed to fetch", and is reported to the connectivity
 * check. */
async function send(path: string, init: RequestInit, kind: CallKind): Promise<Response> {
  const limit = timeoutFor(path, kind);
  const controller = limit === null ? null : new AbortController();
  let timedOut = false;
  const timer =
    controller === null
      ? null
      : setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, limit as number);
  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      credentials: "include",
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (response.ok) reportApiReachable();
    return response;
  } catch {
    reportConnectivityProblem();
    throw noResponseError(timedOut, kind);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** The one place a non-2xx response becomes an ApiError. */
async function toApiError(response: Response): Promise<ApiError> {
  const error = await parseApiError(response);
  if (error.isConnectivityFailure) reportConnectivityProblem();
  else reportApiReachable();
  return error;
}

async function parseApiError(response: Response): Promise<ApiError> {
  let code = UNKNOWN_ERROR_CODE;
  let serverMessage = "";
  let details: { field: string; message: string }[] = [];
  let data: Record<string, unknown> | null = null;
  let requestId: string | null = null;
  try {
    const body = (await response.json()) as ErrorEnvelope;
    code = body.error?.code ?? code;
    serverMessage = body.error?.message ?? "";
    details = body.error?.details ?? [];
    data = body.error?.data ?? null;
    requestId = body.error?.request_id ?? null;
  } catch {
    // Non-JSON error body (e.g. a proxy's HTML page) — never shown as-is.
  }
  const message = friendlyMessage({ status: response.status, code, message: serverMessage, details });
  const retryAfterSeconds = response.status === 429 ? parseRetryAfter(response.headers.get("Retry-After")) : null;
  return new ApiError(message, response.status, code, details, data, { serverMessage, requestId, retryAfterSeconds });
}

function authHeaders(accessToken?: string): Record<string, string> {
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
}

async function request<T>(path: string, method: string, options?: RequestOptions): Promise<T> {
  const headers = authHeaders(options?.accessToken);
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await send(
    path,
    {
      method,
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    },
    method === "GET" ? "read" : "write",
  );

  if (!response.ok) {
    throw await toApiError(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

async function requestForm<T>(path: string, formData: FormData, accessToken?: string): Promise<T> {
  const response = await send(path, { method: "POST", headers: authHeaders(accessToken), body: formData }, "upload");
  if (!response.ok) {
    throw await toApiError(response);
  }
  return response.json() as Promise<T>;
}

/** A multipart POST that reports upload progress (0–1) — `fetch` can't, so
 * this is the one XMLHttpRequest in the client. Errors become the same
 * ApiError as every other call. */
function requestFormWithProgress<T>(
  path: string,
  formData: FormData,
  onProgress: (fraction: number) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE_URL}${path}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    const limit = timeoutFor(path, "upload");
    if (limit !== null) xhr.timeout = limit;
    const noResponse = (timedOut: boolean) => {
      reportConnectivityProblem();
      reject(noResponseError(timedOut, "upload"));
    };
    xhr.onerror = () => noResponse(false);
    xhr.ontimeout = () => noResponse(true);
    xhr.onload = () => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const retryAfter = xhr.getResponseHeader("Retry-After");
      if (retryAfter) headers["Retry-After"] = retryAfter;
      const response = new Response(xhr.responseText || null, { status: xhr.status, headers });
      if (!response.ok) {
        toApiError(response).then(reject, reject);
        return;
      }
      reportApiReachable();
      onProgress(1);
      response.json().then((body) => resolve(body as T), reject);
    };
    xhr.send(formData);
  });
}

/** The file name a `Content-Disposition` header gives: the exact UTF-8
 * `filename*` (RFC 6266) when present, else the plain `filename`. */
export function dispositionFilename(disposition: string | null): string | null {
  if (!disposition) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      // A malformed encoding falls back to the plain name below.
    }
  }
  return /filename="([^"]+)"/.exec(disposition)?.[1] ?? null;
}

/** A file download. With `body`, a JSON POST (e.g. a bulk download whose
 * selection is too long for a URL). `headers` lets the caller read what
 * the server reported about the file. */
async function requestBlob(
  path: string,
  accessToken: string,
  body?: unknown,
): Promise<{ blob: Blob; filename: string | null; headers?: Headers }> {
  const headers = authHeaders(accessToken);
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await send(
    path,
    body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) },
    "download",
  );

  if (!response.ok) {
    throw await toApiError(response);
  }

  const filename = dispositionFilename(response.headers.get("content-disposition"));
  return { blob: await response.blob(), filename, headers: response.headers };
}

export interface PagedResult<T> {
  items: T[];
  /** Matches across *all* pages (the `X-Total-Count` header), not `items.length`. */
  total: number;
}

/** A list endpoint that pages server-side: the body is the page, and the total
 * number of matches travels in the `X-Total-Count` response header. */
async function requestPage<T>(path: string, accessToken: string, body?: unknown): Promise<PagedResult<T>> {
  const headers = authHeaders(accessToken);
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await send(
    path,
    body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) },
    "read",
  );

  if (!response.ok) {
    throw await toApiError(response);
  }

  const items = (await response.json()) as T[];
  const header = response.headers.get("X-Total-Count");
  const total = header === null || header.trim() === "" ? Number.NaN : Number(header);
  // A missing/garbled header (e.g. a proxy stripped it) degrades to "what we got".
  return { items, total: Number.isInteger(total) && total >= 0 ? total : items.length };
}

export const apiClient = {
  /** Like `get`, for list endpoints that page on the server. */
  getPage: <T>(path: string, accessToken: string) => requestPage<T>(path, accessToken),
  /** A search sent as a JSON POST (e.g. so typed personal details never sit
   * in a URL), paged like `getPage`. */
  postPage: <T>(path: string, body: unknown, accessToken: string) =>
    requestPage<T>(path, accessToken, body),
  get: <T>(path: string, accessToken?: string) => request<T>(path, "GET", { accessToken }),
  post: <T>(path: string, body?: unknown, accessToken?: string) =>
    request<T>(path, "POST", { body, accessToken }),
  patch: <T>(path: string, body?: unknown, accessToken?: string) =>
    request<T>(path, "PATCH", { body, accessToken }),
  put: <T>(path: string, body?: unknown, accessToken?: string) =>
    request<T>(path, "PUT", { body, accessToken }),
  /** `body` is optional: bulk deletes send the ids/confirmation as JSON. */
  delete: <T = void>(path: string, accessToken?: string, body?: unknown) =>
    request<T>(path, "DELETE", { accessToken, body }),
  /** For multipart/form-data submissions (e.g. a resume upload) — the
   * browser sets the Content-Type boundary itself, so this deliberately
   * skips the JSON headers/serialization `request()` always applies.
   * `accessToken` is optional since public (unauthenticated) endpoints use
   * this too. */
  postForm: <T>(path: string, formData: FormData, accessToken?: string) =>
    requestForm<T>(path, formData, accessToken),
  /** `postForm` for a public upload that shows progress. */
  postFormWithProgress: <T>(path: string, formData: FormData, onProgress: (fraction: number) => void) =>
    requestFormWithProgress<T>(path, formData, onProgress),
  getBlob: (path: string, accessToken: string) => requestBlob(path, accessToken),
  /** `getBlob` as a JSON POST. */
  postBlob: (path: string, body: unknown, accessToken: string) =>
    requestBlob(path, accessToken, body),
};
