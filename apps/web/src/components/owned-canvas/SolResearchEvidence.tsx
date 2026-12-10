"use client";

import React, { useState } from "react";
import type { SolReferenceCard, SolResearchCase } from "@brandai/contracts";
import {researchBasis,searchCardBasis} from "../../lib/inspiration/sol-case-knowledge";

const kinds = { author_statement: "作者说明", media_statement: "来源说明", visual_observation: "图像观察", analysis_inference: "分析推断" };
type Picture = SolResearchCase["images"][number];

function ClaimEvidence({ item, claim }: { item:SolResearchCase; claim:SolResearchCase["statements"][number] }) {
  const sources=claim.sourceIds.map(id=>item.sources.find(source=>source.sourceId===id));
  const complete=sources.length>0 && sources.every(Boolean);
  return <li>
    <strong>{kinds[claim.kind]}{!complete && "（出处待核对）"}</strong> · {claim.text}
    {sources.map(source=>source && <a key={source.sourceId} href={source.url} className="ml-1 text-primary underline" target="_blank" rel="noreferrer">出处</a>)}
  </li>;
}

function ImageEvidence({ item, picture }: { item: SolResearchCase; picture: Picture }) {
  const report = picture.measurements;
  const imageSource = item.sources.find(source => source.sourceId === picture.sourceId);
  return <div className="min-w-0 space-y-1">
    <a href={picture.url} target="_blank" rel="noreferrer" className="block text-primary underline" aria-label={item.title+" · "+picture.title+" · 打开原图"}>
      <img src={picture.url} alt={item.title+" · "+picture.title} loading="lazy" referrerPolicy="no-referrer"
        className="aspect-[4/3] w-full rounded border border-border bg-muted object-contain"/>
      {picture.title} · 查看原图
    </a>
    {imageSource && <a href={imageSource.url} target="_blank" rel="noreferrer" className="text-primary underline"
      aria-label={item.title+" · "+picture.title+" · 图片出处"}>图片出处</a>}
    {report && <p>{report.width} × {report.height} 像素 · 主色 {report.palette.join("、")}</p>}
    {picture.evidence.length ? <ul className="space-y-1">{picture.evidence.map(claim=><ClaimEvidence key={claim.claimId} item={item} claim={claim}/>)}</ul>
      : <p className="text-muted-foreground">这张图暂无单独的观察记录。</p>}
  </div>;
}

export function SolResearchEvidence({ cases,selected:selectedCard }: { cases: SolResearchCase[]; selected?:SolReferenceCard|null }) {
  const [chosen,setChosen]=useState<string[]>([]);
  const [copyStatus,setCopyStatus]=useState("");
  async function copyCitation(item:SolResearchCase) {
    const url=(value:string)=>new URL(value,window.location.origin).href;
    const sourceById=new Map(item.sources.map(source=>[source.sourceId,url(source.url)]));
    const cite=(claim:SolResearchCase["statements"][number])=>{
      const sources=claim.sourceIds.map(id=>sourceById.get(id));
      return sources.length && sources.every(Boolean) ? [kinds[claim.kind]+" · "+claim.text,...sources] : [];
    };
    const citation=[item.title,url(item.url),...item.statements.flatMap(cite),
      ...item.images.flatMap(pic=>[pic.title+" · "+url(pic.url),...(pic.sourceId && sourceById.has(pic.sourceId)?[sourceById.get(pic.sourceId)]:[]),
        ...pic.evidence.flatMap(cite)])].join("\n");
    try {
      await navigator.clipboard.writeText(citation);
      setCopyStatus("已复制「"+item.title+"」的案例出处与引用图片链接。");
    } catch {
      setCopyStatus("浏览器未允许复制，请使用「打开案例」或「查看原图」复制链接。");
    }
  }
  const images=cases.flatMap(item=>item.images.map(picture=>({
    id:JSON.stringify([item.key.kind,item.key.libraryId,item.key.id,item.key.version,picture.imageId]), item,picture,
  })));
  const selected=images.filter(image=>chosen.includes(image.id));
  const cardOnly=selectedCard && !cases.some(({key})=>key.kind===selectedCard.kind && key.id===selectedCard.id &&
    key.version===selectedCard.version && key.libraryId===selectedCard.libraryId);
  function toggle(id:string) {
    setChosen(previous=>{
      const live=previous.filter(key=>images.some(image=>image.id===key));
      return live.includes(id)?live.filter(key=>key!==id):live.length<2?[...live,id]:live;
    });
  }
  return <section aria-label="案例图片与出处" className="space-y-2">
    <p role="status" className="text-xs text-muted-foreground">{copyStatus}</p>
    {cardOnly && <p data-sol-evidence-scope={selectedCard.kind==="campaign"?"campaign-metadata-only":"metadata-only"} className="text-muted-foreground">
      {selectedCard.title} · {searchCardBasis}
    </p>}
    {cases.map(item=>{
      const basis=researchBasis(item);
      return <details key={JSON.stringify(item.key)} open>
      <summary className="cursor-pointer font-medium">{item.title} · {item.images.length===item.imageCount
        ? item.images.length+" 张参考图" : "本次引用 "+item.images.length+" 张，案例共 "+item.imageCount+" 张"}</summary>
      <a href={item.url} className="text-primary underline" target="_blank" rel="noreferrer">打开案例</a>
      <button type="button" className="ml-3 text-primary underline" onClick={()=>void copyCitation(item)}>复制案例引用</button>
      {item.summary && <p>{item.summary}</p>}
      <p className="text-muted-foreground" data-sol-evidence-scope={basis.scope}>{basis.note}</p>
      {!!item.statements.length && <ul>{item.statements.map(claim=><ClaimEvidence key={claim.claimId} item={item} claim={claim}/>)}</ul>}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{images.filter(i=>i.item===item).map(image=><div key={image.id}>
        <ImageEvidence item={item} picture={image.picture}/>
        {images.length>1 && <label className="flex items-center gap-1"><input type="checkbox"
          aria-label={"对比 "+item.title+" "+image.picture.title} checked={chosen.includes(image.id)}
          disabled={selected.length>=2 && !chosen.includes(image.id)} onChange={()=>toggle(image.id)}/>加入对比</label>}
      </div>)}</div>
    </details>;})}
    {selected.length===2 && <section aria-label="两张参考图对比" className="space-y-1 rounded border border-border p-2">
      <p className="font-medium">两张参考图对比</p>
      <div className="grid grid-cols-2 gap-2">{selected.map(({id,item,picture})=><div key={id} className="min-w-0">
        <p>{item.title}</p><ImageEvidence item={item} picture={picture}/></div>)}</div>
    </section>}
  </section>;
}
