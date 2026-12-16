"""IP geolocation for application submissions (docs/security.md § 6b).

`get_ip_geolocator()` returns the configured provider, or None when
`IP_GEOLOCATION_DB_PATH` is not set (then no location is recorded and
submissions are unaffected)."""

from functools import lru_cache
from pathlib import Path

from app.core.config import get_settings
from app.integrations.geo.base import IpGeolocationError, IpGeolocator, IpLocation
from app.integrations.geo.dbip import DbIpLiteGeolocator

__all__ = [
    "DbIpLiteGeolocator",
    "IpGeolocationError",
    "IpGeolocator",
    "IpLocation",
    "get_ip_geolocator",
]


@lru_cache
def _geolocator_for(path: str) -> IpGeolocator:
    # One reader per process: the database is opened (memory-mapped) once.
    return DbIpLiteGeolocator(Path(path))


def get_ip_geolocator() -> IpGeolocator | None:
    path = get_settings().ip_geolocation_db_path
    if not path or not path.strip():
        return None
    return _geolocator_for(path.strip())
