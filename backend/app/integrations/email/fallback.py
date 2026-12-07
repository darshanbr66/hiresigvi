"""Resend first, Hostinger SMTP only after a *definite* Resend failure.

For one message:

1. Resend accepts it -> success; SMTP is not called.
2. Resend definitely did not send it (error response, rejected key, rate
   limit, connection refused / unreachable, connect timeout) -> one SMTP
   attempt; SMTP success is success, SMTP failure is `EmailError` naming both.
3. Resend's outcome is ambiguous (read/write timeout or dropped connection
   after the request may have reached it) -> `EmailDeliveryUncertainError`,
   logged with `resend_outcome_ambiguous: true`. SMTP is NOT tried: Resend
   may already be delivering it, and a second copy must never be sent
   automatically.

Neither provider is ever retried.
"""

from collections.abc import Sequence

from app.core.logging import get_logger
from app.integrations.email.base import EmailDeliveryUncertainError, EmailError, EmailProvider

logger = get_logger(__name__)


class FallbackEmailProvider(EmailProvider):
    def __init__(self, *, primary: EmailProvider, fallback: EmailProvider) -> None:
        self._primary = primary
        self._fallback = fallback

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
        async def deliver(provider: EmailProvider) -> None:
            await provider.send(
                to=to, subject=subject, html=html, text=text, reply_to=reply_to, cc=cc, bcc=bcc
            )

        try:
            await deliver(self._primary)
            return
        except EmailDeliveryUncertainError as exc:
            logger.warning(
                "Resend delivery uncertain; the SMTP fallback is not used",
                extra={
                    "extra_fields": {
                        "event": "email_delivery_uncertain",
                        "error_type": type(exc.__cause__ or exc).__name__,
                        "resend_outcome_ambiguous": True,
                    }
                },
            )
            raise
        except EmailError as exc:
            primary_error = exc
        cause = primary_error.__cause__
        logger.warning(
            "Resend failed; trying the SMTP fallback",
            extra={
                "extra_fields": {
                    "event": "email_fallback_to_smtp",
                    "error_type": type(cause or primary_error).__name__,
                    "resend_outcome_ambiguous": False,
                }
            },
        )
        try:
            await deliver(self._fallback)
        except EmailError as fallback_error:
            logger.error(
                "Email not delivered: Resend and the SMTP fallback both failed",
                extra={
                    "extra_fields": {
                        "event": "email_delivery_failed_all_providers",
                        "resend_error_type": type(cause or primary_error).__name__,
                        "smtp_error_type": type(
                            fallback_error.__cause__ or fallback_error
                        ).__name__,
                    }
                },
            )
            raise EmailError(
                f"The email could not be sent. Resend: {primary_error} "
                f"SMTP fallback: {fallback_error}"
            ) from fallback_error
        logger.info(
            "Email delivered through the SMTP fallback",
            extra={"extra_fields": {"event": "email_sent_via_smtp_fallback"}},
        )
