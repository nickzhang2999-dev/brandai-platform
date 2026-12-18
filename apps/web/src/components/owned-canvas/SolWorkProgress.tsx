"use client";
import { useState } from "react";
import { Check, ChevronDown, CircleAlert, CornerDownRight, LoaderCircle } from "lucide-react";
import type { SolWorkActivity } from "@brandai/contracts";

const label:Record<NonNullable<SolWorkActivity["current"]>,string>={
  model:"等待模型回复", checking:"核对回复", stopping:"核对中断状态",
  summary:"整理上下文", repair:"修正答复格式", skill:"加载设计技能",
  read_skill_reference:"查阅技能资料", query_objects:"查找画布对象",
  preview_objects:"预演画布修改", search_references:"搜索参考案例", read_reference:"读取参考资料",
  search_omni_methods:"查找 Omni 设计方法", read_omni_method:"核对方法与适用条件",
  search_design_memory:"检索设计经验", get_brand_context:"核对品牌规范",
  get_project_context:"读取项目资料",get_selected_product:"读取所选商品",
  observe_canvas:"查看画布",inspect_visual:"读取审稿证据",read_work_result:"核对作品记录",
  prepare_generation:"准备生成参数",prepare_edit:"准备改图参数",
};
const outcome={confirmed:"已完成",returned:"有返回",empty:"未找到",blocked:"未执行",failed:"未成功",interrupted:"未收到结果"};

export function SolWorkProgress({activity,running,expanded,reduce}:{
  activity:SolWorkActivity;running:boolean;expanded:boolean;reduce:boolean;
}){
  const [open,setOpen]=useState(expanded);
  const {recent,current,partial}=activity;
  const title=running ? current ? label[current]+"…" : "正在处理…" : "工作记录";
  const status=<span className="inline-flex min-w-0 items-center gap-2" role={running?"status":undefined}>
    {running && <LoaderCircle aria-hidden size={14} className={reduce?"":"motion-safe:animate-spin"}/>}
    {title}
  </span>;
  if(!recent.length)return running ? <div className="text-xs text-muted-foreground">{status}</div> : null;
  return <details className="min-w-0 text-xs leading-5 text-muted-foreground"
    open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 hover:text-foreground [&::-webkit-details-marker]:hidden">
      {status}<span aria-hidden>·</span><span>{partial?"最近 ":""}{recent.length} 项</span>
      <ChevronDown size={13} aria-hidden className={open?"rotate-180":""}/>
    </summary>
    <ol aria-label="本轮已记录的操作" className="space-y-1 border-l border-border pl-3">
      {recent.map(({action,result,count},i)=>{
        const Icon=result==="confirmed" ? Check : result==="blocked" || result==="failed" || result==="interrupted" ? CircleAlert : CornerDownRight;
        return <li key={i} className="flex items-center gap-1.5">
          <Icon aria-hidden size={13} className="shrink-0"/><span>{label[action]}</span>
          <span className="ml-auto shrink-0">{result==="confirmed" && action==="query_objects"
            ? (count ? "已查询 "+count+" 次" : "已查询") : outcome[result]}</span>
        </li>;
      })}
    </ol>
    {partial && <p className="mt-1">这里只展示近期可核对的操作。</p>}
  </details>;
}
