import { InspirationCaseCard, InspirationId, SOL_REQUEST_MAX_LENGTH, SolInspirationReferences, SolResearchId, type InspirationBoardReference } from "@brandai/contracts";
import { z } from "zod";
import { apiFetch } from "./client";

const identity = z.string().min(1).max(128);
const request = z.object({
  workspaceId: identity, projectId: identity, userId: identity,
  question: z.string().trim().min(1).max(SOL_REQUEST_MAX_LENGTH),
  source: z.object({caseId: InspirationId, libraryId: InspirationId.optional(), revision: z.number().int().positive().safe()}).strict().optional(),
  references: SolInspirationReferences.optional(),
  researchId: SolResearchId.optional(),
}).strict();
type Request = z.infer<typeof request>;
type Scope = Pick<Request, "workspaceId" | "projectId" | "userId">;
const validDraft = (draft:Request) => draft.references ? !draft.source : !draft.researchId && draft.question.length<=600;
const saved = request.extend({createdAt:z.number().int().positive()}).refine(validDraft);
const slot = "deepflare:sol-inspiration:v1:";

// Only a random pointer crosses the URL boundary. This is a tab-local draft,
// never a grant, a selected reference, or evidence of a successful search.
export function openSolInspiration(input: Request) {
  const checked = request.refine(validDraft).safeParse(input);
  if (!checked.success) throw new Error("请核对项目、设计问题和所选案例。最多可带入四条参考。");
  const {workspaceId, projectId} = checked.data;
  const inspiration = crypto.randomUUID();
  try {
    sessionStorage.setItem(slot + inspiration, JSON.stringify({...checked.data, createdAt: Date.now()}));
  } catch {
    throw new Error("当前标签页无法保存草稿，请复制问题后在画布打开 Sol。");
  }
  window.location.assign("/studio-editor?" + new URLSearchParams({workspaceId, projectId, surface:"canvas", inspiration}));
}

export function dismissInspiration(id:string) {
  const url = new URL(window.location.href);
  if (url.searchParams.get("inspiration") === id) {
    url.searchParams.delete("inspiration");
    window.history.replaceState(window.history.state, "", url);
  }
  try { sessionStorage.removeItem(slot + id); } catch { /* The URL no longer refers to it. */ }
}

export function inspirationDraft(id:string, scope:Scope) {
  const invalid = new Error("灵感草稿已过期或账号、项目已切换，请从灵感页重新打开。");
  if (!z.string().uuid().safeParse(id).success) throw invalid;
  let draft:z.infer<typeof saved>;
  try { draft = saved.parse(JSON.parse(sessionStorage.getItem(slot + id) ?? "null")); }
  catch { throw invalid; }
  const age = Date.now() - draft.createdAt;
  if (age < 0 || age > 30 * 60_000 || draft.workspaceId !== scope.workspaceId ||
      draft.projectId !== scope.projectId || draft.userId !== scope.userId) throw invalid;
  return draft;
}

async function checkCase(source:NonNullable<Request["source"]>, scope:Scope, signal:AbortSignal) {
  const params = new URLSearchParams({revision:String(source.revision)});
  if (source.libraryId) params.set("libraryId", source.libraryId);
  const card = InspirationCaseCard.safeParse(await apiFetch(
    "/api/workspaces/" + encodeURIComponent(scope.workspaceId) + "/inspiration/cases/" + encodeURIComponent(source.caseId) + "?" + params,
    {cache:"no-store", signal, headers:{"X-Novart-User":scope.userId}},
  ));
  if (!card.success || !card.data.analysisAllowed || card.data.caseId !== source.caseId ||
      card.data.libraryId !== source.libraryId || card.data.revision !== source.revision)
    throw new Error("案例已变化或暂不能引用，请回灵感页重新选择。");
  return card.data;
}

export type CheckedInspiration = {text:string;references?:InspirationBoardReference[];titles?:string[];researchId?:string};

export async function readSolInspirationDraft(id:string, scope:Scope, signal:AbortSignal, methodsReady:boolean):Promise<CheckedInspiration> {
  const draft = inspirationDraft(id, scope);
  const {source, question, references} = draft;
  if (!source && !references) return {text:methodsReady ? question + "\n请用 Omni 查找合适的设计方法，只给文字建议。说明如何应用、怎样验证，以及什么情况下应放弃。" : question};
  const lookups = new Map<string,Promise<InspirationCaseCard>>();
  const titles = await Promise.all((references ?? [source!]).map(async ref=>{
    const key=JSON.stringify([ref.libraryId,ref.caseId,ref.revision]);
    const lookup=lookups.get(key) ?? checkCase(ref,scope,signal);
    lookups.set(key,lookup);
    const card=await lookup;
    if ("imageId" in ref && ref.imageId && !card.images.some(image=>image.imageId===ref.imageId))
      throw new Error("引用的图片已变化，请重新选择。");
    return card.title.trim();
  }));
  if (JSON.stringify(inspirationDraft(id,scope))!==JSON.stringify(draft)) throw new Error("灵感草稿已变化，请重新选择。");
  if (references) return {text:question,references,titles,researchId:draft.researchId};
  if (source?.libraryId) return {text:question,titles,references:[{...source,libraryId:source.libraryId,aspect:"整体设计"}]};
  // Only legacy cases without a library identity require title disambiguation.
  const title=titles[0]!;
  if (!title || /[《》\r\n]/.test(title) || title.length>256) throw new Error("请重新选择案例。");
  return {text:"参考案例《" + title + "》，只给文字建议。如有同名案例请先让我选择。\n" + question};
}

// Compatibility preview only. The actual composer keeps the selection apart from the text.
export async function readSolInspiration(id:string, scope:Scope, signal:AbortSignal, methodsReady:boolean) {
  const draft=await readSolInspirationDraft(id,scope,signal,methodsReady);
  return draft.titles ? draft.titles.map(title=>"参考案例《"+title+"》").join("、")+"\n"+draft.text : draft.text;
}
