import {createHash} from "node:crypto";
import {Readable} from "node:stream";
import sharp from "sharp";
import {beforeAll,beforeEach,expect,it,vi} from "vitest";
import {encodeOwnedCanvas} from "../src/lib/owned-canvas-codec";
import {emptyOwnedDocument,type OwnedCanvasItem} from "../src/lib/owned-canvas-model";
import {encryptStudioBase} from "../src/lib/studio-generation-base";
import {isSolDecompositionShape,resolveSolDecompositionTarget,readSolDecompositionTarget,
  readSolDecompositionArchive,inspectSolDecompositionArchive,type SolDecompositionTarget} from "../src/lib/sol-decomposition-target";

const f=vi.hoisted(()=>({find:vi.fn(),user:vi.fn(),project:vi.fn(),doc:vi.fn(),decomp:vi.fn(),upload:vi.fn(),
  generated:vi.fn(),sql:vi.fn(),object:vi.fn(),readOutput:vi.fn(),transact:vi.fn()}));
vi.mock("../src/auth",()=>({auth:vi.fn()}));
vi.mock("@brandai/db",async load=>({...await load<object>(),prisma:{studioDecompositionRequest:{findUnique:f.decomp},$transaction:f.transact}}));
vi.mock("../src/lib/s3",async load=>({...await load<object>(),getObjectStream:f.object}));
vi.mock("../src/lib/studio-generation-artifacts-image",async load=>({...await load<object>(),readArtifactImageBytes:f.readOutput}));
const db={asset:{findFirst:f.find},user:{findUnique:f.user},project:{findFirst:f.project},editorDocument:{findFirst:f.doc},
  studioDecompositionRequest:{findFirst:f.decomp},studioGeneratedMaterial:{findFirst:f.generated},studioMaterialUpload:{findFirst:f.upload},
  studioBrandMaterialReceipt:{findUnique:async()=>null},$queryRaw:f.sql};
const tx=db as never;
const scope={workspaceId:"w",projectId:"p",userId:"author"},requestId="decompose-1",id="sdl_"+requestId+"_1";
const shape="shape:copy",sourceSha="f".repeat(64),raw=(asset:string)=>"/api/workspaces/w/assets/"+asset+"/raw";
const digest=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
let png:Buffer, output:Buffer, stored:Buffer, sha:string, key:string, canvas:string;
let originalEnabled=true,member=true,versions=new Map<string,SolDecompositionTarget>();
const dims={width:12,height:9};
const parent=()=>({id:requestId,workspaceId:"w",projectId:"p",status:"SUCCEEDED",assetId:"source",assetSha256:sourceSha,sourceShapeId:"shape:original",
  sourceWidth:dims.width,sourceHeight:dims.height,sourceMimeType:"image/png",sourceObjectKey:"w/source.png",sourceSizeBytes:70,objectKeys:[key],
  publishedLayers:[{assetId:id,assetSha256:sha,order:1,url:raw(id),...dims,sizeBytes:stored.length,mimeType:"image/png",
    alphaBounds:{left:0,top:0,...dims},inkCoverage:0.5}]});
