import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Wordmark } from "../../shared/components/Wordmark";
import { ThemeToggle } from "../theme/ThemeToggle";
import { ErrorIllustration, type IllustrationKind } from "./ErrorIllustration";

/**
 * Where an error page is shown:
 * - `public`: a full page in the public careers look (navy bar, ZPHIREX
 *   wordmark, theme switch) with no staff navigation.
 * - `shell`: inside the recruiter / control-center shell's content area, so
 *   the sidebar and top bar stay.
 * - `standalone`: a full page for staff when the shell can't be shown (the
 *   session can't be checked, or the shell itself failed).
 */
export type ErrorLayout = "public" | "shell" | "standalone";

/** Sets the tab title for an error page. After the shell's own title
 * effect: passive effects run child-first, so a parent (AppShell) setting
 * its title in the same commit would otherwise win; a microtask runs once
 * that whole effect pass has finished. */
function useErrorDocumentTitle(title: string) {
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) document.title = `${title} · ZPHIREX`;
    });
    return () => {
      cancelled = true;
    };
  }, [title]);
}

function ReferenceId({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  const canCopy = typeof navigator !== "undefined" && navigator.clipboard !== undefined;
  return (
    <div className="error-reference">
      <span className="error-reference-label">Reference ID</span>
      <code className="error-reference-value">{value}</code>
      {canCopy && (
        <button
          type="button"
          className="btn btn-ghost btn-sm error-reference-copy"
          onClick={() => {
            navigator.clipboard.writeText(value).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      )}
      <span className="sr-only" role="status">
        {copied ? "Reference ID copied." : ""}
      </span>
    </div>
  );
}

export interface ErrorPageProps {
  layout: ErrorLayout;
  illustration: IllustrationKind;
  /** The large status number (404, 403, 500, 503); omitted for "new version". */
  code?: string;
  /** Short label above the heading, e.g. "Error 404 · Page not found". */
  eyebrow: string;
  title: string;
  description: ReactNode;
  actions: ReactNode;
  /** A live line under the description (e.g. "Retrying in 8s"). */
  status?: ReactNode;
  /** A backend request id, already checked (shared/lib/errorPages.ts). */
  referenceId?: string | null;
  /** The browser tab title ("Page not found"). */
  documentTitle: string;
}

/**
 * The shared layout of every ZPHIREX error page: an illustrated panel with
 * the large status number, then a label, the heading, one sentence of
 * explanation, the actions and, where there is one, a reference id for
 * support. Each kind has its own illustration, panel pattern and accent
 * (styles/errors.css); the structure stays the same.
 *
 * The heading receives focus when the page appears, so screen readers
 * announce it and keyboard users start from it. Search engines are told
 * not to index the page (an SPA serves its "404" with HTTP 200).
 */
export function ErrorPage({
  layout,
  illustration,
  code,
  eyebrow,
  title,
  description,
  actions,
  status,
  referenceId,
  documentTitle,
}: ErrorPageProps) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useErrorDocumentTitle(documentTitle);
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const page = (
    <section className={`error-page error-page-${illustration}`} aria-labelledby={headingId}>
      {/* React hoists this into <head> while the page is shown. */}
      <meta name="robots" content="noindex" />
      <div className="error-layout">
        <div className="error-art" aria-hidden="true">
          {code && <span className="error-code">{code}</span>}
          <ErrorIllustration kind={illustration} />
        </div>
        <div className="error-copy">
          <p className="error-eyebrow">{eyebrow}</p>
          <h1 id={headingId} ref={headingRef} tabIndex={-1} className="error-title">
            {title}
          </h1>
          <p className="error-description">{description}</p>
          {status && <div className="error-status">{status}</div>}
          <div className="error-actions">{actions}</div>
          {referenceId && <ReferenceId value={referenceId} />}
        </div>
      </div>
    </section>
  );

  if (layout === "shell") return <div className="error-frame error-frame-shell">{page}</div>;

  if (layout === "public") {
    return (
      <div className="public-page careers-page error-frame error-frame-public">
        <header className="public-nav">
          <Link to="/" className="public-brand error-brand" aria-label="ZPHIREX home">
            <Wordmark size="md" />
          </Link>
          <ThemeToggle />
        </header>
        <main className="error-main">{page}</main>
      </div>
    );
  }

  return (
    <div className="error-frame error-frame-standalone">
      <header className="error-topbar">
        <span className="error-brand">
          <Wordmark size="md" />
        </span>
        <ThemeToggle />
      </header>
      <main className="error-main">{page}</main>
    </div>
  );
}
