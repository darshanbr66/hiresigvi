import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/plus-jakarta-sans";
import { useQuery } from "@tanstack/react-query";
import { useEffect, type CSSProperties } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../../lib/apiClient";
import { describeError } from "../../lib/describeError";
import { Alert } from "../../shared/components/Alert";
import { EmptyState } from "../../shared/components/EmptyState";
import { Icon, type IconName } from "../../shared/components/Icon";
import { PendingPlaceholder } from "../../shared/components/PendingPlaceholder";
import { Reveal } from "../../shared/components/Reveal";
import { Skeleton } from "../../shared/components/Skeleton";
import type { PublicScholarshipSummary } from "../../types/scholarship";
import { listPublicScholarships } from "../scholarships/api";
import { formatDate } from "../scholarships/format";
import { PublicHeader } from "../public/PublicHeader";
import { getPublicOrganization } from "./api";
import { displayNameFromSlug } from "./orgName";
import { BackToTop } from "./scholarship/BackToTop";
import { ScholarshipFeature } from "./scholarship/ScholarshipFeature";
import { REQUIREMENTS, nextDeadline, nextOpening, programReach } from "./scholarship/scholarshipFacts";
import { MAX_RESUME_MB } from "./apply/validation";
import { ScholarshipHeader, type NavSection } from "./scholarship/ScholarshipHeader";
import { scholarshipApplyPath, scholarshipFindApplicationPath } from "./scholarshipContent";

/** The generated replacement photographs (docs/IMAGE_REPLACEMENT_SPEC.md),
 * served from /public as WebP at the widths listed (PNG masters beside them),
 * each the full 3:2 (or 2:3) frame so CSS can crop it with object-fit for
 * each layout. `story` is the homepage's students photograph, the same files
 * (homeContent.ts::HOME_PHOTOS.students). */
const IMAGES = {
  hero: { base: "/images/d/scholarship/students-collaborating", widths: [900, 1536], ratio: [3, 2] },
  story: { base: "/images/d/home/students-together", widths: [900, 1536], ratio: [3, 2] },
  process: { base: "/images/d/scholarship/student-notes", widths: [700, 1024], ratio: [2, 3] },
} as const;

type ImageSpec = (typeof IMAGES)[keyof typeof IMAGES];

/** src, srcSet and intrinsic size for one photograph. */
function photo(image: ImageSpec) {
  const largest = image.widths[image.widths.length - 1];
  return {
    src: `${image.base}-${image.widths[1] ?? largest}.webp`,
    srcSet: image.widths.map((w) => `${image.base}-${w}.webp ${w}w`).join(", "),
    width: largest,
    height: Math.round((largest * image.ratio[1]) / image.ratio[0]),
  };
}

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

/** The facts laid over the hero photograph — counts and dates only; each
 * grant is stated once, on its own scholarship. */
function heroFacts(scholarships: PublicScholarshipSummary[]): { label: string; value: string }[] {
  const open = scholarships.filter((s) => s.accepting_applications).length;
  const deadline = nextDeadline(scholarships);
  const opening = nextOpening(scholarships);
  const facts = [
    { label: scholarships.length === 1 ? "Scholarship" : "Scholarships", value: String(scholarships.length) },
    {
      label: "Applications",
      value:
        open > 0
          ? open === scholarships.length
            ? "Open now"
            : `${open} open now`
          : opening
            ? `Open ${formatDate(opening)}`
            : "Closed",
    },
  ];
  if (deadline) facts.push({ label: "Next deadline", value: formatDate(deadline) });
  facts.push({ label: "To apply", value: `${JOURNEY.length} online steps` });
  return facts;
}


/**
 * "About the program": a full-bleed photograph with an ivory plate notched
 * into its lower edge. Every word is either the page's existing copy or
 * derived from what HR published — who the scholarships are open to, and
 * how applying works — never a mission, history or outcome we can't verify.
 */
