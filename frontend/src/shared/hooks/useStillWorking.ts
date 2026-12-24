import { useEffect, useState } from "react";

/** How long a request runs before it counts as slow. Most requests answer
 * well within this; past it, a quiet note says the app hasn't stalled. */
export const STILL_WORKING_AFTER_MS = 8_000;

/**
 * True once `active` has stayed true for `afterMs` without a break; false
 * again as soon as it ends. Starting over (`active` false, then true)
 * starts the wait over. Pure time — no progress estimate, because there is
 * nothing real to estimate it from.
 */
export function useStillWorking(active: boolean, afterMs: number = STILL_WORKING_AFTER_MS): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setSlow(true), afterMs);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [active, afterMs]);
  return active && slow;
}
