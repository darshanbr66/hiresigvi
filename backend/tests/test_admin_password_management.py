"""Administrative password management.

* Super Admin (SA): sets an Org Admin's (OA) initial password when creating
  the organization, resets an OA's password, and changes their own password.
* Org Admin: sets passwords when creating team members (recruiter/HR, hiring
  manager, interviewer) and resets them — own organization only, never an
  Org Admin's or a Super Admin's password.

Passwords are write-only (Argon2id, never returned), every change ends the
account's sessions (refresh tokens revoked), and admin resets are recorded in
Activities without the password.
"""

import uuid

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import TokenAudience, create_access_token, verify_password
from app.db.rls import rls_bypass
from app.models.activity import Activity
from app.models.user import User, UserRefreshToken
from tests.conftest import SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, login

_REFRESH_PATH = "/api/v1/recruiter/auth"
_ADMIN_PASSWORD = "AcmeAdminPass1"
_MEMBER_PASSWORD = "TeamMemberPass1"
_NEW_PASSWORD = "BrandNewPass42"


def _bearer(tokens: dict) -> dict:
    return {"Authorization": f"Bearer {tokens['access_token']}"}


async def _super_admin_headers(client: AsyncClient) -> dict:
    return _bearer(await login(client, email=SUPER_ADMIN_EMAIL, password=SUPER_ADMIN_PASSWORD))


async def _bootstrap_org(client: AsyncClient, slug: str) -> dict:
    response = await client.post(
        "/api/v1/admin/organizations",
        json={
            "name": f"Org {slug}",
            "slug": slug,
            "admin_email": f"admin@{slug}.dev",
            "admin_password": _ADMIN_PASSWORD,
            "admin_full_name": "Org Admin",
        },
        headers=await _super_admin_headers(client),
    )
    assert response.status_code == 201, response.text
    admin_headers = _bearer(
        await login(client, email=f"admin@{slug}.dev", password=_ADMIN_PASSWORD)
    )
    me = await client.get("/api/v1/recruiter/auth/me", headers=admin_headers)
    return {
        "id": response.json()["id"],
        "slug": slug,
        "admin_email": f"admin@{slug}.dev",
        "admin_id": me.json()["id"],
        "admin_headers": admin_headers,
    }


