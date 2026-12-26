import { reserveSolText, settleSolText } from "./sol-text-reservation";
import { solWorkActivity } from "./sol-work-activity";
import { taskExecutionJournal } from "./sol-execution-journal";
import { newSolVisualExecution, visualReceiptUpdate } from "./sol-visual-receipt";
import { completeDelivery, requestedQuantity, directionSelection, reviseDirections, singleDirectionRevision } from "./sol-delivery-goal";
import { agentCaseResearch } from "./sol-case-research";
import { currentInspiration, inspirationContext, inspirationTextTurn, inspirationUnavailable } from "./sol-inspiration-context";
import { createReferenceTool, userReferenceIntent } from "./sol-reference-tool";
import { referenceLookupNotice } from "./sol-reference-notice";
import { readDesignMemoryScope } from "./sol-memory";
import { createOmniMethodTool, omniMethodKeysBound, omniMethodsEnabled, omniReaderReady } from "./sol-omni-methods";
import { allowsMethodPlanning, hasMethodUse, methodDraftsAsText, methodOutcome, methodResearchTurn, requireMethodAttributions, requiresMethodResearch } from "./sol-method-research";
import { readOmniPolicy } from "./omni-policy";
import { requireTextKnowledge, methodUnavailable, referencesCurrent, requireSessionKnowledge, sessionKnowledge, sessionKnowledgeCurrent, sessionKnowledgeTools, sessionLayerSourcesCurrent } from "./sol-session-knowledge";
import { iterationInstruction, iterationOrigin, locateDelivery, matchGrant, readDelivery, requireIteration, type IterationOrigin } from "./sol-iteration";
import { createHash, randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { SolDetailLayoutCommand,SolDetailLayout, SolDesignPlan, SolHistoricalSkill, SolSkillName, SolSkillVersion, SolImageSet, type SolImageRole, type SolMemoryProduct, SolPosterConfirm, SolPosterInput, SolPosterModelInput, SolPosterModelReply, SolPosterReceipt, StudioGenerationInput, StudioGenerationView } from "@brandai/contracts";
import { acceptStudioGeneration, readStudioGeneration, expireStudioGenerations, runStudioGenerationIntake } from "./studio-generation";
import { hashStudioPayload, requireStudioGenerationServices } from "./studio-generation-policy";
import { lockStudioIntake } from "./studio-intake-lock";
import { enqueueStudioGeneration } from "./studio-generation-queue";
import type { GenerateJobData } from "./workers/generate.worker";
import { ApiException } from "./api";
import { ai } from "./ai";
import { isDeepFlareV2Enabled, nativeDispatchEnabled, posterPlanner } from "./deepflare-v2/feature";
import { requireStudioMaterialProject } from "./studio-materials";
import { readStudioGenerationResults, requireArtifactWrite } from "./studio-generation-artifacts";
import { resolveStudioSelectedMaterial } from "./studio-generation-edit";
import { requireTrustedStudioBrandProjectMaterial } from "./studio-brand-materials";
import { SolDecompositionTarget } from "./sol-decomposition-identity";
import { publicSolLayerTarget, selectedSolLayer, solLayerMaterial } from "./sol-layer-material";
import { freezeStudioProjectContext } from "./studio-project-context";
import { getConfirmedRules } from "./rules";
import { enqueueStudioCopywriting } from "./studio-copywriting-queue";
import { recordUsage } from "./usage";
import { z } from "zod";
import { archivedBrandRuleCount,checkArchivedBrief,prepareSolGenerationPrompt,promptSha256,readGenerationInputAudit,solDraftHasExcludedCopy,type GenerationInputAudit } from "./sol-generation-input";
import { posterCopyPolicy } from "./sol-poster-copy";
import { solGenerationSize, solGenerationSizeIssue } from "./sol-generation-size";
import { directionGoal } from "./sol-brief-goal";
import { PosterSources, asSourceKey, searchPosterSources, sourceView, readReferenceEvidence, requireSelectedResearch, requireSelectedSource, sameSource } from "./sol-poster-references";
import { planSessionBrief, requireSolSessionLog, SessionBinding, SolSessionReplyError, type SolTextSkill } from "./sol-brief-session";
import { captureSolCheckpoint, requireSolCheckpointKey, restoreSolCheckpoint, type SolCheckpointScope } from "./sol-session-checkpoint";
import type { selectedLayerFacts } from "./sol-canvas-layer";
import { decodeOwnedCanvas } from "./owned-canvas-codec";
import { observeDetailLayout,placeSolDesign } from "../components/owned-canvas/sol-design-placement";
import { savedLayerFacts } from "./sol-saved-layer";
import { SOL_IMAGE_LIMIT, SOL_TASK_KIND, ReviewResult, inspectSelectedImage, observeSolWork, projectSolWork, sessionWork, resultIds } from "./sol-agent-work";
import { confirmedSolEditPrompt, requireSolEditComparison, assertSolEditComparisonCurrent } from "./sol-edit-comparison";
import { requireCurrentRework, resolveReworkSession } from "./studio-edit-review";
import { comparisonParents, comparisonReview, confirmedComparison, requireComparisonHistory, type ConfirmedComparison } from "./sol-comparison-receipt";
import { SolVisualExecutionReceipt,StudioConversationPixels,SolReadTool, SolConfirmEdit, SolPosterStop, SOL_QUEUED_IMAGE_CANCELLED } from "@brandai/contracts";
import { assertStudioToolMaskHeader, solMaskedEditAvailable } from "./studio-image-tools";
import { rasterizeSolEditMask, SolEditLocation, SolLocatedEdit } from "./sol-edit-mask";

import { SOL_FRESH_TURN_MINIMUM, requirePilotDelivery, protectedReviewText, reviewBudgetEvidence } from "./sol-pilot-budget";
import { pilotAccount, pilotCallLimit, pilotModel, pilotVisionModel, pilotScope } from "./sol-pilot-binding";

const kind = SOL_TASK_KIND;
const waitMs = 6 * 60_000;
const active = ["PENDING", "RUNNING"] as const;
const expired = "简报等待超时。模型回执可能尚未到达，请核对后再提交。";
const referenceConflict = "本轮同时点名了新参考并勾选了已有资料。请清除本次参考选择后查找，或去掉输入中的点名并沿用选择。";
const unavailableSession = "原对话记录暂不可用。已保存的方案和作品仍可查看，也可以开始新需求";

class SolBriefPending extends ApiException {
  constructor() {
    super(409,"上一次简报仍在处理，请查看记录。");
  }
}

const DirectionScope=z.object({briefId:SolPosterConfirm.shape.briefId,hash:z.string().regex(/^[a-f0-9]{64}$/),
  ordinals:z.array(z.number().int().min(1).max(12)).max(12)});
type DirectionScope=z.infer<typeof DirectionScope>;
const Stored = z.object({ userId: z.string(), pilotBindingId:z.string().optional(), input: SolPosterInput, assetId: z.string(), facts: SolPosterModelInput,
  layerTarget:SolDecompositionTarget.optional(),
  layoutArchives:SolDetailLayoutCommand.shape.modules.optional(),
  editLocation:SolEditLocation.optional(),
  productCopyMatched:z.boolean().optional(),
  comparisonParents: comparisonParents.optional(), confirmedComparison: confirmedComparison.optional(),
  returnedRequests:z.array(z.string()).max(4).optional(),iterationOrigin:iterationOrigin.optional(),sessionStopped:z.boolean().optional(), withdrawnAt: z.string().datetime().optional(),
  iterationFinding:z.enum(["needs_change","satisfied","unknown"]).optional(),
  skill: z.literal("brand-poster/v1").optional(),
  inheritedSources: PosterSources.optional(),
  ...sessionKnowledge.shape,
  planner: z.enum(["dsh", "company"]).optional(),
  styleHash: SolPosterInput.shape.target.shape.assetSha256.optional(),
  brandRulesHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), session:SessionBinding.optional(),
  sessionParentId: SolPosterConfirm.shape.briefId.optional(),
  directionScope:DirectionScope.optional(),
  resumedDirection:z.number().int().positive().optional() }); // Jobs queued before directionScope.
type Row = { id: string; status: string; inputJson: unknown; resultJson: unknown; createdAt: Date; error: string | null };

function ownedBriefFilter(userId:string,sessionId?:string):Prisma.AsyncTaskWhereInput {
  const owner={inputJson:{path:["userId"],equals:userId}};
  return sessionId ? {AND:[owner,{inputJson:{path:["session","id"],equals:sessionId}}]} : owner;
}

