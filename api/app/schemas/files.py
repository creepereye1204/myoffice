from __future__ import annotations

import re
from typing import Optional

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field, SecretStr


class NewFolder(BaseModel):
    name: str
    parent: str | None = None


class FolderPatch(BaseModel):
    name: str | None = None
    parent: str | None = None


class Placement(BaseModel):
    x: int = Field(strict=True, ge=0, le=10000)
    y: int = Field(strict=True, ge=0, le=10000)


class FileFolder(BaseModel):
    folder: str | None


class NewFile(BaseModel):
    type: str
    name: Optional[str] = None


class DriveToken(BaseModel):
    access_token: SecretStr

    def token(self, request: Request) -> str:
        value = self.access_token.get_secret_value()
        if not re.fullmatch(r"[!-~]{1,8192}", value):
            raise HTTPException(400, "Google 드라이브 인증 정보가 올바르지 않습니다")
        request.state.log_private_values.append(value)
        return value


class DriveImport(DriveToken):
    drive_file_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,256}$")


class Access(BaseModel):
    ws: str
    fid: str
    role: str  # owner | edit | view


class ShareReq(BaseModel):
    mode: str = "edit"


class GrantReq(BaseModel):
    username: str
    role: str = "edit"


class Rename(BaseModel):
    name: str


class Convert(BaseModel):
    to: str
