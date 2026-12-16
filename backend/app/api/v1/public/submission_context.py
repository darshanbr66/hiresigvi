"""The submission context of the public submit endpoints (careers-site and
campus-drive apply flow, recruitment programs), as one dependency: the
approximate location of the client's IP and the optional `client_info`
form field (docs/security.md § 6b)."""

from fastapi import Form, Request

from app.services import submission_context_service
from app.services.submission_context_service import SubmissionContext


def submission_context(
    request: Request,
    client_info: str | None = Form(default=None),
) -> SubmissionContext:
    """Never fails: an unusable `client_info` (malformed, oversized, wrong
    values) is dropped field by field, and a failed lookup is a status."""
    return submission_context_service.capture(request, client_info)
