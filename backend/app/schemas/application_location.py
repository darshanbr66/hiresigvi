import unicodedata

from pydantic import BaseModel, field_validator, model_validator

from app.models.application import ApplicationLocationSource

#: Punctuation real place names use ("St. John's", "Ashby-de-la-Zouch",
#: "Bengaluru (Bangalore)"). Mirrored in the frontend's
#: features/careers/apply/submissionLocation.ts.
_CITY_PUNCTUATION = frozenset(".,'’()-")
MAX_CITY_LENGTH = 120


def _is_city_name(value: str) -> bool:
    """Letters (with their combining marks, so Indic scripts work), digits,
    spaces and _CITY_PUNCTUATION only, with at least one letter."""
    has_letter = False
    for ch in value:
        category = unicodedata.category(ch)
        if category[0] == "L":
            has_letter = True
        elif not (category[0] in "MN" or ch == " " or ch in _CITY_PUNCTUATION):
            return False
    return has_letter


class SubmissionLocationInput(BaseModel):
    """What a self-service apply form reports about where the candidate
    applied from (docs/security.md § 6b). The candidate's browser resolves
    the city itself, so only the outcome and, for BROWSER_GPS, the city
    arrive here. There are no coordinate fields: the server never receives
    coordinates."""

    source: ApplicationLocationSource
    city: str | None = None

    @field_validator("city")
    @classmethod
    def _clean_city(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = " ".join(value.split())
        if not cleaned:
            return None
        if len(cleaned) > MAX_CITY_LENGTH:
            raise ValueError(f"A city name is at most {MAX_CITY_LENGTH} characters.")
        if not _is_city_name(cleaned):
            raise ValueError("That doesn't look like a city name.")
        return cleaned

    @model_validator(mode="after")
    def _city_matches_source(self) -> "SubmissionLocationInput":
        if self.source == ApplicationLocationSource.BROWSER_GPS:
            if self.city is None:
                raise ValueError("A shared location needs the identified city.")
        elif self.city is not None:
            raise ValueError("A city is only accepted with a shared, identified location.")
        return self
