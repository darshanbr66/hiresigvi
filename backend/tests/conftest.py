import json
import os
from collections.abc import AsyncGenerator, Callable, Iterator, Sequence
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_sessionmaker

# A developer's local .env holds the real Resend and Hostinger SMTP
# credentials. Environment variables take precedence over .env in
# pydantic-settings, so blanking them here — before `app.*` (and therefore
# Settings) is imported — guarantees no test can ever deliver a real email
# through either provider. Tests that need a configured provider use
# `resend_api` (a mocked Resend HTTP API, below), a fake SMTP server, or
# monkeypatch `get_email_provider` explicitly.
for _name in (
    "RESEND_API_KEY",
    "SMTP_HOST",
    "SMTP_USERNAME",
    "SMTP_PASSWORD",
    "SMTP_FROM_EMAIL",
    "EMAIL_FROM",
    # Same rule for the Sigvi assistant: no test may ever reach the real
    # Gemini API, whatever a developer's .env holds.
    "GEMINI_API_KEY",
    # ...nor any real screening model (the public apply flow screens every
    # submission). Tests that need a verdict monkeypatch `get_llm_provider`.
    "OLLAMA_BASE_URL",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GROQ_API_KEY",
):
    os.environ[_name] = ""

# Same reasoning for resume storage: a local .env selecting `mongodb_gridfs`
# would send app-level tests to a MongoDB that isn't connected in tests (and
# would write test resumes into a real deployment if it were). App-level
# tests always use the disk backend; the GridFS provider has its own tests
# against an in-memory fake (tests/test_resume_mongodb_provider.py).
os.environ["RESUME_STORAGE_PROVIDER"] = "local"

# Tests use their own database, never the development or production one:
# TEST_DATABASE_URL must name a local PostgreSQL database ending in `_test`,
# other than DATABASE_URL's (tests/database_guard.py). It replaces
# DATABASE_URL here, before `app.*` builds its engine, so every test, fixture
# and request runs against it. Anything else stops the run before a
# connection is made. The test database is brought up to the latest
# migration if it is behind; it is created once with
# `python scripts/setup_test_db.py` (docs/developer-guide.md § Backend tests).
from tests.database_guard import (  # noqa: E402
    UnsafeTestDatabaseError,
    check_test_database,
    configured_values,
    describe,
    prepare,
)

_test_url_raw, _dev_url_raw, _environment = configured_values(os.environ)
try:
    TEST_DATABASE = check_test_database(
        _test_url_raw, dev_url=_dev_url_raw, environment=_environment
    )
    os.environ["DATABASE_URL"] = _test_url_raw or ""
    TEST_DATABASE_REVISION = prepare(TEST_DATABASE, _test_url_raw or "")
except UnsafeTestDatabaseError as _exc:
    pytest.exit(f"Refusing to run backend tests: {_exc}", returncode=4)


def pytest_report_header() -> str:
    return f"test database: {describe(TEST_DATABASE)} (migration {TEST_DATABASE_REVISION})"


from app.core.asyncio_compat import configure_event_loop_policy  # noqa: E402

configure_event_loop_policy()

from app.core.security import hash_password  # noqa: E402
from app.db.rls import rls_bypass  # noqa: E402
from app.db.session import engine, get_db  # noqa: E402
from app.integrations.email import EmailError, EmailProvider  # noqa: E402
from app.integrations.email.base import as_address_list  # noqa: E402
from app.main import app  # noqa: E402
from app.models.rbac import Role, UserRole  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import notification_service  # noqa: E402

# Fixed test credentials for the one platform account that can't be created
# through the HTTP API (see app/cli.py) — seeded directly here the same way
# the CLI does it, so tests can log in as a real SUPER_ADMIN.
#
# Deliberately distinct from the demo super admin documented in
# docs/TEST_CREDENTIALS.md (super.admin@platform.dev): every test's outer
# transaction is rolled back (see db_connection below), but that rollback
# can only undo what happened inside the test's own transaction — it can't
# make a row already committed to the test database (say, demo data seeded
# into it by mistake) stop existing. A fixture using the same email as a
# committed row would hit a unique-constraint violation on every run.
SUPER_ADMIN_EMAIL = "pytest.super.admin@platform.dev"
SUPER_ADMIN_PASSWORD = "SuperSecretPass1"


