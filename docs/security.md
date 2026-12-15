# Security Model

Status: Implemented — Argon2id password hashing, JWT access tokens, hashed
opaque refresh tokens with rotation/reuse detection, two-layer tenant
isolation (application-scoped queries + Postgres RLS, `app/db/rls.py`),
and hashed opaque tokens for assessment invitations (same pattern as
refresh tokens) all exist in code today, not just as a plan. This document
was the checklist that build was measured against; it has not been audited
end-to-end for a production/external deployment (see CLAUDE.md's "local
development demo" framing) — treat it as accurate for what's implemented,
not as a completed hardening sign-off.

## 1. Authentication

- **Password hashing: Argon2id** (`argon2-cffi`), never bcrypt for this
  project. Parameters (memory cost, iterations, parallelism) chosen per
  OWASP current guidance and set in `core/security.py`, not hardcoded inline
  at each call site.
- Two independent principal types — **User** (staff) and **Candidate** —
  each with their own login endpoint, JWT signing audience, and refresh
  token table. A token issued for one can never authenticate as the other,
  even if a route-level check were accidentally omitted, because the JWT
  `aud` claim is verified centrally in the auth dependency.
- Access tokens: short-lived JWT (~15 min), signed with a server-held secret
  (or asymmetric key — finalized in Phase 2), carrying `sub`, `aud`, `org_id`
  (for users; candidates carry their own `org_id` too, per the tenant-scoped
  candidate decision), and role claims.
- Refresh tokens: opaque random value, only the hash is stored
  (`user_refresh_tokens.token_hash` / `candidate_refresh_tokens.token_hash`),
  delivered as `httpOnly; Secure` cookies (`SameSite=None` in production
  because frontend and API are on different sites, `Lax` locally) — never
  accessible to frontend JS, never put in `localStorage`. Because
  `SameSite=None` cookies are sent on cross-site requests, the CORS allow-list
  (`CORS_ALLOW_ORIGINS`) must name the exact frontend origin, and browsers that
  block third-party cookies outright (e.g. Safari) will still break the silent
  refresh unless the API is served from the same site as the frontend. Rotated on every refresh;
  reuse of an already-rotated token revokes the entire token family
  (indicates token theft).
- **Assessment invitation tokens are a third mechanism**, deliberately not a
  login session — see § 5.

## 2. Authorization

- Every recruiter-facing endpoint requires both: (a) a valid permission for
  the action (`require_permission("...")`, resolved via the RBAC tables in
  `docs/database.md` § 3.1), and (b) that the specific resource being
  touched belongs to the caller's `organization_id`. Missing either is a
  failure, not a warning.
- Candidate endpoints only ever operate on `current_candidate.id`-owned
  resources — there is no "candidate views another candidate's application"
  code path, not even behind a permission check.
- Cross-tenant access to an existing resource returns **404**, not 403 —
  this avoids confirming to an unauthorized caller that a resource with that
  ID exists in another tenant.
- Frontend route guards and conditional rendering are UX only. Every
  decision they make is re-checked server-side; this is treated as a
  correctness requirement, not a suggestion (see `CLAUDE.md` § 2).

## 3. Tenant isolation

Defense in depth, per `docs/architecture.md` § 3:

1. Application-layer: `organization_id` required in every tenant-scoped
   service/repository call, sourced only from the authenticated principal.
2. Database-layer: Postgres Row-Level Security on every tenant-owned table,
   keyed to a per-request `SET LOCAL app.current_org_id`.
3. Explicit isolation tests from Phase 2 onward: for every tenant-owned
   resource type, a test asserting "Tenant A's token cannot read/write
   Tenant B's row," run as part of the standard test suite, not a one-off
   manual check.

## 4. Secrets & configuration

- All secrets (DB credentials, JWT signing key, email provider keys, AI
  provider keys) come from environment variables via `pydantic-settings`,
  never hardcoded, never committed. `.env` is gitignored; `.env.example`
  documents required variables with placeholder values only.
- No secret is ever logged, including in error/debug logs. Log redaction is
  applied to known-sensitive field names.

## 5. Assessment invitation security

- Token is a high-entropy random value (≥ 256 bits), generated server-side,
  shown to the candidate exactly once (in the invitation email link, which is issued when the recruiter sends the invitation).
- The database stores only `sha256(token)` (`token_hash`) — a leaked
  database backup does not expose usable tokens.
- Tokens expire (`expires_at`); expired-token access returns a generic
  "invitation no longer valid" response, not a detailed reason.
- `max_attempts` bounds how many `CandidateAttempt`s a single invitation can
  spawn; exceeding it is rejected.
- Every state transition (`SENT → OPENED → STARTED → SUBMITTED`, plus
  `CANCELLED`/`EXPIRED`) is written to `AuditLog` with actor context.
- Token values themselves are never written to `AuditLog` or application
  logs — only the invitation `id` and resulting status.
- No sequential/predictable ID is ever used as an authorization check —
  knowing an `assessment_invitations.id` (a UUID, and not accepted as a URL
  parameter for the candidate-facing endpoints anyway) is not sufficient;
  only possession of the raw token is.

### 5a. Candidate email verification (anonymous apply flow)

Flow and settings are in `docs/recruitment-workflow.md` § 6. The security
properties, all implemented in `app/services/email_verification_service.py`:

- **Secrets at rest:** a 6-digit code has only a million possible values,
  so a plain hash could be brute-forced offline. The code is therefore stored
  only as an HMAC-SHA256 keyed with the server secret. The verification
  token (an opaque bearer token, like the assessment tokens above) is stored
  only as its SHA-256. Neither is logged.
- **Guessing and flooding:** a code has a limited number of wrong attempts,
  and the counter is committed before the error is returned, so a rolled-back
  request can't reset it. Codes expire. Each email address has a resend
  cooldown and an hourly send cap, stored in the database so they hold across
  instances. Per-IP budgets sit in front of that.
- **Token binding:** a token only proves ownership of one email address at
  one organization. The same email's token from another organization, or a
  token presented with a different email, is rejected (422
  `email_not_verified`). It's single-use, and a submission blocked as a
  duplicate also uses it up, so it can't be replayed to test which mobile
  numbers are registered.
- **No enumeration before proof:** asking for a code never reveals whether
  an address has a profile. "Already registered" is only said once the
  caller has proven they own the address, and even then it never says which
  detail matched.
- **Tenant isolation:** `email_verifications` is tenant-scoped with the
  standard forced RLS policy. The organization is resolved from the public
  slug or drive token, and the tenant context is set before any query.
- **Codes are isolated by purpose** (`email_verification_purpose`):
  CANDIDATE_APPLICATION (careers, campus and programs, unchanged),
  SCHOLARSHIP_APPLICATION and SCHOLARSHIP_STATUS_LINK. Each purpose has its
  own row per organization and address, so one flow's code never cancels
  or stands in for another's.
- **Scholarships** (`docs/scholarships.md`) use the same verification flow.
  An applicant hears "already applied", or that a deleted profile needs
  permission, only after proving the address. A refused identity conflict
  spends the token. The private status link stores only a SHA-256 hash of
  its token. Replacing a lost link requires a verified code; until the
  code is verified, the old link keeps working. `scholarships` and
  `scholarship_applications` use the standard forced RLS policy.
- **Known limitation:** the per-email hourly send cap stops inbox flooding,
  but it also means a third party can use up a victim's cap and delay that
  person's application by up to an hour. Changing this needs a product
  decision, for example relaxing the cap for a sender who can prove they own
  the address.

## 6. Input & file handling

- All request bodies validated via Pydantic — type, length, and format
  constraints declared on the schema, not checked ad hoc in handlers.
- Resume uploads: allow-listed content types (PDF/DOC/DOCX initially),
  server-side size limit, and content sniffing (not just trusting the
  client-supplied `Content-Type`) before accepting a file. Files are named
  by a generated storage key, never the client-supplied filename, and served
  back only through an authenticated download endpoint — never a raw
  filesystem/public URL.
- SQL injection: SQLAlchemy parameterized queries everywhere; no
  string-built SQL.
- XSS: React escapes by default; any place rendering user-supplied HTML
  (none planned) would require explicit sanitization — avoided by design
  (rich text fields, if ever added, render as sanitized markdown, not raw
  HTML).
- CORS: explicit allow-list of frontend origins per environment, not `*`.
- Rate limiting: applied first to unauthenticated/high-abuse-risk endpoints
  (login, register, assessment token lookup) in Phase 2/7; general API rate
  limiting considered in Phase 12 if needed. The anonymous candidate-intake
  endpoints (code request, code verify, apply) have per-IP budgets
  (`PUBLIC_*_LIMIT_PER_WINDOW`) on top of the database-backed per-email
  limits in § 5a.
- Apply-flow drafts: every draft request carries the email verification
  token and is checked with `require_verified_token` (organization + email
  bound, unexpired, unspent). The draft is looked up by that verified email,
  never by an id the client supplies. The education outcome is computed and
  stored server-side only, and the client can't set it. Submission
  re-validates every step from the draft. An academic document (PDF/PNG/
  JPG, extension *and* magic bytes, size-capped) is stored through the
  storage abstraction. Its path is never returned, and only staff with
  `application.read` can download it. The AI check sends that document to
  the configured AI provider (Gemini; Groq receives only a PDF's text
  layer), the same data-handling boundary as resumes. The candidate is
  shown a message composed from structured fields, never the model's
  output, prompt, provider or the document's extracted text. Per-IP budgets
  cover draft calls (`PUBLIC_DRAFT_LIMIT_PER_WINDOW`) and uploads/checks
  (`PUBLIC_DOCUMENT_CHECK_LIMIT_PER_WINDOW`); checks per draft are capped
  (`MAX_EDUCATION_CHECKS_PER_DRAFT`). Expired drafts and their documents
  are purged (`purge-expired-drafts`).
- Candidate identity fields: mobile numbers are parsed and normalized to
  E.164 with `phonenumbers` (`app/core/phone.py`), not with hand-written
  rules. A self-service full name must contain letters and no digits or
  markup characters. Date of birth must be in the past and give an age from 16 to 100.
  Languages must be real names (1–15 of them), and URLs are validated.

### 6b. Application submission location

The careers-site, campus-drive and recruitment-program application forms can
record the **city** a candidate submitted an application from
(`frontend/src/features/careers/apply/submissionLocation.ts`,
`app/services/application_location_service.py`). Scholarship applications,
the logged-in candidate portal, and staff-created or imported applications
don't collect it. Their location stays NULL ("not recorded").

**What is collected.** The city name and the outcome (`submission_location_source`).
No other place level (district, state, country), street, postcode, IP
address or coordinate is stored.

**Consent.**
- Before anything is requested, the review step explains the purpose: "Allow
  us to identify your approximate city to help us understand application
  locations. Your precise location will not be displayed to recruiters."
- The browser's geolocation prompt appears only after the candidate presses
  "Share my location". Nothing is requested on page load.
- "Not now", withdrawing ("Don't share"), refusing the prompt, an
  unsupported browser, an insecure page, a timeout or a failed city lookup
  all leave the submit button enabled. Each is recorded as its own outcome:
  `NOT_SHARED`, `PERMISSION_DENIED`, `UNAVAILABLE` or `GEOCODING_FAILED`.
  `BROWSER_GPS` means the city was identified.

**City resolution happens in the candidate's browser.**
- The browser asks for coarse accuracy (`enableHighAccuracy: false`) and
  immediately calls BigDataCloud's free client-side reverse geocoding
  (`https://api.bigdatacloud.net/data/reverse-geocode-client`). It needs no
  API key, account or contact address. Its fair-use policy requires the
  call to come from the device that obtained the position with the user's
  permission, and forbids sending coordinates to a server first. Calling it
  from our backend is refused (HTTP 402), so the backend has no
  reverse-geocoding code or configuration.
- Only `latitude`, `longitude` and `localityLanguage=en` are sent, without
  cookies or a referrer. BigDataCloud also sees the candidate's IP address,
  as with any request. It states that it uses the coordinate/IP pairing
  anonymously to improve its IP geolocation and doesn't link it to
  individuals. Its pages don't state a retention period.
- Only the response's `city` is read. An empty city (common in rural
  areas) is never replaced by the locality, district or state. It becomes
  `GEOCODING_FAILED`, as do a failed, refused or timed-out (8 s) lookup and
  a name that isn't a valid city name.
