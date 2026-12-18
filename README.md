# ZPHIREX

ZPHIREX (this repository: `ai-recruitment-platform-v2`) is a multi-tenant recruitment intelligence platform covering recruiter-side
hiring workflows (jobs, candidates, applications, AI screening, assessments,
campus hiring, reporting) and a public candidate-facing career site/apply
flow.

**Status:** Local development demo. Working end-to-end: staff auth (with
org/tenant isolation via Postgres RLS), Jobs/Candidates/Applications CRUD
and pipeline, a public career site with resume upload, AI-assisted resume
screening, assessments with token-based candidate access (no login
required) built from written questions or a reusable, versioned question
bank, with automatic grading of objective answers and manual grading of
descriptive/coding answers, campus drives tied to an institution registry
with optional affiliation verification, MTech/PhD scholarship & paid
training programs (institution verification, eligibility, selection test,
interviews with recorded outcomes, company funding proposals with separate
approval, fee obligations and payment records, training milestones,
agreement and bond tracking, internships, employment review and offer —
organization-wide default settings that Admin/HR edit, per-program
configuration with an immutable version history, amounts and terms only as
HR enters them), application notes, live reports, and outbound
template-based candidate email (Resend over HTTPS first, Hostinger SMTP as the fallback — locally and in production). Recruiter email is **manual**: a
recruiter picks one of six professional HTML templates (application received,
interview invitation, assessment invitation, next steps, rejection, general),
edits it if needed, previews it, and sends. Assigning an assessment and
changing a status never send email on their own. The only automatic emails
are the two system emails of the candidate intake flow: the email
verification code, and the welcome email after a self-service application.
The same composer is also
available as a general **Email** page for messages that aren't tied to an
application. The Team page shows a live organization chart built from the
organization's departments and employees. Employees appear in a stored order —
new employees are added at the end of their department, and an org admin can
drag them (or use the arrow keys on the drag handle) to rearrange a department;
the position itself is internal and never shown. An org admin can also delete
activity entries in bulk (a selection, or every entry of their own organization).

**Candidate intake** (careers site and campus drive links, no account) is a
progressive, six-step flow: your details (name, email, mobile) → email
verification with a one-time code → professional background (mandatory:
date of birth, place of birth, languages known and the professional details;
optional: LinkedIn, GitHub) → education → resume → review & submit. The
education step offers only the qualifications the job's own JD accepts
(derived by AI from the JD and cached per JD version). It requires an
academic document (marks card or certificate, PDF/PNG/JPG up to 5 MB),
which AI checks for consistency with the selected qualification: match,
mismatch, unclear, or check failed. HR manually reviews any document the
check couldn't confirm. This is a consistency check, not a statement that a
document is genuine. Each step is saved server-side in an application
draft that only the verified email unlocks. The optional 10th marks and
marks card are stored like resumes (GridFS in production). Each person gets
one profile and one self-service application per organization, matched by
email or mobile number. Mobile numbers are normalized, so "98765 43210" and
"+91 98765-43210" are the same person. The application is saved first, then
AI-screened against the job. A non-match becomes `AI_SCREENED_OUT`: it is
kept and HR can override it (with a reason) or reject it. HR can also match
the candidate to other jobs (a new `HR_MATCH` application) and see their
full history. Each organization's public careers contact address
(`careers_contact_email`, set by a super admin) is shown to candidates.
Recruitment programs keep their one-request form, without the education
step. See [`docs/recruitment-workflow.md`](docs/recruitment-workflow.md) § 6.

The visual language, motion rules, the lazy-loaded 3D landing hero (with its
static fallback) and the accessibility approach are described in
[`docs/design-system.md`](docs/design-system.md).

Local test accounts are in [`docs/TEST_CREDENTIALS.md`](docs/TEST_CREDENTIALS.md).
No candidate portal (self-service login/profile) yet — candidates interact
anonymously via the public apply flow and assessment invitation links.
See `docs/architecture.md` for the original full design and phase plan, and
the "Implementation status" note at the top of each of the docs below for
how the current build compares to that original design (some domains were
intentionally simplified for the local MVP — see each doc for specifics).

## Repository layout

```
/
├── backend/     FastAPI + SQLAlchemy + PostgreSQL/pgvector application (Phase 1+)
├── frontend/    React 19 + TypeScript + Vite application (Phase 1+)
├── deploy/vps/  Production VPS files: nginx, systemd, PostgreSQL init, env templates, backup/deploy scripts
├── docs/        Architecture, database, API, security, and workflow documentation
├── CLAUDE.md    Binding project rules and architectural decision record
└── README.md    This file
```

## Documentation

- [`docs/developer-guide.md`](docs/developer-guide.md) — start here: how the
  layers fit, where code belongs, auth/tenancy, error handling, theme
  tokens, local commands, safe schema changes.
