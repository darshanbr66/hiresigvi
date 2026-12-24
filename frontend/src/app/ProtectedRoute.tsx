import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../features/auth/AuthContext";
import { ServiceUnavailablePage } from "../features/errors/ErrorPages";
import { HoldBrandLoading } from "../shared/components/BrandLoading";
import { SessionSkeleton } from "./SessionSkeleton";

/**
 * Client-side route guard for UX only — the backend re-enforces every
 * authorization decision independently (CLAUDE.md § 2: "Frontend
 * authorization != backend authorization").
 */
export function ProtectedRoute({
  children,
  requireSuperAdmin = false,
}: {
  children: ReactNode;
  requireSuperAdmin?: boolean;
}) {
  const { status, isSuperAdmin, retrySession } = useAuth();
  const location = useLocation();

  if (status === "loading") {
    // On a cold start the ZPHIREX startup screen covers this until the
    // session settles (or its time limit passes); the shell-shaped skeleton
    // is what remains if restoring takes longer than that — never the
    // sign-in page or an error while the answer is still pending.
    return (
      <>
        <HoldBrandLoading />
        <SessionSkeleton variant={requireSuperAdmin ? "admin" : "recruiter"} />
      </>
    );
  }

  if (status === "unreachable") {
    // The session couldn't be checked because the API is down or failing —
    // not a sign-out. Nothing protected renders; the check resumes by itself
    // when the API is back. The 503 page states the outage (the
    // ConnectionBanner steps aside while it is up).
    return <ServiceUnavailablePage layout="standalone" onRetry={retrySession} note="You're still signed in." />;
  }

  if (status === "unauthenticated") {
    return <Navigate to="/recruiter/login" state={{ from: location }} replace />;
  }

  if (requireSuperAdmin && !isSuperAdmin) {
    return <Navigate to="/recruiter" replace />;
  }

  if (!requireSuperAdmin && isSuperAdmin) {
    return <Navigate to="/admin" replace />;
  }

  return <>{children}</>;
}
