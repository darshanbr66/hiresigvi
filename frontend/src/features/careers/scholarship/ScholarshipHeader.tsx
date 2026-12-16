import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../../shared/components/Icon";
import { ORGANIZATION_LOGO_SRC, ORGANIZATION_NAME } from "../../public/homeContent";
import { useTheme } from "../../theme/ThemeContext";
import { ThemeToggle } from "../../theme/ThemeToggle";
import { onScrollFrame } from "./scrollFrame";

export interface NavSection {
  id: string;
  label: string;
}

/** The official logo with its wordmark in charcoal, for light backgrounds:
 * the same artwork as ORGANIZATION_LOGO_SRC (badge untouched), only the
 * white wordmark recoloured — see docs/scholarships.md § 9. */
const LOGO_ON_LIGHT_SRC = "/brand/zodiac-patent-logo-on-light.png";

/** Which section is in view: the last one to cross the band 40–55% down
 * the screen, or none while the hero (or anything else not in the nav) is
 * there. Without IntersectionObserver (old browsers, tests) none is marked
 * and the links still work. */
function useActiveSection(sections: NavSection[], heroId: string): string | null {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const nodes = [heroId, ...sections.map((section) => section.id)]
      .map((id) => document.getElementById(id))
      .filter((node): node is HTMLElement => node !== null);
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id === heroId ? null : entry.target.id);
        }
      },
      { rootMargin: "-40% 0px -55% 0px" },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [sections, heroId]);
  return active;
}

/**
 * The scholarship page's own header, in the page's palette: ivory with a
 * hairline divider (charcoal in dark mode), the organization's logo, the
 * page's sections with the one in view marked, the theme switch and — while
 * a scholarship is open — Apply now. Sticky; once the page scrolls it gains
 * a soft shadow. It is the page's only navigation: below 960px the section
 * links fold into an accessible menu (a disclosure button; Escape or a
 * chosen link closes it and returns focus to the button).
 *
 * The section links appear only once `sections` is non-empty (the page
 * passes none while loading, when the sections don't exist yet).
 */
export function ScholarshipHeader({
  orgName,
  heroId,
  sections,
  applyHref,
}: {
  orgName: string;
  /** The hero's id: while it is in view, no section is marked current. */
  heroId: string;
  sections: NavSection[];
  /** "#apply" while applications are open: adds Apply now. */
  applyHref: string | null;
}) {
  const { theme } = useTheme();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const active = useActiveSection(sections, heroId);
  const menuId = useId();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const hasLogo = orgName === ORGANIZATION_NAME;

  // React skips the re-render when the boolean hasn't changed
  useEffect(() => onScrollFrame(() => setScrolled(window.scrollY > 4)), []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    // the menu is for narrow screens; widening the window closes it
    const wide = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 960px)") : null;
    const onWide = () => wide?.matches && setMenuOpen(false);
    document.addEventListener("keydown", onKey);
    wide?.addEventListener("change", onWide);
    return () => {
      document.removeEventListener("keydown", onKey);
      wide?.removeEventListener("change", onWide);
    };
  }, [menuOpen]);

  const closeMenu = () => setMenuOpen(false);
  const links = sections.map((section) => (
    <li key={section.id}>
      <a
        href={`#${section.id}`}
        className="sxh-link"
        aria-current={active === section.id ? "location" : undefined}
        onClick={closeMenu}
      >
        {section.label}
      </a>
    </li>
  ));

  return (
    <header className="sxh" data-scrolled={scrolled} data-menu-open={menuOpen}>
      <div className="sx-wrap sxh-bar">
        <Link to="/" className="sxh-brand">
          {hasLogo ? (
            <img
              src={theme === "dark" ? ORGANIZATION_LOGO_SRC : LOGO_ON_LIGHT_SRC}
              alt={orgName}
              width={413}
              height={76}
              className="sxh-logo"
            />
          ) : (
            <span className="sxh-name">{orgName}</span>
          )}
          <span className="sxh-divider" aria-hidden="true" />
          <span className="sxh-label">Scholarships</span>
        </Link>

        {sections.length > 0 && (
          <nav className="sxh-nav" aria-label="On this page">
            <ul className="sxh-links">{links}</ul>
          </nav>
        )}

        <div className="sxh-actions">
          <ThemeToggle />
          {applyHref && (
            <a href={applyHref} className="sxh-apply">
              Apply now
              <Icon name="arrow-right" size={14} />
            </a>
          )}
          {sections.length > 0 && (
            <button
              ref={menuButtonRef}
              type="button"
              className="sxh-menu-button"
              aria-expanded={menuOpen}
              aria-controls={menuId}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span className="sxh-menu-icon" aria-hidden="true" />
              <span className="sr-only">{menuOpen ? "Close menu" : "Menu"}</span>
            </button>
          )}
        </div>
      </div>

      {sections.length > 0 && (
        <nav id={menuId} className="sxh-menu" aria-label="On this page" hidden={!menuOpen}>
          <ul className="sx-wrap sxh-menu-links">
            {links}
            {applyHref && (
              <li className="sxh-menu-apply">
                <a href={applyHref} className="sxh-apply" onClick={closeMenu}>
                  Apply now
                  <Icon name="arrow-right" size={14} />
                </a>
              </li>
            )}
          </ul>
        </nav>
      )}
    </header>
  );
}
