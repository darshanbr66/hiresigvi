"""The `application.resume.export` permission migration (1b63956d7ae1), run
inside a test's own transaction — the convention of
tests/test_candidate_intake_migration.py. The fixtures roll the transaction
back, so nothing it does survives the test.

Tests run against the local database (docs/developer-guide.md § 7), which
may still be one revision behind this migration. `ensure_export_permission`
then applies the *real* migration — not a hand-written grant — so the
preview tests exercise exactly the roles the migration grants. Once the
database is at head it does nothing.
"""

import importlib.util
from pathlib import Path
from typing import Any

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

EXPORT_PERMISSION = "application.resume.export"

MIGRATION_FILE = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "1b63956d7ae1_resume_export_permission.py"
)


def _load_migration() -> Any:
    spec = importlib.util.spec_from_file_location("resume_export_migration", MIGRATION_FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def run_migration(db_connection: AsyncConnection, step: str) -> None:
    """Runs the migration's `upgrade` or `downgrade` the way Alembic does,
    with the RLS bypass on (transaction-local, so it can't leak)."""
    module = _load_migration()

    def run(sync_connection: Any) -> None:
        sync_connection.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        try:
            with Operations.context(MigrationContext.configure(sync_connection)):
                getattr(module, step)()
        finally:
            sync_connection.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))

    await db_connection.run_sync(run)


async def permission_exists(db_connection: AsyncConnection) -> bool:
    found = await db_connection.scalar(
        text("SELECT count(*) FROM permissions WHERE code = :code"),
        {"code": EXPORT_PERMISSION},
    )
    return bool(found)


async def roles_granted(db_connection: AsyncConnection) -> set[str]:
    """Names of the system roles granted the export permission."""
    result = await db_connection.execute(
        text(
            "SELECT r.name FROM roles r "
            "JOIN role_permissions rp ON rp.role_id = r.id "
            "JOIN permissions p ON p.id = rp.permission_id "
            "WHERE p.code = :code AND r.organization_id IS NULL"
        ),
        {"code": EXPORT_PERMISSION},
    )
    return {name for (name,) in result}


async def ensure_export_permission(db_connection: AsyncConnection) -> None:
    if not await permission_exists(db_connection):
        await run_migration(db_connection, "upgrade")
