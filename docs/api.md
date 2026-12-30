# API Architecture

Status: Implemented for the domains that exist (auth, admin/organizations,
recruiter jobs/candidates/applications/reports/screening/assessments/
campus-drives/notes, public career site + apply + assessment-taking). No
`/api/v1/candidate/*` audience exists yet — there is no candidate portal
login (see `docs/recruitment-workflow.md`'s implementation-status note).
The versioning/audience-partitioning convention below is exactly what's
implemented; the endpoint list further down predates several of the
domains actually built and was not kept in lockstep with every new route —
`GET /api/v1/*/openapi.json` (or `/docs`) is the authoritative live list.

## 1. Versioning & audience partitioning

All routes are under `/api/v1/`, further partitioned by audience so the
authorization requirement is visible from the URL:

```
/api/v1/public/...      anonymous
/api/v1/candidate/...   candidate JWT (audience="candidate")
/api/v1/assessment/...  invitation bearer token (not a login session)
/api/v1/recruiter/...   staff JWT (audience="user") + role/permission check
/api/v1/admin/...       staff JWT, SUPER_ADMIN only
```

A route handler never has to guess its own trust level — the prefix is the
contract, enforced by a FastAPI dependency attached at the router level for
each prefix (not per-endpoint, to avoid one endpoint being forgotten).

## 2. Representative endpoint surface (illustrative — finalized per-phase)

### Public
```
GET  /api/v1/public/organizations/{org_slug}                                -- name + careers_contact_email
POST /api/v1/public/organizations/{org_slug}/applicant-status              -- {email?, phone?, job_id?} -> {already_applied}
POST /api/v1/public/organizations/{org_slug}/email-verification/request     -- {email, job_id?} -> 202 {expires_in_seconds, resend_available_in_seconds, delivery_confirmed}, code emailed (delivery_confirmed false: sending was not confirmed in time); 409 already_applied
POST /api/v1/public/organizations/{org_slug}/email-verification/verify      -- {email, code, job_id?} -> {verification_token, existing_profile, ...}
GET  /api/v1/public/organizations/{org_slug}/jobs
GET  /api/v1/public/organizations/{org_slug}/jobs/{job_id}
GET  /api/v1/public/organizations/{org_slug}/jobs/{job_id}/qualification-options  -- the JD-derived qualification list + specialization catalogue
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply/draft       -- {email, email_verification_token, full_name, phone} -> DraftView
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply/draft/view  -- {email, email_verification_token} -> DraftView
PUT  /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply/draft/background  -- {..., background}
PUT  /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply/draft/education   -- {..., education}
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply/draft/education/document       (multipart: email, email_verification_token, document)
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply/draft/education/recheck        -- re-run the AI check
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply/draft/education/manual-review  -- only when allowed
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/apply             (multipart: email, email_verification_token, resume, tenth_marks_card?,
                                                                              client_info? — JSON of browser/device details, security.md § 6b;
                                                                              the approximate location comes from the client IP, server-side)
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/internship-application/marksheet-check  (multipart: email, email_verification_token,
                                                                              marksheet) — 200 when usable, 422 for an unrelated document; stores nothing
POST /api/v1/public/organizations/{org_slug}/jobs/{job_id}/internship-application  (multipart: full_name, email, email_verification_token, phone,
                                                                              resume, marksheet, client_info?) — internships only (404 for any other job);
                                                                              recruitment-workflow.md § 6a
GET  /api/v1/public/organizations/{org_slug}/programs                       -- published recruitment programs
GET  /api/v1/public/programs/{program_id}                                   -- approved disclosures, eligibility, terms
POST /api/v1/public/programs/{program_id}/applicant-status | email-verification/request | email-verification/verify
POST /api/v1/public/programs/{program_id}/apply/precheck | apply             (multipart: careers form + education declaration + terms;
                                                                              apply also takes the optional client_info field above)
```
Programs: `docs/programs.md` § 3.

```
GET  /api/v1/public/organizations/{org_slug}/scholarships                   -- published and closed, with availability
GET  /api/v1/public/scholarships/{scholarship_id}                           -- published or closed; else 404
POST /api/v1/public/scholarships/{scholarship_id}/email-verification/request | email-verification/verify
POST /api/v1/public/scholarships/{scholarship_id}/apply                      (multipart: applicant fields + terms + resume PDF)
GET  /api/v1/public/scholarship-applications/{token}                        -- status via the private link
POST /api/v1/public/organizations/{org_slug}/scholarship-applications/tracking-links/request  -- always 202
POST /api/v1/public/organizations/{org_slug}/scholarship-applications/tracking-links/verify   -- code -> new links
```
Scholarships: `docs/scholarships.md` § 7.

**Careers-site jobs and campus drive links use the progressive, draft-based
flow** (`app/api/v1/public/apply_flow.py`, `docs/recruitment-workflow.md`
§ 6). Every draft call carries `email` + `email_verification_token`; the
draft is looked up by the verified email, never by an id the client sends.
`DraftView` returns the saved `background`, `education`, the academic
`document` (name/type/size only) and `education_check` (`status`
`NOT_STARTED|VERIFIED|MISMATCH|UNCLEAR|FAILED|MANUAL_REVIEW`, a
plain-language `message`, `can_continue`, `can_retry`,
`can_request_manual_review`, `attempts_remaining`) — never the AI's raw
output, provider or the document's extracted contents. `background` takes
the fields below except name/phone/qualification/10th marks; `education`
takes `qualification_key` (one of the job's `qualification-options`, 422
`qualification_not_eligible` otherwise), `degree_name` (catch-all options),
`specialization_category` + `specialization` (both required: keys from
`qualification-options.specialization_categories`; 422
`specialization_category_required|specialization_category_invalid|
specialization_required|specialization_invalid` — an unknown key, or a
specialization from another category, is refused), `institution`,
`completion_year`, optional `tenth_marks_percentage`. `branch` is set by
the server to the specialization's label (whatever the client sends is
replaced). `qualification-options` also returns
`specialization_categories: [{key, label, specializations: [{key, label}]}]`
— the fixed catalogue (`app/services/education/specializations.py`), the
same for every job. A draft saved before the catalogue existed loads with
both fields null and can't be submitted (422 `education_required`) until
they're chosen. The final `apply` builds the application from
the draft and refuses (422) a missing step (`background_required`,
`education_required`, `academic_document_required`,
`education_not_verified`) or (409 `education_recheck_required`) a
selection the job's changed JD no longer allows.

