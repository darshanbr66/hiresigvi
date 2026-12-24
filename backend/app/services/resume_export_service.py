"""Bulk resume download: resolving which applications' resumes HR selected,
and previewing what downloading them would produce.

The selection is resolved in Postgres only, from the same WHERE clause as
the Applications list (`application_service.filter_conditions`): this
organization's applications, never deleted ones, never ones whose candidate
was archived. The organization is an explicit condition on both the
applications and their resumes — row-level security is the backstop, not
the only guard (CLAUDE.md § 2, docs/security.md).

The preview counts from the resumes' stored metadata (`Resume.size_bytes`);
it never opens a file. A resume whose metadata exists but whose file has
gone from storage is only discovered when it is downloaded.
"""

import csv
import io
import re
import unicodedata
import uuid
import zipfile
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from functools import cache
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote
from zoneinfo import ZoneInfo, available_timezones

from sqlalchemy import ColumnElement, Select, and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.exceptions import NotFoundError, TooManyRequestsError, UnprocessableError
from app.core.logging import get_logger
from app.integrations.storage import StorageError, get_resume_storage_for_provider
from app.models.application import Application
from app.models.candidate import Candidate
from app.models.job import Job
from app.models.resume import Resume
from app.models.user import User
from app.schemas.resume_export import (
    ApplicationFiltersSelection,
    ApplicationIdsSelection,
    ResumeExportFilters,
)
from app.services import activity_service, application_service

logger = get_logger(__name__)

Delivery = Literal["single", "zip", "none"]


@dataclass(frozen=True)
class ExportLimits:
    max_files: int
    max_bytes: int


@dataclass(frozen=True)
class ExportPreview:
    matching_applications: int
    resumes_available: int
    total_size_bytes: int
    limits: ExportLimits

    @property
    def resumes_missing(self) -> int:
        return self.matching_applications - self.resumes_available

    @property
    def exceeds_file_limit(self) -> bool:
        return self.resumes_available > self.limits.max_files

    @property
    def exceeds_size_limit(self) -> bool:
        return self.total_size_bytes > self.limits.max_bytes

    @property
    def exceeds_limits(self) -> bool:
        return self.exceeds_file_limit or self.exceeds_size_limit

    @property
    def delivery(self) -> Delivery:
        if self.resumes_available == 0:
            return "none"
        return "single" if self.resumes_available == 1 else "zip"


def export_limits() -> ExportLimits:
    settings = get_settings()
    return ExportLimits(
        max_files=settings.resume_export_max_files,
        max_bytes=settings.resume_export_max_bytes,
    )


@cache
def _known_timezones() -> frozenset[str]:
    return frozenset(available_timezones())


def resolve_timezone(name: str) -> ZoneInfo:
    """The IANA zone `name` ("Asia/Kolkata"), or a 422. Only exact keys of
    the timezone database are accepted: `ZoneInfo` alone would also try a
    region folder ("Asia"), a differently-cased or space-padded key, which
    some filesystems resolve."""
    if name not in _known_timezones():
        raise UnprocessableError(
            "Unknown timezone. Use an IANA timezone name such as 'Asia/Kolkata'.",
            code="invalid_timezone",
        )
    return ZoneInfo(name)


def _day_start(day: date, zone: ZoneInfo) -> datetime:
    return datetime.combine(day, time.min, tzinfo=zone)


def _selection_conditions(
    organization_id: uuid.UUID,
    selection: ApplicationIdsSelection | ApplicationFiltersSelection,
) -> list[ColumnElement[bool]]:
    if isinstance(selection, ApplicationIdsSelection):
        # Organization and not-deleted come from the list's own conditions;
        # duplicates collapse in the IN list.
        return [
            *application_service.filter_conditions(
                organization_id, application_service.ApplicationFilters()
            ),
            Application.id.in_(set(selection.application_ids)),
        ]

    filters: ResumeExportFilters = selection.filters
    zone = resolve_timezone(selection.timezone)
    # The list's filters, except the date range: the list counts whole UTC
    # days, the export counts days in the browser's timezone. The list's
    # behaviour is unchanged.
    conditions = application_service.filter_conditions(
        organization_id,
        application_service.ApplicationFilters(
            job_id=filters.job_id,
            candidate_id=filters.candidate_id,
            status=filters.status,
            campus_drive_id=filters.campus_drive_id,
            institution_id=filters.institution_id,
            program_id=filters.program_id,
            source=filters.source,
            search=filters.q,
            candidate_type=filters.candidate_type,
            current_title=filters.current_title,
            current_company=filters.current_company,
            location=filters.location,
            preferred_location=filters.preferred_location,
            qualification=filters.qualification,
            min_experience=filters.min_experience,
            max_experience=filters.max_experience,
            max_notice_period_days=filters.max_notice_period_days,
            immediate_joiner=filters.immediate_joiner,
        ),
    )
    if (
        filters.applied_from is not None
        and filters.applied_to is not None
        and filters.applied_from > filters.applied_to
    ):
        raise UnprocessableError("The 'applied from' date cannot be after the 'applied to' date.")
    # Whole calendar days in `zone`, both ends inclusive.
    if filters.applied_from is not None:
        conditions.append(Application.applied_at >= _day_start(filters.applied_from, zone))
    if filters.applied_to is not None:
        conditions.append(
            Application.applied_at < _day_start(filters.applied_to + timedelta(days=1), zone)
        )
    if selection.exclude_application_ids:
        conditions.append(Application.id.not_in(set(selection.exclude_application_ids)))
    return conditions


