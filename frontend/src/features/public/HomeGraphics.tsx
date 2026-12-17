import type { OpportunityGlyphName } from "./homeContent";

/**
 * Presentation-only graphics for the public homepage: the ZPHIREX wordmark,
 * the five opportunity glyphs and the hero's patent-style figure. Inline
 * SVG/CSS — no images besides the organization's official logo (see
 * homeContent.ts).
 */

/** ZPHIREX — text only, the Z in the brand colour. */
export function ZphirexWordmark({ size = "md" }: { size?: "sm" | "md" }) {
  return (
    <span className={`zp-wordmark zp-wordmark-${size}`} role="img" aria-label="ZPHIREX">
      <span className="zp-wordmark-z" aria-hidden="true">
        Z
      </span>
      <span aria-hidden="true">PHIREX</span>
    </span>
  );
}

const GLYPHS: Record<OpportunityGlyphName, React.ReactNode> = {
  // briefcase
  jobs: (
    <>
      <rect x="3" y="7.5" width="18" height="12.5" rx="2" />
      <path d="M8.5 7.5V5.5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v2" />
      <path d="M3 13h18" />
    </>
  ),
  // compass: finding a direction
  internships: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" />
    </>
  ),
  // a university building: pediment, columns, steps
  campus: (
    <>
      <path d="M3 9.5 12 4l9 5.5H3Z" />
      <path d="M5.5 9.5v8M10 9.5v8M14 9.5v8M18.5 9.5v8" />
      <path d="M3.5 17.5h17M2.5 20.5h19" />
    </>
  ),
  // open book
  programs: (
    <>
      <path d="M12 6.5c-1.8-1.4-4.6-2-8-1.8v13c3.4-.2 6.2.4 8 1.8 1.8-1.4 4.6-2 8-1.8v-13c-3.4-.2-6.2.4-8 1.8Z" />
      <path d="M12 6.5v13" />
    </>
  ),
  // award: scholarship
  scholarship: (
    <>
      <circle cx="12" cy="8.5" r="5.5" />
      <path d="m8.5 13-1 8 4.5-2.5 4.5 2.5-1-8" />
    </>
  ),
};

export function OpportunityGlyph({ name, size = 24 }: { name: OpportunityGlyphName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {GLYPHS[name]}
    </svg>
  );
}

/**
 * A fine-line drawing in the manner of a patent figure — a part in plan
 * view with dash-dot centre lines, leader lines and reference numerals, and
 * a "FIG. 1" caption — a quiet nod to Zodiac Patent's work. Decorative: the
 * caller hides it from assistive technology.
 */
export function PatentFigure() {
  return (
    <svg className="zx-figure" viewBox="0 0 360 220" fill="none" focusable="false">
      {/* centre lines */}
      <g className="zx-figure-centre">
        <path d="M54 110h196M152 14v192" />
      </g>
      {/* the part: a flanged disc with a bore and six bolt holes */}
      <g className="zx-figure-line">
        <circle cx="152" cy="110" r="84" />
        <circle cx="152" cy="110" r="62" />
        <circle cx="152" cy="110" r="22" />
        <circle cx="152" cy="110" r="12" />
        <circle cx="152" cy="37" r="6" />
        <circle cx="215.2" cy="73.5" r="6" />
        <circle cx="215.2" cy="146.5" r="6" />
        <circle cx="152" cy="183" r="6" />
        <circle cx="88.8" cy="146.5" r="6" />
        <circle cx="88.8" cy="73.5" r="6" />
        <path d="M140 110a12 12 0 0 1 24 0" />
      </g>
      {/* leader lines to the reference numerals */}
      <g className="zx-figure-leader">
        <path d="M221 73 262 46h22" />
        <path d="M209 132 268 112h16" />
        <path d="M170 122 250 166h34" />
        <path d="M152 37 186 12h98" />
      </g>
      <g className="zx-figure-ref">
        <text x="290" y="16">10</text>
        <text x="290" y="50">12</text>
        <text x="290" y="116">14</text>
        <text x="290" y="170">16</text>
      </g>
      <text className="zx-figure-caption" x="290" y="212">
        FIG. 1
      </text>
    </svg>
  );
}
