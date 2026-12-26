"""Pydantic mirrors of @brandai/contracts AI schemas. Keep in sync."""
from typing import Annotated, Any, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator


NativeProjectId = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$")]
NativeProjectName = Annotated[str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=200, pattern=r"^[^\x00-\x1f\x7f]+$")]


class NativeProjectReference(BaseModel):
    model_config = {"extra": "forbid"}
    projectId: NativeProjectId


class NativeClientMetadata(BaseModel):
    """Captured transport correlation only; not identity or save authority."""
    model_config = {"extra": "forbid"}
    cid: str | None = Field(default=None, strict=True, min_length=1, max_length=128)

    @model_validator(mode="before")
    @classmethod
    def correlation_is_not_nullable(cls, value):
        if isinstance(value, dict) and "cid" in value and value["cid"] is None:
            raise ValueError("Optional correlation must be omitted, not null")
        return value


class NativeProjectQueryInput(NativeClientMetadata):
    """Mirror of the native editor compatibility boundary; no AI endpoint."""
    projectId: NativeProjectId


class NativeProjectListInput(NativeClientMetadata):
    page: int = Field(default=1, ge=1, le=1000000, strict=True)
    pageSize: int = Field(default=20, ge=1, le=100, strict=True)


class NativeProjectRenameInput(NativeProjectQueryInput):
    projectName: NativeProjectName


class NativeProjectSaveInput(NativeProjectQueryInput):
    canvas: str = Field(strict=True, min_length=1, max_length=8 * 1024 * 1024, pattern=r"^SHAKKERDATA://")
    version: str = Field(strict=True, pattern=r"^novart-(0|[1-9][0-9]{0,9})$")
    projectName: NativeProjectName | None = None
    projectCoverList: list[Annotated[str, Field(strict=True, max_length=4096)]] | None = Field(default=None, max_length=20)
    picCount: int | None = Field(default=None, ge=0, le=1000000, strict=True)
    projectType: Literal[3] | None = None
    sessionId: str | None = Field(default=None, strict=True, max_length=128)
    canvasV2Gray: Literal[False] | None = None
    canvasEvidenceEnabled: Literal[False] | None = None

    @field_validator("version")
    @classmethod
    def revision_bound(cls, value):
        if int(value[7:]) > 2147483646:
            raise ValueError("Invalid document revision")
        return value

    @model_validator(mode="before")
    @classmethod
    def optional_is_not_nullable(cls, value):
        if isinstance(value, dict):
            if any(item is None for item in value.values()):
                raise ValueError("Optional fields must be omitted, not null")
            for key in ("canvasV2Gray", "canvasEvidenceEnabled"):
                if key in value and value[key] is not False:
                    raise ValueError("Incremental evidence is not supported")
            if "projectType" in value and (type(value["projectType"]) is not int or value["projectType"] != 3):
                raise ValueError("Only ordinary native projects are supported")
        return value


WorkbenchRevision = Annotated[int, Field(ge=0, le=2147483646, strict=True)]


