import { bindTestPilot } from "./sol-pilot-fixture";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

const f = vi.hoisted(() => ({
  transaction: vi.fn(), find: vi.fn(), create: vi.fn(), update: vi.fn(), rules: vi.fn(),
  project: vi.fn(), campaigns: vi.fn(), accept: vi.fn(), read: vi.fn(), history:vi.fn(), enqueue: vi.fn(), context: vi.fn(),
}));
vi.mock("@brandai/db", async load => ({ ...await load<object>(),
  prisma: { $transaction: f.transaction, asyncTask: { findFirst: f.find } },
}));
vi.mock("../src/lib/api", async () => ({ requireUser:vi.fn(), ApiException:(await import("../src/lib/api-exception")).ApiException }));
vi.mock("../src/lib/studio-generation", async load => ({ ...await load<object>(),
  acceptStudioGeneration: f.accept, readStudioGeneration: f.read, expireStudioGenerations: vi.fn(),
}));
vi.mock("../src/lib/studio-generation-policy", async load => ({ ...await load<object>(), requireStudioGenerationServices: vi.fn() }));
vi.mock("../src/lib/studio-materials", () => ({ requireStudioMaterialProject: vi.fn() }));
vi.mock("../src/lib/studio-generation-artifacts", () => ({ requireArtifactWrite: vi.fn() }));
vi.mock("../src/lib/studio-generation-edit", async load => ({ ...await load<object>(), resolveStudioSelectedMaterial: async () => ({ assetId: "product" }) }));
vi.mock("../src/lib/studio-brand-materials", () => ({ requireTrustedStudioBrandProjectMaterial: async () => ({ fileName: "shirt", width: 100, height: 100 }) }));
vi.mock("../src/lib/studio-project-context", () => ({ freezeStudioProjectContext: f.context }));
vi.mock("../src/lib/rules", () => ({ getConfirmedRules: f.rules }));
vi.mock("../src/lib/studio-generation-queue", () => ({ enqueueStudioGeneration: f.enqueue }));
vi.mock("../src/lib/studio-copywriting-queue", () => ({ enqueueStudioCopywriting: vi.fn() }));

import { hashStudioPayload } from "../src/lib/studio-generation-policy";
import { inspectPosterDrafts, confirmPosterAppearance, confirmPosterSet, confirmSolEdit, createPosterBrief } from "../src/lib/sol-poster-brief";
const input = { mutationId: "11111111-1111-4111-8111-111111111111", documentRevision: 1, contextRevision: 1,
  target: { shapeId: "shape:shirt", assetSha256: "a".repeat(64) }, conversation: { message: "夏季海报" } };
const rules = [{ id: "logo", strength:"STRONG", summary: "固定品牌标志", evidence: [{ assetId: "logo-v1" }] },
  { id: "color", strength:"WEAK", summary: "品牌主色", structured: { hex: "#5177aa" } }];
const imageRequestId = "sgr_" + "b".repeat(32);

beforeEach(() => {
  vi.resetAllMocks();
  bindTestPilot("author");
  vi.stubEnv("DEEPFLARE_V2_ENABLED", "1");
  vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS", "ws");
  vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH", "1");
  vi.stubEnv("SOL_DSH_ENABLED", "1");
  f.context.mockResolvedValue({ materials: [], facts: { goal: "", audience: "students" } });
  const document = async () => ({ workspaceId: "ws", revision: 1, canvas: "canvas" });
  const tx = { project:{findFirst:f.project,findMany:f.campaigns}, $queryRaw: vi.fn(), studioGenerationRequest:{findMany:f.history}, asyncTask: { findMany:async()=>[], count: async () => 0, findUnique: vi.fn(), findFirst: f.find, findFirstOrThrow: f.find, create: f.create, update: f.update },
    editorDocument: { findUnique: document, findUniqueOrThrow: document },
    workbenchProjectState: { findUnique: async () => null }, brandWorkspace: { findUniqueOrThrow: async () => ({ name: "brand" }) } };
  f.transaction.mockImplementation(callback => callback(tx));
  f.create.mockImplementation(({ data }) => ({ ...data, status: "PENDING", createdAt: new Date(), error: null }));
  f.rules.mockResolvedValue(rules);
  f.accept.mockResolvedValue({ id: imageRequestId, jobData: {} });
});
afterEach(() => vi.unstubAllEnvs());

