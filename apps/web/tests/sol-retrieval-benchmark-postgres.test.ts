import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp,readFile,rmdir,unlink,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { prisma } from "@brandai/db";
import { expect,it,vi } from "vitest";
import sharp from "sharp";
import { initializeDailyPolicy } from "../src/lib/inspiration/daily-receipts";
import { canonical,sha256 } from "../src/lib/inspiration/protocol";
import { currentCases } from "../src/lib/inspiration/service";
import { createSnapshotImport,syncSnapshotTick } from "../src/lib/inspiration/snapshot-import";
import { measurementKey } from "../src/lib/inspiration/sol-image-measurements";
import { sourceBackedImages } from "../src/lib/inspiration/sol-retrieval";
import { researchCorpusFingerprint } from "../src/lib/inspiration/sol-retrieval-evaluation";
import { hashStudioPayload } from "../src/lib/studio-generation-policy";
import { bytes,fixture,keys,recipient,replaceParts } from "./helpers/inspiration-snapshot-fixture";

vi.mock("../src/auth",()=>({auth:vi.fn()}));

const database=process.env.SOL_AGENT_TEST_DB;
const runNode=promisify(execFile);

it.skipIf(!database)("measures a cold, authorized image study through the real CLI without storing pixels",async()=>{
  const url=new URL(database!);
  if(url.hostname!=="127.0.0.1" || url.pathname!=="/sol_agent_test" || database!==process.env.DATABASE_URL)
    throw new Error("Requires dedicated loopback Sol test database");
  const owner=randomUUID(), workspaceId=randomUUID(), projectId=randomUUID();
  const library={id:"benchmark-"+randomUUID(),ownerId:owner,kind:"SHARED" as const,legacyWorkspaceId:null};
  const receiver={...recipient,library_id:library.id};
  const env={
    INSPIRATION_ENABLED:"true",
    INSPIRATION_SNAPSHOT_V3_ENABLED:"true",
    INSPIRATION_SHARED_LIBRARY_ID:library.id,
    INSPIRATION_RECEIVER_ORIGIN:receiver.origin,
    INSPIRATION_DAILY_RECEIPTS_ENABLED:"true",
    INSPIRATION_RECEIPT_OWNER_ID:owner,
    INSPIRATION_SNAPSHOT_BOOTSTRAP:"",
  };
  for(const [name,value] of Object.entries(env))vi.stubEnv(name,value);
  const directory=await mkdtemp(join(tmpdir(),"sol-retrieval-cli-"));
  const inputPath=join(directory,"study.private.json"), shortlistPath=join(directory,"shortlist.private.json");
  const inherited=Object.fromEntries(Object.entries(process.env).filter(([name])=>/^(path|systemroot|tmp|temp)$/i.test(name)));
  async function benchmark(...options:string[]){
    const result=await runNode(process.execPath,["--import","tsx","scripts/sol-retrieval-benchmark.ts",inputPath,...options],{
      cwd:fileURLToPath(new URL("..",import.meta.url)),env:{...inherited,...env,DATABASE_URL:database},timeout:45000,
    });
    return JSON.parse(result.stdout);
  }
  try {
    await prisma.user.create({data:{id:owner,email:owner+"@example.invalid",isActive:true}});
    await prisma.brandWorkspace.create({data:{id:workspaceId,name:"检索评测试点",ownerId:owner}});
    await prisma.project.create({data:{id:projectId,workspaceId,name:"离线检索评测"}});
    await prisma.inspirationLibraryIdentity.create({data:{id:library.id,ownerId:owner}});
    await prisma.inspirationLibrary.create({data:library});
    await initializeDailyPolicy(owner);

    const sample=await fixture(204);
    const differentImage=await sharp({create:{width:4,height:3,channels:3,background:"#e5ad25"}}).png().toBuffer();
    const differentSha=sha256(differentImage);
    const otherObject={...sample.object,path:`images/${differentSha}.png`,sha256:differentSha,size:differentImage.length,width:4,height:3};
    for(const part of sample.parts)for(const record of part.records){
      const i=Number(record.case_id.slice(-6)), body=record.case;
      const {publication_use_basis:basis}=body.editorial as {publication_use_basis:{recipient:typeof receiver;sha256:string}};
      basis.recipient=receiver;
      body.permissions={display:"allowed",analysis:i===1?"denied":"allowed"};
      body.sources[0]!.permissions={display:"allowed",analysis:i===2?"denied":"allowed"};
      body.images[0]!.permissions={display:"allowed",analysis:i===3?"denied":"allowed"};
      if(i===200){
        part.objects.push(otherObject);
        part.objects.sort((a,b)=>a.path.localeCompare(b.path));
        body.images[0]!.path=otherObject.path;
        basis.sha256=differentSha;
      }
      record.content_hash=sha256(canonical(body));
    }
    const release=replaceParts({...sample.manifest,recipient:receiver,image_count:2,image_bytes:sample.image.length+differentImage.length},sample.parts);
    const importJob=await createSnapshotImport(library,bytes(release),keys);
    const partsByHash=new Map(sample.parts.map(part=>[sha256(bytes(part)),bytes(part)]));
    let complete=false;
    for(let i=0;i<8 && !complete;i++)({complete}=await syncSnapshotTick(library,{
      sessionId:importJob.id,workerId:"sol-benchmark",maxObjects:64,beforeActivate:async()=>{},
      fetchPart:async hash=>partsByHash.get(hash)!,fetchObject:async hash=>hash===differentSha?differentImage:sample.image,
    }));
    expect(complete).toBe(true);
    const cases=(await currentCases(workspaceId,library.id)).cases.filter(row=>row.analysisAllowed);
    expect(cases).toHaveLength(201);
    const anchor="synthetic-000000", retained="synthetic-000010", corrupt="synthetic-000200";
    const corpusSha256=researchCorpusFingerprint({workspaceId,libraryId:library.id},cases);
    const imageJudgments=cases.filter(c=>c.caseId!==anchor).flatMap(c=>sourceBackedImages(c).map(image=>({
      caseId:c.caseId,imageId:image.imageId,relevant:c.caseId===corrupt,
    })));
    const base={workspaceId,projectId,userId:owner,libraryId:library.id,corpusSha256,
      queries:[{id:"image-query",query:"",image:{caseId:anchor,imageId:"image"},relevant:[corrupt],imageJudgments}]};
    await writeFile(inputPath,JSON.stringify(base));
    await prisma.inspirationEmbedding.create({data:{workspaceId,key:measurementKey(library.id,retained,
      hashStudioPayload([library.id,retained,1]),"image"),payloadJson:{width:3,height:2,palette:["#345678"],lightness:Array(9).fill(32)}}});
    const saved=()=>prisma.inspirationEmbedding.findMany({where:{workspaceId}});
    const before=await saved();
    const evaluation=await benchmark();
    expect(evaluation).toMatchObject({inventory:{cases:201,casesWithPixelMeasurements:1},preparedQueries:0,rerankCoverage:{missingShortlist:1}});

    const referenceOnly={...base.queries[0],query:"合成契约案例",imageUse:"reference_only",requiredPhotoDetails:["色块"]};
    await writeFile(inputPath,JSON.stringify({...base,queries:[referenceOnly]}));
    const composition=await benchmark("--measure-pixels");
    expect(composition).toMatchObject({textQueriesFromCatalog:1,preparedQueries:0,
      pixelPreparation:{attempted:0,measuredInMemory:0,unavailable:0},
      perMethod:expect.arrayContaining([expect.objectContaining({method:"imageText",judged:1})])});
    expect(await saved()).toEqual(before);
    await writeFile(inputPath,JSON.stringify(base));

    const measured=await benchmark("--measure-pixels","--prepare-rerank","shortlist.private.json");
    expect(measured).toMatchObject({inventory:{cases:201,casesWithPixelMeasurements:201},preparedQueries:1,
      pixelPreparation:{attempted:200,measuredInMemory:200,unavailable:0},rerankCoverage:{missingShortlist:0,missingReceipt:1}});
    const imageMethod=measured.perMethod.find((method:{method:string})=>method.method==="imageText");
    expect(imageMethod).toMatchObject({judged:1,recallAt10:expect.any(Number),mrr:expect.any(Number),ndcgAt10:expect.any(Number),
      imageTop5:{labeledQueries:1,knownHitQueries:1,unknown:0}});
    expect(imageMethod.imageTop5.relevant+imageMethod.imageTop5.irrelevant).toBe(5);
    expect(measured.providerReceipts).toEqual({embeddings:null,reranker:null});
    const shortlist=JSON.parse(await readFile(shortlistPath,"utf8"));
    expect(shortlist).toMatchObject({format:"scoped-handles-v1",judgmentsSha256:expect.stringMatching(/^[a-f0-9]{64}$/),
      rows:[{queryHandle:expect.stringMatching(/^[a-f0-9]{64}$/),inputSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}]});
    expect(measured.judgmentsSha256).toBe(shortlist.judgmentsSha256);
    expect(shortlist.rows[0].input).toHaveLength(20);
    expect(await saved()).toEqual(before);

    await writeFile(inputPath,JSON.stringify({...base,judgmentsSha256:shortlist.judgmentsSha256,
      queries:[{...base.queries[0],relevant:[retained]}]}));
    await expect(benchmark()).rejects.toMatchObject({stderr:"JUDGMENTS_CHANGED\n"});
    await writeFile(inputPath,JSON.stringify({...base,judgmentsSha256:shortlist.judgmentsSha256}));

    // Substitute another valid object for an immutable path in the test receiver.
    await prisma.inspirationSnapshotPartObject.updateMany({where:{libraryId:library.id,path:otherObject.path},data:{sha256:sample.object.sha256}});
    const unavailable=await benchmark("--measure-pixels");
    expect(unavailable).toMatchObject({inventory:{casesWithPixelMeasurements:200},preparedQueries:0,
      pixelPreparation:{attempted:200,measuredInMemory:199,unavailable:1},rerankCoverage:{missingShortlist:1}});
    expect(await saved()).toEqual(before);

    await prisma.inspirationState.update({where:{libraryId:library.id},data:{withdrawn:[corrupt],withdrawalSequence:1}});
    await expect(benchmark("--measure-pixels")).rejects.toMatchObject({stderr:"CORPUS_CHANGED\n"});
    await prisma.user.update({where:{id:owner},data:{isActive:false}});
    await expect(benchmark("--measure-pixels")).rejects.toMatchObject({stderr:"SCOPE_OR_INPUT_UNAVAILABLE\n"});
    expect(await saved()).toEqual(before);
    console.log(JSON.stringify({synthetic:true,caseCount:201,cachedAtStart:1,newInMemory:200,
      preparedAnonymousCandidates:20,corruptImageUnscored:true,withdrawalAndDisabledAccountRejected:true,persistedCacheChanged:false}));
  } finally {
    vi.unstubAllEnvs();
    await unlink(shortlistPath).catch(()=>{});
    await unlink(inputPath).catch(()=>{});
    await rmdir(directory);
    await prisma.inspirationEmbedding.deleteMany({where:{workspaceId}});
    await prisma.inspirationSnapshotReleasePart.deleteMany({where:{libraryId:library.id}});
    await prisma.inspirationSnapshotImport.deleteMany({where:{libraryId:library.id}});
    await prisma.inspirationSnapshotCatalogPart.deleteMany({where:{libraryId:library.id}});
    await prisma.inspirationImageReceipt.deleteMany({where:{ownerId:owner}});
    await prisma.inspirationDailyPolicy.deleteMany({where:{ownerId:owner}});
    await prisma.inspirationLibrary.deleteMany({where:{id:library.id}});
    await prisma.inspirationLibraryIdentity.deleteMany({where:{id:library.id}});
    await prisma.project.deleteMany({where:{id:projectId}});
    await prisma.brandWorkspace.deleteMany({where:{id:workspaceId}});
    await prisma.user.deleteMany({where:{id:owner}});
  }
},90000);
