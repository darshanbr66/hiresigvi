import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { withoutRetryWait } from "../../lib/apiErrors";
import { Icon, type IconName } from "./Icon";

/**
 * Transient notifications about something that just happened
 * (docs/developer-guide.md § Alerts, toasts and form errors).
 *
 * - Success, info and warning toasts leave on their own; an error toast
 *   stays until it is dismissed, so a failure is never missed.
 * - The same message shown again while it's still up isn't repeated: the
 *   toast already showing restarts its timer. A rate-limit wait ("You can
 *   try again in 53 seconds.") doesn't make a message different — the
 *   toast showing takes the newer text instead.
 * - At most `MAX_VISIBLE_TOASTS` show at once. A new toast replaces the
 *   oldest one that would leave on its own anyway; errors are never
 *   replaced, and when every visible toast is an error, new ones wait for
 *   a free slot.
 * - Hovering over or focusing a toast pauses its timer.
 * - Errors are announced at once (an assertive live region); the rest
 *   politely (`role="status"`). Both regions are always mounted so screen
 *   readers pick up what is added to them.
 */
export type ToastVariant = "success" | "error" | "warning" | "info";

/** How long each variant stays; `null` = until dismissed. */
export const TOAST_DURATION_MS: Record<ToastVariant, number | null> = {
  success: 5000,
  info: 6000,
  warning: 8000,
  error: null,
};

export const MAX_VISIBLE_TOASTS = 3;

const ICONS: Record<ToastVariant, IconName> = {
  success: "status-success",
  error: "status-error",
  warning: "status-warning",
  info: "status-info",
};

interface Toast {
  id: number;
  message: string;
  variant: ToastVariant;
  title?: string;
  /** Bumped when the same toast is shown again, to restart its timer. */
  shownAt: number;
}

interface ToastContextValue {
  /** `title` is optional: a short bold heading above the message. */
  showToast: (message: string, variant?: ToastVariant, title?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

function sameToast(a: Pick<Toast, "message" | "variant" | "title">, b: Pick<Toast, "message" | "variant" | "title">) {
  return (
    withoutRetryWait(a.message) === withoutRetryWait(b.message) &&
    a.variant === b.variant &&
    (a.title ?? "") === (b.title ?? "")
  );
}

/** The list after adding `next`: deduplicated, and keeping at most
 * MAX_VISIBLE_TOASTS in front of any that wait. */
function withToast(current: Toast[], next: Toast): Toast[] {
  const existing = current.find((toast) => sameToast(toast, next));
  if (existing) {
    return current.map((toast) =>
      toast === existing ? { ...toast, message: next.message, shownAt: next.shownAt } : toast,
    );
  }
  let list = current;
  if (list.length >= MAX_VISIBLE_TOASTS) {
    const visible = list.slice(0, MAX_VISIBLE_TOASTS);
    const replaceable = visible.find((toast) => TOAST_DURATION_MS[toast.variant] !== null);
    if (replaceable) list = list.filter((toast) => toast !== replaceable);
  }
  return [...list, next];
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [paused, setPaused] = useState<number | null>(null);
  const nextId = useRef(0);
  /** id -> the timer running for it, and which showing it belongs to. */
  const timers = useRef(new Map<number, { handle: number; shownAt: number }>());

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const showToast = useCallback((message: string, variant: ToastVariant = "info", title?: string) => {
    const toast: Toast = { id: nextId.current++, message, variant, title, shownAt: Date.now() + nextId.current };
    setToasts((current) => withToast(current, toast));
  }, []);

  const visible = toasts.slice(0, MAX_VISIBLE_TOASTS);

  // A toast's timer runs only while it is visible and not paused.
  useEffect(() => {
    const running = timers.current;
    const keep = new Set<number>();
    for (const toast of visible) {
      const duration = TOAST_DURATION_MS[toast.variant];
      if (duration === null || toast.id === paused) continue;
      keep.add(toast.id);
      const timer = running.get(toast.id);
      if (timer && timer.shownAt === toast.shownAt) continue;
      if (timer) window.clearTimeout(timer.handle);
      const handle = window.setTimeout(() => {
        running.delete(toast.id);
        dismiss(toast.id);
      }, duration);
      running.set(toast.id, { handle, shownAt: toast.shownAt });
    }
    for (const [id, timer] of running) {
      if (!keep.has(id)) {
        window.clearTimeout(timer.handle);
        running.delete(id);
      }
    }
  });

  useEffect(() => {
    const running = timers.current;
    return () => {
      for (const timer of running.values()) window.clearTimeout(timer.handle);
      running.clear();
    };
  }, []);

  const render = (toast: Toast) => (
    <div
      key={toast.id}
      className={`toast toast-${toast.variant}`}
      onMouseEnter={() => setPaused(toast.id)}
      onMouseLeave={() => setPaused((current) => (current === toast.id ? null : current))}
      onFocus={() => setPaused(toast.id)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPaused((current) => (current === toast.id ? null : current));
        }
      }}
    >
      <Icon name={ICONS[toast.variant]} size={18} className="toast-icon" />
      <span className="toast-body">
        {toast.title ? <strong className="toast-title">{toast.title}</strong> : null}
        {toast.message}
      </span>
      <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => dismiss(toast.id)}>
        <Icon name="x" size={16} />
      </button>
    </div>
  );

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div className="toast-stack">
        <div className="toast-region" role="status" aria-live="polite">
          {visible.filter((toast) => toast.variant !== "error").map(render)}
        </div>
        {/* An assertive live region rather than role="alert": an empty alert
            on every page would compete with the page's real alerts. */}
        <div className="toast-region" aria-live="assertive" aria-relevant="additions text">
          {visible.filter((toast) => toast.variant === "error").map(render)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (context === null) {
    throw new Error("useToast must be used within a ToastProvider.");
  }
  return context;
}
