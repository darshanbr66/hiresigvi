import { useEffect, useState } from "react";
import { PROBE_BACKOFF_MS } from "../../lib/connectivity";

/** The longest connectivity backoff plus its jitter (lib/connectivity.ts). */
const MAX_WAIT_SECONDS = Math.ceil((PROBE_BACKOFF_MS[PROBE_BACKOFF_MS.length - 1] * 1.2) / 1_000);

/** Whole seconds until `timestamp` (the next connectivity check),
 * re-rendering once a second while set. */
export function useSecondsUntil(timestamp: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (timestamp === null) return;
    const update = () => setNow(Date.now());
    const first = setTimeout(update, 0);
    const interval = setInterval(update, 1_000);
    return () => {
      clearTimeout(first);
      clearInterval(interval);
    };
  }, [timestamp]);
  if (timestamp === null) return null;
  // Until the first tick `now` may be stale; never show more than the
  // longest possible wait.
  return Math.min(MAX_WAIT_SECONDS, Math.max(0, Math.ceil((timestamp - now) / 1_000)));
}
