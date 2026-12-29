"""The one-page internship application (docs/recruitment-workflow.md § 6a):
contact details, a verified email and a resume, over the real HTTP flow."""

import json
from collections.abc import Callable
from typing import Any

from httpx import AsyncClient, Response

from app.models.user import User
from tests.conftest import make_minimal_pdf
from tests.public_apply import apply_publicly, phone_for, request_code, verify_email
from tests.test_public_applications import _INTERNSHIP_PAYLOAD, _bootstrap_org_with_open_job

RESUME = make_minimal_pdf("Asha Rao. Student. Patent research, technical writing.")


async def _open_internship(client: AsyncClient, ctx: dict, title: str = "Research Intern") -> str:
    created = await client.post(
        "/api/v1/recruiter/jobs",
        json={**_INTERNSHIP_PAYLOAD, "title": title},
        headers=ctx["admin_headers"],
    )
    assert created.status_code == 201, created.text
    job_id = str(created.json()["id"])
    published = await client.patch(
        f"/api/v1/recruiter/jobs/{job_id}", json={"status": "OPEN"}, headers=ctx["admin_headers"]
    )
    assert published.status_code == 200, published.text
    return job_id


async def _apply(
    client: AsyncClient,
    slug: str,
    job_id: str,
    *,
    email: str,
    token: str,
    resume: tuple[str, bytes, str] = ("asha.pdf", RESUME, "application/pdf"),
    **overrides: Any,
) -> Response:
    form = {
        "full_name": "Asha Rao",
        "email": email,
        "email_verification_token": token,
        "phone": phone_for(email),
        **overrides,
    }
    return await client.post(
        f"/api/v1/public/organizations/{slug}/jobs/{job_id}/internship-application",
        data=form,
        files={"resume": resume},
    )


async def _applications(client: AsyncClient, ctx: dict) -> list[dict]:
    response = await client.get("/api/v1/recruiter/applications", headers=ctx["admin_headers"])
    assert response.status_code == 200, response.text
    return list(response.json())


