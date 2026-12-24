"""Bulk resume download — the download (POST /applications/resume-export).

Resumes are stored through the real storage implementations: local disk
under a temporary directory, and `MongoGridFSResumeStorage` over the
in-memory GridFS fake (tests/fakes_mongo.py) — no real MongoDB. Rows are
seeded directly so every name, size and date is exact.
"""

import csv
import io
import uuid
import zipfile
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.config import get_settings
from app.db.rls import rls_bypass
from app.integrations.storage import (
    _PROVIDERS,
    LocalResumeStorage,
    MongoGridFSResumeStorage,
    StorageError,
)
from app.models.activity import Activity
from app.models.application import ApplicationStatus
from app.models.resume import Resume
from app.models.user import User
from app.services import resume_export_service
from app.services.resume_export_service import ExportFile, _UniqueNames, export_filename
from tests.application_seed import APPLICATIONS_URL, bootstrap_org, seed_application, utc
from tests.fakes_mongo import FakeAsyncGridFSBucket
from tests.resume_export_migration import ensure_export_permission

EXPORT_URL = f"{APPLICATIONS_URL}/resume-export"
PDF = b"%PDF-1.4 resume of "


@pytest.fixture(autouse=True)
async def _export_permission_migrated(db_connection: AsyncConnection) -> None:
    await ensure_export_permission(db_connection)


@pytest.fixture(autouse=True)
def _no_running_exports() -> None:
    resume_export_service._active_exports.clear()


@pytest.fixture
def storages(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict:
    """Both providers, isolated to this test: local disk in a temporary
    directory and GridFS over the in-memory fake bucket."""
    bucket = FakeAsyncGridFSBucket(None, bucket_name="resumes")

    class _TmpLocal(LocalResumeStorage):
        def __init__(self) -> None:
            super().__init__(root=tmp_path)

    class _FakeGridFS(MongoGridFSResumeStorage):
        def __init__(self) -> None:
            self._bucket = bucket

    monkeypatch.setitem(_PROVIDERS, "local", _TmpLocal)
    monkeypatch.setitem(_PROVIDERS, "mongodb_gridfs", _FakeGridFS)
    return {"local": _TmpLocal(), "mongodb_gridfs": _FakeGridFS(), "bucket": bucket}


@pytest.fixture
async def org(client: AsyncClient, db_session: AsyncSession, super_admin: User) -> dict:
    return await bootstrap_org(client, "resume-download")


async def _app(
    db: AsyncSession,
    org: dict,
    storages: dict,
    name: str,
    *,
    job: str = "job_analyst",
    content: bytes | None = None,
    provider: str = "local",
    filename: str = "My Resume.pdf",
    content_type: str = "application/pdf",
    recorded_size: int | None = None,
    store_file: bool = True,
    status: ApplicationStatus = ApplicationStatus.APPLIED,
    with_resume: bool = True,
) -> dict:
    """An application; with a resume stored through `provider` unless
    `with_resume` is false. `store_file=False` leaves the metadata row
    without its file; `recorded_size` makes the row disagree with it."""
    application = await seed_application(
        db,
        org_id=org["org_id"],
        job_id=org[job],
        full_name=name,
        email=f"{uuid.uuid4().hex[:10]}@{org['admin']['slug']}.dev",
        status=status,
        applied_at=utc(2026, 9, 10),
    )
    info = {"id": str(application.id), "name": name}
    if not with_resume:
        return info
    body = content if content is not None else PDF + name.encode()
    if store_file:
        saved = await storages[provider].save(
            organization_id=application.organization_id,
            candidate_id=application.candidate_id,
            application_id=application.id,
            original_filename=filename,
            content_type=content_type,
            content=body,
        )
        storage_path = saved.storage_path
    else:
        storage_path = f"{application.organization_id}/{uuid.uuid4()}.pdf"
        if provider == "mongodb_gridfs":
            storage_path = "65f000000000000000000000"
    async with rls_bypass(db):
        db.add(
            Resume(
                organization_id=application.organization_id,
                candidate_id=application.candidate_id,
                application_id=application.id,
                original_filename=filename,
                stored_filename=Path(storage_path).name,
                storage_path=storage_path,
                storage_provider=provider,
                content_type=content_type,
                size_bytes=recorded_size if recorded_size is not None else len(body),
            )
        )
        await db.flush()
    info.update(content=body, storage_path=storage_path)
    return info


def _ids(*apps: dict) -> dict:
    return {"selection": {"mode": "ids", "application_ids": [a["id"] for a in apps]}}


async def _download(client: AsyncClient, org: dict, body: dict, headers: dict | None = None):
    return await client.post(EXPORT_URL, json=body, headers=headers or org["headers"])


def _zip(response) -> zipfile.ZipFile:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    assert archive.testzip() is None  # every entry's CRC checks out
    return archive


def _report(archive: zipfile.ZipFile) -> list[dict]:
    text = archive.read("_download_report.csv").decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text)))