async def _create_member(client: AsyncClient, org: dict, local: str, role: str) -> dict:
    response = await client.post(
        "/api/v1/recruiter/users",
        json={
            "email": f"{local}@{org['slug']}.dev",
            "full_name": local.title(),
            "password": _MEMBER_PASSWORD,
            "role": role,
        },
        headers=org["admin_headers"],
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _login_status(client: AsyncClient, email: str, password: str) -> int:
    response = await client.post(
        "/api/v1/recruiter/auth/login", json={"email": email, "password": password}
    )
    return response.status_code


async def _refresh_with(client: AsyncClient, raw_token: str) -> int:
    client.cookies.clear()
    client.cookies.set("refresh_token", raw_token, path=_REFRESH_PATH)
    response = await client.post("/api/v1/recruiter/auth/refresh")
    client.cookies.clear()
    return response.status_code


async def _session_cookie_for(client: AsyncClient, email: str, password: str) -> str:
    """Signs `email` in and returns that session's raw refresh token."""
    client.cookies.clear()
    await login(client, email=email, password=password)
    token = client.cookies.get("refresh_token")
    assert token is not None
    client.cookies.clear()
    return token


async def _stored_hash(db: AsyncSession, user_id: str) -> str:
    async with rls_bypass(db):
        user = await db.get(User, uuid.UUID(user_id))
        assert user is not None
        await db.refresh(user)
        return user.hashed_password


async def _activities(db: AsyncSession, user_id: str, action: str) -> list[Activity]:
    async with rls_bypass(db):
        result = await db.execute(
            select(Activity).where(
                Activity.entity_id == uuid.UUID(user_id), Activity.action == action
            )
        )
        return list(result.scalars().all())


# --- Super Admin -------------------------------------------------------------


async def test_super_admin_creates_org_admin_with_initial_password(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-sa-create")

    stored = await _stored_hash(db_session, org["admin_id"])
    assert stored != _ADMIN_PASSWORD
    assert stored.startswith("$argon2id$")
    assert verify_password(_ADMIN_PASSWORD, stored)
    assert await _login_status(client, org["admin_email"], _ADMIN_PASSWORD) == 200


async def test_super_admin_lists_org_admins_without_password_data(
    client: AsyncClient, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-sa-list")
    await _create_member(client, org, "recruiter", "RECRUITER")

    response = await client.get(
        f"/api/v1/admin/organizations/{org['id']}/admins",
        headers=await _super_admin_headers(client),
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert [admin["id"] for admin in body] == [org["admin_id"]]
    assert "password" not in response.text.lower()


async def test_super_admin_resets_org_admin_password(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-sa-reset")
    old_session = await _session_cookie_for(client, org["admin_email"], _ADMIN_PASSWORD)

    response = await client.post(
        f"/api/v1/admin/organizations/{org['id']}/admins/{org['admin_id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=await _super_admin_headers(client),
    )

    assert response.status_code == 204, response.text
    assert response.content == b""
    assert verify_password(_NEW_PASSWORD, await _stored_hash(db_session, org["admin_id"]))
    # Existing login works with the new password, not the old one.
    assert await _login_status(client, org["admin_email"], _ADMIN_PASSWORD) == 401
    assert await _login_status(client, org["admin_email"], _NEW_PASSWORD) == 200
    # The session opened with the old password can't be renewed.
    assert await _refresh_with(client, old_session) == 401
    # Audited in the organization's Activities, without the password.
    entries = await _activities(db_session, org["admin_id"], "USER_PASSWORD_RESET")
    assert len(entries) == 1
    assert entries[0].organization_id == uuid.UUID(org["id"])
    assert _NEW_PASSWORD not in (entries[0].description or "")


async def test_super_admin_reset_rejects_non_admin_and_foreign_org_targets(
    client: AsyncClient, super_admin: User
) -> None:
    super_admin_id = super_admin.id
    org_a = await _bootstrap_org(client, "pw-sa-target-a")
    org_b = await _bootstrap_org(client, "pw-sa-target-b")
    recruiter = await _create_member(client, org_a, "recruiter", "RECRUITER")
    headers = await _super_admin_headers(client)

    # A non-admin team member is not reachable through the OA reset.
    not_admin = await client.post(
        f"/api/v1/admin/organizations/{org_a['id']}/admins/{recruiter['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=headers,
    )
    # An OA addressed under the wrong organization.
    wrong_org = await client.post(
        f"/api/v1/admin/organizations/{org_a['id']}/admins/{org_b['admin_id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=headers,
    )
    # The Super Admin's own account is never an "org admin" target.
    super_admin_target = await client.post(
        f"/api/v1/admin/organizations/{org_a['id']}/admins/{super_admin_id}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=headers,
    )

    assert not_admin.status_code == 404
    assert wrong_org.status_code == 404
    assert super_admin_target.status_code == 404
    assert await _login_status(client, recruiter["email"], _MEMBER_PASSWORD) == 200
    assert await _login_status(client, org_b["admin_email"], _ADMIN_PASSWORD) == 200


async def test_super_admin_reset_enforces_password_policy(
    client: AsyncClient, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-sa-policy")

    response = await client.post(
        f"/api/v1/admin/organizations/{org['id']}/admins/{org['admin_id']}/password",
        json={"new_password": "short"},
        headers=await _super_admin_headers(client),
    )

    assert response.status_code == 422
    assert "short" not in response.text
    assert await _login_status(client, org["admin_email"], _ADMIN_PASSWORD) == 200


async def test_super_admin_changes_own_password(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    super_admin_id = str(super_admin.id)
    old_session = await _session_cookie_for(client, SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD)
    headers = await _super_admin_headers(client)

    response = await client.post(
        "/api/v1/admin/account/password",
        json={"current_password": SUPER_ADMIN_PASSWORD, "new_password": _NEW_PASSWORD},
        headers=headers,
    )

    assert response.status_code == 204, response.text
    stored = await _stored_hash(db_session, super_admin_id)
    assert stored.startswith("$argon2id$")
    assert verify_password(_NEW_PASSWORD, stored)
    assert await _login_status(client, SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD) == 401
    assert await _login_status(client, SUPER_ADMIN_EMAIL, _NEW_PASSWORD) == 200
    assert await _refresh_with(client, old_session) == 401


async def test_super_admin_own_change_requires_correct_current_password(
    client: AsyncClient, super_admin: User
) -> None:
    headers = await _super_admin_headers(client)

    wrong_current = await client.post(
        "/api/v1/admin/account/password",
        json={"current_password": "NotMyPassword1", "new_password": _NEW_PASSWORD},
        headers=headers,
    )
    unchanged = await client.post(
        "/api/v1/admin/account/password",
        json={"current_password": SUPER_ADMIN_PASSWORD, "new_password": SUPER_ADMIN_PASSWORD},
        headers=headers,
    )
    too_short = await client.post(
        "/api/v1/admin/account/password",
        json={"current_password": SUPER_ADMIN_PASSWORD, "new_password": "short"},
        headers=headers,
    )

    assert wrong_current.status_code == 422
    assert wrong_current.json()["error"]["code"] == "invalid_current_password"
    assert unchanged.status_code == 422
    assert unchanged.json()["error"]["code"] == "password_unchanged"
    assert too_short.status_code == 422
    assert await _login_status(client, SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD) == 200


# --- Org Admin ---------------------------------------------------------------


async def test_org_admin_creates_team_accounts_with_passwords(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-oa-create")

    # Recruiter/HR (the RECRUITER role) and the employee roles.
    for local, role in (
        ("recruiter", "RECRUITER"),
        ("manager", "HIRING_MANAGER"),
        ("interviewer", "INTERVIEWER"),
    ):
        member = await _create_member(client, org, local, role)
        assert "password" not in str(member).lower()
        stored = await _stored_hash(db_session, member["id"])
        assert stored.startswith("$argon2id$")
        assert stored != _MEMBER_PASSWORD
        assert await _login_status(client, member["email"], _MEMBER_PASSWORD) == 200


async def test_org_admin_resets_team_member_password(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-oa-reset")
    members = [
        await _create_member(client, org, "recruiter", "RECRUITER"),
        await _create_member(client, org, "manager", "HIRING_MANAGER"),
        await _create_member(client, org, "interviewer", "INTERVIEWER"),
    ]

    for member in members:
        old_session = await _session_cookie_for(client, member["email"], _MEMBER_PASSWORD)
        response = await client.post(
            f"/api/v1/recruiter/users/{member['id']}/password",
            json={"new_password": _NEW_PASSWORD},
            headers=org["admin_headers"],
        )

        assert response.status_code == 204, response.text
        assert response.content == b""
        assert verify_password(_NEW_PASSWORD, await _stored_hash(db_session, member["id"]))
        assert await _login_status(client, member["email"], _MEMBER_PASSWORD) == 401
        assert await _login_status(client, member["email"], _NEW_PASSWORD) == 200
        assert await _refresh_with(client, old_session) == 401
        entries = await _activities(db_session, member["id"], "USER_PASSWORD_RESET")
        assert len(entries) == 1
        assert entries[0].actor_user_id == uuid.UUID(org["admin_id"])
        assert _NEW_PASSWORD not in (entries[0].description or "")


async def test_password_reset_revokes_every_refresh_token(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-oa-sessions")
    member = await _create_member(client, org, "recruiter", "RECRUITER")
    sessions = [
        await _session_cookie_for(client, member["email"], _MEMBER_PASSWORD) for _ in range(2)
    ]

    response = await client.post(
        f"/api/v1/recruiter/users/{member['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=org["admin_headers"],
    )
    assert response.status_code == 204

    async with rls_bypass(db_session):
        active = await db_session.scalars(
            select(UserRefreshToken).where(
                UserRefreshToken.user_id == uuid.UUID(member["id"]),
                UserRefreshToken.revoked_at.is_(None),
            )
        )
        assert list(active) == []
    for raw in sessions:
        assert await _refresh_with(client, raw) == 401


async def test_org_admin_cannot_reset_another_organizations_user(
    client: AsyncClient, super_admin: User
) -> None:
    org_a = await _bootstrap_org(client, "pw-oa-iso-a")
    org_b = await _bootstrap_org(client, "pw-oa-iso-b")
    foreign = await _create_member(client, org_b, "recruiter", "RECRUITER")

    response = await client.post(
        f"/api/v1/recruiter/users/{foreign['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=org_a["admin_headers"],
    )

    assert response.status_code == 404
    assert await _login_status(client, foreign["email"], _MEMBER_PASSWORD) == 200


async def test_org_admin_cannot_reset_org_admin_or_super_admin_passwords(
    client: AsyncClient, super_admin: User
) -> None:
    super_admin_id = super_admin.id
    org = await _bootstrap_org(client, "pw-oa-admins")
    org_b = await _bootstrap_org(client, "pw-oa-admins-b")
    second_admin = await _create_member(client, org, "second", "ORG_ADMIN")

    another_oa = await client.post(
        f"/api/v1/recruiter/users/{second_admin['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=org["admin_headers"],
    )
    own_account = await client.post(
        f"/api/v1/recruiter/users/{org['admin_id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=org["admin_headers"],
    )
    other_tenant_oa = await client.post(
        f"/api/v1/recruiter/users/{org_b['admin_id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=org["admin_headers"],
    )
    super_admin_account = await client.post(
        f"/api/v1/recruiter/users/{super_admin_id}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=org["admin_headers"],
    )
    # The SA-only endpoints are closed to an Org Admin too.
    admin_surface = await client.post(
        f"/api/v1/admin/organizations/{org['id']}/admins/{second_admin['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=org["admin_headers"],
    )
    sa_self_change = await client.post(
        "/api/v1/admin/account/password",
        json={"current_password": _ADMIN_PASSWORD, "new_password": _NEW_PASSWORD},
        headers=org["admin_headers"],
    )

    assert another_oa.status_code == 403
    assert another_oa.json()["error"]["code"] == "org_admin_password"
    assert own_account.status_code == 403
    assert other_tenant_oa.status_code == 404
    assert super_admin_account.status_code == 404
    assert admin_surface.status_code == 403
    assert sa_self_change.status_code == 403
    assert await _login_status(client, second_admin["email"], _MEMBER_PASSWORD) == 200
    assert await _login_status(client, org["admin_email"], _ADMIN_PASSWORD) == 200
    assert await _login_status(client, org_b["admin_email"], _ADMIN_PASSWORD) == 200
    assert await _login_status(client, SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD) == 200


# --- Unauthorized callers ----------------------------------------------------


async def test_non_admin_staff_cannot_reset_passwords(
    client: AsyncClient, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-unauth-staff")
    hr = await _create_member(client, org, "hr", "RECRUITER")
    interviewer = await _create_member(client, org, "interviewer", "INTERVIEWER")
    hr_headers = _bearer(await login(client, email=hr["email"], password=_MEMBER_PASSWORD))
    interviewer_headers = _bearer(
        await login(client, email=interviewer["email"], password=_MEMBER_PASSWORD)
    )

    # HR holds user.update but not user.manage_admins — no password resets.
    hr_reset = await client.post(
        f"/api/v1/recruiter/users/{interviewer['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=hr_headers,
    )
    interviewer_reset = await client.post(
        f"/api/v1/recruiter/users/{hr['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=interviewer_headers,
    )
    hr_admin_list = await client.get(
        f"/api/v1/admin/organizations/{org['id']}/admins", headers=hr_headers
    )

    assert hr_reset.status_code == 403
    assert interviewer_reset.status_code == 403
    assert hr_admin_list.status_code == 403
    assert await _login_status(client, interviewer["email"], _MEMBER_PASSWORD) == 200
    assert await _login_status(client, hr["email"], _MEMBER_PASSWORD) == 200


async def test_unauthenticated_and_candidate_callers_are_rejected(
    client: AsyncClient, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-unauth-anon")
    member = await _create_member(client, org, "recruiter", "RECRUITER")
    candidate_token = create_access_token(
        subject=uuid.uuid4(),
        audience=TokenAudience.CANDIDATE,
        organization_id=uuid.UUID(org["id"]),
    )
    candidate_headers = {"Authorization": f"Bearer {candidate_token}"}
    requests = [
        (
            "post",
            f"/api/v1/recruiter/users/{member['id']}/password",
            {"new_password": _NEW_PASSWORD},
        ),
        (
            "post",
            f"/api/v1/admin/organizations/{org['id']}/admins/{org['admin_id']}/password",
            {"new_password": _NEW_PASSWORD},
        ),
        ("get", f"/api/v1/admin/organizations/{org['id']}/admins", None),
        (
            "post",
            "/api/v1/admin/account/password",
            {"current_password": SUPER_ADMIN_PASSWORD, "new_password": _NEW_PASSWORD},
        ),
    ]

    for method, url, body in requests:
        for headers in ({}, candidate_headers):
            kwargs = {"headers": headers}
            if body is not None:
                kwargs["json"] = body
            response = await getattr(client, method)(url, **kwargs)
            assert response.status_code == 401, (method, url, response.text)

    assert await _login_status(client, member["email"], _MEMBER_PASSWORD) == 200
    assert await _login_status(client, org["admin_email"], _ADMIN_PASSWORD) == 200


async def test_super_admin_cannot_use_tenant_reset_endpoint(
    client: AsyncClient, super_admin: User
) -> None:
    org = await _bootstrap_org(client, "pw-sa-tenant-route")
    member = await _create_member(client, org, "recruiter", "RECRUITER")

    response = await client.post(
        f"/api/v1/recruiter/users/{member['id']}/password",
        json={"new_password": _NEW_PASSWORD},
        headers=await _super_admin_headers(client),
    )

    assert response.status_code == 403
