"use client";
import React,{useEffect,useRef,useState} from "react";
import {SolCaseResearchView} from "@brandai/contracts";
import {SolResearchEvidence} from "./SolResearchEvidence";

const labels={queued:"排队中",researching:"快速召回中",reranking:"按案例和逐图依据重排中",complete:"已完成",cancelled:"已取消",failed:"研究失败，可重新开始"};
type Job=SolCaseResearchView;
type Props={endpoint:string;userId:string;readOnly:boolean};
export function SolCaseResearch(props:Props){
  return <ResearchPanel key={props.endpoint+"/"+props.userId} {...props}/>;
}
function ResearchPanel({endpoint,userId,readOnly}:Props){
  const [open,setOpen]=useState(false),[query,setQuery]=useState(""),[mode,setMode]=useState("fast");
  const [job,setJob]=useState<Job|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const pending=useRef<{key:string;id:string}|null>(null);
  const writing=useRef(false);
  const active=!!job && ["queued","researching","reranking"].includes(job.state);
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let failures=0;
    async function load(){
      let status=0,retryAt=0;
      try{
        const response=await fetch(endpoint,{headers:{"X-Novart-User":userId},cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
        status=response.status;
        const retry=response.headers.get("Retry-After");
        if(retry)retryAt=/^\d+$/.test(retry)?Date.now()+Number(retry)*1000:Date.parse(retry);
        if(!response.ok)throw Error("案例研究状态读取失败（HTTP "+status+"）。");
        const data=await response.json();
        if(controller.signal.aborted)return;
        failures=0;
        setJob(SolCaseResearchView.nullable().parse(data));setError("");
        if(data && ["queued","researching","reranking"].includes(data.state))timer=setTimeout(load,1200);
      }catch(e){
        if(controller.signal.aborted)return;
        const temporary=!status || status===408 || status===429 || status>=500;
        if(!temporary){
          setJob(null);
          setError(status===401 || status===403 ? "当前账号已无法读取这项研究。" : "当前研究记录不可读取，请刷新核对。");
          return;
        }
        failures++;
        const delay=Math.max(1000 * (2 ** (failures-1)) + Math.random()*250,(retryAt||0)-Date.now());
        if(failures<=4 && delay<=30_000){
          setError("暂时无法读取最新状态，将自动重试。");
          timer=setTimeout(load,delay);
        }else setError("最新状态仍不可读，请稍后刷新研究记录。");
      }
    }
    void load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[open,endpoint,userId,refresh]);
  useEffect(()=>{
    if(!open)return;
    const refreshVisible=()=>{if(document.visibilityState==="visible")setRefresh(r=>r+1);};
    document.addEventListener("visibilitychange",refreshVisible);
    return ()=>document.removeEventListener("visibilitychange",refreshVisible);
  },[open]);
  async function submit(cancel:boolean){
    if(writing.current || readOnly)return;
    writing.current=true;setBusy(true);
    try{
      const key=JSON.stringify([query.trim(),mode]);
      if(!cancel && pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
      const command=cancel?{action:"cancel",id:job?.id}:{action:"start",requestId:pending.current?.id,query:query.trim(),mode};
      const res=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","X-Novart-User":userId},
        body:JSON.stringify(command),signal:AbortSignal.timeout(15000)});
      if(!res.ok){
        if([401,403,404].includes(res.status)){setJob(null);setRefresh(r=>r+1);}
        throw Error((await res.json()).error||"操作失败，请刷新核对。");
      }
      pending.current=null;setRefresh(r=>r+1);setError("");
    }catch(e){setError(e instanceof Error?e.message:"操作失败，请刷新核对。");}
    finally{writing.current=false;setBusy(false);}
  }
  return <details onToggle={e=>{if(e.currentTarget===e.target){setOpen(e.currentTarget.open);if(!e.currentTarget.open)setJob(null);}}}>
    <summary>Omni 案例研究</summary>
    {!readOnly && <fieldset disabled={busy||active} className="space-y-1">
      <label>研究主题<input value={query} maxLength={256} onChange={e=>setQuery(e.target.value)}/></label>
      <label>检索方式<select value={mode} onChange={e=>setMode(e.target.value)}>
        <option value="fast">快速 · 关键词召回</option><option value="deep">深度 · 核对逐图依据并重排</option></select></label>
      <button type="button" disabled={!query.trim()} onClick={()=>void submit(false)}>开始案例研究</button>
    </fieldset>}
    <button type="button" onClick={()=>setRefresh(v=>v+1)}>刷新研究记录</button>
    {error && <p role="alert">{error}</p>}
    {job && <section aria-label="本项目最近一次案例研究">
      <p role="status">{job.query} · {job.mode==="deep"?"深度研究":"快速研究"} · {labels[job.state]}</p>
      {!readOnly && active && <button type="button" disabled={busy} onClick={()=>void submit(true)}>取消研究</button>}
      {job.fast.length>0 && <details><summary>快速召回 · {job.fast.length} 个案例</summary><ol>
        {job.fast.map(c=><li key={c.id}><a className="underline" href={c.url} target="_blank" rel="noreferrer">{c.title}</a></li>)}</ol></details>}
      {job.withdrawn && <p>部分案例已更新或撤回。</p>}
      {job.state==="complete" && (job.cases.length ? <SolResearchEvidence cases={job.cases}/> : <p>本次没有可引用的案例。</p>)}
    </section>}
  </details>;
}
