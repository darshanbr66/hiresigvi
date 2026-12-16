"""Submission location (approximate, from the client IP) and system
information (app/services/submission_context_service.py,
docs/security.md § 6b).

Real HTTP, database (RLS included) and apply flows. Stand-ins: the
education AI (`FakeEducationAI`, as in tests/test_apply_flow.py) and, for
the flow tests, the IP geolocator, so tests don't depend on the ~120 MB
database file. The DB-IP adapter is tested on its record format and,
when the file is present locally, against the real database.
"""

import importlib.util
import json
import logging
from collections.abc import AsyncIterator, Callable
from decimal import Decimal
from ipaddress import IPv4Address, IPv6Address, ip_address
from pathlib import Path
from typing import Any

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from starlette.requests import Request
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.db.rls import rls_bypass
from app.integrations.geo import DbIpLiteGeolocator, IpGeolocationError, IpLocation
from app.integrations.geo.dbip import location_from_record
from app.main import app
from app.models.application import Application, ApplicationLocationStatus
from app.models.candidate import Candidate
from app.models.user import User
from app.schemas.submission_context import parse_client_system_info
from app.services import application_draft_service, submission_context_service
from app.services.education import job_qualification_service
from app.services.user_agent_parser import parse_user_agent
from tests.conftest import make_minimal_pdf
from tests.org_setup import bootstrap_org
from tests.public_apply import _verify_email_at, profile_form
from tests.test_apply_flow import FakeEducationAI, _save_education, _setup, _start, _upload
from tests.test_programs import _public, _published, declaration

PUBLIC_IP = "49.204.10.10"
CHROME_WINDOWS = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
CLIENT_INFO = {
    "screen_width": 1920,
    "screen_height": 1080,
    "language": "en-IN",
    "timezone": "Asia/Kolkata",
    "cpu_cores": 8,
    "device_memory_gb": 8,
    "touch_points": 0,
    "ua_platform": "Windows",
    "ua_platform_version": "15.0.0",
    "ua_mobile": False,
    "ua_brands": [
        {"brand": "Not_A Brand", "version": "24.0.0.0"},
        {"brand": "Google Chrome", "version": "131.0.6778.86"},
        {"brand": "Chromium", "version": "131.0.6778.86"},
    ],
}
MYSURU = IpLocation(
    city="Mysuru",
    state="Karnataka",
    country="India",
    latitude=Decimal("12.2958"),
    longitude=Decimal("76.6394"),
)


class FakeGeolocator:
    name = "fake"

    def __init__(self, result: IpLocation | None | Exception = MYSURU) -> None:
        self.result = result
        self.calls: list[str] = []

    def lookup(self, ip: IPv4Address | IPv6Address) -> IpLocation | None:
        self.calls.append(str(ip))
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


@pytest.fixture
def education_ai(monkeypatch: pytest.MonkeyPatch) -> FakeEducationAI:
    fake = FakeEducationAI()
    monkeypatch.setattr(job_qualification_service, "get_education_ai_provider", lambda: fake)
    monkeypatch.setattr(application_draft_service, "get_education_ai_provider", lambda: fake)
    return fake


@pytest.fixture
def geolocator(monkeypatch: pytest.MonkeyPatch) -> FakeGeolocator:
    fake = FakeGeolocator()
    monkeypatch.setattr(submission_context_service, "get_ip_geolocator", lambda: fake)
    return fake


@pytest.fixture
async def client_at(client: AsyncClient) -> AsyncIterator[Callable[..., AsyncClient]]:
    """Clients whose TCP peer is `peer`, optionally behind uvicorn's real
    proxy-header middleware trusting `trusted` (the production setup:
    `--proxy-headers --forwarded-allow-ips 127.0.0.1`). `client` keeps the
    test's database override installed."""
    opened: list[AsyncClient] = []

    def make(peer: str, *, trusted: str | None = None) -> AsyncClient:
        asgi: Any = ProxyHeadersMiddleware(app, trusted_hosts=trusted) if trusted else app
        made = AsyncClient(
            transport=ASGITransport(app=asgi, client=(peer, 50_000)), base_url="http://test"
        )
        opened.append(made)
        return made

    yield make
    for made in opened:
        await made.aclose()


