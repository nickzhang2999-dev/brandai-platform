import {PublisherReadError} from './publisher-fetch';
import { imageResearchDisabled, receptionPaused } from '../omni-policy';
import { ApiException } from '../api-exception';
import { requireManualReception } from './manual-sync';
import { hasLivePublisherSettings, LIVE_LIBRARY, previewLiveStage } from './preview-libraries';
import { randomUUID } from 'node:crypto';
import { Prisma,prisma } from '@brandai/db';
import { InspirationSelectedImage } from '@brandai/contracts';
import { contentSyncMode, inspirationEnabled, syncConfigured } from './config';
import { syncReplica, syncWithdrawals, lockWorkspace } from './replica';
import { chatEvidence, currentCases, MAX_CHAT_EVIDENCE, NO_MATCH_ANSWER } from './service';
import { answerEvidence } from './provider';
import { claimsForImages } from './catalog';
import { loadSelectedImages } from './selected-images';
import { requireActiveEditor, requireLibraryReceiver } from './access';
import { retrieveInspirationCases } from './retrieval';
import { inspirationFailureDiagnostic } from './failure';
import { chinaDay, DailyReceiptLimit } from './daily-receipts';
import { DAILY_IMAGE_LIMIT_CODE,dailyImageLimitMessage, IMAGE_BATCH_LIMIT_CODE, IMAGE_BATCH_LIMIT_MESSAGE } from './sync-status';
import {continueSnapshotInput,InspirationSyncClaimLost,SNAPSHOT_INTENT_MS,SnapshotStopped,type SnapshotTaskInput} from './snapshot-tasks';
import { startReceipt, finishReceipt } from './snapshot-receipt';
import { automaticSyncAllowed, librarySchedule, queueDueCompanySync } from './sync-schedule';

