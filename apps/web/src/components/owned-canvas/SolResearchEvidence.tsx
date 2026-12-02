"use client";

import { useState } from "react";
import type { SolResearchCase } from "@brandai/contracts";

const kinds = { author_statement: "作者说明", media_statement: "来源说明", visual_observation: "图像观察", analysis_inference: "分析推断" };
type Picture = SolResearchCase["images"][number];

function ImageEvidence({ item, picture }: { item: SolResearchCase; picture: Picture }) {
  const report = picture.measurements;
  return <div className="min-w-0 space-y-1">
    <a href={picture.url} target="_blank" rel="noreferrer" className="block text-primary underline" aria-label={item.title+" · "+picture.title+" · 打开原图"}>
      <img src={picture.url} alt={item.title+" · "+picture.title} loading="lazy" referrerPolicy="no-referrer"
        className="aspect-[4/3] w-full rounded border border-border bg-muted object-contain"/>
      {picture.title} · 查看原图
    </a>
    {report && <p>{report.width} × {report.height} 像素 · 主色 {report.palette.join("、")}</p>}
    {picture.evidence.length ? <ul className="space-y-1">{picture.evidence.map(claim=><li key={claim.claimId}>
      <strong>{kinds[claim.kind]}</strong> · {claim.text}
      {claim.sourceIds.map(id=>{
        const source=item.sources.find(s=>s.sourceId===id);
        return source && <a key={id} href={source.url} className="ml-1 text-primary underline" target="_blank" rel="noreferrer">出处</a>;
      })}
    </li>)}</ul> : <p className="text-muted-foreground">这张图暂无单独的观察记录。</p>}
  </div>;
}

export function SolResearchEvidence({ cases }: { cases: SolResearchCase[] }) {
  const [chosen,setChosen]=useState<string[]>([]);
  const images=cases.flatMap(item=>item.images.map(picture=>({
    id:JSON.stringify([item.key.kind,item.key.libraryId,item.key.id,item.key.version,picture.imageId]), item,picture,
  })));
  const selected=images.filter(image=>chosen.includes(image.id));
  function toggle(id:string) {
    setChosen(previous=>{
      const live=previous.filter(key=>images.some(image=>image.id===key));
      return live.includes(id)?live.filter(key=>key!==id):live.length<2?[...live,id]:live;
    });
  }
  return <section aria-label="案例图片与出处" className="space-y-2">
    {cases.map(item=><details key={JSON.stringify(item.key)} open>
      <summary className="cursor-pointer font-medium">{item.title} · {item.images.length} 张参考图</summary>
      <a href={item.url} className="text-primary underline" target="_blank" rel="noreferrer">打开案例</a>
      {item.summary && <p>{item.summary}</p>}
      {!!item.statements.length && <ul>{item.statements.map(s=><li key={s.claimId}>{kinds[s.kind]} · {s.text}</li>)}</ul>}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{images.filter(i=>i.item===item).map(image=><div key={image.id}>
        <ImageEvidence item={item} picture={image.picture}/>
        {images.length>1 && <label className="flex items-center gap-1"><input type="checkbox"
          aria-label={"对比 "+item.title+" "+image.picture.title} checked={chosen.includes(image.id)}
          disabled={selected.length>=2 && !chosen.includes(image.id)} onChange={()=>toggle(image.id)}/>加入对比</label>}
      </div>)}</div>
    </details>)}
    {selected.length===2 && <section aria-label="两张参考图对比" className="space-y-1 rounded border border-border p-2">
      <p className="font-medium">两张参考图对比</p>
      <div className="grid grid-cols-2 gap-2">{selected.map(({id,item,picture})=><div key={id} className="min-w-0">
        <p>{item.title}</p><ImageEvidence item={item} picture={picture}/></div>)}</div>
    </section>}
  </section>;
}
