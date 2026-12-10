import {agentCaseResearch,processResearch,latestResearch,requestResearch} from "../src/lib/sol-case-research";
import {GET as researchGet,POST as researchPost} from "../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-case-research/route";
import type {Page} from "playwright";
import { prepareSolGenerationPrompt } from "../src/lib/sol-generation-input";
import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { initializeDailyPolicy } from "../src/lib/inspiration/daily-receipts";
import { canonical, sha256 } from "../src/lib/inspiration/protocol";
import { createSnapshotImport, syncSnapshotTick } from "../src/lib/inspiration/snapshot-import";
import { createReferenceTool, referenceHandle } from "../src/lib/sol-reference-tool";
import { readReferenceEvidence, requireResearchEvidence, requireSelectedSource, searchPosterSources, sourceView, type PosterSources } from "../src/lib/sol-poster-references";
import { researchSelection } from "../src/lib/inspiration/sol-case-knowledge";
import { embeddingCacheKey, embeddingConfig, embeddingSpace } from "../src/lib/inspiration/semantic";
import { caseEmbeddingText } from "../src/lib/inspiration/catalog";
import { currentCases } from "../src/lib/inspiration/service";
import { measureDesignImage, measurementKey } from "../src/lib/inspiration/sol-image-measurements";
import { claimSnapshotImageMeasurement, finishSnapshotImageMeasurement, readClaimedSnapshotImage, readSnapshotImageMeasurements } from "../src/lib/inspiration/snapshot-image-measurements";
import { hashStudioPayload } from "../src/lib/studio-generation-policy";
import { bytes, fixture, keys, recipient, replaceParts } from "./helpers/inspiration-snapshot-fixture";

const { login } = vi.hoisted(() => ({login:vi.fn()}));
vi.mock("../src/auth", () => ({auth:login}));

