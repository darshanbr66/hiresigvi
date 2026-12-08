"""Backup monitoring: the status file deploy/vps/scripts/backup.sh writes,
and how the control center reads it (platform_diagnostics_service.backups).

The script half runs the script's own `write_status` (and its helpers),
extracted verbatim, in bash — skipped where bash is unavailable.
"""

import json
import os
import re
import shutil
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.services import platform_diagnostics_service

SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "vps" / "scripts" / "backup.sh"
NOW = datetime(2026, 12, 8, 12, 0, tzinfo=UTC)


# --- reading the status (API side) -------------------------------------------------------


def _status(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, payload: object | None) -> str:
    path = tmp_path / "backup-status.json"
    if payload is not None:
        path.write_text(
            payload if isinstance(payload, str) else json.dumps(payload), encoding="utf-8"
        )
    settings = platform_diagnostics_service.get_settings().model_copy(
        update={"backup_status_file": str(path)}
    )
    monkeypatch.setattr(platform_diagnostics_service, "get_settings", lambda: settings)
    return platform_diagnostics_service.backups(now=NOW).state


def _report(**overrides: object) -> dict:
    report: dict = {
        "outcome": "success",
        "finished_at": (NOW - timedelta(hours=2)).isoformat(),
        "checksums_verified": True,
        "postgres": {"sha256": "a" * 64},
        "mongodb": {"sha256": "b" * 64},
    }
    report.update(overrides)
    return report


def test_backup_state_not_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    settings = platform_diagnostics_service.get_settings().model_copy(
        update={"backup_status_file": None}
    )
    monkeypatch.setattr(platform_diagnostics_service, "get_settings", lambda: settings)
    assert platform_diagnostics_service.backups(now=NOW).state == "not_configured"


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        (None, "missing"),
        ("{not json", "unreadable"),
        ("[]", "unreadable"),
        (_report(), "ok"),
        (_report(outcome="offsite_failed"), "offsite_failed"),
        (_report(outcome="failed", failed_step="mongodb dump", checksums_verified=False), "failed"),
        # Success claimed without verified checksums is never shown as good.
        (_report(checksums_verified=False), "unreadable"),
        (_report(checksums_verified="true"), "unreadable"),
        (_report(outcome="ok"), "unreadable"),
        # Stale: older than 36 hours, whatever it claims.
        (_report(finished_at=(NOW - timedelta(hours=37)).isoformat()), "stale"),
        (
            _report(outcome="offsite_failed", finished_at=(NOW - timedelta(days=3)).isoformat()),
            "stale",
        ),
        (_report(finished_at=None), "stale"),
    ],
)
def test_backup_states(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, payload: object, expected: str
) -> None:
    assert _status(tmp_path, monkeypatch, payload) == expected


