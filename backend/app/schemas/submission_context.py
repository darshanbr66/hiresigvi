"""What a self-service submission reports about the candidate's browser and
device, and what is stored from it (docs/security.md § 6b).

Everything the client sends is unverified and treated as such. Each field
is bounded and validated; a field that fails is dropped (never guessed),
and invalid metadata never blocks a submission. No identifier that could
single out a device (serials, model names, canvas/audio hashes) is
accepted.
"""

import json
import re
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

MAX_CLIENT_INFO_LENGTH = 4096

_LANGUAGE = re.compile(r"^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,4}$")
_VERSION = re.compile(r"^[0-9]{1,6}(\.[0-9]{1,6}){0,4}$")
_LABEL = re.compile(r"^[A-Za-z0-9 ._;()/-]{1,60}$")


class ClientBrand(BaseModel):
    """One `navigator.userAgentData` brand ("Google Chrome", "131.0.6778.86")."""

    model_config = ConfigDict(extra="ignore")

    brand: str = Field(max_length=60, pattern=_LABEL.pattern)
    version: str = Field(max_length=40, pattern=_VERSION.pattern)


class ClientSystemInfo(BaseModel):
    """Browser-reported values. All optional: browsers differ in what they
    expose (deviceMemory and userAgentData are Chromium-only)."""

    model_config = ConfigDict(extra="ignore")

    screen_width: int | None = Field(default=None, ge=1, le=20_000)
    screen_height: int | None = Field(default=None, ge=1, le=20_000)
    language: str | None = Field(default=None, max_length=35, pattern=_LANGUAGE.pattern)
    timezone: str | None = Field(default=None, max_length=64)
    cpu_cores: int | None = Field(default=None, ge=1, le=1024)
    device_memory_gb: Decimal | None = Field(default=None, gt=0, le=1024, decimal_places=2)
    touch_points: int | None = Field(default=None, ge=0, le=64)
    ua_platform: str | None = Field(default=None, max_length=40, pattern=_LABEL.pattern)
    ua_platform_version: str | None = Field(default=None, max_length=40, pattern=_VERSION.pattern)
    ua_mobile: bool | None = None
    ua_brands: list[ClientBrand] | None = Field(default=None, max_length=10)

    @field_validator("timezone")
    @classmethod
    def _known_zone(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not re.fullmatch(r"[A-Za-z0-9_+\-/]{1,64}", value):
            raise ValueError("not a time zone")
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("unknown time zone") from None
        return value


def parse_client_system_info(raw: str | None) -> ClientSystemInfo | None:
    """The `client_info` form field, leniently: malformed JSON gives None,
    and each invalid field is dropped while the valid ones are kept."""
    if not raw or len(raw) > MAX_CLIENT_INFO_LENGTH:
        return None
    try:
        data: Any = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    for _ in range(len(ClientSystemInfo.model_fields) + 1):
        try:
            return ClientSystemInfo.model_validate(data)
        except ValidationError as exc:
            bad = {str(error["loc"][0]) for error in exc.errors() if error["loc"]}
            if not bad:
                return None
            data = {key: value for key, value in data.items() if key not in bad}
    return None


class SubmissionSystemInfo(BaseModel):
    """What is stored (`applications.submission_system_info`) and shown to
    recruiters. Operating system, browser and device type are derived from
    the User-Agent header and the browser's client hints; the rest is as
    the browser reported it. Every value is optional."""

    model_config = ConfigDict(extra="ignore")

    operating_system: str | None = None
    browser_name: str | None = None
    browser_version: str | None = None
    #: "desktop", "mobile" or "tablet". Browsers don't distinguish a laptop
    #: from a desktop, so both are "desktop".
    device_type: str | None = None
    screen_resolution: str | None = None
    browser_language: str | None = None
    timezone: str | None = None
    cpu_cores: int | None = None
    device_memory_gb: float | None = None
