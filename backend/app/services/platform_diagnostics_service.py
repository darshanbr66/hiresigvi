"""Super Admin control center: read-only operational diagnostics.

PostgreSQL, MongoDB/GridFS, backups, email delivery and the background
loop. Everything here *reads*; the only remedial action the control center
offers (a file cleanup retry) lives in candidate_deletion_service, where it
re-checks references first.

Never returned: connection strings, hosts, user names, passwords, API keys,
or anything about a candidate beyond counts. Caller holds the RLS bypass
(SUPER_ADMIN request) — the reference counts span every organization.
"""

import json
import os
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.logging import get_logger
from app.db.session import engine
from app.models.activity import Activity
from app.models.application_draft import AcademicDocument
from app.models.calendar_event import CalendarEvent
from app.models.candidate import Candidate
from app.models.lifecycle import FileCleanupStatus, FileCleanupTask
from app.models.organization import Organization
from app.models.program import ProgramEnrollment
from app.models.resume import Resume

logger = get_logger(__name__)

GRIDFS_PROVIDER = "mongodb_gridfs"
#: Orphan diagnostics compare at most this many GridFS file ids.
ORPHAN_SCAN_LIMIT = 20_000
#: A backup older than this is reported as stale.
BACKUP_STALE_AFTER = timedelta(hours=36)


# --- PostgreSQL ---------------------------------------------------------------------------


@dataclass(frozen=True)
class TableStat:
    name: str
    live_rows: int
    total_bytes: int
    last_autovacuum: datetime | None
    last_autoanalyze: datetime | None


@dataclass(frozen=True)
class DatabaseDiagnostics:
    connected: bool
    server_version: str | None
    database_size_bytes: int | None
    current_revision: str | None
    head_revision: str | None
    migrations_up_to_date: bool | None
    pgvector_installed: bool
    pgvector_version: str | None
    pool: dict[str, Any]
    tables: list[TableStat]
    error_type: str | None = None


def _alembic_head() -> str | None:
    try:
        from alembic.config import Config
        from alembic.script import ScriptDirectory

        backend_root = Path(__file__).resolve().parents[2]
        config = Config(str(backend_root / "alembic.ini"))
        config.set_main_option("script_location", str(backend_root / "alembic"))
        heads = ScriptDirectory.from_config(config).get_heads()
        return ",".join(sorted(heads)) or None
    except Exception:
        logger.exception("Could not read the migration head")
        return None


def _pool_status() -> dict[str, Any]:
    pool = engine.sync_engine.pool
    status: dict[str, Any] = {"class": type(pool).__name__}
    for name in ("size", "checkedin", "checkedout", "overflow"):
        method = getattr(pool, name, None)
        if callable(method):
            try:
                status[name] = int(method())
            except Exception:
                status[name] = None
    return status


async def database(db: AsyncSession) -> DatabaseDiagnostics:
    head = _alembic_head()
    try:
        version = await db.scalar(text("SHOW server_version"))
        size = await db.scalar(text("SELECT pg_database_size(current_database())"))
        revision = await db.scalar(
            text(
                "SELECT CASE WHEN to_regclass('public.alembic_version') IS NULL THEN NULL "
                "ELSE (SELECT string_agg(version_num, ',' ORDER BY version_num) "
                "FROM alembic_version) END"
            )
        )
        vector = await db.scalar(text("SELECT extversion FROM pg_extension WHERE extname = 'vector'"))
        rows = await db.execute(
            text(
                "SELECT relname, n_live_tup, pg_total_relation_size(relid), "
                "last_autovacuum, last_autoanalyze FROM pg_stat_user_tables "
                "WHERE schemaname = 'public' ORDER BY pg_total_relation_size(relid) DESC"
            )
        )
        tables = [
            TableStat(
                name=name,
                live_rows=int(live or 0),
                total_bytes=int(size_bytes or 0),
                last_autovacuum=vacuum,
                last_autoanalyze=analyze,
            )
            for name, live, size_bytes, vacuum, analyze in rows
        ]
    except Exception as exc:
        logger.exception("Database diagnostics failed")
        return DatabaseDiagnostics(
            connected=False,
            server_version=None,
            database_size_bytes=None,
            current_revision=None,
            head_revision=head,
            migrations_up_to_date=None,
            pgvector_installed=False,
            pgvector_version=None,
            pool=_pool_status(),
            tables=[],
            error_type=type(exc).__name__,
        )
    return DatabaseDiagnostics(
        connected=True,
        server_version=str(version) if version else None,
        database_size_bytes=int(size) if size is not None else None,
        current_revision=revision,
        head_revision=head,
        migrations_up_to_date=(revision == head) if revision and head else None,
        pgvector_installed=vector is not None,
        pgvector_version=vector,
        pool=_pool_status(),
        tables=tables,
    )


