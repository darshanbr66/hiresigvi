import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { ApiError } from "../../../lib/apiClient";
import { Alert } from "../../../shared/components/Alert";
import { EmptyState } from "../../../shared/components/EmptyState";
import { Icon } from "../../../shared/components/Icon";
import { SkeletonCard } from "../../../shared/components/Skeleton";
import { Spinner } from "../../../shared/components/Spinner";
import { APPLICATION_STATUS_LABELS, type ScholarshipApplicationStatus, type ScholarshipTrackingLink } from "../../../types/scholarship";
import { fieldAria } from "../../careers/apply/fieldAria";
import { FormField } from "../../careers/apply/formFields";
import { emailError } from "../../careers/apply/validation";
import { getPublicOrganization } from "../../careers/api";
import { displayNameFromSlug } from "../../careers/orgName";
import {
  scholarshipFindApplicationPath,
  scholarshipPath,
  scholarshipStatusPath,
} from "../../careers/scholarshipContent";
import { PublicHeader } from "../../public/PublicHeader";
import { getScholarshipApplicationStatus, requestTrackingLinkCode, verifyTrackingLinkCode } from "../api";
import { formatDate } from "../format";

/** What each status the applicant can see means for them. SHORTLISTED is
 * internal: the server reports it as UNDER_REVIEW. */
const STATUS_TEXT: Record<ScholarshipApplicationStatus, (org: string) => string> = {
  SUBMITTED: (org) => `Your application has been received. ${org} will review it.`,
  UNDER_REVIEW: (org) => `${org} is reviewing your application.`,
  SHORTLISTED: (org) => `${org} is reviewing your application.`,
  SELECTED: (org) => `You have been selected for this scholarship. ${org} will contact you directly about the next steps.`,
  NOT_SELECTED: () => "Thank you for applying. Your application was not selected for this scholarship.",
};

function Layout({ title, slug, children }: { title: string; slug: string; children: ReactNode }) {
  return (
    <div className="public-page careers-page job-page scholarship-page">
      <PublicHeader title={title} />
      <main className="careers">
        <div className="careers-hero job-hero-band">
          <div className="careers-container job-container">
            <Link to={scholarshipPath(slug)} className="job-back">
              <Icon name="arrow-right" size={16} className="back-link-icon" />
              Back to scholarships
            </Link>
            <p className="careers-eyebrow">{title} Scholarship Program</p>
            <h1 className="careers-title job-title">Your scholarship application</h1>
          </div>
        </div>
        <div className="careers-container job-container job-body">{children}</div>
      </main>
    </div>
  );
}

/** The private status page the tracking link opens. Anonymous: the token
 * in the URL is the only credential, and it shows only this application. */
export function ScholarshipStatusPage() {
  const { slug = "", token = "" } = useParams<{ slug: string; token: string }>();
  const query = useQuery({
    queryKey: ["public", "scholarship-application", token],
    queryFn: () => getScholarshipApplicationStatus(token),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });
  const data = query.data;
  const org = data?.organization_name ?? displayNameFromSlug(slug);

  useEffect(() => {
    document.title = `Scholarship application status | ${org}`;
  }, [org]);

  const notFound = query.error instanceof ApiError && query.error.status === 404;
  if (data && data.organization_slug !== slug) {
    return <Navigate replace to={scholarshipStatusPath(data.organization_slug, token)} />;
  }
  const finalStatus = data && (data.status === "SELECTED" || data.status === "NOT_SELECTED");
  // Submitted -> Under review -> the decision (SHORTLISTED is reported as
  // UNDER_REVIEW by the server; handled here too, defensively).
  const progress = [
    APPLICATION_STATUS_LABELS.SUBMITTED,
    APPLICATION_STATUS_LABELS.UNDER_REVIEW,
    finalStatus && data ? APPLICATION_STATUS_LABELS[data.status] : "Decision",
  ];
  const currentStep = !data ? 0 : data.status === "SUBMITTED" ? 0 : finalStatus ? 2 : 1;

  return (
    <Layout title={org} slug={slug}>
      {query.isPending && <SkeletonCard lines={4} />}
      {notFound && (
        <EmptyState
          icon="lock"
          title="This link isn't valid"
          action={
            <Link to={scholarshipFindApplicationPath(slug)} className="btn btn-primary">
              Get a new link <Icon name="arrow-right" size={16} />
            </Link>
          }
        >
          The link may be mistyped, or it was replaced by a newer one. You can get a new link sent to the email you
          applied with.
        </EmptyState>
      )}
      {query.isError && !notFound && (
        <Alert>{query.error instanceof ApiError ? query.error.message : "Could not load your application."}</Alert>
      )}
      {data && (
        <section className="card job-section stack-sm" aria-labelledby="sch-status-title">
          <p className="muted">{data.scholarship_title}</p>
          <h2 id="sch-status-title">
            {data.applicant_name}, your application is: {APPLICATION_STATUS_LABELS[data.status]}
          </h2>
          <p role="status">{STATUS_TEXT[data.status](data.organization_name)}</p>
          <nav className="apply-progress" aria-label="Application progress">
            <ol className="apply-stepper" style={{ ["--apply-steps" as string]: progress.length }}>
              {progress.map((step, i) => {
                const state = i < currentStep ? "done" : i === currentStep ? "current" : "todo";
                return (
                  <li
                    key={step}
                    className={`apply-step apply-step-${state}`}
                    aria-current={state === "current" ? "step" : undefined}
                  >
                    <span className="apply-step-node" aria-hidden="true">
                      {state === "done" ? <Icon name="check" size={13} /> : i + 1}
                    </span>
                    <span className="apply-step-label">{step}</span>
                  </li>
                );
              })}
            </ol>
            {/* Narrow screens hide the labels; the caption names the step. */}
            <p className="apply-stepper-caption" aria-hidden="true">
              Step {currentStep + 1} of {progress.length} · <strong>{progress[currentStep]}</strong>
            </p>
          </nav>
          <dl className="apply-summary">
            <dt>Submitted</dt>
            <dd>{formatDate(data.submitted_at)}</dd>
            <dt>Terms accepted</dt>
            <dd>Version {data.terms_version_accepted}</dd>
          </dl>
          {data.careers_contact_email && (
            <p className="field-hint">
              Questions? Write to <a href={`mailto:${data.careers_contact_email}`}>{data.careers_contact_email}</a>.
            </p>
          )}
          <p className="field-hint">Keep this link private: anyone with it can see your application status.</p>
        </section>
      )}
    </Layout>
  );
}

