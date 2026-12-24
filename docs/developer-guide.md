# Developer Guide

The starting point for an engineer new to this repository: how the pieces
fit, where code belongs, and how to run and change things safely. Domain
detail lives in the linked documents; the file-by-file map is
[`component-inventory.md`](component-inventory.md). Binding project rules
are in [`../CLAUDE.md`](../CLAUDE.md).

## 1. Architecture at a glance

A **modular monolith**: one FastAPI backend, one React SPA, one PostgreSQL
database (with pgvector). Full design rationale: [`architecture.md`](architecture.md).

```
Browser (React 19 SPA, Vite)
  ├─ public career site + candidate flows      /, /org/:slug, /org/:slug/scholarship, /campus-drive/:token, /programs/:id, /assessment/:token
  ├─ recruiter portal                           /recruiter/*
  └─ platform admin                             /admin/*
        │  JSON over HTTPS, frontend/src/lib/apiClient.ts
        ▼
FastAPI  backend/app/main.py
  api/v1/{public,recruiter,admin}/*.py   thin route handlers: auth, permissions, (de)serialization
  services/*.py                          business logic + transactions
  workflows/*.py                         legal state transitions (application, program)
  models/*.py  schemas/*.py              SQLAlchemy entities / Pydantic request-response shapes
  integrations/{ai,email,storage,documents}   providers behind interfaces
        │
        ▼
PostgreSQL (+ RLS)   ·   resume/document storage (local disk or MongoDB GridFS)
```

## 2. Where code belongs

| Concern | Put it in | Never in |
|---|---|---|
| HTTP shape, permission dependency, reading the upload | `app/api/v1/<audience>/<domain>.py` | — |
| Rules, validation beyond field types, multi-step changes | `app/services/<domain>_service.py` | route handlers |
| "Can X move from state A to B?" | `app/workflows/` transition tables | scattered `if`s |
| Field types/limits, request/response contracts | `app/schemas/` (Pydantic v2) | models |
| Tables, columns, constraints | `app/models/` **and** an Alembic migration | `create_all()` |
| Calls to email/AI/storage/file parsing | `app/integrations/` behind an interface | services/routes directly |
| Data fetching, cache keys | `frontend/src/features/<feature>/api.ts` + TanStack Query | components calling `fetch` |
| Hiding a button a role can't use | the page component (UX only) | — the server must enforce it anyway |

Frontend checks are presentation; **every** permission, tenant and
workflow rule is enforced by the backend ([`security.md`](security.md) § 2).

## 3. Authentication, authorization, tenancy

- **Staff** sign in at `/recruiter/login`: a short-lived JWT access token
  (15 min) held in memory, plus an httpOnly `refresh_token` cookie
  (30 days). `frontend/src/features/auth/AuthContext.tsx` owns the session.
- **Candidates** never log in. They prove control of an email with a
  one-time code (`email_verification_service`) and take tests with an
  opaque invitation token stored only as a hash ([`security.md`](security.md) § 5, § 5a).
- **Authorization** is permission-based: `require_permission("x.y")` in
  `app/api/deps.py`, resolved through roles (SUPER_ADMIN, ORG_ADMIN,
  RECRUITER, HIRING_MANAGER, INTERVIEWER). Default grants ship as data
  migrations; per-domain tables are in [`programs.md`](programs.md) § 7,
  [`assessment.md`](assessment.md) § 6/§ 10 and [`campus-hiring.md`](campus-hiring.md) § 4.
- **Tenant isolation** is enforced twice: every service query filters by the
  caller's `organization_id`, and PostgreSQL row-level security policies
  (`app/db/rls.py`) back it up. Another organization's id behaves like an
  unknown id (404). Public endpoints resolve the tenant from the slug, drive
  token or program id, then set the tenant context ([`security.md`](security.md) § 3).

## 4. Main workflows (summaries — follow the links for rules)

- **Candidate application & reapply** — verified email → one profile per
  person (email or normalized mobile) → one application per job →
  reapply window / HR grant → AI screening → pipeline.
  [`recruitment-workflow.md`](recruitment-workflow.md) § 2–6.