The full-form `apply` below is a recruitment program's.
`apply` needs `email_verification_token` (from `verify`), `full_name`,
`email`, `phone`, `date_of_birth`, `place_of_birth`, `languages` (1–15),
`candidate_type` (`FRESHER`|`EXPERIENCED`), `current_location`,
`preferred_location`, `qualification` and a `resume`. `full_name` has no
length limit. `years_experience`, `notice_period_days`, `immediate_joiner`,
`current_title` and `current_company` are optional. `EXPERIENCED` requires
`years_experience` and either `notice_period_days` or `immediate_joiner`; a
`FRESHER` is stored with 0 years and no notice period. `linkedin_url` and
`github_url` are optional, but when supplied must be http(s) on linkedin.com
/ github.com; `phone` is normalized to E.164.

Optional education fields: `tenth_marks_percentage` (0–100, at most two
decimals) and `tenth_marks_card` (file: PDF, PNG or JPG, checked by
extension *and* file signature, at most `MAX_MARKS_CARD_SIZE_MB`, default
5 MB; 400 `invalid_file_type` / `file_too_large` / `invalid_file`
otherwise, before the verification token is spent). The card is stored
through the resume storage abstraction (GridFS in production) and only
referenced from the candidate row; its location is never returned. A
returning candidate's new card replaces the old one (the old file is
deleted after the commit); applying without one keeps the stored card. A
submission that fails before it is committed deletes the card it stored.
The verified-email prefill (`existing_profile`) includes
`tenth_marks_percentage` but nothing about the stored card.

