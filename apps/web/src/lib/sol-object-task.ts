import { createHash, randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { SolCanvasBriefId, SolCanvasTaskApproval, SolCanvasTaskId, SolCanvasTaskRequest, SolStoredCanvasTaskRequest, SolCanvasTaskView, SolPosterModelInput } from "@brandai/contracts";
import { ApiException } from "./api-exception";
import { inspectSavedCanvas } from "./sol-canvas-vision";
import { newSolVisualExecution, visualReceiptUpdate } from "./sol-visual-receipt";
import { posterPlanner } from "./deepflare-v2/feature";
import { saveEditorDocumentTransaction } from "./editor-documents";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "./owned-canvas-codec";
import { getConfirmedRules } from "./rules";
import { planSessionBrief, SolSessionReplyError } from "./sol-brief-session";
import { taskExecutionJournal } from "./sol-execution-journal";
import { previewSolObjects, querySolObjects, solObjectReadback } from "./sol-object-harness";
import { pilotAccount, pilotModel, pilotScope } from "./sol-pilot-binding";
import { SOL_FRESH_TURN_MINIMUM, releaseUnusedPilotText, reservePilotCalls } from "./sol-pilot-budget";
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
const resultSchema=SolCanvasTaskView.pick({recommendation:true,question:true,candidates:true,preview:true,execution:true,visual:true,trace:true});
const hash=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");

function permit(workspaceId:string,userId:string){
  if(!pilotAccount(workspaceId,userId) || posterPlanner(workspaceId)!=="dsh")
    throw new ApiException(403,"当前账号尚未开放 Sol 画布设计。");
  if(process.env.DEEPFLARE_V2_NATIVE_DISPATCH==="paused")
    throw new ApiException(503,"Sol 已暂停，可查看已有计划和执行结果。");
}
function owner(workspaceId:string,projectId:string,userId:string):Prisma.AsyncTaskWhereInput{
  return {workspaceId,kind,refId:projectId,inputJson:{path:["userId"],equals:userId}};
}
function taskView(row:{id:string;status:string;error:string|null;inputJson:unknown;resultJson:unknown}){
  const stored=row.inputJson as {request:unknown;visualReceipt?:unknown;goal?:string;sourceBriefId?:string};
  const saved=resultSchema.parse(row.resultJson??{}),request=SolStoredCanvasTaskRequest.parse(stored.request);
  return SolCanvasTaskView.parse({id:row.id,mutationId:request.mutationId,status:row.status,error:row.error,revision:request.revision,
    message:request.message,parentTaskId:request.parentTaskId,candidateId:request.candidateId,
    goal:stored.goal,sourceBriefId:stored.sourceBriefId,requery:request.requery,memoryCount:sessionKnowledge.parse(stored).memoryEvidence?.length,
    ...saved,visualReceipt:stored.visualReceipt});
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
    id:parentTaskId,status:"SUCCEEDED"}}) : null;
  if(fromCanvas && !previous)throw sourceChanged();
  const parent=previous && taskView(previous);
  const stored=previous?.inputJson as {bindingId:string;contextRevision:number;rulesHash:string;excludedCopy?:string[]}|undefined;
  if(parent){
    const priorRevision=parent.execution?.revision??parent.revision;
    if(stored?.bindingId!==bindingId || (request.requery ? priorRevision>=revision : priorRevision!==revision))throw sourceChanged();
  }
  if(candidateId && (!parent?.question || !parent.candidates?.some(item=>item.id===candidateId)))throw sourceChanged();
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
  return {sourceBriefId,goal,work:brief?.work,excludedCopy:stored?.excludedCopy??brief?.excludedCopy??[],lastExecution:request.requery?undefined:parent?.execution,
    continuation:{parentTaskId,revision,goal,...(request.requery ? {requery:true} : {
      previousMessage:parent?.message??goal,question:parent ? parent.question : brief?.question,
      candidates:parent?.candidates,candidateId})}};
}

// A clarification grants a single target. Mentioning that target in a no-op must
// not authorize another object or an implicit group move.
function matchesChoice(request:CanvasRequest,plan:Extract<ReturnType<typeof previewSolObjects>,{ok:true}>) {
  const id=request.candidateId;
  if(!id)return true;
  return plan.operations.every(op=>op.id===id) && plan.affected.length===1 && plan.affected[0]===id;
}

