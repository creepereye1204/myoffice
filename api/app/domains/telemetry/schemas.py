from __future__ import annotations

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
