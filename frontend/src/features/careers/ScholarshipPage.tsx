import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../../lib/apiClient";
import { Alert } from "../../shared/components/Alert";
import { EmptyState } from "../../shared/components/EmptyState";
import { Icon, type IconName } from "../../shared/components/Icon";
import { Skeleton } from "../../shared/components/Skeleton";
import {
  AVAILABILITY_LABELS,
  EDUCATION_LEVEL_LABELS,
  type PublicScholarshipSummary,
} from "../../types/scholarship";
import { listPublicScholarships } from "../scholarships/api";
import { awardPeriod, formatAmount, formatDate } from "../scholarships/format";
import { PublicHeader } from "../public/PublicHeader";
import { getPublicOrganization } from "./api";
import { displayNameFromSlug } from "./orgName";
import { scholarshipApplyPath, scholarshipFindApplicationPath } from "./scholarshipContent";

/** The application process every scholarship shares (docs/scholarships.md
 * § 4) — the steps the apply page takes the candidate through. */
const JOURNEY: { id: string; icon: IconName; title: string; text: string }[] = [
  {
    id: "verify",
    icon: "email",
    title: "Verify your email",
    text: "Choose a scholarship and confirm your email address with a one-time code.",
  },
  {
    id: "apply",
    icon: "notes",
    title: "Apply with your resume",
    text: "Tell us about your studies, upload your resume as a PDF and accept the scholarship's terms and commitments.",
  },
  {
    id: "track",
    icon: "eye",
    title: "Track your application",
    text: "You'll receive a confirmation email with a private link to check your application status at any time.",
  },
];

function eligibility(s: PublicScholarshipSummary): string {
  const levels = s.eligible_education_levels.map((l) => EDUCATION_LEVEL_LABELS[l]).join(", ");
  const years = s.eligible_study_years.length
    ? `year ${s.eligible_study_years.join(", ")}`
    : null;
  if (levels && years) return `${levels} students, ${years}`;
  if (levels) return `${levels} students`;
  return years ? `Students in ${years}` : "See the scholarship terms";
}

/** When the candidate can apply, as of the server's verdict. */
function windowText(s: PublicScholarshipSummary): string {
  if (s.availability === "OPENING_SOON") return s.opens_at ? `Opens ${formatDate(s.opens_at)}` : "Opening soon";
  if (s.availability === "CLOSED") return "Applications closed";
  return s.closes_at ? `Apply by ${formatDate(s.closes_at)}` : "Applications open";
}

function TrackCard({ slug, scholarship: s }: { slug: string; scholarship: PublicScholarshipSummary }) {
  const headingId = `track-${s.id}`;
  const amount = formatAmount(s.max_amount, s.currency);
  const period = awardPeriod(s.award_frequency);
  return (
    <article className="sch-track" aria-labelledby={headingId}>
      <div className="sch-track-head">
        <span className="sch-track-icon" aria-hidden="true">
          <Icon name="award" size={22} />
        </span>
        <span className="sch-track-kicker">{AVAILABILITY_LABELS[s.availability]}</span>
      </div>
      <h3 id={headingId} className="sch-track-title">
        {s.title}
      </h3>
      {amount && (
        <div className="sch-track-grant">
          <span className="sch-track-grant-label">Scholarship grant</span>
          <span className="sch-track-grant-value">
            <span className="sch-track-grant-upto">Up to</span> {amount}
          </span>
          {period && <span className="sch-track-grant-short">({period})</span>}
        </div>
      )}
      <dl className="sch-track-facts">
        <div>
          <dt>About</dt>
          <dd style={{ whiteSpace: "pre-line" }}>{s.description}</dd>
        </div>
        <div>
          <dt>Eligibility</dt>
          <dd>{eligibility(s)}</dd>
        </div>
        <div>
          <dt>Applications</dt>
          <dd>{windowText(s)}</dd>
        </div>
      </dl>
      {s.accepting_applications ? (
        <Link to={scholarshipApplyPath(slug, s.id)} className="sch-track-cta">
          Apply for {s.title}
          <Icon name="arrow-right" size={16} />
        </Link>
      ) : (
        <span className="sch-track-cta" aria-disabled="true">
          {windowText(s)}
        </span>
      )}
    </article>
  );
}

function ScholarshipLink({ slug, scholarship: s }: { slug: string; scholarship: PublicScholarshipSummary }) {
  return (
    <Link to={scholarshipApplyPath(slug, s.id)} className="opening-card">
      <span className="opening-card-kicker">Scholarship</span>
      <span className="opening-card-title">{s.title}</span>
      {s.closes_at && (
        <span className="opening-card-meta">
          <span className="opening-pill">Apply by {formatDate(s.closes_at)}</span>
        </span>
      )}
      <span className="opening-card-cta">
        Start application <Icon name="arrow-right" size={16} />
      </span>
    </Link>
  );
}

