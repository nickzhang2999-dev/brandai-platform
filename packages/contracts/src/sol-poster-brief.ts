import { z } from "zod";
import { SolVisualExecutionReceipt } from "./ai";
import { StudioWorkflowTarget } from "./studio-workflow";
import { StudioReworkReview } from "./studio-edit-review";
import { StudioImageToolMask } from "./studio-image-tools";
import { StudioLayerEditTarget } from "./studio-generation";
import { NativeProjectQueryInput } from "./native-project";
import { SolMemoryProduct } from "./sol-design-memory";
import { RuleStrength } from "./enums";
import { SolEditRegionSummary } from "./sol-edit-region";
import { InspirationBoardReference, InspirationBoardReferences } from "./inspiration-board";
import { InspirationId } from "./inspiration";

// These are creative descriptions. The three keys also identify existing canvas works.
const creativeDirection = z.string().trim().min(1).max(480);
export const SolPosterChoices = z.object({
  appearance: creativeDirection,
  scene: creativeDirection,
  detail: creativeDirection,
}).strict();
export const SolReferenceSearch = z.object({
  kind: z.enum(["campaign", "inspiration"]), query: z.string().trim().min(1).max(80),
  year: z.number().int().min(2000).max(2100).nullable(),
}).strict();
export type SolReferenceSearch = z.infer<typeof SolReferenceSearch>;
// The native research tool also supports discovery without a title. Legacy model JSON keeps its own contract.
export const SolReferenceLookup = SolReferenceSearch.extend({
  query:z.string().trim().max(256), mode:z.enum(["exact","structured","fuzzy"]).optional(),
  brand:z.string().trim().min(1).max(128).optional(), product:z.string().trim().min(1).max(128).optional(),
  campaignType:z.string().trim().min(1).max(128).optional(),
});
export type SolReferenceLookup = z.infer<typeof SolReferenceLookup>;
export const SolReferenceLookupIssue = z.enum(["library_not_ready","denied","unavailable"]);
export type SolReferenceLookupIssue = z.infer<typeof SolReferenceLookupIssue>;
export const SolReferenceKey = z.object({
  kind: SolReferenceSearch.shape.kind, id: z.string().min(1).max(128), libraryId: z.string().max(128).optional(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type SolReferenceKey = z.infer<typeof SolReferenceKey>;
export const SolReferenceCard = SolReferenceKey.extend({
  title: z.string(), date: z.string().nullable(), style: z.array(z.string()), url: z.string(), thumbnail: z.string().nullable(),
});
export type SolReferenceCard = z.infer<typeof SolReferenceCard>;
const evidenceId = z.string().min(1).max(128);
// Only these versioned identifiers belong in persistent research selections.
export const SolResearchSelection = z.object({
  key:SolReferenceKey, imageIds:z.array(evidenceId).max(12), claimIds:z.array(evidenceId).max(24),
}).strict();
export type SolResearchSelection = z.infer<typeof SolResearchSelection>;
export const SolResearchClaim = z.object({
  claimId:evidenceId, kind:z.enum(["author_statement","media_statement","visual_observation","analysis_inference"]),
  text:z.string().max(280), sourceIds:z.array(evidenceId).max(3), singleImageId:evidenceId.optional(),
});
export const SolImageMeasurements=z.object({
  width:z.number().int().positive(),height:z.number().int().positive(),
  palette:z.array(z.string().regex(/^#[0-9a-f]{6}$/)).min(1).max(3),
  // 3 by 3, top-to-bottom/read left-to-right, in percent luminance.
  lightness:z.array(z.number().int().min(0).max(100)).length(9),
}).strict();
export type SolImageMeasurements=z.infer<typeof SolImageMeasurements>;
export const SolResearchCase = z.object({
  key:SolReferenceKey, title:z.string(), url:z.string(), summary:z.string().max(480), industries:z.array(z.string()),
  images:z.array(z.object({imageId:evidenceId,title:z.string(),url:z.string(),sourceId:evidenceId.optional(),evidence:z.array(SolResearchClaim),measurements:SolImageMeasurements.optional()})),
  sources:z.array(z.object({sourceId:evidenceId,url:z.string()})), statements:z.array(SolResearchClaim),
  imageCount:z.number().int().nonnegative(), nextOffset:z.number().int().nonnegative().nullable(),
});
export type SolResearchCase = z.infer<typeof SolResearchCase>;
export const SolImageRole = z.enum(["appearance","scene","detail"]);
export type SolImageRole = z.infer<typeof SolImageRole>;
const imageId = z.string().regex(/^sgr_[a-f0-9]{32}$/);
export const SolImageSet = z.object({appearance: imageId, scene: imageId, detail: imageId}).strict();
export const SolSkillName=z.enum(["brand-poster","product-imagery","product-detail","brand-campaign","design-research","design-critique","targeted-revision","brand-guidance"]);
export const SolSkillVersion=z.enum(["brand-poster/v1","product-imagery/v1","product-detail/v1","brand-campaign/v1","design-research/v1","design-critique/v1","targeted-revision/v1","brand-guidance/v1"]);
// The model sees only a per-turn handle. The server resolves the handle to a
// versioned attribution, scoped by its position in the accepted suggestion.
export const SolMethodBasis = z.object({
  ref:z.string().regex(/^o\d+(?:\.\d+)?$/).max(32),
  revision:z.number().int().positive().safe(),
  reason:z.string().trim().min(1).max(240),
}).strict();
const methodExplanation = z.object({
  application:z.string().trim().min(1).max(240),
  check:z.string().trim().min(1).max(240),
  basis:SolMethodBasis.optional(),
}).strict();
export const SolMethodProposal = methodExplanation.extend({methodRef:z.string().regex(/^M-[a-f0-9]{24}$/)});
export const SolMethodUse = methodExplanation.extend({
  methodId:z.string().regex(/^em_[a-f0-9]{32}$/),
  version:z.number().int().positive().safe(),
  validation:z.enum(["hypothesis","supported_in_context","contested"]),
});
export type SolMethodUse = z.infer<typeof SolMethodUse>;
const methodUses = z.array(SolMethodUse).max(2).refine(uses=>new Set(uses.map(use=>use.methodId)).size===uses.length).optional();
const adoptedTechnique=z.object({
  ref:z.string().regex(/^R-[a-f0-9]{24}$/), imageId:evidenceId, claimId:evidenceId,
  application:z.string().trim().min(1).max(240),
}).strict();
export const SolDesignDraft = z.object({
  scene:z.string().trim().min(1).max(80).optional(),
  title:z.string().trim().min(1).max(60),
  direction:creativeDirection,
  ratio:z.enum(["1:1","4:5","9:16","16:9","3:4"]),
  methodUses,
  techniques:z.array(adoptedTechnique).max(12).optional(),
}).strict();
export const SolDesignPlan = z.object({
  items:z.array(SolDesignDraft).min(1).max(3),
  rationale:z.string().trim().min(1).max(2000).optional(),
}).strict();
export type SolDesignPlan=z.infer<typeof SolDesignPlan>;
export const SolReadTool = z.enum(["query_objects","preview_objects","search_references","read_reference","search_omni_methods","read_omni_method","search_design_memory","read_skill_reference","get_brand_context","get_project_context","get_selected_product","observe_canvas","inspect_visual","read_work_result","prepare_generation","prepare_edit"]);
export const SolLayerOperation = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("frame-layout"), left:z.number().min(0).max(1), top:z.number().min(0).max(1),
    width:z.number().positive().max(1)}).strict(),
  z.object({kind: z.literal("opacity"), value: z.number().min(0.05).max(1)}).strict(),
  z.object({kind: z.literal("flip-horizontal"), value: z.boolean()}).strict(),
  z.object({kind: z.literal("module-title-text"), value:z.string().trim().min(1).max(60)}).strict(),
  z.object({kind: z.literal("module-title-align"), value: z.enum(["left", "center", "right"])}).strict(),
  z.object({kind:z.literal("module-title-size"), value:z.number().min(8).max(240)}).strict(),
  z.object({kind:z.literal("module-title-weight"), value:z.enum(["normal","bold"])}).strict(),
  z.object({kind:z.literal("module-title-style"), value:z.enum(["normal","italic"])}).strict(),
  z.object({kind:z.literal("module-title-letter-spacing"), value:z.number().min(-4).max(32)}).strict(),
  z.object({kind:z.literal("module-title-family"), value:z.enum(["sans","serif","mono"])}).strict(),
  z.object({kind:z.literal("module-title-color"), value:z.string().regex(/^#[\da-fA-F]{6}$/)}).strict(),
  z.object({kind:z.literal("module-title-line-height"), value:z.number().min(0.5).max(4)}).strict(),
  z.object({kind:z.literal("crop"), x:z.number().min(0).max(1), y:z.number().min(0).max(1),
    w:z.number().min(0.01).max(1), h:z.number().min(0.01).max(1)}).strict(),
  z.object({kind:z.literal("layer-duplicate"), dx:z.number().int().min(-8192).max(8192), dy:z.number().int().min(-8192).max(8192)}).strict(),
  z.object({kind:z.literal("module-group"), value:z.literal(true)}).strict(),
  z.object({kind:z.literal("module-stack"), value:z.enum(["title-front","image-front"])}).strict(),
  z.object({kind:z.literal("layer-lock"), value:z.literal(true)}).strict(),
  z.object({kind: z.literal("rotation"), value: z.number().finite().min(-180).max(180)}).strict(),
]);
export type SolLayerOperation = z.infer<typeof SolLayerOperation>;
export const SolLayerChange = z.union([
  SolLayerOperation,
  z.object({kind:z.literal("batch"), changes:z.array(SolLayerOperation).min(2).max(8)}).strict(),
]).superRefine((proposal, ctx) => {
  const changes = proposal.kind === "batch" ? proposal.changes : [proposal];
  const kinds = new Set<string>();
  changes.forEach((change, i) => {
    const path = proposal.kind === "batch" ? ["changes", i] : [];
    if (kinds.has(change.kind)) ctx.addIssue({code:"custom",path,message:"每个属性只能设置一次。"});
    kinds.add(change.kind);
    if (change.kind === "crop" && (change.x + change.w > 1 + 1e-9 || change.y + change.h > 1 + 1e-9))
      ctx.addIssue({code:"custom",path,message:"裁剪范围超出原图。"});
    if (change.kind === "module-group" && i !== changes.length - 1)
      ctx.addIssue({code:"custom",path,message:"请在独立图层操作后分组。"});
    if (change.kind === "layer-lock" && i !== changes.length - 1)
      ctx.addIssue({code:"custom",path,message:"锁定图层必须放在最后一步。"});
  });
});
const briefId = z.string().regex(/^spb_[0-9a-f]{64}$/);
const contentHash = z.string().regex(/^[a-f0-9]{64}$/);
const moduleIndex = z.number().int().min(0).max(2);
export const SolDetailLayoutMode = z.enum(["align-left","align-center","align-right","distribute-vertical"]);
const moduleIndices = z.array(moduleIndex).min(2).max(3).refine(ids=>new Set(ids).size===ids.length);
export const SolDetailSelection = z.object({briefId,indices:moduleIndices}).strict();
export const SolDetailLayout = z.object({
  mode:SolDetailLayoutMode, indices:moduleIndices,
}).strict().refine(v => v.mode !== "distribute-vertical" || v.indices.length === 3, {message:"请选择不同的模块；垂直均分需要三个模块。"});
export const SolDetailLayoutCommand = z.object({
  kind:z.literal("detail-layout"), layout:SolDetailLayout,
  modules:z.array(z.object({index:moduleIndex,assetId:evidenceId,assetSha256:contentHash,versionId:evidenceId}).strict()).min(2).max(3),
}).strict();
export type SolDetailLayoutCommand = z.infer<typeof SolDetailLayoutCommand>;
export const SolHistoricalSkill = z.object({briefId, name:SolSkillName, libraryRevision:contentHash}).strict();
export type SolHistoricalSkill = z.infer<typeof SolHistoricalSkill>;
export const SolEditComparison = z.object({
  sourceVersionId: evidenceId.nullable(), sourceSha256: contentHash,
  outputVersionId: evidenceId, outputSha256: contentHash,
  outcome: z.enum(["pass", "fail", "unknown"]),
}).strict();
export type SolEditComparison = z.infer<typeof SolEditComparison>;
export const SolReview = z.object({
  methodUses,
  question:z.string().trim().min(1).max(320).optional(),
  directions:z.object({requested:z.number().int().min(1).max(12).optional(),
    items:z.array(z.object({title:z.string().trim().min(1).max(80),idea:z.string().trim().min(1).max(800),
      draftNumber:z.number().int().min(1).max(3).optional(),methodUses,techniques:SolDesignDraft.shape.techniques})).min(1).max(12)}).optional(),
  recommendation: z.string().trim().min(1).max(800), editInstruction: z.string().trim().min(1).max(600).nullable(),
  detailLayoutProposal:SolDetailSelection.extend({mode:SolDetailLayoutMode}).optional(),
  maskEdge:z.literal("soft").optional(), layerChange:SolLayerChange.optional(), evidence: z.array(z.string().max(320)).max(8), versionId:z.string().nullable(), checkedHash:z.string().nullable(),
  comparison: SolEditComparison.optional(),
}).strict();
export const SOL_REQUEST_MAX_LENGTH = 4000;
export const SolInspirationReferences = InspirationBoardReferences.refine(items => items.length > 0);
export const SOL_RESEARCH_EXCERPT_LENGTH = 600;
export const SolResearchId = InspirationId;
// This is an instruction for a planning turn, never a grant or a stored tool result.
export const SolResearchMode = z.enum(["auto", "deep", "independent"]);
export type SolResearchMode = z.infer<typeof SolResearchMode>;
export const SolResearchStatus = z.enum(["independent", "fallback", "skipped", "empty", "searched", "read", "applied"]);
export type SolResearchStatus = z.infer<typeof SolResearchStatus>;
const SolSessionTurn = z.object({
  message: z.string().trim().min(1).max(SOL_REQUEST_MAX_LENGTH),
  researchMode: SolResearchMode.optional(),
  inspectImage:z.literal(true).optional(),
  nativeCanvasOnly:z.literal(true).optional(),
  detailSelection:SolDetailSelection.optional(),
  locateEditRegion:z.literal(true).optional(),
  compareEditFor: briefId.optional(),
  access: z.enum(["suggest","review","prepare-edit"]).optional(),
  parentId: briefId.optional(),
  direction: SolPosterChoices.optional(),
  reference: z.union([SolReferenceKey,z.literal("current-only")]).optional(),
  inspiration: SolInspirationReferences.optional(),
  researchId: SolResearchId.optional(),
  audience: z.string().trim().min(1).max(160).optional(),
}).strict().refine(turn => !turn.researchMode || ((turn.access ?? "suggest")==="suggest" && !turn.reference &&
  !turn.inspectImage && !turn.inspiration && !turn.nativeCanvasOnly && !turn.detailSelection && !turn.compareEditFor && !turn.locateEditRegion),
  {path:["researchMode"],message:"指定参考、看图和改稿沿用原授权，请单独选择研究模式。"})
  .refine(turn=>!turn.researchId || !!turn.inspiration,
  {path:["researchId"],message:"研究摘要必须和原引用一起核对。"})
  .refine(turn => !turn.inspiration || (turn.access==="suggest" && !turn.reference && !turn.parentId &&
  !turn.inspectImage && !turn.direction && !turn.nativeCanvasOnly && !turn.detailSelection && !turn.locateEditRegion && !turn.compareEditFor),
  {path:["inspiration"],message:"请用新对话讨论选定案例，仅提供文字建议。"})
  .refine(turn => !turn.detailSelection || (turn.nativeCanvasOnly && !turn.reference && !turn.parentId && !turn.compareEditFor && !turn.locateEditRegion && !turn.direction),
  {path:["detailSelection"],message:"请选择当前详情页模块并单独准备原生排版。"}).refine(turn => !turn.nativeCanvasOnly || (turn.access==="prepare-edit" && !turn.inspectImage),
  {path:["nativeCanvasOnly"],message:"原生画布操作仅使用已选对象的画布数据。"}).refine(turn => !turn.compareEditFor || (turn.inspectImage === true && turn.access === "review"),
  {path: ["compareEditFor"], message: "两版图片对照需要明确授权一次视觉审阅。"}).refine(turn=>
  !turn.locateEditRegion || (turn.inspectImage===true && turn.access==="prepare-edit"),
  {path:["locateEditRegion"],message:"准备选区需要明确授权一次视觉审阅。"});

export const SolPosterInput = z.object({
  mutationId: z.string().uuid(), target: StudioWorkflowTarget,
  documentRevision: z.number().int().nonnegative(), contextRevision: z.number().int().nonnegative(),
  conversation: SolSessionTurn.optional(),
  reworkReview: StudioReworkReview.optional(),
  styleAssetId: NativeProjectQueryInput.shape.projectId.optional(),
}).strict();
export type SolPosterInput = z.infer<typeof SolPosterInput>;

export const SolIterationGrant = z.object({
  index:z.number().int().min(0).max(2), change:z.string().trim().min(1).max(240),
  preserve:z.string().trim().min(1).max(240), maxVision:z.union([z.literal(1),z.literal(2)]), maxEdits:z.literal(1),
}).strict();
export const SolIterationReceipt = SolIterationGrant.extend({
  targetRequestId:imageId, versionId:z.string().min(1).optional(), reviewBriefId:briefId.optional(),
  editRequestId:imageId.optional(), editedVersionId:z.string().min(1).optional(),
});
export const SolPosterStop = z.discriminatedUnion("action", [
  z.object({ action: z.literal("stop-session"), briefId }).strict(),
  z.object({ action: z.literal("withdraw-brief"), briefId }).strict(),
  z.object({ action: z.literal("cancel-queued-image"), briefId, role: SolImageRole }).strict(),
]);
export const SOL_QUEUED_IMAGE_CANCELLED = "已取消排队，未提交生图。";

export const SolPosterConfirm = SolPosterInput.pick({ target: true, documentRevision: true, contextRevision: true }).extend({
  iteration:SolIterationGrant.optional(),
  returnResult:z.boolean().optional(), action: z.enum(["confirm-appearance","confirm-set"]), briefId: z.string().regex(/^spb_[0-9a-f]{64}$/),
}).strict();

export const SolConfirmEdit = SolPosterConfirm.omit({action:true,iteration:true}).extend({
  action:z.literal("confirm-edit"), mask:StudioImageToolMask.optional(),
}).strict();
export const SolPosterModelInput = z.object({
  product: z.string().min(1).max(512), brand: z.string().max(512),
  goal: z.string().max(1000), audience: z.string().max(1000), visualRequirements: z.string().max(2000),
  approvedCopy: z.string().max(4000), rules: z.array(z.string().max(2000)).max(100),
  ruleStrengths:z.array(RuleStrength).max(100).optional(),
  referencePlanning: z.boolean().optional(), referenceDate: z.string().date().optional(), referenceStyle: z.array(z.string().max(100)).max(8).optional(),
  designNotes: z.string().max(4000).optional(), styleReferenceName: z.string().min(1).max(255).optional(),
}).strict().refine(facts=>!facts.ruleStrengths || facts.ruleStrengths.length===facts.rules.length,
  {message:"品牌规则与其强度必须一一对应",path:["ruleStrengths"]}).refine(facts => new TextEncoder().encode(JSON.stringify(facts)).length <= 24 * 1024,
  { message: "简报输入超过 24 KiB" });
export type SolPosterModelInput = z.infer<typeof SolPosterModelInput>;
export const SolPosterModelReply = z.object({
  search: SolReferenceSearch.nullable().optional(), choices: SolPosterChoices, model: z.string().min(1), totalTokens: z.number().int().nonnegative().optional(),
}).strict();
// Display only. Never send model text, tool arguments, internal IDs or payment claims to the desk.
export const SolWorkActivity = z.object({
  recent:z.array(z.object({
    action:z.union([SolReadTool,z.enum(["skill","summary","repair"])]),
    result:z.enum(["returned","empty","blocked","failed","confirmed","interrupted"]),
    count:z.number().int().min(2).max(96).optional(),
  }).strict()).max(8),
  current:z.union([SolReadTool,z.enum(["skill","summary","repair","model","checking","stopping"])]).nullable(),
  partial:z.boolean(),
}).strict();
export type SolWorkActivity=z.infer<typeof SolWorkActivity>;

export const SolMethodAccess = z.enum(["check","verified","unavailable"]);
export const SolMethodCheck = z.object({briefId, ticket:z.string().uuid().optional()}).strict();
export const SolMethodPending = z.object({ticket:z.string().uuid()}).strict();
export const SolPosterReceipt = z.object({
  methodAccess:SolMethodAccess.optional(),
  researchMode:SolResearchMode.optional(),
  researchStatus:SolResearchStatus.optional(),
  activity:SolWorkActivity.optional(),
  visualReceipts:z.array(SolVisualExecutionReceipt).max(2).optional(),
  layerEdit:StudioLayerEditTarget.optional(),
  reworkReview:StudioReworkReview.optional(),
  memoryStale:z.boolean().optional(),
  memoryHistory:z.array(z.string().min(1)).min(1).max(13).optional(),
  memoryEvidence:z.array(z.object({id:z.string(),version:z.number().int().positive(),scope:z.string(),source:z.string(),category:z.string(),confirmedAt:z.string().datetime()})).max(12).optional(),
  memoryProduct:SolMemoryProduct.optional(),
  deliveryCount:z.object({requested:z.number().int().positive(),provided:z.number().int().nonnegative()}).optional(),
  goalStatus:z.enum(["delivered","waiting_user","partial"]).optional(),
  withdrawnAt: z.string().datetime().optional(),
  planningRecord: z.object({
    skill:SolSkillVersion,libraryRevision:z.string().regex(/^[a-f0-9]{64}$/).optional(), skills:z.array(SolSkillName).optional(), planner: z.enum(["dsh","company"]),
    historicalSkill:SolHistoricalSkill.optional(),
    omittedDesignFields:z.number().int().positive().optional(),
    parentId: briefId.nullable(), lastSequence: z.number().int().nonnegative().nullable(),
    toolReads: z.array(SolReadTool),
  }).optional(),
  returnState:z.enum(["waiting","waiting_canvas","queued","reviewing","editing","complete","attention"]).optional(),
  returnNote:z.string().max(240).optional(), iteration:SolIterationReceipt.optional(),
  editAssessment:z.object({status:z.enum(["pending","pass","fail","unknown"]),comparisonBriefId:briefId.optional(),
    automatic:z.object({comparison:SolEditComparison,evidence:SolReview.shape.evidence}).optional()}).optional(),
  editRegion:SolEditRegionSummary.optional(),
  review: SolReview.optional(), editRequestId:imageId.optional(), sessionStopped:z.boolean().optional(),
  design:SolDesignPlan.optional(),deliveries:z.array(imageId).min(1).max(3).optional(),
  imageRequestId: imageId.optional(), imageSet: SolImageSet.optional(),
  inspiration: z.array(InspirationBoardReference.extend({title:z.string()})).min(1).max(4).optional(),
  inspirationStale:z.literal(true).optional(),
  researchIncluded:z.literal(true).optional(),
  references: z.object({ search: SolReferenceLookup, candidates: z.array(SolReferenceCard), selected: SolReferenceCard.nullable(), stale: z.boolean(), currentOnly: z.boolean(), lookupIssue:SolReferenceLookupIssue.optional(), research:z.array(SolResearchCase).max(4).optional() }).optional(),
  conversation: z.object({message:z.string(), designNotes:z.string().optional(), audience:z.string(), question:z.string().nullable(),
    questionKind:z.enum(["audience","brief"]).optional(),
    resumed:z.boolean(), reusedDirection:z.boolean()}).optional(),
  id: z.string(), mutationId: z.string().uuid(), product: z.string(), brand: z.string(), createdAt: z.string(),
  styleReference: z.object({assetId: NativeProjectQueryInput.shape.projectId, name: z.string()}).optional(),
  target: StudioWorkflowTarget, contextRevision: z.number(), documentRevision: z.number(),
  productCopyEvidence: z.union([
    z.object({state:z.literal("confirmed"),copy:z.string().min(1).max(4000)}).strict(),
    z.object({state:z.enum(["empty","unmatched","excluded","unknown"])}).strict(),
  ]).optional(),
  status: z.enum(["PENDING","RUNNING","FAILED","SUCCEEDED"]), error: z.string().nullable(),
  result: z.object({ choices: SolPosterChoices, approvedCopy: z.string(), excludedCopy:z.array(z.string()).optional(), visualRequirements: z.string(),
    rules: z.array(z.string()),ruleStrengths:z.array(RuleStrength).optional() }).strict().nullable(),
});
export type SolPosterReceipt = z.infer<typeof SolPosterReceipt>;
