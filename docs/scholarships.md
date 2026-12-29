# Scholarships

An independent module for scholarships an organization offers students
directly. It is **separate from Recruitment Programs** (`docs/programs.md`):
its own tables, workflow, services, APIs and permissions. It shares only
platform infrastructure: authentication and RBAC, tenant isolation (query
scoping and RLS), the Candidate record, email verification, file storage,
email delivery, in-app notifications and the activity log.

**Status:** implemented end to end, locally: the backend and database, the
HR screens in the recruiter portal (§ 8) and the candidate-facing pages
under `/org/:slug/scholarship` (§ 9). Not yet deployed.

No scholarship is built into the code, and none is seeded. Each
organization creates its own; amounts and terms are only ever what HR
entered.

## 1. Scholarship (HR form)

| Field | Notes |
|---|---|
| Name, description | Required. |
| Eligible education levels | One or more of the platform's `EducationLevel` values. Required to publish. |
| Eligible years of study | Optional (1–10). Empty means any year. |
| Maximum amount, currency | Required to publish; amount > 0, three-letter ISO currency. The amount is **per award period**: ₹1,50,000 with *Annually* reads "Up to ₹1,50,000 per year". There is no minimum amount. |
| Award frequency | One-time, Monthly, Quarterly, Per semester, Annually. Required to publish. |
| Opening date | Optional. Empty: applications open as soon as the scholarship is published. |
| Closing date | Optional. Empty: applications stay open until HR closes the scholarship. When both dates are set, the closing date must be after the opening date. |
| Candidate terms and commitments | Required to publish. Shown to applicants, who must accept them. |

The response's `publication_problems` lists, in plain words, what is still
missing before publishing.

### Status workflow (`app/workflows/scholarship_workflow.py`)

`DRAFT → PUBLISHED | ARCHIVED`, `PUBLISHED → CLOSED`,
`CLOSED → PUBLISHED | ARCHIVED`. `ARCHIVED` is final and can't be edited.
Re-sending the current status is a no-op. Applications are accepted only
while the scholarship is `PUBLISHED` **and** the current time is inside the
opening and closing window.

The public page lists `PUBLISHED` and `CLOSED` scholarships (drafts and
archived ones never appear), each with an `availability` the server
computes: `OPEN` (accepting now), `OPENING_SOON` (published, before its
opening date) or `CLOSED` (closed by HR, or past its closing date). Open
ones come first, then opening soon, then closed. A published scholarship
with neither date is continuously open. Archiving removes a
scholarship from the page; its applications and their tracking links keep
working.

### Deleting a scholarship

HR can permanently delete a scholarship (`DELETE /{id}`,
`scholarship_service.delete_scholarship`) only when nothing would be lost
and no candidate is affected:

- not while it is `PUBLISHED` (candidates can open it and apply): close it
  first;
- not once **any** application exists (the applicant's details, resume and
  the exact terms accepted must be kept): archive it instead.

A refused deletion is `409 scholarship_delete_blocked`; the message gives
every reason and what to do instead, and `data` carries `reasons` and
`application_count`. Nothing changes. The scholarship row is locked first,
so an application racing the deletion either lands before it (and blocks
it) or fails after it; the `RESTRICT` foreign key from applications is the
backstop. A deletion writes a `SCHOLARSHIP_DELETED` activity entry; the
scholarship's earlier activity entries are kept.

### Terms versioning

`terms_version` starts at 1 and is managed by the backend. It goes up by
one when an edit changes anything an applicant agrees to: eligibility,
amount, currency, award frequency or terms. This applies once the
scholarship has been published or has applications. Draft edits, and edits
to the name, description or dates, don't change it. An applicant submits
the version they were shown; a stale version is refused (`409
terms_outdated`) so they review and accept the current terms. Each
application stores the exact version number and terms text accepted, and
when.

## 2. Application (candidate side, no login)

Fields: full name, email (verified with a one-time code), mobile number
(normalized to E.164), education level, year of study, institution name,
specialization, a **required PDF resume**, and acceptance of the current
terms. The acceptance is explicit: `terms_accepted` must be sent and true
(a missing field or any false value is `422`, and nothing is stored), on
top of the form's Submit button staying disabled until the box is ticked.

The server re-checks every rule on submission, in this order:

1. The scholarship is published and inside its window, else `409 scholarship_not_accepting`.
2. The accepted terms version is current, else `409 terms_outdated`.
3. The applicant is eligible (level, and year if restricted), else `422 not_eligible`.
4. The phone number is valid (`422 invalid_phone`) and the resume is a real PDF within `MAX_RESUME_SIZE_MB` (`invalid_file_type` / `invalid_file` / `file_too_large`).
5. The email verification token is valid for this organization, address and purpose. Scholarship codes have their own purpose (`SCHOLARSHIP_APPLICATION`), so they never cancel or stand in for a job application's code for the same address, and the reverse holds too.
6. Identity, following the careers site's rules (applied read-only through the lifecycle service; the careers flow itself is unchanged):
   - A mobile number held by any other profile in the organization, archived ones included, is refused (`409 phone_already_registered`). The verification is spent, so the same token can't probe other numbers.
   - A person HR permanently deleted is refused (`409 reapply_not_permitted`) unless their reapply permission allows a return. The match is by email or mobile fingerprint, while the permission is PENDING or REVOKED, or on an archived legacy profile without a platform-admin grant. The refusal comes at code verification (by email) and again at submission (by email or mobile). The token is spent, and the attempt is recorded on the person's lifecycle as `REAPPLY_BLOCKED` with the scholarship id.
   - **Permission to return is one-time** (the careers rule in `candidate_lifecycle_service.record_application`). It is per organization, not platform-wide, because lifecycles are per organization and person. A deleted person whose permission is GRANTED may apply, and the application that brings them back spends it, exactly as a careers return does: it links their lifecycle to the new profile, records the (re)application event with the scholarship and application ids, moves the lifecycle counters, and sets GRANTED → USED, all in the submission's transaction. After that the person is a live candidate again, so later scholarship or careers applications need no permission and follow the normal rules. The permission authorizes the return, not a number of applications.
   - Only that return spends it. GRANTED on a *live* candidate is HR's "Grant Reapply Permission", which lifts the job reapply window for a job application. Scholarships don't use that window, so a scholarship application never spends that grant; the next careers application still does. Careers code is unchanged.
   - A returning candidate (same email, live profile) is reused. Only empty profile fields are filled in. Otherwise a new Candidate is created (`source = PORTAL`).
7. One application per candidate per scholarship (`409 already_applied`), enforced by the database's unique `(scholarship_id, candidate_id)` constraint too. An applicant is told they already applied only after verifying the email.

The application, the audit entry and the HR notifications commit together.
The resume is stored through the storage abstraction, and only its metadata
is in Postgres. A failed submission removes any file it stored.

After the commit, a **confirmation email** goes to the applicant. It
contains a private status link (`/org/:slug/scholarship/applications/:token`)
and never mentions a decision. A delivery failure never undoes the
submission. The outcome is in the response (`confirmation_email_status`)
and the activity log.

### Private status link

- The token is random. Only its SHA-256 hash is stored.
- The link shows only that application's status. `SHORTLISTED` is internal and shows as `UNDER_REVIEW`. It never shows the review note, contact details or anything about other applicants.
- A lost link is replaced only after the applicant verifies their email:
  1. `POST …/tracking-links/request {email}` always answers `202` with no body. A one-time code (purpose `SCHOLARSHIP_STATUS_LINK`) is emailed only if the address has scholarship applications in this organization; throttling and delivery problems are not reported either. Nothing changes yet, and the existing link keeps working.
  2. `POST …/tracking-links/verify {email, code}`: a wrong or expired code changes nothing. A correct code replaces the private link of each of that address's applications and returns the new links. Only then does the old link stop working. The code is single-use, and each replacement is logged (`SCHOLARSHIP_STATUS_LINK_REPLACED`).
  - Knowing someone's email is therefore not enough to invalidate their link.

## 3. HR review

Application statuses are `SUBMITTED → UNDER_REVIEW | NOT_SELECTED`,
`UNDER_REVIEW → SHORTLISTED | NOT_SELECTED`,
`SHORTLISTED → SELECTED | NOT_SELECTED | UNDER_REVIEW`, and
`SELECTED | NOT_SELECTED → UNDER_REVIEW` (to reopen). Each change records
who made it, when, and an optional note.

**v1 sends no Selected/Not Selected emails.** HR contacts candidates
directly.

## 3a. Deleting an application