A person gets one profile and one self-service application per
organization, matched by email or normalized mobile number. A duplicate is
refused with 409 `already_registered` and nothing is created; an existing
profile is never updated or merged by an anonymous submission. The response
is `{id, job_title, candidate_email, confirmation_email_sent,
confirmation_email_status, careers_contact_email, submitted_at}`
(`confirmation_email_status`: `SENT`, `FAILED`, or `UNCERTAIN` when the email
service didn't confirm delivery in time; `confirmation_email_sent` is true
only for `SENT`), and it is the same whatever the AI
screening decided. It never includes a screening outcome, the internal
status, AI decision, score, skills or reasoning; any decision reaches the
candidate by email only. Errors: 422 `email_not_verified`, `otp_invalid`,
`otp_expired`, `otp_incorrect`; 429 `otp_locked`, `otp_resend_throttled`,
`otp_send_limit`, `rate_limited`; 409 `already_registered`. The full flow is
in `docs/recruitment-workflow.md` § 6. Campus drive links have the same three
endpoints under `/api/v1/public/campus-drive/{token}` (`docs/campus-hiring.md`
§ 3).

Only published (`status=OPEN`) jobs, minimal fields (title, department,
location, employment_type, description, requirements summary).

```
POST /api/v1/public/ai/chat        (JSON)   -- Sigvi, the public AI assistant
```
Anonymous, rate-limited, stateless: `{message, conversation_id?, history?,
organization_slug?}` -> `{conversation_id, message, sources[], jobs[]}`. Full
contract, limits and error codes in `docs/sigvi.md` § 3.

### Candidate
```
POST /api/v1/candidate/auth/register
POST /api/v1/candidate/auth/login
POST /api/v1/candidate/auth/refresh
POST /api/v1/candidate/auth/logout
GET  /api/v1/candidate/me
PATCH /api/v1/candidate/me
POST /api/v1/candidate/me/resume
GET  /api/v1/candidate/applications
POST /api/v1/candidate/jobs/{job_id}/apply
GET  /api/v1/candidate/applications/{application_id}
```
Application detail exposes a candidate-safe status view (current stage,
timestamps) — never raw internal `ApplicationStatusHistory.reason`,
recruiter notes, or AI evaluation evidence.

### Assessment (token-bearer, not session-based)
```
GET  /api/v1/assessment/invitations/{token}
POST /api/v1/assessment/invitations/{token}/start
POST /api/v1/assessment/invitations/{token}/answers
POST /api/v1/assessment/invitations/{token}/submit
```
`{token}` is the raw invitation token; the server looks it up by
`sha256(token)` against `assessment_invitations.token_hash`. See
`docs/assessment.md` and `docs/security.md` for the full token lifecycle.

