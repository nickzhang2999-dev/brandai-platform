import { vi } from "vitest";
export function bindTestPilot(userId:string, baseUrl="http://127.0.0.1:1/v1", bindingId="test-binding") {
  vi.stubEnv("SOL_PILOT_USER_ID",userId);
  vi.stubEnv("SOL_PILOT_BINDING_ID",bindingId);
  for (const route of ["TEXT","VISION","GENERATE","EDIT"]) {
    vi.stubEnv("SOL_PILOT_"+route+"_BINDING",JSON.stringify({
      bindingId,baseUrl,model:"protocol",apiKey:"test-only-"+route
    }));
  }
}