function hashBrandRules(rules: Awaited<ReturnType<typeof getConfirmedRules>>) {
  return hashStudioPayload([...rules].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function savedSources(row:Row) {
  return z.object({sources:PosterSources.optional()}).parse(row.resultJson??{}).sources;
}

const nativeSkillAudit=z.object({skill:SolSkillVersion,libraryRevision:z.string(),skills:z.array(SolSkillName),
  inheritedSkill:SolSkillName.optional(),historicalSkill:SolHistoricalSkill.optional(),
  version:z.literal("0.2.1-rc.2"),messageId:z.string().min(1),seq:z.number().int().positive()});

async function previousTextReply(workspaceId:string,projectId:string,userId:string,sessionId:string,parentId:string,
  sources?:PosterSources,target?:{assetId:string;sha256:string}) {
  // A clarification may sit between a saved answer and its revision. Follow only the actual parent chain.
  let next:string|undefined=parentId;
  let latestDirections:NonNullable<SolPosterReceipt["review"]>["directions"];
  let groupId:string|undefined;
  let inherited:Omit<z.infer<typeof SolHistoricalSkill>,"briefId">&{briefId?:string} | undefined;
  for(let depth=0;next && depth<8;depth++){
    const previous=await prisma.asyncTask.findFirst({where:{id:next,kind,workspaceId,refId:projectId,status:"SUCCEEDED",
      inputJson:{path:["userId"],equals:userId}}});
    if(!previous)return;
    const stored=Stored.parse(previous.inputJson);
    if(stored.session?.id!==sessionId || stored.withdrawnAt || stored.sessionStopped ||
      (target && (stored.assetId!==target.assetId || stored.input.target.assetSha256!==target.sha256)))return;
    await requireTextKnowledge(prisma,workspaceId,projectId,userId,stored);
    const prior=receipt(previous);
    const old=prior.review?.directions;
    if(old || (target && prior.review)){
      const priorSource=savedSources(previous);
      if(priorSource?.selected){
        if(!sources?.selected || !sameSource(priorSource.selected,sources.selected))return;
        await requireSelectedSource(prisma,workspaceId,projectId,priorSource);
      }
      if(old && !latestDirections){
        latestDirections=old;
        groupId=previous.id;
      }
      const audit=nativeSkillAudit.safeParse((previous.resultJson as {audit?:unknown}|null)?.audit);
      if(stored.planner==="dsh" && audit.success){
        const name=SolSkillName.parse(audit.data.skill.split("/")[0]);
        const recordedHistory=audit.data.historicalSkill ?? (audit.data.inheritedSkill &&
          {name:audit.data.inheritedSkill,libraryRevision:audit.data.libraryRevision});
        inherited??=recordedHistory || undefined;
        const ordinaryReview=name==="design-critique" || name==="targeted-revision";
        const history=SolHistoricalSkill.safeParse({briefId:previous.id,name,libraryRevision:audit.data.libraryRevision});
        if(!recordedHistory && history.success && audit.data.skills.includes(name) && (!target || ordinaryReview) &&
          (!inherited || (inherited.name===name && inherited.libraryRevision===history.data.libraryRevision &&
            (!inherited.briefId || inherited.briefId===previous.id)))){
          const textSkill:SolTextSkill={...history.data,scope:target?"review":"directions"};
          return {directions:latestDirections,groupId,textSkill};
        }
      }
      if(old && !target && !inherited)return {directions:latestDirections,groupId};
    }
    next=stored.session.resume ? stored.sessionParentId ?? stored.input.conversation?.parentId : undefined;
  }
  if(latestDirections)return {directions:latestDirections,groupId};
}

function checkedDirections(prior:Awaited<ReturnType<typeof previousTextReply>>,scope?:DirectionScope) {
  if(scope && (prior?.groupId!==scope.briefId || !prior.directions || hashStudioPayload(prior.directions)!==scope.hash))
    throw new ApiException(409,directionConflict);
  return prior?.directions;
}

const archivedEditNote="修改稿已归档，等待与原稿对照。可在画布核对，或另行授权一次双图视觉审阅。";
const assessedEditNotes={
  pass:"两版视觉对照显示修改要求与保留项通过机器检查，等待设计师验收。",
  fail:"两版视觉对照发现不符项，修改稿待返工。请查看对照，再决定下一次修改。",
  unknown:"两版视觉对照证据不足，请查看原稿和修改稿后决定。",
};
const missingEditInstructionNote="视觉复核发现选定初稿需要修改，但未收到可执行的改图建议。请在画布上核对原稿。";

function productCopyEvidence(matched:boolean|undefined,revision:number,original:string,allowed:string):NonNullable<SolPosterReceipt["productCopyEvidence"]> {
  if(matched===false)return {state:"unmatched"};
  // Since the first Sol version, only a unique matching product could contribute approvedCopy.
  // An empty legacy snapshot does not establish whether the product matched.
  if(!original.trim())return {state:matched ? "empty" : "unknown"};
  if(revision===0)return {state:"unknown"};
  return allowed.trim() ? {state:"confirmed",copy:allowed} : {state:"excluded"};
}

function receipt(row: Row) {
  const { input, facts, session, sessionParentId, sessionStopped,withdrawnAt, skill, planner,memoryEvidence,memoryProduct,productCopyMatched,confirmedComparison:pair,layerTarget } = Stored.parse(row.inputJson);
  const reviewed=row.status==="SUCCEEDED" ? ReviewResult.safeParse(row.resultJson) : null;
  const review=reviewed?.success ? reviewed.data : null;
  const cancelled=row.status==="SUCCEEDED" && (row.resultJson as Prisma.JsonObject|null)?.directionCancelled===true;
  const saved = row.status==="SUCCEEDED" && !review && !cancelled ? SolPosterModelReply.partial({choices:true}).extend({
    generationInputs:z.array(z.unknown()).optional(),editAssessment:SolPosterReceipt.shape.editAssessment,
    automaticComparisonAttemptAt:z.string().datetime().optional(),automaticComparisonBasis:automaticComparisonBasis.optional(),
    automaticVisualExecution:SolVisualExecutionReceipt.optional(),
    design:SolDesignPlan.optional(),deliveries:SolPosterReceipt.shape.deliveries,
    returnState:SolPosterReceipt.shape.returnState,returnNote:SolPosterReceipt.shape.returnNote,iteration:SolPosterReceipt.shape.iteration,returnStarted:z.string().datetime().optional(),
    imageRequestId: SolPosterReceipt.shape.imageRequestId, imageSet: SolPosterReceipt.shape.imageSet, sources:PosterSources.optional(),
    nativeCheckpoint:z.literal(true).optional(),
    audit:z.object({nextStep:z.enum(["ask_audience","ready"]).optional()}).passthrough().optional(),
  }).parse(row.resultJson) : null;
  const choices=saved?.choices;
  if(saved && !choices && !saved.design)throw new Error("Missing design result");
  const copy=posterCopyPolicy(session?.designNotes??input.conversation?.message??"",facts.approvedCopy);
  const trace = z.object({ seq: z.number().int().nonnegative(), reads: z.array(z.object({
    name: SolReadTool, source:z.enum(["agent","snapshot"]),
  })) }).safeParse(review?.audit??saved?.audit);
  const loaded=review?.audit.skill ?? SolSkillVersion.optional().parse(saved?.audit?.skill) ?? skill;
  const sources=savedSources(row);
  const needsInput=sources && !sources.currentOnly && !sources.selected;
  // Earlier receipts did not record whether audience was optional. Preserve their original waiting state.
  const asksAudience=!!(saved && session && !session.audience && saved.audit?.nextStep!=="ready");
  const question=review?.review.question ?? (asksAudience ? (saved?.design?"这组设计主要给谁看？":"这张海报主要给谁看？") : null);
  const directions=review?.review.directions;
  const evidence=!withdrawnAt && (choices || saved?.design || directions)
    ? productCopyEvidence(productCopyMatched,input.contextRevision,facts.approvedCopy,copy.copy) : undefined;
  const words=session?.designNotes ?? input.conversation?.message ?? "";
  const wanted=requestedQuantity(words);
  const delivered=completeDelivery(words,directions,saved?.design,!!saved?.choices);
  const deliveryCount=Number.isSafeInteger(wanted) && wanted!>0 && row.status==="SUCCEEDED" ?
    {requested:wanted,provided:directions?.items.length ?? saved?.design?.items.length ?? 0}:undefined;
  const goalStatus=row.status!=="SUCCEEDED" ? (pair && !withdrawnAt && !sessionStopped ? "partial" : undefined) : (needsInput || question) ? "waiting_user" :
    delivered ? "delivered" : "partial";
  // This exact former completion note was only written after a confirmed needs_change with no edit instruction.
  const oldUnmadeEdit=saved?.returnState==="complete" && saved.returnNote==="已核对选定初稿，本轮未提出定向改动。" &&
    saved.iteration?.reviewBriefId && !saved.iteration.editRequestId && !saved.iteration.editedVersionId;
  // A completed legacy edit has an archive. Its quality still requires a verified pair.
  const automaticAssessment=saved?.editAssessment?.automatic &&
    saved.editAssessment.automatic.comparison.outputVersionId===saved.iteration?.editedVersionId
    ? saved.editAssessment : undefined;
  const archivedEdit=!automaticAssessment && !!saved?.iteration?.editedVersionId && !!saved.iteration.editRequestId &&
    (saved.returnState==="complete" || (saved.returnState==="attention" && saved.editAssessment?.status==="pending"));
  const resultJson=row.resultJson as Prisma.JsonObject|null;
  const inputJson=row.inputJson as Prisma.JsonObject;
  const visualReceipts=[inputJson.visualExecution,inputJson.automaticVisualExecution??saved?.automaticVisualExecution].flatMap(value=>{
    const parsed=SolVisualExecutionReceipt.safeParse(value);
    return parsed.success?[parsed.data]:[];
  });
  return SolPosterReceipt.parse({ ...(visualReceipts.length && {visualReceipts}),goalStatus,deliveryCount,memoryEvidence,memoryProduct:memoryEvidence?.length ? memoryProduct : undefined,
    researchMode:input.conversation?.researchMode,
    researchStatus:review?.audit.researchStatus ?? saved?.audit?.researchStatus,
    id: row.id, withdrawnAt, mutationId: input.mutationId, target: input.target,
    activity:withdrawnAt || sessionStopped ? undefined : solWorkActivity(inputJson,row.status),
    reworkReview: input.reworkReview,
    ...(layerTarget && {layerEdit:publicSolLayerTarget(layerTarget)}),
    returnState:oldUnmadeEdit || archivedEdit?"attention":resultJson?.returnState,
    returnNote:oldUnmadeEdit?missingEditInstructionNote:archivedEdit?archivedEditNote:resultJson?.returnNote,
    editAssessment:withdrawnAt || sessionStopped ? undefined : automaticAssessment ?? (archivedEdit ? {status:"pending"} : undefined),
    iteration:resultJson?.iteration,review:pair && !withdrawnAt ? comparisonReview(pair,review?.review,row.status) : cancelled ?
      {recommendation:"本次文字方向修改已取消，原方案保持不变。",editInstruction:null,versionId:null,checkedHash:null,evidence:[]} :
      review?.review,editRequestId:review?.editRequestId,sessionStopped,
    editRegion:review && !withdrawnAt && !sessionStopped ? Stored.parse(row.inputJson).editLocation?.summary : undefined,
    design:saved?.design,deliveries:saved?.deliveries,
    planningRecord: loaded && planner ? { skill:loaded,
      omittedDesignFields:saved?.audit?.omittedDesignFields,libraryRevision:(review?.audit??saved?.audit)?.libraryRevision,skills:(review?.audit??saved?.audit)?.skills,
      historicalSkill:(review?.audit??saved?.audit)?.historicalSkill,planner,parentId:sessionParentId??input.conversation?.parentId??null,
      lastSequence: trace.success ? trace.data.seq : null,
      toolReads: trace.success ? trace.data.reads.filter(r=>r.source==="agent").map(r=>r.name) : [] } : undefined,
    product: facts.product, brand: facts.brand, productCopyEvidence:evidence, createdAt: row.createdAt.toISOString(), status: row.status, imageRequestId: saved?.imageRequestId, imageSet:saved?.imageSet,
    styleReference: input.styleAssetId && facts.styleReferenceName ? { assetId: input.styleAssetId, name: facts.styleReferenceName } : undefined,
    conversation: session && input.conversation && {message:input.conversation.message, audience:session.audience,
      designNotes:session.designNotes,
      question,questionKind:review?.review.question?"brief":asksAudience?"audience":undefined,resumed:session.resume,
      reusedDirection:!!input.conversation.direction},
    contextRevision: input.contextRevision, documentRevision: input.documentRevision, error: row.error,
    result: choices ? { choices, approvedCopy:evidence?.state==="confirmed" ? evidence.copy : "", excludedCopy:withdrawnAt ? undefined : copy.excluded, rules: facts.rules,ruleStrengths:facts.ruleStrengths,
      visualRequirements: facts.visualRequirements } : null });
}

function permit(workspaceId: string, writing: boolean) {
  if (!isDeepFlareV2Enabled(workspaceId)) throw new ApiException(404, "当前工作区未开放 Sol 简报。");
  if (writing && process.env.DEEPFLARE_V2_NATIVE_DISPATCH === "paused") throw new ApiException(503, "Sol 已暂停，仍可查看已有简报。");
}

function historicalAdvice(view: ReturnType<typeof receipt>) {
  if (view.review) {
    const directions = view.review.directions?.items.map(item => item.title + " · " + item.idea) ?? [];
    return [...directions, view.review.recommendation];
  }
  if (view.design) return view.design.items.map(item => item.title + " · " + item.ratio + " · " + item.direction);
  if (!view.result) return [];
  const { appearance, scene, detail } = view.result.choices;
  return ["外观图 · " + appearance, "场景图 · " + scene, "卖点图 · " + detail];
}

type IterationPair={parentId:string;reviewBriefId:string;versionId:string;editedVersionId:string};

function comparisonOrigins(pair:IterationPair,request?:SolPosterInput) {
  return [pair.parentId,pair.reviewBriefId].map(origin=>({inputJson:request
    ? {path:["input","conversation"],equals:{...request.conversation,compareEditFor:origin}}
    : {path:["input","conversation","compareEditFor"],equals:origin}}));
}

/** Only the independently authorized, still readable pair can establish the outcome of an archived edit. */
async function currentIterationReview(tx:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,pair:IterationPair,request?:SolPosterInput) {
  const row=await tx.asyncTask.findFirst({where:{kind,workspaceId,refId:projectId,AND:[
    {inputJson:{path:["userId"],equals:userId}},
    {OR:comparisonOrigins(pair,request)},
    {inputJson:{path:["visualAttempt"],equals:"confirmed"}},
    {inputJson:{path:["confirmedComparison","comparison","sourceVersionId"],equals:pair.versionId}},
    {inputJson:{path:["confirmedComparison","comparison","outputVersionId"],equals:pair.editedVersionId}},
  ]},orderBy:[{createdAt:"desc"},{id:"desc"}]});
  if(!row)return;
  const turn=Stored.parse(row.inputJson);
  const comparison=turn.confirmedComparison?.comparison;
  if(!comparison || turn.sessionStopped || turn.withdrawnAt || !turn.input.conversation?.inspectImage ||
      turn.input.conversation.access!=="review")return;
  try {
    // A later batch may explicitly authorize this review. Recheck its own binding, both archive hashes,
    // the frozen requirements and continued access to the sources before reusing the result.
    await requireSessionKnowledge(tx,workspaceId,projectId,userId,turn);
    await requireSelectedSource(tx,workspaceId,projectId,savedSources(row) ?? turn.inheritedSources);
  } catch(error) {
    if(error instanceof ApiException && [403,404,409,422].includes(error.status))return;
    throw error;
  }
  return {row,status:comparison.outcome};
}

const automaticComparisonBasis=z.object({assetId:z.string().min(1),planHash:z.string().regex(/^[a-f0-9]{64}$/)});
async function archivedEditAssessment(view:SolPosterReceipt,workspaceId:string,projectId:string,userId:string,row:Row,bindingId?:string) {
  const grant=view.iteration;
  if(!view.editAssessment || !grant?.versionId || !grant.editedVersionId || !grant.reviewBriefId)return {};
  if(view.editAssessment.automatic){
    const basis=automaticComparisonBasis.safeParse((row.resultJson as Prisma.JsonObject)?.automaticComparisonBasis);
    const comparison=view.editAssessment.automatic.comparison;
    if(bindingId && basis.success){
      try {
        await prisma.$transaction(tx=>assertSolEditComparisonCurrent(tx,{workspaceId,userId,bindingId},projectId,row.id,
          basis.data.assetId,comparison,basis.data.planHash));
        return {};
      } catch(error) {
        if(!(error instanceof ApiException) || ![403,404,409,422].includes(error.status))throw error;
      }
    }
    return {editAssessment:{status:"pending" as const},returnState:"attention" as const,returnNote:"原稿、改稿或要求已变更，请核对当前版本。"};
  }
  const pair={parentId:view.id,versionId:grant.versionId,editedVersionId:grant.editedVersionId,reviewBriefId:grant.reviewBriefId};
  const saved=await prisma.$transaction(tx=>currentIterationReview(tx,workspaceId,projectId,userId,pair),{isolationLevel:"RepeatableRead"});
  if(!saved)return {};
  return {editAssessment:{status:saved.status,comparisonBriefId:saved.row.id},
    returnState:saved.status==="pass" ? "complete" as const : "attention" as const,returnNote:assessedEditNotes[saved.status]};
}

type ReadMemoryScope = (product?: SolMemoryProduct) => ReturnType<typeof readDesignMemoryScope>;

async function liveReceipt(row:Row,workspaceId:string,projectId:string,userId:string,readScope?:ReadMemoryScope,
  methodProof?:string){
  const r=receipt(row), sources=savedSources(row), stored=Stored.parse(row.inputJson);
  const {memoryScopeVersion,seenReferences,seenMethods,seenInspiration}=stored;
  if(seenInspiration){
    const access=await requireStudioMaterialProject(workspaceId,userId,projectId);
    const checked=access.canWrite && !r.withdrawnAt ? await currentInspiration(workspaceId,userId,seenInspiration,stored.seenResearchId) : null;
    // The user message may contain a selected research excerpt. Do not echo
    // the message, draft, reference labels or answer after loss of access.
    if(!checked)return SolPosterReceipt.parse({id:r.id,mutationId:r.mutationId,createdAt:r.createdAt,status:r.status,
      product:r.product,brand:r.brand,target:r.target,contextRevision:r.contextRevision,documentRevision:r.documentRevision,
      result:null,error:null,withdrawnAt:r.withdrawnAt,sessionStopped:r.sessionStopped,inspirationStale:true,goalStatus:"waiting_user"});
    r.inspiration=seenInspiration.map((ref,i)=>({...ref,title:checked.cards[i]!.title}));
    if(checked.researchExcerpt)r.researchIncluded=true;
  }
  if(seenMethods && row.status==="SUCCEEDED"){
    const available=!r.withdrawnAt && !r.sessionStopped && !!r.review &&
      omniMethodKeysBound({workspaceId,projectId,userId},seenMethods) && allowsMethodPlanning(await readOmniPolicy());
    if(!available || !methodProof || methodProof!==(await import("./sol-omni-verification")).omniBriefDigest(row)) {
      // Never send restricted prose, selected images, past notes, or a usable
      // approval payload while a read is waiting for external authorization.
      return SolPosterReceipt.parse({id:r.id,mutationId:r.mutationId,createdAt:r.createdAt,status:r.status,
        product:r.product,brand:r.brand,target:r.target,contextRevision:r.contextRevision,
        documentRevision:r.documentRevision,result:null,error:null,withdrawnAt:r.withdrawnAt,sessionStopped:r.sessionStopped,
        activity:r.activity,conversation:r.conversation && {...r.conversation,designNotes:undefined,question:null,questionKind:undefined},
        researchMode:r.researchMode,methodAccess:available && !methodProof?"check":"unavailable"});
    }
    requireMethodAttributions(r.review!,seenMethods);
    r.methodAccess="verified";
  }
  if (stored.seenLayers?.length && !await sessionLayerSourcesCurrent(prisma,workspaceId,projectId,userId,stored.seenLayers)) {
    return SolPosterReceipt.parse({id:r.id,mutationId:r.mutationId,createdAt:r.createdAt,status:r.status,product:r.product,brand:r.brand,
      target:r.target,contextRevision:r.contextRevision,documentRevision:r.documentRevision,result:null,error:null,goalStatus:"waiting_user",
      review:{versionId:null,checkedHash:null,evidence:[],editInstruction:null,recommendation:"本次对话引用的图层已撤回或访问权限已变化，请重新选择。"}});
  }
  if (stored.confirmedComparison || stored.comparisonParents?.length) {
    try {
      await prisma.$transaction(tx => requireComparisonHistory(tx, workspaceId, projectId, userId, stored.comparisonParents, stored));
    } catch (err) {
      if (!(err instanceof ApiException) || ![403,404,409,422].includes(err.status)) throw err;
      return {...r, goalStatus:"waiting_user" as const, result:null, design:undefined, deliveryCount:undefined, memoryEvidence:undefined,
        productCopyEvidence:undefined, review:{versionId:null,checkedHash:null,evidence:[],editInstruction:null,
          recommendation:"原稿、修改稿或访问权限已变化。请重新选择可查看的版本。"},
        conversation:r.conversation && {...r.conversation,designNotes:undefined,question:null,questionKind:undefined}};
    }
  }
  const references=sources ? await sourceView(prisma,workspaceId,projectId,sources) : undefined;
  const scope = memoryScopeVersion ? await (readScope ? readScope(stored.memoryProduct) :
    readDesignMemoryScope(prisma,workspaceId,projectId,userId,stored.memoryProduct)) : undefined;
  const memoryStale=!!memoryScopeVersion && memoryScopeVersion!==scope?.version;
  const sourceStale=references?.stale || !await referencesCurrent(prisma,workspaceId,projectId,seenReferences);
  if(!memoryStale && !sourceStale)return {...r,references,...await archivedEditAssessment(r,workspaceId,projectId,userId,row,stored.pilotBindingId)};
  const advice=!seenMethods && !seenInspiration && memoryStale && !sourceStale && !r.withdrawnAt && row.status==="SUCCEEDED" && scope &&
    scope.matchesEarlierVersion(memoryScopeVersion,stored.brandRulesHash===hashBrandRules(scope.rules)) ? historicalAdvice(r) : [];
  return {...r,references:references && {...references,stale:sourceStale,selected:null,research:undefined},memoryStale,
    ...(advice.length ? {memoryHistory:advice} : {}),
    goalStatus:"waiting_user" as const,review:undefined,result:null,design:undefined,deliveryCount:undefined,memoryEvidence:undefined,productCopyEvidence:undefined,
    editRegion:undefined,...(r.editAssessment && {editAssessment:{status:"pending" as const},returnState:"attention" as const,
      returnNote:"引用资料已变化，请核对当前可用的原稿与改稿。"}),
    conversation:r.conversation && {...r.conversation,designNotes:undefined,question:null,questionKind:undefined}};
}

/** Resolve an explicit brief link from business facts. Never resume its DSH checkpoint or copy a grant. */
export async function requireCanvasBrief(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,
  briefId:string,bindingId:string,revision:number,fromCanvas=false,requery=false,
  canvas?:import("./owned-canvas-model").OwnedCanvasDocument) {
  const row=await db.asyncTask.findFirst({where:{kind,workspaceId,refId:projectId,id:briefId,status:"SUCCEEDED",...ownedBriefFilter(userId)}});
  const unavailable=()=>new ApiException(409,"原对话已变化或不适用于当前画布，请核对商品后重新开始。");
  if(!row)throw unavailable();
  const stored=Stored.parse(row.inputJson);
  const {input,session,assetId}=stored;
  if(!session || stored.planner!=="dsh" || stored.pilotBindingId!==bindingId || stored.layerTarget ||
    stored.sessionStopped || stored.withdrawnAt || !input.conversation ||
    (!fromCanvas && (requery ? input.documentRevision>=revision : input.documentRevision!==revision)))throw unavailable();
  const chain=await sessionWork(db,workspaceId,projectId,userId,session.id);
  if(chain.withdrawn || chain.stopped)throw unavailable();
  await requireSessionKnowledge(db,workspaceId,projectId,userId,stored);
  await requireSelectedSource(db,workspaceId,projectId,savedSources(row));
  const doc=await db.editorDocument.findUnique({where:{projectId},select:{workspaceId:true,revision:true,canvas:true}});
  if(!doc || doc.workspaceId!==workspaceId || doc.revision!==revision)throw unavailable();
  const selected=await resolveStudioSelectedMaterial(db,workspaceId,projectId,input.target,doc.canvas);
  if(selected.assetId!==assetId)throw unavailable();
  if(hashBrandRules(await getConfirmedRules(workspaceId,{respectKitAvailability:true,client:db}))!==stored.brandRulesHash)
    throw new ApiException(409,"品牌规范已更新，请重新核对设计需求。");
  const view=receipt(row);
  // Follow explicit successful parents, never later siblings from the session.
  const lineage:typeof chain.rows=[];
  const byId=new Map(chain.rows.map(entry=>[entry.id,entry]));
  const ids:string[]=[];
  let permitted:Set<string>|undefined;
  let next:string|undefined=briefId;
  while(next){
    const linked=byId.get(next);
    if(!linked)throw unavailable();
    byId.delete(next);
    const prior=Stored.parse(linked.inputJson);
    if(prior.pilotBindingId!==bindingId || prior.session?.id!==session.id)throw unavailable();
    lineage.unshift(linked);
    ids.unshift(...resultIds(linked.resultJson).filter(id=>!permitted || permitted.has(id)));
    // An approved review may cover just one draft. Keep its own later edit, but
    // do not recover sibling files when stepping back to the generating brief.
    if(prior.returnedRequests)permitted=new Set(prior.returnedRequests.filter(id=>!permitted || permitted.has(id)));
    next=prior.session.resume ? prior.sessionParentId??prior.input.conversation?.parentId : undefined;
  }
  const work=await projectSolWork(db,{workspaceId,projectId,userId},lineage,ids,canvas);
  return {work,contextRevision:input.contextRevision,product:{assetId,assetSha256:input.target.assetSha256},
    excludedCopy:posterCopyPolicy(session.designNotes??input.conversation.message,stored.facts.approvedCopy).excluded,
    goal:session.designNotes||input.conversation.message,question:view.conversation?.question ?? view.review?.question ?? undefined};
}

/** A direct return to an older source must not move the project history cursor. */
export async function readCanvasBrief(workspaceId:string,projectId:string,userId:string,rawId:string){
  permit(workspaceId,false);
  await requireStudioMaterialProject(workspaceId,userId,projectId);
  const id=SolPosterConfirm.shape.briefId.parse(rawId);
  const row=await prisma.asyncTask.findFirst({where:{kind,workspaceId,refId:projectId,id,...ownedBriefFilter(userId)}});
  if(!row)throw new ApiException(404,"原对话已不可用。");
  return liveReceipt(row,workspaceId,projectId,userId);
}

/** This endpoint only consumes a single-use Worker receipt for the same
 * immutable brief. No Web handler waits on Omni or accepts client proof. */
export async function readMethodBrief(workspaceId:string,projectId:string,userId:string,briefId:string,ticket?:string) {
  permit(workspaceId,false);
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  const {verifyOmniBrief}=await import("./sol-omni-verification");
  const check=await verifyOmniBrief({workspaceId,projectId,userId},briefId,ticket);
  if(check.status==="pending")return {ticket:check.ticket};
  if(check.status!=="verified")throw new ApiException(409,methodUnavailable);
  const row=await prisma.asyncTask.findFirst({where:{kind,workspaceId,refId:projectId,id:briefId,
    status:"SUCCEEDED",...ownedBriefFilter(userId)}});
  if(!row)throw new ApiException(409,methodUnavailable);
  const verified=await liveReceipt(row,workspaceId,projectId,userId,undefined,check.proof);
  if(verified.methodAccess!=="verified" || !verified.review || verified.memoryStale || verified.references?.stale)
    throw new ApiException(409,methodUnavailable);
  return verified;
}

export async function listPosterBriefs(workspaceId: string, projectId: string, userId: string, before?: string | null) {
  return (await posterBriefPage(workspaceId,projectId,userId,before)).rows;
}

/** A navigation hint only. Do not replay a visual grant or return the question
 * in a header. Newer, withdrawn or stale briefs suppress the old shortcut. */
export async function latestPhotoReviewRevision(workspaceId:string,projectId:string,userId:string) {
  permit(workspaceId, false);
  await requireStudioMaterialProject(workspaceId,userId,projectId);
  const row=await prisma.asyncTask.findFirst({where:{workspaceId,refId:projectId,kind,...ownedBriefFilter(userId)},
    orderBy:[{createdAt:"desc"},{id:"desc"}]});
  if(!row || row.status!=="SUCCEEDED")return;
  const stored=Stored.safeParse(row.inputJson);
  if(!stored.success || stored.data.withdrawnAt || stored.data.sessionStopped)return;
  const turn=stored.data.input.conversation;
  if(!turn?.inspectImage || turn.access!=="review" || turn.compareEditFor || stored.data.layerTarget)return;
  const view=await liveReceipt(row,workspaceId,projectId,userId);
  if(!view.review || view.memoryStale || view.references?.stale)return;
  const evidence=view.visualReceipts?.some(r=>r.scope==="source_asset" && r.state==="valid" &&
    r.inputSha256===view.target.assetSha256 && r.serviceDispatch==="attempted" &&
    r.provider?.requestId===r.requestId && r.provider.dispatch==="attempted");
  if(evidence)return view.documentRevision;
}

export async function posterBriefPage(workspaceId: string, projectId: string, userId: string, before?: string | null) {
  permit(workspaceId, false);
  const access=await requireStudioMaterialProject(workspaceId, userId, projectId);
  const where = { workspaceId, refId: projectId, kind, inputJson: { path: ["userId"], equals: userId } };
  await prisma.asyncTask.updateMany({ where: { ...where, status: { in: [...active] }, expiresAt: { lte: new Date() } },
    data: { status: "FAILED", error: expired } });
  let cutoff: Prisma.AsyncTaskWhereInput = {};
  if (before !== null && before !== undefined) {
    const id = SolPosterConfirm.shape.briefId.parse(before);
    const anchor = await prisma.asyncTask.findFirst({where:{...where,id},select:{createdAt:true}});
    if (!anchor) throw new ApiException(404,"这份历史方案不可用，请刷新后重试。");
    cutoff = { OR: [{createdAt:{lt:anchor.createdAt}},{createdAt:anchor.createdAt,id:{lt:id}}] };
  }
  const rows=await prisma.asyncTask.findMany({ where: {...where,...cutoff}, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20 });
  const scopes = new Map<string, ReturnType<ReadMemoryScope>>();
  const readScope: ReadMemoryScope = product => {
    const key = product ? JSON.stringify([product.assetId, product.assetSha256]) : "";
    const pending = scopes.get(key) ?? readDesignMemoryScope(prisma, workspaceId, projectId, userId, product);
    scopes.set(key, pending);
    return pending;
  };
  return {rows:await Promise.all(rows.map(row=>liveReceipt(row,workspaceId,projectId,userId,readScope))),
    canArrangeDetail:pilotAccount(workspaceId,userId) && access.canWrite};
}

function appendBrief(notes:string|undefined,message:string) {
  if(!notes)return message;
  return notes===message || notes.endsWith("\n"+message) ? notes : notes+"\n"+message;
}

// Older failed turns may themselves be missing an earlier failed revision.
// Follow only explicit user-parent links in the already scoped session. Never
// import a failed tool result, generated review instruction, access or grant.
function failedRequirements(last:z.infer<typeof Stored>,checkpoint:string,
  rows:Awaited<ReturnType<typeof sessionWork>>["rows"]) {
  const turns:NonNullable<z.infer<typeof Stored>["input"]["conversation"]>[]=[];
  let current=last;
  for(let depth=0;depth<8;depth++){
    const turn=current.input.conversation;
    if(!turn?.parentId || current.withdrawnAt || current.sessionStopped ||
      current.userId!==last.userId || current.planner!=="dsh" || current.pilotBindingId!==last.pilotBindingId ||
      !current.session?.resume || current.session.id!==last.session?.id || current.session.affinity!==last.session?.affinity ||
      (current.sessionParentId ?? turn.parentId)!==checkpoint)break;
    if(!current.returnedRequests && !current.iterationOrigin)turns.unshift(turn);
    if(turn.parentId===checkpoint)return turns;
    const parent=rows.find(r=>r.id===turn.parentId && r.status==="FAILED");
    if(!parent)break;
    current=Stored.parse(parent.inputJson);
  }
  throw new ApiException(409,unavailableSession+"。");
}

const directionConflict="原文字方案或修改范围已变化，请核对原稿后再继续。";

// Rows come from sessionWork, scoped to this workspace, project, actor and session.
// The model checkpoint can skip failed turns. The user parent chain must not.
function pendingDirections(rows:Awaited<ReturnType<typeof sessionWork>>["rows"],parentId:string,
  session:SessionBinding,bindingId:string|undefined,message:string):DirectionScope|undefined {
  let next:string|undefined=parentId;
  const legacy:string[]=[];
  let saved:DirectionScope|undefined;
  for(let depth=0;next && depth<8;depth++){
    const row=rows.find(item=>item.id===next);
    if(!row)break;
    const prior=Stored.parse(row.inputJson);
    const turn=prior.input.conversation;
    if(!turn || prior.planner!=="dsh" || prior.session?.id!==session.id || prior.pilotBindingId!==bindingId ||
      prior.session.affinity!==session.affinity || prior.sessionStopped || prior.withdrawnAt ||
      prior.returnedRequests || prior.iterationOrigin)break;
    if(row.status==="SUCCEEDED" && (row.resultJson as Prisma.JsonObject|null)?.directionCancelled===true){
      // Cancellation ends the selection; a new explicit edit can still name an item in the original group.
      if(!prior.directionScope || prior.directionScope.ordinals.length)throw new ApiException(409,directionConflict);
    }else if(row.status==="SUCCEEDED"){
      const result=ReviewResult.safeParse(row.resultJson);
      if(!result.success)break;
      const review=result.data.review;
      if(review.directions){
        // A partial generation plan can retain drafts 1 and 3. Their array positions are not direction numbers.
        if(review.question || review.directions.items.some(item=>item.draftNumber!==undefined))break;
        const hash=hashStudioPayload(review.directions);
        if(saved && (saved.briefId!==row.id || saved.hash!==hash))throw new ApiException(409,directionConflict);
        const count=review.directions.items.length;
        let ordinals=saved?.ordinals;
        for(const text of legacy)ordinals=directionSelection(text,ordinals,count);
        ordinals=directionSelection(message,ordinals,count);
        if(!ordinals)return;
        if(ordinals.some(i=>i<1 || i>count))throw new ApiException(422,"请选择原方案中存在的方向。");
        return {briefId:row.id,hash,ordinals};
      }
      if(!review.question && !prior.directionScope)break;
    }else if(row.status!=="FAILED")break;
    // Stop interpreting old messages as soon as a persisted selection is found.
    if(!saved){
      if(prior.directionScope)saved=prior.directionScope;
      else legacy.unshift(turn.message);
    }
    next=prior.session.resume ? turn.parentId : undefined;
  }
  if(saved)throw new ApiException(409,directionConflict);
}

export async function createPosterBrief(workspaceId: string, projectId: string, userId: string, raw: unknown, requiredSession?:string, origin?:IterationOrigin) {
  permit(workspaceId, true);
  await requireStudioMaterialProject(workspaceId, userId, projectId, true);
  const pilot = pilotScope(workspaceId,userId);
  const input = SolPosterInput.parse(raw);
  pilotModel(pilot,"text");
  if(input.conversation?.inspectImage) await pilotVisionModel(pilot);
  const id = "spb_" + createHash("sha256").update(JSON.stringify([workspaceId, projectId, userId, input.mutationId])).digest("hex");
  const row = await prisma.$transaction(async tx => {
    // Serialize the per-workspace budget even when two projects submit simultaneously.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await requireArtifactWrite(tx, workspaceId, projectId, userId);
    const previous = await tx.asyncTask.findUnique({ where: { id } });
    if (previous) {
      const prior=Stored.parse(previous.inputJson);
      if(requiredSession && prior.session?.id===requiredSession && prior.returnedRequests?.length &&
        prior.iterationOrigin?.targetRequestId===origin?.targetRequestId && prior.iterationOrigin?.versionId===origin?.versionId)return previous;
      if(requiredSession || prior.iterationOrigin)throw new ApiException(409,"原回读任务的作品或授权已变化。");
      if (JSON.stringify(prior.input) !== JSON.stringify(input)) throw new ApiException(409, "同一次提交的商品或版本已经变化。");
      return previous;
    }
    if(input.conversation?.reference && userReferenceIntent(input.conversation.message).target)
      throw new ApiException(422,referenceConflict);
    const requestedMode=input.conversation?.researchMode;
    if(requestedMode && (input.reworkReview || requiredSession || posterPlanner(workspaceId)!=="dsh"))
      throw new ApiException(422,"研究模式只用于 Sol 设计方案，请单独发起需求。");
    if(input.conversation && (requestedMode==="deep" || requestedMode==="independent") &&
      (userReferenceIntent(input.conversation.message).target || (requestedMode==="deep" && !methodResearchTurn(input.conversation))))
      throw new ApiException(422,"研究模式和指定参考的范围冲突。请单独研究方法或选择原案例。");
    if (input.reworkReview) {
      const priorTurn = await tx.asyncTask.findFirst({ where: { kind, workspaceId, refId: projectId, AND: [
        { inputJson: { path: ["userId"], equals: userId } },
        { inputJson: { path: ["input","reworkReview","versionId"], equals: input.reworkReview.versionId } },
        { inputJson: { path: ["input","reworkReview","revision"], equals: input.reworkReview.revision } },
      ] } });
      if (priorTurn) {
        const priorInput = Stored.parse(priorTurn.inputJson).input;
        if (JSON.stringify({ ...priorInput, mutationId: input.mutationId }) !== JSON.stringify(input))
          throw new ApiException(409, "本次返工已有工单，请从原工单查看。");
        return priorTurn;
      }
    }
    const now = new Date();
    const pending = await tx.asyncTask.count({ where: { kind, workspaceId, refId: projectId,
      inputJson: { path: ["userId"], equals: userId }, status: { in: [...active] }, expiresAt: { gt: now } } });
    if (pending) throw new SolBriefPending();
    if (await tx.asyncTask.count({ where: { kind, workspaceId, createdAt: { gt: new Date(+now - 60000) } } }) >= 5)
      throw new ApiException(429, "本分钟简报已达上限，请稍后再试。");
    const doc = await tx.editorDocument.findUnique({ where: { projectId }, select: { canvas: true, workspaceId: true, revision: true } });
    // A server-created review or iteration can overlap the canvas projecting its results.
    // Resolve the same target in the latest saved document before accepting it.
    const returning = requiredSession && input.conversation?.access === "review" && !input.conversation.inspectImage;
    const resolveCurrent = origin || returning;
    if (doc?.workspaceId !== workspaceId || (!resolveCurrent && doc.revision !== input.documentRevision))
      throw new ApiException(409, "画布已更新，请保存后再选商品。");
    const acceptedInput = resolveCurrent ? {...input,documentRevision:doc.revision} : input;
    const layerTarget=await selectedSolLayer(tx,{workspaceId,projectId,userId},input,doc.canvas);
    if(input.conversation?.locateEditRegion && (layerTarget || !solMaskedEditAvailable(pilot)))
      throw new ApiException(422,"当前作品或试点模型暂不支持自动准备选区。");
    const {assetId}=layerTarget ?? await resolveStudioSelectedMaterial(tx, workspaceId, projectId, input.target, doc.canvas);
    const reworkSession = input.reworkReview ? await resolveReworkSession(tx, { workspaceId, projectId, userId }, input, assetId) : undefined;
    const material=layerTarget ? solLayerMaterial(layerTarget) : await requireTrustedStudioBrandProjectMaterial(tx, workspaceId, projectId, assetId, input.target.assetSha256);
    if (input.conversation?.compareEditFor) {
      const evidence=await requireSolEditComparison(tx,pilot,projectId,input.conversation.compareEditFor,assetId,input.target.assetSha256);
      if(evidence.iterationPair && !input.styleAssetId){
        // Another tab may have completed this exact parent-card action while confirmation was open.
        const prior=await currentIterationReview(tx,workspaceId,projectId,userId,evidence.iterationPair,input);
        if(prior && !Stored.parse(prior.row.inputJson).input.styleAssetId)return prior.row;
        const unsettled=await tx.asyncTask.findFirst({where:{kind,workspaceId,refId:projectId,AND:[
          {inputJson:{path:["userId"],equals:userId}},
          {OR:comparisonOrigins(evidence.iterationPair,input)},
          {inputJson:{path:["assetId"],equals:assetId}},
          {inputJson:{path:["visualAttempt"],equals:"requested"}},
        ]},select:{id:true}});
        if(unsettled)throw new ApiException(409,"这份改稿已有双图视觉请求在等回执，请先核对原任务。");
      }
    }
    const context = await freezeStudioProjectContext(tx, workspaceId, projectId, input.contextRevision);
    const style = input.styleAssetId ? context.materials.find(item => item.role === "STYLE" && item.assetId === input.styleAssetId) : undefined;
    if (input.styleAssetId && (!style || style.assetId === assetId))
      throw new ApiException(422, "请从本项目已保存的风格素材中选择另一张参考图。");
    const brand = await tx.brandWorkspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } });
    const rules = await getConfirmedRules(workspaceId, { respectKitAvailability: true, client: tx });
    const products = context.materials.filter(item => item.role === "PRODUCT");
    const matched = products.length === 1 && products[0]?.assetId === assetId
      && products[0].assetSha256 === input.target.assetSha256;
    // A project can hold several products. Keep product-specific claims and styling tied to the selected material.
    const useProjectGoal = matched || products.length === 0;
    const parsed = SolPosterModelInput.safeParse({ product: material.fileName, brand: brand.name,
      ...(style && { styleReferenceName: style.name }),
      goal: useProjectGoal ? context.facts.goal : "", audience: useProjectGoal ? context.facts.audience : "",
      visualRequirements: matched ? context.facts.visualRequirements : "", approvedCopy: matched ? context.facts.approvedCopy : "",
      rules: rules.map(rule => rule.summary),
      ...(rules.length && rules.every(rule=>rule.strength) ? {ruleStrengths:rules.map(rule=>rule.strength)} : {}) });
    if (!parsed.success) throw new ApiException(422, "已确认的项目或品牌资料超过本次简报的容量，请检查资料。");
    const brandRulesHash = hashBrandRules(rules);
    let returnedRequests:string[]|undefined;
    let session: SessionBinding | undefined;
    let sessionParentId: string | undefined;
    let directionScope:DirectionScope|undefined;
    let inheritedSources: PosterSources | undefined;
    let inheritedComparisons: string[] | undefined;
    let memory:z.infer<typeof sessionKnowledge>=layerTarget ? {} : { memoryProduct: { assetId, assetSha256: input.target.assetSha256 } };
    const planner = posterPlanner(workspaceId);
    if((input.conversation?.access || input.conversation?.inspectImage) && planner!=="dsh")throw new ApiException(409,"当前规划器未开放作品审阅。");
    if (input.conversation) {
      if (!planner) throw new ApiException(503, "当前环境未启用 Sol 连续对话。");
      // A server return or an authenticated human rework can continue its own older session.
      const last = await tx.asyncTask.findFirst({where:{kind,workspaceId,refId:projectId,
        ...ownedBriefFilter(userId,requiredSession ?? reworkSession)},orderBy:[{createdAt:"desc"},{id:"desc"}]});
      const latest=last && input.conversation.parentId ? Stored.parse(last.inputJson) : undefined;
      if (latest && latest.pilotBindingId!==pilot.bindingId) throw new ApiException(409,"原会话的绑定已变更，请开始新需求。");
      if (input.conversation.parentId && input.conversation.parentId!==last?.id)
        throw new ApiException(409, "对话已有更新，请刷新记录后继续。");
      // brandRulesHash already binds each strength. Keep the identity of sessions saved before labels were exposed.
      const affinityFacts={...parsed.data,ruleStrengths:undefined};
      const affinity = createHash("sha256").update(JSON.stringify([workspaceId,projectId,userId,assetId,
        input.target.assetSha256,input.target.shapeId,input.contextRevision,affinityFacts,brandRulesHash,
        ...(style ? [style.assetId, style.assetSha256] : []), ...(planner === "company" ? [planner] : [])])).digest("hex");
      if(latest?.sessionStopped)
        throw new ApiException(409,"这项任务已终止，请从新需求开始。");
      let previousRow = last?.status==="SUCCEEDED" && latest ? last : null;
      let previous = previousRow ? latest : undefined;
      // A failed turn has no usable runtime snapshot. Its accepted user input
      // is still authoritative, but never supplies permissions or tool state.
      const failed = last?.status==="FAILED" && planner==="dsh" && !requiredSession &&
        latest?.planner===planner && latest.session ? latest : undefined;
      const recovering = failed?.session?.resume;
      if(failed && (failed.withdrawnAt || failed.session!.affinity!==affinity))
        throw new ApiException(409,"上次提交未完成，商品或资料已变化。请核对后继续，或从新需求开始。");
      if (recovering) {
        // The request still names the latest card for concurrency and idempotency.
        // Resume from the saved parent of the failed turn, without replaying it.
        const savedParentId=failed.sessionParentId ?? failed.input.conversation?.parentId;
        if (!savedParentId) throw new ApiException(409,unavailableSession+"。");
        previousRow=await tx.asyncTask.findFirst({where:{id:savedParentId,kind,workspaceId,refId:projectId,status:"SUCCEEDED",
          inputJson:{path:["userId"],equals:userId}}});
        previous=previousRow ? Stored.parse(previousRow.inputJson) : undefined;
        if (!previous?.session || previous.session.id!==failed.session?.id || previous.pilotBindingId!==pilot.bindingId ||
          previous.planner!==planner || previous.withdrawnAt || previous.sessionStopped)
          throw new ApiException(409,unavailableSession+"。");
        sessionParentId=savedParentId;
      }
      const previousSession = previous?.session;
      const chain=previousSession ? await sessionWork(tx,workspaceId,projectId,userId,previousSession.id) : null;
      if(chain?.stopped)throw new ApiException(409,"这项设计任务已终止。请从新需求开始。");
      const descendant=planner==="dsh" && previous?.planner===planner && previous.brandRulesHash===brandRulesHash &&
        previous.input.contextRevision===input.contextRevision && previous.styleHash===style?.assetSha256 && !!chain?.ids.length &&
        await tx.studioGeneratedMaterial.findFirst({where:{workspaceId,projectId,userId,assetId,sha256:input.target.assetSha256,
          requestId:{in:chain.ids},status:"SUCCEEDED"},select:{versionId:true}});
      const priorSources=previousRow ? savedSources(previousRow) : undefined;
      // Never restore external material or its session checkpoint under an
      // independent grant. Keep the old discussion intact for a deliberate return.
      if(requestedMode==="independent" && (priorSources && !priorSources.currentOnly ||
        [latest,previous].some(item=>item?.seenMethods || item?.seenInspiration || item?.seenReferences?.length || item?.memoryEvidence?.length)))
        throw new ApiException(409,"原会话包含参考资料，请从新需求开始独立创作。");
      if(requestedMode==="deep" && (priorSources || latest?.seenInspiration || layerTarget))
        throw new ApiException(409,"请另开需求研究 Omni 方法，保留原会话的参考范围。");
      const changingToLocal=input.conversation.reference==="current-only" && !priorSources?.currentOnly;
      const validMemory=!previous || await sessionKnowledgeCurrent(tx,workspaceId,projectId,userId,previous);
      const priorView=priorSources && !priorSources.currentOnly ? await sourceView(tx,workspaceId,projectId,priorSources) : undefined;
      const validSources=!priorView || (!priorView.stale && priorView.candidates.length===priorSources!.candidates.length);
      const resume = !!previousSession && !chain?.withdrawn && validMemory && validSources && !changingToLocal &&
        (previousSession.affinity===affinity || previousSession.rootAffinity===affinity || !!descendant);
      if (previous?.seenMethods && !changingToLocal && (!resume || !methodResearchTurn(input.conversation) ||
        !!requiredSession || !!reworkSession || !!layerTarget))
        throw new ApiException(409,methodUnavailable);
      if (recovering && !resume)
        throw new ApiException(409,"上次提交未完成，原会话的作品或资料已变化。请核对后继续，或从新需求开始。");
      if (resume && previous && previousRow && (previous.confirmedComparison || previous.comparisonParents?.length)) {
        inheritedComparisons=comparisonParents.parse([...new Set([...(previous.comparisonParents ?? []), ...(previous.confirmedComparison ? [previousRow.id] : [])])]);
        await requireComparisonHistory(tx, workspaceId, projectId, userId, inheritedComparisons);
      }
      if(resume && previous)memory=sessionKnowledge.parse(previous);
      // Never detach a failed or resumed discussion from its exact dependencies.
      // A different task or a different grant requires a fresh conversation.
      if(latest?.seenInspiration && (!resume || !memory.seenInspiration)) throw new ApiException(409,inspirationUnavailable);
      if(input.conversation.inspiration) {
        if(!await currentInspiration(workspaceId,userId,input.conversation.inspiration,input.conversation.researchId,tx))
          throw new ApiException(409,inspirationUnavailable);
        memory.seenInspiration=input.conversation.inspiration;
        memory.seenResearchId=input.conversation.researchId;
      }
      if(memory.seenInspiration && (planner!=="dsh" || !inspirationTextTurn(input.conversation) || input.styleAssetId ||
          requiredSession || input.reworkReview || layerTarget))throw new ApiException(409,inspirationUnavailable);
      if(requiredSession && (!resume || previousSession?.id!==requiredSession || planner!=="dsh"))throw new ApiException(409,"原任务会话或资料已经变化。");
      if(input.conversation.inspectImage && resume && chain!.rows.filter(item=>Stored.parse(item.inputJson).input.conversation?.inspectImage).length>=2)
        throw new ApiException(429,"本任务的两次视觉检查额度已用完。");
      if(planner==="dsh" && resume && chain!.rows.length>=8)throw new ApiException(429,"此任务已达到八轮上限，可查看已有结果或开始新任务。");
      if(requiredSession && last){
        returnedRequests=resultIds(last.resultJson);
        if(origin){
          const original=receipt(last);
          const grant=original.iteration;
          if(!grant || !["waiting","waiting_canvas"].includes(original.returnState??"") || last.id!==origin.briefId ||
            returnedRequests[grant.index]!==grant.targetRequestId || grant.targetRequestId!==origin.targetRequestId ||
            !await tx.studioGeneratedMaterial.count({where:{workspaceId,projectId,userId,requestId:grant.targetRequestId,versionId:origin.versionId,
              assetId,sha256:input.target.assetSha256,status:"SUCCEEDED"}}))
            throw new ApiException(409,"初稿或复核授权已变化。");
          returnedRequests=[origin.targetRequestId];
          await tx.asyncTask.update({where:{id:last.id},data:{resultJson:{...(last.resultJson as Prisma.JsonObject),returnState:"reviewing",
            returnNote:"正在核对这一版初稿及已批准的修改范围。",iteration:{...grant,versionId:origin.versionId,reviewBriefId:id}}}});
        }
      }
      if(resume)inheritedSources=priorSources;
      const pick=input.conversation.reference;
      if(pick){
        if(pick==="current-only" && priorSources)inheritedSources={search:priorSources.search,candidates:[],selected:null,currentOnly:true};
        else {
          if(!inheritedSources || pick==="current-only")throw new ApiException(409,"参考列表已变化，请在当前商品重新查找。");
          if(!inheritedSources.candidates.some(k=>sameSource(k,pick)))throw new ApiException(409,"请从本次找到的参考中选择。");
          inheritedSources={...inheritedSources,selected:pick,currentOnly:false};
          await requireSelectedSource(tx,workspaceId,projectId,inheritedSources);
        }
      }
      let history=resume ? previousSession?.designNotes || previous?.input.conversation?.message : undefined;
      let audience=resume ? previousSession?.audience : undefined;
      const message=input.conversation.message;
      if(recovering && chain && sessionParentId){
        for(const turn of failedRequirements(failed,sessionParentId,chain.rows)){
          history=appendBrief(history,turn.message);
          audience=turn.audience || audience;
        }
      }else if(failed && !failed.returnedRequests && !failed.iterationOrigin){
        // A failed first turn has no checkpoint. Start a clean runtime with its brief only.
        history=failed.session?.designNotes ?? failed.input.conversation?.message;
        audience=failed.session?.audience;
      }
      const designNotes=appendBrief(history,message);
      if (designNotes.length > 4000) throw new ApiException(422, "累计需求过长，请选择「从新需求开始」，提交整理后的要求。");
      session = {id:resume ? previousSession!.id : id.slice(4),affinity,resume,designNotes,...(planner==="dsh" && {rootAffinity:resume ? previousSession!.rootAffinity??previousSession!.affinity : affinity,turnNumber:resume ? chain!.rows.length+1 : 1}),
        audience:input.conversation.audience || audience || parsed.data.audience};
      if(planner==="dsh" && resume && chain && input.conversation.parentId && !requiredSession && !reworkSession)
        directionScope=pendingDirections(chain.rows,input.conversation.parentId,session,pilot.bindingId,message);
    }
    if (reworkSession && (!session?.resume || session.id !== reworkSession)) throw new ApiException(409, "原返工会话或资料已经变化，请重新核对。");
    if (layerTarget && !memory.seenLayers?.some(layer=>layer.fileVersion===layerTarget.fileVersion)) {
      memory.seenLayers=[...(memory.seenLayers??[]),layerTarget];
      if (memory.seenLayers.length>8) throw new ApiException(409,"本轮已引用八个图层版本，请开始新任务。");
    }
    const selected = input.conversation?.detailSelection;
    const layoutArchives = selected ? (await inspectRequestedLayout(tx,workspaceId,projectId,userId,input,selected,doc.canvas)).modules : undefined;
    return tx.asyncTask.create({ data: { id, jobId: id, kind, workspaceId, refId: projectId,
      inputJson: { userId, pilotBindingId:pilot.bindingId, input:acceptedInput, assetId,...(layoutArchives && {layoutArchives}),...(layerTarget && {layerTarget}),productCopyMatched:matched,...memory,...(inheritedComparisons && {comparisonParents:inheritedComparisons}),...(origin && {iterationOrigin:origin}),...(returnedRequests && {returnedRequests}), facts: parsed.data, ...(planner!=="dsh" && {skill:"brand-poster/v1"}), ...(inheritedSources && {inheritedSources}), brandRulesHash,
        ...(sessionParentId && {sessionParentId}),...(directionScope && {directionScope}),
        ...(style && {styleHash: style.assetSha256}), ...(session && planner && {session, planner}) }, expiresAt: new Date(+now + waitMs) } });
  });
  return liveReceipt(row,workspaceId,projectId,userId);
}

