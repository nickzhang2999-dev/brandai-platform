import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pilotScope, pilotHeaders, pilotModel } from "../src/lib/sol-pilot-binding";
import { bindTestPilot } from "./sol-pilot-fixture";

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
