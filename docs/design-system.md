# Frontend design system

Visual language, motion rules, the home-page hero, and how they are kept fast and
accessible. This describes what is implemented; it is not a roadmap.

## Identity: ZPHIREX

The product is **ZPHIREX** — the same name and lockup as the public
homepage (it was "HireZ" before; that name no longer appears in the UI).
Its identity is a **text-only wordmark** (`shared/components/Wordmark.tsx`,
mirroring `ZphirexWordmark` in `features/public/HomeGraphics.tsx`): the
leading "Z" in brand indigo (`--color-wordmark-z`) and "PHIREX" in the ink
colour, display face, `--weight-strong`, open uppercase tracking (0.16em),
upright — no italic, gradient, symbol or image. There is no image logo and
no placeholder box anywhere in the UI; where the full word doesn't fit (the
collapsed sidebar rail) the compact form is the wordmark's indigo "Z" on
its own (`<Wordmark variant="mark" />`, weight 800). The accessible name is
always "ZPHIREX". The browser tab reads "<Page> · ZPHIREX" inside the app.

- **Indigo is the brand.** Neutral surfaces (off-white / zinc) and
  charcoal / off-white ink carry the page; indigo (`#4F46E5`, hover
  `#4338CA`, soft surface `#EEF2FF`) marks primary actions, links, focus,
  the wordmark's Z, the active nav item and key icons. **Teal** (`#0D9488`)
  is the one supporting accent: the selected-nav bar, section kickers and
  small supporting details. Secondary buttons stay neutral and bordered, so
  there is one clear primary action.
- **Status has its own colours.** Semantic tokens (success / warning /
  danger / info / neutral) carry meaning only, and the recruitment pipeline
  has a dedicated stage palette (below).
- **No decoration for its own sake.** No 3D, no ambient network artwork, no
  frosted/glass bars, no gradient washes or glows; depth is hairlines and
  restrained shadows. Bars and headers are solid surfaces.
- **Brand research.** No official colour specification for a parent brand
  could be verified (the company site exposes only image logos), so the
  palette is an independent choice. Every value lives in `tokens.css`;
  changing the brand means changing those values only.
- **Company vs product.** ZPHIREX is the product name, in the staff app
  and the public homepage alike. Everything candidate-facing is branded
  ZPHIREX / Zodiac Patent: the homepage (see "The
  public home page"), the careers site at `/org/zodiac-patent` (old careers
  links redirect), the public assistant "Zodi", and the
  candidate-facing pages (which
  show the *hiring organization's* name, not the product's) and the Sigvi
  assistant. API titles, the CLI and environment variables were not renamed.

## Tokens (`frontend/src/styles/tokens.css`)

The single source of truth; pre-existing token names are kept so every screen
inherits the palette. Light / dark values:

| Token | Light | Dark | Use |
|---|---|---|---|
| `--color-primary-solid` (hover) | #4f46e5 (#4338ca) | #5850ec (#4f46e5) | primary buttons, solid indicators |
| `--color-on-primary` | #ffffff | #ffffff | text on primary fills |
| `--color-primary` (hover) | #4f46e5 (#4338ca) | #a5b4fc (#c7d2fe) | links, active nav text, indigo icons |
| `--color-brand` / `-brand-soft` / `-brand-soft-border` | #4f46e5 / #eef2ff / #c7d2fe | #818cf8 / #1f1e3d / #34336a | brand graphics, soft indigo tiles |
| `--color-wordmark-z` | #4f46e5 | #818cf8 | the Z in "ZPHIREX" |
| `--color-accent` / `-text` | #0d9488 / #0f766e | #2dd4bf / #5eead4 | teal: selected-nav bar, kickers, supporting details |
| `--color-focus` | #4f46e5 | #818cf8 | focus ring (global `:focus-visible`) |
| `--glow-brand` / `--glow-accent` | indigo 22% / teal 10% | indigo 22% / teal 9% | the hero glow behind the product preview |
| `--shadow-brand` | indigo-tinted | indigo-tinted | primary-button hover lift |
| `--color-bg` / `-bg-subtle` | #f6f7f8 / #eef0f2 | #111214 / #151619 | canvas, neutral bands |
| `--color-surface` / `-surface-raised` | #ffffff / #ffffff | #1a1b1f / #202126 | cards, panels, shell |
| `--color-border` / `-border-strong` | #e3e5e8 / #cfd2d7 | #2a2b30 / #37393f | hairlines |
| `--shadow-card` / `-raised` / `-popover` | layered, 2–22% charcoal | layered, 40–75% black | resting cards / lifted panels / floating UI |
| `--canvas-grid` / `--canvas-light` | 5% ink / 85% white | 4% white / 4% white | the faint grid and soft light behind sign-in and the hero |
| `--weight-display` | 650 | 650 | page and section headings |
| `--color-input-border` | #7d838c | #6c717b | form-control outlines (3:1) |
| `--color-text` / `-text-muted` | #15181d / #565c66 | #ebecee / #a4a8b0 | text |
| `--color-{danger,success,active,inactive,warn,info,interview}-{bg,text}` | | | badges and alerts |
| `--kind-*` | | | categorical (org-chart departments, calendar kinds) — not status |