async def _ready(client: AsyncClient, slug: str, email: str) -> tuple[dict, dict]:
    ctx = await _setup(client, slug)
    auth = await _start(client, ctx, email)
    assert (await _save_education(client, ctx, auth)).status_code == 200
    assert (await _upload(client, ctx, auth)).status_code == 200
    return ctx, auth


async def _submit(
    submitter: AsyncClient,
    ctx: dict,
    auth: dict,
    fields: dict[str, str] | None = None,
    headers: dict[str, str] | None = None,
):
    return await submitter.post(
        f"{ctx['base']}/apply",
        data={**auth, **(fields or {})},
        headers=headers or {},
        files={"resume": ("resume.pdf", make_minimal_pdf("Jane. B.Tech CSE."), "application/pdf")},
    )


async def _stored(db_session: AsyncSession, application_id: str) -> Application:
    async with rls_bypass(db_session):
        application = await db_session.get(Application, application_id)
        assert application is not None
        await db_session.refresh(application)
        return application


def _logged(caplog: pytest.LogCaptureFixture) -> str:
    return "\n".join(f"{r.getMessage()} {getattr(r, 'extra_fields', '')}" for r in caplog.records)


async def _recruiter_views(client: AsyncClient, ctx: dict, application_id: str) -> list[dict]:
    listed = await client.get("/api/v1/recruiter/applications", headers=ctx["headers"])
    assert listed.status_code == 200, listed.text
    detail = await client.get(
        f"/api/v1/recruiter/applications/{application_id}", headers=ctx["headers"]
    )
    assert detail.status_code == 200, detail.text
    row = next(item for item in listed.json() if item["id"] == application_id)
    for body in (listed.text, detail.text):
        assert PUBLIC_IP not in body and "49.204" not in body
        assert "client_ip" not in body and '"ip"' not in body
    return [row, detail.json()]


# --- The careers-site apply flow --------------------------------------------------


