"""Deleting a recruitment program (app/services/program_deletion_service.py):
only a program that holds nothing to keep is removed, with its carrier job;
otherwise the deletion is refused with every reason and nothing changes.
Permissions and tenant isolation are enforced server-side. Everything goes
through the real API."""

from httpx import AsyncClient

from app.models.user import User
from tests.org_setup import bootstrap_org, staff_headers
from tests.test_programs import PROGRAMS, _program, _published, apply_to_program


async def _get(client: AsyncClient, headers: dict, program_id: str) -> int:
    return (await client.get(f"{PROGRAMS}/{program_id}", headers=headers)).status_code


async def _delete(client: AsyncClient, headers: dict, program_id: str):
    return await client.delete(f"{PROGRAMS}/{program_id}", headers=headers)


async def _set_status(client: AsyncClient, headers: dict, program_id: str, status: str) -> None:
    response = await client.post(
        f"{PROGRAMS}/{program_id}/status", json={"status": status}, headers=headers
    )
    assert response.status_code == 200, response.text


async def test_a_draft_nobody_applied_to_is_deleted_with_its_carrier_job(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await bootstrap_org(client, "prog-del-draft")
    draft = await _program(client, ctx)
    kept = await _program(client, ctx, title="Another program")

    response = await _delete(client, ctx["headers"], draft["id"])
    assert response.status_code == 204, response.text

    assert await _get(client, ctx["headers"], draft["id"]) == 404
    listed = (await client.get(PROGRAMS, headers=ctx["headers"])).json()
    assert [p["id"] for p in listed] == [kept["id"]]
    # The program's own (never listed) job went with it.
    job = await client.get(f"/api/v1/recruiter/jobs/{draft['job_id']}", headers=ctx["headers"])
    assert job.status_code == 404
    # The audit log keeps the program's history and records the deletion.
    activities = (
        await client.get(
            "/api/v1/recruiter/activities",
            params={"entity_type": "program"},
            headers=ctx["headers"],
        )
    ).json()
    mine = [a for a in activities if a["entity_id"] == draft["id"]]
    assert {a["action"] for a in mine} == {"PROGRAM_CREATED", "PROGRAM_DELETED"}

    # Deleting it again is a plain 404.
    assert (await _delete(client, ctx["headers"], draft["id"])).status_code == 404


async def test_an_archived_never_published_program_can_be_deleted(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await bootstrap_org(client, "prog-del-archived")
    draft = await _program(client, ctx)
    await _set_status(client, ctx["headers"], draft["id"], "ARCHIVED")

    assert (await _delete(client, ctx["headers"], draft["id"])).status_code == 204
    assert await _get(client, ctx["headers"], draft["id"]) == 404


async def test_a_published_program_is_kept_and_archiving_is_suggested(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await bootstrap_org(client, "prog-del-published")
    program = await _published(client, ctx)

    refused = await _delete(client, ctx["headers"], program["id"])
    assert refused.status_code == 409
    error = refused.json()["error"]
    assert error["code"] == "program_delete_blocked"
    assert "has been published" in error["message"]
    assert "Close it and then archive it instead" in error["message"]
    assert len(error["data"]["reasons"]) == 1
    assert await _get(client, ctx["headers"], program["id"]) == 200

    # Closed and archived, its published terms are still history to keep.
    await _set_status(client, ctx["headers"], program["id"], "CLOSED")
    await _set_status(client, ctx["headers"], program["id"], "ARCHIVED")
    refused = await _delete(client, ctx["headers"], program["id"])
    assert refused.status_code == 409
    assert "already archived" in refused.json()["error"]["message"]
    assert await _get(client, ctx["headers"], program["id"]) == 200


async def test_a_program_with_applications_is_kept_with_every_application(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await bootstrap_org(client, "prog-del-applied")
    program = await _published(client, ctx)
    applied = await apply_to_program(client, program["id"], email="asha@prog-del.dev")
    assert applied.status_code == 201, applied.text

    refused = await _delete(client, ctx["headers"], program["id"])
    assert refused.status_code == 409
    reasons = refused.json()["error"]["data"]["reasons"]
    assert any("1 candidate application was made to it" in r for r in reasons)
    assert any("has been published" in r for r in reasons)

    enrollments = await client.get(
        f"{PROGRAMS}/{program['id']}/enrollments", headers=ctx["headers"]
    )
    assert len(enrollments.json()) == 1
    application_id = enrollments.json()[0]["application_id"]
    application = await client.get(
        f"/api/v1/recruiter/applications/{application_id}", headers=ctx["headers"]
    )
    assert application.status_code == 200


async def test_a_note_on_the_program_job_blocks_deletion(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await bootstrap_org(client, "prog-del-note")
    draft = await _program(client, ctx)
    note = await client.post(
        "/api/v1/recruiter/notes",
        json={"body": "Shortlist criteria to agree.", "job_id": draft["job_id"]},
        headers=ctx["headers"],
    )
    assert note.status_code == 201, note.text

    refused = await _delete(client, ctx["headers"], draft["id"])
    assert refused.status_code == 409
    assert refused.json()["error"]["data"]["reasons"] == ["1 recruiter note is linked to it"]
    assert "Archive it instead" in refused.json()["error"]["message"]
    assert await _get(client, ctx["headers"], draft["id"]) == 200


async def test_only_program_managers_can_delete(client: AsyncClient, super_admin: User) -> None:
    ctx = await bootstrap_org(client, "prog-del-perms")
    manager = await staff_headers(client, ctx, "HIRING_MANAGER")
    recruiter = await staff_headers(client, ctx, "RECRUITER")
    first = await _program(client, ctx)
    second = await _program(client, ctx, title="Second program")

    # Read-only access is not enough — whatever the UI shows.
    assert (await _delete(client, manager, first["id"])).status_code == 403
    assert await _get(client, ctx["headers"], first["id"]) == 200

    # `program.manage` holders (ORG_ADMIN, RECRUITER) can.
    assert (await _delete(client, recruiter, first["id"])).status_code == 204
    assert (await _delete(client, ctx["headers"], second["id"])).status_code == 204
    assert (await client.delete(f"{PROGRAMS}/{second['id']}")).status_code == 401


async def test_another_organization_cannot_delete(client: AsyncClient, super_admin: User) -> None:
    a = await bootstrap_org(client, "prog-del-tenant-a")
    b = await bootstrap_org(client, "prog-del-tenant-b", name="Beta Corp")
    program = await _program(client, a)

    assert (await _delete(client, b["headers"], program["id"])).status_code == 404
    assert await _get(client, a["headers"], program["id"]) == 200
