"""Staff (User) authentication — login/refresh/logout.

Mirrors the candidate portal's own `/api/v1/candidate/auth/*` convention
(docs/api.md § 2) rather than inventing a separate top-level `/auth`
namespace. SUPER_ADMIN accounts authenticate here too — login is not
"recruiter business data," it's staff auth; the recruiter/admin split is
about authorization on what comes *after* login, not about the login
mechanism itself (see docs/architecture.md § 4).
"""

from fastapi import APIRouter, Cookie, Depends, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import get_settings
from app.core.exceptions import UnauthorizedError
from app.core.security import hash_opaque_token
from app.db.rls import rls_bypass
from app.db.session import get_db
from app.models.organization import Organization
from app.models.user import User, UserRefreshToken
from app.schemas.auth import LoginRequest, TokenResponse
from app.schemas.user import CurrentUserResponse
from app.core.rate_limit import client_key
from app.services import activity_service, auth_service, platform_audit_service, user_service

router = APIRouter(prefix="/auth", tags=["recruiter-auth"])

_REFRESH_COOKIE_NAME = "refresh_token"
_REFRESH_COOKIE_PATH = "/api/v1/recruiter/auth"


def _cookie_attributes() -> dict[str, object]:
    """Cookie flags for the refresh token.

    In production the SPA (Vercel) and this API (Render) are different
    *sites*, so the browser only attaches the cookie to the SPA's
    cross-site `fetch(..., credentials: "include")` when it is
    `SameSite=None` — which browsers only accept together with `Secure`.
    `Strict` (the previous value) silently dropped the cookie on every
    cross-site request, so the silent refresh on page load always failed
    and the user was logged out on refresh. Local development runs
    frontend and API on `localhost` (same site), where `Lax` is enough
    and works over plain http.
    """
    settings = get_settings()
    if settings.is_production:
        return {"secure": True, "samesite": "none"}
    return {"secure": not settings.debug, "samesite": "lax"}


def _set_refresh_cookie(response: Response, raw_token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        key=_REFRESH_COOKIE_NAME,
        value=raw_token,
        max_age=settings.refresh_token_expire_days * 24 * 60 * 60,
        path=_REFRESH_COOKIE_PATH,
        httponly=True,
        **_cookie_attributes(),  # type: ignore[arg-type]
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key=_REFRESH_COOKIE_NAME,
        path=_REFRESH_COOKIE_PATH,
        httponly=True,
        **_cookie_attributes(),  # type: ignore[arg-type]
    )


@router.post("/login", response_model=TokenResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    user = await auth_service.authenticate(
        db, email=payload.email, password=payload.password, client_ip=client_key(request)
    )
    tokens = await auth_service.issue_tokens(db, user)

    if user.organization_id is not None:
        # No tenant context is set on this session yet (that only happens
        # from `get_current_user`, on the *next* request) — this is the
        # same "resolving who a caller is before a tenant is known"
        # bootstrap case app/db/rls.py::rls_bypass documents.
        async with rls_bypass(db):
            await activity_service.record_activity(
                db,
                organization_id=user.organization_id,
                actor=user,
                action="LOGIN",
                entity_type="user",
                entity_id=user.id,
                entity_label=user.email,
                description=f"{user.full_name} logged in.",
            )
    else:
        # A platform administrator: the platform audit trail, not a tenant's.
        await platform_audit_service.record(
            db,
            action="SUPER_ADMIN_LOGIN",
            actor=user,
            target_type="user",
            target_id=user.id,
            client_ip=client_key(request),
        )

    _set_refresh_cookie(response, tokens.refresh_token)

    return TokenResponse(access_token=tokens.access_token, expires_in=tokens.access_expires_in)


@router.post("/refresh", response_model=TokenResponse)
async def refresh(
    response: Response,
    db: AsyncSession = Depends(get_db),
    refresh_token: str | None = Cookie(default=None, alias=_REFRESH_COOKIE_NAME),
) -> TokenResponse:
    if refresh_token is None:
        raise UnauthorizedError("Refresh token is invalid or expired.")

    _, tokens = await auth_service.rotate_refresh_token(db, refresh_token)

    _set_refresh_cookie(response, tokens.refresh_token)

    return TokenResponse(access_token=tokens.access_token, expires_in=tokens.access_expires_in)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    response: Response,
    db: AsyncSession = Depends(get_db),
    refresh_token: str | None = Cookie(default=None, alias=_REFRESH_COOKIE_NAME),
) -> None:
    if refresh_token is not None:
        async with rls_bypass(db):
            token_row = await db.scalar(
                select(UserRefreshToken).where(
                    UserRefreshToken.token_hash == hash_opaque_token(refresh_token)
                )
            )
            user = await db.get(User, token_row.user_id) if token_row is not None else None

        await auth_service.revoke_refresh_token(db, refresh_token)

        if user is not None and user.organization_id is not None:
            async with rls_bypass(db):
                await activity_service.record_activity(
                    db,
                    organization_id=user.organization_id,
                    actor=user,
                    action="LOGOUT",
                    entity_type="user",
                    entity_id=user.id,
                    entity_label=user.email,
                    description=f"{user.full_name} logged out.",
                )
    _clear_refresh_cookie(response)


@router.get("/me", response_model=CurrentUserResponse)
async def me(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CurrentUserResponse:
    # A SUPER_ADMIN's own user_roles row is only reachable through its own
    # user row, which normal (non-bypass) tenant-scoped RLS on `users`
    # deliberately hides — see app/api/deps.py::get_current_user, which
    # resolves the same principal's identity under an identical bypass for
    # the same reason ("who am I" is a privileged self-lookup, not a
    # tenant-scoped query, per app/db/rls.py::rls_bypass).
    async with rls_bypass(db):
        roles = await user_service.get_user_role_names(db, current_user.id)
    organization = (
        await db.get(Organization, current_user.organization_id)
        if current_user.organization_id is not None
        else None
    )
    return CurrentUserResponse(
        id=current_user.id,
        organization_id=current_user.organization_id,
        email=current_user.email,
        full_name=current_user.full_name,
        is_active=current_user.is_active,
        created_at=current_user.created_at,
        roles=roles,
        organization_name=organization.name if organization is not None else None,
    )
