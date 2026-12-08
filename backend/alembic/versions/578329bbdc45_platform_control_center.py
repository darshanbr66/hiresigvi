"""Platform control center: candidate lifecycle, settings, audit, file cleanup.

Revision ID: 578329bbdc45
Revises: 5edb53ba3819

Schema only — creates five new tables and touches no existing row:

- `candidate_lifecycle_identities` — one pseudonymous lifecycle per person
  per organization (HMAC fingerprints, counters, reapply permission). No
  personal data. Tenant RLS.
- `candidate_lifecycle_events` — append-only history: a trigger refuses
  every UPDATE, and every DELETE except inside the retention purge (which
  sets `app.lifecycle_retention_purge = 'on'` for its own transaction).
  Tenant RLS.
- `file_cleanup_tasks` — stored files a deletion could not remove, for a
  safe retry. Tenant RLS.
- `platform_settings` — control-center switches. Tenants may read the
  platform-wide rows and their own; only the RLS bypass may write.
- `platform_audit_events` — platform audit trail. Append-only (UPDATE and
  DELETE always refused); readable and writable only under the RLS bypass.

Existing data: nothing is backfilled or deleted here. A candidate who
already had applications gets their lifecycle identity the first time it is
needed (their next application, their deletion, or a control-center
lookup), seeded from their existing applications; `python -m app.cli
backfill-lifecycle` does the same for a whole organization ahead of time.
Candidates archived by the earlier soft-delete stay exactly as they are —
they are only ever removed by scripts/purge_legacy_soft_deleted.py, run by
hand after review.

Downgrade drops the five tables (and with them all lifecycle history and
platform audit entries) — take a backup first.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.db.rls import BYPASS_SETTING, CURRENT_ORG_SETTING, disable_tenant_rls, enable_tenant_rls

revision: str = "578329bbdc45"
down_revision: str | None = "5edb53ba3819"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

RETENTION_PURGE_SETTING = "app.lifecycle_retention_purge"


def _uuid_pk() -> sa.Column:
    return sa.Column(
        "id",
        postgresql.UUID(as_uuid=True),
        primary_key=True,
        server_default=sa.text("gen_random_uuid()"),
    )


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    ]


def _org_fk(nullable: bool = False, ondelete: str = "RESTRICT") -> sa.Column:
    return sa.Column(
        "organization_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey("organizations.id", ondelete=ondelete),
        nullable=nullable,
    )


def upgrade() -> None:
    # --- candidate_lifecycle_identities ----------------------------------------------
    op.create_table(
        "candidate_lifecycle_identities",
        _uuid_pk(),
        _org_fk(),
        sa.Column("email_fingerprint", sa.String(64), nullable=False),
        sa.Column("phone_fingerprint", sa.String(64), nullable=True),
        sa.Column("fingerprint_key_version", sa.SmallInteger(), server_default="1", nullable=False),
        sa.Column("reference", sa.String(16), nullable=False),
        sa.Column(
            "current_candidate_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("candidates.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("total_applications", sa.Integer(), server_default="0", nullable=False),
        sa.Column("total_deletions", sa.Integer(), server_default="0", nullable=False),
        sa.Column("total_reapplications", sa.Integer(), server_default="0", nullable=False),
        sa.Column(
            "total_reapply_permissions_granted", sa.Integer(), server_default="0", nullable=False
        ),
        sa.Column("reapply_permission", sa.String(16), server_default="NONE", nullable=False),
        sa.Column("first_application_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_application_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_event_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            "total_applications >= 0 AND total_deletions >= 0 AND total_reapplications >= 0 "
            "AND total_reapply_permissions_granted >= 0",
            name="ck_lifecycle_identities_counters_non_negative",
        ),
        sa.CheckConstraint(
            "reapply_permission IN ('NONE', 'PENDING', 'GRANTED', 'REVOKED', 'USED')",
            name="ck_lifecycle_identities_reapply_permission",
        ),
    )
    op.create_index(
        "ix_candidate_lifecycle_identities_organization_id",
        "candidate_lifecycle_identities",
        ["organization_id"],
    )
    op.create_index(
        "uq_lifecycle_identities_org_email_fp",
        "candidate_lifecycle_identities",
        ["organization_id", "email_fingerprint"],
        unique=True,
    )
    op.create_index(
        "ix_lifecycle_identities_org_phone_fp",
        "candidate_lifecycle_identities",
        ["organization_id", "phone_fingerprint"],
    )
    op.create_index(
        "uq_lifecycle_identities_org_reference",
        "candidate_lifecycle_identities",
        ["organization_id", "reference"],
        unique=True,
    )
    op.create_index(
        "ix_lifecycle_identities_org_last_event",
        "candidate_lifecycle_identities",
        ["organization_id", "last_event_at"],
    )
    enable_tenant_rls(op, "candidate_lifecycle_identities")

    # --- candidate_lifecycle_events --------------------------------------------------
    op.create_table(
        "candidate_lifecycle_events",
        _uuid_pk(),
        _org_fk(),
        sa.Column(
            "identity_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("candidate_lifecycle_identities.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("event_type", sa.String(40), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("actor_type", sa.String(16), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("outcome", sa.String(16), server_default="SUCCESS", nullable=False),
        sa.Column("candidate_ref", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("application_ref", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("details", postgresql.JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("idempotency_key", sa.String(200), nullable=True),
        sa.CheckConstraint(
            "event_type IN ('APPLICATION_SUBMITTED', 'REAPPLICATION_SUBMITTED', "
            "'CANDIDATE_DELETED', 'DELETION_FAILED', 'REAPPLY_PERMISSION_GRANTED', "
            "'REAPPLY_PERMISSION_REVOKED', 'REAPPLY_BLOCKED', 'FILE_CLEANUP_FAILED', "
            "'FILE_CLEANUP_RETRIED', 'LIFECYCLE_BACKFILLED')",
            name="ck_lifecycle_events_type",
        ),
        sa.CheckConstraint(
            "actor_type IN ('USER', 'SUPER_ADMIN', 'CANDIDATE', 'SYSTEM')",
            name="ck_lifecycle_events_actor",
        ),
        sa.CheckConstraint("outcome IN ('SUCCESS', 'FAILURE')", name="ck_lifecycle_events_outcome"),
    )
    op.create_index(
        "ix_candidate_lifecycle_events_organization_id",
        "candidate_lifecycle_events",
        ["organization_id"],
    )
    op.create_index(
        "ix_lifecycle_events_org_occurred",
        "candidate_lifecycle_events",
        ["organization_id", "occurred_at"],
    )
    op.create_index(
        "ix_lifecycle_events_identity_occurred",
        "candidate_lifecycle_events",
        ["identity_id", "occurred_at"],
    )
    op.create_index(
        "ix_lifecycle_events_org_type", "candidate_lifecycle_events", ["organization_id", "event_type"]
    )
    op.create_index(
        "uq_lifecycle_events_org_idempotency",
        "candidate_lifecycle_events",
        ["organization_id", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text("idempotency_key IS NOT NULL"),
    )
    enable_tenant_rls(op, "candidate_lifecycle_events")
    op.execute(
        f"""
        CREATE FUNCTION candidate_lifecycle_events_append_only() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            IF TG_OP = 'DELETE'
               AND current_setting('{RETENTION_PURGE_SETTING}', true) = 'on' THEN
                RETURN OLD;
            END IF;
            RAISE EXCEPTION 'candidate_lifecycle_events is append-only (% refused)', TG_OP
                USING ERRCODE = 'insufficient_privilege';
        END;
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER trg_candidate_lifecycle_events_append_only "
        "BEFORE UPDATE OR DELETE ON candidate_lifecycle_events "
        "FOR EACH ROW EXECUTE FUNCTION candidate_lifecycle_events_append_only()"
    )

    # --- file_cleanup_tasks ----------------------------------------------------------
    op.create_table(
        "file_cleanup_tasks",
        _uuid_pk(),
        _org_fk(),
        sa.Column("storage_provider", sa.String(50), nullable=False),
        sa.Column("storage_path", sa.String(500), nullable=False),
        sa.Column("file_kind", sa.String(50), nullable=False),
        sa.Column(
            "identity_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("candidate_lifecycle_identities.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("candidate_ref", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("status", sa.String(16), server_default="PENDING", nullable=False),
        sa.Column("outcome", sa.String(32), nullable=True),
        sa.Column("attempts", sa.Integer(), server_default="1", nullable=False),
        sa.Column("last_error_type", sa.String(100), nullable=True),
        sa.Column("last_attempt_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("status IN ('PENDING', 'RESOLVED')", name="ck_file_cleanup_tasks_status"),
    )
    op.create_index("ix_file_cleanup_tasks_organization_id", "file_cleanup_tasks", ["organization_id"])
    op.create_index("ix_file_cleanup_tasks_status", "file_cleanup_tasks", ["status", "created_at"])
    op.create_index(
        "uq_file_cleanup_tasks_open_file",
        "file_cleanup_tasks",
        ["organization_id", "storage_provider", "storage_path"],
        unique=True,
        postgresql_where=sa.text("status = 'PENDING'"),
    )
    enable_tenant_rls(op, "file_cleanup_tasks")

    # --- platform_settings -----------------------------------------------------------
    op.create_table(
        "platform_settings",
        _uuid_pk(),
        _org_fk(nullable=True, ondelete="CASCADE"),
        sa.Column("key", sa.String(100), nullable=False),
        sa.Column("value", postgresql.JSONB(), nullable=False),
        sa.Column(
            "updated_by_user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        *_timestamps(),
    )
    op.create_index(
        "uq_platform_settings_platform_key",
        "platform_settings",
        ["key"],
        unique=True,
        postgresql_where=sa.text("organization_id IS NULL"),
    )
    op.create_index(
        "uq_platform_settings_org_key",
        "platform_settings",
        ["organization_id", "key"],
        unique=True,
        postgresql_where=sa.text("organization_id IS NOT NULL"),
    )
    bypass = f"current_setting('{BYPASS_SETTING}', true) = 'on'"
    own_org = (
        f"organization_id = NULLIF(current_setting('{CURRENT_ORG_SETTING}', true), '')::uuid"
    )
    op.execute("ALTER TABLE platform_settings ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE platform_settings FORCE ROW LEVEL SECURITY")
    # Permissive policies are OR-ed per command: everyone may read the
    # platform-wide rows and their own organization's; only the bypass writes.
    op.execute(
        "CREATE POLICY settings_read ON platform_settings FOR SELECT "
        f"USING ({bypass} OR organization_id IS NULL OR {own_org})"
    )
    op.execute(
        f"CREATE POLICY settings_admin_write ON platform_settings FOR ALL "
        f"USING ({bypass}) WITH CHECK ({bypass})"
    )

    # --- platform_audit_events -------------------------------------------------------
    op.create_table(
        "platform_audit_events",
        _uuid_pk(),
        sa.Column("occurred_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("actor_email", sa.String(320), nullable=True),
        sa.Column("action", sa.String(80), nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("target_type", sa.String(50), nullable=True),
        sa.Column("target_id", sa.String(100), nullable=True),
        sa.Column("outcome", sa.String(16), server_default="SUCCESS", nullable=False),
        sa.Column("details", postgresql.JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False),
        sa.Column("client_ip", sa.String(64), nullable=True),
    )
    op.create_index("ix_platform_audit_events_occurred", "platform_audit_events", ["occurred_at"])
    op.create_index(
        "ix_platform_audit_events_action", "platform_audit_events", ["action", "occurred_at"]
    )
    op.create_index(
        "ix_platform_audit_events_org", "platform_audit_events", ["organization_id", "occurred_at"]
    )
    op.execute("ALTER TABLE platform_audit_events ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE platform_audit_events FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY platform_only ON platform_audit_events FOR ALL "
        f"USING ({bypass}) WITH CHECK ({bypass})"
    )
    op.execute(
        """
        CREATE FUNCTION platform_audit_events_append_only() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'platform_audit_events is append-only (% refused)', TG_OP
                USING ERRCODE = 'insufficient_privilege';
        END;
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER trg_platform_audit_events_append_only "
        "BEFORE UPDATE OR DELETE ON platform_audit_events "
        "FOR EACH ROW EXECUTE FUNCTION platform_audit_events_append_only()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_platform_audit_events_append_only ON platform_audit_events")
    op.execute("DROP FUNCTION IF EXISTS platform_audit_events_append_only()")
    op.execute("DROP POLICY IF EXISTS platform_only ON platform_audit_events")
    op.drop_table("platform_audit_events")

    op.execute("DROP POLICY IF EXISTS settings_read ON platform_settings")
    op.execute("DROP POLICY IF EXISTS settings_admin_write ON platform_settings")
    op.drop_table("platform_settings")

    disable_tenant_rls(op, "file_cleanup_tasks")
    op.drop_table("file_cleanup_tasks")

    op.execute(
        "DROP TRIGGER IF EXISTS trg_candidate_lifecycle_events_append_only "
        "ON candidate_lifecycle_events"
    )
    op.execute("DROP FUNCTION IF EXISTS candidate_lifecycle_events_append_only()")
    disable_tenant_rls(op, "candidate_lifecycle_events")
    op.drop_table("candidate_lifecycle_events")

    disable_tenant_rls(op, "candidate_lifecycle_identities")
    op.drop_table("candidate_lifecycle_identities")
