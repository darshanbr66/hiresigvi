"""Permanent deletion of a recruitment program (HR "Delete", docs/programs.md).

A program is deleted only when nothing worth keeping would go with it. The
database would otherwise cascade or refuse, so every such record is checked
first and the deletion is refused, naming each one, with archiving offered
instead (archiving keeps everything):

- it has been published — the configuration versions record exactly what
  candidates were shown and agreed to, and must be kept;
- an application was made to it (even one HR later deleted from the
  pipeline: the row stays, and so does its enrollment);
- a candidate has started applying (an apply-flow draft, possibly with
  uploaded files, would be cascaded away);
- a recruiter note is linked to its carrier job (it would be cascaded away).

What is removed: the program, its eligible-institution links and its
carrier `Job` (never listed anywhere, created with the program) with the
job's own derived rows (requirements, qualifications, AI match results).
Calendar events that named the job keep existing, unlinked (`SET NULL`).
The Activity log keeps the program's history and records the deletion.

The program row is locked first, so an application racing the deletion
either lands before it (and blocks it) or fails after it. The database's
`RESTRICT` foreign keys remain the backstop for anything not foreseen here.
"""

from sqlalchemy import Select, delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import ConflictError
from app.models.application import Application
from app.models.application_draft import ApplicationDraft
from app.models.job import Job
from app.models.note import Note
from app.models.program import ProgramStatus, RecruitmentProgram, RecruitmentProgramVersion
from app.models.user import User
from app.services import activity_service


def _plural(count: int, singular: str, plural: str | None = None) -> str:
    return f"{count} {singular if count == 1 else (plural or singular + 's')}"


def _archive_advice(status: ProgramStatus) -> str:
    if status == ProgramStatus.ARCHIVED:
        return "It is already archived, which keeps these records."
    if status in (ProgramStatus.PUBLISHED, ProgramStatus.PAUSED):
        return "Close it and then archive it instead: archiving keeps these records."
    return "Archive it instead: archiving keeps these records."


async def _count(db: AsyncSession, query: Select[tuple[int]]) -> int:
    return int(await db.scalar(query) or 0)


async def deletion_blockers(db: AsyncSession, program: RecruitmentProgram) -> list[str]:
    """Read-only: why this program can't be permanently deleted (empty = it can)."""
    organization_id = program.organization_id
    reasons: list[str] = []

    versions = await _count(
        db,
        select(func.count())
        .select_from(RecruitmentProgramVersion)
        .where(
            RecruitmentProgramVersion.organization_id == organization_id,
            RecruitmentProgramVersion.program_id == program.id,
        ),
    )
    if program.published_at is not None or versions:
        reasons.append(
            "it has been published, and the terms candidates were shown are kept "
            "as its version history"
        )

    applications = await _count(
        db,
        select(func.count())
        .select_from(Application)
        .where(
            Application.organization_id == organization_id, Application.job_id == program.job_id
        ),
    )
    if applications:
        verb = "was" if applications == 1 else "were"
        reasons.append(f"{_plural(applications, 'candidate application')} {verb} made to it")

    drafts = await _count(
        db,
        select(func.count())
        .select_from(ApplicationDraft)
        .where(
            ApplicationDraft.organization_id == organization_id,
            ApplicationDraft.job_id == program.job_id,
        ),
    )
    if drafts:
        verb = "has" if drafts == 1 else "have"
        reasons.append(f"{_plural(drafts, 'candidate')} {verb} started applying to it")

    notes = await _count(
        db,
        select(func.count())
        .select_from(Note)
        .where(Note.organization_id == organization_id, Note.job_id == program.job_id),
    )
    if notes:
        reasons.append(
            f"{_plural(notes, 'recruiter note')} {'is' if notes == 1 else 'are'} linked to it"
        )

    return reasons


def _blocked(status: ProgramStatus, reasons: list[str]) -> ConflictError:
    return ConflictError(
        f"This program can't be deleted: {'; '.join(reasons)}. {_archive_advice(status)}",
        code="program_delete_blocked",
        data={"reasons": reasons},
    )


async def delete_program(db: AsyncSession, program: RecruitmentProgram, *, actor: User) -> None:
    """Permanently deletes `program` (already scoped to the caller's
    organization) or raises `ConflictError` explaining why it must be kept.
    The caller's request transaction commits."""
    organization_id = program.organization_id
    await db.execute(
        select(RecruitmentProgram.id)
        .where(
            RecruitmentProgram.id == program.id,
            RecruitmentProgram.organization_id == organization_id,
        )
        .with_for_update()
    )
    reasons = await deletion_blockers(db, program)
    if reasons:
        raise _blocked(program.status, reasons)

    program_id, job_id, title, status = program.id, program.job_id, program.title, program.status
    try:
        async with db.begin_nested():
            await db.execute(
                delete(RecruitmentProgram).where(
                    RecruitmentProgram.id == program_id,
                    RecruitmentProgram.organization_id == organization_id,
                )
            )
            await db.execute(
                delete(Job).where(Job.id == job_id, Job.organization_id == organization_id)
            )
    except IntegrityError as exc:
        # A record type not foreseen above still references the program or
        # its job: nothing was deleted (the savepoint rolled back).
        raise _blocked(status, ["other records still refer to it"]) from exc
    db.expunge(program)

    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="PROGRAM_DELETED",
        entity_type="program",
        entity_id=program_id,
        entity_label=title,
        description=f'Program "{title}" was permanently deleted.',
    )