### Recruitment pipeline stages

One mapping (`shared/lib/statusTone.ts`): `pipelineStage(status)` maps the
API status to a stage, `pipelineColor(status)` gives the stage's token, and
`statusTone(status)` gives the badge tone. Unknown statuses fall back to
neutral. Used by the overview and reports charts, the AI pipeline panel,
the recent-activity timeline, `PipelineTrack` (current node and mini bar),
status badges and the home page.

| Stage | Statuses | Token (light / dark) |
|---|---|---|
| Applied | APPLIED | `--pipeline-applied` #7b8698 / #8d98ab (neutral) |
| Screening | UNDER_REVIEW, SCREENING | `--pipeline-screening` #b7791f / #e0a83a (amber) |
| Assessment | ASSESSMENT_INVITED / STARTED / COMPLETED | `--pipeline-assessment` #2b6cc4 / #6ea0f0 (blue) |
| Interview | SHORTLISTED, INTERVIEW | `--pipeline-interview` #6d4fd8 / #a58df7 (violet) |
| Selected | SELECTED | `--pipeline-selected` #2f8f5b / #55c48a (green) |
| Hired | HIRED | `--pipeline-hired` #15703f / #3fb877 (deep green) |
| Rejected | REJECTED | `--pipeline-rejected` #c13030 / #ef7d7d (red) |
| On hold | AI_SCREENED_OUT (advisory) | `--pipeline-hold` #a5762a / #c9a24a (muted amber) |

Stage colour is never the only signal: stage names, counts and percentages
stay visible next to every bar, dot and badge.

### Type, shape, depth

One family (the platform UI face; no webfont), a fixed scale (`--text-*`)
plus a fluid public scale (`--text-display`, `--text-headline`,
`--text-lead`). Page and section headings use `--weight-display` (650) with
tight tracking (-0.03em / -0.02em) and balanced wrapping. Radii 6 / 8 / 10 /
14 px. Depth is layered and low-opacity: a hairline border plus
`--shadow-card` at rest, `--shadow-raised` for lifted panels (sign-in card,
hero preview), `--shadow-popover` for floating UI; dark mode adds a 4% top
highlight instead of heavier shadows. The shell (sidebar, top bar) and cards
sit on the surface colour above the canvas, so the dashboard reads in layers
in both themes.

### Sign-in (`features/auth/LoginPage.tsx`, `styles/auth.css`)

A centered card (max 25rem) on the canvas: monochrome wordmark, "Sign in",
one line on who signs in, the two fields and a full-width primary button,
with a note that staff accounts come from the organization admin. Behind it,
`--canvas-grid` lines fade out radially from a `--canvas-light` pool with
two faint `--glow-brand` / `--glow-accent` pools; the card stays solid (no
glass) with a soft brand shadow, a fine indigo-to-teal hairline on its top
edge and a short rise-in. Inputs darken their border on hover, show an
indigo focus ring, and turn red only for the browser's own validation after
the user has interacted (`:user-invalid`). While signing in, the button
shows a spinner and the form is `aria-busy`; an error alert rises in.
Back-to-home and the theme toggle sit in a light top bar. Authentication,
validation, errors and redirects are unchanged; no credentials appear in the
UI.

### Sidebar scrolling (`styles/shell.css`)

The page frame never scrolls: `.app-shell` is the viewport height and only
`.content` scrolls. Inside the sidebar, only the link list (`.sidebar-nav`)
scrolls — the header row and footer stay fixed — with the shared
auto-hiding scrollbar (below), `overscroll-behavior: contain` (the page doesn't scroll
when the list hits its end) and a short fade at the list's top and bottom
edges. The `<aside>` itself is `overflow: hidden`. The phone drawer leaves
room for the safe-area inset.

The header is one compact row (`.sidebar-brand`, 36px): the collapse/expand
button on the far left, the ZPHIREX wordmark beside it, both vertically
centred; the nav starts 12px below. The toggle is a borderless 36px icon
button with the same corner radius and hover fill as a nav link. On the
collapsed 72px rail the same 36px row shows the toggle and the compact
"Z" mark side by side, centred as a pair (the rail never widens, and the
row height doesn't change, so the nav doesn't move). Swapping between the
full wordmark and the mark fades the incoming form in (opacity/scale,
`--dur-base`). Phones have no toggle and never collapse: the drawer header
is the full wordmark with the close button on the right.

### Scrollbars (`index.css`)

