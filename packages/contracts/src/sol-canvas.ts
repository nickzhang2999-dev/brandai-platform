import { z } from "zod";
import { SolVisualExecutionReceipt } from "./ai";
import { SOL_REQUEST_MAX_LENGTH, SolSkillName, SolReadTool, SolWorkActivity, SolPosterConfirm } from "./sol-poster-brief";
import { StudioWorkflowTarget } from "./studio-workflow";

import { VisualDefectBox } from "./visual-fidelity";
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
export const SolCanvasTaskId=z.string().regex(/^sco_[a-f0-9]{64}$/);
export const SolCanvasBriefId=SolPosterConfirm.shape.briefId;
const parentTaskId=z.union([SolCanvasTaskId,SolCanvasBriefId]);
// Constraints bind to the explicit candidate, otherwise to the selected IDs.
// The model can propose operations, never add targets or change these limits.
export const SolCanvasConstraints=z.object({
  degrees:z.number().min(-180).max(180).optional(),
  keepCenter:z.literal(true).optional(),keepSize:z.literal(true).optional(),onlyTargets:z.literal(true).optional(),
}).strict().refine(c=>Object.values(c).some(value=>value!==undefined));
export type SolCanvasConstraints=z.infer<typeof SolCanvasConstraints>;

export function canvasEndState(input:{selectedIds:readonly string[];candidateId?:string;message:string;constraints?:SolCanvasConstraints}){
  const ids=input.candidateId ? [input.candidateId] : [...input.selectedIds];
  if(!ids.length)return;
  const limits:SolCanvasConstraints={...input.constraints};
  if(input.candidateId)limits.onlyTargets=true;
  // Only map simple affirmative instructions for a single known target.
  // Quoted copy, negation and unbound selections must not silently request rotation.
  if(ids.length===1){
    const words=input.message.replace(/“[^”]*”|「[^」]*」|"[^"]*"|‘[^’]*’/g,"");
    const clauses=words.split(/[，,。；;！!？?\n]/).filter(part=>!/(?:不要|不用|无需|不必|禁止|不想|不能|别|取消|不再|不应|不需要|不准)/.test(part));
    const upright=clauses.some(s=>!/文案|写成|改为文字|改成|是否|如何|怎么|能否/.test(s) &&
      /扶正|转正|(?:角度|旋转)(?:角度)?(?:设为|调整为|改为|转到|到|为|至)?(?:归零|清零|0(?:\.0+)?\s*[°度](?!\d))/.test(s));
    if(upright)limits.degrees=0;
    if(clauses.some(s=>/保持(?:原有|原)?中心|中心(?:点|位置)?(?:保持)?不(?:动|变)/.test(s)))limits.keepCenter=true;
    if(clauses.some(s=>/保持(?:原有|原)?(?:尺寸|大小|宽高)|(?:尺寸|大小|宽高)(?:保持)?不变/.test(s)))limits.keepSize=true;
    if(clauses.some(s=>/(?:仅|只)(?:修改|改动|调整|改)(?:这|选中|当前|指定)|(?:其他|其余|原稿).{0,18}不(?:动|变)/.test(s)))limits.onlyTargets=true;
  }
  return Object.keys(limits).length ? {ids,...limits} : undefined;
}

const canvasTask=z.object({action:z.literal("plan-objects"),mutationId:z.string().uuid(),revision:z.number().int().nonnegative(),
  selectedIds:SolObjectSelection,constraints:SolCanvasConstraints.optional(),message:z.string().trim().min(1).max(SOL_REQUEST_MAX_LENGTH),
  parentTaskId:parentTaskId.optional(),candidateId:objectId.optional(),requery:z.literal(true).optional(),
}).strict();
export const SolCanvasTaskRequest=canvasTask.extend({inspect:SolCanvasInspection.optional(),reviewOnly:z.literal(true).optional()})
  .refine(r=>!r.reviewOnly || (r.inspect?.scope==="rendered_frame" && !r.constraints && !r.parentTaskId && !r.candidateId && !r.requery),
    "只读审稿须独立提交选中画框，不能携带改稿目标")
  .refine(r=>!r.constraints || !!r.candidateId || r.selectedIds.length>0,"请先指定需要保护的对象")
  .refine(r=>r.constraints?.degrees===undefined || r.constraints.degrees===canvasEndState(r)?.degrees,"角度要求冲突，请核对最终角度")
  .refine(r=>!r.requery || (!!r.parentTaskId && !r.candidateId),"请按新版本重新查找，不能指定旧候选")
  .refine(r=>!r.candidateId || SolCanvasTaskId.safeParse(r.parentTaskId).success,"请从原任务选择候选对象")
  .refine(({inspect,selectedIds})=>inspect?.scope!=="rendered_frame" ||
    (selectedIds.length===1 && selectedIds[0]===inspect.frameId),"审稿画框必须匹配当前单选画框");
// Previous rows used {} for a whole canvas. Read those receipts without granting a new dispatch.
export const SolStoredCanvasTaskRequest=SolCanvasTaskRequest.or(
  canvasTask.extend({inspect:z.object({frameId:objectId.optional()}).strict()}));