const terminalError='灵感任务未完成，请检查接入配置或稍后重试。';
const safeMessages=new Set(['案例已撤回或更新。','历史引用已撤回或更新，请重新选择案例。','历史对话中没有这个序号的案例，请重新选择。','引用内容已更新，请重新提问。','灵感问答模型未配置。','请先在 Nova 后台配置支持 OpenAI 协议的问答模型。','模型地址需为受信任 HTTPS 接口。','模型回答被截断，请缩小问题范围。','模型引用了未检索到的证据，回答未保存。','引用上下文过大，请减少选定案例。','所选案例未授权外部模型分析，可继续本地浏览。']);
safeMessages.add('所选图片缺少可引用的证据，请更换图片或按案例提问。');
safeMessages.add(imageResearchDisabled);
export async function runInspirationChat(id:string,stopSignal?:AbortSignal) {
  const startedAt=Date.now();
  const row=await prisma.inspirationChat.findUnique({where:{id}});if(!row || row.status!=='PENDING')return;
  if(!(await prisma.inspirationChat.updateMany({where:{id,status:'PENDING',expiresAt:{gt:new Date()}},data:{status:'RUNNING'}})).count)return;
  await prisma.inspirationLibraryTask.updateMany({where:{id,kind:'INSPIRATION_CHAT',status:'PENDING'},data:{status:'RUNNING',progress:10}});
  const cancelled=new AbortController(),deadline=AbortSignal.timeout(Math.max(1,Math.min(240000,row.expiresAt.getTime()-Date.now()))),signal=AbortSignal.any([cancelled.signal,deadline,...(stopSignal?[stopSignal]:[])]);
  let checking=false;const cancellationTimer=setInterval(()=>{if(checking)return;checking=true;void prisma.inspirationChat.findUnique({where:{id},select:{status:true}}).then(current=>{if(current?.status!=='RUNNING')cancelled.abort();}).catch(()=>cancelled.abort()).finally(()=>{checking=false;});},2000);cancellationTimer.unref();
  try {
    await requireActiveEditor(row.workspaceId,row.userId);
    const selectedImages=InspirationSelectedImage.array().max(2).parse(row.selectedImages);
    const imageScope=new Map<string,string[]>();
    for(const {caseId,imageId} of selectedImages) {
      const ids=imageScope.get(caseId)??[];
      ids.push(imageId);
      imageScope.set(caseId,ids);
    }
    const ids=[...new Set([...(row.caseIds as string[]),...selectedImages.map(i=>i.caseId)])];
    const previous=await prisma.inspirationChat.findMany({where:{workspaceId:row.workspaceId,userId:row.userId,conversationId:row.conversationId,libraryId:row.libraryId,status:'SUCCEEDED',createdAt:{lt:row.createdAt}},orderBy:{createdAt:'desc'},take:6});
    const prior=previous.map(turn=>({turn,refs:chatEvidence(turn)}));
    const ordinal=!ids.length && /前两个|第二个|第一个|第三个|这几个|比较|继续/u.test(row.question) && prior[0];
    const ordinalScope=ordinal && ordinal.refs ? ordinal.refs.scope : [];
    const all=await currentCases(row.workspaceId,row.libraryId,[...new Set([...ids,...ordinalScope.map(ref=>ref.caseId)])]);
    if(ids.some(id=>all.cases.some(c=>c.caseId===id&&!c.analysisAllowed)))throw new Error('所选案例未授权外部模型分析，可继续本地浏览。');
    all.cases=all.cases.filter(c=>c.analysisAllowed);
    // Record order is not the user's selection order. Later ordinal questions
    // ("the second one") must resolve against the order shown to the user.
    const available=new Map(all.cases.map(c=>[c.caseId,c]));
    let selected=ids.map(id=>{
      const item=available.get(id);
      if(!item) throw new Error('案例已撤回或更新。');
      return item;
    });
    if(!selected.length && /前两个|第二个|第一个|第三个/u.test(row.question) && !previous[0])throw new Error('历史对话中没有这个序号的案例，请重新选择。');
    // Ordinal references use saved case order, never a newly reordered search result.
    if(ordinal) {
      if(!ordinal.refs || ordinalScope.some(ref=>!all.cases.some(c=>c.caseId===ref.caseId && c.revision===ref.revision)))
        throw new Error('历史引用已撤回或更新，请重新选择案例。');
      selected=ordinal.refs.citations.map(ref=>{
        const card=all.cases.find(c=>c.caseId===ref.caseId && c.revision===ref.revision)!;
        if(!ref.imageIds)return card;
        if(ref.imageIds.some(id=>!card.images.some(image=>image.imageId===id)))
          throw new Error('历史引用已撤回或更新，请重新选择案例。');
        imageScope.set(ref.caseId,ref.imageIds);
        const claims=claimsForImages(card,ref.imageIds);
        if(!claims.length)throw new Error('所选图片缺少可引用的证据，请更换图片或按案例提问。');
        return {...card,claims};
      });
      if(/前两个/u.test(row.question))selected=selected.slice(0,2);
      else if(/第二个/u.test(row.question))selected=selected.slice(1,2);
      else if(/第一个/u.test(row.question))selected=selected.slice(0,1);
      else if(/第三个/u.test(row.question))selected=selected.slice(2,3);
      if(!selected.length)throw new Error('历史对话中没有这个序号的案例，请重新选择。');
    }
    if(!selected.length)selected=await retrieveInspirationCases(row.workspaceId,row.userId,row.question,signal,row.libraryId);
    if(!selected.length) {
      signal.throwIfAborted();
      await requireActiveEditor(row.workspaceId,row.userId);
      await prisma.inspirationChat.updateMany({where:{id,status:'RUNNING',expiresAt:{gt:new Date()}},data:{status:'SUCCEEDED',answer:NO_MATCH_ANSWER,citations:[],evidenceScope:[]}});return;
    }
    await requireActiveEditor(row.workspaceId,row.userId);
    if(selected.length>8)throw new Error('引用上下文过大，请减少选定案例。');
    const images=await loadSelectedImages(row.workspaceId,selectedImages,signal,row.libraryId);
    // One fresh snapshot after image conversion covers every case supplied to the model.
    await requireActiveEditor(row.workspaceId,row.userId);
    const historyIds=prior.flatMap(({refs})=>refs?.scope.map(ref=>ref.caseId)??[]);
    const inputIds=[...new Set([...selected.map(c=>c.caseId),...historyIds])];
    const before=await currentCases(row.workspaceId,row.libraryId,inputIds);
    const allowed=new Map(before.cases.filter(c=>c.analysisAllowed).map(c=>[c.caseId,c]));
    const changed=(ref:{caseId:string;revision:number})=>allowed.get(ref.caseId)?.revision!==ref.revision;
    if(selected.some(changed)||selectedImages.some(changed)||ordinalScope.some(changed))
      throw new Error('引用内容已更新，请重新提问。');
    const scope=new Map(selected.map(c=>[c.caseId,c.revision]));
    const history:Array<{question:string;answer:string}>=[];
    // Prefer recent turns and drop a whole turn if any inherited dependency is
    // stale, legacy taxonomy, or would put the combined scope over budget.
    for(const {turn,refs} of prior) {
      if(!refs?.citations.length || !turn.answer?.trim() ||
         refs.scope.some(ref=>changed(ref)||allowed.get(ref.caseId)?.taxonomyStatus==='legacy'))continue;
      // Earlier whole-case answers may contain observations about pictures
      // outside this selection. Exclude the whole answer in that case.
      if(refs.scope.some(ref=>{
        const picked=imageScope.get(ref.caseId);
        if(!picked)return false;
        const source=refs.citations.find(c=>c.caseId===ref.caseId);
        return !source?.imageIds?.every(id=>picked.includes(id));
      }))continue;
      if(new Set([...scope.keys(),...refs.scope.map(ref=>ref.caseId)]).size>MAX_CHAT_EVIDENCE)continue;
      for(const ref of refs.scope)scope.set(ref.caseId,ref.revision);
      history.unshift({question:turn.question,answer:turn.answer});
    }
    const evidenceScope=Array.from(scope,([caseId,revision])=>({caseId,revision}));
    signal.throwIfAborted();
    const checkEvidence=async(tx?:Prisma.TransactionClient)=>{
      const now=await currentCases(row.workspaceId,row.libraryId,[...scope.keys()],undefined,tx);
      if(evidenceScope.some(ref=>!now.cases.some(c=>c.caseId===ref.caseId&&c.revision===ref.revision&&c.analysisAllowed)))
        throw new Error('引用内容已更新，请重新提问。');
    };
    const result=await answerEvidence(row.question,selected,history,signal,images,async()=>{
      await requireActiveEditor(row.workspaceId,row.userId);
      const active=await prisma.inspirationChat.findUnique({where:{id},select:{status:true,expiresAt:true}});
      if(active?.status!=='RUNNING'||active.expiresAt.getTime()<=Date.now())throw new Error('Task ended');
      await checkEvidence();
    });
    signal.throwIfAborted();
    await requireActiveEditor(row.workspaceId,row.userId);
    // Never hold the withdrawal lock during inference. Revalidate and save under it.
    await prisma.$transaction(async tx=>{
      await lockWorkspace(tx,row.libraryId);
      await checkEvidence(tx);
      signal.throwIfAborted();
      const citations=result.citations.map(({caseId,revision})=>{
        const imageIds=imageScope.get(caseId);
        return {caseId,revision,...(imageIds && {imageIds})};
      });
      await tx.inspirationChat.updateMany({where:{id,status:'RUNNING',expiresAt:{gt:new Date()}},data:{status:'SUCCEEDED',answer:result.answer,evidenceScope,citations,model:result.model,inputTokens:result.inputTokens,outputTokens:result.outputTokens}});
    });
  } catch(error) {
    console.warn('[inspiration-chat] failed',inspirationFailureDiagnostic(error,signal.aborted));
    await prisma.inspirationChat.updateMany({where:{id,status:'RUNNING'},data:{status:'FAILED',error:error instanceof Error && safeMessages.has(error.message)?error.message:terminalError}});
  }
  finally {clearInterval(cancellationTimer);await prisma.inspirationChat.updateMany({where:{id},data:{latencyMs:Date.now()-startedAt}});const current=await prisma.inspirationChat.findUnique({where:{id}});if(current)await prisma.inspirationLibraryTask.updateMany({where:{id,kind:'INSPIRATION_CHAT',status:{in:['PENDING','RUNNING']}},data:{status:current.status,progress:current.status==='SUCCEEDED'?100:10,error:current.error}});}
}
export function createInspirationWorker() {
  let stopped=false,busy=false,chatBusy=false,withdrawalBusy=false;const abort=new AbortController(),attempted=new Map<string,number>();
  let nextCompanyCheck=0;
  // The chat queue must keep draining during a long signed image transfer.
  async function chatTick() {
    if(stopped || chatBusy || !inspirationEnabled())return;chatBusy=true;
    try {
      await prisma.inspirationChat.updateMany({where:{status:{in:['PENDING','RUNNING']},expiresAt:{lte:new Date()}},data:{status:'FAILED',error:'任务已超时，请重试。'}});
      await prisma.inspirationLibraryTask.updateMany({where:{kind:'INSPIRATION_CHAT',status:{in:['PENDING','RUNNING']},expiresAt:{lte:new Date()}},data:{status:'FAILED',error:'任务已超时，请重试。'}});
      const pending=await prisma.inspirationChat.findFirst({where:{status:'PENDING',expiresAt:{gt:new Date()}},orderBy:{createdAt:'asc'}});if(pending)await runInspirationChat(pending.id,abort.signal);
    } finally {chatBusy=false;}
  }
  async function tick() {
    if(stopped || busy || !inspirationEnabled())return;busy=true;
    try {
      if(process.env.INSPIRATION_SNAPSHOT_V3_ENABLED==='true') {
        // A crashed bounded chunk may resume the same fixed-root intent. Legacy
        // jobs and expired 24h intents retain their existing timeout behavior.
        const abandoned=await prisma.inspirationLibraryTask.findMany({where:{kind:'INSPIRATION_SYNC',status:'RUNNING',expiresAt:{lte:new Date()}},take:20});
        for(const item of abandoned) {
          const input=item.inputJson as SnapshotTaskInput|null;
          if(!input?.snapshotSessionId)continue;
          try {const resumed=continueSnapshotInput(input,input.snapshotSessionId);
            await prisma.inspirationLibraryTask.updateMany({where:{id:item.id,status:'RUNNING',expiresAt:item.expiresAt},data:{status:'PENDING',expiresAt:new Date(Date.now()+6*60000),inputJson:resumed,error:null}});
          }catch{/* The normal bounded timeout below will close this intent. */}
        }
      }
      const task=await prisma.inspirationLibraryTask.findFirst({where:{kind:'INSPIRATION_SYNC',inspirationLibraryId:{not:null},status:'PENDING',expiresAt:{gt:new Date()},
        ...(contentSyncMode()==='manual'?{inputJson:{path:['trigger'],equals:'manual'}}:{})},orderBy:{createdAt:'asc'}});
      const claimId=randomUUID();
      const claimedInput:SnapshotTaskInput={...(task?.inputJson&&typeof task.inputJson==='object'&&!Array.isArray(task.inputJson)?task.inputJson as SnapshotTaskInput:{}),syncClaimId:claimId};
      if(task && (await prisma.inspirationLibraryTask.updateMany({where:{id:task.id,status:'PENDING',updatedAt:task.updatedAt,expiresAt:task.expiresAt,
        inputJson:{equals:task.inputJson===null?Prisma.AnyNull:task.inputJson as Prisma.InputJsonValue},AND:[{expiresAt:{gt:new Date()}}]},data:{status:'RUNNING',progress:10,inputJson:claimedInput}})).count) {
        // UUID fencing is independent of millisecond timestamp resolution. A
        // recovered task may keep its ID, but can never inherit this execution.
        const claimWhere=()=>({id:task.id,status:'RUNNING' as const,expiresAt:task.expiresAt,inputJson:{path:['syncClaimId'],equals:claimId},AND:[{expiresAt:{gt:new Date()}}]});
        const assertClaim=async()=>{
          const current=await prisma.inspirationLibraryTask.findUnique({where:{id:task.id},select:{status:true,expiresAt:true,inputJson:true}});
          if(current?.status!=='RUNNING'||!current.expiresAt||current.expiresAt.getTime()<=Date.now()||current.expiresAt.getTime()!==task.expiresAt?.getTime()
            ||(current.inputJson as SnapshotTaskInput|null)?.syncClaimId!==claimId)throw new InspirationSyncClaimLost();
        };
        let mode=contentSyncMode();
        let input:SnapshotTaskInput=claimedInput;
        try {
          const library=task.inspirationLibraryId?await prisma.inspirationLibrary.findUnique({where:{id:task.inspirationLibraryId}}):null;
          if(!library)throw new Error('Publication recipient mismatch');
          const stage=previewLiveStage();
          const live=library.kind==='SHARED'&&library.id===LIVE_LIBRARY&&(stage==='active'||stage==='staging');
          mode=(await librarySchedule(library)).mode;
          const recheck=async()=>{
            await assertClaim();
            if(live && input.snapshotStartedAt && !(Date.now()<Date.parse(input.snapshotStartedAt)+SNAPSHOT_INTENT_MS))
              throw new DOMException('snapshot_intent_expired','TimeoutError');
            if(!inspirationEnabled()||!syncConfigured(library.kind,library.id))throw new Error('Library receiver access changed');
            if(input?.trigger==='manual') {
              if(!input.userId)throw new Error('Library receiver access changed');
              await requireManualReception(library,undefined,!!input.fromOmniCenter);
              if(input.fromOmniCenter){
                const {validateAdminSync}=await import('./omni-admin-actions');
                await validateAdminSync(input.userId,input.workspaceId||task.workspaceId,library.id);
              }else await requireLibraryReceiver(library,input.workspaceId||task.workspaceId,input.userId);
            }else if(!await automaticSyncAllowed(library,task.workspaceId))throw new Error('Library receiver access changed');
            await assertClaim();
          };
          await recheck();
          // Never reconstruct an older or interrupted task's baseline from a
          // partially installed release. Missing telemetry means unknown.
          if(!input.snapshotSessionId) input={...input,receiptBase:await startReceipt(library).catch(()=>null)};
          // A 20 MiB signed object at 16 KiB/s fits within one live tick.
          // An advancing body renews both short leases, never the 24h intent.
          const budget=live ? 24*60_000 : Math.min(240000,task.expiresAt!.getTime()-Date.now());
          const transferSignal=AbortSignal.any([abort.signal,AbortSignal.timeout(Math.max(1,budget))]);
          const outcome=await syncReplica(library,transferSignal,recheck,{
            sessionId:input.snapshotSessionId,beforeFetch:live?recheck:library.kind==='SHARED'?assertClaim:undefined,
            onSession:async sessionId=>{
              input=continueSnapshotInput(input,sessionId);
              const saved=await prisma.inspirationLibraryTask.updateMany({where:claimWhere(),data:{inputJson:input}});
              if(!saved.count)throw new InspirationSyncClaimLost();
            },
            onProgress:live ? async progress=>{
              transferSignal.throwIfAborted();
              const expiresAt=new Date(Math.min(Date.now()+6*60_000,Date.parse(input.snapshotStartedAt!)+SNAPSHOT_INTENT_MS));
              const saved=await prisma.inspirationLibraryTask.updateMany({where:claimWhere(),data:{expiresAt,
                resultJson:{libraryId:library.id,snapshotSessionId:input.snapshotSessionId,progress,
                  phase:progress.images===undefined?'VALIDATING':'DOWNLOADING'}}});
              if(!saved.count)throw new InspirationSyncClaimLost();
              task.expiresAt=expiresAt;
            } : undefined,
          });
          if(outcome && outcome.complete!==(outcome.status==='ACTIVE'))throw new Error('snapshot_completion_mismatch');
          if(outcome&&!outcome.complete) {
            // Only an unfinished transfer can progress on the next tick.
            // A stopped task keeps its durable import for a later authorized receive.
            const stop=outcome.status==='WAITING_CAPACITY'
              ? {code:'SNAPSHOT_CAPACITY',message:'灵感库存储容量不足，已保存接收进度，已有内容保留。'}
              : outcome.status==='WAITING_DAILY_QUOTA'
                ? {code:DAILY_IMAGE_LIMIT_CODE,message:dailyImageLimitMessage(mode)}
                : outcome.status==='BLOCKED_DAILY_CAPACITY'
                  ? {code:IMAGE_BATCH_LIMIT_CODE,message:IMAGE_BATCH_LIMIT_MESSAGE}
                  : null;
            if(!stop && !['VALIDATING','DOWNLOADING'].includes(outcome.status))throw new Error('snapshot_unexpected_phase');
            await prisma.inspirationLibraryTask.updateMany({where:claimWhere(),data:{
              status:stop?'FAILED':'PENDING',expiresAt:new Date(Date.now()+6*60000),error:stop?.message??null,
              resultJson:{libraryId:library.id,snapshotSessionId:outcome.sessionId,phase:outcome.status,
                progress:outcome.progress,bytesThisTick:outcome.bytes,objectsThisTick:outcome.objects,...(stop?{failureCode:stop.code}:{})},
            }});
          }else {
            const receipt=input.receiptBase ? await finishReceipt(library,input.receiptBase).catch(()=>null) : null;
            await prisma.inspirationLibraryTask.updateMany({where:claimWhere(),data:{status:'SUCCEEDED',progress:100,error:null,resultJson:{libraryId:library.id,receipt}}});
          }
        } catch(error) {
          if(error instanceof InspirationSyncClaimLost)return;
          if(error instanceof SnapshotStopped) {
            await prisma.inspirationLibraryTask.updateMany({where:claimWhere(),data:{status:'FAILED',error:error.message,resultJson:{failureCode:error.code}}});
            return;
          }
          if(error instanceof Error && error.message===receptionPaused) {
            await prisma.inspirationLibraryTask.updateMany({where:claimWhere(), data:{status:'FAILED',error:receptionPaused,resultJson:{failureCode:'RECEPTION_PAUSED'}}});
            return;
          }
          const scope=error instanceof Error&&error.message==='Publication recipient mismatch';
          const access=(error instanceof Error&&error.message==='Library receiver access changed')||
            (error instanceof ApiException&&error.status===403);
          const timedOut=error instanceof Error&&['AbortError','TimeoutError'].includes(error.name);
          const dailyLimit=error instanceof DailyReceiptLimit;
          const oversize=dailyLimit&&error.exceedsDay;
          const failureCode=oversize?IMAGE_BATCH_LIMIT_CODE:dailyLimit?DAILY_IMAGE_LIMIT_CODE:scope?'LIBRARY_SCOPE_MISMATCH':access?'RECEIVER_ACCESS_CHANGED':timedOut?'SYNC_TIMEOUT':'SYNC_FAILED';
          const message=oversize?IMAGE_BATCH_LIMIT_MESSAGE:dailyLimit?dailyImageLimitMessage(mode):scope?'发布包与当前灵感库的接收范围不一致，请联系管理员检查库配置。':access?'接收权限已变化，请由当前灵感库管理员重新确认。':timedOut?'灵感接收超时，已有内容保留。':terminalError;
          const diagnostic=error instanceof PublisherReadError?{phase:error.phase,reason:error.reason,attempts:error.attempts,...(error.status?{httpStatus:error.status}:{})}:{};
          console.warn('[inspiration-sync] failed',{failureCode,...diagnostic});
          const blocked=oversize&&input.snapshotSessionId?{snapshotSessionId:input.snapshotSessionId,phase:'BLOCKED_DAILY_CAPACITY'}:{};
          await prisma.inspirationLibraryTask.updateMany({where:claimWhere(),data:{status:'FAILED',error:message,resultJson:{failureCode,...diagnostic,...blocked}}});
        }
      }
      await prisma.inspirationLibraryTask.updateMany({where:{kind:'INSPIRATION_SYNC',status:{in:['PENDING','RUNNING']},expiresAt:{lte:new Date()}},data:{status:'FAILED',error:'同步任务已超时，请重试。'}});
      if(contentSyncMode()==='automatic') {
        // A temporary shortage resets at China midnight. An indivisible release
        // larger than the full day requires manual confirmation after republishing.
        const dayStart=new Date(`${chinaDay()}T00:00:00+08:00`);
        // Switching on the shared preview feed must not enable private feeds.
        const due=hasLivePublisherSettings()?[]:await prisma.inspirationState.findMany({where:{
          library:{kind:'WORKSPACE'},
          OR:[{lastSyncAt:null},{lastSyncAt:{lt:new Date(Date.now()-5*60000)}}],
          AND:[{OR:[{syncError:null},{syncError:{notIn:[IMAGE_BATCH_LIMIT_CODE,DAILY_IMAGE_LIMIT_CODE]}},
            {syncError:DAILY_IMAGE_LIMIT_CODE,lastSyncFailedAt:{lt:dayStart}}]}],
        },include:{library:true},take:20});
        for(const state of due) {
          if(!syncConfigured(state.library.kind,state.libraryId)||Date.now()-(attempted.get(state.libraryId)??0)<5*60000)continue;attempted.set(state.libraryId,Date.now());
          const workspaceId=state.library.legacyWorkspaceId;
          if(!workspaceId)continue;
          await prisma.$transaction(async tx=>{await lockWorkspace(tx,state.libraryId);const pending=await tx.inspirationLibraryTask.count({where:{inspirationLibraryId:state.libraryId,kind:'INSPIRATION_SYNC',status:{in:['PENDING','RUNNING']}}});if(!pending)await tx.inspirationLibraryTask.create({data:{workspaceId,inspirationLibraryId:state.libraryId,kind:'INSPIRATION_SYNC',expiresAt:new Date(Date.now()+6*60000),inputJson:{trigger:'automatic'}}});});
        }
        if(Date.now()>=nextCompanyCheck){
          nextCompanyCheck=Date.now()+30_000;
          await queueDueCompanySync();
        }
      }
    } finally {busy=false;}
  }
  function dispatch(){
    void chatTick().catch(()=>console.error('[inspiration] chat dispatcher failed'));
    void tick().catch(()=>console.error('[inspiration] background dispatcher failed'));
  }
  const timer=setInterval(dispatch,5000);timer.unref();
  async function withdrawals(){if(stopped||withdrawalBusy||!inspirationEnabled())return;withdrawalBusy=true;
    try{const states=await prisma.inspirationState.findMany({take:200,include:{library:true}});for(const state of states){if(stopped)break;if(!syncConfigured(state.library.kind,state.libraryId))continue;try{await syncWithdrawals(state.library,AbortSignal.any([abort.signal,AbortSignal.timeout(15000)]));}catch{console.warn('[inspiration] withdrawal check failed');}}}finally{withdrawalBusy=false;}}
  const withdrawalTimer=setInterval(()=>{void withdrawals().catch(()=>console.error('[inspiration] withdrawal check failed'));},60000);withdrawalTimer.unref();void withdrawals().catch(()=>undefined);
  dispatch();
  return {close:async()=>{stopped=true;abort.abort();clearInterval(timer);clearInterval(withdrawalTimer);}};
}
