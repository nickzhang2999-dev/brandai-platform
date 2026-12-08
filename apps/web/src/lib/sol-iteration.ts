import { SolIterationGrant, SolIterationReceipt, SolPosterConfirm, SolPosterInput } from "@brandai/contracts";
import type { Prisma } from "@brandai/db";
import { z } from "zod";
import { ApiException } from "./api";
import { SOL_TASK_KIND } from "./sol-agent-work";
import { resolveStudioSelectedMaterial } from "./studio-generation-edit";
import { listStudioProjectMaterials } from "./studio-project-materials";
import { workflowAssets } from "./studio-workflow-codec";
import { requireSessionKnowledge } from "./sol-session-knowledge";

export type IterationGrant=z.infer<typeof SolIterationGrant>;
export const iterationOrigin=z.object({
  briefId:SolPosterConfirm.shape.briefId, targetRequestId:SolIterationReceipt.shape.targetRequestId,
  versionId:z.string().min(1),
}).strict();
export type IterationOrigin=z.infer<typeof iterationOrigin>;
export const iterationDispatch=iterationOrigin.extend({reviewBriefId:SolPosterConfirm.shape.briefId});
export type WorkScope={workspaceId:string; projectId:string; userId:string};
type Target=z.infer<typeof SolPosterInput.shape.target>;
const origins=z.object({iteration:SolIterationReceipt.optional(),returnState:z.string().optional()});
const owner=z.object({pilotBindingId:z.string().optional(),withdrawnAt:z.string().optional(),sessionStopped:z.boolean().optional()});

export function matchGrant(grant:IterationGrant|undefined, previous:unknown) {
  if(!grant)return;
  const saved=origins.parse(previous??{}).iteration;
  if(!saved || saved.index!==grant.index || saved.change!==grant.change || saved.preserve!==grant.preserve ||
    saved.maxVision!==grant.maxVision || saved.maxEdits!==grant.maxEdits)
    throw new ApiException(409,"这批作品已确认，原来的复核授权不能在重复提交中更换。");
}

/** This capability exists only in the saved child input. API input cannot grant it. */
export async function requireIteration(db:Prisma.TransactionClient,scope:WorkScope,bindingId:string,
  origin:IterationOrigin, childId:string, assetId:string, target:Target, dispatchId?:string) {
  const parent=await db.asyncTask.findFirst({where:{id:origin.briefId,kind:SOL_TASK_KIND,status:"SUCCEEDED",workspaceId:scope.workspaceId,
    refId:scope.projectId,inputJson:{path:["userId"],equals:scope.userId}}});
  const original=owner.safeParse(parent?.inputJson);
  const result=origins.parse(parent?.resultJson??{});
  const grant=result.iteration;
  if(!parent || !original.success || original.data.withdrawnAt || original.data.sessionStopped || original.data.pilotBindingId!==bindingId ||
    !grant || grant.targetRequestId!==origin.targetRequestId || grant.versionId!==origin.versionId || grant.reviewBriefId!==childId ||
    (dispatchId ? result.returnState!=="editing" || grant.editRequestId!==dispatchId : result.returnState!=="reviewing" || !!grant.editRequestId))
    throw new ApiException(409,"这张作品的复核授权已变更或结束。");
  await requireSessionKnowledge(db,scope.workspaceId,scope.projectId,scope.userId,parent.inputJson);
  const archived=await db.studioGeneratedMaterial.findFirst({where:{...scope,requestId:grant.targetRequestId,
    versionId:grant.versionId,assetId,sha256:target.assetSha256,status:"SUCCEEDED"}});
  if(!archived)throw new ApiException(409,"已授权的初稿版本已变化，请核对原始作品。");
  return {parent,grant};
}

/** A queued edit may outlive its parent approval or the selected canvas version. */
export async function requireIterationDispatch(db:Prisma.TransactionClient,job:WorkScope & {id:string;jobData:unknown}) {
  const data=z.object({solPilotBindingId:z.string(),solIteration:iterationDispatch,
    studioEdit:z.object({assetId:z.string(),shapeId:z.string(),sha256:z.string(),versionId:z.string()})}).parse(job.jobData);
  const {solIteration:origin,studioEdit:source}=data;
  const target={shapeId:source.shapeId,assetSha256:source.sha256};
  const scope={workspaceId:job.workspaceId,projectId:job.projectId,userId:job.userId};
  if(source.versionId!==origin.versionId)throw new ApiException(409,"改图底稿已变化。");
  await requireIteration(db,scope,data.solPilotBindingId,origin,origin.reviewBriefId,source.assetId,target,job.id);
  const review=await db.asyncTask.findFirst({where:{id:origin.reviewBriefId,kind:SOL_TASK_KIND,status:"SUCCEEDED",workspaceId:job.workspaceId,
    refId:job.projectId,inputJson:{path:["userId"],equals:job.userId}}});
  const saved=owner.safeParse(review?.inputJson);
  const doc=await db.editorDocument.findFirst({where:{workspaceId:job.workspaceId,projectId:job.projectId},select:{canvas:true}});
  if(!saved.success || saved.data.sessionStopped || saved.data.withdrawnAt || saved.data.pilotBindingId!==data.solPilotBindingId || !doc ||
    (await resolveStudioSelectedMaterial(db,job.workspaceId,job.projectId,target,doc.canvas)).assetId!==source.assetId)
    throw new ApiException(409,"这份改稿的授权或画布作品已变化。");
}

