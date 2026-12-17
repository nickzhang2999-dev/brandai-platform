"use client";

import { useEffect, useState } from "react";
import { SolMethodPending, SolPosterReceipt, type SolMethodUse } from "@brandai/contracts";

type Review = NonNullable<SolPosterReceipt["review"]>;
const validation = { hypothesis:"待试验", supported_in_context:"仅在特定场景有支持", contested:"存在争议" };

function Sources({uses}:{uses?:SolMethodUse[]}) {
  return uses?.map(use=><div key={use.methodId} className="space-y-1 border-l-2 border-primary/25 pl-3 text-xs leading-5">
    <div className="font-medium text-accent-deep">{validation[use.validation]} · v{use.version}</div>
    <p><strong>怎么用　</strong>{use.application}</p>
    <p><strong>怎么验　</strong>{use.check}</p>
    <details className="text-muted-foreground"><summary className="cursor-pointer">方法编号</summary>
      <code className="break-all">{use.methodId}</code></details>
  </div>);
}

type Input={row:SolPosterReceipt;endpoint:string;userId:string;active:boolean;auto:boolean};

// Keep verified prose out of the list, persisted drafts and the shared query cache.
// Reopening a tab or a collapsed conversation needs a fresh decision from the Worker.
export function SolMethodReview({row,endpoint,userId,active,auto}:Input) {
  const [visible,setVisible]=useState(false);
  const [expanded,setExpanded]=useState(auto);
  const [review,setReview]=useState<Review>();
  const [failed,setFailed]=useState(false);
  const {id,mutationId,documentRevision,contextRevision}=row;
  const allowed=row.methodAccess==="check" && !row.sessionStopped && !row.withdrawnAt;
  const showing=active && expanded && visible && allowed;
  useEffect(()=>{
    const hide=()=>{setVisible(false);setReview(undefined);};
    const sync=()=>{if(document.visibilityState==="visible" && document.hasFocus())setVisible(true);else hide();};
    sync();
    window.addEventListener("blur",hide);
    window.addEventListener("focus",sync);
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",sync);
    document.addEventListener("visibilitychange",sync);
    return ()=>{
      window.removeEventListener("blur",hide);
      window.removeEventListener("focus",sync);
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",sync);
      document.removeEventListener("visibilitychange",sync);
    };
  },[]);
  useEffect(()=>{
    setReview(undefined);
    if(!showing || failed)return;
    const control=new AbortController();
    let timer:number;
    function invalidate() {
      control.abort();window.clearTimeout(timer);setReview(undefined);setFailed(true);
    }
    const deadline=window.setTimeout(invalidate,18_000);
    async function check(ticket?:string) {
      try {
        const response=await fetch(endpoint+"?methodCheck=1",{method:"POST",cache:"no-store",signal:control.signal,
          headers:{"Content-Type":"application/json","X-Novart-User":userId},body:JSON.stringify({briefId:id,ticket})});
        if(response.status!==200 && response.status!==202)throw new Error();
        const data:unknown=await response.json();
        if(control.signal.aborted)return;
        if(response.status===202){
          const pending=SolMethodPending.parse(data);
          if(ticket && ticket!==pending.ticket)throw new Error();
          timer=window.setTimeout(()=>void check(pending.ticket),650);
          return;
        }
        const result=SolPosterReceipt.parse(data);
        if(!ticket || result.id!==id || result.mutationId!==mutationId || result.documentRevision!==documentRevision ||
          result.contextRevision!==contextRevision || result.methodAccess!=="verified" || result.status!=="SUCCEEDED" ||
          !result.review || result.memoryStale || result.references?.stale || result.withdrawnAt || result.sessionStopped)
          throw new Error();
        window.clearTimeout(deadline);
        setReview(result.review);
        // Bound exposure without repeatedly contacting Omni on an idle page.
        timer=window.setTimeout(()=>{setReview(undefined);setExpanded(false);},60_000);
      } catch {if(!control.signal.aborted)invalidate();}
    }
    void check();
    return ()=>{control.abort();window.clearTimeout(timer);window.clearTimeout(deadline);};
  },[showing,failed,id,mutationId,endpoint,userId,documentRevision,contextRevision]);

  return <section aria-label="Omni 方法研究" className="space-y-3 text-sm leading-6">
    <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
      <span>Omni 方法 · 仅供文字研究</span>
      {allowed && (failed || !expanded ?
        <button type="button" className="underline" onClick={()=>{setFailed(false);setExpanded(true);}}>{failed?"重新核对":"核对并查看"}</button> :
        <button type="button" className="underline" onClick={()=>setExpanded(false)}>收起</button>)}
    </div>
    {(!allowed || failed) ? <p role="status">暂时无法核对来源，已隐藏相关建议。可以新开对话，使用当前项目资料。</p>
      : showing && (review ? <>
        <p className="whitespace-pre-wrap">{review.recommendation}</p>
        <Sources uses={review.methodUses}/>
        {review.directions?.items.map((item,i)=><div key={i} className="space-y-2">
          <h5 className="font-medium">{i+1}. {item.title}</h5>
          <p className="whitespace-pre-wrap">{item.idea}</p>
          <Sources uses={item.methodUses}/>
        </div>)}
        {!review.methodUses?.length && !review.directions?.items.some(item=>item.methodUses?.length) &&
          <p className="text-xs text-muted-foreground">查过方法，本轮未标注采用。</p>}
        {review.question && <p>{review.question}</p>}
      </> : <p role="status">正在核对方法版本与访问权限…</p>)}
  </section>;
}
