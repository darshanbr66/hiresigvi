"""Where a self-service application was submitted from: the city and its
status (app/services/application_location_service.py, docs/security.md § 6b).

The candidate's browser resolves the city itself, so the server only ever
receives the outcome and the city — never coordinates. Real HTTP, database
(RLS included) and apply flows; the only stand-in is the education AI
(`fake_ai`, as in tests/test_apply_flow.py).
"""

import importlib.util
import logging
from pathlib import Path
from typing import Any

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.db.rls import rls_bypass
from app.models.application import Application, ApplicationLocationSource
from app.models.candidate import Candidate
from app.models.user import User
from app.schemas.application_location import SubmissionLocationInput
from app.services import application_draft_service
from app.services.education import job_qualification_service
from tests.conftest import make_minimal_pdf
from tests.org_setup import bootstrap_org
from tests.public_apply import _verify_email_at, profile_form
from tests.test_apply_flow import FakeEducationAI, _save_education, _setup, _start, _upload
from tests.test_programs import _public, _published, declaration

# --- Helpers ---------------------------------------------------------------------


@pytest.fixture
def education_ai(monkeypatch: pytest.MonkeyPatch) -> FakeEducationAI:
    """The education AI stand-in of tests/test_apply_flow.py."""
    fake = FakeEducationAI()
    monkeypatch.setattr(job_qualification_service, "get_education_ai_provider", lambda: fake)
    monkeypatch.setattr(application_draft_service, "get_education_ai_provider", lambda: fake)
    return fake


SHARED = {"location_source": "BROWSER_GPS", "location_city": "Mysuru"}
#: What an outdated or tampered client might still send alongside.
COORDINATES = {"location_latitude": "12.295810", "location_longitude": "76.639381"}
COORDINATE_FRAGMENTS = ("12.29", "12.30", "76.63", "76.64")


async def _ready(client: AsyncClient, slug: str, email: str) -> tuple[dict, dict]:
    ctx = await _setup(client, slug)
    auth = await _start(client, ctx, email)
    assert (await _save_education(client, ctx, auth)).status_code == 200
    assert (await _upload(client, ctx, auth)).status_code == 200
    return ctx, auth


async def _submit(client: AsyncClient, ctx: dict, auth: dict, location: dict[str, str]):
    return await client.post(
        f"{ctx['base']}/apply",
        data={**auth, **location},
        files={"resume": ("resume.pdf", make_minimal_pdf("Jane. B.Tech CSE."), "application/pdf")},
    )


async def _stored(db_session: AsyncSession, application_id: str) -> Application:
    async with rls_bypass(db_session):
        application = await db_session.get(Application, application_id)
        assert application is not None
        await db_session.refresh(application)
        return application


async def _recruiter_views(client: AsyncClient, ctx: dict, application_id: str) -> list[dict]:
    """The list row and the detail, after checking neither exposes anything
    but the status and the city."""
    listed = await client.get("/api/v1/recruiter/applications", headers=ctx["headers"])
    assert listed.status_code == 200, listed.text
    detail = await client.get(
        f"/api/v1/recruiter/applications/{application_id}", headers=ctx["headers"]
    )
    assert detail.status_code == 200, detail.text
    row = next(item for item in listed.json() if item["id"] == application_id)
    for body in (listed.text, detail.text):
        assert "latitude" not in body and "longitude" not in body
        assert not any(fragment in body for fragment in COORDINATE_FRAGMENTS)
    for view in (row, detail.json()):
        assert {key for key in view if key.startswith("submission_")} == {
            "submission_location_source",
            "submission_city",
        }
    return [row, detail.json()]


# --- Capture through the careers-site apply flow -----------------------------------


async def test_identified_city_is_stored_on_the_application_only(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    db_session: AsyncSession,
    db_connection: AsyncConnection,
    caplog: pytest.LogCaptureFixture,
) -> None:
    ctx, auth = await _ready(client, "loc-shared", "shared@example.com")
    with caplog.at_level(logging.DEBUG):
        # An outdated client also sending coordinates: they are ignored.
        submitted = await _submit(client, ctx, auth, {**SHARED, **COORDINATES})
    assert submitted.status_code == 201, submitted.text
    application_id = submitted.json()["id"]

    application = await _stored(db_session, application_id)
    assert application.submission_location_source == ApplicationLocationSource.BROWSER_GPS
    assert application.submission_city == "Mysuru"

    # Only the status and the city exist as columns, and the stored row
    # holds no trace of the coordinates that were sent.
    columns = set(
        await db_connection.scalars(
            text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_name = 'applications' AND column_name LIKE 'submission_%'"
            )
        )
    )
    assert columns == {"submission_location_source", "submission_city"}
    async with rls_bypass(db_session):
        row_text = await db_session.scalar(
            text("SELECT row_to_json(a)::text FROM applications a WHERE id = :id"),
            {"id": application_id},
        )
    assert row_text is not None
    assert not any(fragment in row_text for fragment in COORDINATE_FRAGMENTS)
    logged = "\n".join(
        f"{record.getMessage()} {getattr(record, 'extra_fields', '')}" for record in caplog.records
    )
    assert not any(fragment in logged for fragment in COORDINATE_FRAGMENTS)

    # The profile's (residential) location is the candidate's own answer,
    # untouched by where they applied from.
    async with rls_bypass(db_session):
        candidate = await db_session.get(Candidate, application.candidate_id)
        assert candidate is not None and candidate.location == "Chennai"

    for view in await _recruiter_views(client, ctx, application_id):
        assert view["submission_city"] == "Mysuru"
        assert view["submission_location_source"] == "BROWSER_GPS"


