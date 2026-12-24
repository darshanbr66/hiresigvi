import { useEffect, useState } from "react";
import { checkConnectivity } from "../../lib/connectivity";
import { useConnectionNoticeTakenOver } from "../hooks/connectionNotice";
import { useConnectivity } from "../hooks/useConnectivity";
import { useSecondsUntil } from "../hooks/useSecondsUntil";
import { Icon } from "./Icon";

/** How long "Back online" stays after the API returns. */
export const RECOVERED_NOTICE_MS = 3_000;

/**
 * The one place an outage is reported (lib/connectivity.ts): a slim notice
 * pinned to the top of every screen — public site, sign-in, staff app and
 * control center — while the browser is offline or the API isn't answering,
 * then a brief "Back online". Amber, not red: nothing the user did is wrong,
 * and the page underneath keeps what it already shows. Mounted once, in App.
 *
 * The live region is always in the document so screen readers announce the
 * change; it is polite, since the notice never needs to interrupt. *
 * While a full-page "temporarily unavailable" screen is up (it states the
 * outage and offers Retry itself — ServiceUnavailablePage), the outage
 * notice steps aside; "Back online" still shows.
 */
export function ConnectionBanner() {
  const { status, checking, nextCheckAt, recoveredAt } = useConnectivity();
  const takenOver = useConnectionNoticeTakenOver();
  const seconds = useSecondsUntil(status === "unreachable" && !checking ? nextCheckAt : null);
  // "Back online" shows for each recovery until its notice time has passed.
  const [dismissedRecovery, setDismissedRecovery] = useState<number | null>(null);
  const showRecovered = recoveredAt !== null && recoveredAt !== dismissedRecovery;

  useEffect(() => {
    if (recoveredAt === null) return;
    const timer = setTimeout(() => setDismissedRecovery(recoveredAt), RECOVERED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [recoveredAt]);

  let content = null;
  if (takenOver && status !== "online") {
    content = null;
  } else if (status === "offline") {
    content = (
      <div className="connection-banner connection-banner-warn">
        <span className="connection-banner-dot" aria-hidden="true" />
        <p className="connection-banner-text">
          <strong>You're offline.</strong> Check your internet connection. We'll reconnect automatically.
        </p>
      </div>
    );
  } else if (status === "unreachable") {
    const progress = checking ? "Reconnecting…" : seconds !== null && seconds > 0 ? `Retrying in ${seconds}s.` : "Retrying shortly.";
    content = (
      <div className="connection-banner connection-banner-warn">
        <span className="connection-banner-dot" aria-hidden="true" />
        <p className="connection-banner-text">
          <strong>We can't reach ZPHIREX right now.</strong> What's on this page is kept.{" "}
          {/* The countdown changes every second: shown, not announced. */}
          <span className="connection-banner-progress" aria-hidden="true">
            {progress}
          </span>
          <span className="sr-only">Reconnecting automatically.</span>
        </p>
        <button
          type="button"
          className="connection-banner-action"
          onClick={() => void checkConnectivity()}
          disabled={checking}
        >
          <Icon name="refresh" size={14} />
          Retry now
        </button>
      </div>
    );
  } else if (showRecovered) {
    content = (
      <div className="connection-banner connection-banner-ok">
        <Icon name="check" size={14} />
        <p className="connection-banner-text">
          <strong>Back online.</strong>
        </p>
      </div>
    );
  }

  return (
    <div className="connection-banner-region" role="status" aria-live="polite">
      {content}
    </div>
  );
}