On devices with a fine pointer that can hover, every scroll area keeps a
constant 8px transparent gutter (so nothing shifts) and shows a slim,
rounded thumb only while the pointer is over that area — including over
the bar and while dragging — or while keyboard focus is inside it. The
thumb is `--scrollbar-thumb`, a translucent wash of `--color-text-muted`
(soft slate in light mode, lighter gray in dark), darkening to
`--scrollbar-thumb-active` under the pointer. Chromium and Safari use the
`::-webkit-scrollbar` parts; Firefox gets `scrollbar-width: thin` and
`scrollbar-color` (set only where `::-webkit-scrollbar` is unsupported,
because Chromium ignores the webkit parts on elements that set them), with
no rounded-corner or thumb-hover control. Nothing transitions — scrollbar
parts don't animate reliably across engines. Touch screens keep the
platform's native overlay scrollbars. Scrolling is never disabled; the one
deliberately hidden bar is the swipeable pipeline track. The page scroller
(`.content`) also sets `scrollbar-gutter: stable`: the gutter stays when a
page stops scrolling (a filter or a short page of results), so the layout
never shifts sideways. With paged lists (Jobs, 10 rows) a typical desktop
page fits without scrolling at all; the only other scroller is the sidebar's
link list.

### Startup screen (`index.html`, `styles/loading.css`, `shared/lib/brandLoading.ts`)

A cold load never shows a blank page: `index.html` contains a full-screen
`#brand-loading` overlay on `--color-bg`: a bold, stationary indigo "Z"
(display face, weight 800, `--color-wordmark-z`) centred in a thin circular
track (3px, a 14% wash of the wordmark indigo), sized together by one
variable (`clamp(6.5rem, 24vmin, 8.75rem)`). A highlight travels around the
track — a conic sweep from transparent through indigo to a rounded teal
(`--color-accent`) head, cut to the track's width by a radial mask — on a
1.1s linear `transform: rotate` loop. The ring and the Z are separate
layers: only the ring rotates. A tiny inline script applies a saved theme choice before first
paint (same key as `ThemeContext`), so the overlay matches the theme.

Lifecycle: it stays until real route content has committed (`AppReady`
inside the router's Suspense boundary) and nothing holds it
(`HoldBrandLoading`): a protected route restoring the session, the sign-in
page while the session is checked or a signed-in redirect is pending, and
the code-loading fallback. It then fades out (280ms), leaves the
accessibility tree at once and is removed; while shown, `#root` is `inert`.
Route changes never bring it back, and there is no artificial delay — a
fast start is just a short fade. Fail-safe: it leaves after 6s whatever
happens, revealing the app's own loading text or error state. Reduced
motion: the static Z and a static arc, removed without a fade. Forced
colours: a plain system-coloured Z and track, no arc.

### Key figures (`shared/components/MetricCard.tsx`)

Value first, label second, context third. The icon (the project's own
`Icon` set) sits at full strength on a small tinted tile in the top-right
corner, coloured by the card's meaning (stage colours for selected / hired /
rejected / assessment, teal for the lead figure, muted gray for neutral
ones), with a matching 2px top edge — recognizable at a glance in both
themes, small enough not to compete with the figure. Used by the overview
and reports. Values are always real API figures.

### Contrast (measured)

Every text and graphic pair the system relies on was computed from
`tokens.css` for both themes (WCAG 2.2: 4.5:1 text, 3:1 large text and
non-text UI) — 146 pairs, all pass (white on the indigo button 6.3:1 light
/ 5.6:1 dark; indigo on its soft tiles 5.6:1 / 8.0:1; both ends of the
headline gradient pass as large text). For example: primary button text 15.8:1
(light) / 14.5:1 (dark); metric icons on their tiles 3.2–5.7:1 (light) and
5.1–7.2:1 (dark); the focus ring 3.9–4.2:1 / 6.7–7.3:1; every pipeline stage
at least 3.35:1 against cards; org-chart connectors and search-dimmed text
pass in both themes. The small wordmark is 19px bold so it qualifies as
large text.

## Motion rules

Every animation must communicate state, hierarchy, direction, feedback or
continuity. Only `transform`/`opacity` animate; movement is ≤ ~14px.

| Primitive | Where | Behaviour |
|---|---|---|
| `PageTransition` | recruiter/admin shell | 200ms fade + 6px rise on route change; entrance only, never waits on an outgoing page |
| `Reveal` / `useInView` | landing, careers | scroll-in with direction and stagger; latches. Fail-open: visible without IntersectionObserver, if creating the observer throws, and — for an element too tall to ever show `threshold` of itself — as soon as any of it is on screen |
| Capability cards, journey | public home | cards stagger in; on hover a faint indigo wash, a 2px lift and a filled icon tile. The "how it works" line draws itself left to right, then the four steps follow it in |
| Header | public home | turns lightly frosted once content scrolls beneath it — the one use of blur |
| `AnimatedNumber` | dashboard figures | counts up when first seen and on change; **renders the true value at once** for reduced motion / no rAF / no IO |
| Skeletons | every list/page | shapes mirror the real layout (stat grid, list, table, org chart) |
| FLIP | org chart | after a reorder, cards glide to their new place (same department only) |
| `PipelineTrack` | application detail, candidate detail | the eight hiring stages with the real status marked; the connector fills and the new stage arrives when the status changes. Display only — moving an application is still "Move to…". Scrolls sideways on phones, centred on the current stage |
| Status feedback | jobs, application detail | a toast from the real mutation result ("“Data Analyst” is now on hold.", "Moved to Interview.") plus a one-off row flash / badge pop on the job that changed |
| Activity stream | activities | entries grouped under Today / Yesterday / dated headings on a vertical line with a node per event kind; Delete appears on hover/focus (always visible on touch); an entry being deleted recedes |
| Composer steps | email composer | *Compose → Review & send* follows the composer's real step |

