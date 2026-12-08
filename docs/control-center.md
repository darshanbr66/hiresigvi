# Super Admin Platform Control Center

Status: implemented. Frontend under `/admin` (`frontend/src/features/admin/controlCenter/`),
backend under `/api/v1/admin/*` (`backend/app/api/v1/admin/`). SUPER_ADMIN only;
HR, recruiters, hiring managers and org admins never see it, and every endpoint
re-checks the role server-side (`get_current_super_admin`).

## 1. Navigation

| Section | Route | What it does |
|---|---|---|
| Overview | `/admin` | Live counts (organizations, candidates, applications, users), lifecycle totals, systems status, latest failures, latest admin activity; optional date range. |
| Organizations | `/admin/organizations` | Tenants with live counts; active/suspended switch; register an organization; manage org admins. |
| Candidate Lifecycle | `/admin/lifecycle` | Per-organization counters, searchable lifecycle records, application/deletion/permission history, failed operations, failed file cleanups (retry), backfill, legacy soft-deleted records (read-only). |
| Reapplication Permissions | `/admin/reapply-permissions` | Records waiting for permission, grant/revoke, history, blocked attempts. |
| Legacy Candidate Recovery | `/admin/legacy-recovery` | Candidates archived by the earlier soft-delete: name, id, archive date, applications, permission, eligibility; grant/revoke a return (§ 2a). |
| Users & Roles | `/admin/users` | Staff and platform accounts; activate/deactivate; change a tenant user's role; read-only role matrix. |
| Platform Settings | `/admin/settings` | Runtime switches (§ 4). |
| Audit Logs | `/admin/audit` | The platform audit trail, filterable and paged. |
| Database | `/admin/database` | PostgreSQL connection, version, size, migration revision vs. code head, pgvector, pool, table statistics. |
| MongoDB & GridFS | `/admin/storage` | Storage provider, GridFS counts and size, file references per provider, on-demand orphan/missing-file scan, failed deletions. |
| Backups | `/admin/backups` | The last status reported by `deploy/vps/scripts/backup.sh`. |
| Background Jobs | `/admin/jobs` | The in-process background loop, its jobs (run now), due reminders, pending cleanups. |
| Email Administration | `/admin/email` | Primary/fallback provider status (never secrets), sent/failed/uncertain counts, recent failures. |

**Organization selector.** Organization-scoped pages show a bar with the
selected organization's name and slug; choose from the list or type an exact
slug (`GET /organizations/by-slug/{slug}`). The choice is kept in
`localStorage` and recorded in the audit log (`ORGANIZATION_SELECTED`). It is
client state only: every organization-scoped request names the organization
in its URL, and the backend turns the super admin's RLS bypass **off** and
sets that tenant's context for the request (`scope_to_organization`), so the
database itself confines it to that organization.

## 2. Candidate lifecycle

Tables (migration `578329bbdc45`): `candidate_lifecycle_identities`,
`candidate_lifecycle_events`, `file_cleanup_tasks`, `platform_settings`,
`platform_audit_events`.

One **lifecycle identity** per person per organization, keyed by an HMAC-SHA256
fingerprint of the normalized email (and, separately, of the normalized
mobile number). It holds **no name, email, phone, resume or file name** — only
the fingerprints, an `LC-XXXXXXXX` reference, counters, the current reapply
permission, and the id of the live candidate (cleared on deletion). It
survives permanent candidate deletion.

Counters move only when their event is inserted (each event has an
idempotency key, so a replayed hook never double-counts):

| Step | applications | deletions | reapplications | grants |
|---|---|---|---|---|
| First application | 1 | 0 | 0 | 0 |
| HR deletes the candidate (auto-grant on) | 1 | 1 | 0 | 1 |
| Candidate reapplies | 2 | 1 | 1 | 1 |
| Deleted again | 2 | 2 | 1 | 2 |
| Reapplies again | 3 | 2 | 2 | 2 |

Events (`candidate_lifecycle_events`, append-only — a database trigger rejects
UPDATE and DELETE): `APPLICATION_SUBMITTED`, `REAPPLICATION_SUBMITTED`,
`CANDIDATE_DELETED`, `DELETION_FAILED`, `REAPPLY_PERMISSION_GRANTED`,
`REAPPLY_PERMISSION_REVOKED`, `REAPPLY_BLOCKED`, `FILE_CLEANUP_FAILED`,
`FILE_CLEANUP_RETRIED`, `LIFECYCLE_BACKFILLED`. Details hold ids and counts,
never personal data.

