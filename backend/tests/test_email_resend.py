"""Resend (HTTPS API) email delivery — the primary provider, with Hostinger
SMTP as the fallback (tests/test_email_fallback.py) — and provider selection.

The HTTP layer is faked with `httpx.MockTransport` (the `resend_api` fixture,
tests/conftest.py): tests never reach the real Resend API or deliver mail
(conftest also blanks RESEND_API_KEY / EMAIL_FROM from a local .env). The API
key is a test literal, not a real credential.
"""

import logging

import httpx
import pytest
from pydantic import SecretStr

from app.core.config import Settings
from app.integrations import email as email_module
from app.integrations.email import (
    EmailDeliveryUncertainError,
    EmailError,
    EmailNotConfiguredError,
    FallbackEmailProvider,
    ResendEmailProvider,
    SmtpEmailProvider,
    UnconfiguredEmailProvider,
    configured_sender_address,
    get_email_provider,
)
from app.models.organization import Organization
from app.services import notification_service
from tests.conftest import DUMMY_RESEND_KEY as _DUMMY_KEY
from tests.conftest import OFFICIAL_EMAIL_FROM

_FROM = "Zodiac Patent Recruitment <hr@example.test>"
_SECRET_BODY = "CONFIDENTIAL-BODY-TEXT"


def _provider() -> ResendEmailProvider:
    return ResendEmailProvider(api_key=SecretStr(_DUMMY_KEY), from_email=_FROM)


def _error_response(status: int, name: str | None, message: str = "provider detail"):
    def respond(_: httpx.Request) -> httpx.Response:
        body = {"statusCode": status, "message": message}
        if name is not None:
            body["name"] = name
        return httpx.Response(status, json=body)

    return respond


# --- sending -----------------------------------------------------------------


async def test_resend_provider_posts_the_full_message_over_https(resend_api) -> None:
    api = resend_api()

    await _provider().send(
        to=["candidate@example.test"],
        subject="Interview invitation",
        html="<p>Hello</p>",
        text="Hello",
        reply_to="recruiter@example.test",
        cc=["cc@example.test"],
        bcc=["bcc@example.test"],
    )

    assert len(api.requests) == 1
    request = api.requests[0]
    assert request.method == "POST"
    assert str(request.url) == "https://api.resend.com/emails"
    assert request.headers["authorization"] == f"Bearer {_DUMMY_KEY}"
    assert api.json() == {
        "from": _FROM,
        "to": ["candidate@example.test"],
        "subject": "Interview invitation",
        "html": "<p>Hello</p>",
        "text": "Hello",  # the plain-text alternative travels with the HTML
        "reply_to": "recruiter@example.test",  # replies reach the sending recruiter
        "cc": ["cc@example.test"],
        "bcc": ["bcc@example.test"],
    }


async def test_resend_provider_omits_optional_fields_and_never_splits_a_bare_address(
    resend_api,
) -> None:
    api = resend_api()

    await _provider().send(to="candidate@example.test", subject="Hi", html="<p>Hi</p>")

    assert api.json() == {
        "from": _FROM,
        "to": ["candidate@example.test"],
        "subject": "Hi",
        "html": "<p>Hi</p>",
    }


# --- honest, generic failures ------------------------------------------------


@pytest.mark.parametrize(
    ("status", "name", "expected"),
    [
        (401, "missing_api_key", "rejected the configured API key"),
        (403, "invalid_api_key", "rejected the configured API key"),
        (401, "restricted_api_key", "rejected the configured API key"),
        # Unverified sender domain / testing-only account -> 403 validation_error.
        (403, "validation_error", "refused the sender or recipient address"),
        (422, "missing_required_field", "refused the sender or recipient address"),
        (429, "rate_limit_exceeded", "not accepting more messages"),
        (429, "daily_quota_exceeded", "not accepting more messages"),
        (500, "application_error", "Could not deliver the email through the email service"),
        (503, "service_unavailable", "Could not deliver the email through the email service"),
    ],
)
async def test_resend_failures_become_generic_email_errors(
    resend_api, status: int, name: str, expected: str
) -> None:
    resend_api(_error_response(status, name, message=f"secret-detail-{_DUMMY_KEY}"))

    with pytest.raises(EmailError) as excinfo:
        await _provider().send(to=["c@example.test"], subject="s", html="<p>x</p>")

    assert expected in str(excinfo.value)
    # The recruiter-visible message never echoes the provider's text or the key.
    assert "secret-detail" not in str(excinfo.value)
    assert _DUMMY_KEY not in str(excinfo.value)


