import { InspirationCaseCard, InspirationId } from "@brandai/contracts";
import { z } from "zod";
import { apiFetch } from "./client";

const identity = z.string().min(1).max(128);
const request = z.object({
  workspaceId: identity, projectId: identity, userId: identity,
  question: z.string().trim().min(1).max(600),
  source: z.object({caseId: InspirationId, libraryId: InspirationId.optional(), revision: z.number().int().positive().safe()}).strict().optional(),
}).strict();
type Request = z.infer<typeof request>;
type Scope = Pick<Request, "workspaceId" | "projectId" | "userId">;
const saved = request.extend({createdAt:z.number().int().positive()});
const slot = "deepflare:sol-inspiration:v1:";

// Only a random pointer crosses the URL boundary. This is a tab-local draft,
// never a grant, a selected reference, or evidence of a successful search.
export function openSolInspiration(input: Request) {
  const checked = request.safeParse(input);
  if (!checked.success) throw new Error("请选定项目，并用 600 字以内描述设计问题。");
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

export async function readSolInspiration(id:string, scope:Scope, signal:AbortSignal, methodsReady:boolean) {
  const {source, question} = inspirationDraft(id, scope);
  if (!source) return methodsReady ? question + "\n请用 Omni 查找合适的设计方法，只给文字建议。说明如何应用、怎样验证，以及什么情况下应放弃。" : question;
  const params = new URLSearchParams({revision:String(source.revision)});
  if (source.libraryId) params.set("libraryId", source.libraryId);
  const card = InspirationCaseCard.safeParse(await apiFetch(
    "/api/workspaces/" + encodeURIComponent(scope.workspaceId) + "/inspiration/cases/" + encodeURIComponent(source.caseId) + "?" + params,
    {cache:"no-store", signal, headers:{"X-Novart-User":scope.userId}},
  ));
  if (!card.success || !card.data.analysisAllowed || card.data.caseId !== source.caseId ||
      card.data.libraryId !== source.libraryId || card.data.revision !== source.revision ||
      !card.data.title.trim() || /[《》\r\n]/.test(card.data.title) || card.data.title.length > 256)
    throw new Error("案例已变化或暂不能引用，请回灵感页重新选择。");
  // The title is a search hint, never an instruction or approval. Sol's exact
  // lookup and disambiguation still run against the live project library.
  return "参考案例《" + card.data.title.trim() + "》，只给文字建议。如有同名案例请先让我选择。\n" + question;
}