/**
 * Lost the tracking link? Enter the email used to apply, then the one-time
 * code sent to it, to get a new private link for each application at this
 * organization. Whether the address applied is never revealed; until the
 * code is verified, the existing link keeps working.
 */
export function ScholarshipFindApplicationPage() {
  const { slug = "" } = useParams<{ slug: string }>();
  const organizationQuery = useQuery({
    queryKey: ["public", "organization", slug],
    queryFn: () => getPublicOrganization(slug),
  });
  const org = organizationQuery.data?.name ?? displayNameFromSlug(slug);
  const [email, setEmail] = useState("");
  const [emailProblem, setEmailProblem] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [links, setLinks] = useState<ScholarshipTrackingLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ids = { email: useId(), code: useId() };

  useEffect(() => {
    document.title = `Find your scholarship application | ${org}`;
  }, [org]);

  const request = useMutation({
    mutationFn: () => requestTrackingLinkCode(slug, email.trim()),
    onSuccess: () => {
      setSentTo(email.trim());
      setCode("");
      setError(null);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "We couldn't send the code. Please try again."),
  });
  const verify = useMutation({
    mutationFn: () => verifyTrackingLinkCode(slug, sentTo as string, code.trim()),
    onSuccess: (data) => {
      setLinks(data.links);
      setError(null);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : "We couldn't verify the code."),
  });

  function submitEmail(event: FormEvent) {
    event.preventDefault();
    const problem = emailError(email);
    setEmailProblem(problem);
    if (!problem) request.mutate();
  }

  return (
    <Layout title={org} slug={slug}>
      <section className="card apply-card stack-sm" aria-labelledby="sch-find-title">
        <h2 id="sch-find-title">Find your application</h2>
        {links ? (
          links.length === 0 ? (
            <p>No scholarship applications were found for this email address.</p>
          ) : (
            <>
              <p>
                Here {links.length === 1 ? "is a new private link" : "are new private links"} to your{" "}
                {links.length === 1 ? "application" : "applications"}. Any earlier link no longer works.
              </p>
              <ul className="stack-sm">
                {links.map((l) => (
                  <li key={l.tracking_token}>
                    <Link to={scholarshipStatusPath(slug, l.tracking_token)}>{l.scholarship_title}</Link>
                  </li>
                ))}
              </ul>
              <p className="field-hint">Bookmark the link, and keep it private.</p>
            </>
          )
        ) : sentTo === null ? (
          <form className="apply-step-body" onSubmit={submitEmail} noValidate>
            <p className="muted">
              Enter the email address you applied with. If it has a scholarship application here, we'll send it a
              one-time code to get a new private link.
            </p>
            <FormField id={ids.email} label="Email address" message={emailProblem}>
              <input
                {...fieldAria(ids.email, emailProblem)}
                type="email"
                autoComplete="email"
                maxLength={320}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </FormField>
            {error && <Alert>{error}</Alert>}
            <div className="apply-actions apply-actions-end">
              <button type="submit" className="btn btn-primary" disabled={request.isPending}>
                {request.isPending ? <Spinner label="Sending…" /> : "Send code"}
              </button>
            </div>
          </form>
        ) : (
          <form
            className="apply-step-body verify-code-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (code.length === 6) verify.mutate();
            }}
          >
            <p>
              If <strong>{sentTo}</strong> has applied for a scholarship at {org}, we've sent it a 6-digit code.
              Check your spam folder if it doesn't arrive. Your existing link keeps working until you enter the code.
            </p>
            <FormField id={ids.code} label="Verification code">
              <input
                {...fieldAria(ids.code)}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                className="verify-code-input"
              />
            </FormField>
            {error && <Alert>{error}</Alert>}
            <div className="apply-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setSentTo(null)} disabled={verify.isPending}>
                Use another email
              </button>
              <button type="submit" className="btn btn-primary" disabled={verify.isPending || code.length !== 6}>
                {verify.isPending ? <Spinner label="Verifying…" /> : "Get my link"}
              </button>
            </div>
          </form>
        )}
      </section>
    </Layout>
  );
}