class WorkbenchProfile(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    nickname: str = Field(max_length=40)
    density: Literal["comfortable", "compact"]
    motion: Literal["system", "reduce"]


class WorkbenchBrandDraft(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    colors: list[Annotated[str, StringConstraints(pattern=r"^#[a-fA-F0-9]{6}$")]] = Field(min_length=3, max_length=3)
    font: Literal["system", "sans", "serif", "mono"]
    notes: str = Field(max_length=2000)


class WorkbenchShellState(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    revision: WorkbenchRevision
    profile: WorkbenchProfile
    brand: WorkbenchBrandDraft
    favorites: list[NativeProjectId] = Field(max_length=100)


class WorkbenchShellSaveInput(WorkbenchShellState):
    group: Literal["profile", "brand", "favorites"]


class WorkbenchProjectCreateInput(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    projectName: NativeProjectName
    brief: str = Field(max_length=6000)
    requestId: str = Field(pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


class WorkbenchHomeQuery(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    requestId: str = Field(pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


class WorkbenchHomeRelease(WorkbenchHomeQuery):
    projectId: NativeProjectId
    checksum: str = Field(pattern=r"^[a-f0-9]{64}$")


class WorkbenchHomeReceipt(WorkbenchHomeRelease):
    status: Literal["NOT_ACCEPTED", "RELEASED", "RUNNING", "CLARIFICATION", "SUCCEEDED", "FAILED", "UNKNOWN"]


class WorkbenchContextSaveInput(NativeProjectReference):
    revision: WorkbenchRevision
    brief: str = Field(strict=True, max_length=6000)
    notes: str = Field(strict=True, max_length=4000)


class WorkbenchArchiveInput(NativeProjectReference):
    revision: WorkbenchRevision
    archived: bool = Field(strict=True)
    projectVersion: str = Field(strict=True, pattern=r"^novart-(0|[1-9][0-9]{0,9})$")

    @field_validator("projectVersion")
    @classmethod
    def revision_bound(cls, value):
        if int(value[7:]) > 2147483646:
            raise ValueError("Invalid document revision")
        return value


class WorkbenchDraftForm(BaseModel):
    model_config = {"extra": "allow", "strict": True}
    text: str


class WorkbenchDraftSaveInput(NativeProjectReference):
    revision: WorkbenchRevision
    inputForm: WorkbenchDraftForm | None


class WorkbenchDraftReferenceIdentity(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    kind: Literal["key", "elementId"]
    value: str


class WorkbenchDraftReferenceIssue(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    code: str
    message: str
    label: str
    assetSha256: str = Field(min_length=64, max_length=64, pattern=r"^[a-f0-9]{64}$")
    identity: WorkbenchDraftReferenceIdentity | None


class WorkbenchDraftView(NativeProjectReference):
    """Mirrored GET/POST /studio/draft receipt, including reference inspection."""
    model_config = {"extra": "forbid", "strict": True}
    revision: int = Field(ge=0, le=2147483647)
    inputForm: WorkbenchDraftForm | None
    updatedAt: int | None = Field(ge=0, le=9007199254740991)
    referenceIssues: list[WorkbenchDraftReferenceIssue]


class EditorDocumentSaveInput(BaseModel):
    """Mirror of the web-only native document contract; not an AI endpoint."""
    model_config = {"extra": "forbid"}
    format: Literal["novart-native-v1"]
    canvas: str = Field(min_length=1, max_length=8 * 1024 * 1024, pattern=r"^SHAKKERDATA://")
    revision: int = Field(ge=0, le=2147483646, strict=True)
    mutationId: str = Field(pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


class EditorDocumentView(BaseModel):
    model_config = {"extra": "forbid"}
    projectId: str = Field(min_length=1)
    workspaceId: str = Field(min_length=1)
    format: Literal["novart-native-v1"]
    canvas: str
    revision: int = Field(ge=0, strict=True)
    checksum: str | None = Field(pattern=r"^[a-f0-9]{64}$")
    updatedAt: str | None
    readOnly: bool


class SelectWorkbenchWorkspaceInput(BaseModel):
    model_config = {"extra": "forbid"}
    workspaceId: str = Field(min_length=1, max_length=128)


class WorkbenchSessionUser(BaseModel):
    model_config = {"extra": "forbid"}
    id: str
    name: str


class WorkbenchWorkspace(BaseModel):
    model_config = {"extra": "forbid"}
    id: str
    name: str
    role: Literal["OWNER", "EDITOR", "REVIEWER", "VIEWER"]
    canDelete: bool | None = None

    @field_validator("canDelete", mode="before")
    @classmethod
    def valid_delete_capability(cls, value):
        if not isinstance(value, bool):
            raise ValueError("canDelete must be omitted or a boolean")
        return value


class WorkbenchSession(BaseModel):
    model_config = {"extra": "forbid"}
    user: WorkbenchSessionUser
    workspaces: list[WorkbenchWorkspace]
    activeWorkspaceId: str | None


class SingleAttemptRequest(BaseModel):
    # Omission supports old internal clients; the BFF always sends never.
    providerRetryPolicy: Optional[Literal["never"]] = None

    @field_validator("providerRetryPolicy", mode="before")
    @classmethod
    def reject_null_retry_policy(cls, value):
        if value is None:
            raise ValueError("providerRetryPolicy must be omitted or never")
        return value


class IngestWebsiteRequest(SingleAttemptRequest):
    url: str


class IngestImage(BaseModel):
    sourceUrl: str
    previewUrl: str
    guessedCategory: Optional[str] = None


class SiteStyle(BaseModel):
    """Deterministic brand-style signals read straight from the page HTML/CSS."""

    palette: list[str] = []
    fonts: list[str] = []
    themeColor: Optional[str] = None
    logoUrl: Optional[str] = None
    siteName: Optional[str] = None


class IngestWebsiteResponse(BaseModel):
    images: list[IngestImage]
    copies: list[str]
    sellingPoints: list[str]
    siteStyle: Optional[SiteStyle] = None


class AssetRef(BaseModel):
    id: str
    url: str
    # K7 — provenance hint for SSRF policy. "UPLOAD" (default) trusts the initial
    # host (our own storage may be private); "WEBSITE" re-validates the initial
    # host too (defense against DNS rebinding of a harvested third-party URL).
    source: Optional[Literal["UPLOAD", "WEBSITE"]] = None

    @field_validator("source", mode="before")
    @classmethod
    def reject_null_source(cls, value):
        if value is None:
            raise ValueError("source must be omitted, UPLOAD, or WEBSITE")
        return value


BrandKitTargetType = Literal["logo", "color", "font", "layout", "imagery", "copy", "graphic"]

class BrandKitTargetRequest(SingleAttemptRequest):
    targetType: BrandKitTargetType | None = None

    @field_validator("targetType", mode="before")
    @classmethod
    def reject_null_target(cls, value):
        if value is None: raise ValueError("targetType must be omitted or a valid rule category")
        return value

class RecognizeRequest(BrandKitTargetRequest):
    assets: list[AssetRef] = Field(min_length=1)


class DescribeRequest(SingleAttemptRequest):
    """POST /v1/describe — E9/E10 asset auto-tagging by image URL."""

    url: str
    category: Optional[str] = None
    brandTone: Optional[str] = None
    # K7 — provenance hint for SSRF policy (see AssetRef.source).
    source: Optional[Literal["UPLOAD", "WEBSITE"]] = None

    @field_validator("source", mode="before")
    @classmethod
    def reject_null_source(cls, value):
        if value is None:
            raise ValueError("source must be omitted, UPLOAD, or WEBSITE")
        return value


class DescribeResponse(BaseModel):
    aiTags: list[str] = Field(default_factory=list)
    aiDescription: str = ""


class SummarizeContext(BaseModel):
    brandName: Optional[str] = None
    brandTone: Optional[str] = None
    campaignName: Optional[str] = None
    ruleSummaries: list[str] = Field(default_factory=list)


class SummarizeRequest(SingleAttemptRequest):
    """POST /v1/summarize — B2/C8 text-only VLM endpoint, two modes."""

    mode: Literal["brief_decompose", "campaign_summary"]
    text: str
    context: Optional[SummarizeContext] = None


class SummarizeResponse(BaseModel):
    """Mirror of @brandai/contracts SummarizeResponse. Every field optional /
    default-empty so response_model_exclude_none keeps the no-null wire shape
    (Zod .optional() rejects null)."""

    # brief_decompose
    sellingPoint: Optional[str] = None
    scene: Optional[str] = None
    sceneType: Optional[str] = None
    styleKeywords: list[str] = Field(default_factory=list)
    # shared / campaign_summary
    summary: Optional[str] = None
    highlights: list[str] = Field(default_factory=list)


class ParseManualRequest(BrandKitTargetRequest):
    """POST /v1/parse-manual — a brand/VI manual PDF asset URL to parse."""

    url: str


class Evidence(BaseModel):
    # assetId is optional for note-only evidence (a VLM observation not tied to a
    # specific requested asset). Like every other optional here it serializes via
    # response_model_exclude_none=True → OMITTED, never null (Zod .optional()
    # rejects null). A foreign/hallucinated assetId is stripped in
    # _coerce_recognize, so any value present belongs to the requested set.
    assetId: Optional[str] = None
    bbox: Optional[list[float]] = None
    note: Optional[str] = None
    thumbnailUrl: Optional[str] = None
    mimeType: Optional[str] = None
    # parse-manual bridge: sourceRef is rewritten to a persisted Asset id by
    # the web worker; page remains as human-verifiable provenance.
    sourceRef: Optional[str] = None
    page: Optional[int] = None


class RecognizedRule(BaseModel):
    type: str
    strength: str
    summary: str
    value: dict[str, Any]
    evidence: list[Evidence] = []


class ColorSystem(BaseModel):
    palette: list[str]
    pairing: list[list[str]] = []
    restrictions: list[str] = []
    contrastScore: float
    consistencyScore: float


class RecognizeResponse(BaseModel):
    rules: list[RecognizedRule]
    colorSystem: Optional[ColorSystem] = None


class ManualExtractedAsset(BaseModel):
    ref: str
    type: str
    page: int
    bbox: Optional[list[float]] = None
    label: str
    dataUrl: str


class ParseManualResponse(RecognizeResponse):
    extractedAssets: list[ManualExtractedAsset] = Field(default_factory=list)
    pageCount: int = 0
    warnings: list[str] = Field(default_factory=list)


class BrandRuleIn(BaseModel):
    id: str
    type: str
    strength: str
    status: str
    summary: str
    value: dict[str, Any] = {}
    evidence: list[Evidence] = []


class HardBlock(BaseModel):
    reason: str
    source: str


class ReferenceImage(BaseModel):
    """D5 mirror of @brandai/contracts ReferenceImage — a positive/negative
    example asset (resolved URL) the AI service can use as a visual reference."""

    url: str
    polarity: str  # "positive" | "negative"
    source: str
    # V0.0.7+/V0.0.8 — "STRICT" (100%-use → image-to-image input path, must not
    # silently degrade to a text steer) | "INSPIRATION" (text steer only).
    # Absent → INSPIRATION (unchanged behavior).
    mode: Optional[str] = None
    note: Optional[str] = None
    # K7 — provenance of the URL for SSRF policy ("UPLOAD" | "WEBSITE").
    sourceHint: Optional[str] = None


class AIConstraints(BaseModel):
    """P1.2 mirror of @brandai/contracts AIConstraints.

    All fields optional / default-empty so untouched requests parse identically
    to the pre-P1.2 wire shape.
    """

    machineRules: Optional[dict[str, Any]] = None
    promptAdditions: list[str] = Field(default_factory=list)
    negativePrompt: list[str] = Field(default_factory=list)
    hardBlocks: list[HardBlock] = Field(default_factory=list)
    # D5 — positive/negative example assets compiled from prohibition rules.
    referenceImages: list[ReferenceImage] = Field(default_factory=list)


class SizeSpec(BaseModel):
    """P2.0 mirror of @brandai/contracts SizeSpec."""

    key: str
    label: str
    width: int = Field(gt=0, le=8192)
    height: int = Field(gt=0, le=8192)
    # V0.0.20 — optional workbench size provenance. Legacy channel targets and
    # edit RESIZE payloads remain valid without these fields.
    ratioKey: Optional[
        Literal[
            "1:1",
            "4:5",
            "3:4",
            "2:3",
            "9:16",
            "5:4",
            "4:3",
            "3:2",
            "16:10",
            "16:9",
            "2.35:1",
            "3:1",
            "custom",
        ]
    ] = None
    resolutionTier: Optional[Literal["1K", "2K"]] = None
    requestedRatio: Optional[str] = Field(default=None, max_length=50)


class GenerateRequest(BaseModel):
    visualFidelityRevision: Optional[Literal["visual-fidelity-guard/1"]] = None

    @field_validator("visualFidelityRevision", mode="before")
    @classmethod
    def fidelity_revision_not_null(cls, value):
        if value is None:
            raise ValueError("visualFidelityRevision must be omitted, not null")
        return value

    # Internal transport policy. Explicit null is rejected like Zod optional().
    providerRetryPolicy: Optional[Literal["never"]] = None

    @field_validator("providerRetryPolicy", mode="before")
    @classmethod
    def reject_null_retry_policy(cls, value):
        if value is None:
            raise ValueError("providerRetryPolicy must be omitted or 'never'")
        return value

    sceneType: str
    sellingPoint: str
    scene: str
    brandRules: list[BrandRuleIn] = []
    # 与 packages/contracts 的 Zod GenerateRequest 对齐:默认 2、min(1)、max(8)。
    # 直连 /v1/generate 传 0 会被拒，避免返回零版本破坏调用方。
    versionCount: int = Field(default=2, ge=1, le=8)
    aiConstraints: Optional[AIConstraints] = None
    # P2.0 — when present, produce one image per target (ignoring versionCount
    # and the sceneType default size). exclude_none keeps the legacy wire shape.
    targets: Optional[list[SizeSpec]] = Field(default=None, max_length=12)
    # M3 — text rendering strategy. "direct" (default) = model renders any text
    # itself (legacy). "layered" = steer the model to leave clean negative space
    # and render NO text, so the client overlays crisp editable text on top.
    textMode: Literal["direct", "layered"] = "direct"
    # V0.0.13 — admin-configured image system prompt (AppSetting.imageSystemPrompt
    # threaded through the web worker). Prepended verbatim to the prompt.
    # Frozen-additive: absent → prompt unchanged.
    systemPrompt: Optional[str] = None
    # V0.0.18 — branded_direct keeps the chat brief concise while prepending
    # the active Brand Kit as a mandatory boundary. direct remains the free
    # creation path when no confirmed Brand Kit rules exist.
    promptMode: Optional[Literal["branded", "direct", "branded_direct"]] = None


class GeneratedVersion(BaseModel):
    imageUrl: str
    width: int
    height: int
    # K5 — actual decoded pixel dimensions of the returned image. gpt-image-2
    # keeps validated literal sizes; legacy models/gateways may still differ.
    # exclude_none keeps them omitted when undecodable / mock.
    actualWidth: Optional[int] = None
    actualHeight: Optional[int] = None
    params: dict[str, Any]


class GenerateUsage(BaseModel):
    """T-conn-b mirror — per-call usage/cost. exclude_none keeps the wire shape
    null-free when the provider is mock / unpriced."""

    provider: str
    model: Optional[str] = None
    size: Optional[str] = None
    imageCount: int = 0
    costUsd: Optional[float] = None
    latencyMs: Optional[int] = None
    # gpt-image-* is token-priced; surface the provider's reported total when
    # present (null otherwise — mock / non-OpenAI gateways don't report it).
    totalTokens: Optional[int] = None


class GenerateResponse(BaseModel):
    versions: list[GeneratedVersion]
    usage: Optional[GenerateUsage] = None


class EditRequest(SingleAttemptRequest):
    imageUrl: str
    op: Literal[
        "IMAGE_EDIT", "REPLACE_BACKGROUND", "MOVE_PRODUCT", "EDIT_TEXT",
        "RECOLOR", "ADD_ELEMENT", "REMOVE_ELEMENT", "OUTPAINT", "INPAINT", "RESIZE",
    ]
    payload: dict[str, Any] = {}


class EditResponse(BaseModel):
    imageUrl: str
    width: int
    height: int
    params: dict[str, Any] = {}


DECOMPOSE_LAYER_MIN = 1
DECOMPOSE_LAYER_MAX = 10


class DecomposeRequest(BaseModel):
    """Mirror of contracts/ai.ts DecomposeRequest.

    Layer decomposition is an ACTION capability, not a selectable model: it
    needs an input image, ignores size / versionCount / sceneType, and returns
    a set of RGBA layers rather than a finished image.
    """

    providerRetryPolicy: Optional[Literal["never"]] = None

    @field_validator("providerRetryPolicy", mode="before")
    @classmethod
    def reject_null_retry_policy(cls, value):
        if value is None:
            raise ValueError("providerRetryPolicy cannot be null")
        return value

    imageUrl: str
    # 边界必须与 Zod 侧逐字对齐(1–10 / intent ≤500),不能只靠 provider 里那句
    # clamp 兜着:任何不经 web 路由直接打 FastAPI 的调用方,看到的会是另一套契约,
    # 能提交规范判为非法的请求。CLAUDE.md 明写「契约改动两边同时改」。
    layerCount: int = Field(default=4, ge=1, le=10)
    intent: Optional[str] = Field(default=None, max_length=500)
    sourceCaption: Optional[str] = Field(default=None, min_length=1, max_length=2000)

    @field_validator("sourceCaption", mode="before")
    @classmethod
    def validate_source_caption(cls, value):
        from .studio_decomposition_schemas import _JS_WHITESPACE, _utf16_length
        if value is None:
            raise ValueError("sourceCaption must be omitted, not null")
        if isinstance(value, str):
            value = value.strip(_JS_WHITESPACE)
            if _utf16_length(value) > 2000:
                raise ValueError("Source caption exceeds UTF-16 budget")
        return value


class DecomposedLayer(BaseModel):
    imageUrl: str
    # 与 Zod 侧 `z.number().int().positive()` 逐字对齐。裸 `int` 会放行 0 / 负数,
    # 而 web 侧读回来会拿它当画布落位的宽高——0 宽的图层框选不中、也导不出,
    # 症状出在前端,根因却在这条没对齐的边界上。
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class DecomposeResponse(BaseModel):
    layers: list[DecomposedLayer]
    # Upstream seed — the only handle on "can this split be reproduced?".
    # Kept on the wire so the web side can persist it with the layer set.
    seed: Optional[int] = None
    usage: Optional[GenerateUsage] = None


DecomposeQueueRequestId = Annotated[str, StringConstraints(strict=True, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$")]
DecomposeEndpointId = Annotated[str, StringConstraints(strict=True, max_length=200, pattern=r"^[a-z0-9][a-z0-9_-]*(/[a-z0-9][a-z0-9_-]*)+$")]


class DecomposeQueueTicket(BaseModel):
    model_config = {"extra": "forbid"}
    requestId: DecomposeQueueRequestId
    endpointId: DecomposeEndpointId


class DecomposeQueuePollRequest(DecomposeQueueTicket):
    providerRetryPolicy: Literal["never"]


class DecomposeQueueWaiting(BaseModel):
    model_config = {"extra": "forbid"}
    status: Literal["IN_QUEUE", "IN_PROGRESS"]


class DecomposeQueueCompleted(BaseModel):
    model_config = {"extra": "forbid"}
    status: Literal["COMPLETED"]
    result: DecomposeResponse


DecomposeQueuePollResponse = Annotated[DecomposeQueueWaiting | DecomposeQueueCompleted, Field(discriminator="status")]


class TermIn(BaseModel):
    type: str
    term: str
    reason: str
    replacement: Optional[str] = None


from .visual_fidelity_schemas import VisualFidelityPlan, VisualFidelityReport, VisualFidelitySourceImage, Sha256
from .sol_edit_region import SolEditScope, SolVisualEditRegion


class ComplianceCheckRequest(BaseModel):
    visualFidelityPlan: VisualFidelityPlan | None = None
    solEditScope: SolEditScope | None = None
    outputSha256: Sha256 | None = None
    fidelitySourceImages: list[VisualFidelitySourceImage] | None = Field(default=None, max_length=9)

    @model_validator(mode="before")
    @classmethod
    def fidelity_no_null(cls, value):
        if isinstance(value, dict):
            for key in ("visualFidelityPlan", "outputSha256", "fidelitySourceImages", "solEditScope"):
                if key in value and value[key] is None:
                    raise ValueError(f"{key} must be omitted, not null")
        if isinstance(value, dict) and (bool(value.get("visualFidelityPlan")) != bool(value.get("outputSha256")) or ("fidelitySourceImages" in value and not value.get("visualFidelityPlan"))):
            raise ValueError("Fidelity requires plan and output binding")
        if isinstance(value, dict) and "solEditScope" in value and not (value.get("visualFidelityPlan") and value.get("imageUrl")):
            raise ValueError("Sol edit scope requires a fidelity plan and image")
        return value

    providerRetryPolicy: Optional[Literal["never"]] = None

    @field_validator("providerRetryPolicy", mode="before")
    @classmethod
    def reject_null_retry_policy(cls, value):
        if value is None:
            raise ValueError("providerRetryPolicy must be omitted or 'never'")
        return value

    text: Optional[str] = None
    imageUrl: Optional[str] = None
    brandRules: list[BrandRuleIn] = []
    termLib: list[TermIn] = []
    # D5 — positive/negative example assets the VLM compares the image against.
    referenceImages: list[ReferenceImage] = Field(default_factory=list)


class ComplianceResult(BaseModel):
    level: str
    span: Optional[str] = None
    reason: str
    replacement: Optional[str] = None
    category: Optional[str] = None


class ComplianceReport(BaseModel):
    overall: str
    textResults: list[ComplianceResult] = []
    visualResults: list[ComplianceResult] = []
    checkedAt: str
    # 0–100 brand-consistency of the inspected image vs the brand rules
    # (100 = fully on-brand). None when no image was checked. The
    # /v1/compliance/check route runs with response_model_exclude_none=True,
    # so the no-null contract holds when absent.
    score: Optional[int] = None


# Mirrors for the Web desk. These describe evidence only and are not AI execution endpoints.
class SolMethodBasis(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref: str = Field(pattern=r"^o[0-9]+(?:\.[0-9]+)?$", max_length=32)
    revision: int = Field(strict=True, ge=1, le=9007199254740991)
    reason: str

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, value: str) -> str:
        value = value.strip()
        if not 1 <= len(value.encode("utf-16-le")) // 2 <= 240:
            raise ValueError("Invalid method reason length")
        return value


class SolMethodExplanation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    application: str
    check: str
    basis: SolMethodBasis | None = None

    @field_validator("basis")
    @classmethod
    def omit_unknown_basis(cls, value):
        if value is None:
            raise ValueError("Omit unavailable observation")
        return value

    @field_validator("application", "check")
    @classmethod
    def validate_text(cls, value: str) -> str:
        value = value.strip()
        if not 1 <= len(value.encode("utf-16-le")) // 2 <= 240:
            raise ValueError("Invalid method explanation length")
        return value


class SolMethodProposal(SolMethodExplanation):
    methodRef: str = Field(pattern=r"^M-[a-f0-9]{24}$")


class SolMethodUse(SolMethodExplanation):
    methodId: str = Field(pattern=r"^em_[a-f0-9]{32}$")
    version: int = Field(strict=True, ge=1, le=9007199254740991)
    validation: Literal["hypothesis", "supported_in_context", "contested"]


class SolMethodPending(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket: str = Field(pattern=r"^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")


class SolMethodCheck(SolMethodPending):
    briefId: str = Field(pattern=r"^spb_[0-9a-f]{64}$")
    ticket: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")

    @field_validator("ticket")
    @classmethod
    def omit_unknown_ticket(cls, value):
        if value is None:
            raise ValueError("Omit unavailable ticket")
        return value


SolMethodAccess = Literal["check", "verified", "unavailable"]
SolActivityAction = Literal[
    "search_omni_methods", "read_omni_method",
    "query_objects", "preview_objects", "search_references", "read_reference", "search_design_memory",
    "read_skill_reference", "get_brand_context", "get_project_context", "get_selected_product",
    "observe_canvas", "inspect_visual", "read_work_result", "prepare_generation", "prepare_edit",
    "skill", "summary", "repair",
]


class SolActivityItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: SolActivityAction
    result: Literal["returned", "empty", "blocked", "failed", "confirmed", "interrupted"]
    count: int | None = Field(default=None, strict=True, ge=2, le=96, exclude_if=lambda value: value is None)

    @field_validator("count", mode="before")
    @classmethod
    def require_explicit_count(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("omit count for a single action")
        return value


class SolWorkActivity(BaseModel):
    model_config = ConfigDict(extra="forbid")
    recent: list[SolActivityItem] = Field(max_length=8)
    current: SolActivityAction | Literal["model", "checking", "stopping"] | None
    partial: bool = Field(strict=True)


class SolCanvasQueueCancel(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["cancel-queued-objects"]
    id: str = Field(pattern=r"^sco_[a-f0-9]{64}$")
    mutationId: str = Field(pattern=r"^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$")


class SolVisualUsage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    inputTokens: int | None = Field(default=None, strict=True, ge=0, le=2147483647)
    outputTokens: int | None = Field(default=None, strict=True, ge=0, le=2147483647)
    totalTokens: int | None = Field(default=None, strict=True, ge=0, le=2147483647)

    @model_validator(mode="before")
    @classmethod
    def no_explicit_null(cls, value):
        if isinstance(value, dict) and any(k in value and value[k] is None for k in ("inputTokens", "outputTokens", "totalTokens")):
            raise ValueError("Omit unavailable usage fields")
        return value


class SolVisualProviderReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    requestId: str = Field(pattern=r"^svi_[0-9a-f]{32}$")
    dispatch: Literal["not_sent", "attempted"]
    gatewayRequestId: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
    upstreamStatus: int | None = Field(default=None, strict=True, ge=100, le=599)
    usage: SolVisualUsage | None = None

    @model_validator(mode="before")
    @classmethod
    def no_explicit_null(cls, value):
        if isinstance(value, dict) and any(k in value and value[k] is None for k in ("gatewayRequestId", "upstreamStatus", "usage")):
            raise ValueError("Omit unavailable provider receipt fields")
        return value


class ComplianceCheckResponse(BaseModel):
    visualProviderReceipt: SolVisualProviderReceipt | None = None
    visualFidelityReport: VisualFidelityReport | None = None
    solEditRegion: SolVisualEditRegion | None = None
    results: list[ComplianceResult]
    report: ComplianceReport
    # Additive evidence; omit rather than null on old/text-only responses.
    visualCheckPerformed: Optional[bool] = Field(default=None, strict=True)

    @model_validator(mode="before")
    @classmethod
    def no_explicit_visual_check_null(cls, value):
        if isinstance(value, dict):
            for key in ("visualCheckPerformed", "visualFidelityReport", "solEditRegion", "visualProviderReceipt"):
                if key in value and value[key] is None:
                    raise ValueError(f"{key} must be omitted, not null")
        return value


# Workbench uploads are a BFF contract; these mirrors do not add public AI APIs.
class StudioMaterialUploadInput(NativeProjectReference):
    mutationId: str = Field(strict=True, pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", min_length=36, max_length=36)
    attachToProject: bool | None = Field(default=None, strict=True)

    @model_validator(mode="before")
    @classmethod
    def no_explicit_null_attachment(cls, value):
        if isinstance(value, dict) and "attachToProject" in value and value["attachToProject"] is None:
            raise ValueError("attachToProject may be omitted, not null")
        return value

    @field_validator("projectId")
    @classmethod
    def no_project_newline(cls, value):
        if "\n" in value:
            raise ValueError("Invalid project identity")
        return value


class StudioMaterialUploadQuery(NativeProjectReference):
    taskId: NativeProjectId | None = None

    @field_validator("projectId", "taskId")
    @classmethod
    def no_id_newline(cls, value):
        if value is not None and "\n" in value:
            raise ValueError("Invalid resource identity")
        return value

    @model_validator(mode="before")
    @classmethod
    def no_null_task_id(cls, value):
        if isinstance(value, dict) and "taskId" in value and value["taskId"] is None:
            raise ValueError("taskId may be omitted but cannot be null")
        return value


class StudioMaterial(BaseModel):
    model_config = {"extra": "forbid", "strict": True}
    id: NativeProjectId
    assetId: NativeProjectId
    versionId: NativeProjectId | None = None
    assetSha256: str = Field(min_length=64, max_length=64, pattern=r"^[a-f0-9]{64}$")
    fileName: str = Field(min_length=1, max_length=255)
    mimeType: Literal["image/png", "image/jpeg", "image/webp"]
    sizeBytes: int = Field(gt=0, le=10 * 1024 * 1024)
    width: int = Field(gt=0, le=16384)
    height: int = Field(gt=0, le=16384)
    url: str = Field(pattern=r"^/api/workspaces/[a-zA-Z0-9_-]+/assets/[a-zA-Z0-9_-]+/raw$")
    kind: Literal["image"]

    @model_validator(mode="before")
    @classmethod
    def no_null_material_version(cls, value):
        if isinstance(value, dict) and "versionId" in value and value["versionId"] is None:
            raise ValueError("versionId may be omitted, not null")
        return value

    @field_validator("url", "id", "assetId", "versionId")
    @classmethod
    def no_newlines(cls, value):
        if value is not None and "\n" in value:
            raise ValueError("Invalid resource identity")
        return value


class StudioMaterialUploadView(StudioMaterialUploadInput):
    model_config = {"extra": "forbid", "strict": True}
    taskId: NativeProjectId
    status: Literal["PENDING", "RUNNING", "SUCCEEDED", "FAILED"]
    progress: int = Field(ge=0, le=100)
    expiresAt: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")
    material: StudioMaterial | None = None
    error: str | None = Field(default=None, max_length=500)

    @field_validator("expiresAt")
    @classmethod
    def valid_utc_datetime(cls, value):
        from datetime import datetime
        if "\n" in value:
            raise ValueError("Invalid expiry timestamp")
        datetime.fromisoformat(value[:-1] + "+00:00")
        return value

    @field_validator("taskId")
    @classmethod
    def no_task_newline(cls, value):
        if "\n" in value:
            raise ValueError("Invalid task identity")
        return value

    @model_validator(mode="before")
    @classmethod
    def no_explicit_nulls(cls, value):
        if isinstance(value, dict) and any(key in value and value[key] is None for key in ("material", "error")):
            raise ValueError("Optional upload fields must be omitted, not null")
        return value

    @model_validator(mode="after")
    def valid_terminal_result(self):
        if (self.status == "SUCCEEDED") != (self.material is not None):
            raise ValueError("Only completed uploads carry a material")
        if self.status == "FAILED" and not self.error:
            raise ValueError("Failed uploads require a readable error")
        return self


from .studio_workflow_schemas import StudioWorkflowSaveInput, StudioWorkflowView, StudioWorkflowAssets

# Mirrored BFF notification kind; upload events remain scoped to the initiator.
NotificationKind = Literal["GENERATE", "EDIT", "RECOGNIZE", "PARSE_MANUAL", "DESCRIBE", "INGEST", "SUMMARIZE", "DECOMPOSE", "STUDIO_UPLOAD", "STUDIO_GENERATION", "STUDIO_DECOMPOSITION", "STUDIO_MATERIAL_VERIFY", "STUDIO_CONVERSATION", "STUDIO_COPYWRITING", "STUDIO_WRITING", "INSPIRATION_CHAT"]
AsyncTaskKind = Literal["RECOGNIZE", "PARSE_MANUAL", "EDIT", "DESCRIBE", "INGEST", "SUMMARIZE", "DECOMPOSE", "STUDIO_UPLOAD", "STUDIO_COMPLIANCE", "STUDIO_MATERIAL_VERIFY", "STUDIO_CONVERSATION", "STUDIO_COPYWRITING", "STUDIO_WRITING", "INSPIRATION_SYNC", "INSPIRATION_CHAT", "COMPLIANCE_PRECHECK", "GENERATION_PRECHECK", "COMPLIANCE_RECHECK", "OMNI_INSPIRATION_ANALYSIS"]

from .studio_generation_schemas import StudioGenerationInput, StudioGenerationQuery, StudioGenerationRetryInput, StudioGenerationArchiveRetryInput, StudioGenerationView
from .studio_generation_schemas import StudioEditReviewInput, StudioEditReviewView, StudioReworkReview
from .studio_generated_psd_schemas import StudioGeneratedPsdQuery, StudioGeneratedPsdView
from .studio_compliance_schemas import StudioGenerationComplianceInput, StudioGenerationComplianceQuery, StudioGenerationComplianceView
from .studio_decomposition_schemas import StudioDecompositionInput, StudioDecompositionQuery, StudioDecompositionRetryInput, StudioDecompositionLayer, StudioDecompositionView
from .studio_layer_quality_schemas import StudioLayerQualityReport

from .studio_copywriting_schemas import StudioCopywritingInput, StudioCopywritingResult
from .studio_writing_schemas import *  # Zod studio-writing.ts mirror
from .inspiration_schemas import InspirationCaseCard, InspirationListResponse, InspirationChatInput, InspirationChatState, InspirationBookmarkInput, InspirationBookmark
from .inspiration_board_schemas import (
    InspirationBoardReference, InspirationBoardInput, InspirationBoardUpdate,
    InspirationBoard, InspirationBoardList, InspirationBoardResult, InspirationFacets,
)
from .omni_analysis_schemas import OmniAnalysisInput, OmniAnalysisSuggestion, OmniAnalysisResult, OmniAnalysisJob, OmniAnalysisConfig
from .omni_center_schemas import OmniCenter, OmniProbeResult

from .brand_kit_import_schemas import *  # noqa: F403 — mirrored additive BFF contracts
from .brand_deletion_schemas import BrandDeletionCounts, BrandDeletionPreview, BrandDeletionInput, BrandDeletionResult
from .inspiration_receipt_schemas import InspirationReceiptPreflightInput, InspirationReceiptPolicyInput, InspirationReceiptDailyResult, InspirationReceiptPreflightResult
from .inspiration_snapshot_schemas import InspirationSnapshotRecipient, InspirationSnapshotPartDescriptor, InspirationSnapshotObjectDescriptor, InspirationSnapshotRecord, InspirationSnapshotPart, InspirationSnapshotManifest

# DeepFlare 2.0 wire mirror; no new public AI endpoint.
from .sol_design_memory_schemas import SolCaseResearchCommand, SolMemoryCommand, SolMemorySearch, SolMemoryEntry, SolMemoryProduct
from .deepflare_v2_schemas import (
    DeepFlareV2Scope, DeepFlareV2InspirationRef, DeepFlareV2Brief,
    DeepFlareV2Direction, DeepFlareV2CreateInput, DeepFlareV2CommandInput,
    DeepFlareV2Task, DeepFlareV2State, DeepFlareV2Receipt,
)