const shapeItem=(extra:Partial<OwnedCanvasItem>={}):OwnedCanvasItem=>({
  id:shape,kind:"image",x:0,y:0,w:12,h:9,rotation:0,opacity:1,parentId:"page:novart",assetId:id,assetSha256:sha,url:raw(id),...extra,
});
const save=(items:OwnedCanvasItem[])=>encodeOwnedCanvas({...emptyOwnedDocument(),items});
const resolve=(opts:{expected?:SolDecompositionTarget;documentRevision?:number}={})=>resolveSolDecompositionTarget(tx,scope,{shapeId:shape,assetSha256:sha},opts);
const selection=async()=>{ const value=await resolve(); if(!value)throw Error("missing selection");return value; };
beforeAll(async()=>{
  const make=(r:number)=>sharp({create:{...dims,channels:4,background:{r,g:13,b:35,alpha:0.55}}}).png().toBuffer();
  [png,output]=await Promise.all([make(110),make(93)]);
});
beforeEach(async()=>{
  vi.resetAllMocks();vi.stubEnv("SETTINGS_ENC_KEY","local-archive-fixture");
  stored=Buffer.from(png);sha=digest(stored);key="w/studio-layer-assets/p/"+requestId+"/archive-v1/1.bin";
  versions=new Map();originalEnabled=true;member=true;canvas=await save([shapeItem(),shapeItem({id:"shape:sibling"})]);
  f.transact.mockImplementation((fn:(db:unknown)=>unknown)=>fn(tx));
  f.user.mockResolvedValue({isActive:true});
  f.project.mockImplementation(async({where})=>where.id==="p"&&where.workspaceId==="w"&&member?{archivedAt:null,workspace:{ownerId:"author",memberships:[]}}:null);
  f.doc.mockImplementation(async({where})=>where.projectId==="p"&&where.workspaceId==="w"?{revision:5,canvas}:null);
  f.decomp.mockImplementation(async({where})=>where.id===requestId?parent():null);
  f.find.mockImplementation(async({where})=>{
    if(where.workspaceId!=="w" || where.projectLinks.some.projectId!=="p")return null;
    if(where.id==="source"&&originalEnabled)return {id:"source",workspaceId:"w",storageKey:"w/source.png",sizeBytes:70,mimeType:"image/png"};
    if(where.id===id)return {id,storageKey:key,url:raw(id),libraryKind:"GENERATED",mimeType:"image/png",sizeBytes:stored.length,generationVersionId:null,availableForGeneration:false};
    if(versions.has(where.id))return {id:where.id,storageKey:"w/studio-generated/p/out-"+where.id,url:raw(where.id),libraryKind:"GENERATED",mimeType:"image/png",
      sizeBytes:output.length,generationVersionId:"v-"+where.id,availableForGeneration:true};
    return null;
  });
  f.generated.mockImplementation(async({where})=>{
    const prior=versions.get(where.assetId);
    if(!prior)return null;
    const asset=where.assetId,req="edit-"+asset,outputId="out-"+asset,versionId="v-"+asset;
    if(where.sha256!==digest(output)||where.versionId!==versionId)return null;
    return {versionId,requestId:req,outputId,userId:"author",...dims,sizeBytes:output.length,mimeType:"image/png",
      objectKey:"w/studio-generated/p/"+outputId,version:{generationId:"g",...dims,imageUrl:raw(asset),generation:{workspaceId:"w",projectId:"p"},params:{solLayerAlphaVerified:true}},
      output:{workspaceId:"w",projectId:"p",requestId:req},request:{id:req,userId:"author",workspaceId:"w",projectId:"p",status:"SUCCEEDED",
        generationId:"g",_count:{outputs:1},jobData:{solPilotBindingId:"prior-paid",solKnowledgeBriefId:"spb_"+"a".repeat(64),
          studioEdit:{assetId:prior.assetId,shapeId:prior.shapeId,sha256:prior.assetSha256,...dims,decomposition:prior}}}};
  });
  f.upload.mockImplementation(async({where})=>where.assetId==="source"&&where.sha256===sourceSha?{...dims,sizeBytes:70,mimeType:"image/png",objectKey:"w/source.png"}:null);
  f.sql.mockResolvedValue([{id:"ok"}]);
  f.object.mockImplementation(async()=>{
    const bytes=encryptStudioBase(stored,{workspaceId:"w",projectId:"p",outputId:requestId+"_1"});
    return {contentLength:bytes.length,body:Readable.from([bytes])};
  });
  f.readOutput.mockResolvedValue(output);
});
it("binds the explicit copy, decrypts the published PNG and pins the exact archive edition without promoting the asset",async()=>{
  expect(await isSolDecompositionShape(canvas,shape)).toBe(true);
  expect(await isSolDecompositionShape(await save([shapeItem({assetId:"ordinary",url:raw("ordinary")})]),shape)).toBe(false);
  const receipt=await selection();
  expect(receipt).toMatchObject({decompositionRequestId:requestId,order:1,assetId:id,assetSha256:sha,shapeId:shape,sourceSha256:sourceSha});
  await expect(readSolDecompositionTarget(scope,receipt,new AbortController().signal)).resolves.toEqual(png);
  await expect(resolveSolDecompositionTarget(tx,scope,{shapeId:"shape:sibling",assetSha256:sha},{expected:receipt})).rejects.toMatchObject({status:409});
  await inspectSolDecompositionArchive(tx,scope,receipt,true);
  expect(f.sql.mock.calls.map(([sql])=>sql.join(" ")).join(" ")).toContain('FOR SHARE');
  key=key.replace("archive-v1","archive-v2");
  await expect(resolve({expected:receipt})).rejects.toMatchObject({status:409});
});
it.each(["wrong-project","wrong-hash","old-revision","hidden-frame","locked-frame","revoked-original","revoked-user","wrong-file"])("rejects %s before reading any model input bytes",async mode=>{
  const receipt=await selection();
  if(mode==="revoked-original")originalEnabled=false;
  if(mode==="revoked-user")member=false;
  if(mode==="wrong-file")key=key.replace("/1.bin","/0.bin");
  if(mode==="hidden-frame"||mode==="locked-frame")canvas=await save([shapeItem({frameId:"shape:frame"}),{id:"shape:frame",kind:"frame",x:0,y:0,w:30,h:20,
    rotation:0,opacity:1,parentId:"page:novart",hidden:mode==="hidden-frame",locked:mode==="locked-frame"}]);
  const result=mode==="wrong-project"?inspectSolDecompositionArchive(tx,{...scope,projectId:"other"},receipt):
    mode==="wrong-hash"?inspectSolDecompositionArchive(tx,scope,{...receipt,assetSha256:"0".repeat(64)}):
    mode==="old-revision"?resolve({expected:receipt,documentRevision:4}):readSolDecompositionTarget(scope,receipt,new AbortController().signal);
  await expect(result).rejects.toThrow();expect(f.object).not.toHaveBeenCalled();expect(f.readOutput).not.toHaveBeenCalled();
});
it("checks PNG CRC even when the encrypted bytes and claimed SHA agree",async()=>{
  stored[29]=stored[29]!^1;sha=digest(stored);canvas=await save([shapeItem()]);
  const receipt=await selection();
  await expect(readSolDecompositionTarget(scope,receipt,new AbortController().signal)).rejects.toMatchObject({status:422});
});
it("follows two attested edit versions to the same layer; the old archive remains readable after the slot changes",async()=>{
  const receipt=await selection();
  let current=receipt;
  const slot="shape:layer-"+"3".repeat(64)+"-1";
  for(const asset of ["rev-one","rev-two"]){
    versions.set(asset,current);
    canvas=await save([shapeItem({id:slot,assetId:asset,assetSha256:digest(output),url:raw(asset),versionId:"v-"+asset})]);
    expect(await isSolDecompositionShape(canvas,slot)).toBe(true);
    const next=await resolveSolDecompositionTarget(tx,scope,{shapeId:slot,assetSha256:digest(output)});
    expect(next).toMatchObject({decompositionRequestId:requestId,order:1,assetId:asset,generationVersionId:"v-"+asset,sourceAssetId:"source"});
    current=next!;
  }
  await expect(readSolDecompositionTarget(scope,current,new AbortController().signal)).resolves.toEqual(output);
  await expect(readSolDecompositionArchive(scope,receipt,new AbortController().signal)).resolves.toEqual(png);
  versions.delete("rev-one");
  await expect(inspectSolDecompositionArchive(tx,scope,current)).rejects.toMatchObject({status:409});
});
it("does not treat an ordinary replacement on a known layer slot as a verified revision",async()=>{
  const slot="shape:layer-"+"3".repeat(64)+"-1";
  canvas=await save([shapeItem({id:slot,assetId:"ordinary",url:raw("ordinary")})]);
  expect(await isSolDecompositionShape(canvas,slot)).toBe(true);
  await expect(resolveSolDecompositionTarget(tx,scope,{shapeId:slot,assetSha256:sha})).rejects.toMatchObject({status:409});
});
