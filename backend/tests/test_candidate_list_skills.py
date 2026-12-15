"""The recruiter Candidates list's `skills` (GET /recruiter/candidates):
taken from the candidate's resume profile — derived from their resume, never
typed in by anyone — empty when none was extracted, and tenant-scoped like
the rest of the row."""

import uuid
from datetime import UTC, datetime

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.rls import set_rls_bypass
from app.models.candidate_resume_profile import CandidateResumeProfile
from app.models.user import User
from tests.conftest import SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, login


async def _org_headers(client: AsyncClient, slug: str) -> dict[str, str]:
    super_tokens = await login(client, email=SUPER_ADMIN_EMAIL, password=SUPER_ADMIN_PASSWORD)
    org = {
        "name": f"Org {slug}",
        "slug": slug,
        "admin_email": f"admin@{slug}.dev",
        "admin_password": "AcmeAdminPass1",
        "admin_full_name": "Org Admin",
    }
    response = await client.post(
        "/api/v1/admin/organizations",
        json=org,
        headers={"Authorization": f"Bearer {super_tokens['access_token']}"},
    )
    assert response.status_code == 201, response.text
    tokens = await login(client, email=org["admin_email"], password=org["admin_password"])
    return {"Authorization": f"Bearer {tokens['access_token']}"}


async def _create_candidate(client: AsyncClient, headers: dict[str, str], email: str) -> dict:
    response = await client.post(
        "/api/v1/recruiter/candidates",
        json={
            "email": email,
            "full_name": "Cara Candidate",
            "current_title": "Data Engineer",
            "current_company": "Acme",
        },
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _add_profile(db_session: AsyncSession, candidate: dict, skills: list[str]) -> None:
    await set_rls_bypass(db_session, enabled=True)
    db_session.add(
        CandidateResumeProfile(
            organization_id=uuid.UUID(candidate["organization_id"]),
            candidate_id=uuid.UUID(candidate["id"]),
            skills=skills,
            education=[],
            extracted_at=datetime.now(UTC),
        )
    )
    await db_session.flush()
    await set_rls_bypass(db_session, enabled=False)


async def test_candidate_list_includes_resume_skills_and_is_empty_without_a_profile(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    headers = await _org_headers(client, "skills-list-a")
    profiled = await _create_candidate(client, headers, "profiled@example.com")
    bare = await _create_candidate(client, headers, "bare@example.com")
    await _add_profile(db_session, profiled, ["Python", "SQL", "Apache Spark"])

    response = await client.get("/api/v1/recruiter/candidates", headers=headers)
    assert response.status_code == 200, response.text
    rows = {row["id"]: row for row in response.json()}
    assert rows[profiled["id"]]["skills"] == ["Python", "SQL", "Apache Spark"]
    assert rows[profiled["id"]]["current_company"] == "Acme"
    assert rows[bare["id"]]["skills"] == []


async def test_candidate_list_never_shows_another_tenants_candidates_or_skills(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    headers_a = await _org_headers(client, "skills-list-b1")
    headers_b = await _org_headers(client, "skills-list-b2")
    other = await _create_candidate(client, headers_b, "other@example.com")
    await _add_profile(db_session, other, ["Kubernetes"])

    response = await client.get("/api/v1/recruiter/candidates", headers=headers_a)
    assert response.status_code == 200, response.text
    assert all(row["id"] != other["id"] for row in response.json())
    assert all("Kubernetes" not in row["skills"] for row in response.json())
