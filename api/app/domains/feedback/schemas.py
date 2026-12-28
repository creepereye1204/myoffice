from __future__ import annotations

import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

FeedbackKind = Literal["bug", "suggestion", "other"]
FeedbackStatus = Literal["new", "read", "done"]


class FeedbackError(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["js", "promise", "api", "toast", "editor"]
    message: str = Field(min_length=1, max_length=500)


class Feedback(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: FeedbackKind
    message: str = Field(min_length=5, max_length=2000)
    email: str | None = Field(default=None, max_length=254)
    page: Literal["home", "edit", "login", "admin", "other"]
    file_type: Literal["docx", "doc", "odt", "rtf", "txt", "xlsx", "xls", "ods", "csv",
                       "pptx", "ppt", "odp", "hwp", "hwpx", "pdf"] | None = None
    ua: str | None = Field(default=None, max_length=160)
    screen: str | None = Field(default=None, pattern=r"^[0-9]{1,6}x[0-9]{1,6}$")
    build: str | None = Field(default=None, max_length=100)
    session_id: uuid.UUID | None = None
    errors: list[FeedbackError] = Field(default_factory=list, max_length=5)


class FeedbackPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    status: FeedbackStatus
