import {createHash,randomUUID} from "node:crypto";
import {Readable} from "node:stream";
import {prisma} from "@brandai/db";
import sharp from "sharp";
import {it,expect,vi} from "vitest";
import {encodeOwnedCanvas} from "../src/lib/owned-canvas-codec";
import {emptyOwnedDocument} from "../src/lib/owned-canvas-model";
import {encryptStudioBase} from "../src/lib/studio-generation-base";
import {readSolDecompositionArchive,resolveSolDecompositionTarget,inspectSolDecompositionArchive} from "../src/lib/sol-decomposition-target";

const {read}=vi.hoisted(()=>({read:vi.fn()}));
vi.mock("../src/auth",()=>({auth:vi.fn()}));
vi.mock("../src/lib/s3",async load=>({...await load<object>(),getObjectStream:read}));

const database=process.env.SOL_AGENT_TEST_DB;
it.skipIf(!database)("locks the original upload, its published layer and project links until the verified archive transaction commits",async()=>{
  if(database!==process.env.DATABASE_URL || new URL(database!).hostname!=="127.0.0.1" || new URL(database!).pathname!=="/sol_agent_test")throw Error("isolated DB required");
  const userId=randomUUID(),workspaceId=randomUUID(),projectId=randomUUID(),source=randomUUID(),requestId=randomUUID();
  const id="sdl_"+requestId+"_1",scope={workspaceId,projectId,userId},raw=(asset:string)=>"/api/workspaces/"+workspaceId+"/assets/"+asset+"/raw";
  const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
  const body=await sharp({create:{width:16,height:12,channels:4,background:{r:132,g:134,b:55,alpha:0.45}}}).png().toBuffer();
  const digest=sha(body),key=workspaceId+"/studio-layer-assets/"+projectId+"/"+requestId+"/"+randomUUID()+"/1.bin",sourceKey=workspaceId+"/source.png";
  const shapeId="shape:layer-copy",expiry=new Date(Date.now()+30000);
  vi.stubEnv("SETTINGS_ENC_KEY","local-layer-integration-fixture");
  try{
    await prisma.user.create({data:{id:userId,email:userId+"@example.invalid"}});
    await prisma.brandWorkspace.create({data:{id:workspaceId,name:"单层集成测试",ownerId:userId}});
    await prisma.project.create({data:{id:projectId,workspaceId,name:"试验画布"}});
    const common={workspaceId,category:"OTHER" as const,fileName:"synthetic.png",mimeType:"image/png",sizeBytes:body.length};
    await prisma.asset.createMany({data:[{...common,id:source,url:raw(source),storageKey:sourceKey},
      {...common,id,libraryKind:"GENERATED",url:raw(id),storageKey:key,availableForGeneration:false}]});
    await prisma.projectAsset.createMany({data:[id,source].map(assetId=>({projectId,assetId,kind:"MATERIAL"}))});
    const upload=await prisma.asyncTask.create({data:{workspaceId,kind:"STUDIO_UPLOAD",status:"SUCCEEDED"}});
    await prisma.studioMaterialUpload.create({data:{taskId:upload.id,workspaceId,projectId,userId,mutationId:randomUUID(),assetId:source,fileName:"source.png",
      sha256:digest,objectKey:sourceKey,width:16,height:12,mimeType:"image/png",sizeBytes:body.length,expiresAt:expiry}});
    const layer={order:1,assetId:id,assetSha256:digest,width:16,height:12,sizeBytes:body.length,url:raw(id),mimeType:"image/png",
      alphaBounds:{left:0,top:0,width:16,height:12},inkCoverage:1};
    await prisma.studioDecompositionRequest.create({data:{id:requestId,workspaceId,userId,projectId,mutationId:randomUUID(),payloadHash:digest,
      sourceShapeId:"shape:source",assetId:source,assetSha256:digest,documentRevision:1,layerCount:2,sourceWidth:16,sourceHeight:12,
      sourceObjectKey:sourceKey,sourceMimeType:"image/png",sourceSizeBytes:body.length,status:"SUCCEEDED",expiresAt:expiry,
      publishedLayers:[layer],objectKeys:[key]}});
    const scene=emptyOwnedDocument();scene.items.push({kind:"image",id:shapeId,assetId:id,assetSha256:digest,url:raw(id),parentId:scene.pageId,
      x:1,y:2,w:16,h:12,opacity:1,rotation:0});
    await prisma.editorDocument.create({data:{projectId,workspaceId,updatedById:userId,canvas:await encodeOwnedCanvas(scene),checksum:digest,mutationId:randomUUID()}});
    const selected=await prisma.$transaction(tx=>resolveSolDecompositionTarget(tx,scope,{shapeId,assetSha256:digest},{documentRevision:1}));
    if(!selected)throw Error("missing published layer");
    read.mockImplementation(async()=>{
      const encrypted=encryptStudioBase(body,{workspaceId,projectId,outputId:requestId+"_1"});
      return {contentLength:encrypted.length,body:Readable.from([encrypted])};
    });
    await expect(readSolDecompositionArchive(scope,selected,new AbortController().signal)).resolves.toEqual(body);
    await prisma.$transaction(async tx=>{
      await inspectSolDecompositionArchive(tx,scope,selected,true);
      await expect(prisma.$transaction(async changer=>{
        await changer.$queryRaw`SELECT set_config('lock_timeout', '150ms', true)`;
        await changer.$executeRaw`UPDATE "Asset" SET "availableForGeneration"=FALSE WHERE id=${source}`;
      })).rejects.toMatchObject({code:"P2010",meta:{code:"55P03"}});
    });
    await prisma.asset.update({where:{id:source},data:{availableForGeneration:false}});
    await expect(prisma.$transaction(tx=>inspectSolDecompositionArchive(tx,scope,selected,true))).rejects.toMatchObject({status:404});
    expect(read).toHaveBeenCalledTimes(1);
  }finally{
    await prisma.studioDecompositionRequest.deleteMany({where:{workspaceId,id:requestId}});
    await prisma.asyncTask.deleteMany({where:{workspaceId}});
    await prisma.brandWorkspace.deleteMany({where:{id:workspaceId}});
    await prisma.user.deleteMany({where:{id:userId}});
    vi.unstubAllEnvs();
  }
},20000);
