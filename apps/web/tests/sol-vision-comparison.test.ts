import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ComplianceCheckRequest } from "@brandai/contracts";
import { inspectSelectedImage } from "../src/lib/sol-agent-work";
import { assertSolEditComparisonCurrent,requireSolEditComparison } from "../src/lib/sol-edit-comparison";
import { bindTestPilot } from "./sol-pilot-fixture";

const f=vi.hoisted(()=>({archive:vi.fn(),readSource:vi.fn(),readDraft:vi.fn(),check:vi.fn(),lock:vi.fn(),authorize:vi.fn(),sourceLink:vi.fn(),raw:vi.fn(),request:vi.fn()}));
const db={studioGeneratedMaterial:{findFirst:f.sourceLink},studioGenerationRequest:{findFirst:f.request},$queryRaw:f.raw};
vi.mock("../src/auth",()=>({auth:vi.fn()}));
vi.mock("@brandai/db",async load=>({...await load<object>(),prisma:{$transaction:(fn:(db:unknown)=>unknown)=>fn(db)}}));
vi.mock("../src/lib/deepflare-v2/service",async load=>({...await load<object>(),authorize:f.authorize}));
vi.mock("../src/lib/studio-generation-compliance",()=>({loadStudioComplianceSource:f.archive}));
vi.mock("../src/lib/studio-generation-edit",async load=>({...await load<object>(),loadStudioEditSource:f.readSource,lockStudioEditPublicationSource:f.lock}));
vi.mock("../src/lib/studio-generation-artifacts-image",async load=>({...await load<object>(),readArtifactImageBytes:f.readDraft}));
vi.mock("../src/lib/sol-session-knowledge",()=>({requireSessionKnowledge:async()=>{}}));
vi.mock("../src/lib/studio-brand-materials",()=>({requireTrustedStudioBrandProjectMaterial:async()=>({imageUrl:"/output",storageKey:"private",generationVersionId:"output-v2"})}));
vi.mock("../src/lib/ai",()=>({ai:{complianceCheck:f.check}}));
vi.mock("../src/lib/rules",()=>({getConfirmedRules:async()=>[]}));
vi.mock("../src/lib/compliance",()=>({loadTermLib:async()=>[]}));

const digest=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const scope={workspaceId:"ws",userId:"owner",bindingId:"test-binding"};
const id="spb_"+"a".repeat(64),editId="sgr_"+"b".repeat(32);
const originalRequest="只把墙面改暖，保留桌面和商品",instruction="把墙面换为暖黄色，保留商品。";
let before:Buffer,after:Buffer;
beforeAll(async()=>{
  const png=(background:string)=>sharp({create:{width:40,height:32,channels:3,background}}).png().toBuffer();
  [before,after]=await Promise.all([png("#99bbdd"),png("#ffcc88")]);
});
const source=()=>({assetId:"original",shapeId:"shape:poster",versionId:"source-v1",outputId:"out-1",sourceGenerationId:"gen-1",
  width:40,height:32,sha256:digest(before),recipeHash:"c".repeat(64)});
const saved=()=>({id,inputJson:{userId:scope.userId,assetId:"original",session:{id:"session"},pilotBindingId:"prior-closed",
  input:{mutationId:randomUUID(),documentRevision:1,contextRevision:1,target:{shapeId:"shape:poster",assetSha256:digest(before)},
    conversation:{access:"prepare-edit",message:originalRequest}}},
  resultJson:{editRequestId:editId,review:{recommendation:"调整墙面颜色",editInstruction:instruction,evidence:[],versionId:"source-v1",checkedHash:null}}});
const archivedRule={id:"original-logo",workspaceId:"ws",type:"color",strength:"STRONG",status:"CONFIRMED",value:{logo:"blue"},
  summary:"保留蓝色标志",evidence:[],createdAt:"2026-11-04",updatedAt:"2026-11-04"};
const output=()=>({brandRules:[archivedRule],row:{requestId:editId,assetId:"output",sha256:digest(after),width:40,height:32,mimeType:"image/png",
  request:{jobData:{studioEdit:source(),solKnowledgeBriefId:id,solPilotBindingId:"prior-closed"}}}});