async def test_resend_non_json_error_body_is_still_an_email_error(resend_api) -> None:
    resend_api(lambda _: httpx.Response(502, text="<html>Bad gateway</html>"))

    with pytest.raises(EmailError, match="Could not deliver the email through the email service"):
        await _provider().send(to=["c@example.test"], subject="s", html="<p>x</p>")


@pytest.mark.parametrize(
    "failure",
    [httpx.ConnectError("boom to api.resend.com"), httpx.ConnectTimeout("slow to connect")],
)
async def test_resend_network_failure_is_an_email_error_without_leaking_detail(
    resend_api, failure: Exception
) -> None:
    resend_api(failure)

    with pytest.raises(EmailError) as excinfo:
        await _provider().send(to=["c@example.test"], subject="s", html="<p>x</p>")

    assert not isinstance(excinfo.value, EmailDeliveryUncertainError)
    assert str(excinfo.value) == "Could not reach the email service."


async def test_resend_read_timeout_is_uncertain_without_leaking_detail(resend_api) -> None:
    """The request may have reached Resend: neither sent nor failed."""
    api = resend_api(httpx.ReadTimeout("slow answer from api.resend.com"))

    with pytest.raises(EmailDeliveryUncertainError) as excinfo:
        await _provider().send(to=["c@example.test"], subject="s", html="<p>x</p>")

    assert len(api.requests) == 1
    assert "may or may not have been sent" in str(excinfo.value)
    assert "api.resend.com" not in str(excinfo.value)


async def test_resend_failure_logs_diagnostics_but_never_the_key_or_the_body(
    resend_api, caplog: pytest.LogCaptureFixture
) -> None:
    resend_api(_error_response(403, "validation_error", message=f"leak {_DUMMY_KEY}"))

    with caplog.at_level(logging.INFO), pytest.raises(EmailError):
        await _provider().send(
            to=["candidate@example.test"], subject="s", html=f"<p>{_SECRET_BODY}</p>"
        )

    logged = "\n".join(
        f"{record.getMessage()} {getattr(record, 'extra_fields', '')}" for record in caplog.records
    )
    # What we need to diagnose it from the Render logs...
    assert "Resend send failed" in logged
    assert "403" in logged
    assert "validation_error" in logged
    # ...and nothing sensitive.
    assert _DUMMY_KEY not in logged
    assert _SECRET_BODY not in logged
    assert "candidate@example.test" not in logged


# --- through the manual-send service ----------------------------------------


async def test_notification_service_sends_through_resend_when_configured(
    monkeypatch: pytest.MonkeyPatch, resend_api
) -> None:
    """The same entry point every manual email uses (application composer,
    assessment invitation, general email) reaches Resend, with Reply-To set."""
    api = resend_api()
    monkeypatch.setattr(
        email_module,
        "get_settings",
        lambda: _settings(resend_api_key=_DUMMY_KEY, email_from=_FROM),
    )

    await notification_service.send_email(
        to=["candidate@example.test"],
        subject="Update on your application",
        html="<p>Hi</p>",
        text="Hi",
        reply_to="recruiter@example.test",
    )

    assert len(api.requests) == 1
    assert api.json()["reply_to"] == "recruiter@example.test"
    assert api.json()["text"] == "Hi"


async def test_notification_service_reports_a_resend_failure_instead_of_faking_success(
    monkeypatch: pytest.MonkeyPatch, resend_api
) -> None:
    resend_api(_error_response(403, "validation_error"))
    monkeypatch.setattr(
        email_module,
        "get_settings",
        lambda: _settings(resend_api_key=_DUMMY_KEY, email_from=_FROM),
    )

    with pytest.raises(EmailError):
        await notification_service.send_email(
            to=["candidate@example.test"], subject="s", html="<p>x</p>", text="x"
        )


# --- provider selection ------------------------------------------------------


