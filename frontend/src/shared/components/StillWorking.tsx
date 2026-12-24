import type { ReactNode } from "react";
import { useStillWorking } from "../hooks/useStillWorking";

/**
 * A subtle "Still working…" line for a request that is taking unusually
 * long (STILL_WORKING_AFTER_MS, about 8 seconds). Use it only where a long
 * wait is genuinely possible — a cold-starting server, AI work, a large
 * export — not on every request.
 *
 * The polite live region stays mounted (and empty) while `active`, so the
 * note is announced once when it appears rather than on every render; it
 * never claims a percentage or an estimate.
 */
export function StillWorking({
  active,
  afterMs,
  children = "Still working… this is taking longer than usual.",
}: {
  active: boolean;
  afterMs?: number;
  children?: ReactNode;
}) {
  const slow = useStillWorking(active, afterMs);
  if (!active) return null;
  return (
    <p className="still-working" role="status">
      {slow ? children : null}
    </p>
  );
}
