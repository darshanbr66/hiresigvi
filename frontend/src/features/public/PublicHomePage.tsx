import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/plus-jakarta-sans";
import { useEffect, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../shared/components/Icon";
import { useTheme } from "../theme/ThemeContext";
import { ThemeToggle } from "../theme/ThemeToggle";
import { opportunityPath } from "./careersOrg";
import { GearAssembly3D } from "./GearAssembly3D";
import { FigureOneCallouts, HomePhotoImage, OpportunityGlyph, ZphirexWordmark } from "./HomeGraphics";
import {
  ABOUT,
  HERO,
  HOME_PHOTOS,
  OFFICIAL_SITE_URL,
  OPEN_ROLES_FEATURE,
  OPPORTUNITIES,
  ORGANIZATION_LOGO_ON_LIGHT_SRC,
  ORGANIZATION_LOGO_SRC,
  ORGANIZATION_NAME,
  PRACTICE_AREAS,
  SCHOLARSHIP_SPOTLIGHT,
} from "./homeContent";

const rise = (i: number) => ({ "--i": i }) as CSSProperties;

/**
 * The public ZPHIREX homepage: Zodiac Patent's front door for candidates,
 * students and visitors, in the visual grammar of a patent document — figure
 * numbers, reference numerals with leader lines, numbered paragraphs, fine
 * rules — on the scholarship page's palette (warm ivory, charcoal, Zodiac
 * blue, muted ochre).
 *
 *  1. A sticky header: ZPHIREX with Zodiac Patent's official logo, links to
 *     the page's sections, the staff sign-in and the theme switch.
 *  2. The hero (one viewport on desktop): on the left, a compact headline
 *     over the five opportunity cards (2 + 2 + 1) — each opening its
 *     careers-page view or the scholarship page, or marked Coming Soon —
 *     with a small 3D gear pair turning in the sixth cell; on the right, a
 *     photograph annotated as "FIG. 1", as tall as the left column.
 *  3. Ways to join: Open Roles as an editorial panel, and the opportunities
 *     not open yet, listed.
 *  4. The scholarship spotlight: a full-bleed photograph with a notched plate,
 *     as on the scholarship page.
 *  5. About Zodiac Patent: a charcoal band with its services numbered as a
 *     specification's paragraphs, in the company's own words.
 *  6. A slim footer.
 *
 * Motion (styles/home.css): the hero rises in and FIG. 1's lines draw
 * themselves; later sections rise as they scroll in. All of it is off under
 * reduced motion.
 */
export function PublicHomePage() {
  const { theme } = useTheme();
  const logoSrc = theme === "dark" ? ORGANIZATION_LOGO_SRC : ORGANIZATION_LOGO_ON_LIGHT_SRC;
  const comingSoon = OPPORTUNITIES.filter((card) => card.comingSoon);

  useEffect(() => {
    document.title = "Careers at Zodiac Patent | ZPHIREX";
  }, []);

  return (
    <div className="zx-home">
      <a className="zx-skip" href="#zx-main">
        Skip to content
      </a>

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
            <img src={logoSrc} alt={ORGANIZATION_NAME} width={413} height={76} className="zx-org-logo" />
          </a>
        </div>
        <nav className="zx-header-nav" aria-label="On this page">
          <a href="#opportunities">Opportunities</a>
          <a href="#scholarships">Scholarships</a>
          <a href="#about">About us</a>
        </nav>
        <div className="zx-header-actions">
          <Link to="/recruiter/login" className="zx-header-staff">
            Staff sign in
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main id="zx-main" className="zx-main" tabIndex={-1}>
        {/* 1 — hero: the headline over the five opportunity cards and the 3D
            gear pair, beside FIG. 1; the two columns the same height */}
        <section className="zx-hero" aria-labelledby="zx-hero-title">
          <div className="zx-hero-main">
            <div className="zx-hero-head">
              <p className="zx-label zx-rise" style={rise(0)}>
                {HERO.label}
              </p>
              <h1 id="zx-hero-title" className="zx-title zx-rise" style={rise(1)}>
                {HERO.titleLead} <span className="zx-title-accent">{HERO.titleAccent}</span>
              </h1>
            </div>

            <div className="zx-hero-cards">
              <ul className="zx-opps" aria-label="Opportunity categories">
                {OPPORTUNITIES.map((card, index) => {
                  const inner = (
                    <>
                      <span className="zx-opp-num" aria-hidden="true">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span className="zx-opp-icon" aria-hidden="true">
                        <OpportunityGlyph name={card.glyph} size={20} />
                      </span>
                      <span className="zx-opp-body">
                        <span className="zx-opp-title">{card.title}</span>{" "}
                        <span className="zx-opp-text">{card.text}</span>{" "}
                        <span className="zx-opp-status">
                          {card.cta}
                          {!card.comingSoon && <Icon name="arrow-right" size={15} />}
                        </span>
                      </span>
                    </>
                  );
                  return (
                    <li key={card.id} className="zx-opp-slot zx-rise" style={rise(2 + index * 0.5)}>
                      {card.comingSoon ? (
                        // Not open yet: the same card, but no destination — no
                        // href and no handlers, so clicks, Enter/Space and taps
                        // do nothing. Still reachable by keyboard, announced as
                        // an unavailable link.
                        <div className="zx-opp" role="link" aria-disabled="true" tabIndex={0}>
                          {inner}
                        </div>
                      ) : (
                        <Link to={opportunityPath(card.destination)} className="zx-opp">
                          {inner}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>

              {/* The sixth cell: a small 3D gear pair, turning slowly (decorative) */}
              <div className="zx-gears-slot zx-rise" style={rise(4.5)}>
                <GearAssembly3D />
              </div>
            </div>
          </div>

          <figure className="zx-fig zx-rise" style={rise(2)}>
            <div className="zx-fig-frame">
              <HomePhotoImage photo={HOME_PHOTOS.hero} sizes="(min-width: 1200px) 58vw, 100vw" eager />
              <FigureOneCallouts />
            </div>
          </figure>
        </section>

        {/* 2 — ways to join */}
        <section id="opportunities" className="zx-section zx-join zx-reveal" aria-labelledby="zx-join-title">
          <div className="zx-section-head">
            <p className="zx-label">Opportunities</p>
            <h2 id="zx-join-title" className="zx-h2">
              Ways to join
            </h2>
          </div>

          <div className="zx-join-grid">
            <article className="zx-feature">
              <div className="zx-feature-photo">
                <HomePhotoImage photo={HOME_PHOTOS.review} sizes="(min-width: 1024px) 56vw, 100vw" />
              </div>
              <div className="zx-feature-body">
                <h3 className="zx-h3">{OPEN_ROLES_FEATURE.title}</h3>
                <p className="zx-feature-text">{OPEN_ROLES_FEATURE.text}</p>
                <Link to={opportunityPath("all")} className="zx-link">
                  {OPEN_ROLES_FEATURE.cta}
                  <Icon name="arrow-right" size={16} />
                </Link>
              </div>
            </article>

            <div className="zx-soon">
              <h3 className="zx-soon-title">On the way</h3>
              <ul className="zx-soon-list">
                {comingSoon.map((card) => (
                  <li key={card.id} className="zx-soon-item">
                    <span className="zx-soon-icon" aria-hidden="true">
                      <OpportunityGlyph name={card.glyph} size={20} />
                    </span>
                    <span className="zx-soon-body">
                      <span className="zx-soon-name">{card.title}</span>
                      <span className="zx-soon-text">{card.text}</span>
                    </span>
                    <span className="zx-soon-tag">Coming Soon</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* 3 — scholarship spotlight */}
        <section id="scholarships" className="zx-spot zx-reveal" aria-labelledby="zx-spot-title">
          <div className="zx-spot-photo">
            <HomePhotoImage photo={HOME_PHOTOS.students} sizes="100vw" />
          </div>
          <div className="zx-spot-plate">
            <div>
              <p className="zx-label">{SCHOLARSHIP_SPOTLIGHT.label}</p>
              <h2 id="zx-spot-title" className="zx-h2">
                {SCHOLARSHIP_SPOTLIGHT.titleLead}{" "}
                <span className="zx-title-accent">{SCHOLARSHIP_SPOTLIGHT.titleAccent}</span>
              </h2>
            </div>
            <div>
              <p className="zx-spot-text">{SCHOLARSHIP_SPOTLIGHT.text}</p>
              <Link to={opportunityPath("scholarship")} className="zx-btn zx-btn-primary">
                {SCHOLARSHIP_SPOTLIGHT.cta}
                <Icon name="arrow-right" size={18} />
              </Link>
            </div>
          </div>
        </section>

        {/* 4 — about Zodiac Patent */}
        <section id="about" className="zx-about" aria-labelledby="zx-about-title">
          <div className="zx-about-inner zx-reveal">
            <div className="zx-about-copy">
              <p className="zx-label zx-label-on-dark">{ABOUT.label}</p>
              <h2 id="zx-about-title" className="zx-h2">
                {ABOUT.title}
              </h2>
              <p className="zx-about-lead">{ABOUT.lead}</p>
              <ol className="zx-spec" aria-label="What Zodiac Patent does">
                {PRACTICE_AREAS.map((area) => (
                  <li key={area.ref} className="zx-spec-item">
                    <span className="zx-spec-ref" aria-hidden="true">
                      [{area.ref}]
                    </span>
                    <span>
                      <span className="zx-spec-title">{area.title}</span>
                      <span className="zx-spec-text">{area.text}</span>
                    </span>
                  </li>
                ))}
              </ol>
              <a href={OFFICIAL_SITE_URL} className="zx-link zx-link-on-dark" target="_blank" rel="noopener noreferrer">
                {ABOUT.cta} <span className="sr-only">(opens in a new tab)</span>
                <span className="zx-link-ext" aria-hidden="true">
                  ↗
                </span>
              </a>
            </div>
            <figure className="zx-about-fig">
              <div className="zx-about-photo">
                <HomePhotoImage photo={HOME_PHOTOS.drafting} sizes="(min-width: 1024px) 40vw, 100vw" />
              </div>
              <figcaption className="zx-about-caption" aria-hidden="true">
                FIG. 2
              </figcaption>
            </figure>
          </div>
        </section>
      </main>

      <footer className="zx-footer">
        {/* the header already names the brand; here it is a visual sign-off */}
        <div className="zx-footer-brand" aria-hidden="true">
          <ZphirexWordmark size="sm" />
          <span className="zx-header-divider" aria-hidden="true" />
          <img src={logoSrc} alt="" width={413} height={76} className="zx-org-logo" />
        </div>
        <nav className="zx-footer-nav" aria-label="Footer">
          <Link to={opportunityPath("all")}>Open Roles</Link>
          <Link to={opportunityPath("scholarship")}>Scholarships</Link>
          <a href={OFFICIAL_SITE_URL} target="_blank" rel="noopener noreferrer">
            zodiacpatent.com <span className="sr-only">(opens in a new tab)</span>
          </a>
          <Link to="/recruiter/login">Staff sign in</Link>
        </nav>
        <p className="zx-footer-legal">
          © {new Date().getFullYear()} {ORGANIZATION_NAME}
        </p>
      </footer>
    </div>
  );
}
