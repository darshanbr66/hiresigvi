"""Bulk resume download: the `application.resume.export` permission.

Revision ID: 1b63956d7ae1
Revises: 5e35764799c7
Create Date: 2026-12-14

Data only — no table or column changes:

- Permission `application.resume.export` ("Download the resumes of many
  applications at once"), granted to the system ORG_ADMIN and RECRUITER
  roles only. HIRING_MANAGER and INTERVIEWER keep `application.read`, and
  with it the single-resume download, but not bulk export.

Downgrade removes the grants and the permission.
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "1b63956d7ae1"
down_revision: str | None = "5e35764799c7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CODE = "application.resume.export"
_DESCRIPTION = "Download the resumes of many applications at once."
_ROLES = ("ORG_ADMIN", "RECRUITER")


def upgrade() -> None:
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
