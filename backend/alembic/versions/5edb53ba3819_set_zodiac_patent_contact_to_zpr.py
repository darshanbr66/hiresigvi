"""Set Zodiac Patent's recruitment contact to zpr@zodiacpatent.com

Revision ID: 5edb53ba3819
Revises: 3a4b5c6d7e8f

Data only — no schema change. `organizations.careers_contact_email` is the
candidate-facing recruitment contact: the careers page shows it, the public
"already applied / already registered" messages use it, and every email
names it as the contact and sets it as Reply-To
(notification_service.contact_email_for). Zodiac Patent's one official
contact and sender address is zpr@zodiacpatent.com (also `EMAIL_FROM`).

Guarded, like 8b9c0d1e2f3a:
* only the careers organization (slug `zodiac-patent`) is touched — no
  other tenant;
* the address changes only when it is unset, still a `@sigvitas.com`
  address (e.g. dbr@sigvitas.com, set through the admin page), or the
  previous default hr@zodiacpatent.com. Any other contact someone has set
  deliberately is kept.

Downgrade puts back hr@zodiacpatent.com only where this migration's value is
still in place — never a Sigvitas address.
"""

from collections.abc import Sequence

from alembic import op
from app.db.rls import BYPASS_SETTING

# revision identifiers, used by Alembic.
revision: str = "5edb53ba3819"
down_revision: str | None = "3a4b5c6d7e8f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ORG_SLUG = "zodiac-patent"
CONTACT_EMAIL = "zpr@zodiacpatent.com"
PREVIOUS_DEFAULT = "hr@zodiacpatent.com"


def upgrade() -> None:
    # `organizations` has FORCE ROW LEVEL SECURITY keyed on its own id; a
    # migration acts on the tenant root row with no tenant context, so it
    # uses the documented bypass for this transaction only.
    op.execute(f"SELECT set_config('{BYPASS_SETTING}', 'on', true)")
    op.execute(
        f"""
        UPDATE organizations
        SET careers_contact_email = '{CONTACT_EMAIL}'
        WHERE slug = '{ORG_SLUG}'
          AND (
            careers_contact_email IS NULL
            OR btrim(careers_contact_email) = ''
            OR lower(btrim(careers_contact_email)) LIKE '%@sigvitas.com'
            OR lower(btrim(careers_contact_email)) = '{PREVIOUS_DEFAULT}'
          )
        """
    )


def downgrade() -> None:
    op.execute(f"SELECT set_config('{BYPASS_SETTING}', 'on', true)")
    op.execute(
        f"""
        UPDATE organizations
        SET careers_contact_email = '{PREVIOUS_DEFAULT}'
        WHERE slug = '{ORG_SLUG}' AND careers_contact_email = '{CONTACT_EMAIL}'
        """
    )
