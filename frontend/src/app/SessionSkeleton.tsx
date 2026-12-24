import { useLayoutEffect } from "react";
import { useConnectivity } from "../shared/hooks/useConnectivity";
import { PendingPlaceholder } from "../shared/components/PendingPlaceholder";
import { Skeleton, SkeletonCard } from "../shared/components/Skeleton";
import { StillWorking } from "../shared/components/StillWorking";
import { useMediaQuery } from "../shared/hooks/useMediaQuery";
import { readStoredCollapsed } from "./sidebarPreference";

const NAV_PLACEHOLDERS = 8;

/**
 * What a protected route shows while the session is being restored, once
 * the startup screen has gone (it covers the first seconds of a cold start;
 * restoring has no time limit, so a cold-starting API can take longer).
 *
 * Shaped like the app shell it will become — sidebar rail (collapsed if
 * that is the saved preference), top bar, a page of cards — so nothing
 * jumps when the session lands. It never suggests a sign-in or an error:
 *
 * - while restoring, one polite status ("Restoring your session");
 * - after ~8s, a quiet "still working" note (no estimate);
 * - if the API turns out to be unreachable meanwhile, the page area shows
 *   the standard "can't load right now" state (PendingPlaceholder) beside
 *   the ConnectionBanner, and restoring resumes by itself on recovery.
 */
export function SessionSkeleton({ variant }: { variant: "recruiter" | "admin" }) {
  const online = useConnectivity().status === "online";
  const isPhone = useMediaQuery("(max-width: 720px)");
  const collapsed = readStoredCollapsed() && !isPhone;

  // The shell marks the document as a dashboard surface; do the same so the
  // skeleton already has the dashboard colours.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.surface === "dashboard") return;
    root.dataset.surface = "dashboard";
    return () => {
      delete root.dataset.surface;
    };
  }, []);

  return (
    <div className={`app-shell app-shell-${variant} session-skeleton`}>
      <div
        className={`sidebar${variant === "admin" ? " sidebar-admin" : ""}${collapsed ? " sidebar-collapsed" : ""}`}
        aria-hidden="true"
      >
        <div className="session-skeleton-brand">
          <Skeleton width={collapsed ? "2rem" : "7.5rem"} height="1.6rem" style={{ borderRadius: 8 }} />
        </div>
        <div className="session-skeleton-nav">
          {Array.from({ length: NAV_PLACEHOLDERS }).map((_, i) => (
            <div key={i} className="session-skeleton-link">
              <Skeleton width="1.25rem" height="1.25rem" style={{ borderRadius: 6, flexShrink: 0 }} />
              {!collapsed && <Skeleton height="0.8rem" width={i % 3 === 0 ? "70%" : "55%"} />}
            </div>
          ))}
        </div>
      </div>
      <div className="app-main">
        <div className="topbar" aria-hidden="true">
          <div className="session-skeleton-heading">
            <Skeleton height="0.7rem" width="5rem" />
            <Skeleton height="1.1rem" width="9rem" />
          </div>
          <Skeleton width="2.25rem" height="2.25rem" style={{ borderRadius: 999, flexShrink: 0 }} />
        </div>
        <main className="content">
          <PendingPlaceholder what="your workspace">
            <div className="stack-lg" role="status" aria-label="Restoring your session">
              <div aria-hidden="true" className="stack-lg">
                <Skeleton height="1.9rem" width="14rem" style={{ borderRadius: 8 }} />
                <SkeletonCard lines={3} />
                <SkeletonCard lines={5} />
              </div>
            </div>
          </PendingPlaceholder>
          <StillWorking active={online}>
            Still restoring your session… the server may be taking a moment to start.
          </StillWorking>
        </main>
      </div>
    </div>
  );
}