/**
 * The apply section: one card per scholarship accepting applications now,
 * each opening its application form. With none open, it says when the next
 * one opens instead of offering a form that goes nowhere.
 */
function ApplySection({
  slug,
  scholarships,
  contactEmail,
}: {
  slug: string;
  scholarships: PublicScholarshipSummary[];
  contactEmail: string | null;
}) {
  const open = scholarships.filter((s) => s.accepting_applications);
  const upcoming = scholarships.filter((s) => s.availability === "OPENING_SOON");

  return (
    <section id="apply" className="sch-apply" aria-labelledby="sch-apply-title">
      <div className="sch-apply-intro">
        <p className="sch-section-eyebrow">Apply</p>
        <h2 id="sch-apply-title" className="sch-section-title">
          Ready to apply?
        </h2>
        <p className="sch-section-text">
          Choose an open scholarship below to start your application.{" "}
          <Link to={scholarshipFindApplicationPath(slug)}>Already applied? Check your application status.</Link>
        </p>
      </div>

      {open.length > 0 ? (
        <ul className="opening-grid" aria-label="Open scholarships">
          {open.map((s) => (
            <li key={s.id}>
              <ScholarshipLink slug={slug} scholarship={s} />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon="award"
          title="Applications opening soon"
          action={
            <Link to={`/org/${slug}`} className="btn btn-primary">
              Explore open roles
              <Icon name="arrow-right" size={16} />
            </Link>
          }
        >
          {upcoming.length > 0 && upcoming[0].opens_at
            ? `Scholarship applications open on ${formatDate(upcoming[0].opens_at)}. Please check back on this page then`
            : "Scholarship applications are not open at the moment. Please check back on this page soon"}
          {contactEmail ? (
            <>
              {" "}
              or write to <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
            </>
          ) : null}
          .
        </EmptyState>
      )}
    </section>
  );
}

function PageSkeleton() {
  return (
    <div className="careers-container sch-body">
      <div className="opening-grid" role="status" aria-label="Loading scholarships">
        {[0, 1].map((i) => (
          <div key={i} className="opening-card opening-card-skeleton" aria-hidden="true">
            <Skeleton height="0.7rem" width="30%" />
            <Skeleton height="1.15rem" width="65%" />
            <Skeleton height="0.85rem" width="40%" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The highest award across the listed scholarships, for the hero's lead
 * — only when they share a currency, so amounts are never compared across
 * currencies. */
function highestAward(scholarships: PublicScholarshipSummary[]): PublicScholarshipSummary | null {
  const priced = scholarships.filter((s) => s.max_amount !== null && s.currency !== null);
  if (priced.length === 0 || new Set(priced.map((s) => s.currency)).size > 1) return null;
  return priced.reduce((best, s) => (Number(s.max_amount) > Number(best.max_amount) ? s : best));
}

/**
 * An organization's scholarship landing page (`/org/<slug>/scholarship`).
 * Public and anonymous, like the careers page: a navy hero with each
 * scholarship's grant, the scholarship cards, how applying works, then the
 * apply section. Everything shown is what the organization's HR published
 * (docs/scholarships.md) — open, opening soon or closed — so a change in
 * the recruiter portal appears here on the next load. An organization with
 * no listed scholarship (or an unknown slug) gets the "no scholarship
 * program here" page.
 */
export function ScholarshipPage() {
  const { slug = "" } = useParams<{ slug: string }>();
  const organizationQuery = useQuery({
    queryKey: ["public", "organization", slug],
    queryFn: () => getPublicOrganization(slug),
  });
  const scholarshipsQuery = useQuery({
    queryKey: ["public", "scholarships", slug],
    queryFn: () => listPublicScholarships(slug),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });
  const orgName = organizationQuery.data?.name ?? displayNameFromSlug(slug);
  const scholarships = scholarshipsQuery.data ?? [];
  const notFound = scholarshipsQuery.error instanceof ApiError && scholarshipsQuery.error.status === 404;
  const missing = notFound || (scholarshipsQuery.isSuccess && scholarships.length === 0);

  useEffect(() => {
    document.title = missing ? `${orgName} | ZPHIREX` : `Scholarships at ${orgName} | ZPHIREX`;
  }, [orgName, missing]);

  if (missing) {
    return (
      <div className="public-page careers-page">
        <PublicHeader title={orgName} />
        <main className="careers">
          <div className="careers-container sch-missing">
            <EmptyState
              icon="program"
              title="No scholarship program here"
              action={
                <Link to={`/org/${slug}`} className="btn btn-primary">
                  View open roles
                  <Icon name="arrow-right" size={16} />
                </Link>
              }
            >
              {orgName} has not published a scholarship program.
            </EmptyState>
          </div>
        </main>
      </div>
    );
  }

  const top = highestAward(scholarships);
  const anyOpen = scholarships.some((s) => s.accepting_applications);

  return (
    <div className="public-page careers-page scholarship-page">
      <PublicHeader title={orgName} />
      <main className="careers">
        <section className="careers-hero sch-hero" aria-labelledby="sch-title">
          <div className="careers-container sch-hero-grid">
            <div className="sch-hero-copy">
              <p className="careers-eyebrow">{orgName} Scholarship Program</p>
              <h1 id="sch-title" className="sch-hero-title">
                Fund your studies. <span className="sch-hero-accent">Grow your career with {orgName}.</span>
              </h1>
              {top && (
                <p className="sch-hero-lead">
                  Scholarships of up to {formatAmount(top.max_amount, top.currency)}
                  {awardPeriod(top.award_frequency) ? ` ${awardPeriod(top.award_frequency)}` : ""} for students who
                  want to build their career with {orgName}.
                </p>
              )}
              <div className="sch-hero-actions">
                <a href={anyOpen ? "#apply" : "#scholarships"} className="btn btn-primary btn-lg sch-hero-cta">
                  {anyOpen ? "Apply now" : "View scholarships"}
                  <Icon name="arrow-right" size={16} />
                </a>
                {anyOpen && (
                  <a href="#scholarships" className="sch-hero-secondary">
                    View scholarships
                  </a>
                )}
              </div>
            </div>

            {scholarships.some((s) => s.max_amount !== null) && (
              <ul className="sch-hero-grants" aria-label="Scholarship grants">
                {scholarships
                  .filter((s) => s.max_amount !== null)
                  .map((s) => (
                    <li key={s.id} className="sch-hero-grant">
                      <span className="sch-hero-grant-name">{s.title}</span>
                      <span className="sch-hero-grant-value">
                        <span className="sch-hero-grant-upto">Up to</span> {formatAmount(s.max_amount, s.currency)}
                      </span>
                      <span className="sch-hero-grant-per">
                        {[awardPeriod(s.award_frequency), AVAILABILITY_LABELS[s.availability]]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </section>

        {scholarshipsQuery.isPending && <PageSkeleton />}
        {scholarshipsQuery.isError && !notFound && (
          <div className="careers-container sch-body">
            <Alert>
              {scholarshipsQuery.error instanceof ApiError
                ? scholarshipsQuery.error.message
                : "Could not load scholarships. Please try again shortly."}
            </Alert>
          </div>
        )}

        {scholarshipsQuery.isSuccess && (
          <div className="careers-container sch-body">
            <section id="scholarships" className="sch-section" aria-labelledby="sch-tracks-title">
              <p className="sch-section-eyebrow">Scholarships</p>
              <h2 id="sch-tracks-title" className="sch-section-title">
                {scholarships.length === 1 ? "Our scholarship" : `${scholarships.length} scholarships`}
              </h2>
              <p className="sch-section-text">
                Read each scholarship's eligibility and dates. Its full terms and commitments are shown before you
                apply.
              </p>
              <div className="sch-track-grid">
                {scholarships.map((s) => (
                  <TrackCard key={s.id} slug={slug} scholarship={s} />
                ))}
              </div>
            </section>

            <section className="sch-section" aria-labelledby="sch-journey-title">
              <p className="sch-section-eyebrow">How it works</p>
              <h2 id="sch-journey-title" className="sch-section-title">
                How applying works
              </h2>
              <ol className="sch-journey">
                {JOURNEY.map((step, index) => (
                  <li key={step.id} className="sch-journey-step">
                    <span className="sch-journey-marker" aria-hidden="true">
                      <Icon name={step.icon} size={20} />
                    </span>
                    <span className="sch-journey-index">Step {index + 1}</span>
                    <h3 className="sch-journey-title">{step.title}</h3>
                    <p className="sch-journey-text">{step.text}</p>
                  </li>
                ))}
              </ol>
              <p className="sch-note">
                <Icon name="shield" size={16} />
                <span>
                  {`Each scholarship's terms and commitments are set by ${orgName} and shown in full before you apply. `}
                  {`${orgName} will contact you directly about the outcome of your application.`}
                </span>
              </p>
            </section>

            <ApplySection
              slug={slug}
              scholarships={scholarships}
              contactEmail={organizationQuery.data?.careers_contact_email ?? null}
            />
          </div>
        )}
      </main>
    </div>
  );
}