- The lookup is never made without coordinates, because BigDataCloud would
  then fall back to IP geolocation. There is no IP-based location anywhere.

**Coordinates never leave the candidate's device except to that lookup.**
- They exist only inside `requestSubmissionLocation` and are discarded
  once the city is known. They are not kept in React state, localStorage or
  sessionStorage.
- The submit request carries only `location_source` and, for `BROWSER_GPS`,
  `location_city`. The backend has no coordinate fields: any it receives
  are ignored, never read. There are no coordinate columns, and coordinates
  are not logged, audited or returned by any API.
- The server re-validates the city (letters with their combining marks,
  digits, spaces and `.,'’()-`, at most 120 characters) and requires it
  exactly with `BROWSER_GPS`. Validation errors don't echo submitted
  values.

**Who sees what.**
- The location is stored per application (`applications.submission_*`),
  never on `candidates`. The candidate's profile `location`, where they say
  they live, is never changed by it.
- Recruiters with `application.read` see one value in both the Applications
  table's "Submitted from" column and the detail page's "Submitted from"
  card: the city; "Not shared" (`NOT_SHARED`, `PERMISSION_DENIED`);
  "Unavailable" (`UNAVAILABLE`); or "Not available" (`GEOCODING_FAILED`).
  The table shows `—` when nothing was recorded, and the card is then not
  shown.
