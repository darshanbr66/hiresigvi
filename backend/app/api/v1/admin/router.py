from fastapi import APIRouter

from app.api.v1.admin.account import router as account_router
from app.api.v1.admin.organizations import router as organizations_router

router = APIRouter(prefix="/admin")
router.include_router(organizations_router)
router.include_router(account_router)
