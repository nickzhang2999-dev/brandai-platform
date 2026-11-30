"use client";

import {useEffect,useRef,useState} from "react";
type Memory={id:string;scope:string;mine:boolean;category:string;note:string};
type Props={endpoint:string;userId:string;readOnly:boolean;proposal?:string;onUse:(note:string)=>void};
export function SolDesignMemory({endpoint,userId,readOnly,proposal,onUse}:Props){
  const [rows,setRows]=useState<Memory[]>([]),[note,setNote]=useState(""),[scope,setScope]=useState("personal");
  const [category,setCategory]=useState("构图"),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
  const active=useRef<AbortController|null>(null), pending=useRef<{key:string;id:string}|null>(null);
  const useLatest=useRef(onUse);
  useEffect(()=>{useLatest.current=onUse;},[onUse]);
  useEffect(()=>()=>{active.current?.abort();},[]);
  async function run(action:"read"|"confirm"|"withdraw"|"use",id?:string){
    if(active.current || (readOnly && action!=="read"))return;
    const controller=new AbortController();active.current=controller;setBusy(true);setNotice("");
    try{
      let body:object|undefined;
      if(action==="confirm"){
        const key=JSON.stringify([scope,category,note.trim()]);
        if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
        body={action,scope,category,note:note.trim(),mutationId:pending.current.id};
      }else if(action==="withdraw")body={action,id};
      const response=await fetch(endpoint,{method:body?"POST":"GET",cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]),
        headers:{"X-Novart-User":userId,...(body && {"Content-Type":"application/json"})},body:body?JSON.stringify(body):undefined});
      const value=await response.json();
      if(controller.signal.aborted)return;
      if(!response.ok)throw Error(value.error||"暂时无法读取设计记忆。");
      const fresh:Memory[]=value;
      setRows(fresh);
      if(action==="confirm"){pending.current=null;setNote("");setNotice("已确认保存。");}
      if(action==="withdraw")setNotice("已撤回，以前写入需求的文字保留。");
      if(action==="use"){
        const selected=fresh.find(row=>row.id===id);
        if(!selected)throw Error("经验已撤回，请重新选择。");
        useLatest.current(selected.scope+"（"+selected.category+"）："+selected.note);
        setNotice("已放入本次需求，可继续编辑。");
      }
    }catch(e){if(!controller.signal.aborted)setNotice(e instanceof Error?e.message:"请刷新后核对。");}
    finally{active.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  return <details onToggle={e=>{if(e.target===e.currentTarget && e.currentTarget.open)void run("read");}}>
    <summary>设计记忆</summary>
    <p>个人偏好仅自己在当前品牌使用。项目经验对本项目成员可见。品牌硬规则以品牌中心为准。</p>
    <button type="button" disabled={busy} onClick={()=>void run("read")}>刷新经验</button>
    <ul>{rows.map(row=><li key={row.id}>{row.scope} · {row.category} · {row.note}
      {!readOnly && <button type="button" disabled={busy} onClick={()=>void run("use",row.id)}>引用到本次需求</button>}
      {!readOnly && row.mine && <button type="button" disabled={busy} onClick={()=>void run("withdraw",row.id)}>撤回经验</button>}</li>)}</ul>
    {!readOnly && <fieldset disabled={busy}><label>保存范围<select value={scope} onChange={e=>setScope(e.target.value)}><option value="personal">个人偏好</option><option value="project">项目经验</option></select></label>
      <label>经验类别<select value={category} onChange={e=>setCategory(e.target.value)}>{["构图","风格","修改偏好","审稿经验"].map(c=><option key={c}>{c}</option>)}</select></label>
      {proposal && !note && <button type="button" onClick={()=>{setNote(proposal);setNotice("已带入本轮建议。请核对并整理为 240 字以内后确认。");}}>从本轮建议起草</button>}
      <label>经验内容<textarea maxLength={240} value={note} onChange={e=>setNote(e.target.value)}/></label>
      <button type="button" disabled={!note.trim() || note.trim().length>240} onClick={()=>void run("confirm")}>确认保存经验</button></fieldset>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}
