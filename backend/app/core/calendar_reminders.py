"""The in-process background loop.

There is no queue worker on this deployment (no Redis/Celery/Arq process is
provisioned — docs/architecture.md § 12), so the API process itself runs a
small loop every `_POLL_INTERVAL_SECONDS` for as long as it is alive. Each
tick it:

1. refreshes the control center's platform switches
   (app/core/runtime_settings.py) — so a switch changed by another process
   is picked up within a minute;
2. unless "Background job processing" is switched off, runs the jobs that
   are due:

   - `calendar_reminders` — every tick:
     `calendar_reminder_service.process_due_reminders`. A best-effort
     latency improvement, not the sole delivery mechanism: every staff
     notification poll also calls the same function for its own
     organization (app/api/v1/recruiter/notifications.py). The underlying
     claim is a single atomic UPDATE, so a reminder can never fire twice.
   - `file_cleanup_retry` — every `_CLEANUP_EVERY_TICKS` ticks, while
     "Automatic file cleanup retry" is on: retries stored files a candidate
     deletion could not remove
     (candidate_deletion_service.auto_retry_pending_cleanups).

Spans every tenant, so it starts under `rls_bypass` — a genuine
system-level job with no single caller's tenant (app/db/rls.py). Each job's
last run, outcome and error class are kept in memory (`job_stats`) for the
control center's Background Jobs page; they reset when the process restarts.
"""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.core.runtime_settings import (
    AUTO_RETRY_FILE_CLEANUP,
    BACKGROUND_PROCESSING,
    get_platform_flag,
    refresh_platform_flags,
)
from app.db.rls import rls_bypass
from app.db.session import AsyncSessionLocal
from app.services.calendar_reminder_service import process_due_reminders

logger = get_logger(__name__)

_POLL_INTERVAL_SECONDS = 60
#: File cleanup retries run every 5 minutes.
_CLEANUP_EVERY_TICKS = 5

_task: asyncio.Task[None] | None = None
_tick = 0


@dataclass
class JobStats:
    name: str
    description: str
    interval_seconds: int
    runs: int = 0
    failures: int = 0
    skipped: int = 0
    last_started_at: datetime | None = None
    last_finished_at: datetime | None = None
    last_outcome: str | None = None  # success / failed / skipped
    last_error_type: str | None = None
    last_result: int | None = None
    running: bool = False


job_stats: dict[str, JobStats] = {
    "calendar_reminders": JobStats(
        name="calendar_reminders",
        description="Fires due calendar-event reminder notifications.",
        interval_seconds=_POLL_INTERVAL_SECONDS,
    ),
    "file_cleanup_retry": JobStats(
        name="file_cleanup_retry",
        description="Retries stored files a candidate deletion could not remove.",
        interval_seconds=_POLL_INTERVAL_SECONDS * _CLEANUP_EVERY_TICKS,
    ),
}

loop_state: dict[str, datetime | bool | None] = {"started_at": None, "last_tick_at": None}


def loop_running() -> bool:
    return _task is not None and not _task.done()


async def _reminders(db: AsyncSession) -> int:
    async with rls_bypass(db):
        fired = await process_due_reminders(db)
    await db.commit()
    return fired


async def _file_cleanup(db: AsyncSession) -> int:
    from app.services.candidate_deletion_service import auto_retry_pending_cleanups

    async with rls_bypass(db):
        return await auto_retry_pending_cleanups(db)


async def run_job(name: str, job: Callable[[AsyncSession], Awaitable[int]]) -> None:
    """Runs one job in its own session, recording its stats. Never raises:
    the loop must survive any one job failing."""
    stats = job_stats[name]
    stats.running = True
    stats.last_started_at = datetime.now(UTC)
    try:
        async with AsyncSessionLocal() as db:
            result = await job(db)
        stats.runs += 1
        stats.last_outcome = "success"
        stats.last_error_type = None
        stats.last_result = result
        if result:
            logger.info(
                "Background job ran", extra={"extra_fields": {"job": name, "result": result}}
            )
    except Exception as exc:
        stats.runs += 1
        stats.failures += 1
        stats.last_outcome = "failed"
        stats.last_error_type = type(exc).__name__
        logger.exception("Background job failed", extra={"extra_fields": {"job": name}})
    finally:
        stats.running = False
        stats.last_finished_at = datetime.now(UTC)


def _skip(name: str) -> None:
    stats = job_stats[name]
    stats.skipped += 1
    stats.last_outcome = "skipped"


async def tick() -> None:
    global _tick
    _tick += 1
    loop_state["last_tick_at"] = datetime.now(UTC)
    try:
        async with AsyncSessionLocal() as db:
            await refresh_platform_flags(db)
    except Exception:
        logger.exception("Could not refresh the platform switches")

    if not get_platform_flag(BACKGROUND_PROCESSING):
        _skip("calendar_reminders")
        if _tick % _CLEANUP_EVERY_TICKS == 0:
            _skip("file_cleanup_retry")
        return
    await run_job("calendar_reminders", _reminders)
    if _tick % _CLEANUP_EVERY_TICKS == 0:
        if get_platform_flag(AUTO_RETRY_FILE_CLEANUP):
            await run_job("file_cleanup_retry", _file_cleanup)
        else:
            _skip("file_cleanup_retry")


async def _poll_forever() -> None:
    while True:
        try:
            await tick()
        except Exception:  # never let the loop die
            logger.exception("Background loop tick failed")
        await asyncio.sleep(_POLL_INTERVAL_SECONDS)


def start_reminder_loop() -> None:
    global _task
    if _task is None:
        loop_state["started_at"] = datetime.now(UTC)
        _task = asyncio.create_task(_poll_forever())


async def stop_reminder_loop() -> None:
    global _task
    if _task is not None:
        _task.cancel()
        try:
            await _task
        except asyncio.CancelledError:
            pass
        _task = None