async def preview(
    db: AsyncSession,
    organization_id: uuid.UUID,
    selection: ApplicationIdsSelection | ApplicationFiltersSelection,
) -> ExportPreview:
    """Counts for the selection, in one aggregate query: the matching
    applications, how many have a resume (at most one each) and the
    resumes' total stored size."""
    conditions = _selection_conditions(organization_id, selection)
    query = (
        select(
            func.count(Application.id),
            func.count(Resume.id),
            func.coalesce(func.sum(Resume.size_bytes), 0),
        )
        .select_from(Application)
        .join(Application.candidate)
        .join(Application.job)
        .outerjoin(
            Resume,
            and_(
                Resume.application_id == Application.id,
                Resume.organization_id == organization_id,
            ),
        )
        .where(*conditions)
    )
    matching, available, total_bytes = (await db.execute(query)).one()
    return ExportPreview(
        matching_applications=int(matching),
        resumes_available=int(available),
        total_size_bytes=int(total_bytes),
        limits=export_limits(),
    )


# --- download -------------------------------------------------------------------------

#: Applications without a resume listed by name in the ZIP's report; any
#: more are summarized in one line, so the report stays small.
MAX_REPORTED_MISSING = 500

#: The report's name inside the ZIP. Resume names always end in part of an
#: application ID, so they can never take this name.
REPORT_FILENAME = "_download_report.csv"

#: Bulk downloads running at once in this process, at most one per user.
#: Each holds at most one resume in memory, but a download keeps a worker
#: busy for as long as the browser takes; the cap keeps a small server
#: responsive.
MAX_CONCURRENT_EXPORTS = 2
_active_exports: set[uuid.UUID] = set()

_EXTENSION_BY_CONTENT_TYPE = {
    "application/pdf": ".pdf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
}
_UNSAFE_NAME_CHARS = re.compile(r'[\x00-\x1f\x7f<>:"/\\|?*]')
_SAFE_EXTENSION = re.compile(r"\.[a-z0-9]{1,8}")
_NAME_PART_MAX = 60


@dataclass(frozen=True)
class ExportFile:
    """One resume to export: its metadata row plus the names it is filed
    under. `storage_path` is resolved server-side only, never returned."""

    application_id: uuid.UUID
    candidate_name: str
    job_title: str
    original_filename: str
    content_type: str
    size_bytes: int
    storage_provider: str
    storage_path: str


@dataclass(frozen=True)
class MissingResume:
    application_id: uuid.UUID
    candidate_name: str
    job_title: str


@dataclass(frozen=True)
class PreparedExport:
    files: list[ExportFile]
    missing: list[MissingResume]
    missing_total: int
    zone: ZoneInfo
    generated_at: datetime

    @property
    def delivery(self) -> Delivery:
        return "single" if len(self.files) == 1 else "zip"

    @property
    def total_size_bytes(self) -> int:
        return sum(file.size_bytes for file in self.files)


@dataclass(frozen=True)
class SingleDownload:
    filename: str
    content_type: str
    content: bytes


class _FileProblem(Exception):
    """A resume that can't go into the export; the message is the reason
    shown in the report."""


def _too_large(available: int, total_bytes: int, limits: ExportLimits) -> UnprocessableError:
    return UnprocessableError(
        f"This selection has {available} resumes ({total_bytes} bytes). One download may "
        f"contain at most {limits.max_files} resumes and {limits.max_bytes} bytes. "
        "Narrow the filters or select fewer applications.",
        code="export_too_large",
    )


