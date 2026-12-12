"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SolCanvasTaskRequest, SolCanvasTaskView, type StudioGenerationView } from "@brandai/contracts";
import type { z } from "zod";
import { useCanvasBrief } from "./useCanvasBrief";
import { SolCanvasDeliveries } from "./SolCanvasDeliveries";
import { SolVisualReceiptDetails } from "./SolVisualReceiptDetails";

type Props={
  workspaceId:string;projectId:string;userId:string;readOnly:boolean;revision?:number;
  selectedIds:string[];frameId?:string;
  source?:{briefId:string;goal?:string;revision?:number};activePanel?:boolean;
  onOpenBrief?:(briefId:string)=>void;
  generations?:z.infer<typeof StudioGenerationView>[];
  onOpenTask?:(requestId:string)=>void;
  prepare:()=>Promise<{revision:number;selectedIds:string[];frameId?:string}>;
  refresh:(revision:number)=>Promise<void>;
};
const active=(row:SolCanvasTaskView|null)=>row?.status==="PENDING" || row?.status==="RUNNING";
const button="rounded-full border border-border px-3 py-2 text-xs hover:bg-muted disabled:opacity-40";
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

export function SolObjectPanel({workspaceId,projectId,userId,readOnly,revision,selectedIds,frameId,prepare,refresh,source,activePanel=true,onOpenBrief,generations,onOpenTask}:Props){
  const base="/api/workspaces/"+encodeURIComponent(workspaceId)+"/projects/"+encodeURIComponent(projectId)+"/sol-poster-brief";
  const [row,setRow]=useState<SolCanvasTaskView|null>(null);
  const [message,setMessage]=useState("");
  const [visual,setVisual]=useState(false);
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
  const parentRevision=follow ? row?.execution?.revision??row?.revision : linked?.revision;
  const requery=requeryRevision!==undefined && requeryRevision===revision && !!parentTaskId;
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
    setVisual(false);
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
          if(linked && result?.status==="SUCCEEDED")setFollow(result.id);
          if(result && pending.current && result.mutationId===pending.current.mutationId){
            pending.current=undefined;
            setRetryBlocked(false);
            setVisual(false);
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
    if(action.current || !activePanel || outdated || (parentTaskId && sourceStale) || readOnly || active(row) || retryBlocked || (!pending.current && !message.trim()))return;
    action.current=true;setBusy(true);setError("");
    try{
      if(!pending.current){
        const before=scopeVersion.current;
        setVisual(false);
        const scope=await prepare();
        if(before!==scopeVersion.current || (visual && (revision!==scope.revision || frameId!==scope.frameId ||
          JSON.stringify(selectedIds)!==JSON.stringify(scope.selectedIds))))
          throw new Error(visual?"画布版本或选区已变化，请重新确认审稿范围。":"画布版本或选区已变化，请重新提交。");
        if(parentTaskId && (requery ? requeryRevision!==scope.revision : parentRevision!==undefined && parentRevision!==scope.revision))
          throw new Error("原任务版本已变化，请从当前画布重新查找对象。");
        const inspect=frameId ? {scope:"rendered_frame",frameId} : {scope:"rendered_canvas"};
        pending.current=SolCanvasTaskRequest.parse({action:"plan-objects",mutationId:crypto.randomUUID(),
          revision:scope.revision,selectedIds:scope.selectedIds,message,parentTaskId,candidateId,...(requery && {requery:true}),...(visual && {inspect})});
      }
      const result=await canvasRequest(base,userId,pending.current);
      pinned.current=result?.id;
      setRow(result);pending.current=undefined;setRetryBlocked(false);setMessage("");setFollow(undefined);
      setCandidateId(undefined);setLinked(undefined);setRequeryRevision(undefined);setReload(n=>n+1);
    }catch(cause){
      setError(messageOf(cause));
    }finally{action.current=false;setBusy(false);}
  }
  async function approve(){
    if(!row?.preview || action.current || !activePanel || pending.current || readOnly)return;
    action.current=true;setBusy(true);setError("");
    try{
      const before=scopeVersion.current;
      const scope=await prepare();
      if(before!==scopeVersion.current || scope.revision!==row.revision)
        throw new Error("画布版本或选区已变化，请重新预演。");
      const result=await canvasRequest(base,userId,{action:"approve-objects",id:row.id,previewId:row.preview.previewId});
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
    if(row?.status==="SUCCEEDED")setFollow(row.id);
    setRequeryRevision(revision);setCandidateId(undefined);setError("");setVisual(false);
    if(!message.trim() || message==="按原要求修改我指定的对象。")setMessage("按原目标在当前版本重新查找对象，遇到同名对象先让我选择。");
  }
  function detach(){
    setRequeryRevision(undefined);
    setFollow(undefined);setCandidateId(undefined);setLinked(undefined);setError("");setVisual(false);
  }
  const frozen=busy || readOnly || !!pending.current;
  const currentRevision=row?.execution?.revision??row?.revision;
  const priorRevision=parentTaskId ? parentRevision : row?.status==="SUCCEEDED"?currentRevision:undefined;

  return <section aria-label="Sol 画布设计" className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
    <form className="space-y-2" onSubmit={event=>{event.preventDefault();void submit();}}>
      <p className="text-xs text-muted-foreground">{selectedIds.length? "已选 "+selectedIds.length+" 个对象":"从当前画布中查找对象"}</p>
      {!!selectedIds.length && <p className="text-xs text-muted-foreground">选中同一商品图和文字可沿用该商品的设计经验。多个商品请分开选。</p>}
      {parentTaskId && <div className="space-y-1 rounded-lg bg-muted p-2 text-xs" aria-label="本次续作">
        <p className="font-medium">继续{follow?"画布任务":"原对话"} · 版本 {parentRevision}</p>
        <p className="break-words">{row?.goal??linked?.goal??row?.message}</p>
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
      {row?.status==="SUCCEEDED" && !pending.current && !sourceStale && <div className="space-y-2 text-xs">
        {row.question && <p className="font-medium">Sol 待确认 · {row.question}</p>}
        {currentRevision===revision ? <>
          {row.question && !!row.candidates?.length && <ol className="space-y-1" aria-label="上次查找的对象">
            {row.candidates.map((item,i)=><li key={item.id}>
              <button type="button" className="w-full break-words rounded border p-2 text-left aria-pressed:border-primary"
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
      <label className="block">
        <span className="sr-only">画布设计要求</span>
        <textarea className="w-full rounded-xl border border-border bg-background p-2" rows={3} maxLength={600}
          placeholder="例如，把标题加粗，并把两张商品图移到同一水平线"
          disabled={busy || readOnly || !!pending.current} value={message} onChange={event=>setMessage(event.target.value)}/>
      </label>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={visual}
        disabled={busy || readOnly || revision===undefined || !!pending.current} onChange={event=>setVisual(event.currentTarget.checked)}/>
        允许一次{frameId?"所选画框":"整张画布"}视觉审稿</label>
      {pending.current?.inspect && !busy && <p className="text-xs" role="status">{retryBlocked
        ? "选区或版本已变化，请先读取原任务，或编辑需求后重新确认审稿范围。"
        : "原提交包含一次视觉审稿。请先读取任务，重试会沿用原提交编号和审稿范围。"}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} type="submit" disabled={!loaded || !activePanel || outdated || (!!parentTaskId && sourceStale) || readOnly || busy || retryBlocked || active(row) || (!pending.current && !message.trim())}>
          {pending.current?"重试原提交":"准备画布操作"}</button>
        <button className={button} type="button" disabled={busy} onClick={()=>{setError("");setReload(n=>n+1);}}>读取任务</button>
        {!!pending.current && !busy && <button className={button} type="button" onClick={()=>{pending.current=undefined;setRetryBlocked(false);setReload(n=>n+1);}}>编辑需求</button>}
      </div>
    </form>
    {error && <p role="alert" className="text-xs">{error}</p>}
    {active(row) && <p role="status">Sol 正在检查画布…</p>}
    {row?.error && <p role="alert">{row.error}</p>}
    {row?.trace && <details className="text-xs"><summary>本轮依据与工具记录</summary>
      <p>已加载技能 · {row.trace.skills.join("、")}</p>
      <p>工具记录 · {row.trace.toolReads.join("、") || "无"}</p>
      <p>已检索到的确认经验 · {row.memoryCount??0} 条</p>
      <p className="text-muted-foreground">技能库版本 {row.trace.libraryRevision.slice(0,12)} · 是否采用以实际保存结果为准</p>
    </details>}
    {row?.visual && <details><summary>视觉审稿 · 版本 {row.visual.revision}</summary>
      <ul className="space-y-1">{row.visual.evidence.map((value,index)=><li key={index}>{value}</li>)}</ul></details>}
    {row?.visualReceipt && <SolVisualReceiptDetails receipt={row.visualReceipt}/>}
    {row?.message && !parentTaskId && <p className="break-words text-xs text-muted-foreground">上次需求 · {row.message}</p>}
    {row?.recommendation && <p className="whitespace-pre-wrap">{row.recommendation}</p>}
    {row?.preview && !row.execution && <section className="space-y-2 rounded-xl border border-border p-3" aria-label="预演影响对象">
      <p className="font-medium">预演 · {row.preview.changes.length} 个对象</p>
      {row.preview.changes.map(({before,after})=><div key={after.id} className="break-words border-b border-border pb-2 text-xs">
        <p className="font-medium">{before.label} · {before.id}</p>
        <ul className="space-y-1">{changes(before,after).map(field=><li key={field.field}>{field.label}　{field.from} → {field.to}</li>)}</ul>
        {row.preview!.operations.filter(op=>op.id===after.id && op.action==="text").at(-1) &&
          <details><summary>查看完整拟写文字</summary>
            <p className="whitespace-pre-wrap">{row.preview!.operations.filter(op=>op.action==="text").filter(op=>op.id===after.id).at(-1)?.value}</p>
          </details>}
      </div>)}
      {revision!==undefined && revision!==row.revision && <p className="text-xs">画布版本已更新，请重新预演。</p>}
      <button className={button} type="button" disabled={frozen || sourceStale || !activePanel || revision!==row.revision} onClick={()=>void approve()}>
        确认并保存 {row.preview.changes.length} 个对象</button>
    </section>}
    {row?.execution && <section aria-label="已保存对象" className="space-y-2 text-xs">
      <p role="status">已回读版本 {row.execution.revision} · {row.execution.objects.length} 个对象</p>
      <ul>{row.execution.objects.map(item=><li key={item.id}>{item.label} · {item.id}</li>)}</ul>
      {revision!==undefined && revision<row.execution.revision && <button className={button} disabled={busy}
        onClick={()=>void refresh(row.execution!.revision).catch(cause=>setError(messageOf(cause)))}>同步画布</button>}
    </section>}
  </section>;
}
