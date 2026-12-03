import { ApiException, requireUser } from "@/lib/api";
import { isWorkbenchSameOrigin } from "@/lib/workbench-origin";
import { readWorkbenchJson } from "@/lib/workbench-request";
import { posterBriefPage, createPosterBrief, confirmPosterAppearance, confirmPosterSet, confirmSolEdit, prepareSolCanvas, stopPosterWork } from "@/lib/sol-poster-brief";
import { ZodError } from "zod";
import { nativeDispatchEnabled, posterPlanner } from "@/lib/deepflare-v2/feature";
import { pilotAccount, pilotScope, PilotBindingUnavailable } from "@/lib/sol-pilot-binding";
import { readPilotBudget } from "@/lib/sol-pilot-budget";
type Context = { params: Promise<{ wsId: string; projectId: string }> };
async function handle(req: Request, ctx: Context) {
  try {
    const user = await requireUser();
    if (req.headers.get("X-Novart-User") !== user.id) throw new ApiException(409, "账号已切换，请刷新。");
    const { wsId, projectId } = await ctx.params;
    if (req.method === "GET") {
      const {rows,canArrangeDetail}=await posterBriefPage(wsId, projectId, user.id, new URL(req.url).searchParams.get("before"));
      let budget;
      if(pilotAccount(wsId,user.id)) {
        try { budget=await readPilotBudget(pilotScope(wsId,user.id)); }
        catch(error) {if(!(error instanceof PilotBindingUnavailable))throw error;}
      }
      const ready=budget?.text.state==="available" || budget?.text.state==="exhausted";
      return Response.json(rows, { headers: {
      ...(budget && {"X-Sol-Pilot-Budget":JSON.stringify(budget)}),
      "Cache-Control": "no-store", "X-Sol-Pilot":ready ? "1" : "0", "X-Sol-Conversation":posterPlanner(wsId) ? "1" : "0",
      "X-Sol-Agent":ready && posterPlanner(wsId)==="dsh" ? "1":"0",
      "X-Sol-Detail-Layout":canArrangeDetail ? "1":"0",
      "X-Sol-Layer-Edit":budget?.text.state==="available" && budget.edit.state==="available" && posterPlanner(wsId)==="dsh" && nativeDispatchEnabled(wsId) ? "1":"0",
      "X-Sol-Appearance":budget?.generate.state==="available" ? "1" : "0" } });
    }
    if (!isWorkbenchSameOrigin(req)) throw new ApiException(403, "请求来源无效。");
    const input = await readWorkbenchJson(req, 8192);
    if (typeof input === "object" && input !== null && "action" in input &&
        (input.action === "stop-session" || input.action === "withdraw-brief" || input.action === "cancel-queued-image"))
      return Response.json(await stopPosterWork(wsId, projectId, user.id, input));
    if (typeof input === "object" && input !== null && "action" in input && input.action === "prepare-canvas")
      return Response.json(await prepareSolCanvas(wsId,projectId,user.id,input));
    pilotScope(wsId,user.id);
    if (typeof input === "object" && input !== null && "action" in input && input.action === "confirm-appearance")
      return Response.json(await confirmPosterAppearance(wsId, projectId, user.id, input), { status: 202 });
    if (typeof input === "object" && input !== null && "action" in input && input.action === "confirm-set")
      return Response.json(await confirmPosterSet(wsId, projectId, user.id, input), { status: 202 });
    if (typeof input === "object" && input !== null && "action" in input && input.action==="confirm-edit")
      return Response.json(await confirmSolEdit(wsId,projectId,user.id,input),{status:202});
    return Response.json(await createPosterBrief(wsId, projectId, user.id, input), { status: 202 });
  } catch (e) {
    return Response.json({ error: e instanceof ApiException ? e.message : e instanceof ZodError ? "请重新选择已保存的商品图片。" : "暂时无法读取简报。" },
      { status: e instanceof ApiException ? e.status : e instanceof ZodError ? 422 : 503 });
  }
}
export const GET = handle;
export const POST = handle;
