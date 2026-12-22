"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { InspirationBoardReference } from "@brandai/contracts";
import { dismissInspiration, inspirationDraft, readSolInspirationDraft } from "../../lib/sol-inspiration-handoff";

export function SolInspirationList({items}:{items:(InspirationBoardReference & {title?:string})[]}) {
  return <ol className="space-y-1.5 text-xs leading-5 [overflow-wrap:anywhere]" aria-label="指定灵感参考">
    {items.map((item,i)=><li key={JSON.stringify([item.libraryId,item.caseId,item.imageId])}>
      <strong>{i+1}. {item.title || item.caseId} · {item.aspect}</strong>
      <p className="text-muted-foreground">{item.libraryId} / {item.caseId} · 第 {item.revision} 版{item.imageId && " · 图片 "+item.imageId}</p>
      {item.note && <p>借鉴 {item.note}</p>}{item.avoid && <p>避免 {item.avoid}</p>}
    </li>)}
  </ol>;
}

// Explicit import only. The incoming draft cannot overwrite another project's
// text, inherit a previous approval, or submit when the canvas opens.
export function SolInspirationDraft(props:{
  id:string; userId:string; workspaceId:string; projectId:string; active:boolean; ready:boolean;
  selectionKey:string; hasProduct:boolean; blocked:boolean; hasDraft:boolean; methodsReady:boolean;
  insert:(text:string,references?:InspirationBoardReference[],researchId?:string,method?:boolean)=>boolean;
}) {
  const {id, workspaceId, projectId, userId} = props;
  const [preview,setPreview] = useState<ReturnType<typeof inspirationDraft>>();
  const method=!!preview && !preview.source && !preview.references;
  const [error,setError] = useState("");
  const [done,setDone] = useState(false);
  const [loading,setLoading] = useState(false);
  const latest = useRef(props);
  const controller = useRef<AbortController|null>(null);
  useLayoutEffect(()=>{latest.current=props;},[props]);
  useEffect(()=>{
    if (new URL(window.location.href).searchParams.get("inspiration") !== id) { setDone(true);return; }
    try {
      setPreview(inspirationDraft(id,{workspaceId,projectId,userId}));
    } catch {setError("灵感草稿已过期或账号、项目已切换，请回灵感页重新选择。");}
    return ()=>controller.current?.abort();
  },[id,userId,workspaceId,projectId]);
  function close() {
    controller.current?.abort();
    dismissInspiration(id);
    setDone(true);
  }
  async function insert() {
    if (loading || controller.current) return;
    const ctrl = new AbortController();
    controller.current=ctrl;
    setLoading(true);setError("");
    try {
      if(JSON.stringify(preview)!==JSON.stringify(inspirationDraft(id,{workspaceId,projectId,userId})))
        throw new Error("灵感草稿已变化。");
      const {text,references,researchId}=await readSolInspirationDraft(id,{workspaceId,projectId,userId},AbortSignal.any([ctrl.signal,AbortSignal.timeout(8000)]),props.methodsReady);
      const now=latest.current;
      if (ctrl.signal.aborted) return;
      if (new URL(window.location.href).searchParams.get("inspiration")!==id ||
        now.selectionKey!==props.selectionKey || now.methodsReady!==props.methodsReady ||
        !now.active || !now.ready || now.blocked || !now.hasProduct || now.hasDraft || !now.insert(text,references,researchId,method)) {
        setError("选区或草稿已变化，请核对后再填入。");return;
      }
      close();
    } catch {
      if (!ctrl.signal.aborted) setError("暂时无法核对这份灵感，请回灵感页检查案例和权限。");
    } finally { controller.current=null;setLoading(false); }
  }
  if (!props.active || done) return null;
  const hint = props.hasDraft ? "已保留原草稿。清空输入框或开新对话后可填入。"
    : !props.hasProduct ? "请先在画布上选择一张商品图。"
    : props.blocked ? "当前无法新建方案，请先核对任务状态及权限。"
    : "仅填入新对话，发送前可修改。";
  return <section aria-label="来自灵感页的草稿" className="space-y-2 rounded-2xl border border-border bg-card p-3 text-xs leading-5">
    <div className="flex items-center justify-between gap-2"><strong className="text-accent-deep">来自灵感页 · {method?"找设计方法":"参考案例"}</strong>
      <button type="button" onClick={close} className="text-muted-foreground hover:text-foreground">忽略</button></div>
    {preview && <>
      <p className="max-h-24 overflow-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{preview.question}</p>
      {preview.references && <SolInspirationList items={preview.references}/>}
      {preview.researchId && <p>已选择研究摘要。发送时会核对原回答的全部引用，仅用于文字讨论。</p>}
      {props.ready && method && !props.methodsReady && <p>此项目暂未开放 Omni 方法检索。可以只带入你的问题，让 Sol 独立构思。</p>}
      <p className="text-muted-foreground">{hint}</p>
      <button type="button" disabled={loading || !props.ready || props.hasDraft || !props.hasProduct || props.blocked}
        onClick={()=>void insert()} className="rounded-full bg-accent-soft px-3 py-1.5 font-medium text-accent-deep disabled:opacity-50">
        {loading?"核对中…":props.ready && method && !props.methodsReady?"仅填入问题":"填入设计方案"}</button>
    </>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}
