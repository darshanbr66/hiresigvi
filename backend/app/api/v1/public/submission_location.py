"""The optional `location_*` form fields of the public submit endpoints
(careers-site and campus-drive apply flow, recruitment programs), as one
dependency. See docs/security.md § 6b."""

from fastapi import Form
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError

from app.models.application import ApplicationLocationSource
from app.schemas.application_location import SubmissionLocationInput


def _without_input(exc: ValidationError) -> list[dict[str, object]]:
    # Pydantic puts the rejected value under "input"; it must not travel on
    # into logs or responses.
    return [
        {key: value for key, value in error.items() if key not in ("input", "ctx")}
        for error in exc.errors(include_url=False)
    ]


def submission_location_form(
    location_source: ApplicationLocationSource | None = Form(default=None),
    location_city: str | None = Form(default=None, max_length=200),
) -> SubmissionLocationInput | None:
    """All absent = nothing reported (an older client): nothing is recorded.
    Malformed values are a 422, since a real browser never sends them.
    Coordinates are not accepted: any coordinate field a client sends is
    ignored, never read."""
    if location_source is None:
        if location_city is not None:
            raise RequestValidationError(
                [
                    {
                        "type": "missing",
                        "loc": ("body", "location_source"),
                        "msg": "location_source is required with a city.",
                    }
                ]
            )
        return None
    try:
        return SubmissionLocationInput(source=location_source, city=location_city)
    except ValidationError as exc:
        raise RequestValidationError(_without_input(exc)) from None
