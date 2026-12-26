import { isDeepStrictEqual } from "node:util";
import { SOL_CANVAS_OUTPUT_ERRORS } from "./sol-canvas-output-errors";
import { createHash, randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { solWorkActivity } from "./sol-work-activity";
import { resolveCanvasEdit, SolCanvasQueueCancel, SolCanvasBriefId, SolCanvasReadback, SolCanvasPreview, SolCanvasTaskApproval, SolCanvasTaskRecovery, SolCanvasTaskId, SolCanvasTaskRequest, SolStoredCanvasTaskRequest, SolCanvasTaskView, SolPosterModelInput } from "@brandai/contracts";
import { ApiException } from "./api-exception";
import { inspectSavedCanvas } from "./sol-canvas-vision";
import { guardCanvasRecommendation } from "./sol-canvas-fidelity";
import { newSolVisualExecution, visualReceiptUpdate } from "./sol-visual-receipt";
import { posterPlanner } from "./deepflare-v2/feature";
import { saveEditorDocumentTransaction } from "./editor-documents";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "./owned-canvas-codec";
import { selectOwnedExportScene } from "./owned-canvas-export";
import { getConfirmedRules } from "./rules";
import { planSessionBrief, SolSessionReplyError } from "./sol-brief-session";
import { taskExecutionJournal } from "./sol-execution-journal";
import { compileDelivery, deliverySource } from "./sol-delivery";
import { applyDeliveryRequest, deliveryRequest } from "./sol-delivery-request";
import { previewSolObjects, querySolObjects, solObjectCandidates, solObjectReadback } from "./sol-object-harness";
import { needsTextChoice, pendingTextChoice, requestedTextCopy } from "./sol-object-choice";
import { pilotAccount, pilotModel, pilotVisionModel, pilotScope, PilotBindingUnavailable } from "./sol-pilot-binding";
import { SOL_FRESH_TURN_MINIMUM } from "./sol-pilot-budget";
import { reserveSolText, settleSolText } from "./sol-text-reservation";
import { requireSessionKnowledge, sessionKnowledge, sessionKnowledgeTools } from "./sol-session-knowledge";
import { enqueueStudioCopywriting } from "./studio-copywriting-queue";
import { matchesSolObjectImpact, requireSolObjectProduct, resolveSolObjectProduct } from "./sol-object-product";
import { posterCopyPolicy } from "./sol-poster-copy";
import { requireArtifactWrite } from "./studio-generation-artifacts";
import { requireStudioMaterialProject } from "./studio-materials";
import { freezeStudioProjectContext, readStudioProjectContext } from "./studio-project-context";

const kind="SOL_CANVAS_OBJECTS_V1";
const active=["PENDING","RUNNING"] as const;
const expired="画布设计任务等待超时。视觉回执可能待核对，请查看原任务。";
const resultSchema=SolCanvasTaskView.pick({delivery:true,recommendation:true,question:true,candidates:true,preview:true,execution:true,visual:true,trace:true,recoveredFrom:true});
const critiqueSchema=resultSchema.pick({recommendation:true,visual:true,trace:true});
const hash=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");

function permit(workspaceId:string,userId:string){
  if(!pilotAccount(workspaceId,userId) || posterPlanner(workspaceId)!=="dsh")
    throw new ApiException(403,"当前账号尚未开放 Sol 画布设计。");
  if(process.env.DEEPFLARE_V2_NATIVE_DISPATCH==="paused")
    throw new PilotBindingUnavailable("Sol 已暂停，可查看已有计划和执行结果。");
}
function owner(workspaceId:string,projectId:string,userId:string):Prisma.AsyncTaskWhereInput{
  return {workspaceId,kind,refId:projectId,inputJson:{path:["userId"],equals:userId}};
}
function taskView(row:{id:string;status:string;error:string|null;inputJson:unknown;resultJson:unknown}){
  const stored=row.inputJson as {request:unknown;editIntent?:unknown;canvasCheckpoint?:unknown;visualReceipt?:unknown;goal?:string;sourceBriefId?:string};
  const request=SolStoredCanvasTaskRequest.parse(stored.request);
  const reviewOnly="reviewOnly" in request && request.reviewOnly;
  const saved=reviewOnly ? {...critiqueSchema.parse(row.resultJson??{}),preview:undefined,execution:undefined} : resultSchema.parse(row.resultJson??{});
  const checkpoint=!reviewOnly && row.status==="FAILED" && !saved.preview && SolCanvasPreview.safeParse(stored.canvasCheckpoint);
  return SolCanvasTaskView.parse({...(checkpoint && checkpoint.success && {recoverablePreviewId:checkpoint.data.previewId}),id:row.id,mutationId:request.mutationId,status:row.status,error:row.error,revision:request.revision,
    activity:solWorkActivity(stored,row.status),selectedIds:request.selectedIds,
    ...(row.status==="FAILED" && (row.resultJson as {cancelledBeforeStart?:unknown}|null)?.cancelledBeforeStart===true && {cancelledBeforeStart:true}),
    message:request.message,editIntent:reviewOnly ? undefined : stored.editIntent??resolveCanvasEdit(request)?.intent,
    parentTaskId:request.parentTaskId,candidateId:request.candidateId,
    goal:stored.goal,sourceBriefId:stored.sourceBriefId,requery:request.requery,memoryCount:sessionKnowledge.parse(stored).memoryEvidence?.length,
    ...saved,...(saved.preview && {recommendation:solChangeSummary(saved.preview,saved.execution)}),visualReceipt:stored.visualReceipt});
}
async function scopeLock(tx:Prisma.TransactionClient,workspaceId:string){
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
}
type Db=Prisma.TransactionClient;
async function savedCanvas(db:Db,workspaceId:string,projectId:string,revision:number){
  const row=await db.editorDocument.findUnique({where:{projectId}});
  if((!row && revision!==0) || (row && (row.workspaceId!==workspaceId || row.revision!==revision || row.format!=="novart-native-v1")))
    throw new ApiException(409,"画布版本已变化，请刷新后重新预演。");
  return decodeOwnedCanvas(row?.canvas??"");
}

type CanvasRequest=ReturnType<typeof SolCanvasTaskRequest.parse>;
type CanvasScope={workspaceId:string;projectId:string;userId:string;bindingId:string};
const sourceChanged=()=>new ApiException(409,"原任务的版本、商品或授权已变化，请核对选区后重新发起。");

// Only the named task supplies context. No other submission, model checkpoint or approval is inherited.
async function resolveParent(db:Db,scope:CanvasScope,request:CanvasRequest,doc:Awaited<ReturnType<typeof savedCanvas>>){
  const {workspaceId,projectId,userId,bindingId}=scope;
  const {parentTaskId,candidateId,revision}=request;
  if(!parentTaskId)return;
  const fromCanvas=SolCanvasTaskId.safeParse(parentTaskId).success;
  const previous=fromCanvas ? await db.asyncTask.findFirst({where:{...owner(workspaceId,projectId,userId),
    id:parentTaskId,status:{in:["SUCCEEDED","FAILED"]}}}) : null;
  if(fromCanvas && !previous)throw sourceChanged();
  const parent=previous && taskView(previous);
  if(parent?.status==="FAILED" && !(parent.recoveredFrom && parent.execution))throw sourceChanged();
  const stored=previous?.inputJson as {bindingId:string;contextRevision:number;rulesHash:string;excludedCopy?:string[]}|undefined;
  if(parent){
    const priorRevision=parent.execution?.revision??parent.revision;
    if(stored?.bindingId!==bindingId || (request.requery ? priorRevision>=revision : priorRevision!==revision))throw sourceChanged();
  }
  if(candidateId && (!parent?.question || !parent.candidates?.some(item=>item.id===candidateId) ||
    !solObjectCandidates(doc,[candidateId]).length))throw sourceChanged();
  const chooseText=!request.requery && parent && needsTextChoice(doc,parent);
  if(chooseText && !candidateId)throw new ApiException(409,"请先点选要修改的同名文字，再继续预演。");
  const sourceBriefId=fromCanvas ? parent?.sourceBriefId : parentTaskId;
  const brief=sourceBriefId ? await (await import("./sol-poster-brief")).requireCanvasBrief(
    db,workspaceId,projectId,userId,sourceBriefId,bindingId,revision,fromCanvas,request.requery,doc) : undefined;
  const contextRevision=stored?.contextRevision??brief?.contextRevision;
  if(contextRevision===undefined || (brief && contextRevision!==brief.contextRevision))throw sourceChanged();
  const context=await freezeStudioProjectContext(db,workspaceId,projectId,contextRevision);
  const {memoryProduct}=await resolveSolObjectProduct(db,workspaceId,projectId,doc,request.selectedIds,context);
  if(stored){
    if(ruleFingerprint(await getConfirmedRules(workspaceId,{respectKitAvailability:true,client:db}))!==stored.rulesHash)throw sourceChanged();
    await requireSessionKnowledge(db,workspaceId,projectId,userId,stored);
    const earlier=sessionKnowledge.parse(stored).memoryProduct;
    if(earlier?.assetId!==memoryProduct?.assetId || earlier?.assetSha256!==memoryProduct?.assetSha256)throw sourceChanged();
  }
  if(brief && (brief.product.assetId!==memoryProduct?.assetId || brief.product.assetSha256!==memoryProduct?.assetSha256))
    throw new ApiException(409,"请同时选中原对话的商品图片，可搭配文字和形状一起修改。");
  const goal=brief?.goal??parent?.goal??parent?.message;
  if(!goal)throw sourceChanged();
  const prior=parent && !parent.execution && (parent.question || request.requery) ? parent.editIntent : undefined;
  const edit=resolveCanvasEdit(request,prior);
  if(!edit)throw new ApiException(409,"与原任务的目标或限制冲突，请核对选区和角度，或解除关联后重新提交。");
  return {sourceBriefId,goal,edit,requiredText:chooseText ? requestedTextCopy(edit.intent.message) : undefined,
    work:brief?.work,excludedCopy:stored?.excludedCopy??brief?.excludedCopy??[],lastExecution:request.requery?undefined:parent?.execution,
    continuation:{parentTaskId,revision,goal,...(prior && {editRequest:prior.message}),...(request.requery ? {requery:true} : {
      previousMessage:parent?.message??goal,question:parent ? parent.question : brief?.question,
      candidates:parent?.candidates,candidateId})}};
}

// A clarification grants a single target. Mentioning that target in a no-op must
// not authorize another object or an implicit group move.
function matchesChoice(request:CanvasRequest,plan:Extract<ReturnType<typeof previewSolObjects>,{ok:true}>,requiredText?:string) {
  const id=request.candidateId;
  if(!id)return true;
  return plan.operations.every(op=>op.id===id && (requiredText===undefined || (op.action==="text" && op.value===requiredText))) &&
    plan.affected.length===1 && plan.affected[0]===id;
}

function allowedText(operations:NonNullable<SolCanvasTaskView["preview"]>["operations"],excluded:string[]){
  return !operations.some(op=>op.action==="text" && excluded.some(term=>term && op.value.includes(term)));
}

// Issued only before the transaction starts. An I/O error during creation or
// readback must never certify that the mutation was not submitted.
export class CanvasSubmissionClosed extends ApiException {
  constructor(readonly mutationId:string, reason:string){super(503,reason);}
}
function objectPilot(workspaceId:string,userId:string){
  const pilot=pilotScope(workspaceId,userId);
  pilotModel(pilot,"text");
  return pilot;
}
export function canvasSubmissionReady(workspaceId:string,userId:string){
  try { permit(workspaceId,userId); objectPilot(workspaceId,userId); return true; }
  catch(error){
    if(error instanceof ApiException && (error.status===403 || error.status===503))return false;
    throw error;
  }
}

export async function submitSolObjects(workspaceId:string,projectId:string,userId:string,raw:unknown){
  const parsed=SolCanvasTaskRequest.safeParse(raw);
  if(!parsed.success)throw new ApiException(422,"请核对已选对象与画布需求，重新确认审稿范围。");
  const request=parsed.data;
  let pilot;
  try {
    permit(workspaceId,userId);
    await requireStudioMaterialProject(workspaceId,userId,projectId,true);
    pilot=objectPilot(workspaceId,userId);
    if(request.inspect)await pilotVisionModel(pilot);
  } catch(error){
    if(error instanceof PilotBindingUnavailable)
      throw new CanvasSubmissionClosed(request.mutationId,error.message);
    throw error;
  }
  const scope=owner(workspaceId,projectId,userId), id="sco_"+hash([workspaceId,projectId,userId,request.mutationId]);
  const row=await prisma.$transaction(async tx=>{
    await scopeLock(tx,workspaceId);
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    const previous=await tx.asyncTask.findFirst({where:{id,...scope}});
    if(previous){
      if(hash(SolStoredCanvasTaskRequest.parse((previous.inputJson as {request:unknown}).request))!==hash(request))
        throw new ApiException(409,"这次提交已用于另一份需求。");
      return previous;
    }
    if(await tx.asyncTask.count({where:{...scope,status:{in:[...active]},expiresAt:{gt:new Date()}}}))
      throw new ApiException(409,"上一项画布任务仍在处理。");
    const doc=await tx.editorDocument.findUnique({where:{projectId},select:{workspaceId:true,revision:true}});
    if((!doc && request.revision!==0) || (doc && (doc.workspaceId!==workspaceId || doc.revision!==request.revision)))
      throw new ApiException(409,"画布版本已变化，请刷新再提交。");
    const parent=request.parentTaskId ? await resolveParent(tx,{workspaceId,projectId,userId,bindingId:pilot.bindingId},
      request,await savedCanvas(tx,workspaceId,projectId,request.revision)) : undefined;
    return tx.asyncTask.create({data:{id,workspaceId,kind,refId:projectId,status:"PENDING",expiresAt:new Date(Date.now()+360_000),
      inputJson:{userId,request,bindingId:pilot.bindingId,...(parent && {goal:parent.goal,sourceBriefId:parent.sourceBriefId,editIntent:parent.edit.intent})}}});
  });
  return taskView(row);
}

// A user can withdraw an unclaimed queue entry. The worker and this action
// compete for the same PENDING row. A lost race must never be reported as a stop.
export async function cancelQueuedSolObjects(workspaceId:string,projectId:string,userId:string,raw:unknown){
  const {id,mutationId}=SolCanvasQueueCancel.parse(raw);
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  if(!pilotAccount(workspaceId,userId))throw new ApiException(403,"当前账号尚未开放 Sol 画布设计。");
  const missing=()=>new ApiException(404,"找不到这项排队任务。");
  if(id!=="sco_"+hash([workspaceId,projectId,userId,mutationId]))throw missing();
  return prisma.$transaction(async tx=>{
    await scopeLock(tx,workspaceId);
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    const scope={...owner(workspaceId,projectId,userId),id,
      AND:[{inputJson:{path:["request","mutationId"],equals:mutationId}}]};
    const changed=await tx.asyncTask.updateMany({where:{...scope,status:"PENDING",expiresAt:{gt:new Date()}},
      data:{status:"FAILED",error:"已撤回排队任务，尚未开始执行。",resultJson:{cancelledBeforeStart:true}}});
    const row=await tx.asyncTask.findFirst({where:scope});
    if(!row)throw missing();
    const result=taskView(row);
    if(!changed.count && !result.cancelledBeforeStart)
      throw new ApiException(409,"任务已离开队列，未撤回。请查看最新进度。");
    return result;
  });
}

export async function readSolObjects(workspaceId:string,projectId:string,userId:string,rawId?:string,rawBrief?:string,mutationId?:string){
  await requireStudioMaterialProject(workspaceId,userId,projectId);
  if(!pilotAccount(workspaceId,userId))throw new ApiException(403,"当前账号尚未开放 Sol 画布设计。");
  const taskId=mutationId ? "sco_"+hash([workspaceId,projectId,userId,mutationId]) : rawId;
  const row=await prisma.asyncTask.findFirst({where:{...owner(workspaceId,projectId,userId),...(taskId && {id:SolCanvasTaskId.parse(taskId)}),
    ...(rawBrief && {AND:[{inputJson:{path:["sourceBriefId"],equals:SolCanvasBriefId.parse(rawBrief)}}]})},
    orderBy:[{createdAt:"desc"},{id:"desc"}]});
  if (!row) return null;
  const view = taskView(row);
  if (view.delivery) {
    // A planning result is a draft, never an authorization. Revalidate on reopen and
    // on the final GET before handing its editable copy to the ordinary editor.
    const stored = row.inputJson as {request:unknown;contextRevision:number;rulesHash:string;bindingId:string};
    try {
      permit(workspaceId,userId);
      const request=SolCanvasTaskRequest.parse(stored.request);
      if(view.status!=="SUCCEEDED" || request.parentTaskId || request.inspect ||
        pilotScope(workspaceId,userId).bindingId!==stored.bindingId) throw sourceChanged();
      const goal=deliveryRequest(request.message);
      if(!goal.requested || hash(applyDeliveryRequest(view.delivery,goal) ?? null)!==hash(view.delivery))throw sourceChanged();
      const doc=await savedCanvas(prisma,workspaceId,projectId,request.revision);
      const product=sessionKnowledge.parse(stored).memoryProduct;
      if(deliverySource(doc,workspaceId,request.selectedIds,product)!==view.delivery.sourceId)throw sourceChanged();
      await requireSolObjectProduct(prisma,workspaceId,projectId,doc,request.selectedIds,product);
      await requireSessionKnowledge(prisma,workspaceId,projectId,userId,stored);
      await freezeStudioProjectContext(prisma,workspaceId,projectId,stored.contextRevision);
      if(ruleFingerprint(await getConfirmedRules(workspaceId,{respectKitAvailability:true}))!==stored.rulesHash)throw sourceChanged();
    } catch (error) {
      if(!(error instanceof ApiException) && !(error instanceof PilotBindingUnavailable))throw error;
      delete view.delivery;
      view.recommendation="画布、资料或授权已变化，旧建议不能再创建。已有画框可在「导出 → 多尺寸」中查看。";
    }
  }
  return view;
}

function ruleFingerprint(rules:Awaited<ReturnType<typeof getConfirmedRules>>){
  return hash([...rules].sort((a,b)=>a.id.localeCompare(b.id)));
}

type Preview=NonNullable<SolCanvasTaskView["preview"]>;
type Readback=Preview["changes"][number]["after"];

function solChangeSummary(preview:Preview,execution?:SolCanvasTaskView["execution"]){
  const changed=preview.changes;
  const angles=changed.filter(({before,after})=>before.degrees!==after.degrees);
  const first=angles[0];
  const angle=first ? "，"+(angles.length>1?"首个旋转对象":"角度")+" "+first.before.degrees+"° → "+first.after.degrees+"°" : "";
  return (execution?"已保存到版本 "+execution.revision+" · ":"待确认 · ")+changed.length+" 个对象"+angle+"。";
}

function sameObjects(actual:Readback[],expected:Readback[]){
  return actual.length===expected.length && actual.every((raw,index)=>{
    const item=SolCanvasReadback.parse(raw);
    const prior=expected[index]!;
    return [...new Set([...Object.keys(item),...Object.keys(prior)])].every(field=>{
      const a=item[field as keyof Readback],b=prior[field as keyof Readback];
      return a===b || (typeof a==="number" && typeof b==="number" && Math.abs(a-b)<=1e-8);
    });
  });
}

export async function approveSolObjects(workspaceId:string,projectId:string,userId:string,raw:unknown){
  return reviewPreview(workspaceId,projectId,userId,SolCanvasTaskApproval.parse(raw));
}
export async function recoverSolObjects(workspaceId:string,projectId:string,userId:string,raw:unknown){
  return reviewPreview(workspaceId,projectId,userId,SolCanvasTaskRecovery.parse(raw));
}

// Both paths re-run the exact operation batch from server storage. A failure stays
// visible even if the user later recovers and approves its last valid tool result.
async function reviewPreview(workspaceId:string,projectId:string,userId:string,
  approval:ReturnType<typeof SolCanvasTaskApproval.parse>|ReturnType<typeof SolCanvasTaskRecovery.parse>){
  permit(workspaceId,userId);
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  return prisma.$transaction(async tx=>{
    await scopeLock(tx,workspaceId);
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    if(!await tx.user.count({where:{id:userId,isActive:true}}))throw new ApiException(403,"编辑账号已停用。");
    const scope=owner(workspaceId,projectId,userId);
    const row=await tx.asyncTask.findFirst({where:{id:approval.id,...scope,status:{in:["SUCCEEDED","FAILED"]}}});
    if(!row)throw new ApiException(409,"请读取已完成的画布预演。");
    const originalRequest=SolStoredCanvasTaskRequest.parse((row.inputJson as {request:unknown}).request);
    if("reviewOnly" in originalRequest && originalRequest.reviewOnly)
      throw new ApiException(409,"只读审稿不能恢复或批准画布修改。");
    const saved=resultSchema.parse(row.resultJson??{});
    const recover=approval.action==="recover-objects";
    const original=(row.inputJson as {canvasCheckpoint?:unknown}).canvasCheckpoint;
    const checkpoint=SolCanvasPreview.safeParse(original);
    const preview=recover ? checkpoint.success && checkpoint.data : saved.preview;
    if(!preview || preview.previewId!==approval.previewId)throw new ApiException(409,"预演回执已变化。");
    if(recover){
      if(row.status!=="FAILED")throw new ApiException(409,"只有中断的会话可重新核对预演。");
    }else if(row.status==="FAILED"){
      if(!checkpoint.success || saved.recoveredFrom!==checkpoint.data.previewId || saved.recoveredFrom===preview.previewId ||
        !isDeepStrictEqual(preview,{...checkpoint.data,previewId:preview.previewId}))throw sourceChanged();
    }else if(original!==undefined && (!checkpoint.success || !isDeepStrictEqual(preview,checkpoint.data))){
      // Legacy successful rows predate checkpoints. New rows must match the exact
      // acknowledged batch, including the full text beyond the compact readback.
      throw sourceChanged();
    }
    if(saved.execution)return taskView(row);
    const latest=await tx.asyncTask.findFirst({where:scope,orderBy:[{createdAt:"desc"},{id:"desc"}],select:{id:true}});
    if(latest?.id!==row.id)throw new ApiException(409,"请从最新任务审批画布操作。");
    const stored=row.inputJson as {request:unknown;contextRevision:number;rulesHash:string;bindingId:string;excludedCopy?:string[];workHash?:string};
    if(pilotScope(workspaceId,userId).bindingId!==stored.bindingId)throw sourceChanged();
    const request=SolCanvasTaskRequest.parse(stored.request);
    await requireSessionKnowledge(tx,workspaceId,projectId,userId,stored);
    await freezeStudioProjectContext(tx,workspaceId,projectId,stored.contextRevision);
    if(ruleFingerprint(await getConfirmedRules(workspaceId,{respectKitAvailability:true,client:tx}))!==stored.rulesHash)
      throw new ApiException(409,"品牌规范已更新，请重新预演。");
    const doc=await savedCanvas(tx,workspaceId,projectId,request.revision);
    await requireSolObjectProduct(tx,workspaceId,projectId,doc,request.selectedIds,sessionKnowledge.parse(stored).memoryProduct,true);
    const source=await resolveParent(tx,{workspaceId,projectId,userId,bindingId:stored.bindingId},request,doc);
    if(stored.workHash && hash(source?.work??[])!==stored.workHash)throw sourceChanged();
    if(!allowedText(preview.operations,stored.excludedCopy??[]))throw sourceChanged();
    const edit=source?.edit??resolveCanvasEdit(request);
    if(!request.candidateId && !request.inspect && edit && pendingTextChoice(doc,edit.intent))throw sourceChanged();
    const plan=previewSolObjects(doc,preview.operations,edit?.goals);
    if(!plan.ok || !matchesChoice(request,plan,source?.requiredText) || !matchesSolObjectImpact(doc,plan.affected,sessionKnowledge.parse(stored).memoryProduct,request.selectedIds) ||
      !sameObjects(solObjectReadback(doc,plan.affected),preview.changes.map(x=>x.before)) ||
      !sameObjects(solObjectReadback(plan.document,plan.affected),preview.changes.map(x=>x.after)))
      throw new ApiException(409,"画布影响范围或预演结果已变化，请重新预演。");
    if(recover){
      if(saved.recoveredFrom===preview.previewId && saved.preview)return taskView(row);
      const result={...saved,recoveredFrom:preview.previewId,preview:{...preview,previewId:randomUUID()}};
      return taskView(await tx.asyncTask.update({where:{id:row.id},data:{resultJson:JSON.parse(JSON.stringify(result))}}));
    }
    const document=plan.affected.length ? await saveEditorDocumentTransaction(tx,workspaceId,projectId,userId,{
      revision:request.revision,format:"novart-native-v1",mutationId:approval.previewId,canvas:await encodeOwnedCanvas(plan.document),
    }) : null;
    const reread=document ? await decodeOwnedCanvas(document.canvas) : doc;
    const execution={revision:document?.revision??request.revision,objects:solObjectReadback(reread,plan.affected)};
    // Check the untouched objects (including order and manually moved images)
    // against the original, not the preview's compact list of changed fields.
    const choiceIntact=!request.candidateId || (reread.items.length===doc.items.length &&
      doc.items.every((item,index)=>isDeepStrictEqual(reread.items[index],
        item.id===request.candidateId ? plan.document.items[index] : item)));
    if(!choiceIntact || !sameObjects(execution.objects,preview.changes.map(x=>x.after)) ||
      plan.affected.some(id=>reread.items.find(item=>item.id===id)?.text!==plan.document.items.find(item=>item.id===id)?.text))
      throw new ApiException(409,"保存回读与预演不符，已撤销本次修改。");
    const updated=await tx.asyncTask.update({where:{id:row.id},data:{resultJson:JSON.parse(JSON.stringify({...saved,execution}))}});
    return taskView(updated);
  },{timeout:10_000});
}

export async function dispatchSolObjects(){
  await prisma.asyncTask.updateMany({where:{kind,status:{in:[...active]},expiresAt:{lte:new Date()}},
    data:{status:"FAILED",error:expired}});
  const rows=await prisma.asyncTask.findMany({where:{kind,status:"PENDING",expiresAt:{gt:new Date()}},
    select:{id:true},orderBy:{createdAt:"asc"},take:30});
  await Promise.all(rows.map(row=>enqueueStudioCopywriting(row.id,"sol-canvas-objects")));
}

export async function runSolObjects(id:string){
  const row=await prisma.asyncTask.findFirst({where:{id,kind,status:"PENDING",expiresAt:{gt:new Date()}}});
  if(!row?.refId || !row.expiresAt)return;
  const {workspaceId,refId:projectId}=row;
  const stored=row.inputJson as {userId:string;request:unknown;bindingId:string};
  const {userId}=stored;
  const claim=await prisma.asyncTask.updateMany({where:{id,kind,status:"PENDING",expiresAt:{gt:new Date()}},
    data:{status:"RUNNING",progress:10}});
  if(!claim.count)return;
  const signal=AbortSignal.timeout(Math.max(1,Math.min(150_000,+row.expiresAt-Date.now())));
  let closeInvalidOutput:((message:string)=>Promise<void>)|undefined;
  try{
    const parsed=SolCanvasTaskRequest.safeParse(stored.request);
    if(!parsed.success)throw new ApiException(422,"请求范围无效。请重新确认审稿范围。");
    const request=parsed.data;
    const pilot={...pilotScope(workspaceId,userId),projectId};
    let recheck:(()=>Promise<void>)|undefined;
    async function validate(){
      signal.throwIfAborted();
      permit(workspaceId,userId);
      if(pilotScope(workspaceId,userId).bindingId!==stored.bindingId)throw new ApiException(409,"本次试点授权已变化。");
      const user=await prisma.user.findUnique({where:{id:userId},select:{isActive:true}});
      if(!user?.isActive)throw new ApiException(403,"编辑账号已停用。");
      await requireStudioMaterialProject(workspaceId,userId,projectId,true);
      const current=await prisma.editorDocument.findUnique({where:{projectId},select:{workspaceId:true,revision:true}});
      if((!current && request.revision!==0) || (current && (current.workspaceId!==workspaceId || current.revision!==request.revision)))
        throw new ApiException(409,"画布版本已变化，请刷新后继续。");
      if(!await prisma.asyncTask.count({where:{id,status:"RUNNING",expiresAt:{gt:new Date()}}}))
        throw new ApiException(409,"画布任务已结束。");
      await recheck?.();
    }
    await validate();
    const doc=await savedCanvas(prisma,workspaceId,projectId,request.revision);
    if(doc.warnings.length || request.selectedIds.some(id=>!doc.items.some(i=>i.id===id)))
      throw new ApiException(409,"部分画布对象已变化或暂时无法编辑。");
    if(request.inspect){
      const selectedFrame=request.selectedIds.length===1 &&
        doc.items.some(i=>i.id===request.selectedIds[0] && i.kind==="frame");
      if(selectedFrame!==(request.inspect.scope==="rendered_frame"))
        throw new ApiException(409,"审稿范围与画框选择不符，请重新确认。");
    }
    const [project,brand,rules]=await Promise.all([
      readStudioProjectContext(workspaceId,userId,projectId),
      prisma.brandWorkspace.findUniqueOrThrow({where:{id:workspaceId},select:{name:true}}),
      getConfirmedRules(workspaceId,{respectKitAvailability:true}),
    ]);
    const context=await freezeStudioProjectContext(prisma,workspaceId,projectId,project.revision);
    const {memoryProduct,...productFacts}=await resolveSolObjectProduct(prisma,workspaceId,projectId,doc,request.selectedIds,context);
    const scope={workspaceId,projectId,userId,bindingId:stored.bindingId};
    const parent=await resolveParent(prisma,scope,request,doc);
    const workHash=parent?.work ? hash(parent.work) : undefined;
    recheck=async()=>{
      await requireSolObjectProduct(prisma,workspaceId,projectId,doc,request.selectedIds,memoryProduct);
      if(parent){
        const current=await resolveParent(prisma,scope,request,doc);
        if(workHash && hash(current?.work??[])!==workHash)throw sourceChanged();
      }
      else {
        const current=await prisma.workbenchProjectState.findUnique({where:{projectId},select:{workspaceId:true,contextRevision:true}});
        if((current && current.workspaceId!==workspaceId) || (current?.contextRevision??0)!==context.revision)throw sourceChanged();
      }
    };
    const excludedCopy=[...new Set([...(parent?.excludedCopy??[]),...posterCopyPolicy(request.message,productFacts.approvedCopy).excluded])];
    const approvedCopy=productFacts.approvedCopy.split(/\r?\n/).filter(line=>!excludedCopy.some(term=>term && line.includes(term))).join("\n");
    const facts=SolPosterModelInput.parse({brand:brand.name,...productFacts,approvedCopy,
      rules:rules.map(rule=>rule.summary),...(rules.length && rules.every(rule=>rule.strength) && {ruleStrengths:rules.map(rule=>rule.strength)})});
    const metadata=JSON.stringify({contextRevision:context.revision,rulesHash:ruleFingerprint(rules),memoryProduct,excludedCopy,workHash});
    await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson" || ${metadata}::jsonb WHERE id=${id} AND status='RUNNING'`;
    const knowledge=sessionKnowledgeTools(id,workspaceId,projectId,userId,{memoryProduct},request.message,validate);
    let visual:NonNullable<ReturnType<typeof taskView>["visual"]>|undefined;
    let visualState:string|undefined;
    const model=pilotModel(pilot,"text");
    const edit=request.reviewOnly ? undefined : parent?.edit??resolveCanvasEdit(request);
    const goals=edit?.goals;
    const deliveryGoal=deliveryRequest(request.message);
    const sourceId=deliveryGoal.requested && !request.inspect && !request.parentTaskId && !goals
      ? deliverySource(doc,workspaceId,request.selectedIds,memoryProduct) : undefined;
    const readImages=new Set<string>();
    let previewTried=false;
    const readable=request.reviewOnly && request.inspect?.scope==="rendered_frame"
      ? selectOwnedExportScene(doc,{frameId:request.inspect.frameId}).document : doc;
    const overview={...querySolObjects(readable,{mode:"overview"},request.selectedIds),endState:goals,
      ...(request.reviewOnly && {editable:false})};
    const reservation=await prisma.$transaction(tx=>reserveSolText(tx,pilot,id,8,SOL_FRESH_TURN_MINIMUM));
    const budget=reservation.reserved;
    const journal=taskExecutionJournal(id,workspaceId,validate,reservation.pass);
    try{
      if(request.inspect){
        const visualExecution=newSolVisualExecution(id,"canvas",async receipt=>{
          const written=await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"=${visualReceiptUpdate("visualReceipt",receipt)}
            WHERE id=${id} AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP)`;
          if(written!==1)throw new ApiException(409,"视觉回执未能写入原任务。");
        });
        await validate();
        try{
          const inspected=await inspectSavedCanvas(workspaceId,projectId,userId,
            {revision:request.revision,inspect:request.inspect,question:request.message},signal,pilot,visualExecution,validate);
          visual=resultSchema.shape.visual.unwrap().parse(inspected);
          const saved=await prisma.asyncTask.updateMany({where:{id,status:"RUNNING",expiresAt:{gt:new Date()}},
            data:{resultJson:{visual:JSON.parse(JSON.stringify(visual))}}});
          if(!saved.count)throw new ApiException(409,"未能保存本轮视觉结果，请核对原任务。");
          if(inspected.issue)throw new ApiException(409,inspected.issue+SOL_CANVAS_OUTPUT_ERRORS.incompleteVisual);
        }catch(error){
          const state=visualExecution.current.state;
          if(error instanceof PilotBindingUnavailable || (error instanceof ApiException &&
              (state==="provider_rejected" || state==="valid" || state==="not_sent" || visual)))throw error;
          // An existing approved write can still be read back from its native
          // objects. Never send a new text turn to explain failed pixel checks.
          if(request.reviewOnly || !parent?.lastExecution || state!=="unknown"){
            const reason=state==="unknown" ? "投递结果待核对，请勿重复发送。" :
              state==="response_parse_failed" ? "视觉响应无法解析。" :
              state==="transport_failed" ? "视觉传输中断。" : "";
            throw new ApiException(409,reason+SOL_CANVAS_OUTPUT_ERRORS.incompleteVisual);
          }
        }
        visualState=visualExecution.current.state;
        const receipt=visualExecution.current;
        if(visual && (visualState!=="valid" || visual.scope!==request.inspect.scope || receipt.scope!==visual.scope ||
          (visual.frameId??null)!==(request.inspect.scope==="rendered_frame" ? request.inspect.frameId : null) ||
          visual.revision!==request.revision || visual.renderSha256!==receipt.inputSha256 || !visual.evidence.length ||
          receipt.provider?.dispatch!=="attempted" || receipt.provider.requestId!==receipt.requestId))
          throw new ApiException(409,SOL_CANVAS_OUTPUT_ERRORS.incompleteVisual);
      }
      await validate();
      model.dispatchWindow?.verifyBeforeDispatch();
    }catch(error){
      // DSH has not started. Only the unused text reservation can be released here.
      await prisma.$transaction(tx=>settleSolText(tx,pilot,reservation,{beforeDispatch:true}));
      throw error;
    }
    let preview:NonNullable<ReturnType<typeof taskView>["preview"]>|undefined;
    let candidateIds:string[]|undefined;
    const observedIds=new Set<string>();
    const textChoice=edit && !request.inspect && !request.candidateId && !sourceId
      ? pendingTextChoice(doc,edit.intent)
      : undefined;
    const objectQuestion=()=>textChoice && textChoice.length<=16 && textChoice.every(id=>observedIds.has(id))
      ? "当前画布有 "+textChoice.length+" 处同名文字。请选择要修改的一处，预演确认后再保存。"
      : undefined;
    closeInvalidOutput=message=>prisma.$transaction(tx=>settleSolText(tx,pilot,reservation,{
      invalidOutput:message,signal,checkSource:async db=>{
        if(parent)await resolveParent(db,scope,request,doc);
      },
    }));
    const result=await planSessionBrief(facts,{message:request.message,access:request.reviewOnly?"review":"prepare-edit",nativeCanvasOnly:true},
      {id:hash([workspaceId,projectId,userId,id]),affinity:id,resume:false,audience:facts.audience},
      85_000,{canvas:{name:"当前画布",revision:request.revision,overview,lastExecution:parent?.lastExecution,continuation:parent?.continuation},
        work:parent?.work??[],vision:{versionId:null,checkedHash:visual?.renderSha256??null,evidence:visual?.evidence??[],
          ...(request.inspect && {rendered:{...request.inspect,revision:request.revision,
            width:visual?.width??0,height:visual?.height??0,receiptState:visualState}})}},budget,signal,model,undefined,journal,false,{
        reviewOnly:request.reviewOnly,deliverySource:sourceId,acceptDelivery:plan=>!!compileDelivery(plan,deliveryGoal,sourceId,readImages,excludedCopy),
        objectQuestion,queryObjects:async args=>{
          await validate();
          const found=querySolObjects(readable,args,request.selectedIds);
          if(request.reviewOnly)return {revision:request.revision,...found,editable:false,capabilities:[]};
          if("items" in found && found.items){
            candidateIds=found.items.map(item=>item.id);
            for(const item of found.items)observedIds.add(item.id);
          }else if(found.status==="ok" && "id" in found && found.id)observedIds.add(found.id);
          if(found.status==="ok" && "kind" in found && found.kind==="image" && found.id) readImages.add(found.id);
          return {revision:request.revision,...found};
        },
        previewObjects:request.reviewOnly ? undefined : async args=>{
          preview=undefined;previewTried=true;
          await validate();
          if(sourceId)return {status:"unsupported_action",ok:false,next:"多尺寸提案不修改已有对象。请先核对用户目标。"};
          if(textChoice)return {status:"choice_required",ok:false,next:"请先查找同名文字并询问用户选择哪一处，不能代选。"};
          const plan=previewSolObjects(doc,(args as {operations?:unknown}|null)?.operations,goals,
            {message:request.message,prior:parent?.edit.intent.message});
          if(!plan.ok && plan.code==="goal_mismatch" && request.candidateId && "field" in plan && plan.field==="onlyTargets")
            return {status:"candidate_mismatch",ok:false,candidateId:request.candidateId};
          if(!plan.ok)return {status:plan.code,...plan};
          if(!plan.affected.length)return {status:"no_change",ok:false};
          if(request.requery){
            const missingIds=[...new Set([...plan.operations.map(op=>op.id),...plan.affected])].filter(id=>!observedIds.has(id));
            if(missingIds.length)return {status:"read_current_objects_first",ok:false,missingIds};
          }
          if(!matchesSolObjectImpact(doc,plan.affected,memoryProduct,request.selectedIds))
            return {status:"product_mismatch",ok:false};
          if(!allowedText(plan.operations,excludedCopy))return {status:"excluded_copy",ok:false};
          if(!matchesChoice(request,plan,parent?.requiredText))
            return {status:"candidate_mismatch",ok:false,candidateId:request.candidateId,
              ...(parent?.requiredText!==undefined && {next:"只用 text 操作替换所选文字，原样使用改稿要求中的新文案。"})};
          const before=solObjectReadback(doc,plan.affected),after=solObjectReadback(plan.document,plan.affected);
          const candidate=SolCanvasPreview.parse({previewId:randomUUID(),operations:plan.operations,
            changes:after.map((object,index)=>({before:before[index]!,after:object}))});
          // Never acknowledge an in-memory preview. A subsequent invalid tool call
          // invalidates the live ID but cannot erase the last verified batch.
          const checkpoint=JSON.stringify({canvasCheckpoint:candidate});
          const written=await prisma.$executeRaw`UPDATE "AsyncTask" SET "inputJson"="inputJson" || ${checkpoint}::jsonb
            WHERE id=${id} AND kind=${kind} AND "workspaceId"=${workspaceId} AND "refId"=${projectId}
              AND "inputJson"->>'userId'=${userId} AND "inputJson"->>'bindingId'=${stored.bindingId}
              AND status='RUNNING' AND "expiresAt">timezone('UTC',CURRENT_TIMESTAMP)`;
          if(written!==1)throw new ApiException(409,"预演未能保存，请读取原任务。");
          preview=candidate;
          return {status:"ok",revision:request.revision,approvalRequired:true,previewId:preview.previewId,changes:preview.changes};
        },
        hasPreview:id=>preview?.previewId===id,searchMemory:knowledge.recall,
      });
    closeInvalidOutput=undefined;
    await prisma.$transaction(tx=>settleSolText(tx,pilot,reservation,{providerCalls:result.audit.providerCalls}));
    await validate();
    await knowledge.check();
    if(result.kind!=="review")throw new SolSessionReplyError("画布任务只接受画布预演或澄清。");
    if(request.reviewOnly && (!visual || result.audit.skill!=="design-critique/v1" || result.review.checkedHash!==visual.renderSha256 ||
      !isDeepStrictEqual(result.review.evidence,visual.evidence) || result.review.question || result.review.editInstruction ||
      "objectPreviewId" in result || "delivery" in result || previewTried))
      throw new SolSessionReplyError("只读审稿只接受基于本次画框渲染的建议，画布未修改。");
    const trace=result.audit.libraryRevision ? {skills:result.audit.skills,libraryRevision:result.audit.libraryRevision,
      toolReads:[...new Set(result.audit.reads.map(read=>read.name))]} : undefined;
    // Never turn a model's description into a claim of execution. Display
    // only the verified changes for approvals, including recovered proposals.
    const proposed="objectPreviewId" in result && result.objectPreviewId && preview?.previewId===result.objectPreviewId ? preview : undefined;
    if(previewTried && !proposed && !result.review.question)
      throw new SolSessionReplyError("未取得匹配的预演编号，画布未修改。");
    const advice=goals?.degrees!==undefined
      ? "目标角度 "+goals.degrees+"°。本轮没有可保存的预演，画布未修改。"
      : result.review.recommendation;
    const offer="delivery" in result ? result.delivery : undefined;
    const delivery=offer && compileDelivery(offer,deliveryGoal,sourceId,readImages,excludedCopy);
    if(offer && (previewTried || !delivery))throw sourceChanged();
    // A later lookup may be about a frame or a different object. Only offer
    // matches verified on this turn, in their first observed order.
    const verifiedQuestion=textChoice && result.audit.reads?.some(read=>read.name==="query_objects" && read.source==="agent")
      ? objectQuestion() : undefined;
    const question=verifiedQuestion??(textChoice ? "还未核对全部同名文字，请缩小范围后重新查找。" : result.review.question);
    const ids=textChoice ? (verifiedQuestion ? [...observedIds].filter(id=>textChoice.includes(id)) : undefined) : candidateIds;
    const resultJson=resultSchema.parse({visual,trace,delivery,...(question
      ? {question,candidates:ids && solObjectCandidates(doc,ids)} : proposed ? {preview:proposed} :
        {recommendation:request.inspect ? guardCanvasRecommendation(advice,visual?.evidence??[]) : advice})});
    await prisma.asyncTask.updateMany({where:{id,status:"RUNNING",expiresAt:{gt:new Date()}},data:{
      status:"SUCCEEDED",progress:100,resultJson:JSON.parse(JSON.stringify(resultJson)),
    }});
  }catch(error){
    const message=signal.aborted?expired:error instanceof ApiException || error instanceof SolSessionReplyError?error.message:"画布设计任务未完成，请查看原任务回执。";
    if(closeInvalidOutput && error instanceof SolSessionReplyError){
      try{await closeInvalidOutput(message);return;}
      catch{ /* Unverified usage stays reserved. Preserve the original failure. */ }
    }
    await prisma.asyncTask.updateMany({where:{id,status:"RUNNING"},data:{status:"FAILED",error:message}});
  }
}
