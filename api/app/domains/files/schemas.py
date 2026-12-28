from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field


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


class Rename(BaseModel):
    name: str


class Convert(BaseModel):
    to: str
