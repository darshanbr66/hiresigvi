"""The control-center switches: what each one is, its default, and an
in-process snapshot of the platform-wide ones.

Every switch is a boolean with a real effect somewhere in the code (the
`effect` text says where). Values live in `platform_settings`
(app/models/platform.py); a switch with no row has its `default`.

Two scopes:

- ORGANIZATION switches are read from the database inside the request
  that needs them (`platform_settings_service.get_bool`), so they are
  always transactionally current.
- PLATFORM switches are also needed where no database session is at hand
  (the maintenance-mode middleware, the email provider, the background
  loop), so this module keeps a snapshot of them. It is loaded at startup,
  refreshed by the background loop every tick, and updated immediately in
  this process when the control center changes one. The API runs as a
  single worker (deploy/vps/systemd/zphirex-api.service), so that one
  process always sees a change at once.
"""

from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING

from sqlalchemy import select

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession


class SettingScope(StrEnum):
    PLATFORM = "PLATFORM"
    ORGANIZATION = "ORGANIZATION"


class SettingTone(StrEnum):
    """How the control center colours the *enabled* state."""

    #: Enabled is the healthy state (green on, red off).
    NORMAL = "NORMAL"
    #: Enabled restricts the platform (orange on, grey off).
    RESTRICTIVE = "RESTRICTIVE"


@dataclass(frozen=True)
class SettingDefinition:
    key: str
    scope: SettingScope
    default: bool
    label: str
    description: str
    #: What actually changes in the platform, and where.
    effect: str
    tone: SettingTone = SettingTone.NORMAL


AUTO_REAPPLY_PERMISSION = "lifecycle.auto_reapply_permission"
REAPPLY_COOLDOWN_ENFORCED = "reapply.cooldown_enforced"
DEVELOPER_REAPPLY_OVERRIDE = "reapply.developer_override"
MAINTENANCE_MODE = "platform.maintenance_mode"
BACKGROUND_PROCESSING = "jobs.background_processing"
AUTO_RETRY_FILE_CLEANUP = "storage.auto_retry_file_cleanup"
SMTP_FALLBACK = "email.smtp_fallback"

DEFINITIONS: dict[str, SettingDefinition] = {
    d.key: d
    for d in (
        SettingDefinition(
            key=AUTO_REAPPLY_PERMISSION,
            scope=SettingScope.ORGANIZATION,
            default=True,
            label="Automatic reapplication permission after deletion",
            description=(
                "When HR permanently deletes a candidate, the same person (same verified "
                "email or mobile number) is allowed to apply again straight away."
            ),
            effect=(
                "On: each deletion records a reapply permission grant. Off: the person's "
                "lifecycle is left PENDING and new applications with their email or mobile "
                "number are refused until a platform administrator grants permission."
            ),
        ),
        SettingDefinition(
            key=REAPPLY_COOLDOWN_ENFORCED,
            scope=SettingScope.ORGANIZATION,
            default=True,
            label="Reapplication cooldown",
            description=(
                "A candidate may self-apply again only after the reapply window "
                "(CANDIDATE_REAPPLY_COOLDOWN_MONTHS) has passed since their last "
                "self-service application."
            ),
            effect=(
                "Off: the reapply window is not enforced for this organization (one "
                "application per job still is)."
            ),
        ),
        SettingDefinition(
            key=DEVELOPER_REAPPLY_OVERRIDE,
            scope=SettingScope.PLATFORM,
            default=False,
            label="Developer reapplication override",
            description=(
                "Lets a platform administrator grant reapply permission to a candidate whose "
                "profile still exists and who is inside the reapply window."
            ),
            effect=(
                "On: the control center's Grant action on a live candidate issues a one-time "
                "early-reapply grant. Off: that action is refused (grants after a deletion "
                "are unaffected)."
            ),
        ),
        SettingDefinition(
            key=MAINTENANCE_MODE,
            scope=SettingScope.PLATFORM,
            default=False,
            label="Maintenance mode",
            description=(
                "Temporarily closes the careers site, the candidate apply flow and the staff "
                "app for maintenance."
            ),
            effect=(
                "On: every /api/v1/public and /api/v1/recruiter request (except sign-in) "
                "returns 503 with a maintenance message. The Super Admin control center keeps "
                "working."
            ),
            tone=SettingTone.RESTRICTIVE,
        ),
        SettingDefinition(
            key=BACKGROUND_PROCESSING,
            scope=SettingScope.PLATFORM,
            default=True,
            label="Background job processing",
            description="The in-process background loop's jobs (calendar reminders, file cleanup retries).",
            effect=(
                "Off: the loop keeps running but skips its jobs; calendar reminders still fire "
                "when a staff user's notification poll arrives."
            ),
        ),
        SettingDefinition(
            key=AUTO_RETRY_FILE_CLEANUP,
            scope=SettingScope.PLATFORM,
            default=True,
            label="Automatic file cleanup retry",
            description=(
                "Retries removing stored files a deletion could not remove (e.g. GridFS was "
                "unreachable), a few times, in the background."
            ),
            effect=(
                "On: pending cleanup tasks with fewer than 5 attempts are retried every few "
                "minutes. Off: only the manual Retry action runs them."
            ),
        ),
        SettingDefinition(
            key=SMTP_FALLBACK,
            scope=SettingScope.PLATFORM,
            default=True,
            label="SMTP fallback for email",
            description=(
                "When Resend definitely fails to send a message, try the configured SMTP "
                "server once."
            ),
            effect=(
                "Off: emails go through Resend only (when it is configured); a Resend failure "
                "is not retried over SMTP."
            ),
        ),
    )
}

_platform_values: dict[str, bool] = {}


def get_platform_flag(key: str) -> bool:
    definition = DEFINITIONS[key]
    assert definition.scope is SettingScope.PLATFORM, key
    return _platform_values.get(key, definition.default)


def set_platform_flag(key: str, value: bool) -> None:
    assert DEFINITIONS[key].scope is SettingScope.PLATFORM, key
    _platform_values[key] = value


def reset_platform_flags() -> None:
    """Back to defaults (tests: the database is rolled back between them)."""
    _platform_values.clear()


async def refresh_platform_flags(db: "AsyncSession") -> None:
    """Reload the snapshot. Platform-wide rows are readable by every RLS
    context (see the platform_settings policies)."""
    from app.models.platform import PlatformSetting

    rows = await db.execute(
        select(PlatformSetting.key, PlatformSetting.value).where(
            PlatformSetting.organization_id.is_(None)
        )
    )
    fresh = {
        key: bool(value)
        for key, value in rows
        if key in DEFINITIONS and DEFINITIONS[key].scope is SettingScope.PLATFORM
    }
    _platform_values.clear()
    _platform_values.update(fresh)