async def database_reachable() -> bool:
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


# --- MongoDB / GridFS -------------------------------------------------------------------


@dataclass(frozen=True)
class CleanupSummary:
    pending: int
    resolved: int
    exhausted: int


@dataclass(frozen=True)
class StorageDiagnostics:
    active_provider: str
    mongodb_configured: bool
    mongodb_connected: bool
    mongodb_database: str | None
    gridfs_bucket: str
    gridfs_files: int | None
    gridfs_chunks: int | None
    gridfs_total_bytes: int | None
    references_by_provider: dict[str, int]
    gridfs_references: int
    orphans_checked: bool
    orphan_files: int | None
    orphan_bytes: int | None
    orphan_sample: list[str]
    missing_files: int | None
    missing_sample: list[str]
    orphan_scan_truncated: bool
    cleanup: CleanupSummary
    error_type: str | None = None


async def _references(db: AsyncSession) -> tuple[dict[str, int], set[str]]:
    """Every stored-file reference in PostgreSQL: count per provider, and
    the GridFS ids themselves."""
    counts: dict[str, int] = {}
    gridfs: set[str] = set()
    sources = (
        (Resume.storage_provider, Resume.storage_path),
        (AcademicDocument.storage_provider, AcademicDocument.storage_path),
        (Candidate.tenth_marks_card_storage_provider, Candidate.tenth_marks_card_storage_path),
        (
            ProgramEnrollment.agreement_document_storage_provider,
            ProgramEnrollment.agreement_document_storage_path,
        ),
    )
    for provider_col, path_col in sources:
        for provider, path in await db.execute(
            select(provider_col, path_col).where(provider_col.is_not(None), path_col.is_not(None))
        ):
            counts[provider] = counts.get(provider, 0) + 1
            if provider == GRIDFS_PROVIDER:
                gridfs.add(str(path))
    return counts, gridfs


async def cleanup_summary(db: AsyncSession) -> CleanupSummary:
    from app.services.candidate_deletion_service import AUTO_RETRY_MAX_ATTEMPTS

    T = FileCleanupTask  # noqa: N806
    pending, resolved, exhausted = (
        await db.execute(
            select(
                func.count(T.id).filter(T.status == FileCleanupStatus.PENDING.value),
                func.count(T.id).filter(T.status == FileCleanupStatus.RESOLVED.value),
                func.count(T.id).filter(
                    T.status == FileCleanupStatus.PENDING.value,
                    T.attempts >= AUTO_RETRY_MAX_ATTEMPTS,
                ),
            )
        )
    ).one()
    return CleanupSummary(int(pending), int(resolved), int(exhausted))


