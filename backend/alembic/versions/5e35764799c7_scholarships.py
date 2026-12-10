"""Scholarships: an independent module (docs/scholarships.md).

Revision ID: 5e35764799c7
Revises: b9189dc98346
Create Date: 2026-12-10

Additive only — no existing table, column or row changes:

- Enums `scholarship_publication_status`, `scholarship_award_frequency`,
  `scholarship_application_status` (the existing `education_level` enum is
  reused, not recreated).
- Tables `scholarships` and `scholarship_applications`, both tenant-scoped
  with forced row-level security (`app.db.rls.enable_tenant_rls`).
  `scholarship_applications.candidate_id` is ON DELETE RESTRICT on purpose
  (see the model): permanent candidate deletion doesn't handle scholarship
  applications yet.
- Permissions `scholarship.read` (ORG_ADMIN, RECRUITER, HIRING_MANAGER) and
  `scholarship.manage` (ORG_ADMIN, RECRUITER), granted to the system roles.
- `email_verification_purpose` values SCHOLARSHIP_APPLICATION and
  SCHOLARSHIP_STATUS_LINK, so scholarship email codes are isolated from
  job-application codes (existing rows keep CANDIDATE_APPLICATION).
- `notification_type` value SCHOLARSHIP_APPLICATION_RECEIVED (added with IF
  NOT EXISTS, in an autocommit block because the new index's predicate uses
  it) and the partial unique index
  `uq_notifications_scholarship_application`, so one application notifies
  each recipient at most once.

No scholarship rows are created: every organization creates its own.

Downgrade refuses (changing nothing) while any scholarship, scholarship
application or scholarship notification exists — dropping them would lose
data. Otherwise it deletes pending scholarship email codes and removes the
index, permissions, tables and the three enums. The added
`notification_type` and `email_verification_purpose` values stay (Postgres
can't drop an enum value); unused and harmless, and IF NOT EXISTS makes a
re-upgrade a no-op.
"""

import uuid
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.db.rls import disable_tenant_rls, enable_tenant_rls

revision: str = "5e35764799c7"
down_revision: str | None = "b9189dc98346"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ENUMS = {
    "scholarship_publication_status": ("DRAFT", "PUBLISHED", "CLOSED", "ARCHIVED"),
    "scholarship_award_frequency": (
        "ONE_TIME",
        "MONTHLY",
        "QUARTERLY",
        "PER_SEMESTER",
        "ANNUALLY",
    ),
    "scholarship_application_status": (
        "SUBMITTED",
        "UNDER_REVIEW",
        "SHORTLISTED",
        "SELECTED",
        "NOT_SELECTED",
    ),
}

_VERIFICATION_PURPOSES = ("SCHOLARSHIP_APPLICATION", "SCHOLARSHIP_STATUS_LINK")

_PERMISSIONS = (
    ("scholarship.read", "View scholarships and their applications."),
    ("scholarship.manage", "Create, edit, publish and close scholarships; review applications."),
)
_ROLE_PERMISSIONS = {
    "ORG_ADMIN": ("scholarship.read", "scholarship.manage"),
    "RECRUITER": ("scholarship.read", "scholarship.manage"),
    "HIRING_MANAGER": ("scholarship.read",),
}


def _enum(name: str) -> postgresql.ENUM:
    return postgresql.ENUM(*_ENUMS[name], name=name, create_type=False)


def _timestamps() -> list[sa.Column[Any]]:
    return [
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    ]


def _fk(table: str, column: str, target: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{target}.id"], name=op.f(f"fk_{table}_{column}_{target}"), ondelete=ondelete
    )


