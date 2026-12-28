from __future__ import annotations

from typing import Optional

from pydantic import BaseModel


class AdminCreate(BaseModel):
    username: str
    password: str
    name: str
    isAdmin: bool = False


class AdminUserPatch(BaseModel):
    disabled: Optional[bool] = None
    isAdmin: Optional[bool] = None
    password: Optional[str] = None


class Settings(BaseModel):
    signup: bool | None = None
    auto_error_fix: bool | None = None