function StorySection({ orgName, scholarships }: { orgName: string; scholarships: PublicScholarshipSummary[] }) {
  const { levels, years } = programReach(scholarships);
  const count = scholarships.length;
  const image = photo(IMAGES.story);

  return (
    <section id="about" className="sx-story sx-anchor" aria-labelledby="sx-story-title">
      <Reveal className="sx-figure sx-story-figure" direction="none">
        <img
          {...image}
          sizes="100vw"
          loading="lazy"
          decoding="async"
          alt="A group of college students sitting together on a campus bench"
        />
      </Reveal>
      <div className="sx-wrap">
        <Reveal className="sx-story-plate">
          <div className="sx-story-head">
            <p className="sx-label">About the program</p>
            <h2 id="sx-story-title" className="sx-h2">
              Support for the next step in your studies
            </h2>
          </div>
          <div className="sx-story-body">
            <p className="sx-story-text">
              {`The ${orgName} Scholarship Program offers financial support to students who want to build their career with ${orgName}. `}
              {count === 1
                ? "Its scholarship sets out its own grant, eligibility and application window, all published on this page."
                : `Each of its ${count} scholarships sets out its own grant, eligibility and application window, all published on this page.`}
            </p>
            <dl className="sx-story-facts">
              {levels.length > 0 && (
                <div>
                  <dt>Open to students of</dt>
                  <dd>{levels.join(" · ")}</dd>
                </div>
              )}
              <div>
                <dt>Year of study</dt>
                <dd>{years}</dd>
              </div>
              <div>
                <dt>How to apply</dt>
                <dd>Online, no account needed</dd>
              </div>
            </dl>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

/**
 * Questions applicants ask, each answered from how the application process
 * actually works (docs/scholarships.md § 2): no account, one application per
 * scholarship, the PDF resume, the private status link and replacing it,
 * and how the outcome is communicated. Native <details>, so every answer is
 * reachable by keyboard and without script.
 */
function FaqSection({ orgName }: { orgName: string }) {
  const faqs: { q: string; a: string }[] = [
    {
      q: "Do I need an account to apply?",
      a: "No. You confirm your email address with a one-time code sent to it, then complete the application form.",
    },
    {
      q: "Can I apply for more than one scholarship?",
      a: "Yes, for each scholarship you're eligible for, once per scholarship. Each has its own eligibility; the form offers only the education levels and years of study that scholarship accepts.",
    },
    {
      q: "What should my resume be?",
      a: `A PDF file of up to ${MAX_RESUME_MB} MB. Other formats are not accepted.`,
    },
    {
      q: "How do I check my application status?",
      a: "After you apply, a confirmation email gives you a private link that shows your application's status at any time.",
    },
    {
      q: "I've lost my status link. What can I do?",
      a: "Use \u201cCheck application status\u201d and enter the email you applied with. After you confirm it with a one-time code, you get a new link; the old one stops working.",
    },
    {
      q: "How will I hear about the outcome?",
      a: `${orgName} will contact you directly about the outcome of your application.`,
    },
  ];

  return (
    <section id="faq" className="sx-faq sx-anchor" aria-labelledby="sx-faq-title">
      <div className="sx-wrap sx-faq-grid">
        <Reveal className="sx-faq-head">
          <p className="sx-label">Questions</p>
          <h2 id="sx-faq-title" className="sx-h2">
            Before you apply
          </h2>
        </Reveal>
        <Reveal className="sx-faq-list" delay={90}>
          {faqs.map((item) => (
            <details key={item.q} className="sx-faq-item">
              <summary>
                <span>{item.q}</span>
                <span className="sx-disclose-icon" aria-hidden="true" />
              </summary>
              <p>{item.a}</p>
            </details>
          ))}
        </Reveal>
      </div>
    </section>
  );
}

/**
 * The apply section: the open scholarships as links to their forms, the
 * status lookup and the contact address. With none open, it says when the
 * next one opens instead of offering a form that goes nowhere.
 */
function ApplySection({
  slug,
  orgName,
  scholarships,
  contactEmail,
}: {
  slug: string;
  orgName: string;
  scholarships: PublicScholarshipSummary[];
  contactEmail: string | null;
}) {
  const open = scholarships.filter((s) => s.accepting_applications);
  const opening = nextOpening(scholarships);

  return (
    <section id="apply" className="sx-apply sx-anchor" aria-labelledby="sx-apply-title">
      <div className="sx-wrap sx-apply-grid">
        <Reveal className="sx-apply-head">
          <p className="sx-label">Apply</p>
          <h2 id="sx-apply-title" className="sx-h2 sx-apply-title">
            Ready to apply?
          </h2>
          <p className="sx-apply-lead">
            {open.length > 0
              ? "Choose a scholarship to start your application. Keep your resume ready as a PDF; you'll verify your email first."
              : "There is no scholarship accepting applications right now."}
          </p>
        </Reveal>

        <Reveal className="sx-apply-body" delay={90}>
          {open.length > 0 ? (
            <ul className="sx-apply-list" aria-label="Open scholarships">
              {open.map((s, index) => (
                <li key={s.id}>
                  <Link to={scholarshipApplyPath(slug, s.id)} className="sx-apply-link">
                    <span className="sx-apply-link-index" aria-hidden="true">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="sx-apply-link-text">
                      <span className="sx-apply-link-title">{s.title}</span>
                      <span className="sx-apply-link-meta">
                        {s.closes_at ? `Apply by ${formatDate(s.closes_at)}` : "Applications open"}
                      </span>
                    </span>
                    <span className="sx-apply-link-arrow" aria-hidden="true">
                      <Icon name="arrow-right" size={20} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon="award"
              title="Applications opening soon"
              action={
                <Link to={`/org/${slug}`} className="sx-btn sx-btn-primary">
                  Explore open roles
                  <Icon name="arrow-right" size={16} />
                </Link>
              }
            >
              {opening
                ? `Scholarship applications open on ${formatDate(opening)}. Please check back on this page then`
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
        </Reveal>

        <div className="sx-apply-aside">
          <div className="sx-apply-aside-item">
            <p className="sx-apply-aside-title">Already applied?</p>
            <p className="sx-apply-aside-text">
              Open the private link in your confirmation email, or request a new one with the email you applied with.
            </p>
            <Link to={scholarshipFindApplicationPath(slug)} className="sx-textlink">
              Check application status
              <Icon name="arrow-right" size={14} />
            </Link>
          </div>
          {contactEmail && (
            <div className="sx-apply-aside-item">
              <p className="sx-apply-aside-title">Questions?</p>
              <p className="sx-apply-aside-text">Write to the {orgName} careers team.</p>
              <a href={`mailto:${contactEmail}`} className="sx-textlink">
                {contactEmail}
              </a>
            </div>
          )}
          <div className="sx-apply-aside-item">
            <p className="sx-apply-aside-title">The outcome</p>
            <p className="sx-apply-aside-text">
              {`${orgName} will contact you directly about the outcome of your application.`}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function PageSkeleton() {
  return (
    <PendingPlaceholder what="scholarships" className="sx-wrap sx-error">
      <div className="sx-wrap sx-skeleton" role="status" aria-label="Loading scholarships">
        {[0, 1].map((i) => (
          <div key={i} className="sx-skeleton-row" aria-hidden="true">
            <Skeleton height="0.75rem" width="18%" />
            <Skeleton height="1.6rem" width="55%" />
            <Skeleton height="0.9rem" width="80%" />
            <Skeleton height="0.9rem" width="65%" />
          </div>
        ))}
      </div>
    </PendingPlaceholder>
  );
}

/**
 * An organization's scholarship landing page (`/org/<slug>/scholarship`).
 * Public and anonymous, like the careers page. A wide editorial page on
 * ivory, composed differently section by section: a split hero whose
 * photograph runs to the viewport edge, over a full-width "at a glance"
 * band; each scholarship as a numbered row with its grant (the one place an
 * amount is stated) and its eligibility, dates and terms one click away; a
 * full-bleed photograph introducing the program; how applying works as a
 * timeline beside an edge-to-edge photograph; then the apply section with
 * the questions applicants ask and the apply section with the status
 * lookup, and a circular back-to-top button whose ring shows how far down
 * the page the visitor is. The page's own sticky header carries the section links (folded
 * into a menu on narrow screens). Everything shown is what the organization's HR published
 * (docs/scholarships.md) — open, opening soon or closed — so a change in the
 * recruiter portal appears here on the next load. An organization with no
 * listed scholarship (or an unknown slug) gets the "no scholarship program
 * here" page.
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

  const anyOpen = scholarships.some((s) => s.accepting_applications);
  const loaded = scholarshipsQuery.isSuccess;
  const navSections: NavSection[] = [
    { id: "scholarships", label: "Scholarships" },
    { id: "about", label: "The program" },
    { id: "how-it-works", label: "How it works" },
    ...(anyOpen ? [] : [{ id: "apply", label: "Apply" }]),
  ];
  const hero = photo(IMAGES.hero);
  const processImage = photo(IMAGES.process);

  return (
    <div className="public-page careers-page scholarship-page sx">
      <ScholarshipHeader
        orgName={orgName}
        heroId="top"
        sections={loaded ? navSections : []}
        applyHref={anyOpen ? "#apply" : null}
      />
      <main className="careers">
        <section id="top" className="sx-hero" aria-labelledby="sx-title">
          <div className="sx-hero-split">
            <div className="sx-hero-copy">
              <p className="sx-label sx-rise" style={{ "--rise": 0 } as CSSProperties}>
                {orgName} Scholarship Program
              </p>
              <h1 id="sx-title" className="sx-h1 sx-rise" style={{ "--rise": 1 } as CSSProperties}>
                Fund your studies. <span className="sx-h1-accent">Grow your career with {orgName}.</span>
              </h1>
              <p className="sx-hero-lead sx-rise" style={{ "--rise": 2 } as CSSProperties}>
                Financial support for students who want to build their career with {orgName}. Read each
                scholarship's eligibility, dates and terms, then apply online.
              </p>
              <div className="sx-hero-actions sx-rise" style={{ "--rise": 3 } as CSSProperties}>
                {anyOpen && (
                  <a href="#apply" className="sx-btn sx-btn-primary sx-btn-lg">
                    Apply now
                    <Icon name="arrow-right" size={16} />
                  </a>
                )}
                <a
                  href="#scholarships"
                  className={anyOpen ? "sx-textlink sx-textlink-lg" : "sx-btn sx-btn-primary sx-btn-lg"}
                >
                  Explore scholarships
                  <Icon name="arrow-right" size={16} />
                </a>
              </div>
              <Link
                to={scholarshipFindApplicationPath(slug)}
                className="sx-hero-track sx-rise"
                style={{ "--rise": 4 } as CSSProperties}
              >
                Track an application you've submitted
              </Link>
            </div>

            <figure className="sx-hero-figure">
              <img
                {...hero}
                sizes="(min-width: 1024px) 55vw, 100vw"
                fetchPriority="high"
                decoding="async"
                alt="Three university students studying together at a table with a laptop and their notes"
              />
            </figure>
          </div>

          {loaded && (
            <div className="sx-glance">
              <dl className="sx-wrap sx-glance-list" aria-label="At a glance">
                {heroFacts(scholarships).map((fact, index) => (
                  <div
                    key={fact.label}
                    className="sx-glance-item sx-rise"
                    style={{ "--rise": 3 + index } as CSSProperties}
                  >
                    <dt>{fact.label}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </section>

        {scholarshipsQuery.isPending && <PageSkeleton />}
        {scholarshipsQuery.isError && !notFound && (
          <div className="sx-wrap sx-error">
            <Alert>
              {describeError(scholarshipsQuery.error, "Could not load scholarships. Please try again shortly.")}
            </Alert>
          </div>
        )}

        {loaded && (
          <>
            <section id="scholarships" className="sx-section sx-anchor" aria-labelledby="sx-list-title">
              <div className="sx-wrap">
                <Reveal className="sx-intro">
                  <div>
                    <p className="sx-label">Scholarships</p>
                    <h2 id="sx-list-title" className="sx-h2">
                      {scholarships.length === 1 ? "Our scholarship" : `${scholarships.length} scholarships`}
                    </h2>
                  </div>
                  <p className="sx-intro-text">
                    {scholarships.length === 1
                      ? "Its grant, who can apply and when. Read its eligibility, dates and terms before you apply."
                      : "Each with its own grant, eligibility and dates. Read a scholarship's eligibility, dates and terms before you apply."}
                  </p>
                </Reveal>
                <div className="sx-features">
                  {scholarships.map((s, index) => (
                    <Reveal key={s.id} delay={Math.min(index, 3) * 140}>
                      <ScholarshipFeature
                        slug={slug}
                        scholarship={s}
                        index={index}
                        defaultOpen={scholarships.length === 1}
                      />
                    </Reveal>
                  ))}
                </div>
              </div>
            </section>

            <StorySection orgName={orgName} scholarships={scholarships} />

            <section id="how-it-works" className="sx-process sx-anchor" aria-labelledby="sx-process-title">
              <div className="sx-process-grid">
                <div className="sx-process-body">
                  <Reveal className="sx-process-head">
                    <p className="sx-label">How it works</p>
                    <h2 id="sx-process-title" className="sx-h2">
                      How applying works
                    </h2>
                    <p className="sx-process-lead">
                      Three steps, all on this website. Choose a scholarship, verify your email, then complete the
                      form.
                    </p>
                  </Reveal>
                  <Reveal className="sx-steps-wrap">
                    <ol className="sx-steps">
                      {JOURNEY.map((step, index) => (
                        <li key={step.id} className="sx-step" style={{ "--step": index } as CSSProperties}>
                          <span className="sx-step-marker" aria-hidden="true">
                            <Icon name={step.icon} size={18} />
                          </span>
                          <div className="sx-step-body">
                            <p className="sx-step-index">Step {index + 1}</p>
                            <h3 className="sx-step-title">{step.title}</h3>
                            <p className="sx-step-text">{step.text}</p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </Reveal>

                  <Reveal className="sx-needs">
                    <h3 className="sx-needs-title">What you'll need</h3>
                    <ol className="sx-needs-list">
                      {REQUIREMENTS.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ol>
                    <p className="sx-needs-note">
                      <Icon name="shield" size={16} />
                      <span>
                        {`Each scholarship's terms and commitments are set by ${orgName} and shown in full before you apply.`}
                      </span>
                    </p>
                  </Reveal>
                </div>

                <Reveal className="sx-figure sx-process-figure" direction="none">
                  <img
                    {...processImage}
                    sizes="(min-width: 1024px) 42vw, 100vw"
                    loading="lazy"
                    decoding="async"
                    alt="A student smiling at her desk with a laptop and an open notebook"
                  />
                </Reveal>
              </div>
            </section>

            <FaqSection orgName={orgName} />

            <ApplySection
              slug={slug}
              orgName={orgName}
              scholarships={scholarships}
              contactEmail={organizationQuery.data?.careers_contact_email ?? null}
            />
          </>
        )}
      </main>
      <BackToTop focusTargetId="sx-title" />
    </div>
  );
}
