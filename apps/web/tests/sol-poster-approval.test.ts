import { bindTestPilot } from "./sol-pilot-fixture";
import { posterCopyPolicy } from "../src/lib/sol-poster-copy";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

const f = vi.hoisted(() => ({
  currentCases:vi.fn(), getChat:vi.fn(), workerRow:vi.fn(), workerUpdates:vi.fn(), access:vi.fn(),
  transaction: vi.fn(), sessionRows:vi.fn(), find: vi.fn(), create: vi.fn(), update: vi.fn(), rules: vi.fn(),
  project: vi.fn(), campaigns: vi.fn(), accept: vi.fn(), read: vi.fn(), history:vi.fn(), enqueue: vi.fn(), context: vi.fn(),
}));
vi.mock("@brandai/db", async load => ({ ...await load<object>(),
  prisma: { $transaction: f.transaction, asyncTask: { findFirst: f.find,findUnique:f.workerRow,updateMany:f.workerUpdates,count:async()=>1 },
    user:{findUnique:async()=>({isActive:true})} },
}));
vi.mock("../src/lib/inspiration/service", () => ({currentCases:f.currentCases,requireEnabled:vi.fn(),getChat:f.getChat}));
vi.mock("../src/lib/api", async () => ({ requireUser:vi.fn(), ApiException:(await import("../src/lib/api-exception")).ApiException }));
vi.mock("../src/lib/studio-generation", async load => ({ ...await load<object>(),
  acceptStudioGeneration: f.accept, readStudioGeneration: f.read, expireStudioGenerations: vi.fn(),
}));
vi.mock("../src/lib/studio-generation-policy", async load => ({ ...await load<object>(), requireStudioGenerationServices: vi.fn() }));
vi.mock("../src/lib/studio-materials", () => ({ requireStudioMaterialProject: f.access }));
vi.mock("../src/lib/studio-generation-artifacts", () => ({ requireArtifactWrite: vi.fn() }));
vi.mock("../src/lib/studio-generation-edit", async load => ({ ...await load<object>(), resolveStudioSelectedMaterial: async () => ({ assetId: "product" }) }));
vi.mock("../src/lib/studio-brand-materials", () => ({ requireTrustedStudioBrandProjectMaterial: async () => ({ fileName: "shirt", width: 100, height: 100 }) }));
vi.mock("../src/lib/studio-project-context", () => ({ freezeStudioProjectContext: f.context }));
vi.mock("../src/lib/rules", () => ({ getConfirmedRules: f.rules }));
vi.mock("../src/lib/studio-generation-queue", () => ({ enqueueStudioGeneration: f.enqueue }));
vi.mock("../src/lib/studio-copywriting-queue", () => ({ enqueueStudioCopywriting: vi.fn() }));

import { hashStudioPayload } from "../src/lib/studio-generation-policy";
import { inspectPosterDrafts, confirmPosterAppearance, confirmPosterSet, confirmSolEdit, createPosterBrief,runPosterBrief,readCanvasBrief } from "../src/lib/sol-poster-brief";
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
  f.sessionRows.mockResolvedValue([]);
  f.context.mockResolvedValue({ materials: [], facts: { goal: "", audience: "students" } });
  const document = async () => ({ workspaceId: "ws", revision: 1, canvas: "canvas" });
  const tx = { project:{findFirst:f.project,findMany:f.campaigns}, $queryRaw: vi.fn(), studioGenerationRequest:{findMany:f.history}, asyncTask: { findMany:f.sessionRows, count: async () => 0, findUnique: vi.fn(), findFirst: f.find, findFirstOrThrow: f.find, create: f.create, update: f.update },
    editorDocument: { findUnique: document, findUniqueOrThrow: document },
    workbenchProjectState: { findUnique: async () => null }, brandWorkspace: { findUniqueOrThrow: async () => ({ name: "brand" }) } };
  f.transaction.mockImplementation(callback => callback(tx));
  f.create.mockImplementation(({ data }) => ({ ...data, status: "PENDING", createdAt: new Date(), error: null }));
  f.rules.mockResolvedValue(rules);
  f.accept.mockResolvedValue({ id: imageRequestId, jobData: {} });
});
afterEach(() => vi.unstubAllEnvs());

