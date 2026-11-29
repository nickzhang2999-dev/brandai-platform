"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { SolPosterStop } from "@brandai/contracts";
import { posterFollowUp, posterRoles, posterRoleLabels, posterTaskLabel } from "./sol-poster-work";
import { SolImageSet, SolPosterChoices, SolPosterConfirm, SolPosterInput, SolPosterReceipt, StudioGenerationView } from "@brandai/contracts";

type Props = {
  workspaceId: string; projectId: string; userId: string; readOnly: boolean;
  name?: string; selectionId?: string; selectionAssetId?: string; selectionHash?: string; prepare: () => Promise<Omit<SolPosterInput, "mutationId">>;
  styleOptions: {assetId: string; name: string}[];
  onOpenProjectMaterials: () => void;
  onGeneration: (task: z.infer<typeof StudioGenerationView>) => void;
  generations: z.infer<typeof StudioGenerationView>[];
  onReadTasks: (ids: string[]) => Promise<void>;
  onEditTask: (requestId:string, instruction?: string) => Promise<void>;
  onOpenTask: (requestId: string) => void;
};
const list = z.array(SolPosterReceipt);
const active = (r: SolPosterReceipt) => r.status === "PENDING" || r.status === "RUNNING";
const errorText = (e: unknown) => e instanceof Error ? e.message : "暂时无法读取简报。";
class HistoryError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function SolPosterBriefPanel(props: Props) {
  const endpoint = `/api/workspaces/${encodeURIComponent(props.workspaceId)}/projects/${encodeURIComponent(props.projectId)}/sol-poster-brief`;
  const journal = "sol-brief/v1/" + JSON.stringify([props.userId, props.workspaceId, props.projectId]);
  const [open,setOpen] = useState(false), [rows,setRows] = useState<SolPosterReceipt[]>([]);
  const [older,setOlder] = useState<SolPosterReceipt[]>([]), [historyEnd,setHistoryEnd] = useState(false);
  const visibleRows=[...rows,...older.filter(old=>!rows.some(current=>current.id===old.id))];
  const [error,setError] = useState(""), [ready,setReady] = useState(false), [busy,setBusy] = useState(false);
  const [pending,setPending] = useState<SolPosterInput | null>(null);
  const lifetime = useRef<AbortController | null>(null), locked = useRef(false);
  const revision = useRef(0);
  const historyBoundary = useRef<string | undefined>(undefined);
  const [sessionMode,setSessionMode] = useState(false), [message,setMessage]=useState(""), [audience,setAudience]=useState("");
  const [direction,setDirection]=useState<z.infer<typeof SolPosterChoices> | null>(null);
  const [reuse,setReuse]=useState(false);
  const [startFresh,setStartFresh]=useState(false), [canGenerate,setCanGenerate]=useState(false);
  const [styleChoice, setStyleChoice] = useState<string | null>(null);
  const [sourceChoice,setSourceChoice]=useState<NonNullable<SolPosterInput["conversation"]>["reference"]>();
  const selectedSourceKey=sourceChoice==="current-only" ? sourceChoice : sourceChoice?.id;
  const lastForProduct = rows[0]?.target.shapeId === props.selectionId && rows[0]?.target.assetSha256 === props.selectionHash ? rows[0] : undefined;
  const selectedStyleId = styleChoice ?? (startFresh ? "" : lastForProduct?.styleReference?.assetId ?? "");
  const question=lastForProduct?.withdrawnAt ? null : lastForProduct?.conversation?.question;
  const latest = rows[0];
  const intent = posterFollowUp(message);
  const followUp = !pending && !startFresh && sessionMode && latest && (latest.imageSet || intent.kind==="stop" || intent.kind==="status")
    ? intent : { kind: "plan" as const };
  const [notice, setNotice] = useState("");
  useEffect(()=>{setAudience(""); setStyleChoice(null); setSourceChoice(undefined);},[props.selectionId,props.selectionHash]);
  const styleKey="sol-composition/v1/"+props.userId;
  useEffect(()=>{
    try {const saved=SolPosterChoices.safeParse(JSON.parse(sessionStorage.getItem(styleKey) ?? "null"));
      setDirection(saved.success ? saved.data : null);} catch {setDirection(null);}
  },[styleKey]);
  const [refresh,setRefresh] = useState(0);
  const read = useCallback(async (signal: AbortSignal) => {
    const token = ++revision.current;
    const res = await fetch(endpoint, { headers: { "X-Novart-User": props.userId }, cache:"no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
    const data = await res.json();
    if (!res.ok) throw new HistoryError(res.status, data.error || "暂时无法读取简报。");
    const values = list.parse(data);
    if (signal.aborted || revision.current !== token) return false;
    const boundary = values.at(-1)?.id;
    if (boundary !== historyBoundary.current) {
      historyBoundary.current = boundary;
      setOlder([]); setHistoryEnd(false);
    }
    setSessionMode(res.headers.get("X-Sol-Conversation")==="1");
    setCanGenerate(res.headers.get("X-Sol-Appearance")==="1");
    const saved = localStorage.getItem(journal);
    let item: SolPosterInput | null = null;
    if (saved) {
      try { item = SolPosterInput.parse(JSON.parse(saved)); }
      catch { localStorage.removeItem(journal); }
    }
    if (item && values.some(r=>r.mutationId === item.mutationId)) localStorage.removeItem(journal);
    setPending(item && !values.some(r=>r.mutationId === item.mutationId) ? item : null);
    setRows(values); setReady(true); setError("");
    return values.some(active);
  },[endpoint,journal,props.userId]);
  useEffect(() => {
    const ctrl = new AbortController(); lifetime.current = ctrl;
    return () => { ctrl.abort(); };
  },[]);
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>, failures = 0;
    async function poll() {
      try { if (await read(ctrl.signal)) { failures = 0; if (!ctrl.signal.aborted) timer = setTimeout(poll,2500); } }
      catch (e) {
        if (ctrl.signal.aborted) return;
        setReady(false);
        setError(errorText(e));
        if (e instanceof HistoryError && [401,403,404,409].includes(e.status)) {
          setRows([]);
          setOlder([]); setHistoryEnd(false);
          setPending(null);
          return;
        }
        if (++failures < 4) timer = setTimeout(poll,1500 * 2 ** failures);
      }
    }
    void poll();
    return () => { ctrl.abort(); clearTimeout(timer); };
  },[read,open,refresh]);

