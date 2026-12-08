from fastapi import APIRouter

from app.api.v1.admin.account import router as account_router
from app.api.v1.admin.control_center import router as control_center_router
from app.api.v1.admin.lifecycle import router as lifecycle_router
from app.api.v1.admin.organizations import router as organizations_router

router = APIRouter(prefix="/admin")
# The control center's fixed paths (/organizations/directory, /by-slug/...)
# are registered before the organization router's /{organization_id} ones.
router.include_router(control_center_router)
router.include_router(lifecycle_router)
router.include_router(organizations_router)
router.include_router(account_router)