it("checks the authenticated user on direct HTTP requests even with a claimed pilot ID in the payload",async()=>{
  const api=await import("../src/lib/api");
  const handler=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
  vi.mocked(api.requireUser).mockResolvedValue({id:"colleague"} as Awaited<ReturnType<typeof api.requireUser>>);
  const url="http://localhost:3000/api/workspaces/ws/projects/project/sol-poster-brief";
  for(const action of ["plan","confirm-appearance","confirm-set","confirm-edit","prepare-canvas"]){
    const req=new Request(url,{method:"POST",headers:{"Origin":"http://localhost:3000","X-Novart-User":"colleague","Content-Type":"application/json"},body:JSON.stringify({...input,action,userId:"author"})});
    expect((await handler.POST(req,{params:Promise.resolve({wsId:"ws",projectId:"project"})})).status).toBe(403);
  }
  expect(f.transaction).not.toHaveBeenCalled();
  expect(f.enqueue).not.toHaveBeenCalled();
});

it("checks the owner's historical canvas receipt after model closure while generation stays closed",async()=>{
  const {requireUser}=await import("../src/lib/api");
  const {POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
  vi.mocked(requireUser).mockResolvedValue({id:"author"} as Awaited<ReturnType<typeof requireUser>>);
  vi.stubEnv("SOL_PILOT_BINDING_ID","");
  vi.stubEnv("SOL_DSH_ENABLED","0");
  vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","paused");
  f.find.mockResolvedValue(null);
  const post=(action:string)=>POST(new Request("http://localhost/api/workspaces/ws/projects/project/sol-poster-brief",{
    method:"POST",headers:{"X-Novart-User":"author","Content-Type":"application/json"},
    body:JSON.stringify({action,briefId:"spb_"+"b".repeat(64),target:input.target,contextRevision:1,documentRevision:1}),
  }),{params:Promise.resolve({wsId:"ws",projectId:"project"})});
  expect((await post("prepare-canvas")).status).toBe(409);
  expect(f.find).toHaveBeenCalledWith({where:expect.objectContaining({workspaceId:"ws",refId:"project",inputJson:{path:["userId"],equals:"author"}})});
  for(const action of ["plan","confirm-set","confirm-edit","confirm-appearance"])expect((await post(action)).status).toBe(503);
  expect(f.create).not.toHaveBeenCalled();
  expect(f.enqueue).not.toHaveBeenCalled();
});

async function completedBrief(styleAssetId?: string, message = input.conversation.message) {
  const brief = await createPosterBrief("ws", "project", "author", {...input, styleAssetId, conversation:{message}});
  const row = await f.create.mock.results[0]!.value;
  row.status = "SUCCEEDED";
  row.resultJson = { model: "test", choices: { appearance: "正面主视", scene: "陈列台", detail: "引线标注" } };
  f.find.mockResolvedValue(row);
  const confirmation = { action: "confirm-appearance", briefId: brief.id, target: input.target, contextRevision: 1, documentRevision: 1 };
  return { row, confirm: () => confirmPosterAppearance("ws", "project", "author", confirmation) };
}

it("pins a painted Sol edit to the approved image and returns its original task on a matching replay", async () => {
  const {row}=await completedBrief();
  const original="只改横稿墙色，桌面、植物、风扇和标题保持原样。";
  const editInstruction="将墙面改为暖黄色。";
  row.inputJson.input.conversation={message:original,access:"prepare-edit"};
  row.resultJson={model:"test",audit:{skill:"targeted-revision/v1"},review:{recommendation:editInstruction,editInstruction,
    versionId:null,checkedHash:null,evidence:[]}};
  f.update.mockImplementation(({data})=>Object.assign(row,data));
  const accepted={requestId:imageRequestId};
  f.read.mockResolvedValue(accepted);
  const png=async (width:number,height:number)=>"data:image/png;base64,"+(await sharp({create:{width,height,channels:3,background:"white"}}).png().toBuffer()).toString("base64");
  const mask=await png(100,100);
  const command={action:"confirm-edit",briefId:row.id,target:input.target,documentRevision:1,contextRevision:1,mask};
  vi.stubEnv("STUDIO_INPAINT_ENABLED","1");
  await expect(confirmSolEdit("ws","project","author",command)).rejects.toMatchObject({status:503});
  vi.stubEnv("SOL_PILOT_EDIT_BINDING",JSON.stringify({bindingId:"test-binding",model:"gpt-image-2.6-sunburst",
    baseUrl:"https://unit.invalid/v1",apiKey:"fixture"}));
  await expect(confirmSolEdit("ws","project","author",{...command,mask:await png(101,100)})).rejects.toMatchObject({status:422});
  await expect(confirmSolEdit("ws","project","author",{...command,target:{...command.target,assetSha256:"d".repeat(64)}})).rejects.toMatchObject({status:409});
  expect(f.accept).not.toHaveBeenCalled();
  await expect(confirmSolEdit("ws","project","author",command)).resolves.toEqual(accepted);
  const prompt=f.accept.mock.calls[0]![2].prompt;
  expect(prompt).toContain(original);
  expect(prompt).toContain(editInstruction);
  expect(row.resultJson.editPromptSha256).toBe(createHash("sha256").update(prompt).digest("hex"));
  expect(f.accept.mock.calls[0]![4]).toMatchObject({solPilotBindingId:"test-binding",solKnowledgeBriefId:row.id,
    imageTool:{operation:"inpaint",mask},imageToolInputHash:row.resultJson.editMaskHash,
    intent:{targetReferenceId:"product",requestedSize:{width:100,height:100},prompt}});
  await expect(confirmSolEdit("ws","project","author",command)).resolves.toEqual(accepted);
  await expect(confirmSolEdit("ws","project","author",{...command,mask:undefined})).rejects.toMatchObject({status:409});
  expect(f.accept).toHaveBeenCalledTimes(1);
  expect(f.enqueue).toHaveBeenCalledTimes(1);
});

describe("Sol approval binds the full rule set before reserving a generation", () => {
  it("rejects a second member before accessing project data or reserving quota", async () => {
    await expect(createPosterBrief("ws","project","colleague",input)).rejects.toMatchObject({status:403});
    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.enqueue).not.toHaveBeenCalled();
  });
  it("binds the configured preview planner and the explicitly selected style as the second image", async () => {
    vi.stubEnv("SOL_DSH_ENABLED", "");
    const style = {role:"STYLE", assetId:"style", assetSha256:"c".repeat(64), name:"夏季构图", width:100, height:100, versionId:null};
    f.context.mockResolvedValue({materials:[style],facts:{goal:"",audience:"students"}});
    const {row, confirm} = await completedBrief(style.assetId);
    expect(row.inputJson.planner).toBe("company");
    await confirm();
    expect(f.accept.mock.lastCall?.[4].references.map((r: {assetId:string}) => r.assetId)).toEqual(["product", "style"]);
    f.context.mockResolvedValue({materials:[],facts:{goal:"",audience:"students"}});
    await expect(confirm()).rejects.toMatchObject({status:409});
    expect(f.accept).toHaveBeenCalledTimes(1);
  });
  it("rejects a submitted reference that is not a saved project style", async () => {
    await expect(completedBrief("other-project-style")).rejects.toMatchObject({status:422});
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each([
    { evidence: [{ assetId: "logo-v2" }] },
    { strength: "FORBIDDEN" },
    { structured: { hex: "#ffffff" } },
  ])("rejects changed rule details under the same summaries", async change => {
    const { confirm } = await completedBrief();
    f.rules.mockResolvedValue([{ ...rules[0], ...change }, rules[1]]);
    await expect(confirm()).rejects.toMatchObject({ status: 409 });
    expect(f.accept).not.toHaveBeenCalled();
  });
  it("preserves confirmed rule strengths without invalidating the identity of earlier sessions",async()=>{
    const {row}=await completedBrief();
    const {ruleStrengths,...legacyFacts}=row.inputJson.facts;
    expect(ruleStrengths).toEqual(["STRONG","WEAK"]);
    const oldAffinity=createHash("sha256").update(JSON.stringify(["ws","project","author","product",input.target.assetSha256,input.target.shapeId,
      input.contextRevision,legacyFacts,row.inputJson.brandRulesHash])).digest("hex");
    expect(row.inputJson.session.affinity).toBe(oldAffinity);
  });
  it("requires a new brief for legacy approvals and still reads a previously accepted receipt", async () => {
    const { row, confirm } = await completedBrief();
    delete row.inputJson.brandRulesHash;
    await expect(confirm()).rejects.toMatchObject({ status: 409 });
    row.resultJson.imageRequestId = imageRequestId;
    await confirm();
    expect(f.read).toHaveBeenCalledWith("ws", "author", { projectId: "project", requestId: imageRequestId });
    expect(f.accept).not.toHaveBeenCalled();
  });
  it("returns the saved image receipt when another confirmation commits before a local conflict", async () => {
    const { row, confirm } = await completedBrief();
    f.accept.mockImplementationOnce(async () => {
      row.resultJson.imageRequestId = imageRequestId;
      throw new Error("confirmation outcome unknown");
    });
    await confirm();
    expect(f.read).toHaveBeenCalledWith("ws", "author", {projectId:"project",requestId:imageRequestId});
    expect(f.enqueue).not.toHaveBeenCalled();
  });
  it.each(["正面柔光，主标题写停用试点文案","将「停用试点文案」作为主标题"])("keeps excluded lettering outside generation intake: %s",async composition=>{
    const {row,confirm}=await completedBrief();
    row.inputJson.session.designNotes="海报不要写「停用试点文案」";
    row.inputJson.facts.approvedCopy="准用文案\n停用试点文案";
    row.resultJson.choices.appearance=composition;
    await expect(confirm()).rejects.toMatchObject({status:422,message:expect.stringContaining("第 1 稿")});
    expect(f.accept).not.toHaveBeenCalled();expect(f.enqueue).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();
  });
  it("checks every pending design before accepting the first, and keeps saved sets readable",async()=>{
    const {row}=await completedBrief();
    row.inputJson.session.designNotes="不要写「光」，不要写「旧夏」";
    row.resultJson={model:"fixture",design:{items:[
      {title:"光",direction:"以逆光构图；已排除旧夏",ratio:"1:1"},
      {title:"促销横版",direction:"主标题写‘光’",ratio:"16:9"},
      {title:"标题写旧夏",direction:"使用侧光",ratio:"1:1"}]}};
    const command={action:"confirm-set",briefId:row.id,target:input.target,contextRevision:1,documentRevision:1};
    await expect(confirmPosterSet("ws","project","author",command)).rejects.toMatchObject({status:422,message:expect.stringContaining("第 2 稿、第 3 稿")});
    expect(f.accept).not.toHaveBeenCalled();expect(f.enqueue).not.toHaveBeenCalled();
    const saved=["1","2","3"].map(n=>"sgr_"+n.repeat(32));
    row.resultJson.deliveries=saved;
    await confirmPosterSet("ws","project","author",command);
    expect(f.read.mock.calls.map(c=>c[2].requestId)).toEqual(saved);expect(f.accept).not.toHaveBeenCalled();
  });
  it("uses each confirmed composition and common visual constraints without forwarding the batch brief or internal labels",async()=>{
    const memory="项目经验（审稿经验，第 1 版） 局部改墙色时，把桌面单列为保护区域，审稿时与原图对照桌面色温";
    const combined="设计方稿和横稿。横稿用竖向分割线，另交一张方稿。";
    const {row}=await completedBrief(undefined,combined);
    row.inputJson.facts={...row.inputJson.facts,goal:"批次内控目标",
      approvedCopy:"初夏新意",visualRequirements:memory};
    const campaign={id:"spring",name:"春季桌面",campaign:"春季场景",startDate:null,endDate:null,tags:["自然光"],assetLinks:[]};
    const key={id:campaign.id,kind:"campaign",version:hashStudioPayload(campaign)};
    f.project.mockResolvedValue({id:"project"});
    f.campaigns.mockResolvedValue([campaign]);
    row.resultJson={model:"fixture",design:{rationale:"仅供设计师查看的创意说明",items:[
      {title:"内部验收方稿",direction:"风扇居中",ratio:"1:1"},
      {title:"内部验收横稿",direction:"从侧面拍桌上风扇",ratio:"16:9"}]},
      sources:{search:{kind:"campaign",query:"春季",year:null},candidates:[key],selected:key,currentOnly:false,
        consulted:[{key,imageIds:[],claimIds:[]}]}};
    const command={briefId:row.id,target:input.target,contextRevision:1,documentRevision:1};
    const audit=await inspectPosterDrafts("ws","project","author",{...command,action:"audit-generation-inputs",mode:"planned"});
    expect(f.project).toHaveBeenCalledTimes(1);
    expect(f.accept).not.toHaveBeenCalled();
    expect(audit.drafts?.map(d=>d.ratio)).toEqual(["1:1","16:9"]);
    expect(audit.drafts?.map(d=>d.title)).toEqual(["内部验收方稿","内部验收横稿"]);
    expect(audit.drafts?.[0]?.prompt).toMatch(/^只输出一张 1:1 成品。/);
    expect(audit.drafts?.[1]?.prompt).toMatch(/^只输出一张 16:9 成品。/);
    expect(audit.drafts?.[0]?.prompt).toContain("本稿构图：风扇居中");
    expect(audit.drafts?.[0]?.prompt).not.toContain("本稿构图：从侧面拍桌上风扇");
    expect(audit.drafts?.[1]?.prompt).toContain("本稿构图：从侧面拍桌上风扇");
    expect(audit.drafts?.[1]?.prompt).not.toContain("本稿构图：风扇居中");
    for(const draft of audit.drafts!){
      expect(draft.prompt).toContain("参考里的公司名、标志和文案不用于本稿");
      expect(draft.prompt).toContain(memory);
      expect(draft.prompt).toContain("初夏新意");
      for(const metadata of [combined,"brand","shirt","批次内控目标","内部验收","仅供设计师查看的创意说明"])
        expect(draft.prompt).not.toContain(metadata);
      expect(draft.consulted).toMatchObject([{key,optionalCaseIncluded:true}]);
    }
    f.project.mockClear();
    await confirmPosterSet("ws","project","author",{...command,action:"confirm-set"});
    expect(f.project).toHaveBeenCalledTimes(1);
    expect(f.accept.mock.calls.map(call=>call[2].prompt)).toEqual(audit.drafts!.map(d=>d.prompt));
  });
  it("preserves light and composition vocabulary and explicit negative instructions",async()=>{
    const {row,confirm}=await completedBrief();
    row.inputJson.session.designNotes="不要写「光」，不要写「旧夏」";
    const appearance="已排除旧夏，逆光构图；不要在标题写旧夏；不把「旧夏」作为主标题；主标题使用光影效果；主标题写“夏日新品”配合柔光。";
    row.resultJson.choices.appearance=appearance;
    await confirm();
    expect(f.accept.mock.calls[0]![2].prompt).toContain(appearance);
    expect(f.accept.mock.calls[0]![4].studioFidelityBrief).toMatchObject({
      userRequest: "不要写「光」，不要写「旧夏」", productSha256: input.target.assetSha256,
      creativeDirection: appearance,
    });
  });
  it("accepts three distinct deliverables in one transaction and replays all three saved IDs", async()=>{
    const {row}=await completedBrief();
    const choices={appearance:"沿纸张折痕留出光带",scene:"从雨夜电车窗的倒影里看见商品",detail:"以边缘倒角和织物纹理呼应"};
    row.resultJson.choices=choices;
    row.inputJson.session.audience="";
    row.resultJson.audit={nextStep:"ready"};
    const ids=["1","2","3"].map(x=>"sgr_"+x.repeat(32));
    ids.forEach(id=>f.accept.mockResolvedValueOnce({id,jobData:{}}));
    f.update.mockImplementationOnce(async({data})=>Object.assign(row,data));
    const command={action:"confirm-set",briefId:row.id,target:input.target,contextRevision:1,documentRevision:1};
    const {POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
    const {requireUser}=await import("../src/lib/api");
    vi.mocked(requireUser).mockResolvedValue({id:"author"} as Awaited<ReturnType<typeof requireUser>>);
    vi.stubEnv("SOL_PILOT_BINDING_ID","");
    const preview=await POST(new Request("http://localhost/api/audit",{method:"POST",headers:{
      Origin:"http://localhost","Content-Type":"application/json","X-Novart-User":"author"},
      body:JSON.stringify({...command,action:"audit-generation-inputs"}),
    }),{params:Promise.resolve({wsId:"ws",projectId:"project"})});
    expect(preview.status).toBe(200);
    const {drafts}=await preview.json();
    expect(drafts).toHaveLength(3);
    expect(f.accept).not.toHaveBeenCalled();
    expect(f.enqueue).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    bindTestPilot("author");
    await confirmPosterSet("ws","project","author",command);
    expect(drafts.map((draft:{prompt:string})=>draft.prompt)).toEqual(f.accept.mock.calls.map(call=>call[2].prompt));
    expect(row.resultJson.generationInputs).toEqual(ids.map((requestId,i)=>expect.objectContaining({requestId,confirmedBy:"author",
      promptSha256:drafts[i].promptSha256,optionalGrounding:"no-research",direction:drafts[i].direction,techniques:[]})));
    expect(f.accept.mock.calls.map(call=>call[2].prompt)).toEqual([
      expect.stringContaining("商品外观海报"),expect.stringContaining("商品使用场景海报"),expect.stringContaining("商品卖点细节海报")]);
    expect(f.accept.mock.calls.map(call=>call[2].prompt)).toEqual(Object.values(choices).map(value=>expect.stringContaining(value)));
    expect(f.accept.mock.calls.every(call=>!call[2].prompt.includes("受众："))).toBe(true);
    expect(row.resultJson.imageSet).toEqual({appearance:ids[0],scene:ids[1],detail:ids[2]});
    await confirmPosterSet("ws","project","author",command);
    expect(f.accept).toHaveBeenCalledTimes(3);expect(f.enqueue).toHaveBeenCalledTimes(3);
    expect(f.read.mock.calls.slice(-3).map(x=>x[2].requestId)).toEqual(ids);
    // Requests accepted by an earlier version retain their actual material/hash; absent historic approvals stay unknown.
    delete row.resultJson.generationInputs;
    vi.stubEnv("SOL_PILOT_BINDING_ID","");
    f.history.mockResolvedValueOnce(ids.map((id,i)=>({id,prompt:drafts[i].prompt,sizeSelection:{ratioKey:"1:1"},
      artifacts:[{versionId:"v"+i,sha256:"a".repeat(64),version:{params:{}}}]})));
    const history=await POST(new Request("http://localhost/api/audit",{method:"POST",headers:{
      Origin:"http://localhost","Content-Type":"application/json","X-Novart-User":"author"},
      body:JSON.stringify({...command,action:"audit-generation-inputs",mode:"accepted"}),
    }),{params:Promise.resolve({wsId:"ws",projectId:"project"})});
    expect(history.status).toBe(200);
    const {accepted}=await history.json();
    expect(accepted[1]).toMatchObject({requestId:ids[1],audit:null,acceptedPromptSha256:drafts[1].promptSha256,
      archives:[{versionId:"v1",sha256:"a".repeat(64),provider:null}]});
    expect(f.accept).toHaveBeenCalledTimes(3);

  });
  it.each([undefined,{nextStep:"ask_audience"}])("keeps unanswered old and explicit audience questions outside the paid path",async audit=>{
    const {row,confirm}=await completedBrief();
    row.inputJson.session.audience="";
    row.resultJson.audit=audit;
    await expect(confirm()).rejects.toMatchObject({status:409});
    expect(f.accept).not.toHaveBeenCalled();
  });
  it("keeps a text-only proposal and a clarifying question outside image confirmation",async()=>{
    const {row,confirm}=await completedBrief();
    for(const extra of [{directions:{items:[{title:"倒影",idea:"用反射表达时间"}]}},{question:"画面需要保留包装文字吗？"}]){
      row.resultJson={model:"fixture",audit:{skill:"brand-poster/v1"},review:{recommendation:"请看设计说明",editInstruction:null,evidence:[],checkedHash:null,versionId:null,...extra}};
      await expect(confirm()).rejects.toMatchObject({status:409});
    }
    expect(f.accept).not.toHaveBeenCalled();
  });
  it("keeps a pre-existing appearance and enqueues nothing when quota rejects the last member",async()=>{
    const {row}=await completedBrief();
    row.resultJson.imageRequestId=imageRequestId;
    f.accept.mockResolvedValueOnce({id:"sgr_"+"1".repeat(32),jobData:{}}).mockRejectedValueOnce(new Error("quota"));
    await expect(confirmPosterSet("ws","project","author",{action:"confirm-set",briefId:row.id,target:input.target,contextRevision:1,documentRevision:1})).rejects.toThrow("quota");
    expect(f.accept.mock.calls[0]![2].prompt).toContain("商品使用场景海报");expect(f.update).not.toHaveBeenCalled();expect(f.enqueue).not.toHaveBeenCalled();
  });
  it("blocks an unchosen past campaign before reserving quota",async()=>{
    const {row,confirm}=await completedBrief();
    row.resultJson.sources={search:{kind:"campaign",year:2025,query:"夏季"},candidates:[],currentOnly:false,selected:null};
    await expect(confirm()).rejects.toMatchObject({status:409});
    expect(f.accept).not.toHaveBeenCalled();
  });
  it("accepts unchanged reordered rules in the serializable quota transaction", async () => {
    const { confirm } = await completedBrief();
    f.rules.mockResolvedValue([...rules].reverse());
    await confirm();
    expect(f.transaction).toHaveBeenLastCalledWith(expect.any(Function), { isolationLevel: "Serializable", timeout: 15000 });
    expect(f.accept).toHaveBeenCalledOnce();
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ data: { resultJson: expect.objectContaining({ imageRequestId }) } }));
    expect(f.enqueue).toHaveBeenCalledOnce();
  });
});