- [`docs/component-inventory.md`](docs/component-inventory.md) — every
  backend module and frontend feature: responsibility, APIs, permissions,
  tests.
- [`docs/architecture.md`](docs/architecture.md) — system shape, domain
  modules, multi-tenancy, identity/authz, API boundary, frontend structure,
  implementation phases, risks.
- [`docs/database.md`](docs/database.md) — entity model, primary key
  strategy, relationships, indexing.
- [`docs/api.md`](docs/api.md) — API versioning, audience partitioning,
  endpoint surface, conventions.
- [`docs/security.md`](docs/security.md) — authentication, authorization,
  tenant isolation, secrets, invitation token security.
- [`docs/recruitment-workflow.md`](docs/recruitment-workflow.md) —
  application status model and lifecycle.
- [`docs/campus-hiring.md`](docs/campus-hiring.md) — campus drive model,
  institution registry, affiliation verification, campus reporting.
- [`docs/assessment.md`](docs/assessment.md) — assessment domain model,
  secure invitation mechanics, grading, question bank and test builder.
- [`docs/programs.md`](docs/programs.md) — MTech/PhD scholarship & paid
  training programs: configuration, application, verification, selection
  and interviews, funding/fee/payment rules, training, agreement/bond,
  employment progression, permissions, open business decisions.
- [`docs/scholarships.md`](docs/scholarships.md) — independent
  Scholarships module: HR form, terms versioning, verified application with
  a PDF resume, private status link, review, permissions, the recruiter
  screens and the candidate page at `/org/<slug>/scholarship`.
- [`docs/ai-screening.md`](docs/ai-screening.md) — resume intelligence and
  AI screening pipeline, provider abstraction.
- [`docs/sigvi.md`](docs/sigvi.md) — Sigvi, the public AI assistant: API,
  knowledge layer, provider, security, frontend, operations.
- [`docs/control-center.md`](docs/control-center.md) — the Super Admin
  Platform Control Center: candidate lifecycle and reapply permissions,
  legacy candidate recovery, runtime switches, diagnostics, platform audit.
- [`docs/TEST_CREDENTIALS.md`](docs/TEST_CREDENTIALS.md) — local test/demo
  login credentials for every role.
- [`docs/deployment-vps.md`](docs/deployment-vps.md) — **production
  deployment** on the Hostinger VPS (zphirex.com): PostgreSQL + pgvector,
  systemd, nginx/TLS, frontend build and FileZilla upload, backups.
- [`docs/deployment.md`](docs/deployment.md) — the **production release
  sequence** on the VPS (backup → migrate → restart `zphirex-api` → health
  check, rollback, per-release migration notes), followed by the earlier
  Render + Vercel deployment (kept, not the current target).

## Running locally

Prerequisites: Python 3.12+, Node 20+, a PostgreSQL 16+ instance with the
`vector` (pgvector) extension enabled, and a dedicated database/role for
this project (see `backend/.env.example`).

**Backend**

```bash
cd backend
python -m venv .venv
./.venv/Scripts/pip install -e ".[dev]"     # ./.venv/bin/pip on macOS/Linux
cp .env.example .env                         # then fill in real values
PYTHONFAULTHANDLER=1 ./.venv/Scripts/python -m alembic upgrade head
./.venv/Scripts/python run.py                # dev server on http://127.0.0.1:8000
```

`run.py` (not a plain `uvicorn app.main:app`) is the local dev entrypoint on
Windows — see the comment in that file for why. On Linux/containers,
`uvicorn app.main:app` works directly.

On Windows, `python -m alembic <command>` occasionally aborts silently
(exit code 127, no output) the first time it's invoked after a fresh
interpreter/DB state — this is an observed interaction between psycopg3's
async mode and the greenlet bridge Alembic uses to run its (synchronous)
migration operations, not an application bug. Running with
`PYTHONFAULTHANDLER=1` set reliably avoids it; harmless to leave set for
every Alembic invocation on Windows.

Optional environment variables (`backend/.env`, see `.env.example` for the
full list) enable outbound email and AI screening; the app runs fully
without them — both features fail with a clear "not configured" message
rather than faking success/results:

| Variable | Enables |
|---|---|
| `RESEND_API_KEY`, `EMAIL_FROM` | Primary outbound email over HTTPS via [Resend](https://resend.com), for the recruiter's manual "Send Email" / "Send Assessment Invitation" actions and the candidate intake system emails (verification code, welcome email). `RESEND_API_KEY` is a secret — keep it in your local `.env` / the host's secret store only. `EMAIL_FROM` is the sender, on a domain verified in Resend: `Zodiac Patent <zpr@zodiacpatent.com>`; its address is also the contact / Reply-To when an organization has no recruitment contact of its own. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL`, `SMTP_FROM_NAME`, `SMTP_USE_TLS`, `SMTP_USE_SSL` | The SMTP fallback, used only when Resend definitely failed (never after an ambiguous timeout): Hostinger — `smtp.hostinger.com`, `465`, `zpr@zodiacpatent.com` (username and from), `Zodiac Patent`, `SMTP_USE_TLS=false`, `SMTP_USE_SSL=true` (implicit SSL; `SMTP_USE_TLS=true` with `SMTP_USE_SSL=false` is STARTTLS on 587; neither is refused). `SMTP_PASSWORD` is a secret. With neither Resend nor SMTP fully configured, sends fail with a clear `email_not_configured` error naming the missing variables, and candidates can't verify their address, so self-service applications can't be submitted. The same variable names are used locally and in production. |
| `OLLAMA_BASE_URL` (+ `OLLAMA_MODEL`) | AI-assisted resume screening via a **free, local** [Ollama](https://ollama.com) model — no API key, nothing leaves your machine. Preferred over the paid options below when set. |
| `ANTHROPIC_API_KEY` *or* `OPENAI_API_KEY` | AI-assisted resume screening via a paid cloud provider, if you'd rather not run Ollama. Only used when `OLLAMA_BASE_URL` isn't set. |
| `GROQ_API_KEY` (+ `GROQ_SCREENING_MODEL`, `GROQ_SCREENING_REASONING_EFFORT`, `GROQ_REQUEST_TIMEOUT_SECONDS`, `AI_SCREENING_PROVIDER`) | The **primary resume screening provider** via [Groq](https://console.groq.com/keys) (default model `openai/gpt-oss-120b`). When `GEMINI_API_KEY` is also set, a failed Groq attempt (timeout, 429, 5xx, malformed reply) gets exactly one Gemini fallback attempt. A Groq verdict, including `NOT_MATCH`, is never re-run. `AI_SCREENING_PROVIDER=gemini` swaps the order. Used only when none of the providers above is set. `GROQ_API_KEY` is a backend-only secret ([`docs/ai-screening.md`](docs/ai-screening.md)). |
| `GEMINI_API_KEY` (+ `GEMINI_MODEL`, `SIGVI_*`) | **Sigvi**, the public AI assistant on the careers site, via Google Gemini's free tier ([get a key](https://aistudio.google.com/apikey)). Without it the assistant says it's temporarily unavailable; the rest of the site is unaffected. The same key is the **resume screening fallback** behind Groq, or the sole screening provider when no Groq key is set ([`docs/ai-screening.md`](docs/ai-screening.md)). `GEMINI_API_KEY` is a secret. See [`docs/sigvi.md`](docs/sigvi.md). |
| `DEFAULT_PHONE_REGION` (default `IN`), `EMAIL_OTP_*`, `EMAIL_VERIFICATION_TOKEN_TTL_MINUTES`, `PUBLIC_*_LIMIT_PER_WINDOW` | Candidate intake tuning: the region assumed for mobile numbers typed without a country code, the email one-time-code expiry, attempt and resend limits, and per-IP request budgets. All have safe defaults (listed in `.env.example`). |

Backend checks:

```bash
./.venv/Scripts/python scripts/setup_test_db.py   # once: the dedicated test database
./.venv/Scripts/python -m pytest
./.venv/Scripts/python -m ruff check app tests alembic
./.venv/Scripts/python -m mypy app
```

Backend tests never use the `DATABASE_URL` database. They run against
`TEST_DATABASE_URL` (in `backend/.env`): a separate local database whose
name ends in `_test`, created once by `scripts/setup_test_db.py` (needs the
PostgreSQL administrator password). Any other target stops the run before it
connects. Details: [`docs/developer-guide.md`](docs/developer-guide.md) §
Backend tests.

**Frontend**

```bash
cd frontend
npm install
cp .env.example .env.local                  # VITE_API_BASE_URL, if not default
npm run dev                                  # dev server on http://localhost:5173
```

Frontend checks:

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

## Tech stack

**Backend:** Python, FastAPI, SQLAlchemy 2.x (async), PostgreSQL + pgvector,
Alembic, Pydantic v2, Pytest, Argon2id password hashing.

**Frontend:** React 19, TypeScript, Vite, React Router, TanStack Query,
Vitest; Three.js (lazy-loaded, for the public landing hero only).

## Working on this project

Read [`CLAUDE.md`](CLAUDE.md) first — it holds the binding project rules,
non-negotiable domain principles, and the recorded architectural decisions.
Implementation proceeds in the phases listed in `docs/architecture.md` § 12;
each phase is scoped, implemented, tested, and reported before the next one
starts.