@pytest.mark.parametrize(
    "source",
    [
        # Declined the browser prompt.
        ApplicationLocationSource.PERMISSION_DENIED,
        # No position: unsupported browser, no fix, or a geolocation timeout.
        ApplicationLocationSource.UNAVAILABLE,
        # Chose "Not now", withdrew sharing, or never asked.
        ApplicationLocationSource.NOT_SHARED,
        # Position obtained, but the lookup failed, timed out or found no
        # city ("city unavailable").
        ApplicationLocationSource.GEOCODING_FAILED,
    ],
)
async def test_every_outcome_without_a_city_still_submits(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    db_session: AsyncSession,
    source: ApplicationLocationSource,
) -> None:
    slug = source.value.lower().replace("_", "-")
    ctx, auth = await _ready(client, f"loc-{slug}", f"{slug}@example.com")
    submitted = await _submit(client, ctx, auth, {"location_source": source.value})
    assert submitted.status_code == 201, submitted.text

    application = await _stored(db_session, submitted.json()["id"])
    assert application.submission_location_source == source
    # No city is invented when none was identified.
    assert application.submission_city is None
    for view in await _recruiter_views(client, ctx, submitted.json()["id"]):
        assert view["submission_city"] is None
        assert view["submission_location_source"] == source.value


async def test_a_client_that_reports_nothing_records_nothing(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    db_session: AsyncSession,
) -> None:
    ctx, auth = await _ready(client, "loc-legacy", "legacy@example.com")
    submitted = await _submit(client, ctx, auth, {})
    assert submitted.status_code == 201, submitted.text
    application = await _stored(db_session, submitted.json()["id"])
    assert application.submission_location_source is None
    assert application.submission_city is None


@pytest.mark.parametrize(
    "location",
    [
        # BROWSER_GPS means "city identified": it needs the city.
        {"location_source": "BROWSER_GPS"},
        {"location_source": "BROWSER_GPS", "location_city": "   "},
        # A city only comes with an identified, shared location.
        {"location_source": "NOT_SHARED", "location_city": "Mysuru"},
        {"location_source": "GEOCODING_FAILED", "location_city": "Mysuru"},
        # Not a city name.
        {"location_source": "BROWSER_GPS", "location_city": "<script>alert(1)</script>"},
        {"location_source": "BROWSER_GPS", "location_city": "12.2958, 76.6394"},
        {"location_source": "BROWSER_GPS", "location_city": "M" * 121},
        # Removed or unknown values.
        {"location_source": "BROWSER_GEOLOCATION"},
        {"location_source": "SOMEWHERE"},
        {"location_city": "Mysuru"},
    ],
)
async def test_malformed_location_is_rejected_before_anything_is_created(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    location: dict[str, str],
) -> None:
    ctx, auth = await _ready(client, "loc-bad", "bad@example.com")
    rejected = await _submit(client, ctx, auth, location)
    assert rejected.status_code == 422, rejected.text
    # The error never echoes the submitted value back.
    assert '"input"' not in rejected.text
    # The draft is still open: a corrected submission goes through.
    retried = await _submit(client, ctx, auth, {"location_source": "NOT_SHARED"})
    assert retried.status_code == 201, retried.text


async def test_city_is_normalised() -> None:
    location = SubmissionLocationInput(
        source=ApplicationLocationSource.BROWSER_GPS, city="  Bengaluru   (Bangalore) "
    )
    assert location.city == "Bengaluru (Bangalore)"
    assert (
        SubmissionLocationInput(
            source=ApplicationLocationSource.BROWSER_GPS, city="St. John's"
        ).city
        == "St. John's"
    )
    # Indic scripts, combining vowel signs included.
    assert (
        SubmissionLocationInput(source=ApplicationLocationSource.BROWSER_GPS, city="मैसूरु").city
        == "मैसूरु"
    )
    with pytest.raises(ValidationError):
        SubmissionLocationInput(source=ApplicationLocationSource.BROWSER_GPS, city="1234")


