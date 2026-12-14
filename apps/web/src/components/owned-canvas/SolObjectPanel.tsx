"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, CircleCheck, Eye, Focus, LoaderCircle, RefreshCw, Scan, Sparkles } from "lucide-react";
import { resolveCanvasEdit, type SolCanvasConstraints, SolCanvasTaskRequest, SolCanvasTaskView, type StudioGenerationView } from "@brandai/contracts";
import type { z } from "zod";
import { useCanvasBrief } from "./useCanvasBrief";
import type { OwnedCanvasDocument } from "../../lib/owned-canvas-model";
import { compareSolProofs } from "./sol-proof-scenes";
import { SolCompareButton } from "./SolProofDesk";
import { SolCanvasDeliveries } from "./SolCanvasDeliveries";
import { SolVisualReceiptDetails } from "./SolVisualReceiptDetails";

type Props={
  workspaceId:string;projectId:string;userId:string;readOnly:boolean;revision?:number;
  selectedIds:string[];frameId?:string;
  savedDocument?:OwnedCanvasDocument|null;
  source?:{briefId:string;goal?:string;revision?:number};activePanel?:boolean;
  onOpenBrief?:(briefId:string)=>void;
  generations?:z.infer<typeof StudioGenerationView>[];
  onOpenTask?:(requestId:string)=>void;
  prepare:()=>Promise<{revision:number;selectedIds:string[];frameId?:string}>;
  refresh:(revision:number)=>Promise<void>;
};
const active=(row:SolCanvasTaskView|null)=>row?.status==="PENDING" || row?.status==="RUNNING";
const button="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-xs font-medium transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";
const primary="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-accent-deep disabled:cursor-not-allowed disabled:opacity-50";
const starters=[
  ["梳理层级","帮我检查标题、副标题和商品的视觉层级，先给出调整建议。"],
  ["优化间距","找出同组元素间距不一致的地方，保持尺寸，预演调整后的排版。"],
  ["查找标题","找出画布中所有主标题并列出它们的位置，先不修改。"],
] as const;
const messageOf=(error:unknown)=>error instanceof Error?error.message:"无法读取画布任务。";
const position=(n:number)=>Math.round(n*10)/10;
type ObjectReadback=NonNullable<SolCanvasTaskView["execution"]>["objects"][number];

function changes(before:ObjectReadback,after:ObjectReadback){
  const fields: [keyof ObjectReadback,string][]=[
    ["x","横坐标"],["y","纵坐标"],["width","宽"],["height","高"],["degrees","旋转角度"],
    ["opacity","不透明度"],["size","字号"],["align","对齐"],["weight","字重"],["color","颜色"],["text","文字"],
  ];
  const display=(field:keyof ObjectReadback,value:string|number|undefined)=>{
    if(value===undefined)return "默认";
    if(typeof value!=="number")return value || "空";
    if(field==="degrees")return String(value)+"°";
    return field==="opacity"?`${Math.round(value*10_000)/100}%`:position(value);
  };
  return fields.filter(([field])=>before[field]!==after[field])
    .map(([field,label])=>({field,label,from:display(field,before[field]),to:display(field,after[field])}));
}

async function canvasRequest(endpoint:string,userId:string,body?:object,signal?:AbortSignal){
  const response=await fetch(endpoint,{method:body?"POST":"GET",cache:"no-store",
    headers:{"Content-Type":"application/json","X-Novart-User":userId},
    ...(body && {body:JSON.stringify(body)}),signal:AbortSignal.any([AbortSignal.timeout(15000),...(signal?[signal]:[])])});
  const result=await response.json();
  if(!response.ok)throw new Error(typeof result?.error==="string"?result.error:"画布任务请求未完成。");
  return SolCanvasTaskView.nullable().parse(result);
}

