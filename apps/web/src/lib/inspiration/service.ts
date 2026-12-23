import { Prisma, prisma } from '@brandai/db';
import { isDeepStrictEqual } from 'node:util';
import { requireOmniImages } from '../omni-policy';
import type { InspirationCaseCard, InspirationChatQuota, InspirationChatState, InspirationListResponse } from '@brandai/contracts';
import { InspirationSelectedImage } from '@brandai/contracts';
import { ApiException } from '../api';
import { activeRecords } from './replica';
import { LIVE_LIBRARY } from './preview-libraries';
import { contentSyncMode, inspirationEnabled, receiveSource } from './config';
import { PublishedCase } from './protocol';
import { catalogMetadata, catalogKeywordScore, claimsForImages, pageCatalog, type CatalogFilters, type CatalogPage } from './catalog';
import { inspirationSyncStatus } from './sync-status';
import { librarySchedule } from './sync-schedule';
import { ensureLibrary, resolveLibrary, sourceLibrary } from './library';
import {isSnapshotRelease,snapshotCatalogPage,assertSnapshotReadScope} from './snapshot-catalog';

export function requireEnabled() { if(!inspirationEnabled()) throw new ApiException(503,'灵感库尚未启用，请联系管理员完成接入。'); }
export function card(workspaceId:string, value:unknown,libraryId=workspaceId): InspirationCaseCard {
  const c=PublishedCase.parse(value);
  // The live feed grants internal viewing and bookmarking only. Source-side
  // analysis flags alone cannot authorize a transfer to a model provider.
  const analysisAllowed=libraryId!==LIVE_LIBRARY && [c,...c.sources,...c.images].every(entity=>(entity.permissions as {analysis?:string}|undefined)?.analysis==='allowed');
  return {libraryId,caseId:c.case_id,revision:c.revision,title:c.title,summary:c.summary_zh,brandOrTeam:c.brand_or_team,analysisAllowed,...catalogMetadata(c),
    images:c.images.map(i=>({imageId:i.image_id,sourceId:i.source_id,url:`/api/workspaces/${encodeURIComponent(workspaceId)}/inspiration/cases/${encodeURIComponent(c.case_id)}/images/${encodeURIComponent(i.image_id)}?cachePolicy=2&revision=${c.revision}&libraryId=${encodeURIComponent(libraryId)}`})),
    sources:c.sources.map(s=>({sourceId:s.source_id,url:s.url})),claims:c.claims.map(x=>({claimId:x.claim_id,kind:x.kind,text:x.text,sourceIds:x.source_ids,imageIds:x.image_ids}))};
}
export function keywordScore(c:InspirationCaseCard, query:string) {
  return catalogKeywordScore(c,query);
}
/** Internal evidence reads never inherit the UI's page size. Resolve the
 * authorized library and withdrawal-filtered active release on every call. */
