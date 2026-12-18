import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindTestContinuous } from "./sol-pilot-fixture";
import { ai } from "../src/lib/ai";
import { pilotCallLimit, pilotVisionModel, PilotMediaPostNotSent, pilotModel, studioVisionChoices } from "../src/lib/sol-pilot-binding";
import { readPilotBudget } from "../src/lib/sol-pilot-budget";
import { newSolVisualExecution } from "../src/lib/sol-visual-receipt";

const f=vi.hoisted(()=>({row:vi.fn(),catalog:vi.fn(),post:vi.fn(),cancel:vi.fn(),reserve:vi.fn(),checkpoint:vi.fn()}));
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
  f.checkpoint.mockResolvedValue(undefined);
  f.post.mockImplementation(async()=>Response.json({ok:true}));
  f.reserve.mockResolvedValue(f.cancel);
  f.catalog.mockImplementation(async()=>Response.json({data:[{id:studio.vlmModel}]}));
  vi.stubGlobal("fetch",(url:string,options:RequestInit)=>options.method==="GET" ? f.catalog(url,options) : f.post(url,options));
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
function send(operation="canvas",signal?:AbortSignal,visual=newSolVisualExecution("task-"+f.post.mock.calls.length,operation)){
  return ai.complianceCheck({imageUrl:"data:image/png;base64,AAAA"} as Parameters<typeof ai.complianceCheck>[0],
    {solPilot:ref,requireRealVlmProvider:true,signal,beforeStudioImagePost:f.checkpoint,
      verifyVisualPost:operation==="canvas"?async()=>{}:undefined,visualExecution:visual});
}

