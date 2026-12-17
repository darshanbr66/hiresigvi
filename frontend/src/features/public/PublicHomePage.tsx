import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/plus-jakarta-sans";
import { useEffect, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../shared/components/Icon";
import { useTheme } from "../theme/ThemeContext";
import { ThemeToggle } from "../theme/ThemeToggle";
import { opportunityPath } from "./careersOrg";
import { OpportunityGlyph, PatentFigure, ZphirexWordmark } from "./HomeGraphics";
import {
  OFFICIAL_SITE_URL,
  OPPORTUNITIES,
  ORGANIZATION_LOGO_ON_LIGHT_SRC,
  ORGANIZATION_LOGO_SRC,
  ORGANIZATION_NAME,
} from "./homeContent";

/**
 * The public ZPHIREX homepage — a single-screen opportunity picker for
 * Zodiac Patent candidates, in the scholarship page's visual language: warm
 * ivory, charcoal type, Zodiac blue and a muted ochre.
 *
 * A slim header (ZPHIREX with Zodiac Patent's official logo, the staff
 * sign-in and the theme switch); a compact hero — a label, the headline and
 * one line of copy, beside a fine-line patent drawing; and five cards in a
 * 3 + 2 arrangement — Open Roles, Internships, Campus Hiring, Training
 * Programs, Scholarships — each opening the matching careers-page view
 * (careers/careersView.ts) or, for Scholarships, the public scholarship page.
 * No marketing sections and no footer: on desktop and laptop screens it fits
 * the viewport without scrolling. The hero and cards rise in on load,
 * staggered (off under reduced motion).
 */
export function PublicHomePage() {
  const { theme } = useTheme();

  useEffect(() => {
    document.title = "Careers at Zodiac Patent | ZPHIREX";
  }, []);

  return (
    <div className="zx-home">
      <header className="zx-header">
        <div className="zx-header-brand">
          <Link to="/" className="zx-header-zphirex" aria-label="ZPHIREX home">
            <ZphirexWordmark />
          </Link>
          <span className="zx-header-divider" aria-hidden="true" />
          <a
            href={OFFICIAL_SITE_URL}
            className="zx-header-org"
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${ORGANIZATION_NAME} — official website (opens in a new tab)`}
          >
            <img
              src={theme === "dark" ? ORGANIZATION_LOGO_SRC : ORGANIZATION_LOGO_ON_LIGHT_SRC}
              alt={ORGANIZATION_NAME}
              width={413}
              height={76}
              className="zx-org-logo"
            />
          </a>
        </div>
        <div className="zx-header-actions">
          <Link to="/recruiter/login" className="zx-header-staff">
            Staff sign in
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main className="zx-main">
        <div className="zx-intro">
          <div className="zx-intro-copy">
            <p className="zx-label zx-rise" style={{ "--i": 0 } as CSSProperties}>
              Explore opportunities
            </p>
            <h1 className="zx-title zx-rise" style={{ "--i": 1 } as CSSProperties}>
              Find your place <span className="zx-title-accent">at {ORGANIZATION_NAME}.</span>
            </h1>
            <p className="zx-subtitle zx-rise" style={{ "--i": 2 } as CSSProperties}>
              Roles, internships, campus hiring, training and scholarships. Choose the opportunity that's right for
              you.
            </p>
          </div>
          <div className="zx-intro-figure zx-rise" style={{ "--i": 2 } as CSSProperties} aria-hidden="true">
            <PatentFigure />
          </div>
        </div>

        <ul className="zx-cards" aria-label="Opportunity categories">
          {OPPORTUNITIES.map((card, index) => {
            const number = String(index + 1).padStart(2, "0");
            const inner = (
              <>
                {/* decoration only: the card's index numeral (styles/home.css) */}
                <span className="zx-card-deco" aria-hidden="true">
                  {number}
                </span>
                <span className="zx-card-icon">
                  <OpportunityGlyph name={card.glyph} size={22} />
                </span>
                <span className="zx-card-body">
                  <span className="zx-card-title">{card.title}</span>
                  <span className="zx-card-text">{card.text}</span>
                  <span className="zx-card-cta">
                    {card.cta}
                    {!card.comingSoon && <Icon name="arrow-right" size={16} />}
                  </span>
                </span>
              </>
            );
            return (
              <li key={card.id} className="zx-card-slot" style={{ "--i": index } as CSSProperties}>
                {card.comingSoon ? (
                  // Not open yet: the same card and styles (hover, focus and
                  // all), but no destination — no href and no handlers, so
                  // clicks, Enter/Space and taps do nothing. Still reachable
                  // by keyboard, announced as an unavailable link.
                  <div className="zx-card" role="link" aria-disabled="true" tabIndex={0}>
                    {inner}
                  </div>
                ) : (
                  <Link to={opportunityPath(card.destination)} className="zx-card">
                    {inner}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </main>
    </div>
  );
}
