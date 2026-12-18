import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../../shared/components/Icon";
import {
  AVAILABILITY_LABELS,
  AWARD_FREQUENCY_LABELS,
  type PublicScholarshipSummary,
} from "../../../types/scholarship";
import { awardPeriod, formatAmountCompact, formatDate } from "../../scholarships/format";
import { scholarshipApplyPath } from "../scholarshipContent";
import { levelLabels, studyYearsText, windowText } from "./scholarshipFacts";
import { onScrollFrame, prefersReducedMotion } from "./scrollFrame";

/** Photographs for the grant panels (generated replacements,
 * docs/IMAGE_REPLACEMENT_SPEC.md; PNG masters beside the WebP widths):
 * invention and engineering research, in keeping with an IP firm.
 * Chosen by row position, alternating like the panel's tone, so nothing
 * depends on a scholarship's title. Purely illustrative, hence empty alt. */
const GRANT_IMAGES = [
  { base: "/images/d/scholarship/grant-prototype", position: "50% 34%" },
  { base: "/images/d/scholarship/grant-electronics", position: "50% 38%" },
] as const;

/** Largest parallax travel of a grant photograph, in px each way. */
const PARALLAX_PX = 6;

/**
 * A slight parallax for the grant photograph: as the panel crosses the
 * screen, the image drifts a few pixels against the scroll, through the
 * `--sx-parallax` custom property (CSS turns it into `translate`). Written
 * from the shared scroll frame, only while the panel is on screen; nothing
 * under reduced motion.
 */
function useParallax() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || prefersReducedMotion()) return;
    return onScrollFrame(() => {
      const rect = node.getBoundingClientRect();
      const viewport = window.innerHeight;
      if (rect.bottom < 0 || rect.top > viewport) return;
      // -1 as the panel enters at the bottom, +1 as it leaves at the top
      const position = (viewport / 2 - (rect.top + rect.height / 2)) / (viewport / 2 + rect.height / 2);
      node.style.setProperty("--sx-parallax", `${(position * PARALLAX_PX).toFixed(2)}px`);
    });
  }, []);
  return ref;
}

/**
 * One scholarship as an editorial row across the page's full width: a large
 * index numeral, then status, title, description and the key facts (who,
 * which year, when) on one aligned rule, the actions — and, at the right,
 * the grant panel, the one place on the page its amount is stated. Every row
 * shares one structure, so the facts line up from row to row; alternate rows
 * change the grant panel's tone so a list reads as a sequence.
 *
 * "Eligibility, dates & terms" discloses the full description, eligibility,
 * the award and dates, and the complete terms and commitments, inline. The
 * closed panel stays in the DOM (collapsed by a grid-row transition) and is
 * `inert` until opened.
 */
export function ScholarshipFeature({
  slug,
  scholarship: s,
  index,
  defaultOpen,
}: {
  slug: string;
  scholarship: PublicScholarshipSummary;
  index: number;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const baseId = useId();
  const headingId = `${baseId}-title`;
  const panelId = `${baseId}-more`;
  const amount = formatAmountCompact(s.max_amount, s.currency);
  const period = awardPeriod(s.award_frequency);
  const levels = levelLabels(s);
  const years = studyYearsText(s.eligible_study_years);
  const number = String(index + 1).padStart(2, "0");
  const image = GRANT_IMAGES[index % GRANT_IMAGES.length];
  const mediaRef = useParallax();

  return (
    <article
      className="sx-feature"
      data-tone={index % 2 === 0 ? "blue" : "sand"}
      data-availability={s.availability}
      data-open={open}
      aria-labelledby={headingId}
    >
      <p className="sx-feature-index" aria-hidden="true">
        {number}
      </p>
      <div className="sx-feature-main">
        <p className="sx-feature-meta">
          <span className="sx-status" data-availability={s.availability}>
            <span className="sx-status-dot" aria-hidden="true" />
            {AVAILABILITY_LABELS[s.availability]}
          </span>
        </p>
        <h3 id={headingId} className="sx-feature-title">
          {s.title}
        </h3>
        <p className="sx-feature-text">{s.description}</p>

        <dl className="sx-keyfacts">
          {levels.length > 0 && (
            <div>
              <dt>Open to</dt>
              <dd>{levels.join(" · ")}</dd>
            </div>
          )}
          <div>
            <dt>Year</dt>
            <dd>{years ?? "Any year of study"}</dd>
          </div>
          <div>
            <dt>Applications</dt>
            <dd>{windowText(s)}</dd>
          </div>
        </dl>

        <div className="sx-feature-actions">
          {s.accepting_applications && (
            <Link
              to={scholarshipApplyPath(slug, s.id)}
              className="sx-btn sx-btn-primary"
              aria-label={`Apply now for ${s.title}`}
            >
              Apply now
              <Icon name="arrow-right" size={16} />
            </Link>
          )}
          <button
            type="button"
            className="sx-disclose"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
          >
            <span>Eligibility, dates &amp; terms</span>
            <span className="sx-disclose-icon" aria-hidden="true" />
          </button>
        </div>
      </div>

      {amount && (
        <aside className="sx-grant" aria-label={`Grant for ${s.title}`}>
          <div ref={mediaRef} className="sx-grant-media">
            <img
              src={`${image.base}-640.webp`}
              srcSet={`${image.base}-640.webp 640w, ${image.base}-1200.webp 1200w`}
              sizes="(min-width: 900px) 30vw, 100vw"
              width={1200}
              height={800}
              loading="lazy"
              decoding="async"
              alt=""
              style={{ objectPosition: image.position }}
            />
          </div>
          <p className="sx-grant-label">Scholarship grant</p>
          <div className="sx-grant-body">
            <p className="sx-grant-figure">
              <span className="sx-grant-upto">Up to</span>
              <span className="sx-grant-amount">{amount}</span>
            </p>
            {period && <p className="sx-grant-period">{period}</p>}
          </div>
        </aside>
      )}

      <div id={panelId} role="region" aria-labelledby={headingId} className="sx-more" inert={!open}>
        <div className="sx-more-clip">
          <div className="sx-more-body">
            <div className="sx-more-grid">
              <section className="sx-more-col sx-more-about">
                <h4 className="sx-more-heading">About the scholarship</h4>
                <p className="sx-prose">{s.description}</p>
              </section>
              <section className="sx-more-col">
                <h4 className="sx-more-heading">Who can apply</h4>
                <ul className="sx-ticks">
                  <li>
                    {levels.length > 0
                      ? `Students of ${levels.join(", ")}`
                      : "See the terms and commitments below"}
                  </li>
                  <li>{years ? `In ${years.toLowerCase()}` : "In any year of study"}</li>
                </ul>
              </section>
              <section className="sx-more-col">
                <h4 className="sx-more-heading">Award &amp; dates</h4>
                <dl className="sx-datelist">
                  {amount && s.award_frequency && (
                    <div>
                      <dt>Awarded</dt>
                      <dd>{AWARD_FREQUENCY_LABELS[s.award_frequency]}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Opens</dt>
                    <dd>{s.opens_at ? formatDate(s.opens_at) : "On publication"}</dd>
                  </div>
                  <div>
                    <dt>Closes</dt>
                    <dd>{s.closes_at ? formatDate(s.closes_at) : "No fixed closing date"}</dd>
                  </div>
                </dl>
              </section>
            </div>
            {s.terms && (
              <section className="sx-terms">
                <h4 className="sx-more-heading">Terms and commitments</h4>
                <p className="sx-prose">{s.terms}</p>
                <p className="sx-terms-note">
                  You accept these terms as part of your application; they are shown again, in full, on the form.
                </p>
              </section>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
