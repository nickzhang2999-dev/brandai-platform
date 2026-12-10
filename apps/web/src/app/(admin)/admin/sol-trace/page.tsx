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
    {!!turns.length && <><h2>会话共 {turns.length} 轮</h2><p>收到 HTTP 回应的请求与尚待核对的发送记录分别计数。请求号可供支持该功能的网关核查。预算占用包含预留，费用以供应商账单为准。</p></>}
    {turns.map((turn,i)=><article key={turn.id} className="space-y-1 rounded border p-3"><h3>第 {i+1} 轮 · {turn.status}</h3>
      <p>{turn.when.toISOString()} · {turn.id}</p>
      <p>完整规划回执中的文字调用 {turn.calls??"未知"} · 文字预算占用 {turn.reserved??"未知"} · 最终回复记录的 token {turn.tokens??"未知"}</p>
      {turn.textRequests && <p>收到 HTTP 回应 {turn.textRequests.responded} 次 · 待核对发送记录 {turn.textRequests.missingResponse} 条</p>}
      <p>供应商费用尚未取得逐请求账单核实。</p>
      {!!turn.evidence.length && <details><summary>查看执行记录</summary>
        <ol>{turn.evidence.map(({at,event,repair},j)=><li key={j}>{at} · {repair?"文字纠错":"规划"} · {
          event.kind==="model_dispatch" ? <>准备发送第 {event.call} 次文字请求{event.purpose && {compaction:"（历史摘要）",final_output:"（本轮最后一次，仅输出）"}[event.purpose]}{event.clientRequestId && <> · 客户端请求号 {event.clientRequestId}</>}</> :
          event.kind==="model_response" ? <>第 {event.call} 次请求{event.purpose && {compaction:"（历史摘要）",final_output:"（本轮最后一次，仅输出）"}[event.purpose]}收到 HTTP {event.status}{event.clientRequestId && <> · 客户端请求号 {event.clientRequestId}</>}
            {event.providerRequestId && <> · 网关回执号 {event.providerRequestId}</>}</> :
          event.kind==="context_compaction" ? ({pruned:"已为模型裁短工具历史",started:"开始整理对话历史",summarized:"已生成历史摘要",completed:"历史摘要已保存到会话",failed:"本次历史摘要未完成"}[event.phase]) :
          event.kind==="tool_result" ? "工具 "+event.tool+(event.skill?" / "+event.skill:"")+(event.outcome?" · "+event.outcome:event.error===null?" 已返回":event.error?" 失败":" 已完成") :
          event.kind==="runtime_exit" ? <>会话退出 · {({transport:"响应传输中断",protocol:"响应流错误",budget:"本轮推理次数耗尽",
            context:"模型上下文超限",output_limit:"模型输出超限",incomplete:"答复不完整",sequence:"事件顺序异常",
            tool_scope:"工具范围校验",cancelled:"请求已中止",timeout:"执行超时",io_limit:"进程回执超限",
            killed:"进程被终止",process:"进程异常"})[event.reason]}
            {event.exitCode!==null && <> · 退出码 {event.exitCode}</>}{event.signal && <> · {event.signal}</>}</> :
          event.kind==="invalid_output" ? "答复校验失败 · "+event.detail :
          "收到文字答复 · "+event.bytes+" 字节"
        }</li>)}</ol></details>}
      {turn.passes.map((p,j)=><p key={j}>第 {j+1} 次规划 · {p.model} · {p.calls} 次调用{p.reviewBudget && " · 已核验复核依据（"+({saved_layer:"保存的拆分图层",returned_archive:"交付回读",selected_archive:"已选归档版本"})[p.reviewBudget]+"）"} · {p.skills.join(" → ")} · 工具 {p.tools.join(" → ")||"无"}</p>)}
      {!turn.passes.length && !!turn.legacySkills.length && <p>历史回执 · {turn.legacySkills.join(" → ")} · 工具 {turn.legacyTools.join(" → ")||"未记录"}</p>}
      {turn.stop && <p>停止或失败原因 · {turn.stop}</p>}
      {turn.visualEvidence && <p>审阅记录含对应版本的视觉证据。</p>}
      {turn.visualReceipts.map(receipt=><div key={receipt.requestId} className="space-y-1 text-xs">
        <p>视觉调用 {receipt.requestId} · {receipt.scope} · {receipt.state}</p>
        <p>服务发送 {receipt.serviceDispatch} · 服务响应 {receipt.serviceHttpStatus??"待核对"} · 供应商发送 {receipt.provider?.dispatch??"待核对"}</p>
        <p>供应商响应 {receipt.provider?.upstreamStatus??"待核对"} · 网关标识 {receipt.provider?.gatewayRequestId??"待核对"}</p>
        <p>本地占额 {receipt.localReservation} · 供应商用量 {receipt.provider?.usage?.totalTokens??"待核对"}</p>
      </div>)}
      {!turn.visualReceipts.length && turn.visualAttempt && <p>本轮新视觉检查 · {turn.visualAttempt==="confirmed"?"收到一次有效回执":"已进入提交阶段，实际用量待对账"}</p>}
      <ul>{turn.outputs.map(out=><li key={out.id}>{out.kind} · {out.id} · {out.status} · 已归档 {out.versions.length} 版 {out.versions.join("，")} {out.reason}
        <p>受理到领取 {out.timing.queueMs===null?"待核实":out.timing.queueMs+" ms"} · 领取到结果入库 {out.timing.claimToOutputMs===null?"待核实":out.timing.claimToOutputMs+" ms"}</p>
        {out.kind==="初稿" && <details><summary>逐稿生成输入与归档</summary>
          <p>受理输入 SHA-256 · {out.acceptedPromptSha256??"未知"}</p>
          {out.inputAudit ? <><p>{out.inputAudit.role} · {out.inputAudit.ratio} · {out.inputAudit.confirmedAt} · 受理输入与确认摘要{out.promptMatches?"一致":"不一致"}</p>
            <p>确认构图 SHA-256 · {out.inputAudit.directionSha256}</p><p>确认的品牌规则 {out.inputAudit.brandRuleCount} 条 · 快照 SHA-256 {out.inputAudit.brandRulesHash}</p>
            <p>可选研究说明 · {({"all-cases":"保留全部案例摘要","first-case":"仅保留首案例摘要",omitted:"省略", "no-research":"未查阅"})[out.inputAudit.optionalGrounding]}</p>
            <p>本稿采用 {out.inputAudit.techniques.length} 项逐图手法</p>
            {out.inputAudit.techniques.map((t,i)=><p key={i}>用法 SHA-256 {t.applicationSha256} · {t.key.id} @ {t.key.version} · {t.imageId} / {t.claimId}</p>)}
            <pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(out.inputAudit.consulted,null,2)}</pre></>
            : <p>这份请求未记录逐稿手法绑定及降级情况，无法追认。</p>}
          {out.archives.map(a=><div key={a.versionId}><p>归档版本 {a.versionId} · SHA-256 {a.sha256??"未知"} · 归档记录的生图规则数 {a.appliedBrandRuleCount??"未知"}</p>
            {a.provider ? <><p>出站提示词 SHA-256 · {a.provider.providerPromptSha256}</p>
              <p>传给供应商的简报 SHA-256 · {a.provider.providerBriefSha256} ·
                {a.provider.matchesAccepted?"保留完整受理简报":"未核实完整保留受理简报"}</p></>
              : <p>本版没有可核对的供应商输入回执。</p>}</div>)}
        </details>}</li>)}</ul>
    </article>)}
  </section>;
}
