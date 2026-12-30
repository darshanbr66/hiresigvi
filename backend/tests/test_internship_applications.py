"""The one-page internship application (docs/recruitment-workflow.md § 6a):
contact details, a verified email, a resume and the marksheet of the highest
relevant qualification, over the real HTTP flow."""

import asyncio
import json
from collections.abc import Callable
from typing import Any

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import AppError
from app.integrations.ai import AIProviderError
from app.integrations.ai.education import DocumentTypeAnalysis
from app.integrations.ai.education_providers import UnconfiguredEducationAIProvider
from app.models.application_draft import AcademicDocument, EducationVerificationRun
from app.models.user import User
from app.services import candidate_document_service, internship_application_service
from app.services.education import marksheet_check
from tests.conftest import make_minimal_pdf
from tests.public_apply import apply_publicly, phone_for, request_code, verify_email
from tests.test_public_applications import _INTERNSHIP_PAYLOAD, _bootstrap_org_with_open_job

RESUME = make_minimal_pdf("Asha Rao. Student. Patent research, technical writing.")


MARKSHEET = make_minimal_pdf("Anna University. Statement of marks. Semester 6.")


class FakeAI(UnconfiguredEducationAIProvider):
    """Answers with `document`; an exception is raised instead."""

    name = "fake"
    model = "fake-1"

    def __init__(self) -> None:
        self.document: tuple[str, float] | Exception = ("MARKSHEET", 0.97)
        self.document_calls = 0

    async def identify_document_type(self, **_: Any) -> DocumentTypeAnalysis:
        self.document_calls += 1
        if isinstance(self.document, Exception):
            raise self.document
        kind, confidence = self.document
        return DocumentTypeAnalysis.model_validate(
            {"document_type": kind, "confidence": confidence}
        )


@pytest.fixture(autouse=True)
def ai(monkeypatch: pytest.MonkeyPatch) -> FakeAI:
    fake = FakeAI()
    marksheet_check.forget_results()
    monkeypatch.setattr(marksheet_check, "get_education_ai_provider", lambda: fake)
    return fake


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
    marksheet: tuple[str, bytes, str] | None = ("marks.pdf", MARKSHEET, "application/pdf"),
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
        files={"resume": resume, **({"marksheet": marksheet} if marksheet else {})},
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


async def _submitted(client: AsyncClient, ctx: dict, email: str, **kwargs: Any) -> Response:
    job_id = await _open_internship(client, ctx)
    token = await verify_email(client, ctx["slug"], email)
    return await _apply(client, ctx["slug"], job_id, email=email, token=token, **kwargs)


async def _marksheet_entry(client: AsyncClient, ctx: dict, application_id: str) -> dict:
    listed = await client.get(
        f"/api/v1/recruiter/applications/{application_id}/documents", headers=ctx["admin_headers"]
    )
    assert listed.status_code == 200, listed.text
    [entry] = [d for d in listed.json()["documents"] if d["kind"] == "academic-document"]
    return dict(entry)


