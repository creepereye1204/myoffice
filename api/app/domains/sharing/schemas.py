from pydantic import BaseModel


class ShareReq(BaseModel):
    mode: str = "edit"


class GrantReq(BaseModel):
    username: str
    role: str = "edit"
