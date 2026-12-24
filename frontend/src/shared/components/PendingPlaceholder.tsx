import { useId, useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import { checkConnectivity } from "../../lib/connectivity";
import { useConnectivity } from "../hooks/useConnectivity";
import { EmptyState } from "./EmptyState";

/*
 * While the API is unreachable, queries are paused (lib/connectivity.ts):
 * one that has no data yet stays "pending", so its skeleton or "Loading…"
 * text would show for as long as the outage lasts. Every loading placeholder
 * goes through `PendingPlaceholder`, which keeps it exactly as it is while
 * the API is reachable and, during an outage, replaces it with a contextual
 * "can't load right now" state — shown once per screen: the first
 * placeholder on the screen shows it, any others render nothing, so a page
 * with several loading sections doesn't stack the same message. Content
 * that already loaded is never affected (it isn't a placeholder). When the
 * connection returns, the paused queries resume by themselves and the
 * normal skeleton → content takes over.
 */

let holders: string[] = [];
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function firstHolder(): string | null {
  return holders[0] ?? null;
}

function setHolders(next: string[]) {
  holders = next;
  for (const listener of [...listeners]) listener();
}

/** True for the first mounted placeholder that is holding during an outage.
 * Layout effects run in tree order, so that is the first on the screen. */
function useIsFirstHolder(holding: boolean): boolean {
  const id = useId();
  useLayoutEffect(() => {
    if (!holding) return;
    setHolders([...holders, id]);
    return () => setHolders(holders.filter((holder) => holder !== id));
  }, [holding, id]);
  const first = useSyncExternalStore(subscribe, firstHolder, firstHolder);
  return holding && first === id;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The outage state for content that never loaded. Calm and contextual: the
 * app-wide ConnectionBanner already says the connection is down, so this
 * says what is missing and that it will come back on its own. */
export function ContentUnavailable({ what = "this content", className }: { what?: string; className?: string }) {
  const { checking } = useConnectivity();
  return (
    <div className={className ? `content-unavailable ${className}` : "content-unavailable"}>
      <EmptyState
        icon="refresh"
        title={`${capitalized(what)} can't load right now`}
        action={
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void checkConnectivity()}
            disabled={checking}
          >
            {checking ? "Checking…" : "Retry"}
          </button>
        }
      >
        It will load automatically as soon as the connection is back.
      </EmptyState>
    </div>
  );
}

/**
 * Wraps a loading placeholder (skeleton or "Loading…" text). `what` names
 * the content for the outage state, e.g. "scholarships". `quiet`: during an
 * outage render nothing and leave the message to another placeholder (e.g.
 * a skeleton inside a coloured hero, where a notice wouldn't sit well).
 * `className` goes on the outage state's container, to place it like the
 * content it stands in for.
 */
export function PendingPlaceholder({
  what,
  quiet = false,
  className,
  children,
}: {
  what?: string;
  quiet?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const outage = useConnectivity().status !== "online";
  const holding = outage && !quiet;
  const first = useIsFirstHolder(holding);
  if (outage && quiet) return null;
  if (!holding) return <>{children}</>;
  return first ? <ContentUnavailable what={what} className={className} /> : null;
}