async def test_recruiters_view_and_download_the_marksheet_securely(
    client: AsyncClient, super_admin: User
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-marks")
    other = await _bootstrap_org_with_open_job(client, "intern-marks-other")
    response = await _submitted(client, ctx, "marks@example.com")
    assert response.status_code == 201, response.text

    entry = await _marksheet_entry(client, ctx, response.json()["id"])
    assert (entry["label"], entry["filename"]) == ("Marksheet", "marks.pdf")
    assert entry["available"] is True
    assert entry["verification"] == "MARKSHEET_IDENTIFIED"
    assert "storage" not in json.dumps(entry)

    base = f"/api/v1/recruiter/applications/{response.json()['id']}"
    url = f"{base}/documents/academic-document"
    downloaded = await client.get(url, headers=ctx["admin_headers"])
    assert (downloaded.status_code, downloaded.content) == (200, MARKSHEET)
    assert downloaded.headers["content-type"] == "application/pdf"
    assert (await client.get(url)).status_code == 401
    assert (await client.get(url, headers=other["admin_headers"])).status_code == 404
    resume = await client.get(f"{base}/resume", headers=ctx["admin_headers"])
    assert resume.content == RESUME


@pytest.mark.parametrize(
    ("kind", "named"), [("AADHAAR_CARD", "an Aadhaar card"), ("PAN_CARD", "a PAN card")]
)
async def test_a_clearly_unrelated_document_is_refused_and_can_be_replaced(
    client: AsyncClient, super_admin: User, ai: FakeAI, kind: str, named: str
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-unrelated")
    job_id = await _open_internship(client, ctx)
    email = "wrong@example.com"
    token = await verify_email(client, ctx["slug"], email)
    ai.document = (kind, 0.96)
    refused = await _apply(client, ctx["slug"], job_id, email=email, token=token)
    assert refused.status_code == 422
    error = refused.json()["error"]
    assert error["code"] == "marksheet_unrelated_document"
    assert named in error["message"] and "Please upload the marksheet" in error["message"]
    assert await _applications(client, ctx) == []

    # The verification wasn't spent.
    ai.document = ("MARKSHEET", 0.9)
    accepted = await _apply(client, ctx["slug"], job_id, email=email, token=token)
    assert accepted.status_code == 201, accepted.text


@pytest.mark.parametrize(
    ("answer", "outcome", "reason"),
    [
        (("AADHAAR_CARD", 0.6), "UNCLEAR", "the file may not be a marksheet"),
        (("UNCERTAIN", 0.9), "UNCLEAR", "it may or may not be a marksheet"),
        (("MARKSHEET", 0.4), "UNCLEAR", "it may or may not be a marksheet"),
        (("ACADEMIC_CERTIFICATE", 0.99), "UNCLEAR", "looks like a certificate"),
        (AIProviderError("secret upstream detail"), "FAILED", "AI classification failed"),
        (RuntimeError("boom"), "FAILED", "AI classification failed"),
    ],
)
async def test_doubt_or_an_ai_failure_never_blocks_the_application(
    client: AsyncClient,
    super_admin: User,
    db_session: AsyncSession,
    ai: FakeAI,
    answer: Any,
    outcome: str,
    reason: str,
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-doubt")
    ai.document = answer
    response = await _submitted(client, ctx, "doubt@example.com")
    assert response.status_code == 201, response.text
    assert "secret" not in response.text and "AI " not in response.text

    entry = await _marksheet_entry(client, ctx, response.json()["id"])
    assert entry["available"] is True
    assert entry["verification"] == "MANUAL_VERIFICATION_REQUIRED"
    assert reason in entry["verification_reason"]
    run = await db_session.scalar(
        select(EducationVerificationRun).where(
            EducationVerificationRun.application_id == response.json()["id"]
        )
    )
    assert run is not None and run.outcome == outcome


async def test_a_slow_or_unconfigured_check_never_blocks_the_application(
    client: AsyncClient, super_admin: User, ai: FakeAI, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-slow")

    async def never(**_: Any) -> DocumentTypeAnalysis:
        await asyncio.sleep(60)
        raise AssertionError

    monkeypatch.setattr(ai, "identify_document_type", never)
    monkeypatch.setattr(marksheet_check, "CHECK_TIMEOUT_SECONDS", 0.05)
    slow = await _submitted(client, ctx, "slow@example.com")
    assert slow.status_code == 201, slow.text

    marksheet_check.forget_results()
    monkeypatch.setattr(
        marksheet_check, "get_education_ai_provider", UnconfiguredEducationAIProvider
    )
    unconfigured = await _submitted(client, ctx, "none@example.com")
    assert unconfigured.status_code == 201, unconfigured.text
    entry = await _marksheet_entry(client, ctx, unconfigured.json()["id"])
    assert entry["verification_reason"] == "AI verification service was unavailable."


async def test_the_marksheet_is_required_and_its_file_checked_before_the_ai(
    client: AsyncClient, super_admin: User, ai: FakeAI
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-files")
    job_id = await _open_internship(client, ctx)
    email = "files@example.com"
    token = await verify_email(client, ctx["slug"], email)
    for marksheet, code in (
        (("marks.docx", b"PK\x03\x04", "application/octet-stream"), "marksheet_invalid_file_type"),
        (("marks.pdf", b"not a pdf", "application/pdf"), "marksheet_invalid_file_type"),
        (("marks.png", b"", "image/png"), "marksheet_invalid_file"),
        (
            ("marks.pdf", b"%PDF-" + b"0" * (5 * 1024 * 1024), "application/pdf"),
            "marksheet_file_too_large",
        ),
    ):
        refused = await _apply(
            client, ctx["slug"], job_id, email=email, token=token, marksheet=marksheet
        )
        assert refused.json()["error"]["code"] == code
    missing = await _apply(client, ctx["slug"], job_id, email=email, token=token, marksheet=None)
    assert missing.status_code == 422
    unverified = await _apply(client, ctx["slug"], job_id, email=email, token="made-up")
    assert unverified.status_code == 422
    assert ai.document_calls == 0


async def test_a_failed_submission_leaves_no_marksheet_behind(
    client: AsyncClient,
    super_admin: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-orphan")
    discarded: list[Any] = []

    async def discard(ref: Any) -> None:
        discarded.append(ref)

    async def fail(*_: Any, **__: Any) -> None:
        raise AppError("Could not record it.")

    monkeypatch.setattr(candidate_document_service, "discard", discard)
    monkeypatch.setattr(internship_application_service, "_record_marksheet", fail)
    response = await _submitted(client, ctx, "orphan@example.com")
    assert response.status_code == 400
    assert len(discarded) == 1
    assert (await db_session.scalars(select(AcademicDocument))).all() == []


async def _check(
    client: AsyncClient,
    slug: str,
    job_id: str,
    *,
    email: str,
    token: str,
    marksheet: tuple[str, bytes, str] = ("marks.pdf", MARKSHEET, "application/pdf"),
) -> Response:
    return await client.post(
        f"/api/v1/public/organizations/{slug}/jobs/{job_id}/internship-application/marksheet-check",
        data={"email": email, "email_verification_token": token},
        files={"marksheet": marksheet},
    )


@pytest.mark.parametrize(
    "answer", [("MARKSHEET", 0.97), ("UNCERTAIN", 0.9), ("PAN_CARD", 0.5), AIProviderError("down")]
)
async def test_an_accepted_marksheet_stays_accepted_at_submission(
    client: AsyncClient, super_admin: User, ai: FakeAI, answer: Any
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-check")
    job_id = await _open_internship(client, ctx)
    email = "check@example.com"
    token = await verify_email(client, ctx["slug"], email)
    ai.document = answer
    checked = await _check(client, ctx["slug"], job_id, email=email, token=token)
    # The applicant isn't told which of these it was.
    assert (checked.status_code, checked.json()) == (200, {"accepted": True})
    assert await _applications(client, ctx) == []

    # The same file isn't judged a second time.
    ai.document = ("AADHAAR_CARD", 0.99)
    applied = await _apply(client, ctx["slug"], job_id, email=email, token=token)
    assert applied.status_code == 201, applied.text
    assert ai.document_calls == 1


async def test_passing_the_check_with_one_file_doesnt_admit_another(
    client: AsyncClient, super_admin: User, ai: FakeAI
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-swap")
    job_id = await _open_internship(client, ctx)
    slug, email = ctx["slug"], "swap@example.com"
    token = await verify_email(client, slug, email)
    assert (await _check(client, slug, job_id, email=email, token=token)).status_code == 200

    ai.document = ("AADHAAR_CARD", 0.99)
    other = ("id.pdf", make_minimal_pdf("AADHAAR"), "application/pdf")
    for response in (
        await _check(client, slug, job_id, email=email, token=token, marksheet=other),
        await _apply(client, slug, job_id, email=email, token=token, marksheet=other),
    ):
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "marksheet_unrelated_document"


async def test_the_marksheet_check_needs_a_verified_email_and_an_internship(
    client: AsyncClient, super_admin: User, ai: FakeAI
) -> None:
    ctx = await _bootstrap_org_with_open_job(client, "intern-check-rules")
    job_id = await _open_internship(client, ctx)
    slug, email = ctx["slug"], "checkrules@example.com"
    token = await verify_email(client, slug, email)
    for address, bad_token in ((email, "made-up"), ("changed@example.com", token)):
        refused = await _check(client, slug, job_id, email=address, token=bad_token)
        assert refused.json()["error"]["code"] == "email_not_verified"
    job = await _check(client, slug, ctx["job_id"], email=email, token=token)
    assert job.status_code == 404
    docx = ("marks.docx", b"PK", "application/octet-stream")
    wrong = await _check(client, slug, job_id, email=email, token=token, marksheet=docx)
    assert wrong.json()["error"]["code"] == "marksheet_invalid_file_type"
    assert ai.document_calls == 0
