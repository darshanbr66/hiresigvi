import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate, type Location } from "react-router-dom";
import { ApiError } from "../../lib/apiClient";
import type { ConnectivityState } from "../../lib/connectivity";
import { describeError } from "../../lib/describeError";
import { useConnectivity } from "../../shared/hooks/useConnectivity";
import { Alert } from "../../shared/components/Alert";
import { HoldBrandLoading } from "../../shared/components/BrandLoading";
import { Icon } from "../../shared/components/Icon";
import { Spinner } from "../../shared/components/Spinner";
import { Wordmark } from "../../shared/components/Wordmark";
import { ThemeToggle } from "../theme/ThemeToggle";
import { useAuth } from "./AuthContext";

interface SignInError {
  message: string;
  /** No answer from the API (network, offline, gateway) — not a verdict on
   * the credentials. */
  connectivity: boolean;
  at: number;
}

function coveredByBanner(error: SignInError, connection: ConnectivityState): boolean {
  if (connection.status !== "online" || connection.checking) return true;
  return connection.recoveredAt !== null && connection.recoveredAt >= error.at;
}

/**
 * One login form for every staff principal (ORG_ADMIN, RECRUITER,
 * HIRING_MANAGER, INTERVIEWER, SUPER_ADMIN) — login is staff auth, not
 * "recruiter business data" (see backend/app/api/v1/recruiter/auth.py).
 * Where the caller lands afterward depends on which kind of account it is.
 */
export function LoginPage() {
  const { status, isSuperAdmin, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<SignInError | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const connection = useConnectivity();
  // A failure to reach the API is already reported by the ConnectionBanner
  // (lib/connectivity.ts checks it at once), so it isn't repeated in red
  // here — while the API is unreachable, while that check runs, and after
  // the connection has come back (the failure is stale by then). Wrong
  // credentials, a locked account, a server error: always shown.
  const shownError =
    error !== null && error.connectivity && coveredByBanner(error, connection) ? null : error?.message ?? null;

  if (status === "authenticated") {
    return (
      <>
        <HoldBrandLoading />
        <Navigate to={isSuperAdmin ? "/admin" : "/recruiter"} replace />
      </>
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const user = await login(email, password);
      const from = (location.state as { from?: Location } | null | undefined)?.from;
      const fallback = user.organization_id === null ? "/admin" : "/recruiter";
      navigate(from?.pathname ?? fallback, { replace: true });
    } catch (err) {
      setError({
        message: describeError(err, "We couldn't sign you in. Please try again."),
        connectivity: err instanceof ApiError && err.isConnectivityFailure,
        at: Date.now(),
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="signin">
      {/* On a cold start, a still-signed-in user is redirected as soon as
          the session restores; the startup screen covers the form until
          then (and through the redirect above) so it doesn't flash. The
          form itself renders as before. */}
      {status === "loading" && <HoldBrandLoading />}
      <div className="signin-canvas" aria-hidden="true" />
      <header className="signin-top">
        <Link to="/" className="signin-back">
          <Icon name="arrow-right" size={16} className="signin-back-icon" />
          Back to home
        </Link>
        <ThemeToggle />
      </header>

      <main className="signin-main">
        <div className="signin-card">
          <Link to="/" className="signin-brand" aria-label="ZPHIREX home">
            <Wordmark size="md" />
          </Link>
          <h1>Sign in</h1>
          <p className="signin-lead">
            For recruiters, hiring managers, interviewers and organization admins.
          </p>
          {/* Past the startup screen while the session is still being
              restored (a slow or cold-starting API): say so, so a signed-in
              user isn't left wondering why they see the form. The form stays
              usable for everyone who isn't signed in. */}
          {status === "loading" && (
            <p className="signin-checking" role="status">
              Checking whether you're already signed in…
            </p>
          )}

          <form onSubmit={handleSubmit} className="signin-form">
            <label className="field">
              <span>Email</span>
              <input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={isSubmitting}
              />
            </label>

            <label className="field">
              <span>Password</span>
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={isSubmitting}
              />
            </label>

            {shownError && <Alert>{shownError}</Alert>}

            <button
              type="submit"
              className="btn btn-primary signin-submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
            >
              {isSubmitting ? <Spinner label="Signing in…" /> : "Sign in"}
            </button>
          </form>
        </div>
        <p className="signin-note">Staff accounts are created by your organization&apos;s admin.</p>
      </main>
    </div>
  );
}