// A bounded design requirement, separate from the campaign goal and the
// current reply. Only the server supplies the previous intent. No approval,
// candidate, model state, or permission to inspect an image is persisted here.
const canvasIntent=z.object({
  message:canvasTask.shape.message,
  constraints:SolCanvasConstraints.optional(),
  protectedIds:SolObjectSelection.optional(),
}).strict();
type CanvasIntent=z.infer<typeof canvasIntent>;
type EditInput=Pick<z.infer<typeof canvasTask>,"selectedIds"|"candidateId"|"message"|"constraints">;

export function resolveCanvasEdit(input:EditInput,prior?:CanvasIntent){
  const ids=input.candidateId?[input.candidateId]:input.selectedIds;
  // Explicit constraints protect the original selection. A clarification may
  // narrow it to one of those objects. Never move that protection elsewhere.
  if(prior?.protectedIds && (!ids.length || ids.some(id=>!prior.protectedIds!.includes(id)) ||
    (!input.candidateId && ids.length!==prior.protectedIds.length)))return null;
  const original=prior && canvasEndState({...input,message:prior.message,constraints:prior.constraints});
  const current=canvasEndState(input);
  const degrees=[prior?.constraints?.degrees,original?.degrees,current?.degrees].filter(n=>n!==undefined);
  if(new Set(degrees).size>1)return null;
  const constraints={...prior?.constraints,...input.constraints};
  const intent:CanvasIntent={message:prior?.message??input.message};
  if(Object.keys(constraints).length){
    intent.constraints=constraints;
    intent.protectedIds=ids;
  }
  // Re-evaluate simple wording once an ambiguous target has been identified.
  // Keep the candidate restriction local to this selection.
  const goals=original || current ? {...original,...current,ids} : undefined;
  return {intent,goals};
}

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
// Suggestions contain no mutation, URL, approval, or provider instructions.
// The editor composes and renders the linked frames before a local confirmation.
export const SolCanvasDelivery = z.object({
  sourceId: objectId,
  layout: z.enum(["editorial", "square", "poster"]),
  sizes: z.array(z.enum(["square", "portrait", "landscape"])).min(1).max(3)
    .refine(sizes => new Set(sizes).size === sizes.length),
  title: z.string().trim().min(1).max(80),
  kicker: z.string().trim().max(60).optional(),
  subtitle: z.string().trim().max(140).optional(),
}).strict();
export type SolCanvasDelivery = z.infer<typeof SolCanvasDelivery>;
export const SolCanvasTaskView=z.object({
  delivery: SolCanvasDelivery.optional(),
  // Selection on this saved revision only. An omitted field is an older
  // response, not evidence that the designer selected nothing.
  selectedIds:SolObjectSelection.optional(),
  activity:SolWorkActivity.optional(),cancelledBeforeStart:z.literal(true).optional(),
  id:SolCanvasTaskId,mutationId:z.string().uuid().optional(),revision:z.number(),status:z.enum(["PENDING","RUNNING","FAILED","SUCCEEDED"]),
  message:canvasTask.shape.message.optional(),editIntent:canvasIntent.optional(),goal:z.string().max(4000).optional(),
  parentTaskId:parentTaskId.optional(),sourceBriefId:SolCanvasBriefId.optional(),candidateId:objectId.optional(),
  requery:z.literal(true).optional(),question:z.string().max(320).optional(),
  trace:z.object({skills:z.array(SolSkillName).max(12),toolReads:z.array(SolReadTool).max(24),
    libraryRevision:z.string().regex(/^[a-f0-9]{64}$/)}).optional(),
  memoryCount:z.number().int().min(0).max(12).optional(),
  candidates:z.array(SolCanvasReadback.pick({id:true,kind:true,parentId:true,label:true}).extend({
    x:z.number().optional(),y:z.number().optional(),frameId:objectId.nullable().optional(),
  })).max(16).optional(),
  error:z.string().nullable(),recommendation:z.string().optional(),preview:SolCanvasPreview.optional(),execution:SolCanvasExecution.optional(),
  visual:z.object({scope:z.enum(["rendered_canvas","rendered_frame"]),revision:z.number(),frameId:z.string().nullish(),
    renderSha256:z.string(),width:z.number(),height:z.number(),evidence:z.array(z.string()),
    repairTargets:z.array(StudioWorkflowTarget.extend({area:z.number().int().min(1).max(7),
      defectBox:VisualDefectBox.optional()}).strict()).max(7).optional()}).optional(),
  visualReceipt:SolVisualExecutionReceipt.optional(),
  // A checkpoint can request revalidation only. It never authorizes a canvas write.
  recoverablePreviewId:z.string().uuid().optional(),recoveredFrom:z.string().uuid().optional(),
});
export type SolCanvasTaskView=z.infer<typeof SolCanvasTaskView>;
export const SolCanvasQueueCancel=z.object({
  action:z.literal("cancel-queued-objects"),id:SolCanvasTaskId,mutationId:z.string().uuid(),
}).strict();
export const SolCanvasTaskApproval=z.object({
  action:z.literal("approve-objects"),id:SolCanvasTaskId,previewId:z.string().uuid(),
}).strict();
export const SolCanvasTaskRecovery=SolCanvasTaskApproval.extend({action:z.literal("recover-objects")}).strict();