it("rechecks each exact inspiration at intake, before Worker dispatch and on reopen, without title fallback",async()=>{
  const {requireUser}=await import("../src/lib/api");
  const {POST}=await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
  vi.mocked(requireUser).mockResolvedValue({id:"author"} as Awaited<ReturnType<typeof requireUser>>);
  f.access.mockResolvedValue({canWrite:true});
  const source={libraryId:"library-a",caseId:"case",revision:3,imageId:"chosen",aspect:"构图",note:"使用留白"};
  const inspiration=[source,{...source,libraryId:"library-b",aspect:"配色"}];
  const message="只参考所选案例。研究小结："+"字".repeat(3000);
  const body={...input,conversation:{message,access:"suggest",inspiration}};
  const post=(payload:unknown,board=true)=>POST(new Request("http://localhost/api/workspaces/ws/projects/project/sol-poster-brief",{
    method:"POST",headers:{"X-Novart-User":"author","Content-Type":"application/json",...(board && {"X-Sol-Inspiration":"1"})},
    body:JSON.stringify(payload),
  }),{params:Promise.resolve({wsId:"ws",projectId:"project"})});
  expect((await post(body,false)).status).toBe(413);
  expect((await post({...body,action:"confirm-appearance"})).status).toBe(422);
  expect((await post({...body,conversation:{...body.conversation,inspectImage:true}})).status).toBe(422);
  let revoked=true;
  f.currentCases.mockImplementation(async(ws,libraryId,caseIds)=>{
    expect([ws,caseIds]).toEqual(["ws",["case"]]);
    return {cases:[{libraryId,caseId:"case",title:"同一个标题",revision:3,images:[{imageId:"chosen"}],
      analysisAllowed:!(revoked && libraryId==="library-b")}]};
  });
  expect((await post(body)).status).toBe(409);
  expect(f.create).not.toHaveBeenCalled();
  revoked=false;
  const response=await post(body);
  expect(response.status).toBe(202);
  const result=await response.json();
  expect(result.inspiration.map((r:typeof source)=>r.libraryId)).toEqual(["library-a","library-b"]);
  const row=await f.create.mock.results[0]!.value;
  expect(row.inputJson.seenInspiration).toEqual(inspiration);
  expect(JSON.stringify(row.inputJson)).not.toContain("同一个标题");
  f.workerRow.mockResolvedValue(row);
  f.workerUpdates.mockResolvedValue({count:1});
  revoked=true;
  f.currentCases.mockClear();
  await runPosterBrief(row.id);
  expect(f.currentCases).toHaveBeenCalledTimes(2);
  expect(f.workerUpdates.mock.lastCall?.[0].data).toMatchObject({status:"FAILED",error:expect.stringContaining("指定案例")});
  expect(f.enqueue).not.toHaveBeenCalled();
  row.status="SUCCEEDED";
  row.resultJson={model:"test",audit:{skill:"design-research/v1"},
    review:{recommendation:"敏感回复",versionId:null,checkedHash:null,evidence:[],editInstruction:null}};
  f.find.mockResolvedValue(row);
  const read=()=>readCanvasBrief("ws","project","author",row.id);
  const redacted=await read();
  expect(redacted.inspirationStale).toBe(true);
  expect(JSON.stringify(redacted)).not.toMatch(/同一个标题|敏感回复|使用留白|研究小结/);
  f.sessionRows.mockResolvedValue([row]);
  const follow=(access:string)=>createPosterBrief("ws","project","author",{...input,mutationId:crypto.randomUUID(),
    conversation:{message:"再说具体一点",parentId:row.id,access}});
  await expect(follow("suggest")).rejects.toThrow("指定案例");
  revoked=false;
  expect((await read()).review?.recommendation).toBe("敏感回复");
  await expect(follow("prepare-edit")).rejects.toThrow("指定案例");
  await expect(follow("suggest")).resolves.toMatchObject({conversation:{resumed:true}});
  expect((await f.create.mock.results.at(-1)!.value).inputJson.seenInspiration).toEqual(inspiration);
  f.access.mockResolvedValue({canWrite:false});
  expect((await read()).inspirationStale).toBe(true);
});

