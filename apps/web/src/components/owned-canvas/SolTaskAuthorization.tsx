"use client";

import { useState } from "react";
import { z } from "zod";
import type { SolPosterReceipt, StudioGenerationView } from "@brandai/contracts";
import { posterRoles, posterRoleLabels } from "./sol-poster-work";

const count=z.number().int().nonnegative();
const blockedStates=z.enum(["disabled","unconfigured","requires_text","requires_storage"]);
const quota=z.union([
  z.object({limit:count,used:count,remaining:count.optional(),generalRemaining:count.optional(),reviewOnlyRemaining:count.optional(),state:z.union([z.enum(["available","exhausted"]),blockedStates]).optional()}),
  z.object({limit:z.null(),used:count,remaining:z.null(),state:z.literal("available")}),
  z.object({limit:z.null(),used:count,remaining:z.literal(0),state:blockedStates}),
]);
const budget=z.object({text:quota,generate:quota,edit:quota,vision:quota});
const unavailableQuotaLabels={unconfigured:"未配置",disabled:"未启用",requires_text:"需可用文字额度",
  requires_storage:"需配置图片存储",exhausted:"已用完"};
export type SolCanvasBudget=z.infer<typeof budget>;
export function readCanvasBudget(header:string | null):SolCanvasBudget | null {
  if(!header)return null;
  try { const value=budget.safeParse(JSON.parse(header)); return value.success?value.data:null; }
  catch {return null;}
}
export function SolBudgetSummary({value}:{value:SolCanvasBudget | null}) {
  const labels={text:"文字规划",generate:"初稿生成",edit:"定向改图",vision:"视觉检查"};
  return <details><summary>查看试点额度</summary>{value?<dl className="grid grid-cols-2 gap-x-2">
    {(Object.keys(labels) as (keyof typeof labels)[]).map(key=><div key={key}>
      <dt>{labels[key]}</dt><dd>{quotaLabel(value[key])}{key==="text" && "generalRemaining" in value.text && <> · 常规可用 {value.text.generalRemaining} · 仅复核可用 {value.text.reviewOnlyRemaining}</>}</dd></div>)}</dl>:<p>额度暂时无法读取。</p>}</details>;
}
function quotaLabel({state,used,limit,remaining}:z.infer<typeof quota>) {
  if(state && state!=="available" && state!=="exhausted"){
    return unavailableQuotaLabels[state]+(used?" · 已占用 "+used:"");
  }
  if(limit===null)return "累计不限 · 已占用 "+used;
  if(!state)return "已占用 "+used+" / "+limit+" · 可用状态未知";
  return (used>=limit?"已用完":"剩余 "+(remaining??limit-used))+" · 已占用 "+used+" / "+limit;
}
export function pilotActionAvailable(budget:SolCanvasBudget|null,operation:keyof SolCanvasBudget,legacyReady=false,required=1) {
  const allowance=budget?.[operation];
  if(!allowance)return legacyReady;
  const enabled=allowance.state===undefined ? legacyReady : allowance.state==="available";
  if(!enabled)return false;
  if(allowance.limit===null)return allowance.remaining===null;
  return (allowance.remaining??Math.max(0,allowance.limit-allowance.used))>=required;
}
export function pilotActionUnavailableReason(budget:SolCanvasBudget|null,operation:keyof SolCanvasBudget) {
  const state=budget?.[operation].state;
  if(!state || pilotActionAvailable(budget,operation))return null;
  return unavailableQuotaLabels[state==="available"?"exhausted":state];
}
export type IterationDraft={briefId:string;index:number;change:string;preserve:string;checkAfter?:boolean};
export function SolIterationPermission({row,draft,onChange,disabled,canCheckAfter}:{row:SolPosterReceipt;draft:IterationDraft|null;onChange:(next:IterationDraft|null)=>void;disabled:boolean;canCheckAfter:boolean}){
  const items=row.design?.items.map(item=>item.title+" · "+item.ratio)??posterRoles.map(role=>posterRoleLabels[role]);
  const active=draft?.briefId===row.id?draft:null;
  return <fieldset disabled={disabled} className="space-y-1">
    <label className="flex items-start gap-2"><input type="checkbox" checked={!!active}
      onChange={e=>onChange(e.target.checked?{briefId:row.id,index:0,change:"",preserve:""}:null)}/>
      授权 Sol 审阅一张归档初稿，必要时修改一次</label>
    {active && <>
      <label className="block">授权作品<select className="block w-full rounded border p-1" value={active.index}
        onChange={e=>onChange({...active,index:Number(e.target.value)})}>{items.map((title,index)=>
        <option key={index} value={index}>第 {index+1} 张 · {title}</option>)}</select></label>
      <label className="block">允许修改的内容<input className="block w-full rounded border p-1" maxLength={240} value={active.change}
        onChange={e=>onChange({...active,change:e.target.value})}/></label>
      <label className="block">必须保留的内容<input className="block w-full rounded border p-1" maxLength={240} value={active.preserve}
        onChange={e=>onChange({...active,preserve:e.target.value})}/></label>
      {canCheckAfter && <label className="flex gap-2"><input type="checkbox" checked={!!active.checkAfter}
        onChange={e=>onChange({...active,checkAfter:e.target.checked})}/>改完后自动对照原稿（再用一次视觉检查）</label>}
      <p>本次允许自动定位选区，最多使用 {active.checkAfter?2:1} 次视觉检查和一次改图。归档作品加入画布后开始审阅。</p>
    </>}
  </fieldset>;
}

export function SolIterationComparison({grant,tasks,onRead}:{
  grant:NonNullable<SolPosterReceipt["iteration"]>;
  tasks:z.infer<typeof StudioGenerationView>[];
  onRead:(ids:string[])=>Promise<void>;
}) {
  const [busy,setBusy]=useState(false), [error,setError]=useState("");
  const pair=[{label:"原稿",request:grant.targetRequestId,version:grant.versionId},
    {label:"改稿",request:grant.editRequestId,version:grant.editedVersionId}].map(item=>({
      ...item,image:tasks.find(task=>task.requestId===item.request)?.results.find(result=>result.versionId===item.version),
    }));
  async function read() {
    if(busy || !grant.editRequestId || pair.every(item=>item.image))return;
    setBusy(true);setError("");
    try{await onRead([grant.targetRequestId,grant.editRequestId]);}
    catch{setError("暂时无法读取这两个归档版本。");}
    finally{setBusy(false);}
  }
  return <details onToggle={e=>{if(e.target===e.currentTarget && e.currentTarget.open)void read();}}>
    <summary className="cursor-pointer">对照原稿和改稿</summary>
    <div className="grid grid-cols-2 gap-2">{pair.map(({label,version,image})=><figure key={label} className="min-w-0">
      {image?<a href={image.url} target="_blank" rel="noreferrer" aria-label={"查看"+label+"原图"}>
        <img src={image.url} alt={label} loading="lazy" className="aspect-square w-full rounded border border-border object-contain"/>
      </a>:<p className="text-muted-foreground">{busy?"正在读取归档图片…":"此版本的原图暂不可见。"}</p>}
      <figcaption>{label} · {version}</figcaption>
    </figure>)}</div>
    {error && <p role="status">{error}</p>}
    {pair.some(item=>!item.image) && <button type="button" className="underline" disabled={busy} onClick={()=>void read()}>重新读取归档版本</button>}
  </details>;
}
