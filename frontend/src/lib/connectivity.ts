/**
 * Whether the backend can be reached right now — one shared answer for the
 * whole app, so an outage is reported once (ConnectionBanner) instead of as
 * a red error on every query on the page (docs/developer-guide.md § Error
 * handling).
 *
 * - `online`: the API is answering.
 * - `offline`: the browser itself has no network (`navigator.onLine`).
 * - `unreachable`: the browser is online but the API isn't answering.
 *
 * How it decides: the API client reports a *suspected* outage (a failed
 * connection, a timeout, a proxy 502/503/504 with no API error envelope).
 * One suspicion triggers a single probe of the unauthenticated `/healthz`
 * liveness endpoint — a slow or failing individual endpoint therefore never
 * flags the whole API as down. While unreachable it re-probes with backoff
 * (2s, 4s, 8s, 15s, then every 30s, with jitter), not at all while the tab
 * is hidden, at once when the tab becomes visible or the browser comes back
 * online, and at once on "Retry now". No other request is made for it.
 *
 * TanStack Query's `onlineManager` follows this state (`startConnectivity`),
 * so while the API is down queries and polling *pause* instead of failing —
 * the data already on screen stays — and resume when it returns. Mutations
 * are not paused (lib/queryClient.ts sets them to `networkMode: "always"`):
 * nothing the user submitted is ever replayed automatically.
 */

import { onlineManager } from "@tanstack/react-query";
import { API_BASE_URL } from "./apiConfig";

export type ConnectivityStatus = "online" | "offline" | "unreachable";

export interface ConnectivityState {
  status: ConnectivityStatus;
  /** A health check is in flight. */
  checking: boolean;
  /** When the next automatic check is due (epoch ms), while not online. */
  nextCheckAt: number | null;
  /** When the API last came back after an outage (epoch ms). */
  recoveredAt: number | null;
}

export const HEALTH_PATH = "/healthz";
export const PROBE_TIMEOUT_MS = 8_000;
/** Delay before each re-check while unreachable; the last one repeats. */
export const PROBE_BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000] as const;
/** Upper bound on how long a resume gate may hold up reconnecting. */
const RESUME_GATE_TIMEOUT_MS = 10_000;

function browserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

function initialState(): ConnectivityState {
  return { status: browserOnline() ? "online" : "offline", checking: false, nextCheckAt: null, recoveredAt: null };
}

let state: ConnectivityState = initialState();
const listeners = new Set<() => void>();
const resumeGates = new Set<() => Promise<void>>();
let probe: Promise<boolean> | null = null;
let consecutiveFailures = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function setState(patch: Partial<ConnectivityState>) {
  state = { ...state, ...patch };
  for (const listener of [...listeners]) listener();
}

function clearTimer() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function tabHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** The current state. A new object on every change (useSyncExternalStore). */
export function getConnectivity(): ConnectivityState {
  return state;
}

export function subscribeConnectivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Resolves once the API is reachable (immediately if it is). */
export function waitUntilReachable(): Promise<void> {
  if (state.status === "online") return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = subscribeConnectivity(() => {
      if (state.status === "online") {
        unsubscribe();
        resolve();
      }
    });
  });
}

/**
 * Work that must finish before paused queries resume after an outage — e.g.
 * renewing an access token that expired meanwhile, so the first requests
 * after reconnecting don't fail with 401. Bounded by a timeout; a failing
 * gate never blocks reconnecting. Returns the unregister function.
 */
export function addResumeGate(gate: () => Promise<void>): () => void {
  resumeGates.add(gate);
  return () => {
    resumeGates.delete(gate);
  };
}

async function runResumeGates(): Promise<void> {
  const bounded = [...resumeGates].map((gate) =>
    Promise.race([
      gate().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, RESUME_GATE_TIMEOUT_MS)),
    ]),
  );
  await Promise.all(bounded);
}

async function pingHealth(): Promise<boolean> {
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE_URL}${HEALTH_PATH}`, {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(abortTimer);
  }
}

function scheduleNextCheck() {
  clearTimer();
  if (state.status !== "unreachable") {
    setState({ nextCheckAt: null });
    return;
  }
  const base = PROBE_BACKOFF_MS[Math.min(consecutiveFailures - 1, PROBE_BACKOFF_MS.length - 1)];
  const wait = Math.round(base * (0.8 + Math.random() * 0.4));
  setState({ nextCheckAt: Date.now() + wait });
  timer = setTimeout(() => {
    timer = null;
    if (tabHidden()) {
      // Resumed by the visibilitychange listener.
      setState({ nextCheckAt: null });
      return;
    }
    void checkConnectivity();
  }, wait);
}

async function markReachable(): Promise<void> {
  const wasDown = state.status !== "online";
  consecutiveFailures = 0;
  clearTimer();
  if (wasDown) await runResumeGates();
  setState({
    status: "online",
    checking: false,
    nextCheckAt: null,
    recoveredAt: wasDown ? Date.now() : state.recoveredAt,
  });
}

function markUnreachable() {
  consecutiveFailures += 1;
  setState({ status: browserOnline() ? "unreachable" : "offline", checking: false });
  scheduleNextCheck();
}

function markOffline() {
  clearTimer();
  setState({ status: "offline", checking: false, nextCheckAt: null });
}

/** Probes `/healthz` now (one probe at a time); true if the API answered. */
export function checkConnectivity(): Promise<boolean> {
  if (probe) return probe;
  if (!browserOnline()) {
    markOffline();
    return Promise.resolve(false);
  }
  clearTimer();
  setState({ checking: true, nextCheckAt: null });
  probe = (async () => {
    const ok = await pingHealth();
    if (ok) await markReachable();
    else markUnreachable();
    return ok;
  })().finally(() => {
    probe = null;
  });
  return probe;
}

/** From the API client: a request failed in a way that may mean the API is
 * down. Checks once; while already known to be down, the schedule runs. */
export function reportConnectivityProblem(): void {
  if (state.status === "online") void checkConnectivity();
}

/** From the API client: a real API response arrived, so it is reachable. */
export function reportApiReachable(): void {
  if (state.status !== "online" && probe === null) void markReachable();
}

function handleOnline() {
  void checkConnectivity();
}

function handleVisibility() {
  if (!tabHidden() && state.status !== "online" && timer === null && probe === null) {
    void checkConnectivity();
  }
}

/**
 * Installs the browser listeners and makes TanStack Query's `onlineManager`
 * follow this state (in place of its own `navigator.onLine` listener).
 * Called once at startup (main.tsx); returns the cleanup.
 */
export function startConnectivity(): () => void {
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", markOffline);
  document.addEventListener("visibilitychange", handleVisibility);
  onlineManager.setEventListener((setOnline) => {
    const sync = () => setOnline(state.status === "online");
    sync();
    return subscribeConnectivity(sync);
  });
  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", markOffline);
    document.removeEventListener("visibilitychange", handleVisibility);
    clearTimer();
  };
}

/** Tests only: back to a fresh, online state. */
export function resetConnectivityForTests(): void {
  clearTimer();
  probe = null;
  consecutiveFailures = 0;
  resumeGates.clear();
  listeners.clear();
  state = initialState();
}
