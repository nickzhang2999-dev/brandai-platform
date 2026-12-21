import Link from "next/link";
import type {SolVisualExecutionReceipt} from "@brandai/contracts";
import {redirect} from "next/navigation";
import {ApiException} from "@/lib/api";
import {solTrace} from "@/lib/sol-trace";
import type {ExecutionEvent} from "@/lib/sol-execution-evidence";
import type {solTextReservations} from "@/lib/sol-text-receipt";

export const dynamic="force-dynamic";
function VisualReceipt({receipt}:{receipt:SolVisualExecutionReceipt}){
  return <div className="space-y-1 text-xs">
    <p>视觉调用 {receipt.requestId} · {receipt.scope} · {receipt.state}</p>
    <p>服务发送 {receipt.serviceDispatch} · 服务响应 {receipt.serviceHttpStatus??"待核对"} · 供应商发送 {receipt.provider?.dispatch??"待核对"}</p>
    <p>供应商响应 {receipt.provider?.upstreamStatus??"待核对"} · 网关标识 {receipt.provider?.gatewayRequestId??"待核对"}</p>
    <p>本地占额 {receipt.localReservation} · 供应商用量 {receipt.provider?.usage?.totalTokens??"待核对"} · {receipt.settlement==="provider_usage_reported"?"已报告用量，费用以账单为准":"实际用量待核对"}</p>
    {receipt.state==="unknown" && <p>请求结果未知，请按原请求号核对，勿重复提交。</p>}
  </div>;
}

function TextReservations({rows}:{rows:ReturnType<typeof solTextReservations>}){
  if(!rows.length)return null;
  return <details><summary>文字预留明细 · 应用占用 {rows.reduce((n,r)=>n+r.held,0)} 次</summary>
    <p>应用保留的额度包含待核部分。发送记录与 HTTP 回应只能确认请求进展，实付以供应商账单为准。</p>
    <ol>{rows.map((r,i)=><li key={i}>第 {i+1} 轮 · {({reserved:"预留中",settled:"应用内已核对",cancelled:"已取消",unknown:"待核对，勿重发"})[r.state]}
      <p>预留 {r.reserved} · 释放 {r.released} · 占用 {r.held} · 已配对回应 {r.paired} · 占用中未配对 {r.unresolved}</p>
      {r.requests.map((req,j)=><span key={j}>{req.repair?"纠错":"规划"} {req.call} · {req.status===null?"回应待核对":"HTTP "+req.status}　</span>)}
    </li>)}</ol>
  </details>;
}

function Diagnostic({event}:{event:Extract<ExecutionEvent,{kind:"runtime_exit"|"repair_decision"|"repair_outcome"}>}){
  if(event.kind==="repair_decision")return <>答复问题 · {({json:"无法解析 JSON",shape:"答复结构不符",fields:"字段校验失败",
    preview_format:"预演答复格式错误",preview_mismatch:"预演回执未匹配",observation:"缺少观察证据",skill_scope:"缺少本轮技能凭据"})[event.issue]}
    {" · "}{({claimed:"已取得一次纠错机会",local_only:"仅尝试本地恢复",budget:"文字次数用尽",deadline:"已到时限",
      cancelled:"已取消",ticket_unavailable:"未取得纠错名额",claim_failed:"纠错资格检查失败",skill_required:"文稿纠错无法加载技能，已停止"})[event.reason]}
    {" · "}本轮已用 {event.used}/{event.budget} 次，剩余 {event.remainingMs} 毫秒</>;
  if(event.kind==="repair_outcome")return <>答复纠错 · {({accepted:"纠错答复通过校验",local:"已保留本地可用结果",invalid:"仍未通过校验",
    interrupted:"中断",receipt_mismatch:"回执不匹配",rejected:"未获接受"})[event.result]}
    {" · "}{event.dispatchRecorded?"有纠错发送准备记录":"未见纠错发送准备记录"}</>;
  return <>会话退出 · {({transport:"响应传输中断",protocol:"响应流错误",budget:"本轮推理次数耗尽",
    context:"模型上下文超限",output_limit:"模型输出超限",incomplete:"答复不完整",sequence:"事件顺序异常",
    tool_scope:"工具范围校验",cancelled:"请求已中止",timeout:"执行超时",io_limit:"进程回执超限",
    killed:"进程被终止",process:"进程异常"})[event.reason]}
    {event.exitCode!==null && <> · 退出码 {event.exitCode}</>}{event.signal && <> · {event.signal}</>}
    {event.lastTool && <> · 退出前最后工具事件 {event.lastTool} {event.lastToolEvent==="tool_start"?"开始":"返回"}</>}</>;
}

