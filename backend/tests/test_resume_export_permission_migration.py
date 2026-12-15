"""Migration 1b63956d7ae1: `application.resume.export` exists and is granted
to the system ORG_ADMIN and RECRUITER roles only; its downgrade removes the
permission and every grant.

Runs the real migration module against the test transaction, which the
fixtures roll back (tests/resume_export_migration.py), so it works whether
or not the local database is already at head.
"""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from tests.resume_export_migration import (
    EXPORT_PERMISSION,
    ensure_export_permission,
    permission_exists,
    roles_granted,
    run_migration,
)


async def test_upgrade_grants_only_org_admin_and_recruiter(db_connection: AsyncConnection) -> None:
    # From the pre-migration state, whatever the local database holds.
    await ensure_export_permission(db_connection)
    await run_migration(db_connection, "downgrade")
    assert not await permission_exists(db_connection)

    await run_migration(db_connection, "upgrade")

    assert await permission_exists(db_connection)
    assert await roles_granted(db_connection) == {"ORG_ADMIN", "RECRUITER"}
    description = await db_connection.scalar(
        text("SELECT description FROM permissions WHERE code = :code"),
        {"code": EXPORT_PERMISSION},
    )
    assert description == "Download the resumes of many applications at once."


async def test_read_only_roles_keep_application_read_without_export(
    db_connection: AsyncConnection,
) -> None:
    await ensure_export_permission(db_connection)
    result = await db_connection.execute(
        text(
            "SELECT r.name, p.code FROM roles r "
            "JOIN role_permissions rp ON rp.role_id = r.id "
            "JOIN permissions p ON p.id = rp.permission_id "
            "WHERE r.organization_id IS NULL "
            "AND r.name IN ('HIRING_MANAGER', 'INTERVIEWER')"
        )
    )
    granted: dict[str, set[str]] = {}
    for role, code in result:
        granted.setdefault(role, set()).add(code)
    for role in ("HIRING_MANAGER", "INTERVIEWER"):
        assert "application.read" in granted[role]
        assert EXPORT_PERMISSION not in granted[role]


async def test_downgrade_removes_the_permission_and_its_grants(
    db_connection: AsyncConnection,
) -> None:
    await ensure_export_permission(db_connection)
    await run_migration(db_connection, "downgrade")

    assert not await permission_exists(db_connection)
    assert await roles_granted(db_connection) == set()
    orphans = await db_connection.scalar(
        text(
            "SELECT count(*) FROM role_permissions rp "
            "LEFT JOIN permissions p ON p.id = rp.permission_id WHERE p.id IS NULL"
        )
    )
    assert orphans == 0
