import { ApiError } from "../../lib/apiClient";

/*
 * Helpers for the branded error pages and the error boundaries
 * (shared/components/errors/). Nothing here ever surfaces an error's
 * message or stack: only a request id the backend issued, and only when it
 * looks like one.
 */

/** Messages browsers use when a lazily-loaded chunk can't be fetched —
 * typically a page left open across a deployment, whose old chunk files
 * are gone (Chrome/Edge, Firefox, Safari, and webpack-style names). */
const CHUNK_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Loading (CSS )?chunk [\w-]+ failed/i;

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "ChunkLoadError" || CHUNK_ERROR_PATTERN.test(error.message);
}

/** Backend request ids are opaque tokens (app/core/middleware.py); anything
 * else is not shown. */
const REFERENCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** The reference to show support for `error`: the request id of a failed
 * API call, when there is one. A rendering error has none. */
export function safeReferenceId(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.requestId === null) return null;
  return REFERENCE_ID_PATTERN.test(error.requestId) ? error.requestId : null;
}

/** sessionStorage key: when the "new version" Reload was last used. */
export const CHUNK_RELOAD_KEY = "zphirex.chunk-reload-at";
/** A chunk failure this soon after such a reload means reloading didn't
 * help (the files really are missing), so Reload isn't offered again. */
export const CHUNK_RELOAD_GUARD_MS = 60_000;

function readReloadAt(): number | null {
  try {
    const raw = sessionStorage.getItem(CHUNK_RELOAD_KEY);
    const value = raw === null ? NaN : Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** True if the page was reloaded for a new version within the guard
 * window — the guard against a reload loop. */
export function reloadedForNewVersionRecently(now = Date.now()): boolean {
  const at = readReloadAt();
  return at !== null && now - at >= 0 && now - at < CHUNK_RELOAD_GUARD_MS;
}

/** Indirection so tests can observe a reload (jsdom can't perform one). */
export const pageReload = {
  reload: () => window.location.reload(),
};

/** The "new version" Reload: remembers it, then reloads the page. */
export function reloadForNewVersion(): void {
  try {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage unavailable: the reload still happens, the guard just can't
    // remember it.
  }
  pageReload.reload();
}
