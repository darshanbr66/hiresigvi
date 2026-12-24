import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../../lib/apiClient";
import { retryWaitText } from "../../lib/apiErrors";

/**
 * Tracks a rate-limit wait (HTTP 429 with `Retry-After`) for one action.
 *
 * Nothing is retried automatically. The caller disables its button while
 * `waiting`, can count down in the button's label (`remaining`) and shows
 * `notice` beside its error message. `notice` is fixed when the error
 * arrives, because a live region that changes every second would be read
 * out every second.
 */
export function useRetryAfter() {
  const [until, setUntil] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (until === null) return;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (current >= until) setUntil(null);
    };
    const interval = window.setInterval(tick, 1_000);
    return () => window.clearInterval(interval);
  }, [until]);

  /** Starts the wait when `error` is a 429 that says how long; returns
   * whether it did. */
  const noteError = useCallback((error: unknown): boolean => {
    if (!(error instanceof ApiError) || error.kind !== "rate_limit" || error.retryAfterSeconds === null) {
      return false;
    }
    const current = Date.now();
    setNow(current);
    setUntil(current + error.retryAfterSeconds * 1_000);
    setNotice(retryWaitText(error.retryAfterSeconds));
    return true;
  }, []);

  const clear = useCallback(() => {
    setUntil(null);
    setNotice(null);
  }, []);

  const remaining = until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1_000));
  const waiting = remaining > 0;
  return { waiting, remaining, notice: waiting ? notice : null, noteError, clear };
}

/** A button label that counts down while waiting: "Send code (0:42)". */
export function labelWithWait(label: string, remaining: number): string {
  if (remaining <= 0) return label;
  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, "0");
  return `${label} (${minutes}:${seconds})`;
}
