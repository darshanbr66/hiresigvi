"""Scholarships — HR side (docs/scholarships.md): the simple HR form,
publication rules, the status workflow, terms versioning, permissions,
tenant isolation (API and RLS), reviewing applications, the audit log and
in-app HR notifications. Everything goes through the real API."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import quote

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.rls import rls_bypass, set_tenant_context
from app.models.notification import Notification, NotificationType
from app.models.organization import Organization
from app.models.scholarship import Scholarship, ScholarshipApplication
from tests.conftest import RecordingEmailProvider, make_minimal_pdf
from tests.org_setup import bootstrap_org, staff_headers
from tests.scholarship_setup import (
    HR_BASE,
    applicant_form,
    apply,
    create_scholarship,
    error_code,
    published_scholarship,
    resume_file,
    scholarship_form,
    set_status,
    submit,
    verify_for,
)

pytestmark = pytest.mark.usefixtures("super_admin")


@pytest.fixture(autouse=True)
def _temporary_resume_storage(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, recording_email: RecordingEmailProvider
) -> None:
    """Uploaded resumes go to a per-test folder, never the real uploads/;
    every email goes to the recorder."""
    monkeypatch.setattr(get_settings(), "resume_storage_dir", str(tmp_path))


async def _activities(client: AsyncClient, headers: dict, entity_type: str) -> list[dict]:
    response = await client.get(
        "/api/v1/recruiter/activities", params={"entity_type": entity_type}, headers=headers
    )
    assert response.status_code == 200, response.text
    return list(response.json())


# --- the HR form and publishing ---


async def test_create_with_only_the_form_fields_and_publish(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-create")
    created = await create_scholarship(client, ctx["headers"])

    assert created["status"] == "DRAFT"
    assert created["terms_version"] == 1
    assert created["max_amount"] == "150000.00"
    assert created["currency"] == "INR"
    assert created["award_frequency"] == "ANNUALLY"
    # No opening date given: it stays empty (applications open on publishing).
    assert created["opens_at"] is None
    assert created["publication_problems"] == []
    assert created["accepting_applications"] is False  # drafts never accept

    published = await set_status(client, ctx["headers"], created["id"], "PUBLISHED")
    assert published.status_code == 200, published.text
    body = published.json()
    assert body["status"] == "PUBLISHED"
    assert body["published_at"] is not None
    assert body["accepting_applications"] is True
    assert body["terms_version"] == 1  # publishing alone never bumps the terms

    actions = {a["action"] for a in await _activities(client, ctx["headers"], "scholarship")}
    assert {"SCHOLARSHIP_CREATED", "SCHOLARSHIP_PUBLISHED"} <= actions


async def test_incomplete_draft_cannot_be_published(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-incomplete")
    response = await client.post(
        HR_BASE,
        json={"title": "Travel Grant", "description": "Conference travel support."},
        headers=ctx["headers"],
    )
    assert response.status_code == 201, response.text
    draft = response.json()
    assert len(draft["publication_problems"]) == 4  # levels, amount, frequency, terms
    assert not any("opening date" in p or "closing date" in p for p in draft["publication_problems"])

    refused = await set_status(client, ctx["headers"], draft["id"], "PUBLISHED")
    assert refused.status_code == 422
    assert error_code(refused) == "scholarship_incomplete"
    assert refused.json()["error"]["data"]["problems"] == draft["publication_problems"]


@pytest.mark.parametrize(
    ("override", "field"),
    [
        ({"currency": "RUPEES"}, "currency"),
        ({"max_amount": "0"}, "max_amount"),
        ({"eligible_study_years": [0]}, "eligible_study_years"),
        ({"eligible_education_levels": ["KINDERGARTEN"]}, "eligible_education_levels"),
        ({"award_frequency": "WEEKLY"}, "award_frequency"),
        ({"title": "   "}, "title"),
    ],
)
async def test_form_validation(client: AsyncClient, override: dict, field: str) -> None:
    ctx = await bootstrap_org(client, "sch-validate")
    response = await client.post(HR_BASE, json=scholarship_form(**override), headers=ctx["headers"])
    assert response.status_code == 422, response.text
    assert field in response.text


async def test_closing_date_must_follow_opening_date(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-window")
    soon = datetime.now(UTC) + timedelta(days=5)
    both = await client.post(
        HR_BASE,
        json=scholarship_form(
            opens_at=soon.isoformat(), closes_at=(soon - timedelta(hours=1)).isoformat()
        ),
        headers=ctx["headers"],
    )
    assert both.status_code == 422


async def test_status_workflow(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-workflow")
    h = ctx["headers"]
    s = await create_scholarship(client, h)

    refused = await set_status(client, h, s["id"], "CLOSED")
    assert refused.status_code == 409
    assert error_code(refused) == "invalid_scholarship_transition"
    # Repeating the current status is a harmless no-op (e.g. a double click).
    same = await set_status(client, h, s["id"], "DRAFT")
    assert same.status_code == 200 and same.json()["status"] == "DRAFT"

    assert (await set_status(client, h, s["id"], "PUBLISHED")).status_code == 200
    assert (await set_status(client, h, s["id"], "ARCHIVED")).status_code == 409  # close first
    closed = await set_status(client, h, s["id"], "CLOSED")
    assert closed.status_code == 200
    assert closed.json()["accepting_applications"] is False
    assert (await set_status(client, h, s["id"], "PUBLISHED")).status_code == 200  # reopen
    assert (await set_status(client, h, s["id"], "CLOSED")).status_code == 200
    assert (await set_status(client, h, s["id"], "ARCHIVED")).status_code == 200

    # Archived is final, and can't be edited.
    assert (await set_status(client, h, s["id"], "PUBLISHED")).status_code == 409
    edit = await client.patch(f"{HR_BASE}/{s['id']}", json={"title": "Renamed"}, headers=h)
    assert edit.status_code == 422
    assert error_code(edit) == "scholarship_archived"

    listed = await client.get(HR_BASE, params={"status": "ARCHIVED"}, headers=h)
    assert [row["id"] for row in listed.json()] == [s["id"]]
    assert (await client.get(HR_BASE, params={"status": "DRAFT"}, headers=h)).json() == []


async def test_terms_versioning(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-terms")
    h = ctx["headers"]
    s = await create_scholarship(client, h)

    # Draft edits never bump the version — no applicant has seen them.
    edited = await client.patch(
        f"{HR_BASE}/{s['id']}", json={"terms": "Draft wording v2."}, headers=h
    )
    assert edited.json()["terms_version"] == 1

    await set_status(client, h, s["id"], "PUBLISHED")
    # A change applicants didn't agree to (terms, amount, eligibility...) bumps it.
    bumped = await client.patch(
        f"{HR_BASE}/{s['id']}", json={"terms": "Published wording."}, headers=h
    )
    assert bumped.json()["terms_version"] == 2
    amount = await client.patch(f"{HR_BASE}/{s['id']}", json={"max_amount": "100000"}, headers=h)
    assert amount.json()["terms_version"] == 3
    # Wording that isn't part of what applicants accept does not.
    renamed = await client.patch(f"{HR_BASE}/{s['id']}", json={"title": "Merit Award"}, headers=h)
    assert renamed.json()["terms_version"] == 3
    unchanged = await client.patch(
        f"{HR_BASE}/{s['id']}", json={"terms": "Published wording."}, headers=h
    )
    assert unchanged.json()["terms_version"] == 3

    # A published scholarship must stay complete.
    removed = await client.patch(f"{HR_BASE}/{s['id']}", json={"terms": ""}, headers=h)
    assert removed.status_code == 422
    assert error_code(removed) == "scholarship_incomplete"
    explicit_null = await client.patch(f"{HR_BASE}/{s['id']}", json={"title": None}, headers=h)
    assert explicit_null.status_code == 422


# --- permissions and tenant isolation ---


async def test_read_only_roles_cannot_manage(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-perms")
    s = await create_scholarship(client, ctx["headers"])
    manager = await staff_headers(client, ctx, "HIRING_MANAGER")
    recruiter = await staff_headers(client, ctx, "RECRUITER")

    assert (await client.get(HR_BASE, headers=manager)).status_code == 200
    assert (await client.get(f"{HR_BASE}/{s['id']}", headers=manager)).status_code == 200
    assert (await client.post(HR_BASE, json=scholarship_form(), headers=manager)).status_code == 403
    assert (
        await client.patch(f"{HR_BASE}/{s['id']}", json={"title": "x"}, headers=manager)
    ).status_code == 403
    assert (await set_status(client, manager, s["id"], "PUBLISHED")).status_code == 403

    assert (await set_status(client, recruiter, s["id"], "PUBLISHED")).status_code == 200
    assert (await client.get(HR_BASE)).status_code == 401


async def test_other_organizations_cannot_see_or_change(client: AsyncClient) -> None:
    a = await bootstrap_org(client, "sch-tenant-a")
    b = await bootstrap_org(client, "sch-tenant-b", name="Beta Corp")
    s = await published_scholarship(client, a["headers"])
    applied = await apply(client, s["id"], "asha@tenant.dev")

    assert (await client.get(HR_BASE, headers=b["headers"])).json() == []
    for method, path, body in (
        ("GET", f"{HR_BASE}/{s['id']}", None),
        ("PATCH", f"{HR_BASE}/{s['id']}", {"title": "Hijacked"}),
        ("POST", f"{HR_BASE}/{s['id']}/status", {"status": "CLOSED"}),
        ("GET", f"{HR_BASE}/{s['id']}/applications", None),
        ("GET", f"{HR_BASE}/{s['id']}/applications/{applied['id']}", None),
        ("GET", f"{HR_BASE}/applications/{applied['id']}", None),
        ("GET", f"{HR_BASE}/{s['id']}/applications/{applied['id']}/resume", None),
        (
            "POST",
            f"{HR_BASE}/{s['id']}/applications/{applied['id']}/status",
            {"status": "UNDER_REVIEW"},
        ),
    ):
        response = await client.request(method, path, json=body, headers=b["headers"])
        assert response.status_code == 404, (method, path, response.text)

    # Nothing changed for the owner.
    own = (await client.get(f"{HR_BASE}/{s['id']}", headers=a["headers"])).json()
    assert own["title"] == "Merit Scholarship" and own["status"] == "PUBLISHED"


async def test_row_level_security_backstop(client: AsyncClient, db_session: AsyncSession) -> None:
    a = await bootstrap_org(client, "sch-rls-a")
    b = await bootstrap_org(client, "sch-rls-b", name="Beta Corp")
    s = await published_scholarship(client, a["headers"])
    await apply(client, s["id"], "asha@rls.dev")

    async with rls_bypass(db_session):
        orgs = dict(
            (
                await db_session.execute(
                    select(Organization.slug, Organization.id).where(
                        Organization.slug.in_([a["slug"], b["slug"]])
                    )
                )
            ).all()
        )

    await set_tenant_context(db_session, orgs[b["slug"]])
    assert (await db_session.scalars(select(Scholarship))).all() == []
    assert (await db_session.scalars(select(ScholarshipApplication))).all() == []

    await set_tenant_context(db_session, orgs[a["slug"]])
    assert len((await db_session.scalars(select(Scholarship))).all()) == 1
    assert len((await db_session.scalars(select(ScholarshipApplication))).all()) == 1


# --- reviewing applications ---


async def test_hr_reviews_an_application_without_emailing_the_candidate(
    client: AsyncClient, recording_email: RecordingEmailProvider
) -> None:
    ctx = await bootstrap_org(client, "sch-review")
    h = ctx["headers"]
    s = await published_scholarship(client, h)
    pdf = make_minimal_pdf("Ravi Kumar resume")
    token = await verify_for(client, s["id"], "ravi@review.dev")
    submitted = await submit(
        client,
        s["id"],
        applicant_form("ravi@review.dev", token=token, full_name="Ravi Kumar"),
        resume_file(pdf, "Ravi CV.pdf"),
    )
    assert submitted.status_code == 201, submitted.text
    app_id = submitted.json()["id"]

    listed = (await client.get(f"{HR_BASE}/{s['id']}/applications", headers=h)).json()
    assert [row["id"] for row in listed] == [app_id]
    assert listed[0]["status"] == "SUBMITTED"
    assert (await client.get(f"{HR_BASE}/{s['id']}", headers=h)).json()["application_count"] == 1

    detail = (await client.get(f"{HR_BASE}/{s['id']}/applications/{app_id}", headers=h)).json()
    # Where the in-app notification links: the same application by id alone.
    by_id = (await client.get(f"{HR_BASE}/applications/{app_id}", headers=h)).json()
    assert by_id["scholarship_id"] == s["id"] and by_id["id"] == app_id
    assert detail["full_name"] == "Ravi Kumar"
    assert detail["terms_version_accepted"] == 1
    assert detail["terms_text_accepted"] == "I confirm the information I provide is accurate."
    assert detail["resume_filename"] == "Ravi CV.pdf"
    assert "storage_path" not in str(detail) and "tracking_token" not in str(detail)

    resume = await client.get(f"{HR_BASE}/{s['id']}/applications/{app_id}/resume", headers=h)
    assert resume.status_code == 200
    assert resume.headers["content-type"] == "application/pdf"
    assert resume.content == pdf

    emails_before = len(recording_email.sent)
    path = f"{HR_BASE}/{s['id']}/applications/{app_id}/status"
    illegal = await client.post(path, json={"status": "SELECTED"}, headers=h)
    assert illegal.status_code == 409
    assert error_code(illegal) == "invalid_scholarship_application_transition"
    for status in ("UNDER_REVIEW", "SHORTLISTED", "SELECTED"):
        moved = await client.post(
            path, json={"status": status, "note": f"Moved to {status}"}, headers=h
        )
        assert moved.status_code == 200, moved.text
    final = moved.json()
    assert final["status"] == "SELECTED"
    assert final["status_changed_by_name"] == "Acme Admin"
    assert final["review_note"] == "Moved to SELECTED"
    # v1: no automatic decision emails — HR contacts candidates directly.
    assert len(recording_email.sent) == emails_before

    selected = await client.get(
        f"{HR_BASE}/{s['id']}/applications", params={"status": "SELECTED"}, headers=h
    )
    assert len(selected.json()) == 1

    review_actions = [a["action"] for a in await _activities(client, h, "scholarship_application")]
    assert review_actions.count("SCHOLARSHIP_APPLICATION_STATUS_CHANGED") == 3
    assert "SCHOLARSHIP_APPLICATION_SUBMITTED" in review_actions
    assert "SCHOLARSHIP_CONFIRMATION_EMAIL_SENT" in review_actions

    manager = await staff_headers(client, ctx, "HIRING_MANAGER")
    assert (
        await client.get(f"{HR_BASE}/{s['id']}/applications/{app_id}", headers=manager)
    ).status_code == 200
    assert (
        await client.post(path, json={"status": "UNDER_REVIEW"}, headers=manager)
    ).status_code == 403


async def test_resume_download_is_each_applicants_own_file_under_its_original_name(
    client: AsyncClient,
) -> None:
    ctx = await bootstrap_org(client, "sch-resume-dl")
    h = ctx["headers"]
    s = await published_scholarship(client, h)
    uploads = {
        "asha@resume-dl.dev": ("Résumé – Asha.pdf", make_minimal_pdf("Asha resume")),
        "ravi@resume-dl.dev": ("Ravi CV.pdf", make_minimal_pdf("Ravi resume")),
    }
    ids = {}
    for email, (filename, pdf) in uploads.items():
        token = await verify_for(client, s["id"], email)
        response = await submit(
            client, s["id"], applicant_form(email, token=token), resume_file(pdf, filename)
        )
        assert response.status_code == 201, response.text
        ids[email] = response.json()["id"]

    manager = await staff_headers(client, ctx, "HIRING_MANAGER")
    for email, (filename, pdf) in uploads.items():
        url = f"{HR_BASE}/{s['id']}/applications/{ids[email]}/resume"
        for headers in (h, manager):
            resume = await client.get(url, headers=headers)
            assert resume.status_code == 200, resume.text
            assert resume.content == pdf
            assert resume.content.startswith(b"%PDF")
            assert resume.headers["content-type"] == "application/pdf"
            disposition = resume.headers["content-disposition"]
            assert disposition.startswith("attachment;")
            # The exact original name, even with non-ASCII characters.
            assert f"filename*=UTF-8''{quote(filename, safe='')}" in disposition

    # An application of this organization under another of its scholarships is not found.
    other = await published_scholarship(client, h, title="Other Scholarship")
    wrong_pair = await client.get(
        f"{HR_BASE}/{other['id']}/applications/{ids['ravi@resume-dl.dev']}/resume", headers=h
    )
    assert wrong_pair.status_code == 404

    url = f"{HR_BASE}/{s['id']}/applications/{ids['ravi@resume-dl.dev']}/resume"
    interviewer = await staff_headers(client, ctx, "INTERVIEWER")
    assert (await client.get(url, headers=interviewer)).status_code == 403
    assert (await client.get(url)).status_code == 401


async def test_missing_resume_file_is_a_clear_not_found(
    client: AsyncClient, tmp_path: Path
) -> None:
    ctx = await bootstrap_org(client, "sch-resume-gone")
    s = await published_scholarship(client, ctx["headers"])
    applied = await apply(client, s["id"], "gone@resume-gone.dev")
    stored = [p for p in tmp_path.rglob("*") if p.is_file()]
    assert stored, "the upload should be in the per-test storage folder"
    for path in stored:
        path.unlink()

    response = await client.get(
        f"{HR_BASE}/{s['id']}/applications/{applied['id']}/resume", headers=ctx["headers"]
    )
    assert response.status_code == 404
    assert "resume file is missing" in response.json()["error"]["message"]
    assert str(tmp_path) not in response.text


# --- in-app HR notifications ---


async def _notification_titles(client: AsyncClient, headers: dict) -> list[str]:
    response = await client.get("/api/v1/recruiter/notifications/all", headers=headers)
    assert response.status_code == 200, response.text
    return [n["message"] for n in response.json() if n["title"] == "New scholarship application"]


async def test_notifies_scholarship_managers_of_that_organization_once(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    a = await bootstrap_org(client, "sch-notify-a")
    b = await bootstrap_org(client, "sch-notify-b", name="Beta Corp")
    recruiter = await staff_headers(client, a, "RECRUITER")
    manager = await staff_headers(client, a, "HIRING_MANAGER")  # read-only: not notified
    s = await published_scholarship(client, a["headers"])

    applied = await apply(client, s["id"], "meera@notify.dev", full_name="Meera Iyer")
    expected = ['Meera Iyer applied for "Merit Scholarship".']
    assert await _notification_titles(client, a["headers"]) == expected
    assert await _notification_titles(client, recruiter) == expected
    assert await _notification_titles(client, manager) == []
    assert await _notification_titles(client, b["headers"]) == []

    # Once per application and recipient, even if notifying runs again.
    from app.services import in_app_notification_service

    async with rls_bypass(db_session):
        org_id = await db_session.scalar(
            select(Organization.id).where(Organization.slug == a["slug"])
        )
    await set_tenant_context(db_session, org_id)
    again = await in_app_notification_service.notify_scholarship_application(
        db_session,
        organization_id=org_id,
        application_id=applied["id"],
        scholarship_title="Merit Scholarship",
        candidate_name="Meera Iyer",
    )
    assert again == 0
    count = await db_session.scalar(
        select(func.count())
        .select_from(Notification)
        .where(
            Notification.organization_id == org_id,
            Notification.type == NotificationType.SCHOLARSHIP_APPLICATION_RECEIVED,
        )
    )
    assert count == 2


async def test_a_notification_failure_never_loses_the_application(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    ctx = await bootstrap_org(client, "sch-notify-fail")
    s = await published_scholarship(client, ctx["headers"])
    # A real database error on every notification insert (rolled back with
    # the test's transaction).
    await db_session.execute(
        text("ALTER TABLE notifications ADD CONSTRAINT ck_test_reject_all CHECK (false) NOT VALID")
    )

    applied = await apply(client, s["id"], "dev@notify-fail.dev")

    listed = (await client.get(f"{HR_BASE}/{s['id']}/applications", headers=ctx["headers"])).json()
    assert [row["id"] for row in listed] == [applied["id"]]
    assert await _notification_titles(client, ctx["headers"]) == []


@pytest.mark.parametrize(
    ("opens_in_days", "closes_in_days", "accepting"),
    [
        (None, None, True),  # both empty: continuously open
        (None, 10, True),  # open now, until the closing date
        (-3, None, True),  # opened, never closes
        (4, None, False),  # opens later, then never closes
        (None, -1, False),  # past its closing date
    ],
)
async def test_dates_are_optional(
    client: AsyncClient, opens_in_days: int | None, closes_in_days: int | None, accepting: bool
) -> None:
    ctx = await bootstrap_org(client, "sch-optional-dates")
    now = datetime.now(UTC)

    def at(days: int | None) -> str | None:
        return None if days is None else (now + timedelta(days=days)).isoformat()

    created = await create_scholarship(
        client, ctx["headers"], opens_at=at(opens_in_days), closes_at=at(closes_in_days)
    )
    assert created["publication_problems"] == []
    published = await set_status(client, ctx["headers"], created["id"], "PUBLISHED")
    assert published.status_code == 200, published.text
    assert published.json()["accepting_applications"] is accepting

    listed = await client.get(f"/api/v1/public/organizations/{ctx['slug']}/scholarships")
    assert listed.status_code == 200, listed.text
    expected = "OPEN" if accepting else ("OPENING_SOON" if (opens_in_days or 0) > 0 else "CLOSED")
    [item] = [i for i in listed.json() if i["id"] == created["id"]]
    assert item["availability"] == expected


async def test_clearing_both_dates_keeps_a_live_scholarship_open(client: AsyncClient) -> None:
    ctx = await bootstrap_org(client, "sch-clear-dates")
    created = await create_scholarship(
        client, ctx["headers"], opens_at=(datetime.now(UTC) - timedelta(days=1)).isoformat()
    )
    await set_status(client, ctx["headers"], created["id"], "PUBLISHED")
    cleared = await client.patch(
        f"{HR_BASE}/{created['id']}",
        json={"opens_at": None, "closes_at": None},
        headers=ctx["headers"],
    )
    assert cleared.status_code == 200, cleared.text
    body = cleared.json()
    assert body["opens_at"] is None and body["closes_at"] is None
    assert body["accepting_applications"] is True
