import Link from "next/link";
import {redirect} from "next/navigation";
import {ApiException} from "@/lib/api";
import {solTrace} from "@/lib/sol-trace";

export const dynamic="force-dynamic";
export default async function SolTracePage({searchParams}:{searchParams:Promise<{brief?:string}>}){
  const {brief}=await searchParams;
  const {recent,turns}=await solTrace(brief).catch(error=>{
    if(error instanceof ApiException && error.status===401)redirect("/login");
    if(error instanceof ApiException && error.status===403)redirect("/workspaces");
    throw error;
  });
  return <section className="space-y-4 p-6"><h1 className="text-xl font-semibold">Sol 任务追踪</h1>
    <form><label>按简报请求号查询 <input className="rounded border p-1" name="brief" defaultValue={brief} maxLength={68}/></label> <button>查询</button></form>
    {!brief && <><h2>最近 30 条简报</h2>{!recent.length && <p>暂无任务。</p>}
      <ul>{recent.map(row=><li key={row.id}><Link className="underline" href={"?brief="+row.id}>{row.createdAt.toISOString()} · {row.id}</Link> · {row.status}</li>)}</ul></>}
    {brief && !turns.length && <p>没有找到可追踪的简报。</p>}
    {!!turns.length && <><h2>会话共 {turns.length} 轮</h2><p>文字次数依据完整模型回执。预算占用可能包含回执未知的请求。金额以供应商账单为准。</p></>}
    {turns.map((turn,i)=><article key={turn.id} className="space-y-1 rounded border p-3"><h3>第 {i+1} 轮 · {turn.status}</h3>
      <p>{turn.when.toISOString()} · {turn.id}</p>
      <p>完整规划回执中的文字调用 {turn.calls??"未知"} · 文字预算占用 {turn.reserved??"未知"} · 最终回复记录的 token {turn.tokens??"未知"}</p>
      {!!turn.evidence.length && <details><summary>执行记录 · 准备发送 {turn.evidence.filter(x=>x.event.kind==="model_dispatch").length} 次 · 收到 HTTP 响应 {turn.evidence.filter(x=>x.event.kind==="model_response").length} 次</summary>
        <ol>{turn.evidence.map(({at,event,repair},j)=><li key={j}>{at} · {repair?"文字纠错":"规划"} · {
          event.kind==="model_dispatch" ? "准备发送第 "+event.call+" 次文字请求" :
          event.kind==="model_response" ? "第 "+event.call+" 次请求收到 HTTP "+event.status :
          event.kind==="tool_result" ? "工具 "+event.tool+(event.skill?" / "+event.skill:"")+(event.outcome?" · "+event.outcome:event.error===null?" 已返回":event.error?" 失败":" 已完成") :
          event.kind==="invalid_output" ? "答复校验失败 · "+event.detail :
          "收到文字答复 · "+event.bytes+" 字节"
        }</li>)}</ol></details>}
      {turn.passes.map((p,j)=><p key={j}>第 {j+1} 次规划 · {p.model} · {p.calls} 次调用 · {p.skills.join(" → ")} · 工具 {p.tools.join(" → ")||"无"}</p>)}
      {!turn.passes.length && !!turn.legacySkills.length && <p>历史回执 · {turn.legacySkills.join(" → ")} · 工具 {turn.legacyTools.join(" → ")||"未记录"}</p>}
      {turn.stop && <p>停止或失败原因 · {turn.stop}</p>}
      {turn.visualEvidence && <p>审阅记录含对应版本的视觉证据。</p>}
      {turn.visualAttempt && <p>本轮新视觉检查 · {turn.visualAttempt==="confirmed"?"收到一次有效回执":"已进入提交阶段，实际用量待对账"}</p>}
      <ul>{turn.outputs.map(out=><li key={out.id}>{out.kind} · {out.id} · {out.status} · {out.submitted?"有提交起始记录":"无提交起始记录"} · 已归档 {out.versions.length} 版 {out.versions.join("，")} {out.reason}</li>)}</ul>
    </article>)}
  </section>;
}