const posterRoles:SolImageRole[]=["appearance","scene","detail"];
async function preparePosterDrafts(tx:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,
  row:Row,view:ReturnType<typeof receipt>,roles:SolImageRole[],confirmation:z.infer<typeof SolPosterConfirm>,readOnly=false){
  const { input, assetId, facts, session, brandRulesHash, styleHash, directionScope, resumedDirection } = Stored.parse(row.inputJson);
  await requireSessionKnowledge(tx,workspaceId,projectId,userId,row.inputJson);
  if (directionScope || resumedDirection || view.status !== "SUCCEEDED" || (!view.result && !view.design) || !session || view.conversation?.question ||
      (input.conversation?.access && input.conversation.access!=="suggest"))
    throw new ApiException(409, "请先完成可出图的设计方案并答复待确认问题。");
  const latest = await tx.asyncTask.findFirst({ where: {kind,workspaceId,refId:projectId,inputJson:{path:["userId"],equals:userId}}, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
  if (latest?.id !== row.id) throw new ApiException(409, "简报已有更新，请确认最新一版。");
  if (confirmation.target.shapeId !== input.target.shapeId || confirmation.target.assetSha256 !== input.target.assetSha256 ||
      confirmation.contextRevision !== input.contextRevision) throw new ApiException(409, "商品或项目资料已变化，请重新生成简报。");
  const doc = await tx.editorDocument.findUnique({ where: { projectId } });
  if (doc?.workspaceId !== workspaceId || (!readOnly && doc.revision !== confirmation.documentRevision)) throw new ApiException(409, "画布已更新，请重新读取。");
  const selected = await resolveStudioSelectedMaterial(tx, workspaceId, projectId, input.target, doc.canvas);
  if (selected.assetId !== assetId) throw new ApiException(409, "选中的商品已被替换。");
  const material = await requireTrustedStudioBrandProjectMaterial(tx, workspaceId, projectId, assetId, input.target.assetSha256);
  const context = await freezeStudioProjectContext(tx, workspaceId, projectId, input.contextRevision);
  const style = input.styleAssetId ? context.materials.find(item => item.assetId === input.styleAssetId && item.role === "STYLE") : undefined;
  if (input.styleAssetId && (!style || style.assetSha256 !== styleHash || style.name !== facts.styleReferenceName))
    throw new ApiException(409, "风格参考已更新，请重新生成简报。");
  const currentRules = await getConfirmedRules(workspaceId, { respectKitAvailability: true, client: tx });
  const brand = await tx.brandWorkspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } });
  if (brand.name !== facts.brand || material.fileName !== facts.product ||
      brandRulesHash !== hashBrandRules(currentRules))
    throw new ApiException(409, "商品或品牌规范已更新，请重新生成简报。");
  const {source,evidence}=await requireSelectedResearch(tx,workspaceId,projectId,savedSources(row));
  const workflow = await tx.workbenchProjectState.findUnique({ where: { projectId }, select: { workflowRevision: true } });
  const ids:Partial<Record<SolImageRole,string>>={};
  if(view.imageRequestId)ids.appearance=view.imageRequestId;
  const ledger=await sessionWork(tx,workspaceId,projectId,userId,session.id);
  if(ledger.stopped || (view.planningRecord?.planner==="dsh" && ledger.ids.length+roles.filter(role=>!ids[role]).length>SOL_IMAGE_LIMIT))
    throw new ApiException(409,"任务已终止或已用完四次出图额度。");
  const userRequest = session.designNotes ?? input.conversation?.message ?? "";
  const sizeIssue = view.design && solGenerationSizeIssue(view.design, input.conversation?.message);
  if (sizeIssue) throw new ApiException(422, sizeIssue);
  const copy=posterCopyPolicy(userRequest,facts.approvedCopy);
  const descriptors=view.result && {appearance:["商品外观海报",view.result.choices.appearance],scene:["商品使用场景海报",view.result.choices.scene],detail:["商品卖点细节海报",view.result.choices.detail]} as const;
  const pending=roles.filter(role=>!ids[role]).map(role=>{
    const item=view.design?.items[posterRoles.indexOf(role)];
    const [label,composition]=item?[item.title,item.direction]:descriptors![role];
    return {role,item,label,composition};
  });
  const conflicts=pending.filter(({label,composition,item})=>solDraftHasExcludedCopy({
    title:label,direction:composition,techniques:item?.techniques,
  },copy.excluded)).map(({role})=>"第 "+(posterRoles.indexOf(role)+1)+" 稿");
  if(conflicts.length)throw new ApiException(422,conflicts.join("、")+"的画面文字仍包含本轮排除的文案，请修改对应方案后再确认。");
  const bundled = (view.design?.items.length ?? roles.length) > 1;
  const prepared=pending.map(({role,item,label,composition})=>{
    const { sizeSelection, requestedSize } = solGenerationSize(item?.ratio);
    try{
      const compiled=prepareSolGenerationPrompt(
        {title:label,direction:composition,ratio:sizeSelection.ratioKey,techniques:item?.techniques},
        {audience:session.audience,visualRequirements:facts.visualRequirements,singleDraftNotes:bundled?"":copy.designNotes,
          approvedCopy:copy.copy,excludedCopy:copy.excluded,styleReference:!!style,referenceStyle:source?.style??null,
          legacyPurpose:!item},
        evidence,
      );
      return {role,label,composition,sizeSelection,requestedSize,...compiled};
    }catch(error){
      if(error instanceof ApiException)
        throw new ApiException(error.status,"第 "+(posterRoles.indexOf(role)+1)+" 稿 · "+error.message);
      throw error;
    }
  });
  return {prepared,input,assetId,facts,doc,workflow,ids,material,source,style,userRequest,copy,brandRuleCount:currentRules.length,brandRulesHash:hashBrandRules(currentRules)};
}