def _zone_of(selection: ApplicationIdsSelection | ApplicationFiltersSelection) -> ZoneInfo:
    if isinstance(selection, ApplicationFiltersSelection):
        return resolve_timezone(selection.timezone)
    return ZoneInfo("UTC")


async def prepare_export(
    db: AsyncSession,
    organization_id: uuid.UUID,
    selection: ApplicationIdsSelection | ApplicationFiltersSelection,
) -> PreparedExport:
    """Resolves the selection again — never trusting an earlier preview —
    and loads every resume's metadata before any byte is streamed. 404
    `no_resumes` when nothing has a resume; 422 `export_too_large` when the
    selection is over the limits as it stands now."""
    conditions = _selection_conditions(organization_id, selection)
    limits = export_limits()
    counts = await preview(db, organization_id, selection)
    if counts.resumes_available == 0:
        raise NotFoundError(
            "None of the selected applications has a resume to download.", code="no_resumes"
        )
    if counts.exceeds_limits:
        raise _too_large(counts.resumes_available, counts.total_size_bytes, limits)

    def base_query(*columns: Any) -> Select[Any]:
        return (
            select(Application.id, Candidate.full_name, Job.title, *columns)
            .select_from(Application)
            .join(Application.candidate)
            .join(Application.job)
            .where(*conditions)
        )

    # Never more rows than the limit allows, whatever changed since the count.
    file_rows = await db.execute(
        base_query(
            Resume.original_filename,
            Resume.content_type,
            Resume.size_bytes,
            Resume.storage_provider,
            Resume.storage_path,
        )
        .join(
            Resume,
            and_(
                Resume.application_id == Application.id,
                Resume.organization_id == organization_id,
            ),
        )
        .order_by(Application.applied_at.desc(), Application.id.asc())
        .limit(limits.max_files + 1)
    )
    files = [
        ExportFile(
            application_id=row[0],
            candidate_name=row[1],
            job_title=row[2],
            original_filename=row[3],
            content_type=row[4],
            size_bytes=row[5],
            storage_provider=row[6],
            storage_path=row[7],
        )
        for row in file_rows
    ]
    total_bytes = sum(file.size_bytes for file in files)
    if len(files) > limits.max_files or total_bytes > limits.max_bytes:
        raise _too_large(len(files), total_bytes, limits)
    if not files:
        raise NotFoundError(
            "None of the selected applications has a resume to download.", code="no_resumes"
        )

    missing_rows = await db.execute(
        base_query()
        .outerjoin(
            Resume,
            and_(
                Resume.application_id == Application.id,
                Resume.organization_id == organization_id,
            ),
        )
        .where(Resume.id.is_(None))
        .order_by(Application.applied_at.desc(), Application.id.asc())
        .limit(MAX_REPORTED_MISSING)
    )
    missing = [
        MissingResume(application_id=row[0], candidate_name=row[1], job_title=row[2])
        for row in missing_rows
    ]
    zone = _zone_of(selection)
    return PreparedExport(
        files=files,
        missing=missing,
        missing_total=max(counts.resumes_missing, len(missing)),
        zone=zone,
        generated_at=datetime.now(zone),
    )


def _name_part(text: str | None) -> str:
    cleaned = unicodedata.normalize("NFC", text or "")
    cleaned = _UNSAFE_NAME_CHARS.sub(" ", cleaned)
    cleaned = re.sub(r"\s+", "_", cleaned.strip())
    # ".." and leading/trailing dots or underscores never survive.
    cleaned = re.sub(r"\.{2,}", ".", cleaned).strip("._")
    return cleaned[:_NAME_PART_MAX].rstrip("._")


def _extension(file: ExportFile) -> str:
    suffix = Path(file.original_filename or "").suffix.lower()
    allowed = get_settings().allowed_resume_extensions
    if _SAFE_EXTENSION.fullmatch(suffix) and suffix in allowed:
        return suffix
    return _EXTENSION_BY_CONTENT_TYPE.get(file.content_type, "")


def export_filename(file: ExportFile) -> str:
    """`Candidate_Name_Job_Title_1a2b3c4d.pdf`: no path separators,
    control or reserved characters, no "..", bounded length; the
    application ID prefix keeps one candidate's resumes for two jobs, or
    two namesakes, apart."""
    parts = [
        _name_part(file.candidate_name),
        _name_part(file.job_title),
        str(file.application_id)[:8],
    ]
    return "_".join(part for part in parts if part) + _extension(file)


