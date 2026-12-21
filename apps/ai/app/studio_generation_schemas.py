"""Product generation receipt mirror. It does not expose an AI endpoint."""
from datetime import datetime
from typing import Annotated, Literal
from pydantic import Field, field_validator, model_validator
from .studio_workflow_schemas import StrictModel, ProjectId, Sha256, ShapeId
from .studio_brand_rule_status_schemas import StudioBrandRuleReceipt
from .studio_image_tool_schemas import StudioReviewOrigin

MutationId = Annotated[str, Field(pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\z")]

class StudioCustomRatio(StrictModel):
    width: float = Field(gt=0, le=10000, allow_inf_nan=False)
    height: float = Field(gt=0, le=10000, allow_inf_nan=False)

class StudioGenerationSizeSelection(StrictModel):
    ratioKey: Literal["1:1", "4:5", "3:4", "2:3", "9:16", "5:4", "4:3", "3:2", "16:10", "16:9", "2.35:1", "3:1", "custom"]
    resolutionTier: Literal["1K", "2K"]
    customRatio: StudioCustomRatio | None = None

    @model_validator(mode="before")
    @classmethod
    def no_explicit_null(cls, value):
        if isinstance(value, dict) and "customRatio" in value and value["customRatio"] is None:
            raise ValueError("customRatio must be omitted, not null")
        return value

    @model_validator(mode="after")
    def correct_ratio(self):
        if (self.ratioKey == "custom") != (self.customRatio is not None):
            raise ValueError("custom ratio and key must agree")
        if self.customRatio and not 1/3 <= self.customRatio.width / self.customRatio.height <= 3:
            raise ValueError("ratio outside supported range")
        return self

class StudioGenerationInput(StrictModel):
    projectId: ProjectId
    mutationId: MutationId
    prompt: str = Field(min_length=1, max_length=4000)
    sizeSelection: StudioGenerationSizeSelection
    workflowRevision: int = Field(ge=0, le=2147483646)
    documentRevision: int = Field(ge=0, le=2147483646)
    outputFrameId: ShapeId | None = None
    psdLayerCount: int | None = Field(default=None, ge=2, le=10, strict=True)
    psdLayerMode: Literal["AUTO", "MANUAL"] | None = None

    @model_validator(mode="before")
    @classmethod
    def no_null_frame(cls, value):
        if isinstance(value, dict):
            for key in ("outputFrameId", "psdLayerCount", "psdLayerMode"):
                if key in value and value[key] is None:
                    raise ValueError(f"{key} must be omitted, not null")
        return value

    @model_validator(mode="after")
    def correct_psd_mode(self):
        if (self.psdLayerMode == "AUTO" and self.psdLayerCount is not None) or (self.psdLayerMode == "MANUAL" and self.psdLayerCount is None):
            raise ValueError("AUTO chooses its own PSD count; MANUAL requires a count")
        return self

    @field_validator("prompt", mode="before")
    @classmethod
    def trim_prompt(cls, value):
        return value.strip() if isinstance(value, str) else value

class StudioGenerationQuery(StrictModel):
    projectId: ProjectId
    requestId: ProjectId | None = None

    @model_validator(mode="before")
    @classmethod
    def no_explicit_null(cls, value):
        if isinstance(value, dict) and "requestId" in value and value["requestId"] is None:
            raise ValueError("requestId must be omitted, not null")
        return value

class StudioGenerationRetryInput(StrictModel):
    projectId: ProjectId
    requestId: ProjectId

StudioGenerationArchiveRetryInput = StudioGenerationRetryInput


class StudioEditReviewInput(StrictModel):
    requestId: ProjectId
    sourceAssetId: ProjectId
    sourceSha256: Sha256
    outputSha256: Sha256
    revision: int = Field(ge=0)
    decision: Literal["ACCEPTED", "NEEDS_CHANGES"]
    reason: Annotated[str, Field(min_length=1, max_length=500)] | None = None
    sourceVersionId: ProjectId | None = None

    @field_validator("reason", mode="before")
    @classmethod
    def normalize_reason(cls, value):
        if not isinstance(value, str):
            raise ValueError("Expected rework reason")
        return value.strip()

    @model_validator(mode="after")
    def reason_requires_rework(self):
        if self.reason and self.decision != "NEEDS_CHANGES":
            raise ValueError("Only a rework decision can include a reason")
        return self


class StudioEditReviewSource(StrictModel):
    assetId: ProjectId
    sha256: Sha256
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    shapeId: ShapeId | None = None
    versionId: ProjectId | None = None
    requestId: ProjectId | None = None


class StudioReworkReview(StrictModel):
    requestId: ProjectId
    versionId: ProjectId
    outputSha256: Sha256
    revision: int = Field(gt=0)


class StudioEditReviewView(StrictModel):
    requestId: ProjectId
    versionId: ProjectId
    outputSha256: Sha256
    revision: int = Field(ge=0)
    source: StudioEditReviewSource | None
    decision: Literal["ACCEPTED", "NEEDS_CHANGES"] | None
    reason: Annotated[str, Field(min_length=1, max_length=500)] | None = None
    originBriefId: Annotated[str, Field(pattern=r"^spb_[a-f0-9]{64}\z")] | None = None
    resumeBriefId: Annotated[str, Field(pattern=r"^spb_[a-f0-9]{64}\z")] | None = None
    resumeStyleAssetId: ProjectId | None = None

class StudioGenerationResult(StrictModel):
    versionId: ProjectId
    assetId: ProjectId
    assetSha256: Sha256
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    mimeType: Literal["image/png", "image/jpeg", "image/webp"]
    url: str = Field(pattern=r"^/api/workspaces/[a-zA-Z0-9_-]+/assets/[a-zA-Z0-9_-]+/raw\z")

class StudioGenerationView(StrictModel):
    reviewOrigin: StudioReviewOrigin | None = None
    mode: Literal["generate", "modify"] = "generate"
    sourceShapeId: ShapeId | None = None
    psdLayerCount: int | None = Field(default=None, ge=2, le=10, strict=True)
    psdLayerMode: Literal["AUTO", "MANUAL"] | None = None
    requestId: ProjectId
    mutationId: MutationId
    projectId: ProjectId
    generationId: ProjectId
    status: Literal["PENDING", "RUNNING", "SUCCEEDED", "FAILED"]
    progress: None
    expiresAt: str
    archiveExpiresAt: str | None
    archiveProcessingExpiresAt: str | None
    displayText: str
    resultState: Literal["NOT_REQUESTED", "PENDING", "RUNNING", "READY", "FAILED"]
    results: list[StudioGenerationResult]
    error: str | None
    archiveError: str | None
    canRetryArchive: bool
    appliedBrandRuleCount: int | None = Field(default=None, ge=0, strict=True)
    brandRuleReceipts: list[StudioBrandRuleReceipt] = Field(default_factory=list)

    @field_validator("sourceShapeId", "reviewOrigin", mode="before")
    @classmethod
    def source_never_null(cls, value):
        if value is None:
            raise ValueError("sourceShapeId must be absent, never null")
        return value

    @model_validator(mode="after")
    def source_only_for_modified_result(self):
        if self.reviewOrigin is not None and not self.sourceShapeId:
            raise ValueError("Review repair requires a source shape")
        if self.sourceShapeId is not None and self.mode != "modify":
            raise ValueError("Only modified results have a source shape")
        return self

    @field_validator("expiresAt", "archiveExpiresAt", "archiveProcessingExpiresAt")
    @classmethod
    def valid_datetime(cls, value):
        if value is not None:
            if not value.endswith("Z"):
                raise ValueError("UTC ISO timestamp required")
            datetime.fromisoformat(value.replace("Z", "+00:00"))
        return value
