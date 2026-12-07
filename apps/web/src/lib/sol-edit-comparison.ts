import { createHash } from "node:crypto";
import type { Prisma } from "@brandai/db";
import { SolImageSet, SolIterationReceipt, SolPosterInput, SolReview, type SolEditComparison } from "@brandai/contracts";
import { z } from "zod";
import { ApiException } from "./api-exception";
import { authorize, V2AccessError } from "./deepflare-v2/service";
import { iterationDispatch, iterationInstruction } from "./sol-iteration";
import { promptSha256 } from "./sol-generation-input";
import type { PilotScope } from "./sol-pilot-binding";
import { requireSessionKnowledge } from "./sol-session-knowledge";
import { loadStudioComplianceSource } from "./studio-generation-compliance";
import { StudioEditSourceSnapshot, lockStudioEditPublicationSource } from "./studio-generation-edit";
import { buildStudioVisualFidelitySnapshot } from "./studio-visual-fidelity";

type Db=Prisma.TransactionClient;
const editOrigin=z.object({briefId:z.string(),targetRequestId:z.string(),versionId:z.string()});
const stored=z.object({userId:z.string(),assetId:z.string(),input:SolPosterInput,session:z.object({id:z.string()}),pilotBindingId:z.string().optional(),
  sessionStopped:z.boolean().optional(),withdrawnAt:z.string().optional(),iterationOrigin:editOrigin.optional()});
const result=z.object({editRequestId:z.string().optional(),editPromptSha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),review:SolReview.optional(),iteration:SolIterationReceipt.optional(),
  deliveries:z.array(z.string()).optional(),imageSet:SolImageSet.optional(),imageRequestId:z.string().optional()});
const mismatch=()=>new ApiException(409,"这次改稿的版本、修改要求或授权已变化，请重新核对原任务。");
async function savedBrief(db:Db,pilot:PilotScope,projectId:string,id:string) {
  const [row]=await db.$queryRaw<{id:string;inputJson:unknown;resultJson:unknown}[]>`
    SELECT id, "inputJson", "resultJson" FROM "AsyncTask"
    WHERE id=${id} AND "workspaceId"=${pilot.workspaceId} AND "refId"=${projectId} AND kind='SOL_POSTER_BRIEF_V1'
      AND status='SUCCEEDED' AND "inputJson"->>'userId'=${pilot.userId} FOR SHARE`;
  if(!row)throw new ApiException(404,"找不到当前项目的原改稿记录。");
  const input=stored.safeParse(row.inputJson),output=result.safeParse(row.resultJson);
  if(!input.success || !output.success || input.data.sessionStopped || input.data.withdrawnAt)throw mismatch();
  // Authorize the frozen origin and its two assets here. The consuming turn
  // validates the full list of earlier comparisons in its own session.
  await requireSessionKnowledge(db,pilot.workspaceId,projectId,pilot.userId,row.inputJson,false);
  return {id:row.id,saved:input.data,output:output.data};
}

/** Keep the designer's original scope even if the suggested edit omits a protected item. */
export function confirmedSolEditPrompt(userRequest: string, suggestion: string) {
  return userRequest === suggestion ? suggestion : "原修改要求：" + userRequest + "\n已确认的改图指令：" + suggestion;
}