class _UniqueNames:
    """Hands out names that differ from every earlier one, ignoring case
    (as Windows and macOS file systems do)."""

    def __init__(self, *reserved: str) -> None:
        self._taken = {name.lower() for name in reserved}

    def claim(self, name: str) -> str:
        stem, suffix = Path(name).stem, Path(name).suffix
        candidate, counter = name, 2
        while candidate.lower() in self._taken:
            candidate = f"{stem}_{counter}{suffix}"
            counter += 1
        self._taken.add(candidate.lower())
        return candidate


def content_disposition(filename: str) -> str:
    """`attachment` with an ASCII `filename` for old clients and the exact
    UTF-8 name in `filename*` (RFC 6266) — a non-ASCII header value can't
    be sent at all."""

    def ascii_only(text: str) -> str:
        text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
        return re.sub(r'["\\;\x00-\x1f\x7f]', "", text)

    name = Path(filename)
    # A name with no ASCII letters at all ("ராஜா_…") falls back to "download".
    stem = ascii_only(name.stem).strip(" ._")
    if not re.search(r"[A-Za-z]", stem):
        stem = "download"
    fallback = stem + ascii_only(name.suffix)
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(filename, safe='')}"


async def _read_verified(file: ExportFile) -> bytes:
    """The resume's bytes, read in chunks and never past its recorded size
    (at most one upload — `MAX_RESUME_SIZE_MB` — is held in memory). A
    file that is missing, unreadable or whose size differs from the upload
    raises `_FileProblem` instead."""
    try:
        storage = get_resume_storage_for_provider(file.storage_provider)
        chunks = await storage.open_stream(file.storage_path)
    except StorageError as exc:
        raise _FileProblem("The file is missing from storage.") from exc
    content = bytearray()
    try:
        async for chunk in chunks:
            content += chunk
            if len(content) > file.size_bytes:
                raise _FileProblem("The stored file is damaged (larger than the upload).")
    except _FileProblem:
        raise
    except Exception as exc:  # any storage backend's read failure mid-file
        logger.warning(
            "resume export: reading a stored resume failed",
            extra={"application_id": str(file.application_id)},
            exc_info=True,
        )
        raise _FileProblem("The file could not be read from storage.") from exc
    finally:
        close = getattr(chunks, "aclose", None)
        if close is not None:
            await close()
    if len(content) != file.size_bytes:
        raise _FileProblem("The stored file is damaged (smaller than the upload).")
    return bytes(content)


def claim_export_slot(user_id: uuid.UUID) -> None:
    """One bulk download per user, `MAX_CONCURRENT_EXPORTS` per process."""
    if user_id in _active_exports:
        raise TooManyRequestsError(
            "You already have a resume download in progress. Wait for it to finish.",
            code="export_in_progress",
        )
    if len(_active_exports) >= MAX_CONCURRENT_EXPORTS:
        raise TooManyRequestsError(
            "Too many resume downloads are running right now. Try again in a minute.",
            code="export_busy",
            retry_after=60,
        )
    _active_exports.add(user_id)


def release_export_slot(user_id: uuid.UUID) -> None:
    _active_exports.discard(user_id)


async def read_single(export: PreparedExport) -> SingleDownload:
    """The one resume of a single-file export, in its original format. 404
    `resume_file_unavailable` when its file is missing or damaged."""
    file = export.files[0]
    try:
        content = await _read_verified(file)
    except _FileProblem as exc:
        raise NotFoundError(
            f"The resume of {file.candidate_name} could not be downloaded: {exc}",
            code="resume_file_unavailable",
        ) from exc
    return SingleDownload(
        filename=export_filename(file), content_type=file.content_type, content=content
    )


def zip_filename(export: PreparedExport) -> str:
    return f"resumes_{export.generated_at:%Y-%m-%d_%H%M}.zip"


class _ZipSink(io.RawIOBase):
    """A write-only, unseekable buffer `zipfile` streams into; `drain()`
    hands over what has been written so far. Unseekable on purpose: the
    archive is then written front to back with data descriptors, never
    rewound, so it can be sent while it is being built."""

    def __init__(self) -> None:
        self._parts: list[bytes] = []

    def writable(self) -> bool:
        return True

    def write(self, data: Any) -> int:
        self._parts.append(bytes(data))
        return len(data)

    def drain(self) -> bytes:
        data = b"".join(self._parts)
        self._parts.clear()
        return data


