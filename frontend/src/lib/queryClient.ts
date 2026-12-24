import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./apiClient";

/** 5xx codes the API wrote itself that retrying won't change: a capability
 * this deployment doesn't have, or the maintenance switch. */
const NOT_RETRYABLE_CODES = new Set(["service_unavailable", "maintenance_mode"]);

/** Retries after a connectivity failure (no response, timeout, gateway).
 * Once lib/connectivity.ts confirms the API is down, queries pause rather
 * than spend these, and continue when it is back. */
const MAX_CONNECTIVITY_RETRIES = 3;
/** Retries after an error the server answered with (5xx). */
const MAX_SERVER_RETRIES = 2;

/**
 * Whether a failed *query* (a read) is tried again. Never for a 4xx: the
 * server answered, and asking again gets the same answer — including the
 * 403s pages use to learn what the user may do, and the 404s that keep
 * another organization's records invisible.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (!(error instanceof ApiError)) return failureCount < 1;
  if (error.isConnectivityFailure) return failureCount < MAX_CONNECTIVITY_RETRIES;
  if (error.status >= 500 && !NOT_RETRYABLE_CODES.has(error.code)) return failureCount < MAX_SERVER_RETRIES;
  return false;
}

/** 1s, 2s, 4s … capped at 8s. */
export function queryRetryDelay(attempt: number): number {
  return Math.min(1_000 * 2 ** attempt, 8_000);
}

/** The app's query defaults (a factory so tests get an isolated client). */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetryQuery,
        retryDelay: queryRetryDelay,
        staleTime: 30_000,
      },
      mutations: {
        // Changes are never retried, and never paused while the API is
        // unreachable: a paused mutation would be sent automatically once the
        // connection returns, possibly long after the user moved on, and a
        // POST/PATCH/PUT/DELETE must not be replayed behind their back. A
        // mutation attempted during an outage fails at once with the
        // connection message, and the user decides whether to try again.
        retry: false,
        networkMode: "always",
      },
    },
  });
}

export const queryClient = createQueryClient();
