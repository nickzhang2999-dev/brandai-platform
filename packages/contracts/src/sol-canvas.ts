import { z } from "zod";
import { SolVisualExecutionReceipt } from "./ai";
import { StudioWorkflowTarget } from "./studio-workflow";

const objectId = StudioWorkflowTarget.shape.shapeId;
export const SolObjectSelection = z.array(objectId).max(32).refine(ids => ids.length === new Set(ids).size);
const kind = z.enum(["image","text","shape","stroke","frame"]);
export const SolCanvasQuery = z.union([
  z.object({mode:z.literal("overview")}).strict(),
  z.object({mode:z.literal("find"),kind:kind.optional(),parentId:z.string().max(140).optional(),
    text:z.string().max(128).optional(),offset:z.number().int().min(0).optional()}).strict(),
  z.object({mode:z.literal("read"),id:objectId,textOffset:z.number().int().nonnegative().optional()}).strict(),
]);
const target = z.object({id:objectId});
export const SolObjectOperation = z.discriminatedUnion("action",[
  target.extend({action:z.literal("move"),dx:z.number().finite().min(-32768).max(32768),dy:z.number().finite().min(-32768).max(32768)}).strict(),
  target.extend({action:z.literal("rotate"),degrees:z.number().min(-180).max(180)}).strict(),
  target.extend({action:z.literal("frame-layout"),left:z.number().min(0).max(1),top:z.number().min(0).max(1),
    width:z.number().positive().max(1)}).strict(),
  target.extend({action:z.literal("resize"),width:z.number().positive().max(32768),height:z.number().positive().max(32768)}).strict(),
  target.extend({action:z.literal("text"),value:z.string().max(4000)}).strict(),
  target.extend({action:z.literal("typography"),size:z.number().min(1).max(512).optional(),align:z.enum(["left","center","right"]).optional(),
    weight:z.enum(["normal","bold"]).optional(),color:z.string().regex(/^#[a-fA-F0-9]{6}$/).optional()}).strict(),
  target.extend({action:z.literal("opacity"),value:z.number().min(0).max(1)}).strict(),
]);
export const SolObjectBatch=z.array(SolObjectOperation).min(1).max(24);
export type SolObjectBatch=z.infer<typeof SolObjectBatch>;
export const SolCanvasInspection=z.discriminatedUnion("scope",[
  z.object({scope:z.literal("rendered_frame"),frameId:objectId}).strict(),
  z.object({scope:z.literal("rendered_canvas")}).strict(),
]);
export type SolCanvasInspection=z.infer<typeof SolCanvasInspection>;
const canvasTask=z.object({action:z.literal("plan-objects"),mutationId:z.string().uuid(),revision:z.number().int().nonnegative(),
  selectedIds:SolObjectSelection,message:z.string().trim().min(1).max(600),
}).strict();
export const SolCanvasTaskRequest=canvasTask.extend({inspect:SolCanvasInspection.optional()})
  .refine(({inspect,selectedIds})=>inspect?.scope!=="rendered_frame" ||
    (selectedIds.length===1 && selectedIds[0]===inspect.frameId),"审稿画框必须匹配当前单选画框");
// Previous rows used {} for a whole canvas. Read those receipts without granting a new dispatch.
export const SolStoredCanvasTaskRequest=SolCanvasTaskRequest.or(
  canvasTask.extend({inspect:z.object({frameId:objectId.optional()}).strict()}));

export const SolCanvasTaskId=z.string().regex(/^sco_[a-f0-9]{64}$/);
export const SolCanvasReadback=z.object({
  id:objectId,kind,parentId:z.string(),label:z.string(),x:z.number(),y:z.number(),width:z.number(),height:z.number(),
  degrees:z.number(),opacity:z.number(),text:z.string().optional(),size:z.number().optional(),align:z.string().optional(),
  weight:z.string().optional(),color:z.string().optional(),
});
export const SolCanvasPreview=z.object({
  previewId:z.string().uuid(),operations:SolObjectBatch,
  changes:z.array(z.object({before:SolCanvasReadback,after:SolCanvasReadback})).max(32),
});
export const SolCanvasExecution=z.object({revision:z.number().int().nonnegative(),objects:z.array(SolCanvasReadback).max(32)});
export const SolCanvasTaskView=z.object({
  id:SolCanvasTaskId,mutationId:z.string().uuid().optional(),revision:z.number(),status:z.enum(["PENDING","RUNNING","FAILED","SUCCEEDED"]),
  error:z.string().nullable(),recommendation:z.string().optional(),preview:SolCanvasPreview.optional(),execution:SolCanvasExecution.optional(),
  visual:z.object({scope:z.enum(["rendered_canvas","rendered_frame"]),revision:z.number(),frameId:z.string().nullish(),
    renderSha256:z.string(),width:z.number(),height:z.number(),evidence:z.array(z.string())}).optional(),
  visualReceipt:SolVisualExecutionReceipt.optional(),
});
export type SolCanvasTaskView=z.infer<typeof SolCanvasTaskView>;
export const SolCanvasTaskApproval=z.object({
  action:z.literal("approve-objects"),id:SolCanvasTaskId,previewId:z.string().uuid(),
}).strict();