def _csv_cell(value: str) -> str:
    """Spreadsheet apps run a cell starting with = + - @ as a formula; a
    leading apostrophe keeps names like "=cmd" plain text."""
    return f"'{value}" if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value


def _report(rows: list[list[str]], missing_not_listed: int) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(["File in ZIP", "Candidate", "Job", "Application ID", "Status", "Detail"])
    for row in rows:
        writer.writerow([_csv_cell(cell) for cell in row])
    if missing_not_listed:
        writer.writerow(
            [
                "",
                "",
                "",
                "",
                "Not included",
                f"{missing_not_listed} more applications have no resume.",
            ]
        )
    # A BOM so Excel opens the names in UTF-8.
    return buffer.getvalue().encode("utf-8-sig")


async def stream_zip(export: PreparedExport, user_id: uuid.UUID) -> AsyncIterator[bytes]:
    """The archive, sent as it is built: one resume read (and checked) at
    a time, then written uncompressed — resumes are PDF/DOCX, already
    compressed — and handed to the response. A resume that can't be read
    is left out and listed, with the applications that have no resume, in
    `_download_report.csv` at the end. Releases the user's export slot
    however the stream ends (finished, failed or the browser went away)."""
    sink = _ZipSink()
    names = _UniqueNames(REPORT_FILENAME)
    report_rows: list[list[str]] = []
    stamp = export.generated_at.timetuple()[:6]
    try:
        with zipfile.ZipFile(sink, mode="w", compression=zipfile.ZIP_STORED) as archive:
            for file in export.files:
                try:
                    content = await _read_verified(file)
                except _FileProblem as problem:
                    report_rows.append(
                        [
                            "",
                            file.candidate_name,
                            file.job_title,
                            str(file.application_id),
                            "Not included",
                            str(problem),
                        ]
                    )
                    continue
                name = names.claim(export_filename(file))
                info = zipfile.ZipInfo(name, date_time=stamp)
                info.compress_type = zipfile.ZIP_STORED
                archive.writestr(info, content)
                del content
                report_rows.append(
                    [
                        name,
                        file.candidate_name,
                        file.job_title,
                        str(file.application_id),
                        "Included",
                        "",
                    ]
                )
                yield sink.drain()
            for item in export.missing:
                report_rows.append(
                    [
                        "",
                        item.candidate_name,
                        item.job_title,
                        str(item.application_id),
                        "Not included",
                        "No resume was uploaded.",
                    ]
                )
            report = zipfile.ZipInfo(REPORT_FILENAME, date_time=stamp)
            report.compress_type = zipfile.ZIP_STORED
            archive.writestr(
                report, _report(report_rows, export.missing_total - len(export.missing))
            )
        yield sink.drain()
    finally:
        release_export_slot(user_id)


def _selection_summary(
    selection: ApplicationIdsSelection | ApplicationFiltersSelection,
) -> str:
    if isinstance(selection, ApplicationIdsSelection):
        return f"{len(set(selection.application_ids))} selected applications"
    used = {
        key: value
        for key, value in selection.filters.model_dump(mode="json").items()
        if value not in (None, "")
    }
    parts = [f"{key}={value}" for key, value in used.items()]
    summary = "filters: " + (", ".join(parts) if parts else "all applications")
    if selection.filters.applied_from or selection.filters.applied_to:
        summary += f" (dates in {selection.timezone})"
    if selection.exclude_application_ids:
        summary += f"; {len(set(selection.exclude_application_ids))} excluded"
    return summary


async def record_export(
    db: AsyncSession,
    *,
    organization_id: uuid.UUID,
    actor: User,
    export: PreparedExport,
    selection: ApplicationIdsSelection | ApplicationFiltersSelection,
) -> None:
    """The audit entry for a bulk download: who, how many resumes, how
    large, and how they were selected. Never file contents or storage
    locations."""
    count = len(export.files)
    delivery = "one file" if export.delivery == "single" else "a ZIP"
    description = (
        f"Downloaded {count} resume{'s' if count != 1 else ''} as {delivery} "
        f"({export.total_size_bytes} bytes). Selection: {_selection_summary(selection)}."
    )
    if export.missing_total:
        description += f" {export.missing_total} selected applications had no resume."
    await activity_service.record_activity(
        db,
        organization_id=organization_id,
        actor=actor,
        action="RESUMES_EXPORTED",
        entity_type="application",
        entity_label=f"{count} resume{'s' if count != 1 else ''}",
        description=description[:2000],
    )
