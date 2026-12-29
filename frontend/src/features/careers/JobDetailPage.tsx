import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { describeError } from "../../lib/describeError";
import { Alert } from "../../shared/components/Alert";
import { Icon } from "../../shared/components/Icon";
import { PendingPlaceholder } from "../../shared/components/PendingPlaceholder";
import { Skeleton, SkeletonCard } from "../../shared/components/Skeleton";
import type { PublicJobDetail } from "../../types/careers";
import { PublicHeader } from "../public/PublicHeader";
import { InternshipApplicationForm } from "./internships/InternshipApplicationForm";
import { INTERNSHIP_COPY } from "./internships/internshipListing";
import { getOpenJob } from "./api";
import { JobApplicationForm } from "./JobApplicationForm";
import { formatCompensation, jobChips, jobDetailFacts } from "./jobFacts";
import { descriptionNoticeKeys, parseDetailValue } from "./jobDescription";
import { DetailFact, JobDescription } from "./JobText";

/** The role's facts as pills on the hero band: department, location,
 * type/mode/duration/hours, openings — and pay, only when published, set
 * apart. (The careers list never shows pay; this page is where it lives.) */
function JobFacts({ job }: { job: PublicJobDetail }) {
  const pay = formatCompensation(job);
  const facts = jobChips(job).filter((chip) => chip !== pay);
  return (
    <ul className="job-facts" aria-label="Role summary">
      {job.department && <li className="job-pill">{job.department}</li>}
      {job.location && (
        <li className="job-pill">
          <Icon name="pin" size={13} />
          {job.location}
        </li>
      )}
      {facts.map((fact) => (
        <li key={fact} className="job-pill">
          {fact}
        </li>
      ))}
      {job.openings_count > 0 && (
        <li className="job-pill">
          {job.openings_count} {job.openings_count === 1 ? "opening" : "openings"}
        </li>
      )}
      {pay && (
        <li className="job-pill job-pill-pay">
          <span className="sr-only">
            {job.employment_type === "INTERNSHIP" ? `${INTERNSHIP_COPY.stipend}: ` : "Compensation: "}
          </span>
          {pay}
        </li>
      )}
    </ul>
  );
}

export function JobDetailPage() {
  const { slug = "", jobId = "" } = useParams<{ slug: string; jobId: string }>();
  const jobQuery = useQuery({
    queryKey: ["public", "job", slug, jobId],
    queryFn: () => getOpenJob(slug, jobId),
  });
  const job = jobQuery.data;
  const { hash } = useLocation();
  const isInternship = job?.employment_type === "INTERNSHIP";

  // A role opened from a scrolled listing starts at the top: the router
  // keeps the window's scroll position across routes, which would otherwise
  // land the visitor part-way down this page.
  useEffect(() => {
    if (hash !== "#apply") window.scrollTo?.(0, 0);
  }, [slug, jobId, hash]);

  // Arriving from a listing's "Apply now" (`…#apply`): the form only exists
  // once the role has loaded, so the browser's own jump to the anchor has
  // nothing to land on — scroll to it when it appears.
  useEffect(() => {
    if (hash === "#apply" && job) document.getElementById("apply")?.scrollIntoView?.({ block: "start" });
  }, [hash, job]);
  // The application instruction is shown once: as the description's notice
  // when the description carries it, so a Role-details value repeating the
  // same sentence doesn't show it again.
  const shownNotices = descriptionNoticeKeys(job?.description);
  const facts = (job ? jobDetailFacts(job) : []).filter(
    (fact) => parseDetailValue(fact.value, { omitNotices: shownNotices }).length > 0,
  );

  return (
    <div className="public-page careers-page job-page">
      <PublicHeader title={job?.organization.name ?? "Careers"} />
      <main className="careers">
        <div className="careers-hero job-hero-band">
          <div className="careers-container job-container">
            <Link to={isInternship ? `/org/${slug}?view=internships` : `/org/${slug}`} className="job-back">
              <Icon name="arrow-right" size={16} className="back-link-icon" />
              {isInternship ? INTERNSHIP_COPY.backLink : "Back to open roles"}
            </Link>

            {jobQuery.isPending && (
              // During an outage the body below says the role can't load.
              <PendingPlaceholder quiet>
                <div className="job-hero-skeleton" role="status" aria-label="Loading role details">
                  <Skeleton height="0.75rem" width="20%" />
                  <Skeleton height="2rem" width="55%" style={{ borderRadius: 8 }} />
                  <Skeleton height="1.4rem" width="45%" />
                </div>
              </PendingPlaceholder>
            )}

            {job && (
              <>
                <p className="careers-eyebrow">{job.organization.name} Careers</p>
                <h1 className="careers-title job-title">{job.title}</h1>
                <JobFacts job={job} />
                <a href="#apply" className="btn btn-primary job-apply-btn">
                  Apply for this role
                  <Icon name="arrow-right" size={16} />
                </a>
              </>
            )}
          </div>
        </div>

        <div className="careers-container job-container job-body">
          {jobQuery.isPending && (
            <PendingPlaceholder what="this role">
              <SkeletonCard lines={5} />
            </PendingPlaceholder>
          )}
          {jobQuery.isError && (
            <Alert>
              {describeError(jobQuery.error, "This role could not be found.")}
            </Alert>
          )}

          {job && (
            <>
              {facts.length > 0 && (
                <section className="card job-section" aria-labelledby="role-details-title">
                  <h2 id="role-details-title">Role details</h2>
                  <dl className="job-details-list">
                    {facts.map((fact) => (
                      <DetailFact key={fact.label} fact={fact} omitNotices={shownNotices} />
                    ))}
                  </dl>
                </section>
              )}

              {job.description && (
                <section className="card job-section" aria-labelledby="job-description-title">
                  <h2 id="job-description-title">Job Description</h2>
                  <JobDescription text={job.description} />
                </section>
              )}

              <div id="apply">
                {isInternship ? (
                  <InternshipApplicationForm slug={slug} jobId={jobId} />
                ) : (
                  <JobApplicationForm slug={slug} jobId={jobId} contactEmail={job.organization.careers_contact_email} />
                )}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
