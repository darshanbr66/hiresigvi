# ZPHIREX — Image Copyright & Licensing Audit

**Audit date:** 17 December 2026
**Scope:** the `ai-recruitment-platform-v2` repository (ZPHIREX: public homepage, careers, job and application pages, scholarship pages, recruiter interface, Zodi chatbot), including every image file, every image reference in code, styles and configuration, and the backend.
**Not in scope:** other family websites whose code is not in this repository, including zodiacpatent.com itself (its footer credits "Patent Service Website by Thomas Digital"). Those need a separate audit.
**Method:** repository search, git history, existing documentation, embedded file metadata, visual inspection of every image, and the live web pages of each recorded source and each provider's licence. No image was modified, replaced, deleted, downloaded or deployed.

> This is a technical audit, not legal advice. Where a rights question cannot be settled from the evidence, it is marked for discussion with Vikram / management.

---

## 1. Summary for management

| Question | Answer |
|---|---|
| 1. How many images are used? | **11 raster images are in use** on the website (8 photographs, 3 brand items), served as 25 files at different sizes. A further **4 image files are deployed but not used** by any page. Separately, the interface uses **in-house vector graphics** drawn in code (icons, the Zodi mascot, the FIG. 1 annotations). There are **no external or hot-linked images** and **no user-uploaded images**. |
| 2. Verified for commercial website use | **4** raster images: 3 photographs (gear prototype, drawing review, drafting) and the official Zodiac Patent logo. The 6 groups of in-house vector graphics are also verified, on the assumption stated in §5. |
| 3. Need review | **5**: 3 photographs showing recognisable people, the recoloured light-theme logo and the favicon set. |
| 4. High risk | **1**: `students-together` (Scholarship page and homepage spotlight). See §3.2. |
| 5. Unknown source | **5**: `students-collaborating` (its recorded Pexels page no longer exists), plus 4 unused files: the Vite logo, a sprite of third-party social-media logos, and two unattributed app-icon PNGs. |
| 6. Are the Pexels images permitted? | **Mostly yes, with two exceptions.** For 6 of the 8 recorded Pexels photos, the source page is live, is labelled "Free" under the Pexels License, and matches our file. That licence allows commercial website use, cropping, resizing and format conversion, and requires no attribution. The exceptions are **32074907**, which returns 404, so it can no longer be verified, and **39006532**, whose photographer publicly asks for credit, which we do not give. Pexels gives **no warranty** that model or property releases exist (see §3.3). |
| 7. Retain | The 3 verified photographs, the official logo, the in-house vector graphics, and (after confirmation) the favicon set and light-theme logo. |
| 8. Review or replace | **Replace or resolve first:** `students-together` (high risk) and `students-collaborating` (unknown). **Review:** `student-notes`, `grant-prototype`, `grant-electronics` (recognisable people). **Remove (unused):** `favicon.svg`, `icons.svg`, `favicon.png`, `favicon1.png`. |
| 9. Missing records | No download dates; no saved copy of the licence as it stood at download; who downloaded each image; photographer names for 3 photos; any record for `students-collaborating`; brand approval for the recoloured logo; confirmation of the favicon source; an origin for the two app-icon PNGs. See §6. |
| 10. Process for the future | A single `IMAGE_LICENSING.md` register, with one entry per image *before* it is committed: source URL, creator, licence and version, acquisition date and person, a saved licence snapshot, a people/trademark check, and approval. See §7 and the separate template. |

**The website cannot currently be described as fully compliant.** Most images have a legitimate, documented source, but one image has a direct conflict with its creator's stated terms, one cannot be traced, and the free licences used provide no model-release assurance for the photos of people.

---

## 2. Facts, assumptions and open legal questions