- **Campus drives & institutions** — a drive belongs to an institution
  from the registry; its public link decides the drive (never the form);
  optional affiliation verification by email domain, student list or HR
  review; campus report by drive and institution.
  [`campus-hiring.md`](campus-hiring.md).
- **Question bank & import** — versioned questions with private answer
  keys; bulk import from CSV/XLSX/PDF/DOCX with review before save; tests
  copy exact versions. [`assessment.md`](assessment.md) § 10, § 10a.
- **Assessments & grading** — draft/publish, token invitations, attempts,
  automatic grading of objective answers, manual grading of
  descriptive/coding answers, pass/fail only when grading is final.
  [`assessment.md`](assessment.md) § 2–8.
- **Scholarship & paid-training programs** — eligibility → test → interview
  → selection → scholarship eligibility → approval → training → employment,
  with manual fee/disbursement records and agreement/bond tracking; no
  invented amounts. [`programs.md`](programs.md).
- **Email & notifications** — recruiter emails are manual (composer +
  templates, `app/email_templates/`), sent through `EmailProvider`
  (Resend first, Hostinger SMTP fallback, `app/integrations/email/`); the only automatic emails
  are the verification code and the application welcome. In-app
  notifications: `in_app_notification_service`. README § Running locally
  lists the configuration.
- **Files** — resumes, 10th-marks cards and signed program agreements go
  through `ResumeStorage` (`app/integrations/storage/`: local disk or
  MongoDB GridFS, chosen by `RESUME_STORAGE_PROVIDER`); Postgres stores
  metadata only and storage paths are never returned to clients. Question
  import files are parsed in memory and never stored.

## 5. Error handling

**Backend.** Services raise `AppError` subclasses (`app/core/exceptions.py`:
`NotFoundError` 404, `ConflictError` 409, `UnprocessableError` 422,
`ForbiddenError` 403, `UnauthorizedError` 401, `TooManyRequestsError` 429, …)
with a sentence written for the end user and a stable `code`. Every error
response has the same envelope:

```json
{ "error": { "code": "user_active", "message": "…", "request_id": "…", "details": [], "data": {} } }
```

Pydantic validation failures become `validation_error` with per-field
`details`. Unexpected exceptions are logged once with the request id and
returned as a generic `internal_error` — never a stack trace or SQL, also
with `DEBUG=true`. They are answered by `UnhandledErrorMiddleware`
(`app/core/middleware.py`), the innermost middleware, so the 500 carries the
CORS headers and `X-Request-ID` like every other response: a browser can read
it, and the frontend shows a server error rather than "couldn't reach the
server". (FastAPI's own `Exception` handler runs outside CORS; it remains only
as the fallback for a failure in the middleware stack.) The exception is not
re-raised, so the connection stays usable for the client's next request.
`backend/tests/test_error_responses.py` holds the regression tests.

**Frontend.** `frontend/src/lib/apiClient.ts` is the only place a response
becomes an error. It throws `ApiError` whose `message` has already been
normalized by `frontend/src/lib/apiErrors.ts::friendlyMessage`:

| Situation | Shown to the user |
|---|---|
| Authored business message (409/422/403/404 from `AppError`) | kept as written |
| Codes with product wording (`CODE_MESSAGES`, e.g. `user_active`) | that wording |
| `validation_error` with field details | "Question 3, option 2, label: This field is required." |
| 401 (not a failed sign-in) | "Your session has expired. Please sign in again." |
| Framework defaults ("Not Found", "Forbidden"), 5xx, non-JSON bodies | generic, actionable text |
| Browser couldn't connect | "We couldn't reach the server. Check your connection and try again." |
| Browser is offline (`navigator.onLine`) | "You're offline. Check your internet connection and try again." |
| No response within the time limit (read) | "The server is taking too long to respond. Please try again." |
| No response within the time limit (a change) | "… we can't confirm whether this went through. Check before trying again." |
| Anything that looks internal (exception names, SQL, file paths) | generic text |