it("uses an owner-scoped research ID only, requiring all original citations at dispatch and again on reopen",async()=>{
  const {currentInspiration}=await import("../src/lib/sol-inspiration-context");
  const researchId="cma1234567890123456789012";
  const inspiration=["one","two"].map(caseId=>({libraryId:"library",caseId,revision:1,aspect:"整体"}));
  const citations=inspiration.map(ref=>({...ref,title:"同名",analysisAllowed:true}));
  const answer="原始研究摘要"+"侧光".repeat(500);
  const chat={id:researchId,status:"SUCCEEDED",outcome:"answered",answer,citations};
  f.access.mockResolvedValue({canWrite:true});
  f.currentCases.mockResolvedValue({cases:citations});
  const submit=()=>createPosterBrief("ws","project","author",{...input,conversation:{
    message:"保留品牌色",access:"suggest",inspiration,researchId}});
  for(const changed of [{id:"other"},{outcome:"unavailable"},{status:"FAILED"},{answer:" "},
    {citations:citations.slice(1)},{citations:[...citations].reverse()},
    ...[{libraryId:"another"},{revision:2},{analysisAllowed:false}].map(update=>({citations:[citations[0],{...citations[1],...update}]}))]){
    f.getChat.mockResolvedValue({...chat,...changed});
    await expect(submit()).rejects.toThrow("指定案例");
  }
  expect(f.create).not.toHaveBeenCalled();
  f.getChat.mockResolvedValue(chat);
  expect((await currentInspiration("ws","author",inspiration,researchId))?.researchExcerpt).toEqual(answer.slice(0,600));
  const {researchExcerpt}=await import("../src/lib/inspiration/research-excerpt");
  expect(researchExcerpt("留白 [a:x,y]，构图 [b:z]",[{caseId:"b"},{caseId:"a"}]).preview)
    .toBe("留白 〔参考 2〕，构图 〔参考 1〕");
  const accepted=await submit();
  expect(f.getChat.mock.lastCall?.slice(0,3)).toEqual(["ws","author",researchId]);
  const row=await f.create.mock.results[0]!.value;
  expect(row.inputJson.seenResearchId).toBe(researchId);
  expect(accepted.researchIncluded).toBe(true);
  expect(JSON.stringify([row.inputJson,accepted])).not.toContain("原始研究摘要");
  f.getChat.mockResolvedValue({...chat,outcome:"unavailable",citations:[]});
  f.workerRow.mockResolvedValue(row);
  f.workerUpdates.mockResolvedValue({count:1});
  await runPosterBrief(row.id);
  expect(f.workerUpdates.mock.lastCall?.[0].data).toMatchObject({status:"FAILED",error:expect.stringContaining("指定案例")});
  f.find.mockResolvedValue(row);
  expect((await readCanvasBrief("ws","project","author",row.id)).inspirationStale).toBe(true);
});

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

it("offers navigation only for the latest intact original photo receipt belonging to the requesting user",async()=>{
  const {latestPhotoReviewRevision}=await import("../src/lib/sol-poster-brief");
  const {row}=await completedBrief();
  const requestId="svi_"+"4".repeat(32);
  const inspect=()=>latestPhotoReviewRevision("ws","project","author");
  row.inputJson.input.conversation={message:"画面有什么可优化的？",access:"review",inspectImage:true};
  row.resultJson={model:"fixture",audit:{skill:"design-critique/v1"},review:{recommendation:"底部有标尺。",versionId:null,
    evidence:["底部可见刻度。"],checkedHash:input.target.assetSha256,editInstruction:null}};
  row.inputJson.visualExecution={requestId,scope:"source_asset",state:"valid",serviceDispatch:"attempted",
    inputSha256:input.target.assetSha256,provider:{requestId,dispatch:"attempted"},localReservation:"reserved",
    settlement:"pending",updatedAt:new Date().toISOString()};
  expect(await inspect()).toBe(1);
  expect(f.find.mock.lastCall?.[0]).toMatchObject({where:{workspaceId:"ws",refId:"project",
    inputJson:{path:["userId"],equals:"author"}},orderBy:[{createdAt:"desc"},{id:"desc"}]});
  row.inputJson.visualExecution.inputSha256="b".repeat(64);
  expect(await inspect()).toBeUndefined();
  row.inputJson.visualExecution.inputSha256=input.target.assetSha256;
  row.inputJson.withdrawnAt=new Date().toISOString();
  expect(await inspect()).toBeUndefined();
  delete row.inputJson.withdrawnAt;
  row.status="FAILED";
  expect(await inspect()).toBeUndefined();
});

