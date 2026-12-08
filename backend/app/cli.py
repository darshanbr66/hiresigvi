"""Operational CLI for one-time bootstrap tasks that cannot go through the
HTTP API, because there is no authenticated principal yet capable of
calling it.

`/api/v1/admin/organizations` requires a SUPER_ADMIN token, and a
SUPER_ADMIN account (organization_id IS NULL) cannot be created through any
tenant-scoped or self-service flow — every other account-creation path in
this system exists specifically to prevent an unauthenticated caller from
creating a platform-level account, which is exactly what the very first
SUPER_ADMIN would otherwise require. This script is the one deliberate,
out-of-band exception: it runs with direct DB access (RLS bypass) as a
local operator action, not as an HTTP endpoint.

Usage:
    python -m app.cli create-superadmin \\
        --email admin@example.com --password "..." --full-name "Jane Doe"

    # A realistic, clearly-labelled demo job (app/demo_data.py) for
    # exercising AI resume screening — DRAFT unless --open is given.
    python -m app.cli seed-demo-job --org-slug zodiac-patent \\
        --created-by-email hr.admin@example.com [--open]

    # Remove expired, unsubmitted apply-flow drafts and their academic
    # documents (schedule it, e.g. daily).
    python -m app.cli purge-expired-drafts

    # Create the lifecycle record of every candidate that predates lifecycle
    # tracking (idempotent; all organizations, or one with --org-slug).
    python -m app.cli backfill-lifecycle [--org-slug acme]

    # Retention: lifecycle records of deleted candidates whose last event is
    # older than LIFECYCLE_RETENTION_MONTHS. Reports only, unless --execute.
    python -m app.cli purge-lifecycle-retention [--execute]
"""

import argparse
import asyncio
import sys
import uuid
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from datetime import datetime

from app.core.asyncio_compat import configure_event_loop_policy

configure_event_loop_policy()

from sqlalchemy import select  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession  # noqa: E402

from app import demo_data  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.db.rls import rls_bypass, set_tenant_context  # noqa: E402
from app.db.session import AsyncSessionLocal  # noqa: E402
from app.models.job import Job, JobStatus  # noqa: E402
from app.models.organization import Organization  # noqa: E402
from app.models.rbac import Role, UserRole  # noqa: E402
from app.models.user import User  # noqa: E402
from app.schemas.job import JobCreateRequest, JobUpdateRequest  # noqa: E402
from app.services import job_service  # noqa: E402

_MIN_PASSWORD_LENGTH = 10


async def create_superadmin(*, email: str, password: str, full_name: str) -> None:
    async with AsyncSessionLocal() as db:
        async with rls_bypass(db):
            existing = await db.scalar(
                select(User).where(User.organization_id.is_(None), User.email == email)
            )
            if existing is not None:
                print(f"A platform account with email {email!r} already exists.", file=sys.stderr)
                raise SystemExit(1)

            role = await db.scalar(
                select(Role).where(Role.organization_id.is_(None), Role.name == "SUPER_ADMIN")
            )
            if role is None:
                print(
                    "System role SUPER_ADMIN is not seeded — run "
                    "`alembic upgrade head` first.",
                    file=sys.stderr,
                )
                raise SystemExit(1)

            user = User(
                organization_id=None,
                email=email,
                hashed_password=hash_password(password),
                full_name=full_name,
            )
            db.add(user)
            await db.flush()
            db.add(UserRole(user_id=user.id, role_id=role.id))
            await db.flush()

        await db.commit()

    print(f"Created SUPER_ADMIN account: {email}")


async def seed_demo_job(*, org_slug: str, created_by_email: str, publish: bool) -> None:
    """Idempotent: an existing demo job (same title, not deleted) in the
    organization is left as it is. Created through job_service, so it is
    audited like any recruiter-created job, attributed to a real staff user
    of that organization."""
    async with AsyncSessionLocal() as db:
        async with rls_bypass(db):
            organization = await db.scalar(select(Organization).where(Organization.slug == org_slug))
            actor = (
                await db.scalar(
                    select(User).where(
                        User.organization_id == organization.id, User.email == created_by_email
                    )
                )
                if organization is not None
                else None
            )
        if organization is None or actor is None:
            print(
                f"Organization {org_slug!r} or its user {created_by_email!r} was not found.",
                file=sys.stderr,
            )
            raise SystemExit(1)

        await set_tenant_context(db, organization.id)
        existing = await db.scalar(
            select(Job).where(Job.title == demo_data.DEMO_JOB_TITLE, Job.deleted_at.is_(None))
        )
        if existing is not None:
            print(f"Demo job already exists ({existing.id}, {existing.status.value}); unchanged.")
            return

        job = await job_service.create_job(
            db,
            actor=actor,
            payload=JobCreateRequest(
                title=demo_data.DEMO_JOB_TITLE,
                department=demo_data.DEMO_JOB_DEPARTMENT,
                location=demo_data.DEMO_JOB_LOCATION,
                employment_type=demo_data.DEMO_JOB_EMPLOYMENT_TYPE,
                description=demo_data.DEMO_JOB_DESCRIPTION,
            ),
        )
        if publish:
            job = await job_service.update_job(
                db, job, JobUpdateRequest(status=JobStatus.OPEN), actor=actor
            )
        await db.commit()
    print(f"Created demo job {job.id} ({job.status.value}) in {org_slug}.")


async def purge_expired_drafts() -> None:
    """Every organization's expired drafts, so it runs under the RLS
    bypass (an operator action, like the commands above)."""
    from app.services import application_draft_service

    async with AsyncSessionLocal() as db:
        async with rls_bypass(db):
            removed = await application_draft_service.purge_expired_drafts(db)
    print(f"Removed {removed} expired application draft(s).")


SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


async def _organizations(db: AsyncSession, org_slug: str | None) -> list[tuple[uuid.UUID, str]]:
    """(id, slug) pairs — plain values, so a rollback of one organization's
    work (which expires every loaded ORM object) cannot break the loop."""
    query = select(Organization.id, Organization.slug).order_by(Organization.slug)
    if org_slug is not None:
        query = query.where(Organization.slug == org_slug.strip().lower())
    async with rls_bypass(db):
        organizations = [(row.id, row.slug) for row in await db.execute(query)]
    await db.commit()
    if org_slug is not None and not organizations:
        print(f"Organization {org_slug!r} was not found.", file=sys.stderr)
        raise SystemExit(1)
    return organizations


async def _per_organization(
    db: AsyncSession,
    organizations: list[tuple[uuid.UUID, str]],
    work: Callable[[uuid.UUID], Awaitable[int]],
) -> tuple[dict[str, int], list[str]]:
    """Runs `work` for each organization in its own transaction, confined to
    that tenant (RLS). One organization failing rolls back only its own
    work; the rest still run, and the command then exits non-zero."""
    results: dict[str, int] = {}
    failed: list[str] = []
    for organization_id, slug in organizations:
        try:
            await set_tenant_context(db, organization_id)
            results[slug] = await work(organization_id)
            await db.commit()
        except Exception as exc:  # noqa: BLE001 - reported, then the run fails
            await db.rollback()
            failed.append(slug)
            print(f"{slug}: failed ({type(exc).__name__}); nothing changed there.", file=sys.stderr)
    return results, failed


async def backfill_lifecycle(
    org_slug: str | None, *, session_factory: SessionFactory = AsyncSessionLocal
) -> dict[str, int]:
    """Creates the lifecycle record of every candidate that has none yet, or
    re-links a returning profile to its existing record. Idempotent: a
    second run creates nothing. Never deletes anything. Returns the count
    per organization slug."""
    from app.services import candidate_lifecycle_service

    async with session_factory() as db:
        organizations = await _organizations(db, org_slug)

        async def work(organization_id: uuid.UUID) -> int:
            return await candidate_lifecycle_service.backfill_organization(db, organization_id)

        results, failed = await _per_organization(db, organizations, work)
    for slug, created in results.items():
        print(f"{slug}: created or linked {created} lifecycle record(s).")
    if failed:
        raise SystemExit(1)
    return results


async def purge_lifecycle_retention(
    execute: bool,
    *,
    session_factory: SessionFactory = AsyncSessionLocal,
    now: datetime | None = None,
) -> dict[str, int]:
    """Lifecycle records of deleted candidates whose last event is older
    than LIFECYCLE_RETENTION_MONTHS. Reports only unless `execute`. Never
    touches a record whose candidate still exists. Returns the count per
    organization slug."""
    from app.services import candidate_lifecycle_service

    async with session_factory() as db:
        organizations = await _organizations(db, None)

        async def work(organization_id: uuid.UUID) -> int:
            return await candidate_lifecycle_service.purge_expired(
                db, organization_id, execute=execute, now=now
            )

        results, failed = await _per_organization(db, organizations, work)
    total = sum(results.values())
    for slug, count in results.items():
        if count:
            verb = "removed" if execute else "would remove"
            print(f"{slug}: {verb} {count} expired lifecycle record(s).")
    if execute:
        print(f"Removed {total} expired lifecycle record(s).")
    else:
        print(f"Dry run: {total} record(s) past retention. Re-run with --execute to remove them.")
    if failed:
        raise SystemExit(1)
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="AI Recruitment Platform operational CLI")
    subparsers = parser.add_subparsers(dest="command", required=True)

    create_parser = subparsers.add_parser(
        "create-superadmin", help="Create the first platform administrator account"
    )
    create_parser.add_argument("--email", required=True)
    create_parser.add_argument("--password", required=True)
    create_parser.add_argument("--full-name", required=True)

    demo_parser = subparsers.add_parser(
        "seed-demo-job", help="Create the realistic demo job used to test AI screening"
    )
    demo_parser.add_argument("--org-slug", required=True)
    demo_parser.add_argument("--created-by-email", required=True)
    demo_parser.add_argument("--open", action="store_true", help="Publish it (status OPEN)")

    subparsers.add_parser(
        "purge-expired-drafts",
        help="Delete expired, unsubmitted application drafts and their academic documents",
    )

    backfill_parser = subparsers.add_parser(
        "backfill-lifecycle",
        help="Create missing candidate lifecycle records (idempotent)",
    )
    backfill_parser.add_argument("--org-slug", help="Only this organization")

    retention_parser = subparsers.add_parser(
        "purge-lifecycle-retention",
        help="Report (or with --execute remove) lifecycle records past retention",
    )
    retention_parser.add_argument("--execute", action="store_true")

    args = parser.parse_args()

    if args.command == "backfill-lifecycle":
        asyncio.run(backfill_lifecycle(args.org_slug))

    if args.command == "purge-lifecycle-retention":
        asyncio.run(purge_lifecycle_retention(args.execute))

    if args.command == "purge-expired-drafts":
        asyncio.run(purge_expired_drafts())

    if args.command == "seed-demo-job":
        asyncio.run(
            seed_demo_job(
                org_slug=args.org_slug, created_by_email=args.created_by_email, publish=args.open
            )
        )

    if args.command == "create-superadmin":
        if len(args.password) < _MIN_PASSWORD_LENGTH:
            parser.error(f"--password must be at least {_MIN_PASSWORD_LENGTH} characters")
        asyncio.run(
            create_superadmin(email=args.email, password=args.password, full_name=args.full_name)
        )


if __name__ == "__main__":
    main()
