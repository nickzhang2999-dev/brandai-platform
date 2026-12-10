"use client";

import {useEffect,useRef,useState} from "react";
import { SolMemoryCategory, SolMemoryEntry, type SolMemoryProduct, type SolPosterReceipt } from "@brandai/contracts";
import {describeLayout,type MeasuredLayout} from "../../lib/sol-memory-layout";
type Lookup = NonNullable<SolPosterReceipt["memoryEvidence"]>[number];

function scopedMemoryUrl(endpoint:string, product?:SolMemoryProduct) {
  return product ? endpoint + "?" + new URLSearchParams(product) : endpoint;
}

function MemorySource({endpoint,userId,entry,product,measured}:{endpoint:string;userId:string;entry:Lookup;product?:SolMemoryProduct;measured?:MeasuredLayout|null}) {
  const [side,setSide]=useState<"left"|"right"|undefined>();
  const [text,setText]=useState("正在核对这版经验…");
  useEffect(()=>{
    let active:AbortController|undefined;
    async function read() {
      active?.abort();
      setText("正在核对这版经验…");setSide(undefined);
      if(document.visibilityState==="hidden")return;
      const controller=new AbortController();
      active=controller;
      try {
        const response=await fetch(endpoint,{headers:{"X-Novart-User":userId},cache:"no-store",
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)])});
        if(controller.signal.aborted)return;
        if(response.status===401 || response.status===403) {
          setText("当前账号无权查看这条经验。"); return;
        }
        if(response.status===404) {
          setText("当前项目的设计记忆不可访问。"); return;
        }
        if(!response.ok)throw Error();
        const rows=SolMemoryEntry.array().parse(await response.json());
        if(controller.signal.aborted)return;
        const match=rows.find(row=>row.id===entry.id && row.version===entry.version);
        if(match){setText(match.note);setSide(match.layoutSide);}
        else if(rows.some(row=>row.previousId===entry.id || row.id===entry.id))
          setText("这条经验已有其他版本，本轮查到的版本已无法查看。");
        else setText("这版经验已撤回或在当前项目不可见。");
      } catch {
        if(!controller.signal.aborted)setText("暂时无法核对这版经验，请收起后重新查看。");
      }
    }
    void read();
    document.addEventListener("visibilitychange",read);
    return ()=>{active?.abort();document.removeEventListener("visibilitychange",read);};
  },[endpoint,userId,entry.id,entry.version]);
  return <p role="status" className="whitespace-pre-wrap">{text}{side && <span className="block">{describeLayout(side,product,measured)}</span>}</p>;
}

export function SolMemoryEvidence({entries,endpoint,userId,product,measured}:{entries:Lookup[];endpoint:string;userId:string;product?:SolMemoryProduct;measured?:MeasuredLayout|null}) {
  const [selected,setSelected]=useState<string|null>(null);
  return <details onToggle={event=>{if(!event.currentTarget.open)setSelected(null);}}>
    <summary>本轮查到的设计经验</summary>
    <ol>{entries.map((entry,index)=>{
      const key=entry.id+"/"+entry.version,open=selected===key;
      return <li key={key}>
        {entry.category} · {entry.source} · 第 {entry.version} 版 · <time dateTime={entry.confirmedAt}>{new Date(entry.confirmedAt).toLocaleDateString("zh-CN")}</time>{" "}
        <button type="button" className="underline" aria-expanded={open} onClick={()=>setSelected(open?null:key)}>
          {open?"收起":"查看"}第 {index+1} 条经验原文</button>
        {open && <MemorySource endpoint={scopedMemoryUrl(endpoint,product)} userId={userId} entry={entry} product={product} measured={measured}/>}
      </li>;
    })}</ol>
  </details>;
}

