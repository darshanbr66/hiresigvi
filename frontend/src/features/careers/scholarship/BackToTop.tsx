import { useEffect, useRef } from "react";
import { Icon } from "../../../shared/components/Icon";
import { onScrollFrame, prefersReducedMotion } from "./scrollFrame";

/** The ring's geometry (SVG user units): radius 22 in a 48 box. */
const RADIUS = 22;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** Appears past this fraction of the first screen; hides again below SHOW_UNTIL. */
const SHOW_AFTER = 0.6;
const SHOW_UNTIL = 0.4;

/**
 * A circular "Back to top" button, fixed at the bottom right. The ring
 * around its arrow fills with the visitor's progress through the page (0%
 * at the top, 100% at the bottom). Hidden near the top; it appears once the
 * visitor has scrolled past most of the first screen and goes again only
 * once they are back near the top (two thresholds, so stopping right at
 * the boundary can't make it flicker). Showing and hiding are CSS
 * transitions on opacity and a few pixels of movement; it is never removed
 * with display: none, so the exit always plays out.
 *
 * Updates go straight to the DOM from the shared scroll frame — the ring's
 * dash offset and a data attribute — so scrolling never re-renders React.
 * While hidden it is also `inert`, out of the tab order and the
 * accessibility tree. Activating it scrolls to the top (instantly under
 * reduced motion) and moves focus to `focusTargetId`, so keyboard focus
 * isn't stranded on a button that has just disappeared.
 */
export function BackToTop({ focusTargetId }: { focusTargetId: string }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);

  useEffect(() => {
    const button = buttonRef.current;
    const ring = ringRef.current;
    if (!button || !ring) return;
    let visible: boolean | null = null;
    return onScrollFrame(() => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const progress = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      ring.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - progress));
      const threshold = window.innerHeight * (visible ? SHOW_UNTIL : SHOW_AFTER);
      const show = window.scrollY > threshold;
      if (show !== visible) {
        visible = show;
        button.dataset.visible = String(show);
        button.toggleAttribute("inert", !show);
      }
    });
  }, []);

  const toTop = () => {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    const target = document.getElementById(focusTargetId);
    if (target) {
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
    }
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      className="sx-totop"
      data-visible="false"
      inert
      aria-label="Back to top"
      title="Back to top"
      onClick={toTop}
    >
      <svg className="sx-totop-ring" viewBox="0 0 48 48" aria-hidden="true">
        <circle className="sx-totop-track" cx="24" cy="24" r={RADIUS} />
        <circle
          ref={ringRef}
          className="sx-totop-progress"
          cx="24"
          cy="24"
          r={RADIUS}
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE}
        />
      </svg>
      <span className="sx-totop-arrow" aria-hidden="true">
        <Icon name="arrow-right" size={20} />
      </span>
    </button>
  );
}