export async function currentCases(workspaceId:string, libraryId?:string, caseIds?:readonly string[],retrieval?:{query:string;exactTitle?:string;brand?:string},db:Prisma.TransactionClient=prisma): Promise<{hasActiveRelease:boolean;cases:InspirationCaseCard[]}> {
  if(!inspirationEnabled())return {hasActiveRelease:false,cases:[]};
  const library=await resolveLibrary(workspaceId,libraryId,db);
  const {records,release}=await activeRecords(library,{caseIds,skipSnapshotRecords:!!retrieval},db);
  if(retrieval&&isSnapshotRelease(release)) {
    const page=await snapshotCatalogPage(library.id,release!.releaseId,{q:retrieval.exactTitle?undefined:retrieval.query.slice(0,500)},{limit:96},{analysisOnly:true,exactTitle:retrieval.exactTitle,brand:retrieval.brand});
    return {hasActiveRelease:true,cases:page.records.map(row=>card(workspaceId,row.body,library.id))};
  }
  const ids=caseIds ? new Set(caseIds) : null;
  return {hasActiveRelease:!!release,cases:records.filter(r=>!ids||ids.has(r.caseId)).map(r=>card(workspaceId,r.body,library.id))};
}
export async function listCases(workspaceId:string, filters:CatalogFilters={},libraryId?:string, page:CatalogPage={}): Promise<InspirationListResponse> {
  const enabled=inspirationEnabled();
  // A disabled response exposes status only: do not read stored content or history.
  if(!enabled) return {sourceLibrary:null,enabled:false,syncConfigured:false,activeRelease:null,caseCount:0,
    withdrawalSequence:0,lastSyncAt:null,error:null,cases:[],searchMode:'keyword-tags',matchedCount:0,hasMore:false,nextCursor:null,
    syncStatus:inspirationSyncStatus(null,null,false,false,Date.now(),contentSyncMode())};
  const library=await resolveLibrary(workspaceId,libraryId),source=receiveSource(library.kind,library.id),configured=source!=='unconfigured';
  const {mode,intervalMinutes}=await librarySchedule(library);
  const {state,release,records}=await activeRecords(library,{skipSnapshotRecords:true});
  if(isSnapshotRelease(release)) {
    assertSnapshotReadScope(release!,library);
    const paged=await snapshotCatalogPage(library.id,release!.releaseId,filters,page);
    const syncStatus={...inspirationSyncStatus(state,release!.manifestHash,enabled,configured,Date.now(),mode,intervalMinutes),source};
    return {sourceLibrary:sourceLibrary(library),enabled,syncConfigured:configured,activeRelease:{id:release!.releaseId,sequence:release!.sequence,createdAt:release!.createdAt.toISOString()},caseCount:paged.caseCount,withdrawalSequence:state?.withdrawalSequence??0,lastSyncAt:state?.lastSyncAt?.toISOString()??null,error:[syncStatus.content.error,syncStatus.withdrawals.error].filter(Boolean).join(' ')||null,cases:paged.records.map(row=>card(workspaceId,row.body,library.id)),searchMode:'keyword-tags',matchedCount:paged.matchedCount,hasMore:paged.hasMore,nextCursor:paged.nextCursor,syncStatus};
  }
  const all=records.map(r=>card(workspaceId,r.body,library.id));
  const paged=pageCatalog(all,filters,page);
  const syncStatus={...inspirationSyncStatus(state,release?.manifestHash ?? null,enabled,configured,Date.now(),mode,intervalMinutes),source};
  return {sourceLibrary:sourceLibrary(library),enabled,syncConfigured:configured,activeRelease:release?{id:release.releaseId,sequence:release.sequence,createdAt:release.createdAt.toISOString()}:null,caseCount:all.length,withdrawalSequence:state?.withdrawalSequence ?? 0,lastSyncAt:state?.lastSyncAt?.toISOString() ?? null,error:[syncStatus.content.error,syncStatus.withdrawals.error].filter(Boolean).join(' ') || null,cases:paged.cases,searchMode:'keyword-tags' as const,matchedCount:paged.matchedCount,hasMore:paged.hasMore,nextCursor:paged.nextCursor,syncStatus};
}
export async function getCase(workspaceId:string, caseId:string, revision?:number,libraryId?:string) {
  const library=await resolveLibrary(workspaceId,libraryId);
  const {records,release}=await activeRecords(library,{caseIds:[caseId]}); const row=records.find(r=>r.caseId===caseId && (revision===undefined || r.revision===revision));
  if(!row) throw new ApiException(404,'案例已撤回、版本已更新或不可访问。'); return {row,case:card(workspaceId,row.body,library.id),library,activeRelease:release?.releaseId,snapshotVersion:isSnapshotRelease(release)?3:2};
}
export const NO_MATCH_ANSWER = '当前灵感库中没有找到可用于回答的匹配案例。可以换个关键词，或选定具体案例再提问。';
const legacyNoMatch = '当前本地知识库中没有足够相关的已审核案例。请调整关键词，或等待新的知识包同步。';
// Eight direct cases plus six history turns. Never truncate a retained turn's dependencies.
export const MAX_CHAT_EVIDENCE = 8 * 7;
const chatRefs = InspirationSelectedImage.pick({caseId:true,revision:true}).extend({
  imageIds:InspirationSelectedImage.shape.imageId.array().min(1).max(2).optional(),
}).strip().array().max(MAX_CHAT_EVIDENCE);
export function chatEvidence(row:{citations:unknown;evidenceScope?:unknown;selectedImages?:unknown;libraryId?:string}) {
  const citations=chatRefs.safeParse(row.citations);
  // Pre-migration rows have only citations. A malformed new scope must fail closed.
  const scope=row.evidenceScope==null ? citations : chatRefs.safeParse(row.evidenceScope);
  if(!citations.success || !scope.success || citations.data.some(ref=>
    !scope.data.some(c=>c.caseId===ref.caseId && c.revision===ref.revision)))return null;
  // Direct questions have selectedImages. An ordinal follow-up can reference
  // those images without sending them again, so its citations retain the IDs.
  const selected=InspirationSelectedImage.array().max(2).safeParse(row.selectedImages??[]);
  if(!selected.success || selected.data.some(image=>image.libraryId && image.libraryId!==row.libraryId))return null;
  for(const ref of citations.data) {
    const matching=selected.data.filter(image=>image.caseId===ref.caseId);
    if(!matching.length)continue;
    const ids=matching.map(image=>image.imageId);
    if(matching.some(image=>image.revision!==ref.revision) || (ref.imageIds && !isDeepStrictEqual(ref.imageIds,ids)))return null;
    ref.imageIds=ids;
  }
  return {citations:citations.data,scope:scope.data};
}
export async function getChat(workspaceId:string,userId:string,id:string,db:Prisma.TransactionClient=prisma): Promise<InspirationChatState> {
  const row=await db.inspirationChat.findFirst({where:{workspaceId,userId,id}}); if(!row) throw new ApiException(404,'对话不存在。');
  if(['PENDING','RUNNING'].includes(row.status) && row.expiresAt<new Date()) {
    await db.inspirationChat.updateMany({where:{id,workspaceId,userId,status:{in:['PENDING','RUNNING']}},data:{status:'FAILED',error:'任务已超时，请重试。'}}); row.status='FAILED';row.error='任务已超时，请重试。';
  }
  const library=await resolveLibrary(workspaceId,row.libraryId,db);
  const evidence=chatEvidence(row),refs=evidence?.citations??[],scope=evidence?.scope??[];
  const {records}=await activeRecords(library,{caseIds:scope.map(ref=>ref.caseId)},db);
  const current=new Map(records.map(r=>[r.caseId,r]));
  const allowed=new Map<string,InspirationCaseCard>();
  const invalid=!evidence || scope.some(ref=>{
    const record=current.get(ref.caseId);
    if(!record || record.revision!==ref.revision)return true;
    const item=card(workspaceId,record.body,library.id);
    if(!item.analysisAllowed || item.caseId!==ref.caseId || item.revision!==ref.revision)return true;
    allowed.set(ref.caseId,item);
    return false;
  }) || refs.some(ref=>ref.imageIds?.some(id=>!allowed.get(ref.caseId)?.images.some(i=>i.imageId===id)));
  const citations=invalid?[]:refs.map(ref=>{
    const item=allowed.get(ref.caseId)!;
    return ref.imageIds ? {...item,claims:claimsForImages(item,ref.imageIds)} : item;
  });
  const outcome: InspirationChatState['outcome'] = row.status!=='SUCCEEDED' ? undefined
    : invalid ? 'unavailable'
    : citations.length && row.answer?.trim() ? 'answered'
    : !refs.length && !row.model && (row.answer===NO_MATCH_ANSWER || row.answer===legacyNoMatch) ? 'no_match'
    : 'unknown';
  const answer = invalid ? '引用内容已撤回、更新或不再允许分析，请重新检索。'
    : outcome==='no_match' ? NO_MATCH_ANSWER : outcome==='unknown' ? '这条历史回答缺少可核实的引用。' : row.answer;
  return {sourceLibrary:sourceLibrary(library),id:row.id,conversationId:row.conversationId,status:row.status,outcome,question:row.question,answer,citations,error:row.error,createdAt:row.createdAt.toISOString()};
}
function chatLimit(raw:string|undefined, fallback:number) {
  const n=Number(raw);
  return Number.isInteger(n)&&n>=1&&n<=10000?n:fallback;
}
/** Counts accepted requests, including in-flight and no-match turns. Replays never create a second row. */
export async function chatQuota(ownerId:string,userId:string,db:Prisma.TransactionClient=prisma,now=new Date()):Promise<InspirationChatQuota> {
  const tenantLimit=chatLimit(process.env.INSPIRATION_DAILY_CHAT_LIMIT,100);
  const userLimit=chatLimit(process.env.INSPIRATION_DAILY_USER_CHAT_LIMIT,tenantLimit);
  const start=new Date(now);
  start.setUTCHours(0,0,0,0);
  const reset=new Date(start.getTime()+86400000);
  const where={workspace:{ownerId},createdAt:{gte:start,lt:reset}};
  const [tenant,user]=await Promise.all([
    db.inspirationChat.count({where}),
    db.inspirationChat.count({where:{...where,userId}}),
  ]);
  return {tenantLimit,userLimit,tenantRemaining:Math.max(0,tenantLimit-tenant),
    userRemaining:Math.max(0,userLimit-user),resetAt:reset.toISOString()};
}
type ChatInput={libraryId?:string;requestId:string;question:string;conversationId?:string;caseIds?:string[];selectedImages?:Array<{caseId:string;imageId:string;revision:number;libraryId?:string}>};
function sameInput(row:{libraryId?:string;question:string;conversationId:string;caseIds:unknown;selectedImages?:unknown},input:ChatInput) {
  // PostgreSQL JSONB reorders object fields. Preserve array order and every
  // reference value, while allowing an identical request to retrieve its job.
  return (!input.libraryId||row.libraryId===input.libraryId) && row.question===input.question &&
    (!input.conversationId || input.conversationId===row.conversationId) &&
    isDeepStrictEqual(row.caseIds,input.caseIds??[]) && isDeepStrictEqual(row.selectedImages??[],input.selectedImages??[]);
}
export async function createChat(workspaceId:string,userId:string,input:ChatInput) {
  if(new Set([...(input.caseIds??[]),...(input.selectedImages??[]).map(i=>i.caseId)]).size>8)throw new ApiException(422,'每轮最多选择 8 个案例。');
  const same=await prisma.inspirationChat.findUnique({where:{workspaceId_userId_requestId:{workspaceId,userId,requestId:input.requestId}}});
  if(same) { if(!sameInput(same,input)) throw new ApiException(409,'请求标识已被其他内容使用。'); return same; }
  if(input.selectedImages?.length)await requireOmniImages();
  const conversationId=input.conversationId ?? crypto.randomUUID();
  const previous=input.conversationId?await prisma.inspirationChat.findFirst({where:{workspaceId,userId,conversationId},select:{libraryId:true}}):null;
  if(input.conversationId&&!previous)throw new ApiException(404,'对话不存在。');
  if(previous&&input.libraryId&&input.libraryId!==previous.libraryId)throw new ApiException(409,'当前对话已绑定其他灵感库，请开启新对话。');
  const library=await resolveLibrary(workspaceId,previous?.libraryId||input.libraryId);
  for(const id of input.caseIds ?? []) await getCase(workspaceId,id,undefined,library.id);
  for(const image of input.selectedImages ?? []) {if(image.libraryId&&image.libraryId!==library.id)throw new ApiException(409,'选定图片来自其他灵感库。');const c=(await getCase(workspaceId,image.caseId,image.revision,library.id)).case;if(!c.analysisAllowed || !c.images.some(i=>i.imageId===image.imageId))throw new ApiException(403,'选定图片不可用于外部模型分析。');}
  if(new Set((input.selectedImages ?? []).map(i=>`${i.caseId}:${i.imageId}`)).size!==(input.selectedImages ?? []).length)throw new ApiException(422,'请勿重复选择同一图片。');
  const owner=await prisma.brandWorkspace.findUniqueOrThrow({where:{id:workspaceId},select:{ownerId:true}});
  return prisma.$transaction(async tx=>{
    await ensureLibrary(tx,library);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`inspiration-budget:${owner.ownerId}`}))`;
    const existing=await tx.inspirationChat.findUnique({where:{workspaceId_userId_requestId:{workspaceId,userId,requestId:input.requestId}}});
    if(existing) {if(!sameInput(existing,input))throw new ApiException(409,'请求标识已被其他内容使用。');return existing;}
    if(input.selectedImages?.length)await requireOmniImages(tx);
    const createdAt=new Date();
    const quota=await chatQuota(owner.ownerId,userId,tx,createdAt);
    if(!quota.tenantRemaining || !quota.userRemaining) {
      const next=new Date(quota.resetAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
      throw new ApiException(429,`今日${!quota.tenantRemaining?'公司':'个人'}灵感问答额度已用完。个人剩余 ${quota.userRemaining} 次，公司剩余 ${quota.tenantRemaining} 次。北京时间 ${next} 重置。`);
    }
    if(await tx.inspirationChat.count({where:{workspaceId,userId,conversationId,status:{in:['PENDING','RUNNING']},expiresAt:{gt:new Date()}}})) throw new ApiException(409,'本轮回答尚未完成，请稍后继续。');
    const expiresAt=new Date(Date.now()+6*60000);
    const row=await tx.inspirationChat.create({data:{workspaceId,userId,libraryId:library.id,requestId:input.requestId,conversationId,question:input.question,caseIds:input.caseIds ?? [],selectedImages:input.selectedImages ?? [],createdAt,expiresAt}});
    await tx.inspirationLibraryTask.create({data:{id:row.id,workspaceId,inspirationLibraryId:library.id,kind:'INSPIRATION_CHAT',expiresAt,inputJson:{userId,conversationId}}});return row;
  });
}