/** Uses the same authoritative inputs as approval. Does not reserve a budget or create generation requests. */
export async function inspectPosterDrafts(workspaceId:string,projectId:string,userId:string,raw:unknown){
  permit(workspaceId,false);
  if(!pilotAccount(workspaceId,userId))throw new ApiException(403,"此账号未获 Sol 试点权限。");
  const inspect=SolPosterConfirm.omit({iteration:true,returnResult:true}).extend({action:z.literal("audit-generation-inputs"),
    mode:z.enum(["planned","accepted"]).optional()}).parse(raw);
  const confirmation={...inspect,action:"confirm-set" as const};
  await requireStudioMaterialProject(workspaceId,userId,projectId,inspect.mode!=="accepted");
  return prisma.$transaction(async tx=>{
    const row=await tx.asyncTask.findFirst({where:{kind,id:inspect.briefId,workspaceId,refId:projectId,inputJson:{path:["userId"],equals:userId}}});
    if(!row)throw new ApiException(404,"找不到这份简报。");
    const view=receipt(row);
    if(inspect.mode==="accepted"){
      let canReadOriginal=!view.withdrawnAt;
      if(canReadOriginal)try{
        await requireSessionKnowledge(tx,workspaceId,projectId,userId,row.inputJson);
        await requireSelectedSource(tx,workspaceId,projectId,savedSources(row));
      }catch(error){
        if(!(error instanceof ApiException) || ![403,404,409,422].includes(error.status))throw error;
        canReadOriginal=false;
      }
      const ids=view.deliveries ?? (view.imageSet ? Object.values(view.imageSet) : view.imageRequestId ? [view.imageRequestId] : []);
      const requests=await tx.studioGenerationRequest.findMany({where:{workspaceId,projectId,userId,id:{in:ids}},
        select:{id:true,prompt:true,sizeSelection:true,artifacts:{where:{workspaceId,projectId,userId,status:"SUCCEEDED"},
          select:{versionId:true,sha256:true,version:{select:{params:true,width:true,height:true}}}}}});
      return {briefId:row.id,accepted:ids.map(id=>{
        const req=requests.find(r=>r.id===id);
        if(!req)throw new ApiException(409,"原生成请求无法核对。");
        const acceptedPromptSha256=promptSha256(req.prompt);
        return {requestId:id,acceptedPrompt:canReadOriginal?req.prompt:null,acceptedPromptSha256,size:req.sizeSelection,
          audit:canReadOriginal?readGenerationInputAudit(row.resultJson,id):null,
          archives:req.artifacts.filter(a=>a.versionId).map(a=>({versionId:a.versionId,sha256:a.sha256,
            width:a.version?.width ?? null,height:a.version?.height ?? null,
            appliedBrandRuleCount:archivedBrandRuleCount(a.version?.params),provider:checkArchivedBrief(a.version?.params,acceptedPromptSha256)}))};
      })};
    }
    if(view.withdrawnAt)throw new ApiException(409,"方案已撤回，请核对当前授权资料。");
    if(view.deliveries || view.imageSet)
      throw new ApiException(409,"此方案已经受理，请核对已受理的逐稿记录。");
    const roles=view.design ? posterRoles.slice(0,view.design.items.length) : posterRoles;
    const {prepared,ids,brandRulesHash,brandRuleCount,doc}=await preparePosterDrafts(tx,workspaceId,projectId,userId,row,view,roles,confirmation,true);
    return {briefId:row.id,documentRevision:doc.revision,brandRulesHash,brandRuleCount,previouslyAccepted:ids,
      drafts:prepared.map(({role,label,composition,sizeSelection,requestedSize,prompt,audit})=>({role,title:label,direction:composition,size:sizeSelection,requestedSize,
        ratio:sizeSelection.ratioKey,prompt,...audit}))};
  },{isolationLevel:"RepeatableRead"});
}

