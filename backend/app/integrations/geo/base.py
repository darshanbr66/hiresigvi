"""IP geolocation behind an interface (CLAUDE.md § 2: providers stay
swappable; domain code never touches a vendor format)."""

from dataclasses import dataclass
from decimal import Decimal
from ipaddress import IPv4Address, IPv6Address
from typing import Protocol


class IpGeolocationError(Exception):
    """The lookup itself failed (database missing, unreadable or corrupt).
    The message never contains the IP address."""


@dataclass(frozen=True)
class IpLocation:
    """Where an IP address is registered/routed, approximately. Coordinates
    are the provider's point for the area (usually near a population
    centre), not anyone's physical position."""

    city: str | None
    state: str | None
    country: str | None
    latitude: Decimal | None
    longitude: Decimal | None

    @property
    def is_empty(self) -> bool:
        return not any((self.city, self.state, self.country)) and self.latitude is None


class IpGeolocator(Protocol):
    name: str

    def lookup(self, ip: IPv4Address | IPv6Address) -> IpLocation | None:
        """None when the address has no record. Raises IpGeolocationError
        when the lookup can't be performed."""
        ...
