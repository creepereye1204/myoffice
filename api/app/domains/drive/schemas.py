from __future__ import annotations

import re

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field, SecretStr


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