def _settings(**overrides: object) -> Settings:
    return Settings(  # type: ignore[call-arg]
        _env_file=None,
        database_url="postgresql+psycopg://u:p@localhost/db",
        jwt_secret_key="x" * 32,
        **overrides,
    )


_RESEND = {"resend_api_key": _DUMMY_KEY, "email_from": _FROM}
_DUMMY_PASSWORD = "dummy-smtp-password-not-real"
_SMTP = {
    "smtp_host": "smtp.hostinger.com",
    "smtp_port": 465,
    "smtp_username": "zpr@zodiacpatent.com",
    "smtp_password": _DUMMY_PASSWORD,
    "smtp_from_email": "zpr@zodiacpatent.com",
    "smtp_use_ssl": True,
}


def _select(monkeypatch: pytest.MonkeyPatch, **values: object):
    monkeypatch.setattr(email_module, "get_settings", lambda: _settings(**values))
    return get_email_provider()


def test_resend_with_smtp_configured_is_resend_first_then_smtp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert isinstance(_select(monkeypatch, **_RESEND, **_SMTP), FallbackEmailProvider)


def test_only_resend_configured_is_resend(monkeypatch: pytest.MonkeyPatch) -> None:
    assert isinstance(_select(monkeypatch, **_RESEND), ResendEmailProvider)


def test_only_smtp_configured_is_smtp(monkeypatch: pytest.MonkeyPatch) -> None:
    assert isinstance(_select(monkeypatch, **_SMTP), SmtpEmailProvider)


@pytest.mark.parametrize("missing", ["resend_api_key", "email_from"])
def test_half_configured_resend_is_not_used(monkeypatch: pytest.MonkeyPatch, missing: str) -> None:
    partial = {**_RESEND, missing: ""}
    assert isinstance(_select(monkeypatch, **partial, **_SMTP), SmtpEmailProvider)
    assert isinstance(_select(monkeypatch, **partial), UnconfiguredEmailProvider)


@pytest.mark.parametrize(
    ("values", "not_set"),
    [
        (
            {},
            "Not set: RESEND_API_KEY, EMAIL_FROM, SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD, "
            "SMTP_FROM_EMAIL.",
        ),
        (
            {"email_from": _FROM, "smtp_host": "smtp.hostinger.com"},
            "Not set: RESEND_API_KEY, SMTP_USERNAME, SMTP_PASSWORD, SMTP_FROM_EMAIL.",
        ),
        (
            {"resend_api_key": "   ", **{k: v for k, v in _SMTP.items() if k != "smtp_password"}},
            "Not set: RESEND_API_KEY, EMAIL_FROM, SMTP_PASSWORD.",
        ),
    ],
)
async def test_missing_configuration_is_a_clear_error_naming_what_is_missing(
    monkeypatch: pytest.MonkeyPatch, values: dict, not_set: str
) -> None:
    provider = _select(monkeypatch, **values)
    assert isinstance(provider, UnconfiguredEmailProvider)
    with pytest.raises(EmailNotConfiguredError) as raised:
        await provider.send(to="candidate@example.test", subject="s", html="<p>x</p>")
    message = str(raised.value)
    assert message.startswith(f"Email is not configured on the server. {not_set}")
    assert "RESEND_API_KEY and EMAIL_FROM (Resend, used first)" in message
    assert "(Hostinger SMTP, the fallback)" in message
    assert _DUMMY_KEY not in message and _DUMMY_PASSWORD not in message


def test_secrets_never_appear_in_settings_repr() -> None:
    settings = _settings(**_RESEND, **_SMTP)
    for secret in (_DUMMY_KEY, _DUMMY_PASSWORD):
        assert secret not in repr(settings)
        assert secret not in str(settings.model_dump())


# --- no retries: no duplicate emails ----------------------------------------


@pytest.mark.parametrize(
    "failure",
    [
        httpx.ReadTimeout("timed out"),
        httpx.ConnectError("unreachable"),
        lambda _r: httpx.Response(500, json={"name": "application_error"}),
        lambda _r: httpx.Response(429, json={"name": "rate_limit_exceeded"}),
    ],
)
async def test_a_failed_send_is_attempted_exactly_once(resend_api, failure) -> None:
    """A request Resend may already have accepted (e.g. before a timeout) is
    never repeated, so a recipient can't get the same email twice."""
    api = resend_api(failure)
    with pytest.raises(EmailError):
        await _provider().send(to="candidate@example.test", subject="s", html="<p>x</p>")
    assert len(api.requests) == 1


