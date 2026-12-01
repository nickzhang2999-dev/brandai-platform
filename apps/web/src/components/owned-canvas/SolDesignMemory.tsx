"use client";

import {useEffect,useRef,useState} from "react";
import { SolMemoryCategory, type SolMemoryEntry } from "@brandai/contracts";
type Props={endpoint:string;userId:string;readOnly:boolean;proposal?:string;onUse:(note:string)=>void};
export function SolDesignMemory(props:Props){
  return <ScopedDesignMemory key={JSON.stringify([props.endpoint,props.userId])} {...props}/>;
}
function ScopedDesignMemory({endpoint,userId,readOnly,proposal,onUse}:Props){
  const [rows,setRows]=useState<SolMemoryEntry[]>([]),[note,setNote]=useState(""),[scope,setScope]=useState("personal");
  const [category,setCategory]=useState<SolMemoryCategory>("构图"),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  const [editing,setEditing]=useState<Pick<SolMemoryEntry,"id"|"version">|null>(null);
  const active=useRef<AbortController|null>(null), pending=useRef<{key:string;id:string}|null>(null);
  const useLatest=useRef(onUse);
  useEffect(()=>{useLatest.current=onUse;},[onUse]);
  useEffect(()=>()=>{active.current?.abort();},[]);
  function edit(row:SolMemoryEntry){
    setEditing({id:row.id,version:row.version});setCategory(row.category);setNote(row.note);
    setScope(row.scope==="项目经验"?"project":"personal");setNotice("");
  }
  async function run(action:"read"|"confirm"|"withdraw"|"use",id?:string){
    if(active.current || (readOnly && action!=="read"))return;
    const controller=new AbortController();active.current=controller;setBusy(true);setNotice("");
    try{
      let body:object|undefined;
      if(action==="confirm"){
        const key=JSON.stringify([scope,category,note.trim(),editing]);
        if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
        const content={category,note:note.trim(),mutationId:pending.current.id};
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
        pending.current=null;setNote("");setEditing(null);
        setNotice(editing?"已确认修订，后续检索使用新版。":"已确认保存。");
      }
      if(action==="withdraw")setNotice("已撤回，以前写入需求的文字保留。");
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
    <p>Sol 可为当前任务查找已确认的经验。个人偏好在当前品牌内仅自己可用，项目经验跟随当前项目。品牌规范以品牌中心为准。</p>
    <button type="button" disabled={busy} onClick={()=>void run("read")}>刷新经验</button>
    <ul>{rows.map(row=><li key={row.id} id={"sol-memory-"+row.id}>
      <strong>{row.category}</strong> · {row.note}
      <small className="block">{row.scope} · {row.source} · 第 {row.version} 版 · <time dateTime={row.confirmedAt}>{new Date(row.confirmedAt).toLocaleDateString("zh-CN")}</time></small>
      {!readOnly && <button type="button" disabled={busy} onClick={()=>void run("use",row.id)}>引用到本次需求</button>}
      {!readOnly && row.mine && <button type="button" disabled={busy||!!editing||!!note.trim()} onClick={()=>edit(row)}>修订经验</button>}
      {!readOnly && row.mine && <button type="button" disabled={busy||editing?.id===row.id} onClick={()=>void run("withdraw",row.id)}>撤回经验</button>}</li>)}</ul>
    {!readOnly && <fieldset disabled={busy}><label>保存范围<select value={scope} disabled={!!editing} onChange={e=>setScope(e.target.value)}><option value="personal">个人偏好</option><option value="project">项目经验</option></select></label>
      <label>经验类别<select value={category} onChange={e=>setCategory(SolMemoryCategory.parse(e.target.value))}>{SolMemoryCategory.options.map(c=><option key={c}>{c}</option>)}</select></label>
      {proposal && !note && <button type="button" onClick={()=>{setNote(proposal);setNotice("已带入本轮建议。请核对并整理为 240 字以内后确认。");}}>从本轮建议起草</button>}
      <label>经验内容<textarea maxLength={240} value={note} onChange={e=>setNote(e.target.value)}/></label>
      <button type="button" disabled={!note.trim() || note.trim().length>240} onClick={()=>void run("confirm")}>{editing?"确认修订":"确认保存经验"}</button>
      {editing && <button type="button" onClick={()=>{setEditing(null);setNote("");setNotice("");}}>取消修订</button>}</fieldset>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}
