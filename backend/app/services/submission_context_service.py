"""Where, and from what kind of device, a self-service application was
submitted (docs/security.md § 6b).

- Location is approximate, from the submitting client's IP address looked
  up in a local database (app/integrations/geo/). It describes where the
  IP is registered or routed, not where the candidate is. The IP itself is
  never stored, logged or returned.
- The client IP is `request.client.host`, which uvicorn has already
  resolved from X-Forwarded-For *only* when the direct peer is a trusted
  proxy (`--forwarded-allow-ips`; nginx overwrites the header). The header
  is never read here, so a caller can't choose the address looked up.
- System information is what the browser reported (User-Agent, client
  hints, screen, language, time zone, CPU cores, memory), validated and
  bounded; it is unverified.
- Nothing here can fail a submission: every problem becomes a status, or
  an omitted field.
"""

import logging
from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv6Address, ip_address

from fastapi import Request

from app.integrations.geo import IpGeolocationError, IpLocation, get_ip_geolocator
from app.models.application import Application, ApplicationLocationStatus
from app.schemas.submission_context import (
    ClientSystemInfo,
    SubmissionSystemInfo,
    parse_client_system_info,
)
from app.services.user_agent_parser import parse_user_agent

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SubmissionContext:
    """What is recorded on the new application. Holds no IP address."""

    location_status: ApplicationLocationStatus
    location: IpLocation | None
    system_info: SubmissionSystemInfo = field(default_factory=SubmissionSystemInfo)


def client_ip(request: Request) -> IPv4Address | IPv6Address | None:
    """The submitting client's public IP address, or None when there is
    none to look up (no peer, or a private, loopback, link-local, reserved
    or otherwise non-global address — e.g. a proxy that isn't trusted, or
    local development)."""
    host = request.client.host if request.client else None
    if not host:
        return None
    try:
        address = ip_address(host)
    except ValueError:
        return None
    if isinstance(address, IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return address if address.is_global else None


def _address_kind(request: Request) -> str:
    """Why there is no public address, as a category for diagnostics:
    never the address itself."""
    host = request.client.host if request.client else None
    if not host:
        return "no_peer"
    try:
        address = ip_address(host)
    except ValueError:
        return "unparseable"
    if isinstance(address, IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    for kind in ("loopback", "private", "link_local", "multicast", "reserved", "unspecified"):
        if getattr(address, f"is_{kind}"):
            return kind
    return "non_global"


def _locate(
    request: Request,
) -> tuple[ApplicationLocationStatus, IpLocation | None]:
    address = client_ip(request)
    if address is None:
        # Expected in local development (the browser and API on one
        # machine: loopback) and behind a proxy that isn't trusted
        # (--forwarded-allow-ips): the proxy's private address is seen.
        logger.info(
            "Submission location not looked up: no public client IP",
            extra={"extra_fields": {"address_kind": _address_kind(request)}},
        )
        return ApplicationLocationStatus.NO_CLIENT_IP, None
    geolocator = get_ip_geolocator()
    if geolocator is None:
        logger.warning(
            "Submission location not looked up: IP_GEOLOCATION_DB_PATH is not set",
        )
        return ApplicationLocationStatus.UNAVAILABLE, None
    try:
        location = geolocator.lookup(address)
    except IpGeolocationError as exc:
        # The reason only: never the address.
        logger.warning(
            "IP geolocation unavailable; location not recorded",
            extra={"extra_fields": {"reason": str(exc)}},
        )
        return ApplicationLocationStatus.UNAVAILABLE, None
    except Exception as exc:  # a provider bug must not fail a submission
        logger.warning(
            "IP geolocation failed unexpectedly; location not recorded",
            extra={"extra_fields": {"error_type": type(exc).__name__}},
        )
        return ApplicationLocationStatus.UNAVAILABLE, None
    if location is None or location.is_empty:
        logger.info(
            "Submission location not found: no record for the client IP",
            extra={"extra_fields": {"ip_version": address.version}},
        )
        return ApplicationLocationStatus.NOT_FOUND, None
    return ApplicationLocationStatus.RESOLVED, location


def _system_info(user_agent: str | None, hints: ClientSystemInfo | None) -> SubmissionSystemInfo:
    parsed = parse_user_agent(user_agent, hints)
    resolution = None
    if hints and hints.screen_width and hints.screen_height:
        resolution = f"{hints.screen_width}x{hints.screen_height}"
    return SubmissionSystemInfo(
        operating_system=parsed.operating_system,
        browser_name=parsed.browser_name,
        browser_version=parsed.browser_version,
        device_type=parsed.device_type,
        screen_resolution=resolution,
        browser_language=hints.language if hints else None,
        timezone=hints.timezone if hints else None,
        cpu_cores=hints.cpu_cores if hints else None,
        device_memory_gb=float(hints.device_memory_gb)
        if hints and hints.device_memory_gb
        else None,
    )


def capture(request: Request, client_info: str | None) -> SubmissionContext:
    """Called by the public submit routes before anything is written. The
    lookup reads a local, memory-mapped file: no network call."""
    status, location = _locate(request)
    hints = parse_client_system_info(client_info)
    return SubmissionContext(
        location_status=status,
        location=location,
        system_info=_system_info(request.headers.get("user-agent"), hints),
    )


def record(application: Application, context: SubmissionContext | None) -> None:
    """None = a submission path without capture: the fields stay NULL
    ("not recorded")."""
    if context is None:
        return
    location = context.location
    application.submission_location_status = context.location_status
    application.submission_city = location.city if location else None
    application.submission_state = location.state if location else None
    application.submission_country = location.country if location else None
    application.submission_latitude = location.latitude if location else None
    application.submission_longitude = location.longitude if location else None
    info = context.system_info.model_dump(exclude_none=True)
    application.submission_system_info = info or None
