import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindTestContinuous } from "./sol-pilot-fixture";
import { ai } from "../src/lib/ai";
import { pilotCallLimit, pilotVisionModel, PilotMediaPostNotSent, pilotModel } from "../src/lib/sol-pilot-binding";
import { readPilotBudget } from "../src/lib/sol-pilot-budget";

const f=vi.hoisted(()=>({row:vi.fn(),post:vi.fn(),cancel:vi.fn(),reserve:vi.fn()}));
vi.mock("@brandai/db",()=>({prisma:{appSetting:{findUnique:f.row},solPilotUsage:{findMany:async()=>[]}}}));
vi.mock("../src/lib/crypto",()=>({decryptSecret:(v:string)=>v.slice(4)}));
vi.mock("../src/lib/ai-service",()=>({resolveAiService:async()=>({base:"https://stub.invalid",imageReceiptsAvailable:true})}));
vi.mock("../src/lib/sol-pilot-budget",async importOriginal=>({
  ...await importOriginal<typeof import("../src/lib/sol-pilot-budget")>(),reservePilotPost:f.reserve,
}));
const studio={vlmProvider:"openai",vlmModel:"gemini-3-flash-preview",vlmApiKey:"enc:shared",vlmBaseUrl:"https://api.vveai.com/v1"};
const ref={source:"studio-vlm",bindingId:"sol-continuous-isolated",workspaceId:"workspace",userId:"pilot"};
beforeEach(()=>{
  vi.resetAllMocks();
  bindTestContinuous();
  vi.stubEnv("DF_WORKER_ROLE","all");
  vi.stubEnv("SOL_PILOT_VISION_BINDING",JSON.stringify(ref));
  f.row.mockResolvedValue(studio);
  f.post.mockImplementation(async()=>Response.json({ok:true}));
  f.reserve.mockResolvedValue(f.cancel);
  vi.stubGlobal("fetch",f.post);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
function send(){
  const visual={operation:"canvas",current:{requestId:"svi_"+"a".repeat(32),localReservation:"unreserved",serviceDispatch:"not_sent"},record:vi.fn()};
  return ai.complianceCheck({imageUrl:"data:image/png;base64,AAAA"} as Parameters<typeof ai.complianceCheck>[0],
    {solPilot:ref,requireRealVlmProvider:true,verifyVisualPost:async()=>{},visualExecution:visual as never});
}

it("dispatches only the saved VLM and follows key rotation on the next request",async()=>{
  expect(pilotCallLimit(ref,"vision")).toBeNull();
  expect(pilotModel(ref,"text").model).toBe("deepseek-v4.1-flash");
  await send();
  f.row.mockResolvedValue({...studio,vlmApiKey:"enc:rotated"});
  await send();
  expect(f.post).toHaveBeenCalledTimes(2);
  for(const [i,key] of ["shared","rotated"].entries()){
    const headers=f.post.mock.calls[i]![1].headers;
    expect(headers).toMatchObject({"X-DF-Sol-Binding":"Vlm","X-OV-Vlm-Key":key,"X-OV-Vlm-Model":studio.vlmModel,
      "X-OV-Vlm-Provider":"openai","X-OV-Vlm-Base-Url":studio.vlmBaseUrl});
    expect(JSON.stringify(headers)).not.toMatch(/Image-|gpt-6|deepseek|test-only/);
  }
});
it("cancels the canvas reservation if credentials change during dispatch",async()=>{
  f.reserve.mockImplementation(async()=>{f.row.mockResolvedValue({...studio,vlmApiKey:"enc:other"});return f.cancel;});
  await expect(send()).rejects.toBeInstanceOf(PilotMediaPostNotSent);
  expect(f.cancel).toHaveBeenCalledOnce();
  expect(f.post).not.toHaveBeenCalled();
});
it.each([{vlmProvider:"mock"},{vlmApiKey:null},{vlmModel:"gpt-6-luna"},{vlmBaseUrl:"https://other.invalid/v1"}])(
  "fails closed without defaulting to a different provider %j",async change=>{
    f.row.mockResolvedValue({...studio,...change});
    vi.stubEnv("VLM_PROVIDER_API_KEY","env-fallback");
    vi.stubEnv("SOL_PILOT_GENERATE_BINDING","");
    expect((await readPilotBudget(ref)).vision.state).toBe("unconfigured");
    await expect(send()).rejects.toThrow();
    expect(f.reserve).not.toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
  });
it.each([{userId:"other"},{workspaceId:"other"},{bindingId:"other"},{source:"other"},{apiKey:"override"}])(
  "refuses mismatched or mixed grants before looking up the key %j",async change=>{
    vi.stubEnv("SOL_PILOT_VISION_BINDING",JSON.stringify({...ref,...change}));
    await expect(pilotVisionModel(ref)).rejects.toThrow();
    expect(f.row).not.toHaveBeenCalled();
  });
it("keeps generation workers out and rechecks the grant at dispatch",async()=>{
  const before=await pilotVisionModel(ref);
  vi.stubEnv("DF_WORKER_ROLE","generate");
  expect(()=>before.dispatchWindow?.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  await expect(pilotVisionModel(ref)).rejects.toThrow();
  expect(()=>pilotCallLimit(ref,"vision")).toThrow();
});