function report(request:ComplianceCheckRequest) {
  const visualFidelityReport={revision:"visual-fidelity-guard/1",inputSha256:request.visualFidelityPlan!.inputSha256,
    outputSha256:request.outputSha256,overall:"pass",checkPerformed:true,warnings:[],
    checks:request.visualFidelityPlan!.constraints.map(c=>({id:c.id,status:"pass",objectRegion:"墙的右侧",
      observation:"画面可见相应对象",evidence:"两个版本的同一区域可比较"}))};
  return {visualCheckPerformed:true,results:[],report:{overall:"PASS",visualResults:[],checkedAt:new Date().toISOString()},visualFidelityReport};
}
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS","ws");bindTestPilot("owner");
  f.raw.mockImplementation(async (sql:TemplateStringsArray,...args:unknown[])=>{
    if(sql.join("").includes('"AsyncTask"'))return args[0]===id && args.includes("ws") && args.includes("project") && args.includes("owner") ? [saved()] : [];
    return [{id:"output"}];
  });
  f.archive.mockResolvedValue(output());f.sourceLink.mockResolvedValue({assetId:"original",versionId:"output-v2"});
  f.request.mockResolvedValue({prompt:instruction});f.readDraft.mockResolvedValue(after);
  f.readSource.mockResolvedValue({imageUrl:"data:image/png;base64,"+before.toString("base64"),...source(),sizeBytes:before.length});
  f.check.mockImplementation(async(request:ComplianceCheckRequest)=>report(request));
});
const target=(mark=vi.fn(async()=>{}))=>inspectSelectedImage("ws","project","output",digest(after),new AbortController().signal,mark,scope,undefined,id);

it("compares two distinct files in one pilot POST with saved edit instructions, including the user's original preserve items",async()=>{
  const mark=vi.fn(async()=>{}),answer=await target(mark);
  expect(f.check).toHaveBeenCalledTimes(1);expect(mark).toHaveBeenCalledTimes(1);
  const [wire,options]=f.check.mock.calls[0]!;
  expect(wire).toMatchObject({imageUrl:"data:image/png;base64,"+after.toString("base64"),outputSha256:digest(after),
    fidelitySourceImages:[{id:"original",role:"edit-source",url:"data:image/png;base64,"+before.toString("base64"),sha256:digest(before)}],providerRetryPolicy:"never"});
  expect(options.solPilot).toEqual(scope);
  expect(wire.visualFidelityPlan.constraints[0].expected).toContain("保留桌面和商品");
  expect(wire.visualFidelityPlan.constraints[0].expected).toContain(instruction);
  expect(wire.visualFidelityPlan.constraints.some((c:{source:string})=>c.source==="source")).toBe(true);
  expect(wire.brandRules).toEqual([archivedRule]);
  expect(wire.visualFidelityPlan.constraints).toContainEqual(expect.objectContaining({id:"brand-original-logo",strength:"hard"}));
  expect(answer).toMatchObject({comparison:{sourceVersionId:"source-v1",outputVersionId:"output-v2",sourceSha256:digest(before),
    outputSha256:digest(after),outcome:"pass"},comparisonPlanHash:wire.visualFidelityPlan.inputSha256});
  expect(answer.evidence.length).toBeLessThanOrEqual(8);
});

it("rejects a scoped edit whose saved job drops the original preservation instruction",async()=>{
  const row=saved(),prompt="原修改要求："+originalRequest+"\n已确认的改图指令："+instruction;
  const scoped={...row,resultJson:{...row.resultJson,editPromptSha256:digest(Buffer.from(prompt))}};
  f.raw.mockImplementation(async(sql:TemplateStringsArray)=>sql.join("").includes('"AsyncTask"')?[scoped]:[{id:"output"}]);
  const mark=vi.fn(async()=>{});
  await expect(target(mark)).rejects.toMatchObject({status:409});
  expect(mark).not.toHaveBeenCalled();expect(f.check).not.toHaveBeenCalled();
  f.request.mockResolvedValue({prompt});
  const reviewed=await target(mark);
  expect(reviewed.comparison?.outcome).toBe("pass");
  expect(f.check.mock.calls[0]![0].visualFidelityPlan.constraints[0].expected).toBe(prompt);
});

it.each(["parent","child","withdrawn-parent","wrong-member","wrong-archived-grant"])("resolves automatic edit %s using both historical receipts and the authorized member",async mode=>{
  const parentId="spb_"+"e".repeat(64),targetRequestId="sgr_"+"d".repeat(32),sibling="sgr_"+"c".repeat(32);
  const origin={briefId:parentId,versionId:"source-v1",targetRequestId};
  const grant={index:1,change:"把墙改暖",preserve:"桌面和商品",maxVision:1,maxEdits:1,targetRequestId,
    versionId:origin.versionId,reviewBriefId:id,editRequestId:editId,editedVersionId:"output-v2"};
  const child=saved(),parent=saved();
  const childRow={...child,inputJson:{...child.inputJson,iterationOrigin:origin}};
  const parentRow={id:parentId,inputJson:{...parent.inputJson,sessionStopped:mode==="withdrawn-parent"},
    resultJson:{iteration:grant,deliveries:mode==="wrong-member"?[targetRequestId,sibling]:[sibling,targetRequestId]}};
  f.raw.mockImplementation(async(sql:TemplateStringsArray,...args:unknown[])=>{
    if(!sql.join("").includes('"AsyncTask"'))return [{id:"output"}];
    if(!args.includes("ws") || !args.includes("project") || !args.includes("owner"))return [];
    return args[0]===id ? [childRow] : args[0]===parentId ? [parentRow] : [];
  });
  const archived=output();
  f.archive.mockResolvedValue({...archived,row:{...archived.row,request:{jobData:{...archived.row.request.jobData,
    solIteration:{...origin,reviewBriefId:mode==="wrong-archived-grant"?parentId:id}}}}});
  f.request.mockResolvedValue({prompt:"仅修改：把墙改暖\n必须保留：桌面和商品\n其余内容保持原样。"});
  const mark=vi.fn(async()=>{});
  const answer=inspectSelectedImage("ws","project","output",digest(after),new AbortController().signal,mark,scope,undefined,mode==="parent"?parentId:id);
  if(mode==="parent" || mode==="child"){
    await expect(answer).resolves.toMatchObject({comparison:{outcome:"pass"}});
    expect(f.sourceLink).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({requestId:targetRequestId})}));
    expect(f.check.mock.calls[0]![0].visualFidelityPlan.constraints[0].expected).toContain("桌面和商品");
    expect(f.check).toHaveBeenCalledTimes(1);
  }else{
    await expect(answer).rejects.toMatchObject({status:409});
    expect(mark).not.toHaveBeenCalled();expect(f.check).not.toHaveBeenCalled();
  }
});

