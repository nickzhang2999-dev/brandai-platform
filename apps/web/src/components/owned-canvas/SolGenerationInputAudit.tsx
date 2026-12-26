"use client";

import { useEffect, useRef, useState } from "react";
import { StudioGenerationSizeSelection, type SolPosterReceipt } from "@brandai/contracts";
import { plannedPixelLabel } from "../../lib/sol-generation-size";
import type { inspectPosterDrafts } from "../../lib/sol-poster-brief";

type AuditResponse=Awaited<ReturnType<typeof inspectPosterDrafts>>;
const researchLabels={"all-cases":"全部案例摘要","first-case":"仅首个案例摘要",omitted:"可选研究说明已省略","no-research":"本稿未查阅研究案例"};
const statuses={included:"完整保留",excerpt:"节选",omitted:"省略"};
const roleNames=["外观","场景","卖点"];

export function SolGenerationInputAudit({endpoint,userId,row,mode}:{endpoint:string;userId:string;row:SolPosterReceipt;mode:"planned"|"accepted"}){
  const [data,setData]=useState<AuditResponse|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);

  function close(){
    pending.current?.abort();
    pending.current=null;
    setData(null);setError("");setBusy(false);
  }
  async function read(){
    if(pending.current)pending.current.abort();
    const request=new AbortController();
    pending.current=request;
    setError("");setData(null);setBusy(true);
    try{
      const response=await fetch(endpoint,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json","X-Novart-User":userId},
        body:JSON.stringify({action:"audit-generation-inputs",mode,briefId:row.id,target:row.target,contextRevision:row.contextRevision,documentRevision:row.documentRevision}),
        signal:AbortSignal.any([request.signal,AbortSignal.timeout(20000)])});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error || "暂时无法核对这份简报。");
      if(!request.signal.aborted)setData(result);
    }catch(e){
      if(!request.signal.aborted)setError(e instanceof Error?e.message:"逐稿输入读取失败。");
    }finally{
      if(!request.signal.aborted)setBusy(false);
    }
  }
  const rows=data?.accepted?.map((r,i)=>{
    // Never apply today's default to an old or incomplete receipt.
    const selection=StudioGenerationSizeSelection.safeParse(r.size);
    return {
      sizeLabel:selection.success ? "受理档位 "+selection.data.resolutionTier+" · "+selection.data.ratioKey : "受理档位未记录",
      title:r.audit?.title ?? row.design?.items[i]?.title ?? roleNames[i],prompt:r.acceptedPrompt,
      hash:r.acceptedPromptSha256,brandRuleCount:r.audit?.brandRuleCount,brandRulesHash:r.audit?.brandRulesHash,audit:r.audit,requestId:r.requestId,archives:r.archives,
    };
  }) ?? data?.drafts?.map(r=>({
    title:r.title,prompt:r.prompt,hash:r.promptSha256,brandRuleCount:data?.brandRuleCount,brandRulesHash:data?.brandRulesHash,audit:r,requestId:null,archives:[],
    sizeLabel:r.requestedSize && r.size ? plannedPixelLabel(r.requestedSize,r.size.resolutionTier) : "预计归档尺寸未记录",
  }));
  return <details className="my-1" onToggle={e=>{if(e.target===e.currentTarget){if(e.currentTarget.open)void read();else close();}}}>
    <summary>{mode==="accepted"?"核对归档稿生成输入":"预览逐稿生成输入（不调用模型）"}</summary>
    {busy && <p role="status">正在读取逐稿输入…</p>}
    {error && <p role="alert">{error} <button type="button" className="underline" onClick={()=>void read()}>重试</button></p>}
    {rows?.map((r,i)=><section key={r.requestId??i} className="mt-2 break-words border-l pl-2">
      <h4>第 {i+1} 稿 · {r.title}</h4>
      <p>{r.sizeLabel}</p>
      {r.requestId && <p>生成请求 · {r.requestId}</p>}
      <p>输入 SHA-256 · {r.hash}</p>
      {r.brandRulesHash && <p>确认的品牌规则 {r.brandRuleCount} 条 · 快照 SHA-256 {r.brandRulesHash}</p>}
      {r.audit ? <><p>可选研究说明 · {researchLabels[r.audit.optionalGrounding]}</p>
        {r.audit.adoptedObservationText==="omitted" && <p>使用已确认的手法用法。因输入容量限制，逐图观察原文见案例回执。</p>}
        <p>{r.audit.techniques.length ? "本稿采用的逐图手法" : "本稿没有采用逐图手法。"}</p>
        {r.audit.techniques.map((t,j)=><p key={j}>{t.application} · {t.key.id} @ {t.key.version} · 原图 {t.imageId} · 观察 {t.claimId}</p>)}
        {r.audit.consulted.map(c=><p key={JSON.stringify(c.key)}>已查阅 {c.key.id} @ {c.key.version} · {c.optionalCaseIncluded?"案例摘要已纳入":"案例摘要已省略"}
          {c.claims.map((claim,j)=><span key={j}> · {claim.imageId??"案例说明"} / {claim.claimId} {statuses[claim.status]}</span>)}</p>)}</>
        : <p>{r.prompt===null?"当前权限仅能核对历史请求、摘要和归档。":"旧请求没有逐图手法绑定和降级记录。"}</p>}
      {r.prompt!==null && <details><summary>{mode==="planned"?"待确认生成输入全文":"当时受理的生成输入全文"}</summary><pre className="whitespace-pre-wrap">{r.prompt}</pre></details>}
      {r.archives.map(a=><p key={a.versionId}>归档版本 {a.versionId} · {a.width && a.height ? "实际归档 "+a.width+" × "+a.height+" 像素" : "归档尺寸未记录"} · 图片 SHA-256 {a.sha256??"未知"} · 归档记录的生图规则数 {a.appliedBrandRuleCount??"未知"} ·
        {a.provider ? a.provider.matchesAccepted?"供应商出站记录保留了完整受理简报":"供应商出站记录未能证实完整保留简报" : "未记录供应商最终输入"}</p>)}
    </section>)}
  </details>;
}