/** All requested images and their quota reservations commit together. Queue recovery reads the same durable requests. */
async function confirmPosterImages(workspaceId:string, projectId:string, userId:string, raw:unknown) {
  permit(workspaceId,false);
  if(!pilotAccount(workspaceId,userId)) throw new ApiException(403,"此账号未获 Sol 试点调用权限。");
  const confirmation=SolPosterConfirm.parse(raw);
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  const scope={kind,workspaceId,refId:projectId,inputJson:{path:["userId"],equals:userId}};
  const briefWhere={...scope,id:confirmation.briefId};
  function savedIds(row:Row|null){
    if(!row)return null;
    const view=receipt(row);
    if(view.design)return view.deliveries??null;
    if(view.imageSet)return roles.map(role=>view.imageSet![role]);
    return roles.length===1 && view.imageRequestId ? [view.imageRequestId] : null;
  }
  const read=(ids:string[])=>Promise.all(ids.map(requestId=>readStudioGeneration(workspaceId,userId,{projectId,requestId})));
  const initial=await prisma.asyncTask.findFirst({where:briefWhere});
  if(!initial)throw new ApiException(404,"找不到这份简报。");
  const design=receipt(initial).design;
  if(design && confirmation.action!=="confirm-set")throw new ApiException(422,"请确认设计方案中的交付清单。");
  const roles=design ? posterRoles.slice(0,design.items.length) : confirmation.action==="confirm-set"?posterRoles:posterRoles.slice(0,1);
  const grant=confirmation.iteration;
  if(grant && grant.index>=roles.length)throw new ApiException(422,"请选择本次确认清单中的一张初稿。");
  const replay=savedIds(initial);
  if(replay){matchGrant(grant,initial.resultJson);return read(replay);}
  if (receipt(initial).withdrawnAt) throw new ApiException(409, "方案已撤回，请提交新方案后确认。");
  permit(workspaceId,true);
  if(!nativeDispatchEnabled(workspaceId))throw new ApiException(503,"当前工作区仅开放简报，尚未开启生图。");
  const pilot=pilotScope(workspaceId,userId);
  if(grant){
    if(Stored.parse(initial.inputJson).planner!=="dsh" || posterPlanner(workspaceId)!=="dsh")
      throw new ApiException(409,"当前方案无法执行定向复核。");
    await pilotVisionModel(pilot);
    pilotModel(pilot,"edit");
    if(!solMaskedEditAvailable(pilot))throw new ApiException(503,"本次自动修订需要可用的选区改图模型。");
    const visionLimit=pilotCallLimit(pilot,"vision");
    if(visionLimit!==null && grant.maxVision>visionLimit)throw new ApiException(429,"本次试点的视觉检查预算不支持所选的复查次数。");
  }
  if(Stored.parse(initial.inputJson).pilotBindingId!==pilot.bindingId) throw new ApiException(409,"方案的模型绑定已变更，请重新生成简报。");
  await requireStudioGenerationServices({scope:pilot,operation:"generate"});
  await expireStudioGenerations();
  const accepted=await runStudioGenerationIntake(async tx=>{
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await lockStudioIntake(tx,2);
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    const row=await tx.asyncTask.findFirst({where:briefWhere});
    if(!row)throw new ApiException(404,"找不到这份简报。");
    const existing=savedIds(row);
    if(existing){matchGrant(grant,row.resultJson);return {ids:existing,jobs:[]};}
    const view=receipt(row);
    if((grant || view.iteration) && view.imageRequestId)throw new ApiException(409,"已有确认记录，不能更换这批初稿的复核授权。");
    if (view.withdrawnAt) throw new ApiException(409, "方案已撤回，请提交新方案后确认。");
    const {prepared,input,assetId,facts,doc,workflow,ids,material,source,style,userRequest,copy,brandRulesHash,brandRuleCount}=
      await preparePosterDrafts(tx,workspaceId,projectId,userId,row,view,roles,confirmation);
    const returnResult=!!(grant || confirmation.returnResult) && view.planningRecord?.planner==="dsh";
    await requirePilotDelivery(tx,{...pilot,projectId},"generate",prepared.length,returnResult);
    const jobs:{id:string;job:GenerateJobData}[]=[];
    const confirmedAt=new Date().toISOString();
    const newAudits:GenerationInputAudit[]=[];
    for(const {role,label,composition,sizeSelection,requestedSize,prompt,audit} of prepared){
      const request = StudioGenerationInput.parse({ projectId, mutationId: randomUUID(), prompt, sizeSelection,
        documentRevision: doc.revision, workflowRevision: workflow?.workflowRevision ?? 0 });
      const native = await acceptStudioGeneration(tx, { workspaceId, userId, projectId, mutationId: request.mutationId }, request,
        hashStudioPayload({ briefId: row.id, role, request }), { solPilotBindingId:pilot.bindingId,solKnowledgeBriefId:row.id, canvas: doc.canvas, ...(source && {solReference:asSourceKey(source)}),
          studioFidelityBrief: { userRequest, visualRequirements: facts.visualRequirements ?? "", approvedCopy: copy.copy,
            productSha256: input.target.assetSha256, creativeDirection: composition },
          references: [{ referenceId: assetId, assetId, ...input.target, name: material.fileName,
            width: material.width, height: material.height, purpose: "ADAPTIVE" },
            ...(style ? [{referenceId: style.assetId, assetId: style.assetId, assetSha256: style.assetSha256, name: style.name,
              width: style.width, height: style.height, ...(style.versionId && {versionId: style.versionId}), purpose: "REFERENCE" as const}] : [])],
          intent: { action: "generate", referenceIds: style ? [assetId, style.assetId] : [assetId], targetReferenceId: null, requestedSize,
            prompt, clarification: null, sizeSource: "default", sizeSelection, parser: "safe-rules-v1" } });
      ids[role]=native.id;
      newAudits.push({version:1,requestId:native.id,role,title:label,ratio:sizeSelection.ratioKey,direction:composition,
        confirmedBy:userId,confirmedAt,brandRulesHash,brandRuleCount,...audit});
      jobs.push({id:native.id,job:native.jobData as unknown as GenerateJobData});
    }
    const oldAudits=(row.resultJson as Prisma.JsonObject).generationInputs;
    const imageSet=!design && roles.length===3 ? SolImageSet.parse(ids) : undefined;
    await tx.asyncTask.update({where:{id:row.id},data:{resultJson:{...(row.resultJson as Prisma.JsonObject),
      generationInputs:[...(Array.isArray(oldAudits)?oldAudits:[]),...newAudits],
      ...(design?{deliveries:roles.map(role=>ids[role]!)}:{imageRequestId:ids.appearance!}),
      ...(returnResult && {returnState:"waiting",returnStarted:new Date().toISOString()}),
      ...(grant && {iteration:{...grant,targetRequestId:ids[roles[grant.index]!]!}}),...(imageSet && {imageSet})} as Prisma.InputJsonValue}});
    return {ids:roles.map(role=>ids[role]!),jobs};
  }).catch(async error=>{
    const stored=await prisma.asyncTask.findFirst({where:briefWhere});
    const persisted=savedIds(stored);
    if(persisted){matchGrant(grant,stored!.resultJson);return {ids:persisted,jobs:[]};}
    throw error;
  });
  await Promise.all(accepted.jobs.map(({id,job})=>enqueueStudioGeneration(id,job)));
  return read(accepted.ids);
}

export async function confirmPosterAppearance(workspaceId:string,projectId:string,userId:string,raw:unknown) {
  return (await confirmPosterImages(workspaceId,projectId,userId,raw))[0];
}
export async function confirmPosterSet(workspaceId:string,projectId:string,userId:string,raw:unknown) {
  return {requests:await confirmPosterImages(workspaceId,projectId,userId,raw)};
}

export async function confirmSolEdit(workspaceId:string,projectId:string,userId:string,raw:unknown,requiredSession?:string){
  if(!pilotAccount(workspaceId,userId)) throw new ApiException(403,"此账号未获 Sol 试点调用权限。");
  const cmd=SolConfirmEdit.parse(raw);
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  const scope={kind,workspaceId,refId:projectId,...ownedBriefFilter(userId,requiredSession)};
  const where={...scope,id:cmd.briefId};
  const read=(requestId:string)=>readStudioGeneration(workspaceId,userId,{projectId,requestId});
  const initial=await prisma.asyncTask.findFirst({where});
  if(!initial)throw new ApiException(404,"找不到这项修改建议。");
  const initialStored=Stored.parse(initial.inputJson);
  const located=SolLocatedEdit.safeParse(initialStored.editLocation);
  const location=!cmd.mask && located.success ? located.data : undefined;
  const rendered=location && await rasterizeSolEditMask(location.region,location);
  if(location && rendered?.maskSha256!==location.maskSha256)throw new ApiException(409,"已保存的选区无法与原图核对，请重新确认。");
  const mask=cmd.mask??rendered?.mask;
  const maskHash=mask ? hashStudioPayload(mask) : undefined;
  function existingEdit(row:Row){
    const requestId=receipt(row).editRequestId;
    if(!requestId)return undefined;
    const saved=(row.resultJson as Prisma.JsonObject).editMaskHash;
    if(saved!==maskHash && (saved!==undefined || maskHash!==undefined))
      throw new ApiException(409,"这条建议已有改稿任务。请先查看原任务，再确认新的修改范围。");
    return requestId;
  }
  const replay=existingEdit(initial);
  if(replay)return read(replay);
  if((requiredSession || (!initialStored.layerTarget && receipt(initial).review?.maskEdge) || initialStored.editLocation || initialStored.input.conversation?.locateEditRegion) && !mask)
    throw new ApiException(422,"无法可靠确定局部范围，请先在原稿上标出要修改的区域。");
  permit(workspaceId,true);
  if(!nativeDispatchEnabled(workspaceId) || posterPlanner(workspaceId)!=="dsh")throw new ApiException(503,"当前工作区尚未开放 Sol 改图。");
  const pilot=pilotScope(workspaceId,userId);
  if(initialStored.pilotBindingId!==pilot.bindingId) throw new ApiException(409,"改图建议的模型绑定已变更，请重新生成建议。");
  if(mask && !solMaskedEditAvailable(pilot))throw new ApiException(503,"当前试点尚未开放选区改图。");
  await requireStudioGenerationServices({scope:pilot,operation:"edit"});
  const accepted=await runStudioGenerationIntake(async tx=>{
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    const row=await tx.asyncTask.findFirstOrThrow({where});
    const existing=existingEdit(row);
    if(existing)return {id:existing,job:null};
    const view=receipt(row);
    await requireSessionKnowledge(tx,workspaceId,projectId,userId,row.inputJson);
    const saved=Stored.parse(row.inputJson);
    if(!saved.session || (requiredSession && !saved.iterationOrigin) || saved.planner!=="dsh" ||
      saved.input.conversation?.nativeCanvasOnly || saved.input.conversation?.access!=="prepare-edit" || !view.review?.editInstruction || view.withdrawnAt)
      throw new ApiException(409,"本轮没有可确认的修改建议。");
    if (saved.input.reworkReview) await requireCurrentRework(tx, { workspaceId, projectId, userId }, saved.input, saved.assetId, saved.session.id);
    const editScope = saved.input.reworkReview ? { ...scope, ...ownedBriefFilter(userId, saved.session.id) } : scope;
    const latest=await tx.asyncTask.findFirst({where:editScope,orderBy:[{createdAt:"desc"},{id:"desc"}],select:{id:true}});
    if(latest?.id!==row.id)throw new ApiException(409,"请确认最新版本的建议。");
    const chain=await sessionWork(tx,workspaceId,projectId,userId,saved.session.id);
    if(chain.stopped || chain.ids.length>=SOL_IMAGE_LIMIT)throw new ApiException(409,"任务已终止或已用完四次出图额度。");
    const doc=await tx.editorDocument.findUniqueOrThrow({where:{projectId}});
    if(doc.workspaceId!==workspaceId || (!saved.iterationOrigin && doc.revision!==cmd.documentRevision) || cmd.target.shapeId!==view.target.shapeId ||
      cmd.target.assetSha256!==view.target.assetSha256 || cmd.contextRevision!==view.contextRevision)
      throw new ApiException(409,"作品或项目资料已有变化，请重新审阅后确认。");
    const context=await freezeStudioProjectContext(tx,workspaceId,projectId,cmd.contextRevision);
    const rules=await getConfirmedRules(workspaceId,{respectKitAvailability:true,client:tx});
    if(hashBrandRules(rules)!==saved.brandRulesHash)throw new ApiException(409,"品牌规范已更新，请重新审阅。");
    const source=await requireSelectedSource(tx,workspaceId,projectId,savedSources(row));
    const layer=saved.layerTarget && await selectedSolLayer(tx,{workspaceId,projectId,userId},saved.input,doc.canvas,saved.layerTarget);
    if(layer && mask)throw new ApiException(422,"当前选中的是分层图。请直接确认对此图层的改稿。");
    const {assetId}=layer ?? await resolveStudioSelectedMaterial(tx,workspaceId,projectId,cmd.target,doc.canvas);
    if(assetId!==saved.assetId)throw new ApiException(409,"所选作品已经替换。");
    const material=layer ? solLayerMaterial(layer) : await requireTrustedStudioBrandProjectMaterial(tx,workspaceId,projectId,assetId,cmd.target.assetSha256);
    if(view.review.versionId && view.review.versionId!==material.generationVersionId)throw new ApiException(409,"所选作品版本已经变化。");
    const iteration=saved.iterationOrigin && await requireIteration(tx,{workspaceId,projectId,userId},pilot.bindingId,
      saved.iterationOrigin,row.id,assetId,cmd.target);
    if(iteration && (cmd.returnResult || saved.iterationFinding!=="needs_change" || view.review.versionId!==iteration.grant.versionId || view.review.checkedHash!==cmd.target.assetSha256 ||
      view.review.question || view.review.layerChange))throw new ApiException(409,"复核缺少本版成品的视觉回执，或建议超出本次授权。");
    const state=await tx.workbenchProjectState.findUnique({where:{projectId},select:{workflowRevision:true}});
    const size=StudioConversationPixels.safeParse({width:material.width,height:material.height});
    if(!size.success)throw new ApiException(422,"原图尺寸超出整图修改支持范围，请先调整尺寸。");
    if(location && (!SolLocatedEdit.safeParse(saved.editLocation).success ||
      hashStudioPayload(saved.editLocation)!==hashStudioPayload(location) || location.sourceSha256!==cmd.target.assetSha256 ||
      location.versionId!==(material.generationVersionId??null) || location.width!==size.data.width || location.height!==size.data.height))
      throw new ApiException(409,"选区属于另一张图或旧版本，请重新核对。");
    if(iteration && !location)throw new ApiException(422,"自动改图需要与当前作品绑定的视觉选区。");
    if(mask)assertStudioToolMaskHeader(mask,size.data.width,size.data.height);
    const prompt=iteration ? iterationInstruction(iteration.grant) : confirmedSolEditPrompt(saved.input.conversation.message,view.review.editInstruction);
    const input=StudioGenerationInput.parse({projectId,mutationId:randomUUID(),prompt,documentRevision:doc.revision,workflowRevision:state?.workflowRevision??0,sizeSelection:{ratioKey:"1:1",resolutionTier:"1K"}});
    await requirePilotDelivery(tx,{...pilot,projectId},"edit",1,cmd.returnResult);
    const request=await acceptStudioGeneration(tx,{workspaceId,projectId,userId,mutationId:input.mutationId},input,hashStudioPayload({briefId:row.id,input}),{
      solPilotBindingId:pilot.bindingId,solKnowledgeBriefId:row.id,
      ...(layer && {solLayer:layer}),
      ...(saved.iterationOrigin && {solIteration:{...saved.iterationOrigin,reviewBriefId:row.id}}),
      ...(mask && {imageTool:{operation:"inpaint",mask,...(view.review.maskEdge && {maskEdge:view.review.maskEdge})},imageToolInputHash:maskHash}),
      canvas:doc.canvas,projectContext:context,...(source && {solReference:asSourceKey(source)}),
      references:[{referenceId:assetId,assetId,...cmd.target,name:material.fileName,width:material.width,height:material.height,
        purpose:"REFERENCE",...(material.generationVersionId && {versionId:material.generationVersionId})}],
      intent:{action:"modify",prompt,targetReferenceId:assetId,referenceIds:[],requestedSize:size.data,sizeSource:"target",
        sizeSelection:input.sizeSelection,parser:"safe-rules-v1",clarification:null}});
    await tx.asyncTask.update({where:{id:row.id},data:{resultJson:{...(row.resultJson as Prisma.JsonObject),editRequestId:request.id,editPromptSha256:promptSha256(prompt),
      ...(maskHash && {editMaskHash:maskHash,...(view.review.maskEdge && {editMaskEdge:view.review.maskEdge})}),...(cmd.returnResult && {returnState:"waiting",returnStarted:new Date().toISOString()})}}});
    if(iteration)await tx.asyncTask.update({where:{id:iteration.parent.id},data:{resultJson:{
      ...(iteration.parent.resultJson as Prisma.JsonObject),returnState:"editing",returnNote:"已提交一次定向改图，等待这份修改稿归档。",
      iteration:{...iteration.grant,editRequestId:request.id}}}});
    return {id:request.id,job:request.jobData as unknown as GenerateJobData};
  });
  if(accepted.job)await enqueueStudioGeneration(accepted.id,accepted.job);
  return read(accepted.id);
}

const prepareCanvasInput = SolPosterConfirm.omit({action:true,returnResult:true,iteration:true}).extend({
  action:z.literal("prepare-canvas"),detailLayout:SolDetailLayout.optional(),layoutProposalId:SolPosterConfirm.shape.briefId.optional(),
}).strict().refine(cmd=>!cmd.layoutProposalId || !!cmd.detailLayout);

function bindLayoutArchives(indices:number[],modules:{image:{assetId:string;assetSha256:string;versionId:string}}[]) {
  return indices.map(index=>{
    const archivedModule=modules[index];
    if(!archivedModule)throw new ApiException(409,"所选模块不存在。");
    const {assetId,assetSha256,versionId}=archivedModule.image;
    return {index,assetId,assetSha256,versionId};
  });
}

async function inspectRequestedLayout(tx:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,
  input:SolPosterInput,selection:{briefId:string;indices:number[]},canvas:string) {
  const result=await prepareCanvasTransaction(tx,workspaceId,projectId,userId,{action:"prepare-canvas",briefId:selection.briefId,
    target:input.target,documentRevision:input.documentRevision,contextRevision:input.contextRevision});
  if(result.kind!=="detail")throw new ApiException(409,"请选择完成归档的详情页。");
  const modules=bindLayoutArchives(selection.indices,result.modules);
  const command={kind:"detail-layout" as const,layout:{mode:"align-left" as const,indices:selection.indices},modules};
  try {
    return {modules,observation:observeDetailLayout(await decodeOwnedCanvas(canvas),workspaceId,selection.briefId,command)};
  } catch (err) {throw new ApiException(409,err instanceof Error ? err.message : "详情页对象已变化。");}
}

/** Prepare an explicit local canvas command using fresh, scoped receipts. The editor
 * applies it through the same revision-checked save path as a manual edit. */
export async function prepareSolCanvas(workspaceId:string,projectId:string,userId:string,raw:unknown){
  if(!pilotAccount(workspaceId,userId))throw new ApiException(403,"此账号未获 Sol 试点调用权限。");
  const cmd=prepareCanvasInput.parse(raw);
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  return prisma.$transaction(tx=>prepareCanvasTransaction(tx,workspaceId,projectId,userId,cmd));
}