**Facts (verified in this audit)**
- Every image on the site is served from the repository's `frontend/public/` folder. No image is loaded from an external URL, CDN or user upload. The backend stores no images; resumes are PDFs.
- All 29 image files were committed by one git user between 11 Sep and 17 Dec 2026. No commit message records a source or licence.
- 8 photographs have Pexels photo IDs recorded in `docs/design-system.md` and `docs/scholarships.md`, with "Pexels licence, no attribution required".
- 7 of those 8 Pexels pages load today, labelled "Free" with a link to pexels.com/license. Their subjects, aspect ratios and creators are listed in §4.
- Pexels page **32074907 returns HTTP 404**.
- The photographer of **39006532** (Arto Suraj) states on their Pexels profile: *"Don't use my photos for sales or prints. Must add credit for my content…"*.
- The Pexels License (pexels.com/license, Terms of Service last updated 20 Oct 2026) states:
  - "Attribution is not required."
  - "You can modify the photos and videos from Pexels."
  - "Don't imply endorsement of your product by people or brands on the imagery."
  - "We do not warrant that any consents or licenses have been obtained in relation to any Content."
  - "Responsibility for determining whether permissions are needed always rests solely and exclusively with you."
- zodiacpatent.com uses `wp-content/uploads/2021/09/Group-322.png` as its header logo (the documented source of our logo), and its "Career" menu links to zphirex.com.
- `favicon.svg` is the Vite build-tool logo. `icons.svg` contains Bluesky, Discord, GitHub and X logos. Both date from the repository's first commit, and neither is referenced by any page, but both are publicly reachable because every file in `public/` is deployed.

**Assumptions (not proven)**
- That our files are derived from the recorded Pexels originals. This audit was not permitted to download originals, so the match rests on subject, composition, description and aspect ratio, not a pixel comparison.
- That the photos were downloaded under the Pexels License as it stood in Nov–Dec 2026 (the commit dates). No download date or licence snapshot exists.
- That the entity operating ZPHIREX is Zodiac Patent, or is authorised by it, to use its logo. This is supported by zodiacpatent.com linking to zphirex.com.
- That in-house code (icons, mascot, SVGs) was written by employees or contractors whose work belongs to the company, and was not traced from a third-party icon set. The code says "hand-drawn", and no library is installed.

**Legal uncertainties (for Vikram / management)**
1. Whether the photographer's credit demand on 39006532 affects our rights, given that the Pexels License says attribution is not required.
2. Whether showing recognisable people (some possibly minors) on scholarship pages could be read as implying that they are our scholars or endorse us. Pexels prohibits implying endorsement and gives no release warranty.
3. Whether the recoloured logo variant needs brand-owner approval.
4. Whether `students-collaborating` was properly licensed when it was obtained, now that its page has been removed.

---

## 3. Key findings in detail

### 3.1 `students-collaborating` — UNKNOWN
Used as the main hero photograph of the Scholarship page. It shows three recognisable students. The recorded source, pexels.com/photo/32074907, returns **404 Not Found**: the photo has been removed from Pexels, or the recorded ID is wrong. No photographer or download date was ever recorded. Whether it was licensed when obtained cannot now be established.
**Action:** find any download record (browser history, Pexels account, email). If none is found, replace it.

### 3.2 `students-together` — HIGH RISK
Used in the Scholarship page's "About the program" section and the homepage's scholarship spotlight. Pexels 39006532, "Group of Indian Students on Campus Bench in Santiniketan", by Arto Suraj, published 13 Aug 2026.
- The photographer's profile demands credit. The site gives none.
- About 13 recognisable people; some appear young, possibly minors (not confirmed).
- Shown on a scholarship page, the group could be read as our scholarship recipients (implied endorsement or affiliation, which Pexels prohibits).
**Action:** replace it (preferred), or have Vikram decide whether credit plus continued use is acceptable.

### 3.3 Photographs with recognisable people — NEEDS REVIEW
`student-notes` (1 person), `grant-prototype` (3), `grant-electronics` (2). Their Pexels sources and licence are confirmed. The open question is **personality and publicity rights**: Pexels does not warrant that releases exist and places that responsibility on the user. Use as general illustration is common, but the scholarship context makes the implied-recipient question relevant.
**Action:** Vikram to confirm whether this is acceptable. Otherwise replace them with photos without identifiable faces, or with licensed images that carry model releases, or with our own photography (with signed releases).

### 3.4 Unused files still deployed — UNKNOWN, remove
`favicon.svg` (Vite logo), `icons.svg` (Bluesky, Discord, GitHub and X logos), `favicon.png` and `favicon1.png` (a magnifier-and-person app icon of unknown origin, committed as "added favicon icon" and "Need to test"). None is referenced by any page, but all are publicly served on the domain.
**Action:** remove them in a normal code change (not done in this audit).

