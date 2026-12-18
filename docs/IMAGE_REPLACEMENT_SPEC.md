# ZPHIREX — Photograph Replacement Specification (AI-generated replacements)

**Prepared:** 17 December 2026
**Based on:** `docs/IMAGE_AUDIT_REPORT.md` (statuses) and `docs/IMAGE_LICENSING.md` (register format), plus inspection of the actual files and measurement of how each image renders.
**Status:** specification only. No image, code, CSS, layout or image reference has been changed.

All measurements were taken in this repository on 17 Dec 2026:
- **Pixel sizes and file sizes** come from the files themselves.
- **Visible areas** were measured in Chromium at 360×740, 390×844, 768×1024, 1024×768, 1366×768, 1440×900, 1920×1080 and 2560×1440, from each image's rendered box, `object-fit: cover` and `object-position`.

---

## 1. Replacement candidates

| # | Image (all files) | Path | Used on | Largest size | Aspect / orientation | Audit status | Replace with same filename? |
|---|---|---|---|---|---|---|---|
| 1 | `students-together-900.webp`, `-1600.webp`, `-2400.webp` | `frontend/public/images/scholarship/` | Scholarship page "About the program" (full-bleed); **homepage** scholarship spotlight (full-bleed) | 2400×1600 | 3:2 landscape | **HIGH RISK** | Yes |
| 2 | `students-collaborating-900.webp`, `-1600.webp`, `-2400.webp` | `frontend/public/images/scholarship/` | Scholarship page **hero** (right-hand photograph) | 2400×1838 | ≈1.306:1 (1000:766) landscape | **UNKNOWN** | Yes |
| 3 | `student-notes-700.webp`, `-1200.webp` | `frontend/public/images/scholarship/` | Scholarship page "How it works" photograph | 1200×1800 | 2:3 portrait | **NEEDS REVIEW** (recognisable person) | Yes |
| 4 | `grant-prototype-640.webp`, `-1200.webp` | `frontend/public/images/scholarship/` | Scholarship listing, grant panel header (1st, 3rd, 5th… scholarship) | 1200×800 | 3:2 landscape | **NEEDS REVIEW** (3 recognisable people) | Yes |
| 5 | `grant-electronics-640.webp`, `-1200.webp` | `frontend/public/images/scholarship/` | Scholarship listing, grant panel header (2nd, 4th… scholarship) | 1200×800 | 3:2 landscape | **NEEDS REVIEW** (2 recognisable people) | Yes |

**Not candidates for AI replacement** (kept separate, see §4): the light-theme logo and the browser-tab icon set (brand assets that must come from the brand owner), the in-house code-drawn graphics, and the three verified photographs (`fig1-gear-train`, `drawing-review`, `drafting`).

### 1.1 Measured visible area: the safe zone each replacement must respect

The figures are the part of the source image that is actually visible, as percentages of its width (x) and height (y). The **safe zone** is the area visible at every measured size, so the subject must sit inside it.

| Image | Narrowest visible window per viewport | **Safe zone (always visible)** |
|---|---|---|
| students-collaborating | 1024×768: x 12–74%, y 0–100% (box 0.80:1) · 768×1024: x 0–100%, y 8–82% (16:9) · 360: y 1–99% (4:3) · 1440: x 4–91% | **x 12–74%, y 8–82%** |
| students-together (Scholarship) | 360: x 8–92% · 1366/1440: y 21–87% (2.27:1) · 2560: y 32–81% (3.08:1) | combined with homepage → |
| students-together (homepage) | 1920: y 26–81% (2.73:1) · 2560: y 34–75% (3.64:1) | **x 8–92%, y 34–75%** |
| student-notes | 360–768: y 18–68% (4:3 landscape crop of a portrait!) · 1024×768: x 22–78% (0.37:1) | **x 22–78%, y 18–68%** |
| grant-prototype | 768: y 17–67% (3:1) · others: y 8–84% (2:1), `object-position: 50% 34%` | **x 0–100%, y 17–67%** |
| grant-electronics | 768: y 19–69% (3:1) · others: y 9–85% (2:1), `object-position: 50% 38%` | **x 0–100%, y 19–69%** |

---

## 2. Requirements common to every replacement