**Reduced motion** is global: `tokens.css` collapses all durations and
animation counts under `prefers-reduced-motion`, and `Reveal`/`AnimatedNumber`/
FLIP each opt out explicitly; the home page's only motion is a small card
hover lift, which is off under reduced motion.

Not done, deliberately: dialogs have an entrance but **no exit animation**.
`Modal` closes synchronously (`onClose` is called immediately and its tests pin
that); delaying it to play an exit would change a tested contract across a
dozen dialogs for a cosmetic gain. Parent-driven closes would also still
snap, so a partial version would look inconsistent.

## The public home page

`features/public/PublicHomePage.tsx` + `styles/home.css` (classes scoped
under `.zx-home`), copy in `features/public/homeContent.ts`, graphics in
`HomeGraphics.tsx`. Zodiac Patent's front door for candidates, students,
colleges and visitors: branded ZPHIREX (the platform) with Zodiac Patent's
official logo, browser tab "Careers at Zodiac Patent | ZPHIREX", and never a
former brand name (enforced by `PublicHomePage.test`).

**Idea.** The page borrows the visual grammar of a patent document: figure
numbers, reference numerals on leader lines, numbered paragraphs and fine
rules, set in the scholarship page's palette and paired with real
photography. It is literally what Zodiac Patent does, so it reads as the
company's own rather than a template.

**Structure.**

1. **Header** (sticky, ivory, full-width hairline): ZPHIREX wordmark ·
   divider · the Zodiac Patent logo linking to zodiacpatent.com in a new tab;
   from 1024px, links to the page's sections (Opportunities, Scholarships,
   About us); on the right a quiet "Staff sign in" text link to
   `/recruiter/login` (hidden below 400px) and the theme switch. A "Skip to
   content" link appears on keyboard focus.
2. **Hero**, two columns of the same height. Left: the ochre label
   "Careers at Zodiac Patent" and the compact headline "Precision behind
   every invention." (second half in Zodiac blue), with no intro paragraph
   or buttons, over a six-cell grid, two columns by three rows of equal
   height: the **five opportunity cards** (Open Roles | Internships, Campus
   Hiring | Training Programs, Scholarships) and, in the sixth cell, the
   **3D gear pair**. Each card: a line icon in a hairline circle, the
   title, its one-line description, and the action or status; the number
   (01–05) is ochre metadata at the top right. On desktop the cards are
   narrow, so the icon shares the top row with the title and the
   description and action run the full card width; on tablets the text sits
   beside the icon. Every card shares the lighter ivory surface, fine
   border, 1rem radius and soft shadow, so the Coming Soon cards never look
   disabled: their icon and a small "Coming Soon" status with a dot are
   ochre. The open cards have a blue icon and a blue action with an arrow;
   on hover or keyboard focus they lift 3px, the shadow deepens, the border
   firms towards blue, the icon fills blue and the arrow nudges (the lift
   and nudge are off under reduced motion).
   The sixth cell holds a **small 3D gear pair** (`GearAssembly3D`, plain
   WebGL, no library; geometry in `gearMesh.ts`): a steel 24-tooth gear
   driving a Zodiac-blue 14-tooth gear on ochre axles, turning slowly
   (one turn of the driver in 20s, the driven gear meshing at the tooth
   ratio) in a three-quarter view that sways gently, lit by a warm key, a
   cool fill and a sky/ground ambient with specular highlights, over a soft
   contact shadow. It is centred in the cell and framed to about 86% of the
   cell's shorter side (its bounding sphere; the gears themselves a little
   less), large enough to read clearly while the wide cell leaves generous
   empty space either side: no card, border, background, text or
   controls. It is decorative (`aria-hidden`), sits outside the
   "Opportunity categories" list (the list is a CSS subgrid spanning all six
   cells, so the list stays exactly five), and fills its cell without
   sizing it, so the cards set the row heights. The WebGL context is
   created only when the cell first comes on screen; frames are drawn only
   while it is on screen and the tab is visible (0 frames off screen);
   under reduced motion it draws one still frame; without WebGL, or if the
   context is lost, nothing is drawn and the cell stays empty. Phones have
   no sixth cell (one card per row), so it is hidden there and WebGL never
   starts.
   Right: **FIG. 1**, a photograph of a 3D-printed gear-train prototype with
   patent-style reference lines (`FigureOneCallouts`): curved leader lines
   from the numerals 10–16 to the housing rings, gear train, drive gear and
   frame, and a "FIG. 1" caption in the empty top-right corner, in a plate
   with one large curved corner (top left). The photograph is a square crop
   (the full height of the original) and the SVG uses its pixel grid as
   viewBox. As the scholarship page's hero photograph fills its column, FIG. 1
   *is* the hero's right-hand column on desktop: the full hero height, out
   to the viewport's right edge, with no padding or margin around it; the
   column is about half the viewport, clamped so the frame stays between
   0.8:1 and 1.2:1. When the hero stacks (< 1200px) it follows the cards,
   from their left edge out to the viewport's right edge: 1:1 on phones,
   5:4 on tablets. The image (`object-fit: cover`) and the SVG
   (`xMidYMid slice`) crop identically, so the lines stay on their parts at
   any frame shape; the numerals and caption lie inside x 16–86%, y 11–90%
   of the square, so no frame from 0.8:1 to 1.25:1 cuts one. The
   photograph is never stretched.
