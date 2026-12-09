import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../../lib/apiClient";
import { Alert } from "../../shared/components/Alert";
import { EmptyState } from "../../shared/components/EmptyState";
import { Icon, type IconName } from "../../shared/components/Icon";
import { Skeleton } from "../../shared/components/Skeleton";
import type { PublicProgramSummary } from "../../types/program";
import { PublicHeader } from "../public/PublicHeader";
import { getPublicOrganization, listPublicPrograms } from "./api";
import { displayNameFromSlug } from "./orgName";
import {
  hasScholarshipPage,
  SCHOLARSHIP_JOURNEY,
  SCHOLARSHIP_TRACKS,
  scholarshipPrograms,
  type ScholarshipTrack,
} from "./scholarshipContent";

const TRACK_ICONS: Record<string, IconName> = {
  "patent-writer": "notes",
  "patent-illustrator": "sparkles",
};

const JOURNEY_ICONS: Record<string, IconName> = {
  eligibility: "user",
  during: "clock",
  after: "check",
};

function TrackCard({ track }: { track: ScholarshipTrack }) {
  const headingId = `track-${track.id}`;
  return (
    <article className="sch-track" aria-labelledby={headingId}>
      <div className="sch-track-head">
        <span className="sch-track-icon" aria-hidden="true">
          <Icon name={TRACK_ICONS[track.id] ?? "program"} size={22} />
        </span>
        <span className="sch-track-kicker">Scholarship</span>
      </div>
      <h3 id={headingId} className="sch-track-title">
        {track.title}
      </h3>
      <div className="sch-track-grant">
        <span className="sch-track-grant-label">Yearly scholarship grant</span>
        <span className="sch-track-grant-value">
          <span className="sch-track-grant-upto">Up to</span> {track.grant}
        </span>
        <span className="sch-track-grant-short">({track.grantShort} per year)</span>
      </div>
      <dl className="sch-track-facts">
        <div>
          <dt>Eligibility</dt>
          <dd>{track.eligibility}</dd>
        </div>
        <div>
          <dt>During M.Tech</dt>
          <dd>Several hours of contribution per week</dd>
        </div>
        <div>
          <dt>After M.Tech</dt>
          <dd>At least 2 years of full-time work</dd>
        </div>
      </dl>
      <a href="#apply" className="sch-track-cta">
        Apply for {track.title}
        <Icon name="arrow-right" size={16} />
      </a>
    </article>
  );
}

function ProgramLink({ program }: { program: PublicProgramSummary }) {
  return (
    <Link to={`/programs/${program.id}`} className="opening-card">
      <span className="opening-card-kicker">Scholarship program</span>
      <span className="opening-card-title">{program.title}</span>
      {program.application_closes_at && (
        <span className="opening-card-meta">
          <span className="opening-pill">
            Apply by {new Date(program.application_closes_at).toLocaleDateString()}
          </span>
        </span>
      )}
      <span className="opening-card-cta">
        Start application <Icon name="arrow-right" size={16} />
      </span>
    </Link>
  );
}

/**
 * The apply section. Scholarship applications use the existing program
 * flow (`/programs/<id>`, ProgramApplyPage) — the domain that carries
 * scholarship eligibility and approval — never the ordinary job form. Lists
 * the published programs open to M.Tech students; with none published, it
 * says applications open soon instead of offering a form that goes nowhere.
 */
