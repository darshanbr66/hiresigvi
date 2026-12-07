"""One-off, organization-scoped purge of what the earlier soft-delete left
behind: candidates archived with `deleted_at` (whose applications stayed in
the pipeline) and archived applications of active candidates. HR deletion is
permanent now (app/services/candidate_deletion_service.py); this brings old
rows in line using exactly the same deletion code.

Never run `execute` without a fresh PostgreSQL backup and a MongoDB/GridFS
backup. Run from backend/, against whatever DATABASE_URL / MONGODB_URI the
environment holds — the target host and database are printed first.

    python scripts/purge_legacy_soft_deleted.py dry-run --org-slug acme
        Read-only (default). Lists every soft-deleted candidate and archived
        application by id, the related rows that would go, each stored file
        involved (and whether another row still shares it, in which case it
        is kept), and any recruitment-program records that block a deletion
        (those items are skipped). Changes nothing.

    python scripts/purge_legacy_soft_deleted.py execute --org-slug acme --confirm-org acme
        Purges every item that isn't blocked: a soft-deleted candidate with
        all their applications; an archived application on its own (its
        active candidate is kept). One transaction per item; files are removed
        after its commit, only when unreferenced. Each deletion is audited
        (actor: system) and the candidate's details are redacted from the
        audit log as for an HR deletion.

    python scripts/purge_legacy_soft_deleted.py retry-files --org-slug acme \
        --file mongodb_gridfs:665f... [--file local:<org>/<uuid>.pdf ...] [--execute]
        Retries files logged as `candidate_file_cleanup_failed`. Each is
        removed only if no row references it and it still exists; without
        --execute it only reports what it would do.

Output names ids only — never a candidate's name, email, mobile or filename.
"""

import argparse
import asyncio
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.asyncio_compat import configure_event_loop_policy  # noqa: E402

configure_event_loop_policy()

from sqlalchemy import text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.core.exceptions import AppError  # noqa: E402
from app.db.rls import set_rls_bypass, set_tenant_context  # noqa: E402
from app.db.session import AsyncSessionLocal  # noqa: E402
from app.services import candidate_deletion_service as deletion  # noqa: E402

REASON = "Legacy cleanup: record archived by the earlier soft-delete was purged."


class Aborted(Exception):
    pass


def _target_banner() -> None:
    settings = get_settings()
    url = make_url(settings.database_url)
    print(f"Target database : {url.host}:{url.port}/{url.database}")
    print(f"ENVIRONMENT     : {settings.environment}")
    print(f"Resume storage  : {settings.resume_storage_provider}\n")


async def _find_org(db: AsyncSession, slug: str) -> uuid.UUID:
    await set_rls_bypass(db, enabled=True)
    org_id = (
        await db.execute(text("SELECT id FROM organizations WHERE slug = :s"), {"s": slug})
    ).scalar()
    await set_rls_bypass(db, enabled=False)
    if org_id is None:
        raise Aborted(f"No organization with slug {slug!r}.")
    return org_id


def print_plan(items: list[deletion.LegacyCleanupItem]) -> None:
    """The dry-run report (also printed before `execute` acts)."""
    candidates = [i for i in items if i.kind == "soft_deleted_candidate"]
    archived = [i for i in items if i.kind == "archived_application"]
    blocked = [i for i in items if i.blockers]
    files = [f for i in items for f in i.files]
    print(f"Soft-deleted candidates           : {len(candidates)}")
    print(f"  with applications still present : {sum(len(i.application_ids) for i in candidates)}")
    print(f"Archived applications (active candidate kept): {len(archived)}")
    print(f"Blocked by program records (skipped): {len(blocked)}")
    print(
        f"Stored files referenced: {len(files)} "
        f"({sum(f.shared for f in files)} shared with rows that stay -> kept)\n"
    )
    for item in items:
        status = "BLOCKED" if item.blockers else "purge"
        print(f"[{status:7}] {item.kind} candidate={item.candidate_id}")
        for application_id in item.application_ids:
            flag = " (archived)" if application_id in item.archived_application_ids else ""
            print(f"            application={application_id}{flag}")
        counts = ", ".join(f"{k}={v}" for k, v in item.related_counts.items())
        print(f"            rows: {counts}")
        for f in item.files:
            action = "keep (shared)" if f.shared else "remove"
            print(f"            file {f.kind}: {f.storage_provider}:{f.storage_path} -> {action}")
        for b in item.blockers:
            types = ", ".join(b.record_types)
            print(
                f"            blocked by program={b.program_id} application={b.application_id}: "
                f"{types}"
            )
    print()


async def run(args: argparse.Namespace) -> int:
    _target_banner()
    async with AsyncSessionLocal() as db:
        org_id = await _find_org(db, args.org_slug)
        await db.commit()
        await set_tenant_context(db, org_id)
        print(f"Organization    : {args.org_slug} id={org_id}\n")

        if args.mode == "retry-files":
            for spec in args.file:
                provider, _, path = spec.partition(":")
                if not path:
                    raise Aborted(f"--file {spec!r}: expected provider:storage_path.")
                outcome = await deletion.retry_file_removal(
                    db,
                    organization_id=org_id,
                    storage_provider=provider,
                    storage_path=path,
                    execute=args.execute,
                )
                print(f"  {provider}:{path} -> {outcome}")
            return 0

        items = await deletion.plan_legacy_cleanup(db, org_id)
        print_plan(items)
        if args.mode == "dry-run":
            await db.rollback()
            print("DRY RUN — nothing was changed.")
            return 0

        purged = skipped = 0
        for item in items:
            if item.blockers:
                skipped += 1
                continue
            await set_tenant_context(db, org_id)
            try:
                if item.kind == "soft_deleted_candidate":
                    await deletion.delete_candidate(
                        db,
                        organization_id=org_id,
                        candidate_id=item.candidate_id,
                        actor=None,
                        reason=REASON,
                    )
                else:
                    await deletion.purge_archived_application(
                        db,
                        organization_id=org_id,
                        application_id=item.application_ids[0],
                        actor=None,
                        reason=REASON,
                    )
                purged += 1
            except AppError as exc:  # changed since the plan; that item is untouched
                await db.rollback()
                skipped += 1
                print(f"  skipped candidate={item.candidate_id}: {exc.code}")
        print(f"Purged {purged} item(s); skipped {skipped}.")
        return 0


async def _with_storage(args: argparse.Namespace) -> int:
    """GridFS needs the process-wide Mongo client the app opens at startup."""
    from app.db.mongo import connect_mongo, disconnect_mongo

    if get_settings().mongodb_uri:
        await connect_mongo()
    try:
        return await run(args)
    finally:
        await disconnect_mongo()


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawTextHelpFormatter
    )
    parser.add_argument("mode", choices=["dry-run", "execute", "retry-files"])
    parser.add_argument("--org-slug", required=True)
    parser.add_argument("--confirm-org", help="execute only: must equal --org-slug.")
    parser.add_argument(
        "--file", action="append", default=[], metavar="PROVIDER:PATH", help="retry-files only."
    )
    parser.add_argument(
        "--execute", action="store_true", help="retry-files only: actually remove the files."
    )
    args = parser.parse_args()
    if args.mode == "execute" and args.confirm_org != args.org_slug:
        parser.error("execute needs --confirm-org equal to --org-slug.")
    if args.mode == "retry-files" and not args.file:
        parser.error("retry-files needs at least one --file.")
    try:
        return asyncio.run(_with_storage(args))
    except Aborted as exc:
        print(f"ABORTED: {exc}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