describe("requirements and execution checkpoints",()=>{
  async function chain(){
    f.context.mockResolvedValue({materials:[{role:"PRODUCT",assetId:"product",assetSha256:input.target.assetSha256}],
      facts:{goal:"夏季上新",audience:"通勤用户",visualRequirements:"",approvedCopy:"旧口号\n保留文案"}});
    const {row:root}=await completedBrief(undefined,"准备两张独立海报");
    const rows=[root];
    f.sessionRows.mockImplementation(async()=>rows);
    f.find.mockImplementation(async({where})=>where.id ? rows.find(r=>r.id===where.id) : rows.at(-1));
    async function submit(message:string,status:"FAILED"|"SUCCEEDED",options:Record<string,unknown>={}){
      const parentId=rows.at(-1).id;
      await createPosterBrief("ws","project","author",{...input,mutationId:crypto.randomUUID(),
        conversation:{message,parentId,...options}});
      const row=await f.create.mock.results.at(-1)!.value;
      row.status=status;
      row.resultJson=status==="FAILED"?null:{model:"fixture",design:{items:[
        {title:"主图",direction:"柔光下的单件静物",ratio:"1:1"},{title:"场景",direction:"玄关窗光",ratio:"16:9"}]}};
      rows.push(row);
      return row;
    }
    async function prompts(){
      const audit=await inspectPosterDrafts("ws","project","author",{action:"audit-generation-inputs",mode:"planned",
        briefId:rows.at(-1).id,target:input.target,contextRevision:1,documentRevision:1});
      expect(audit.drafts).toHaveLength(2);
      return audit.drafts!.map(d=>d.prompt);
    }
    return {root,submit,prompts};
  }

  function directions(question?:string){
    return {model:"test",audit:{skill:"product-imagery/v1"},
      review:{recommendation:"三组文字方案",editInstruction:null,versionId:null,checkedHash:null,evidence:[],
        ...(question?{question}:{directions:{items:["A","B","C"].map(title=>({title,idea:title}))}})}};
  }

  it("pins unfulfilled changes across clarification, re-targeting, completion and a fresh request",async()=>{
    const {root,submit}=await chain();
    root.resultJson=directions();
    const first=await submit("只改第二个方向","FAILED");
    const scope={briefId:root.id,ordinals:[2],hash:expect.stringMatching(/^[a-f0-9]{64}$/)};
    expect(first.inputJson.directionScope).toEqual(scope);
    const question=await submit("改得轻一点","SUCCEEDED");
    question.resultJson=directions("想改光线还是颜色？");
    expect(question.inputJson.directionScope).toEqual(scope);
    const answer=await submit("改暖光，其他内容不变","FAILED");
    expect(answer.inputJson.directionScope).toEqual(scope);
    const updated=await submit("现在只改第三个方向","SUCCEEDED");
    expect(updated.inputJson.directionScope).toEqual({...scope,ordinals:[3]});
    updated.resultJson=directions();
    const next=await submit("接着聊聊受众","FAILED");
    expect(next.inputJson.directionScope).toBeUndefined();
    const fresh=await submit("另做一组方案","SUCCEEDED",{parentId:undefined});
    expect(fresh.inputJson.directionScope).toBeUndefined();
  });

  it("rejects the wrong source group or changed content even when all three titles still match",async()=>{
    const {root,submit}=await chain();
    root.resultJson=directions();
    const first=await submit("只改第二个方向","FAILED");
    const saved=structuredClone(first.inputJson.directionScope);
    first.inputJson.directionScope.briefId="spb_"+"f".repeat(64);
    await expect(submit("继续","SUCCEEDED")).rejects.toMatchObject({status:409});
    first.inputJson.directionScope=saved;
    root.resultJson.review.directions.items[1].idea="另一版";
    await expect(submit("继续","SUCCEEDED")).rejects.toMatchObject({status:409});
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("cancels only the outstanding revision, then binds a new selection through a clarification",async()=>{
    const {root,submit}=await chain();
    root.resultJson=directions();
    await submit("只改第二个方向","FAILED");
    const cancelled=await submit("取消本次修改，原方案不变。","SUCCEEDED");
    expect(cancelled.inputJson.directionScope.ordinals).toEqual([]);
    cancelled.resultJson={directionCancelled:true};
    const question=await submit("只改第三个方向","SUCCEEDED");
    question.resultJson=directions("改什么颜色？");
    const answer=await submit("蓝色，其他保持原样","SUCCEEDED");
    for(const row of [question,answer])
      expect(row.inputJson.directionScope).toMatchObject({briefId:root.id,ordinals:[3]});
  });

  it("does not let a scoped text turn become a chargeable plan",async()=>{
    const {root,submit,prompts}=await chain();
    root.resultJson=directions();
    await submit("只改第二个方向","SUCCEEDED");
    await expect(prompts()).rejects.toMatchObject({status:409});
    expect(f.accept).not.toHaveBeenCalled();
  });

  it("keeps failed user constraints in both compiled drafts, without restoring actions or authority",async()=>{
    const {root,submit,prompts}=await chain();
    const message="商品往右移十二像素，不要用「旧口号」。";
    const failed=await submit(message,"FAILED",{audience:"骑行用户",access:"prepare-edit"});
    const recovered=await submit("继续","SUCCEEDED");
    expect(recovered.inputJson.sessionParentId).toBe(root.id);
    expect(recovered.inputJson.input.conversation).toEqual({parentId:failed.id,message:"继续"});
    for(const prompt of await prompts()){
      expect(prompt).not.toContain("旧口号");
      expect(prompt).toContain("保留文案");
      expect(prompt).toContain("骑行用户");
    }
    expect(recovered.inputJson.session.designNotes).toBe(["准备两张独立海报",message,"继续"].join("\n"));
    expect(f.accept).not.toHaveBeenCalled();
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("retains consecutive failed revisions and honors a later explicit change, within approved copy only",async()=>{
    const {root,submit,prompts}=await chain();
    await submit("商品往右移，不要用「旧口号」。","FAILED",{audience:"学生"});
    await submit("改为左移，去掉「保留文案」。","FAILED");
    const restored=await submit("继续","SUCCEEDED",{audience:"上班族"});
    expect(restored.inputJson.sessionParentId).toBe(root.id);
    expect(restored.inputJson.session.designNotes).toBe("准备两张独立海报\n商品往右移，不要用「旧口号」。\n改为左移，去掉「保留文案」。\n继续");
    for(const prompt of await prompts()){
      expect(prompt).toContain("上班族");
      expect(prompt).toContain("画面不新增文字");
      expect(prompt).not.toMatch(/旧口号|保留文案/);
    }
    await submit("恢复使用「旧口号」。恢复使用「未经确认」。","SUCCEEDED");
    for(const prompt of await prompts()){
      expect(prompt).toContain("旧口号");
      expect(prompt).not.toMatch(/保留文案|未经确认/);
    }
  });

  it("recovers pre-fix consecutive failures by their parent links, and rejects a broken chain",async()=>{
    const {root,submit,prompts}=await chain();
    const b=await submit("不要用「旧口号」。","FAILED",{audience:"骑行用户"});
    const c=await submit("用柔和的散射光","FAILED");
    c.inputJson.session.designNotes=root.inputJson.session.designNotes+"\n用柔和的散射光";
    c.inputJson.session.audience=root.inputJson.session.audience;
    c.inputJson.input.conversation.parentId="spb_"+"9".repeat(64);
    await expect(submit("继续","SUCCEEDED")).rejects.toMatchObject({status:409});
    c.inputJson.input.conversation.parentId=b.id;
    await submit("继续","SUCCEEDED");
    for(const prompt of await prompts()){
      expect(prompt).not.toContain("旧口号");
      expect(prompt).toContain("骑行用户");
    }
  });

  it("keeps ambiguous reversals excluded and never authorizes new copy",()=>{
    const allowed="旧口号\n保留文案", ban="不要用「旧口号」。";
    for(const ambiguous of ["恢复使用「旧口号」？","不要恢复使用「旧口号」。","如果有必要，恢复使用「旧口号」。","恢复使用「旧」。"]){
      expect(posterCopyPolicy(ban+"\n"+ambiguous,allowed).copy).toBe("保留文案");
    }
    expect(posterCopyPolicy(ban+"\n恢复使用「旧口号」。\n"+ban,allowed).copy).toBe("保留文案");
    expect(posterCopyPolicy(ban+"\n恢复使用「旧口号」。","保留文案").copy).toBe("保留文案");
  });

  it("keeps the first failed request without claiming to resume a checkpoint",async()=>{
    const {root,submit}=await chain();
    root.status="FAILED";root.resultJson=null;
    const next=await submit("继续","SUCCEEDED");
    expect(next.inputJson.session).toMatchObject({resume:false,designNotes:"准备两张独立海报\n继续"});
    expect(next.inputJson.session.id).not.toBe(root.inputJson.session.id);
    expect(next.inputJson.sessionParentId).toBeUndefined();
  });

  it("does not reuse a stopped, withdrawn or changed target, and leaves a fresh brief independent",async()=>{
    const {submit}=await chain();
    const failed=await submit("去掉「旧口号」","FAILED");
    const saved=structuredClone(failed.inputJson);
    for(const change of [{sessionStopped:true},{withdrawnAt:new Date().toISOString()},
      {session:{...saved.session,affinity:"another-product"}},{pilotBindingId:"other"}]){
      failed.inputJson={...saved,...change};
      await expect(submit("继续","SUCCEEDED")).rejects.toMatchObject({status:409});
    }
    failed.inputJson=saved;
    const fresh=await submit("独立新需求","SUCCEEDED",{parentId:undefined});
    expect(fresh.inputJson.session).toMatchObject({resume:false,designNotes:"独立新需求"});
    expect(fresh.inputJson.sessionParentId).toBeUndefined();
  });
});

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
  it.each([
    {rationale:"方稿 2048 × 2048，横稿 2560 × 1440",direction:"远观展台"},
    {rationale:"",direction:"输出为 2560px × 1440px 的横幅"},
    {rationale:"",direction:"横版成品 2K"},
    {rationale:"",direction:"输出 1024×1024"},
  ])("blocks conflicting Sol output dimensions before the first reservation but never redispatches accepted work ($direction)",async({rationale,direction})=>{
    const {row}=await completedBrief();
    row.resultJson={model:"fixture",design:{...(rationale && {rationale}),items:[
      {title:"方稿",direction:"近景居中",ratio:"1:1"},{title:"横稿",direction,ratio:"16:9"}]}};
    const command={action:"confirm-set",briefId:row.id,target:input.target,contextRevision:1,documentRevision:1};
    await expect(confirmPosterSet("ws","project","author",command)).rejects.toMatchObject({status:422,message:expect.stringContaining("1K")});
    expect(f.accept).not.toHaveBeenCalled();expect(f.enqueue).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();
    const saved=["1","2"].map(n=>"sgr_"+n.repeat(32));
    row.resultJson.deliveries=saved;
    await confirmPosterSet("ws","project","author",command);
    expect(f.read.mock.calls.map(c=>c[2].requestId)).toEqual(saved);
    expect(f.accept).not.toHaveBeenCalled();expect(f.enqueue).not.toHaveBeenCalled();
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
    expect(audit.drafts?.map(d=>d.requestedSize)).toEqual([{width:1024,height:1024},{width:1280,height:720}]);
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
    expect(f.accept.mock.calls.map(call=>call[2].sizeSelection)).toEqual([
      {ratioKey:"1:1",resolutionTier:"1K"},{ratioKey:"16:9",resolutionTier:"1K"},
    ]);
    expect(f.accept.mock.calls.map(call=>call[4].intent.requestedSize)).toEqual(audit.drafts!.map(d=>d.requestedSize));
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
      artifacts:[{versionId:"v"+i,sha256:"a".repeat(64),version:{params:{},...(i===1 && {width:1279,height:720})}}]})));
    const history=await POST(new Request("http://localhost/api/audit",{method:"POST",headers:{
      Origin:"http://localhost","Content-Type":"application/json","X-Novart-User":"author"},
      body:JSON.stringify({...command,action:"audit-generation-inputs",mode:"accepted"}),
    }),{params:Promise.resolve({wsId:"ws",projectId:"project"})});
    expect(history.status).toBe(200);
    const {accepted}=await history.json();
    expect(accepted[1]).toMatchObject({requestId:ids[1],audit:null,acceptedPromptSha256:drafts[1].promptSha256,
      archives:[{versionId:"v1",sha256:"a".repeat(64),provider:null,width:1279,height:720}]});
    expect(accepted[0].archives[0]).toMatchObject({width:null,height:null});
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
