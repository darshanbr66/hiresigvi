import type { HomePhoto, OpportunityGlyphName } from "./homeContent";

/**
 * Presentation-only graphics for the public homepage: the ZPHIREX wordmark,
 * the five opportunity glyphs, the responsive photograph and the reference
 * lines that turn the hero photograph into a patent-style "FIG. 1".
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

/** One of the homepage photographs (homeContent.ts::HOME_PHOTOS), served
 * at the width the layout needs. `sizes` describes the slot it fills. */
export function HomePhotoImage({
  photo,
  sizes,
  eager = false,
  decorative = false,
}: {
  photo: HomePhoto;
  sizes: string;
  /** The hero photograph: loaded at once, at high priority. */
  eager?: boolean;
  decorative?: boolean;
}) {
  const largest = photo.widths[photo.widths.length - 1];
  return (
    <img
      src={`${photo.base}-${photo.widths[0]}.webp`}
      srcSet={photo.widths.map((w) => `${photo.base}-${w}.webp ${w}w`).join(", ")}
      sizes={sizes}
      width={largest}
      height={Math.round((largest * photo.height) / photo.width)}
      alt={decorative ? "" : photo.alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      {...(eager ? { fetchPriority: "high" as const } : {})}
    />
  );
}

/**
 * Patent-drawing reference lines over the hero photograph
 * (`fig1-gear-train`, square): curved leader lines from reference
 * numerals to the parts of the prototype — 10 the rearmost housing ring,
 * 12 the gear train (a blue gear in the front ring), 14 the orange drive
 * gear, 16 the frame — and a "FIG. 1" caption in the top-right corner, as
 * a patent drawing labels an invention (the Zodi launcher may overlap the
 * bottom edge). The viewBox is the photograph's square grid (scaled to 2000
 * units), and both crop the same way (`slice`, as the image's
 * `object-fit: cover`), so the lines stay on their parts at any frame
 * shape. Every numeral and the caption sit inside a safe zone — about 15%
 * in from the left and right and 11% from the top and bottom — so a frame
 * from 0.8:1 to 1.25:1 never cuts one (the desktop hero clamps its column to
 * 0.8–1.2; stacked layouts use 1:1 on phones and 5:4 on tablets;
 * styles/home.css).
 * The lines draw themselves in once on load (styles/home.css; off under
 * reduced motion). Decorative: the photograph carries the alt text.
 */
export function FigureOneCallouts() {
  return (
    <svg
      className="zx-callouts"
      viewBox="0 0 2000 2000"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <g className="zx-callout-lines">
        <path pathLength={1} d="M1560 500C1490 560 1380 680 1310 744" />
        <path pathLength={1} d="M430 800C480 835 530 862 580 890" />
        <path pathLength={1} d="M1612 1335C1590 1280 1548 1226 1500 1190" />
        <path pathLength={1} d="M505 1730C530 1688 562 1640 600 1600" />
      </g>
      <g className="zx-callout-dots">
        <circle cx="1310" cy="744" r="9" />
        <circle cx="580" cy="890" r="9" />
        <circle cx="1500" cy="1190" r="9" />
        <circle cx="600" cy="1600" r="9" />
      </g>
      <g className="zx-callout-refs">
        <text x="1580" y="518">
          10
        </text>
        <text x="330" y="810">
          12
        </text>
        <text x="1592" y="1400">
          14
        </text>
        <text x="410" y="1762">
          16
        </text>
      </g>
      <text className="zx-callout-caption" x="1700" y="300" textAnchor="end">
        FIG. 1
      </text>
    </svg>
  );
}
