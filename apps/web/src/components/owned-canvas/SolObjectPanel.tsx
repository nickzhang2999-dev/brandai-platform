"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SolCanvasTaskRequest, SolCanvasTaskView } from "@brandai/contracts";
import type { z } from "zod";
import { SolVisualReceiptDetails } from "./SolVisualReceiptDetails";

type Props={
  workspaceId:string;projectId:string;userId:string;readOnly:boolean;revision?:number;
  selectedIds:string[];frameId?:string;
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

export function SolObjectPanel({workspaceId,projectId,userId,readOnly,revision,selectedIds,frameId,prepare,refresh}:Props){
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
  const consentKey=JSON.stringify([workspaceId,projectId,userId,readOnly,revision,selectedIds,frameId]);
  const scopeVersion=useRef(0);
  const [retryBlocked,setRetryBlocked]=useState(false);

  useLayoutEffect(()=>{
    const version=scopeVersion.current;
    setVisual(false);
    if(pending.current?.inspect)setRetryBlocked(true);
    return ()=>{scopeVersion.current=version+1;};
  },[consentKey]);

  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const poll=async(id?:string)=>{
      try{
        const result=await canvasRequest(base+"?canvasTask="+(id??""),userId,undefined,controller.signal);
        if(controller.signal.aborted)return;
        if(!action.current){
          setRow(result);setLoaded(true);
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
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[base,userId,reload]);

  async function submit(){
    if(action.current || readOnly || active(row) || retryBlocked || (!pending.current && !message.trim()))return;
    action.current=true;setBusy(true);setError("");
    try{
      if(!pending.current){
        const before=scopeVersion.current;
        setVisual(false);
        const scope=await prepare();
        if(before!==scopeVersion.current || (visual && (revision!==scope.revision || frameId!==scope.frameId ||
          JSON.stringify(selectedIds)!==JSON.stringify(scope.selectedIds))))
          throw new Error(visual?"画布版本或选区已变化，请重新确认审稿范围。":"画布版本或选区已变化，请重新提交。");
        const inspect=frameId ? {scope:"rendered_frame",frameId} : {scope:"rendered_canvas"};
        pending.current=SolCanvasTaskRequest.parse({action:"plan-objects",mutationId:crypto.randomUUID(),
          revision:scope.revision,selectedIds:scope.selectedIds,message,...(visual && {inspect})});
      }
      const result=await canvasRequest(base,userId,pending.current);
      setRow(result);pending.current=undefined;setRetryBlocked(false);setMessage("");setReload(n=>n+1);
    }catch(cause){
      setError(messageOf(cause));
    }finally{action.current=false;setBusy(false);}
  }
  async function approve(){
    if(!row?.preview || action.current || readOnly)return;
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

  return <section aria-label="Sol 画布设计" className="min-h-0 flex-1 space-y-3 overflow-y-auto text-sm">
    <form className="space-y-2" onSubmit={event=>{event.preventDefault();void submit();}}>
      <p className="text-xs text-muted-foreground">{selectedIds.length? "已选 "+selectedIds.length+" 个对象":"从当前画布中查找对象"}</p>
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
        <button className={button} type="submit" disabled={!loaded || readOnly || busy || retryBlocked || active(row) || (!pending.current && !message.trim())}>
          {pending.current?"重试原提交":"准备画布操作"}</button>
        <button className={button} type="button" disabled={busy} onClick={()=>{setError("");setReload(n=>n+1);}}>读取任务</button>
        {!!pending.current && !busy && <button className={button} type="button" onClick={()=>{pending.current=undefined;setRetryBlocked(false);setReload(n=>n+1);}}>编辑需求</button>}
      </div>
    </form>
    {error && <p role="alert" className="text-xs">{error}</p>}
    {active(row) && <p role="status">Sol 正在检查画布…</p>}
    {row?.error && <p role="alert">{row.error}</p>}
    {row?.visual && <details><summary>视觉审稿 · 版本 {row.visual.revision}</summary>
      <ul className="space-y-1">{row.visual.evidence.map((value,index)=><li key={index}>{value}</li>)}</ul></details>}
    {row?.visualReceipt && <SolVisualReceiptDetails receipt={row.visualReceipt}/>}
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
      <button className={button} type="button" disabled={busy || readOnly || revision!==row.revision} onClick={()=>void approve()}>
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
