import type { MouseEvent, Ref } from "react";
import { Alert } from "./Alert";

/**
 * The list of problems that stopped a form from being submitted
 * (docs/developer-guide.md § Alerts, toasts and form errors).
 *
 * Shown only when there are two or more: with a single problem, focus goes
 * straight to that field and its own message (linked by aria-describedby)
 * is read out, so a summary would only repeat it. Each entry is a link
 * that moves focus to its field. `useFormErrorFocus` focuses the summary
 * itself after a failed submit, so a screen reader reads the whole list.
 *
 * The inline messages under each field stay; the summary is the index to
 * them, not a second copy of form-level errors (those still go in one
 * `<Alert>`).
 */
export interface FormIssue {
  /** The `id` of the control to focus. */
  fieldId: string;
  /** The field's visible label ("Email"). */
  label: string;
  message: string;
}

export const MIN_SUMMARY_ISSUES = 2;

export function FormErrorSummary({
  issues,
  ref,
  title,
}: {
  issues: readonly FormIssue[];
  ref?: Ref<HTMLDivElement>;
  title?: string;
}) {
  if (issues.length < MIN_SUMMARY_ISSUES) return null;
  const heading = title ?? `Please fix ${issues.length} problems before continuing`;

  function focusField(event: MouseEvent<HTMLAnchorElement>, fieldId: string) {
    const field = document.getElementById(fieldId);
    if (!field) return;
    // Focus the control itself rather than following the #fragment, which
    // would change the address and scroll the label out of view.
    event.preventDefault();
    field.scrollIntoView?.({ block: "center" });
    field.focus();
  }

  return (
    <Alert
      ref={ref}
      tabIndex={-1}
      // Not a live region: each field's own message is announced, and
      // focus (useFormErrorFocus) reads this list once.
      role="group"
      ariaLabel={heading}
      className="form-error-summary"
      title={heading}
    >
      <ul>
        {issues.map((issue) => (
          <li key={issue.fieldId}>
            <a href={`#${issue.fieldId}`} onClick={(event) => focusField(event, issue.fieldId)}>
              {issue.label}: {issue.message}
            </a>
          </li>
        ))}
      </ul>
    </Alert>
  );
}
