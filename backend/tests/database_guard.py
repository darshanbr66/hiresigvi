"""The test database: which one, and the checks that keep tests (and the
setup script, `scripts/setup_test_db.py`) away from any other database.

Backend tests never run against the development or production database.
They use `TEST_DATABASE_URL` (from the environment, or `backend/.env`),
which must name a dedicated, local PostgreSQL database whose name ends in
`_test` and differs from the one `DATABASE_URL` names. Anything else is
refused before a single connection is opened. See docs/developer-guide.md
§ Backend tests.
"""

from collections.abc import Mapping
from pathlib import Path
from typing import Any

from dotenv import dotenv_values
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError

BACKEND_DIR = Path(__file__).resolve().parent.parent
ENV_FILE = BACKEND_DIR / ".env"

#: Only a database on this machine may be a test database.
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
#: Every test database's name ends with this.
REQUIRED_SUFFIX = "_test"
#: Environments in which tests and test-database setup are refused outright.
PROTECTED_ENVIRONMENTS = frozenset({"production", "prod", "staging"})

SETUP_HINT = (
    "Set TEST_DATABASE_URL in backend/.env (for example "
    "postgresql+psycopg://ai_recruitment:<password>@localhost:5432/ai_recruitment_v2_test) "
    "and create the database once with `python scripts/setup_test_db.py` "
    "(docs/developer-guide.md, section Backend tests)."
)


class UnsafeTestDatabaseError(RuntimeError):
    """The configured test database is missing or could be a real database."""


def configured_values(
    environ: Mapping[str, str], env_file: Path = ENV_FILE
) -> tuple[str | None, str | None, str]:
    """`(TEST_DATABASE_URL, DATABASE_URL, ENVIRONMENT)`, each from the
    environment first and `backend/.env` second, as the application's own
    settings resolve them."""
    file_values = dotenv_values(env_file) if env_file.exists() else {}

    def value(name: str) -> str | None:
        found = environ.get(name)
        if found is None:
            found = file_values.get(name)
        return found or None

    return (
        value("TEST_DATABASE_URL"),
        value("DATABASE_URL"),
        value("ENVIRONMENT") or "development",
    )


def _describe(url: URL) -> str:
    """The connection target without credentials."""
    return f"{url.host}:{url.port or 5432}/{url.database}"


def check_test_database(test_url: str | None, *, dev_url: str | None, environment: str) -> URL:
    """The parsed test database URL, or `UnsafeTestDatabaseError` if it is
    missing or could be anything but a dedicated local test database."""
    if environment.strip().lower() in PROTECTED_ENVIRONMENTS:
        raise UnsafeTestDatabaseError(
            f"ENVIRONMENT is {environment!r}: backend tests and test-database setup are "
            "refused in a production or staging environment."
        )
    if not test_url:
        raise UnsafeTestDatabaseError(f"TEST_DATABASE_URL is not set. {SETUP_HINT}")
    try:
        url = make_url(test_url)
    except ArgumentError as exc:
        raise UnsafeTestDatabaseError("TEST_DATABASE_URL is not a valid database URL.") from exc

    if not url.drivername.startswith("postgresql"):
        raise UnsafeTestDatabaseError("TEST_DATABASE_URL must be a PostgreSQL URL.")
    name = url.database or ""
    if not name.endswith(REQUIRED_SUFFIX) or name == REQUIRED_SUFFIX:
        raise UnsafeTestDatabaseError(
            f"The test database is {name!r}; its name must end with {REQUIRED_SUFFIX!r} "
            "so a real database can never be mistaken for it."
        )
    host = (url.host or "").strip("[]").lower()
    if host not in LOCAL_HOSTS:
        raise UnsafeTestDatabaseError(
            f"The test database is on {url.host!r}; only a local database "
            f"({', '.join(sorted(LOCAL_HOSTS))}) may be used for tests."
        )

    if dev_url:
        try:
            dev = make_url(dev_url)
        except ArgumentError:
            dev = None
        # The same name is refused whatever the host: a local alias of the
        # development database must not pass for the test database.
        if dev is not None and dev.database == name:
            raise UnsafeTestDatabaseError(
                f"TEST_DATABASE_URL names the development database ({_describe(dev)}). "
                "Tests need a separate database."
            )
    return url


def check_connected_database(url: URL, current_database: str) -> None:
    """After connecting: the server's own name for the database must be the
    one that passed `check_test_database` (a proxy or alias can't redirect
    tests to another database)."""
    if current_database != url.database:
        raise UnsafeTestDatabaseError(
            f"Connected to database {current_database!r}, not the test database "
            f"{url.database!r}. Refusing to continue."
        )


def describe(url: URL) -> str:
    """For messages and reports: `user@host:port/database`, no password."""
    return f"{url.username}@{_describe(url)}"


def connect_kwargs(url: URL) -> dict[str, Any]:
    """psycopg connection arguments for a checked test database URL."""
    return {
        "host": url.host,
        "port": url.port or 5432,
        "user": url.username,
        "password": url.password,
        "dbname": url.database,
    }


def _current_revision(url: URL) -> str | None:
    """The test database's alembic revision (None before the first
    migration), after confirming the server's name for it."""
    import psycopg

    with psycopg.connect(**connect_kwargs(url)) as conn:
        row = conn.execute("select current_database()").fetchone()
        assert row is not None
        check_connected_database(url, row[0])
        has_table = conn.execute("select to_regclass('public.alembic_version')").fetchone()
        if has_table is None or has_table[0] is None:
            return None
        version = conn.execute("select version_num from alembic_version").fetchone()
        return version[0] if version else None


def _head_revision() -> str:
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    head = ScriptDirectory.from_config(config).get_current_head()
    assert head is not None
    return head


def migrate(url: URL, raw_url: str) -> str:
    """`alembic upgrade head` against the test database only (a separate
    process, with DATABASE_URL pointing at it); returns the revision."""
    import os
    import subprocess
    import sys

    _current_revision(url)  # confirms the connected database first
    env = {**os.environ, "DATABASE_URL": raw_url}
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=BACKEND_DIR,
        env=env,
        check=True,
    )
    revision = _current_revision(url)
    assert revision is not None
    return revision


def prepare(url: URL, raw_url: str) -> str:
    """Before the test session: the test database exists, really is the test
    database, and is at the latest migration (brought up to it if behind).
    Never creates or drops a database (that is `scripts/setup_test_db.py`)."""
    import psycopg

    try:
        current = _current_revision(url)
    except psycopg.OperationalError as exc:
        raise UnsafeTestDatabaseError(
            f"Cannot connect to the test database {describe(url)}: {exc}. {SETUP_HINT}"
        ) from exc
    head = _head_revision()
    if current != head:
        return migrate(url, raw_url)
    return current
