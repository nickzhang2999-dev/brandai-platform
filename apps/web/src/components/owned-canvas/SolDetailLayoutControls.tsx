"use client";

import { useState } from "react";
import type { z } from "zod";
import type { SolDetailLayout } from "@brandai/contracts";

type Layout = z.infer<typeof SolDetailLayout>;
const modes = {
  "align-left":"左对齐", "align-center":"居中对齐", "align-right":"右对齐", "distribute-vertical":"垂直等距分布",
} as const;

export function SolDetailLayoutControls({titles, disabled, onConfirm, onSuggest}:{
  titles:string[]; disabled:boolean; onConfirm:(layout:Layout)=>void; onSuggest?:(indices:number[], goal:string)=>void;
}){
  const [indices,setIndices]=useState<number[]>([]);
  const [mode,setMode]=useState<Layout["mode"]>("align-left");
  const [goal,setGoal]=useState("");
  const enough=indices.length >= (mode==="distribute-vertical" ? 3 : 2);
  return <details className="mt-2 border-t pt-2"><summary>调整多个模块的排版</summary>
    <fieldset disabled={disabled} className="mt-2 space-y-2">
      <legend>选择一起移动的模块</legend>
      {titles.map((title,i)=><label key={i} className="flex items-start gap-2">
        <input type="checkbox" checked={indices.includes(i)} onChange={e=>setIndices(e.target.checked ? [...indices,i].sort((a,b)=>a-b) : indices.filter(n=>n!==i))}/>
        第 {i+1} 屏 · {title}
      </label>)}
      <label className="block">排版方式 <select className="rounded border p-1" value={mode} onChange={e=>setMode(e.target.value as Layout["mode"])}>
        {Object.entries(modes).filter(([id])=>id!=="distribute-vertical" || titles.length>=3).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label>
      <p>{mode==="distribute-vertical" ? "保留首尾位置，调整中间模块的间距。" : "在所选模块占据的范围内对齐标题和配图。"}</p>
      <button type="button" disabled={!enough} className="rounded border px-2 py-1 disabled:opacity-40"
        onClick={()=>onConfirm({mode,indices})}>确认{modes[mode]}{indices.length ? "第 "+indices.map(i=>i+1).join("、")+" 屏" : ""}</button>
      {onSuggest && <div className="space-y-1">
        <label className="block">希望改善什么（选填）
          <input className="block w-full rounded border p-1" value={goal} maxLength={600}
            onChange={event=>setGoal(event.target.value)}/>
        </label>
        <button type="button" className="underline disabled:opacity-40" disabled={indices.length<2}
          onClick={()=>onSuggest(indices, goal.trim())}>请 Sol 为所选模块提议排版</button>
      </div>}
    </fieldset>
  </details>;
}