async def test_precise_location_endpoint_and_permission_are_gone(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    db_session: AsyncSession,
) -> None:
    ctx, auth = await _ready(client, "loc-noprecise", "noprecise@example.com")
    submitted = await _submit(client, ctx, auth, SHARED)
    assert submitted.status_code == 201, submitted.text
    response = await client.get(
        f"/api/v1/recruiter/applications/{submitted.json()['id']}/submission-location",
        headers=ctx["headers"],
    )
    assert response.status_code in (404, 405)
    async with rls_bypass(db_session):
        remaining = await db_session.scalar(
            text("SELECT count(*) FROM permissions WHERE code = 'application.location.read'")
        )
    assert remaining == 0


async def test_submission_city_is_tenant_isolated(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
) -> None:
    ctx, auth = await _ready(client, "loc-tenant", "tenant@example.com")
    submitted = await _submit(client, ctx, auth, SHARED)
    assert submitted.status_code == 201, submitted.text
    application_id = submitted.json()["id"]

    other = await bootstrap_org(client, "loc-tenant-other")
    detail = await client.get(
        f"/api/v1/recruiter/applications/{application_id}", headers=other["headers"]
    )
    assert detail.status_code == 404
    listed = await client.get("/api/v1/recruiter/applications", headers=other["headers"])
    assert listed.status_code == 200
    assert application_id not in listed.text and "Mysuru" not in listed.text


# --- Recruitment programs (the same public form, one-request flow) ------------------


async def test_program_applications_record_the_city_too(
    client: AsyncClient,
    super_admin: User,
    db_session: AsyncSession,
) -> None:
    ctx = await bootstrap_org(client, "loc-program")
    program = await _published(client, ctx)
    base = _public(program["id"])
    files = {"resume": ("resume.pdf", make_minimal_pdf("Jane. M.Tech."), "application/pdf")}

    def form(email: str, token: str, location: dict[str, str]) -> dict[str, Any]:
        return {
            **profile_form(email),
            **declaration(),
            "email_verification_token": token,
            **location,
        }

    shared_token = await _verify_email_at(client, base, "prog-shared@example.com")
    shared = await client.post(
        f"{base}/apply", data=form("prog-shared@example.com", shared_token, SHARED), files=files
    )
    assert shared.status_code == 201, shared.text
    application = await _stored(db_session, shared.json()["id"])
    assert application.submission_location_source == ApplicationLocationSource.BROWSER_GPS
    assert application.submission_city == "Mysuru"

    # Without location fields the program flow works exactly as before.
    plain_token = await _verify_email_at(client, base, "prog-plain@example.com")
    plain = await client.post(
        f"{base}/apply", data=form("prog-plain@example.com", plain_token, {}), files=files
    )
    assert plain.status_code == 201, plain.text
    assert (await _stored(db_session, plain.json()["id"])).submission_location_source is None


# --- Migrations 7c1d2e3f4a5b, 8e2f3a4b5c6d and 9a4b5c6d7e8f ---------------------------

_VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"
_FIRST = _VERSIONS / "7c1d2e3f4a5b_application_submission_location.py"
_SECOND = _VERSIONS / "8e2f3a4b5c6d_application_location_admin_areas.py"
_CITY_ONLY = _VERSIONS / "9a4b5c6d7e8f_application_submission_city_only.py"

#: Every column of `applications` that no location migration touches.
_UNTOUCHED = (
    "id, organization_id, candidate_id, job_id, campus_drive_id, status, source, "
    "applied_at, created_at, updated_at, deleted_at, is_self_service"
)


async def _run_migration(db_connection: AsyncConnection, path: Path, step: str) -> None:
    """Runs a real migration's upgrade/downgrade inside the test's own
    transaction, which the fixtures roll back (the convention of
    tests/resume_export_migration.py)."""
    spec = importlib.util.spec_from_file_location(f"migration_{path.stem}", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    def run(sync_connection: Any) -> None:
        sync_connection.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        try:
            with Operations.context(MigrationContext.configure(sync_connection)):
                getattr(module, step)()
        finally:
            sync_connection.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))

    await db_connection.run_sync(run)


async def _bypass(db_connection: AsyncConnection) -> None:
    await db_connection.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))


async def _columns(db_connection: AsyncConnection) -> dict[str, tuple[str, int | None, str]]:
    rows = await db_connection.execute(
        text(
            "SELECT column_name, udt_name, character_maximum_length, is_nullable "
            "FROM information_schema.columns "
            "WHERE table_name = 'applications' AND column_name LIKE 'submission_%'"
        )
    )
    return {name: (udt, length, nullable) for name, udt, length, nullable in rows}


async def _constraints(db_connection: AsyncConnection) -> dict[str, str]:
    rows = await db_connection.execute(
        text(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid = 'applications'::regclass AND conname LIKE '%submission%'"
        )
    )
    return dict(rows.all())


