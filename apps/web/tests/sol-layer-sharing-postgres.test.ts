import {createHash,randomUUID} from "node:crypto";
import {Readable} from "node:stream";
import {prisma} from "@brandai/db";
import sharp from "sharp";
import {it,expect,vi} from "vitest";
import {encodeOwnedCanvas} from "@/lib/owned-canvas-codec";
import {emptyOwnedDocument} from "@/lib/owned-canvas-model";
import {encryptStudioBase} from "@/lib/studio-generation-base";
import {resolveSolDecompositionTarget} from "@/lib/sol-decomposition-target";

const {read,session}=vi.hoisted(()=>({read:vi.fn(),session:vi.fn()}));
vi.mock("@/auth",()=>({auth:session}));
vi.mock("@/lib/s3",async load=>({...await load<object>(),getObjectStream:read}));

vi.mock("@/lib/queue",()=>({connection:{},queuePrefix:"local-only",enqueueImagePreview:vi.fn()}));
import {GET as rawGet} from "@/app/api/workspaces/[wsId]/assets/[assetId]/raw/route";
import {GET as solGet} from "@/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route";
import { readStudioGeneration } from "@/lib/studio-generation";

const database=process.env.SOL_AGENT_TEST_DB;
it.skipIf(!database)("checks the private Sol review, shared image and action after original grant changes",async()=>{
  if(database!==process.env.DATABASE_URL || new URL(database!).hostname!=="127.0.0.1" || new URL(database!).pathname!=="/sol_agent_test")throw Error("isolated DB required");
  const userId=randomUUID(),workspaceId=randomUUID(),projectId=randomUUID(),source=randomUUID(),requestId=randomUUID();
  const id="sdl_"+requestId+"_1",scope={workspaceId,projectId,userId},raw=(asset:string)=>"/api/workspaces/"+workspaceId+"/assets/"+asset+"/raw";
  const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
  const body=await sharp({create:{width:64,height:48,channels:4,background:{r:132,g:134,b:55,alpha:0.45}}}).png().toBuffer();
  const digest=sha(body),key=workspaceId+"/studio-layer-assets/"+projectId+"/"+requestId+"/"+randomUUID()+"/1.bin",sourceKey=workspaceId+"/source.png";
  const shapeId="shape:layer-copy",expiry=new Date(Date.now()+30000);
  vi.stubEnv("SETTINGS_ENC_KEY","local-layer-integration-fixture");
  const guest=randomUUID();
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
      sha256:digest,objectKey:sourceKey,width:64,height:48,mimeType:"image/png",sizeBytes:body.length,expiresAt:expiry}});
    const layer={order:1,assetId:id,assetSha256:digest,width:64,height:48,sizeBytes:body.length,url:raw(id),mimeType:"image/png",
      alphaBounds:{left:0,top:0,width:64,height:48},inkCoverage:1};
    await prisma.studioDecompositionRequest.create({data:{id:requestId,workspaceId,userId,projectId,mutationId:randomUUID(),payloadHash:digest,
      sourceShapeId:"shape:source",assetId:source,assetSha256:digest,documentRevision:1,layerCount:2,sourceWidth:64,sourceHeight:48,
      sourceObjectKey:sourceKey,sourceMimeType:"image/png",sourceSizeBytes:body.length,status:"SUCCEEDED",expiresAt:expiry,
      publishedLayers:[layer],objectKeys:[key]}});
    const scene=emptyOwnedDocument();scene.items.push({kind:"image",id:shapeId,assetId:id,assetSha256:digest,url:raw(id),parentId:scene.pageId,
      x:1,y:2,w:64,h:48,opacity:1,rotation:0});
    await prisma.editorDocument.create({data:{projectId,workspaceId,updatedById:userId,canvas:await encodeOwnedCanvas(scene),checksum:digest,mutationId:randomUUID()}});
    const selected=await prisma.$transaction(tx=>resolveSolDecompositionTarget(tx,scope,{shapeId,assetSha256:digest},{documentRevision:1}));
    if(!selected)throw Error("missing published layer");
    const generatedId=randomUUID(),versionId=randomUUID(),outputId=randomUUID(),editId="sgr_"+randomUUID().replaceAll("-","");
    const derivative=await sharp({create:{width:64,height:48,channels:4,background:{r:102,g:73,b:55,alpha:0.45}}}).png().toBuffer();
    const generatedKey=workspaceId+"/studio-generated/"+projectId+"/"+outputId+"/"+sha(derivative);
    const generation=await prisma.generation.create({data:{workspaceId,projectId,status:"SUCCEEDED",sceneType:"SCENE",scene:"",sellingPoint:"fixture"}});
    const version=await prisma.generationVersion.create({data:{id:versionId,generationId:generation.id,width:64,height:48,imageUrl:raw(generatedId),params:{solLayerAlphaVerified:true}}});
    await prisma.asset.create({data:{...common,id:generatedId,libraryKind:"GENERATED",url:version.imageUrl,storageKey:generatedKey,sizeBytes:derivative.length,generationVersionId:version.id}});
    await prisma.projectAsset.create({data:{projectId,assetId:generatedId,kind:"MEMBER"}});
    await prisma.studioGenerationRequest.create({data:{id:editId,projectId,workspaceId,userId,generationId:generation.id,mutationId:randomUUID(),
      prompt:"fixture",sizeSelection:{},payloadHash:digest,contextHash:digest,workflowRevision:0,documentRevision:1,status:"SUCCEEDED",expiresAt:expiry,
      jobData:{studioEdit:{shapeId,sha256:digest,assetId:id,width:64,height:48,recipeHash:selected.fileVersion,decomposition:selected}}}});
    await prisma.studioGenerationOutput.create({data:{id:outputId,requestId:editId,projectId,workspaceId,expiresAt:expiry,widthHint:64,heightHint:48,index:0,params:{}}});
    await prisma.studioGeneratedMaterial.create({data:{outputId,requestId:editId,projectId,workspaceId,userId,status:"SUCCEEDED",
      objectKey:generatedKey,versionId:version.id,assetId:generatedId,width:64,height:48,sha256:sha(derivative),mimeType:"image/png",sizeBytes:derivative.length,expiresAt:expiry}});
    read.mockImplementation(async(objectKey:string)=>{
      if(objectKey===generatedKey) return {contentType:"image/png",contentLength:derivative.length,body:Readable.from([derivative])};
      expect(objectKey).toBe(key);
      const encrypted=encryptStudioBase(body,{workspaceId,projectId,outputId:requestId+"_1"});
      return {contentLength:encrypted.length,body:Readable.from([encrypted])};
    });
    vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",workspaceId);
    await prisma.user.create({data:{id:guest,email:guest+"@example.invalid"}});
    await prisma.membership.create({data:{userId:guest,workspaceId,role:"VIEWER"}});
    const workId="spb_"+sha(Buffer.from(randomUUID())), storedInput={userId,pilotBindingId:"local",planner:"dsh",assetId:id,layerTarget:selected,seenLayers:[selected],
      input:{mutationId:randomUUID(),documentRevision:1,contextRevision:1,target:{shapeId,assetSha256:digest},conversation:{message:"局部改色",access:"prepare-edit"}},
      facts:{product:"试验图层",brand:"试验",audience:"内部",goal:"改色",approvedCopy:"",visualRequirements:"",rules:[]}};
    await prisma.asyncTask.create({data:{id:workId,workspaceId,refId:projectId,kind:"SOL_POSTER_BRIEF_V1",status:"SUCCEEDED",expiresAt:expiry,inputJson:storedInput,
      resultJson:{model:"fixture",audit:{skill:"targeted-revision/v1"},review:{recommendation:"本地样本",editInstruction:"局部改色",versionId:null,checkedHash:null,evidence:[]}}}});
    const getSol=async(who:string)=>{
      session.mockResolvedValue({user:{id:who}});
      const res=await solGet(new Request("http://127.0.0.1/sol-poster-brief",{headers:{"X-Novart-User":who}}),{params:Promise.resolve({wsId:workspaceId,projectId})});
      expect(res.status).toBe(200);return (await res.json()).find((r:{id:string})=>r.id===workId);
    };
    const getRaw=async(who:string,assetId:string)=>{
      session.mockResolvedValue({user:{id:who}});
      return rawGet(new Request("http://127.0.0.1/raw"),{params:Promise.resolve({wsId:workspaceId,assetId})});
    };
    expect((await getSol(userId)).review.editInstruction).toBe("局部改色");expect(await getSol(guest)).toBeUndefined();
    await expect(readStudioGeneration(workspaceId,guest,{projectId,requestId:editId})).rejects.toMatchObject({status:404});
    const sharedRevision=await getRaw(guest,generatedId);
    expect(sharedRevision.status).toBe(200);expect(Buffer.from(await sharedRevision.arrayBuffer())).toEqual(derivative);
    const shared=await getRaw(guest,id);expect(shared.status).toBe(200);expect(Buffer.from(await shared.arrayBuffer())).toEqual(body);
    await expect(prisma.$transaction(tx=>resolveSolDecompositionTarget(tx,{...scope,userId:guest},{shapeId,assetSha256:digest}))).rejects.toMatchObject({status:403});
    // The designer replaced this image in the same drawing slot. History still identifies its old source.
    const originalCanvas=await encodeOwnedCanvas(scene);
    scene.items[0]={...scene.items[0]!,assetId:source,url:raw(source)};
    await prisma.editorDocument.update({where:{projectId},data:{canvas:await encodeOwnedCanvas(scene),revision:{increment:1}}});
    await expect(prisma.$transaction(tx=>resolveSolDecompositionTarget(tx,scope,{shapeId,assetSha256:digest},{expected:selected}))).rejects.toMatchObject({status:409});
    expect((await getSol(userId)).review.editInstruction).toBe("局部改色");
    await prisma.editorDocument.update({where:{projectId},data:{canvas:originalCanvas,revision:{increment:1}}});
    await prisma.asset.update({where:{id:source},data:{availableForGeneration:false}});
    const withdrawn=await getSol(userId);
    expect(withdrawn).toMatchObject({goalStatus:"waiting_user",review:{editInstruction:null,evidence:[],checkedHash:null}});expect(withdrawn).not.toHaveProperty("layerEdit");
    expect(await getSol(guest)).toBeUndefined();
    expect((await getRaw(guest,id)).status).toBe(200); // original model reuse changed; shared publication is still live
    expect((await getRaw(guest,generatedId)).status).toBe(200); // shared finished revision is separately published
    await prisma.studioDecompositionRequest.update({where:{id:requestId},data:{status:"FAILED"}});
    expect((await getRaw(guest,id)).status).toBe(404);

  }finally{
    await prisma.studioDecompositionRequest.deleteMany({where:{workspaceId,id:requestId}});
    await prisma.asyncTask.deleteMany({where:{workspaceId}});
    await prisma.brandWorkspace.deleteMany({where:{id:workspaceId}});
    await prisma.user.deleteMany({where:{id:{in:[userId,guest]}}});
    vi.unstubAllEnvs();
  }
},20000);
