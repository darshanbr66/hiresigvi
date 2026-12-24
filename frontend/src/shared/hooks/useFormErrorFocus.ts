import { useCallback, useEffect, useRef, useState } from "react";
import { MIN_SUMMARY_ISSUES } from "../components/FormErrorSummary";

/**
 * Moves focus after a submit that failed validation (client-side or the
 * server's field issues), so keyboard and screen-reader users land on the
 * problem instead of staying on the submit button:
 *
 * - one invalid field: that field (its message is read through
 *   aria-describedby);
 * - two or more: the `<FormErrorSummary>` holding `summaryRef`.
 *
 * Call `focusProblems(fieldIds)` with the ids of the invalid controls, in
 * the order they appear. Focus moves after React has rendered the messages
 * and the summary, and again on every failed submit, even with the same
 * problems.
 */
export function useFormErrorFocus() {
  const summaryRef = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<{ fieldIds: readonly string[]; attempt: number } | null>(null);

  useEffect(() => {
    if (request === null || request.fieldIds.length === 0) return;
    if (request.fieldIds.length >= MIN_SUMMARY_ISSUES && summaryRef.current) {
      summaryRef.current.focus();
      return;
    }
    document.getElementById(request.fieldIds[0])?.focus();
  }, [request]);

  const focusProblems = useCallback((fieldIds: readonly string[]) => {
    setRequest((current) => ({ fieldIds, attempt: (current?.attempt ?? 0) + 1 }));
  }, []);

  return { summaryRef, focusProblems };
}
