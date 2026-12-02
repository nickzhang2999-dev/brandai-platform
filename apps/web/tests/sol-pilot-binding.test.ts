import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pilotScope, pilotHeaders, pilotModel, pilotTextLimit } from "../src/lib/sol-pilot-binding";
import { bindTestPilot, bindTestFlashReuse as installGrant, flashTestSource as original } from "./sol-pilot-fixture";

beforeEach(() => {
  vi.stubEnv("DEEPFLARE_V2_ENABLED","1");
  vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS","workspace");
  bindTestPilot("pilot");
});
afterEach(() => vi.unstubAllEnvs());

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