it("dispatches only the saved VLM and follows key rotation on the next request",async()=>{
  expect(pilotCallLimit(ref,"vision")).toBeNull();
  expect(pilotModel(ref,"text").model).toBe("deepseek-v4.1-flash");
  await send();
  f.row.mockResolvedValue({...studio,vlmApiKey:"enc:rotated"});
  await send();
  expect(f.post).toHaveBeenCalledTimes(2);
  expect(f.catalog).toHaveBeenCalledTimes(2);
  for(const [i,key] of ["shared","rotated"].entries()){
    const [url,init]=f.catalog.mock.calls[i]!;
    expect(url).toBe(studio.vlmBaseUrl+"/models");
    expect(init).toMatchObject({method:"GET",redirect:"error",cache:"no-store"});
    expect(init.headers).toEqual({Authorization:"Bearer "+key,Accept:"application/json"});
    expect(init.body).toBeUndefined();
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

const next="gemini-3.5-flash";
function grant(allowedModels:unknown) {
  vi.stubEnv("SOL_PILOT_VISION_BINDING",JSON.stringify({...ref,allowedModels}));
}
it.each(["canvas","image-inspection"])("blocks a delisted model before a %s photo, checkpoint or reservation",async op=>{
  const execution=newSolVisualExecution("delisted",op);
  f.catalog.mockResolvedValue(Response.json({data:[{id:"gateway/"+studio.vlmModel},{id:next}]}));
  await expect(send(op,undefined,execution)).rejects.toThrow(/型号.*未发送/);
  expect(execution.current).toMatchObject({state:"not_sent",serviceDispatch:"not_sent",localReservation:"unreserved"});
  expect(f.catalog).toHaveBeenCalledOnce();
  expect(f.reserve).not.toHaveBeenCalled();
  expect(f.checkpoint).not.toHaveBeenCalled();
  expect(f.post).not.toHaveBeenCalled();
});
it.each([401,403])("keeps a listed model's actual denial %i distinct from a directory failure",async status=>{
  const execution=newSolVisualExecution("declined","image-inspection");
  f.post.mockResolvedValueOnce(Response.json({schemaVersion:1,error:{code:"PROVIDER_AUTH",stage:"provider",upstreamStatus:status}},
    {status:502,headers:{"X-Novart-Visual-Receipt":JSON.stringify({requestId:execution.current.requestId,dispatch:"attempted",
      upstreamStatus:status})}}));
  await expect(send("image-inspection",undefined,execution)).rejects.toMatchObject({
    status:502,message:expect.stringMatching(new RegExp(status+".*访问权限.*不会自动重发.*费用待核对")),
  });
  expect(f.catalog).toHaveBeenCalledOnce();
  expect(f.post).toHaveBeenCalledOnce();
  expect(f.cancel).not.toHaveBeenCalled();
  expect(execution.current).toMatchObject({state:"provider_rejected",serviceHttpStatus:502,
    settlement:"pending",localReservation:"reserved",provider:{upstreamStatus:status}});
});
it("follows only a saved and explicitly authorized model without calling the gateway from a settings read",async()=>{
  f.row.mockResolvedValue({...studio,vlmModel:next});
  await expect(send()).rejects.toThrow();
  grant([studio.vlmModel,next]);
  expect(studioVisionChoices()).toEqual([studio.vlmModel,next]);
  expect((await pilotVisionModel(ref)).model).toBe(next);
  expect(f.catalog).not.toHaveBeenCalled();
  f.catalog.mockResolvedValue(Response.json({data:[{id:studio.vlmModel},{id:next}]}));
  await send("inspect");
  expect(f.post).toHaveBeenCalledOnce();
  expect(f.post.mock.calls[0]![1].headers["X-OV-Vlm-Model"]).toBe(next);
  expect(f.reserve).toHaveBeenCalledOnce();
});
it.each([[],[next,next],[null],["*"],["gemini-3-pro"],["gpt-6-luna"],[next+"\n"],["foo/"+next],["gemini-3.5-flash-image"]].map(list=>({list})))(
  "rejects a malformed or expanded grant $list",async({list})=>{
    grant(list);
    expect(studioVisionChoices()).toBeUndefined();
    await expect(send()).rejects.toThrow();
    expect(f.row).not.toHaveBeenCalled();
    expect(f.catalog).not.toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
  });
it.each([()=>new Response("private",{status:403}),()=>new Response("",{status:307}),()=>new Response("{"),
  ()=>Response.json({data:[]}),()=>Response.json({data:[{id:studio.vlmModel}]},{headers:{"Content-Length":"2097152"}}),
  ()=>{throw new Error("private");}])("reports an unverifiable directory without forwarding its body or trying another route",async response=>{
  f.catalog.mockImplementation(async()=>response());
  await expect(send()).rejects.toThrow(/^((?!private).)*目录.*未发送/);
  expect(f.catalog).toHaveBeenCalledOnce();
  expect(f.post).not.toHaveBeenCalled();
  expect(f.reserve).not.toHaveBeenCalled();
});
it("aborts the catalog lookup with the task",async()=>{
  const abort=new AbortController();
  let inner:AbortSignal|undefined;
  f.catalog.mockImplementation(async(_url,options)=>{inner=options.signal;abort.abort();return Response.json({data:[{id:studio.vlmModel}]});});
  await expect(send("canvas",abort.signal)).rejects.toThrow();
  expect(inner?.aborted).toBe(true);
  expect(f.reserve).not.toHaveBeenCalled();
  expect(f.post).not.toHaveBeenCalled();
});
it("does not reserve a source check after credentials change during discovery",async()=>{
  f.catalog.mockImplementation(async()=>{f.row.mockResolvedValue({...studio,vlmApiKey:"enc:other"});return Response.json({data:[{id:studio.vlmModel}]});});
  await expect(send("inspect")).rejects.toBeInstanceOf(PilotMediaPostNotSent);
  expect(f.reserve).not.toHaveBeenCalled();
  expect(f.post).not.toHaveBeenCalled();
});
it("checks the exact allowed model again on the final synchronous dispatch boundary",async()=>{
  grant([next,studio.vlmModel]);
  const before=await pilotVisionModel(ref);
  grant([next]);
  expect(()=>before.dispatchWindow?.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  await expect(send()).rejects.toThrow();
  expect(f.catalog).not.toHaveBeenCalled();
});
