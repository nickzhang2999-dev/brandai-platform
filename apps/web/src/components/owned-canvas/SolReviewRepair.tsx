"use client";
import type {SolCanvasTaskView, StudioReviewOrigin} from "@brandai/contracts";
import type {OwnedCanvasDocument} from "../../lib/owned-canvas-model";
import {getSceneFlags} from "../../lib/owned-canvas-operations";
import type {GenerationTask} from "./owned-editor-api";

export type ReviewRepair={
  origin:StudioReviewOrigin;
  target:NonNullable<NonNullable<SolCanvasTaskView["visual"]>["repairTargets"]>[number];
  finding:string;
};
export function reviewRepairs(row:SolCanvasTaskView, doc:OwnedCanvasDocument, revision:number):ReviewRepair[] {
  const {visual,visualReceipt:r}=row;
  if(!visual?.repairTargets?.length || visual.revision!==revision || row.revision!==revision ||
    (row.status!=="SUCCEEDED" && row.status!=="FAILED") || r?.state!=="valid" || r.scope!==visual.scope ||
    r.inputSha256!==visual.renderSha256 || r.serviceDispatch!=="attempted" || r.provider?.requestId!==r.requestId ||
    r.provider.dispatch!=="attempted")return [];
  const flags=getSceneFlags(doc.items);
  return visual.repairTargets.flatMap(target=>{
    const {area,shapeId}=target, state=flags.get(shapeId), item=doc.items.find(it=>it.id===shapeId);
    const finding=visual.evidence.find(text=>text.startsWith("可见结构有差异 · 图区 "+area+" · "));
    if(!finding || !item?.assetId || item.kind!=="image" || item.assetSha256!==target.assetSha256 ||
      !state || state.locked || state.hidden || item.crop || item.flipX || item.flipY || item.rotation || item.opacity!==1 ||
      (visual.frameId && visual.frameId!==item.frameId) || visual.repairTargets!.filter(t=>t.area===area).length!==1)return [];
    return [{target,finding,origin:{area,revision,taskId:row.id}}];
  });
}

export function SolReviewRepair({repairs,disabled,reason,tasks,onOpen,onHighlight,onTask}:{
  repairs:ReviewRepair[]; disabled:boolean; reason?:string; tasks?:GenerationTask[];
  onOpen:(repair:ReviewRepair)=>void; onHighlight?:(id?:string)=>void;onTask?:(id:string)=>void;
}) {
  if(!repairs.length)return null;
  return <section aria-label="根据审稿修正" className="space-y-2 text-xs leading-5">
    <div className="flex flex-wrap gap-2">{repairs.map(repair=>{
      const {origin,target}=repair;
      const existing=tasks?.find(t=>t.reviewOrigin?.taskId===origin.taskId && t.reviewOrigin.area===origin.area);
      return existing ? <button key={origin.area} type="button" className="sd-link" onClick={()=>onTask?.(existing.requestId)}>
        查看图区 {origin.area} 的修正记录</button>
        : <button key={origin.area} type="button" disabled={disabled || !!reason}
          className="min-h-9 rounded-xl border border-border bg-card px-3 font-medium text-primary hover:bg-accent-soft disabled:opacity-50"
          onPointerEnter={()=>onHighlight?.(target.shapeId)} onPointerLeave={()=>onHighlight?.()}
          onFocus={()=>onHighlight?.(target.shapeId)} onBlur={()=>onHighlight?.()}
          onClick={()=>{onHighlight?.();onOpen(repair);}}>修正图区 {origin.area}</button>;
    })}</div>
    <p className="text-muted-foreground">{reason || "先预览选区，确认后另存修订图。原图保留。"}</p>
  </section>;
}
