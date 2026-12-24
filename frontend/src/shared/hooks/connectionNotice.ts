import { useLayoutEffect, useSyncExternalStore } from "react";

/*
 * Lets a full-page "ZPHIREX is temporarily unavailable" screen
 * (ServiceUnavailablePage) take over from the ConnectionBanner, so an
 * outage is stated once, not twice. UI coordination only — the
 * connectivity state itself stays in lib/connectivity.ts.
 */

let holders = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => holders > 0;

/** Mounted by a page that reports the outage itself. */
export function useTakeOverConnectionNotice(): void {
  useLayoutEffect(() => {
    holders += 1;
    emit();
    return () => {
      holders -= 1;
      emit();
    };
  }, []);
}

/** For the ConnectionBanner: true while such a page is on screen. */
export function useConnectionNoticeTakenOver(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