async def _activities(db: AsyncSession, org: dict) -> list[Activity]:
    async with rls_bypass(db):
        result = await db.execute(
            select(Activity).where(
                Activity.organization_id == org["org_id"],
                Activity.action == "RESUMES_EXPORTED",
            )
        )
        return list(result.scalars())


# --- single resume ---------------------------------------------------------------------


async def test_one_resume_downloads_in_its_original_format(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(
        db_session,
        org,
        storages,
        "Asha Rao",
        filename="Asha CV.docx",
        content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    response = await _download(client, org, _ids(a))

    assert response.status_code == 200, response.text
    assert response.content == a["content"]
    assert response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    disposition = response.headers["content-disposition"]
    assert disposition.startswith(
        f'attachment; filename="Asha_Rao_Data_Analyst_{a["id"][:8]}.docx"'
    )
    assert response.headers["x-export-file-count"] == "1"
    assert a["storage_path"] not in str(response.headers)


async def test_a_single_resume_from_gridfs(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "Grid User", provider="mongodb_gridfs")
    response = await _download(client, org, _ids(a))
    assert response.status_code == 200
    assert response.content == a["content"]
    assert a["storage_path"] not in str(response.headers)


async def test_a_single_resume_missing_from_storage_is_a_clear_404(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "Lost File", store_file=False)
    response = await _download(client, org, _ids(a))
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "resume_file_unavailable"
    assert a["storage_path"] not in response.text
    # Nothing was downloaded, so nothing is recorded — and the slot is free.
    assert await _activities(db_session, org) == []
    assert resume_export_service._active_exports == set()


# --- ZIP -------------------------------------------------------------------------------


async def test_several_resumes_download_as_a_zip_with_a_report(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "Asha Rao")
    b = await _app(
        db_session,
        org,
        storages,
        "Bala Iyer",
        job="job_engineer",
        filename="bala.DOC",
        content_type="application/msword",
    )
    c = await _app(db_session, org, storages, "No Resume", with_resume=False)

    response = await _download(client, org, _ids(a, b, c))
    archive = _zip(response)
    names = archive.namelist()
    a_name = f"Asha_Rao_Data_Analyst_{a['id'][:8]}.pdf"
    b_name = f"Bala_Iyer_Backend_Engineer_{b['id'][:8]}.doc"
    assert sorted(names) == sorted([a_name, b_name, "_download_report.csv"])
    assert archive.read(a_name) == a["content"]
    assert archive.read(b_name) == b["content"]
    assert response.headers["content-disposition"].startswith('attachment; filename="resumes_')
    assert response.headers["x-export-file-count"] == "2"
    assert response.headers["x-export-missing-count"] == "1"

    report = {row["Candidate"]: row for row in _report(archive)}
    assert report["Asha Rao"]["Status"] == "Included"
    assert report["Asha Rao"]["File in ZIP"] == a_name
    assert report["No Resume"]["Status"] == "Not included"
    assert report["No Resume"]["Detail"] == "No resume was uploaded."
    assert report["No Resume"]["Application ID"] == c["id"]


async def test_one_zip_holds_resumes_from_both_storage_providers(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    disk = await _app(db_session, org, storages, "Disk User", provider="local")
    grid = await _app(db_session, org, storages, "Grid User", provider="mongodb_gridfs")
    archive = _zip(await _download(client, org, _ids(disk, grid)))
    contents = {archive.read(name) for name in archive.namelist() if name.endswith(".pdf")}
    assert contents == {disk["content"], grid["content"]}


async def test_missing_damaged_and_unreadable_files_are_reported_not_fatal(
    client: AsyncClient,
    db_session: AsyncSession,
    org: dict,
    storages: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    good = await _app(db_session, org, storages, "Good File")
    lost_disk = await _app(db_session, org, storages, "Lost Disk", store_file=False)
    lost_grid = await _app(
        db_session, org, storages, "Lost Grid", provider="mongodb_gridfs", store_file=False
    )
    shorter = await _app(db_session, org, storages, "Short File", recorded_size=10_000)
    longer = await _app(db_session, org, storages, "Long File", recorded_size=3)
    broken = await _app(db_session, org, storages, "Broken Read")

    real_open_stream = LocalResumeStorage.open_stream

    async def open_stream(self, storage_path: str) -> AsyncIterator[bytes]:
        chunks = await real_open_stream(self, storage_path)
        if storage_path != broken["storage_path"]:
            return chunks

        async def failing() -> AsyncIterator[bytes]:
            yield b"%PDF"
            raise OSError("disk went away")

        return failing()

    monkeypatch.setattr(LocalResumeStorage, "open_stream", open_stream)

    archive = _zip(
        await _download(client, org, _ids(good, lost_disk, lost_grid, shorter, longer, broken))
    )
    assert [n for n in archive.namelist() if n != "_download_report.csv"] == [
        f"Good_File_Data_Analyst_{good['id'][:8]}.pdf"
    ]
    details = {row["Candidate"]: (row["Status"], row["Detail"]) for row in _report(archive)}
    assert details["Good File"] == ("Included", "")
    assert details["Lost Disk"] == ("Not included", "The file is missing from storage.")
    assert details["Lost Grid"] == ("Not included", "The file is missing from storage.")
    assert details["Short File"] == (
        "Not included",
        "The stored file is damaged (smaller than the upload).",
    )
    assert details["Long File"] == (
        "Not included",
        "The stored file is damaged (larger than the upload).",
    )
    assert details["Broken Read"] == ("Not included", "The file could not be read from storage.")
    # No storage location ever reaches the report.
    report_text = archive.read("_download_report.csv").decode("utf-8-sig")
    for app in (good, lost_disk, lost_grid, shorter, longer, broken):
        assert app["storage_path"] not in report_text


async def test_mongodb_being_unavailable_is_reported_per_file(
    client: AsyncClient,
    db_session: AsyncSession,
    org: dict,
    storages: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    disk = await _app(db_session, org, storages, "Disk User")
    grid = await _app(db_session, org, storages, "Grid User", provider="mongodb_gridfs")

    class _Disconnected(MongoGridFSResumeStorage):
        def __init__(self) -> None:
            raise StorageError("MongoDB file storage is not connected.")

    monkeypatch.setitem(_PROVIDERS, "mongodb_gridfs", _Disconnected)
    archive = _zip(await _download(client, org, _ids(disk, grid)))
    details = {row["Candidate"]: row["Detail"] for row in _report(archive)}
    assert details == {"Disk User": "", "Grid User": "The file is missing from storage."}


# --- names -----------------------------------------------------------------------------


async def test_unsafe_names_are_sanitized_and_never_escape_the_zip(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    evil = await _app(db_session, org, storages, "../../etc/passwd", filename="..\\..\\x.pdf")
    odd = await _app(db_session, org, storages, 'A<b>:"c"|d?*e\x07', filename="cv.exe")
    tamil = await _app(db_session, org, storages, "ராஜா குமார்")
    archive = _zip(await _download(client, org, _ids(evil, odd, tamil)))
    names = [n for n in archive.namelist() if n != "_download_report.csv"]
    assert (
        sorted(names)
        == sorted(
            [
                f"etc_passwd_Data_Analyst_{evil['id'][:8]}.pdf",
                f"A_b_c_d_e_Data_Analyst_{odd['id'][:8]}.pdf",  # .exe is not a resume type
                f"ராஜா_குமார்_Data_Analyst_{tamil['id'][:8]}.pdf",
            ]
        )
    )
    for name in names:
        assert "/" not in name and "\\" not in name and ".." not in name


def _export_file(name: str, job: str, app_id: str, filename: str = "x.pdf") -> ExportFile:
    return ExportFile(
        application_id=uuid.UUID(app_id),
        candidate_name=name,
        job_title=job,
        original_filename=filename,
        content_type="application/pdf",
        size_bytes=1,
        storage_provider="local",
        storage_path="never/shown.pdf",
    )


def test_export_filenames_are_bounded_and_fall_back_to_the_type() -> None:
    long_name = export_filename(_export_file("N" * 300, "J" * 300, str(uuid.uuid4())))
    assert len(long_name) <= 60 + 1 + 60 + 1 + 8 + len(".pdf")
    blank = export_filename(_export_file("...", "   ", "12345678-0000-0000-0000-000000000000", ""))
    assert blank == "12345678.pdf"


def test_duplicate_names_get_a_counter_ignoring_case() -> None:
    names = _UniqueNames("_download_report.csv")
    assert names.claim("Asha.pdf") == "Asha.pdf"
    assert names.claim("ASHA.pdf") == "ASHA_2.pdf"
    assert names.claim("asha.pdf") == "asha_3.pdf"
    assert names.claim("_DOWNLOAD_REPORT.csv") == "_DOWNLOAD_REPORT_2.csv"


async def test_report_cells_cannot_run_as_spreadsheet_formulas(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "Plain Name")
    b = await _app(db_session, org, storages, "@SUM(1)")
    c = await _app(db_session, org, storages, '=HYPERLINK("http://x")', with_resume=False)
    rows = _report(_zip(await _download(client, org, _ids(a, b, c))))
    assert {row["Candidate"] for row in rows} == {
        "Plain Name",
        "'@SUM(1)",
        '\'=HYPERLINK("http://x")',
    }


async def test_a_long_list_of_missing_resumes_is_summarized(
    client: AsyncClient,
    db_session: AsyncSession,
    org: dict,
    storages: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(resume_export_service, "MAX_REPORTED_MISSING", 1)
    a = await _app(db_session, org, storages, "Has Resume")
    b = await _app(db_session, org, storages, "Also Has Resume")
    gone = [await _app(db_session, org, storages, f"None {n}", with_resume=False) for n in range(3)]
    archive = _zip(await _download(client, org, _ids(a, b, *gone)))
    rows = _report(archive)
    assert sum(1 for row in rows if row["Detail"] == "No resume was uploaded.") == 1
    assert rows[-1]["Detail"] == "2 more applications have no resume."


# --- selection, isolation, limits -----------------------------------------------------


async def test_filter_selection_with_exclusions(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    keep = await _app(db_session, org, storages, "Keep Me", status=ApplicationStatus.SHORTLISTED)
    drop = await _app(db_session, org, storages, "Drop Me", status=ApplicationStatus.SHORTLISTED)
    await _app(db_session, org, storages, "Other Status")
    selection = {
        "mode": "filters",
        "filters": {"status": "SHORTLISTED"},
        "exclude_application_ids": [drop["id"]],
    }
    preview = await client.post(
        f"{EXPORT_URL}/preview", json={"selection": selection}, headers=org["headers"]
    )
    assert preview.json()["resumes_available"] == 1
    response = await _download(client, org, {"selection": selection})
    assert response.status_code == 200
    assert response.content == keep["content"]  # one left: a single download


async def test_another_organizations_resumes_are_never_exported(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    other = await bootstrap_org(client, "resume-download-other")
    theirs = await _app(db_session, other, storages, "Their Candidate")
    mine = await _app(db_session, org, storages, "My Candidate")

    mixed = await _download(client, org, _ids(mine, theirs))
    assert mixed.status_code == 200
    assert mixed.content == mine["content"]  # only mine: a single download
    # (Last: a failed request rolls back the test's seeded rows.)
    alone = await _download(client, org, _ids(theirs))
    assert alone.status_code == 404
    assert alone.json()["error"]["code"] == "no_resumes"


async def test_nothing_to_download_is_a_404(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "No Resume", with_resume=False)
    response = await _download(client, org, _ids(a))
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "no_resumes"


async def test_selections_over_the_limits_are_refused(
    client: AsyncClient,
    db_session: AsyncSession,
    org: dict,
    storages: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "resume_export_max_files", 2)
    monkeypatch.setattr(settings, "resume_export_max_bytes", 1_000)
    apps = [await _app(db_session, org, storages, f"Person {n}") for n in range(3)]
    too_many = await _download(client, org, _ids(*apps))
    assert too_many.status_code == 422
    assert too_many.json()["error"]["code"] == "export_too_large"

    big = await _app(db_session, org, storages, "Big One", content=b"x" * 1_001)
    too_big = await _download(client, org, _ids(big))
    assert too_big.status_code == 422
    assert too_big.json()["error"]["code"] == "export_too_large"
    assert await _activities(db_session, org) == []


async def test_a_stale_preview_cannot_widen_the_download(
    client: AsyncClient,
    db_session: AsyncSession,
    org: dict,
    storages: dict,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The download resolves the selection again: applications added after
    the preview count against the limits as they stand now."""
    monkeypatch.setattr(get_settings(), "resume_export_max_files", 2)
    await _app(db_session, org, storages, "First")
    await _app(db_session, org, storages, "Second")
    body = {"selection": {"mode": "filters", "filters": {}}}
    preview = await client.post(f"{EXPORT_URL}/preview", json=body, headers=org["headers"])
    assert preview.json()["exceeds_limits"] is False
    await _app(db_session, org, storages, "Arrived Later")
    response = await _download(client, org, body)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "export_too_large"


# --- permissions ----------------------------------------------------------------------


async def test_requires_authentication(client: AsyncClient, org: dict) -> None:
    response = await client.post(EXPORT_URL, json={"selection": {"mode": "filters"}})
    assert response.status_code == 401


@pytest.mark.parametrize("role", ["HIRING_MANAGER", "INTERVIEWER"])
async def test_read_only_roles_cannot_download(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict, role: str
) -> None:
    from tests.conftest import login

    a = await _app(db_session, org, storages, "Asha Rao")
    email = f"{role.lower()}@resume-download.dev"
    created = await client.post(
        "/api/v1/recruiter/users",
        json={"email": email, "password": "RolePassword1", "full_name": role, "role": role},
        headers=org["headers"],
    )
    assert created.status_code == 201, created.text
    tokens = await login(client, email=email, password="RolePassword1")
    headers = {"Authorization": f"Bearer {tokens['access_token']}"}
    assert (await _download(client, org, _ids(a), headers)).status_code == 403
    # The single-resume download they already had is unchanged.
    single = await client.get(f"{APPLICATIONS_URL}/{a['id']}/resume", headers=headers)
    assert single.status_code == 200
    assert single.content == a["content"]


# --- audit and concurrency ------------------------------------------------------------


async def test_every_download_is_recorded_without_storage_details(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "Asha Rao")
    b = await _app(db_session, org, storages, "Bala Iyer")
    c = await _app(db_session, org, storages, "No Resume", with_resume=False)
    _zip(await _download(client, org, _ids(a, b, c)))
    await _download(client, org, _ids(a))

    activities = await _activities(db_session, org)
    assert len(activities) == 2
    by_label = {activity.entity_label: activity for activity in activities}
    zip_entry = by_label["2 resumes"]
    assert zip_entry.actor_name == "Acme Admin"
    assert zip_entry.entity_type == "application"
    assert zip_entry.description.startswith("Downloaded 2 resumes as a ZIP (")
    assert "Selection: 3 selected applications." in zip_entry.description
    assert "1 selected applications had no resume." in zip_entry.description
    assert by_label["1 resume"].description.startswith("Downloaded 1 resume as one file")
    for activity in activities:
        for app in (a, b):
            assert app["storage_path"] not in (activity.description or "")


async def test_filter_selections_are_described_in_the_audit(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    await _app(db_session, org, storages, "Asha Rao", status=ApplicationStatus.SHORTLISTED)
    body = {
        "selection": {
            "mode": "filters",
            "timezone": "Asia/Kolkata",
            "filters": {"status": "SHORTLISTED", "applied_from": "2026-09-01"},
        }
    }
    assert (await _download(client, org, body)).status_code == 200
    (activity,) = await _activities(db_session, org)
    assert (
        "Selection: filters: status=SHORTLISTED, applied_from=2026-09-01 "
        "(dates in Asia/Kolkata)." in activity.description
    )


async def test_one_download_at_a_time_per_user(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "Asha Rao")
    b = await _app(db_session, org, storages, "Bala Iyer")
    me = await client.get("/api/v1/recruiter/auth/me", headers=org["headers"])
    user_id = uuid.UUID(me.json()["id"])

    resume_export_service.claim_export_slot(user_id)
    busy = await _download(client, org, _ids(a, b))
    assert busy.status_code == 429
    assert busy.json()["error"]["code"] == "export_in_progress"

    resume_export_service.release_export_slot(user_id)
    _zip(await _download(client, org, _ids(a, b)))
    # Finished downloads free their slot.
    assert resume_export_service._active_exports == set()
    _zip(await _download(client, org, _ids(a, b)))


async def test_the_server_wide_cap_on_running_downloads(
    client: AsyncClient, db_session: AsyncSession, org: dict, storages: dict
) -> None:
    a = await _app(db_session, org, storages, "Asha Rao")
    for _ in range(resume_export_service.MAX_CONCURRENT_EXPORTS):
        resume_export_service.claim_export_slot(uuid.uuid4())
    response = await _download(client, org, _ids(a))
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "export_busy"
    # The client keeps the download button disabled for this long.
    assert response.headers["retry-after"] == "60"


async def test_the_zip_is_streamed_resume_by_resume(
    org: dict, storages: dict, db_session: AsyncSession
) -> None:
    """The archive arrives in pieces — one per resume plus the report and
    the directory — rather than being assembled in memory first."""
    apps = [await _app(db_session, org, storages, f"Person {n}") for n in range(3)]
    selection = resume_export_service.ApplicationIdsSelection(
        mode="ids", application_ids=[uuid.UUID(a["id"]) for a in apps]
    )
    async with rls_bypass(db_session):
        export = await resume_export_service.prepare_export(db_session, org["org_id"], selection)
    user_id = uuid.uuid4()
    resume_export_service.claim_export_slot(user_id)
    pieces = [piece async for piece in resume_export_service.stream_zip(export, user_id)]
    assert len(pieces) == 4
    assert all(pieces)
    archive = zipfile.ZipFile(io.BytesIO(b"".join(pieces)))
    assert len(archive.namelist()) == 4
    assert user_id not in resume_export_service._active_exports
