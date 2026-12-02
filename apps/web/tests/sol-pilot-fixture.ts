import { createHash } from "node:crypto";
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

export const flashTestSource = JSON.stringify({
  bindingId:"previous-round",
  model:"deepseek-v4.1-flash",
  baseUrl:"https://approved.invalid/v1",
  apiKey:"unit-test-only",
});

export function bindTestFlashReuse(overrides: {
  binding?:string; scopeUser?:string; workspace?:string; round?:string;
  activeRound?:string; expiresAt?:number; textLimit?:number;
} = {}) {
  const { binding=flashTestSource, scopeUser="pilot", workspace="workspace", round="new-round",
    activeRound="new-round", expiresAt=Math.floor(Date.now()/1000)+1800, textLimit } = overrides;
  const data = textLimit === undefined
    ? ["df-sol-pilot-text-source-v1",binding,scopeUser,workspace,round,expiresAt]
    : ["df-sol-pilot-text-source-v2",binding,scopeUser,workspace,round,expiresAt,textLimit];
  const proof = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  vi.stubEnv("SOL_PILOT_BINDING_ID",activeRound);
  vi.stubEnv("SOL_PILOT_TEXT_BINDING_SECRET",binding);
  vi.stubEnv("SOL_PILOT_TEXT_BINDING",binding);
  vi.stubEnv("SOL_PILOT_TEXT_REUSE_GRANT",JSON.stringify({expiresAt,proof,textLimit}));
  return { expiresAt, proof, textLimit };
}
