"""Where a self-service application was submitted from (docs/security.md
§ 6b): the city, and how it was (or wasn't) obtained.

- Recorded per Application, never on the Candidate profile (whose
  `location` is where the candidate says they live).
- The candidate's browser asks for its position only after the candidate
  chooses to share it, and resolves the city itself with a free client-side
  lookup. Only the city reaches the server, so no coordinate is ever
  received, stored, logged or returned here.
- No IP address is used, and there is no IP-based fallback.
"""

from app.models.application import Application
from app.schemas.application_location import SubmissionLocationInput


def record(application: Application, location: SubmissionLocationInput | None) -> None:
    """None = the client reported nothing (an older client, or a submission
    path without location capture): the fields stay NULL ("not
    recorded")."""
    if location is None:
        return
    application.submission_location_source = location.source
    application.submission_city = location.city
