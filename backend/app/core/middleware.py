import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.logging import get_logger
from app.core.request_context import set_request_id

logger = get_logger("app.request")

REQUEST_ID_HEADER = "X-Request-ID"


class RequestContextMiddleware(BaseHTTPMiddleware):
    """Assigns/propagates a correlation ID for every request and logs a
    single structured line per request (method, path, status, duration).
    """

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        request_id = request.headers.get(REQUEST_ID_HEADER) or str(uuid.uuid4())
        set_request_id(request_id)

        started_at = time.perf_counter()
        response = await call_next(request)
        duration_ms = round((time.perf_counter() - started_at) * 1000, 2)

        response.headers[REQUEST_ID_HEADER] = request_id
        logger.info(
            "request completed",
            extra={
                "extra_fields": {
                    "method": request.method,
                    "path": request.url.path,
                    "status_code": response.status_code,
                    "duration_ms": duration_ms,
                }
            },
        )
        return response


class UnhandledErrorMiddleware:
    """Turns an exception no handler caught into the standard 500 envelope
    *inside* the CORS layer.

    FastAPI runs an `Exception` handler in Starlette's ServerErrorMiddleware,
    the outermost layer — outside CORSMiddleware. A 500 produced there carries
    no `Access-Control-Allow-Origin`, so a cross-origin browser can't read it
    and reports "failed to fetch", indistinguishable from the API being down.
    With `DEBUG=true` that layer also answers with a plain-text traceback.
    Registered as the innermost middleware, this catches the exception first
    and answers with the same generic `internal_error` envelope (details go to
    the log with the request id), so CORS, the request id header and the
    request log all apply. The `Exception` handler stays registered as the
    fallback for a failure in the middleware stack itself.

    Pure ASGI rather than BaseHTTPMiddleware so the exception reaches it
    unwrapped. The exception is fully handled here — logged once, answered,
    not re-raised. (Re-raising, as Starlette's ServerErrorMiddleware does,
    makes uvicorn close the keep-alive connection after the 500, so the
    client's next request on it can fail as a "network error".) If the
    response had already started when the exception came, there is nothing to
    replace: it re-raises and the server ends the response.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def tracking_send(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception as exc:
            if response_started:
                raise
            from app.core.exceptions import unexpected_error_response

            await unexpected_error_response(exc)(scope, receive, send)


#: What maintenance mode closes: the careers site / apply flow and the staff
#: app. Sign-in stays open (so a platform administrator can reach the control
#: center to switch it off again); `/api/v1/admin/*` and the health probes
#: are never affected.
_MAINTENANCE_PREFIXES = ("/api/v1/public", "/api/v1/recruiter")
_MAINTENANCE_EXEMPT_PREFIXES = ("/api/v1/recruiter/auth",)
MAINTENANCE_MESSAGE = (
    "The platform is temporarily unavailable for scheduled maintenance. Please try again shortly."
)


class MaintenanceModeMiddleware(BaseHTTPMiddleware):
    """503 `maintenance_mode` for the public and staff APIs while the
    control center's "Maintenance mode" switch is on
    (app/core/runtime_settings.py). Reads the in-process snapshot — no
    database query per request."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        from app.core.runtime_settings import MAINTENANCE_MODE, get_platform_flag

        path = request.url.path
        if (
            request.method != "OPTIONS"
            and path.startswith(_MAINTENANCE_PREFIXES)
            and not path.startswith(_MAINTENANCE_EXEMPT_PREFIXES)
            and get_platform_flag(MAINTENANCE_MODE)
        ):
            from app.core.exceptions import _error_body

            return JSONResponse(
                status_code=503,
                content=_error_body("maintenance_mode", MAINTENANCE_MESSAGE),
                headers={"Retry-After": "300"},
            )
        return await call_next(request)
