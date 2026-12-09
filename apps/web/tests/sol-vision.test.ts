import { bindTestPilot } from "./sol-pilot-fixture";
import {createHash} from "node:crypto";
import sharp from "sharp";
import {beforeEach,expect,it,vi} from "vitest";
import {inspectSelectedImage} from "../src/lib/sol-agent-work";

vi.mock("../src/lib/api",()=>({ApiException:class extends Error{constructor(public status:number,message:string){super(message);}}}));
const mock=vi.hoisted(()=>({check:vi.fn(),bytes:vi.fn()}));
vi.mock("../src/lib/ai",()=>({ai:{complianceCheck:mock.check}}));
vi.mock("../src/lib/studio-generation-compliance",()=>({requireStudioVlm:async()=>{}}));
vi.mock("../src/lib/studio-brand-materials",()=>({requireTrustedStudioBrandProjectMaterial:async()=>({storageKey:"test",imageUrl:"/raw",generationVersionId:null})}));
vi.mock("../src/lib/rules",()=>({getConfirmedRules:async()=>[]}));
vi.mock("../src/lib/compliance",()=>({loadTermLib:async()=>[]}));
vi.mock("../src/lib/studio-generation-artifacts-image",async load=>({...await load<object>(),readArtifactImageBytes:mock.bytes}));
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("DEEPFLARE_V2_ENABLED","1");vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS","ws");bindTestPilot("owner");});

it.each([true,false])("binds a requested visual question to the archived bytes without locating an edit region (matched=%s)",async matched=>{
  const bytes=await sharp({create:{width:32,height:32,channels:3,background:"#777777"}}).png().toBuffer();
  mock.bytes.mockResolvedValue(bytes);
  const sha=createHash("sha256").update(bytes).digest("hex");
  const question="文字与底色对比度是否足够？";
  mock.check.mockImplementationOnce(async request=>{
    expect(request.solEditScope).toBeUndefined();
    expect(request.visualFidelityPlan.constraints).toHaveLength(1);
    expect(request.visualFidelityPlan.constraints[0].expected).toBe(question);
    return {results:[],report:{overall:"PASS",checkedAt:new Date().toISOString(),visualResults:[]},visualCheckPerformed:true,
      visualFidelityReport:{revision:"visual-fidelity-guard/1",inputSha256:request.visualFidelityPlan.inputSha256,
        outputSha256:matched ? sha : "0".repeat(64),overall:"fail",checkPerformed:true,warnings:[],
        checks:[{id:"review",status:"fail",objectRegion:"右上标题",observation:"标题难以辨认",evidence:"标题与底色接近"}]}};
  });
  const result=await inspectSelectedImage("ws","project","asset",sha,new AbortController().signal,undefined,
    {workspaceId:"ws",userId:"owner",bindingId:"test-binding"},undefined,undefined,undefined,{question});
  expect(result.evidence[0]).toContain(matched ? "标题难以辨认" : "待核对");
  expect(result).not.toHaveProperty("editLocation");
  expect(mock.check).toHaveBeenCalledTimes(1);
});

it("sends only verified bytes, refuses an unperformed check, and never resubmits it",async()=>{
  const bytes=await sharp({create:{width:32,height:32,channels:3,background:"#777777"}}).png().toBuffer();
  mock.bytes.mockResolvedValue(bytes);
  const sha=createHash("sha256").update(bytes).digest("hex");
  const beforeSend=vi.fn(async()=>{});
  const inspect=(hash:string)=>inspectSelectedImage("ws","project","asset",hash,new AbortController().signal,beforeSend,{workspaceId:"ws",userId:"owner",bindingId:"test-binding"});
  await expect(inspect("f".repeat(64))).rejects.toMatchObject({status:409});
  expect(mock.check).not.toHaveBeenCalled();
  expect(beforeSend).not.toHaveBeenCalled();
  beforeSend.mockRejectedValueOnce(new Error("已撤销"));
  await expect(inspect(sha)).rejects.toThrow("已撤销");
  expect(mock.check).not.toHaveBeenCalled();
  const report={overall:"RISK",checkedAt:new Date().toISOString(),visualResults:[{level:"RISK",reason:"标题对比度不足"}]};
  mock.check.mockResolvedValueOnce({results:[],report,visualCheckPerformed:false});
  await expect(inspect(sha)).rejects.toMatchObject({status:502});
  expect(mock.check).toHaveBeenCalledTimes(1);
  mock.check.mockResolvedValueOnce({results:[],report,visualCheckPerformed:true});
  expect(await inspect(sha)).toEqual({checkedHash:sha,versionId:null,evidence:["RISK · 标题对比度不足"]});
  expect(mock.check.mock.lastCall?.[0]).toMatchObject({imageUrl:"data:image/png;base64,"+bytes.toString("base64"),providerRetryPolicy:"never"});
});
