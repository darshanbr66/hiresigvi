"""Email delivery — the one entry point every application email goes through.
Route handlers and domain services never call the provider directly
(CLAUDE.md § 2: "Email provider != business logic"); this resolves it
(app/integrations/email: Resend first, Hostinger SMTP if Resend definitely
failed).

Recruitment email is manual. Assigning an assessment, changing a status,
rejecting or selecting never sends anything on its own — those emails go out
only through the explicit "Send" action in `app/services/email_composer.py`.

The system emails all come from candidate self-service flows: the email
verification code the candidate requests
(app/services/email_verification_service.py), the welcome email sent once
their job application is accepted into the pipeline
(app/services/public_application_service.py), and the scholarship
application confirmation carrying the applicant's private status link
(app/services/public_scholarship_service.py). None of them states a
decision. Templates live in app/email_templates/system.py.

Failures always propagate as `EmailError` (including
`EmailNotConfiguredError`), so every caller reports exactly what happened
rather than a fake success. `EmailDeliveryUncertainError` (a subclass) means
the outcome is unknown — every caller catches it first and reports the email
as uncertain, neither sent nor failed. Nothing here retries: one call, at
most one attempt per provider (Resend, then SMTP only if Resend definitely
failed).

`contact_email_for` is the contact address every email names and sets as
Reply-To.
"""

from collections.abc import Sequence

from pydantic import EmailStr, TypeAdapter, ValidationError

from app.core.logging import get_logger
from app.integrations.email import (
    EmailDeliveryUncertainError,
    EmailError,
    configured_sender_address,
    get_email_provider,
)
from app.models.organization import Organization

logger = get_logger(__name__)


#: Domains of the retired SIGVITAS brand — never a contact or Reply-To,
#: even if an organization row still carries one.
_RETIRED_CONTACT_DOMAINS = ("sigvitas.com",)
_EMAIL = TypeAdapter(EmailStr)


def _usable_contact(value: str | None) -> str | None:
    contact = (value or "").strip()
    if not contact:
        return None
    try:
        _EMAIL.validate_python(contact)
    except ValidationError:
        return None
    domain = contact.rsplit("@", 1)[-1].lower()
    if any(domain == d or domain.endswith("." + d) for d in _RETIRED_CONTACT_DOMAINS):
        return None
    return contact


def contact_email_for(organization: Organization) -> str | None:
    """The address an email names as its contact and sets as Reply-To: the
    organization's published recruitment contact
    (`organizations.careers_contact_email`, editable by Super Admin) when it
    is a valid address and not on a retired-brand domain (e.g.
    dbr@sigvitas.com), else the platform's own sender address (`EMAIL_FROM`,
    zpr@zodiacpatent.com) — never a staff member's personal login address.
    None only when email isn't configured at all (and so nothing can be
    sent)."""
    usable = _usable_contact(organization.careers_contact_email)
    if usable is None and (organization.careers_contact_email or "").strip():
        logger.warning(
            "Organization recruitment contact is not usable; using the platform address",
            extra={"extra_fields": {"organization_id": str(organization.id)}},
        )
    return usable or configured_sender_address()


async def send_email(
    *,
    to: Sequence[str],
    subject: str,
    html: str,
    text: str,
    reply_to: str | None = None,
    cc: Sequence[str] = (),
    bcc: Sequence[str] = (),
    kind: str = "manual_email",
) -> None:
    """`kind` only labels the structured log line (e.g. "manual_email",
    "email_verification_code", "candidate_welcome")."""
    provider = get_email_provider()
    try:
        await provider.send(
            to=to, subject=subject, html=html, text=text, reply_to=reply_to, cc=cc, bcc=bcc
        )
    except EmailDeliveryUncertainError:
        # Neither sent nor failed: the caller reports it as uncertain.
        logger.warning(
            "Email delivery uncertain",
            extra={"extra_fields": {"kind": kind, "resend_outcome_ambiguous": True}},
        )
        raise
    except EmailError as exc:
        logger.warning(
            "Email not sent",
            extra={"extra_fields": {"kind": kind, "reason": str(exc)}},
        )
        raise
    # Counts only — never addresses, subject or body.
    logger.info(
        "Email sent",
        extra={
            "extra_fields": {
                "kind": kind,
                "recipients": len(to) + len(cc) + len(bcc),
            }
        },
    )