async def _enum_values(db_connection: AsyncConnection) -> list[str]:
    return list(
        await db_connection.scalars(
            text(
                "SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid "
                "WHERE t.typname = 'application_location_source' ORDER BY e.enumsortorder"
            )
        )
    )


async def _untouched_checksum(db_connection: AsyncConnection) -> tuple[int, str | None]:
    await _bypass(db_connection)
    count = await db_connection.scalar(text("SELECT count(*) FROM applications"))
    checksum = await db_connection.scalar(
        text(f"SELECT md5(string_agg(row({_UNTOUCHED})::text, '|' ORDER BY id)) FROM applications")
    )
    return int(count or 0), checksum


async def _assert_final_schema(db_connection: AsyncConnection) -> None:
    assert await _columns(db_connection) == {
        "submission_location_source": ("application_location_source", None, "YES"),
        "submission_city": ("varchar", 120, "YES"),
    }
    assert await _constraints(db_connection) == {
        "ck_applications_submission_city_matches_source": (
            "CHECK ((((submission_location_source IS NOT NULL) AND "
            "(submission_location_source = 'BROWSER_GPS'::application_location_source)) = "
            "(submission_city IS NOT NULL)))"
        )
    }
    assert await _enum_values(db_connection) == [
        "BROWSER_GPS",
        "PERMISSION_DENIED",
        "UNAVAILABLE",
        "NOT_SHARED",
        "GEOCODING_FAILED",
    ]
    count = await db_connection.scalar(
        text("SELECT count(*) FROM permissions WHERE code = 'application.location.read'")
    )
    assert count == 0


async def test_database_is_at_the_city_only_schema(db_connection: AsyncConnection) -> None:
    assert (
        await db_connection.scalar(text("SELECT version_num FROM alembic_version"))
        == "9a4b5c6d7e8f"
    )
    await _assert_final_schema(db_connection)


async def test_all_three_migrations_round_trip_and_keep_every_application(
    db_connection: AsyncConnection,
) -> None:
    before = await _untouched_checksum(db_connection)
    for path in (_CITY_ONLY, _SECOND, _FIRST):
        await _run_migration(db_connection, path, "downgrade")
    assert await _columns(db_connection) == {}
    assert await _enum_values(db_connection) == []

    # A fresh install runs all three, in order.
    for path in (_FIRST, _SECOND, _CITY_ONLY):
        await _run_migration(db_connection, path, "upgrade")
    await _assert_final_schema(db_connection)
    assert await _untouched_checksum(db_connection) == before


async def test_city_only_migration_converts_existing_rows_and_keeps_them(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    db_connection: AsyncConnection,
) -> None:
    # Three applications, made through the real flow on the current schema.
    ids = []
    for n in range(3):
        ctx, auth = await _ready(client, f"loc-migrate-{n}", f"migrate{n}@example.com")
        submitted = await _submit(client, ctx, auth, {"location_source": "NOT_SHARED"})
        assert submitted.status_code == 201, submitted.text
        ids.append(submitted.json()["id"])

    await _run_migration(db_connection, _CITY_ONLY, "downgrade")
    # As 8e2f3a4b5c6d would have stored them: a city with its areas, areas
    # without a city, and nothing shared.
    await _bypass(db_connection)
    await db_connection.execute(
        text(
            "UPDATE applications SET submission_location_source = 'BROWSER_GPS', "
            "submission_city = 'Mysuru', submission_taluk = 'Mysuru', "
            "submission_district = 'Mysuru', submission_state = 'Karnataka', "
            "submission_country = 'India', submission_location_captured_at = now() "
            "WHERE id = :id"
        ),
        {"id": ids[0]},
    )
    await db_connection.execute(
        text(
            "UPDATE applications SET submission_location_source = 'BROWSER_GPS', "
            "submission_state = 'Karnataka', submission_country = 'India' WHERE id = :id"
        ),
        {"id": ids[1]},
    )
    before = await _untouched_checksum(db_connection)

    await _run_migration(db_connection, _CITY_ONLY, "upgrade")
    await _assert_final_schema(db_connection)
    assert await _untouched_checksum(db_connection) == before

    await _bypass(db_connection)
    rows = {
        str(row.id): (row.source, row.submission_city)
        for row in await db_connection.execute(
            text(
                "SELECT id, submission_location_source::text AS source, submission_city "
                "FROM applications WHERE id = ANY(:ids)"
            ),
            {"ids": ids},
        )
    }
    assert rows == {
        ids[0]: ("BROWSER_GPS", "Mysuru"),
        # Areas but no city: "city identified" no longer holds.
        ids[1]: ("GEOCODING_FAILED", None),
        ids[2]: ("NOT_SHARED", None),
    }
