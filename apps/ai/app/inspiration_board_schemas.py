"""Board and catalog projections. BFF only, no additional model endpoint."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .inspiration_schemas import InspirationId, InspirationImage, LibraryBound

Annotation = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
Count = Annotated[int, Field(strict=True, ge=0)]


class InspirationBoardReference(BaseModel):
    model_config = ConfigDict(extra='forbid')
    libraryId: InspirationId
    caseId: InspirationId
    revision: int = Field(strict=True, gt=0, le=9007199254740991)
    imageId: InspirationId | None = None
    aspect: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)]
    note: Annotation | None = None
    avoid: Annotation | None = None

    @model_validator(mode='before')
    @classmethod
    def omit_null(cls, data):
        if isinstance(data, dict) and any(k in data and data[k] is None for k in ('imageId', 'note', 'avoid')):
            raise ValueError('Omit optional fields instead of null')
        return data


class InspirationBoardInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    projectId: InspirationId | None
    items: list[InspirationBoardReference] = Field(max_length=4)

    @model_validator(mode='after')
    def unique_references(self):
        if len({(x.libraryId, x.caseId, x.imageId) for x in self.items}) != len(self.items):
            raise ValueError('Duplicate board reference')
        return self


class InspirationBoardUpdate(InspirationBoardInput):
    revision: int = Field(strict=True, gt=0, le=2147483646)


class InspirationBoardCard(LibraryBound):
    caseId: InspirationId
    revision: int = Field(strict=True, gt=0)
    title: str
    images: list[InspirationImage]
    analysisAllowed: bool = Field(strict=True)


class InspirationBoardItem(InspirationBoardReference):
    card: InspirationBoardCard | None


class InspirationBoard(InspirationBoardUpdate):
    id: InspirationId
    items: list[InspirationBoardItem] = Field(max_length=4)


class InspirationBoardList(BaseModel):
    items: list[InspirationBoard]


class InspirationBoardResult(BaseModel):
    board: InspirationBoard


class InspirationFacets(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: dict[str, Count]
    industry: dict[str, Count]
    medium: dict[str, Count]
    task: dict[str, Count]
    methodsReady: bool = Field(strict=True)
    searchMode: Literal['keyword-tags', 'hybrid']