3. **Ways to join** (`#opportunities`): Open Roles as an editorial panel (a
   photograph of colleagues reviewing a technical drawing, a short line,
   "View Open Roles") beside "On the way", a ruled list of Internships,
   Campus Hiring and Training Programs with their one-line descriptions and
   a Coming Soon tag. The list is text only, not a second set of focus stops.
4. **Scholarship spotlight** (`#scholarships`): a full-bleed photograph
   (`students-together`, shared with the scholarship page) with an ivory
   plate notched into its lower-left corner, the same composition as the
   scholarship page's "About the program", and its headline ("Fund your
   studies. Grow your career with Zodiac Patent."), a short description and
   "View Scholarships". No amounts or deadlines: those live on the
   scholarship page, from live data.
5. **About Zodiac Patent** (`#about`): a charcoal band. The company's own
   tagline as the heading ("The people who solve critical issues with U.S.
   patents."), "a U.S. patent quality control partner … since 2004", and its
   three services numbered as a specification's paragraphs `[0001]`–`[0003]`
   (application drafting, quality control, litigation support), each in the
   official site's words, beside a photograph of a hand drafting a technical
   drawing captioned "FIG. 2"; "Visit zodiacpatent.com" opens in a new tab.
   Company copy is limited to what zodiacpatent.com states; the site's USPTO
   error statistics are not used, and there are no invented figures, clients
   or awards (`PublicHomePage.test` checks for percentages and counts).
6. **Footer**: the brand (decorative), Open Roles, Scholarships,
   zodiacpatent.com, Staff sign in, and "© <year> Zodiac Patent".

| Opportunity | State | Opens |
|---|---|---|
| Open Roles | open | `/org/<slug>?view=all`: the careers page's All tab, every published role and program (hero card, "View Open Roles", footer) |
| Internships | Coming Soon | nothing |
| Campus Hiring | Coming Soon | nothing |
| Training Programs | Coming Soon | nothing |
| Scholarships | open | `/org/<slug>/scholarship`: the public scholarship page (hero card, "View Scholarships", footer) |

Coming Soon cards are `role="link"`, `aria-disabled="true"` and
focusable, with no destination, so click, Enter/Space and taps do nothing; a
small ochre dot and "Coming Soon" stand where the link would be. The careers
page's own tabs are only All and Open Roles (`view=jobs`). The slug comes
from `VITE_CAREERS_ORG_SLUG` (default `zodiac-patent`,
`features/public/careersOrg.ts`).

**Design.** The scholarship page's palette (`styles/scholarship.css`), so
the two public front doors read as one site: warm ivory `#FAF7F1`, panels a
shade lighter (`#FDFBF7`), hairlines `#E2DACB`; charcoal `#1B2228` headings
and `#4D5761` body; Zodiac blue (`#0074A8` text, `#0077B6` button fill,
`#0092D4` the logo blue) for actions; muted ochre (`#8A5410` text, `#C7882C`
rules) for labels, numerals and figure captions. The About band is charcoal
`#1B2228` with ivory text. Type: Bricolage Grotesque (display) over Plus
Jakarta Sans, self-hosted `@fontsource-variable` fonts imported by the page
module. Photographs sit in plates with one large curved top-left corner, as
on the scholarship page. No gradients or glows. Dark mode keeps the
structure on `#11161A` / `#161C21` with `#5CC0EE` actions and `#E3A857`
ochre; the About band becomes a raised `#182027` between hairlines. On the
light theme the header shows `zodiac-patent-logo-on-light.png` (the same
artwork with the white wordmark recoloured charcoal, the badge untouched;
see `docs/scholarships.md` § 9); on dark, the original.

**Photographs** (`frontend/public/images/home/`, WebP, served by
`srcset`/`sizes`; the hero loads eagerly at high priority, the rest lazily),
from Pexels under the [Pexels licence](https://www.pexels.com/license/)
(free use, no attribution required), resized from the 3000px originals:
`fig1-gear-train` (a 3D-printed gear-train prototype, pexels.com/photo/9242925,
Mikhail Nilov; cropped square at 800/1400/2000px), `drawing-review`
(colleagues reviewing a technical drawing, pexels.com/photo/5922202;
900/1600px, 3:2) and `drafting` (a hand drafting a technical drawing,
pexels.com/photo/1109541; 900/1600px, 3:2). The spotlight reuses the
scholarship page's `students-together` (see `docs/scholarships.md`).

**Motion.** On load the hero rises in, staggered (label, headline, then
the cards and the gear pair), and FIG. 1's leader lines draw themselves,
then the numerals fade in. Later sections rise as they
scroll in where the browser supports scroll-driven animation
(`animation-timeline: view()`); elsewhere they are simply there. Hovering or focusing an open card lifts it, deepens its shadow, firms its border, fills its icon and nudges its arrow; the
Open Roles photograph eases closer on hover. In-page links scroll smoothly
and land below the sticky header. All movement is off under reduced motion.

**Fit.** Desktop (≥ 1200px): the left column (headline and card grid) and
FIG. 1 share their top and bottom edges, and the whole hero is in the first
viewport at 1280×720, 1366×768, 1440×900 and 1920×1080, light and dark
(checked). Nothing has a fixed height: the hero is at least one viewport
tall and grows if it must; FIG. 1 fills the right column at the hero's
height, and the card rows share what the headline leaves, with a tighter card rhythm at ≤ 760px tall, smaller
description text at 1200–1279px wide and one step larger cards from
1600 × 860. The Zodi launcher may overlap the photograph's bottom-right
edge; it never covers a card's title, description or action. Below 1200px
(including 1024×768) five cards beside a photograph would be too narrow, so
the hero stacks: the headline, the cards 2 + 2 + 1 with the gear pair in the
sixth cell, then FIG. 1 (5:4) from the content's left edge to the
viewport's right edge; checked at 1024×768 and 768×1024. Phones: one card
per row, then FIG. 1 (square, bled to the right edge); each card keeps a launcher-wide margin at its right, so the
launcher never covers its text as the page scrolls (checked at 360×740,
375×812, 390×844 and 412×915); FIG. 1's numerals step up in size; the footer reserves room below
for the launcher. No horizontal overflow at any of these sizes.

## Candidate pages (careers, job details, application)

Every candidate-facing page wraps its content in `.public-page` (careers
list, job details, campus drive, program, assessment). `styles/careers.css`
points the app's shared tokens at the Zodiac palette inside that wrapper —
`--color-primary*` (`#0074A8` text, `#0077B6` button fill: white text 4.9:1),
`--color-focus`/`--color-brand` (`#0092D4`), blue-grey `--color-border`
(`#D3DFEA`) and `--color-input-border` (`#7F97AD`, 3:1), navy text and soft
navy shadows; dark mode uses `#4CB8EA` accents on `#141E29` surfaces. Shared
components (buttons, fields, file pickers, cards, the application stepper)
therefore follow with no second component set and no purple. The stepper's
done steps are brand-tinted (not green) on these pages.

**Job details** (`features/careers/JobDetailPage.tsx`): the careers navy hero
band with eyebrow, title, metadata pills (department, location, type, mode,
duration, hours, openings) and — only when published — the pay range in a
highlighted cyan pill; then "Role details" and "Job Description" cards and
the application form. The description is plain text from the recruiter;
`jobDescription.ts` structures it into headings, paragraphs and lists by
the conventions recruiters type (short unpunctuated lead lines, `- `/`• `/`1.`
markers, blank lines) without changing a word; a marked line that runs
several items together with ` - ` separators becomes one bullet per item
(never split between two numbers, so `2023 - 2025` stays whole).

Role details (Experience, Schedule, Eligibility, Terms …) render through
`parseDetailValue` in the same module: a one-line value stays plain text;
a multi-line value is one bullet per line, a lone `Label:` line is a
sub-heading, and for Eligibility/Terms an unmarked line of three or more
` - ` separated items is split into bullets too. Labels and description
headings are bold heading-navy with a brand accent bar (labels uppercase).
Short facts sit two to a row from 640px; list or long values span the full
row; phones get one column. The shared renderers live in
`features/careers/JobText.tsx`, also used by the campus-drive apply page so
its drive and role descriptions are structured the same way.

**Pay visibility:** careers-list cards never show compensation
(`jobCardChips` omits the pay range and "Unpaid"); the job details page
shows it whenever the job has it. Display only — the data and API are
unchanged.

## Sigvi (the public AI assistant)

`features/sigvi/` + `styles/sigvi.css`. Sigvi is part of the site, not a
separate product: it uses the tokens for every colour, shadow, radius, type
size and duration, so it follows light/dark with the page. One accent (the
primary blue: visitor messages, Send, Apply, links; suggestion chips are
neutral and turn blue on hover),
neutral surfaces separated by hairlines, `--shadow-popover` for the panel and
a soft drop shadow under the launcher mascot. No glows, gradients, star
fields or orbiting decoration. The one piece of character is Zodi the robot
(`ZodiMascot`, flat inline SVG; its tilted ochre ring is part of the
character and never animates around it): head and torso as the launcher,
its head and ring on a pale Zodiac-blue disc in the panel header and beside
its messages; always decorative. Motion is limited to short fades, the launcher's slow idle float
and occasional blinks; reduced motion switches every Sigvi animation off.

Visitors see it as **Zodi** (the launcher is the mascot alone, named "Open
Zodi assistant"); the code keeps the `sigvi` names
(`docs/sigvi.md`). Rendered through a portal into `<body>` (same reason as dialogs). Non-modal
floating panel on desktop; full-screen sheet ≤ 640px that tracks the visible
viewport (16px input to prevent iOS zoom, safe-area padding, page scroll locked
beneath, keyboard-aware). It appears only on the home, careers and role pages —
never on assessment/campus-drive pages or the staff app. Details:
`docs/sigvi.md` § 8.

## Dashboard design system (`styles/dashboard-ui.css`)

The recruiter and admin portals share one layer of refinements on top of the
tokens. `AppShell` sets `data-surface="dashboard"` on `<html>` while it is
mounted, and every rule in `dashboard-ui.css` is scoped to that mark, so it
also reaches dialogs and toasts (portalled into `<body>`) but never the public
site, the candidate portal or the scholarship landing page.

- **Type:** 15px body and controls, larger page titles and card titles.
- **Controls:** one height (2.5rem, 2rem small), radius and border for inputs,
  selects, textareas and search boxes. Input borders are `#8a909a` (3.2:1 on
  white, still WCAG 1.4.11). Every select has the chevron. Date pickers have
  a quieter calendar icon, and file inputs a secondary-button picker.
- **Search and filters:** toolbar search boxes are capped at 22rem with a
  leading icon, and labelled filter rows (`.filter-bar`) wrap as compact
  fields. Search boxes (`.search-input`) are deliberately lighter than other
  inputs: a `--ui-search-border` hairline (`#d9dde4`) on white, a muted
  placeholder, and on focus a brand border, a soft 4px ring and a brand-coloured
  icon. That border is below the 3:1 of WCAG 1.4.11 on its own; the leading
  icon and placeholder identify the control. A split toolbar
  (`.toolbar.toolbar-split`: Jobs, Candidates, Notifications, Notes, and the
  application list controls on Applications and Campus Drive detail) puts the
  search on the left and groups the filter / sort controls at the far right,
  styled to match the search; several right-hand controls go in one
  `.toolbar-group` so they wrap together (right-aligned on tablets), and a
  `.segmented-control` inside it matches the 40px control height; below 720px the search takes the full row and the
  controls wrap beneath it. A Search submit button beside a search box uses
  `.search-button` (Reapply Permission) for the same look.
- **Checkboxes and radios:** native inputs, custom drawn. Multi-select option
  groups (`.btn-group > label > input`) render as selectable chips, and radio
  lists in a fieldset (`fieldset .stack-sm > label > input[type=radio]`) as
  option cards. A single on/off setting uses `label.toggle-row` and renders as
  a switch; it stays a checkbox for keyboards and screen readers.
- **Fieldsets:** a group label instead of a box with its legend cut into the
  border. A `fieldset.card` puts its legend inside the card as a heading.
- **Page background:** in the light theme the dashboard page is a soft
  neutral grey (`--color-bg: #eff1f4`, set in `dashboard-ui.css`) so white
  cards and tables stand off it; the dark theme is unchanged.
- **Tables:** roomier rows, a quiet header, a neutral row hover, row actions on
  one line from 1200px. The Jobs table (`.jobs-table`) is the pattern for
  list modules: compact rows, title and location clamped to two lines (full
  text in `title`), right-aligned numbers, readable status labels ("On hold"),
  and a single icon-only actions menu per row instead of a row of buttons.
  Below 1200px the cell padding tightens; up to 1024px the menu column is
  pinned to the table's right edge while other columns scroll; below 900px
  the department moves under the title.
- **Pagination:** `Pagination` (`shared/components`) with `showPageNumbers`
  shows Previous / numbered pages (1 … 4 5 6 … 12, from
  `shared/lib/pageNumbers.ts`) / Next and a "Showing 1–10 of 47 jobs"
  summary; below 560px the numbers collapse to "Page x of y". For a list
  already loaded in full, `useClientPagination` (`shared/hooks`) pages the
  searched/filtered result (default 10), so search and filters always cover
  every row; pages reset to 1 when a filter changes, and a page past the end
  after a delete shows the last page. Used by Jobs; Applications and Campus
  Drive use server-side paging without page numbers.
- **Surfaces:** cards and tables with 16px radius and a soft shadow, empty
  states as cards with a round tinted icon, and tab strips sized to their tabs.
- **Navigation:** each sidebar group (`.nav-group[data-tone]`) tints its icons
  with one restrained accent; labels stay neutral.

## Dialogs

`Modal` and `ConfirmDialog` (every dialog in the app goes through one of them)
render into `document.body` through a portal, and `.dialog-overlay` is
`position: fixed; inset: 0`. The portal is not optional: the page-transition
wrapper keeps a `transform` after its entrance, and a transformed ancestor
becomes the containing block for `position: fixed` — an inline overlay was
sized and scrolled with the page's *content*, so a dialog appeared far above or
below the visible area depending on how long the page was and where it was
scrolled. A dialog taller than the viewport scrolls itself (`.dialog-card`
is capped at the viewport height and has `overflow-y: auto`); wheel scrolling
never reaches the page behind. Positioning uses no measurement or JavaScript.

## Actions menus

`ActionsMenu` (`shared/components/ActionsMenu.tsx`, styles `.actions-menu*`
in `index.css`, dashboard look in `dashboard-ui.css`) is the three-dot button
for secondary and destructive row/page actions (Delete on Programs,
Scholarships, Applications and Candidates; every row action on Jobs). In a
table it sits in a right-aligned `.cell-actions` column whose heading is
screen-reader-only (`.th-label-hidden`). The button is a 36 × 36px target
with a centred 20px vertical ellipsis (`more-vertical`, the default
`buttonIcon`): borderless at rest, a soft grey rounded fill
(`--ui-actions-hover`) on hover or while open, and a brand-coloured focus
ring for keyboard users. Items may carry an `icon`, and
`separated` draws a divider above an item (Jobs sets Delete apart this way).
The menu opens below its button, or above when there is no room below. It follows the
WAI-ARIA menu-button pattern: `aria-haspopup="menu"`, focus moves to the first
enabled item once the menu is positioned (it is `visibility: hidden` until
measured, and a hidden element can't take focus), Arrow keys/Home/End move between items, Escape closes and
returns focus to the button, and a click outside, scrolling or resizing
closes it. Unlike a dialog it is anchored to its button, so it is portalled
and `position: fixed` from the button's measured rect — a menu inside
`.table-scroll` would otherwise be clipped. Clicks never bubble to a
clickable row around it. Destructive items (`danger`) are red and always
open a `ConfirmDialog` before anything is sent (`shared/hooks/useConfirmedDelete.tsx`).

A page-level menu passes `buttonClassName` (e.g. `"btn btn-ghost"`) and
`buttonIcon={null}` to show a labelled button instead — the Applications
page's **Download resumes** menu.

## Selecting rows (Applications)

A leading `.cell-check` column holds one checkbox per row and a header
checkbox for the page (mixed state when only some rows are ticked); clicks
in it never open the row. While anything is selected, a `.selection-bar`
(info colours, `role="status"`) above the table says how many, offers
"Select all N matching applications" once the whole page is ticked, and
holds the selection's actions and "Clear selection". The bulk resume
download's dialog shows its counts in `.export-summary` (four tiles; two
per row on phones). All three use theme tokens, so light and dark follow.

## Route-level code splitting

The landing page and sign-in ship in the main bundle; every other screen is a
lazy chunk (`app/routes.tsx`). The main bundle went from ~514 kB to ~330 kB
(~143 → ~103 kB gzip), so a candidate opening the landing page never downloads
the recruiter app.

## Accessibility

Skip link, focus-visible ring, `aria-current` navigation, a phone drawer that
is `inert` while closed, closes on Escape and route change, and moves focus to
its close button. Focus uses a solid `--color-focus` ring; the active nav item
is marked by background, weight and an accent bar (not colour alone); the home
illustration has a title and description. Org-chart reordering keeps
its keyboard alternative (Arrow Up/Down on the handle). Status is never colour
alone (badge dots, shape-coded legend swatches). The assessment shows real
progress derived from the candidate's answers and does **not** invent a timer —
the backend enforces none.

## Verifying visually

There is no visual-regression harness in CI. Changes were checked in Edge —
headless with software WebGL for the scenarios (desktop / tablet / phone, both
themes, reduced motion, WebGL forcibly removed, mocked-data states), and in a
**headed window on a real integrated GPU** for the actual look and frame rate
(the hero held ~56–57 fps there). Populated recruiter screens were viewed with
QA-only mocked API responses that are not part of the repository. Numbers from
one integrated GPU are indicative, not a device matrix.
