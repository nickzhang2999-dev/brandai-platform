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

export function bindTestMediaWindow(options: {
  expiresAt?:number; pool?:"all"|"generate"; userId?:string; workspaceId?:string;
  bindingId?:string; textLimit?:number; generateLimit?:number; editLimit?:number; visionLimit?:number;
  generate?:{model?:string;bindingId?:string;apiKey?:string};
} = {}) {
  const {expiresAt=Math.floor(Date.now()/1000)+1800,pool="all",userId="pilot",workspaceId="workspace",
    bindingId="sol-product-20261202-media-next",textLimit=32,generateLimit,editLimit,visionLimit}=options;
  const provider=(model:string, operation:string, override={})=>JSON.stringify({
    bindingId,model,baseUrl:"https://approved.invalid/v1",apiKey:"fixture-"+operation,...override,
  });
  const generate=provider("gpt-image-2.6-sunburst","generate",options.generate);
  const edit=provider("gpt-image-2.6-sunburst","edit");
  const vision=pool==="generate"?null:provider("gpt-6-luna","vision");
  const reviewWindow=editLimit!==undefined || visionLimit!==undefined;
  const protocol=reviewWindow?"df-sol-pilot-media-window-v3":
    generateLimit===undefined?"df-sol-pilot-media-window-v1":"df-sol-pilot-media-window-v2";
  const fields=[protocol,flashTestSource,userId,workspaceId,bindingId,expiresAt,textLimit,
    ...(generateLimit===undefined?[]:[generateLimit]),...(reviewWindow?[editLimit,visionLimit]:[]),pool,generate,edit,vision];
  const proof=createHash("sha256").update(JSON.stringify(fields)).digest("hex");
  const grant={expiresAt,proof,textLimit,generateLimit,editLimit,visionLimit};
  for(const [name,value] of Object.entries({
    DEEPFLARE_V2_ENABLED:"1",DEEPFLARE_V2_WORKSPACE_IDS:workspaceId,DEEPFLARE_V2_NATIVE_DISPATCH:"1",
    SOL_DSH_ENABLED:"1",DF_WORKER_ROLE:pool,SOL_PILOT_BINDING_ID:bindingId,SOL_PILOT_USER_ID:userId,
    SOL_PILOT_TEXT_BINDING:flashTestSource,SOL_PILOT_TEXT_BINDING_SECRET:flashTestSource,
    SOL_PILOT_GENERATE_BINDING:generate,SOL_PILOT_EDIT_BINDING:edit,SOL_PILOT_VISION_BINDING:vision??"",
    SOL_PILOT_TEXT_REUSE_GRANT:JSON.stringify(grant),
  }))vi.stubEnv(name,value);
  return {scope:{userId,workspaceId,bindingId},expiresAt,grant};
}

export function bindTestContinuous(bindingId="sol-continuous-isolated", userId="pilot", workspaceId="workspace") {
  const scope={bindingId,userId,workspaceId};
  const text={...scope,model:"deepseek-v4.1-flash",baseUrl:"https://test.invalid/v1",apiKey:"test-only"};
  const image={...text,model:"gpt-image-2.6-sunburst"};
  for(const [name,value] of Object.entries({
    VITE_GIT_BRANCH:"df-2-sol",NOVART_DATA_SCOPE:"novart_preview_df_2_sol",
    DEEPFLARE_V2_ENABLED:"1",DEEPFLARE_V2_WORKSPACE_IDS:workspaceId,SOL_PILOT_USER_ID:userId,
    SOL_DSH_ENABLED:"1",DEEPFLARE_V2_NATIVE_DISPATCH:"1",SOL_PILOT_TRIAL_MODE:"continuous",
    SOL_PILOT_BINDING_ID:bindingId,SOL_PILOT_TEXT_BINDING:JSON.stringify(text),
    SOL_PILOT_TEXT_REUSE_GRANT:"",SOL_PILOT_GENERATE_BINDING:JSON.stringify(image),SOL_PILOT_EDIT_BINDING:"",SOL_PILOT_VISION_BINDING:"",
  }))vi.stubEnv(name,value);
  return {scope,text,image};
}