async def test_location_and_system_info_are_recorded_and_shown_without_the_ip(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    education_ai: FakeEducationAI,
    geolocator: FakeGeolocator,
    db_session: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    ctx, auth = await _ready(client, "ipl-shared", "shared@example.com")
    with caplog.at_level(logging.DEBUG):
        submitted = await _submit(
            client_at(PUBLIC_IP),
            ctx,
            auth,
            {"client_info": json.dumps(CLIENT_INFO)},
            {"User-Agent": CHROME_WINDOWS},
        )
    assert submitted.status_code == 201, submitted.text
    assert geolocator.calls == [PUBLIC_IP]
    application = await _stored(db_session, submitted.json()["id"])

    assert application.submission_location_status == ApplicationLocationStatus.RESOLVED
    assert (application.submission_city, application.submission_state) == ("Mysuru", "Karnataka")
    assert application.submission_country == "India"
    assert application.submission_latitude == Decimal("12.2958")
    assert application.submission_longitude == Decimal("76.6394")
    assert application.submission_system_info == {
        "operating_system": "Windows 11",
        "browser_name": "Chrome",
        "browser_version": "131.0.6778.86",
        "device_type": "desktop",
        "screen_resolution": "1920x1080",
        "browser_language": "en-IN",
        "timezone": "Asia/Kolkata",
        "cpu_cores": 8,
        "device_memory_gb": 8.0,
    }

    # The IP address is stored nowhere on the row, and never logged.
    async with rls_bypass(db_session):
        row_text = await db_session.scalar(
            text("SELECT row_to_json(a)::text FROM applications a WHERE id = :id"),
            {"id": submitted.json()["id"]},
        )
    assert row_text is not None and PUBLIC_IP not in row_text
    assert PUBLIC_IP not in _logged(caplog)

    # The profile's location is the candidate's own answer, untouched.
    async with rls_bypass(db_session):
        candidate = await db_session.get(Candidate, application.candidate_id)
        assert candidate is not None and candidate.location == "Chennai"

    for view in await _recruiter_views(client, ctx, submitted.json()["id"]):
        assert view["submission_location_status"] == "RESOLVED"
        assert (view["submission_city"], view["submission_state"]) == ("Mysuru", "Karnataka")
        assert view["submission_country"] == "India"
        assert (view["submission_latitude"], view["submission_longitude"]) == (12.2958, 76.6394)
        assert view["submission_system_info"]["operating_system"] == "Windows 11"
        assert view["submission_system_info"]["screen_resolution"] == "1920x1080"


@pytest.mark.parametrize(
    ("result", "status", "diagnostic"),
    [
        (None, ApplicationLocationStatus.NOT_FOUND, "no record for the client IP"),
        (
            IpLocation(None, None, None, None, None),
            ApplicationLocationStatus.NOT_FOUND,
            "no record for the client IP",
        ),
        (
            IpGeolocationError("database unavailable"),
            ApplicationLocationStatus.UNAVAILABLE,
            "database unavailable",
        ),
        (RuntimeError("provider bug"), ApplicationLocationStatus.UNAVAILABLE, "RuntimeError"),
    ],
)
async def test_a_failed_lookup_never_blocks_submitting(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    education_ai: FakeEducationAI,
    geolocator: FakeGeolocator,
    db_session: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    result: IpLocation | None | Exception,
    status: ApplicationLocationStatus,
    diagnostic: str,
) -> None:
    geolocator.result = result
    ctx, auth = await _ready(client, "ipl-fail", "fail@example.com")
    with caplog.at_level(logging.DEBUG):
        submitted = await _submit(
            client_at(PUBLIC_IP), ctx, auth, {"client_info": json.dumps(CLIENT_INFO)}
        )
    assert submitted.status_code == 201, submitted.text
    application = await _stored(db_session, submitted.json()["id"])
    assert application.submission_location_status == status
    assert application.submission_city is None and application.submission_latitude is None
    # System information is still recorded.
    assert application.submission_system_info["timezone"] == "Asia/Kolkata"
    # Each failure is diagnosable from the log, which never has the IP.
    assert diagnostic in _logged(caplog)
    assert PUBLIC_IP not in _logged(caplog)


async def test_no_database_configured_records_unavailable(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    education_ai: FakeEducationAI,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(submission_context_service, "get_ip_geolocator", lambda: None)
    ctx, auth = await _ready(client, "ipl-nodb", "nodb@example.com")
    with caplog.at_level(logging.DEBUG):
        submitted = await _submit(client_at(PUBLIC_IP), ctx, auth)
    assert submitted.status_code == 201, submitted.text
    application = await _stored(db_session, submitted.json()["id"])
    assert application.submission_location_status == ApplicationLocationStatus.UNAVAILABLE
    assert "IP_GEOLOCATION_DB_PATH is not set" in _logged(caplog)
    assert PUBLIC_IP not in _logged(caplog)


@pytest.mark.parametrize(
    ("peer", "kind"),
    [
        ("127.0.0.1", "loopback"),
        ("10.1.2.3", "private"),
        ("192.168.0.5", "private"),
        ("::1", "loopback"),
        ("203.0.113.9", "private"),
    ],
)
async def test_no_public_client_ip_is_never_looked_up(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    education_ai: FakeEducationAI,
    geolocator: FakeGeolocator,
    db_session: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    peer: str,
    kind: str,
) -> None:
    ctx, auth = await _ready(client, "ipl-private", "private@example.com")
    # A forged header from an untrusted peer changes nothing.
    with caplog.at_level(logging.DEBUG):
        submitted = await _submit(
            client_at(peer), ctx, auth, headers={"X-Forwarded-For": PUBLIC_IP}
        )
    assert submitted.status_code == 201, submitted.text
    assert geolocator.calls == []
    application = await _stored(db_session, submitted.json()["id"])
    assert application.submission_location_status == ApplicationLocationStatus.NO_CLIENT_IP
    # Why, as a category: never the peer's or the forged address.
    logged = _logged(caplog)
    assert "no public client IP" in logged and f"'address_kind': '{kind}'" in logged
    assert peer not in logged and PUBLIC_IP not in logged


async def test_forwarded_ip_is_used_only_from_a_trusted_proxy(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    education_ai: FakeEducationAI,
    geolocator: FakeGeolocator,
) -> None:
    ctx, auth = await _ready(client, "ipl-proxy", "proxy@example.com")
    # nginx on 127.0.0.1 (trusted) sets X-Forwarded-For to the real peer.
    behind_nginx = client_at("127.0.0.1", trusted="127.0.0.1")
    submitted = await _submit(behind_nginx, ctx, auth, headers={"X-Forwarded-For": PUBLIC_IP})
    assert submitted.status_code == 201, submitted.text
    assert geolocator.calls == [PUBLIC_IP]

    # The same header straight from the internet is ignored: the direct
    # peer is looked up instead.
    ctx2, auth2 = await _ready(client, "ipl-proxy2", "proxy2@example.com")
    direct = client_at("8.8.4.4", trusted="127.0.0.1")
    submitted2 = await _submit(direct, ctx2, auth2, headers={"X-Forwarded-For": PUBLIC_IP})
    assert submitted2.status_code == 201, submitted2.text
    assert geolocator.calls == [PUBLIC_IP, "8.8.4.4"]


@pytest.mark.parametrize(
    "client_info",
    [
        "not json",
        "[1, 2]",
        json.dumps({"screen_width": -5, "timezone": "Mars/Base", "cpu_cores": "many"}),
        "x" * 5000,
    ],
)
async def test_invalid_client_info_is_dropped_and_never_blocks(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    education_ai: FakeEducationAI,
    geolocator: FakeGeolocator,
    db_session: AsyncSession,
    client_info: str,
) -> None:
    ctx, auth = await _ready(client, "ipl-badinfo", "badinfo@example.com")
    submitted = await _submit(
        client_at(PUBLIC_IP),
        ctx,
        auth,
        {"client_info": client_info},
        {"User-Agent": CHROME_WINDOWS},
    )
    assert submitted.status_code == 201, submitted.text
    application = await _stored(db_session, submitted.json()["id"])
    # Only what the server derived from the User-Agent header remains.
    assert application.submission_system_info == {
        "operating_system": "Windows",
        "browser_name": "Chrome",
        "browser_version": "131.0.0.0",
        "device_type": "desktop",
    }


async def test_an_older_client_still_submits_and_its_location_fields_are_ignored(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    geolocator: FakeGeolocator,
    db_session: AsyncSession,
) -> None:
    ctx, auth = await _ready(client, "ipl-legacy", "legacy@example.com")
    submitted = await _submit(
        client,
        ctx,
        auth,
        {"location_source": "BROWSER_GPS", "location_city": "Atlantis", "location_latitude": "1.5"},
    )
    assert submitted.status_code == 201, submitted.text
    application = await _stored(db_session, submitted.json()["id"])
    assert application.submission_city is None
    # The default test client's peer is 127.0.0.1: no public IP.
    assert application.submission_location_status == ApplicationLocationStatus.NO_CLIENT_IP


async def test_submission_details_are_tenant_isolated(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    education_ai: FakeEducationAI,
    geolocator: FakeGeolocator,
) -> None:
    ctx, auth = await _ready(client, "ipl-tenant", "tenant@example.com")
    submitted = await _submit(client_at(PUBLIC_IP), ctx, auth)
    assert submitted.status_code == 201, submitted.text
    application_id = submitted.json()["id"]

    other = await bootstrap_org(client, "ipl-tenant-other")
    detail = await client.get(
        f"/api/v1/recruiter/applications/{application_id}", headers=other["headers"]
    )
    assert detail.status_code == 404
    listed = await client.get("/api/v1/recruiter/applications", headers=other["headers"])
    assert listed.status_code == 200
    assert application_id not in listed.text and "Mysuru" not in listed.text
    anonymous = await client.get(f"/api/v1/recruiter/applications/{application_id}")
    assert anonymous.status_code == 401


async def test_program_applications_record_the_context_too(
    client: AsyncClient,
    client_at: Callable[..., AsyncClient],
    super_admin: User,
    geolocator: FakeGeolocator,
    db_session: AsyncSession,
) -> None:
    ctx = await bootstrap_org(client, "ipl-program")
    program = await _published(client, ctx)
    base = _public(program["id"])
    token = await _verify_email_at(client, base, "prog@example.com")
    applied = await client_at(PUBLIC_IP).post(
        f"{base}/apply",
        data={
            **profile_form("prog@example.com"),
            **declaration(),
            "email_verification_token": token,
            "client_info": json.dumps(CLIENT_INFO),
        },
        headers={"User-Agent": CHROME_WINDOWS},
        files={"resume": ("resume.pdf", make_minimal_pdf("Jane. M.Tech."), "application/pdf")},
    )
    assert applied.status_code == 201, applied.text
    application = await _stored(db_session, applied.json()["id"])
    assert application.submission_location_status == ApplicationLocationStatus.RESOLVED
    assert application.submission_city == "Mysuru"
    assert application.submission_system_info["browser_name"] == "Chrome"


# --- Units: client IP, user agent, client info, DB-IP records ---------------------


def _request(peer: str | None) -> Request:
    return Request(
        {"type": "http", "headers": [], "client": (peer, 1) if peer else None, "method": "POST"}
    )


def test_client_ip_keeps_only_public_addresses() -> None:
    assert str(submission_context_service.client_ip(_request(PUBLIC_IP))) == PUBLIC_IP
    assert str(submission_context_service.client_ip(_request("::ffff:49.204.10.10"))) == PUBLIC_IP
    assert submission_context_service.client_ip(_request("2001:4860:4860::8888")) == ip_address(
        "2001:4860:4860::8888"
    )
    for peer in (
        None,
        "",
        "garbage",
        "127.0.0.1",
        "10.0.0.1",
        "169.254.1.1",
        "fd00::1",
        "100.64.0.1",
    ):
        assert submission_context_service.client_ip(_request(peer)) is None


_SAFARI_MAC = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/18.1 Safari/605.1.15"
)


@pytest.mark.parametrize(
    ("ua", "hints", "expected"),
    [
        (CHROME_WINDOWS, None, ("Windows", "Chrome", "131.0.0.0", "desktop")),
        (
            CHROME_WINDOWS,
            {"ua_platform": "Windows", "ua_platform_version": "10.0.0"},
            ("Windows 10", "Chrome", "131.0.0.0", "desktop"),
        ),
        (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70",
            None,
            ("Windows", "Microsoft Edge", "131.0.2903.70", "desktop"),
        ),
        (
            "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
            None,
            ("Linux", "Firefox", "133.0", "desktop"),
        ),
        (_SAFARI_MAC, None, ("macOS", "Safari", "18.1", "desktop")),
        # iPadOS Safari presents as a Mac; only touch support gives it away.
        (_SAFARI_MAC, {"touch_points": 5}, ("macOS", "Safari", "18.1", "tablet")),
        (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 "
            "(KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
            None,
            ("iOS 18.1", "Safari", "18.1", "mobile"),
        ),
        (
            "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 "
            "(KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
            None,
            ("iPadOS 17.4", "Chrome", "131.0.6778.73", "tablet"),
        ),
        (
            "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/131.0.0.0 Mobile Safari/537.36",
            {"ua_mobile": True},
            ("Android 14", "Chrome", "131.0.0.0", "mobile"),
        ),
        (
            "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) "
            "SamsungBrowser/26.0 Chrome/122.0.0.0 Safari/537.36",
            None,
            ("Android 13", "Samsung Internet", "26.0", "tablet"),
        ),
        ("", None, (None, None, None, None)),
        ("curl/8.5.0", None, (None, None, None, "desktop")),
    ],
)
def test_user_agent_parsing(ua: str, hints: dict | None, expected: tuple) -> None:
    parsed = parse_user_agent(ua, parse_client_system_info(json.dumps(hints)) if hints else None)
    assert (
        parsed.operating_system,
        parsed.browser_name,
        parsed.browser_version,
        parsed.device_type,
    ) == expected


def test_client_info_keeps_valid_fields_and_drops_the_rest() -> None:
    info = parse_client_system_info(
        json.dumps(
            {
                "screen_width": 1366,
                "screen_height": 0,
                "language": "en-IN",
                "timezone": "Not/AZone",
                "cpu_cores": 4,
                "device_memory_gb": "lots",
                "serial_number": "ABC-123",
                "ua_brands": [{"brand": "<script>", "version": "1"}],
            }
        )
    )
    assert info is not None
    assert info.model_dump(exclude_none=True) == {
        "screen_width": 1366,
        "language": "en-IN",
        "cpu_cores": 4,
    }
    assert parse_client_system_info(None) is None
    assert parse_client_system_info("{bad") is None


def test_dbip_record_mapping() -> None:
    record = {
        "city": {"names": {"en": "Uppal Kalan", "de": "x"}},
        "country": {"iso_code": "IN", "names": {"en": "India"}},
        "location": {"latitude": 17.40581234, "longitude": 78.5591},
        "subdivisions": [{"names": {"en": "Telangana"}}],
    }
    assert location_from_record(record) == IpLocation(
        "Uppal Kalan", "Telangana", "India", Decimal("17.4058"), Decimal("78.5591")
    )
    # Country only; no city is invented.
    assert location_from_record({"country": {"names": {"en": "India"}}}) == IpLocation(
        None, None, "India", None, None
    )
    # Out-of-range or partial coordinates are dropped, never stored.
    bad = location_from_record(
        {"country": {"names": {"en": "X"}}, "location": {"latitude": 95, "longitude": 10}}
    )
    assert bad is not None and bad.latitude is None and bad.longitude is None
    assert location_from_record(None) is None
    assert location_from_record({"city": {"names": {"en": 5}}}) is None


def test_missing_database_names_the_file_never_the_address(tmp_path: Path) -> None:
    geolocator = DbIpLiteGeolocator(tmp_path / "missing.mmdb")
    with pytest.raises(IpGeolocationError) as raised:
        geolocator.lookup(ip_address(PUBLIC_IP))
    # The configured path (server configuration) makes a wrong setting
    # obvious; the client address is never in it.
    assert "missing.mmdb" in str(raised.value) and "FileNotFoundError" in str(raised.value)
    assert PUBLIC_IP not in str(raised.value)


_REAL_DB = Path(__file__).resolve().parents[1] / "data" / "dbip-city-lite.mmdb"


@pytest.mark.skipif(not _REAL_DB.exists(), reason="DB-IP City Lite file not downloaded")
def test_real_dbip_lite_database() -> None:
    geolocator = DbIpLiteGeolocator(_REAL_DB)
    google = geolocator.lookup(ip_address("8.8.8.8"))
    assert google is not None and google.country == "United States"
    assert google.latitude is not None and google.longitude is not None
    assert geolocator.lookup(ip_address("10.0.0.1")) is None


# --- Migrations -----------------------------------------------------------------

_VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"
_FIRST = _VERSIONS / "7c1d2e3f4a5b_application_submission_location.py"
_SECOND = _VERSIONS / "8e2f3a4b5c6d_application_location_admin_areas.py"
_THIRD = _VERSIONS / "9a4b5c6d7e8f_application_submission_city_only.py"
_IP = _VERSIONS / "b5c6d7e8f9a0_application_ip_location_system_info.py"

_UNTOUCHED = (
    "id, organization_id, candidate_id, job_id, campus_drive_id, status, source, "
    "applied_at, created_at, updated_at, deleted_at, is_self_service"
)


async def _run_migration(db_connection: AsyncConnection, path: Path, step: str) -> None:
    spec = importlib.util.spec_from_file_location(f"migration_{path.stem}", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    def run(sync_connection: Any) -> None:
        sync_connection.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        try:
            with Operations.context(MigrationContext.configure(sync_connection)):
                getattr(module, step)()
        finally:
            sync_connection.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))

    await db_connection.run_sync(run)


