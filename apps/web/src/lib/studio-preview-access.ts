import { pilotScope } from "./sol-pilot-binding";

export type StudioActor = { workspaceId: string; userId: string };

// Only the current preview cohort may use the newly enabled paid tools.
// Use either isolation marker to fail closed on an inconsistent deployment.
export function allowedOnPreview(flag: string, actor?: StudioActor) {
  if (process.env.VITE_GIT_BRANCH !== "df-2-sol" && process.env.NOVART_DATA_SCOPE !== "novart_preview_df_2_sol") return true;
  if (!actor || process.env[flag] !== "1" ||
      process.env.SOL_PILOT_TRIAL_MODE !== "continuous" || process.env.DEEPFLARE_V2_NATIVE_DISPATCH !== "1") return false;
  try { pilotScope(actor.workspaceId, actor.userId); return true; }
  catch { return false; }
}