/** Resolve only a saved Sol edit and its private archive. No model configuration is needed to reread it. */
export async function resolveSolEditComparison(db:Db,pilot:PilotScope,projectId:string,briefId:string,
  outputAssetId:string,outputSha256:string,outputVersionId:string) {
  const {workspaceId,userId}=pilot,scope={workspaceId,projectId,userId};
  try { await authorize(db,{workspaceId,projectId},userId,false); }
  catch(error) { if(error instanceof V2AccessError)throw new ApiException(error.status,error.message); throw error; }
  const origin=await savedBrief(db,pilot,projectId,briefId);
  const child=origin.output.iteration?.reviewBriefId ? await savedBrief(db,pilot,projectId,origin.output.iteration.reviewBriefId) : origin;
  const parentId=child.saved.iterationOrigin?.briefId;
  const parent=parentId ? (parentId===origin.id ? origin : await savedBrief(db,pilot,projectId,parentId)) : undefined;
  const grant=parent?.output.iteration;
  const requestId=child.output.editRequestId,review=child.output.review,turn=child.saved.input.conversation;
  if(!requestId || !review?.editInstruction || review.layerChange || turn?.access!=="prepare-edit" ||
    (child.id!==origin.id && parentId!==origin.id) || (parent && (!grant || grant.reviewBriefId!==child.id ||
    grant.editRequestId!==requestId || grant.versionId!==child.saved.iterationOrigin?.versionId ||
    grant.targetRequestId!==child.saved.iterationOrigin?.targetRequestId || parent.saved.session.id!==child.saved.session.id ||
    (grant.editedVersionId && grant.editedVersionId!==outputVersionId))))throw mismatch();
  if(parent && grant){
    const {deliveries,imageSet,imageRequestId}=parent.output;
    const approvedOrder=deliveries ?? (imageSet ? [imageSet.appearance,imageSet.scene,imageSet.detail] : imageRequestId ? [imageRequestId] : undefined);
    if(approvedOrder && approvedOrder[grant.index]!==grant.targetRequestId)throw mismatch();
  }
  const scopeRow=await loadStudioComplianceSource(db,workspaceId,outputVersionId,projectId,userId);
  const archive=scopeRow.row;
  if(archive.assetId!==outputAssetId || archive.sha256!==outputSha256 || archive.requestId!==requestId)throw mismatch();
  const readable=await db.$queryRaw<{id:string}[]>`SELECT a.id FROM "Asset" a JOIN "ProjectAsset" p ON p."assetId"=a.id
    WHERE a.id=${outputAssetId} AND a."workspaceId"=${workspaceId} AND p."projectId"=${projectId} AND a."generationVersionId"=${outputVersionId}
      AND a."availableForGeneration"=true AND a."deprecatedAt" IS NULL FOR SHARE OF a,p`;
  if(!readable.length)throw mismatch();
  const job=z.object({studioEdit:StudioEditSourceSnapshot,solKnowledgeBriefId:z.string().optional(),solPilotBindingId:z.string().optional(),
    solIteration:iterationDispatch.optional()}).safeParse(archive.request.jobData);
  if(!job.success || (job.data.solKnowledgeBriefId && job.data.solKnowledgeBriefId!==child.id))throw mismatch();
  const archivedGrant=job.data.solIteration;
  if((job.data.solPilotBindingId && child.saved.pilotBindingId && job.data.solPilotBindingId!==child.saved.pilotBindingId) ||
    (archivedGrant && (archivedGrant.reviewBriefId!==child.id || archivedGrant.briefId!==parent?.id ||
      archivedGrant.versionId!==grant?.versionId || archivedGrant.targetRequestId!==grant?.targetRequestId)))throw mismatch();
  const source=job.data.studioEdit,target=child.saved.input.target;
  const sourceVersionId=source.decomposition?.generationVersionId??source.versionId;
  if(source.assetId===outputAssetId || sourceVersionId===outputVersionId || source.assetId!==child.saved.assetId ||
    source.shapeId!==target.shapeId || source.sha256!==target.assetSha256 ||
    (review.checkedHash && review.checkedHash!==source.sha256) || (review.versionId && review.versionId!==sourceVersionId) ||
    (grant && grant.versionId!==sourceVersionId))throw mismatch();
  if(source.versionId) {
    const original=await db.studioGeneratedMaterial.findFirst({where:{...scope,assetId:source.assetId,sha256:source.sha256,
      versionId:source.versionId,outputId:source.outputId,status:"SUCCEEDED",...(grant && {requestId:grant.targetRequestId})},select:{assetId:true}});
    if(!original)throw mismatch();
  }
  if (source.decomposition) await lockStudioEditPublicationSource(db,workspaceId,projectId,source,true,userId);
  else await lockStudioEditPublicationSource(db,workspaceId,projectId,source,true);
  const edit=await db.studioGenerationRequest.findFirst({where:{...scope,id:requestId,status:"SUCCEEDED"},select:{prompt:true}});
  const prompt=grant ? iterationInstruction(grant) : confirmedSolEditPrompt(turn.message,review.editInstruction);
  const confirmedHash=child.output.editPromptSha256;
  // Earlier manual edits dispatched only the suggestion. Keep their original
  // comparison plan and validate the instruction those jobs actually received.
  const dispatchedPrompt=confirmedHash || grant ? prompt : review.editInstruction;
  if(!edit || edit.prompt!==dispatchedPrompt || (confirmedHash && promptSha256(prompt)!==confirmedHash))throw mismatch();
  const snapshot=buildStudioVisualFidelitySnapshot({prompt,editSource:source,brandRules:scopeRow.brandRules,referenceAudit:[]});
  if(!snapshot.plan)throw new ApiException(422,"这份改稿的核对要求超出可完整检查的范围。");
  const inputSha256=createHash("sha256").update(JSON.stringify([workspaceId,projectId,userId,child.id,requestId,
    outputAssetId,outputVersionId,outputSha256,snapshot.inputSha256])).digest("hex");
  const plan={...snapshot.plan,inputSha256};
  const iterationPair=parent && grant?.versionId && parent.id===origin.id ? {
    parentId:parent.id,reviewBriefId:child.id,versionId:grant.versionId,editedVersionId:outputVersionId,
  } : undefined;
  return {source,plan,iterationPair,brandRules:scopeRow.brandRules,snapshot:{...snapshot,plan,inputSha256},width:archive.width,height:archive.height,mimeType:archive.mimeType};
}

export async function requireSolEditComparison(db:Db,pilot:PilotScope,projectId:string,briefId:string,outputAssetId:string,outputSha256:string) {
  const archive=await db.studioGeneratedMaterial.findFirst({where:{workspaceId:pilot.workspaceId,projectId,userId:pilot.userId,
    assetId:outputAssetId,sha256:outputSha256,status:"SUCCEEDED"},select:{versionId:true}});
  if(!archive?.versionId)throw new ApiException(404,"这份修改稿在当前项目中不可用。");
  return resolveSolEditComparison(db,pilot,projectId,briefId,outputAssetId,outputSha256,archive.versionId);
}

export async function assertSolEditComparisonCurrent(db:Db,pilot:PilotScope,projectId:string,briefId:string,
  outputAssetId:string,comparison:SolEditComparison,comparisonPlanHash:string) {
  const current=await resolveSolEditComparison(db,pilot,projectId,briefId,outputAssetId,comparison.outputSha256,comparison.outputVersionId);
  if((current.source.decomposition?.generationVersionId??current.source.versionId??null)!==comparison.sourceVersionId || current.source.sha256!==comparison.sourceSha256 ||
    current.plan.inputSha256!==comparisonPlanHash)throw mismatch();
}
