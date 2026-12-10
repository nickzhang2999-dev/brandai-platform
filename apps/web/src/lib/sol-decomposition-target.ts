import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { prisma, type Prisma } from "@brandai/db";
import { StudioWorkflowTarget } from "@brandai/contracts";
import { z } from "zod";
import { ApiException } from "./api-exception";
import { authorize, V2AccessError } from "./deepflare-v2/service";
import { decodeOwnedCanvas } from "./owned-canvas-codec";
import type { OwnedCanvasItem } from "./owned-canvas-model";
import { getSceneFlags } from "./owned-canvas-operations";
import { SolDecompositionTarget } from "./sol-decomposition-identity";
import { inspectSolPublishedLayer, lockStudioLayerAsset, lockStudioLayerGeneration, readStudioLayerAsset } from "./studio-decomposition";
import { readArtifactImageBytes } from "./studio-generation-artifacts-image";
import { studioBrandObjectKey } from "./studio-brand-materials-trust";

export { SolDecompositionTarget };
type Db = Prisma.TransactionClient;
type Scope = { workspaceId: string; projectId: string; userId: string };
type Target = z.infer<typeof StudioWorkflowTarget>;
type AssetFile = { id:string; storageKey:string; url:string; sizeBytes:number; mimeType:string };
type Resolved = { target:SolDecompositionTarget; asset:AssetFile };
const changed = () => new ApiException(409, "指定图层、归档版本或所属项目已变化，请重新选择。");
const official = /^sdl_([A-Za-z0-9_-]+)_([0-9])$/;
const slot = /^shape:layer-[a-f0-9]{64}-[0-9]$/;
const rawUrl = (ws:string,assetId:string) => "/api/workspaces/"+encodeURIComponent(ws)+"/assets/"+encodeURIComponent(assetId)+"/raw";
const digest = (data:string|Buffer) => createHash("sha256").update(data).digest("hex");
const same = (a:SolDecompositionTarget,b:SolDecompositionTarget) => JSON.stringify(SolDecompositionTarget.parse(a))===JSON.stringify(SolDecompositionTarget.parse(b));
function isLayerCandidate(item:OwnedCanvasItem|undefined){
  if(!item || item.kind!=="image")return false;
  const raw=/^\/api\/workspaces\/[A-Za-z0-9_-]+\/assets\/([A-Za-z0-9_-]+)\/raw$/.exec(item.url??"");
  return !!(item.assetId && official.test(item.assetId) && raw?.[1]===item.assetId) ||
    slot.test(item.id) || slot.test(item.sourceShapeId??"");
}
/** Canvas review reads the archived file of a visible object, including when locked. */
export async function readSolDecompositionRender(scope:Scope,item:OwnedCanvasItem,signal:AbortSignal) {
  if(!isLayerCandidate(item) || !item.assetId || !item.assetSha256 || item.url!==rawUrl(scope.workspaceId,item.assetId))
    throw changed();
  await access(prisma,scope,false,false);
  const {target}=await archive(prisma,scope,item.id,item.assetId,item.assetSha256,false,new Set());
  if(item.versionId && item.versionId!==target.generationVersionId)throw changed();
  return readSolDecompositionArchive(scope,target,signal);
}

