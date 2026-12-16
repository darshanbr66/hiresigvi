"""Operating system, browser and device type from a User-Agent header,
refined by the browser's client hints (`navigator.userAgentData`) when it
sends them. Deliberately small: the common browsers and platforms, and
None for anything unrecognised rather than a guess.

Both inputs come from the client and can be spoofed; the result describes
what the browser said it was, nothing more.
"""

import re
from dataclasses import dataclass

from app.schemas.submission_context import ClientSystemInfo

MAX_USER_AGENT_LENGTH = 512

# Order matters: Edge, Opera and Samsung Internet also say "Chrome", and
# Chrome says "Safari".
_BROWSERS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("Microsoft Edge", re.compile(r"\b(?:Edg|EdgA|EdgiOS)/([\d.]+)")),
    ("Opera", re.compile(r"\b(?:OPR|OPT)/([\d.]+)")),
    ("Samsung Internet", re.compile(r"\bSamsungBrowser/([\d.]+)")),
    ("Firefox", re.compile(r"\b(?:Firefox|FxiOS)/([\d.]+)")),
    ("Chrome", re.compile(r"\b(?:Chrome|CriOS)/([\d.]+)")),
    ("Safari", re.compile(r"\bVersion/([\d.]+).*\bSafari/")),
)
#: Client-hint brand names, mapped to the names above.
_BRANDS = {
    "Microsoft Edge": "Microsoft Edge",
    "Opera": "Opera",
    "Google Chrome": "Chrome",
    "Samsung Internet": "Samsung Internet",
}
_WINDOWS_NT = {"10.0": "Windows", "6.3": "Windows 8.1", "6.2": "Windows 8", "6.1": "Windows 7"}


@dataclass(frozen=True)
class ParsedUserAgent:
    operating_system: str | None
    browser_name: str | None
    browser_version: str | None
    device_type: str | None


def _dotted(version: str, parts: int) -> str:
    return ".".join(version.replace("_", ".").split(".")[:parts])


def _operating_system(ua: str, hints: ClientSystemInfo | None) -> str | None:
    platform = hints.ua_platform if hints else None
    platform_version = hints.ua_platform_version if hints else None
    if platform == "Windows" and platform_version:
        # Client hints are the only way to tell Windows 11 from 10: both
        # send "Windows NT 10.0". Platform version 13+ is Windows 11.
        major = int(platform_version.split(".")[0])
        return "Windows 11" if major >= 13 else "Windows 10" if major >= 1 else "Windows"
    if platform == "macOS" and platform_version:
        return f"macOS {_dotted(platform_version, 2)}"
    if match := re.search(r"Windows NT ([\d.]+)", ua):
        return _WINDOWS_NT.get(match.group(1), "Windows")
    if match := re.search(r"Android ([\d.]+)", ua):
        return f"Android {_dotted(match.group(1), 2)}"
    if "Android" in ua:
        return "Android"
    if match := re.search(r"(iPhone|iPad|iPod).*? OS ([\d_]+)", ua):
        name = "iPadOS" if match.group(1) == "iPad" else "iOS"
        return f"{name} {_dotted(match.group(2), 2)}"
    if "CrOS" in ua:
        return "ChromeOS"
    if "Macintosh" in ua or "Mac OS X" in ua:
        # Browsers freeze the macOS version in the UA (10_15_7), so it is
        # not reported unless client hints gave the real one.
        return "macOS"
    if "Linux" in ua:
        return "Linux"
    return None


def _browser(ua: str, hints: ClientSystemInfo | None) -> tuple[str | None, str | None]:
    if hints and hints.ua_brands:
        for brand in hints.ua_brands:
            name = _BRANDS.get(brand.brand)
            if name:
                return name, brand.version
    for name, pattern in _BROWSERS:
        if match := pattern.search(ua):
            return name, match.group(1)
    return None, None


def _device_type(ua: str, hints: ClientSystemInfo | None) -> str | None:
    if not ua and not hints:
        return None
    if "iPad" in ua or "Tablet" in ua or ("Android" in ua and "Mobile" not in ua):
        return "tablet"
    # iPadOS Safari asks for desktop sites and says "Macintosh"; only a
    # touch screen gives it away.
    if "Macintosh" in ua and hints and (hints.touch_points or 0) > 1:
        return "tablet"
    if (hints and hints.ua_mobile) or re.search(r"Mobi|iPhone|iPod", ua):
        return "mobile"
    return "desktop"


def parse_user_agent(user_agent: str | None, hints: ClientSystemInfo | None) -> ParsedUserAgent:
    ua = (user_agent or "")[:MAX_USER_AGENT_LENGTH]
    name, version = _browser(ua, hints)
    return ParsedUserAgent(
        operating_system=_operating_system(ua, hints),
        browser_name=name,
        browser_version=version,
        device_type=_device_type(ua, hints),
    )