### Recruiter
```
GET/POST      /api/v1/recruiter/jobs
GET/PATCH     /api/v1/recruiter/jobs/{job_id}
GET/POST      /api/v1/recruiter/candidates                          (GET rows also carry `skills`: the labels extracted from
                                                                         the candidate's current resume, [] when none.
                                                                         GET ?q=&page=&page_size= — see "Candidates list" below)
GET/PATCH     /api/v1/recruiter/candidates/{candidate_id}
POST          /api/v1/recruiter/candidates/{candidate_id}/delete       (candidate.delete; {reason} required. PERMANENTLY
                                                                         deletes the candidate, every application and all
                                                                         related data/files -> 200 {candidate_id,
                                                                         candidate_deleted: true, deleted_application_ids};
                                                                         404 unknown/other tenant; 409 `program_records_exist`
                                                                         with error.data.programs [{program_id, program_title,
                                                                         application_id, record_types}] — see
                                                                         docs/recruitment-workflow.md § 7)
GET           /api/v1/recruiter/candidates/{candidate_id}/history      (candidate.read + screening.read; every application,
                                                                         original flagged, screenings, timeline; 404 across tenants)
POST          /api/v1/recruiter/candidates/{candidate_id}/job-matches  (application.create; {job_id, reason?} -> 201 new HR_MATCH
                                                                         application; 409 if already matched; 404 across tenants)
POST          /api/v1/recruiter/candidates/{candidate_id}/applications (application.create; multipart: job_id, resume,
                                                                         run_screening=true -> 201 RECRUITER_ADDED application
                                                                         + AI screening run; fills the resume in on an existing
                                                                         resume-less application for that role instead of
                                                                         duplicating it)
GET           /api/v1/recruiter/candidates/{candidate_id}/reapply-status (candidate.read; when the candidate may self-apply
                                                                         again, plus any open HR grant)
GET           /api/v1/recruiter/candidates/reapply-search?q= (candidate.reapply.grant; active candidates whose name or
                                                                         email contains q, or whose mobile contains q's digits
                                                                         (max 20), each with its reapply-window standing)
POST          /api/v1/recruiter/candidates/{candidate_id}/grant-reapply (candidate.reapply.grant; clears the candidate's
                                                                         self-service applications and their data so the same
                                                                         email + mobile can apply afresh -> 200
                                                                         {candidate_id, full_name, email,
                                                                         cleared_application_count}; 404 unknown/other tenant/
                                                                         deleted; 409 `reapply_not_restricted` if nothing to lift)
GET           /api/v1/recruiter/applications                  (application.read; searched, filtered, sorted and paged
                                                                in the database — see "Applications list" below. Each
                                                                row has `applied_at` (timestamptz, ISO 8601 with offset)
                                                                and the submission details: `submission_location_status`,
                                                                `submission_city/state/country`, approximate
                                                                `submission_latitude/longitude` (IP-derived) and
                                                                `submission_system_info` — never an IP address —
                                                                security.md § 6b)
POST          /api/v1/recruiter/applications/resume-export/preview  (application.resume.export; counts for a bulk
                                                                resume download — see "Bulk resume download" below)
POST          /api/v1/recruiter/applications/resume-export    (application.resume.export; the bulk download itself:
                                                                one resume as itself, several as a streamed ZIP)
GET/PATCH     /api/v1/recruiter/applications/{application_id}
POST          /api/v1/recruiter/applications/{application_id}/delete   (application.delete; {reason} required. PERMANENTLY
                                                                         deletes the application; when it was the candidate's
                                                                         only one the candidate goes too -> 200 {candidate_id,
                                                                         candidate_deleted, deleted_application_ids}; 404
                                                                         unknown/other tenant; 409 `program_records_exist`)
POST          /api/v1/recruiter/applications/{application_id}/status
POST          /api/v1/recruiter/applications/{application_id}/ai-override  (application.status.change; {reason} required;
                                                                             AI_SCREENED_OUT -> UNDER_REVIEW, else 409)
GET           /api/v1/recruiter/applications/{application_id}/education  (screening.read; the academic document's metadata,
                                                                 the candidate's education, `highest_qualification` /
                                                                 `specialization_category` / `specialization` (labels; null
                                                                 for older applications), `job_fields_of_study`,
                                                                 `job_field_mandatory`, `matched_field_of_study`,
                                                                 `eligibility_review_reasons` (as recorded at submission;
                                                                 empty for older ones), `eligibility_review_required`
                                                                 and every AI consistency check, each with the
                                                                 `selected_*` selections it was run against)
GET           /api/v1/recruiter/applications/{application_id}/education/document  (application.read; download)
GET           /api/v1/recruiter/applications/{application_id}/documents  (application.read; the education documents —
                                                                 `academic-document` and the optional `tenth-marks-card`:
                                                                 label, filename, type, size, `uploaded`, `available`;
                                                                 metadata only, never a storage path or URL)
GET           /api/v1/recruiter/applications/{application_id}/documents/{kind}  (application.read; streams one, same
                                                                 mechanism as the resume download; 404 when not uploaded
                                                                 or missing from storage, 422 for an unknown kind)
POST          /api/v1/recruiter/applications/{application_id}/screening-runs
GET           /api/v1/recruiter/applications/{application_id}/screening-runs
POST          /api/v1/recruiter/applications/{application_id}/notes
GET/POST      /api/v1/recruiter/assessments
GET/POST      /api/v1/recruiter/assessments/{assessment_id}/questions
POST          /api/v1/recruiter/applications/{application_id}/assessment-invitations
POST          /api/v1/recruiter/assessment-invitations/{invitation_id}/resend
GET/POST      /api/v1/recruiter/campus-drives
POST          /api/v1/recruiter/campus-drives/{drive_id}/candidates
POST          /api/v1/recruiter/campus-drives/{drive_id}/assessment-invitations:bulk
GET           /api/v1/recruiter/reports/funnel
GET           /api/v1/recruiter/reports/campus/{drive_id}
GET           /api/v1/recruiter/admin-messages/unread-count  (Talk to Admin; counts whichever side the caller is on)
GET/POST      /api/v1/recruiter/admin-messages/mine           (admin_message.send; the caller's own thread with the
                                                                organization's admins — no conversation id is accepted)
POST          /api/v1/recruiter/admin-messages/mine/read
GET           /api/v1/recruiter/admin-messages/conversations  (admin_message.manage; the admin inbox, own organization only)
GET           /api/v1/recruiter/admin-messages/conversations/{conversation_id}
POST          /api/v1/recruiter/admin-messages/conversations/{conversation_id}/messages
POST          /api/v1/recruiter/admin-messages/conversations/{conversation_id}/read
GET/POST      /api/v1/recruiter/users
DELETE        /api/v1/recruiter/users/{user_id}               (user.manage_admins, ORG_ADMIN; 204. Deactivated accounts
                                                                only: 409 user_active if active, 409 user_has_history if
                                                                the account authored jobs/assessments/campus drives/
                                                                employee records/notes/calendar events (data.authored
                                                                has the counts), 403 cannot_delete_self / last_org_admin,
                                                                404 for another tenant's or an unknown user)
POST          /api/v1/recruiter/users/{user_id}/password      (user.manage_admins, ORG_ADMIN; {new_password}, 10-128 chars;
                                                                204, never returns a password. Team members only: 403
                                                                org_admin_password for any Org Admin account incl. one's
                                                                own, 404 for another tenant's user or a Super Admin. Revokes
                                                                every refresh token of the account; USER_PASSWORD_RESET
                                                                activity)
GET           /api/v1/recruiter/auth/me                       (includes organization_name)
GET           /api/v1/recruiter/activities                    (activity.read, ORG_ADMIN)
GET           /api/v1/recruiter/activities/count              (activity.read, ORG_ADMIN; the org's total)
DELETE        /api/v1/recruiter/activities/{activity_id}      (activity.delete, ORG_ADMIN; 404 across tenants)
DELETE        /api/v1/recruiter/activities/bulk               (activity.delete; body {"activity_ids": [...]} max 500;
                                                                returns {"deleted": n} — only rows of the caller's org)
DELETE        /api/v1/recruiter/activities/all                (activity.delete; body {"confirm": true} required;
                                                                deletes every entry of the caller's own org)
GET           /api/v1/recruiter/notifications                 (any signed-in org user; the caller's own UNREAD in-app
                                                                notifications, newest first, `limit` 1-50 default 20;
                                                                SUPER_ADMIN -> 403)
POST          /api/v1/recruiter/notifications/read            (body {"ids": [...]} max 100; acknowledges only the
                                                                caller's own unread rows, returns {"updated": n};
                                                                idempotent, foreign/unknown ids are ignored)
GET           /api/v1/recruiter/email-templates               (application.email.send; each template lists `fields`
                                                                for an application email and `general_fields` — null
                                                                when it needs an application — for a general email)
POST          /api/v1/recruiter/email/compose                 (general email, no application; nothing sent)
POST          /api/v1/recruiter/email/preview                 (draft + to/cc/bcc; nothing sent)
POST          /api/v1/recruiter/email/send                    (general email to typed addresses: 1-10 in each of
                                                                to/cc/bcc, 20 total, validated & de-duplicated;
                                                                same 422/503/502/504 errors as application send)
POST          /api/v1/recruiter/applications/{application_id}/email/compose   (load a template; nothing sent)
POST          /api/v1/recruiter/applications/{application_id}/email/preview   (render the draft; nothing sent)
POST          /api/v1/recruiter/applications/{application_id}/email/send      (the only way a candidate is emailed;
                                                                                422 unresolved_placeholders /
                                                                                503 email_not_configured / 502 email_delivery_failed /
                                                                                504 email_delivery_uncertain — may or may not have been sent)
```
### Applications list (`GET /api/v1/recruiter/applications`)