async def _bypass(db_connection: AsyncConnection) -> None:
    await db_connection.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))


async def _columns(db_connection: AsyncConnection) -> dict[str, tuple]:
    rows = await db_connection.execute(
        text(
            "SELECT column_name, udt_name, character_maximum_length, numeric_precision, "
            "numeric_scale FROM information_schema.columns "
            "WHERE table_name = 'applications' AND column_name LIKE 'submission_%'"
        )
    )
    return {row[0]: tuple(row[1:]) for row in rows}


async def _enum_values(db_connection: AsyncConnection, name: str) -> list[str]:
    return list(
        await db_connection.scalars(
            text(
                "SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid "
                "WHERE t.typname = :name ORDER BY e.enumsortorder"
            ),
            {"name": name},
        )
    )


async def _constraint_names(db_connection: AsyncConnection) -> set[str]:
    return set(
        await db_connection.scalars(
            text(
                "SELECT conname FROM pg_constraint WHERE conrelid = 'applications'::regclass "
                "AND conname LIKE '%submission%'"
            )
        )
    )


async def _untouched_checksum(db_connection: AsyncConnection) -> tuple[int, str | None]:
    await _bypass(db_connection)
    count = await db_connection.scalar(text("SELECT count(*) FROM applications"))
    checksum = await db_connection.scalar(
        text(f"SELECT md5(string_agg(row({_UNTOUCHED})::text, '|' ORDER BY id)) FROM applications")
    )
    return int(count or 0), checksum


