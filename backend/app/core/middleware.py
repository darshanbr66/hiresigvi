import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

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