async function prepareCanvasTransaction(tx:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,cmd:z.infer<typeof prepareCanvasInput>) {
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    const scope={kind,workspaceId,refId:projectId,inputJson:{path:["userId"],equals:userId}};
    const row=await tx.asyncTask.findFirst({where:{...scope,id:cmd.briefId}});
    if(!row || row.status!=="SUCCEEDED")throw new ApiException(409,"请打开当前任务的最新方案。");
    const view=receipt(row), stored=Stored.parse(row.inputJson);
    const detail=view.planningRecord?.skill==="product-detail/v1";
    const layerChange=view.planningRecord?.skill==="targeted-revision/v1" && stored.input.conversation?.access==="prepare-edit"
      ? view.review?.layerChange
      : undefined;
    if(cmd.detailLayout && !detail) throw new ApiException(409,"请选择已归档的详情页。");
    if(!detail && !layerChange){
      pilotScope(workspaceId,userId);
      permit(workspaceId,true);
      if(posterPlanner(workspaceId)!=="dsh")throw new ApiException(409,"当前工作区尚未开放此项画布操作。");
    }
    await requireSessionKnowledge(tx,workspaceId,projectId,userId,stored);
    if(view.withdrawnAt || view.sessionStopped || !stored.session || stored.planner!=="dsh" ||
      (await sessionWork(tx,workspaceId,projectId,userId,stored.session.id)).stopped)throw new ApiException(409,"这项任务已经结束。");
    const doc=await tx.editorDocument.findUniqueOrThrow({where:{projectId}});
    if(doc.workspaceId!==workspaceId || doc.revision!==cmd.documentRevision || cmd.target.shapeId!==view.target.shapeId ||
       cmd.target.assetSha256!==view.target.assetSha256 || cmd.contextRevision!==stored.input.contextRevision)throw new ApiException(409,"画布或作品已变化。");
    const selected=(stored.layerTarget && await selectedSolLayer(tx,{workspaceId,projectId,userId},stored.input,doc.canvas,stored.layerTarget))
      ?? await resolveStudioSelectedMaterial(tx,workspaceId,projectId,cmd.target,doc.canvas);
    if(selected.assetId!==stored.assetId)throw new ApiException(409,"请重新选择作品。");
    await freezeStudioProjectContext(tx,workspaceId,projectId,cmd.contextRevision);
    if(hashBrandRules(await getConfirmedRules(workspaceId,{respectKitAvailability:true,client:tx}))!==stored.brandRulesHash)throw new ApiException(409,"品牌规范已更新。");
    await requireSelectedSource(tx,workspaceId,projectId,savedSources(row));
    if(layerChange){
      const latest=await tx.asyncTask.findFirst({where:scope,orderBy:[{createdAt:"desc"},{id:"desc"}],select:{id:true}});
      if(latest?.id!==row.id || cmd.documentRevision!==view.documentRevision)throw new ApiException(409,"图层已编辑，请重新准备修改。");
      return {kind:"layer" as const,change:layerChange};
    }
    const ids=view.deliveries,design=view.design;
    if(!detail || !design || !ids || ids.length!==design.items.length)
      throw new ApiException(409,"请先生成详情页模块。");
    const jobs=await tx.studioGenerationRequest.findMany({where:{workspaceId,projectId,userId,id:{in:ids},status:"SUCCEEDED"},
      select:{id:true,workspaceId:true,projectId:true,userId:true,generationId:true,status:true}});
    if(jobs.length!==ids.length)throw new ApiException(409,"请等待所有模块完成归档。");
    const byId=new Map(jobs.map(job=>[job.id,job]));
    const modules=await Promise.all(ids.map(async (id,i)=>{
      const archive=await readStudioGenerationResults(byId.get(id)!,tx);
      if(archive.resultState!=="READY" || archive.results.length!==1)throw new ApiException(409,"详情页模块尚未完整归档或已不可用。");
      return {title:design.items[i]!.title,image:StudioGenerationView.innerType().shape.results.element.parse(archive.results[0])};
    }));
    if (cmd.detailLayout) {
      const signed = bindLayoutArchives(cmd.detailLayout.indices,modules);
      if(cmd.layoutProposalId) {
        const latest=await tx.asyncTask.findFirst({where:scope,orderBy:[{createdAt:"desc"},{id:"desc"}]});
        if(latest?.id!==cmd.layoutProposalId || latest.status!=="SUCCEEDED")throw new ApiException(409,"请重新读取最新排版建议。");
        const proposal=receipt(latest), frozen=Stored.parse(latest.inputJson), advice=proposal.review?.detailLayoutProposal;
        if(!frozen.session || proposal.sessionStopped || proposal.withdrawnAt || proposal.documentRevision!==cmd.documentRevision ||
          proposal.contextRevision!==cmd.contextRevision || proposal.target.shapeId!==cmd.target.shapeId || proposal.target.assetSha256!==cmd.target.assetSha256 ||
          !advice || advice.briefId!==row.id || advice.mode!==cmd.detailLayout.mode || advice.indices.join()!==cmd.detailLayout.indices.join() ||
          JSON.stringify(frozen.layoutArchives)!==JSON.stringify(signed) || (await sessionWork(tx,workspaceId,projectId,userId,frozen.session.id)).stopped)
          throw new ApiException(409,"排版建议的版本、素材或所选模块已变化。");
        await requireSessionKnowledge(tx,workspaceId,projectId,userId,frozen);
      }
      const command = {kind:"detail-layout" as const,layout:cmd.detailLayout,modules:signed};
      try { placeSolDesign(await decodeOwnedCanvas(doc.canvas),workspaceId,view,command); }
      catch (err) { throw new ApiException(409,err instanceof Error ? err.message : "详情页对象已变化。"); }
      return command;
    }
    return {kind:"detail" as const,modules};
}

export async function stopPosterWork(workspaceId: string, projectId: string, userId: string, raw: unknown) {
  permit(workspaceId, false);
  const command = SolPosterStop.parse(raw);
  await requireStudioMaterialProject(workspaceId, userId, projectId, true);
  const updated = await runStudioGenerationIntake(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await requireArtifactWrite(tx, workspaceId, projectId, userId);
    const row = await tx.asyncTask.findFirst({ where: { id: command.briefId, kind, workspaceId, refId: projectId,
      inputJson: { path: ["userId"], equals: userId } } });
    if (!row) throw new ApiException(404, "找不到这份简报。");
    const view = receipt(row);
    const session=Stored.parse(row.inputJson).session;
    const discardCheckpoint=()=>session && tx.solSessionCheckpoint.deleteMany({where:{sessionId:session.id,workspaceId,projectId,userId}});
    if(command.action==="stop-session"){
      if(!session)throw new ApiException(409,"该记录没有关联会话。");
      const chain=await sessionWork(tx,workspaceId,projectId,userId,session.id);
      const stoppedAt=new Date().toISOString();
      for(const item of chain.rows){
        const stored=item.inputJson as Prisma.JsonObject;
        if(stored.sessionStopped!==true || typeof stored.withdrawnAt!=="string"){
          const withdrawnAt=typeof stored.withdrawnAt==="string" ? stored.withdrawnAt : stoppedAt;
          await tx.asyncTask.update({where:{id:item.id},data:{inputJson:{...stored,sessionStopped:true,withdrawnAt}}});
        }
        await tx.asyncTask.updateMany({where:{id:item.id,status:{in:[...active]}},data:{status:"FAILED",error:"设计任务已终止。"}});
      }
      const queued=await tx.studioGenerationRequest.findMany({where:{workspaceId,projectId,userId,id:{in:chain.ids},status:"PENDING",providerStartedAt:null},
        select:{id:true,generationId:true}});
      for(const job of queued){
        const stopped=await tx.studioGenerationRequest.updateMany({where:{id:job.id,status:"PENDING",providerStartedAt:null},data:{status:"FAILED",error:SOL_QUEUED_IMAGE_CANCELLED}});
        if(stopped.count)await tx.generation.update({where:{id:job.generationId},data:{status:"FAILED",finishedAt:new Date(),error:SOL_QUEUED_IMAGE_CANCELLED}});
      }
      await discardCheckpoint();
      return tx.asyncTask.findUniqueOrThrow({where:{id:row.id}});
    }
    const children = view.deliveries ? {appearance:view.deliveries[0],scene:view.deliveries[1],detail:view.deliveries[2]} : view.imageSet ?? { appearance: view.imageRequestId, scene: undefined, detail: undefined };
    const ids = command.action === "withdraw-brief" ? [...new Set([...resultIds(row.resultJson),view.iteration?.editRequestId])] : [children[command.role]];
    if (command.action === "cancel-queued-image" && !ids[0]) throw new ApiException(409, "该作品尚未提交。");
    for (const requestId of ids) {
      if (!requestId) continue;
      const scope = { id: requestId, workspaceId, projectId, userId };
      const task = await tx.studioGenerationRequest.findFirstOrThrow({ where: scope, select: { generationId: true, error: true } });
      const stopped = await tx.studioGenerationRequest.updateMany({ where: { ...scope, status: "PENDING", providerStartedAt: null },
        data: { status: "FAILED", error: SOL_QUEUED_IMAGE_CANCELLED } });
      if (stopped.count) {
        await tx.generation.update({ where: { id: task.generationId }, data: { status: "FAILED", finishedAt: new Date(), error: SOL_QUEUED_IMAGE_CANCELLED } });
      } else if (command.action === "cancel-queued-image" && task.error !== SOL_QUEUED_IMAGE_CANCELLED) {
        throw new ApiException(409, "任务已离开队列，请查看原任务结果。");
      }
    }
    if (command.action === "cancel-queued-image" || view.withdrawnAt) return row;
    // Each snapshot contains the whole conversation, including earlier turns.
    await discardCheckpoint();
    const inputJson = { ...(row.inputJson as Prisma.JsonObject), withdrawnAt: new Date().toISOString() };
    const activeBrief = row.status === "PENDING" || row.status === "RUNNING";
    return tx.asyncTask.update({ where: { id: row.id }, data: { inputJson,
      ...(activeBrief && { status: "FAILED", error: "方案已撤回。" }) } });
  });
  return liveReceipt(updated, workspaceId, projectId, userId);
}

/** Each saved grant names one native request. Reading is safe to repeat. Creating a child or an edit commits its ID atomically. */
export async function returnSolResults(){
  const states=["waiting","waiting_canvas","reviewing","editing"];
  const rows=await prisma.asyncTask.findMany({where:{kind,status:"SUCCEEDED",OR:states.map(state=>({resultJson:{path:["returnState"],equals:state}}))},
    orderBy:[{updatedAt:"asc"},{id:"asc"}],take:8});
  for(const row of rows){
    const result=row.resultJson as Prisma.JsonObject;
    const where={id:row.id,status:"SUCCEEDED" as const,resultJson:{equals:result as Prisma.InputJsonObject}};
    const touch=()=>prisma.asyncTask.updateMany({where,data:{updatedAt:new Date()}});
    const finish=(state:"attention"|"queued"|"waiting_canvas"|"complete",note:string,extra:Prisma.InputJsonObject={})=>
      prisma.asyncTask.updateMany({where,data:{resultJson:{...result,...extra,returnState:state,returnNote:note}}});
    try{
      const projectId=row.refId,saved=Stored.parse(row.inputJson),view=receipt(row);
      if(!projectId || !saved.session || saved.withdrawnAt || saved.sessionStopped){
        await finish("attention","这项授权已结束，请查看原任务。");continue;
      }
      const {userId,input,session}=saved,workspaceId=row.workspaceId;
      const scope={workspaceId,projectId,userId},grant=view.iteration;
      const archivedEditRequest=view.returnState==="editing" && grant?.editRequestId;
      await requireStudioMaterialProject(workspaceId,userId,projectId,!archivedEditRequest);
      await requireSessionKnowledge(prisma,workspaceId,projectId,userId,row.inputJson);
      await requireSelectedSource(prisma,workspaceId,projectId,savedSources(row));
      if(archivedEditRequest){
        // A paid request can finish after the original model binding has closed.
        const edited=await readDelivery(prisma,scope,[archivedEditRequest]);
        if(edited.state==="waiting"){await touch();continue;}
        if(edited.state==="attention"){await finish("attention","没有取得修改稿的明确归档回执，请查看原任务，期间不会重复提交。");continue;}
        const archived={iteration:{...grant,editedVersionId:edited.versionId},editAssessment:{status:"pending"}} as Prisma.InputJsonObject;
        if(grant?.maxVision!==2){await finish("attention",archivedEditNote,archived);continue;}
        const attempted=result.automaticComparisonAttemptAt;
        if(typeof attempted==="string"){
          if(Date.now()-Date.parse(attempted)<120_000){await touch();continue;}
          await finish("attention","改稿已归档，自动复查回执仍待核对。不会再次提交复查。",archived);
          continue;
        }
        // This is an optional second vision request under the original explicit grant.
        // Claim it before dispatch; a crash or response loss never makes it eligible again.
        let claim:Prisma.InputJsonObject|undefined;
        const execution=newSolVisualExecution(row.id,"automatic-comparison",async state=>{
          if(!claim)return;
          const changed=await prisma.$executeRaw`UPDATE "AsyncTask"
            SET "inputJson"=${visualReceiptUpdate("automaticVisualExecution",state)}
            WHERE id=${row.id} AND "workspaceId"=${workspaceId} AND "refId"=${projectId}
            AND status='SUCCEEDED' AND "resultJson"=${JSON.stringify(claim)}::jsonb
            AND NOT ("inputJson" ? 'withdrawnAt') AND COALESCE("inputJson"->>'sessionStopped','false') <> 'true'`;
          if(changed!==1)throw new SolBriefPending();
        });
        try{
          const pilot={...pilotScope(workspaceId,userId),projectId};
          if(saved.pilotBindingId!==pilot.bindingId || posterPlanner(workspaceId)!=="dsh")
            throw new ApiException(409,"自动复查的授权已结束。");
          const comparison=await inspectSelectedImage(workspaceId,projectId,edited.assetId,edited.sha256,AbortSignal.timeout(90_000),async()=>{
            const current={...result,...archived,automaticComparisonAttemptAt:new Date().toISOString(),
              automaticVisualExecution:execution.current} as Prisma.InputJsonObject;
            const changed=await prisma.asyncTask.updateMany({
              where:{...where,inputJson:{equals:row.inputJson as Prisma.InputJsonObject}},data:{
                inputJson:{...row.inputJson as Prisma.InputJsonObject,automaticVisualExecution:execution.current},resultJson:current}});
            if(changed.count!==1)throw new SolBriefPending();
            claim=current;
          },pilot,undefined,row.id,undefined,undefined,execution);
          if(!claim || !("comparison" in comparison) || !comparison.comparison || !comparison.comparisonPlanHash || comparison.comparison.outputVersionId!==edited.versionId ||
              comparison.comparison.sourceVersionId!==grant.versionId)
            throw new ApiException(502,"没有与两份归档一致的自动复查回执。");
          const status=comparison.comparison.outcome;
          const editAssessment={status,automatic:{comparison:comparison.comparison,evidence:comparison.evidence}};
          await prisma.asyncTask.updateMany({where:{...where,resultJson:{equals:claim}},
            data:{resultJson:{...claim,returnState:status==="pass"?"complete":"attention",returnNote:assessedEditNotes[status],editAssessment,
              automaticComparisonBasis:{assetId:edited.assetId,planHash:comparison.comparisonPlanHash}}}});
        }catch(error){
          if(error instanceof SolBriefPending)continue;
          if(claim)await prisma.asyncTask.updateMany({where:{...where,resultJson:{equals:claim}},
            data:{resultJson:{...claim,returnState:"attention",returnNote:"改稿已归档。自动复查未取得可核对回执，可查看前后版本。"}}});
          else await finish("attention","改稿已归档，自动复查不可用。可查看前后版本。",
            {...archived,automaticVisualExecution:execution.current});
        }
        continue;
      }
      const pilot=pilotScope(workspaceId,userId);
      if(!isDeepFlareV2Enabled(workspaceId) || posterPlanner(workspaceId)!=="dsh" || saved.pilotBindingId!==pilot.bindingId)
        throw new ApiException(409,"试点权限或模型绑定已变更，已暂停这次回读。");
      if(view.returnState==="reviewing" && grant?.reviewBriefId){
        const child=await prisma.asyncTask.findFirst({where:{id:grant.reviewBriefId,kind,workspaceId,refId:projectId,
          inputJson:{path:["userId"],equals:userId}}});
        if(!child)throw new ApiException(409,"未找到原复核回执。");
        const childInput=Stored.parse(child.inputJson);
        if(child.status==="PENDING" || child.status==="RUNNING"){await touch();continue;}
        const review=receipt(child).review;
        if(child.status!=="SUCCEEDED" || childInput.withdrawnAt || childInput.sessionStopped || !childInput.iterationOrigin ||
          childInput.iterationOrigin.briefId!==row.id || childInput.session?.id!==session.id || !review || !review.checkedHash ||
          review.checkedHash!==childInput.input.target.assetSha256 || review.versionId!==grant.versionId || review.question || review.layerChange){
          await finish("attention","这次检查未取得足够的同版本视觉回执，请核对原任务。");continue;
        }
        await requireIteration(prisma,scope,pilot.bindingId,childInput.iterationOrigin,child.id,childInput.assetId,childInput.input.target);
        if(childInput.iterationFinding==="satisfied"){await finish("complete","复核显示该初稿已满足修改要求，保留原版。");continue;}
        if(childInput.iterationFinding!=="needs_change"){await finish("attention","视觉证据未能确认修改区域或保留内容，请对照初稿核对。");continue;}
        if(!review.editInstruction){await finish("attention",missingEditInstructionNote);continue;}
        if(!SolLocatedEdit.safeParse(childInput.editLocation).success){
          await finish("attention","Sol 无法可靠定位局部修改区域，请在原稿上标出选区。");continue;
        }
        const doc=await prisma.editorDocument.findUnique({where:{projectId},select:{revision:true}});
        if(!doc)throw new ApiException(409,"项目画布已变化。");
        await confirmSolEdit(workspaceId,projectId,userId,{action:"confirm-edit",briefId:child.id,target:childInput.input.target,
          documentRevision:doc.revision,contextRevision:input.contextRevision},session.id);
        continue;
      }
      if(view.returnState==="editing" || view.returnState==="reviewing")throw new ApiException(409,"缺少当时确认的任务记录。");
      const ids=resultIds(result);
      if(grant && ids[grant.index]!==grant.targetRequestId)throw new ApiException(409,"交付清单与授权作品不一致。");
      const file=await readDelivery(prisma,scope,grant ? [grant.targetRequestId] : ids);
      if(file.state==="waiting"){await touch();continue;}
      if(file.state==="attention"){await finish("attention",file.note);continue;}
      const reviewSource = grant ? undefined : { assetId: saved.assetId, target: input.target };
      const canvas = await locateDelivery(prisma,scope,file,reviewSource);
      if(!canvas){
        await finish("waiting_canvas","成品已归档。请把对应版本显示在画布上并保存，Sol 将自动继续。");continue;
      }
      const digest=createHash("sha256").update(JSON.stringify([row.id,ids])).digest("hex");
      const uuid=[digest.slice(0,8),digest.slice(8,12),"4"+digest.slice(13,16),"8"+digest.slice(17,20),digest.slice(20,32)].join("-");
      const conversation=grant ? {access:"prepare-edit",inspectImage:true,parentId:row.id,
        message:"检查选定初稿是否需要以下改动。如果已经满足要求，只说明观察结果。"+iterationInstruction(grant)} :
        {access:"review",parentId:row.id,message:"读取刚才获准执行的任务结果，区分已归档、失败和未核验，给出下一步建议。仅审阅。"};
      const origin=grant ? {briefId:row.id,targetRequestId:file.requestId,versionId:file.versionId} : undefined;
      await createPosterBrief(workspaceId,projectId,userId,{mutationId:uuid,...canvas,contextRevision:input.contextRevision,
        styleAssetId:input.styleAssetId,conversation},session.id,origin);
      if(!grant)await finish("queued","已在原会话安排一次文字回读。");
    }catch(err){
      if(err instanceof ApiException && !(err instanceof SolBriefPending) && ((err.status>=400 && err.status<500) || err.status===503) &&
        !(err.status===429 && err.message.includes("本分钟"))){await finish("attention",err.message.slice(0,240));}
      else await touch();
    }
  }
}