`ApiError` also carries `kind` (validation, auth, permission, not_found,
conflict, rate_limit, network, offline, timeout, server), `isConnectivityFailure`
(no response, a timeout, or a 502/503/504 *without* the API envelope — i.e.
from a proxy, not one the API wrote such as `maintenance_mode`),
`fieldIssues` (plain-language per-field messages for forms), the original
`serverMessage` (diagnostics only — never rendered) and the `requestId` for
support. UI code turns a caught error into words with
`lib/describeError.ts::describeError(error, fallback)` — never
`err.message` of a non-`ApiError` (a fault in browser code), never a
hand-written `instanceof ApiError ? … : …` ternary. The fallback says what
failed ("Could not save the job."); it is also used in place of the generic
5xx wording. Pages show a failure in **one** place: an `<Alert>` next to the
action, or a toast for a background action — not both (see *Alerts, toasts
and form errors* below).

**Alerts, toasts and form errors.**

`<Alert>` (`shared/components/Alert.tsx`) has four variants, chosen by what
the message *means*: `error` — something failed or was refused (the only red
one, and the only `role="alert"`); `warning` — nothing failed, but going on
has a consequence (a permanent delete, a selection over a download limit, a
checklist before publishing); `info` — a neutral fact (read-only access,
"not accepting applications", why an action is unavailable, "a code was
sent moments ago"); `success` — a change went through. Each has its own
icon, so meaning never rests on colour; `title`, `action` and `onRetry` are
optional. Light/dark via the status tokens; forced colours supported.

Toasts (`shared/components/ToastContext.tsx`, `showToast(message, variant,
title?)`): success leaves after 5 s, info 6 s, warning 8 s; an **error
stays until dismissed**. Hovering or focusing a toast pauses it. The same
message again restarts the one already showing instead of stacking — a
trailing rate-limit wait ("You can try again in 53 seconds.",
`withoutRetryWait`) doesn't count as a difference, and the toast showing
takes the newer wait; at most
three show at once — a new one replaces the oldest *timed* toast, never an
error (extra errors wait). Errors are announced assertively, the rest
politely, from live regions that are always mounted (the assertive one is
not `role="alert"`, so an empty alert never sits on every page). The entry
animation is off under reduced motion. `NotificationToaster` folds a
backlog into "N earlier notifications" plus the latest two, within the
three-toast limit.

Forms:

- Each control with a problem gets an inline message, `aria-invalid` and
  `aria-describedby` (`shared/lib/fieldAria.ts`). Public forms render the
  message through `FormField`; staff (dashboard) forms through
  `<FieldError>`, with `aria-labelledby` on the label text so the message
  doesn't join the control's name.
- A server validation error goes under the right fields:
  `fieldErrorsFrom(error, {serverField: formKey})` places what the form
  shows; `otherIssuesMessage(others)` is the form-level message for the
  rest — so each problem is said once. Server field paths are never shown
  raw.
- With two or more problems, `<FormErrorSummary>` lists them as links that
  focus each field. `useFormErrorFocus().focusProblems(ids)` runs after
  every failed submit: focus goes to the single invalid field, or to the
  summary. The summary is a focusable labelled group, not a second live
  region.
- Wired so far: sign-in (shared `Alert`), job create/edit, the candidate
  application (job / campus drive / program), the scholarship application,
  and the super-admin "Register a new organization" form. Validation rules
  themselves are unchanged.

**Rate limits (`429` and `Retry-After`).** `TooManyRequestsError(...,
retry_after=seconds)` sends the standard `Retry-After` header (exposed to
the browser through CORS) wherever the wait is known: the public intake
limiter (codes, drafts, apply, document checks), the Zodi chat limiter, the
super-admin change limiter, email-code resend/hourly caps, and the
resume-download capacity limit (60 s). `SlidingWindowRateLimiter.retry_after`
computes when the oldest hit leaves the window. Limits that end on an
action rather than a time ("request a new code", a download already in
progress, the AI provider being busy) send no header. The limits themselves
are unchanged. The client reads it into `ApiError.retryAfterSeconds`
(`parseRetryAfter`: seconds or an HTTP date, ignored if implausible).
`shared/hooks/useRetryAfter` disables the action for the wait, counts down
in its label (`labelWithWait`: "Submit application (0:42)") and adds "You
can try again in 42 seconds." to the message once (a live region that
changed every second would be read out every second). Nothing is retried
automatically. Where the failure is a toast with nothing to disable (control
center changes), `describeErrorWithWait` puts the wait in the message.

