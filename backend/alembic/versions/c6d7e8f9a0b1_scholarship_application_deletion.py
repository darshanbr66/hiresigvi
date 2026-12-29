"""scholarship application deletion

Revision ID: c6d7e8f9a0b1
Revises: b5c6d7e8f9a0
Create Date: 2026-12-24

- `scholarship_applications.deleted_at` / `deleted_by_user_id`: an
  application HR deleted from the applicant lists (docs/scholarships.md
  § 3a). Additive and nullable: every existing application stays listed.
- Permission `scholarship.application_purge` (permanent deletion), granted
  to ORG_ADMIN only.

Downgrade refuses while a deleted application exists: without the column it
would silently reappear in the applicant lists.
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c6d7e8f9a0b1"
down_revision: str | None = "b5c6d7e8f9a0"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "scholarship_applications"
_FK = "fk_scholarship_applications_deleted_by_user_id_users"
_PERMISSION_CODE = "scholarship.application_purge"
_PERMISSION_DESCRIPTION = "Permanently delete scholarship applications."
_GRANTED_TO = ("ORG_ADMIN",)


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(_TABLE, sa.Column("deleted_by_user_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        op.f(_FK), _TABLE, "users", ["deleted_by_user_id"], ["id"], ondelete="SET NULL"
    )

    bind = op.get_bind()
    permission_id = str(uuid.uuid4())
    op.bulk_insert(
        sa.table(
            "permissions",
            sa.column("id", sa.UUID()),
            sa.column("code", sa.String()),
            sa.column("description", sa.Text()),
        ),
        [{"id": permission_id, "code": _PERMISSION_CODE, "description": _PERMISSION_DESCRIPTION}],
    )
    rows = [
        {"role_id": role_id, "permission_id": permission_id}
        for role_name in _GRANTED_TO
        for (role_id,) in bind.execute(
            sa.text("SELECT id FROM roles WHERE organization_id IS NULL AND name = :name"),
            {"name": role_name},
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
    # The table uses FORCE ROW LEVEL SECURITY: the check must see every tenant.
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM scholarship_applications WHERE deleted_at IS NOT NULL) THEN
                RAISE EXCEPTION 'Deleted scholarship applications exist; downgrading would '
                    'list them again. Resolve them deliberately first.';
            END IF;
        END $$;
        """
    )
    op.execute("SET LOCAL app.bypass_rls = 'off'")

    bind = op.get_bind()
    bind.execute(
        sa.text(
            "DELETE FROM role_permissions WHERE permission_id IN "
            "(SELECT id FROM permissions WHERE code = :code)"
        ),
        {"code": _PERMISSION_CODE},
    )
    bind.execute(sa.text("DELETE FROM permissions WHERE code = :code"), {"code": _PERMISSION_CODE})

    op.drop_constraint(op.f(_FK), _TABLE, type_="foreignkey")
    op.drop_column(_TABLE, "deleted_by_user_id")
    op.drop_column(_TABLE, "deleted_at")