**Look and feel (ZPHIREX identity)**
- Realistic professional photography: natural light, true-to-life colour, real skin and fabric texture, a subtle grain, believable imperfection. Avoid glossy "AI stock" traits: waxy skin, perfect symmetry, over-saturated colour, glowing rim light, extra or fused fingers, impossible reflections.
- Palette drawn from the site: neutral off-white page `#f7f7f5`, white `#ffffff` cards and panels, charcoal `#20282d` headings, slate `#526068` secondary text, hairlines `#e7e8e6`, Zodiac blue `#0074a8` / `#0092d4`, and muted gold `#b28a4a` used only for small decorative details. Photographs sit on these neutral surfaces, so natural warmth in a scene (daylight, wood, plaster) is welcome, but the image as a whole should not carry a yellow or beige cast. Colour accents should be in the clothing or objects, never a colour cast.
- Context: Indian university and engineering settings. Zodiac Patent is a U.S. patent services firm in India, and the scholarships are for Indian students.
- The dark theme applies `brightness(0.88) saturate(0.95)` to these photos (`--sx-img-tone`), so avoid underexposed images.

**Content rules**
- **Text-free:** no letters, numbers, signage, writing on paper or screens, or readable markings on circuit boards or tools.
- **No logos or brands:** unbranded laptops, phones, tools, bottles and clothing.
- **Fictional people only:** no real person or look-alike. Nobody looks at the camera, so nothing reads as a testimonial.
- **Nobody under 18:** every person is clearly an adult university student (about 19–24).
- Nothing political, religious or medical, and nothing that could look like a real Zodiac Patent event or a named institution.

**Composition and cropping**
- Keep every face and every essential object inside the image's **safe zone** (§1.1). The area outside it may be cropped on some screens.
- Leave calm negative space where the layout overlays or curves the image (noted per image).
- The grant photographs move a few pixels with scroll (parallax) and zoom slightly on hover, so keep about 5% of margin around the subject.