const database = process.env.SOL_AGENT_TEST_DB;
it.skipIf(!database)("reads signed Omni cases through Sol's project search and invalidates a withdrawn selection", async () => {
  const url = new URL(database!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/sol_agent_test" || database !== process.env.DATABASE_URL) {
    throw new Error("Requires dedicated loopback Sol test database");
  }
  const owner = randomUUID(), outsider=randomUUID(), workspace = randomUUID(), project = randomUUID();
  const library = { id: "research-" + randomUUID(), ownerId: owner, kind: "SHARED" as const, legacyWorkspaceId: null };
  const receiver = { ...recipient, library_id: library.id };
  vi.stubEnv("INSPIRATION_ENABLED", "true");
  vi.stubEnv("INSPIRATION_SNAPSHOT_V3_ENABLED", "true");
  vi.stubEnv("INSPIRATION_SHARED_LIBRARY_ID", library.id);
  vi.stubEnv("INSPIRATION_RECEIVER_ORIGIN", receiver.origin);
  vi.stubEnv("INSPIRATION_DAILY_RECEIPTS_ENABLED", "true");
  vi.stubEnv("INSPIRATION_RECEIPT_OWNER_ID", owner);
  vi.stubEnv("INSPIRATION_SNAPSHOT_BOOTSTRAP", "");
  const outbound=vi.fn(()=>{throw new Error("This scenario must remain offline");});
  vi.stubGlobal("fetch",outbound);
  try {
    await prisma.user.createMany({data:[owner,outsider].map(id=>({id,email:id+"@example.invalid"}))});
    await prisma.brandWorkspace.create({ data: { id: workspace, name: "研究测试", ownerId: owner } });
    await prisma.project.create({ data: { id: project, name: "案例参考", workspaceId: workspace } });
    const lookup = (ws=workspace,projectId=project,previous?:PosterSources) => createReferenceTool(async()=>{},async(query,image)=>{
      const {imageMatches,...sources}=await searchPosterSources(ws,projectId,query,new Date(),image);
      return {sources,imageMatches,cards:(await sourceView(prisma,ws,projectId,sources)).candidates};
    },"",{
      previous,read:(refs,query,imageId,offset)=>readReferenceEvidence(prisma,ws,projectId,refs,query,imageId,offset),
    });
    const missingTitle={kind:"inspiration",mode:"exact",query:"不存在的案例",year:null};
    // An uninitialized configured receiver, a disabled library and an authorized library without a release
    // are indistinguishable to the designer. None is evidence of a keyword miss.
    const notReady={status:"library_not_ready",remaining:2};
    expect.soft(await lookup().search(missingTitle),"receiver not initialized").toEqual(notReady);
    await prisma.inspirationLibraryIdentity.create({ data: { id: library.id, ownerId: owner } });
    await prisma.inspirationLibrary.create({ data: library });
    await initializeDailyPolicy(owner);
    vi.stubEnv("INSPIRATION_ENABLED","false");
    expect.soft(await lookup().search(missingTitle),"disabled").toEqual(notReady);
    vi.stubEnv("INSPIRATION_ENABLED","true");
    expect.soft(await lookup().search(missingTitle),"active package absent").toEqual(notReady);

    const input = await fixture(5);
    for (const part of input.parts) for (const record of part.records) {
      const index = Number(record.case_id.slice(-6));
      const body = record.case;
      const editorial = body.editorial as { publication_use_basis: { recipient: typeof receiver } };
      editorial.publication_use_basis.recipient = receiver;
      body.permissions = { display: "allowed", analysis: index === 1 ? "denied" : "allowed" };
      body.sources[0]!.permissions = { display: "allowed", analysis: index === 2 ? "denied" : "allowed" };
      body.images[0]!.permissions = { display: "allowed", analysis: index === 3 ? "denied" : "allowed" };
      if(index===4){
        body.title="茶饮包装";
        body.tags.industry=["food-beverage"];
        body.claims[0]!.text="侧光勾出瓶身轮廓。";
        // A shared snapshot's publication basis authorizes one image per case.
        body.sources[0]!.url="https://example.invalid/matched-image";
        body.images[0]!.image_id="matched-image";
        body.claims[0]!.image_ids=["matched-image"];
      }
      record.content_hash = sha256(canonical(body));
    }
    const manifest = replaceParts({ ...input.manifest, recipient: receiver }, input.parts);
    async function receive(release:typeof manifest,parts:typeof input.parts) {
      const session=await createSnapshotImport(library,bytes(release),keys);
      let complete=false;
      for(let tick=0;tick<5 && !complete;tick++)({complete}=await syncSnapshotTick(library,{
        sessionId:session.id,workerId:"sol-research",maxObjects:64,beforeActivate:async()=>{},
        fetchPart:async hash=>bytes(parts[release.parts.findIndex(part=>part.sha256===hash)]!),fetchObject:async()=>input.image,
      }));
      expect(complete).toBe(true);
    }
    expect(await claimSnapshotImageMeasurement(library.id,receiver.origin)).toBeNull();
    await receive(manifest,input.parts);
    vi.stubEnv("DEEPFLARE_V2_ENABLED","1");
    vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS",workspace);
    const researchScope={workspaceId:workspace,projectId:project,authorId:owner};
    const nativeTool=()=>createReferenceTool(async()=>{},async(query,image,details,depth)=>{
      const sources=await searchPosterSources(workspace,project,query,undefined,image,details,depth);
      return {sources,cards:(await sourceView(prisma,workspace,project,sources)).candidates};
    },"",{background:query=>agentCaseResearch(researchScope,query),read:(refs,query,imageId,offset,options)=>
      readReferenceEvidence(prisma,workspace,project,refs,query,imageId,offset,undefined,options)});
    const deepTopic={kind:"inspiration",mode:"fuzzy",query:"侧光",researchDepth:"deep"};
    const pendingTool=nativeTool();
    expect(await pendingTool.search(deepTopic)).toMatchObject({state:"queued",finishTurn:true,remaining:0});
    expect(await pendingTool.search(deepTopic)).toMatchObject({status:"research_paused",finishTurn:true});
    expect(await nativeTool().search(deepTopic)).toMatchObject({state:"queued"});
    expect(await prisma.solCaseResearch.count({where:researchScope})).toBe(1);
    const pendingId=(await latestResearch(researchScope))!.id;
    await requestResearch(researchScope,{action:"cancel",id:pendingId});
    expect(await nativeTool().search(deepTopic)).toMatchObject({state:"cancelled",finishTurn:true});
    expect(await nativeTool().search({...deepTopic,researchDepth:"fast"})).toMatchObject({researchDepth:"fast",status:"selected"});
    expect(await nativeTool().search({...deepTopic,brand:"限品牌"})).toMatchObject({status:"unsupported_filter"});
    const first={action:"start" as const,mode:"fast" as const,query:"侧光",requestId:randomUUID()};
    await requestResearch(researchScope,first);
    await requestResearch(researchScope,first);
    const queued=await latestResearch(researchScope);
    expect(queued?.state).toBe("queued");
    await expect(requestResearch(researchScope,{...first,requestId:randomUUID()})).rejects.toMatchObject({status:409});
    await expect(requestResearch({...researchScope,authorId:outsider},{action:"cancel",id:queued!.id})).rejects.toMatchObject({status:404});
    await requestResearch(researchScope,{action:"cancel",id:queued!.id});
    expect(await processResearch()).toBe(false);
    expect(await latestResearch(researchScope)).toMatchObject({state:"cancelled",cases:[]});
    await requestResearch(researchScope,{...first,requestId:randomUUID()});
    expect(await processResearch()).toBe(true);
    expect(await latestResearch(researchScope)).toMatchObject({mode:"fast",state:"complete",fast:[{id:"synthetic-000004"}]});
    if(process.env.TEST_CHROME){
      vi.stubEnv("AUTH_URL","http://127.0.0.1:26490");
      login.mockResolvedValue({user:{id:owner}});
      await require("./sol-panel-browser.cjs")({workspaceId:workspace,projectId:project,userId:owner,scope:{target:{shapeId:"shape:p",assetSha256:"a".repeat(64)}},
        endpoint:"/api/workspaces/"+workspace+"/projects/"+project+"/sol-poster-brief",
        handler:()=>Response.json([],{headers:{"X-Sol-Conversation":"1"}}),
        researchHandler:(r:Request)=>(r.method==="GET"?researchGet:researchPost)(r,{params:Promise.resolve({wsId:workspace,projectId:project})}),
        exercise:async(page:Page)=>{
          await page.getByText("Omni 案例研究",{exact:true}).click();
          await page.getByLabel("研究主题").fill("侧光");
          await page.getByLabel("检索方式").selectOption("deep");
          await page.getByRole("button",{name:"开始案例研究"}).click();
          await page.getByRole("button",{name:"取消研究"}).click();
          await page.getByText(/深度研究 · 已取消/).waitFor();
          await page.getByRole("button",{name:"开始案例研究"}).click();
          await page.getByText(/深度研究 · 排队中/).waitFor();
          const researchUrl="**/sol-case-research";
          await page.route(researchUrl, route=>route.fulfill({status:503,body:"temporary"}),{times:1});
          await page.getByText("暂时无法读取最新状态，将自动重试。").waitFor();
          await page.getByText(/深度研究 · 排队中/).waitFor();
          expect(await processResearch()).toBe(true);
          await page.getByRole("link",{name:"打开案例",exact:true}).waitFor();
          expect(await page.getByRole("link",{name:"打开案例",exact:true}).getAttribute("href")).toContain("revision=1");
          await page.getByText(/侧光勾出瓶身轮廓/).waitFor();
          await page.context().grantPermissions(["clipboard-read","clipboard-write"],{origin:"http://127.0.0.1:26490"});
          await page.getByRole("button",{name:"复制案例引用"}).click();
          await page.getByText(/已复制「/).waitFor();
          const citation=await page.evaluate(()=>navigator.clipboard.readText());
          expect(citation).toContain("侧光勾出瓶身轮廓");
          expect(citation).toContain("https://example.invalid/matched-image");
          await page.reload();
          await page.locator("summary").first().click();
          await page.getByText("Omni 案例研究",{exact:true}).click();
          await page.getByText(/深度研究 · 已完成/).waitFor();
          await page.route(researchUrl,route=>route.fulfill({status:403,body:"denied"}),{times:1});
          await page.getByRole("button",{name:"刷新研究记录"}).click();
          await page.getByText("当前账号已无法读取这项研究。").waitFor();
          expect(await page.getByRole("link",{name:"打开案例",exact:true}).count()).toBe(0);
        }});
    }else{
      await requestResearch(researchScope,{...first,requestId:randomUUID(),mode:"deep"});
      expect(await processResearch()).toBe(true);
    }
    expect(await latestResearch(researchScope)).toMatchObject({state:"complete",mode:"deep",cases:[{images:[{sourceId:"source"}]}]});
    const targets=input.parts.flatMap(part=>part.records.map(record=>({
      caseId:record.case_id,revision:1,imageId:record.case.images[0]!.image_id,
    })));
    expect((await readSnapshotImageMeasurements(library.id,targets)).size).toBe(0);
    expect(await claimSnapshotImageMeasurement(library.id,"https://different.example.invalid")).toBeNull();
    const competing=await Promise.all([claimSnapshotImageMeasurement(library.id,receiver.origin),claimSnapshotImageMeasurement(library.id,receiver.origin)]);
    expect(competing.filter(Boolean)).toHaveLength(1);
    const expired=competing.find(lease=>lease)!;
    await prisma.$executeRaw`UPDATE "InspirationSnapshotObject"
      SET "pixelMeasurementLeaseUntil"=clock_timestamp() - interval '1 second'
      WHERE "libraryId"=${library.id} AND sha256=${expired.sha256}`;
    const recovered=await claimSnapshotImageMeasurement(library.id,receiver.origin);
    expect(recovered?.sha256).toBe(expired.sha256);
    const pixels=await measureDesignImage(input.image);
    expect(pixels?.palette).toEqual(["#345678"]);
    await finishSnapshotImageMeasurement(library.id,receiver.origin,expired,pixels);
    expect((await readSnapshotImageMeasurements(library.id,targets)).size).toBe(0);
    await finishSnapshotImageMeasurement(library.id,receiver.origin,recovered!,pixels);
    expect([...((await readSnapshotImageMeasurements(library.id,targets)).keys())].sort()).toEqual(["synthetic-000000","synthetic-000004"]);
    expect(await claimSnapshotImageMeasurement(library.id,receiver.origin)).toBeNull();
    const resumedTool=nativeTool();
    const completed=await resumedTool.search(deepTopic);
    expect(completed).toMatchObject({state:"complete",researchDepth:"deep",cards:[{title:"茶饮包装"}]});
    expect(await resumedTool.read({ref:"selected"})).toMatchObject({status:"read",cases:[{images:[{sourceId:"source",evidence:[{kind:"visual_observation"}]}]}]});
    expect(resumedTool.sources?.consulted?.[0]?.claimIds).toContain("claim");
    expect(await lookup().search(missingTitle)).toMatchObject({status:"empty",cards:[]});
    const privateWorkspace = await prisma.brandWorkspace.create({data:{name:"受限参考",ownerId:outsider}});
    try {
      const otherProject=await prisma.project.create({data:{workspaceId:privateWorkspace.id,name:"本品牌的项目"}});
      expect(await lookup(privateWorkspace.id,otherProject.id).search(missingTitle)).toEqual(notReady);
    } finally {
      await prisma.brandWorkspace.delete({where:{id:privateWorkspace.id}});
    }

    const results = await searchPosterSources(workspace, project, { kind: "inspiration", query: "合成契约案例", year: null });
    expect(results.candidates.map(entry => entry.id)).toEqual(["synthetic-000000"]);
    const card = await requireSelectedSource(prisma, workspace, project, results);
    expect(card).toMatchObject({ id: "synthetic-000000", libraryId: library.id, style: expect.arrayContaining(["poster"]) });
    expect(card?.thumbnail).toContain("/api/workspaces/" + workspace + "/inspiration/cases/synthetic-000000/");
    const second=await searchPosterSources(workspace,project,{kind:"inspiration",query:"侧光",mode:"fuzzy",year:null});
    expect(second.selected?.id).toBe("synthetic-000004");
    const pair=[results.selected!,second.selected!];
    const studies=await readReferenceEvidence(prisma,workspace,project,pair);
    expect(await prisma.inspirationEmbedding.count({where:{workspaceId:workspace}})).toBe(0);
    expect(studies[1]).toMatchObject({industries:["食品饮料"],images:[{imageId:"matched-image",sourceId:"source",
      measurements:{width:3,height:2,palette:["#345678"],lightness:Array(9).fill(32)},
      evidence:[{kind:"visual_observation",text:"侧光勾出瓶身轮廓。",sourceIds:["source"]}]}]});
    const seed={key:pair[0]!,imageId:"image",measurements:studies[0]!.images[0]!.measurements!};
    const visuallySimilar=()=>searchPosterSources(workspace,project,{kind:"inspiration",query:"",year:null,mode:"fuzzy"},new Date(),seed);
    await prisma.inspirationEmbedding.createMany({data:["synthetic-000001","synthetic-000002","synthetic-000003"].map(caseId=>({
      workspaceId:workspace,key:measurementKey(library.id,caseId,hashStudioPayload([library.id,caseId,1]),"image"),
      payloadJson:seed.measurements,
    }))});
    expect((await visuallySimilar()).candidates).toEqual([pair[1]]);
    const compare=lookup(workspace,project,results);
    const matches=await compare.search({kind:"inspiration",query:"侧光",year:null,mode:"fuzzy",imageRef:"selected",imageId:"image"});
    const hit={ref:referenceHandle(pair[1]!),matchedImageId:"matched-image"};
    expect(matches).toMatchObject({comparison:"palette_and_lightness_with_text",cards:[hit]});
    const request={ref:hit.ref,imageId:hit.matchedImageId};
    expect(await compare.read(request)).toMatchObject({status:"read",cases:[{images:[{
      imageId:hit.matchedImageId,sourceId:"source",
      evidence:[{claimId:"claim",sourceIds:["source"]}],
    }]}]});
    expect(await compare.read({...request,ref:referenceHandle(pair[0]!)})).toMatchObject({status:"stale"});
    const matchedEvidence=(await sourceView(prisma,workspace,project,compare.sources!)).research?.find(c=>c.key.id===pair[1]!.id);
    expect(matchedEvidence).toMatchObject({images:[{imageId:hit.matchedImageId}],
      sources:[{sourceId:"source",url:"https://example.invalid/matched-image"}]});
    const withEvidence={...results,consulted:studies.map(researchSelection)};
    const horizontal="用侧光勾出商品轮廓，保留墙面留白。";
    const evidenceForConfirmation=await requireResearchEvidence(prisma,workspace,project,withEvidence);
    const ready=prepareSolGenerationPrompt({title:"横稿",direction:horizontal,ratio:"16:9",techniques:[{
      ref:hit.ref,imageId:hit.matchedImageId,claimId:"claim",application:"用图中观察到的斜向边缘光加强轮廓。",
    }]},{audience:"",visualRequirements:"",approvedCopy:"",excludedCopy:[],singleDraftNotes:"",
      referenceStyle:null,styleReference:false,legacyPurpose:false},evidenceForConfirmation);
    expect(ready.audit.techniques[0]).toMatchObject({key:pair[1],imageId:"matched-image",claimId:"claim"});
    expect(ready.prompt).toContain("侧光勾出瓶身轮廓。");

    const savedSources=JSON.parse(JSON.stringify({...results,consulted:[researchSelection(studies[0]!)]}));
    expect(savedSources.selected).not.toHaveProperty("url");
    const restored=await sourceView(prisma,workspace,project,savedSources);
    expect(restored.selected?.url).toBe(card!.url);
    expect(restored.research?.[0]?.url).toBe(card!.url);
    expect(new URL(restored.selected!.url,"http://127.0.0.1").searchParams.get("revision")).toBe("1");
    expect((await sourceView(prisma,workspace,project,withEvidence)).research?.[0]?.images[0]?.url).toContain("revision=1&libraryId=");
    await expect(readReferenceEvidence(prisma,workspace,randomUUID(),pair)).rejects.toMatchObject({status:409});
    await expect(readReferenceEvidence(prisma,workspace,project,[{...pair[0]!,version:"b".repeat(64)}])).rejects.toMatchObject({status:409});
    await expect(readReferenceEvidence(prisma,workspace,project,[pair[1]!],"","missing-image")).rejects.toMatchObject({status:409});
    await expect(requireResearchEvidence(prisma,workspace,project,{...withEvidence,consulted:[{key:pair[1]!,imageIds:["image"],claimIds:["changed-claim"]}]})).rejects.toMatchObject({status:409});

    // Alias has zero token overlap: only a workspace/library/space-matched precomputed vector can retrieve it.
    for(const [name,value] of Object.entries({INSPIRATION_EMBEDDING_ENDPOINT:"https://example.invalid/embeddings",INSPIRATION_EMBEDDING_API_KEY:"fixture",
      INSPIRATION_EMBEDDING_MODEL:"fixture-vectors",INSPIRATION_EMBEDDING_DIMENSIONS:"2",INSPIRATION_EMBEDDING_VERSION:"1"}))vi.stubEnv(name,value);
    const config=embeddingConfig()!, alias="银河山涧";
    const cacheKey=(text:string)=>library.id+":"+embeddingCacheKey(workspace+":"+library.id,config,text);
    const candidate=(await currentCases(workspace,library.id,[pair[1]!.id])).cases[0]!;
    const payload={space:embeddingSpace(config),dimensions:2,vector:[1,0]};
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",query:alias,year:null})).candidates).toEqual([]);
    await prisma.inspirationEmbedding.createMany({data:[cacheKey(alias),cacheKey(caseEmbeddingText(candidate))].map(key=>({workspaceId:workspace,key,payloadJson:payload}))});
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",query:alias,year:null})).selected?.id).toBe(candidate.caseId);
    // A read-only Studio may keep the approved cache profile after its provider key is removed.
    vi.stubEnv("INSPIRATION_EMBEDDING_API_KEY","");
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",query:alias,year:null})).selected?.id).toBe(candidate.caseId);
    vi.stubEnv("INSPIRATION_EMBEDDING_VERSION","2");
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",query:alias,year:null})).candidates).toEqual([]);
    vi.stubEnv("INSPIRATION_EMBEDDING_VERSION","1");
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",query:alias,year:null})).selected?.id).toBe(candidate.caseId);
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",query:alias,mode:"exact",year:null})).candidates).toEqual([]);

    const exact=await searchPosterSources(workspace,project,{kind:"inspiration",mode:"exact",query:card!.title,year:null});
    expect(exact.selected).toEqual(results.selected);
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",mode:"exact",query:"不存在的案例",year:null})).candidates).toEqual([]);
    const page = new URL(card!.url,"http://127.0.0.1");
    expect(page.pathname).toBe("/inspiration");
    const wsId=page.searchParams.get("workspaceId")!, caseId=page.searchParams.get("caseId")!;
    const query=new URLSearchParams(page.searchParams);
    expect.soft(query.get("revision"),"canvas case link pins the displayed revision").toBe("1");
    const unpinned=new URLSearchParams({libraryId:page.searchParams.get("libraryId")!});
    const {GET}=await import("../src/app/api/workspaces/[wsId]/inspiration/cases/[caseId]/route");
    const open=(params=query)=>GET(new Request(page.origin+"/api/workspaces/"+wsId+"/inspiration/cases/"+caseId+"?"+params),
      {params:Promise.resolve({wsId,caseId})});
    login.mockResolvedValue({user:{id:owner}});
    const detail=await open();
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({caseId:card!.id,title:card!.title});
    const {GET:imageGET}=await import("../src/app/api/workspaces/[wsId]/inspiration/cases/[caseId]/images/[imageId]/route");
    const img=studies[0]!.images[0]!;
    const openImage=()=>imageGET(new Request(new URL(img.url,"http://127.0.0.1")),{params:Promise.resolve({wsId,caseId,imageId:img.imageId})});
    const imageReply=await openImage();
    expect(imageReply.status).toBe(200);
    expect(sha256(Buffer.from(await imageReply.arrayBuffer()))).toBe(sha256(input.image));
    login.mockResolvedValue({user:{id:outsider}});
    expect([403,404]).toContain((await open()).status);
    expect([403,404]).toContain((await openImage()).status);
    login.mockResolvedValue({user:{id:owner}});

    await prisma.inspirationState.update({ where: { libraryId: library.id }, data: { withdrawn: ["synthetic-000004"], withdrawalSequence: 1 } });
    expect([...((await readSnapshotImageMeasurements(library.id,targets)).keys())]).toEqual(["synthetic-000000"]);
    expect(await nativeTool().search(deepTopic)).toMatchObject({state:"withdrawn",finishTurn:true});
    expect(await latestResearch(researchScope)).toMatchObject({withdrawn:true,fast:[],cases:[]});
    expect(await compare.read({...request,query:"撤回后复查"})).toMatchObject({status:"stale"});
    expect(await sourceView(prisma,workspace,project,compare.sources!)).toMatchObject({stale:true,research:[]});
    expect(await sourceView(prisma,workspace,project,withEvidence)).toMatchObject({stale:true,research:[],selected:{id:"synthetic-000000"}});
    await expect(readReferenceEvidence(prisma,workspace,project,pair)).rejects.toMatchObject({status:409});
    expect((await visuallySimilar()).candidates).toEqual([]);
    expect((await searchPosterSources(workspace,project,{kind:"inspiration",query:alias,year:null})).candidates).toEqual([]);
    await expect(requireSelectedSource(prisma,workspace,project,withEvidence)).rejects.toMatchObject({status:409});
    const updated=structuredClone(input.parts);
    const record=updated.flatMap(part=>part.records).find(record=>record.case_id===caseId)!;
    record.case.revision=record.revision=2;
    (record.case.editorial as {publication_use_basis:{revision:number}}).publication_use_basis.revision=2;
    record.case.summary_zh="第二版的不同分析。";
    record.content_hash=sha256(canonical(record.case));
    await receive(replaceParts({...manifest,release_id:"new-analysis",sequence:2},updated),updated);
    expect((await readSnapshotImageMeasurements(library.id,targets)).size).toBe(0);
    expect((await readSnapshotImageMeasurements(library.id,[{caseId,revision:2,imageId:"image"}])).get(caseId)?.get("image")).toEqual(pixels);
    expect(await sourceView(prisma,workspace,project,savedSources)).toMatchObject({stale:true,selected:null,research:[]});
    const oldDetail=await open();
    expect.soft(oldDetail.status,"old canvas citation after the update").toBe(404);
    expect.soft(await oldDetail.json()).toMatchObject({error:"案例已撤回、版本已更新或不可访问。"});
    expect((await openImage()).status).toBe(404);
    const v2=new URLSearchParams(unpinned);v2.set("revision","2");
    for(const params of [unpinned,v2])expect(await (await open(params)).json()).toMatchObject({revision:2,summary:"第二版的不同分析。"});
    for(const revision of ["","0","nan","1&revision=2"]){
      const invalid=new URLSearchParams(unpinned.toString()+"&revision="+revision);
      expect.soft((await open(invalid)).status,"invalid pin "+revision).toBe(400);
    }
    await prisma.$executeRaw`UPDATE "InspirationSnapshotObject" SET "pixelMeasurements"=NULL WHERE "libraryId"=${library.id}`;
    const beingMeasured=await claimSnapshotImageMeasurement(library.id,receiver.origin);
    expect(beingMeasured).toBeTruthy();
    await prisma.inspirationState.update({ where: { libraryId: library.id }, data: { withdrawn: ["synthetic-000000","synthetic-000004"], withdrawalSequence: 2 } });
    expect(await readClaimedSnapshotImage(library.id,receiver.origin,beingMeasured!)).toBeUndefined();
    await finishSnapshotImageMeasurement(library.id,receiver.origin,beingMeasured!,pixels);
    const [stored]=await prisma.$queryRaw<Array<{ measurement: unknown }>>`
      SELECT "pixelMeasurements" AS measurement FROM "InspirationSnapshotObject" WHERE "libraryId"=${library.id}
    `;
    expect(stored?.measurement).toBeNull();
    expect(await sourceView(prisma, workspace, project, results)).toMatchObject({ stale: true, selected: null, candidates: [] });
    await expect(requireSelectedSource(prisma, workspace, project, results)).rejects.toMatchObject({ status: 409 });
    expect((await open()).status).toBe(404);
    expect((await open(v2)).status).toBe(404);
    expect((await openImage()).status).toBe(404);
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await prisma.inspirationSnapshotReleasePart.deleteMany({ where: { libraryId: library.id } });
    await prisma.inspirationSnapshotImport.deleteMany({ where: { libraryId: library.id } });
    await prisma.inspirationSnapshotCatalogPart.deleteMany({ where: { libraryId: library.id } });
    await prisma.inspirationImageReceipt.deleteMany({ where: { ownerId: owner } });
    await prisma.inspirationDailyPolicy.deleteMany({ where: { ownerId: owner } });
    await prisma.inspirationLibrary.deleteMany({ where: { id: library.id } });
    await prisma.inspirationLibraryIdentity.deleteMany({ where: { id: library.id } });
    await prisma.project.deleteMany({ where: { id: project } });
    await prisma.brandWorkspace.deleteMany({ where: { id: workspace } });
    await prisma.user.deleteMany({ where: { id: {in:[owner,outsider]} } });
  }
}, 45_000);
