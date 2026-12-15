"""Where a self-service application was submitted from.

Superseded in part by 8e2f3a4b5c6d, which drops the coordinate columns, the
`application.location.read` permission and the BROWSER_GEOLOCATION value,
and adds taluk/district. This revision is kept unchanged because it is
already applied on development databases.

Revision ID: 7c1d2e3f4a5b
Revises: 1b63956d7ae1
Create Date: 2026-12-15

Additive only — every existing row keeps its data and gets NULL in the new
columns ("not recorded"):

- Enum `application_location_source`: BROWSER_GEOLOCATION (the candidate
  chose to share their device location and the browser returned it),
  PERMISSION_DENIED (they chose to share, then refused the browser prompt),
  UNAVAILABLE (they chose to share, but the device/browser could not
  provide a position), NOT_SHARED (they submitted without choosing to
  share).
- Columns on `applications` (not `candidates`: a candidate may apply from
  different places, and this is per-submission evidence, not profile
  data): `submission_location_source`, `submission_latitude` /
  `submission_longitude` (rounded to 4 decimals, about 11 m),
  `submission_location_accuracy_m`, `submission_location_captured_at`, and
  the approximate place `submission_city` / `submission_region` /
  `submission_country` (filled only when reverse geocoding is configured).
- Check constraints: coordinates are both present or both absent, present
  exactly when the source is BROWSER_GEOLOCATION, and within range; a
  place name is never stored without coordinates.
- Permission `application.location.read` ("View the precise coordinates an
  application was submitted from"), granted to the system ORG_ADMIN role
  only. Everyone with `application.read` sees only the source and the
  approximate place.

`applications` already has tenant RLS (organization_id); the new columns are
covered by it. No index: nothing filters or sorts by these columns.

Downgrade drops the grants, the permission, the constraints, the columns and
the enum type.
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "7c1d2e3f4a5b"
down_revision: str | None = "1b63956d7ae1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ENUM_NAME = "application_location_source"
_ENUM_VALUES = ("BROWSER_GEOLOCATION", "PERMISSION_DENIED", "UNAVAILABLE", "NOT_SHARED")
_CODE = "application.location.read"
_DESCRIPTION = "View the precise coordinates an application was submitted from."
_ROLES = ("ORG_ADMIN",)

_CONSTRAINTS = {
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


def upgrade() -> None:
    source_enum = postgresql.ENUM(*_ENUM_VALUES, name=_ENUM_NAME)
    source_enum.create(op.get_bind(), checkfirst=False)
    op.add_column(
        "applications",
        sa.Column(
            "submission_location_source",
            postgresql.ENUM(*_ENUM_VALUES, name=_ENUM_NAME, create_type=False),
            nullable=True,
        ),
    )
    op.add_column("applications", sa.Column("submission_latitude", sa.Numeric(6, 4)))
    op.add_column("applications", sa.Column("submission_longitude", sa.Numeric(7, 4)))
    op.add_column("applications", sa.Column("submission_location_accuracy_m", sa.Integer()))
    op.add_column(
        "applications",
        sa.Column("submission_location_captured_at", sa.DateTime(timezone=True)),
    )
    op.add_column("applications", sa.Column("submission_city", sa.String(120)))
    op.add_column("applications", sa.Column("submission_region", sa.String(120)))
    op.add_column("applications", sa.Column("submission_country", sa.String(120)))
    for name, condition in _CONSTRAINTS.items():
        # op.f: the names above are final — the metadata naming convention
        # (ck_%(table_name)s_...) must not prefix them a second time.
        op.create_check_constraint(op.f(name), "applications", condition)

    bind = op.get_bind()
    permission_id = str(uuid.uuid4())
    op.bulk_insert(
        sa.table(
            "permissions",
            sa.column("id", sa.UUID()),
            sa.column("code", sa.String()),
            sa.column("description", sa.Text()),
        ),
        [{"id": permission_id, "code": _CODE, "description": _DESCRIPTION}],
    )
    rows = [
        {"role_id": role_id, "permission_id": permission_id}
        for (role_id,) in bind.execute(
            sa.text("SELECT id FROM roles WHERE organization_id IS NULL AND name = ANY(:names)"),
            {"names": list(_ROLES)},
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


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(
        sa.text(
            "DELETE FROM role_permissions WHERE permission_id IN "
            "(SELECT id FROM permissions WHERE code = :code)"
        ),
        {"code": _CODE},
    )
    bind.execute(sa.text("DELETE FROM permissions WHERE code = :code"), {"code": _CODE})
    for name in _CONSTRAINTS:
        op.drop_constraint(op.f(name), "applications", type_="check")
    for column in (
        "submission_country",
        "submission_region",
        "submission_city",
        "submission_location_captured_at",
        "submission_location_accuracy_m",
        "submission_longitude",
        "submission_latitude",
        "submission_location_source",
    ):
        op.drop_column("applications", column)
    postgresql.ENUM(name=_ENUM_NAME).drop(op.get_bind(), checkfirst=False)