async def _assert_final_schema(db_connection: AsyncConnection) -> None:
    assert await _columns(db_connection) == {
        "submission_location_status": ("application_location_status", None, None, None),
        "submission_city": ("varchar", 120, None, None),
        "submission_state": ("varchar", 120, None, None),
        "submission_country": ("varchar", 120, None, None),
        "submission_latitude": ("numeric", None, 7, 4),
        "submission_longitude": ("numeric", None, 8, 4),
        "submission_system_info": ("jsonb", None, None, None),
    }
    assert await _enum_values(db_connection, "application_location_status") == [
        "RESOLVED",
        "NOT_FOUND",
        "NO_CLIENT_IP",
        "UNAVAILABLE",
        "LEGACY_BROWSER_GPS",
    ]
    assert await _enum_values(db_connection, "application_location_source") == []
    assert await _constraint_names(db_connection) == {
        "ck_applications_submission_place_requires_status",
        "ck_applications_submission_coordinates_paired",
        "ck_applications_submission_coordinates_valid",
    }


async def test_database_is_at_the_ip_location_schema(db_connection: AsyncConnection) -> None:
    assert (
        await db_connection.scalar(text("SELECT version_num FROM alembic_version"))
        == "b5c6d7e8f9a0"
    )
    await _assert_final_schema(db_connection)


