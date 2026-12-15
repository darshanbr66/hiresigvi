import { useState } from "react";
import { Spinner } from "../../../shared/components/Spinner";
import {
  NOT_SHARED,
  requestSubmissionLocation,
  type SubmissionLocationReport,
} from "./submissionLocation";

/**
 * The optional "Share where you're applying from" choice on the review
 * step. The purpose is explained first, and nothing is requested from the
 * browser until the candidate presses "Share my location". Every outcome
 * (city identified, city not identified, "Not now", withdrawn, refused,
 * unavailable) still lets them submit. Only the city is shown or kept:
 * the coordinates never leave `requestSubmissionLocation`. The parent reads the current report through `onChange`.
 */
export function SubmissionLocationConsent({
  value,
  onChange,
  onPendingChange,
  disabled,
  request = requestSubmissionLocation,
}: {
  value: SubmissionLocationReport;
  onChange: (report: SubmissionLocationReport) => void;
  onPendingChange?: (pending: boolean) => void;
  disabled?: boolean;
  /** Injected in tests. */
  request?: () => Promise<SubmissionLocationReport>;
}) {
  const [pending, setPending] = useState(false);
  // "Not now" (or withdrawing) answers the question without sharing.
  const [declined, setDeclined] = useState(false);

  async function share() {
    setPending(true);
    onPendingChange?.(true);
    try {
      onChange(await request());
    } finally {
      setPending(false);
      onPendingChange?.(false);
    }
  }

  function notNow() {
    setDeclined(true);
    onChange(NOT_SHARED);
  }

  const shareButton = (label: string) => (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void share()} disabled={disabled}>
      {label}
    </button>
  );

  return (
    <section className="apply-location-consent" aria-labelledby="apply-location-heading">
      <h3 id="apply-location-heading" style={{ marginBottom: "0.25rem" }}>
        Share where you're applying from <span className="muted">(optional)</span>
      </h3>
      <p className="muted" style={{ marginTop: 0, fontSize: "0.875rem" }}>
        Allow us to identify your approximate city to help us understand application locations.
        Your precise location will not be displayed to recruiters. You can still apply without
        sharing it.
      </p>

      {pending ? (
        <p role="status" aria-live="polite">
          <Spinner label="Identifying your city…" />
        </p>
      ) : value.source === "BROWSER_GPS" ? (
        <p role="status" aria-live="polite">
          Location shared: <strong>{value.city}</strong>.{" "}
          <button type="button" className="btn btn-ghost btn-sm" onClick={notNow} disabled={disabled}>
            Don't share
          </button>
        </p>
      ) : value.source === "GEOCODING_FAILED" ? (
        <p role="status" aria-live="polite">
          We couldn't identify your city. You can still submit your application.{" "}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void share()} disabled={disabled}>
            Try again
          </button>{" "}
          <button type="button" className="btn btn-ghost btn-sm" onClick={notNow} disabled={disabled}>
            Don't share
          </button>
        </p>
      ) : value.source === "PERMISSION_DENIED" ? (
        <>
          <p role="status" aria-live="polite">
            Location permission was declined. That's fine: you can still submit your application.
          </p>
          {shareButton("Try again")}
        </>
      ) : value.source === "UNAVAILABLE" ? (
        <>
          <p role="status" aria-live="polite">
            Your location couldn't be determined on this device. You can still submit your
            application.
          </p>
          {shareButton("Try again")}
        </>
      ) : declined ? (
        <>
          <p role="status" aria-live="polite">
            Your location won't be shared with this application.
          </p>
          {shareButton("Share my location")}
        </>
      ) : (
        <div className="btn-group">
          {shareButton("Share my location")}
          <button type="button" className="btn btn-ghost btn-sm" onClick={notNow} disabled={disabled}>
            Not now
          </button>
        </div>
      )}
    </section>
  );
}
