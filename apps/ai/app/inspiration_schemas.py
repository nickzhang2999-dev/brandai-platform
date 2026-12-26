"""Mirrors packages/contracts/src/inspiration.ts; BFF-only, no AI endpoint."""
from typing import Literal, Annotated
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from uuid import UUID
from datetime import datetime
from .omni_center_schemas import OmniTransferProgress
import re
InspirationId = Annotated[str, Field(pattern=r'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')]

class InspirationSourceLibrary(BaseModel):
    id: InspirationId
    kind: Literal['SHARED', 'WORKSPACE']


class InspirationLibraryCreateInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    libraryId: InspirationId
    ownerId: str = Field(min_length=1, max_length=128)
    workspaceId: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode='before')
    @classmethod
    def omit_null_workspace(cls, value):
        if isinstance(value, dict) and 'workspaceId' in value and value['workspaceId'] is None:
            raise ValueError('Omit optional fields instead of null')
        return value


class InspirationLibraryCreateResult(BaseModel):
    sourceLibrary: InspirationSourceLibrary
    created: bool = Field(strict=True)


class LibraryBound(BaseModel):
    libraryId: InspirationId | None = None

    @model_validator(mode='before')
    @classmethod
    def omit_null_library(cls, value):
        if isinstance(value, dict) and 'libraryId' in value and value['libraryId'] is None:
            raise ValueError('Omit optional fields instead of null')
        return value

class InspirationImage(BaseModel):
    imageId: InspirationId
    url: str
    sourceId: InspirationId | None = None

    @model_validator(mode="before")
    @classmethod
    def omit_null_source(cls, value):
        if isinstance(value, dict) and "sourceId" in value and value["sourceId"] is None:
            raise ValueError("Omit sourceId when an older result has no source ID")
        return value

class InspirationSource(BaseModel):
    sourceId: InspirationId
    url: str

class InspirationClaim(BaseModel):
    claimId: InspirationId
    kind: Literal['author_statement', 'media_statement', 'visual_observation', 'analysis_inference']
    text: str
    sourceIds: list[InspirationId]
    imageIds: list[InspirationId]

class InspirationCaseCard(LibraryBound):
    caseId: str = Field(pattern=r'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')
    revision: int = Field(gt=0)
    title: str
    summary: str
    brandOrTeam: str
    analysisAllowed: bool
    tags: dict[str, list[str]]
    contentType: Literal['advertisement', 'reference', 'unknown'] | None = None
    taxonomyStatus: Literal['reviewed', 'provided', 'legacy'] | None = None
    images: list[InspirationImage]
    sources: list[InspirationSource]
    claims: list[InspirationClaim]

    @model_validator(mode='before')
    @classmethod
    def omit_optional_taxonomy_fields(cls, value):
        if isinstance(value, dict) and any(k in value and value[k] is None for k in ('contentType', 'taxonomyStatus')):
            raise ValueError('Omit optional fields instead of null')
        return value

class InspirationReleaseView(BaseModel):
    id: str
    sequence: int
    createdAt: str

class InspirationSyncChannel(BaseModel):
    state: Literal['disabled', 'unconfigured', 'unknown', 'healthy', 'stale', 'error']
    lastAttemptAt: str | None
    lastSuccessAt: str | None
    lastFailureAt: str | None
    error: str | None

    @field_validator('lastAttemptAt', 'lastSuccessAt', 'lastFailureAt')
    @classmethod
    def valid_timestamp(cls, value):
        if value is not None:
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z', value):
                raise ValueError('Expected UTC timestamp')
            datetime.fromisoformat(value.replace('Z', '+00:00'))
        return value

ReceiveSource = Literal['archive', 'publisher', 'unconfigured']
ReceiptCount = Annotated[int, Field(strict=True, ge=0, le=9007199254740991)]