export async function readDelivery(db:Prisma.TransactionClient,scope:WorkScope,ids:string[]) {
  const jobs=await db.studioGenerationRequest.findMany({where:{...scope,id:{in:ids}},
    select:{id:true,status:true,expiresAt:true,outputs:{select:{expiresAt:true}},
      artifacts:{where:scope,select:{status:true,assetId:true,versionId:true,sha256:true}}}});
  if(!ids.length || jobs.length!==ids.length)return {state:"attention" as const,note:"未找到当时确认的交付任务，请查看原订单。"};
  const now=Date.now();
  if(jobs.some(job=>job.status==="SUCCEEDED" && ((!job.outputs.length && job.expiresAt.getTime()<now) ||
    (job.artifacts.length<job.outputs.length && job.outputs.every(output=>output.expiresAt.getTime()<now)))))
    return {state:"attention" as const,note:"原任务的结果保存期限已到，未找到完整的归档回执，请核对原任务。"};
  if(jobs.some(job=>job.status==="RUNNING" || job.status==="PENDING" || (job.status==="SUCCEEDED" &&
    (!job.outputs.length || job.artifacts.length<job.outputs.length || job.artifacts.some(a=>a.status==="RUNNING" || a.status==="PENDING")))))
    return {state:"waiting" as const};
  // Preserve the approved order. A failed sibling cannot become a substitute for an explicitly selected request.
  const chosen=ids.map(id=>jobs.find(job=>job.id===id)!).find(job=>job.status==="SUCCEEDED" && job.artifacts.some(a=>a.status==="SUCCEEDED"));
  const artifacts=chosen?.artifacts.filter(a=>a.status==="SUCCEEDED");
  const file=artifacts?.[0];
  if(!chosen || artifacts?.length!==1 || !file?.assetId || !file.sha256 || !file.versionId)
    return {state:"attention" as const,note:"任务没有可唯一核对的归档成品，请查看原任务回执。"};
  return {state:"ready" as const,requestId:chosen.id,versionId:file.versionId,assetId:file.assetId,sha256:file.sha256};
}

export async function locateDelivery(
  db: Prisma.TransactionClient,
  scope: WorkScope,
  file: { assetId: string; sha256: string },
  reviewSource?: { assetId: string; target: Target },
) {
  const doc=await db.editorDocument.findFirst({where:{workspaceId:scope.workspaceId,projectId:scope.projectId},select:{canvas:true,revision:true}});
  if(!doc)return;
  const materials=await listStudioProjectMaterials(db,scope.workspaceId,scope.projectId,undefined,file.sha256);
  const shapes=workflowAssets(scope.projectId,doc.canvas,materials.filter(m=>m.assetId===file.assetId)).assets
    .filter(shape=>shape.valid && shape.assetSha256===file.sha256);
  if (shapes.length === 1 && shapes[0]?.shapeId) {
    const target = { shapeId: shapes[0].shapeId, assetSha256: file.sha256 };
    const selected = await resolveStudioSelectedMaterial(db,scope.workspaceId,scope.projectId,target,doc.canvas);
    if (selected.assetId === file.assetId) return { target, documentRevision: doc.revision };
  }

  // A read-only continuation can discuss archived work before the browser projects
  // it into the canvas. Keep it on the exact source of the parent session.
  if (!reviewSource) return;
  const { assetId, target } = reviewSource;
  const sourceMaterials = await listStudioProjectMaterials(db,scope.workspaceId,scope.projectId,undefined,target.assetSha256);
  const sourceShapes = workflowAssets(scope.projectId,doc.canvas,sourceMaterials.filter(material => material.assetId === assetId)).assets;
  if (sourceShapes.some(shape => shape.valid && shape.shapeId === target.shapeId && shape.assetSha256 === target.assetSha256))
    return { target, documentRevision: doc.revision };
}

export function iterationInstruction(grant:IterationGrant) {
  return "仅修改：" + grant.change + "\n必须保留：" + grant.preserve + "\n其余内容保持原样。";
}
