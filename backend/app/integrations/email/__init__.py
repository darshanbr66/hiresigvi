"""Outbound email: Resend (HTTPS API) first, Hostinger SMTP as the fallback.
Route handlers and domain services never call a provider directly
(CLAUDE.md § 2: "Email provider != business logic") — they go through
app/services/notification_service.py, which resolves the provider here.

Configuration comes from the environment only, with the same variable names
locally and in production (never hard-coded):

* Resend: `RESEND_API_KEY`, `EMAIL_FROM` (`Zodiac Patent <zpr@zodiacpatent.com>`);
* SMTP fallback: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`,
  `SMTP_FROM_EMAIL`, `SMTP_FROM_NAME`, `SMTP_USE_SSL` / `SMTP_USE_TLS`.

| Resend    | SMTP      | provider                                       |
|-----------|-----------|------------------------------------------------|
| set       | set       | Resend; SMTP only if Resend definitely failed  |
| set       | not set   | Resend only                                     |
| not set   | set       | SMTP only                                       |
| not set   | not set   | Unconfigured: a clear error, never fake success |

"Set" means every required variable is present (and, for SMTP, encrypted:
SMTP_USE_SSL or SMTP_USE_TLS). A half-configured provider counts as not set
and is logged so the configuration gets fixed.
"""

from dataclasses import dataclass
from email.utils import parseaddr

from app.core.config import Settings, get_settings
from app.core.logging import get_logger
from app.integrations.email.base import (
    EmailDeliveryUncertainError,
    EmailError,
    EmailNotConfiguredError,
    EmailProvider,
    UnconfiguredEmailProvider,
)
from app.core.runtime_settings import SMTP_FALLBACK, get_platform_flag
from app.integrations.email.fallback import FallbackEmailProvider
from app.integrations.email.resend_provider import ResendEmailProvider
from app.integrations.email.smtp_provider import SmtpEmailProvider

__all__ = [
    "EmailDeliveryUncertainError",
    "EmailError",
    "EmailNotConfiguredError",
    "EmailProvider",
    "FallbackEmailProvider",
    "UnconfiguredEmailProvider",
    "ResendEmailProvider",
    "SmtpEmailProvider",
    "EmailProviderStatus",
    "configured_sender_address",
    "email_provider_status",
    "get_email_provider",
]

logger = get_logger(__name__)

_SMTP_REQUIRED = ("SMTP_HOST", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM_EMAIL")


def _secret(value: object) -> str:
    getter = getattr(value, "get_secret_value", None)
    return (getter() if getter else str(value or "")).strip()


def _resend(settings: Settings) -> tuple[ResendEmailProvider | None, list[str]]:
    values = {
        "RESEND_API_KEY": _secret(settings.resend_api_key),
        "EMAIL_FROM": (settings.email_from or "").strip(),
    }
    missing = [name for name, value in values.items() if not value]
    if missing:
        return None, missing
    assert settings.resend_api_key is not None
    return ResendEmailProvider(api_key=settings.resend_api_key, from_email=values["EMAIL_FROM"]), []


def _smtp(settings: Settings) -> tuple[SmtpEmailProvider | None, list[str], str | None]:
    values = {
        "SMTP_HOST": (settings.smtp_host or "").strip(),
        "SMTP_USERNAME": (settings.smtp_username or "").strip(),
        "SMTP_PASSWORD": _secret(settings.smtp_password),
        "SMTP_FROM_EMAIL": (settings.smtp_from_email or "").strip(),
    }
    missing = [name for name in _SMTP_REQUIRED if not values[name]]
    if missing:
        return None, missing, None
    if not settings.smtp_implicit_ssl and not settings.smtp_use_tls:
        return (
            None,
            [],
            "SMTP is not used: set SMTP_USE_SSL=true (port 465) or SMTP_USE_TLS=true "
            "(port 587) — the password is never sent unencrypted.",
        )
    assert settings.smtp_password is not None
    provider = SmtpEmailProvider(
        host=values["SMTP_HOST"],
        port=settings.smtp_port,
        username=values["SMTP_USERNAME"],
        password=settings.smtp_password,
        from_email=values["SMTP_FROM_EMAIL"],
        from_name=settings.smtp_from_name,
        implicit_ssl=settings.smtp_implicit_ssl,
        starttls=settings.smtp_use_tls,
    )
    return provider, [], None


def get_email_provider() -> EmailProvider:
    settings = get_settings()
    resend, resend_missing = _resend(settings)
    smtp, smtp_missing, smtp_problem = _smtp(settings)

    half_configured = [
        (name, missing)
        for name, missing, total in (
            ("Resend", resend_missing, 2),
            ("SMTP", smtp_missing, len(_SMTP_REQUIRED)),
        )
        if 0 < len(missing) < total
    ]
    for name, missing in half_configured:
        logger.warning(
            "Email provider partially configured; it is not used",
            extra={"extra_fields": {"provider": name, "missing": missing}},
        )
    if smtp_problem:
        logger.warning(smtp_problem)

    if resend and smtp:
        # The control center's "SMTP fallback" switch (app/core/runtime_settings.py).
        if not get_platform_flag(SMTP_FALLBACK):
            return resend
        return FallbackEmailProvider(primary=resend, fallback=smtp)
    if resend:
        return resend
    if smtp:
        return smtp
    return UnconfiguredEmailProvider(
        missing=resend_missing + smtp_missing,
        problems=[smtp_problem] if smtp_problem else [],
    )


@dataclass(frozen=True)
class EmailProviderStatus:
    """What the control center may show about email delivery: which
    providers are configured and how they are used — never a key, password,
    username or host."""

    primary_provider: str
    primary_configured: bool
    primary_missing: list[str]
    fallback_provider: str
    fallback_configured: bool
    fallback_missing: list[str]
    fallback_problem: str | None
    fallback_enabled: bool
    active_mode: str
    sender_address: str | None


def email_provider_status() -> EmailProviderStatus:
    settings = get_settings()
    resend, resend_missing = _resend(settings)
    smtp, smtp_missing, smtp_problem = _smtp(settings)
    fallback_enabled = get_platform_flag(SMTP_FALLBACK)
    if resend and smtp:
        mode = "resend_with_smtp_fallback" if fallback_enabled else "resend_only"
    elif resend:
        mode = "resend_only"
    elif smtp:
        mode = "smtp_only"
    else:
        mode = "not_configured"
    return EmailProviderStatus(
        primary_provider="Resend",
        primary_configured=resend is not None,
        primary_missing=resend_missing,
        fallback_provider="SMTP",
        fallback_configured=smtp is not None,
        fallback_missing=smtp_missing,
        fallback_problem=smtp_problem,
        fallback_enabled=fallback_enabled,
        active_mode=mode,
        sender_address=configured_sender_address(),
    )


def configured_sender_address() -> str | None:
    """The platform's own sender address — `EMAIL_FROM`'s address
    (`zpr@zodiacpatent.com` for `Zodiac Patent <zpr@zodiacpatent.com>`), else
    `SMTP_FROM_EMAIL` — or None when neither is set. It is also the contact /
    Reply-To when an organization has no recruitment contact of its own
    (notification_service.contact_email_for)."""
    settings = get_settings()
    email_from = (settings.email_from or "").strip()
    if email_from:
        _, address = parseaddr(email_from)
        return (address or email_from).strip() or None
    return (settings.smtp_from_email or "").strip() or None