def test_backup_report_exposes_only_whitelisted_keys(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _status(tmp_path, monkeypatch, _report(mongodb_uri="mongodb+srv://u:p@x", secret="s"))
    report = platform_diagnostics_service.backups(now=NOW).report
    assert "mongodb_uri" not in report and "secret" not in report
    assert report["postgres"]["sha256"] == "a" * 64
    assert report["mongodb"]["sha256"] == "b" * 64


# --- writing the status (script side) ----------------------------------------------------


def _bash() -> str | None:
    found = shutil.which("bash")
    if found is None:
        return None
    probe = subprocess.run(
        [found, "-c", "command -v sha256sum && command -v du && command -v mktemp"],
        capture_output=True,
        text=True,
    )
    return found if probe.returncode == 0 else None


BASH = _bash()
needs_bash = pytest.mark.skipif(BASH is None, reason="bash with coreutils is not available")


def _functions() -> str:
    """json_str … write_status, exactly as in backup.sh."""
    text = SCRIPT.read_text(encoding="utf-8")
    start = text.index("json_str() {")
    end = text.index("\ndie() {")
    return text[start:end]


def _posix(path: Path) -> str:
    return path.as_posix()


def _run(tmp_path: Path, body: str) -> subprocess.CompletedProcess[str]:
    # `python3` for write_status's last_success carry-over, whatever this
    # machine calls its Python.
    shim_dir = tmp_path / "bin"
    shim_dir.mkdir(exist_ok=True)
    shim = shim_dir / "python3"
    shim.write_text(f'#!/bin/sh\nexec "{_posix(Path(sys.executable))}" "$@"\n', encoding="utf-8")
    shim.chmod(0o755)
    script = tmp_path / "harness.sh"
    script.write_text(
        "set -Eeuo pipefail\n"
        # A Windows drive path ("C:/…") would split PATH at its colon.
        f'SHIM_DIR="{_posix(shim_dir)}"\n'
        'command -v cygpath > /dev/null && SHIM_DIR="$(cygpath -u "$SHIM_DIR")"\n'
        'export PATH="$SHIM_DIR:$PATH"\n'
        f'STATUS_FILE="{_posix(tmp_path / "status" / "backup-status.json")}"\n'
        'STAMP="20261208T020000Z"; STARTED_AT="2026-12-08T02:00:00Z"; STEP="startup checks"\n'
        'STATUS_WRITTEN=0; OFFSITE_RCLONE_REMOTE=""\n'
        f"{_functions()}\n{body}\n",
        encoding="utf-8",
        newline="\n",
    )
    assert BASH is not None
    return subprocess.run([BASH, _posix(script)], capture_output=True, text=True, timeout=60)


def _published_backup(tmp_path: Path) -> Path:
    target = tmp_path / "backups" / "20261208T020000Z"
    target.mkdir(parents=True)
    (target / "postgres.dump").write_bytes(b"pg-dump-bytes")
    (target / "mongodb.archive.gz").write_bytes(b"mongo-archive-bytes")
    return target


def _sha(data: bytes) -> str:
    import hashlib

    return hashlib.sha256(data).hexdigest()


@needs_bash
def test_success_status_carries_both_checksums_and_is_read_as_ok(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = _published_backup(tmp_path)
    result = _run(
        tmp_path,
        f'TARGET="{_posix(target)}"; PG_FILE=postgres.dump; MONGO_FILE=mongodb.archive.gz\n'
        "MONGO_ENABLED=1; MONGO_DB=zphirex; GRIDFS_REFERENCES=3; PG_TABLE_DATA=42\n"
        'ALEMBIC_REVISION="578329bbdc45"\n'
        'write_status success "not_configured"',
    )
    assert result.returncode == 0, result.stderr
    status_path = tmp_path / "status" / "backup-status.json"
    status = json.loads(status_path.read_text(encoding="utf-8"))
    assert status["outcome"] == "success"
    assert status["checksums_verified"] is True
    assert status["postgres"]["sha256"] == _sha(b"pg-dump-bytes")
    assert status["mongodb"]["sha256"] == _sha(b"mongo-archive-bytes")
    assert status["postgres"]["schema_revision"] == "578329bbdc45"
    # Written atomically: no temp file is left beside it.
    assert [p.name for p in status_path.parent.iterdir()] == ["backup-status.json"]

    finished = datetime.fromisoformat(status["finished_at"].replace("Z", "+00:00"))
    settings = platform_diagnostics_service.get_settings().model_copy(
        update={"backup_status_file": str(status_path)}
    )
    monkeypatch.setattr(platform_diagnostics_service, "get_settings", lambda: settings)
    assert platform_diagnostics_service.backups(now=finished + timedelta(hours=1)).state == "ok"
    assert platform_diagnostics_service.backups(now=finished + timedelta(hours=40)).state == "stale"


@needs_bash
def test_a_failure_never_reports_success_and_keeps_the_last_success(tmp_path: Path) -> None:
    target = _published_backup(tmp_path)
    first = _run(
        tmp_path,
        f'TARGET="{_posix(target)}"; PG_FILE=postgres.dump; MONGO_FILE=mongodb.archive.gz\n'
        'write_status success "not_configured"',
    )
    assert first.returncode == 0, first.stderr

    # A later run that fails, even with a TARGET still set from the attempt.
    failed = _run(
        tmp_path,
        f'TARGET="{_posix(target)}"; PG_FILE=postgres.dump; MONGO_FILE=mongodb.archive.gz\n'
        'STAMP="20261209T020000Z"; STEP="mongodb dump"\n'
        'write_status failed ""',
    )
    assert failed.returncode == 0, failed.stderr
    status = json.loads((tmp_path / "status" / "backup-status.json").read_text(encoding="utf-8"))
    assert status["outcome"] == "failed"
    assert status["checksums_verified"] is False
    assert status["failed_step"] == "mongodb dump"
    assert status["backup_dir"] is None
    assert status["postgres"]["sha256"] is None and status["mongodb"]["sha256"] is None
    assert status["last_success"]["stamp"] == "20261208T020000Z"


@needs_bash
def test_json_strings_are_escaped(tmp_path: Path) -> None:
    result = _run(tmp_path, 'json_str \'he said "hi"\\ and left\'; echo; json_str ""')
    assert result.returncode == 0, result.stderr
    first, second = result.stdout.splitlines()
    assert json.loads(first) == 'he said "hi"\\ and left'
    assert second == "null"


def test_a_refused_overlapping_run_does_not_overwrite_the_status() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    block = re.search(r"if ! flock -n 9; then(.*?)\nfi", text, re.S)
    assert block is not None
    assert block.group(1).index("STATUS_WRITTEN=1") < block.group(1).index("die ")


def test_the_status_file_is_world_readable_but_written_by_the_script_only() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    assert 'chmod 644 "$tmp" && mv -f -- "$tmp" "$STATUS_FILE"' in text
    assert os.path.basename("/var/lib/zphirex/backup-status.json") in text