- The API exposes `submission_location_source` and `submission_city` only.
- The earlier `application.location.read` permission and coordinate endpoint
  were removed (migration `8e2f3a4b5c6d`).

**Tenant isolation and retention.** The columns live on `applications`, so
the existing `organization_id` scoping and RLS policy cover them. They have no
separate retention period: they are kept and deleted with the application
(candidate/application deletion and reapply clearing remove them with the
row).

**Content Security Policy.** None is set yet
(`deploy/vps/nginx/snippets/zphirex-security-headers.conf`). Adding one later
must allow `connect-src https://api.bigdatacloud.net`, or every lookup will
fail as `GEOCODING_FAILED`, without blocking submissions.

## 7. Data exposure boundaries

- Public API: job listing/detail fields only — no candidate data, no
  recruiter data, no counts that reveal pipeline volume.
- Candidate API: own data only; application status is a candidate-safe
  projection of the internal workflow state (see `docs/recruitment-workflow.md`),
  never raw recruiter notes or AI evaluation evidence.
- Recruiter API: tenant-scoped only; role/permission-gated within the
  tenant (e.g. an `INTERVIEWER` role is not expected to see compensation
  fields or other interviewers' private notes once that distinction is
  built — tracked as a future permission granularity, not implemented in
  Phase 2's initial role set).
- Bulk resume export (`/api/v1/recruiter/applications/resume-export[/preview]`)
  needs `application.resume.export`, held by ORG_ADMIN and RECRUITER only
  (migration `1b63956d7ae1`). A selection is resolved with an explicit
  organization condition on applications *and* resumes, on top of RLS;
  another organization's IDs never match. Files are read server-side
  through the storage abstraction; GridFS IDs, storage paths and storage
  URLs never reach the browser, and ZIP entry names are sanitized (no
  separators, `..` or control characters). Limits (100 files / 250 MB by
  default), one download per user and two per process keep a small server
  responsive. Every download is written to the activity log.
- Team management (`/api/v1/recruiter/users`, `/departments`, `/employees`):
  `user.read`/`user.create`/`user.update`, `department.manage` and
  `employee.manage` are held by `ORG_ADMIN` and by HR, which is the
  `RECRUITER` role (migration `d7e8f9a0b1c2`). Anything that creates,
  promotes, demotes, deactivates or reactivates an `ORG_ADMIN`, or changes
  one's own role, additionally needs `user.manage_admins`. Only `ORG_ADMIN`
  holds that permission, and `app/services/user_service.py` enforces it, so
  team management can't escalate to admin. `HIRING_MANAGER` reads the
  department hierarchy only, and `INTERVIEWER` has no team access.
- Deleting a candidate or application (`POST .../candidates/{id}/delete`,
  `candidate.delete`; `POST .../applications/{id}/delete`, `application.delete`;
  ORG_ADMIN and RECRUITER) is permanent. Every statement filters on the
  caller's `organization_id` on top of RLS, so another tenant's id is a 404
  and nothing of theirs is touched. The candidate row is locked for the
  duration, so concurrent deletes of one candidate's applications can't leave
  a candidate with none. Stored files are deleted only after the commit and
  only when no remaining row references them; a failed removal is logged with
  ids and the opaque storage location only, for a safe retry. Deleting a
  candidate keeps every Activity entry but redacts their name, email and
  mobile from the entries' text; the deletion entry names no one.
  Program enrollments with contractual/financial records block the deletion
  (409 `program_records_exist`). Details: docs/recruitment-workflow.md § 7
  (tests/test_candidate_deletion.py).
- Removing an employee who left (`POST /api/v1/recruiter/employees/{id}/delete`,
  `employee.manage`) is a soft delete: `deleted_at`, `deleted_by_user_id` and
  `deletion_reason` are set and the row is kept for history, but it drops out of
  every employee list, department count and the org chart. The caller can't
  remove the record linked to their own portal account, and a record linked to
  an `ORG_ADMIN` account needs `user.manage_admins`. Another tenant's employee
  is a 404. The linked portal login, if there is one, isn't touched; it's
  deactivated separately under Accounts.
- Deleting a team account (`DELETE /api/v1/recruiter/users/{id}`) needs
  `user.manage_admins` (`ORG_ADMIN` only) and works only on an account that is
  already deactivated. Never one's own account, never the organization's last
  `ORG_ADMIN`, never another tenant's user (404). The row is removed with a
  plain SQL `DELETE`, so the schema's foreign keys decide what happens to the
  account's data. These go with the login (`CASCADE`): role assignments,
  refresh tokens (every session ends; an old access token gets 401 because
  the user no longer exists), the account's own notification inbox, its
  calendar attendances, and its "Talk to Admin" thread. These stay, with the
  link cleared (`SET NULL`): activities (they keep the actor's name), status
  history, screening and matching runs, assessment invitations, `deleted_by`
  columns, notifications and messages it sent, and a linked employee record.
  An account that authored jobs, assessments, campus drives, employee
  records, notes or calendar events (`RESTRICT`) is refused with 409
  `user_has_history` and stays deactivated, so that history keeps its
  author. The deletion is recorded in Activities (`USER_DELETED`).
- Administrative password management (no self-service "forgot password",
  email or OTP recovery exists). Passwords are write-only: the new one is
  hashed with Argon2id under the same 10-128 character policy used at
  account creation, and no endpoint returns, logs or exposes a password or
  hash. An Org Admin (`user.manage_admins`) resets team members of their own
  organization only (`POST /api/v1/recruiter/users/{id}/password`) — never an
  `ORG_ADMIN` account, including their own (403 `org_admin_password`), and
  never another tenant's user or a Super Admin (404). The Super Admin resets
  an organization's Org Admins
  (`POST /api/v1/admin/organizations/{org}/admins/{id}/password`, 404 for any
  account that isn't an `ORG_ADMIN` of that org) and changes their own
  password with the current one (`POST /api/v1/admin/account/password`).
  Every change revokes all of the account's refresh tokens, so no session
  can be renewed; an access token already issued stays valid until its short
  expiry (`ACCESS_TOKEN_EXPIRE_MINUTES`). Resets are recorded in the
  organization's Activities (`USER_PASSWORD_RESET`); the Super Admin's own
  change has no tenant Activities trail, so it is written to the structured
  application log (account id only).
- Assessments: correct options, accepted answers, grading notes,
  explanations, per-answer marks and grader comments exist only in recruiter
  schemas. Candidate assessment responses (`app/schemas/public_assessment.py`)
  have no field for any of them, before, during or after an attempt, and the
  question bank's answer keys are separate tables
  (`docs/assessment.md` § 2, § 10). Draft tests and draft/archived bank
  questions are never reachable by a candidate; only published tests can be
  invited to.
- Question bank, institutions, programs: every id is resolved inside the
  caller's organization (explicit filter + RLS), so another organization's
  question, version, institution, assessment or program behaves exactly like
  an unknown id (404 / refused), including when referenced from a test,
  drive or program. Permissions: `question_bank.read/manage`,
  `assessment.grade`, `campus_drive.read/manage` (institutions, affiliation),
  `program.read/manage/finance.manage`, `program.employment.approve`,
  `interview.read/manage` (`docs/programs.md` § 7). Finance records (fee,
  contribution, payable, payments, terms snapshot) are omitted from
  responses for callers without `program.finance.manage`. Interview
  feedback is returned only to `interview.manage` holders and to the
  interviewer who wrote it.
- Separation of duties: nobody can verify their own campus affiliation
  (reviewer email = candidate email → 403); a funding proposal can't be
  approved by its proposer when the program requires independent approval
  (default), and nobody can decide funding on their own application;
  employment progression is decided only by `program.employment.approve`.
- Campus affiliation evidence (verification records, student lists) is
  recruiter-only (`campus_drive.read` to view, `.manage` to change); no proof
  documents are collected. Signed program agreements are stored through the
  storage abstraction; the path is never returned, and downloading needs
  `program.finance.manage`. No card or bank credentials are collected for
  program fees.
- Question import files (`docs/assessment.md` § 10a): size-, row-, page- and
  archive-size-bounded, content checked against the extension, parsed in
  memory, never stored or sent to an external service, staff-only.
- Error responses never include stack traces, ORM/SQL error text, or
  internal file paths — mapped to safe, generic messages with a
  `request_id` for support/log correlation.

## 8. Audit logging

- Append-only `audit_logs` table (see `docs/database.md` § 3.10). Application
  code has no update/delete path for this table.
  The implemented `activities` log is append-only too, except that deleting
  a candidate redacts that person's identifiers from its text (§ above).
- Logged: authentication events, job/candidate/application create & status
  changes, assessment invitation lifecycle, screening runs, AI evaluations,
  campus drive actions, user/role changes.
- As implemented today, the organization-visible trail is the `activities`
  table (`app/models/activity.py`), readable with `activity.read` and — since
  the ORG_ADMIN activity-delete feature — removable with `activity.delete`.
  Both permissions are ORG_ADMIN-only. `DELETE /api/v1/recruiter/activities/{id}`
  filters by the caller's own `organization_id` inside the DELETE statement (and
  RLS backs it up), so another tenant's id is a plain 404; each removal is
  written to the structured application log (actor, activity id, action) but is
  not itself re-recorded as an activity. The bulk endpoints
  (`DELETE .../activities/bulk` for a selection, `.../activities/all` for the
  whole organization, which also needs an explicit `{"confirm": true}`) apply
  the same `organization_id` filter inside one DELETE statement: ids from
  another tenant or already deleted match nothing and are not counted, the
  response reports the number of rows actually removed, and one concise log line
  (counts, actor, organization — no per-row records) is written per request.
  Recruiters and hiring managers get 403 on all of them.
- Outbound email is audited in the same table:
  `CANDIDATE_EMAIL_SENT/FAILED/UNCERTAIN` (application email),
  `GENERAL_EMAIL_SENT/FAILED/UNCERTAIN` (general email) and
  `CANDIDATE_WELCOME_EMAIL_SENT/FAILED/UNCERTAIN` record who sent which
  template with which subject to which addresses and whether it worked
  (`UNCERTAIN`: the email service didn't confirm delivery in time) — never the message body and never any email-provider configuration.
  The Resend API key and the SMTP password (`RESEND_API_KEY`, `SMTP_PASSWORD`,
  both `SecretStr`) are read only inside their provider at send time; failures
  log the HTTP status / Resend's error name or the exception type only, never
  a secret, the recipients' addresses, the subject or the body. SMTP is never
  used without encryption (`SMTP_USE_SSL` or `SMTP_USE_TLS`).
- Contact / Reply-To: the organization's recruitment contact only when it is a
  valid address and not on the retired `sigvitas.com` domain; otherwise the
  official `zpr@zodiacpatent.com` — never a staff member's login address.
- Never logged: passwords, raw tokens (access, refresh, or invitation),
  provider API keys, full request/response bodies of authentication
  endpoints.

### 8a. Platform audit and the Super Admin control center

Platform-level administration is audited separately in
`platform_audit_events` (append-only by database trigger): super admin
sign-in (and failed sign-in), organization selection and suspension,
runtime-setting changes, reapply grants/revocations, cleanup retries,
backfills, background-job runs and user status/role changes — actor,
organization, target, outcome and client IP; never secrets or candidate
personal data. Candidate lifecycle records that survive a permanent
deletion are pseudonymous (HMAC fingerprints keyed by
`LIFECYCLE_IDENTITY_HMAC_KEY`, no name/email/phone/files) and append-only.
Organization-scoped control-center endpoints run under that tenant's RLS
context, not the super-admin bypass. Details: `docs/control-center.md` § 5.

## 9. Observability without over-building

Structured logs with request-correlation IDs, `/healthz` and `/readyz`, and
business-event logs feeding the audit table cover the initial build (see
`docs/architecture.md` § 11). A metrics/tracing stack is deferred to Phase 12
and only added if a concrete operational need justifies it.

## 10. Public AI assistant (Sigvi)

`POST /api/v1/public/ai/chat` is anonymous, so its safety comes from what the
model can reach and from input/rate limits rather than from authentication:
the model receives only curated public knowledge and public fields of OPEN
jobs (no tools, no queries, no tenant/candidate/recruiter/admin data); input,
history and output are bounded; requests are rate limited per client and
globally; replies are validated (prompt marker / key-shaped text / configured
key are never returned); provider errors are never forwarded; the Gemini key is
a `SecretStr` sent in a header; conversation text is never logged or stored.
Details and known limits: `docs/sigvi.md` §§ 5, 7, 10.
