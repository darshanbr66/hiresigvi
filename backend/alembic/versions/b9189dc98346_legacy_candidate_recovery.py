"""Legacy candidate recovery: archived profiles release their email/mobile.

Revision ID: b9189dc98346
Revises: 578329bbdc45
Create Date: 2026-12-08

Candidates archived by the earlier soft-delete (`deleted_at` set) keep every
row and value. What changes:

- `uq_candidates_org_email` and `uq_candidates_org_phone` become unique among
  *live* profiles only (`WHERE deleted_at IS NULL`). Live profiles are exactly
  as unique as before. An archived profile no longer holds its email/mobile,
  so a person a platform administrator lets back in gets a new live profile —
  the archived one is never revived (its `deleted_at` is never cleared).
- `candidate_lifecycle_identities.legacy_candidate_id` links a lifecycle to the
  archived profile it covers (one per organization; SET NULL if that archived
  profile is ever purged).

No row is updated or deleted. Index rebuilds on `candidates` take a brief
lock (the table is small).

Downgrade restores the original indexes and refuses (changing nothing) if a
live and an archived profile now share an email or mobile number — the old
indexes cannot hold both.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "b9189dc98346"
down_revision: str | None = "578329bbdc45"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index("uq_candidates_org_email", table_name="candidates")
    op.create_index(
        "uq_candidates_org_email",
        "candidates",
        ["organization_id", "email"],
        unique=True,
        postgresql_where=sa.text("deleted_at IS NULL"),
    )
    op.drop_index("uq_candidates_org_phone", table_name="candidates")
    op.create_index(
        "uq_candidates_org_phone",
        "candidates",
        ["organization_id", "phone"],
        unique=True,
        postgresql_where=sa.text("phone IS NOT NULL AND deleted_at IS NULL"),
    )

    op.add_column(
        "candidate_lifecycle_identities",
        sa.Column(
            "legacy_candidate_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("candidates.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index(
        "uq_lifecycle_identities_org_legacy_candidate",
        "candidate_lifecycle_identities",
        ["organization_id", "legacy_candidate_id"],
        unique=True,
        postgresql_where=sa.text("legacy_candidate_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM candidates
                GROUP BY organization_id, email HAVING count(*) > 1
            ) OR EXISTS (
                SELECT 1 FROM candidates WHERE phone IS NOT NULL
                GROUP BY organization_id, phone HAVING count(*) > 1
            ) THEN
                RAISE EXCEPTION 'A recovered legacy candidate shares its email or mobile number '
                    'with their archived profile; the original unique indexes cannot be restored.';
            END IF;
        END $$;
        """
    )
    op.drop_index(
        "uq_lifecycle_identities_org_legacy_candidate", table_name="candidate_lifecycle_identities"
    )
    op.drop_column("candidate_lifecycle_identities", "legacy_candidate_id")

    op.drop_index("uq_candidates_org_phone", table_name="candidates")
    op.create_index(
        "uq_candidates_org_phone",
        "candidates",
        ["organization_id", "phone"],
        unique=True,
        postgresql_where=sa.text("phone IS NOT NULL"),
    )
    op.drop_index("uq_candidates_org_email", table_name="candidates")
    op.create_index(
        "uq_candidates_org_email", "candidates", ["organization_id", "email"], unique=True
    )
