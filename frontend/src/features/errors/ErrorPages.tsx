import { Link, useNavigate } from "react-router-dom";
import { checkConnectivity } from "../../lib/connectivity";
import { Icon } from "../../shared/components/Icon";
import { useTakeOverConnectionNotice } from "../../shared/hooks/connectionNotice";
import { useConnectivity } from "../../shared/hooks/useConnectivity";
import { useSecondsUntil } from "../../shared/hooks/useSecondsUntil";
import { reloadForNewVersion } from "../../shared/lib/errorPages";
import { careersPath } from "../public/careersOrg";
import { ErrorPage, type ErrorLayout } from "./ErrorPage";

/** Which part of the product a page-level error belongs to. */
export type ErrorArea = "public" | "recruiter" | "admin";

const DASHBOARD: Record<Exclude<ErrorArea, "public">, string> = {
  recruiter: "/recruiter",
  admin: "/admin",
};

/** Back one step when this tab has somewhere to go back to (React Router
 * records the history index); otherwise to `fallback`, so "Go Back" never
 * leaves the site or does nothing. */
function GoBackButton({ fallback }: { fallback: string }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="btn btn-ghost"
      onClick={() => {
        const index = (window.history.state as { idx?: number } | null)?.idx ?? 0;
        if (index > 0) navigate(-1);
        else navigate(fallback);
      }}
    >
      <Icon name="arrow-left" size={16} />
      Go Back
    </button>
  );
}

/**
 * 404 for an address that isn't a page at all. Not for a record that
 * doesn't exist or belongs to another organization — those stay the page's
 * own in-place "not found" (tenant non-disclosure, docs/security.md).
 * Public: a full page with the careers look; recruiter and admin: inside
 * the shell.
 */
export function NotFoundPage({ area }: { area: ErrorArea }) {
  const home = area === "public" ? careersPath : DASHBOARD[area];
  return (
    <ErrorPage
      layout={area === "public" ? "public" : "shell"}
      illustration="not-found"
      code="404"
      eyebrow="Error 404 · Page not found"
      title="We can't find that page."
      description="The link may be broken or the page may have moved."
      documentTitle="Page not found"
      actions={
        <>
          <Link to={home} className="btn btn-primary">
            {area === "public" ? "Browse Opportunities" : "Go to Dashboard"}
            <Icon name="arrow-right" size={16} />
          </Link>
          <GoBackButton fallback={area === "public" ? "/" : home} />
        </>
      }
    />
  );
}

/**
 * 403 for a whole page the signed-in account isn't allowed to use, shown
 * inside the shell. Only where a page knows it is entirely off limits; a
 * 403 used to hide part of a page stays local (and the API enforces every
 * permission regardless).
 */
export function AccessDeniedPage({ area = "recruiter" }: { area?: Exclude<ErrorArea, "public"> }) {
  return (
    <ErrorPage
      layout="shell"
      illustration="forbidden"
      code="403"
      eyebrow="Error 403 · Access denied"
      title="You don't have access to this page."
      description="Your account doesn't have permission to access this area. Contact your organization administrator if you need access."
      documentTitle="Access denied"
      actions={
        <Link to={DASHBOARD[area]} className="btn btn-primary">
          Return to My Dashboard
          <Icon name="arrow-right" size={16} />
        </Link>
      }
    />
  );
}

/** 500 for an unexpected failure (the error boundaries). Shows a reference
 * id only when a backend request id is known. */
export function ServerErrorPage({
  layout,
  home,
  onRetry,
  referenceId = null,
}: {
  layout: ErrorLayout;
  home: string;
  onRetry: () => void;
  referenceId?: string | null;
}) {
  return (
    <ErrorPage
      layout={layout}
      illustration="server-error"
      code="500"
      eyebrow="Error 500 · Internal error"
      title="Something went wrong on our side."
      description="An unexpected error occurred. Please try again. If the problem continues, share the reference ID with support."
      documentTitle="Something went wrong"
      referenceId={referenceId}
      actions={
        <>
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            <Icon name="refresh" size={16} />
            Try Again
          </button>
          <Link to={home} className="btn btn-ghost">
            Go Home
          </Link>
        </>
      }
    />
  );
}

/**
 * 503: the service can't be reached or isn't answering. Built on the
 * existing connectivity state (lib/connectivity.ts): its countdown is the
 * next scheduled check, "Retry Now" checks at once, and while this page is
 * up the ConnectionBanner leaves the outage to it, so it is stated once.
 */
export function ServiceUnavailablePage({
  layout,
  home = "/",
  onRetry = () => void checkConnectivity(),
  note,
}: {
  layout: ErrorLayout;
  home?: string;
  onRetry?: () => void;
  /** Context for the status line, e.g. "You're still signed in." */
  note?: string;
}) {
  useTakeOverConnectionNotice();
  const { status, checking, nextCheckAt } = useConnectivity();
  const seconds = useSecondsUntil(status === "unreachable" && !checking ? nextCheckAt : null);
  const progress = checking
    ? "Checking the connection…"
    : status === "offline"
      ? "You're offline — we'll reconnect when your connection is back."
      : seconds !== null && seconds > 0
        ? `Retrying automatically in ${seconds}s.`
        : "Retrying automatically.";

  return (
    <ErrorPage
      layout={layout}
      illustration="unavailable"
      code="503"
      eyebrow="Error 503 · Service unavailable"
      title="ZPHIREX is temporarily unavailable."
      description="We're working on restoring the service. Please try again shortly."
      documentTitle="Temporarily unavailable"
      status={
        <p className="error-status-line" role="status">
          <span className="error-status-dot" aria-hidden="true" />
          {note && <span>{note} </span>}
          {/* The countdown changes every second: shown, not announced. */}
          <span aria-hidden="true">{progress}</span>
          <span className="sr-only">Reconnecting automatically.</span>
        </p>
      }
      actions={
        <>
          <button type="button" className="btn btn-primary" onClick={onRetry} disabled={checking}>
            <Icon name="refresh" size={16} />
            {checking ? "Checking…" : "Retry Now"}
          </button>
          <Link to={home} className="btn btn-ghost">
            Return to Home
          </Link>
        </>
      }
    />
  );
}

/** After a deployment, a page left open asks for code files that no longer
 * exist. Reloading picks up the new version (shared/lib/errorPages.ts
 * guards against a reload loop). */
export function NewVersionPage({ layout }: { layout: ErrorLayout }) {
  return (
    <ErrorPage
      layout={layout}
      illustration="update"
      eyebrow="Update available"
      title="A new version of ZPHIREX is available."
      description="ZPHIREX was updated while this page was open. Reload to continue with the latest version."
      documentTitle="New version available"
      actions={
        <button type="button" className="btn btn-primary" onClick={reloadForNewVersion}>
          <Icon name="refresh" size={16} />
          Reload
        </button>
      }
    />
  );
}