### 3.5 The three Pexels photos named by management
| ID | Page | Creator | Licence label | Matches our file? |
|---|---|---|---|---|
| 9242925 | "Close-up Photo of Gear Miniature" | Mikhail Nilov | Free (Pexels License) | **Consistent.** Page: "3D printed gear mechanism… on a reflective metal surface", 4000×2667 (3:2). Ours: that subject as a 2000×2000 square crop, i.e. the full height of a 3000×2000 resize, as the docs describe. |
| 5922202 | "Person Pointing on a Project Plan in Blueprint" | RDNE Stock project | Free (Pexels License) | **Consistent.** Engineers pointing at technical drawings; 6697×4465 (3:2). Ours: 1600×1067 (3:2). |
| 1109541 | "Person Holding Black Pen" | Lex Photography | Free (Pexels License) | **Consistent.** A hand drawing a technical design with a fine pen; 5472×3648 (3:2). Ours: 1600×1067 (3:2). |

"Consistent" is not proof. Converting to WebP and cropping are both permitted by the Pexels License, but they do not by themselves prove that the original use was authorised. These three are rated VERIFIED because the source page, creator and licence are all confirmed live, and the content matches.

---

## 4. Complete image inventory

Status key: **VERIFIED** · **NEEDS REVIEW** · **HIGH RISK** · **UNKNOWN**

### 4.1 Photographs (in use)

| Image filename | File path | Used on | Type | Original source | Licence | Commercial use | Attribution | Modifications (crop, resize, WebP) | Evidence | Risk status |
|---|---|---|---|---|---|---|---|---|---|---|
| fig1-gear-train-{800,1400,2000}.webp | frontend/public/images/home/ | Homepage hero ("FIG. 1", with drawn annotations) | Photograph (stock) | Pexels 9242925, Mikhail Nilov | Pexels License (ToS rev. 20 Oct 2026) | Allowed | Not required | Permitted ("You can modify…") | pexels.com/photo/close-up-photo-of-gear-miniature-9242925/ (live, "Free"); docs/design-system.md | **VERIFIED** |
| drawing-review-{900,1600}.webp | frontend/public/images/home/ | Homepage, "Ways to join" (Open Roles panel) | Photograph (stock) | Pexels 5922202, RDNE Stock project | Pexels License | Allowed | Not required | Permitted | pexels.com/photo/person-pointing-on-a-project-plan-in-blueprint-5922202/ (live); docs/design-system.md (creator not recorded) | **VERIFIED** |
| drafting-{900,1600}.webp | frontend/public/images/home/ | Homepage, About section ("FIG. 2") | Photograph (stock) | Pexels 1109541, Lex Photography | Pexels License | Allowed | Not required | Permitted | pexels.com/photo/person-holding-black-pen-1109541/ (live); docs/design-system.md (creator not recorded). Note: pen branding legible, incidental. | **VERIFIED** |
| students-collaborating-{900,1600,2400}.webp | frontend/public/images/scholarship/ | Scholarship page hero | Photograph (stock, claimed) | Recorded as Pexels 32074907; creator not recorded | Unknown (page gone) | Unknown | Unknown | Unknown | pexels.com/photo/32074907/ → **HTTP 404**; docs/scholarships.md | **UNKNOWN** |
| students-together-{900,1600,2400}.webp | frontend/public/images/scholarship/ | Scholarship page "About the program"; homepage scholarship spotlight | Photograph (stock) | Pexels 39006532, Arto Suraj | Pexels License, **but** the photographer's profile demands credit | Allowed by Pexels; photographer's terms conflict | Pexels: not required; **photographer: required** (not given) | Permitted (Pexels) | pexels.com/photo/39006532/ (live); profile statement quoted in §3.2; ~13 recognisable people | **HIGH RISK** |
| student-notes-{700,1200}.webp | frontend/public/images/scholarship/ | Scholarship page, "How it works" | Photograph (stock) | Pexels 6392977, William Fortunato | Pexels License | Allowed (no release warranty) | Not required | Permitted | pexels.com/photo/6392977/ (live, "Indian female student near laptop and notebook at table", 4000×6000, 2:3; ours 2:3); creator not recorded in docs | **NEEDS REVIEW** (recognisable person) |
| grant-prototype-{640,1200}.webp | frontend/public/images/scholarship/ | Scholarship listing, grant panel (odd rows) | Photograph (stock) | Pexels 9242833, Mikhail Nilov | Pexels License | Allowed (no release warranty) | Not required | Permitted | pexels.com/photo/9242833/ (live, "A Group of People Assembling a Robot", 3:2) | **NEEDS REVIEW** (3 recognisable people) |
| grant-electronics-{640,1200}.webp | frontend/public/images/scholarship/ | Scholarship listing, grant panel (even rows) | Photograph (stock) | Pexels 9242815, Mikhail Nilov | Pexels License | Allowed (no release warranty) | Not required | Permitted | pexels.com/photo/9242815/ (live, "Man and Woman Checking a Motherboard", 3:2) | **NEEDS REVIEW** (2 recognisable people) |

