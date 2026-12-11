"""Deleting a scholarship (scholarship_service.delete_scholarship): only a
scholarship that is not open to candidates and that nobody applied to is
removed; otherwise the deletion is refused with the reasons and nothing
changes. Permissions and tenant isolation are enforced server-side.
Everything goes through the real API."""

from pathlib import Path

import pytest
from httpx import AsyncClient

from app.core.config import get_settings
from tests.conftest import RecordingEmailProvider
from tests.org_setup import bootstrap_org, staff_headers
from tests.scholarship_setup import (
    HR_BASE,
    PUBLIC_BASE,
    apply,
    create_scholarship,
    error_code,
    published_scholarship,
    set_status,
)

pytestmark = pytest.mark.usefixtures("super_admin")


@pytest.fixture(autouse=True)
def _temporary_resume_storage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, recording_email: RecordingEmailProvider
) -> None:
    monkeypatch.setattr(get_settings(), "resume_storage_dir", str(tmp_path))


async def _get(client: AsyncClient, headers: dict, scholarship_id: str) -> int:
    return (await client.get(f"{HR_BASE}/{scholarship_id}", headers=headers)).status_code


async def _delete(client: AsyncClient, headers: dict, scholarship_id: str):
    return await client.delete(f"{HR_BASE}/{scholarship_id}", headers=headers)


async def test_a_draft_is_deleted_and_the_audit_log_keeps_its_history(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-del-draft")
    draft = await create_scholarship(client, ctx["headers"])
    kept = await create_scholarship(client, ctx["headers"], title="Kept Scholarship")

    response = await _delete(client, ctx["headers"], draft["id"])
    assert response.status_code == 204, response.text

    assert await _get(client, ctx["headers"], draft["id"]) == 404
    listed = (await client.get(HR_BASE, headers=ctx["headers"])).json()
    assert [s["id"] for s in listed] == [kept["id"]]
    activities = (
        await client.get(
            "/api/v1/recruiter/activities",
            params={"entity_type": "scholarship"},
            headers=ctx["headers"],
        )
    ).json()
    mine = [a for a in activities if a["entity_id"] == draft["id"]]
    assert {a["action"] for a in mine} == {"SCHOLARSHIP_CREATED", "SCHOLARSHIP_DELETED"}

    assert (await _delete(client, ctx["headers"], draft["id"])).status_code == 404


async def test_a_published_scholarship_must_be_closed_first(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-del-published")
    s = await published_scholarship(client, ctx["headers"])

    refused = await _delete(client, ctx["headers"], s["id"])
    assert refused.status_code == 409
    assert error_code(refused) == "scholarship_delete_blocked"
    message = refused.json()["error"]["message"]
    assert "it is published" in message and "Close it first, then delete it." in message
    # Still live for candidates.
    assert (await client.get(f"{PUBLIC_BASE}/{s['id']}")).status_code == 200

    # Closed with no applications, it can go.
    assert (await set_status(client, ctx["headers"], s["id"], "CLOSED")).status_code == 200
    assert (await _delete(client, ctx["headers"], s["id"])).status_code == 204
    assert (await client.get(f"{PUBLIC_BASE}/{s['id']}")).status_code == 404


async def test_a_scholarship_with_applications_is_kept_with_every_application(
    client: AsyncClient,
) -> None:
    ctx = await bootstrap_org(client, "sch-del-applied")
    s = await published_scholarship(client, ctx["headers"])
    await apply(client, s["id"], "asha@sch-del.dev")
    assert (await set_status(client, ctx["headers"], s["id"], "CLOSED")).status_code == 200

    refused = await _delete(client, ctx["headers"], s["id"])
    assert refused.status_code == 409
    error = refused.json()["error"]
    assert error["code"] == "scholarship_delete_blocked"
    assert error["data"]["application_count"] == 1
    assert "1 application has been submitted to it" in error["message"]
    assert "Archive it instead" in error["message"]

    applications = await client.get(f"{HR_BASE}/{s['id']}/applications", headers=ctx["headers"])
    assert len(applications.json()) == 1

    # Archived, it is still kept: archiving is the way to retire it.
    assert (await set_status(client, ctx["headers"], s["id"], "ARCHIVED")).status_code == 200
    refused = await _delete(client, ctx["headers"], s["id"])
    assert refused.status_code == 409
    assert "already archived" in refused.json()["error"]["message"]
    assert await _get(client, ctx["headers"], s["id"]) == 200


async def test_published_with_applications_names_both_reasons(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-del-both")
    s = await published_scholarship(client, ctx["headers"])
    await apply(client, s["id"], "ravi@sch-del.dev")

    refused = await _delete(client, ctx["headers"], s["id"])
    assert refused.status_code == 409
    error = refused.json()["error"]
    assert len(error["data"]["reasons"]) == 2
    assert "Close it and then archive it instead" in error["message"]


async def test_only_scholarship_managers_can_delete(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-del-perms")
    manager = await staff_headers(client, ctx, "HIRING_MANAGER")
    recruiter = await staff_headers(client, ctx, "RECRUITER")
    s = await create_scholarship(client, ctx["headers"])

    assert (await _delete(client, manager, s["id"])).status_code == 403
    assert (await client.delete(f"{HR_BASE}/{s['id']}")).status_code == 401
    assert await _get(client, ctx["headers"], s["id"]) == 200

    assert (await _delete(client, recruiter, s["id"])).status_code == 204


async def test_another_organization_cannot_delete(client: AsyncClient) -> None:
    a = await bootstrap_org(client, "sch-del-tenant-a")
    b = await bootstrap_org(client, "sch-del-tenant-b", name="Beta Corp")
    s = await create_scholarship(client, a["headers"])

    assert (await _delete(client, b["headers"], s["id"])).status_code == 404
    assert await _get(client, a["headers"], s["id"]) == 200