export const isSolDecompositionItem = isLayerCandidate;
/** Routing hint only. Canvas metadata can never authorize access to an archived file. */
export async function isSolDecompositionShape(canvas:string,shapeId:string) {
  if(!canvas)return false;
  try {
    const doc=await decodeOwnedCanvas(canvas);
    return isLayerCandidate(doc.items.find(item=>item.id===shapeId));
  } catch {
    return slot.test(shapeId);
  }
}
async function access(db:Db,scope:Scope,write:boolean,lock:boolean){
  if(lock){
    const {userId,workspaceId,projectId}=scope;
    await db.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR SHARE`;
    await db.$queryRaw`SELECT p.id FROM "Project" p JOIN "BrandWorkspace" w ON w.id=p."workspaceId"
      WHERE p.id=${projectId} AND w.id=${workspaceId} FOR SHARE OF p,w`;
    await db.$queryRaw`SELECT "userId" FROM "Membership" WHERE "userId"=${userId} AND "workspaceId"=${workspaceId} FOR SHARE`;
  }
  try { await authorize(db,scope,scope.userId,write); }
  catch(error){ if(error instanceof V2AccessError)throw new ApiException(error.status,error.message); throw error; }
}
const editSnapshot=z.object({shapeId:z.string(),assetId:z.string(),sha256:z.string(),width:z.number(),height:z.number(),decomposition:SolDecompositionTarget});
const revisionJob=z.object({studioEdit:editSnapshot,solKnowledgeBriefId:z.string().regex(/^spb_[a-f0-9]{64}$/),solPilotBindingId:z.string().min(1)});
/** Follow only server-authored, pixel-verified revisions back to the original published PNG. */
async function archive(db:Db,scope:Scope,shapeId:string,assetId:string,sha:string,lock:boolean,seen:Set<string>):Promise<Resolved>{
  if(seen.has(assetId) || seen.size>=12)throw changed();
  seen.add(assetId);
  const {workspaceId:ws,projectId}=scope;
  if(lock)await lockStudioLayerAsset(db,ws,projectId,assetId);
  const asset=await db.asset.findFirst({where:{id:assetId,workspaceId:ws,deprecatedAt:null,
    projectLinks:{some:{projectId,project:{workspaceId:ws}}}},select:{id:true,url:true,storageKey:true,mimeType:true,sizeBytes:true,
      libraryKind:true,generationVersionId:true,availableForGeneration:true}});
  if(!asset?.storageKey || asset.mimeType!=="image/png" || !asset.sizeBytes || asset.libraryKind!=="GENERATED")throw changed();
  const file={id:asset.id,url:asset.url,storageKey:asset.storageKey,mimeType:asset.mimeType,sizeBytes:asset.sizeBytes};
  const original=official.exec(asset.id);
  if(original){
    if(asset.generationVersionId || asset.url!==rawUrl(ws,asset.id))throw changed();
    const order=Number(original[2]),requestId=original[1]!;
    const {layer,...source}=await inspectSolPublishedLayer(db,ws,projectId,requestId,order,file,sha,lock);
    return {asset:file,target:SolDecompositionTarget.parse({decompositionRequestId:requestId,order,shapeId,assetId,assetSha256:sha,
      width:layer.width,height:layer.height,sizeBytes:layer.sizeBytes,...source,
      fileVersion:digest(JSON.stringify([ws,projectId,requestId,order,asset.id,asset.storageKey,sha]))})};
  }
  if(!asset.availableForGeneration || !asset.generationVersionId || !studioBrandObjectKey(asset.storageKey,ws))throw changed();
  if(lock)await lockStudioLayerGeneration(db,ws,assetId);
  const material=await db.studioGeneratedMaterial.findFirst({where:{workspaceId:ws,projectId,assetId,sha256:sha,
    versionId:asset.generationVersionId,status:"SUCCEEDED"},select:{versionId:true,requestId:true,outputId:true,userId:true,
    width:true,height:true,sizeBytes:true,mimeType:true,objectKey:true,version:{select:{generationId:true,width:true,height:true,imageUrl:true,
      generation:{select:{workspaceId:true,projectId:true}},params:true}},output:{select:{workspaceId:true,projectId:true,requestId:true}},
    request:{select:{id:true,userId:true,workspaceId:true,projectId:true,status:true,generationId:true,jobData:true,_count:{select:{outputs:true}}}}}});
  const version=material?.version, request=material?.request;
  if(!material || !version || !request || material.objectKey!==asset.storageKey || material.sizeBytes!==asset.sizeBytes ||
    material.mimeType!==asset.mimeType || version.imageUrl!==asset.url || version.width!==material.width || version.height!==material.height ||
    version.generation.workspaceId!==ws || version.generation.projectId!==projectId || request.workspaceId!==ws || request.projectId!==projectId ||
    request.id!==material.requestId || request.status!=="SUCCEEDED" || request._count.outputs!==1 || request.userId!==material.userId ||
    request.generationId!==version.generationId || material.output.workspaceId!==ws || material.output.projectId!==projectId ||
    material.output.requestId!==request.id || !z.object({solLayerAlphaVerified:z.literal(true)}).safeParse(version.params).success)throw changed();
  const job=revisionJob.safeParse(request.jobData);
  if(!job.success)throw changed();
  const edit=job.data.studioEdit, prior=edit.decomposition;
  if(edit.shapeId!==prior.shapeId || edit.assetId!==prior.assetId || edit.sha256!==prior.assetSha256 ||
    edit.width!==prior.width || edit.height!==prior.height || prior.width!==material.width || prior.height!==material.height)throw changed();
  const previous=await archive(db,scope,prior.shapeId,prior.assetId,prior.assetSha256,lock,seen);
  if(!same(previous.target,prior))throw changed();
  return {asset:file,target:SolDecompositionTarget.parse({...prior,shapeId,assetId,assetSha256:sha,sizeBytes:file.sizeBytes,
    generationVersionId:asset.generationVersionId,fileVersion:digest(JSON.stringify([ws,projectId,previous.target.fileVersion,
      material.requestId,material.outputId,material.versionId,asset.id,asset.storageKey,sha]))})};
}
async function selected(db:Db,scope:Scope,raw:Target,options:{documentRevision?:number;expected?:SolDecompositionTarget}){
  await access(db,scope,true,false);
  const target=StudioWorkflowTarget.parse(raw);
  const document=await db.editorDocument.findFirst({where:{projectId:scope.projectId,workspaceId:scope.workspaceId},select:{revision:true,canvas:true}});
  if(!document || (options.documentRevision!==undefined && options.documentRevision!==document.revision))throw changed();
  const scene=await decodeOwnedCanvas(document.canvas);
  const item=scene.items.find(item=>item.id===target.shapeId);
  if(!item || item.kind!=="image")throw changed();
  if(!isLayerCandidate(item) && !options.expected)return null;
  const flags=getSceneFlags(scene.items).get(item.id);
  if(scene.warnings.length || !flags || flags.hidden || flags.locked || !item.assetId || item.assetSha256!==target.assetSha256 ||
    item.url!==rawUrl(scope.workspaceId,item.assetId))throw changed();
  const resolved=await archive(db,scope,item.id,item.assetId,target.assetSha256,false,new Set());
  if((item.versionId && item.versionId!==resolved.target.generationVersionId) || (options.expected && !same(resolved.target,options.expected)))throw changed();
  return resolved;
}
export async function resolveSolDecompositionTarget(db:Db,scope:Scope,target:Target,options:{documentRevision?:number;expected?:SolDecompositionTarget}={}){
  return (await selected(db,scope,target,options))?.target??null;
}
async function history(db:Db,scope:Scope,raw:SolDecompositionTarget,lock:boolean){
  const expected=SolDecompositionTarget.parse(raw);
  await access(db,scope,false,lock);
  const resolved=await archive(db,scope,expected.shapeId,expected.assetId,expected.assetSha256,lock,new Set());
  if(!same(resolved.target,expected))throw changed();
  return resolved;
}
export async function inspectSolDecompositionArchive(db:Db,scope:Scope,expected:SolDecompositionTarget,lock=false):Promise<void>{
  await history(db,scope,expected,lock);
}

function verifyPng(body:Buffer,target:SolDecompositionTarget){
  const invalid=()=>new ApiException(422,"图层 PNG 的尺寸、透明通道或文件校验不符。");
  if(body.length!==target.sizeBytes || digest(body)!==target.assetSha256 || body.length<45 ||
    !body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || body.readUInt32BE(8)!==13 ||
    body.toString("ascii",12,16)!=="IHDR" || body.readUInt32BE(16)!==target.width || body.readUInt32BE(20)!==target.height ||
    body[24]!==8 || body[25]!==6)throw invalid();
  let pos=8,sawData=false;
  while(pos+12<=body.length){
    const length=body.readUInt32BE(pos),end=pos+8+length,type=body.toString("ascii",pos+4,pos+8);
    if(end+4>body.length || crc32(body.subarray(pos+4,end))!==body.readUInt32BE(end))throw invalid();
    if(type==="IDAT" && length)sawData=true;
    if(type==="IEND"){ if(length===0 && end+4===body.length && sawData)return; throw invalid(); }
    pos=end+4;
  }
  throw invalid();
}
async function read(scope:Scope,expected:SolDecompositionTarget,signal:AbortSignal,live:boolean){
  signal.throwIfAborted();
  const fetchRecord=async(db:Db)=>{
    const resolved=live ? await selected(db,scope,{shapeId:expected.shapeId,assetSha256:expected.assetSha256},{expected}) : await history(db,scope,expected,false);
    if(!resolved)throw changed();
    return resolved;
  };
  const {asset,target}=await prisma.$transaction(fetchRecord);
  const body=target.generationVersionId ? await readArtifactImageBytes({imageUrl:asset.url,objectKey:asset.storageKey},signal)
    : await readStudioLayerAsset(scope.workspaceId,asset,signal);
  verifyPng(body,target);
  await prisma.$transaction(fetchRecord);
  signal.throwIfAborted();
  return body;
}
export function readSolDecompositionTarget(scope:Scope,expected:SolDecompositionTarget,signal:AbortSignal):Promise<Buffer>{
  return read(scope,expected,signal,true);
}
export function readSolDecompositionArchive(scope:Scope,expected:SolDecompositionTarget,signal:AbortSignal):Promise<Buffer>{
  return read(scope,expected,signal,false);
}
