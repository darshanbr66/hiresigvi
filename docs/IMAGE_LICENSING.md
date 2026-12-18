# IMAGE_LICENSING.md — Image Licensing Register (proposed structure)

Every image file served by ZPHIREX, or by any family website, has one entry here **before** it is committed. An image with no entry is not used. Unknown facts are written as `UNKNOWN`, never guessed.

Licence evidence (PDFs or screenshots of the image page and licence page, invoices, release forms) is stored in the company drive folder `Image licences/<site>/<asset-id>/`, not in git.

## Rules

1. Only use images from an approved source: our own photography (with releases), a paid stock licence, or a free licence (Pexels, Unsplash, Pixabay) checked against the creator's own page.
2. Never use images from Google Images, other companies' websites, social media or unknown sites.
3. Never use Editorial-only images on the website.
4. Images with recognisable people, minors, trademarks or artwork need approval from Vikram / management.
5. If anything is unclear, do not use the image. Ask Vikram or management.

## Status values
`VERIFIED` · `NEEDS REVIEW` · `HIGH RISK` · `UNKNOWN` · `RETIRED` (removed; the entry is kept for history)

## Register

| Asset ID | Files (all sizes) | Used on | Type | Source & URL | Creator (profile URL) | Licence (name, version/date) | Commercial use | Attribution required (and where shown) | Modifications made | People / minors / trademarks in frame | Releases | Acquired on | Acquired by | Evidence location | Approved by (date) | Status | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| IMG-0001 | `public/images/home/fig1-gear-train-{800,1400,2000}.webp` | Homepage hero | Photograph | Pexels — https://www.pexels.com/photo/close-up-photo-of-gear-miniature-9242925/ | Mikhail Nilov (https://www.pexels.com/@mikhail-nilov/) | Pexels License (ToS rev. 20 Oct 2026) | Yes | No | Square crop, resized, WebP | None | n/a | UNKNOWN | UNKNOWN | UNKNOWN (to save) | — | VERIFIED | Backfilled from the Dec 2026 audit |

## Per-entry checklist (copy into the pull request)

- [ ] Image page URL and creator recorded; creator's profile checked for extra terms
- [ ] Licence name and version recorded; licence page saved to the drive
- [ ] Commercial website use permitted; attribution need recorded and, if required, shown on the page
- [ ] Modifications (crop, resize, WebP, recolour, overlay) permitted
- [ ] People / minors / trademarks / artwork checked; approval obtained if present
- [ ] Not Editorial-only; not from a search engine or another company's site
- [ ] Acquisition date and person recorded
- [ ] Entry status set; approver named where required

## Change log
| Date | Change | By |
|---|---|---|
| | Register created; existing images backfilled from the Dec 2026 audit | |
