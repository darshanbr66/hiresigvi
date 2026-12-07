from abc import ABC, abstractmethod
from collections.abc import Sequence


def as_address_list(value: str | Sequence[str]) -> list[str]:
    """One address or several -> a list. A bare string is itself a sequence of
    characters, so it must never be iterated directly."""
    return [value] if isinstance(value, str) else list(value)


class EmailError(Exception):
    """Base for every email-sending failure. The message is safe to show
    to the recruiter — it never contains credentials or raw server
    responses (CLAUDE.md § 2: "Email provider != business logic")."""


class EmailDeliveryUncertainError(EmailError):
    """The provider may or may not have delivered the message: the request
    reached Resend but no answer came back (read timeout, dropped
    connection). Neither a success nor a definite failure — the caller must
    report it as uncertain, and nothing may resend it automatically (no SMTP
    fallback, no retry), or the recipient could get it twice."""


class EmailNotConfiguredError(EmailError):
    """Raised instead of pretending to send. No provider configured in the
    environment means no email can go out — the caller must never report
    success in this case (see README's required env vars)."""


class EmailProvider(ABC):
    @abstractmethod
    async def send(
        self,
        *,
        to: str | Sequence[str],
        subject: str,
        html: str,
        text: str | None = None,
        reply_to: str | None = None,
        cc: Sequence[str] = (),
        bcc: Sequence[str] = (),
    ) -> None:
        """`text` is the plain-text alternative; providers that support
        multipart include it alongside `html`. `bcc` recipients receive the
        message but are not named in any header. `reply_to` is where the
        recipient's replies go (the sending recruiter), while the envelope
        sender stays the configured platform address."""


class UnconfiguredEmailProvider(EmailProvider):
    """Selected when neither Resend nor SMTP is usable. Always raises — this
    is the honest alternative to a fake success response. The message names
    the missing environment variables (names only, never values)."""

    def __init__(self, missing: Sequence[str] = (), problems: Sequence[str] = ()) -> None:
        self._missing = list(missing)
        self._problems = list(problems)

    async def send(
        self,
        *,
        to: str | Sequence[str],
        subject: str,
        html: str,
        text: str | None = None,
        reply_to: str | None = None,
        cc: Sequence[str] = (),
        bcc: Sequence[str] = (),
    ) -> None:
        detail = ""
        if self._missing:
            detail += " Not set: " + ", ".join(self._missing) + "."
        for problem in self._problems:
            detail += " " + problem
        raise EmailNotConfiguredError(
            "Email is not configured on the server." + detail + " Set RESEND_API_KEY and "
            "EMAIL_FROM (Resend, used first) and/or SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD "
            "and SMTP_FROM_EMAIL (Hostinger SMTP, the fallback)."
        )
