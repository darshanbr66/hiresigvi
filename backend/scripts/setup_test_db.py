"""Creates and migrates the dedicated backend test database.

Run from backend/. The target is TEST_DATABASE_URL (environment, or
backend/.env), and it must pass the checks in tests/database_guard.py: a
local PostgreSQL database whose name ends in `_test` and differs from
DATABASE_URL's, outside production/staging. The target is printed before
anything happens; the development and production databases are never
connected to by this script.

    python scripts/setup_test_db.py
        Creates the database (owned by TEST_DATABASE_URL's user) and the
        `vector` extension if either is missing, then runs `alembic upgrade
        head` against it as that user. Creating needs a PostgreSQL
        administrator (default user `postgres`; password from PGPASSWORD, or
        prompted). When both already exist, no administrator is needed and
        only the migrations run.

    python scripts/setup_test_db.py --recreate --confirm <test database name>
        Drops the test database and creates it again from scratch (for a test
        database left with stray rows). Refused unless --confirm repeats the
        exact name, and only ever for a database that passed the checks.

Tests also bring an existing test database up to the latest migration on
their own (tests/conftest.py); this script is for the first setup.
"""

import argparse
import getpass
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import psycopg  # noqa: E402
from psycopg import sql  # noqa: E402

from tests.database_guard import (  # noqa: E402
    UnsafeTestDatabaseError,
    check_test_database,
    configured_values,
    connect_kwargs,
    describe,
    migrate,
)


def _admin_password(host: str, port: int, user: str) -> str:
    return os.environ.get("PGPASSWORD") or getpass.getpass(
        f"Password for PostgreSQL administrator {user!r} on {host}:{port}: "
    )


def _admin_connection(
    host: str, port: int, user: str, password: str, dbname: str
) -> psycopg.Connection:
    return psycopg.connect(
        host=host, port=port, user=user, password=password, dbname=dbname, autocommit=True
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--admin-user", default="postgres")
    parser.add_argument("--recreate", action="store_true")
    parser.add_argument("--confirm", default=None)
    args = parser.parse_args()

    test_url_raw, dev_url_raw, environment = configured_values(os.environ)
    try:
        url = check_test_database(test_url_raw, dev_url=dev_url_raw, environment=environment)
    except UnsafeTestDatabaseError as exc:
        print(f"Refused: {exc}", file=sys.stderr)
        return 2
    name = url.database
    assert name is not None
    host, port = url.host or "localhost", url.port or 5432

    print(f"Test database:        {describe(url)}")
    if dev_url_raw:
        from sqlalchemy.engine import make_url

        print(f"Development database: {describe(make_url(dev_url_raw))} (never touched)")

    if args.recreate and args.confirm != name:
        print(f"Refused: --recreate needs --confirm {name}", file=sys.stderr)
        return 2

    # Does the database exist, with the extension? Ask as the test user when
    # it can connect; otherwise the administrator is needed anyway.
    needs_admin = args.recreate
    if not needs_admin:
        try:
            with psycopg.connect(**connect_kwargs(url)) as conn:
                has_vector = conn.execute(
                    "select 1 from pg_extension where extname = 'vector'"
                ).fetchone()
            needs_admin = has_vector is None
        except psycopg.OperationalError as exc:
            if "does not exist" not in str(exc):
                print(f"Could not connect as {url.username}: {exc}", file=sys.stderr)
                return 1
            needs_admin = True

    if needs_admin:
        password = _admin_password(host, port, args.admin_user)
        with _admin_connection(host, port, args.admin_user, password, "postgres") as admin:
            exists = admin.execute(
                "select 1 from pg_database where datname = %s", (name,)
            ).fetchone()
            if exists and args.recreate:
                print(f"Dropping {name} (--recreate --confirm {name}) …")
                admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))
                exists = None
            if not exists:
                print(f"Creating {name}, owned by {url.username} …")
                admin.execute(
                    sql.SQL("CREATE DATABASE {} OWNER {}").format(
                        sql.Identifier(name), sql.Identifier(url.username or "")
                    )
                )
        # The extension is created by the administrator (the app role isn't a
        # superuser); the migration's own CREATE EXTENSION is then a no-op.
        with _admin_connection(host, port, args.admin_user, password, name) as admin_db:
            admin_db.execute("CREATE EXTENSION IF NOT EXISTS vector")
            print("Extension vector ready.")

    print("Running migrations (alembic upgrade head) as", url.username, "…")
    revision = migrate(url, test_url_raw or "")
    print(f"Done: {describe(url)} is at {revision}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
