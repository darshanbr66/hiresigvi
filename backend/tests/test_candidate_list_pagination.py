"""The recruiter Candidates list's paging and search (GET /recruiter/candidates):
searched and paged in the database, newest first, with the total counting
every match; tenant-scoped and soft-delete aware; the plain-list body is kept
for callers that send no paging parameters."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.rls import set_rls_bypass
from app.models.candidate import Candidate
from app.models.candidate_resume_profile import CandidateResumeProfile
from app.models.user import User
from tests.test_candidate_list_skills import _org_headers

URL = "/api/v1/recruiter/candidates"


async def _candidate(client: AsyncClient, headers: dict[str, str], n: int, **fields: str) -> dict:
    response = await client.post(
        URL,
        json={"email": f"cand{n}@example.com", "full_name": f"Person {n:02d}", **fields},
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _skills(db_session: AsyncSession, candidate: dict, skills: list[str]) -> None:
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


async def _stagger(db_session: AsyncSession, created: list[dict]) -> None:
    """Distinct creation times, in creation order. (A test runs in one
    transaction, where every row would otherwise share `now()`.)"""
    start = datetime.now(UTC) - timedelta(days=1)
    await set_rls_bypass(db_session, enabled=True)
    for n, candidate in enumerate(created):
        await db_session.execute(
            update(Candidate)
            .where(Candidate.id == uuid.UUID(candidate["id"]))
            .values(created_at=start + timedelta(minutes=n))
        )
    await db_session.flush()
    await set_rls_bypass(db_session, enabled=False)


async def _page(client: AsyncClient, headers: dict[str, str], **params: str | int) -> dict:
    response = await client.get(URL, params=params, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


async def test_pages_split_every_candidate_newest_first_without_repeats(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    headers = await _org_headers(client, "cand-page-a")
    created = [await _candidate(client, headers, n) for n in range(23)]
    await _stagger(db_session, created)
    newest_first = [c["id"] for c in reversed(created)]

    first = await _page(client, headers, page=1)
    assert (first["total"], first["page"], first["page_size"]) == (23, 1, 10)
    assert [row["id"] for row in first["items"]] == newest_first[:10]
    assert "skills" in first["items"][0]

    pages = [first] + [await _page(client, headers, page=n) for n in (2, 3)]
    seen = [row["id"] for page in pages for row in page["items"]]
    assert seen == newest_first  # every candidate once, in order
    assert [len(page["items"]) for page in pages] == [10, 10, 3]

    beyond = await _page(client, headers, page=4)
    assert beyond["items"] == [] and beyond["total"] == 23

    custom = await _page(client, headers, page=2, page_size=5)
    assert [row["id"] for row in custom["items"]] == newest_first[5:10]
    assert custom["page_size"] == 5


async def test_search_runs_over_every_candidate_and_totals_reflect_it(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    headers = await _org_headers(client, "cand-page-search")
    for n in range(15):
        await _candidate(client, headers, n)
    # Searchable fields on candidates spread over what would be several pages.
    by_name = await _candidate(client, headers, 50, full_name="Zara Quill")
    by_title = await _candidate(client, headers, 51, current_title="Quillwright Lead")
    by_company = await _candidate(client, headers, 52, current_company="QuillCorp")
    by_location = await _candidate(client, headers, 53, location="Quilltown")
    by_phone = await _candidate(client, headers, 54, phone="+91 98450 12345")
    by_skill = await _candidate(client, headers, 55)
    await _skills(db_session, by_skill, ["Quill Scripting", "SQL"])
    for n in range(56, 70):
        await _candidate(client, headers, n)

    found = await _page(client, headers, q="quill", page=1, page_size=3)
    assert found["total"] == 5
    first_ids = [row["id"] for row in found["items"]]
    second = await _page(client, headers, q="quill", page=2, page_size=3)
    ids = set(first_ids + [row["id"] for row in second["items"]])
    assert ids == {c["id"] for c in (by_name, by_title, by_company, by_location, by_skill)}

    # Email, phone by digits (punctuation ignored), case-insensitive.
    assert [r["id"] for r in (await _page(client, headers, q="CAND54@", page=1))["items"]] == [
        by_phone["id"]
    ]
    assert [r["id"] for r in (await _page(client, headers, q="9845012", page=1))["items"]] == [
        by_phone["id"]
    ]
    # Every word must match; LIKE wildcards are literal.
    both = await _page(client, headers, q="zara quill", page=1)
    assert [r["id"] for r in both["items"]] == [by_name["id"]]
    assert (await _page(client, headers, q="zara sql", page=1))["total"] == 0
    assert (await _page(client, headers, q="%", page=1))["total"] == 0
    assert (await _page(client, headers, q="   ", page=1))["total"] == 35


async def test_deleted_and_other_tenants_candidates_are_never_listed_or_counted(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    headers_a = await _org_headers(client, "cand-page-t1")
    headers_b = await _org_headers(client, "cand-page-t2")
    mine = [await _candidate(client, headers_a, n, location="Shared City") for n in range(3)]
    theirs = await _candidate(client, headers_b, 9, location="Shared City")
    await _skills(db_session, theirs, ["Shared Skill"])

    await set_rls_bypass(db_session, enabled=True)
    await db_session.execute(
        update(Candidate)
        .where(Candidate.id == uuid.UUID(mine[0]["id"]))
        .values(deleted_at=datetime.now(UTC))
    )
    await db_session.flush()
    await set_rls_bypass(db_session, enabled=False)

    listed = await _page(client, headers_a, q="shared", page=1)
    assert listed["total"] == 2
    assert {row["id"] for row in listed["items"]} == {mine[1]["id"], mine[2]["id"]}
    assert (await _page(client, headers_a, q="shared skill", page=1))["total"] == 0
    assert (await _page(client, headers_b, page=1))["total"] == 1


async def test_without_paging_parameters_the_plain_list_is_unchanged(
    client: AsyncClient, db_session: AsyncSession, super_admin: User
) -> None:
    headers = await _org_headers(client, "cand-page-legacy")
    created = [await _candidate(client, headers, n) for n in range(12)]
    await _stagger(db_session, created)
    response = await client.get(URL, headers=headers)
    assert response.status_code == 200
    body = response.json()
    assert isinstance(body, list) and len(body) == 12
    assert [row["id"] for row in body] == [c["id"] for c in reversed(created)]
    # Search alone also keeps the list shape.
    searched = (await client.get(URL, params={"q": "Person 03"}, headers=headers)).json()
    assert [row["id"] for row in searched] == [created[3]["id"]]


@pytest.mark.parametrize(
    "params",
    [{"page": 0}, {"page_size": 0}, {"page_size": 101}, {"page": "x"}, {"q": "x" * 101}],
)
async def test_invalid_paging_is_rejected(
    client: AsyncClient, super_admin: User, params: dict
) -> None:
    headers = await _org_headers(client, "cand-page-invalid")
    response = await client.get(URL, params=params, headers=headers)
    assert response.status_code == 422


async def test_listing_still_requires_authentication(client: AsyncClient) -> None:
    response = await client.get(URL, params={"page": 1})
    assert response.status_code == 401


async def test_candidates_sharing_a_creation_time_are_never_repeated_or_skipped(
    client: AsyncClient, super_admin: User
) -> None:
    headers = await _org_headers(client, "cand-page-ties")
    # Created in one transaction: identical `created_at`, so only the id
    # tie-breaker orders them.
    created = {(await _candidate(client, headers, n))["id"] for n in range(7)}
    pages = [await _page(client, headers, page=n, page_size=3) for n in (1, 2, 3)]
    seen = [row["id"] for page in pages for row in page["items"]]
    assert len(seen) == 7 and set(seen) == created
    full = (await client.get(URL, headers=headers)).json()
    assert seen == [row["id"] for row in full]