One endpoint serves the Applications page, a Campus Drive's "Candidates in this
drive" (`campus_drive_id`), a candidate's own applications (`candidate_id`) and
reports. Everything is decided server-side; paging is applied **after**
filtering. The body is a plain list; the number of matches ignoring paging is
in the **`X-Total-Count`** response header (exposed through CORS).

| Parameter | Meaning |
|---|---|
| `q` | Up to 5 words (max 100 chars); **every** word must match the candidate's name, email or phone (digits-only comparison, so `98765 43210` finds `+91 98765-43210`) **or** the job title. `%` and `_` are literal. |
| `job_id`, `status`, `source`, `campus_drive_id`, `candidate_id` | Exact matches. `status` and `source` are enums (`source`: `PORTAL`, `RECRUITER_ADDED`, `CAMPUS_IMPORT`, `REFERRAL`, `OTHER`, `HR_MATCH`; `status` includes `AI_SCREENED_OUT`); unknown values are a 422. |
| `candidate_type` | `FRESHER` / `EXPERIENCED`. |
| `current_title`, `current_company`, `location` (current), `preferred_location`, `qualification` | Case-insensitive "contains" (max 255). |
| `min_experience`, `max_experience` | Years, 0–80, inclusive. Candidates with no experience recorded never match a bound. `min > max` is a 422. |
| `max_notice_period_days` | "Up to N days", 0–365. Candidates with no notice period recorded don't match. |
| `immediate_joiner` | `true` / `false`. |
| `applied_from`, `applied_to` | `YYYY-MM-DD`, whole days in **UTC**, both ends inclusive. `from > to` is a 422. |
| `sort_by`, `sort_dir` | `created_at` (default) / `applied_at` / `candidate_name` / `job_title` / `status` (pipeline order, not alphabetical); `asc` / `desc` (default `desc`). Ties are broken by id, so pages never repeat or skip rows. |
| `limit`, `offset` | `limit` 1–100; **omitted = every match** (internal callers such as reports rely on it). `offset` ≥ 0. |