export function SolObjectPanel({workspaceId,projectId,userId,readOnly,revision,savedDocument,selectedIds,frameId,prepare,refresh,source,activePanel=true,onOpenBrief,generations,onOpenTask}:Props){
  const base="/api/workspaces/"+encodeURIComponent(workspaceId)+"/projects/"+encodeURIComponent(projectId)+"/sol-poster-brief";
  const [row,setRow]=useState<SolCanvasTaskView|null>(null);
  const [message,setMessage]=useState("");
  const composer=useRef<HTMLTextAreaElement>(null);
  const [visual,setVisual]=useState(false);
  const [constraints,setConstraints]=useState<SolCanvasConstraints>();
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState("");
  const [reload,setReload]=useState(0);
  const action=useRef(false);
  const pending=useRef<z.infer<typeof SolCanvasTaskRequest>|undefined>(undefined);
  const [linked,setLinked]=useState<Props["source"]>();
  const [follow,setFollow]=useState<string>();
  const [candidateId,setCandidateId]=useState<string>();
  const [requeryRevision,setRequeryRevision]=useState<number>();
  const pinned=useRef<string|undefined>(undefined);
  const parentTaskId=follow??linked?.briefId;
  const sourceBriefId=linked?.briefId??row?.sourceBriefId;
  const origin=useCanvasBrief(base,userId,activePanel?sourceBriefId:undefined,reload);
  const receipt=origin?.receipt;
  const sourceStale=!!(receipt?.withdrawnAt || receipt?.sessionStopped || receipt?.references?.stale || receipt?.memoryStale);
  // Compare native values once per saved revision. Rendering still waits for an explicit request.
  const proposal=activePanel && !sourceStale && !row?.execution && row?.revision===revision ? row?.preview : undefined;
  const comparison=useMemo(()=>{
    if(!savedDocument || !proposal)return;
    try{return compareSolProofs(savedDocument,proposal);}catch{return undefined;}
  },[savedDocument,proposal]);
  const mismatch=!!(proposal && savedDocument && !comparison);
  const cannotApprove=mismatch || savedDocument===null || sourceStale || !proposal;
  const parentRevision=follow ? row?.execution?.revision??row?.revision : linked?.revision;
  const requery=requeryRevision!==undefined && requeryRevision===revision && !!parentTaskId;
  const prior=follow && row?.id===follow && !row.execution && (row.question || requery) ? row.editIntent : undefined;
  const edit=resolveCanvasEdit({message,selectedIds,candidateId,constraints},prior);
  const goals=edit?.goals;
  const outdated=!requery && !!parentTaskId && parentRevision!==undefined && revision!==parentRevision;
  const consentKey=JSON.stringify([workspaceId,projectId,userId,readOnly,revision,selectedIds,frameId,activePanel,parentTaskId,candidateId,requery]);
  const scopeVersion=useRef(0);
  const [retryBlocked,setRetryBlocked]=useState(false);

  useLayoutEffect(()=>{
    if(!source)return;
    if(action.current || pending.current){
      setError("请先核对上次提交，再从原对话进入画布。");return;
    }
    pinned.current=undefined;setRequeryRevision(undefined);
    setRow(null);setLoaded(false);setError("");setLinked(source);setFollow(undefined);setCandidateId(undefined);
  },[source]);

  useLayoutEffect(()=>{
    const version=scopeVersion.current;
    setConstraints(undefined);setVisual(false);
    if(pending.current)setRetryBlocked(true);
    return ()=>{scopeVersion.current=version+1;};
  },[consentKey]);

  useEffect(()=>{
    if(!activePanel)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const poll=async(id?:string)=>{
      try{
        const params=new URLSearchParams({canvasTask:id??""});
        if(linked)params.set("canvasBrief",linked.briefId);
        if(pending.current && !id)params.set("canvasMutation",pending.current.mutationId);
        const result=await canvasRequest(base+"?"+params,userId,undefined,controller.signal);
        if(controller.signal.aborted)return;
        if(!action.current){
          setLoaded(true);
          if(!result && pending.current){setError("尚未找到这次提交，请保留原编号核对。");return;}
          if(result && linked && result.sourceBriefId!==linked.briefId)throw new Error("任务归属已变化，请刷新。");
          if(!result && id)throw new Error("这项任务已不可用，请刷新。");
          setRow(result);
          if(result)pinned.current=result.id;
          if(linked && result && (result.status==="SUCCEEDED" || (result.recoveredFrom && result.execution)))setFollow(result.id);
          if(result && pending.current && result.mutationId===pending.current.mutationId){
            pending.current=undefined;
            setRetryBlocked(false);
            setConstraints(undefined);setVisual(false);
            setMessage("");
          }
        }
        if(active(result))timer=setTimeout(()=>void poll(result!.id),1500);
      }catch(cause){
        if(!controller.signal.aborted){setError(messageOf(cause));setLoaded(true);}
      }
    };
    void poll(pending.current?undefined:pinned.current);
    return ()=>{controller.abort();clearTimeout(timer);};
  },[base,userId,reload,linked,activePanel]);

  async function submit(){
    if(!edit || action.current || !activePanel || outdated || (parentTaskId && sourceStale) || readOnly || active(row) || retryBlocked || (!pending.current && !message.trim()))return;
    action.current=true;setBusy(true);setError("");
    try{
      if(!pending.current){
        const before=scopeVersion.current;
        setVisual(false);
        const scope=await prepare();
        if(before!==scopeVersion.current || ((visual || goals) && (revision!==scope.revision || frameId!==scope.frameId ||
          JSON.stringify(selectedIds)!==JSON.stringify(scope.selectedIds))))
          throw new Error(visual?"画布版本或选区已变化，请重新确认审稿范围。":"画布版本或选区已变化，请重新提交。");
        if(parentTaskId && (requery ? requeryRevision!==scope.revision : parentRevision!==undefined && parentRevision!==scope.revision))
          throw new Error("原任务版本已变化，请从当前画布重新查找对象。");
        const inspect=frameId ? {scope:"rendered_frame",frameId} : {scope:"rendered_canvas"};
        pending.current=SolCanvasTaskRequest.parse({action:"plan-objects",mutationId:crypto.randomUUID(),
          revision:scope.revision,selectedIds:scope.selectedIds,message,parentTaskId,candidateId,constraints,...(requery && {requery:true}),...(visual && {inspect})});
      }
      const result=await canvasRequest(base,userId,pending.current);
      pinned.current=result?.id;
      setRow(result);pending.current=undefined;setRetryBlocked(false);setConstraints(undefined);setMessage("");setFollow(undefined);
      setCandidateId(undefined);setLinked(undefined);setRequeryRevision(undefined);setReload(n=>n+1);
    }catch(cause){
      setError(messageOf(cause));
    }finally{action.current=false;setBusy(false);}
  }
  async function reviewPreview(actionName:"approve-objects"|"recover-objects"){
    const previewId=actionName==="recover-objects"?row?.recoverablePreviewId:row?.preview?.previewId;
    if(!row || !previewId || action.current || !activePanel || pending.current || readOnly)return;
    if(actionName==="approve-objects" && cannotApprove)return;
    action.current=true;setBusy(true);setError("");
    try{
      const before=scopeVersion.current;
      const scope=await prepare();
      if(before!==scopeVersion.current || scope.revision!==row.revision)
        throw new Error("画布版本或选区已变化，请重新预演。");
      const result=await canvasRequest(base,userId,{action:actionName,id:row.id,previewId});
      setRow(result);
      if(result?.execution && result.execution.revision!==scope.revision)await refresh(result.execution.revision);
    }catch(cause){setError(messageOf(cause));}
    finally{action.current=false;setBusy(false);}
  }

  function continueFrom(task:SolCanvasTaskView,id?:string){
    setFollow(task.id);setCandidateId(id);setError("");
    if(id && !message.trim())setMessage("按原要求修改我指定的对象。");
  }
  function requeryObjects(){
    if(row && canContinue)setFollow(row.id);
    setRequeryRevision(revision);setCandidateId(undefined);setError("");setVisual(false);
    if(!message.trim() || message==="按原要求修改我指定的对象。")setMessage("按原目标在当前版本重新查找对象，遇到同名对象先让我选择。");
  }
  function detach(){
    setRequeryRevision(undefined);
    setFollow(undefined);setCandidateId(undefined);setLinked(undefined);setError("");setVisual(false);
  }
  const inferred=resolveCanvasEdit({message,selectedIds,candidateId},prior)?.goals;
  const limits=[["degrees","角度归零"],["keepSize","保持尺寸"],["keepCenter","保持中心"],["onlyTargets","只改指定对象"]] as const;
  const frozen=busy || readOnly || !!pending.current;
  const currentRevision=row?.execution?.revision??row?.revision;
  const canContinue=row?.status==="SUCCEEDED" || !!(row?.recoveredFrom && row.execution);
  const priorRevision=parentTaskId ? parentRevision : canContinue?currentRevision:undefined;

  const working=active(row) || busy;
  const empty=loaded && !row && !sourceBriefId && !pending.current && !error;
  return <section aria-label="Sol 画布设计" data-sol-object-panel="" className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain pb-3 text-sm leading-relaxed [overflow-wrap:anywhere] [&_summary]:cursor-pointer">
    <div className="flex items-center gap-2.5">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-deep">
        {working ? <LoaderCircle aria-hidden size={18} className="motion-safe:animate-spin"/> : <Sparkles aria-hidden size={18}/>}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="font-semibold text-foreground">Sol 画布助手</h3>
        <p className="text-xs text-muted-foreground">{readOnly ? "仅查看" : revision===undefined ? "等待读取画布" : "画布版本 "+revision}</p>
      </div>
      <button className="inline-flex min-h-9 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
        type="button" disabled={busy} onClick={()=>{setError("");setReload(n=>n+1);}}>
        <RefreshCw size={13} aria-hidden/>读取任务
      </button>
    </div>
    {error && <p role="alert" className="rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">{error}</p>}
    {active(row) && <p className="rounded-xl bg-accent-soft p-3 text-xs text-accent-deep" role="status">Sol 正在检查画布…</p>}
    {row?.error && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-xs text-destructive">{row.recoveredFrom?"原会话中断 · ":""}{row.error}</p>}
    {empty && !readOnly && <div className="space-y-1 pt-3">
      <p className="text-base font-semibold">想先调整哪里？</p>
      <p className="text-xs leading-5 text-muted-foreground">直接描述目标，或在画布上选中对象。Sol 会先展示改动，等你确认后再保存。</p>
    </div>}
      {parentTaskId && <div className="space-y-1.5 rounded-xl border border-border bg-background p-3 text-xs leading-5" aria-label="本次续作">
        <p className="font-medium">继续{follow?"画布任务":"原对话"} · 版本 {parentRevision}</p>
        <p className="break-words">{row?.goal??linked?.goal??row?.message}</p>
        {prior && prior.message!==row?.goal && <p className="break-words">改稿要求 · {prior.message}</p>}
        {!edit && <p role="alert">选区或角度与原要求冲突。请核对选择，或解除关联后重新提交。</p>}
        {candidateId && <p>已指定 {row?.candidates?.find(item=>item.id===candidateId)?.label} · {candidateId}</p>}
        {requery && <p role="status">沿用原目标，在版本 {revision} 重新查找。旧候选和审批已失效。</p>}
        {outdated && <p role="status">画布已更新，旧候选和审批已失效。</p>}
        <button type="button" className="underline" disabled={frozen} onClick={detach}>解除关联，开始新任务</button>
      </div>}
      {!requery && revision!==undefined && priorRevision!==undefined && revision>priorRevision &&
        <button type="button" className={button} disabled={frozen} onClick={requeryObjects}>沿用目标，在新版本重新查找</button>}
      {sourceBriefId && onOpenBrief && <button type="button" className="text-xs underline" disabled={busy}
        onClick={()=>onOpenBrief(sourceBriefId)}>查看原对话</button>}
      {origin?.error && <p className="text-xs" role="status">{origin.error}</p>}
      {sourceStale && <p className="text-xs" role="status">原对话已结束或依据已失效。请开始新任务。</p>}
      {receipt && generations && onOpenTask && <SolCanvasDeliveries brief={receipt} generations={generations} onOpenTask={onOpenTask}/>}
      {row && canContinue && !pending.current && !sourceStale && <div className="space-y-2 text-xs">
        {row.question && <p className="font-semibold text-accent-deep">Sol 待确认 · {row.question}</p>}
        {currentRevision===revision ? <>
          {row.question && !!row.candidates?.length && <ol className="space-y-1" aria-label="上次查找的对象">
            {row.candidates.map((item,i)=><li key={item.id}>
              <button type="button" className="w-full break-words rounded-xl border border-border bg-card p-3 text-left leading-5 hover:bg-muted aria-pressed:border-primary aria-pressed:bg-accent-soft"
                disabled={frozen} aria-pressed={candidateId===item.id} onClick={()=>continueFrom(row,item.id)}>
                {i+1}. {item.label} · {item.id}
                {item.x!==undefined && item.y!==undefined && <span className="block text-muted-foreground">
                  {item.frameId?"画框 "+item.frameId:"父级 "+item.parentId} · 位置 ({position(item.x)}, {position(item.y)})
                </span>}
              </button>
            </li>)}
          </ol>}
          {!follow && <button type="button" className={button} disabled={frozen} onClick={()=>continueFrom(row)}>
            {row.question?"回答上次问题":"继续这项画布任务"}</button>}
        </> : row.question && <p>画布已更新，旧候选已失效。请按当前版本重新查找。</p>}
      </div>}
    {row?.recoverablePreviewId && <section className="space-y-2 rounded-xl border border-primary/20 bg-accent-soft p-3 text-xs leading-5" aria-label="找回预演">
      <p>已保留上次有效的画布操作。重新核对不会调用模型或修改画布。</p>
      {revision!==row.revision ? <p>画布版本已变化，请重新预演。</p> :
        <button type="button" className={button} disabled={frozen || sourceStale || !activePanel}
          onClick={()=>void reviewPreview("recover-objects")}>重新核对并找回预演</button>}
    </section>}
    {row?.recoveredFrom && !row.execution && <p role="status">已重新核对工具预演。请检查下面的实际改动，确认后才会保存。</p>}
    {row?.message && !parentTaskId && <p className="break-words text-xs text-muted-foreground">上次需求 · {row.message}</p>}
    {row?.recommendation && <p className="whitespace-pre-wrap text-[13px] leading-6">{row.recommendation}</p>}
    {row?.preview && !row.execution && <section className="space-y-3 rounded-2xl border border-primary/30 bg-card p-3" aria-label="预演影响对象">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">预演 · {row.preview.changes.length} 个对象</p>
        <span className="rounded-md bg-accent-soft px-2 py-1 text-xs text-accent-deep">尚未保存</span>
      </div>
      {row.preview.changes.map(({before,after})=><div key={after.id} className="space-y-1.5 break-words border-b border-border pb-3 text-xs leading-5">
        <p className="font-medium">{before.label} · {before.id}</p>
        <ul className="space-y-1 tabular-nums">{changes(before,after).map(field=><li key={field.field}>
          <span className="text-muted-foreground">{field.label}　{field.from}</span> → <strong className="font-medium text-accent-deep">{field.to}</strong>
        </li>)}</ul>
        {row.preview!.operations.filter(op=>op.id===after.id && op.action==="text").at(-1) &&
          <details><summary>查看完整拟写文字</summary>
            <p className="whitespace-pre-wrap">{row.preview!.operations.filter(op=>op.action==="text").filter(op=>op.id===after.id).at(-1)?.value}</p>
          </details>}
      </div>)}
      {activePanel && !sourceStale && savedDocument && revision===row.revision &&
        <SolCompareButton key={row.preview.previewId} doc={savedDocument} comparison={comparison}/>}
      {mismatch && <p className="text-xs" role="status">画布与预演记录不一致，已暂停确认。请重新预演。</p>}
      {revision!==undefined && revision!==row.revision && <p className="text-xs">画布版本已更新，请重新预演。</p>}
      <button className={primary+" w-full"} type="button" disabled={frozen || cannotApprove} onClick={()=>void reviewPreview("approve-objects")}>
        确认并保存 {row.preview.changes.length} 个对象</button>
    </section>}
    {row?.execution && <section aria-label="已保存对象" className="space-y-2 rounded-xl border border-success/25 bg-success/5 p-3 text-xs leading-5">
      <p role="status" className="flex items-center gap-1.5 font-semibold"><CircleCheck aria-hidden className="shrink-0 text-success" size={15}/>已回读版本 {row.execution.revision} · {row.execution.objects.length} 个对象</p>
      <ul>{row.execution.objects.map(item=><li key={item.id}>{item.label} · {item.id}</li>)}</ul>
      {revision!==undefined && revision<row.execution.revision && <button className={button} disabled={busy}
        onClick={()=>void refresh(row.execution!.revision).catch(cause=>setError(messageOf(cause)))}>同步画布</button>}
    </section>}
    {row?.trace && <details className="space-y-1 text-xs leading-5 text-muted-foreground"><summary>本轮依据与工具记录</summary>
      <p>已加载技能 · {row.trace.skills.join("、")}</p>
      <p>工具记录 · {row.trace.toolReads.join("、") || "无"}</p>
      <p>已检索到的确认经验 · {row.memoryCount??0} 条</p>
      <p className="text-muted-foreground">技能库版本 {row.trace.libraryRevision.slice(0,12)} · 是否采用以实际保存结果为准</p>
    </details>}
    {row?.visual && <details className="space-y-1 text-xs"><summary>视觉审稿 · 版本 {row.visual.revision}</summary>
      <ul className="space-y-1">{row.visual.evidence.map((value,index)=><li key={index}>{value}</li>)}</ul></details>}
    {row?.visualReceipt && <SolVisualReceiptDetails receipt={row.visualReceipt}/>}
    <form className="space-y-3" onSubmit={event=>{event.preventDefault();void submit();}}>
      <div className="rounded-2xl border border-border bg-card p-3 transition-colors focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/10">
        <div className="mb-2 flex items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1.5 font-medium text-accent-deep">
            {selectedIds.length ? <Focus aria-hidden size={14}/> : <Scan aria-hidden size={14}/>}
            {selectedIds.length ? "已选 "+selectedIds.length+" 个对象" : "从当前画布中查找对象"}
          </span>
          <span aria-hidden className="tabular-nums text-muted-foreground">{message.length}/600</span>
        </div>
        <label className="block">
          <span className="sr-only">画布设计要求</span>
          <textarea ref={composer} className="block min-h-20 w-full resize-y bg-transparent text-[13px] leading-6 outline-none placeholder:text-muted-foreground" rows={3} maxLength={600}
            placeholder="例如，把标题加粗，并把两张商品图移到同一水平线"
            disabled={busy || readOnly || !!pending.current} value={message} onChange={event=>setMessage(event.target.value)}/>
        </label>
        {empty && !frozen && !message && <div role="group" aria-label="起步建议" className="mt-1 flex flex-wrap gap-1.5">
          {starters.map(([name,text])=><button key={name} type="button" title={text}
            className="rounded-lg bg-muted px-2 py-1.5 text-xs hover:bg-accent-soft hover:text-accent-deep"
            onClick={()=>{setMessage(text);composer.current?.focus();}}>{name}</button>)}
        </div>}
      </div>
      {(candidateId || !!selectedIds.length) && <fieldset className="space-y-2 text-xs leading-5" disabled={frozen}>
        <legend className="font-medium">保存时核对{candidateId?"指定对象":"选中对象"}</legend>
        <div className="flex flex-wrap gap-1">{limits.map(([key,label])=>{
          const active=goals?.[key]!==undefined;
          const required=inferred?.[key]!==undefined;
          return <button key={key} type="button" aria-pressed={active} disabled={required}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 hover:bg-muted aria-pressed:border-primary/40 aria-pressed:bg-accent-soft aria-pressed:text-accent-deep disabled:cursor-not-allowed"
            onClick={()=>{
              const next={...constraints};
              if(active)delete next[key];
              else if(key==="degrees")next.degrees=0;
              else next[key]=true;
              setConstraints(Object.keys(next).length?next:undefined);
            }}>{active && <Check aria-hidden size={12}/>}{key==="degrees" && goals?.degrees ? "最终角度 "+goals.degrees+"°" : label}</button>;
        })}</div>
        {goals && <p className="text-muted-foreground">要求中已明确的限制会自动勾选。无法满足时不会生成可保存的预演。</p>}
      </fieldset>}
      {!!selectedIds.length && <p className="text-xs leading-5 text-muted-foreground">选中同一商品图和文字可沿用该商品的设计经验。多个商品请分开选。</p>}
      <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-xl bg-background px-2.5 py-2 text-xs">
        <input className="accent-primary" type="checkbox" checked={visual}
          disabled={busy || readOnly || revision===undefined || !!pending.current} onChange={event=>setVisual(event.currentTarget.checked)}/>
        允许一次{frameId?"所选画框":"整张画布"}视觉审稿
        <Eye aria-hidden size={15} className="ml-auto shrink-0 text-muted-foreground"/>
      </label>
      {pending.current?.inspect && !busy && <p className="text-xs" role="status">{retryBlocked
        ? "选区或版本已变化，请先读取原任务，或编辑需求后重新确认审稿范围。"
        : "原提交包含一次视觉审稿。请先读取任务，重试会沿用原提交编号和审稿范围。"}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={primary+" flex-1"} type="submit" disabled={!edit || !loaded || !activePanel || outdated || (!!parentTaskId && sourceStale) || readOnly || busy || retryBlocked || active(row) || (!pending.current && !message.trim())}>
          {pending.current?"重试原提交":"准备画布操作"}<ArrowUp aria-hidden size={15}/></button>
        {!!pending.current && !busy && <button className={button} type="button" onClick={()=>{pending.current=undefined;setRetryBlocked(false);setReload(n=>n+1);}}>编辑需求</button>}
      </div>
    </form>
  </section>;
}
