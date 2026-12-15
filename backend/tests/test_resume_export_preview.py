"""Bulk resume download — the preview (POST /applications/resume-export/preview).

Rows are seeded directly (as in test_application_search.py) so `applied_at`,
deletion and resume sizes are exact; the real HTTP endpoint is exercised
against them. No resume file is ever opened by the preview, so the resume
rows carry metadata only.

The roles' permissions are exactly what migration 1b63956d7ae1 grants: when
the local database isn't at head yet, the real migration is applied inside
each test's rolled-back transaction (tests/resume_export_migration.py).
"""

import uuid
from datetime import datetime

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.config import get_settings
from app.db.rls import rls_bypass
from app.models.application import Application, ApplicationStatus
from app.models.candidate import Candidate
from app.models.resume import Resume
from app.models.user import User
from tests.application_seed import APPLICATIONS_URL, bootstrap_org, seed_application, utc
from tests.conftest import SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, login
from tests.resume_export_migration import ensure_export_permission

PREVIEW_URL = f"{APPLICATIONS_URL}/resume-export/preview"
MB = 1024 * 1024


async def _seed_resume(db: AsyncSession, application: Application, *, size_bytes: int) -> None:
    async with rls_bypass(db):
        db.add(
            Resume(
                organization_id=application.organization_id,
                candidate_id=application.candidate_id,
                application_id=application.id,
                original_filename="resume.pdf",
                stored_filename=f"{uuid.uuid4()}.pdf",
                storage_path=f"{application.organization_id}/{uuid.uuid4()}.pdf",
                storage_provider="local",
                content_type="application/pdf",
                size_bytes=size_bytes,
            )
        )
        await db.flush()


async def _app(
    db: AsyncSession,
    org: dict,
    name: str,
    *,
    job: str = "job_analyst",
    resume_bytes: int | None = 1 * MB,
    applied_at: datetime | None = None,
    status: ApplicationStatus = ApplicationStatus.APPLIED,
    deleted: bool = False,
) -> Application:
    application = await seed_application(
        db,
        org_id=org["org_id"],
        job_id=org[job],
        full_name=name,
        email=f"{name.lower().replace(' ', '.')}@{org['admin']['slug']}.dev",
        status=status,
        applied_at=applied_at,
        deleted=deleted,
    )
    if resume_bytes is not None:
        await _seed_resume(db, application, size_bytes=resume_bytes)
    return application


@pytest.fixture(autouse=True)
async def _export_permission_migrated(db_connection: AsyncConnection) -> None:
    await ensure_export_permission(db_connection)


@pytest.fixture
async def org(client: AsyncClient, db_session: AsyncSession, super_admin: User) -> dict:
    return await bootstrap_org(client, "resume-export")


async def _preview(client: AsyncClient, org: dict, selection: dict, headers: dict | None = None):
    return await client.post(
        PREVIEW_URL, json={"selection": selection}, headers=headers or org["headers"]
    )


def _ids(*applications: Application) -> dict:
    return {"mode": "ids", "application_ids": [str(a.id) for a in applications]}


def _filters(timezone: str | None = None, **filters: object) -> dict:
    selection: dict = {"mode": "filters", "filters": filters}
    if timezone is not None:
        selection["timezone"] = timezone
    return selection


def _counts(response) -> tuple[int, int, int, int]:
    assert response.status_code == 200, response.text
    body = response.json()
    return (
        body["matching_applications"],
        body["resumes_available"],
        body["resumes_missing"],
        body["total_size_bytes"],
    )


async def _user_with_role(client: AsyncClient, org: dict, role: str) -> dict:
    email = f"{role.lower()}@resume-export.dev"
    created = await client.post(
        "/api/v1/recruiter/users",
        json={"email": email, "password": "RolePassword1", "full_name": role.title(), "role": role},
        headers=org["headers"],
    )
    assert created.status_code == 201, created.text
    tokens = await login(client, email=email, password="RolePassword1")
    return {"Authorization": f"Bearer {tokens['access_token']}"}