**Reapply permission.** On deletion the identity's permission becomes
`GRANTED` when the organization's *Automatic reapply permission* switch is on
(default), otherwise `PENDING`. While `PENDING` or `REVOKED`, the public apply
flow refuses the person at every step (applicant-status check, email
verification, submission) and records `REAPPLY_BLOCKED`. A super admin can
grant or revoke at any time; the next application uses the grant (`USED`).
Granting for a person whose profile still exists lifts the reapply waiting
period once and requires the *Developer reapplication override* switch.

**Failed deletions** (e.g. program records block it) roll back completely,
change no counter, and record `DELETION_FAILED`. **File removal failures**
after a committed deletion create a `file_cleanup_tasks` row; the background
job retries pending tasks (up to 5 automatic attempts) and a super admin can
retry any task. A retry removes a file only if no remaining record
references it.

**Legacy soft-deleted candidates** are listed on the Lifecycle page
(read-only) and handled on the Legacy Candidate Recovery page (§ 2a).
Nothing in the control center purges them;
`scripts/purge_legacy_soft_deleted.py` remains the only, explicit,
operator-run path.

**Retention.** Lifecycle records of deleted candidates whose last event is
older than `LIFECYCLE_RETENTION_MONTHS` (default 36) — strictly older: a
record exactly at the cutoff stays — are removed by
`python -m app.cli purge-lifecycle-retention --execute` (without `--execute`
it only reports). That is the only path allowed to delete lifecycle events.

**Backfill.** Candidates that predate lifecycle tracking get their record on
first need; `python -m app.cli backfill-lifecycle [--org-slug x]` or the
"Create missing records now" action creates them all. Idempotent (a second
run reports 0); a returning person is re-linked to their existing record,
never duplicated; legacy soft-deleted candidates are skipped (they are not
live profiles). Each organization runs in its own transaction: one failing
rolls back only its own work, the others still run, and the command exits
1. Neither command ever deletes or changes candidates or applications.

## 2a. Legacy candidate recovery

Candidates archived by the earlier soft-delete (`candidates.deleted_at` set)
keep their profile row, applications and history. They predate lifecycle
tracking, so the backfill skips them and, until now, they could never apply
again. A Super Admin can now let such a person return **without reviving
the archived profile**:

- **Discovery** (`GET …/legacy-candidates`, read-only, creates nothing):
  name and candidate id (visible to Super Admins only), archive date,
  number of applications, reapply permission (`PENDING` until a lifecycle
  exists) and eligibility — `eligible`; `recovered` (already returned, a new
  profile is live); `live_profile_exists` (another live profile already
  uses the email; no grant offered).
- **Grant** (`POST …/legacy-candidates/{candidate_id}/grant`): the archived
  profile joins a lifecycle record (`legacy_candidate_id` links it; one per
  organization). Its applications and its one deletion are counted once
  (`LIFECYCLE_BACKFILLED` with `legacy_soft_deleted: true`, idempotent per
  profile), then the permission becomes `GRANTED` through the same code as
  any deleted person: a `REAPPLY_PERMISSION_GRANTED` lifecycle event (actor
  recorded, `legacy_recovery: true`) and a platform audit entry with
  `legacy_candidate_id`. A second grant changes and counts nothing. A
  lifecycle an earlier backfill had linked to the archived profile as if it
  were live is repaired (unlinked, re-attached as legacy), not
  double-counted.
- **Revoke** (`POST …/revoke`): an unused grant becomes `REVOKED` (event +
  audit). The person is refused again — also at submission, with a code
  requested while the grant stood.
- **Returning with permission:** the person uses the normal apply flow
  with the same email (one-time code verification, unchanged). They are
  treated as a new applicant and get a **new live profile**; the archived
  profile is untouched (`deleted_at` stays, its applications stay). The
  submission records `REAPPLICATION_SUBMITTED` on the same lifecycle
  (applications +1, reapplications +1, permission `USED`) and links the new
  profile as current.
- **Without permission** (none, pending or revoked) they are refused at
  code request, email verification and submission, as before; a refused
  submission is recorded as `REAPPLY_BLOCKED`.
