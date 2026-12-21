import { useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { EmptyState } from "../../../shared/components/EmptyState";
import { Icon, type IconName } from "../../../shared/components/Icon";
import { Pagination } from "../../../shared/components/Pagination";
import { useClientPagination } from "../../../shared/hooks/useClientPagination";
import type { PublicJobSummary } from "../../../types/careers";
import { WORK_MODE_LABELS, type WorkMode } from "../../../types/recruitment";
import { OpportunityGlyph } from "../../public/HomeGraphics";
import { formatCompensation } from "../jobFacts";
import {
  EMPTY_FILTERS,
  INTERNSHIP_COPY,
  INTERNSHIPS_PAGE_SIZE,
  filterInternships,
  filterOptions,
  hasActiveFilters,
  internshipSummary,
  monthsLabel,
  sortInternships,
  type InternshipFilters,
  type PayFilter,
} from "./internshipListing";

/**
 * The careers page's Internships view (`/org/<slug>?view=internships`): its
 * own hero with facts computed from the published internships, a search
 * and filter bar, internship cards with the details the recruiter
 * published, a pager, and the application steps. Every listing is an
 * ordinary job of type Internship: "View details" and "Apply now" open the
 * same job page and application form as any other role — there is no
 * separate internship workflow.
 */

/** How applying works — the steps of the existing job application form
 * (JobApplicationForm.tsx), in the candidate's words (INTERNSHIP_COPY). */
const STEP_ICONS: Record<(typeof INTERNSHIP_COPY.steps)[number]["id"], IconName> = {
  choose: "search",
  verify: "email",
  apply: "notes",
};

/** The view's hero: heading and introduction on the left, the live facts
 * panel on the right (stacked below on small screens). */
export function InternshipsHero({
  orgName,
  internships,
  settled,
}: {
  orgName: string;
  internships: PublicJobSummary[];
  /** false while loading or after an error: the facts panel waits. */
  settled: boolean;
}) {
  const facts = internshipSummary(internships);
  return (
    <div className="careers-hero intern-hero">
      <div className="careers-container intern-hero-inner">
        <div className="intern-hero-copy">
          <p className="careers-eyebrow">
            {orgName} {INTERNSHIP_COPY.eyebrowSuffix}
          </p>
          <h1 className="careers-title">{INTERNSHIP_COPY.title}</h1>
          <p className="careers-subtitle">{INTERNSHIP_COPY.text}</p>
        </div>
        {settled && internships.length > 0 && (
          <aside className="intern-hero-panel" aria-label={INTERNSHIP_COPY.glanceLabel}>
            <span className="intern-hero-glyph" aria-hidden="true">
              <OpportunityGlyph name="internships" size={22} />
            </span>
            <dl className="intern-hero-facts">
              {facts.map((fact) => (
                <div key={fact.label} className="intern-hero-fact">
                  <dt>{fact.label}</dt>
                  <dd>{fact.value}</dd>
                </div>
              ))}
            </dl>
          </aside>
        )}
      </div>
    </div>
  );
}

function Detail({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <li className="intern-detail">
      <Icon name={icon} size={15} />
      <span>{children}</span>
    </li>
  );
}

function postedOn(value: string): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** One internship: what the recruiter published, nothing more. Pay status
 * and stipend are shown only when stated (an unpaid internship never
 * carries a stipend — the backend rejects one). */
export function InternshipCard({ slug, orgName, job }: { slug: string; orgName: string; job: PublicJobSummary }) {
  const titleId = useId();
  const stipend = job.is_paid === false ? null : formatCompensation(job);
  const posted = postedOn(job.created_at);
  const href = `/org/${slug}/jobs/${job.id}`;
  return (
    <article className="intern-card" aria-labelledby={titleId}>
      <div className="intern-card-head">
        <span className="intern-card-kicker">{job.department ?? INTERNSHIP_COPY.kickerFallback}</span>
        {job.is_paid === true && <span className="intern-badge intern-badge-paid">{INTERNSHIP_COPY.paid}</span>}
        {job.is_paid === false && <span className="intern-badge">{INTERNSHIP_COPY.unpaid}</span>}
      </div>
      <h2 id={titleId} className="intern-card-title">
        <Link to={href}>{job.title}</Link>
      </h2>
      <p className="intern-card-org">
        <Icon name="institution" size={14} />
        {orgName}
      </p>

      <ul className="intern-details" aria-label={INTERNSHIP_COPY.detailsLabel}>
        {job.location && <Detail icon="pin">{job.location}</Detail>}
        {job.duration_months && <Detail icon="clock">{monthsLabel(job.duration_months)}</Detail>}
        {job.work_mode && <Detail icon="jobs">{WORK_MODE_LABELS[job.work_mode]}</Detail>}
        {job.openings_count > 0 && (
          <Detail icon="candidates">
            {job.openings_count} {job.openings_count === 1 ? "opening" : "openings"}
          </Detail>
        )}
      </ul>

      {stipend && (
        <p className="intern-stipend">
          <span className="intern-stipend-label">{INTERNSHIP_COPY.stipend}</span>
          <span className="intern-stipend-value">{stipend}</span>
        </p>
      )}

      <div className="intern-card-foot">
        {posted && <span className="intern-card-posted">
            {INTERNSHIP_COPY.posted} {posted}
          </span>}
        <div className="intern-card-actions">
          <Link to={href} className="btn btn-ghost btn-sm" aria-label={`${INTERNSHIP_COPY.viewDetails}: ${job.title}`}>
            {INTERNSHIP_COPY.viewDetails}
          </Link>
          <Link to={`${href}#apply`} className="btn btn-primary btn-sm" aria-label={`${INTERNSHIP_COPY.applyNow}: ${job.title}`}>
            {INTERNSHIP_COPY.applyNow}
            <Icon name="arrow-right" size={15} />
          </Link>
        </div>
      </div>
    </article>
  );
}

function Toolbar({
  internships,
  filters,
  onChange,
}: {
  internships: PublicJobSummary[];
  filters: InternshipFilters;
  onChange: (next: InternshipFilters) => void;
}) {
  const { workModes, durations, offersPay } = filterOptions(internships);
  const set =
    <K extends keyof InternshipFilters>(key: K) =>
    (value: InternshipFilters[K]) =>
      onChange({ ...filters, [key]: value });
  return (
    <div className="intern-toolbar" role="search" aria-label={INTERNSHIP_COPY.searchLabel}>
      <label className="intern-search">
        <span className="sr-only">{INTERNSHIP_COPY.searchLabel}</span>
        <Icon name="search" size={16} />
        <input
          type="search"
          className="search-input"
          placeholder={INTERNSHIP_COPY.searchPlaceholder}
          value={filters.query}
          onChange={(e) => set("query")(e.target.value)}
        />
      </label>
      {workModes.length > 1 && (
        <label className="intern-filter">
          <span className="intern-filter-label">{INTERNSHIP_COPY.filterWorkMode}</span>
          <select value={filters.workMode} onChange={(e) => set("workMode")(e.target.value as WorkMode | "")}>
            <option value="">{INTERNSHIP_COPY.filterAny}</option>
            {workModes.map((mode) => (
              <option key={mode} value={mode}>
                {WORK_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
      )}
      {durations.length > 1 && (
        <label className="intern-filter">
          <span className="intern-filter-label">{INTERNSHIP_COPY.filterDuration}</span>
          <select value={filters.duration} onChange={(e) => set("duration")(e.target.value)}>
            <option value="">{INTERNSHIP_COPY.filterAny}</option>
            {durations.map((months) => (
              <option key={months} value={String(months)}>
                {monthsLabel(months)}
              </option>
            ))}
          </select>
        </label>
      )}
      {offersPay && (
        <label className="intern-filter">
          <span className="intern-filter-label">{INTERNSHIP_COPY.filterPay}</span>
          <select value={filters.pay} onChange={(e) => set("pay")(e.target.value as PayFilter)}>
            <option value="">{INTERNSHIP_COPY.filterAny}</option>
            <option value="paid">{INTERNSHIP_COPY.paid}</option>
            <option value="unpaid">{INTERNSHIP_COPY.unpaid}</option>
          </select>
        </label>
      )}
    </div>
  );
}

/** Listing, filters, pager and the how-to-apply steps for loaded internships. */
export function InternshipsListing({
  slug,
  orgName,
  internships,
}: {
  slug: string;
  orgName: string;
  internships: PublicJobSummary[];
}) {
  const [filters, setFilters] = useState<InternshipFilters>(EMPTY_FILTERS);
  const sorted = useMemo(() => sortInternships(internships), [internships]);
  const matches = useMemo(() => filterInternships(sorted, filters), [sorted, filters]);
  const pagination = useClientPagination(matches, INTERNSHIPS_PAGE_SIZE);
  const filtered = hasActiveFilters(filters);

  const update = (next: InternshipFilters) => {
    setFilters(next);
    pagination.setPage(1);
  };

  if (internships.length === 0) {
    return (
      <>
        <EmptyState
          icon="jobs"
          title={INTERNSHIP_COPY.empty}
          action={
            <Link to={`/org/${slug}?view=jobs`} className="btn btn-ghost btn-sm">
              {INTERNSHIP_COPY.emptyAction}
            </Link>
          }
        >
          {INTERNSHIP_COPY.emptyText}
        </EmptyState>
        <HowToApply />
      </>
    );
  }

  return (
    <>
      <Toolbar internships={internships} filters={filters} onChange={update} />

      <div className="intern-results-bar">
        <p className="intern-results" aria-live="polite">
          {filtered
            ? `${matches.length} of ${internships.length} internships`
            : `${internships.length} ${internships.length === 1 ? "internship" : "internships"}`}
        </p>
        {filtered && matches.length > 0 && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => update(EMPTY_FILTERS)}>
            {INTERNSHIP_COPY.clearFilters}
          </button>
        )}
      </div>

      {matches.length === 0 ? (
        <EmptyState
          icon="search"
          title={INTERNSHIP_COPY.noMatch}
          action={
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => update(EMPTY_FILTERS)}>
              {INTERNSHIP_COPY.clearFilters}
            </button>
          }
        >
          {INTERNSHIP_COPY.noMatchText}
        </EmptyState>
      ) : (
        <ul className="intern-grid" aria-label={INTERNSHIP_COPY.listLabel}>
          {pagination.pageItems.map((job) => (
            <li key={job.id}>
              <InternshipCard slug={slug} orgName={orgName} job={job} />
            </li>
          ))}
        </ul>
      )}

      {matches.length > INTERNSHIPS_PAGE_SIZE && (
        <div className="intern-pager">
          <Pagination
            page={pagination.page}
            pageSize={pagination.pageSize}
            total={pagination.total}
            onPageChange={pagination.setPage}
            noun="internships"
          />
        </div>
      )}

      <HowToApply />
    </>
  );
}

function HowToApply() {
  return (
    <section className="intern-steps" aria-labelledby="intern-steps-title">
      <h2 id="intern-steps-title" className="intern-steps-title">
        {INTERNSHIP_COPY.stepsTitle}
      </h2>
      <ol className="intern-steps-list">
        {INTERNSHIP_COPY.steps.map((step, index) => (
          <li key={step.id} className="intern-step">
            <span className="intern-step-icon" aria-hidden="true">
              <Icon name={STEP_ICONS[step.id]} size={18} />
            </span>
            <span className="intern-step-num" aria-hidden="true">
              {String(index + 1).padStart(2, "0")}
            </span>
            <h3 className="intern-step-title">{step.title}</h3>
            <p className="intern-step-text">{step.text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
