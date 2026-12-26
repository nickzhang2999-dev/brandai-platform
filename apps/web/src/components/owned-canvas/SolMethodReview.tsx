"use client";

import { useEffect, useState } from "react";
import { SolMethodPending, SolPosterReceipt, type SolMethodUse } from "@brandai/contracts";
import { ResearchStatus } from "./SolResearchMode";

const validation = { hypothesis:"待试验", supported_in_context:"仅在特定场景有支持", contested:"存在争议" };

function Sources({uses}:{uses?:SolMethodUse[]}) {
  return uses?.map(use=><div key={use.methodId} className="space-y-1 border-l-2 border-primary/25 pl-3 text-xs leading-5">
    <div className="font-medium text-accent-deep">{validation[use.validation]} · 方法 v{use.version}</div>
    {use.basis ? <>
      <p><strong>为何采用　</strong>{use.basis.reason}</p>
      <p className="text-muted-foreground">依据　观察 {use.basis.ref} · 修订 {use.basis.revision}</p>
    </> : <p className="text-muted-foreground">仅引用方法，未指定具体观察。</p>}
    <p><strong>怎么用　</strong>{use.application}</p>
    <p><strong>怎么验　</strong>{use.check}</p>
    <details className="text-muted-foreground"><summary className="cursor-pointer">方法编号</summary>
      <code className="break-all">{use.methodId}</code></details>
  </div>);
}

type Input={row:SolPosterReceipt;endpoint:string;userId:string;active:boolean;auto:boolean;independent?:boolean;
  prepare?:(text:string)=>void;prepareIssue?:string};

// Keep this list independent from Omni content. Only explicit local choices
// can become text in an unsent draft. Nothing here is copied from a receipt.
const designChoices = [
  ["构图", ["中轴构图", "三分构图", "对角线构图"]],
  ["光线", ["柔和侧光", "逆光轮廓", "自然散射光"]],
  ["留白", ["上方留白", "左侧留白", "右侧留白"]],
  ["画幅", ["1:1", "4:5", "3:4", "9:16", "16:9"]],
] as const;

function DesignChoices({prepare, prepareIssue}: Pick<Input,"prepare"|"prepareIssue">) {
  const [choices,setChoices]=useState<Record<string,string>>({});
  const selected=designChoices.flatMap(([label,options])=>options.filter(item=>item===choices[label]));
  const draft="请为选中的商品准备一份新海报方案，采用"+selected.join("、")+"。保留商品造型和原色。";
  return <details className="rounded-xl border border-border p-3 text-xs leading-5">
    <summary className="cursor-pointer font-medium text-accent-deep">用我的设计选择准备新稿</summary>
    <p className="mt-2 text-muted-foreground">只带入下方选项，开启独立创作。不会复制方法原文、案例图片或旧对话。</p>
    <div className="my-3 grid grid-cols-2 gap-2">
      {designChoices.map(([label,options])=><label key={label}>{label}
        <select className="mt-1 block w-full rounded-lg border border-border bg-background p-2"
          value={choices[label]??""} onChange={event=>setChoices({...choices,[label]:event.target.value})}>
          <option value="">不指定</option>
          {options.map(item=><option key={item}>{item}</option>)}
        </select>
      </label>)}
    </div>
    {selected.length>0 && <p className="mb-2">{draft}</p>}
    {prepareIssue && <p role="status" className="mb-2 text-muted-foreground">{prepareIssue}</p>}
    <button type="button" className="rounded-full bg-accent-soft px-3 py-2 font-medium text-accent-deep disabled:opacity-50"
      disabled={!selected.length || !!prepareIssue} onClick={()=>prepare?.(draft)}>填入新需求，暂不发送</button>
  </details>;
}