export async function dispatchPosterBriefs() {
  await prisma.asyncTask.updateMany({ where: { kind, status: { in: [...active] }, expiresAt: { lte: new Date() } },
    data: { status: "FAILED", error: expired } });
  await returnSolResults();
  const pending = await prisma.asyncTask.findMany({ where: { kind, status: "PENDING", expiresAt: { gt: new Date() } },
    select: { id: true }, orderBy: { createdAt: "asc" }, take: 30 });
  await Promise.all(pending.map(row => enqueueStudioCopywriting(row.id, "sol-poster-brief")));
}

async function restorePosterSession(scope:SolCheckpointScope,parentId:string|undefined,expectedMethods:z.infer<typeof sessionKnowledge>["seenMethods"],
  expectedInspiration:z.infer<typeof sessionKnowledge>["seenInspiration"],expectedResearchId?:string) {
  if(!parentId)throw new SolSessionReplyError(unavailableSession);
  const {workspaceId,projectId,userId,sessionId,bindingId}=scope;
  const parent=await prisma.asyncTask.findFirst({where:{id:parentId,kind,workspaceId,refId:projectId,status:"SUCCEEDED",
    inputJson:{path:["userId"],equals:userId}},select:{inputJson:true,resultJson:true}});
  if(!parent)throw new SolSessionReplyError(unavailableSession);
  const stored=Stored.parse(parent.inputJson);
  if(stored.session?.id!==sessionId || stored.pilotBindingId!==bindingId || stored.sessionStopped || stored.withdrawnAt)
    throw new SolSessionReplyError(unavailableSession);
  if(hashStudioPayload(stored.seenMethods??[])!==hashStudioPayload(expectedMethods??[]))
    throw new ApiException(409,methodUnavailable);
  if(stored.seenResearchId!==expectedResearchId || hashStudioPayload(stored.seenInspiration??[])!==hashStudioPayload(expectedInspiration??[]))
    throw new ApiException(409,inspirationUnavailable);
  await requireTextKnowledge(prisma,workspaceId,projectId,userId,parent.inputJson);
  const checkpoint=await prisma.solSessionCheckpoint.findUnique({
    where:{sessionId,taskId:parentId,workspaceId,projectId,userId,bindingId},select:{ciphertext:true}});
  if(checkpoint){
    await restoreSolCheckpoint({...scope,taskId:parentId},checkpoint.ciphertext);
    return;
  }
  // A failed child can leave a newer file than the last accepted checkpoint.
  // Never restore an unbound local log if any turn in this session saw Omni text.
  if(expectedMethods || expectedInspiration || z.object({nativeCheckpoint:z.literal(true)}).safeParse(parent.resultJson).success ||
    (await sessionWork(prisma,workspaceId,projectId,userId,sessionId)).rows.some(item=>{
      const state=sessionKnowledge.parse(item.inputJson);
      return state.seenMethods || state.seenInspiration;
    }))
    throw new SolSessionReplyError(unavailableSession);
}