# --- official sender and contact ---------------------------------------------


async def test_the_official_sender_is_used_exactly(resend_api) -> None:
    api = resend_api(configure=True)
    await notification_service.send_email(
        to=["candidate@example.test"],
        subject="s",
        html="<p>x</p>",
        text="x",
        reply_to="zpr@zodiacpatent.com",
    )
    payload = api.json()
    assert payload["from"] == "Zodiac Patent <zpr@zodiacpatent.com>"
    assert payload["reply_to"] == "zpr@zodiacpatent.com"
    assert api.requests[0].headers["Authorization"] == f"Bearer {_DUMMY_KEY}"


@pytest.mark.parametrize(
    ("email_from", "expected"),
    [
        (OFFICIAL_EMAIL_FROM, "zpr@zodiacpatent.com"),
        ("zpr@zodiacpatent.com", "zpr@zodiacpatent.com"),
        ("  ", None),
        (None, None),
    ],
)
def test_the_configured_sender_address_is_the_bare_address(
    monkeypatch: pytest.MonkeyPatch, email_from: str | None, expected: str | None
) -> None:
    monkeypatch.setattr(email_module, "get_settings", lambda: _settings(email_from=email_from))
    assert configured_sender_address() == expected


@pytest.mark.parametrize(
    ("org_contact", "expected"),
    [
        ("careers@acme.example", "careers@acme.example"),
        (" careers@acme.example ", "careers@acme.example"),
        (None, "zpr@zodiacpatent.com"),
        ("   ", "zpr@zodiacpatent.com"),
        # Not a valid address: never used as Reply-To.
        ("not-an-email", "zpr@zodiacpatent.com"),
        ("careers@", "zpr@zodiacpatent.com"),
        # The retired brand's addresses are never a contact or Reply-To.
        ("dbr@sigvitas.com", "zpr@zodiacpatent.com"),
        ("HR@SIGVITAS.COM", "zpr@zodiacpatent.com"),
        ("hr@mail.sigvitas.com", "zpr@zodiacpatent.com"),
        # ...but a lookalike domain is someone else's, not the retired brand.
        ("hr@notsigvitas.com", "hr@notsigvitas.com"),
    ],
)
def test_the_contact_is_the_organizations_else_the_official_sender(
    monkeypatch: pytest.MonkeyPatch, org_contact: str | None, expected: str
) -> None:
    monkeypatch.setattr(
        email_module, "get_settings", lambda: _settings(email_from=OFFICIAL_EMAIL_FROM)
    )
    organization = Organization(name="Acme", slug="acme", careers_contact_email=org_contact)
    assert notification_service.contact_email_for(organization) == expected


# --- sender display name (branding) ---------------------------------------------


@pytest.mark.parametrize(
    ("email_from", "expected"),
    [
        # A bare address gets the brand name, so clients never fall back to
        # the mailbox's own account name.
        ("noreply@sigvitas.example", "Zodiac Patent <noreply@sigvitas.example>"),
        ("SIGVITAS <noreply@sigvitas.example>", "Zodiac Patent <noreply@sigvitas.example>"),
        ('"Sigvitas Pvt. Ltd." <hr@example.test>', "Zodiac Patent <hr@example.test>"),
        (_FROM, _FROM),
        (OFFICIAL_EMAIL_FROM, OFFICIAL_EMAIL_FROM),
    ],
)
async def test_resend_sender_is_always_branded_zodiac_patent(
    resend_api, email_from: str, expected: str
) -> None:
    api = resend_api()
    provider = ResendEmailProvider(api_key=SecretStr(_DUMMY_KEY), from_email=email_from)
    await provider.send(to="candidate@example.test", subject="Code", html="<p>1</p>")
    assert api.json()["from"] == expected


def test_without_email_from_the_sender_address_is_the_smtp_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(email_module, "get_settings", lambda: _settings(**_SMTP))
    assert configured_sender_address() == "zpr@zodiacpatent.com"