function ApplySection({ slug, contactEmail }: { slug: string; contactEmail: string | null }) {
  const programsQuery = useQuery({
    queryKey: ["public", "programs", slug],
    queryFn: () => listPublicPrograms(slug),
  });
  const programs = programsQuery.isSuccess ? scholarshipPrograms(programsQuery.data) : [];

  return (
    <section id="apply" className="sch-apply" aria-labelledby="sch-apply-title">
      <div className="sch-apply-intro">
        <p className="sch-section-eyebrow">Apply</p>
        <h2 id="sch-apply-title" className="sch-section-title">
          Ready to apply?
        </h2>
        <p className="sch-section-text">
          Choose an open scholarship program below to start your application. You'll be asked about your M.Tech
          studies as part of the application.
        </p>
      </div>

      {programsQuery.isPending && (
        <div className="opening-grid" role="status" aria-label="Loading scholarship programs">
          {[0, 1].map((i) => (
            <div key={i} className="opening-card opening-card-skeleton" aria-hidden="true">
              <Skeleton height="0.7rem" width="30%" />
              <Skeleton height="1.15rem" width="65%" />
              <Skeleton height="0.85rem" width="40%" />
            </div>
          ))}
        </div>
      )}

      {programsQuery.isError && (
        <Alert>
          {programsQuery.error instanceof ApiError
            ? programsQuery.error.message
            : "Could not load scholarship programs. Please try again shortly."}
        </Alert>
      )}

      {programsQuery.isSuccess && programs.length > 0 && (
        <ul className="opening-grid" aria-label="Open scholarship programs">
          {programs.map((program) => (
            <li key={program.id}>
              <ProgramLink program={program} />
            </li>
          ))}
        </ul>
      )}

      {programsQuery.isSuccess && programs.length === 0 && (
        <EmptyState
          icon="program"
          title="Applications opening soon"
          action={
            <Link to={`/org/${slug}`} className="btn btn-primary">
              Explore open roles
              <Icon name="arrow-right" size={16} />
            </Link>
          }
        >
          Scholarship applications are not open yet. Please check back on this page soon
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

/**
 * An organization's scholarship landing page (`/org/<slug>/scolorship`).
 * Public and anonymous, like the careers page. A navy hero with the two
 * grant amounts, the two scholarship tracks, the scholar's journey (who is
 * eligible and both commitments), then the apply section. Content lives in
 * scholarshipContent.ts.
 */
export function ScholarshipPage() {
  const { slug = "" } = useParams<{ slug: string }>();
  const organizationQuery = useQuery({
    queryKey: ["public", "organization", slug],
    queryFn: () => getPublicOrganization(slug),
  });
  const orgName = organizationQuery.data?.name ?? displayNameFromSlug(slug);
  const published = hasScholarshipPage(slug);

  useEffect(() => {
    document.title = published ? `Scholarships at ${orgName} | ZPHIREX` : `${orgName} | ZPHIREX`;
  }, [orgName, published]);

  if (!published) {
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

  const [primary] = SCHOLARSHIP_TRACKS;

  return (
    <div className="public-page careers-page scholarship-page">
      <PublicHeader title={orgName} />
      <main className="careers">
        <section className="careers-hero sch-hero" aria-labelledby="sch-title">
          <div className="careers-container sch-hero-grid">
            <div className="sch-hero-copy">
              <p className="careers-eyebrow">{orgName} Scholarship Program</p>
              <h1 id="sch-title" className="sch-hero-title">
                Fund your M.Tech. <span className="sch-hero-accent">Build a career in patents.</span>
              </h1>
              <p className="sch-hero-lead">
                Yearly scholarships of up to {primary.grantShort} for M.Tech 1st-year students who want to become
                Patent Writers and Patent Illustrators with {orgName}.
              </p>
              <div className="sch-hero-actions">
                <a href="#apply" className="btn btn-primary btn-lg sch-hero-cta">
                  Apply now
                  <Icon name="arrow-right" size={16} />
                </a>
                <a href="#scholarships" className="sch-hero-secondary">
                  View scholarships
                </a>
              </div>
            </div>

            <ul className="sch-hero-grants" aria-label="Yearly scholarship grants">
              {SCHOLARSHIP_TRACKS.map((track) => (
                <li key={track.id} className="sch-hero-grant">
                  <span className="sch-hero-grant-name">{track.title}</span>
                  <span className="sch-hero-grant-value">
                    <span className="sch-hero-grant-upto">Up to</span> {track.grant}
                  </span>
                  <span className="sch-hero-grant-per">per year · {track.eligibility}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <div className="careers-container sch-body">
          <section id="scholarships" className="sch-section" aria-labelledby="sch-tracks-title">
            <p className="sch-section-eyebrow">Scholarships</p>
            <h2 id="sch-tracks-title" className="sch-section-title">
              Two scholarship tracks
            </h2>
            <p className="sch-section-text">
              Both are open to M.Tech 1st-year students and come with the same commitments.
            </p>
            <div className="sch-track-grid">
              {SCHOLARSHIP_TRACKS.map((track) => (
                <TrackCard key={track.id} track={track} />
              ))}
            </div>
          </section>

          <section className="sch-section" aria-labelledby="sch-journey-title">
            <p className="sch-section-eyebrow">Eligibility &amp; commitments</p>
            <h2 id="sch-journey-title" className="sch-section-title">
              How the scholarship works
            </h2>
            <ol className="sch-journey">
              {SCHOLARSHIP_JOURNEY.map((step, index) => (
                <li key={step.id} className="sch-journey-step">
                  <span className="sch-journey-marker" aria-hidden="true">
                    <Icon name={JOURNEY_ICONS[step.id] ?? "check"} size={20} />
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
                Further details, including the selection process and full scholarship terms, will be shared by{" "}
                {orgName}.
              </span>
            </p>
          </section>

          <ApplySection slug={slug} contactEmail={organizationQuery.data?.careers_contact_email ?? null} />
        </div>
      </main>
    </div>
  );
}
