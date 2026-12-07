"""The data migration that sets Zodiac Patent's recruitment contact to
zpr@zodiacpatent.com (alembic 5edb53ba3819). Runs the real upgrade()/downgrade()
against the test connection, inside the per-test transaction that is always
rolled back — nothing persists."""

import importlib.util
import uuid
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from tests.test_migration_careers_contact import _careers_org_with, _contact

_PATH = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "5edb53ba3819_set_zodiac_patent_contact_to_zpr.py"
)
_spec = importlib.util.spec_from_file_location("set_contact_to_zpr", _PATH)
assert _spec and _spec.loader
migration = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(migration)

NEW = "zpr@zodiacpatent.com"


def _run(sync_connection, step) -> None:
    with Operations.context(MigrationContext.configure(sync_connection)):
        step()


@pytest.mark.parametrize(
    "old", ["dbr@sigvitas.com", " DBR@Sigvitas.com ", "hr@zodiacpatent.com", None, "  "]
)
async def test_upgrade_replaces_the_retired_previous_or_missing_contact(
    db_connection: AsyncConnection, old: str | None
) -> None:
    await _careers_org_with(db_connection, old)

    await db_connection.run_sync(_run, migration.upgrade)
    assert await _contact(db_connection, "zodiac-patent") == NEW

    # Downgrade restores the previous Zodiac default — never a Sigvitas address.
    await db_connection.run_sync(_run, migration.downgrade)
    assert await _contact(db_connection, "zodiac-patent") == "hr@zodiacpatent.com"


async def test_upgrade_keeps_a_contact_that_was_set_deliberately(
    db_connection: AsyncConnection,
) -> None:
    await _careers_org_with(db_connection, "careers@zodiacpatent.com")

    await db_connection.run_sync(_run, migration.upgrade)
    assert await _contact(db_connection, "zodiac-patent") == "careers@zodiacpatent.com"
    await db_connection.run_sync(_run, migration.downgrade)
    assert await _contact(db_connection, "zodiac-patent") == "careers@zodiacpatent.com"


async def test_upgrade_leaves_other_organizations_alone(db_connection: AsyncConnection) -> None:
    await _careers_org_with(db_connection, "dbr@sigvitas.com")
    other_slug = f"other-{uuid.uuid4().hex[:8]}"
    await db_connection.execute(
        text(
            "INSERT INTO organizations (id, name, slug, careers_contact_email) "
            "VALUES (:id, 'Other', :slug, 'dbr@sigvitas.com')"
        ),
        {"id": uuid.uuid4(), "slug": other_slug},
    )

    await db_connection.run_sync(_run, migration.upgrade)
    assert await _contact(db_connection, other_slug) == "dbr@sigvitas.com"
    assert await _contact(db_connection, "zodiac-patent") == NEW