async def storage(db: AsyncSession, *, check_orphans: bool) -> StorageDiagnostics:
    """`check_orphans` compares every GridFS file id with PostgreSQL's
    references (bounded by ORPHAN_SCAN_LIMIT) — an explicit, read-only
    request from the control center, never run on page load."""
    from app.db import mongo
    from app.integrations.storage.mongo_gridfs import BUCKET_NAME

    settings = get_settings()
    counts, gridfs_refs = await _references(db)
    summary = await cleanup_summary(db)
    configured = bool(settings.mongodb_uri)
    connected = await mongo.ping_mongo() if configured else False
    files = chunks = total = None
    orphan_files = orphan_bytes = missing = None
    orphan_sample: list[str] = []
    missing_sample: list[str] = []
    truncated = False
    error_type = None
    if connected:
        try:
            database_ = mongo.get_mongo_database()
            files_coll = database_[f"{BUCKET_NAME}.files"]
            files = await files_coll.count_documents({})
            chunks = await database_[f"{BUCKET_NAME}.chunks"].estimated_document_count()
            agg = await (
                await files_coll.aggregate([{"$group": {"_id": None, "bytes": {"$sum": "$length"}}}])
            ).to_list(1)
            total = int(agg[0]["bytes"]) if agg else 0
            if check_orphans:
                seen: set[str] = set()
                orphan_files = 0
                orphan_bytes = 0
                cursor = files_coll.find({}, {"_id": 1, "length": 1}).limit(ORPHAN_SCAN_LIMIT + 1)
                async for document in cursor:
                    if len(seen) >= ORPHAN_SCAN_LIMIT:
                        truncated = True
                        break
                    file_id = str(document["_id"])
                    seen.add(file_id)
                    if file_id not in gridfs_refs:
                        orphan_files += 1
                        orphan_bytes += int(document.get("length") or 0)
                        if len(orphan_sample) < 20:
                            orphan_sample.append(file_id)
                if not truncated:
                    absent = sorted(gridfs_refs - seen)
                    missing = len(absent)
                    missing_sample = absent[:20]
        except Exception as exc:
            logger.exception("GridFS diagnostics failed")
            error_type = type(exc).__name__
    return StorageDiagnostics(
        active_provider=settings.resume_storage_provider,
        mongodb_configured=configured,
        mongodb_connected=connected,
        mongodb_database=settings.mongodb_database if configured else None,
        gridfs_bucket=BUCKET_NAME,
        gridfs_files=files,
        gridfs_chunks=chunks,
        gridfs_total_bytes=total,
        references_by_provider=counts,
        gridfs_references=len(gridfs_refs),
        orphans_checked=check_orphans and connected and error_type is None,
        orphan_files=orphan_files,
        orphan_bytes=orphan_bytes,
        orphan_sample=orphan_sample,
        missing_files=missing,
        missing_sample=missing_sample,
        orphan_scan_truncated=truncated,
        cleanup=summary,
        error_type=error_type,
    )


# --- backups ---------------------------------------------------------------------------


@dataclass(frozen=True)
class BackupStatus:
    #: not_configured / missing / unreadable / ok / stale / failed / offsite_failed
    state: str
    status_file_configured: bool
    detail: str
    report: dict[str, Any] = field(default_factory=dict)
    reported_at: datetime | None = None


