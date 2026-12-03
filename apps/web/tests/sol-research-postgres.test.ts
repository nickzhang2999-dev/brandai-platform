import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import sharp from "sharp";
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
import { measurementKey } from "../src/lib/inspiration/sol-image-measurements";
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
    const darkImage=await sharp({create:{width:3,height:2,channels:3,background:"#111111"}}).png().toBuffer();
    const darkHash=sha256(darkImage);
    const darkObject={...input.object,path:`images/${darkHash}.png`,sha256:darkHash,size:darkImage.length};
    for (const part of input.parts) for (const record of part.records) {
      const index = Number(record.case_id.slice(-6));
      const body = record.case;
      const editorial = body.editorial as { publication_use_basis: { recipient: typeof receiver; sha256:string } };
      editorial.publication_use_basis.recipient = receiver;
      body.permissions = { display: "allowed", analysis: index === 1 ? "denied" : "allowed" };
      body.sources[0]!.permissions = { display: "allowed", analysis: index === 2 ? "denied" : "allowed" };
      body.images[0]!.permissions = { display: "allowed", analysis: index === 3 ? "denied" : "allowed" };
      if(index===4){
        body.title="茶饮包装";
        body.tags.industry=["food-beverage"];
        body.claims[0]!.text="侧光勾出瓶身轮廓。";
        const cover=body.images[0]!, source=body.sources[0]!;
        body.sources.push({...source,source_id:"detail-source",url:"https://example.invalid/detail"},
          {...source,source_id:"matched-source",url:"https://example.invalid/matched-image"});
        body.images=[
          {...cover,path:darkObject.path},
          {...cover,image_id:"detail",source_id:"detail-source",path:darkObject.path},
          {...cover,image_id:"matched-third",source_id:"matched-source"},
        ];
        body.claims.push(
          {...body.claims[0]!,claim_id:"other-detail",image_ids:["detail"],text:"侧光展示另一侧。"},
          {...body.claims[0]!,claim_id:"matched-detail",image_ids:["matched-third"],text:"弧形边缘延伸版面。"},
        );
        editorial.publication_use_basis.sha256=darkHash;
        part.objects.push(darkObject);
        part.objects.sort((a,b)=>a.path < b.path ? -1 : 1);
      }
      record.content_hash = sha256(canonical(body));
    }
    const manifest = replaceParts({ ...input.manifest, recipient: receiver,
      image_count:2,image_bytes:input.image.length+darkImage.length }, input.parts);
    async function receive(release:typeof manifest,parts:typeof input.parts) {
      const session=await createSnapshotImport(library,bytes(release),keys);
      let complete=false;
      for(let tick=0;tick<5 && !complete;tick++)({complete}=await syncSnapshotTick(library,{
        sessionId:session.id,workerId:"sol-research",maxObjects:64,beforeActivate:async()=>{},
        fetchPart:async hash=>bytes(parts[release.parts.findIndex(part=>part.sha256===hash)]!),
        fetchObject:async hash=>hash===darkHash?darkImage:input.image,
      }));
      expect(complete).toBe(true);
    }
    await receive(manifest,input.parts);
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
    expect(studies[1]).toMatchObject({industries:["食品饮料"],images:[{imageId:"image",sourceId:"source",
      measurements:{width:3,height:2,palette:["#111111"],lightness:Array(9).fill(7)},
      evidence:[{kind:"visual_observation",text:"侧光勾出瓶身轮廓。",sourceIds:["source"]}]},{imageId:"detail"}]});
    const seed={key:pair[0]!,imageId:"image",measurements:studies[0]!.images[0]!.measurements!};
    const visuallySimilar=()=>searchPosterSources(workspace,project,{kind:"inspiration",query:"",year:null,mode:"fuzzy"},new Date(),seed);
    await prisma.inspirationEmbedding.createMany({data:["synthetic-000001","synthetic-000002","synthetic-000003"].map(caseId=>({
      workspaceId:workspace,key:measurementKey(library.id,caseId,hashStudioPayload([library.id,caseId,1]),"image"),
      payloadJson:seed.measurements,
    }))});
    expect((await visuallySimilar()).candidates).toEqual([pair[1]]);
    // The first two pictures win on text. The signed, measured third picture wins on pixels.
    const defaultPage=await readReferenceEvidence(prisma,workspace,project,[pair[1]!],"侧光");
    expect(defaultPage[0]?.images.map(image=>image.imageId)).toEqual(["image","detail"]);
    await readReferenceEvidence(prisma,workspace,project,[pair[1]!],"","matched-third");
    const compare=lookup(workspace,project,results);
    const matches=await compare.search({kind:"inspiration",query:"侧光",year:null,mode:"fuzzy",imageRef:"selected",imageId:"image"});
    const hit={ref:referenceHandle(pair[1]!),matchedImageId:"matched-third"};
    expect(matches).toMatchObject({comparison:"palette_and_lightness_with_text",cards:[hit]});
    const request={ref:hit.ref,imageId:hit.matchedImageId};
    expect(await compare.read(request)).toMatchObject({status:"read",cases:[{images:[{
      imageId:hit.matchedImageId,sourceId:"matched-source",
      evidence:[{claimId:"matched-detail",sourceIds:["matched-source"]}],
    }]}]});
    expect(await compare.read({...request,ref:referenceHandle(pair[0]!)})).toMatchObject({status:"stale"});
    const matchedEvidence=(await sourceView(prisma,workspace,project,compare.sources!)).research?.find(c=>c.key.id===pair[1]!.id);
    expect(matchedEvidence).toMatchObject({images:[{imageId:hit.matchedImageId}],
      sources:[{sourceId:"matched-source",url:"https://example.invalid/matched-image"}]});
    const withEvidence={...results,consulted:studies.map(researchSelection)};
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
    await prisma.inspirationState.update({ where: { libraryId: library.id }, data: { withdrawn: ["synthetic-000000","synthetic-000004"], withdrawalSequence: 2 } });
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
}, 20_000);
