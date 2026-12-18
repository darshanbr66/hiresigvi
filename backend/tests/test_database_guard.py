"""The test-database guard (tests/database_guard.py): tests and the setup
script refuse every database that could be a real one."""

from pathlib import Path

import pytest

from tests.database_guard import (
    UnsafeTestDatabaseError,
    check_connected_database,
    check_test_database,
    configured_values,
)

DEV = "postgresql+psycopg://app:secret@localhost:5432/ai_recruitment_v2"
TEST = "postgresql+psycopg://app:secret@localhost:5432/ai_recruitment_v2_test"


def test_a_local_test_database_other_than_development_is_accepted() -> None:
    url = check_test_database(TEST, dev_url=DEV, environment="development")
    assert url.database == "ai_recruitment_v2_test"
    for host in ("127.0.0.1", "[::1]"):
        check_test_database(
            f"postgresql+psycopg://app:secret@{host}:5432/x_test",
            dev_url=DEV,
            environment="development",
        )


@pytest.mark.parametrize(
    ("test_url", "dev_url", "environment", "reason"),
    [
        (None, DEV, "development", "not set"),
        ("", DEV, "development", "not set"),
        ("not a url", DEV, "development", "not a valid"),
        ("mysql://app:secret@localhost/x_test", DEV, "development", "PostgreSQL"),
        # The development database itself, by any spelling of its address.
        (DEV, DEV, "development", "must end with '_test'"),
        (
            "postgresql+psycopg://other:pw@127.0.0.1:5433/dev_test",
            "postgresql+psycopg://app:pw@localhost:5432/dev_test",
            "development",
            "development database",
        ),
        # A name that merely isn't marked as a test database.
        ("postgresql+psycopg://app:pw@localhost/ai_recruitment", DEV, "development", "_test"),
        ("postgresql+psycopg://app:pw@localhost/_test", DEV, "development", "_test"),
        ("postgresql+psycopg://app:pw@localhost/testing", DEV, "development", "_test"),
        # A remote (hosted, production) server, even with a test-like name.
        (
            "postgresql+psycopg://app:pw@dpg-abc123-a.oregon-postgres.render.com/x_test",
            DEV,
            "development",
            "only a local database",
        ),
        ("postgresql+psycopg://app:pw@10.0.0.5/x_test", DEV, "development", "local"),
        # Never in production or staging, whatever the URL.
        (TEST, DEV, "production", "production"),
        (TEST, DEV, "Staging", "staging"),
    ],
)
def test_anything_that_could_be_a_real_database_is_refused(
    test_url: str | None, dev_url: str, environment: str, reason: str
) -> None:
    with pytest.raises(UnsafeTestDatabaseError, match=reason):
        check_test_database(test_url, dev_url=dev_url, environment=environment)


def test_the_connected_database_must_be_the_checked_one() -> None:
    url = check_test_database(TEST, dev_url=DEV, environment="development")
    check_connected_database(url, "ai_recruitment_v2_test")
    with pytest.raises(UnsafeTestDatabaseError, match="Refusing"):
        check_connected_database(url, "ai_recruitment_v2")


def test_values_come_from_the_environment_before_the_env_file(tmp_path: Path) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text(
        f"DATABASE_URL={DEV}\nTEST_DATABASE_URL=postgresql+psycopg://a:b@localhost/file_test\n",
        encoding="utf-8",
    )
    assert configured_values({}, env_file) == (
        "postgresql+psycopg://a:b@localhost/file_test",
        DEV,
        "development",
    )
    assert configured_values({"TEST_DATABASE_URL": TEST, "ENVIRONMENT": "ci"}, env_file) == (
        TEST,
        DEV,
        "ci",
    )
    assert configured_values({}, tmp_path / "missing.env") == (None, None, "development")


def test_the_suite_is_running_on_the_test_database() -> None:
    """What every other test relies on: the application's engine points at
    the checked test database, not DATABASE_URL from .env."""
    from app.core.config import get_settings
    from app.db.session import engine
    from tests.conftest import TEST_DATABASE

    assert engine.url.database == TEST_DATABASE.database
    assert engine.url.database is not None and engine.url.database.endswith("_test")
    assert get_settings().database_url.endswith(f"/{TEST_DATABASE.database}")
    _, dev_url, _ = configured_values({})
    if dev_url:
        from sqlalchemy.engine import make_url

        assert make_url(dev_url).database != engine.url.database
