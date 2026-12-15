"""Submission location: the city and its status only.

Revision ID: 9a4b5c6d7e8f
Revises: 8e2f3a4b5c6d
Create Date: 2026-12-15

The candidate's browser now resolves the city itself, through a free
client-side lookup (docs/security.md § 6b). The server no longer
reverse-geocodes anything and never receives coordinates. Only
`submission_location_source` and `submission_city` are needed.
7c1d2e3f4a5b and 8e2f3a4b5c6d are already applied on development databases,
so they are left as they are and corrected here.

Upgrade (the table is not dropped or recreated; every row is kept):

- An application recorded as BROWSER_GPS without a city (only a taluk,
  district, state or country had been resolved) becomes GEOCODING_FAILED.
  BROWSER_GPS now means "city identified".
- Drops `submission_taluk`, `submission_district`, `submission_state`,
  `submission_country` and `submission_location_captured_at` (`applied_at`
  already records when the application was submitted).
- Replaces `ck_applications_submission_place_matches_source` with
  `ck_applications_submission_city_matches_source`: a city exists exactly
  when the source is BROWSER_GPS.

The `application_location_source` enum is unchanged. No index: nothing
filters or sorts by these columns, which stay under `applications`' tenant
RLS policy.

Downgrade re-adds the dropped columns, empty, and restores
8e2f3a4b5c6d's constraint. The dropped values themselves can't be restored.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "9a4b5c6d7e8f"
down_revision: str | None = "8e2f3a4b5c6d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD_CONSTRAINT = "ck_applications_submission_place_matches_source"
_OLD_CONDITION = (
    "(submission_location_source IS NOT NULL "
    "AND submission_location_source = 'BROWSER_GPS') = "
    "(submission_city IS NOT NULL OR submission_taluk IS NOT NULL "
    "OR submission_district IS NOT NULL OR submission_state IS NOT NULL "
    "OR submission_country IS NOT NULL)"
)
_NEW_CONSTRAINT = "ck_applications_submission_city_matches_source"
_NEW_CONDITION = (
    "(submission_location_source IS NOT NULL "
    "AND submission_location_source = 'BROWSER_GPS') = "
    "(submission_city IS NOT NULL)"
)
_DROPPED_PLACE_COLUMNS = (
    "submission_taluk",
    "submission_district",
    "submission_state",
    "submission_country",
)


def upgrade() -> None:
    op.drop_constraint(op.f(_OLD_CONSTRAINT), "applications", type_="check")
    op.execute(
        "UPDATE applications SET submission_location_source = 'GEOCODING_FAILED' "
        "WHERE submission_location_source = 'BROWSER_GPS' AND submission_city IS NULL"
    )
    for column in (*_DROPPED_PLACE_COLUMNS, "submission_location_captured_at"):
        op.drop_column("applications", column)
    op.create_check_constraint(op.f(_NEW_CONSTRAINT), "applications", _NEW_CONDITION)


def downgrade() -> None:
    op.drop_constraint(op.f(_NEW_CONSTRAINT), "applications", type_="check")
    op.add_column(
        "applications",
        sa.Column("submission_location_captured_at", sa.DateTime(timezone=True), nullable=True),
    )
    for column in _DROPPED_PLACE_COLUMNS:
        op.add_column("applications", sa.Column(column, sa.String(120), nullable=True))
    op.create_check_constraint(op.f(_OLD_CONSTRAINT), "applications", _OLD_CONDITION)