export default async function SolTracePage({searchParams}:{searchParams:Promise<{brief?:string}>}){
  const {brief}=await searchParams;
  const {recent,turns,canvas}=await solTrace(brief).catch(error=>{
    if(error instanceof ApiException && error.status===401)redirect("/login");
    if(error instanceof ApiException && error.status===403)redirect("/workspaces");
    throw error;
  });
  return <section className="space-y-4 p-6"><h1 className="text-xl font-semibold">Sol 任务追踪</h1>
    <form><label>按简报或画布任务号查询 <input className="rounded border p-1" name="brief" placeholder="spb_ 或 sco_" defaultValue={canvas?.id??(turns.length?brief:"")} maxLength={68}/></label> <button>查询</button></form>
    {!brief && <><h2>最近 30 条任务</h2>{!recent.length && <p>暂无任务。</p>}
      <ul>{recent.map(row=><li key={row.id}><Link className="underline break-all" href={"?brief="+row.id}>{row.id.startsWith("sco_")?"画布":"简报"} · {row.createdAt.toISOString()} · {row.id}</Link> · {row.status}</li>)}</ul></>}
    {brief && !turns.length && !canvas && <p>没有找到可追踪的任务。</p>}
    {canvas && <article className="space-y-2 rounded border p-3 break-words">
      <h2>画布任务 · {canvas.status}</h2>
      <p className="break-all">{canvas.when.toISOString()} · {canvas.id}</p>
      <p>输入修订 {canvas.revision}{canvas.operations!==undefined && <> · 预演 {canvas.operations} 项操作，影响 {canvas.affected} 个对象</>}</p>
      <p>{{pending:"任务处理中，尚无审批回执。",failed:"任务失败，未确认保存。",no_preview:"仅返回建议或澄清，未生成预演。",preview:"已有预演，尚未审批，未保存。",
        no_change:"已审批，内容没有变化，未写入新修订。",saved:"已审批并保存。",inconsistent:"回执不完整或相互矛盾，无法确认审批与保存结果。"}[canvas.stage]}
        {canvas.executionRevision!=null && <> 回读修订 {canvas.executionRevision}。</>}</p>
      {canvas.currentMatch!==null && <p>{canvas.currentMatch?"已核对当前画布与本次保存记录一致。":"仅有本次保存的历史回执，当前画布未匹配该修订。"}</p>}
      {canvas.status==="FAILED" && canvas.hasCheckpoint && <p>{canvas.recovered?"已从保留的预演重新核验，原规划仍记为失败。":"保留了历史预演，需重新核验权限、版本及影响范围。历史预演不能直接批准。"}</p>}
      {canvas.stop && <p>停止或失败原因 · {canvas.stop}</p>}
      {canvas.incomplete && <p>执行记录不完整，仅展示可识别的部分。请按原记录核对用量。</p>}
      {!!canvas.toolResults.length && <details><summary>查看工具返回状态</summary><ol>{canvas.toolResults.map((r,i)=>
        <li key={i}>{r.tool} · {r.error?"工具报错":"已返回"}{r.outcome && " · "+r.outcome}</li>)}</ol></details>}
      {canvas.lastTool && <p>最后工具事件 · {canvas.lastTool.tool} {canvas.lastTool.event==="tool_start"?"开始":"返回"}</p>}
      {canvas.diagnostics.map((event,i)=><p key={i}><Diagnostic event={event}/></p>)}
      <TextReservations rows={canvas.textReservations}/>
      {canvas.textRequests && <p>收到 HTTP 回应 {canvas.textRequests.responded} 次 · 待核对发送记录 {canvas.textRequests.missingResponse} 条</p>}
      {canvas.scope ? <>
        <p>{canvas.scope==="rendered_frame"?"画框":"整张画布"}审稿 · {canvas.visualEvidence?"视觉证据与输入修订和渲染摘要相符。":"未核实本次渲染的有效审稿证据。"}</p>
        {canvas.visualReceipt ? <VisualReceipt receipt={canvas.visualReceipt}/> : <p>无可匹配的视觉回执，发送和用量待核对。</p>}
      </> : <p>未申请视觉审稿。</p>}
    </article>}
    {!!turns.length && <><h2>会话共 {turns.length} 轮</h2><p>收到 HTTP 回应的请求与尚待核对的发送记录分别计数。请求号可供支持该功能的网关核查。预算占用包含预留，费用以供应商账单为准。</p></>}
    {turns.map((turn,i)=><article key={turn.id} className="space-y-1 rounded border p-3"><h3>第 {i+1} 轮 · {turn.status}</h3>
      <p>{turn.when.toISOString()} · {turn.id}</p>
      <p>完整规划回执中的文字调用 {turn.calls??"未知"} · 文字预算占用 {turn.reserved??"未知"} · 最终回复记录的 token {turn.tokens??"未知"}</p>
      {turn.incomplete && <p>执行记录不完整，仅展示可识别的部分。请按原记录核对用量。</p>}
      {turn.textRequests && <p>收到 HTTP 回应 {turn.textRequests.responded} 次 · 待核对发送记录 {turn.textRequests.missingResponse} 条</p>}
      <TextReservations rows={turn.textReservations}/>
      <p>供应商费用尚未取得逐请求账单核实。</p>
      {!!turn.evidence.length && <details><summary>查看执行记录</summary>
        <ol>{turn.evidence.map(({at,event,repair},j)=><li key={j}>{at} · {repair?"文字纠错":"规划"} · {
          event.kind==="model_dispatch" ? <>准备发送第 {event.call} 次文字请求{event.purpose && {compaction:"（历史摘要）",final_output:"（本轮最后一次，仅输出）"}[event.purpose]}{event.clientRequestId && <> · 客户端请求号 {event.clientRequestId}</>}</> :
          event.kind==="model_response" ? <>第 {event.call} 次请求{event.purpose && {compaction:"（历史摘要）",final_output:"（本轮最后一次，仅输出）"}[event.purpose]}收到 HTTP {event.status}{event.clientRequestId && <> · 客户端请求号 {event.clientRequestId}</>}
            {event.providerRequestId && <> · 网关回执号 {event.providerRequestId}</>}</> :
          event.kind==="context_compaction" ? ({pruned:"已为模型裁短工具历史",started:"开始整理对话历史",summarized:"已生成历史摘要",completed:"历史摘要已保存到会话",failed:"本次历史摘要未完成"}[event.phase]) :
          event.kind==="tool_start" ? "开始调用工具 "+event.tool :
          event.kind==="tool_result" ? "工具 "+event.tool+(event.skill?" / "+event.skill:"")+(event.error?" 工具报错":" 已返回")+(event.outcome?" · "+event.outcome:"") :
          event.kind==="runtime_exit" || event.kind==="repair_decision" || event.kind==="repair_outcome" ? <Diagnostic event={event}/> :
          event.kind==="invalid_output" ? "答复校验失败 · "+event.detail :
          "收到文字答复 · "+event.bytes+" 字节"
        }</li>)}</ol></details>}
      {turn.passes.map((p,j)=><p key={j}>第 {j+1} 次规划 · {p.model} · {p.calls} 次调用{p.reviewBudget && " · 已核验复核依据（"+({saved_layer:"保存的拆分图层",returned_archive:"交付回读",selected_archive:"已选归档版本"})[p.reviewBudget]+"）"} · {p.skills.join(" → ")} · 工具 {p.tools.join(" → ")||"无"}</p>)}
      {!turn.passes.length && !!turn.legacySkills.length && <p>历史回执 · {turn.legacySkills.join(" → ")} · 工具 {turn.legacyTools.join(" → ")||"未记录"}</p>}
      {turn.stop && <p>停止或失败原因 · {turn.stop}</p>}
      {turn.visualEvidence && <p>审阅记录含对应版本的视觉证据。</p>}
      {turn.visualReceipts.map(receipt=><VisualReceipt key={receipt.requestId} receipt={receipt}/>)}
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