it.each(["wrong-source","wrong-job","source-missing","source-version","foreign-project","changed-bytes","changed-dimensions"])("stops %s before the paid POST or the attempt marker",async mode=>{
  const archive=output();
  if(mode==="wrong-source")archive.row.request.jobData.studioEdit.assetId="sibling";
  if(mode==="wrong-job")archive.row.requestId="sgr_"+"e".repeat(32);
  if(mode==="source-missing")f.readSource.mockRejectedValue(new Error("unavailable"));
  if(mode==="source-version")archive.row.request.jobData.studioEdit.versionId="another-v";
  if(mode==="foreign-project")f.raw.mockResolvedValue([]);
  if(mode==="changed-bytes")f.readDraft.mockResolvedValue(before);
  if(mode==="changed-dimensions")archive.row.height++;
  f.archive.mockResolvedValue(archive);
  const mark=vi.fn(async()=>{});
  await expect(target(mark)).rejects.toThrow();
  expect(mark).not.toHaveBeenCalled();expect(f.check).not.toHaveBeenCalled();
});
it.each(["stale","missing-constraint","bad-region","actual-fail","unreadable"])("keeps the real outcome for %s despite positive brand QA",async mode=>{
  f.check.mockImplementation(async(request:ComplianceCheckRequest)=>{
    const response=report(request),fidelity=response.visualFidelityReport;
    if(mode==="stale")fidelity.inputSha256="e".repeat(64);
    if(mode==="missing-constraint")fidelity.checks.pop();
    if(mode==="bad-region")fidelity.checks[0]!.objectRegion="整图色板";
    if(mode==="actual-fail")fidelity.checks[0]!.status="fail";
    if(mode==="unreadable")fidelity.checkPerformed=false;
    return response;
  });
  const answer=await target();
  expect(answer).toMatchObject({comparison:{outcome:mode==="actual-fail"?"fail":"unknown"}});
  if(mode==="stale" || mode==="unreadable")expect(answer.evidence.join(" ")).not.toContain("两个版本的同一区域可比较");
  expect(f.check).toHaveBeenCalledTimes(1);
});
it("propagates an unknown transport outcome without a second paid POST",async()=>{
  f.check.mockRejectedValue(new Error("reply lost"));
  await expect(target()).rejects.toThrow("reply lost");expect(f.check).toHaveBeenCalledTimes(1);
});
it("rechecks the same origin after the provider returns and refuses to publish withdrawn evidence",async()=>{
  f.check.mockImplementation(async(request:ComplianceCheckRequest)=>{f.raw.mockResolvedValue([]);return report(request);});
  await expect(target()).rejects.toMatchObject({status:404});expect(f.check).toHaveBeenCalledTimes(1);
});
it("allows an authorized historical read after model closure but refuses changed bindings or a substituted prompt",async()=>{
  const answer=await target();
  if(!answer.comparison)throw Error("Missing comparison");
  vi.stubEnv("SOL_PILOT_VISION_BINDING","");
  await expect(assertSolEditComparisonCurrent(db as never,scope,"project",id,"output",answer.comparison,answer.comparisonPlanHash)).resolves.toBeUndefined();
  await expect(assertSolEditComparisonCurrent(db as never,scope,"project",id,"output",{...answer.comparison,sourceSha256:digest(after)},answer.comparisonPlanHash)).rejects.toMatchObject({status:409});
  f.request.mockResolvedValue({prompt:"换成一个新商品"});
  await expect(requireSolEditComparison(db as never,scope,"project",id,"output",digest(after))).rejects.toMatchObject({status:409});
  expect(f.check).toHaveBeenCalledTimes(1);
});