async def test_application_reaches_the_recruiter_with_its_resume(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-apply")
    other = await _bootstrap_org_with_open_job(client, "intern-apply-other")
    headers = ctx["admin_headers"]
    job_id = await _open_internship(client, ctx)
    email = "asha@example.com"

    token = await verify_email(client, ctx["slug"], email)
    response = await _apply(
        client,
        ctx["slug"],
        job_id,
        email=email,
        token=token,
        client_info=json.dumps({"language": "en-IN"}),
    )
    assert response.status_code == 201, response.text
    assert response.json()["job_title"] == "Research Intern"
    assert response.json()["candidate_email"] == email

    [application] = await _applications(client, ctx)
    assert application["id"] == response.json()["id"]
    assert application["job_id"] == job_id
    assert application["source"] == "PORTAL"
    assert application["is_self_service"] is True

    # Every recruiter view works for a profile with only contact details.
    base = f"/api/v1/recruiter/applications/{application['id']}"
    assert (await client.get(base, headers=headers)).status_code == 200
    assert (await client.get(f"{base}/education", headers=headers)).status_code == 200
    candidate = await client.get(
        f"/api/v1/recruiter/candidates/{application['candidate_id']}", headers=headers
    )
    assert candidate.status_code == 200, candidate.text
    profile = candidate.json()
    assert (profile["full_name"], profile["phone"]) == ("Asha Rao", phone_for(email))
    assert profile["date_of_birth"] is None
    assert profile["languages"] == []
    # The one-time code counts as verified, without those details.
    assert profile["email_verified_at"] is not None
    listed = await client.get("/api/v1/recruiter/candidates", headers=headers)
    assert listed.json()[0]["email_verified_at"] is not None
    added = await client.post(
        "/api/v1/recruiter/candidates",
        json={"email": "hr-added@example.com", "full_name": "HR Added"},
        headers=headers,
    )
    unverified = await client.get(
        f"/api/v1/recruiter/candidates/{added.json()['id']}", headers=headers
    )
    assert unverified.json()["email_verified_at"] is None

    resume = await client.get(f"{base}/resume", headers=headers)
    assert resume.status_code == 200
    assert resume.content == RESUME
    assert (await client.get(f"{base}/resume")).status_code == 401
    assert (await client.get(f"{base}/resume", headers=other["admin_headers"])).status_code == 404

    moved = await client.post(
        f"{base}/status", json={"to_status": "UNDER_REVIEW"}, headers=headers
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["status"] == "UNDER_REVIEW"


async def test_a_second_application_is_refused(client: AsyncClient, super_admin: User) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-dup")
    job_id = await _open_internship(client, ctx)
    email = "dup@example.com"
    token = await verify_email(client, ctx["slug"], email)

    first = await _apply(client, ctx["slug"], job_id, email=email, token=token)
    assert first.status_code == 201, first.text
    # The same submission again: its verification is spent.
    second = await _apply(client, ctx["slug"], job_id, email=email, token=token)
    assert second.status_code == 422
    assert second.json()["error"]["code"] == "email_not_verified"
    assert len(await _applications(client, ctx)) == 1

    # No new code for someone who has applied; another email can't reuse the number.
    refused, code = await request_code(client, ctx["slug"], email)
    assert (refused.status_code, code) == (409, None)
    assert refused.json()["error"]["code"] == "already_applied"
    other_token = await verify_email(client, ctx["slug"], "other@example.com")
    taken = await _apply(
        client,
        ctx["slug"],
        job_id,
        email="other@example.com",
        token=other_token,
        phone=phone_for(email),
    )
    assert taken.status_code == 409
    assert taken.json()["error"]["code"] == "phone_already_registered"
    assert len(await _applications(client, ctx)) == 1


async def test_verification_details_and_resume_are_enforced(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-rules")
    job_id = await _open_internship(client, ctx)
    slug, email = ctx["slug"], "rules@example.com"

    unverified = await _apply(client, slug, job_id, email=email, token="made-up")
    assert unverified.status_code == 422
    assert unverified.json()["error"]["code"] == "email_not_verified"

    token = await verify_email(client, slug, email)
    someone_else = await _apply(client, slug, job_id, email="x@example.com", token=token)
    assert someone_else.status_code == 422
    for bad in ({"phone": "123"}, {"full_name": "12345"}):
        assert (
            await _apply(client, slug, job_id, email=email, token=token, **bad)
        ).status_code == 422
    for resume in (
        ("cv.docx", b"PK\x03\x04", "application/octet-stream"),
        ("cv.pdf", b"not a pdf", "application/pdf"),
        ("cv.pdf", b"%PDF-" + b"0" * (10 * 1024 * 1024 + 1), "application/pdf"),
    ):
        refused = await _apply(client, slug, job_id, email=email, token=token, resume=resume)
        assert refused.status_code in (400, 413, 422), refused.text
    assert await _applications(client, ctx) == []

    # None of those spent the verification.
    accepted = await _apply(client, slug, job_id, email=email, token=token)
    assert accepted.status_code == 201, accepted.text


async def test_the_short_form_is_only_for_open_internships(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-only")
    other = await _bootstrap_org_with_open_job(client, "intern-only-other")
    internship = await _open_internship(client, ctx)
    email = "short@example.com"
    token = await verify_email(client, ctx["slug"], email)

    full_time = await _apply(client, ctx["slug"], ctx["job_id"], email=email, token=token)
    assert full_time.status_code == 404
    other_token = await verify_email(client, other["slug"], email)
    cross_org = await _apply(client, other["slug"], internship, email=email, token=other_token)
    assert cross_org.status_code == 404
    await client.patch(
        f"/api/v1/recruiter/jobs/{internship}",
        json={"status": "CLOSED"},
        headers=ctx["admin_headers"],
    )
    closed = await _apply(client, ctx["slug"], internship, email=email, token=token)
    assert closed.status_code == 404
    assert await _applications(client, ctx) == []


async def test_a_returning_candidate_keeps_the_rest_of_their_profile(
    client: AsyncClient, super_admin: User, otp_settings: Callable[..., None]
) -> None:
    otp_settings(email_otp_resend_cooldown_seconds=0)
    ctx = await _bootstrap_org_with_open_job(client, "intern-return")
    internship = await _open_internship(client, ctx)
    email = "back@example.com"
    applied = await apply_publicly(client, ctx["slug"], ctx["job_id"], email=email)
    assert applied.status_code == 201, applied.text
    candidate_id = (await _applications(client, ctx))[0]["candidate_id"]
    url = f"/api/v1/recruiter/candidates/{candidate_id}"
    before = (await client.get(url, headers=ctx["admin_headers"])).json()
    assert before["email_verified_at"] is not None

    # HR lets them apply again; the permission is the existing one.
    granted = await client.post(
        f"{url}/grant-reapply", json={"reason": "Asked us"}, headers=ctx["admin_headers"]
    )
    assert granted.status_code < 300, granted.text
    token = await verify_email(client, ctx["slug"], email)
    again = await _apply(
        client, ctx["slug"], internship, email=email, token=token, full_name="Jane C Rao"
    )
    assert again.status_code == 201, again.text

    after = (await client.get(url, headers=ctx["admin_headers"])).json()
    assert after["full_name"] == "Jane C Rao"
    for field in ("date_of_birth", "place_of_birth", "languages", "qualification", "location"):
        assert after[field] == before[field]
    assert after["email_verified_at"] is not None
