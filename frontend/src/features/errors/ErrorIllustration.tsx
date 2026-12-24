import { useId } from "react";

/*
 * Lightweight isometric (2.5D) illustrations for the error pages: inline
 * SVG, no images or libraries. Every colour comes from a CSS custom
 * property on `.error-page` (styles/errors.css), so they follow the light
 * and dark themes. Decorative: the page's heading and text carry the
 * meaning, so each is aria-hidden.
 */

export type IllustrationKind = "not-found" | "forbidden" | "server-error" | "unavailable" | "update";

/** An isometric block: top face centred on (cx, cy), half-width `a`,
 * height `h`. */
function IsoBlock({ cx, cy, a, h, tone = "" }: { cx: number; cy: number; a: number; h: number; tone?: string }) {
  const b = a / 2;
  return (
    <g className={tone ? `ei-block ei-block-${tone}` : "ei-block"}>
      <polygon className="ei-left" points={`${cx - a},${cy} ${cx},${cy + b} ${cx},${cy + b + h} ${cx - a},${cy + h}`} />
      <polygon className="ei-right" points={`${cx},${cy + b} ${cx + a},${cy} ${cx + a},${cy + h} ${cx},${cy + b + h}`} />
      <polygon className="ei-top" points={`${cx},${cy - b} ${cx + a},${cy} ${cx},${cy + b} ${cx - a},${cy}`} />
    </g>
  );
}

/** A point on a block's right face: `t` along its top edge (0 = front
 * corner), `down` below that edge. */
function rightFace(cx: number, cy: number, a: number, t: number, down: number): [number, number] {
  return [cx + t * a, cy + a / 2 - (t * a) / 2 + down];
}

function Sparkle({ x, y, size = 8, className = "ei-accent" }: { x: number; y: number; size?: number; className?: string }) {
  const s = size;
  const q = s / 8;
  return (
    <path
      className={className}
      d={`M${x} ${y - s} Q${x + q} ${y - q} ${x + s} ${y} Q${x + q} ${y + q} ${x} ${y + s} Q${x - q} ${y + q} ${x - s} ${y} Q${x - q} ${y - q} ${x} ${y - s}Z`}
    />
  );
}

function NotFoundScene() {
  return (
    <>
      <IsoBlock cx={160} cy={150} a={120} h={12} tone="ground" />
      {/* tile seams on the ground */}
      <path className="ei-seam" d="M100 120 L220 180 M160 90 L100 120 M220 120 L100 180 M130 105 L250 165 M70 135 L190 195" />
      {/* the route that goes nowhere */}
      <path className="ei-route" d="M92 166 Q128 128 166 150 T226 128" />
      <ellipse className="ei-accent-soft" cx={92} cy={166} rx={9} ry={4.5} />
      <circle className="ei-accent" cx={92} cy={166} r={3.5} />
      {/* signpost pointing both ways */}
      <rect className="ei-pole" x={118} y={74} width={4} height={56} rx={1.5} />
      <path className="ei-card" d="M104 78 h30 l7 6.5 l-7 6.5 h-30 z" />
      <path className="ei-card" d="M136 96 h-30 l-7 6.5 l7 6.5 h30 z" />
      <path className="ei-card-line" d="M110 84.5 h18 M112 102.5 h18" />
      {/* the pin, with a question */}
      <ellipse className="ei-shadow" cx={226} cy={131} rx={11} ry={4.5} />
      <path className="ei-pin" d="M226 129 C214 114 207 105 207 95 A19 19 0 1 1 245 95 C245 105 238 114 226 129 Z" />
      <circle className="ei-surface" cx={226} cy={95} r={10} />
      <text className="ei-glyph" x={226} y={99.5} textAnchor="middle">
        ?
      </text>
      <g className="ei-float">
        <IsoBlock cx={266} cy={64} a={11} h={11} tone="accent" />
        <IsoBlock cx={64} cy={92} a={8} h={8} />
      </g>
    </>
  );
}

function ForbiddenScene({ gradient }: { gradient: string }) {
  return (
    <>
      <IsoBlock cx={160} cy={162} a={112} h={12} tone="ground" />
      <ellipse className="ei-ring" cx={160} cy={162} rx={72} ry={36} />
      <ellipse className="ei-ring ei-ring-dashed" cx={160} cy={162} rx={96} ry={48} />
      <ellipse className="ei-shadow" cx={164} cy={160} rx={40} ry={13} />
      {/* the shield: a darker copy offset behind gives it depth */}
      <path className="ei-accent-deep" transform="translate(7 5)" d="M160 40 L206 57 V95 C206 124 187 143 160 154 C133 143 114 124 114 95 V57 Z" />
      <path fill={`url(#${gradient})`} d="M160 40 L206 57 V95 C206 124 187 143 160 154 C133 143 114 124 114 95 V57 Z" />
      <path className="ei-sheen" d="M160 40 L160 154 C133 143 114 124 114 95 V57 Z" />
      <circle className="ei-surface" cx={160} cy={86} r={11} />
      <path className="ei-surface" d="M154 94 H166 L169 118 H151 Z" />
      {/* a padlock off to the side */}
      <g className="ei-float">
        <path className="ei-shackle" d="M239 60 V53 a8.5 8.5 0 0 1 17 0 V60" />
        <rect className="ei-card" x={233} y={59} width={29} height={22} rx={5} />
        <circle className="ei-accent" cx={247.5} cy={68.5} r={3} />
        <rect className="ei-accent" x={246.25} y={69} width={2.5} height={6} rx={1} />
      </g>
      <Sparkle x={82} y={78} size={6} className="ei-accent-soft-solid" />
      <Sparkle x={236} y={118} size={5} />
    </>
  );
}