**Time limits** (`apiClient.ts::REQUEST_TIMEOUT_MS`, measured until the
response starts): reads 30s, changes 60s, downloads 120s, AI work
(`/ai/`, screening, education re-check) 180s, multipart uploads 300s. The
session endpoints (`/auth/refresh|login|logout`) have none: abandoning a
refresh the server still completes would lose the rotated cookie and revoke
the session family.

**Connectivity** (`frontend/src/lib/connectivity.ts`). A connectivity
failure from the API client triggers one probe of `GET /healthz`; only if
that fails is the API "unreachable" (a slow or failing endpoint alone never
is). While unreachable it re-probes with backoff (2s, 4s, 8s, 15s, then
every 30s, jittered), not while the tab is hidden, and at once on "Retry
now", tab focus or the browser coming back online. TanStack Query's
`onlineManager` follows this state, so queries and polling **pause** — the
data on screen stays, no per-query error is shown — and resume on recovery.
`<ConnectionBanner>` (mounted once in `App.tsx`, every surface) is the single
notice: amber, polite live region, "Retry now", then a brief "Back online".

A paused query that has **no data yet** would leave its loading placeholder
up for the whole outage, so every loading placeholder goes through
`<PendingPlaceholder what="…">` (`shared/components/PendingPlaceholder.tsx`;
the composite skeletons in `Skeleton.tsx`, `RouteFallback` and the control
center's `QueryState` already do). While the API is reachable it renders the
skeleton or "Loading…" text unchanged; during an outage the first one on the
screen becomes "‹What› can't load right now — it will load automatically as
soon as the connection is back" with Retry, and the others render nothing —
one notice per screen, worded differently from the banner. Data already on
screen is never replaced. New loading states: wrap the placeholder, don't
check connectivity in the page. `quiet` makes one step aside without the
notice (e.g. a skeleton inside a coloured hero).

Forms don't repeat the banner either: the sign-in form drops its inline
"couldn't reach the server" while the API is unreachable (or being checked),
and after it comes back, but always shows real answers such as wrong
credentials (`features/auth/LoginPage.tsx`).

**Retries** (`lib/queryClient.ts`). Queries: never after a 4xx (so the 403s
pages use to detect permissions and the 404s that hide other tenants'
records are answered once); up to 3 after a connectivity failure; up to 2
after a 5xx, except `service_unavailable`/`maintenance_mode`. Mutations:
never retried and `networkMode: "always"` — a change attempted during an
outage fails at once and is **never replayed automatically** when the
connection returns.

**Session during an outage** (`features/auth/AuthContext.tsx`). Restoring
the session on page load only ends in "signed out" on a 401 (or another
4xx) from the server. While the API is down or failing it keeps trying —
backing off, and waiting for the connectivity check rather than polling —
and `ProtectedRoute` shows the 503 page ("ZPHIREX is temporarily
unavailable", "You're still signed in", Retry Now) instead of the sign-in
page. After an outage, an access token that expired meanwhile is renewed
before paused queries resume.

**Loading states.** A page or section with no data yet shows a skeleton
shaped like its content (`shared/components/Skeleton.tsx`), never bare
"Loading…" text. Wrap a section's shapes in `SkeletonRegion label="Loading
…" what="…"`: one polite status for screen readers (the shapes are
`aria-hidden`), and the outage state from `PendingPlaceholder` for free.
`delayed` keeps the skeleton invisible for its first 250 ms (CSS only, space
reserved), so a dialog or secondary section that loads quickly doesn't
flash; don't use it for a page's main loading state. Skeleton shimmer is off
under `prefers-reduced-motion`. While the session is restored on page load
(after the startup screen, which covers the first ~6 s), `ProtectedRoute`
shows `app/SessionSkeleton` — the shell's sidebar, top bar and a page of
cards — never the sign-in page or an error; the sign-in page itself notes
"Checking whether you're already signed in…" while that is pending.
`StillWorking` adds a quiet "Still working…" line once a request has run for
~8 s (`useStillWorking`, `STILL_WORKING_AFTER_MS`), with no percentage or
estimate. Use it only where a long wait is genuinely possible: session
restore (untimed, a cold-starting API), AI workspace chat and match
analysis, and the resume ZIP export. For a query, make it active only while
the request is actually in flight (`fetchStatus === "fetching"`), so a query
paused by an outage doesn't claim to be working.

**Error pages and boundaries** (`frontend/src/features/errors/`). One
layout (`ErrorPage.tsx`: illustrated panel with the large status number,
label, heading, explanation, actions, optional reference id) in three
frames — `public` (careers look, ZPHIREX wordmark, no staff navigation),
`shell` (inside the recruiter / control-center content area, sidebar kept)
and `standalone` (staff, when the shell can't be shown). Every error page
renders `<meta name="robots" content="noindex">` (an SPA serves its 404
with HTTP 200), focuses its heading on arrival and sets the tab title.
Styles: `styles/errors.css` (light/dark, container-query responsive,
reduced motion, forced colours); illustrations: inline SVG in
`ErrorIllustration.tsx`, no images or libraries.

| Page | Where it appears |
|---|---|
| 404 `NotFoundPage` | an unknown address: public catch-all route, and `*` inside `/recruiter` and `/admin` (in the shell); an unknown organization slug on the careers page (the API's 404) |
| 403 `AccessDeniedPage` | a page the account can't use at all: Activities (403), Email and AI Workspace (role), Program settings (403) — in the shell |
| 500 `ServerErrorPage` | a rendering failure caught by an error boundary; shows a reference id only for a backend request id that passes `safeReferenceId` |
| 503 `ServiceUnavailablePage` | the session can't be checked (`ProtectedRoute`), or a page's code can't load during an outage; uses `lib/connectivity.ts` (countdown, Retry Now) and takes over from the ConnectionBanner while shown (`shared/hooks/connectionNotice.ts`) |
| `NewVersionPage` | a lazy chunk failed while online (a deployment replaced the files): Reload |

Not every 403/404 is a page: a record that doesn't exist or belongs to
another organization keeps the page's own in-place not-found (same
wording either way, docs/security.md), and a 403 that hides part of a page
stays local. Sign-in and role redirects in `ProtectedRoute` happen before a
shell's 404 is reached.

Boundaries: `AppErrorBoundary` (App.tsx, around the auth provider and
routes; public or standalone frame by address) and `ShellErrorBoundary`
(AppShell, around the page area, so the navigation survives). Both reset
when the path changes; "Try Again" re-renders. A chunk failure shows "A new
version of ZPHIREX is available" with Reload, which records the time in
`sessionStorage`; a chunk failure within 60 s of that reload is shown as
the 500 instead, so the page can't loop. The error's message and stack are
never displayed. `SigviBoundary` (the assistant widget) is unchanged and
catches its own failures first.

## 6. Theme and design tokens

All colour, radius, shadow, type and motion values are CSS custom
properties in `frontend/src/styles/tokens.css`. Components use tokens, not
raw colours. Light is the default palette; dark is a separate, designed
palette (neutral graphite surfaces, hairline borders, brand blue only for
actions/links, desaturated status colours), applied when
`data-theme="dark"` is set, or when the OS prefers dark and the user hasn't
chosen. `features/theme/ThemeContext.tsx` stores an explicit choice in
`localStorage` and stamps `data-theme`. Form controls use
`--color-input-border` / `--color-input-bg` (3:1 against their surface).
`prefers-reduced-motion` disables animation globally (end of `tokens.css`).
Visual language: [`design-system.md`](design-system.md).

## 7. Local development

Prerequisites, environment variables and first-time setup: README §
Running locally. Day to day:

```bash
# backend (from backend/)
./.venv/Scripts/python run.py                          # API on http://127.0.0.1:8000
./.venv/Scripts/python -m pytest -q                    # full suite (on the dedicated test database, below)
./.venv/Scripts/python -m pytest -q tests/test_question_bank_import.py   # one file
./.venv/Scripts/python -m ruff check app tests alembic

# frontend (from frontend/)
npm run dev                                            # http://localhost:5173
npm test -- --run                                      # Vitest, 50% of CPU threads (vite.config.ts)
npm run typecheck
npm run lint                                           # oxlint
npm run build
```

They never send real email or call real AI providers (conftest blanks those
settings).

### Backend tests

Backend tests run against a **dedicated test database**, never the
development (`DATABASE_URL`) or production one. Each test runs inside an
outer transaction that is rolled back, so tests leave no rows behind.

**Configuration.** `TEST_DATABASE_URL` in `backend/.env` (or the
environment), for example:

```
TEST_DATABASE_URL=postgresql+psycopg://ai_recruitment:<password>@localhost:5432/ai_recruitment_v2_test
```

Use the same role as `DATABASE_URL`: it owns the tables, isn't a superuser
and has no `BYPASSRLS`, so the Row-Level Security tests mean what they do in
production. `tests/conftest.py` puts this URL in place of `DATABASE_URL`
before the application builds its engine, so every test, fixture and request
uses it. `pytest` prints the target in its header (`test database: …`).

**Safety checks** (`tests/database_guard.py`, unit-tested in
`tests/test_database_guard.py`). The run stops before any connection unless:

- `TEST_DATABASE_URL` is set and is a PostgreSQL URL;
- its database name ends in `_test`;
- it is on this machine (`localhost`, `127.0.0.1`, `::1`), so a hosted
  (production) server is never a target;
- its database name differs from `DATABASE_URL`'s, whatever the host;
- `ENVIRONMENT` isn't `production` or `staging`.

After connecting, the server's own `current_database()` must be the checked
name. The same checks guard the setup script.

**First-time setup** (from `backend/`):

```bash
./.venv/Scripts/python scripts/setup_test_db.py
```

It prints the test and development targets, then creates the database
(owned by `TEST_DATABASE_URL`'s user) and the `vector` extension as a
PostgreSQL administrator (`--admin-user`, default `postgres`; the password
from `PGPASSWORD` or a prompt), and runs `alembic upgrade head` against it as
the app role. Run again, it only migrates. It never connects to the
development database.

**Migrations.** When a new migration lands, the next `pytest` run brings the
test database up to head itself (`alembic upgrade head`, against the test
database only). It never creates, drops or resets a database.

**Starting over.** `scripts/setup_test_db.py --recreate --confirm
ai_recruitment_v2_test` drops and recreates the test database (needed only if
something committed stray rows to it). The name must be repeated exactly, and
the checks above still apply.

## 8. Database changes

1. Change the model in `app/models/`.
2. `./.venv/Scripts/python -m alembic revision --autogenerate -m "…"`,
   then **read and edit** the generated file: data backfills, RLS
   (`enable_tenant_rls`), permission seeds and a working `downgrade()` are
   never generated for you.
3. `./.venv/Scripts/python -m alembic upgrade head`, run the tests.
4. `./.venv/Scripts/python -m alembic check` must report "No new upgrade
   operations detected" — models and migrations agree.
5. Keep one head: `./.venv/Scripts/python -m alembic heads`.

Rules: never edit an applied migration, never `create_all()`, no destructive
step without a guard ([`database.md`](database.md) § 6), and don't run
migrations against a database you didn't intend to (check the host in
`backend/.env`). Current head and recent revisions: [`database.md`](database.md) § 6.
