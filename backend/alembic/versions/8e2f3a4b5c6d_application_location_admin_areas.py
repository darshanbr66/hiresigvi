"""Submission location: administrative areas only, no coordinates.

Revision ID: 8e2f3a4b5c6d
Revises: 7c1d2e3f4a5b
Create Date: 2026-12-15

Corrects 7c1d2e3f4a5b, which stored the shared coordinates. That revision is
already applied on development databases, so it is left as it is and
corrected here, in a revision every database runs. Fresh installs run both.

Upgrade (no table is dropped or recreated; every row is kept):

- Drops `submission_latitude`, `submission_longitude`,
  `submission_location_accuracy_m` and their five check constraints. The
  coordinates are now used in memory for one reverse-geocoding call and
  never stored (docs/security.md § 6b).
- Renames `submission_region` to `submission_state` and adds
  `submission_taluk` and `submission_district` (varchar(120), nullable).
- Rebuilds the `application_location_source` enum as BROWSER_GPS /
  PERMISSION_DENIED / UNAVAILABLE / NOT_SHARED / GEOCODING_FAILED. It is
  rebuilt rather than altered so that the new value can be used in the same
  transaction. Existing BROWSER_GEOLOCATION rows become BROWSER_GPS when a
  place was resolved and GEOCODING_FAILED otherwise. Other values are kept.
- Adds `ck_applications_submission_place_matches_source`: a place exists
  exactly when the source is BROWSER_GPS.
- Removes the `application.location.read` permission and its grants. It
  existed only to read the coordinates, and nothing else uses it.

No index: nothing filters or sorts by these columns. They stay on
`applications`, whose tenant RLS policy covers them.

Downgrade restores 7c1d2e3f4a5b's shape. The coordinates are gone, and
7c1d2e3f4a5b required them for a resolved place, so BROWSER_GPS and
GEOCODING_FAILED rows are reset to "not recorded" (all location columns
NULL). Taluk and district are dropped.
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "8e2f3a4b5c6d"
down_revision: str | None = "7c1d2e3f4a5b"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ENUM = "application_location_source"
_TEMP_ENUM = "application_location_source_new"
_NEW_VALUES = ("BROWSER_GPS", "PERMISSION_DENIED", "UNAVAILABLE", "NOT_SHARED", "GEOCODING_FAILED")
_OLD_VALUES = ("BROWSER_GEOLOCATION", "PERMISSION_DENIED", "UNAVAILABLE", "NOT_SHARED")

_PERMISSION = "application.location.read"
_PERMISSION_DESCRIPTION = "View the precise coordinates an application was submitted from."

_PLACE_CONSTRAINT = "ck_applications_submission_place_matches_source"
_PLACE_CONDITION = (
    "(submission_location_source IS NOT NULL "
    "AND submission_location_source = 'BROWSER_GPS') = "
    "(submission_city IS NOT NULL OR submission_taluk IS NOT NULL "
    "OR submission_district IS NOT NULL OR submission_state IS NOT NULL "
    "OR submission_country IS NOT NULL)"
)

#: 7c1d2e3f4a5b's constraints, restored by downgrade.
_OLD_CONSTRAINTS = {
    "ck_applications_submission_coordinates_paired": (
        "(submission_latitude IS NULL) = (submission_longitude IS NULL)"
    ),
    "ck_applications_submission_coordinates_source": (
        "(submission_latitude IS NOT NULL) = "
        "(submission_location_source IS NOT NULL "
        "AND submission_location_source = 'BROWSER_GEOLOCATION')"
    ),
    "ck_applications_submission_coordinates_range": (
        "submission_latitude IS NULL OR (submission_latitude BETWEEN -90 AND 90 "
        "AND submission_longitude BETWEEN -180 AND 180)"
    ),
    "ck_applications_submission_accuracy_range": (
        "submission_location_accuracy_m IS NULL OR (submission_latitude IS NOT NULL "
        "AND submission_location_accuracy_m >= 0)"
    ),
    "ck_applications_submission_place_needs_coordinates": (
        "submission_latitude IS NOT NULL OR (submission_city IS NULL "
        "AND submission_region IS NULL AND submission_country IS NULL)"
    ),
}


def _swap_enum(values: tuple[str, ...], using: str) -> None:
    """Moves `applications.submission_location_source` to a freshly built
    enum with `values`, converting each row with the SQL `using` (over the
    old value as text), then gives the new type the canonical name."""
    postgresql.ENUM(*values, name=_TEMP_ENUM).create(op.get_bind(), checkfirst=False)
    op.execute(
        f"ALTER TABLE applications ALTER COLUMN submission_location_source "
        f"TYPE {_TEMP_ENUM} USING ({using})::{_TEMP_ENUM}"
    )
    op.execute(f"DROP TYPE {_ENUM}")
    op.execute(f"ALTER TYPE {_TEMP_ENUM} RENAME TO {_ENUM}")


def upgrade() -> None:
    for name in _OLD_CONSTRAINTS:
        op.drop_constraint(op.f(name), "applications", type_="check")
    for column in (
        "submission_location_accuracy_m",
        "submission_longitude",
        "submission_latitude",
    ):
        op.drop_column("applications", column)
    op.alter_column("applications", "submission_region", new_column_name="submission_state")
    op.add_column("applications", sa.Column("submission_taluk", sa.String(120), nullable=True))
    op.add_column("applications", sa.Column("submission_district", sa.String(120), nullable=True))

    _swap_enum(
        _NEW_VALUES,
        "CASE WHEN submission_location_source::text = 'BROWSER_GEOLOCATION' THEN "
        "CASE WHEN submission_city IS NULL AND submission_state IS NULL "
        "AND submission_country IS NULL THEN 'GEOCODING_FAILED' ELSE 'BROWSER_GPS' END "
        "ELSE submission_location_source::text END",
    )
    op.create_check_constraint(op.f(_PLACE_CONSTRAINT), "applications", _PLACE_CONDITION)

    bind = op.get_bind()
    bind.execute(
        sa.text(
            "DELETE FROM role_permissions WHERE permission_id IN "
            "(SELECT id FROM permissions WHERE code = :code)"
        ),
        {"code": _PERMISSION},
    )
    bind.execute(sa.text("DELETE FROM permissions WHERE code = :code"), {"code": _PERMISSION})


def downgrade() -> None:
    bind = op.get_bind()
    op.drop_constraint(op.f(_PLACE_CONSTRAINT), "applications", type_="check")
    # No coordinates to restore: a resolved or failed lookup becomes "not
    # recorded", which 7c1d2e3f4a5b's constraints allow.
    bind.execute(
        sa.text(
            "UPDATE applications SET submission_location_source = NULL, "
            "submission_location_captured_at = NULL, submission_city = NULL, "
            "submission_state = NULL, submission_country = NULL "
            "WHERE submission_location_source::text IN ('BROWSER_GPS', 'GEOCODING_FAILED')"
        )
    )
    _swap_enum(_OLD_VALUES, "submission_location_source::text")

    op.drop_column("applications", "submission_district")
    op.drop_column("applications", "submission_taluk")
    op.alter_column("applications", "submission_state", new_column_name="submission_region")
    op.add_column("applications", sa.Column("submission_latitude", sa.Numeric(6, 4)))
    op.add_column("applications", sa.Column("submission_longitude", sa.Numeric(7, 4)))
    op.add_column("applications", sa.Column("submission_location_accuracy_m", sa.Integer()))
    for name, condition in _OLD_CONSTRAINTS.items():
        op.create_check_constraint(op.f(name), "applications", condition)

    permission_id = str(uuid.uuid4())
    op.bulk_insert(
        sa.table(
            "permissions",
            sa.column("id", sa.UUID()),
            sa.column("code", sa.String()),
            sa.column("description", sa.Text()),
        ),
        [{"id": permission_id, "code": _PERMISSION, "description": _PERMISSION_DESCRIPTION}],
    )
    rows = [
        {"role_id": role_id, "permission_id": permission_id}
        for (role_id,) in bind.execute(
            sa.text("SELECT id FROM roles WHERE organization_id IS NULL AND name = 'ORG_ADMIN'")
        )
    ]
    if rows:
        op.bulk_insert(
            sa.table(
                "role_permissions",
                sa.column("role_id", sa.UUID()),
                sa.column("permission_id", sa.UUID()),
            ),
            rows,
        )