All filters combine with AND. Deleted applications (and applications of
candidates archived by the earlier soft-delete) are never returned. Rows
also carry `candidate_phone`. Results are always scoped to the caller's
organization (query + RLS).

### Candidates list (`GET /api/v1/recruiter/candidates`)

`GET /api/v1/recruiter/candidates` (candidate.read) searches and pages in the
database, newest first (`created_at` desc, then `id`, so pages never repeat
or skip anyone). Deleted candidates and other organizations' candidates are
never listed or counted.

- `q` (≤ 100 chars): words matched case-insensitively against name, email,
  phone (also by digits, ignoring spacing/punctuation), current title,
  company, location and resume skills; **every** word must match (the first
  5 words are used). `%` and `_` are literal.
- `page` (≥ 1) and/or `page_size` (1–100, default 10): the response is one
  page, `{items, total, page, page_size}`, where `total` counts every
  candidate matching `q`. A page past the end has no items (same `total`).
  Only that page's rows and skills are loaded.
- Without `page` and `page_size` the body is the plain array of every match,
  unchanged for the candidate pickers (Applications, Notes, Calendar, AI
  workspace) that need the full list.

### Bulk resume download (`POST /api/v1/recruiter/applications/resume-export[/preview]`)

The preview counts what a selection would download; the download sends it.
Both need **`application.resume.export`** (ORG_ADMIN and RECRUITER only —
HIRING_MANAGER and INTERVIEWER keep the single-resume download through
`application.read`, but not bulk export). Both take the same body.