def _seed_permissions() -> None:
    bind = op.get_bind()
    permission_ids = {code: str(uuid.uuid4()) for code, _ in _PERMISSIONS}
    op.bulk_insert(
        sa.table(
            "permissions",
            sa.column("id", sa.UUID()),
            sa.column("code", sa.String()),
            sa.column("description", sa.Text()),
        ),
        [{"id": permission_ids[c], "code": c, "description": d} for c, d in _PERMISSIONS],
    )
    rows: list[dict[str, Any]] = []
    for role_name, codes in _ROLE_PERMISSIONS.items():
        for (role_id,) in bind.execute(
            sa.text("SELECT id FROM roles WHERE organization_id IS NULL AND name = :name"),
            {"name": role_name},
        ):
            rows.extend({"role_id": role_id, "permission_id": permission_ids[c]} for c in codes)
    if rows:
        op.bulk_insert(
            sa.table(
                "role_permissions",
                sa.column("role_id", sa.UUID()),
                sa.column("permission_id", sa.UUID()),
            ),
            rows,
        )


def upgrade() -> None:
    # The notification index predicate below uses the new value: commit it first.
    with op.get_context().autocommit_block():
        op.execute(
            "ALTER TYPE notification_type "
            "ADD VALUE IF NOT EXISTS 'SCHOLARSHIP_APPLICATION_RECEIVED'"
        )
        # Scholarship email codes get their own verification rows, so they
        # never cancel a job application's code for the same address.
        for purpose in _VERIFICATION_PURPOSES:
            op.execute(f"ALTER TYPE email_verification_purpose ADD VALUE IF NOT EXISTS '{purpose}'")

    bind = op.get_bind()
    for name in _ENUMS:
        _enum(name).create(bind, checkfirst=False)  # fail loudly on a name collision

    t = "scholarships"
    op.create_table(
        t,
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("organization_id", sa.UUID(), nullable=False),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column(
            "eligible_education_levels",
            postgresql.ARRAY(sa.String(length=30)),
            server_default="{}",
            nullable=False,
        ),
        sa.Column(
            "eligible_study_years",
            postgresql.ARRAY(sa.Integer()),
            server_default="{}",
            nullable=False,
        ),
        sa.Column("max_amount", sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column("award_frequency", _enum("scholarship_award_frequency"), nullable=True),
        sa.Column("opens_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closes_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("terms", sa.Text(), nullable=True),
        sa.Column("terms_version", sa.Integer(), server_default="1", nullable=False),
        sa.Column(
            "status",
            _enum("scholarship_publication_status"),
            server_default="DRAFT",
            nullable=False,
        ),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by_user_id", sa.UUID(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "max_amount IS NULL OR max_amount > 0", name=op.f("ck_scholarships_max_amount_positive")
        ),
        sa.CheckConstraint(
            "opens_at IS NULL OR closes_at IS NULL OR closes_at > opens_at",
            name=op.f("ck_scholarships_window_order"),
        ),
        sa.CheckConstraint(
            "terms_version >= 1", name=op.f("ck_scholarships_terms_version_positive")
        ),
        _fk(t, "organization_id", "organizations", "RESTRICT"),
        _fk(t, "created_by_user_id", "users", "SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scholarships")),
    )
    op.create_index(op.f("ix_scholarships_organization_id"), t, ["organization_id"])
    op.create_index("ix_scholarships_organization_id_status", t, ["organization_id", "status"])
    enable_tenant_rls(op, t)

    t = "scholarship_applications"
    op.create_table(
        t,
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("organization_id", sa.UUID(), nullable=False),
        sa.Column("scholarship_id", sa.UUID(), nullable=False),
        sa.Column("candidate_id", sa.UUID(), nullable=False),
        sa.Column(
            "status",
            _enum("scholarship_application_status"),
            server_default="SUBMITTED",
            nullable=False,
        ),
        sa.Column("full_name", sa.Text(), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("phone", sa.String(length=32), nullable=False),
        sa.Column(
            "education_level",
            postgresql.ENUM(name="education_level", create_type=False),
            nullable=False,
        ),
        sa.Column("study_year", sa.Integer(), nullable=False),
        sa.Column("institution_name", sa.String(length=255), nullable=False),
        sa.Column("specialization", sa.String(length=150), nullable=False),
        sa.Column("resume_storage_provider", sa.String(length=50), nullable=False),
        sa.Column("resume_storage_path", sa.String(length=1000), nullable=False),
        sa.Column("resume_filename", sa.String(length=500), nullable=False),
        sa.Column("resume_content_type", sa.String(length=150), nullable=False),
        sa.Column("resume_size_bytes", sa.Integer(), nullable=False),
        sa.Column("terms_version_accepted", sa.Integer(), nullable=False),
        sa.Column("terms_text_accepted", sa.Text(), nullable=False),
        sa.Column("terms_accepted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("email_verified_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("tracking_token_hash", sa.String(length=64), nullable=False),
        sa.Column(
            "submitted_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("status_changed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status_changed_by_user_id", sa.UUID(), nullable=True),
        sa.Column("review_note", sa.Text(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "study_year >= 1 AND study_year <= 10",
            name=op.f("ck_scholarship_applications_study_year_range"),
        ),
        sa.CheckConstraint(
            "resume_size_bytes > 0", name=op.f("ck_scholarship_applications_resume_size_positive")
        ),
        _fk(t, "organization_id", "organizations", "RESTRICT"),
        _fk(t, "scholarship_id", "scholarships", "RESTRICT"),
        _fk(t, "candidate_id", "candidates", "RESTRICT"),
        _fk(t, "status_changed_by_user_id", "users", "SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_scholarship_applications")),
        sa.UniqueConstraint(
            "scholarship_id",
            "candidate_id",
            name="uq_scholarship_applications_scholarship_candidate",
        ),
    )
    op.create_index(op.f("ix_scholarship_applications_organization_id"), t, ["organization_id"])
    op.create_index(
        "ix_scholarship_applications_scholarship_id_status", t, ["scholarship_id", "status"]
    )
    op.create_index("ix_scholarship_applications_candidate_id", t, ["candidate_id"])
    op.create_index(
        "uq_scholarship_applications_tracking_token_hash", t, ["tracking_token_hash"], unique=True
    )
    enable_tenant_rls(op, t)

    op.create_index(
        "uq_notifications_scholarship_application",
        "notifications",
        ["related_entity_id", "recipient_user_id"],
        unique=True,
        postgresql_where=sa.text("type = 'SCHOLARSHIP_APPLICATION_RECEIVED'"),
    )

    _seed_permissions()


def downgrade() -> None:
    # The tables use FORCE ROW LEVEL SECURITY: the check must see every tenant.
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM scholarships)
               OR EXISTS (SELECT 1 FROM scholarship_applications)
               OR EXISTS (
                   SELECT 1 FROM notifications WHERE type = 'SCHOLARSHIP_APPLICATION_RECEIVED'
               )
            THEN
                RAISE EXCEPTION 'Scholarship data exists; downgrading would lose it. '
                    'Remove it deliberately first.';
            END IF;
        END $$;
        """
    )
    # Pending scholarship email codes are transient: removing them loses nothing.
    op.execute(
        "DELETE FROM email_verifications WHERE purpose::text IN "
        "('SCHOLARSHIP_APPLICATION', 'SCHOLARSHIP_STATUS_LINK')"
    )
    op.execute("SET LOCAL app.bypass_rls = 'off'")

    bind = op.get_bind()
    codes = [code for code, _ in _PERMISSIONS]
    bind.execute(
        sa.text(
            "DELETE FROM role_permissions WHERE permission_id IN "
            "(SELECT id FROM permissions WHERE code = ANY(:codes))"
        ),
        {"codes": codes},
    )
    bind.execute(sa.text("DELETE FROM permissions WHERE code = ANY(:codes)"), {"codes": codes})

    op.drop_index("uq_notifications_scholarship_application", table_name="notifications")
    for table in ("scholarship_applications", "scholarships"):
        disable_tenant_rls(op, table)
        op.drop_table(table)
    for name in reversed(list(_ENUMS)):
        _enum(name).drop(bind, checkfirst=False)
