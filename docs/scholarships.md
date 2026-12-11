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
terms.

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

## 4. Permissions

| Permission | Granted to | Allows |
|---|---|---|
| `scholarship.read` | ORG_ADMIN, RECRUITER, HIRING_MANAGER | View scholarships, applications and resumes. |
| `scholarship.manage` | ORG_ADMIN, RECRUITER | Create, edit, publish, close, archive and delete (§ 1, "Deleting a scholarship") scholarships; change application status. Receives the in-app "New scholarship application" notification. |

## 5. Data and security

- Tables `scholarships` and `scholarship_applications` (migration `5e35764799c7`) carry `organization_id` and use forced RLS.
- HR endpoints resolve the organization from the signed-in user. Another organization's id returns 404.
- Public endpoints resolve the organization from the scholarship or slug on the server.
- Audit log actions:
  - `SCHOLARSHIP_CREATED`, `SCHOLARSHIP_UPDATED`, `SCHOLARSHIP_<STATUS>`
  - `SCHOLARSHIP_APPLICATION_SUBMITTED`, `SCHOLARSHIP_APPLICATION_STATUS_CHANGED`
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
GET    /{id}/applications?status=
GET    /{id}/applications/{app_id}                  incl. accepted terms text, resume metadata
GET    /{id}/applications/{app_id}/resume           streams the PDF
GET    /applications/{app_id}                       an application by id alone (where the notification links)
POST   /{id}/applications/{app_id}/status           {status, note?}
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
- `/recruiter/scholarships/:id/applications/:appId`: the applicant's declaration, the exact terms text and version accepted, resume download (through the authenticated API), and the status change with an optional internal note (only the allowed next statuses are offered). Status changes send no email.
- `/recruiter/scholarships/applications/:appId`: where the "New scholarship application" notification links; it redirects to the page above.

## 9. Candidate pages

All public and anonymous, for any organization by slug; nothing about a
particular organization's scholarships is in the code
(`frontend/src/features/careers/ScholarshipPage.tsx`,
`frontend/src/features/scholarships/public/`).

- `/org/:slug/scholarship`: the original landing-page design (commit `e51d220`, `styles/scholarship.css`), now filled from `GET …/organizations/{slug}/scholarships`. The hero shows each scholarship's grant, the cards show each scholarship with its Open / Opening soon / Closed status, eligibility and dates, "How applying works" shows the process below, and the apply section lists the open ones. An organization with nothing listed, or an unknown slug, gets the "No scholarship program here" page. The legacy slug redirect is kept. HR changes appear on the next page load.
- `/org/:slug/scholarship/apply/:id`: contact details, the one-time email code, then education level and year (only the eligible ones are offered), institution, specialization, the PDF resume, and the full terms with an acceptance checkbox. The terms version shown is the one submitted; if HR changed the terms meanwhile, the page reloads them and asks for acceptance again. On success it shows the private status link (also emailed). If a code was sent to the address moments earlier (for example before a page reload), it goes straight to the code step, since that code is still valid, and offers a resend once the cooldown ends.
- `/org/:slug/scholarship/applications/:token`: the status page the private link opens.
- A scholarship's apply or status page opened under another organization's address redirects to its own organization's address.
- `/org/:slug/scholarship/applications`: a lost link. The applicant enters their email, then the emailed code, and gets new links; the old link works until then.
- `/org/:slug/scolorship/...`: the misspelled address the pages were first published under. Any such link (including status links in confirmation emails already sent) redirects to the same page under `/org/:slug/scholarship/...`, keeping the query string. Nothing links to it any more.

`backend/tests/test_scholarship_journey.py` walks this whole flow through
the API, HR sign-in to the candidate's status page, with email recorded
rather than sent.
