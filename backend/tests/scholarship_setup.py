"""Shared setup for the Scholarships tests: scholarships created and
published through the HR API, and applications submitted through the public
API (real email-verification codes, real PDF uploads) — no shortcuts into
the database."""

from datetime import UTC, datetime, timedelta
from typing import Any

from httpx import AsyncClient, Response

from tests.conftest import make_minimal_pdf
from tests.public_apply import _verify_email_at, phone_for

HR_BASE = "/api/v1/recruiter/scholarships"
PUBLIC_BASE = "/api/v1/public/scholarships"


def scholarship_form(**overrides: Any) -> dict[str, Any]:
    """Exactly the approved HR form fields, all filled in (the opening date
    is left to its default unless a test sets it)."""
    form: dict[str, Any] = {
        "title": "Merit Scholarship",
        "description": "Support for students with strong academic records.",
        "eligible_education_levels": ["BACHELORS", "MASTERS"],
        "eligible_study_years": [],
        "max_amount": "150000.00",
        "currency": "INR",
        "award_frequency": "ANNUALLY",
        "closes_at": (datetime.now(UTC) + timedelta(days=30)).isoformat(),
        "terms": "I confirm the information I provide is accurate.",
    }
    form.update(overrides)
    return form


async def create_scholarship(client: AsyncClient, headers: dict, **overrides: Any) -> dict:
    response = await client.post(HR_BASE, json=scholarship_form(**overrides), headers=headers)
    assert response.status_code == 201, response.text
    return dict(response.json())


async def set_status(
    client: AsyncClient, headers: dict, scholarship_id: str, status: str
) -> Response:
    return await client.post(
        f"{HR_BASE}/{scholarship_id}/status", json={"status": status}, headers=headers
    )


async def published_scholarship(client: AsyncClient, headers: dict, **overrides: Any) -> dict:
    scholarship = await create_scholarship(client, headers, **overrides)
    published = await set_status(client, headers, scholarship["id"], "PUBLISHED")
    assert published.status_code == 200, published.text
    return dict(published.json())


async def verify_for(client: AsyncClient, scholarship_id: str, email: str) -> str:
    return await _verify_email_at(client, f"{PUBLIC_BASE}/{scholarship_id}", email)


def applicant_form(email: str, *, token: str, terms_version: int = 1, **overrides: Any) -> dict:
    form: dict[str, Any] = {
        "full_name": "Asha Student",
        "email": email,
        "phone": phone_for(email),
        "education_level": "BACHELORS",
        "study_year": "2",
        "institution_name": "City Engineering College",
        "specialization": "Computer Science",
        "terms_version": str(terms_version),
        "terms_accepted": "true",
        "verification_token": token,
    }
    form.update(overrides)
    return form


def resume_file(content: bytes | None = None, filename: str = "resume.pdf") -> dict:
    data = content if content is not None else make_minimal_pdf("Asha Student resume")
    return {"resume": (filename, data, "application/pdf")}


async def submit(
    client: AsyncClient,
    scholarship_id: str,
    form: dict,
    files: dict | None = None,
) -> Response:
    return await client.post(
        f"{PUBLIC_BASE}/{scholarship_id}/apply",
        data=form,
        files=files if files is not None else resume_file(),
    )


async def apply(client: AsyncClient, scholarship_id: str, email: str, **overrides: Any) -> dict:
    """Verifies the email and submits a valid application; returns the
    201 body (including the private tracking token)."""
    token = await verify_for(client, scholarship_id, email)
    response = await submit(client, scholarship_id, applicant_form(email, token=token, **overrides))
    assert response.status_code == 201, response.text
    return dict(response.json())


def error_code(response: Response) -> str:
    return str(response.json()["error"]["code"])