class InspirationReceiveReceipt(BaseModel):
    model_config = ConfigDict(extra='forbid')
    source: Literal['archive', 'publisher']
    fromReleaseId: InspirationId | None
    toReleaseId: InspirationId | None
    added: ReceiptCount
    updated: ReceiptCount
    removed: ReceiptCount
    unchanged: ReceiptCount
    newImages: ReceiptCount | None
    initializedImages: ReceiptCount | None


class InspirationChatQuota(BaseModel):
    model_config = ConfigDict(extra='forbid')
    tenantLimit: int = Field(strict=True, ge=1, le=10000)
    tenantRemaining: ReceiptCount
    userLimit: int = Field(strict=True, ge=1, le=10000)
    userRemaining: ReceiptCount
    resetAt: str

    @field_validator('resetAt')
    @classmethod
    def valid_reset(cls, value):
        return InspirationSyncChannel.valid_timestamp(value)


class InspirationSyncStatus(BaseModel):
    source: ReceiveSource | None = None

    @field_validator('source')
    @classmethod
    def omit_missing_source(cls, value):
        if value is None:
            raise ValueError('Omit optional fields instead of null')
        return value

    content: InspirationSyncChannel
    withdrawals: InspirationSyncChannel
    activeManifestHash: Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')] | None
    withdrawalHash: Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')] | None

class InspirationReceiveTask(BaseModel):
    receipt: InspirationReceiveReceipt | None = None
    progressMessage: str | None = Field(default=None, min_length=1, max_length=160)
    progress: OmniTransferProgress | None = None
    id: str
    status: Literal['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED']
    error: str | None
    createdAt: str
    updatedAt: str
    expiresAt: str | None

    @field_validator('progressMessage', 'progress')
    @classmethod
    def omit_missing_progress(cls, value):
        if value is None:
            raise ValueError('Omit optional fields instead of null')
        return value

    @field_validator('createdAt', 'updatedAt', 'expiresAt')
    @classmethod
    def valid_timestamp(cls, value):
        return InspirationSyncChannel.valid_timestamp(value)


class InspirationReceiveStatus(BaseModel):
    source: ReceiveSource | None = None
    chatQuota: InspirationChatQuota | None = None

    @field_validator('source', 'chatQuota')
    @classmethod
    def omit_missing_fields(cls, value):
        if value is None:
            raise ValueError('Omit optional fields instead of null')
        return value

    enabled: bool
    configured: bool
    mode: Literal['manual', 'automatic']
    canReceive: bool
    task: InspirationReceiveTask | None
    sourceLibrary: InspirationSourceLibrary | None = None
    canReceiveReason: str | None = None
    canInitializeSharedLibrary: bool = Field(default=False, strict=True)


class InspirationListResponse(BaseModel):
    sourceLibrary: InspirationSourceLibrary | None = None
    enabled: bool
    syncConfigured: bool
    activeRelease: InspirationReleaseView | None
    caseCount: int
    withdrawalSequence: int
    lastSyncAt: str | None
    error: str | None
    cases: list[InspirationCaseCard]
    searchMode: Literal['keyword-tags', 'hybrid']
    # A filtered list may be shorter than caseCount on purpose; these let a
    # reader tell "nothing else matched" from "there is another page".
    matchedCount: int | None = Field(default=None, ge=0)
    hasMore: bool | None = None
    nextCursor: str | None = None
    syncStatus: InspirationSyncStatus | None = None

    @model_validator(mode='before')
    @classmethod
    def omit_missing_sync_status(cls, value):
        if isinstance(value, dict) and 'syncStatus' in value and value['syncStatus'] is None:
            raise ValueError('Omit optional fields instead of null')
        return value

    @model_validator(mode='before')
    @classmethod
    def omit_optional_paging_fields(cls, value):
        if isinstance(value, dict) and any(k in value and value[k] is None for k in ('matchedCount', 'hasMore', 'nextCursor')):
            raise ValueError('Omit optional fields instead of null')
        return value

class InspirationSelectedImage(LibraryBound):
    model_config = ConfigDict(extra='forbid')
    caseId: InspirationId
    imageId: InspirationId
    revision: int = Field(gt=0)