Two separate operations, each on exactly one application
(`app/services/scholarship_application_deletion_service.py`):

- **Delete** (`scholarship.manage`; the action recruiters have) sets `deleted_at` / `deleted_by_user_id`. The application leaves the applicant lists and every count, and is a 404 for everyone except an Org Admin. Nothing else changes: it is still the person's one application to that scholarship (applying again is `already_applied`), the applicant's private status link keeps working, and the scholarship itself still can't be deleted.
- **Permanent Delete** (`scholarship.application_purge`; ORG_ADMIN only) removes the application row, the in-app notifications about it and its own resume file, whether or not it had been deleted before. The person may then apply again.

Rules for permanent deletion:

- A `SELECTED` application is this module's only record of an award, so it is refused with `409 scholarship_application_delete_blocked` and the reason. A selection recorded by mistake is first moved back to Under review, which is logged.
- The candidate's profile, job applications, program enrollments (awards, disbursements, fee payments) and other scholarship applications are never touched. The candidate is kept even if this was their only application.
- The row is locked first, and everything commits together. The resume file is removed only after the commit, and only if no resume, academic document, 10th-marks card, program agreement or other scholarship application uses it. A file that can't be removed becomes a `FileCleanupTask` for retry (as for candidate deletion).
- There is no restore.

Activity entries: `SCHOLARSHIP_APPLICATION_DELETED` and `SCHOLARSHIP_APPLICATION_PERMANENTLY_DELETED`, each with the actor, time and application. If the candidate is permanently deleted later, their name is redacted from these entries like the rest of their audit trail.

## 4. Permissions

| Permission | Granted to | Allows |
|---|---|---|
| `scholarship.read` | ORG_ADMIN, RECRUITER, HIRING_MANAGER | View scholarships, applications and resumes. |
| `scholarship.manage` | ORG_ADMIN, RECRUITER | Create, edit, publish, close, archive and delete (§ 1, "Deleting a scholarship") scholarships; change application status; delete an application from the applicant list (§ 3a). Receives the in-app "New scholarship application" notification. |
| `scholarship.application_purge` | ORG_ADMIN | See deleted applications; permanently delete an application (§ 3a). |

## 5. Data and security

- Tables `scholarships` and `scholarship_applications` (migration `5e35764799c7`) carry `organization_id` and use forced RLS.
- HR endpoints resolve the organization from the signed-in user. Another organization's id returns 404.
- Public endpoints resolve the organization from the scholarship or slug on the server.
- Audit log actions:
  - `SCHOLARSHIP_CREATED`, `SCHOLARSHIP_UPDATED`, `SCHOLARSHIP_<STATUS>`
  - `SCHOLARSHIP_APPLICATION_SUBMITTED`, `SCHOLARSHIP_APPLICATION_STATUS_CHANGED`, `SCHOLARSHIP_APPLICATION_DELETED`, `SCHOLARSHIP_APPLICATION_PERMANENTLY_DELETED`
  - `SCHOLARSHIP_CONFIRMATION_EMAIL_<SENT|FAILED|UNCERTAIN>`, `SCHOLARSHIP_STATUS_LINK_REPLACED`
- In-app notifications use type `SCHOLARSHIP_APPLICATION_RECEIVED`. A partial unique index allows at most one per application and recipient. A notification failure never affects the submission.
- `scholarship_applications.candidate_id` is `ON DELETE RESTRICT`: permanently deleting a candidate who has a scholarship application is refused rather than silently losing it (see § 6).
- The confirmation email is the platform's third automatic system email (approved), after the verification code and the careers welcome email.

## 6. Known limitations (for future consideration)

- **Permanent candidate deletion** (`candidate_deletion_service`) deliberately doesn't know about scholarship applications yet, and it is not changed. Deleting a candidate who has one is refused with `409 scholarship_applications_exist`: "This candidate can't be permanently deleted because they have scholarship applications. Nothing was deleted." This covers deleting the candidate and deleting their last job application (which would delete the candidate).
  - The database's RESTRICT constraint rolls the whole deletion back: nothing is deleted, and no files are removed.
  - The app-level error handler translates only that one constraint. Every other database error keeps the generic 500.
  - Unlike `program_records_exist`, this refusal is not recorded as a `DELETION_FAILED` lifecycle event (the deletion service only records its own refusals).
  - Supporting it later means extending the deletion service to remove scholarship applications and their stored resume files.
