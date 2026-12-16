"""Submission location from the client IP, and submission system information.

Revision ID: b5c6d7e8f9a0
Revises: 9a4b5c6d7e8f
Create Date: 2026-12-15

The opt-in browser-location flow is replaced by an automatic, approximate
location from the submitting client's IP address (DB-IP City Lite, looked
up on the server) and the browser's system information (docs/security.md
§ 6b). The earlier migrations stay as applied; this one moves the schema
on without dropping or recreating `applications`:

- `submission_location_source` (enum `application_location_source`)
  becomes `submission_location_status` (enum `application_location_status`:
  RESOLVED / NOT_FOUND / NO_CLIENT_IP / UNAVAILABLE / LEGACY_BROWSER_GPS).
  A row with a browser-resolved city keeps it as LEGACY_BROWSER_GPS. The
  other old outcomes (not shared, denied, unavailable, lookup failed)
  described a flow that no longer exists and become NULL ("not recorded").
- Adds `submission_state`, `submission_country`, `submission_latitude`,
  `submission_longitude` (approximate, IP-derived) and
  `submission_system_info` (JSONB). `submission_city` is kept, values
  included.
- Replaces `ck_applications_submission_city_matches_source` with three
  constraints: a place only with RESOLVED / LEGACY_BROWSER_GPS, and
  coordinates paired, in range and only with RESOLVED.

No index: nothing filters or sorts by these columns. They stay under
`applications`' tenant RLS policy. No IP address column is added.

Downgrade is lossy: the new columns are dropped; LEGACY_BROWSER_GPS rows
go back to BROWSER_GPS with their city, and every other row returns to no
location (the old schema can't hold an IP-derived place).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "b5c6d7e8f9a0"
down_revision: str | None = "9a4b5c6d7e8f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_CONSTRAINT = "ck_applications_submission_city_matches_source"
_OLD_CONDITION = (
    "(submission_location_source IS NOT NULL "
    "AND submission_location_source = 'BROWSER_GPS') = "
    "(submission_city IS NOT NULL)"
)
_OLD_VALUES = ("BROWSER_GPS", "PERMISSION_DENIED", "UNAVAILABLE", "NOT_SHARED", "GEOCODING_FAILED")
_NEW_VALUES = ("RESOLVED", "NOT_FOUND", "NO_CLIENT_IP", "UNAVAILABLE", "LEGACY_BROWSER_GPS")
_NEW_CONSTRAINTS = {
    "ck_applications_submission_place_requires_status": (
        "(submission_city IS NULL AND submission_state IS NULL "
        "AND submission_country IS NULL AND submission_latitude IS NULL) "
        "OR submission_location_status IN ('RESOLVED', 'LEGACY_BROWSER_GPS')"
    ),
    "ck_applications_submission_coordinates_paired": (
        "(submission_latitude IS NULL) = (submission_longitude IS NULL)"
    ),
    "ck_applications_submission_coordinates_valid": (
        "submission_latitude IS NULL OR (submission_latitude BETWEEN -90 AND 90 "
        "AND submission_longitude BETWEEN -180 AND 180 "
        "AND submission_location_status = 'RESOLVED')"
    ),
}


def upgrade() -> None:
    op.drop_constraint(op.f(_OLD_CONSTRAINT), "applications", type_="check")
    status = postgresql.ENUM(*_NEW_VALUES, name="application_location_status")
    status.create(op.get_bind())
    op.add_column(
        "applications",
        sa.Column("submission_location_status", status, nullable=True),
    )
    op.execute(
        "UPDATE applications SET submission_location_status = 'LEGACY_BROWSER_GPS' "
        "WHERE submission_location_source = 'BROWSER_GPS' AND submission_city IS NOT NULL"
    )
    # Every other old outcome: no location recorded.
    op.execute(
        "UPDATE applications SET submission_city = NULL "
        "WHERE submission_location_status IS NULL AND submission_city IS NOT NULL"
    )
    op.drop_column("applications", "submission_location_source")
    postgresql.ENUM(name="application_location_source").drop(op.get_bind())

    op.add_column("applications", sa.Column("submission_state", sa.String(120), nullable=True))
    op.add_column("applications", sa.Column("submission_country", sa.String(120), nullable=True))
    op.add_column("applications", sa.Column("submission_latitude", sa.Numeric(7, 4), nullable=True))
    op.add_column(
        "applications", sa.Column("submission_longitude", sa.Numeric(8, 4), nullable=True)
    )
    op.add_column(
        "applications",
        sa.Column("submission_system_info", postgresql.JSONB(), nullable=True),
    )
    for name, condition in _NEW_CONSTRAINTS.items():
        op.create_check_constraint(op.f(name), "applications", condition)


def downgrade() -> None:
    for name in _NEW_CONSTRAINTS:
        op.drop_constraint(op.f(name), "applications", type_="check")
    for column in (
        "submission_system_info",
        "submission_longitude",
        "submission_latitude",
        "submission_country",
        "submission_state",
    ):
        op.drop_column("applications", column)

    source = postgresql.ENUM(*_OLD_VALUES, name="application_location_source")
    source.create(op.get_bind())
    op.add_column("applications", sa.Column("submission_location_source", source, nullable=True))
    op.execute(
        "UPDATE applications SET submission_location_source = 'BROWSER_GPS' "
        "WHERE submission_location_status = 'LEGACY_BROWSER_GPS'"
    )
    op.execute(
        "UPDATE applications SET submission_city = NULL "
        "WHERE submission_location_source IS NULL AND submission_city IS NOT NULL"
    )
    op.drop_column("applications", "submission_location_status")
    postgresql.ENUM(name="application_location_status").drop(op.get_bind())
    op.create_check_constraint(op.f(_OLD_CONSTRAINT), "applications", _OLD_CONDITION)
