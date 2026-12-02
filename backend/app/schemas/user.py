import uuid
from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class AssignableRole(StrEnum):
    """Roles an ORG_ADMIN may grant to a user within their own organization.

    SUPER_ADMIN is deliberately excluded — it is a platform-level role with
    no organization_id, never assignable through a tenant-scoped endpoint
    (see docs/architecture.md § 4).
    """

    ORG_ADMIN = "ORG_ADMIN"
    RECRUITER = "RECRUITER"
    HIRING_MANAGER = "HIRING_MANAGER"
    INTERVIEWER = "INTERVIEWER"


class UserCreateRequest(BaseModel):
    """`organization_id` is intentionally absent — it is always derived from
    the authenticated caller, never accepted from the client
    (CLAUDE.md § 2, docs/security.md § 2: "Never trust organization_id
    supplied by clients").
    """

    email: EmailStr
    password: str = Field(min_length=10, max_length=128)
    full_name: str = Field(min_length=1, max_length=255)
    role: AssignableRole


class UserUpdateRequest(BaseModel):
    """Team management (deactivate/reactivate/change role) — all optional so
    a single PATCH can change just one aspect. Guarded at the service layer
    (app/services/user_service.py) against self-deactivation and against
    removing the organization's last active ORG_ADMIN."""

    is_active: bool | None = None
    role: AssignableRole | None = None
    reason: str | None = Field(default=None, max_length=1000)


#: The one staff password policy — the same bounds `UserCreateRequest`,
#: `OrganizationCreateRequest` and the `create-superadmin` CLI already enforce.
PASSWORD_MIN_LENGTH = 10
PASSWORD_MAX_LENGTH = 128


class PasswordResetRequest(BaseModel):
    """An administrator sets a new password for another account (OA for a
    team member, SA for an Org Admin). Write-only: the password is hashed
    with Argon2id and never returned, logged or retrievable."""

    new_password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)


class OwnPasswordChangeRequest(BaseModel):
    """A signed-in account changes its own password — the current one is
    required, so a stolen access token alone can't take the account over."""

    current_password: str = Field(min_length=1, max_length=PASSWORD_MAX_LENGTH)
    new_password: str = Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organization_id: uuid.UUID | None
    email: str
    full_name: str
    is_active: bool
    created_at: datetime
    roles: list[str] = Field(default_factory=list)


class CurrentUserResponse(UserResponse):
    """`GET /auth/me` only — the signed-in user plus their organization's
    display name, so the UI can label tenant-scoped screens without
    hardcoding a tenant or making a second request. `None` for a
    SUPER_ADMIN, who belongs to no organization."""

    organization_name: str | None = None