async def test_all_location_migrations_round_trip_and_keep_every_application(
    db_connection: AsyncConnection,
) -> None:
    before = await _untouched_checksum(db_connection)
    for path in (_IP, _THIRD, _SECOND, _FIRST):
        await _run_migration(db_connection, path, "downgrade")
    assert await _columns(db_connection) == {}
    for path in (_FIRST, _SECOND, _THIRD, _IP):
        await _run_migration(db_connection, path, "upgrade")
    await _assert_final_schema(db_connection)
    assert await _untouched_checksum(db_connection) == before


async def test_ip_migration_converts_earlier_rows_and_keeps_them(
    client: AsyncClient,
    super_admin: User,
    education_ai: FakeEducationAI,
    db_connection: AsyncConnection,
) -> None:
    ids = []
    for n in range(3):
        ctx, auth = await _ready(client, f"ipl-migrate-{n}", f"migrate{n}@example.com")
        submitted = await _submit(client, ctx, auth)
        assert submitted.status_code == 201, submitted.text
        ids.append(submitted.json()["id"])

    await _run_migration(db_connection, _IP, "downgrade")
    # As 9a4b5c6d7e8f would have stored them.
    await _bypass(db_connection)
    for application_id, source, city in (
        (ids[0], "BROWSER_GPS", "Mysuru"),
        (ids[1], "NOT_SHARED", None),
        (ids[2], "GEOCODING_FAILED", None),
    ):
        await db_connection.execute(
            text(
                "UPDATE applications SET submission_location_source = :source, "
                "submission_city = :city WHERE id = :id"
            ),
            {"source": source, "city": city, "id": application_id},
        )
    before = await _untouched_checksum(db_connection)

    await _run_migration(db_connection, _IP, "upgrade")
    await _assert_final_schema(db_connection)
    assert await _untouched_checksum(db_connection) == before
    await _bypass(db_connection)
    rows = {
        str(row.id): (row.status, row.submission_city)
        for row in await db_connection.execute(
            text(
                "SELECT id, submission_location_status::text AS status, submission_city "
                "FROM applications WHERE id = ANY(:ids)"
            ),
            {"ids": ids},
        )
    }
    assert rows == {
        ids[0]: ("LEGACY_BROWSER_GPS", "Mysuru"),
        ids[1]: (None, None),
        ids[2]: (None, None),
    }
