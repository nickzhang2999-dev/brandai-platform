import { ApiException, requireUser } from "@/lib/api";
import { latestPhotoReviewRevision } from "@/lib/sol-poster-brief";
import { cancelQueuedSolObjects, approveSolObjects, recoverSolObjects, readSolObjects, submitSolObjects, CanvasSubmissionClosed, canvasSubmissionReady } from "@/lib/sol-object-task";
import { isWorkbenchSameOrigin } from "@/lib/workbench-origin";
import { readWorkbenchJson } from "@/lib/workbench-request";
import { omniMethodsEnabled } from "@/lib/sol-omni-methods";
import { readOmniPolicy } from "@/lib/omni-policy";
import { readMethodBrief, readCanvasBrief, posterBriefPage, inspectPosterDrafts, createPosterBrief, confirmPosterAppearance, confirmPosterSet, confirmSolEdit, prepareSolCanvas, stopPosterWork } from "@/lib/sol-poster-brief";
import { ZodError } from "zod";
import { nativeDispatchEnabled, posterPlanner } from "@/lib/deepflare-v2/feature";
import { pilotAccount, pilotScope, PilotBindingUnavailable } from "@/lib/sol-pilot-binding";
import { readPilotBudget } from "@/lib/sol-pilot-budget";
import { SolMethodCheck, SolPosterInput, STUDIO_IMAGE_TOOL_MASK_MAX_BYTES } from "@brandai/contracts";
import { solMaskedEditAvailable } from "@/lib/studio-image-tools";
type Context = { params: Promise<{ wsId: string; projectId: string }> };
async function handle(req: Request, ctx: Context) {
  try {
    const user = await requireUser();
    if (req.headers.get("X-Novart-User") !== user.id) throw new ApiException(409, "账号已切换，请刷新。");
    const { wsId, projectId } = await ctx.params;
    if (req.method === "GET") {
      const params=new URL(req.url).searchParams;
      const original=params.get("canvasSource");
      if(original!==null)return Response.json(await readCanvasBrief(wsId,projectId,user.id,original),{headers:{"Cache-Control":"no-store"}});
      const canvas=params.get("canvasTask");
      if(canvas!==null){
        const task=await readSolObjects(wsId,projectId,user.id,canvas || undefined,params.get("canvasBrief")??undefined,params.get("canvasMutation")??undefined);
        const revision=!task && !canvas && !params.has("canvasBrief") && !params.has("canvasMutation")
          ? await latestPhotoReviewRevision(wsId,projectId,user.id).catch(()=>undefined) : undefined;
        return Response.json(task,{headers:{"Cache-Control":"no-store","X-Sol-Canvas-Submit":canvasSubmissionReady(wsId,user.id)?"ready":"paused",
          ...(revision!==undefined && {"X-Sol-Photo-Review":String(revision)})}});
      }
      const {rows,canArrangeDetail}=await posterBriefPage(wsId, projectId, user.id, new URL(req.url).searchParams.get("before"));
      let budget;
      let maskedEdit = false;
      let bindingUnavailable = false;
      if(pilotAccount(wsId,user.id)) {
        try {
          const scope = pilotScope(wsId,user.id);
          budget = await readPilotBudget({...scope,projectId});
          maskedEdit = budget.edit.state === "available" && solMaskedEditAvailable(scope);
        }
        catch (error) {
          if (!(error instanceof PilotBindingUnavailable)) throw error;
          bindingUnavailable = true;
        }
      }
      const ready=budget?.text.state==="available" || budget?.text.state==="exhausted";
      const policy=ready && posterPlanner(wsId)==="dsh" ? await readOmniPolicy() : undefined;
      return Response.json(rows, { headers: {
      ...(budget && {"X-Sol-Pilot-Budget":JSON.stringify(budget)}),
      ...(bindingUnavailable && {"X-Sol-Pilot-Binding":"unavailable"}),
      "Cache-Control": "no-store", "X-Sol-Pilot":ready ? "1" : "0", "X-Sol-Conversation":posterPlanner(wsId) ? "1" : "0",
      "X-Sol-Agent":ready && posterPlanner(wsId)==="dsh" ? "1":"0",
      "X-Sol-Omni-Methods":policy?.allowSearch && policy.allowRead && omniMethodsEnabled({workspaceId:wsId,projectId,userId:user.id}) ? "1":"0",
      "X-Sol-Omni-Plan":policy?.allowPlan ? "1":"0",
      "X-Sol-Omni-Fallback":policy?.independentFallback ? "1":"0",
      "X-Sol-Detail-Layout":canArrangeDetail ? "1":"0",
      "X-Sol-Layer-Edit":budget?.text.state==="available" && budget.edit.state==="available" && posterPlanner(wsId)==="dsh" && nativeDispatchEnabled(wsId) ? "1":"0",
      "X-Sol-Masked-Edit":maskedEdit ? "1" : "0",
      "X-Sol-Appearance":budget?.generate.state==="available" ? "1" : "0" } });
    }
    if (!isWorkbenchSameOrigin(req)) throw new ApiException(403, "请求来源无效。");
    if (new URL(req.url).searchParams.has("methodCheck")) {
      const {briefId,ticket}=SolMethodCheck.parse(await readWorkbenchJson(req,1024));
      const result=await readMethodBrief(wsId,projectId,user.id,briefId,ticket);
      return Response.json(result,{status:"ticket" in result?202:200,headers:{"Cache-Control":"no-store"}});
    }
    const masked = req.headers.get("X-Sol-Masked-Edit") === "1";
    if (!masked && req.headers.get("X-Sol-Inspiration")==="1") {
      pilotScope(wsId,user.id);
      // Allow a UTF-8 research summary and up to four annotated references.
      // Never extend this allowance to object actions, image grants or masks.
      const brief=SolPosterInput.parse(await readWorkbenchJson(req,40*1024));
      if(!brief.conversation?.inspiration || brief.styleAssetId || brief.reworkReview)
        throw new ApiException(422,"请单独提交指定灵感参考和设计问题。");
      return Response.json(await createPosterBrief(wsId,projectId,user.id,brief),{status:202});
    }
    if (masked) pilotScope(wsId,user.id);
    const input = await readWorkbenchJson(req, masked ? Math.ceil(STUDIO_IMAGE_TOOL_MASK_MAX_BYTES/3)*4 + 8192 : 8192);
    if (masked && (!input || typeof input !== "object" || !("action" in input) || input.action !== "confirm-edit" || !("mask" in input)))
      throw new ApiException(422,"请选择要局部修改的作品并绘制蒙版。");
    if (typeof input === "object" && input !== null && "action" in input &&
        (input.action === "stop-session" || input.action === "withdraw-brief" || input.action === "cancel-queued-image"))
      return Response.json(await stopPosterWork(wsId, projectId, user.id, input));
    if (typeof input === "object" && input !== null && "action" in input && input.action === "prepare-canvas")
      return Response.json(await prepareSolCanvas(wsId,projectId,user.id,input));
    if (typeof input==="object" && input!==null && "action" in input && input.action==="audit-generation-inputs")
      return Response.json(await inspectPosterDrafts(wsId,projectId,user.id,input),{headers:{"Cache-Control":"no-store"}});
    if (input && typeof input==="object" && "action" in input && input.action==="cancel-queued-objects")
      return Response.json(await cancelQueuedSolObjects(wsId,projectId,user.id,input),{headers:{"Cache-Control":"no-store"}});
    if (input && typeof input==="object" && "action" in input && input.action==="plan-objects")
      return Response.json(await submitSolObjects(wsId,projectId,user.id,input),{status:202});
    if (input && typeof input==="object" && "action" in input && input.action==="recover-objects")
      return Response.json(await recoverSolObjects(wsId,projectId,user.id,input));
    if (input && typeof input==="object" && "action" in input && input.action==="approve-objects")
      return Response.json(await approveSolObjects(wsId,projectId,user.id,input));
    pilotScope(wsId,user.id);
    if (typeof input === "object" && input !== null && "action" in input && input.action === "confirm-appearance")
      return Response.json(await confirmPosterAppearance(wsId, projectId, user.id, input), { status: 202 });
    if (typeof input === "object" && input !== null && "action" in input && input.action === "confirm-set")
      return Response.json(await confirmPosterSet(wsId, projectId, user.id, input), { status: 202 });
    if (typeof input === "object" && input !== null && "action" in input && input.action==="confirm-edit")
      return Response.json(await confirmSolEdit(wsId,projectId,user.id,input),{status:202});
    return Response.json(await createPosterBrief(wsId, projectId, user.id, input), { status: 202 });
  } catch (e) {
    if(e instanceof CanvasSubmissionClosed)
      return Response.json({error:e.message,code:"SOL_CANVAS_NOT_SUBMITTED",mutationId:e.mutationId},
        {status:503,headers:{"Cache-Control":"no-store"}});
    return Response.json({ error: e instanceof ApiException ? e.message : e instanceof ZodError ? "请重新选择已保存的商品图片。" : "暂时无法读取简报。" },
      { status: e instanceof ApiException ? e.status : e instanceof ZodError ? 422 : 503 });
  }
}
export const GET = handle;
export const POST = handle;