class InspirationChatInput(LibraryBound):
    model_config = ConfigDict(extra='forbid')
    requestId: str
    question: str = Field(min_length=1, max_length=3000)
    conversationId: str | None = None
    caseIds: list[InspirationId] | None = Field(default=None, max_length=8)
    selectedImages: list[InspirationSelectedImage] | None = Field(default=None, max_length=2)

    @field_validator('requestId', 'conversationId')
    @classmethod
    def valid_uuid(cls, value):
        if value is not None:
            UUID(value)
        return value

    @field_validator('question', mode='before')
    @classmethod
    def trim_question(cls, value):
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode='before')
    @classmethod
    def no_null_optional(cls, value):
        if isinstance(value, dict) and any(k in value and value[k] is None for k in ('conversationId', 'caseIds', 'selectedImages')):
            raise ValueError('Omit optional fields instead of null')
        return value

class InspirationChatReceipt(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    requestId: str
    id: InspirationId
    conversationId: str

    @field_validator('requestId', 'conversationId')
    @classmethod
    def valid_uuid(cls, value):
        if str(UUID(value)) != value.lower():
            raise ValueError('Expected hyphenated UUID')
        return value


class InspirationChatState(BaseModel):
    outcome: Literal['answered', 'no_match', 'unavailable', 'unknown'] | None = None

    @field_validator('outcome')
    @classmethod
    def omit_missing_outcome(cls, value):
        if value is None:
            raise ValueError('Omit optional fields instead of null')
        return value

    sourceLibrary: InspirationSourceLibrary | None = None
    id: str
    conversationId: str
    status: Literal['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED']
    question: str
    answer: str | None
    citations: list[InspirationCaseCard]
    error: str | None
    createdAt: str

class InspirationBookmarkInput(LibraryBound):
    model_config = ConfigDict(extra='forbid')
    caseId: str = Field(pattern=r'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')
    revision: int = Field(gt=0)
    projectId: str | None = Field(default=None, min_length=1, max_length=128)
    note: str = Field(default='', max_length=2000)

    @field_validator('note', mode='before')
    @classmethod
    def trim_note(cls, value):
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode='before')
    @classmethod
    def no_null_optional(cls, value):
        if isinstance(value, dict) and 'projectId' in value and value['projectId'] is None:
            raise ValueError('Omit optional fields instead of null')
        return value

class InspirationBookmark(LibraryBound):
    id: str
    caseId: str
    revision: int = Field(gt=0)
    projectId: str | None
    note: str
    case: InspirationCaseCard | None
    unavailable: bool


InspirationFeedbackKind = Literal['IRRELEVANT', 'ANALYSIS_ERROR', 'UNSUPPORTED_CITATION', 'BROKEN_IMAGE']


class InspirationFeedbackInput(LibraryBound):
    model_config = ConfigDict(extra='forbid')
    caseId: InspirationId
    revision: int = Field(gt=0)
    kind: InspirationFeedbackKind
    note: str = Field(default='', max_length=1000)

    @field_validator('note', mode='before')
    @classmethod
    def trim_note(cls, value):
        return value.strip() if isinstance(value, str) else value


class InspirationFeedback(LibraryBound):
    id: str
    caseId: InspirationId
    revision: int = Field(gt=0)
    kind: InspirationFeedbackKind
    note: str
    status: Literal['OPEN', 'RESOLVED']
    createdAt: str
    caseTitle: str | None
    unavailable: bool


class InspirationFeedbackList(BaseModel):
    items: list[InspirationFeedback]
    scope: Literal['mine', 'review']
    canReview: bool


class InspirationFeedbackUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid')
    status: Literal['OPEN', 'RESOLVED']


class InspirationActivityItem(BaseModel):
    id: str
    conversationId: str
    status: Literal['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED']
    createdAt: str
    updatedAt: str
    expiresAt: str
    expired: bool


class InspirationActivity(BaseModel):
    enabled: bool
    items: list[InspirationActivityItem] = Field(max_length=20)
