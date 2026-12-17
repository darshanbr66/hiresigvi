import { useEffect, useId, useRef } from "react";
import { useReducedMotion } from "../../shared/hooks/useReducedMotion";

export type ZodiState = "idle" | "thinking";

interface ZodiMascotProps {
  /** Rendered width in px (the height follows the variant's aspect ratio). */
  size?: number;
  /** `full`: the robot's head and torso in its badge (the launcher). `head`:
   * just the head and its ring on a small disc, for tight spaces — the chat
   * header and the avatar beside Zodi's replies. */
  variant?: "full" | "head";
  /** An occasional blink. Off under reduced motion. */
  blink?: boolean;
  /** `thinking` (while a reply is on its way): the eyes glance side to side
   * and the ring's bead pulses, through CSS, only where the variant is
   * animated. */
  state?: ZodiState;
}

/**
 * Zodi, the assistant's mascot: a robot. A white rounded-square head with a
 * charcoal visor, Zodiac-blue digital eyes and a small smile on the visor,
 * and an ochre orbit ring tilted around the head, with a bead on it. The ring
 * passes behind the head and in front of it, and breaks out past the badge:
 * the silhouette that makes Zodi recognisable at a glance, and a nod to the
 * zodiac (the band the planets travel). A short neck and a Zodiac-blue torso
 * with a white chest panel and an ochre status light. Flat shapes, no
 * gradients or glow.
 *
 * Hand-built SVG, in one coordinate space for both variants; each variant
 * just frames it with its own viewBox:
 *  - `full` (64 × 70): the torso is clipped to the badge; the head and ring
 *    are drawn over it. The badge follows the theme (`.zodi-badge`,
 *    styles/sigvi.css).
 *  - `head` (43 × 43): the same head and ring on a pale Zodiac-blue disc
 *    (`.zodi-head-disc`), light in both themes so the head's outline reads on
 *    the dark panel; only the ring's tips reach the disc's edge.
 *
 * Decorative: the control or row that holds it carries any accessible name.
 */
export function ZodiMascot({ size = 64, variant = "full", blink = false, state = "idle" }: ZodiMascotProps) {
  const ref = useRef<SVGSVGElement>(null);
  const reducedMotion = useReducedMotion();
  const clipId = `${useId()}-clip`;
  const animated = blink && !reducedMotion;
  useBlink(ref, animated);

  const head = variant === "head";
  return (
    <svg
      ref={ref}
      className={`zodi-mascot zodi-mascot-${variant}`}
      width={size}
      height={head ? size : (size * 70) / 64}
      viewBox={head ? "10.5 5.5 43 43" : "0 0 64 70"}
      aria-hidden="true"
      focusable="false"
      data-state={state}
      data-animated={animated}
    >
      {head ? (
        <>
          <circle className="zodi-head-disc" cx="32" cy="27" r="21.5" />
          <ZodiRing half="back" bold />
          <ZodiHead />
          <ZodiRing half="front" bold />
        </>
      ) : (
        <>
          <defs>
            <clipPath id={clipId}>
              <circle cx="32" cy="40" r="28" />
            </clipPath>
          </defs>

          {/* the badge */}
          <circle className="zodi-badge" cx="32" cy="40" r="28" />

          {/* torso: Zodiac blue, a white chest panel, an ochre status light */}
          <g clipPath={`url(#${clipId})`}>
            <path d="M12 72V60a8 8 0 0 1 8-8h24a8 8 0 0 1 8 8v12Z" fill="#0074a8" />
            <path d="M20 52h24" stroke="#005d88" strokeWidth="1" />
            <rect x="26.5" y="56" width="11" height="6.5" rx="2.4" fill="#ffffff" />
            <circle cx="32" cy="59.25" r="1.4" fill="#c7882c" />
          </g>

          {/* neck */}
          <rect x="28.5" y="41" width="7" height="6" fill="#7d8c97" />

          <ZodiRing half="back" />
          <ZodiHead />
          <ZodiRing half="front" />
        </>
      )}
    </svg>
  );
}

/** The orbit ring, tilted around the head: its far half is drawn before the
 * head, its near half (with the bead) after it. `bold` for the head variant,
 * drawn at 24–34px, where the launcher's weight would thin to a hairline. */
function ZodiRing({ half, bold = false }: { half: "back" | "front"; bold?: boolean }) {
  return (
    <g transform="rotate(-10 32 19)">
      <path
        d={half === "back" ? "M11 19a21 5.2 0 0 1 42 0" : "M53 19a21 5.2 0 0 1-42 0"}
        fill="none"
        stroke="#c7882c"
        strokeWidth={bold ? 2.2 : 1.6}
        strokeLinecap="round"
      />
      {half === "front" && (
        <circle className="zodi-bead" cx="48.1" cy="22.3" r={bold ? 2.5 : 2.1} fill="#c7882c" stroke="#ffffff" strokeWidth="0.8" />
      )}
    </g>
  );
}

/** The head: a white shell, the charcoal visor, digital eyes and a smile. */
function ZodiHead() {
  return (
    <>
      <rect x="17.5" y="13.5" width="29" height="29" rx="11.5" fill="#ffffff" stroke="#1b2228" strokeWidth="1.4" />
      {/* a seam where the shell's crown meets its face */}
      <path d="M22.5 19.2h19" stroke="#dbe4ea" strokeWidth="1" strokeLinecap="round" />
      <rect x="20.5" y="23" width="23" height="15" rx="7" fill="#1b2228" />
      <g className="zodi-eyes">
        <rect x="24.7" y="26.6" width="3.6" height="5.2" rx="1.8" fill="#4cb8ea" />
        <rect x="35.7" y="26.6" width="3.6" height="5.2" rx="1.8" fill="#4cb8ea" />
      </g>
      <path d="M29.6 34c1.5 1.1 3.3 1.1 4.8 0" stroke="#4cb8ea" strokeWidth="1.2" strokeLinecap="round" fill="none" />
    </>
  );
}

/** Every 3.5–7.5 s, a 140 ms blink — paused while the tab is hidden. */
function useBlink(ref: React.RefObject<SVGSVGElement | null>, active: boolean) {
  useEffect(() => {
    const svg = ref.current;
    if (!svg || !active) return;
    let next = 0;
    let open = 0;
    const blink = () => {
      if (!document.hidden) {
        svg.setAttribute("data-blink", "true");
        open = window.setTimeout(() => svg.removeAttribute("data-blink"), 140);
      }
      next = window.setTimeout(blink, 3500 + Math.random() * 4000);
    };
    next = window.setTimeout(blink, 2000 + Math.random() * 2000);
    return () => {
      window.clearTimeout(next);
      window.clearTimeout(open);
      svg.removeAttribute("data-blink");
    };
  }, [ref, active]);
}