  async function submit() {
    const scope = lifetime.current;
    if (!scope || scope.signal.aborted || locked.current || props.readOnly || !ready) return;
    locked.current = true; setBusy(true); setError("");
    try {
      const last=rows[0];
      if (followUp.kind !== "plan" && last) {
        if (followUp.kind === "stop") {
          setNotice("请在目标简报旁点「撤回方案并取消排队项」，或在某张图旁点「取消排队」。"); return;
        }
        if (followUp.kind === "status") {
          await props.onReadTasks(last.imageSet ? Object.values(last.imageSet) : last.imageRequestId ? [last.imageRequestId] : []);
          if (!scope.signal.aborted) { setRefresh(v => v + 1); setNotice("已读取当前方案与作品进度。"); } return;
        }
        if (followUp.kind === "clarify") throw new Error("请点明要改外观图、场景图还是卖点图；也可以在对应任务旁点「修改这张图」。");
        if (followUp.kind === "edit" && last.imageSet) {
          const inSet=props.generations.some(task=>Object.values(last.imageSet!).includes(task.requestId) &&
            task.results.some(image=>image.assetId===props.selectionAssetId));
          if (props.selectionId && !lastForProduct && !inSet) throw new Error("选区已变化，请在目标方案的作品旁点「修改这张图」。");
          await props.onEditTask(last.imageSet[followUp.role], message.trim());
          if (!scope.signal.aborted) { setMessage(""); setNotice("修改要求已放入对话框，看过底图后即可发送。"); }
          return;
        }
      }
      const prior=direction ?? last?.result?.choices;
      const carry=(reuse || /沿用|按刚才的方案|按上次的构图/.test(message)) && prior ? prior : undefined;
      const request = pending ?? SolPosterInput.parse({ ...await props.prepare(), mutationId: crypto.randomUUID(),
        ...(selectedStyleId && {styleAssetId: selectedStyleId}),
        ...(sessionMode && {conversation:{message:message.trim() || (sourceChoice ? "按选定的资料更新简报。" : "为选中的商品规划一张推广海报。"),
          parentId:startFresh ? undefined : last?.id, reference:startFresh?undefined:sourceChoice, direction:carry, audience:question && !startFresh ? audience.trim() || undefined : undefined}}) });
      if (scope.signal.aborted) return;
      localStorage.setItem(journal,JSON.stringify(request)); setPending(request);
      const res = await fetch(endpoint, { method:"POST", headers:{ "Content-Type":"application/json","X-Novart-User":props.userId },
        body: JSON.stringify(request), signal: AbortSignal.any([scope.signal,AbortSignal.timeout(12000)]) });
      const data = await res.json();
      if (scope.signal.aborted) return;
      if (!res.ok) {
        if ([400,401,403,404,409,422,429].includes(res.status)) { localStorage.removeItem(journal); setPending(null); }
        throw new Error(data.error || "提交结果未知，可刷新核对。");
      }
      const row = SolPosterReceipt.parse(data);
      revision.current++; setRows(old=>[row,...old.filter(r=>r.id!==row.id)]);
      localStorage.removeItem(journal); setPending(null); setMessage(""); setSourceChoice(undefined); setAudience(""); setReuse(false); setStartFresh(false); setRefresh(v=>v+1);
    } catch(e) { if (!scope.signal.aborted) setError(errorText(e)); }
    finally { locked.current=false; if (!scope.signal.aborted) setBusy(false); }
  }
  async function confirmAppearance(row: SolPosterReceipt, set=false) {
    const scope = lifetime.current;
    if (!scope || scope.signal.aborted || locked.current || props.readOnly || !ready) return;
    locked.current = true; setBusy(true); setError("");
    try {
      const input = SolPosterConfirm.parse({ ...await props.prepare(), action: set ? "confirm-set" : "confirm-appearance", briefId: row.id });
      if (scope.signal.aborted) return;
      const response = await fetch(endpoint, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Novart-User": props.userId },
        body: JSON.stringify(input), signal: AbortSignal.any([scope.signal, AbortSignal.timeout(20000)]) });
      const data = await response.json();
      if (scope.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || "暂时无法确认，请刷新简报记录。");
      const tasks=set ? z.object({requests:z.array(StudioGenerationView).length(3)}).parse(data).requests : [StudioGenerationView.parse(data)];
      const imageSet=set ? SolImageSet.parse({appearance:tasks[0]!.requestId,scene:tasks[1]!.requestId,detail:tasks[2]!.requestId}) : undefined;
      revision.current++;
      setRows(current=>current.map(item=>item.id===row.id ? {...item,imageRequestId:tasks[0]!.requestId,...(imageSet&&{imageSet})} : item));
      tasks.forEach(task=>props.onGeneration(task));
    } catch (e) {
      if (!scope.signal.aborted) setError(e instanceof Error && e.name === "TimeoutError" ? "确认回执超时，请刷新记录核对。" : errorText(e));
    } finally { locked.current = false; if (!scope.signal.aborted) setBusy(false); }
  }
  function canConfirm(row:SolPosterReceipt){
    return !row.withdrawnAt && !props.readOnly && ready && !busy && !pending && !message.trim() && !reuse && !startFresh && !sourceChoice &&
      props.selectionId===row.target.shapeId && props.selectionHash===row.target.assetSha256 && selectedStyleId===(row.styleReference?.assetId??"") &&
      (!row.references || row.references.currentOnly || !!row.references.selected);
  }
  async function readOlder() {
    const scope=lifetime.current, cursor=visibleRows.at(-1)?.id;
    const boundary = historyBoundary.current;
    if (!scope || scope.signal.aborted || locked.current || !cursor) return;
    locked.current=true; setBusy(true);
    try {
      const response=await fetch(endpoint+"?before="+encodeURIComponent(cursor),{headers:{"X-Novart-User":props.userId},cache:"no-store",
        signal:AbortSignal.any([scope.signal,AbortSignal.timeout(10000)])});
      const data=await response.json();
      if (!response.ok) {
        if ([401,403,404].includes(response.status)) { setRows([]); setOlder([]); setReady(false); }
        throw new Error(data.error || "读取历史方案失败。");
      }
      const page=list.parse(data);
      if (!scope.signal.aborted && historyBoundary.current === boundary) {
        setOlder(previous=>[...previous,...page.filter(row=>!previous.some(p=>p.id===row.id))]); setHistoryEnd(page.length<20);
      }
    } catch(e) { if (!scope.signal.aborted) setError(errorText(e)); }
    finally { locked.current=false; if (!scope.signal.aborted) setBusy(false); }
  }
  async function stop(command: z.infer<typeof SolPosterStop>) {
    const scope=lifetime.current;
    if (!scope || scope.signal.aborted || locked.current || props.readOnly) return;
    locked.current=true; setBusy(true); setError(""); setNotice("");
    try {
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","X-Novart-User":props.userId},
        body:JSON.stringify(command),signal:AbortSignal.any([scope.signal,AbortSignal.timeout(12000)])});
      const data=await response.json();
      if (!response.ok) throw new Error(data.error || "请刷新记录核对取消结果。");
      const updated=SolPosterReceipt.parse(data);
      if (scope.signal.aborted) return;
      revision.current++;
      setRows(current=>current.map(row=>row.id===updated.id?updated:row));
      setOlder(current=>current.map(row=>row.id===updated.id?updated:row));
      setNotice(command.action==="withdraw-brief" ? "方案已撤回。已开始的任务可继续查看，已完成的作品仍可下载。" : "该作品已取消排队。");
      await props.onReadTasks(updated.imageSet ? Object.values(updated.imageSet) : updated.imageRequestId ? [updated.imageRequestId] : []);
    } catch(e) { if (!scope.signal.aborted) setError(errorText(e)); }
    finally { locked.current=false; if (!scope.signal.aborted) setBusy(false); }
  }
  return <details className="max-h-72 shrink-0 overflow-auto rounded-xl border border-border p-2 text-xs" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Sol 海报简报</summary>
    {open && <div className="space-y-2 pt-2">
      <p>{props.name ? "当前选中 · "+props.name : "在画布上选一张已保存的商品图。"}</p>
      {sessionMode ? <>
        <label className="block">风格参考
          <select className="block w-full rounded border p-2" value={selectedStyleId} onChange={e => setStyleChoice(e.target.value)}>
            <option value="">仅使用商品图</option>
            {props.styleOptions.map(item => <option key={item.assetId} value={item.assetId}>{item.name}</option>)}
          </select>
        </label>
        <button type="button" className="underline" onClick={props.onOpenProjectMaterials}>在项目资料中添加风格参考</button>
        <label className="block">设计需求<textarea className="block w-full rounded border p-2" maxLength={600}
          value={message} onChange={e=>setMessage(e.target.value)} placeholder="例如，为新品设计一张夏季海报，保留标志和商品颜色" /></label>
        {lastForProduct?.references && !startFresh && <fieldset className="space-y-1"><legend>参考来源</legend>
          <p>{lastForProduct.references.stale ? "原参考已更新或撤回，请重新查找或只用当前资料。" :
            lastForProduct.references.currentOnly ? "本次采用当前品牌资料。" : lastForProduct.references.candidates.length ? "选择与本次需求相符的来源。" : "没有找到可用参考，可以换个线索或只用当前资料。"}</p>
          {lastForProduct.references.candidates.map(c=><label key={c.id} className="flex items-center gap-2">
            <input type="radio" name="sol-reference" checked={(selectedSourceKey??lastForProduct.references?.selected?.id)===c.id}
              onChange={()=>setSourceChoice({kind:c.kind,id:c.id,version:c.version,libraryId:c.libraryId})}/>
            {c.thumbnail && <img alt="" className="h-8 w-8 rounded object-cover" src={c.thumbnail}/>}
            {c.title} · {c.kind==="campaign" ? c.date??"日期待确认" : "灵感案例"}</label>)}
          <label className="flex gap-2"><input type="radio" name="sol-reference" checked={selectedSourceKey==="current-only" || (!selectedSourceKey && lastForProduct.references.currentOnly)}
            onChange={()=>setSourceChoice("current-only")}/>仅用当前项目资料</label>
        </fieldset>}
        {rows.length > 0 && <label className="flex items-center gap-2"><input type="checkbox" checked={startFresh}
          onChange={e=>setStartFresh(e.target.checked)}/>从新需求开始</label>}
        {question && !startFresh && <label className="block">{question}
          <input className="block w-full rounded border p-2" value={audience} maxLength={160} onChange={e=>setAudience(e.target.value)}/></label>}
        {(direction || rows[0]?.result) && <label className="flex items-center gap-2"><input type="checkbox" checked={reuse}
          onChange={e=>setReuse(e.target.checked)}/>沿用{direction ? "已记住" : "上一份"}的构图</label>}
      </> : <p className="text-muted-foreground">使用素材名称和已保存的项目、品牌资料，规划三张海报。</p>}
      <button type="button" className="rounded-xl bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40"
        disabled={props.readOnly || !ready || busy || (!pending && followUp.kind==="plan" && (!props.name || rows.some(active)))} onClick={()=>void submit()}>
        {busy ? "提交中…" : pending ? "确认上次提交" : followUp.kind==="edit" ? "准备修改这张图" : followUp.kind==="status" ? "查看本组进度" : followUp.kind==="stop" ? "选择要取消的任务" : followUp.kind==="clarify" ? "核对修改对象" : "生成海报简报"}</button>
      <button type="button" className="ml-2 underline" onClick={()=>setRefresh(v=>v+1)}>刷新记录</button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {visibleRows.map(row=><article key={row.id} data-brief-id={row.id} className="space-y-1 border-t border-border pt-2">
        <h4 className="font-semibold">{row.product} · {row.brand}</h4>
        {row.withdrawnAt ? <p>方案已撤回</p> : !props.readOnly && (active(row) || row.result) &&
          <button type="button" disabled={busy} className="underline" onClick={()=>void stop({action:"withdraw-brief",briefId:row.id})}>撤回方案并取消排队项</button>}
        {row.references?.selected && <p>风格依据 · <a className="text-primary underline" target="_blank" rel="noreferrer" href={row.references.selected.url}>{row.references.selected.title}</a>
          {row.references.selected.style.length ? " · "+row.references.selected.style.join("、") : ""}。文案沿用当前项目。</p>}
        {row.styleReference && <p>风格参考 · {row.styleReference.name}</p>}
        {row.conversation?.designNotes && row.conversation.designNotes !== row.conversation.message &&
          <details><summary className="cursor-pointer">查看累计设计需求</summary><p className="whitespace-pre-wrap">{row.conversation.designNotes}</p></details>}
        {row.conversation && <p>{row.conversation.message}{row.conversation.audience && " · 受众："+row.conversation.audience}</p>}
        <p className="text-muted-foreground">画布版本 {row.documentRevision} · 项目资料版本 {row.contextRevision}</p>
        {row.planningRecord && <details><summary>查看规划记录</summary>
          <p>{row.planningRecord.planner==="dsh" ? "DSH 会话" : "公司文本模型"} · {row.planningRecord.skill}</p>
          {row.planningRecord.lastSequence!==null && <p>会话事件序号 {row.planningRecord.lastSequence} · 模型主动读取工具 {row.planningRecord.toolReads.length} 次</p>}
        </details>}
        {row.result ? <><ol className="list-decimal pl-4">
          <li>外观图 · {row.result.choices.appearance}</li><li>场景图 · {row.result.choices.scene}</li>
          <li>卖点图 · {row.result.choices.detail}</li></ol>
          {sessionMode && <button type="button" className="underline" onClick={()=>{
            const choices=row.result!.choices;
            sessionStorage.setItem(styleKey,JSON.stringify(choices));setDirection(choices);
          }}>记住这组构图</button>}
          <p className="whitespace-pre-wrap">{row.result.approvedCopy
            ? "商品已确认文案 · " + row.result.approvedCopy
            : "商品卖点待确认。可在项目资料中指定一张商品素材并保存对应文案。"}</p>
          {!!row.result.excludedCopy?.length && <p>本次禁用文案 · {row.result.excludedCopy.join("、")}</p>}
          {row.result.visualRequirements && <p>视觉要求 · {row.result.visualRequirements}</p>}
          {row.conversation?.reusedDirection && <p>已沿用构图，商品与品牌资料取自本次选区。</p>}
          {row.result.rules.map((rule,i)=><p key={i}>品牌规范 · {rule}</p>)}
          {row.imageSet && <><p>{posterRoles.every(role=>props.generations.some(t=>t.requestId===row.imageSet![role]))
            ? "已归档 "+posterRoles.filter(role=>props.generations.some(t=>t.requestId===row.imageSet![role] && t.results.length)).length+" / 3 张"
            : <button type="button" className="underline" onClick={()=>void props.onReadTasks(Object.values(row.imageSet!)).catch(e=>setError(errorText(e)))}>读取三张作品的进度</button>}</p>
            <ol className="space-y-1">{posterRoles.map(role=>{
              const id=row.imageSet![role], task=props.generations.find(t=>t.requestId===id);
              return <li key={role}>{posterRoleLabels[role]} · {posterTaskLabel(task)} · <button type="button" className="underline" onClick={()=>props.onOpenTask(id)}>查看任务</button>
                {!props.readOnly && task?.status==="PENDING" && <button type="button" disabled={busy} className="ml-2 underline" onClick={()=>void stop({action:"cancel-queued-image",briefId:row.id,role})}>取消排队</button>}
                {!props.readOnly && (!task || !!task.results.length) && <button type="button" className="ml-2 underline" onClick={()=>void props.onEditTask(id).catch(e=>setError(errorText(e)))}>修改这张图</button>}
              </li>;})}</ol></>}
          {!row.imageSet && row.imageRequestId ? <button type="button" className="underline" onClick={() => props.onOpenTask(row.imageRequestId!)}>已提交外观图 · 查看任务记录</button>
            : !row.imageSet && canGenerate && row.id === rows[0]?.id && row.conversation?.audience && !row.conversation.question && <button type="button"
              className="rounded-xl bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40"
              disabled={!canConfirm(row)}
              onClick={()=>void confirmAppearance(row)}>确认简报，生成一张外观图（1:1）</button>}
          {canGenerate && row.id===rows[0]?.id && !row.imageSet && row.conversation?.audience && !row.conversation.question && <button type="button" className="ml-2 rounded-xl border px-3 py-2 disabled:opacity-40" disabled={!canConfirm(row)} onClick={()=>void confirmAppearance(row,true)}>{row.imageRequestId?"补齐场景图和卖点图（2 张）":"确认生成一组三张（外观、场景、卖点）"}</button>}</>
        : <p role="status">{row.error ?? (row.status==="RUNNING" ? "正在规划…" : "已排队")}</p>}
      </article>)}
      {ready && !historyEnd && rows.length===20 && <button type="button" className="underline" disabled={busy} onClick={()=>void readOlder()}>查看更早的方案</button>}
    </div>}
  </details>;
}