class RecordingEmailProvider(EmailProvider):
    """Stands in for the email provider (Resend + SMTP fallback): records every email the
    application tries to send (or raises `error` instead), so tests can assert exactly
    what did — and, just as importantly, did not — go out."""

    def __init__(self, error: EmailError | None = None) -> None:
        self.sent: list[SimpleNamespace] = []
        self.error = error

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
        if self.error is not None:
            raise self.error
        self.sent.append(
            SimpleNamespace(
                to=as_address_list(to),
                cc=list(cc),
                bcc=list(bcc),
                subject=subject,
                html=html,
                text=text,
                reply_to=reply_to,
            )
        )


@pytest.fixture(autouse=True)
def _fresh_candidate_intake_rate_limits() -> None:
    """The per-IP limiters on the public candidate endpoints are process-wide
    (lru_cached); every test client shares one address, so each test starts
    with an empty budget rather than inheriting the previous tests' hits."""
    from app.api.v1.public.candidate_intake import get_candidate_intake_rate_limiters

    get_candidate_intake_rate_limiters.cache_clear()


@pytest.fixture(autouse=True)
def _fresh_platform_state() -> Iterator[None]:
    """The control center's platform switches are cached in-process
    (app/core/runtime_settings.py) and its mutation budget is per process:
    every test's database changes are rolled back, so both start — and
    end — clean too."""
    from app.api.v1.admin.deps import mutation_limiter
    from app.core.runtime_settings import reset_platform_flags

    reset_platform_flags()
    mutation_limiter.cache_clear()
    yield
    reset_platform_flags()
    mutation_limiter.cache_clear()


@pytest.fixture
def otp_settings(monkeypatch: pytest.MonkeyPatch):
    """Overrides the email-verification limits for one test, e.g.
    `otp_settings(email_otp_resend_cooldown_seconds=0)`."""
    from app.core.config import get_settings
    from app.services import email_verification_service

    def apply(**overrides: object) -> None:
        patched = get_settings().model_copy(update=overrides)
        monkeypatch.setattr(email_verification_service, "get_settings", lambda: patched)

    return apply


# A test literal, never a real credential.
DUMMY_RESEND_KEY = "re_dummy_test_key_not_real"
OFFICIAL_EMAIL_FROM = "Zodiac Patent <zpr@zodiacpatent.com>"


