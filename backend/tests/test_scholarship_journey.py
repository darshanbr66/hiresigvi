"""The complete Scholarships journey, end to end through the real API, in the
order the frontend drives it: HR signs in, drafts, edits and publishes a
scholarship; the public page lists it; a candidate verifies their email and
applies with a PDF resume; HR is notified, reviews the application, downloads
the resume and moves its status; the candidate follows it through the private
tracking link. Every email is recorded, never sent; the test transaction is
rolled back, so no record is left behind."""

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient

from tests.conftest import RecordingEmailProvider, make_minimal_pdf
from tests.org_setup import bootstrap_org, staff_headers
from tests.scholarship_setup import HR_BASE, PUBLIC_BASE, applicant_form, verify_for

pytestmark = pytest.mark.usefixtures("super_admin")


async def test_hr_to_candidate_journey(
    client: AsyncClient, recording_email: RecordingEmailProvider
) -> None:
    ctx = await bootstrap_org(client, "journey-org", name="Journey Labs")
    other = await bootstrap_org(client, "journey-other", name="Other Org")
    # 1. HR (a recruiter) signs in.
    hr = await staff_headers(client, ctx, "RECRUITER")

    # 2. HR creates a draft with only a name and description.
    draft = await client.post(
        HR_BASE, json={"title": "Draft Name", "description": "First wording."}, headers=hr
    )
    assert draft.status_code == 201, draft.text
    s = draft.json()
    assert s["status"] == "DRAFT" and s["publication_problems"]
    listing = f"/api/v1/public/organizations/{ctx['slug']}/scholarships"
    assert (await client.get(listing)).json() == []  # a draft is never public

    # 3. HR completes it, then publishes.
    now = datetime.now(UTC)
    edited = await client.patch(
        f"{HR_BASE}/{s['id']}",
        json={
            "title": "Research Scholarship",
            "description": "Support for postgraduate research.",
            "eligible_education_levels": ["MTECH"],
            "eligible_study_years": [1],
            "max_amount": "150000",
            "currency": "INR",
            "award_frequency": "ANNUALLY",
            "opens_at": (now - timedelta(hours=1)).isoformat(),
            "closes_at": (now + timedelta(days=30)).isoformat(),
            "terms": "You agree to the scholarship commitments.",
        },
        headers=hr,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["publication_problems"] == []
    published = await client.post(
        f"{HR_BASE}/{s['id']}/status", json={"status": "PUBLISHED"}, headers=hr
    )
    assert published.status_code == 200, published.text
    terms_version = published.json()["terms_version"]

    # 4. The public page shows it — only in this organization's listing.
    listed = (await client.get(listing)).json()
    assert [(x["title"], x["availability"], x["max_amount"]) for x in listed] == [
        ("Research Scholarship", "OPEN", "150000.00")
    ]
    assert (
        await client.get(f"/api/v1/public/organizations/{other['slug']}/scholarships")
    ).json() == []

    # 5. A candidate verifies their email and applies with a PDF resume.
    email = "journey.applicant@journey-org.dev"
    token = await verify_for(client, s["id"], email)
    pdf = make_minimal_pdf("Journey Applicant resume")
    applied = await client.post(
        f"{PUBLIC_BASE}/{s['id']}/apply",
        data=applicant_form(
            email, token=token, terms_version=terms_version, education_level="MTECH", study_year="1"
        ),
        files={"resume": ("resume.pdf", pdf, "application/pdf")},
    )
    assert applied.status_code == 201, applied.text
    result = applied.json()
    assert result["confirmation_email_status"] == "SENT"
    tracking = result["tracking_token"]
    confirmation = [m for m in recording_email.sent if email in m.to]
    assert confirmation and tracking in confirmation[-1].html  # the private link is emailed

    # 6. HR gets the in-app notification, linking to the application.
    notes = (await client.get("/api/v1/recruiter/notifications", headers=hr)).json()
    received = [n for n in notes if n["type"] == "SCHOLARSHIP_APPLICATION_RECEIVED"]
    assert len(received) == 1
    assert received[0]["related_entity_type"] == "scholarship_application"
    app_id = received[0]["related_entity_id"]
    assert app_id == result["id"]
    other_notes = (
        await client.get("/api/v1/recruiter/notifications", headers=other["headers"])
    ).json()
    assert not [n for n in other_notes if n["type"] == "SCHOLARSHIP_APPLICATION_RECEIVED"]

    # 7. HR opens it from the notification, reviews it and downloads the resume.
    detail = (await client.get(f"{HR_BASE}/applications/{app_id}", headers=hr)).json()
    assert detail["scholarship_id"] == s["id"]
    assert detail["terms_text_accepted"] == "You agree to the scholarship commitments."
    assert (
        await client.get(f"{HR_BASE}/applications/{app_id}", headers=other["headers"])
    ).status_code == 404
    resume = await client.get(f"{HR_BASE}/{s['id']}/applications/{app_id}/resume", headers=hr)
    assert resume.status_code == 200 and resume.content == pdf
    assert resume.headers["content-type"].startswith("application/pdf")
    counted = (await client.get(HR_BASE, headers=hr)).json()
    assert [x["application_count"] for x in counted] == [1]

    # 8 & 9. HR moves the status; the candidate sees each step via the link
    # (SHORTLISTED stays internal). No status email is sent.
    sent_before = len(recording_email.sent)
    status_url = f"/api/v1/public/scholarship-applications/{tracking}"
    assert (await client.get(status_url)).json()["status"] == "SUBMITTED"
    for hr_status, seen, note in [
        ("UNDER_REVIEW", "UNDER_REVIEW", None),
        ("SHORTLISTED", "UNDER_REVIEW", "Strong research profile."),
        ("SELECTED", "SELECTED", "Strong research profile."),
    ]:
        moved = await client.post(
            f"{HR_BASE}/{s['id']}/applications/{app_id}/status",
            json={"status": hr_status, "note": note},
            headers=hr,
        )
        assert moved.status_code == 200, moved.text
        assert moved.json()["review_note"] == note
        public = (await client.get(status_url)).json()
        assert public["status"] == seen
        assert "review_note" not in public
    assert len(recording_email.sent) == sent_before

    # HR closes it: the page keeps showing it, as Closed, without applying.
    closed = await client.post(f"{HR_BASE}/{s['id']}/status", json={"status": "CLOSED"}, headers=hr)
    assert closed.status_code == 200
    listed = (await client.get(listing)).json()
    assert [(x["availability"], x["accepting_applications"]) for x in listed] == [("CLOSED", False)]
    # Archived: gone from the page; the tracking link still answers.
    await client.post(f"{HR_BASE}/{s['id']}/status", json={"status": "ARCHIVED"}, headers=hr)
    assert (await client.get(listing)).json() == []
    assert (await client.get(status_url)).json()["status"] == "SELECTED"