- **Uniqueness:** migration `b9189dc98346` makes `uq_candidates_org_email`
  and `uq_candidates_org_phone` unique among *live* profiles
  (`WHERE deleted_at IS NULL`). Live profiles are exactly as unique as
  before; the archived profile simply no longer holds its email/mobile.
  The application layer still refuses: a mobile number held by another
  live profile; anyone else using the archived profile's mobile number;
  a second application to the same job; staff adding a profile with an
  archived email. Lookups prefer the live profile over the archived one.
- **Isolation:** everything is per organization (RLS + explicit
  `organization_id`); a grant in one organization means nothing in another.
- **Later purge:** applying the normal deletion policy to the archived
  profile (`scripts/purge_legacy_soft_deleted.py execute`) removes the
  archived rows, records a `CANDIDATE_DELETED` event with `legacy_purge:
  true`, counts no second deletion and leaves the returned person's new
  profile and lifecycle linked.

## 3. Diagnostics

All read-only. There is no SQL console and no database/GridFS write action.

- **Database**: `SELECT version()`, `pg_database_size`, `alembic_version`
  compared with the migration head in code, `pg_extension` for pgvector, the
  SQLAlchemy pool, `pg_stat_user_tables`.
- **Storage**: references per provider from resumes, academic documents,
  candidate mark cards and program enrollments; GridFS `files`/`chunks`
  counts and size; the orphan scan (bounded at 20,000 files) compares GridFS
  ids with PostgreSQL references and reports orphans and missing files with
  samples. MongoDB credentials and the URI are never returned.
- **Backups**: `backup.sh` writes a JSON status file atomically
  (`STATUS_FILE`, default `/var/lib/zphirex/backup-status.json`) on success
  and on failure. The API reads `BACKUP_STATUS_FILE`. States:
  `not_configured`, `missing`, `unreadable`, `failed`, `offsite_failed`,
  `stale` (older than 36 h), `ok`. `ok` requires `outcome = success` **and**
  `checksums_verified = true` — a directory merely existing never counts. The
  control center never starts or deletes a backup.
- **Background jobs**: the platform has no Redis/Celery/Arq deployment; jobs
  run in the API's in-process loop (`app/core/calendar_reminders.py`):
  `calendar_reminders` every minute, `file_cleanup_retry` every 5 minutes.
  Run counts are in memory and reset on restart. "Run now" is audited.
- **Email**: provider configuration status (names of missing settings only),
  and sent/failed/uncertain counts from the `activities` email audit rows —
  no recipients, subjects or bodies. Sending is synchronous; there is no
  email queue.

## 4. Runtime switches

Stored in `platform_settings`; changes apply immediately (each API process
refreshes its in-memory copy on change and on every background tick), are
audited (`SETTING_CHANGED`, old and new value) and need no confirmation.

| Key | Scope | Default | Effect |
|---|---|---|---|
| `lifecycle.auto_reapply_permission` | organization | on | Deletion grants reapply permission automatically; off → `PENDING` until a super admin grants it. |
| `reapply.cooldown_enforced` | organization | on | Enforces the reapply waiting period; off → reapplying is allowed immediately. |
| `reapply.developer_override` | platform | off | Allows granting reapplication for a person whose profile still exists. |
| `platform.maintenance_mode` | platform | off | Careers site and staff app return 503 `maintenance_mode`; sign-in and the control center stay available. |
| `jobs.background_processing` | platform | on | Off → the background loop skips every job. |
| `storage.auto_retry_file_cleanup` | platform | on | Off → failed file deletions are retried only manually. |
| `email.smtp_fallback` | platform | on | Off → no SMTP fallback when the primary provider fails. |

Switch colours: green = on, red = off, orange = a restrictive switch
(maintenance) is on, grey = restrictive switch off or unavailable, blue ring
= saving. Each also shows a text state. The switch moves at once and goes
back, with an error toast, if the request fails.

## 5. Security

- Every endpoint: `get_current_super_admin`. Mutations also pass
  `admin_mutation` (per-admin sliding-window limit,
  `ADMIN_MUTATION_LIMIT_PER_MINUTE`, default 60; 429 `admin_rate_limited`).
- Organization-scoped endpoints run under that tenant's RLS context, not the
  bypass.
- Personal data never enters lifecycle tables. Email/mobile lookups are sent
  in a POST body (never a URL) and matched by fingerprint.
