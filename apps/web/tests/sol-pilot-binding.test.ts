import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pilotScope, pilotHeaders, pilotModel, pilotCallLimit, pilotTextLimit, PilotMediaPostNotSent } from "../src/lib/sol-pilot-binding";
import { bindTestContinuous, bindTestPilot, bindTestFlashReuse as installGrant, bindTestMediaWindow, flashTestSource as original } from "./sol-pilot-fixture";

beforeEach(() => {
  vi.stubEnv("DEEPFLARE_V2_ENABLED","1");
  vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS","workspace");
  bindTestPilot("pilot");
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it.each([["workspace","other"],["other","pilot"]])("denies an unauthorized actor or workspace", (workspace,user) => {
  expect(() => pilotScope(workspace,user)).toThrow();
});
it.each([["/v1/studio/sol-poster-brief",false,"Vlm","TEXT"],["/v1/compliance/check",false,"Vlm","TEXT"],
  ["/v1/compliance/check",true,"Vlm","VISION"],["/v1/generate",false,"Image","GENERATE"],
  ["/v1/studio/edit",true,"Image","EDIT"]] as const)("routes %s only to its dedicated binding", (path,image,group,route) => {
  const scope=pilotScope("workspace","pilot");
  expect(pilotHeaders(scope,path,image)["X-OV-"+group+"-Key"]).toBe("test-only-"+route);
  vi.stubEnv("SOL_PILOT_"+route+"_BINDING","");
  expect(()=>pilotHeaders(scope,path,image)).toThrow();
});
it("rejects a rotated grant, even when the old owner still has access",()=>{
  const scope=pilotScope("workspace","pilot");
  vi.stubEnv("SOL_PILOT_BINDING_ID","replacement");
  expect(()=>pilotModel(scope,"text")).toThrow();
});

it("reuses the designated HTTPS Flash source while reserving under the independent new round",()=>{
  installGrant();
  const scope=pilotScope("workspace","pilot");
  expect(scope.bindingId).toBe("new-round");
  expect(pilotModel(scope,"text").model).toBe("deepseek-v4.1-flash");
  expect(pilotTextLimit(scope)).toBe(32);
  vi.stubEnv("SOL_PILOT_TEXT_REUSE_GRANT","");
  expect(()=>pilotModel(scope,"text")).toThrow();
});

it("uses the approved limit and rejects any change to it or the grant version",()=>{
  const grant=installGrant({textLimit:24});
  const scope=pilotScope("workspace","pilot");
  expect(pilotModel(scope,"text").model).toBe("deepseek-v4.1-flash");
  expect(pilotTextLimit(scope)).toBe(24);
  for (const textLimit of [32,undefined]) {
    vi.stubEnv("SOL_PILOT_TEXT_REUSE_GRANT",JSON.stringify({...grant,textLimit}));
    expect(()=>pilotTextLimit(scope)).toThrow();
    expect(()=>pilotModel(scope,"text")).toThrow();
  }
});

it.each([0,33,1.5])("rejects an invalid approved text limit %s",textLimit=>{
  installGrant({textLimit});
  expect(()=>pilotTextLimit(pilotScope("workspace","pilot"))).toThrow();
});
it.each([
  {scopeUser:"other"}, {workspace:"second"}, {round:"previous-round"},
  {expiresAt:Math.floor(Date.now()/1000)-1}, {expiresAt:Math.floor(Date.now()/1000)+13*3600},
  {binding:original.replace("deepseek-v4.1-flash","another-model")},
  {binding:original.replace("https://approved.invalid/v1","http://127.0.0.1")},
  {binding:original.replace("previous-round","new-round")}, {binding:original.replace("unit-test-only","*****")},
])("rejects a grant with different scope, provider, round or validity",options=>{
  installGrant(options);
  expect(()=>pilotModel(pilotScope("workspace","pilot"),"text")).toThrow();
});
it("rejects changed source material and never reuses a text grant for image or vision",()=>{
  installGrant();
  const scope=pilotScope("workspace","pilot");
  for (const op of ["generate","edit","vision"] as const) {
    vi.stubEnv("SOL_PILOT_"+op.toUpperCase()+"_BINDING",original);
    expect(()=>pilotModel(scope,op)).toThrow();
  }
  vi.stubEnv("SOL_PILOT_TEXT_BINDING_SECRET",original.replace("only","rotated"));
  expect(()=>pilotModel(scope,"text")).toThrow();
});

it("authorizes the four operations only through the same timed media window",()=>{
  const {scope,expiresAt}=bindTestMediaWindow();
  const clock=vi.spyOn(Date,"now").mockReturnValue(expiresAt*1000-1);
  expect(pilotScope(scope.workspaceId,scope.userId)).toEqual(scope);
  expect(pilotTextLimit(scope)).toBe(32);
  for(const [path,hasImage,group,model] of [
    ["/v1/compliance/check",false,"Vlm","deepseek-v4.1-flash"],
    ["/v1/compliance/check",true,"Vlm","gpt-6-luna"],
    ["/v1/generate",false,"Image","gpt-image-2.6-sunburst"],
    ["/v1/studio/edit",true,"Image","gpt-image-2.6-sunburst"],
  ] as const){
    expect(pilotHeaders(scope,path,hasImage)).toMatchObject({"X-DF-Sol-Binding":group+".window",
      "X-DF-Sol-Window-Expires":String(expiresAt),["X-OV-"+group+"-Model"]:model});
  }
  const lease=pilotModel(scope,"text").dispatchWindow!;
  clock.mockReturnValue(expiresAt*1000);
  expect(()=>lease.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  expect(()=>pilotScope(scope.workspaceId,scope.userId)).toThrow();
  for(const op of ["text","generate","edit","vision"] as const)expect(()=>pilotModel(scope,op)).toThrow();
});

it("limits the dedicated generation pool to its verified operations",()=>{
  const {scope}=bindTestMediaWindow({pool:"generate"});
  for(const op of ["text","generate","edit"] as const)expect(pilotModel(scope,op).dispatchWindow).toBeDefined();
  expect(()=>pilotModel(scope,"vision")).toThrow();
  vi.stubEnv("DF_WORKER_ROLE","all");
  expect(()=>pilotScope(scope.workspaceId,scope.userId)).toThrow();
});

it("uses signed limits for a new media round and stops on limit tampering or missing authorization",()=>{
  const previous=bindTestMediaWindow();
  expect(pilotCallLimit(previous.scope,"generate")).toBe(2);
  const {scope,grant}=bindTestMediaWindow({bindingId:"sol-product-20261205-media-final",textLimit:24,generateLimit:1});
  expect(pilotScope(scope.workspaceId,scope.userId)).toEqual(scope);
  expect(pilotTextLimit(scope)).toBe(24);
  expect(pilotCallLimit(scope,"generate")).toBe(1);
  const edit=pilotModel(scope,"edit").dispatchWindow!;
  expect(edit.expiresAt).toBe(grant.expiresAt);
  const changedGrants=[{...grant,generateLimit:2},{...grant,textLimit:25},previous.grant];
  for(const changed of changedGrants){
    vi.stubEnv("SOL_PILOT_TEXT_REUSE_GRANT",JSON.stringify(changed));
    expect(()=>pilotScope(scope.workspaceId,scope.userId)).toThrow();
    expect(()=>pilotCallLimit(scope,"generate")).toThrow();
    expect(()=>edit.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  }
  vi.stubEnv("SOL_PILOT_TEXT_REUSE_GRANT","");
  expect(()=>pilotModel(scope,"edit")).toThrow();
});

it.each([{generateLimit:0,textLimit:32},{generateLimit:3,textLimit:32},{generateLimit:1,textLimit:33}])(
  "rejects signed media allowances outside the pilot caps: %j",limits=>{
    const {scope}=bindTestMediaWindow({bindingId:"sol-product-20261205-media-final",...limits});
    expect(()=>pilotScope(scope.workspaceId,scope.userId)).toThrow();
  },
);

it("enforces signed edit and review allowances on both pilot worker roles",()=>{
  const bindingId="sol-product-20261208-media-budget";
  const {scope,grant}=bindTestMediaWindow({bindingId,textLimit:28,generateLimit:2,editLimit:4,visionLimit:8});
  expect(pilotCallLimit(scope,"text")).toBe(28);
  expect(pilotCallLimit(scope,"generate")).toBe(2);
  expect(pilotCallLimit(scope,"edit")).toBe(4);
  expect(pilotCallLimit(scope,"vision")).toBe(8);
  const dispatch=pilotModel(scope,"vision").dispatchWindow!;
  vi.stubEnv("SOL_PILOT_TEXT_REUSE_GRANT",JSON.stringify({...grant,visionLimit:2}));
  expect(()=>dispatch.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  const worker=bindTestMediaWindow({bindingId,pool:"generate",generateLimit:2,editLimit:4,visionLimit:8});
  expect(pilotCallLimit(worker.scope,"edit")).toBe(4);
  expect(()=>pilotModel(worker.scope,"vision")).toThrow();
});

it.each([{editLimit:5,visionLimit:8},{editLimit:4,visionLimit:9},{editLimit:4},{visionLimit:8}])(
  "rejects an incomplete or excessive signed review window %j",limits=>{
    const {scope}=bindTestMediaWindow({bindingId:"sol-product-20261208-media-budget",generateLimit:2,...limits});
    expect(()=>pilotScope(scope.workspaceId,scope.userId)).toThrow();
  },
);

it("keeps a spent operation at zero while allowing the remaining review budget",()=>{
  const {scope}=bindTestMediaWindow({bindingId:"sol-product-20261208-media-remainder",
    textLimit:16,generateLimit:0,editLimit:3,visionLimit:7});
  expect(pilotCallLimit(scope,"generate")).toBe(0);
  expect(pilotCallLimit(scope,"vision")).toBe(7);
});

it.each([
  ["SOL_PILOT_USER_ID","another-user"],
  ["DEEPFLARE_V2_WORKSPACE_IDS","workspace,other-workspace"],
  ["SOL_DSH_ENABLED","0"],
  ["SOL_PILOT_GENERATE_BINDING",""],
  ["SOL_PILOT_VISION_BINDING",JSON.stringify({bindingId:"different-round",model:"gpt-6-luna",baseUrl:"https://approved.invalid/v1",apiKey:"replacement"})],
  ["SOL_PILOT_TEXT_REUSE_GRANT",""],
])("invalidates the full window when %s changes", (key,value)=>{
  const {scope}=bindTestMediaWindow();
  const lease=pilotModel(scope,"edit").dispatchWindow!;
  vi.stubEnv(key!,value);
  expect(()=>lease.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  expect(()=>pilotModel(scope,"text")).toThrow();
  expect(()=>pilotModel(scope,"generate")).toThrow();
});

it.each([{bindingId:"another-round"},{model:"incompatible"},{apiKey:"redacted"}])(
  "refuses an unsuitable managed media binding even if its exact bytes were signed: %j",generate=>{
    const {scope}=bindTestMediaWindow({generate});
    expect(()=>pilotScope(scope.workspaceId,scope.userId)).toThrow();
  },
);

it("keeps continuous limits independent by operation and rechecks rotation before dispatch",()=>{
  const {text:grant}=bindTestContinuous();
  const scope=pilotScope(grant.workspaceId,grant.userId);
  expect(pilotCallLimit(scope,"text")).toBeNull();
  expect(()=>pilotModel(scope,"edit")).toThrow();
  const image={...grant,model:"gpt-image-2.6-sunburst"};
  const text=pilotModel(scope,"text").dispatchWindow!;
  const prepared=pilotModel(scope,"generate").dispatchWindow!;
  text.verifyBeforeDispatch();
  prepared.verifyBeforeDispatch();
  expect(pilotCallLimit(scope,"generate")).toBeNull();
  const headers=pilotHeaders(scope,"/v1/generate",false);
  expect(headers["X-DF-Sol-Binding"]).toBe("Image");
  expect(headers).not.toHaveProperty("X-DF-Sol-Window-Expires");
  vi.stubEnv("SOL_PILOT_GENERATE_BINDING",JSON.stringify({...image,apiKey:"test-rotated"}));
  expect(()=>prepared.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  text.verifyBeforeDispatch();
  vi.stubEnv("SOL_PILOT_TRIAL_MODE","");
  expect(()=>text.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  expect(()=>pilotCallLimit(scope,"text")).toThrow();
});

it("keeps paid vision out of the dedicated generation pool",()=>{
  const {scope,text}=bindTestContinuous();
  vi.stubEnv("SOL_PILOT_VISION_BINDING",JSON.stringify({...text,model:"gpt-6-luna"}));
  const before=pilotModel(scope,"vision").dispatchWindow!;
  vi.stubEnv("DF_WORKER_ROLE","generate");
  expect(()=>before.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  expect(()=>pilotModel(scope,"vision")).toThrow();
  expect(pilotModel(scope,"generate").model).toBe("gpt-image-2.6-sunburst");
});

it.each([
  ["VITE_GIT_BRANCH","main"],["NOVART_DATA_SCOPE","production"],
  ["SOL_PILOT_BINDING_ID","old-round"],["SOL_PILOT_BINDING_ID","sol-product-20261205-media-round"],
  ["SOL_PILOT_TEXT_REUSE_GRANT","previous-grant"],["SOL_DSH_ENABLED","0"],
  ["DEEPFLARE_V2_WORKSPACE_IDS","workspace,other"],["SOL_PILOT_USER_ID","another-user"],
] as const)("rejects a continuous trial if its %s does not match", (name,value)=>{
  const {text:grant}=bindTestContinuous();
  const pending=pilotModel(pilotScope(grant.workspaceId,grant.userId),"text").dispatchWindow!;
  vi.stubEnv(name,value);
  expect(()=>pilotScope(grant.workspaceId,grant.userId)).toThrow();
  expect(()=>pending.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
});

it.each([
  {bindingId:"closed-round"}, {workspaceId:"another-brand"}, {userId:"another-user"},
  {model:"other-model"}, {baseUrl:"http://127.0.0.1/v1"}, {apiKey:"*****"},
])("requires a matching dedicated source for a continuous operation",change=>{
  const {text:grant}=bindTestContinuous();
  const scope=pilotScope(grant.workspaceId,grant.userId);
  vi.stubEnv("SOL_PILOT_TEXT_BINDING",JSON.stringify({...grant,...change}));
  expect(()=>pilotCallLimit(scope,"text")).toThrow();
});

it.each(["0","1","paused"])("blocks both current and queued paid work when DSH closes with native=%s",native=>{
  const {scope}=bindTestContinuous();
  const text=pilotModel(scope,"text").dispatchWindow!;
  const image=pilotModel(scope,"generate").dispatchWindow!;
  vi.stubEnv("SOL_DSH_ENABLED","0");
  vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH",native);
  expect(()=>pilotScope(scope.workspaceId,scope.userId)).toThrow();
  expect(()=>pilotCallLimit(scope,"text")).toThrow();
  expect(()=>text.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  expect(()=>image.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
});

it("keeps a DSH text-only trial usable when native dispatch closes and stops text on a full pause",()=>{
  const {scope}=bindTestContinuous();
  const text=pilotModel(scope,"text").dispatchWindow!;
  const image=pilotModel(scope,"generate").dispatchWindow!;
  vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","0");
  text.verifyBeforeDispatch();
  expect(()=>image.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
  vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH","paused");
  expect(()=>text.verifyBeforeDispatch()).toThrow(PilotMediaPostNotSent);
});