The body names a selection, either specific applications or the Applications
list's filters (never both; unknown fields are a 422):

```json
{"selection": {"mode": "ids", "application_ids": ["3f1c…", "9a2e…"]}}
{"selection": {"mode": "filters", "timezone": "Asia/Kolkata",
               "filters": {"job_id": "…", "status": "SHORTLISTED",
                           "applied_from": "2026-12-08", "applied_to": "2026-12-14"}}}
```

- `ids`: 1–1000 IDs; duplicates count once. IDs that aren't this
  organization's live applications simply don't match (no 404, nothing
  revealed).
- `filters`: the list's filters above, same names and bounds (`q`, `job_id`,
  `status`, `source`, …), minus `exclude_application_ids` (up to 1000 —
  rows unticked after "select all matching"). `applied_from` / `applied_to` are whole days in
  `timezone` — an exact IANA name, default `UTC` — so a browser's "Today"
  is the recruiter's own day. The list's own date filter stays UTC. An
  unknown timezone (`invalid_timezone`) or `from > to` is a 422.

Selection uses the list's own conditions (organization, deleted
applications and archived candidates excluded), with the organization also
required of the resume rows — the query, not only RLS. Response:

```json
{"matching_applications": 42, "resumes_available": 39, "resumes_missing": 3,
 "total_size_bytes": 18734512, "limits": {"max_files": 100, "max_bytes": 262144000},
 "exceeds_file_limit": false, "exceeds_size_limit": false, "exceeds_limits": false,
 "delivery": "zip"}
```

`delivery` is `single` (one resume, its original format), `zip` (several) or
`none`. Counts come from resume metadata only; no file is opened, so a file
missing from storage is only found when downloaded. Limits:
`RESUME_EXPORT_MAX_FILES` (default 100) and `RESUME_EXPORT_MAX_BYTES`
(default 250 MB).

**The download** resolves the selection again — a preview that went stale
can't widen it — and applies the limits to it as it stands now:

- One resume → `200` with its own content type and bytes.
- Several → `200 application/zip`, built while it is sent: one resume read
  at a time (never past its recorded size; at most one upload held in
  memory), stored uncompressed, plus `_download_report.csv` listing every
  application — included, no resume uploaded, file missing from storage,
  damaged (size differs from the upload) or unreadable. A file that can't
  be read is left out and reported; the rest still download. Report cells
  that start with `= + - @` are prefixed with `'` so spreadsheets don't run
  them.
- Names: `Candidate_Name_Job_Title_<first 8 of the application id>.<ext>` —
  no path separators, control/reserved characters or `..`; duplicates get
  `_2`, `_3`; the extension is the upload's when it is a resume type,
  else from the content type. The ZIP is `resumes_YYYY-MM-DD_HHMM.zip`.
  `Content-Disposition` carries an ASCII `filename` and the exact UTF-8
  `filename*`.
- Headers `X-Export-File-Count` and `X-Export-Missing-Count` (exposed
  through CORS with `Content-Disposition`).