**Producing the files (when the replacement is approved)**
- Generate one master at the highest resolution available. If it is smaller than the largest file (2400 px for #1 and #2), upscale with a quality upscaler and check that it is still sharp. A soft master will show on large screens.
- From that one master, crop to the exact aspect ratio, then export **every** listed file at **exactly** the listed pixel size, as **WebP, RGB, no metadata**. Aim for roughly the current file sizes (listed per image); WebP quality around 75–82 is typical.
- Replace the files at the same paths with the same names. Because the code references them by name, nothing in the code needs to change.

**Records, rights and follow-up (before going live)**
- Add an entry per image to `docs/IMAGE_LICENSING.md`:
  - source: ChatGPT image generation;
  - the exact prompt;
  - date;
  - which company account generated it;
  - any edits (crop, upscale, WebP);
  - the reviewer.
  Save the original output in the company drive.
- **For Vikram / management:**
  - confirm OpenAI's current terms on ownership and commercial use of generated images, for the account type used;
  - note that AI-generated images may receive limited or no copyright protection in some jurisdictions;
  - decide whether showing *synthetic* students on a scholarship page needs any disclosure, so that nobody takes them for real scholarship recipients.
- After the swap, update in the same change everything that currently says these photos come from Pexels: `docs/scholarships.md` §9, the comments in `ScholarshipPage.tsx`, `ScholarshipFeature.tsx` and `homeContent.ts`, and the audit statuses.
- **Caching:** `/images/` files are served without a Cache-Control header, so browsers revalidate them heuristically. After the swap, some visitors may see the old photo until their cache revalidates. New filenames would avoid this, but they require a code change. This is noted, not proposed.

---

## 3. Detailed specifications

### 3.1 `students-together` — HIGH RISK

| | |
|---|---|
| **Files** | `students-together-900.webp` (900×600, 84.7 KB) · `students-together-1600.webp` (1600×1067, 197.9 KB) · `students-together-2400.webp` (2400×1600, 355.2 KB) |
| **Path** | `frontend/public/images/scholarship/` |
| **Format** | WebP, RGB |
| **Aspect / orientation** | 3:2 landscape |
| **Used on** | (a) Scholarship page "About the program": full-bleed band, `object-position: 50% 62%`, height clamp(18rem, 62vw, 46rem) on narrow screens and clamp(30rem, 44vw, 52rem) on wide ones. (b) **Homepage** scholarship spotlight: full-bleed band, `object-position: 50% 58%`, height clamp(18rem, 56vw, 44rem). |
| **Alt text in use** | Scholarship page: "A group of college students sitting together on a campus bench". Homepage: "Students working together". |
| **Overlays** | On wide screens (≥ 1024px) an off-white (`#f7f7f5`) text plate rises into the photograph's **lower-left**, about 6–10rem tall and up to ~76–84rem wide. |
| **Safe zone** | **x 8–92%, y 34–75%.** The top third and bottom quarter are cropped away on wide screens. |
| **Replace with same filename** | Yes. One replacement covers both pages. |

**Existing image:** an outdoor, candid group portrait on an Indian college campus. About 13 young people, most in their late teens or early twenties and some looking younger, sit in one long row on a low grey concrete bench. They wear casual Indian clothing: floral and pastel kurtas, a yellow floral dress, pink, sky-blue and white tops, jeans, sandals. Behind them is a large, dark tree trunk with spreading branches and an older red-brick building with tall steel-framed industrial windows. The ground is reddish laterite earth. The light is soft daylight in open shade, with no hard shadows. The camera is at eye level and square-on, framing the row horizontally across the middle of the image. Expressions are relaxed: smiling and chatting, some looking at each other, one or two towards the camera. A soft-drink bottle stands on the bench. The colours are warm earth tones with pastel clothing accents.

**Purpose in the design:** a wide, warm "community" image. It shows the people the scholarship programme is for, as a full-width band that the text plate overlaps. On the homepage it introduces the scholarship spotlight. It has to work as a very wide, short strip (up to 3.6:1) while still reading as a group of students.

**Replacement direction:** fewer people (7–9), clearly adults, interacting with each other rather than posing. Heads in one horizontal band through the middle of the frame. Nothing important in the lower-left, where the plate sits.

**ChatGPT ImageGen prompt (copy as-is):**

```
Create a photorealistic, candid documentary-style photograph in landscape 3:2 format.

Scene: seven to nine Indian university students, all clearly adults aged about 19–24, sitting together in a relaxed row along a long, low stone bench in a quiet university courtyard in late afternoon. They are talking and laughing among themselves in small natural groups of two or three: one shows something in a notebook to the person beside her, two lean towards each other mid-conversation, one rests her chin on her hand listening. Nobody looks at the camera. Varied, simple everyday clothing in soft colours: off-white and sand kurtas, a muted navy-blue shirt, a soft Zodiac-blue top, a muted ochre dupatta, plain cotton shirts, jeans. Bags, a few closed notebooks and a water flask (unbranded) rest on the bench.

Setting: behind them, a softly out-of-focus older campus building in warm sand-coloured plaster with tall windows and the trunk and low branches of a large shade tree; the ground is a warm, sandy paved courtyard. Calm, dignified, academic atmosphere.

Lighting and colour: warm, soft late-afternoon daylight in open shade, gentle and even on faces, no harsh shadows, no lens flare. Palette of warm ivory, sand, soft charcoal and natural greens, with small accents of muted Zodiac blue and muted ochre in clothing only. Natural, true-to-life colour, not saturated.

Camera: eye level, straight-on, 50mm lens at f/4, the whole row in sharp focus, background gently blurred. Authentic editorial photography with natural skin texture, real fabric folds and a subtle fine grain — not posed stock photography, no artificial AI look.

Composition (very important, the image will be cropped into a very wide, short strip): place the row of people in one horizontal band across the middle of the frame, with every head between 35% and 55% of the image height and the group spanning from about 10% to 90% of the width. Keep the top third (tree canopy and building) and the bottom quarter (ground) free of faces and important details. Keep the lower-left quarter of the frame especially calm and uncluttered, because a text panel will overlap it.

Strictly: no text, letters, numbers or signage anywhere; no logos or brand marks on clothing, bags, bottles or buildings; fictional people only, not resembling any real person; no children; no watermark.
```

---

### 3.2 `students-collaborating` — UNKNOWN

| | |
|---|---|
| **Files** | `students-collaborating-900.webp` (900×689, 32.4 KB) · `students-collaborating-1600.webp` (1600×1226, 63.3 KB) · `students-collaborating-2400.webp` (2400×1838, 108.6 KB) |
| **Path** | `frontend/public/images/scholarship/` |
| **Format** | WebP, RGB |
| **Aspect / orientation** | ≈1.306:1 (1000:766) landscape, close to 4:3 |
| **Used on** | Scholarship page **hero**: the right-hand photograph beside the headline. `object-position: 32% 30%`. Phones: full width, 4:3. 640–1023px: full width, 16:9. ≥1024px: fills the right column at full hero height, between 0.80:1 and 1.57:1 depending on the screen, out to the viewport edge, with a **large curved top-left corner** (radius up to 10rem). |
| **Alt text in use** | "Three university students studying together at a table with a laptop and their notes" |
| **Safe zone** | **x 12–74%, y 8–82%.** The right quarter is cropped away at 1024px. Keep the **top-left corner** calm, because of the curve. |
| **Replace with same filename** | Yes. Final master crop is 1.306:1 (e.g. generate 3:2 and trim the right side). |

**Existing image:** an indoor scene of three young Indian adults at a white table in a bright study room. On the left, a young man with short hair and glasses, in a navy shirt with a small white dot pattern, leans on folded forearms, looking at the paper. In the centre, a young woman with long dark hair, in a white T-shirt with yellow bangles, holds a sheet of white paper towards him and smiles slightly. On the right, a young woman with long dark hair tied back, in a white T-shirt, looks down at an open silver laptop. On the table: a phone lying flat, a pale wooden box or book. Behind them is a large window with bright diffused daylight, a white wall and light-wood chairs. The light is soft, high-key and natural. The camera is at eye level, slightly to the left, and the group fills the left two-thirds. The colours are white, navy and skin tones, with warm wood accents. No one faces the camera.

**Purpose in the design:** the page's lead image. It sets an optimistic, studious, collaborative tone beside the headline "Fund your studies. Grow your career with Zodiac Patent." It must hold up both as a tall crop (desktop column, about 0.8:1) and as a wide crop (tablet, 16:9).

**ChatGPT ImageGen prompt (copy as-is):**

```
Create a photorealistic, natural editorial photograph in landscape 3:2 format.

Scene: three Indian university engineering students — one young man and two young women, all clearly adults around 20–22 — sit side by side at a long white table in a bright, modern university study room, working together on an application and their coursework. The young man on the left, in a plain muted navy shirt, rests his forearms on the table and leans in to read. The young woman in the centre, in a plain off-white top, holds up a printed sheet with handwritten notes and explains a point with a slight, genuine smile. The young woman on the right, in a soft sand-coloured top, looks at an open, unbranded silver laptop. All three are absorbed in the work, seen in three-quarter profile; nobody looks at the camera. On the table: loose sheets of paper, a closed hardback notebook with a muted ochre cover, a pencil, a phone lying face down.

Setting: a large window behind them with soft, diffused daylight, a warm ivory wall, light natural-wood chairs, all gently out of focus. Clean, uncluttered, calm.

Lighting and colour: soft natural window light from behind and to the right, warm and airy but not overexposed, gentle shadows, faces clearly lit. Palette of warm ivory, white, sand and soft charcoal, with one muted navy/Zodiac-blue garment and one small muted ochre accent. True-to-life colour.

Camera: eye level, slightly above the table edge, 35mm lens at f/2.8, the three students sharp, background softly blurred. Authentic documentary photography, natural skin texture and real fabric folds, subtle fine grain — not glossy stock photography, no AI look.

Composition (important, the image is cropped differently on different screens): keep all three people and their faces within the centre-left of the frame — between 12% and 70% of the width and between 10% and 75% of the height — with heads in the upper-middle third. Keep the top-left corner simple and calm (window light or wall, no faces), and keep the right-hand quarter of the frame free of anything essential.

Strictly: no text, letters or numbers anywhere, including on papers and the laptop screen (show the screen at an angle or softly out of focus); no logos or brand marks on the laptop, phone or clothing; fictional people only, not resembling any real person; no watermark.
```

---

### 3.3 `student-notes` — NEEDS REVIEW

| | |
|---|---|
| **Files** | `student-notes-700.webp` (700×1050, 28.1 KB) · `student-notes-1200.webp` (1200×1800, 56.3 KB) |
| **Path** | `frontend/public/images/scholarship/` |
| **Format** | WebP, RGB |
| **Aspect / orientation** | 2:3 portrait |
| **Used on** | Scholarship page "How it works", beside the three application steps. Below 1024px it is shown as a **4:3 landscape** crop of this portrait (`object-position: 50% 36%`), so only y 18–68% is visible. At ≥ 1024px it is a tall column (0.37:1 to 0.67:1), cropped at the sides. |
| **Alt text in use** | "A student smiling at her desk with a laptop and an open notebook" |
| **Safe zone** | **x 22–78%, y 18–68%.** This is a small central window, so the face, hand, notebook and laptop must all sit inside it. |
| **Replace with same filename** | Yes |

**Existing image:** a portrait-format indoor shot of one young woman with dark hair tied back, wearing a white knit jumper with navy horizontal stripes. She sits at a white desk with her chin resting on her hand, smiling and looking to the left, away from the camera. A closed grey laptop and an open notebook lie on the desk in the lower part of the frame. A blurred green houseplant occupies the lower-left foreground. The background is a plain, warm beige wall, with lots of empty space above her head. The light is soft and diffused, the camera at eye level, with shallow depth of field. The colours are warm beige, white, navy and green.

**Purpose in the design:** the personal, individual side of applying. It pairs with the step list ("Verify your email → Apply with your resume → Track your application") and suggests a student calmly preparing an application. It also has to work as a short 4:3 landscape crop on phones.

**ChatGPT ImageGen prompt (copy as-is):**

```
Create a photorealistic, natural editorial photograph in portrait 2:3 format.

Scene: one Indian university student, a young woman clearly in her early twenties, sits at a simple light desk preparing a scholarship application. She wears a soft sand-coloured cardigan over a plain white top; her dark hair is tied back. She rests her chin lightly on one hand and looks thoughtfully towards a window off to the left of the frame with a calm, quiet smile; she does not look at the camera. In front of her on the desk: an open notebook with a pencil lying across it, and an open, unbranded silver laptop seen from the side, its screen not visible.

Setting: a quiet room with a plain warm-ivory wall, a small green plant softly blurred at the edge of the desk. Minimal and uncluttered.

Lighting and colour: soft natural window light from the left, warm and gentle, even on her face, no harsh shadows. Palette of warm ivory, sand, white and soft charcoal, with one small muted Zodiac-blue accent (a pencil case or notebook cover) and natural green from the plant. True-to-life colour.

Camera: eye level, 50mm lens at f/2.2, her face and hands sharp, background softly blurred. Authentic documentary photography, natural skin texture and real fabric texture, subtle fine grain — not glossy stock photography, no AI look.

Composition (very important, the image is cropped to a small central area on phones): place her face, her hand and the notebook all within the central area of the frame — between 25% and 75% of the width and between 20% and 65% of the height. Her face should sit at about one third of the way down the frame, slightly left of centre; the open notebook should be visible just below her hands, still above two thirds of the way down. Keep the top fifth of the frame as calm, plain wall and the bottom third as quiet desk surface.

Strictly: no text, letters or numbers anywhere (the notebook pages show only faint, unreadable pencil marks); no logos or brand marks on the laptop or clothing; fictional person only, not resembling any real person; no watermark.
```

---

### 3.4 `grant-prototype` — NEEDS REVIEW

| | |
|---|---|
| **Files** | `grant-prototype-640.webp` (640×427, 23.9 KB) · `grant-prototype-1200.webp` (1200×800, 52.9 KB) |
| **Path** | `frontend/public/images/scholarship/` |
| **Format** | WebP, RGB |
| **Aspect / orientation** | 3:2 landscape |
| **Used on** | Scholarship listing: the photograph at the top of each grant panel (the box stating the award amount) on the **1st, 3rd, 5th…** scholarships, the blue-toned panels. Shown as a **2:1** band (≥ 900px and < 480px) or a **3:1** band (480–899px), `object-position: 50% 34%`. Slight scroll parallax and hover zoom. Closed scholarships show it partly greyed. |
| **Alt text in use** | Empty (decorative) |
| **Safe zone** | **x 0–100%, y 17–67%.** The whole width is always visible, but only the middle band vertically. Allow about 5% margin for parallax and zoom. |
| **Replace with same filename** | Yes |

**Existing image:** an engineering workshop. Three young adults wear clear safety glasses. One in the left foreground is out of focus, seen from behind. A young woman in the centre, hair tied back, holds up a small metal rod or tool and looks at it. A young man on the right, in a black T-shirt and navy apron with a tattooed forearm, works on the assembly. On a brushed stainless-steel bench sits a robotic chassis of aluminium plates with blue and orange 3D-printed parts and coloured wiring. The background is a teal-grey wall with shelving and test equipment. The light is soft overhead workshop light, the camera at eye level, the colours cool teal and steel with warm orange accents.

**Purpose in the design:** a small, decorative header for the grant panel. It signals invention, engineering and hands-on building, in keeping with a patent firm. It reads mostly as a thin horizontal strip, so the subject must be horizontal and centred vertically. Faces are not needed. This replacement deliberately uses **hands and the prototype only**, which removes the recognisable-people question.

**ChatGPT ImageGen prompt (copy as-is):**

```
Create a photorealistic close-up photograph in landscape 3:2 format.

Scene: on a clean, brushed-steel engineering workbench, two pairs of hands belonging to young adult engineering students assemble a small robotic arm prototype. The prototype has a brushed aluminium frame, precise 3D-printed joints and brackets in muted Zodiac blue (#0074a8) and soft ochre (#c7882c), small servo motors and neatly bundled wiring. One person tightens a small screw with a precision screwdriver; the other steadies the arm with their fingertips. Only hands, wrists and forearms are visible — shirt sleeves (one plain navy, one plain off-white) rolled up — no faces or heads in the frame.

Setting: a bright, tidy university engineering lab, softly out of focus behind the bench: pale grey-blue walls, a pegboard with tools, a shelf with small components. Calm and orderly.

Lighting and colour: soft, even daylight-balanced studio/lab light from above and the left, gentle highlights on the metal, no harsh glare. Palette of cool steel and soft grey-blue with Zodiac-blue and muted-ochre accents from the printed parts, against neutral ivory-white surfaces. True-to-life colour.

Camera: slightly above bench height, angled gently down, 50mm macro-style framing at f/3.5, the prototype and hands sharp, background blurred. Authentic, technical editorial photography with real material texture — not glossy stock imagery, no AI look; hands must be anatomically correct with five fingers each.

Composition (important, the image is shown as a thin horizontal strip): arrange the prototype and the hands in one horizontal band through the middle of the frame — everything important between 20% and 65% of the image height, spread across the width with a little margin at the edges. Keep the top fifth and the bottom third simple (background wall, bench surface).

Strictly: no text, letters, numbers, labels or readable markings on any part, tool or surface; no logos or brand marks; no faces; no watermark.
```

---

### 3.5 `grant-electronics` — NEEDS REVIEW

| | |
|---|---|
| **Files** | `grant-electronics-640.webp` (640×427, 19.9 KB) · `grant-electronics-1200.webp` (1200×800, 45.3 KB) |
| **Path** | `frontend/public/images/scholarship/` |
| **Format** | WebP, RGB |
| **Aspect / orientation** | 3:2 landscape |
| **Used on** | Scholarship listing: the photograph at the top of the grant panel on the **2nd, 4th…** scholarships, the neutral-grey-toned panels. Shown as a 2:1 or 3:1 band, `object-position: 50% 38%`, with parallax and hover zoom. |
| **Alt text in use** | Empty (decorative) |
| **Safe zone** | **x 0–100%, y 19–69%**, with about 5% margin for parallax and zoom |
| **Replace with same filename** | Yes |

**Existing image:** an electronics workshop. Two young adults wear clear safety glasses, black T-shirts and navy aprons. A young woman on the left, hair tied back, leans in, holding a thin probe or screwdriver to a circuit board. A young man on the right sits and looks down at the board, with a tattooed forearm visible. A large red-orange printed circuit board lies on a stainless-steel bench. In the foreground are yellow-and-black ear defenders; at the right is an orange bench vice. The background is a teal-grey wall. The light is soft workshop light, the camera at eye level. The colours are teal, steel, red-orange and yellow.

**Purpose in the design:** the companion to `grant-prototype` for alternating panels. It signals electronics and research engineering. It sits on the **sand-toned** panel, so warmer tones suit it. As with #4, this replacement uses **hands and the board only**.

**ChatGPT ImageGen prompt (copy as-is):**

```
Create a photorealistic close-up photograph in landscape 3:2 format.

Scene: on a warm-toned wooden and steel electronics workbench, the hands of a young adult engineering student carefully test a circuit board with the fine probe of a handheld multimeter, while their other hand steadies the board. The board is a deep green printed circuit board with small components, chips and neat solder joints, lying flat on an anti-static mat. A second person's hand, partly in frame, points to a component with a pencil. Only hands, wrists and forearms are visible — one sleeve plain navy, one plain sand-coloured — no faces or heads in the frame. A soldering station, a small coil of wire and a pair of tweezers lie neatly to one side.

Setting: a calm, well-lit university electronics lab, softly out of focus behind the bench: warm ivory walls, a shelf with component drawers. Tidy and professional.

Lighting and colour: soft, warm daylight from a window on the right with gentle shadows, a slight warm glow on the wood. Palette of warm ivory, sand and natural wood, deep green from the board, with small accents of muted Zodiac blue (the multimeter body) and muted ochre (the wooden bench tone). True-to-life colour, not saturated.

Camera: slightly above bench height, angled gently down, 50mm macro-style framing at f/3.5, the board, probe and fingertips sharp, background blurred. Authentic technical editorial photography with real material texture — not glossy stock imagery, no AI look; hands must be anatomically correct with five fingers each.

Composition (important, the image is shown as a thin horizontal strip): keep the board, the probe and the hands in one horizontal band through the middle of the frame — everything important between 22% and 68% of the image height, spread across the width with a little margin at the edges. Keep the top fifth and the bottom quarter simple (wall, bench surface).

Strictly: no text, letters, numbers, labels or readable markings on the circuit board, multimeter display or any tool; no logos or brand marks; no faces; no watermark.
```

---

## 4. Images that are not candidates for AI replacement

| Item | Path | Audit status | Why it is excluded | What to do instead |
|---|---|---|---|---|
| `zodiac-patent-logo-on-light.png` (413×76) | `frontend/public/brand/` | NEEDS REVIEW | A company logo (a recoloured variant). Logos must come from the brand owner, never from image generation. | Ask management or the brand owner for approval, or an official light-background logo. |
| `zodiac-patent-icon-32.png`, `-180.png`, `-192.png`, `favicon.ico` | `frontend/public/brand/`, `frontend/public/` | NEEDS REVIEW | Company icon set (browser tab). Brand asset. | Confirm the source with the web agency or brand owner. |
| Icons, opportunity glyphs, Zodi mascot, FIG. 1 annotations, CSS marks | `frontend/src/…` (drawn in code) | VERIFIED (in-house) | Code-drawn graphics, not photographs. | None. |
| `fig1-gear-train`, `drawing-review`, `drafting` | `frontend/public/images/home/` | VERIFIED | Licensed photographs that do not need replacement. | None. |

---

## 5. Approval checklist for each generated image

- [ ] It looks like real photography at 100% zoom: hands, faces, fabric and materials hold up, and there's no AI artefacting.
- [ ] There's no text, logo, brand mark, readable marking or watermark anywhere.
- [ ] People are fictional, clearly adult, and not looking at the camera; for #4 and #5, no faces at all.
- [ ] The subject sits inside the safe zone in §1.1, checked by previewing the crops at 360, 768, 1024, 1440 and 2560 px wide, in light and dark themes.
- [ ] Every file is exported at the exact listed pixel size, as WebP, from one master.
- [ ] The alt text still describes the image (update it in code if not; a separate change).
- [ ] `docs/IMAGE_LICENSING.md` entry, saved original and prompt are recorded; Vikram / management have signed off on the AI-image questions in §2.
