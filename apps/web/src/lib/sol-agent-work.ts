import { prisma, type Prisma } from "@brandai/db";
import { ComplianceCheckRequest,ComplianceCheckResponse,SolImageSet, SolSkillVersion,SolReview } from "@brandai/contracts";
import { z } from "zod";
import { ApiException } from "./api";
import { loadStudioComplianceSource, studioComplianceReport, studioComplianceTaskId, studioFidelityReport } from "./studio-generation-compliance";
import { pilotModel, type PilotScope } from "./sol-pilot-binding";
import { requireTrustedStudioBrandProjectMaterial } from "./studio-brand-materials";
import { getConfirmedRules } from "./rules";
import { loadTermLib } from "./compliance";
import { inspectArtifactImage,readArtifactImageBytes } from "./studio-generation-artifacts-image";
import { ai } from "./ai";
import type { SolObservation } from "./sol-brief-session";

export const SOL_TASK_KIND="SOL_POSTER_BRIEF_V1";
export const SOL_IMAGE_LIMIT=4;
const requestId=z.string().regex(/^sgr_[a-f0-9]{32}$/);
const outputs=z.object({deliveries:z.array(requestId).max(3).optional(),imageRequestId:requestId.optional(), imageSet:SolImageSet.optional(),editRequestId:requestId.optional()});
export const ReviewResult=z.object({review:SolReview,model:z.string(),audit:z.object({skill:SolSkillVersion}).passthrough(),
  editRequestId:requestId.optional()});
export function resultIds(value:unknown) {
  const r=outputs.parse(value??{});
  return [...new Set([...(r.deliveries??[]),...(r.imageSet ? Object.values(r.imageSet):[]),r.imageRequestId,r.editRequestId].filter((id):id is string=>!!id))];
}
export async function sessionWork(db:Prisma.TransactionClient,workspaceId:string,projectId:string,userId:string,id:string){
  const rows=await db.asyncTask.findMany({where:{kind:SOL_TASK_KIND,workspaceId,refId:projectId,AND:[
    {inputJson:{path:["userId"],equals:userId}},{inputJson:{path:["session","id"],equals:id}}]},select:{id:true,resultJson:true,inputJson:true}});
  const ids=[...new Set(rows.flatMap(row=>resultIds(row.resultJson)))];
  const stopped=rows.some(row=>z.object({sessionStopped:z.literal(true)}).safeParse(row.inputJson).success);
  return {rows,ids,stopped};
}
export async function observeSolWork(workspaceId:string,projectId:string,userId:string,sessionId:string,assetId:string,
  canvas:SolObservation["canvas"],returnedRequests?:string[]):Promise<SolObservation>{
  return prisma.$transaction(async tx=>{
    const {ids,stopped}=await sessionWork(tx,workspaceId,projectId,userId,sessionId);
    if(stopped)throw new ApiException(409,"这项设计任务已经终止。");
    const where={workspaceId,projectId,userId};
    const workIds=returnedRequests ? ids.filter(id=>returnedRequests.includes(id)) : ids;
    const jobs=await tx.studioGenerationRequest.findMany({where:{...where,id:{in:workIds}},orderBy:{createdAt:"asc"},
      select:{id:true,status:true,artifacts:{where,select:{versionId:true,status:true,sha256:true}}}});
    const selected=await tx.studioGeneratedMaterial.findFirst({where:{...where,assetId,sha256:canvas.assetSha256,status:"SUCCEEDED"},select:{versionId:true}});
    async function checked(versionId:string|null,sha:string|null):Promise<SolObservation["vision"]>{
      const vision:SolObservation["vision"]={versionId,checkedHash:null,evidence:[]};
      if(!versionId || !sha)return vision;
      const task=await tx.asyncTask.findUnique({where:{id:studioComplianceTaskId(versionId)}});
      if(task?.status!=="SUCCEEDED")return vision;
      const source=await loadStudioComplianceSource(tx,workspaceId,versionId,projectId,userId);
      const report=studioComplianceReport(source,task);
      if(report && source.row.sha256===sha){
        vision.checkedHash=sha;
        vision.evidence=report.visualResults.slice(0,7).map(item=>(item.level+" · "+item.reason).slice(0,320));
        const fidelity=studioFidelityReport(source,task);
        if(fidelity?.checkPerformed)vision.evidence.push("主体保真检查 · "+fidelity.overall);
      }
      return vision;
    }
    const work=jobs.map(job=>({requestId:job.id,status:job.status,archive:job.artifacts.map(a=>a.status),
      versions:job.artifacts.flatMap(a=>a.status==="SUCCEEDED" && a.versionId?[a.versionId]:[])}));
    if(!returnedRequests)return {canvas,work,vision:await checked(selected?.versionId??null,canvas.assetSha256)};
    const reports=await Promise.all(jobs.flatMap(job=>job.artifacts.filter(a=>a.status==="SUCCEEDED").map(a=>checked(a.versionId,a.sha256))));
    const vision=reports.length===1 ? reports[0]! : {versionId:null,checkedHash:null,evidence:reports.flatMap(report=>
      report.evidence.slice(0,2).map(line=>(report.versionId+" · "+line).slice(0,320))).slice(0,8)};
    return {canvas,work,vision};
  },{isolationLevel:"RepeatableRead"});
}

/** Invoked once by the claimed turn, after the user authorized image inspection. */
export async function inspectSelectedImage(workspaceId:string,projectId:string,assetId:string,sha:string,signal:AbortSignal,beforeSend:(()=>Promise<void>)|undefined, solPilot:PilotScope){
  pilotModel(solPilot,"vision");
  const material=await requireTrustedStudioBrandProjectMaterial(prisma,workspaceId,projectId,assetId,sha);
  const bytes=await readArtifactImageBytes({imageUrl:material.imageUrl,objectKey:material.storageKey},signal);
  const meta=await inspectArtifactImage(bytes,signal);
  if(meta.sha256!==sha)throw new ApiException(409,"作品内容已变化，无法核验。");
  const [brandRules,termLib]=await Promise.all([getConfirmedRules(workspaceId,{respectKitAvailability:true}),loadTermLib(workspaceId)]);
  const request=ComplianceCheckRequest.parse({imageUrl:"data:"+meta.mimeType+";base64,"+bytes.toString("base64"),brandRules,termLib,referenceImages:[],providerRetryPolicy:"never"});
  signal.throwIfAborted();
  await beforeSend?.();
  signal.throwIfAborted();
  const raw=await ai.complianceCheck(request,{signal,maxResponseBytes:4*1024*1024,requireRealVlmProvider:true,solPilot});
  const report=ComplianceCheckResponse.parse(raw);
  if(!report.visualCheckPerformed)throw new ApiException(502,"未收到有效的视觉模型检查回执。");
  return {versionId:material.generationVersionId??null,checkedHash:sha,evidence:report.report.visualResults.slice(0,8).map(item=>(item.level+" · "+item.reason).slice(0,320))};
}