- Errors: 404 `no_resumes`; 404 `resume_file_unavailable` (the only resume's
  file can't be read); 422 `export_too_large`; 429 `export_in_progress`
  (the user already has a download running) or `export_busy` (more than 2
  running on this server process).
- Each download is recorded in the activity log as `RESUMES_EXPORTED` (who,
  how many, total size, how they were selected) — never file contents or
  storage locations. Storage IDs and paths never reach the browser.

Added with campus institutions, the question bank and programs (details
in the linked docs):

```
/api/v1/recruiter/institutions[/{id}]                         -- docs/campus-hiring.md § 1a
/api/v1/recruiter/campus-drives/report, /{id}/verifications, /{id}/roster   -- § 3a, § 5
/api/v1/recruiter/applications?campus_drive_id=&institution_id=
/api/v1/recruiter/question-bank/{categories,tags,questions}   -- docs/assessment.md § 10
/api/v1/recruiter/assessments/{id}/status | /{id}/preview | /pending-review
/api/v1/recruiter/assessments/attempts/{invitation_id}/review | /grades     -- § 6
/api/v1/recruiter/programs[/{id}] , /{id}/status, /{id}/report, /{id}/enrollments[/{eid}/<action>]  -- docs/programs.md
    <action>: eligibility, affiliation, invite-assessment, interview-completed, scholarship-eligibility,
              funding-proposals[/{rev}/decision|/withdraw], funding-acceptance, fee-obligation,
              fee-payments[/{id}/void], disbursements[/{id}], training, milestones[/{id}],
              employment-review, offer, joining, agreement[/document], bond,
              internship, internship/status, internship/extension           -- § 5f
/api/v1/recruiter/programs/{id}/versions                      -- configuration history, § 2a
/api/v1/recruiter/programs/funding-preview                    -- authoritative fee split, nothing saved
GET|PUT /api/v1/recruiter/program-settings                    -- organization defaults, § 1a (PUT: program.settings.manage)
/api/v1/recruiter/scholarships[/{id}], /{id}/status, /{id}/applications[/{app_id}[/resume|/status|/permanent]], /applications/{app_id}  -- docs/scholarships.md § 7
/api/v1/recruiter/applications/{id}/interviews[/{interview_id}/outcome|/close]   -- docs/recruitment-workflow.md § 2a
```

All resolve `organization_id` from the authenticated principal — never from
a path/query/body parameter — and enforce the specific permission for the
action via a dependency (e.g. `require_permission("application.status.change")`).

### Admin
```
GET/POST /api/v1/admin/organizations
PATCH    /api/v1/admin/organizations/{org_id}      (SUPER_ADMIN; {careers_contact_email} — null or "" un-publishes it)
GET      /api/v1/admin/organizations/{org_id}/admins                    (SUPER_ADMIN; the org's ORG_ADMIN accounts, no password data)
POST     /api/v1/admin/organizations/{org_id}/admins/{user_id}/password (SUPER_ADMIN; {new_password}, 10-128 chars; 204.
                                                                         404 unless user_id is an ORG_ADMIN of org_id.
                                                                         Revokes the admin's refresh tokens;
                                                                         USER_PASSWORD_RESET activity in that org)
POST     /api/v1/admin/account/password            (SUPER_ADMIN; own password: {current_password, new_password}; 204.
                                                    422 invalid_current_password / password_unchanged. Revokes every
                                                    refresh token of the account, so it signs in again)
```

The Super Admin Platform Control Center endpoints (overview, organization
directory/status, candidate lifecycle, reapply permissions, legacy candidate
recovery, runtime settings, users and roles, platform audit,
database/storage/backup/job/email diagnostics) are listed in [`control-center.md`](control-center.md) § 6.
Unlike the tenant API, organization-scoped admin endpoints take the
organization in the path and run under that tenant's RLS context.

The Org Admin's initial password is the existing `admin_password` field of
`POST /api/v1/admin/organizations`; team members' initial passwords are the
existing `password` field of `POST /api/v1/recruiter/users`.


## 3. Conventions

- **Errors**: consistent envelope —
  `{"error": {"code": "...", "message": "...", "request_id": "..."}}` with
  the correct HTTP status. No internal exception messages or stack traces in
  the body; those go to structured logs keyed by `request_id`.
- **Pagination**: cursor or offset/limit (finalized in Phase 3 when the first
  list endpoints ship), consistent shape:
  `{"items": [...], "total": N, "next_cursor": "..."}`.
- **Validation**: every request/response is a Pydantic model; no raw `dict`
  bodies.
- **HTTP status codes**: `201` on resource creation, `204` on
  no-content-success (e.g. delete), `409` on conflict (e.g. duplicate
  application), `422` on validation error (FastAPI default), `403` vs `404`
  chosen deliberately for cross-tenant access attempts (see
  `docs/security.md` — default to `404` for resources outside the caller's
  tenant, to avoid confirming existence).
- **Idempotency**: bulk operations (e.g. bulk assessment invitation send)
  accept a client-supplied idempotency key to make retries safe.
