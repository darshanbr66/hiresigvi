"""DB-IP "IP to City Lite" (https://db-ip.com/db/download/ip-to-city-lite),
read locally from its MMDB file.

- Free, CC BY 4.0: commercial use is allowed with attribution, and every
  page that displays its results links to DB-IP.com ("IP Geolocation by
  DB-IP"), which the recruiter UI does.
- No account, API key or network call: the lookup reads a file on this
  server, so the candidate's IP address never leaves it.
- Updated monthly (deploy/ops step in docs/deployment.md). The Lite edition
  has reduced accuracy: city-level at best, often only the region or
  country, and coordinates near a population centre.
"""

import threading
from decimal import ROUND_HALF_EVEN, Decimal
from ipaddress import IPv4Address, IPv6Address
from pathlib import Path
from typing import Any

import maxminddb

from app.integrations.geo.base import IpGeolocationError, IpLocation

#: Lite coordinates are a point for the area; 4 decimals (~11 m) is more
#: than they carry, so nothing finer is ever stored.
COORDINATE_QUANTUM = Decimal("0.0001")
MAX_NAME_LENGTH = 120


def _name(entry: Any) -> str | None:
    if not isinstance(entry, dict):
        return None
    names = entry.get("names")
    value = names.get("en") if isinstance(names, dict) else None
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split())[:MAX_NAME_LENGTH]
    return cleaned or None


def _coordinate(value: Any, limit: int) -> Decimal | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not -limit <= value <= limit:
        return None
    return Decimal(str(value)).quantize(COORDINATE_QUANTUM, rounding=ROUND_HALF_EVEN)


def location_from_record(record: Any) -> IpLocation | None:
    """Maps a GeoIP2-style City record (DB-IP Lite's format) to IpLocation.
    Malformed parts are dropped rather than guessed."""
    if not isinstance(record, dict):
        return None
    subdivisions = record.get("subdivisions")
    first_subdivision = subdivisions[0] if isinstance(subdivisions, list) and subdivisions else None
    raw_location = record.get("location")
    location: dict[str, Any] = raw_location if isinstance(raw_location, dict) else {}
    latitude = _coordinate(location.get("latitude"), 90)
    longitude = _coordinate(location.get("longitude"), 180)
    if latitude is None or longitude is None:
        latitude = longitude = None
    result = IpLocation(
        city=_name(record.get("city")),
        state=_name(first_subdivision),
        country=_name(record.get("country")),
        latitude=latitude,
        longitude=longitude,
    )
    return None if result.is_empty else result


class DbIpLiteGeolocator:
    name = "dbip-lite"

    def __init__(self, path: Path) -> None:
        self._path = path
        self._reader: maxminddb.Reader | None = None
        self._lock = threading.Lock()

    def _open(self) -> maxminddb.Reader:
        if self._reader is None:
            with self._lock:
                if self._reader is None:
                    try:
                        self._reader = maxminddb.open_database(str(self._path))
                    except (OSError, ValueError, maxminddb.InvalidDatabaseError) as exc:
                        raise IpGeolocationError(
                            f"IP geolocation database unavailable at {self._path}"
                            f" ({type(exc).__name__})"
                        ) from None
        return self._reader

    def lookup(self, ip: IPv4Address | IPv6Address) -> IpLocation | None:
        reader = self._open()
        try:
            record = reader.get(ip)
        except (ValueError, maxminddb.InvalidDatabaseError) as exc:
            raise IpGeolocationError(
                f"IP geolocation lookup failed ({type(exc).__name__})"
            ) from None
        return location_from_record(record)