### 4.2 Logos and company branding (in use)

| Image filename | File path | Used on | Type | Original source | Licence | Commercial use | Attribution | Modifications | Evidence | Risk status |
|---|---|---|---|---|---|---|---|---|---|---|
| zodiac-patent-logo.png | frontend/public/brand/ | Homepage, Scholarship and careers headers (dark), footer | Company logo | zodiacpatent.com/wp-content/uploads/2021/09/Group-322.png | Company-owned trademark (no licence needed for own use) | Allowed for the company's own sites (assumption in §2) | n/a | Unaltered (per code comment) | Live site's header uses this URL; site links to zphirex.com; homeContent.ts comment | **VERIFIED** |
| zodiac-patent-logo-on-light.png | frontend/public/brand/ | Homepage and Scholarship headers (light theme) | Company logo, **modified** | Derived in-house from the logo above (wordmark recoloured #1b2228) | Company-owned | Allowed (assumed) | n/a | **Modified without recorded brand approval** | docs/scholarships.md §9; homeContent.ts | **NEEDS REVIEW** |
| zodiac-patent-icon-{32,180,192}.png, favicon.ico | frontend/public/brand/, frontend/public/ | Browser tab / bookmark icon on every page | Company icon (badge) | Stated as "the zodiacpatent.com favicon set, unaltered" | Company-owned | Allowed (assumed) | n/a | Unaltered (stated) | index.html comment; artwork matches the logo badge; the live site's icon tags could not be read to confirm | **NEEDS REVIEW** (low; confirm source) |

### 4.3 Deployed but unused files

| Image filename | File path | Used on | Type | Original source | Licence | Commercial use | Attribution | Modifications | Evidence | Risk status |
|---|---|---|---|---|---|---|---|---|---|---|
| favicon.svg | frontend/public/ | Nothing (publicly reachable) | Third-party logo (Vite) | Appears to be the Vite starter template | Not established | Unknown | Unknown | n/a | First commit 11 Sep 2026; content is the Vite mark | **UNKNOWN** — remove |
| icons.svg | frontend/public/ | Nothing (publicly reachable) | Icon sprite with **third-party trademarks** (Bluesky, Discord, GitHub, X) | Appears to be the Vite starter template | Not established | Unknown | Unknown | n/a | First commit 11 Sep 2026 | **UNKNOWN** — remove |
| favicon.png | frontend/public/ | Nothing (publicly reachable) | Graphic (app icon: magnifier and person) | **Unknown** (stock, generated or commissioned — cannot tell) | Unknown | Unknown | Unknown | n/a | Commit "added favicon icon", 17 Sep 2026; no metadata | **UNKNOWN** — remove or document |
| favicon1.png | frontend/public/ | Nothing (publicly reachable) | Graphic (variant of the above) | **Unknown** | Unknown | Unknown | Unknown | n/a | Commit "Need to test", 17 Sep 2026; no metadata | **UNKNOWN** — remove or document |

### 4.4 In-house vector graphics (drawn in code, no image files)

| Graphic | Location | Used on | Type | Source | Risk status |
|---|---|---|---|---|---|
| Icon set (32 icons) | frontend/src/shared/components/Icon.tsx | Recruiter interface, careers, application and scholarship pages | Icons | In-house ("hand-drawn"); no icon library installed | **VERIFIED** (assumption in §2) |
| Opportunity glyphs (5) | frontend/src/features/public/HomeGraphics.tsx | Homepage cards and "On the way" list | Icons | In-house | **VERIFIED** |
| FIG. 1 annotation overlay | HomeGraphics.tsx (`FigureOneCallouts`) | Homepage hero | Custom illustration | In-house | **VERIFIED** |
| Zodi mascot (full and head) | frontend/src/features/sigvi/ZodiMascot.tsx, SigviAvatar.tsx | Zodi chatbot launcher, chat header and avatar | Custom illustration | In-house (original robot design) | **VERIFIED** (assumption in §2; consider a trademark check if Zodi becomes a public brand) |
| Small UI marks | ApplicationOutcome, SubmissionSuccess, BackToTop, OrgChart, JobsPage, LanguagesInput | Confirmations, back-to-top, org chart, menus | Icons and connectors | In-house; simple geometric shapes | **VERIFIED** |
| CSS data-URI marks | styles/dashboard/tokens.css, dashboard-ui.css, polish.css | Select chevrons, search boxes, checkboxes | Icons | In-house; a chevron, a magnifier and a tick | **VERIFIED** |

The ZPHIREX wordmark is styled text, not an image.

### 4.5 Not part of the website (for completeness)
`docs/ui-reference/daily-routine/Screenshot (2876–2881).png`: six screenshots of an unrelated app, used as design references. They are git-ignored, so never committed or deployed. They contain personal account details and should stay out of version control.

---

## 5. Counts

| Status | Raster images (unique) | In-house vector groups |
|---|---|---|
| VERIFIED | 4 (fig1-gear-train, drawing-review, drafting, official logo) | 6 |
| NEEDS REVIEW | 5 (student-notes, grant-prototype, grant-electronics, light-theme logo, favicon set) | 0 |
| HIGH RISK | 1 (students-together) | 0 |
| UNKNOWN | 5 (students-collaborating, favicon.svg, icons.svg, favicon.png, favicon1.png) | 0 |
| **Total** | **15** (11 in use + 4 unused), **29 files** | 6 |

---

## 6. Missing records requiring confirmation

| # | Missing information | Who can confirm |
|---|---|---|
| 1 | Download date and downloading person for all 8 photographs | Developer (Santhosh / Darshan) |
| 2 | A saved copy of the licence as it stood at download (the Pexels ToS was revised 20 Oct 2026) | Developer; add from now on |
| 3 | Any record for `students-collaborating` (Pexels 32074907, now 404) | Developer: Pexels account history, browser history |
| 4 | Creator names for 5922202 (RDNE Stock project), 1109541 (Lex Photography) and 6392977 (William Fortunato): found in this audit, missing from the docs | Docs update |
| 5 | Decision on the photographer's credit demand for 39006532 | **Vikram / management** |
| 6 | Policy on recognisable people (and possible minors) in scholarship imagery | **Vikram / management** |
| 7 | Brand approval for the recoloured light-theme logo; whether an official dark-wordmark logo exists | **Management / brand owner** |
| 8 | Confirmation that the favicon set is the official zodiacpatent.com icon set | Developer or web agency (Thomas Digital) |
| 9 | Origin of `favicon.png` / `favicon1.png` | Developer who committed them |
| 10 | Confirmation that the people who wrote the in-house graphics assigned rights to the company (employment / contractor agreements) | Management / HR |
| 11 | Image audit of the other family websites (including zodiacpatent.com), which are not in this repository | Management |

---

## 7. Recommended actions (priority order)

1. **students-together:** replace it, or obtain Vikram's decision. Until then it is the highest exposure (on two pages).
2. **students-collaborating:** search for the download record. If none is found, replace it.
3. **Unused files:** remove `favicon.svg`, `icons.svg`, `favicon.png` and `favicon1.png` from `public/` in an ordinary code change.
4. **Recognisable people:** Vikram to rule on `student-notes`, `grant-prototype` and `grant-electronics`. A low-risk alternative is images without identifiable faces (hands, equipment, campus scenes), or our own photos with signed releases.
5. **Brand:** get approval for the light-theme logo, or an official version for light backgrounds; confirm the favicon source.
6. **Records:** create `IMAGE_LICENSING.md` (template provided) and backfill the 8 photos with the facts in this report, marking unknowns as unknown.
7. **Docs:** correct the docs, which say "no attribution required" for 39006532, and add the missing creator names.

---

## 8. Recommended replacement sources

All findings below come from each provider's own licence page, read on 17 Dec 2026.

| Provider | Licence | Commercial website use | Attribution | Modification | Important restrictions | Cost | Releases / warranty |
|---|---|---|---|---|---|---|---|
| **Pexels** (pexels.com/license) | Pexels License | Yes | Not required ("appreciated") | Allowed | No selling unaltered copies; no implied endorsement by people or brands; no offensive portrayal of identifiable people; no commercial use of depicted trademarks for goods or services; not usable in trademarks or business names; no political, adult or drug uses | Free | **No warranty** that consents or licences exist; the user bears responsibility |
| **Unsplash** (unsplash.com/license) | Unsplash License | Yes | Not required ("appreciated") | Allowed | Images cannot be sold without significant modification; no compiling to build a competing service. The licence page says nothing on people, trademarks or endorsement (the Unsplash Terms were not read in this audit) | Free | Not stated on the licence page |
| **Pixabay** (pixabay.com/service/terms) | Pixabay Content License | Yes | Not required | Allowed | No standalone sale or distribution; no commercial use of depicted trademarks; no immoral or illegal use, especially of recognisable people; no implied endorsement or affiliation without permission | Free | **No warranty**; responsibility rests with the user |
| **Adobe Stock** (stock.adobe.com/license-terms) | Standard / Enhanced / Extended | Yes. Standard: "Post the asset to a website… with no limitation on views" | Not required (except Editorial assets) | Allowed (except Editorial) | **Editorial Use Only** assets may not be used commercially; Standard licence caps print/broadcast copies at 500,000 (web views unlimited); merchandise needs the Extended licence | Paid, per asset; perpetual | Releases are not addressed on the page read; the IP indemnity on that page covers only Adobe's AI "Text to Image" outputs. **Check the full Adobe Stock terms before relying on releases.** |
| **Shutterstock** (shutterstock.com/license) | Not verified | Not verified | Not verified | Not verified | Not verified | Paid | **The licence page refused automated access (HTTP 403). Have someone read it manually before purchasing.** |

**Guidance for this site's subjects (patent, engineering, education, scholarship, recruitment)**
- **Objects, hands, drawings, equipment, campuses without identifiable faces:** the free providers (Pexels, Unsplash, Pixabay) are suitable. Record the page, creator and date, and avoid visible brands.
- **Recognisable people, especially students:** prefer **commissioned photography of real Zodiac Patent staff or scholars with signed model releases**, or a paid licence whose terms (verified by Vikram) include model releases and indemnity. Avoid any image that could be mistaken for an actual scholarship recipient.
- **Never** use Editorial-only assets, images found through Google Images, images from other companies' websites, or images whose creator states extra terms we do not meet.

---

## 9. Process for all future images

1. **Before downloading:** check the image's own page for its licence, the creator's profile for extra terms, recognisable people (and minors), trademarks and artwork in frame.
2. **When downloading:** save the page URL, creator, licence name and version, date, and the person downloading. Save a PDF or screenshot of the licence page and the image page in the company drive (not in git).
3. **Before committing:** add the register entry in `IMAGE_LICENSING.md`. A code reviewer rejects any new image file in `public/` without an entry.
4. **People images:** get Vikram's approval, or use commissioned photos with signed releases.
5. **Paid images:** store the invoice or licence certificate reference.
6. **Quarterly:** re-check that source pages are still live, and remove unused files from `public/`.
7. **Unclear cases:** do not use the image; ask Vikram or management first.

---

## Status update — Phase 1 cleanup (17 December 2026)

The findings above are unchanged and describe the repository as audited. Since then:

- **Removed** (each confirmed unreferenced anywhere in the repository before deletion): `frontend/public/favicon.svg`, `frontend/public/icons.svg`, `frontend/public/favicon.png`, `frontend/public/favicon1.png`. Action 3 in §7 is done; the §4.3 files are no longer served.
- **Unchanged and still open:** every other item. No photograph, logo or browser-tab icon was replaced, edited or approved, and the statuses in §4 and §5 for the 11 images in use still stand. Licence questions remain with Vikram / management (§6).