// Keep verified prose out of the list, persisted drafts and the shared query cache.
// Reopening a tab or a collapsed conversation needs a fresh decision from the Worker.
export function SolMethodReview({row,endpoint,userId,active,auto,independent,prepare,prepareIssue}:Input) {
  const [visible,setVisible]=useState(false);
  const [expanded,setExpanded]=useState(auto);
  const [verified,setVerified]=useState<Pick<SolPosterReceipt,"review"|"researchMode"|"researchStatus">>();
  const review=verified?.review;
  const [failed,setFailed]=useState(false);
  const {id,mutationId,documentRevision,contextRevision,researchMode,target:{shapeId,assetSha256}}=row;
  const allowed=row.status==="SUCCEEDED" && row.methodAccess==="check" && !row.sessionStopped && !row.withdrawnAt &&
    !row.memoryStale && !row.references?.stale;
  const showing=active && expanded && visible && allowed && !independent;
  useEffect(()=>{
    const hide=()=>{setVisible(false);setVerified(undefined);};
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
    setVerified(undefined);
    if(!showing || failed)return;
    const control=new AbortController();
    let timer:number;
    function invalidate() {
      control.abort();window.clearTimeout(timer);setVerified(undefined);setFailed(true);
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
          result.target.shapeId!==shapeId || result.target.assetSha256!==assetSha256 || result.researchMode!==researchMode ||
          result.contextRevision!==contextRevision || result.methodAccess!=="verified" || result.status!=="SUCCEEDED" ||
          !result.review || result.memoryStale || result.references?.stale || result.withdrawnAt || result.sessionStopped)
          throw new Error();
        window.clearTimeout(deadline);
        setVerified({review:result.review,researchMode:result.researchMode,researchStatus:result.researchStatus});
        // Bound exposure without repeatedly contacting Omni on an idle page.
        timer=window.setTimeout(()=>{setVerified(undefined);setExpanded(false);},60_000);
      } catch {if(!control.signal.aborted)invalidate();}
    }
    void check();
    return ()=>{control.abort();window.clearTimeout(timer);window.clearTimeout(deadline);};
  },[showing,failed,id,mutationId,endpoint,userId,documentRevision,contextRevision,shapeId,assetSha256,researchMode]);

  if(independent) return <p className="text-xs text-muted-foreground">独立创作期间不读取以往的 Omni 方法。</p>;
  return <section aria-label="Omni 方法研究" className="space-y-3 text-sm leading-6">
    <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
      <span>Omni 方法 · 仅供文字研究</span>
      {allowed && (failed || !expanded ?
        <button type="button" className="underline" onClick={()=>{setFailed(false);setExpanded(true);}}>{failed?"重新核对":"核对并查看"}</button> :
        <button type="button" className="underline" onClick={()=>setExpanded(false)}>收起</button>)}
    </div>
    {(!allowed || failed) ? <p role="status">暂时无法核对来源，已隐藏相关建议。可以新开对话，使用当前项目资料。</p>
      : showing && (review ? <>
        <ResearchStatus mode={verified.researchMode} status={verified.researchStatus}/>
        <p className="whitespace-pre-wrap">{review.recommendation}</p>
        <Sources uses={review.methodUses}/>
        {review.directions?.items.map((item,i)=><div key={i} className="space-y-2">
          <h5 className="font-medium">{i+1}. {item.title}</h5>
          <p className="whitespace-pre-wrap">{item.idea}</p>
          <Sources uses={item.methodUses}/>
        </div>)}
        {!verified.researchStatus && !review.methodUses?.length && !review.directions?.items.some(item=>item.methodUses?.length) &&
          <p className="text-xs text-muted-foreground">查过方法，本轮未标注采用。</p>}
        {review.question && <p>{review.question}</p>}
        {prepare && (verified.researchStatus==="read" || verified.researchStatus==="applied") &&
          <DesignChoices prepare={prepare} prepareIssue={prepareIssue}/>}
      </> : <p role="status">正在核对方法版本与访问权限…</p>)}
  </section>;
}
