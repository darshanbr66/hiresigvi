import type { ReactNode, Ref } from "react";
import { Icon, type IconName } from "./Icon";

/**
 * An inline message about the content around it (docs/developer-guide.md §
 * Alerts, toasts and form errors).
 *
 * Pick the variant by what the message *means*, not by how serious it feels:
 * - `error`   — something failed or was refused; the person must act.
 * - `warning` — nothing failed, but going ahead has a consequence worth
 *               pausing for (a permanent delete, a limit about to be hit).
 * - `info`    — a neutral fact about the current state (read-only access,
 *               "not accepting applications", why a control is disabled).
 * - `success` — a change went through.
 * Only `error` is red, and only `error` interrupts a screen reader
 * (`role="alert"`); the others are polite `role="status"` announcements.
 */
export type AlertVariant = "error" | "warning" | "info" | "success";

const ICONS: Record<AlertVariant, IconName> = {
  error: "status-error",
  warning: "status-warning",
  info: "status-info",
  success: "status-success",
};

export function Alert({
  variant = "error",
  title,
  action,
  onRetry,
  retryLabel = "Try again",
  retryDisabled,
  id,
  className,
  tabIndex,
  ref,
  role,
  ariaLabel,
  children,
}: {
  variant?: AlertVariant;
  /** A short bold heading above the message. */
  title?: ReactNode;
  /** A control that resolves the message (a link or button). */
  action?: ReactNode;
  /** Shorthand for the common action: a "Try again" button. */
  onRetry?: () => void;
  retryLabel?: string;
  retryDisabled?: boolean;
  id?: string;
  className?: string;
  /** -1 lets the alert take focus programmatically (FormErrorSummary). */
  tabIndex?: number;
  ref?: Ref<HTMLDivElement>;
  /** Overrides the live-region role. Only for content that is read out by
   * other means — FormErrorSummary is focused, so it is a labelled group
   * rather than a second announcement. */
  role?: "alert" | "status" | "group";
  ariaLabel?: string;
  children?: ReactNode;
}) {
  const controls =
    action || onRetry ? (
      <div className="alert-action">
        {action}
        {onRetry && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry} disabled={retryDisabled}>
            {retryLabel}
          </button>
        )}
      </div>
    ) : null;

  return (
    <div
      ref={ref}
      id={id}
      tabIndex={tabIndex}
      className={["alert", `alert-${variant}`, className].filter(Boolean).join(" ")}
      role={role ?? (variant === "error" ? "alert" : "status")}
      aria-label={ariaLabel}
    >
      <Icon name={ICONS[variant]} size={18} className="alert-icon" />
      <div className="alert-body">
        {title ? <p className="alert-title">{title}</p> : null}
        {children !== undefined && children !== null && children !== false && (
          <div className="alert-message">{children}</div>
        )}
      </div>
      {controls}
    </div>
  );
}