# --- selection by IDs ----------------------------------------------------------------


async def test_specific_ids_count_their_resumes_and_sizes(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    a = await _app(db_session, org, "Asha Rao", resume_bytes=2 * MB)
    b = await _app(db_session, org, "Bala Iyer", resume_bytes=3 * MB)
    await _app(db_session, org, "Not Selected")

    response = await _preview(client, org, _ids(a, b))
    assert response.json() == {
        "matching_applications": 2,
        "resumes_available": 2,
        "resumes_missing": 0,
        "total_size_bytes": 5 * MB,
        "limits": {
            "max_files": get_settings().resume_export_max_files,
            "max_bytes": get_settings().resume_export_max_bytes,
        },
        "exceeds_file_limit": False,
        "exceeds_size_limit": False,
        "exceeds_limits": False,
        "delivery": "zip",
    }


async def test_one_resume_is_a_single_download(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    a = await _app(db_session, org, "Asha Rao", resume_bytes=123_456)
    response = await _preview(client, org, _ids(a))
    assert _counts(response) == (1, 1, 0, 123_456)
    assert response.json()["delivery"] == "single"


async def test_duplicate_ids_count_once(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    a = await _app(db_session, org, "Asha Rao", resume_bytes=2 * MB)
    b = await _app(db_session, org, "Bala Iyer", resume_bytes=3 * MB)
    response = await _preview(client, org, _ids(a, a, b, a))
    assert _counts(response) == (2, 2, 0, 5 * MB)


async def test_applications_without_a_resume_are_counted_as_missing(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    a = await _app(db_session, org, "Asha Rao", resume_bytes=2 * MB)
    b = await _app(db_session, org, "No Resume One", resume_bytes=None)
    c = await _app(db_session, org, "No Resume Two", resume_bytes=None)
    response = await _preview(client, org, _ids(a, b, c))
    assert _counts(response) == (3, 1, 2, 2 * MB)
    assert response.json()["delivery"] == "single"


async def test_unknown_ids_simply_do_not_match(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    a = await _app(db_session, org, "Asha Rao")
    selection = _ids(a)
    selection["application_ids"].append(str(uuid.uuid4()))
    assert _counts(await _preview(client, org, selection)) == (1, 1, 0, 1 * MB)


# --- selection by filters ------------------------------------------------------------


async def test_filters_select_by_job_and_status(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    await _app(db_session, org, "Analyst Shortlisted", status=ApplicationStatus.SHORTLISTED)
    await _app(db_session, org, "Analyst Applied", resume_bytes=None)
    await _app(
        db_session,
        org,
        "Engineer Shortlisted",
        job="job_engineer",
        status=ApplicationStatus.SHORTLISTED,
        resume_bytes=4 * MB,
    )

    assert _counts(await _preview(client, org, _filters())) == (3, 2, 1, 5 * MB)
    assert _counts(await _preview(client, org, _filters(job_id=org["job_analyst"]))) == (
        2,
        1,
        1,
        1 * MB,
    )
    assert _counts(await _preview(client, org, _filters(status="SHORTLISTED"))) == (
        2,
        2,
        0,
        5 * MB,
    )
    response = await _preview(
        client, org, _filters(job_id=org["job_engineer"], status="SHORTLISTED")
    )
    assert _counts(response) == (1, 1, 0, 4 * MB)


async def test_filters_reuse_the_list_search(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    await _app(db_session, org, "Asha Rao")
    await _app(db_session, org, "Bala Iyer")
    assert _counts(await _preview(client, org, _filters(q="asha"))) == (1, 1, 0, 1 * MB)


async def test_an_empty_match_has_nothing_to_deliver(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    await _app(db_session, org, "Asha Rao")
    response = await _preview(client, org, _filters(status="HIRED"))
    assert _counts(response) == (0, 0, 0, 0)
    assert response.json()["delivery"] == "none"
    assert response.json()["exceeds_limits"] is False


async def test_only_applications_without_resumes_have_nothing_to_deliver(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    a = await _app(db_session, org, "No Resume", resume_bytes=None)
    response = await _preview(client, org, _ids(a))
    assert _counts(response) == (1, 0, 1, 0)
    assert response.json()["delivery"] == "none"


async def test_an_empty_id_list_is_rejected(client: AsyncClient, org: dict) -> None:
    response = await _preview(client, org, {"mode": "ids", "application_ids": []})
    assert response.status_code == 422


async def test_ids_and_filters_cannot_be_mixed(client: AsyncClient, org: dict) -> None:
    mixed = {"mode": "ids", "application_ids": [str(uuid.uuid4())], "filters": {}}
    assert (await _preview(client, org, mixed)).status_code == 422
    unknown_filter = _filters(not_a_filter="x")
    assert (await _preview(client, org, unknown_filter)).status_code == 422
    assert (await _preview(client, org, {"mode": "everything"})).status_code == 422


# --- deleted rows --------------------------------------------------------------------


async def test_deleted_applications_are_excluded(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    live = await _app(db_session, org, "Live One")
    gone = await _app(db_session, org, "Deleted One", deleted=True, resume_bytes=9 * MB)
    assert _counts(await _preview(client, org, _ids(live, gone))) == (1, 1, 0, 1 * MB)
    assert _counts(await _preview(client, org, _filters())) == (1, 1, 0, 1 * MB)


async def test_applications_of_archived_candidates_are_excluded(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    live = await _app(db_session, org, "Live One")
    archived = await _app(db_session, org, "Archived Candidate", resume_bytes=9 * MB)
    async with rls_bypass(db_session):
        candidate = await db_session.get(Candidate, archived.candidate_id)
        assert candidate is not None
        candidate.deleted_at = utc(2026, 9, 21)
        await db_session.flush()
    assert _counts(await _preview(client, org, _ids(live, archived))) == (1, 1, 0, 1 * MB)
    assert _counts(await _preview(client, org, _filters())) == (1, 1, 0, 1 * MB)


# --- organization isolation ----------------------------------------------------------


async def test_another_organizations_applications_never_match(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    mine = await _app(db_session, org, "Mine")
    other = await bootstrap_org(client, "resume-export-other")
    theirs = await _app(db_session, other, "Theirs", resume_bytes=7 * MB)

    # Naming the other organization's application by ID doesn't reach it...
    assert _counts(await _preview(client, org, _ids(mine, theirs))) == (1, 1, 0, 1 * MB)
    assert _counts(await _preview(client, org, _ids(theirs))) == (0, 0, 0, 0)
    # ...nor does filtering by its job...
    assert _counts(await _preview(client, org, _filters(job_id=other["job_analyst"]))) == (
        0,
        0,
        0,
        0,
    )
    # ...and each organization counts only its own.
    assert _counts(await _preview(client, org, _filters())) == (1, 1, 0, 1 * MB)
    assert _counts(await _preview(client, other, _filters())) == (1, 1, 0, 7 * MB)


# --- permissions ---------------------------------------------------------------------


async def test_requires_authentication(client: AsyncClient, org: dict) -> None:
    response = await client.post(PREVIEW_URL, json={"selection": _filters()})
    assert response.status_code == 401


@pytest.mark.parametrize("role", ["ORG_ADMIN", "RECRUITER"])
async def test_org_admins_and_recruiters_may_export(
    client: AsyncClient, db_session: AsyncSession, org: dict, role: str
) -> None:
    await _app(db_session, org, "Asha Rao")
    # `org["headers"]` are the organization's own ORG_ADMIN, created with it.
    headers = org["headers"] if role == "ORG_ADMIN" else await _user_with_role(client, org, role)
    assert _counts(await _preview(client, org, _filters(), headers)) == (1, 1, 0, 1 * MB)


@pytest.mark.parametrize("role", ["HIRING_MANAGER", "INTERVIEWER"])
async def test_read_only_roles_may_not_export(
    client: AsyncClient, db_session: AsyncSession, org: dict, role: str
) -> None:
    a = await _app(db_session, org, "Asha Rao")
    selected, detail_url = _ids(a), f"{APPLICATIONS_URL}/{a.id}"
    headers = await _user_with_role(client, org, role)
    assert (await _preview(client, org, _filters(), headers)).status_code == 403
    assert (await _preview(client, org, selected, headers)).status_code == 403
    # Only bulk export is withheld: they still hold `application.read`.
    assert (await client.get(detail_url, headers=headers)).status_code == 200


async def test_a_platform_super_admin_is_refused(client: AsyncClient, org: dict) -> None:
    tokens = await login(client, email=SUPER_ADMIN_EMAIL, password=SUPER_ADMIN_PASSWORD)
    headers = {"Authorization": f"Bearer {tokens['access_token']}"}
    assert (await _preview(client, org, _filters(), headers)).status_code == 403


# --- dates and timezones -------------------------------------------------------------


async def test_date_range_days_are_counted_in_the_given_timezone(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    # 2026-09-09 18:45 UTC is 2026-09-10 00:15 in Asia/Kolkata (UTC+5:30).
    await _app(db_session, org, "Just After Midnight IST", applied_at=utc(2026, 9, 9, 18, 45))
    # 2026-09-10 18:15 UTC is 23:45 on 2026-09-10 in Kolkata.
    await _app(db_session, org, "Late Evening IST", applied_at=utc(2026, 9, 10, 18, 15))
    # 2026-09-10 18:30 UTC is exactly 2026-09-11 00:00 in Kolkata: the next day.
    await _app(db_session, org, "Next Day IST", applied_at=utc(2026, 9, 10, 18, 30))

    ist_day = _filters("Asia/Kolkata", applied_from="2026-09-10", applied_to="2026-09-10")
    assert _counts(await _preview(client, org, ist_day))[0] == 2

    # The same calendar day in UTC (the default) is a different set.
    utc_day = _filters(applied_from="2026-09-10", applied_to="2026-09-10")
    assert _counts(await _preview(client, org, utc_day))[0] == 2
    utc_named = _filters("UTC", applied_from="2026-09-09", applied_to="2026-09-09")
    assert _counts(await _preview(client, org, utc_named))[0] == 1

    next_ist = _filters("Asia/Kolkata", applied_from="2026-09-11")
    assert _counts(await _preview(client, org, next_ist))[0] == 1
    until_ist = _filters("Asia/Kolkata", applied_to="2026-09-09")
    assert _counts(await _preview(client, org, until_ist))[0] == 0


async def test_the_legacy_india_zone_name_browsers_send_is_accepted(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    """Chrome reports India as "Asia/Calcutta" (the database's alias of
    Asia/Kolkata); it must count the same days."""
    await _app(db_session, org, "Just After Midnight IST", applied_at=utc(2026, 9, 9, 18, 45))
    day = _filters("Asia/Calcutta", applied_from="2026-09-10", applied_to="2026-09-10")
    assert _counts(await _preview(client, org, day))[0] == 1


async def test_a_zone_west_of_utc_moves_the_boundary_the_other_way(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    # 03:00 UTC on 2026-09-10 is still 2026-09-09 (23:00) in New York (EDT, UTC-4).
    await _app(db_session, org, "Late Night NY", applied_at=utc(2026, 9, 10, 3, 0))
    ny_9th = _filters("America/New_York", applied_from="2026-09-09", applied_to="2026-09-09")
    assert _counts(await _preview(client, org, ny_9th))[0] == 1
    ny_10th = _filters("America/New_York", applied_from="2026-09-10", applied_to="2026-09-10")
    assert _counts(await _preview(client, org, ny_10th))[0] == 0


@pytest.mark.parametrize(
    "timezone",
    ["Mars/Olympus_Mons", "asia/kolkata", "Asia", "Asia/Kolkata ", "../etc/passwd", ""],
)
async def test_an_unknown_timezone_is_rejected(
    client: AsyncClient, org: dict, timezone: str
) -> None:
    response = await _preview(client, org, _filters(timezone, applied_from="2026-09-10"))
    assert response.status_code == 422


async def test_an_inverted_date_range_is_rejected(client: AsyncClient, org: dict) -> None:
    response = await _preview(
        client, org, _filters("Asia/Kolkata", applied_from="2026-09-11", applied_to="2026-09-10")
    )
    assert response.status_code == 422
    assert "cannot be after" in response.text


async def test_an_invalid_date_is_rejected(client: AsyncClient, org: dict) -> None:
    response = await _preview(client, org, _filters(applied_from="2026-02-30"))
    assert response.status_code == 422


async def test_the_list_date_filter_still_uses_utc_days(
    client: AsyncClient, db_session: AsyncSession, org: dict
) -> None:
    """The export's timezone doesn't touch the Applications list."""
    await _app(db_session, org, "Just After Midnight IST", applied_at=utc(2026, 9, 9, 18, 45))
    response = await client.get(
        APPLICATIONS_URL,
        params={"applied_from": "2026-09-10", "applied_to": "2026-09-10"},
        headers=org["headers"],
    )
    assert response.status_code == 200
    assert response.json() == []


# --- limits --------------------------------------------------------------------------


@pytest.fixture
def small_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "resume_export_max_files", 2)
    monkeypatch.setattr(settings, "resume_export_max_bytes", 5 * MB)


async def test_selections_at_the_limits_are_within_them(
    client: AsyncClient, db_session: AsyncSession, org: dict, small_limits: None
) -> None:
    a = await _app(db_session, org, "Asha Rao", resume_bytes=2 * MB)
    b = await _app(db_session, org, "Bala Iyer", resume_bytes=3 * MB)
    body = (await _preview(client, org, _ids(a, b))).json()
    assert body["limits"] == {"max_files": 2, "max_bytes": 5 * MB}
    assert (body["exceeds_file_limit"], body["exceeds_size_limit"], body["exceeds_limits"]) == (
        False,
        False,
        False,
    )


async def test_too_many_files_exceeds_the_limit(
    client: AsyncClient, db_session: AsyncSession, org: dict, small_limits: None
) -> None:
    apps = [await _app(db_session, org, f"Person {n}", resume_bytes=1) for n in range(3)]
    # A missing resume doesn't count towards the file limit.
    apps.append(await _app(db_session, org, "No Resume", resume_bytes=None))
    body = (await _preview(client, org, _ids(*apps))).json()
    assert body["resumes_available"] == 3
    assert (body["exceeds_file_limit"], body["exceeds_size_limit"], body["exceeds_limits"]) == (
        True,
        False,
        True,
    )
    assert body["delivery"] == "zip"


async def test_too_many_bytes_exceeds_the_limit(
    client: AsyncClient, db_session: AsyncSession, org: dict, small_limits: None
) -> None:
    a = await _app(db_session, org, "Big Resume", resume_bytes=5 * MB + 1)
    body = (await _preview(client, org, _ids(a))).json()
    assert (body["exceeds_file_limit"], body["exceeds_size_limit"], body["exceeds_limits"]) == (
        False,
        True,
        True,
    )


async def test_the_default_limits_are_100_files_and_250_mb() -> None:
    settings = get_settings()
    assert settings.resume_export_max_files == 100
    assert settings.resume_export_max_bytes == 250 * MB


async def test_too_many_ids_in_one_request_is_rejected(client: AsyncClient, org: dict) -> None:
    selection = {"mode": "ids", "application_ids": [str(uuid.uuid4()) for _ in range(1001)]}
    assert (await _preview(client, org, selection)).status_code == 422
