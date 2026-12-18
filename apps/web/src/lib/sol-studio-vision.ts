import { readBoundedAiJson, withinAiDeadline } from "./ai-response";

export const studioVisionEndpoint = "https://api.vveai.com/v1";

// The original four-field grant remains pinned. A directory entry can never
// grant a new model, and a grant cannot select a different model for Studio.
export function allowedStudioModels(ref: Record<string,unknown>): readonly string[] | undefined {
  if (Object.keys(ref).length === 4 && !Object.hasOwn(ref,"allowedModels")) return ["gemini-3-flash-preview"];
  const list = ref.allowedModels;
  if (Object.keys(ref).length !== 5 || !Array.isArray(list) || !list.length || list.length > 8 ||
      !list.every(id => typeof id === "string" && /^gemini-3(?:\.\d{1,2})?-flash(?:-lite)?(?:-preview)?$/.test(id)) ||
      new Set(list).size !== list.length) return;
  return list;
}

/** Worker only. A fresh directory check has no image, task identifiers or
 * model prompt. A positive result is not an inference or billing receipt. */
export async function checkStudioDirectory(binding:{baseUrl:string;model:string;apiKey:string}, outer?:AbortSignal) {
  if (binding.baseUrl !== studioVisionEndpoint) return "unavailable";
  const timeout = AbortSignal.timeout(4_000);
  const signal = outer ? AbortSignal.any([outer,timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const res = await withinAiDeadline(fetch(studioVisionEndpoint+"/models",{
      method:"GET",cache:"no-store",redirect:"error",signal,
      headers:{Authorization:"Bearer "+binding.apiKey,Accept:"application/json"},
    }),signal);
    if (res.status !== 200 || res.redirected) {
      void res.body?.cancel().catch(()=>undefined);
      return "unavailable";
    }
    const catalog = await readBoundedAiJson<{data?:unknown}>(res,signal,1024*1024);
    if (!Array.isArray(catalog?.data) || !catalog.data.length ||
        !catalog.data.every(row=>typeof row?.id === "string" && !!row.id.trim())) return "unavailable";
    return catalog.data.some(row=>row.id===binding.model) ? "listed" : "missing";
  } catch {
    outer?.throwIfAborted();
    return "unavailable";
  }
}
