from typing import Annotated, Literal

from fastapi import Path
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

JobId = Annotated[int, Path(gt=0, lt=2**63)]
SHA = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{40}$")]
PRUrl = Annotated[str, StringConstraints(pattern=r"^https://github\.com/[\w.-]+/[\w.-]+/pull/[1-9][0-9]*$", max_length=500)]


class FixRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    instruction: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
    force: bool = Field(default=False, strict=True)


class RunnerUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["testing", "review", "watching", "deployed", "failed", "needs_info", "rolled_back", "rejected"]
    branch: Annotated[str, StringConstraints(pattern=r"^ai-fix/fb-[0-9]+-job-[0-9]+$")] | None = None
    pr_url: PRUrl | None = None
    pr_number: int | None = Field(default=None, gt=0, lt=2**63)
    tested_sha: SHA | None = None
    test_summary: str | None = Field(default=None, max_length=4000)
    log_tail: str | None = None
    error: str | None = Field(default=None, max_length=4000)
    deployed_sha: SHA | None = None