function ServerErrorScene() {
  const blocks = [
    { cy: 150, leds: ["ei-accent", "ei-accent-soft-solid"] },
    { cy: 121, leds: ["ei-alert", "ei-warn"] },
    { cy: 92, leds: ["ei-accent", "ei-accent"] },
  ];
  const a = 68;
  const h = 24;
  return (
    <>
      <IsoBlock cx={160} cy={168} a={104} h={10} tone="ground" />
      <ellipse className="ei-shadow" cx={160} cy={190} rx={66} ry={20} />
      {blocks.map(({ cy, leds }) => {
        const [l1x, l1y] = rightFace(160, cy, a, 0.18, h / 2);
        const [l2x, l2y] = rightFace(160, cy, a, 0.3, h / 2);
        const [v1x, v1y] = rightFace(160, cy, a, 0.48, h / 2 - 4);
        const [v2x, v2y] = rightFace(160, cy, a, 0.86, h / 2 - 4);
        return (
          <g key={cy}>
            <IsoBlock cx={160} cy={cy} a={a} h={h} />
            <circle className={leds[0]} cx={l1x} cy={l1y} r={2.6} />
            <circle className={leds[1]} cx={l2x} cy={l2y} r={2.6} />
            <path className="ei-vent" d={`M${v1x} ${v1y} L${v2x} ${v2y} M${v1x} ${v1y + 8} L${v2x} ${v2y + 8}`} />
          </g>
        );
      })}
      {/* a small spark: something tripped */}
      <g className="ei-float">
        <path className="ei-warn" d="M258 48 l-12 19 h10 l-7 18 l20 -25 h-10 l8 -12 z" />
      </g>
      <circle className="ei-alert" cx={246} cy={100} r={3.5} />
      <Sparkle x={76} y={70} size={6} className="ei-accent-soft-solid" />
    </>
  );
}

function UnavailableScene() {
  const [s1x, s1y] = rightFace(130, 118, 52, 0.25, 12);
  const [s2x, s2y] = rightFace(130, 118, 52, 0.85, 12);
  return (
    <>
      <IsoBlock cx={160} cy={166} a={112} h={10} tone="ground" />
      <ellipse className="ei-shadow" cx={132} cy={176} rx={46} ry={14} />
      <IsoBlock cx={130} cy={112} a={52} h={50} />
      {[0, 12, 24].map((d) => (
        <path key={d} className="ei-vent" d={`M${s1x} ${s1y + d} L${s2x} ${s2y + d}`} />
      ))}
      <circle className="ei-warn" cx={rightFace(130, 112, 52, 0.18, 44)[0]} cy={rightFace(130, 112, 52, 0.18, 44)[1]} r={2.8} />
      {/* reconnecting: a circular arrow */}
      {/* beside the tower, clear of the status number above it */}
      <g className="ei-float">
        <g transform="translate(-58 34)">
          <path className="ei-cycle" d="M114 52 A18 18 0 1 1 122 70" />
          <path className="ei-accent" d="M108 44 L117 56 L104 58 Z" />
        </g>
      </g>
      {/* a maintenance cone */}
      <IsoBlock cx={224} cy={160} a={19} h={5} tone="cone" />
      <polygon className="ei-cone" points="212,160 224,110 236,160" />
      <polygon className="ei-stripe" points="217.5,137 230.5,137 232.4,145 215.6,145" />
      <polygon className="ei-stripe" points="220.6,123.5 227.4,123.5 228.6,128.5 219.4,128.5" />
      <Sparkle x={262} y={86} size={5} className="ei-accent-soft-solid" />
    </>
  );
}

function UpdateScene({ gradient }: { gradient: string }) {
  return (
    <>
      <IsoBlock cx={160} cy={170} a={100} h={10} tone="ground" />
      <ellipse className="ei-shadow" cx={160} cy={186} rx={58} ry={17} />
      <IsoBlock cx={160} cy={136} a={58} h={40} tone="box" />
      {/* the box is open: its inside shows on the top face */}
      <polygon className="ei-inner" points="160,113 197,131.5 160,150 123,131.5" />
      <path fill={`url(#${gradient})`} d="M160 34 L188 64 H172 V128 H148 V64 H132 Z" />
      <path className="ei-sheen" d="M160 34 L160 128 H148 V64 H132 Z" />
      <Sparkle x={228} y={64} size={9} />
      <Sparkle x={94} y={82} size={6} className="ei-accent-soft-solid" />
      <Sparkle x={240} y={116} size={5} className="ei-teal" />
    </>
  );
}

export function ErrorIllustration({ kind }: { kind: IllustrationKind }) {
  const gradient = `ei-grad-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <svg className="error-illustration" viewBox="0 0 320 240" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="ei-stop-light" />
          <stop offset="1" className="ei-stop-deep" />
        </linearGradient>
      </defs>
      {kind === "not-found" && <NotFoundScene />}
      {kind === "forbidden" && <ForbiddenScene gradient={gradient} />}
      {kind === "server-error" && <ServerErrorScene />}
      {kind === "unavailable" && <UnavailableScene />}
      {kind === "update" && <UpdateScene gradient={gradient} />}
    </svg>
  );
}
