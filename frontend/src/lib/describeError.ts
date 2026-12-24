/**
 * The one way UI code turns a caught error into words
 * (docs/developer-guide.md § Error handling).
 *
 * An `ApiError` already carries a message `friendlyMessage` chose when the
 * response arrived: the server's own wording when it was written for users,
 * plain wording for validation, network, timeout and HTTP failures, and
 * never anything technical. Anything that isn't an `ApiError` is a fault in
 * the browser code itself (a thrown `Error`, a `TypeError`), whose text is
 * never shown — the caller's `fallback` is.
 *
 * Replaces the hand-written `err instanceof ApiError ? err.message : "…"`
 * ternaries; the fallback should say what failed ("Could not save the
 * job."), since that is also what a generic server failure becomes.
 */

import { ApiError } from "./apiClient";
import { SERVER_MESSAGE, humanizeField, retryWaitText, type FieldIssue } from "./apiErrors";

export const DEFAULT_ERROR_MESSAGE = "Something went wrong. Please try again.";

export function describeError(error: unknown, fallback?: string): string {
  if (error instanceof ApiError) {
    // "We couldn't complete this request." says less than the caller's own
    // "Could not save the job.": prefer the specific wording when given.
    if (fallback && error.kind === "server" && error.message === SERVER_MESSAGE) return fallback;
    return error.message;
  }
  return fallback ?? DEFAULT_ERROR_MESSAGE;
}

/**
 * `describeError`, plus when to try again for a rate limit that said how
 * long ("… You can try again in 40 seconds."). For a failure reported once
 * with no control left to disable — an error toast after a background
 * action. Where the action stays on screen, use `useRetryAfter` instead: it
 * also disables the control for the wait.
 */
export function describeErrorWithWait(error: unknown, fallback?: string): string {
  const message = describeError(error, fallback);
  if (error instanceof ApiError && error.kind === "rate_limit" && error.retryAfterSeconds !== null) {
    return `${message} ${retryWaitText(error.retryAfterSeconds)}`;
  }
  return message;
}

/**
 * Splits a validation error's field issues between the form's own fields
 * and the rest. `fields` maps a server field path ("full_name",
 * "employment_details.salary_min") to the form's key for that control; the
 * first issue per field wins. Issues for fields the form doesn't show stay
 * in `others`, so the caller can keep a form-level message for them.
 */
export function fieldErrorsFrom<K extends string>(
  error: unknown,
  fields: Readonly<Record<string, K>>,
): { fieldErrors: Partial<Record<K, string>>; others: FieldIssue[] } {
  const fieldErrors: Partial<Record<K, string>> = {};
  const others: FieldIssue[] = [];
  if (!(error instanceof ApiError) || error.kind !== "validation") return { fieldErrors, others };
  for (const issue of error.fieldIssues) {
    const key = fields[issue.field];
    if (key === undefined) others.push(issue);
    else if (fieldErrors[key] === undefined) fieldErrors[key] = issue.message;
  }
  return { fieldErrors, others };
}

/**
 * A form-level message for the field issues `fieldErrorsFrom` couldn't place
 * on one of the form's controls ("Department: Choose a valid option."), or
 * `null` when there are none.
 */
export function otherIssuesMessage(others: readonly FieldIssue[]): string | null {
  if (others.length === 0) return null;
  return others
    .map((issue) => {
      const label = humanizeField(issue.field);
      return label ? `${label}: ${issue.message}` : issue.message;
    })
    .join(" ");
}
