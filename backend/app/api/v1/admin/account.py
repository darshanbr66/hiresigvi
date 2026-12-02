"""The signed-in platform Super Admin's own account — SUPER_ADMIN only."""

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_super_admin
from app.db.session import get_db
from app.models.user import User
from app.schemas.user import OwnPasswordChangeRequest
from app.services import user_service

router = APIRouter(prefix="/account", tags=["admin-account"])


@router.post("/password", status_code=status.HTTP_204_NO_CONTENT)
async def change_own_password(
    payload: OwnPasswordChangeRequest,
    current_user: User = Depends(get_current_super_admin),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Change the Super Admin's own password. Requires the current password;
    ends every session of the account (sign in again with the new one)."""
    await user_service.change_own_password(
        db,
        user=current_user,
        current_password=payload.current_password,
        new_password=payload.new_password,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