type Props={endpoint:string;userId:string;readOnly:boolean;proposal?:string;product?:SolMemoryProduct;onUse:(note:string)=>void;onChanged:()=>void};
export function SolDesignMemory(props:Props){
  const endpoint=scopedMemoryUrl(props.endpoint,props.product);
  return <ScopedDesignMemory key={JSON.stringify([endpoint,props.userId])} {...props} endpoint={endpoint}/>;
}
function ScopedDesignMemory({endpoint,userId,readOnly,proposal,product,onUse,onChanged}:Props){
  const [rows,setRows]=useState<SolMemoryEntry[]>([]),[note,setNote]=useState(""),[scope,setScope]=useState("personal");
  const [layoutSide,setLayoutSide]=useState<""|"left"|"right">("");
  const [category,setCategory]=useState<SolMemoryCategory>("构图"),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  const [editing,setEditing]=useState<Pick<SolMemoryEntry,"id"|"version">|null>(null);
  const active=useRef<AbortController|null>(null), pending=useRef<{key:string;id:string}|null>(null);
  const useLatest=useRef(onUse);
  useEffect(()=>{useLatest.current=onUse;},[onUse]);
  useEffect(()=>()=>{active.current?.abort();},[]);
  function edit(row:SolMemoryEntry){
    setEditing({id:row.id,version:row.version});setCategory(row.category);setNote(row.note);setLayoutSide(row.layoutSide??"");
    setScope(row.scope==="商品经验"?"product":row.scope==="项目经验"?"project":"personal");setNotice("");
  }
  async function run(action:"read"|"confirm"|"withdraw"|"use",id?:string){
    if(active.current || (readOnly && action!=="read"))return;
    const controller=new AbortController();active.current=controller;setBusy(true);setNotice("");
    try{
      let body:object|undefined;
      if(action==="confirm"){
        const side=scope==="product" && category==="构图" ? layoutSide : "";
        const key=JSON.stringify([scope,category,note.trim(),side,editing]);
        if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
        const content={category,note:note.trim(),mutationId:pending.current.id,...(side && {layoutSide:side})};
        body=editing?{action:"revise",id:editing.id,expectedVersion:editing.version,...content}:{action,scope,...content};
      }else if(action==="withdraw")body={action,id};
      const response=await fetch(endpoint,{method:body?"POST":"GET",cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]),
        headers:{"X-Novart-User":userId,...(body && {"Content-Type":"application/json"})},body:body?JSON.stringify(body):undefined});
      const value=await response.json();
      if(controller.signal.aborted)return;
      if(!response.ok)throw Error(value.error||"暂时无法读取设计记忆。");
      const fresh:SolMemoryEntry[]=value;
      setRows(fresh);
      if(action==="confirm"){
        pending.current=null;setNote("");setLayoutSide("");setEditing(null);
        setNotice(editing?"已确认修订，后续检索使用新版。":"已确认保存。");
      }
      if(action==="withdraw")setNotice("已撤回，以前写入需求的文字保留。");
      if(body)onChanged();
      if(action==="use"){
        const selected=fresh.find(row=>row.id===id);
        if(!selected)throw Error("经验已撤回，请重新选择。");
        useLatest.current(selected.scope+"（"+selected.category+"，第 "+selected.version+" 版） "+selected.note);
        setNotice("已放入本次需求，可继续编辑。");
      }
    }catch(e){if(!controller.signal.aborted)setNotice(e instanceof Error?e.message:"请刷新后核对。");}
    finally{active.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  return <details onToggle={e=>{if(e.target===e.currentTarget && e.currentTarget.open)void run("read");}}>
    <summary>设计记忆</summary>
    <p>商品经验跟随选中的商品图，项目经验适用于本项目，个人偏好在本品牌内仅自己可用。</p>
    <button type="button" disabled={busy} onClick={()=>void run("read")}>刷新经验</button>
    <ul>{rows.map(row=><li key={row.id} id={"sol-memory-"+row.id}>
      <strong>{row.category}</strong> · {row.note}{row.layoutSide && <small> · 已确认图层中心位于画框{row.layoutSide==="left"?"左":"右"}半区</small>}
      <small className="block">{row.scope} · {row.source} · 第 {row.version} 版 · <time dateTime={row.confirmedAt}>{new Date(row.confirmedAt).toLocaleDateString("zh-CN")}</time></small>
      {!readOnly && row.scope!=="商品经验" && <button type="button" disabled={busy} onClick={()=>void run("use",row.id)}>引用到本次需求</button>}
      {!readOnly && row.mine && <button type="button" disabled={busy||!!editing||!!note.trim()} onClick={()=>edit(row)}>修订经验</button>}
      {!readOnly && row.mine && <button type="button" disabled={busy||editing?.id===row.id} onClick={()=>void run("withdraw",row.id)}>撤回经验</button>}</li>)}</ul>
    {!readOnly && <fieldset disabled={busy}><label>保存范围<select value={scope} disabled={!!editing} onChange={e=>setScope(e.target.value)}><option value="personal">个人偏好</option><option value="project">项目经验</option>{product && <option value="product">当前商品图</option>}</select></label>
      <label>经验类别<select value={category} onChange={e=>setCategory(SolMemoryCategory.parse(e.target.value))}>{SolMemoryCategory.options.map(c=><option key={c}>{c}</option>)}</select></label>
      {scope==="product" && category==="构图" && <label>核对商品图层中心位置<select value={layoutSide}
        onChange={e=>setLayoutSide(e.target.value==="left"?"left":e.target.value==="right"?"right":"")}>
        <option value="">仅保存文字经验</option><option value="left">画框左半区</option><option value="right">画框右半区</option></select></label>}
      {proposal && !note && <button type="button" onClick={()=>{setNote(proposal);if(product)setScope("product");setNotice("已带入本轮建议。请核对并整理为 240 字以内后确认。");}}>从本轮建议起草</button>}
      <label>经验内容<textarea maxLength={240} value={note} onChange={e=>setNote(e.target.value)}/></label>
      <button type="button" disabled={!note.trim() || note.trim().length>240} onClick={()=>void run("confirm")}>{editing?"确认修订":"确认保存经验"}</button>
      {editing && <button type="button" onClick={()=>{setEditing(null);setNote("");setLayoutSide("");setNotice("");}}>取消修订</button>}</fieldset>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}
