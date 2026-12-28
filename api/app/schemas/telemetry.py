from __future__ import annotations

import uuid
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

# 브라우저 형식과 종류만 받고 임의 문자열을 라벨로 쓰지 않는다.
RumKind = Literal["page", "app", "rhwp-wasm", "rhwp-font", "rhwp-other", "oo-sdk", "oo-font",
                  "oo-other", "api", "analytics", "other"]
RumSample = tuple[Optional[int], Optional[int], Optional[int], Optional[int], Optional[int], int, int, int, bool]
RumSums = tuple[int, int, int, int, int, int, int, int]


class RumGroup(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    count: int = Field(ge=1, le=200)
    sums: RumSums
    samples: list[RumSample] = Field(min_length=1, max_length=200)


class RumPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    page: Literal["home", "edit"]
    fileType: Optional[Literal["word", "cell", "slide", "hwp", "pdf"]] = None
    groups: dict[RumKind, RumGroup] = Field(min_length=1, max_length=11)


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
