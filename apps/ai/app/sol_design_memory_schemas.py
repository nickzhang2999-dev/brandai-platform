"""Wire mirror of sol-design-memory.ts. No model-side write endpoint is exposed."""
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

SolMemoryCategory = Literal["构图", "风格", "修改偏好", "审稿经验"]
MemoryId = Annotated[str, StringConstraints(strict=True, pattern=r"^[a-f0-9]{64}$")]
MemoryMutationId = Annotated[str, StringConstraints(strict=True, pattern=r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")]
MemoryNote = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=240)]
Revision = Annotated[int, Field(strict=True, gt=0)]


class SolMemoryProduct(BaseModel):
    model_config = {"extra": "forbid"}
    assetId: Annotated[str, StringConstraints(strict=True, min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$")]
    assetSha256: MemoryId


class _MemoryChange(BaseModel):
    model_config = {"extra": "forbid"}
    category: SolMemoryCategory
    layoutSide: Literal["left", "right"] | None = None
    note: MemoryNote
    mutationId: MemoryMutationId

    @field_validator("layoutSide", mode="before")
    @classmethod
    def layout_side_if_supplied(cls, value):
        if value is None:
            raise ValueError("Omit an unspecified layoutSide")
        return value


class SolMemoryConfirm(_MemoryChange):
    action: Literal["confirm"]
    scope: Literal["personal", "project", "product"]


class SolMemoryRevise(_MemoryChange):
    action: Literal["revise"]
    id: MemoryId
    expectedVersion: Revision


class SolMemoryWithdraw(BaseModel):
    model_config = {"extra": "forbid"}
    action: Literal["withdraw"]
    id: MemoryId


SolMemoryCommand = Annotated[SolMemoryConfirm | SolMemoryRevise | SolMemoryWithdraw, Field(discriminator="action")]


class SolMemorySearch(BaseModel):
    model_config = {"extra": "forbid"}
    query: Annotated[str, StringConstraints(strict=True, strip_whitespace=True, max_length=600)]
    category: SolMemoryCategory | None = None

    @field_validator("category", mode="before")
    @classmethod
    def category_if_supplied(cls, value):
        if value is None:
            raise ValueError("Omit an unspecified category")
        return value

    @model_validator(mode="after")
    def has_subject(self):
        if not self.query and not self.category:
            raise ValueError("A design topic or category is required")
        return self


class SolMemoryEntry(BaseModel):
    id: MemoryId
    version: Revision
    previousId: MemoryId | None
    scope: Literal["项目经验", "个人偏好", "商品经验"]
    mine: Annotated[bool, Field(strict=True)]
    category: SolMemoryCategory
    layoutSide: Literal["left", "right"] | None = None
    note: MemoryNote
    source: str
    confirmedAt: Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$")]

    @field_validator("layoutSide", mode="before")
    @classmethod
    def layout_side_if_supplied(cls, value):
        if value is None:
            raise ValueError("Omit an unspecified layoutSide")
        return value

    @field_validator("confirmedAt")
    @classmethod
    def valid_date(cls, value):
        datetime.fromisoformat(value[:-1] + "+00:00")
        return value


class SolCaseResearchStart(BaseModel):
    model_config = {"extra": "forbid"}
    action: Literal["start"]
    requestId: MemoryMutationId
    query: Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=256)]
    mode: Literal["fast", "deep"]


class SolCaseResearchCancel(BaseModel):
    model_config = {"extra": "forbid"}
    action: Literal["cancel"]
    id: MemoryId


SolCaseResearchCommand = Annotated[SolCaseResearchStart | SolCaseResearchCancel, Field(discriminator="action")]