export async function runPosterBrief(id: string) {
  const row = await prisma.asyncTask.findUnique({ where: { id } });
  if (!row?.refId || row.kind !== kind || !row.expiresAt || row.status !== "PENDING") return;
  const expiresAt = row.expiresAt;
  const projectId = row.refId;
  const live = { id, kind, expiresAt: { gt: new Date() } };
  const claim = await prisma.asyncTask.updateMany({ where: { ...live, status: "PENDING" }, data: { status: "RUNNING" } });
  if (!claim.count) return;
  let releaseBeforeText:(()=>Promise<void>)|undefined;
  let closeInvalidOutput:((message:string)=>Promise<void>)|undefined;
  try {
    const { userId, pilotBindingId, input, facts, assetId, session, sessionParentId, directionScope, resumedDirection, layerTarget, layoutArchives, planner = "dsh", styleHash, inheritedSources, seenInspiration, seenResearchId, comparisonParents:parentPairs, returnedRequests, iterationOrigin:origin } = Stored.parse(row.inputJson);
    if(seenResearchId && !seenInspiration || input.conversation?.inspiration &&
      (input.conversation.researchId!==seenResearchId || JSON.stringify(input.conversation.inspiration)!==JSON.stringify(seenInspiration)))
      throw new ApiException(409,inspirationUnavailable);
    if(seenInspiration && (!session || planner!=="dsh" || !input.conversation || !inspirationTextTurn(input.conversation) ||
      input.styleAssetId || layerTarget || input.reworkReview || returnedRequests || inheritedSources))throw new ApiException(409,inspirationUnavailable);
    let inspiration:ReturnType<typeof inspirationContext>|undefined;
    const pilot={...pilotScope(row.workspaceId,userId),projectId};
    if(pilot.bindingId!==pilotBindingId) throw new ApiException(503,"原简报的试点模型绑定不可用。");
    const checkpointScope:SolCheckpointScope|undefined=session && planner==="dsh"
      ? {sessionId:session.id,taskId:id,workspaceId:row.workspaceId,projectId,userId,bindingId:pilot.bindingId}
      : undefined;
    const compareEditFor = input.conversation?.compareEditFor;
    let observedPair: ConfirmedComparison | undefined;
    const verifyPair = (tx: Prisma.TransactionClient, pair: ConfirmedComparison) => {
      if (!compareEditFor) throw new ApiException(409,"缺少原改稿记录。");
      return assertSolEditComparisonCurrent(tx, pilot, projectId, compareEditFor, assetId, pair.comparison, pair.planHash);
    };
    let layerFacts: ReturnType<typeof selectedLayerFacts>;
    let observedCanvas = false;
    let layoutFacts:ReturnType<typeof observeDetailLayout>|undefined;
    const knowledge=sessionKnowledgeTools(id,row.workspaceId,projectId,userId,row.inputJson,
      input.conversation?.message??"",()=>validate());
    function checkDirectionScope(rows:Awaited<ReturnType<typeof sessionWork>>["rows"]){
      if(!directionScope)return;
      const turn=input.conversation;
      const current=session?.resume && turn?.parentId && pendingDirections(rows,turn.parentId,session,pilotBindingId,turn.message);
      if(!current || hashStudioPayload(current)!==hashStudioPayload(directionScope))
        throw new ApiException(409,directionConflict);
    }
    const validate = async () => {
      permit(row.workspaceId, true);
      const planning = await prisma.asyncTask.count({ where: { id, kind, status: "RUNNING", expiresAt: { gt: new Date() } } });
      if (!planning) throw new ApiException(409, "简报已结束。");
      if (!(await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true } }))?.isActive)
        throw new ApiException(403, "账号已停用。");
      await requireStudioMaterialProject(row.workspaceId, userId, projectId, true);
      if (input.reworkReview) await prisma.$transaction(tx => requireCurrentRework(tx, { workspaceId: row.workspaceId, projectId, userId }, input, assetId, session?.id));
      const checked=await knowledge.check();
      if(seenInspiration){
        if(!checked)throw new ApiException(409,inspirationUnavailable);
        inspiration??=inspirationContext(seenInspiration,checked.cards,checked.researchExcerpt);
      }
      if(!layerTarget) await requireTrustedStudioBrandProjectMaterial(prisma, row.workspaceId, projectId, assetId, input.target.assetSha256);
      if (parentPairs?.length || observedPair) await prisma.$transaction(async tx => {
        await requireComparisonHistory(tx, row.workspaceId, projectId, userId, parentPairs);
        if (observedPair) await verifyPair(tx, observedPair);
      });
      if(origin)await requireIteration(prisma,{workspaceId:row.workspaceId,projectId,userId},pilot.bindingId,origin,id,assetId,input.target);
      if(session && planner==="dsh"){
        if(session.resume){
          const chain=await sessionWork(prisma,row.workspaceId,projectId,userId,session.id);
          checkDirectionScope(chain.rows);
          if(chain.stopped || chain.withdrawn)throw new ApiException(409,"原对话含已撤回的方案，请开始新需求。");
        }
        const doc=await prisma.editorDocument.findUnique({where:{projectId},select:{workspaceId:true,revision:true,canvas:true}});
        if (!observedCanvas && doc?.workspaceId === row.workspaceId && doc.revision === input.documentRevision &&
          (input.conversation?.access === "prepare-edit" || input.conversation?.access === "review")) {
          observedCanvas = true;
          try { layerFacts = await savedLayerFacts(doc.canvas, input.target); }
          catch { /* Historic canvas formats may have no editable-layer metadata. */ }
        }
        const returning = returnedRequests?.length && input.conversation?.access === "review" && !input.conversation.inspectImage;
        if (input.conversation?.detailSelection && doc?.revision === input.documentRevision) {
          const selected=input.conversation.detailSelection;
          const checked=await prisma.$transaction(tx=>inspectRequestedLayout(tx,row.workspaceId,projectId,userId,input,selected,doc.canvas));
          if(JSON.stringify(checked.modules)!==JSON.stringify(layoutArchives))throw new ApiException(409,"所选模块归档已变化。");
          layoutFacts=checked.observation;
        }
        if(!doc || doc.workspaceId!==row.workspaceId || (!origin && !compareEditFor && !returning && doc.revision!==input.documentRevision) ||
          ((layerTarget && await selectedSolLayer(prisma,{workspaceId:row.workspaceId,projectId,userId},input,doc.canvas,layerTarget))
            ?? await resolveStudioSelectedMaterial(prisma,row.workspaceId,projectId,input.target,doc.canvas)).assetId!==assetId)
          throw new ApiException(409,"画布或所选作品已变化，请重新读取。");
      }
      if (input.styleAssetId && styleHash) {
        const context = await freezeStudioProjectContext(prisma, row.workspaceId, projectId, input.contextRevision);
        if (!context.materials.some(item => item.role === "STYLE" && item.assetId === input.styleAssetId && item.assetSha256 === styleHash))
          throw new ApiException(409, "风格参考已变化，请重新选择。");
      }
    };
    await validate();
    if (+expiresAt <= Date.now()) throw new Error("expired");
    const signal = AbortSignal.timeout(Math.max(1, Math.min(90_000, +expiresAt - Date.now())));
    const methodScope={workspaceId:row.workspaceId,projectId,userId};
    let methods:ReturnType<typeof createOmniMethodTool>|undefined;
    let researchStatus:SolPosterReceipt["researchStatus"];
    let sources=inheritedSources;
    const referenceTool=createReferenceTool(validate,async (query,image,requiredDetails,depth)=>{
      const found=await searchPosterSources(row.workspaceId,projectId,query,row.createdAt,image,requiredDetails,depth);
      const view=await sourceView(prisma,row.workspaceId,projectId,found);
      if(view.stale || view.candidates.length!==found.candidates.length)throw new ApiException(409,"参考已变更");
      await knowledge.rememberReferences(found.candidates);
      return {sources:found,cards:view.candidates};
    },seenInspiration ? "" : input.conversation?.message,{previous:inheritedSources,background:async query=>{
      const job=await agentCaseResearch({workspaceId:row!.workspaceId,projectId,authorId:userId},query);
      if(job.state==="complete")await knowledge.rememberReferences(job.sources.candidates);
      return job;
    },read:(keys,query,imageId,offset,options)=>
      readReferenceEvidence(prisma,row.workspaceId,projectId,keys,query,imageId,offset,undefined,options)});
    if(referenceTool.hasTarget){
      if(input.conversation?.reference)throw new ApiException(422,referenceConflict);
      sources=undefined;
    }
    const saveResult=async (resultJson:Prisma.InputJsonObject)=>{
      let ciphertext:Buffer|undefined;
      if(checkpointScope){
        try{ciphertext=await captureSolCheckpoint(checkpointScope);}
        catch{
          // Storage errors should not discard an already delivered model response.
          console.warn("[sol] Completed reply without a session checkpoint");
        }
      }
      if(knowledge.methods) {
        if(methods?.exposedFailed() || !checkpointScope)throw new ApiException(409,methodUnavailable);
        if(!resultJson.directionCancelled)
          requireMethodAttributions(ReviewResult.parse(resultJson).review,knowledge.methods);
        await knowledge.verifyMethods(signal,+expiresAt);
      }
      const researchAudit=researchStatus && resultJson.audit && typeof resultJson.audit==="object"
        ? {audit:{...resultJson.audit,researchStatus}} : {};
      const markSucceeded=(db:Prisma.TransactionClient)=>db.asyncTask.updateMany({
        where:{id,kind,status:"RUNNING",expiresAt:{gt:new Date()}},
        data:{status:"SUCCEEDED",progress:100,resultJson:{...resultJson,...researchAudit,...(ciphertext && {nativeCheckpoint:true})}}
      });
      if(!checkpointScope && !observedPair){await markSucceeded(prisma);return;}
      await prisma.$transaction(async tx=>{
        if(checkpointScope){
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${checkpointScope.workspaceId}))::text`;
          const chain=await sessionWork(tx,checkpointScope.workspaceId,projectId,userId,checkpointScope.sessionId);
          if(chain.stopped || chain.withdrawn)throw new ApiException(409,"原对话含已撤回的方案，请开始新需求。");
          await requireArtifactWrite(tx,checkpointScope.workspaceId,projectId,userId);
          checkDirectionScope(chain.rows);
          const completing=chain.rows.find(item=>item.id===id);
          if(!completing || hashStudioPayload(sessionKnowledge.parse(completing.inputJson).seenMethods??[])!==hashStudioPayload(knowledge.methods??[]))
            throw new ApiException(409,methodUnavailable);
          // Serialize with both v2 and v3 publication/withdrawal. Use a stable
          // lock order and keep the final grant check and checkpoint in this transaction.
          if(seenInspiration){
            const {lockBoardLibraries}=await import("./inspiration/boards");
            await lockBoardLibraries(tx,seenInspiration);
          }
          await requireTextKnowledge(tx,checkpointScope.workspaceId,projectId,userId,completing.inputJson);
          if(sources?.selected)await requireSelectedSource(tx,checkpointScope.workspaceId,projectId,sources);
        }
        if(observedPair){
          await verifyPair(tx,observedPair);
          await requireComparisonHistory(tx,row.workspaceId,projectId,userId,parentPairs);
        }
        const saved=await markSucceeded(tx);
        if(!saved.count || !checkpointScope)return;
        const {taskId,...scope}=checkpointScope;
        if(!ciphertext){
          await tx.solSessionCheckpoint.deleteMany({where:scope});
          return;
        }
        const data={...checkpointScope,ciphertext:Uint8Array.from(ciphertext)};
        await tx.solSessionCheckpoint.upsert({where:scope,create:data,update:{taskId,ciphertext:data.ciphertext}});
      });
    };
    let audit;
    let result;
    if (session && input.conversation) {
      if (posterPlanner(row.workspaceId) !== planner) throw new ApiException(503,"简报模型配置已变更，请重新核对。");
      const textModel=pilotModel(pilot,"text");
      const turn=sessionParentId ? {...input.conversation,parentId:sessionParentId} : input.conversation;
      const allowMethods=!seenInspiration && planner==="dsh" && methodResearchTurn(turn) && !inheritedSources?.currentOnly &&
        !layerTarget && !returnedRequests?.length && !input.reworkReview && !referenceTool.hasTarget;
      const independent=turn.researchMode==="independent";
      const deep=turn.researchMode==="deep";
      const required=allowMethods && requiresMethodResearch(turn);
      if((deep && !allowMethods) || independent && (seenInspiration || knowledge.methods || referenceTool.hasTarget ||
          (inheritedSources && !inheritedSources.currentOnly) || sessionKnowledge.parse(row.inputJson).seenReferences?.length))
        throw new ApiException(409,"研究范围已变化。请核对原材料并另开需求。");
      const policy=allowMethods && (turn.researchMode || omniMethodsEnabled(methodScope)) ? await readOmniPolicy() : undefined;
      const readerReady=!!policy && allowsMethodPlanning(policy) && await omniReaderReady(methodScope);
      if ((required || knowledge.methods) && !readerReady)
        throw new ApiException(409,"当前无法查找 Omni 方法。本轮未发送模型请求，可以改为独立构思。");
      const fallback=turn.researchMode==="auto" && allowMethods && !readerReady && !inheritedSources;
      if(fallback && !policy?.independentFallback)
        throw new ApiException(409,"Omni 暂不可用，自动转为独立构思已关闭。请自行选择独立创作。");
      if(turn.researchMode)researchStatus=independent ? "independent" : fallback ? "fallback" : "skipped";
      const checkMethods=async()=>{
        await validate();
        if(!allowsMethodPlanning(await readOmniPolicy()))throw new ApiException(409,methodUnavailable);
      };
      if(checkpointScope){
        requireSolCheckpointKey();
        if(session.resume){
          // Never load a checkpoint containing methods into a narrower turn.
          if(knowledge.methods && (!methodResearchTurn(turn) || inheritedSources?.currentOnly ||
              layerTarget || returnedRequests?.length || input.reworkReview))
            throw new ApiException(409,methodUnavailable);
          await knowledge.verifyMethods(signal,+expiresAt);
          await restorePosterSession(checkpointScope,turn.parentId,knowledge.methods,seenInspiration,seenResearchId);
          await requireSolSessionLog(session);
        }
      }
      if(directionScope && !directionScope.ordinals.length){
        // A cancellation advances the checkpoint without a model request, skill claim or image authority.
        await saveResult({directionCancelled:true,...(sources && {sources})});
        return;
      }
      async function reserveModelSteps(minimum:number,review:ReturnType<typeof reviewBudgetEvidence>){
        return prisma.$transaction(async tx=>{
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${row!.workspaceId}))::text`;
          const chain=await sessionWork(tx,row!.workspaceId,projectId,userId,session!.id);
          const current=await tx.asyncTask.findFirst({where:{id,status:"RUNNING",expiresAt:{gt:new Date()}}});
          if(!current || chain.stopped || chain.withdrawn)throw new ApiException(409,"设计任务已终止或有方案已撤回。");
          const spent=(value:unknown)=>z.object({modelSteps:z.number().int().nonnegative().default(0)}).parse(value).modelSteps;
          const remaining=32-chain.rows.reduce((sum,item)=>sum+spent(item.inputJson),0);
          const taskRemaining=Math.min(remaining,8-spent(current.inputJson));
          if(taskRemaining<1)throw new ApiException(429,"这项任务的模型调用预算已用完。");
          return reserveSolText(tx,pilot,id,taskRemaining,minimum,review,{
            access:turn.access,nativeCanvasOnly:turn.nativeCanvasOnly,returnFor:returnedRequests?.length ? turn.parentId : undefined,
          });
        });
      }
      const observation=planner==="dsh" ? await observeSolWork(row.workspaceId,projectId,userId,session.id,assetId,{
        shapeId:input.target.shapeId,assetSha256:input.target.assetSha256,name:facts.product,revision:input.documentRevision,...(layoutFacts && {detailLayout:layoutFacts}),...(layerFacts && {layer:layerFacts})},returnedRequests) : null;
      // validate() verified the actor, saved target and precise layer version; observation
      // contains only the current actor's confirmed session work and published files.
      const reviewEvidence=()=>planner==="dsh" && protectedReviewText(pilot) && observation ? reviewBudgetEvidence({
        reviewRequested:turn.access==="review" || !!origin,
        researchRequested:required || !!seenInspiration || !!referenceTool.hasTarget || (!!turn.reference && turn.reference!=="current-only"),
        selectedLayerVersion:layerTarget?.fileVersion,iterationVersion:origin?.versionId,
        returnedRequests,work:observation.work,selectedVersion:observation.vision.versionId,targetSha256:input.target.assetSha256,
      }) : undefined;
      const reviewBudget=reviewEvidence();
      let inspectionBudget:Awaited<ReturnType<typeof reserveSolText>>|undefined;
      const focusedReview=turn.inspectImage && !origin && !compareEditFor && !turn.locateEditRegion &&
        (turn.access==="prepare-edit" || turn.access==="review");
      if(observation && turn.inspectImage && (focusedReview || origin || compareEditFor || turn.locateEditRegion || !observation.vision.checkedHash)){
        await validate();
        const grant=origin && (await requireIteration(prisma,{workspaceId:row.workspaceId,projectId,userId},pilot.bindingId,origin,id,assetId,input.target)).grant;
        // Inspection cannot reuse an old skill. Reserve this turn before any
        // visual dispatch so a competing Worker cannot spend its reply budget.
        const reservation=await reserveModelSteps(SOL_FRESH_TURN_MINIMUM,reviewBudget);
        inspectionBudget=reservation;
        releaseBeforeText=()=>prisma.$transaction(tx=>settleSolText(tx,pilot,reservation,{beforeDispatch:true}));
        const execution=newSolVisualExecution(id,"image-inspection",async state=>{
          if(state.serviceDispatch==="attempted" && !state.provider && state.state==="unknown")await validate();
          const changed=await prisma.$executeRaw`UPDATE "AsyncTask"
            SET "inputJson"=${visualReceiptUpdate("visualExecution",state)}
            WHERE id=${id} AND "workspaceId"=${row.workspaceId} AND "refId"=${projectId}
            AND NOT ("inputJson" ? 'withdrawnAt') AND COALESCE("inputJson"->>'sessionStopped','false') <> 'true'
            AND ((status='RUNNING' AND "expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
              OR (("inputJson"->'visualExecution'->>'requestId')=${state.requestId} AND "inputJson"->>'visualAttempt'='requested'))`;
          if(changed!==1)throw new ApiException(409,"视觉回执未写入，请核对原任务。");
        });
        const inspected=await inspectSelectedImage(row.workspaceId,projectId,assetId,input.target.assetSha256,signal,async()=>{
          await validate();
          const changed=await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=jsonb_set("inputJson",'{visualAttempt}','"requested"')
            WHERE id=${id} AND status='RUNNING' AND "expiresAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AND NOT ("inputJson" ? 'visualAttempt')`;
          if(changed!==1)throw new ApiException(409,"视觉检查已提交或任务已终止，请核对原任务。");
        },pilot,grant,compareEditFor,layerTarget,turn.locateEditRegion ? {change:turn.message,preserve:"保留用户未点名的其他区域及原商品、商标和文案。"} :
          focusedReview ? {question:turn.message} : undefined,execution);
        await validate();
        const finding="finding" in inspected ? inspected.finding : null;
        const editLocation="editLocation" in inspected ? inspected.editLocation : null;
        if (compareEditFor) {
          if (!("comparison" in inspected) || !("comparisonPlanHash" in inspected))
            throw new ApiException(502,"未取得绑定两版作品的视觉回执。");
          const pair=confirmedComparison.parse({comparison:inspected.comparison, planHash:inspected.comparisonPlanHash, evidence:inspected.evidence});
          await prisma.$transaction(async tx => {
            await verifyPair(tx, pair);
            const saved=await tx.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson" || jsonb_build_object(
              'visualAttempt','confirmed','confirmedComparison',${JSON.stringify(pair)}::jsonb)
              WHERE id=${id} AND "inputJson"->>'visualAttempt'='requested'
              AND NOT ("inputJson" ? 'withdrawnAt') AND COALESCE("inputJson"->>'sessionStopped','false') <> 'true'`;
            if (saved !== 1) throw new ApiException(409,"对照任务已终止或回执已登记，请读取原任务。");
          });
          observedPair=pair;
        } else {
          const saved=await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson" || jsonb_strip_nulls(jsonb_build_object(
            'visualAttempt','confirmed','iterationFinding',${finding}::text,'editLocation',${JSON.stringify(editLocation??null)}::jsonb))
            WHERE id=${id} AND "workspaceId"=${row.workspaceId} AND "refId"=${projectId}
              AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP) AND "inputJson"->>'visualAttempt'='requested'
              AND NOT ("inputJson" ? 'withdrawnAt') AND COALESCE("inputJson"->>'sessionStopped','false') <> 'true'`;
          if(saved!==1)throw new ApiException(409,"审稿任务已结束，请读取原回执。");
        }
        observation.vision={versionId:inspected.versionId,checkedHash:inspected.checkedHash,evidence:inspected.evidence,
          ...(editLocation && {editRegion:editLocation.summary}),
          ...(observedPair && {comparison:observedPair.comparison})};
        if(reviewBudget && reviewEvidence()!==reviewBudget)throw new ApiException(409,"复审依据已变更，请核对本轮作品。");
        await recordUsage({workspaceId:row.workspaceId,userId,kind:"SOL_IMAGE_INSPECTION",
          status:execution.current.state==="valid"?"SUCCEEDED":"FAILED",totalTokens:execution.current.provider?.usage?.totalTokens});
      }
      const legacyOrdinal=singleDirectionRevision(turn.message) ?? resumedDirection;
      const ordinals=directionScope?.ordinals ?? (legacyOrdinal ? [legacyOrdinal] : undefined);
      const designNotes=session.designNotes ?? turn.message;
      const {copy:approvedCopy,excluded}=posterCopyPolicy(designNotes,facts.approvedCopy);
      async function plan(referenceStyle:string[]|undefined, referencePlanning:boolean, resume = session!.resume) {
        // Turning off the live method reader does not remove access to the
        // existing case library. Only independent creation forbids both.
        if(reviewBudget || turn.detailSelection || seenInspiration || independent)referencePlanning=false;
        const request=SolPosterModelInput.parse({...facts,approvedCopy,audience:session!.audience,designNotes,
          referencePlanning,referenceDate:row!.createdAt.toISOString().slice(0,10),referenceStyle});
        if(planner==="company"){
          const reply=SolPosterModelReply.parse(await ai.solPosterBrief(request,signal,pilot));
          return {reply:{...reply,choices:turn.direction??reply.choices},audit:{planner,nextStep:"ready"}};
        }
        const mayInheritSkill=!turn.inspectImage && !turn.reference &&
          (!turn.access || turn.access==="suggest" || turn.access==="review") && !returnedRequests?.length;
        const prior=resume && turn.parentId && (mayInheritSkill || directionScope)
          ? await previousTextReply(row!.workspaceId,projectId,userId,session!.id,turn.parentId,sources,
            !ordinals ? {assetId,sha256:input.target.assetSha256} : undefined)
          : undefined;
        const previousTextSkill=mayInheritSkill ? prior?.textSkill : undefined;
        const original=checkedDirections(prior,directionScope);
        const goal=directionScope && original ? directionGoal(original,directionScope.ordinals,session!.audience,excluded) : undefined;
        if(resume)await requireSolSessionLog({...session!,resume});
        const reservation=inspectionBudget??await reserveModelSteps(previousTextSkill ? 1 : SOL_FRESH_TURN_MINIMUM,reviewBudget);
        const abort=new AbortController();
        let checking=false;
        if(referencePlanning && !reviewBudget && readerReady){
          methods??=createOmniMethodTool({scope:methodScope,validateTask:checkMethods,remember:knowledge.rememberMethods,
            signal:AbortSignal.any([abort.signal,signal]),deadline:+expiresAt!});
        }
        const monitor=setInterval(async()=>{
          if(checking)return;
          checking=true;
          try{if(!await prisma.asyncTask.count({where:{id,status:"RUNNING",expiresAt:{gt:new Date()}}}))abort.abort();}
          catch{abort.abort();}finally{checking=false;}
        },1000);
        // Once DSH takes ownership, only its verified usage can release text.
        inspectionBudget=undefined;
        releaseBeforeText=undefined;
        closeInvalidOutput=message=>prisma.$transaction(tx=>settleSolText(tx,pilot,reservation,{
          invalidOutput:message,signal:abort.signal,checkSource:async db=>{
            const chain=await sessionWork(db,row!.workspaceId,projectId,userId,session!.id);
            if(chain.stopped || chain.withdrawn)throw new ApiException(409,"设计任务已终止或有方案已撤回。");
          },
        }));
        const authorizeDispatch=async()=>{
          if(methods)await checkMethods();
          else await validate();
          if((knowledge.methods || required) &&
              (methods?.exposedFailed() || !await omniReaderReady(methodScope)))
            throw new ApiException(409,methodUnavailable);
          if(fallback && !(await readOmniPolicy()).independentFallback)
            throw new ApiException(409,"自动转为独立构思已关闭。");
        };
        const cases=referencePlanning && !deep;
        const dsh=await planSessionBrief(request,turn,{...session!,resume},Math.min(90_000,+expiresAt!-Date.now()),observation!,reservation.reserved,abort.signal,textModel,cases ? referenceTool.search : undefined,taskExecutionJournal(id,row!.workspaceId,authorizeDispatch,reservation.pass),!!returnedRequests?.length,
          {inspiration,omniMethods:referencePlanning?methods:undefined,readReference:cases?referenceTool.read:undefined,searchMemory:reviewBudget || turn.detailSelection || seenInspiration || independent ? undefined : knowledge.recall,previousTextSkill,directionGoal:goal})
          .finally(()=>clearInterval(monitor));
        closeInvalidOutput=undefined;
        const tools=dsh.audit.reads.filter(read=>read.source==="agent").map(read=>read.name);
        await prisma.$transaction(tx=>settleSolText(tx,pilot,reservation,{
          providerCalls:dsh.audit.providerCalls,
          trace:{...(reviewBudget && {reviewBudget}),skills:dsh.audit.skills,tools,calls:dsh.audit.providerCalls,model:dsh.model,
            ...(dsh.audit.historicalSkill && {historicalSkill:dsh.audit.historicalSkill})},
        }));
        if(methods?.exposedFailed())throw new ApiException(409,methodUnavailable);
        if(methods){
          const outcome=methods.outcome();
          const decision=methodOutcome(turn,outcome,outcome==="unavailable" && !knowledge.methods &&
            !!policy?.independentFallback && (await readOmniPolicy()).independentFallback);
          researchStatus=decision.status;
          if(decision.question){
            const question=decision.question;
            return {review:{question,recommendation:question,evidence:[],editInstruction:null,versionId:null,checkedHash:null},
              model:dsh.model,audit:dsh.audit,search:undefined};
          }
        }
        if(dsh.kind==="review")return {review:dsh.review,model:dsh.model,audit:dsh.audit,search:dsh.search};
        if(seenInspiration || knowledge.methods || required)
          return {review:methodDraftsAsText(dsh),model:dsh.model,audit:dsh.audit,search:dsh.search};
        if(directionScope || resumedDirection)throw new SolSessionReplyError("本次只修改文字方向，请保留原组并返回指定项");
        if(dsh.kind==="design")return {reply:{design:dsh.design,model:dsh.model,search:dsh.search,totalTokens:undefined},audit:dsh.audit};
        return {reply:SolPosterModelReply.parse({choices:dsh.choices,model:dsh.model,search:dsh.search}),audit:dsh.audit};
      }
      const chosen=sources?.selected ? await requireSelectedSource(prisma,row.workspaceId,projectId,sources) : null;
      let pass=await plan(chosen?.style, !sources?.currentOnly);
      if(referenceTool.backgroundMessage){
        const model=pass.review?pass.model:pass.reply.model;
        await validate();
        await recordUsage({workspaceId:row.workspaceId,userId,kind,status:"SUCCEEDED",model});
        const pendingResearch=ReviewResult.parse({review:{recommendation:referenceTool.backgroundMessage,editInstruction:null,
          evidence:[],versionId:null,checkedHash:null},model,audit:pass.audit});
        await saveResult(pendingResearch as Prisma.InputJsonObject);
        return;
      }
      if (compareEditFor && !pass.review) throw new SolSessionReplyError("两版作品的对照已保存，尚未收到相应的文字建议");
      async function saveReview(pass:Extract<Awaited<ReturnType<typeof plan>>,{review:unknown}>){
        await validate();
        await recordUsage({workspaceId:row!.workspaceId,userId,kind,status:"SUCCEEDED",model:pass.model});
        const needsSource=sources && !sources.currentOnly && !sources.selected;
        const lookupIssue=sources?.lookupIssue??referenceTool.issue;
        let review=needsSource ? {...pass.review,directions:undefined,recommendation:sources!.candidates.length
          ? (sources!.alternative ? "未确认你指定的参考。已找到备选案例，请选一个，或仅使用当前项目资料。" : "找到候选参考。请选择要分析的案例，或仅使用当前项目资料。") : lookupIssue ? referenceLookupNotice[lookupIssue] : "没有找到可引用的案例。请调整检索线索，或确认仅使用当前项目资料。"} : pass.review;
        if(directionScope && !needsSource && (!review.directions || review.question || review.directions.items.some(i=>i.draftNumber!==undefined))){
          const question=review.question??"请确认需要修改的文字方向和具体要求。";
          review={question,recommendation:question,editInstruction:null,evidence:[],versionId:null,checkedHash:null};
        }else if(ordinals && review.directions && !needsSource){
          const prior=session!.resume && turn.parentId
            ? await previousTextReply(row!.workspaceId,projectId,userId,session!.id,turn.parentId,sources)
            : undefined;
          const original=checkedDirections(prior,directionScope);
          const items=original && !original.items.some(i=>i.draftNumber!==undefined) &&
            reviseDirections(original.items,review.directions.items,ordinals);
          const label=ordinals.join("、");
          const textOnly={editInstruction:null,evidence:[],versionId:null,checkedHash:null};
          if(items)review={...textOnly,directions:{...original,items},recommendation:"已更新第"+label+"个文字方向。"+
            (items.length>ordinals.length?"其余方向沿用上一版。":"")};
          else {
            const question=original?"当前答复没有可单独应用到第"+label+"个方向的修改。希望具体改变什么？":"请选定要修改的原方向，并确认它属于哪一组方案。";
            review={...textOnly,question,recommendation:question};
          }
        }
        if(sources?.selected)await requireSelectedSource(prisma,row!.workspaceId,projectId,sources);
        if(required && !needsSource && !knowledge.methods && !review.question) {
          const gap="本次没有可核验的 Omni 方法。可以更换设计问题，或仅用项目资料继续。";
          review={recommendation:gap,question:gap,editInstruction:null,evidence:[],versionId:null,checkedHash:null};
        }
        if(knowledge.methods && hasMethodUse(review,ordinals))researchStatus="applied";
        await saveResult({review,model:pass.model,audit:pass.audit,...(sources && {sources})} as Prisma.InputJsonObject);
      }
      if(referenceTool.sources)sources=referenceTool.sources;
      const modelSearch=!independent && !deep && !seenInspiration && !referenceTool.sources && !chosen && !sources?.currentOnly ? (pass.review?pass.search:pass.reply.search) : null;
      if(modelSearch){
        await referenceTool.search(modelSearch);
        sources=referenceTool.sources??{search:modelSearch,candidates:[],selected:null,currentOnly:false};
        if(sources.selected){
          await recordUsage({workspaceId:row.workspaceId,userId,kind,status:"SUCCEEDED",model:pass.review?pass.model:pass.reply.model,totalTokens:pass.reply?.totalTokens});
          await validate();
          const found=await requireSelectedSource(prisma,row.workspaceId,projectId,sources);
          const searchSkills="skills" in pass.audit ? pass.audit.skills : [];
          pass=await plan(found!.style,false,true);
          if("skills" in pass.audit)pass.audit.skills=[...new Set([...searchSkills,...pass.audit.skills])];
          if(pass.review){await saveReview(pass);return;}
          if(compareEditFor)throw new SolSessionReplyError("两版作品的对照已保存，尚未收到相应的文字建议");
        }
      }
      if(!turn.detailSelection && referenceTool.hasTarget && !sources && !pass.review?.question)
        throw new SolSessionReplyError("缺少本轮指定参考的检索记录");
      if(pass.review){await saveReview(pass);return;}
      result=pass.reply;
      audit={...pass.audit,...(modelSearch && {referenceSearch:modelSearch}),referenceDecision:modelSearch?"model-search":sources?"resumed":"draft"};
    } else { result=SolPosterModelReply.parse(await ai.solPosterBrief(facts,signal,pilot)); }
    await recordUsage({ workspaceId: row.workspaceId, userId, kind, status: "SUCCEEDED", model: result.model, totalTokens: result.totalTokens });
    await validate();
    if(sources?.selected)await requireSelectedSource(prisma,row.workspaceId,projectId,sources);
    await saveResult({...result,...(audit && {audit}),...(sources && {sources})} as Prisma.InputJsonObject);
  } catch (err) {
    if(releaseBeforeText){
      try{await releaseBeforeText();}
      catch{err=new ApiException(503,"未发出的文字额度暂未释放，请核对本轮账本和视觉回执。");}
    }
    const message=err instanceof ApiException ? err.message : err instanceof SolSessionReplyError
      ? (err.message || "Sol 未能按所选技能完成这轮操作")+"。可以查看已有任务，系统不会自动重复提交。"
      : "本轮未取得完整执行回执。可以查看已有任务，系统不会自动重复提交。";
    if(closeInvalidOutput && err instanceof SolSessionReplyError){
      try{await closeInvalidOutput(message);return;}
      catch{ /* Unverified usage stays reserved. Preserve the original failure. */ }
    }
    await prisma.asyncTask.updateMany({where:{id,kind,status:"RUNNING"},data:{status:"FAILED",error:message}});
  }
}