class ResendApiRecorder:
    """Every request the app made to the (mocked) Resend API."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def json(self, index: int = 0) -> dict:
        return json.loads(self.requests[index].content)

    @property
    def payloads(self) -> list[dict]:
        return [json.loads(r.content) for r in self.requests]


@pytest.fixture
def resend_api(monkeypatch: pytest.MonkeyPatch) -> Callable[..., ResendApiRecorder]:
    """Routes the Resend provider's HTTP client through `httpx.MockTransport`
    — no test ever reaches the real API. Call with a `respond` callable
    (request -> Response), an exception to raise, or nothing (200 + an id).
    `configure=True` also configures Resend (RESEND_API_KEY = a dummy key,
    EMAIL_FROM = the official sender) for code that resolves the provider
    itself; other settings are untouched."""
    from app.core.config import get_settings
    from app.integrations import email as email_module
    from app.integrations.email import resend_provider

    real_client = httpx.AsyncClient

    def install(
        respond: Callable[[httpx.Request], httpx.Response] | Exception | None = None,
        *,
        configure: bool = False,
        email_from: str = OFFICIAL_EMAIL_FROM,
    ) -> ResendApiRecorder:
        recorder = ResendApiRecorder()

        def handler(request: httpx.Request) -> httpx.Response:
            recorder.requests.append(request)
            if isinstance(respond, Exception):
                raise respond
            if respond is None:
                return httpx.Response(200, json={"id": f"email_{len(recorder.requests)}"})
            return respond(request)

        monkeypatch.setattr(
            resend_provider.httpx,
            "AsyncClient",
            lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs),
        )
        if configure:
            settings = get_settings().model_copy(
                update={"resend_api_key": SecretStr(DUMMY_RESEND_KEY), "email_from": email_from}
            )
            monkeypatch.setattr(email_module, "get_settings", lambda: settings)
        return recorder

    return install


@pytest.fixture
def recording_email(monkeypatch: pytest.MonkeyPatch) -> RecordingEmailProvider:
    provider = RecordingEmailProvider()
    monkeypatch.setattr(notification_service, "get_email_provider", lambda: provider)
    return provider


@pytest_asyncio.fixture
async def db_connection() -> AsyncGenerator[AsyncConnection, None]:
    """One connection + one outer transaction per test, rolled back at the
    end regardless of what the test does — including code under test that
    calls `session.commit()` (join_transaction_mode="create_savepoint" turns
    that into a savepoint release instead of an actual commit). Keeps tests
    from needing a separate database or leaving data behind.
    """
    async with engine.connect() as connection:
        await connection.begin()
        yield connection
        await connection.rollback()


@pytest_asyncio.fixture
async def db_session(db_connection: AsyncConnection) -> AsyncGenerator[AsyncSession, None]:
    session_factory = async_sessionmaker(
        bind=db_connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    async with session_factory() as session:
        yield session


@pytest_asyncio.fixture
async def client(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    """An HTTP client against the real app, with `get_db` overridden to use
    this test's rolled-back transaction instead of a fresh production
    session — so hitting real endpoints (register, login, etc.) never
    writes to the live database. Mirrors the real `get_db`'s
    commit/rollback-on-exception so a request that fails mid-write (e.g. a
    duplicate-email 409) doesn't leave the shared test transaction aborted
    for the rest of the test.
    """

    async def override_get_db() -> AsyncGenerator[AsyncSession, None]:
        try:
            yield db_session
            await db_session.commit()
        except Exception:
            await db_session.rollback()
            raise

    app.dependency_overrides[get_db] = override_get_db
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://test") as ac:
            yield ac
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest_asyncio.fixture
async def super_admin(db_session: AsyncSession) -> User:
    """Seeds a platform SUPER_ADMIN directly, mirroring `app/cli.py` — there
    is no HTTP path that can create one (that's the point; see
    app/cli.py's module docstring). Email/password are the module-level
    `SUPER_ADMIN_EMAIL`/`SUPER_ADMIN_PASSWORD` constants above.
    """
    async with rls_bypass(db_session):
        role = await db_session.scalar(
            select(Role).where(Role.organization_id.is_(None), Role.name == "SUPER_ADMIN")
        )
        assert role is not None, "SUPER_ADMIN system role must be seeded by migrations"

        user = User(
            organization_id=None,
            email=SUPER_ADMIN_EMAIL,
            hashed_password=hash_password(SUPER_ADMIN_PASSWORD),
            full_name="Platform Admin",
        )
        db_session.add(user)
        await db_session.flush()
        db_session.add(UserRole(user_id=user.id, role_id=role.id))
        await db_session.flush()

    return user


def make_minimal_pdf(text: str) -> bytes:
    """A hand-built, structurally valid single-page PDF containing `text` —
    used wherever a test needs a resume upload that real extraction
    (app/integrations/ai/extraction.py, pypdf-backed) can actually read.
    Not a fixture-library dependency; PDF's object/xref format is simple
    enough to construct directly for this one test need.
    """
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> "
        b"/MediaBox [0 0 612 792] /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    stream = f"BT /F1 18 Tf 72 720 Td ({text}) Tj ET".encode()
    objects.append(
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream"
    )

    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for i, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref_offset = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for offset in offsets[1:]:
        out += f"{offset:010d} 00000 n \n".encode()
    out += b"trailer\n<< /Size " + str(len(objects) + 1).encode() + b" /Root 1 0 R >>\n"
    out += b"startxref\n" + str(xref_offset).encode() + b"\n%%EOF"
    return bytes(out)


async def login(client: AsyncClient, *, email: str, password: str) -> dict:
    """Logs in via the real endpoint and returns the parsed JSON body.
    `httpx.AsyncClient` persists cookies across calls on the same instance,
    so the refresh-token cookie this sets is automatically sent by any
    later `client.post("/api/v1/recruiter/auth/refresh", ...)` in the same
    test — no manual cookie plumbing needed.
    """
    response = await client.post(
        "/api/v1/recruiter/auth/login", json={"email": email, "password": password}
    )
    assert response.status_code == 200, response.text
    return response.json()