function allowedText(operations:NonNullable<SolCanvasTaskView["preview"]>["operations"],excluded:string[]){
  return !operations.some(op=>op.action==="text" && excluded.some(term=>term && op.value.includes(term)));
}

export async function submitSolObjects(workspaceId:string,projectId:string,userId:string,raw:unknown){
  permit(workspaceId,userId);
  const parsed=SolCanvasTaskRequest.safeParse(raw);
  if(!parsed.success)throw new ApiException(422,"请核对已选对象与画布需求，重新确认审稿范围。");
  const request=parsed.data;
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  const pilot=pilotScope(workspaceId,userId);
  pilotModel(pilot,"text");
  if(request.inspect)pilotModel(pilot,"vision");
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
      inputJson:{userId,request,bindingId:pilot.bindingId,...(parent && {goal:parent.goal,sourceBriefId:parent.sourceBriefId})}}});
  });
  return taskView(row);
}

export async function readSolObjects(workspaceId:string,projectId:string,userId:string,rawId?:string,rawBrief?:string,mutationId?:string){
  await requireStudioMaterialProject(workspaceId,userId,projectId);
  if(!pilotAccount(workspaceId,userId))throw new ApiException(403,"当前账号尚未开放 Sol 画布设计。");
  const taskId=mutationId ? "sco_"+hash([workspaceId,projectId,userId,mutationId]) : rawId;
  const row=await prisma.asyncTask.findFirst({where:{...owner(workspaceId,projectId,userId),...(taskId && {id:SolCanvasTaskId.parse(taskId)}),
    ...(rawBrief && {AND:[{inputJson:{path:["sourceBriefId"],equals:SolCanvasBriefId.parse(rawBrief)}}]})},
    orderBy:[{createdAt:"desc"},{id:"desc"}]});
  return row ? taskView(row) : null;
}

function ruleFingerprint(rules:Awaited<ReturnType<typeof getConfirmedRules>>){
  return hash([...rules].sort((a,b)=>a.id.localeCompare(b.id)));
}