def _parse_time(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


#: The only keys of the backup script's status file passed to the browser.
_BACKUP_KEYS = (
    "outcome",
    "stamp",
    "started_at",
    "finished_at",
    "failed_step",
    "backup_dir",
    "total_bytes",
    "checksums_verified",
    "postgres",
    "mongodb",
    "uploads",
    "offsite",
    "last_success",
)


def backups(now: datetime | None = None) -> BackupStatus:
    """What deploy/vps/scripts/backup.sh last reported in its status file
    (BACKUP_STATUS_FILE). A backup counts as good only when the script
    itself reported success with verified checksums — never because a
    backup directory exists."""
    now = now or datetime.now(UTC)
    path = get_settings().backup_status_file
    if not path:
        return BackupStatus(
            state="not_configured",
            status_file_configured=False,
            detail=(
                "BACKUP_STATUS_FILE is not set, so backups are not reported here. On the VPS, "
                "set it to the status file backup.sh writes (docs/deployment-vps.md)."
            ),
        )
    if not os.path.exists(path):
        return BackupStatus(
            state="missing",
            status_file_configured=True,
            detail="No backup has reported a status yet (the status file does not exist).",
        )
    try:
        with open(path, encoding="utf-8") as handle:
            raw = json.load(handle)
        if not isinstance(raw, dict):
            raise ValueError("not an object")
    except Exception as exc:
        return BackupStatus(
            state="unreadable",
            status_file_configured=True,
            detail=f"The backup status file could not be read ({type(exc).__name__}).",
        )
    report = {key: raw[key] for key in _BACKUP_KEYS if key in raw}
    finished = _parse_time(raw.get("finished_at"))
    outcome = raw.get("outcome")
    if outcome == "failed":
        state, detail = "failed", f"The last backup failed during: {raw.get('failed_step') or 'unknown step'}."
    elif outcome not in ("success", "offsite_failed") or raw.get("checksums_verified") is not True:
        state, detail = "unreadable", "The status file does not report a verified backup."
    elif finished is None or now - finished > BACKUP_STALE_AFTER:
        state, detail = "stale", "The last successful backup is older than 36 hours."
    elif outcome == "offsite_failed":
        state, detail = "offsite_failed", "The local backup is complete, but the off-site copy failed."
    else:
        state, detail = "ok", "The last backup completed and its checksums were verified."
    return BackupStatus(
        state=state,
        status_file_configured=True,
        detail=detail,
        report=report,
        reported_at=finished,
    )


# --- email ------------------------------------------------------------------------------

_EMAIL_ACTIONS = {
    "CANDIDATE_EMAIL_SENT": "sent",
    "GENERAL_EMAIL_SENT": "sent",
    "CANDIDATE_EMAIL_FAILED": "failed",
    "GENERAL_EMAIL_FAILED": "failed",
    "CANDIDATE_EMAIL_UNCERTAIN": "uncertain",
    "GENERAL_EMAIL_UNCERTAIN": "uncertain",
}


@dataclass(frozen=True)
class EmailFailure:
    occurred_at: datetime
    action: str
    organization_name: str | None
    organization_slug: str | None


@dataclass(frozen=True)
class EmailDelivery:
    sent: int
    failed: int
    uncertain: int
    recent_failures: list[EmailFailure]


async def email_delivery(
    db: AsyncSession, *, since: datetime, organization_id: Any = None
) -> EmailDelivery:
    """Staff-sent email outcomes recorded in the organizations' Activity
    logs since `since`. Recipients are never returned. System emails sent
    inline (verification codes, welcome emails) are delivered synchronously
    and have no queue: there is nothing pending to show."""
    conditions = [Activity.action.in_(list(_EMAIL_ACTIONS)), Activity.created_at >= since]
    if organization_id is not None:
        conditions.append(Activity.organization_id == organization_id)
    totals = {"sent": 0, "failed": 0, "uncertain": 0}
    for action, n in await db.execute(
        select(Activity.action, func.count(Activity.id)).where(*conditions).group_by(Activity.action)
    ):
        totals[_EMAIL_ACTIONS[action]] += int(n)
    failures = [
        EmailFailure(occurred_at=at, action=action, organization_name=name, organization_slug=slug)
        for at, action, name, slug in await db.execute(
            select(Activity.created_at, Activity.action, Organization.name, Organization.slug)
            .outerjoin(Organization, Organization.id == Activity.organization_id)
            .where(
                *conditions,
                Activity.action.in_([a for a, kind in _EMAIL_ACTIONS.items() if kind != "sent"]),
            )
            .order_by(Activity.created_at.desc())
            .limit(25)
        )
    ]
    return EmailDelivery(recent_failures=failures, **totals)


# --- background jobs --------------------------------------------------------------------


@dataclass(frozen=True)
class JobsDiagnostics:
    loop_running: bool
    loop_started_at: datetime | None
    last_tick_at: Any
    jobs: list[Any]
    pending_reminders: int
    overdue_reminders: int
    cleanup: CleanupSummary
    queue_backend: str


async def jobs(db: AsyncSession) -> JobsDiagnostics:
    from app.core import calendar_reminders as loop

    now = datetime.now(UTC)
    due_filter = (
        CalendarEvent.reminder_minutes_before.is_not(None),
        CalendarEvent.reminder_fired_at.is_(None),
    )
    pending = int(await db.scalar(select(func.count(CalendarEvent.id)).where(*due_filter)) or 0)
    # Due more than two loop intervals ago and still unfired.
    overdue = int(
        await db.scalar(
            select(func.count(CalendarEvent.id)).where(
                *due_filter,
                CalendarEvent.start_at
                - func.make_interval(0, 0, 0, 0, 0, CalendarEvent.reminder_minutes_before)
                < now - timedelta(minutes=2),
                CalendarEvent.start_at > now - timedelta(days=1),
            )
        )
        or 0
    )
    return JobsDiagnostics(
        loop_running=loop.loop_running(),
        loop_started_at=loop.loop_state.get("started_at"),  # type: ignore[arg-type]
        last_tick_at=loop.loop_state.get("last_tick_at"),
        jobs=list(loop.job_stats.values()),
        pending_reminders=pending,
        overdue_reminders=overdue,
        cleanup=await cleanup_summary(db),
        queue_backend="in-process loop (no Redis/Celery/Arq worker is deployed)",
    )
