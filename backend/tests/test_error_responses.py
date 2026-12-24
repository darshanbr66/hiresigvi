"""Unexpected server errors answer with the standard envelope, readable
cross-origin, with no internal detail (app/core/middleware.py::
UnhandledErrorMiddleware).

Before the fix, an uncaught exception was answered by Starlette's outermost
ServerErrorMiddleware — outside CORSMiddleware — so the browser couldn't read
the 500 at all and the frontend reported "We couldn't reach the server"; with
`DEBUG=true` the body was a plain-text traceback.

These build their own app (no database, no lifespan): the routes under test
raise before touching anything.
"""

from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

import app.main as main_module
from app.core.exceptions import ServiceUnavailableError, TooManyRequestsError

ORIGIN = "https://careers.example.test"
SECRET = "password=hunter2 at /srv/app/secret.py"


@pytest.fixture
def error_app(monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    settings = main_module.get_settings().model_copy(update={"cors_allow_origins": [ORIGIN]})
    monkeypatch.setattr(main_module, "get_settings", lambda: settings)
    application = main_module.create_app()

    @application.get("/__test/boom")
    async def boom() -> None:
        raise RuntimeError(SECRET)

    @application.post("/__test/boom")
    async def boom_post() -> None:
        raise ValueError(SECRET)

    @application.get("/__test/unavailable")
    async def unavailable() -> None:
        raise ServiceUnavailableError("Email sending isn't configured on this deployment.")

    @application.get("/__test/limited")
    async def limited() -> None:
        raise TooManyRequestsError("Slow down.", retry_after=42)

    @application.get("/__test/limited-untimed")
    async def limited_untimed() -> None:
        raise TooManyRequestsError("Request a new code.", code="otp_locked")

    return application


@pytest_asyncio.fixture
async def error_client(error_app: FastAPI) -> AsyncIterator[AsyncClient]:
    transport = ASGITransport(app=error_app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


def _assert_generic_500(response) -> None:
    assert response.status_code == 500
    assert response.headers["content-type"].startswith("application/json")
    body = response.json()
    assert body["error"]["code"] == "internal_error"
    assert body["error"]["message"] == "An unexpected error occurred."
    assert body["error"]["request_id"]
    for leaked in ("hunter2", "secret.py", "RuntimeError", "ValueError", "Traceback"):
        assert leaked not in response.text


async def test_unhandled_error_is_the_envelope_with_cors(error_client: AsyncClient) -> None:
    response = await error_client.get("/__test/boom", headers={"Origin": ORIGIN})

    _assert_generic_500(response)
    assert response.headers["access-control-allow-origin"] == ORIGIN
    assert response.headers["access-control-allow-credentials"] == "true"
    # The request id travels in the header too, matching the body.
    assert response.headers["x-request-id"] == response.json()["error"]["request_id"]


async def test_unhandled_error_is_logged_once(
    error_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.core.exceptions as exceptions_module

    logged: list[str] = []
    monkeypatch.setattr(
        exceptions_module.logger, "exception", lambda message, **_: logged.append(message)
    )

    response = await error_client.get("/__test/boom", headers={"Origin": ORIGIN})

    assert response.status_code == 500
    assert logged == ["Unhandled exception"]


async def test_unhandled_error_is_fully_handled(error_app: FastAPI) -> None:
    """Answered, not re-raised: re-raising would make uvicorn close the
    keep-alive connection after the 500, so the client's next request on it
    could fail as a network error. A client that raises app exceptions gets
    the response instead."""
    transport = ASGITransport(app=error_app, raise_app_exceptions=True)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        response = await ac.get("/__test/boom")
    _assert_generic_500(response)


async def test_unhandled_error_on_a_mutation_is_the_envelope_with_cors(
    error_client: AsyncClient,
) -> None:
    response = await error_client.post("/__test/boom", json={}, headers={"Origin": ORIGIN})

    _assert_generic_500(response)
    assert response.headers["access-control-allow-origin"] == ORIGIN


async def test_debug_mode_never_answers_with_a_traceback(error_app: FastAPI) -> None:
    error_app.debug = True
    transport = ASGITransport(app=error_app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        response = await ac.get("/__test/boom", headers={"Origin": ORIGIN})

    _assert_generic_500(response)
    assert response.headers["access-control-allow-origin"] == ORIGIN


async def test_unlisted_origin_still_gets_no_cors_grant(error_client: AsyncClient) -> None:
    response = await error_client.get("/__test/boom", headers={"Origin": "https://evil.example"})

    _assert_generic_500(response)
    assert "access-control-allow-origin" not in response.headers


async def test_app_errors_are_unchanged(error_client: AsyncClient) -> None:
    response = await error_client.get("/__test/unavailable", headers={"Origin": ORIGIN})

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "service_unavailable"
    assert response.headers["access-control-allow-origin"] == ORIGIN


async def test_unknown_route_404_is_unchanged(error_client: AsyncClient) -> None:
    response = await error_client.get("/__test/missing", headers={"Origin": ORIGIN})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "http_error"
    assert response.headers["access-control-allow-origin"] == ORIGIN


async def test_rate_limit_sends_retry_after_readable_cross_origin(
    error_client: AsyncClient,
) -> None:
    response = await error_client.get("/__test/limited", headers={"Origin": ORIGIN})

    assert response.status_code == 429
    assert response.headers["retry-after"] == "42"
    assert response.json()["error"]["code"] == "rate_limited"
    # A cross-origin page can only read a header CORS exposes.
    exposed = response.headers["access-control-expose-headers"].lower()
    assert "retry-after" in [h.strip() for h in exposed.split(",")]


async def test_rate_limit_without_a_known_wait_sends_no_retry_after(
    error_client: AsyncClient,
) -> None:
    response = await error_client.get("/__test/limited-untimed", headers={"Origin": ORIGIN})

    assert response.status_code == 429
    assert "retry-after" not in response.headers
    assert response.json()["error"]["code"] == "otp_locked"
