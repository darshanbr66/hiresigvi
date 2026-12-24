import { Component, useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { checkConnectivity, getConnectivity } from "../../lib/connectivity";
import { AppReady } from "../../shared/components/BrandLoading";
import { useConnectivity } from "../../shared/hooks/useConnectivity";
import {
  isChunkLoadError,
  pageReload,
  reloadedForNewVersionRecently,
  reloadForNewVersion,
  safeReferenceId,
} from "../../shared/lib/errorPages";
import type { ErrorLayout } from "./ErrorPage";
import { NewVersionPage, ServerErrorPage, ServiceUnavailablePage } from "./ErrorPages";

interface BoundaryProps {
  /** Changing it (the route) clears a caught error. */
  resetKey: string;
  fallback: (error: unknown, reset: () => void) => ReactNode;
  children: ReactNode;
}

interface BoundaryState {
  caught: boolean;
  error: unknown;
}

/**
 * Catches an error thrown while rendering below it and shows `fallback`
 * instead of unmounting the whole app (a blank page). Cleared by the
 * fallback's own retry, or by navigating elsewhere (`resetKey`).
 */
class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { caught: false, error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { caught: true, error };
  }

  componentDidUpdate(previous: BoundaryProps) {
    if (this.state.caught && previous.resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => {
    this.setState({ caught: false, error: null });
  };

  render() {
    return this.state.caught ? this.props.fallback(this.state.error, this.reset) : this.props.children;
  }
}

/** While a page's code couldn't load because the connection is down: once
 * it is back, reload (a failed lazy import is remembered by React, so only
 * a reload retries it). Uses the same reload guard as "new version". */
function ReloadWhenReachable() {
  const { status } = useConnectivity();
  const wasDown = useRef(status !== "online");
  useEffect(() => {
    if (status !== "online") wasDown.current = true;
    else if (wasDown.current) reloadForNewVersion();
  }, [status]);
  return null;
}

function connectionDown(): boolean {
  return getConnectivity().status !== "online" || (typeof navigator !== "undefined" && navigator.onLine === false);
}

/**
 * What a boundary shows for `error`. A failed code chunk is not a crash:
 * during an outage it is the "temporarily unavailable" page (reloading once
 * the connection returns); otherwise a deployment replaced the files, so
 * "a new version is available" with Reload — unless that reload just
 * happened and didn't help, in which case it is reported as an error, so
 * the page can never loop between failing and reloading. Anything else is
 * the 500 page, with a reference id only if a failed API call carried one.
 * The error's message and stack are never shown.
 */
function fallbackFor(error: unknown, reset: () => void, layout: ErrorLayout, home: string): ReactNode {
  if (isChunkLoadError(error)) {
    if (connectionDown()) {
      return (
        <>
          <ReloadWhenReachable />
          <ServiceUnavailablePage
            layout={layout}
            home={home}
            onRetry={() => {
              void checkConnectivity();
            }}
          />
        </>
      );
    }
    if (!reloadedForNewVersionRecently()) return <NewVersionPage layout={layout} />;
    return <ServerErrorPage layout={layout} home={home} onRetry={() => pageReload.reload()} />;
  }
  return <ServerErrorPage layout={layout} home={home} onRetry={reset} referenceId={safeReferenceId(error)} />;
}

function staffHome(pathname: string): string | null {
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "/admin";
  if (pathname === "/recruiter" || pathname.startsWith("/recruiter/")) return "/recruiter";
  return null;
}

/**
 * The application-level boundary (App.tsx): nothing that fails to render
 * leaves a blank page. Public addresses get the public look; staff
 * addresses the standalone one (the shell itself may be what failed).
 * Inside the shell, ShellErrorBoundary catches first and keeps the sidebar.
 * The startup screen is released, since the fallback is the content now.
 */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const home = staffHome(pathname);
  return (
    <ErrorBoundary
      resetKey={pathname}
      fallback={(error, reset) => (
        <>
          {fallbackFor(error, reset, home ? "standalone" : "public", home ?? "/")}
          <AppReady />
        </>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

/** Around the shell's page area (AppShell): a page that fails shows the
 * error in place, with the navigation still there. */
export function ShellErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const home = staffHome(pathname) ?? "/recruiter";
  return (
    <ErrorBoundary resetKey={pathname} fallback={(error, reset) => fallbackFor(error, reset, "shell", home)}>
      {children}
    </ErrorBoundary>
  );
}