- Organization suspension revokes the organization's refresh tokens, refuses
  its staff's sign-in and requests (403 `organization_suspended`) and hides
  its careers site; reactivation restores access.
- Users: the last active platform administrator cannot be deactivated
  (409 `last_super_admin`), nobody can deactivate their own account here,
  tenant users keep their organization's own rule (never its last Org Admin),
  platform roles cannot be assigned through the role endpoint.
- Platform audit (`platform_audit_events`, append-only trigger): super admin
  sign-in and failed sign-in, organization selection and status changes,
  setting changes, grants/revokes, cleanup retries, backfills, job runs,
  user status/role changes — with actor, organization, target, outcome and
  client IP. Never secrets or candidate personal data.
- `LIFECYCLE_IDENTITY_HMAC_KEY` (≥ 32 characters) is required in production;
  development derives one from `JWT_SECRET_KEY`. Changing it makes existing
  fingerprints unmatchable — treat it like a long-lived secret.

## 6. API

```
GET    /api/v1/admin/overview?date_from&date_to
GET    /api/v1/admin/organizations/directory?q&status
GET    /api/v1/admin/organizations/by-slug/{slug}
POST   /api/v1/admin/organizations/{id}/select                 (204; audit only)
POST   /api/v1/admin/organizations/{id}/status                 {status: ACTIVE|SUSPENDED}
GET    /api/v1/admin/organizations/{id}/overview
GET    /api/v1/admin/settings?organization_id
PUT    /api/v1/admin/settings/{key}                            {value, organization_id}
GET    /api/v1/admin/users?q&organization_id&super_admins_only&role&is_active&offset&limit   (X-Total-Count)
POST   /api/v1/admin/users/{id}/status                         {active, reason}
PUT    /api/v1/admin/users/{id}/role                           {role}
GET    /api/v1/admin/roles
GET    /api/v1/admin/audit?action&actor&organization_id&outcome&date_from&date_to&offset&limit (X-Total-Count)
GET    /api/v1/admin/audit/actions
GET    /api/v1/admin/system/database
GET    /api/v1/admin/system/storage?check_orphans
GET    /api/v1/admin/system/backups
GET    /api/v1/admin/system/jobs
POST   /api/v1/admin/system/jobs/{name}/run
GET    /api/v1/admin/system/email?days&organization_id
GET    /api/v1/admin/lifecycle/totals                          (per organization)
GET    /api/v1/admin/organizations/{id}/lifecycle/totals
POST   /api/v1/admin/organizations/{id}/lifecycle/identities/search   (X-Total-Count)
GET    /api/v1/admin/organizations/{id}/lifecycle/identities/{identity_id}
POST   /api/v1/admin/organizations/{id}/lifecycle/identities/{identity_id}/grant
POST   /api/v1/admin/organizations/{id}/lifecycle/identities/{identity_id}/revoke
GET    /api/v1/admin/organizations/{id}/lifecycle/events?event_type&outcome&date_from&date_to&offset&limit
GET    /api/v1/admin/organizations/{id}/lifecycle/cleanup-tasks?status&offset&limit
POST   /api/v1/admin/organizations/{id}/lifecycle/cleanup-tasks/{task_id}/retry
POST   /api/v1/admin/organizations/{id}/lifecycle/backfill
GET    /api/v1/admin/organizations/{id}/lifecycle/legacy-records
GET    /api/v1/admin/organizations/{id}/lifecycle/legacy-candidates
POST   /api/v1/admin/organizations/{id}/lifecycle/legacy-candidates/{candidate_id}/grant
POST   /api/v1/admin/organizations/{id}/lifecycle/legacy-candidates/{candidate_id}/revoke
```

## 7. Known limitations

- Legacy recovery shows the archived candidate's name to Super Admins (to
  identify them); the lifecycle tables still store no name, email or
  mobile — only the archived profile's id in `legacy_candidate_id`, which
  becomes NULL when that profile is purged.

- Background job statistics are per API process and in memory.
- The orphan scan stops at 20,000 GridFS files (reported as truncated).
- Role definitions are read-only (seeded by migrations).
- Backup status needs `BACKUP_STATUS_FILE` set on the API and the backup
  script run at least once after this change. The API account owns the
  directory holding the status file, so the status is only as trustworthy
  as that account.
- The append-only triggers bind the application; the application's
  database role owns the tables and could drop them, so they are not a
  defence against a compromised database credential.
