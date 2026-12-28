from __future__ import annotations

from app.core import config as settings
from app.core.security import workspace
from app.core.storage import ws_usage
from fastapi import APIRouter, Depends

router = APIRouter()


@router.get("/api/workspaces/me")
def ws_info(ws: str = Depends(workspace)):
    used, count = ws_usage(ws)
    return {"used": used, "quota": settings.MAX_WS_BYTES, "files": count, "maxFiles": settings.MAX_FILES,
            "maxFileSize": settings.MAX_FILE_BYTES}