- **Status-link code requests** are answered identically whether or not the address applied. Codes are only emailed to applicants, so the only remaining signal is timing.

## 7. API

HR (`/api/v1/recruiter/scholarships`):

```
GET    ""?status=                                   list (scholarship.read)
POST   ""                                           create draft (scholarship.manage)
GET    /{id}                                        detail incl. publication_problems
PATCH  /{id}                                        edit (bumps terms_version when § 1 says so)
POST   /{id}/status                                 {status}
DELETE /{id}                                        permanent; 409 scholarship_delete_blocked when published or applied to
GET    /{id}/applications?status=&deleted=          deleted=true: the deleted ones instead (scholarship.application_purge)
GET    /{id}/applications/{app_id}                  incl. accepted terms text, resume metadata
GET    /{id}/applications/{app_id}/resume           streams the PDF
GET    /applications/{app_id}                       an application by id alone (where the notification links)
POST   /{id}/applications/{app_id}/status           {status, note?}
DELETE /{id}/applications/{app_id}                  leaves the applicant list (scholarship.manage)
DELETE /{id}/applications/{app_id}/permanent        permanent (scholarship.application_purge); 409 scholarship_application_delete_blocked
```

Public (`/api/v1/public`, rate-limited where abuse-prone):

```
GET    /organizations/{slug}/scholarships                         published and closed, each with availability
GET    /scholarships/{id}                                         published or closed; else 404
POST   /scholarships/{id}/email-verification/request              {email}
POST   /scholarships/{id}/email-verification/verify               {email, code} -> verification_token
POST   /scholarships/{id}/apply                                   multipart: fields + resume (PDF)
GET    /scholarship-applications/{token}                          status via private link
POST   /organizations/{slug}/scholarship-applications/tracking-links/request   {email} -> always 202
POST   /organizations/{slug}/scholarship-applications/tracking-links/verify    {email, code} -> new links
```

## 8. Recruiter portal

Sidebar **Scholarships**, under "Campus & programs", next to Programs
(`frontend/src/features/scholarships/recruiter/`). Read-only for
HIRING_MANAGER; ORG_ADMIN and RECRUITER manage.

- `/recruiter/scholarships`: the list, with status filter, award ("Up to ₹1,50,000 per year"), dates and application counts. For managers each row has an actions menu (⋯) with **Delete**.
- `/recruiter/scholarships/new` and `/recruiter/scholarships/:id/edit`: the form, with exactly the § 1 fields. A new scholarship is saved as a draft. Both dates are optional and start empty; the list shows "On publishing" / "No closing date" and the detail and apply pages describe the window in words ("Open continuously, no fixed dates" when neither is set). Dates are calendar days in the browser's time zone: applications open at the start of the opening date and close at the end of the closing date. An edit sends only the fields HR changed, so an untouched field never starts a new terms version. Server validation (including the `publication_problems` of a live scholarship) is shown as returned.
- `/recruiter/scholarships/:id`: details, what still blocks publishing, the Publish / Close / Reopen / Archive actions (each confirmed; only the moves the workflow allows), an actions menu (⋯) with **Delete**, and the applicants with a status filter.
- **Delete** (list or detail) always asks first: "Are you sure you want to delete this scholarship? This action cannot be undone." Nothing is sent until HR confirms. On success the list refreshes (the detail page returns to the list) and a success message is shown; a refusal shows the server's explanation and the scholarship stays. The menu is hidden from read-only roles, and the server re-checks `scholarship.manage` on every request.
- `/recruiter/scholarships/:id/applications/:appId`: the applicant's declaration, the exact terms text and version accepted, the resume (Download resume, or the filename, which opens the PDF in a preview with its own Download; both go through the authenticated, organization-scoped API and save the file under the applicant's original filename, exact even when it isn't ASCII; a missing file, lost session or missing permission shows a clear message), and the status change with an optional internal note (only the allowed next statuses are offered). Status changes send no email.
- **Deleting an application** (the ⋯ menu of an applicant row or of the application page, `useApplicationDelete`): **Delete** for a recruiter, **Permanent Delete** for an Org Admin, always confirmed. The list and counts refresh, or the application page returns to the list; a refusal shows the server's reason. An Org Admin can switch the applicant list to "Deleted applicants"; recruiters are not shown that it exists.
- `/recruiter/scholarships/applications/:appId`: where the "New scholarship application" notification links; it redirects to the page above.