export async function approveSolObjects(workspaceId:string,projectId:string,userId:string,raw:unknown){
  permit(workspaceId,userId);
  const approval=SolCanvasTaskApproval.parse(raw);
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  return prisma.$transaction(async tx=>{
    await scopeLock(tx,workspaceId);
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    const scope=owner(workspaceId,projectId,userId);
    const row=await tx.asyncTask.findFirst({where:{id:approval.id,...scope,status:"SUCCEEDED"}});
    if(!row)throw new ApiException(409,"请读取已完成的画布预演。");
    const saved=resultSchema.parse(row.resultJson);
    if(!saved.preview || saved.preview.previewId!==approval.previewId)throw new ApiException(409,"预演回执已变化。");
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
    if(!allowedText(saved.preview.operations,stored.excludedCopy??[]))throw sourceChanged();
    const plan=previewSolObjects(doc,saved.preview.operations);
    if(!plan.ok || !matchesChoice(request,plan) || !matchesSolObjectImpact(doc,plan.affected,sessionKnowledge.parse(stored).memoryProduct,request.selectedIds) ||
      JSON.stringify(plan.affected)!==JSON.stringify(saved.preview.changes.map(x=>x.after.id)))
      throw new ApiException(409,"画布影响范围已变化，请重新预演。");
    const document=plan.affected.length ? await saveEditorDocumentTransaction(tx,workspaceId,projectId,userId,{
      revision:request.revision,format:"novart-native-v1",mutationId:approval.previewId,canvas:await encodeOwnedCanvas(plan.document),
    }) : null;
    const reread=document ? await decodeOwnedCanvas(document.canvas) : doc;
    const execution={revision:document?.revision??request.revision,objects:solObjectReadback(reread,plan.affected)};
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
    const journal=taskExecutionJournal(id,workspaceId,validate);
    const model=pilotModel(pilot,"text");
    const overview=querySolObjects(doc,{mode:"overview"},request.selectedIds);
    const budget=await prisma.$transaction(tx=>reservePilotCalls(tx,pilot,"text",8,SOL_FRESH_TURN_MINIMUM));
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
          await prisma.asyncTask.updateMany({where:{id,status:"RUNNING"},
            data:{resultJson:{visual:JSON.parse(JSON.stringify(visual))}}});
        }catch{
          // Keep the original receipt. A failed visual check can still allow a geometry-only answer.
        }
        visualState=visualExecution.current.state;
      }
      await validate();
      model.dispatchWindow?.verifyBeforeDispatch();
    }catch(error){
      // DSH has not started. Only the unused text reservation can be released here.
      await prisma.$transaction(tx=>releaseUnusedPilotText(tx,pilot,budget));
      throw error;
    }
    let preview:NonNullable<ReturnType<typeof taskView>["preview"]>|undefined;
    let candidates:SolCanvasTaskView["candidates"];
    const observedIds=new Set<string>();
    const result=await planSessionBrief(facts,{message:request.message,access:"prepare-edit",nativeCanvasOnly:true},
      {id:hash([workspaceId,projectId,userId,id]),affinity:id,resume:false,audience:facts.audience},
      85_000,{canvas:{name:"当前画布",revision:request.revision,overview,lastExecution:parent?.lastExecution,continuation:parent?.continuation},
        work:parent?.work??[],vision:{versionId:null,checkedHash:visual?.renderSha256??null,evidence:visual?.evidence??[],
          ...(request.inspect && {rendered:{...request.inspect,revision:request.revision,
            width:visual?.width??0,height:visual?.height??0,receiptState:visualState}})}},budget,signal,model,undefined,journal,false,{
        queryObjects:async args=>{
          await validate();
          const found=querySolObjects(doc,args,request.selectedIds);
          if("items" in found && found.items){
            candidates=found.items.map(item=>{
              const target=doc.items.find(i=>i.id===item.id)!;
              return {...item,x:target.x,y:target.y};
            });
            for(const item of found.items)observedIds.add(item.id);
          }else if(found.status==="ok" && "id" in found && found.id)observedIds.add(found.id);
          return {revision:request.revision,...found};
        },
        previewObjects:async args=>{
          preview=undefined;
          await validate();
          const plan=previewSolObjects(doc,(args as {operations?:unknown}|null)?.operations);
          if(!plan.ok)return {status:plan.code,...plan};
          if(request.requery){
            const missingIds=[...new Set([...plan.operations.map(op=>op.id),...plan.affected])].filter(id=>!observedIds.has(id));
            if(missingIds.length)return {status:"read_current_objects_first",ok:false,missingIds};
          }
          if(!matchesSolObjectImpact(doc,plan.affected,memoryProduct,request.selectedIds))
            return {status:"product_mismatch",ok:false};
          if(!allowedText(plan.operations,excludedCopy))return {status:"excluded_copy",ok:false};
          if(!matchesChoice(request,plan))
            return {status:"candidate_mismatch",ok:false,candidateId:request.candidateId};
          const before=solObjectReadback(doc,plan.affected),after=solObjectReadback(plan.document,plan.affected);
          preview={previewId:randomUUID(),operations:plan.operations,changes:after.map((object,index)=>({before:before[index]!,after:object}))};
          return {status:"ok",revision:request.revision,approvalRequired:true,previewId:preview.previewId,changes:preview.changes};
        },
        hasPreview:id=>preview?.previewId===id,searchMemory:knowledge.recall,
      });
    await prisma.$transaction(tx=>releaseUnusedPilotText(tx,pilot,budget-result.audit.providerCalls));
    await validate();
    await knowledge.check();
    if(result.kind!=="review")throw new SolSessionReplyError("画布任务只接受画布预演或澄清。");
    const trace=result.audit.libraryRevision ? {skills:result.audit.skills,libraryRevision:result.audit.libraryRevision,
      toolReads:[...new Set(result.audit.reads.map(read=>read.name))]} : undefined;
    const resultJson=resultSchema.parse({visual,trace,...(result.review.question
      ? {question:result.review.question,candidates} : {recommendation:result.review.recommendation}),
      ...("objectPreviewId" in result && result.objectPreviewId && {preview})});
    await prisma.asyncTask.updateMany({where:{id,status:"RUNNING",expiresAt:{gt:new Date()}},data:{
      status:"SUCCEEDED",progress:100,resultJson:JSON.parse(JSON.stringify(resultJson)),
    }});
  }catch(error){
    await prisma.asyncTask.updateMany({where:{id,status:"RUNNING"},data:{status:"FAILED",
      error:signal.aborted?expired:error instanceof ApiException || error instanceof SolSessionReplyError?error.message:"画布设计任务未完成，请查看原任务回执。"}});
  }
}
