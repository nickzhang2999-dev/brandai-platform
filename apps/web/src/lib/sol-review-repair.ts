import { SolCanvasTaskView, SolStoredCanvasTaskRequest, SolVisualExecutionReceipt, type StudioReviewOrigin } from "@brandai/contracts";
import type { Prisma } from "@brandai/db";
import { ApiException } from "./api-exception";
import { decodeOwnedCanvas } from "./owned-canvas-codec";
import { getSceneFlags } from "./owned-canvas-operations";
import { pilotAccount, pilotScope } from "./sol-pilot-binding";
import { posterPlanner } from "./deepflare-v2/feature";
import { newSolVisualExecution } from "./sol-visual-receipt";

const denied=()=>new ApiException(409,"原审稿、图片或权限已变化，请重新核对。本次没有提交修改。");

/** Read the caller's persisted observations under the generation intake lock.
 * A hint is neither an image reference nor consent. The ordinary explicit
 * inpaint request still supplies its own mask, instruction and authorization. */
export async function requireReviewRepair(db:Prisma.TransactionClient, workspaceId:string, projectId:string, userId:string,
  origin:StudioReviewOrigin, canvas:string, target:{shapeId:string;assetId:string;assetSha256:string}) {
  if(!pilotAccount(workspaceId,userId) || posterPlanner(workspaceId)!=="dsh" ||
    process.env.DEEPFLARE_V2_NATIVE_DISPATCH==="paused")throw denied();
  const row=await db.asyncTask.findFirst({where:{id:origin.taskId,kind:"SOL_CANVAS_OBJECTS_V1",workspaceId,refId:projectId,
    inputJson:{path:["userId"],equals:userId},status:{in:["SUCCEEDED","FAILED"]}},
    select:{inputJson:true,resultJson:true}});
  const stored=row?.inputJson as {request?:unknown;bindingId?:string;visualReceipt?:unknown}|undefined;
  if(!stored || stored.bindingId!==pilotScope(workspaceId,userId).bindingId)throw denied();
  const request=SolStoredCanvasTaskRequest.safeParse(stored.request).data;
  const visual=SolCanvasTaskView.shape.visual.safeParse((row?.resultJson as {visual?:unknown}|null)?.visual).data;
  const receipt=SolVisualExecutionReceipt.safeParse(stored.visualReceipt).data;
  if(!request?.inspect || !("scope" in request.inspect) || !visual || visual.revision!==origin.revision || request.revision!==origin.revision ||
     visual.scope!==request.inspect.scope || (request.inspect.scope==="rendered_frame" ? request.inspect.frameId!==visual.frameId : !!visual.frameId) ||
     receipt?.state!=="valid" || receipt.scope!==visual.scope || receipt.inputSha256!==visual.renderSha256 ||
     receipt.requestId!==newSolVisualExecution(origin.taskId,"canvas").current.requestId ||
     receipt.serviceDispatch!=="attempted" || receipt.provider?.requestId!==receipt.requestId || receipt.provider.dispatch!=="attempted" ||
     !visual.evidence.some(text=>text.startsWith("可见结构有差异 · 图区 "+origin.area+" · ")))throw denied();
  const matches=visual.repairTargets?.filter(t=>t.area===origin.area);
  if(matches?.length!==1 || matches[0]!.shapeId!==target.shapeId || matches[0]!.assetSha256!==target.assetSha256)throw denied();
  const doc=await decodeOwnedCanvas(canvas);
  const item=doc.items.find(it=>it.id===target.shapeId),flags=getSceneFlags(doc.items).get(target.shapeId);
  if(!item || item.kind!=="image" || !flags || flags.hidden || flags.locked || item.opacity!==1 ||
     item.crop || item.flipX || item.flipY || item.rotation!==0 || item.assetId!==target.assetId ||
     item.assetSha256!==target.assetSha256 || (visual.frameId && item.frameId!==visual.frameId))throw denied();
  // Same mutation has already been handled as an idempotent read. Prevent a
  // second tab with a fresh UUID from spending twice on the same suggestion.
  const existing=await db.studioGenerationRequest.findFirst({where:{workspaceId,projectId,userId,
    documentRevision:origin.revision,jobData:{path:["studioReviewOrigin"],equals:{...origin}}},select:{id:true}});
  if(existing)throw new ApiException(409,"这个图区已经提交过修正。请在任务记录核对结果，未再次调用图片模型。");
}