## 9. Candidate pages

All public and anonymous, for any organization by slug; nothing about a
particular organization's scholarships is in the code
(`frontend/src/features/careers/ScholarshipPage.tsx`,
`frontend/src/features/scholarships/public/`).

- `/org/:slug/scholarship`: the landing page (`styles/scholarship.css`, components in `features/careers/scholarship/`), filled from `GET …/organizations/{slug}/scholarships`. A wide editorial page on a neutral off-white (`#F7F7F5`, white `#FFFFFF` panels and bands, muted gold `#B28A4A` for decorative rules only), light and dark. Light-mode text meets WCAG AA (4.5:1) on every surface it sits on, including the scholarship status colours (open `#13805D`, opening soon `#99600F`, closed `#68717A`) and the grant panels' "Scholarship grant" label (`#616A72`, 4.7:1 on the blue tint); ratios are listed at the top of `styles/scholarship.css`. Sections sit in a wide container (104rem, about 1520px of content at 1920px), three photographs run to the viewport edge, and running text keeps a reading measure. Each section has its own composition:
  - **Header:** the page's own sticky header (`ScholarshipHeader`), in the page's palette rather than the navy careers bar: white (charcoal in dark mode) with a hairline divider, the organization's logo and "Scholarships", the section links (Scholarships, The program, How it works, and Apply while nothing is open) with the section in view underlined in gold, the theme switch and, while a scholarship is open, Apply now. Once the page scrolls it gains a soft shadow. Below 960px the section links fold into a menu (a disclosure button; Escape or choosing a link closes it and returns focus); below 380px Apply now moves from the bar into that menu. It is the page's only navigation; the earlier floating section bar is gone. On a light header the logo is `brand/zodiac-patent-logo-on-light.png`: the same artwork as `zodiac-patent-logo.png` with only the white wordmark recoloured charcoal (#1b2228), the badge untouched; dark mode uses the original. Replace it with an official dark-wordmark logo if the organization provides one. The "No scholarship program here" page keeps the shared careers header.
  - **Hero:** split. The program label, the headline, a short introduction, Apply now (only while a scholarship is open), Explore scholarships and a link to track an application sit on the off-white page at the left; a photograph of three students working together at a table fills the right side to the viewport edge, with a curved top-left corner, its base meeting the band in one straight line (below 1024px it follows the text, edge to edge). Under both, a full-width charcoal "at a glance" band: number of scholarships, whether applications are open, the next deadline, the steps to apply. No amounts appear here.
  - **Scholarships:** each scholarship is a full-width numbered row (a large 01, 02, …) separated by rules: status, title, description, then who it is open to, year of study and application window on one three-column rule that lines up from row to row, Apply now (open ones only), and at the right the grant panel, the only place its amount is stated. Alternate rows change the panel's tone. Each panel opens with a photograph across its top edge (invention and engineering research, in keeping with an IP firm), chosen by row position (`grant-prototype`, then `grant-electronics`, repeating) so nothing depends on a scholarship's title; it is decorative (empty alt). As a row scrolls in (rows staggered), the photograph opens from its bottom edge, then the label and figure rise into place; while on screen the photograph drifts a few pixels against the scroll (parallax); on hover the panel lifts with a soft shadow and the photograph eases closer. Zoom (`scale`), parallax (`translate`) and lift (`transform`) are separate properties so they never conflict. All of it is off under reduced motion, and the hover effects apply only to devices that can hover. "Eligibility, dates & terms" opens the row's full description, who can apply, award frequency and dates, and the complete terms and commitments; a lone scholarship starts open.
  - **About the program:** a full-bleed photograph with a plate notched into its lower edge. Its text is the page's own introduction plus what is derived from the published scholarships: how many there are, the education levels and years of study they cover together ("Any year of study" if one names no year), and that applying is online with no account. No mission, history, beneficiary counts or other figures that the data does not hold.
  - **How it works:** a white band with the three real steps as a connected timeline (side by side, joined by a horizontal line, from 1360px; vertical below), "What you'll need" (the form's actual fields, kept in step with `ScholarshipApplyPage`, the authority), and a photograph filling the band's right side to the viewport edge.
  - **Questions:** "Before you apply", six answers taken from how applying works (§ 2): no account (the email is confirmed with a one-time code), one application per scholarship, the PDF resume and its size limit, the private status link, replacing a lost link after confirming the email, and that the organization contacts applicants about the outcome. Native `<details>` elements.
  - **Apply:** a wide typographic close: a large "Ready to apply?" beside the open scholarships as numbered links to their forms, then the status lookup, the careers contact email and how the outcome is communicated.
  - **Back to top:** a 60px circular button fixed at the bottom right (`BackToTop`), hidden (and `inert`) until the visitor has scrolled past 60% of the first screen, and hidden again only below 40% so it can't flicker at the boundary. It fades in over about half a second with an 8px rise and fades out the same way; it is never `display: none`, and `visibility` switches only after the fade, so the exit always plays out (instant under reduced motion, per the app-wide rule in `tokens.css`). A ring around its arrow fills with the visitor's progress through the page, 0% at the top to 100% at the bottom. It scrolls smoothly to the top (instantly under reduced motion) and moves focus to the page heading.
  - Scroll-driven updates (the header's shadow, the back-to-top ring, the grant parallax) share one passive scroll/resize listener batched per animation frame (`scholarship/scrollFrame.ts`). They write to the DOM directly rather than to React state, and the listener is removed when nothing is subscribed.
  - Amounts on the public pages (landing and apply) read in lakhs/crores (`formatAmountCompact`: ₹1,50,000 → "₹1.5 lakhs"); recruiter pages keep the exact figure. Display only, nothing stored changes.
  - Type: Bricolage Grotesque (display: headline, section titles, scholarship titles, grant figures) over Plus Jakarta Sans, both self-hosted `@fontsource-variable` packages imported by the page module, so only this lazily loaded route downloads them.
  - Photographs (WebP, the full uncropped frame at several widths so CSS crops per layout, served by `srcset`/`sizes`) are the generated replacements specified in `docs/IMAGE_REPLACEMENT_SPEC.md`, each PNG master beside its WebP widths in `frontend/public/images/d/scholarship/`: `students-collaborating`, the hero (three students at a table; 900/1536px, 3:2), `student-notes` (a student at her desk; 700/1024px, 2:3), `grant-prototype` (hands assembling a robotic-arm prototype) and `grant-electronics` (hands testing a circuit board), both 640/1200px, 3:2. "About the program" uses the homepage's `students-together` (`frontend/public/images/d/home/`, 900/1536px, 3:2), the same files. Their licensing record is not yet filled in (`docs/IMAGE_LICENSING.md`). The earlier Pexels photographs remain in `frontend/public/images/scholarship/`, no longer referenced; the scholarship data never depends on any of them.
  - Hero entrance, image reveals, scroll reveals, the timeline drawing, hover movement and the disclosure transition are all off under `prefers-reduced-motion: reduce`.
  - An organization with nothing listed, or an unknown slug, gets the "No scholarship program here" page. The legacy slug redirect is kept. HR changes appear on the next page load.
- `/org/:slug/scholarship/apply/:id`: contact details, the one-time email code, then education level and year (only the eligible ones are offered), institution, specialization, the PDF resume, and the full terms with an acceptance checkbox. Submit application stays visible but disabled until the box is ticked, and is disabled again if it's unticked. The terms version shown is the one submitted; if HR changed the terms meanwhile, the page reloads them and asks for acceptance again. On success it shows the private status link (also emailed). If a code was sent to the address moments earlier (for example before a page reload), it goes straight to the code step, since that code is still valid, and offers a resend once the cooldown ends.
- `/org/:slug/scholarship/applications/:token`: the status page the private link opens.
- A scholarship's apply or status page opened under another organization's address redirects to its own organization's address.
- `/org/:slug/scholarship/applications`: a lost link. The applicant enters their email, then the emailed code, and gets new links; the old link works until then.
- `/org/:slug/scolorship/...`: the misspelled address the pages were first published under. Any such link (including status links in confirmation emails already sent) redirects to the same page under `/org/:slug/scholarship/...`, keeping the query string. Nothing links to it any more.

`backend/tests/test_scholarship_journey.py` walks this whole flow through
the API, HR sign-in to the candidate's status page, with email recorded
rather than sent.
