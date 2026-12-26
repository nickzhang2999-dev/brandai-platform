"use client";

import { useEffect, useRef, useState } from "react";
import { Clock3, FileImage, Radio, RefreshCw, Search, Sparkles } from "lucide-react";
import {
  OmniCenter, OmniCenterAccepted, OmniCenterAction, OmniSettings,
  type OmniCenterTask, type OmniPolicy,
} from "@brandai/contracts";
import { Badge, Button, Card } from "@brandai/ui";
import { apiFetch, ApiFetchError } from "@/lib/client";
import { OmniReceptionControls, OmniToggle as Toggle } from "@/components/OmniReceptionControls";
import { OmniTransferMeter } from "@/components/OmniTransferMeter";

const base = "/api/admin/inspiration/omni";
const status = { PENDING: "排队中", RUNNING: "执行中", SUCCEEDED: "已完成", FAILED: "未完成" };
const active = (task: OmniCenterTask | null) => task?.status === "PENDING" || task?.status === "RUNNING";
const date = (at: string) => new Date(at).toLocaleString("zh-CN", { hour12: false });
type Action = "probe" | "sync";
type Pending = { action: Action; id: string };

// The status endpoint is the source of truth. Only reads may repeat. Never let a
// stale receipt or a dropped response enable a second click on the same task.
function useOmniCenter(setup: boolean, selected: boolean) {
  const endpoint = setup ? `${base}?target=setup` : base;
  const [data, setData] = useState<OmniCenter>();
  const [draft, setDraft] = useState<OmniSettings>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [mutation, setMutation] = useState<Action | "save">();
  const [checking, setChecking] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState<Pending>();
  const [uncertain, setUncertain] = useState<Action>();
  const writing = useRef(false);
  const reload = () => { setChecking(true); setRefresh(value => value + 1); };

  useEffect(() => {
    // The other target can change the shared policy revision. Require a fresh
    // read when switching back, but keep unconfirmed requests scoped and locked.
    if (!selected) {
      setData(undefined);
      setChecking(true);
      setNotice("");
      setError("");
      return;
    }
    const controller = new AbortController();
    let until = Date.now() + 60_000;
    let progress: string | undefined;
    let timer: number;
    async function read() {
      try {
        const current = OmniCenter.parse(await apiFetch(endpoint, {
          cache: "no-store", redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
        }));
        if (controller.signal.aborted || writing.current) return;
        setData(current);
        setError("");
        if (pending && current[pending.action]?.id === pending.id) {
          setPending(undefined);
          setNotice("");
          return;
        }
        if (pending || active(current.sync) || active(current.probe)) {
          // A large import spans many leases. Extend read-only polling only
          // on server progress, never for a missing task ID or a stale result.
          const tick = !pending && current.sync && active(current.sync)
            ? `${current.sync.id}:${current.sync.at}` : undefined;
          if (tick && tick !== progress) {
            progress = tick;
            until = Date.now() + 6 * 60_000;
          }
          if (Date.now() < until) timer = window.setTimeout(read, tick ? 5000 : 2000);
          else setError("任务结果仍待核对。请稍后刷新状态，系统不会重复提交。");
        }
      } catch (e) {
        if (!controller.signal.aborted && !writing.current) {
          const changed = setup && e instanceof ApiFetchError && e.status === 409;
          if (changed || e instanceof ApiFetchError && [401,403,404].includes(e.status)) {
            setData(undefined); setDraft(undefined); setPending(undefined);
          }
          setError(changed ? "新库试接收范围已变化，请重新加载页面核对当前灵感库。" :
            "无法读取最新状态，请刷新核对。已提交的任务不会自动重发。");
        }
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [endpoint, setup, selected, refresh, pending]);

  const conflict = !!draft && (draft.revision !== data?.revision || (setup && !data?.publisher.canManage));
  const wait = checking || !!mutation || !!error;
  const busy = wait || !!pending || !!uncertain || !!data && (active(data.probe) || active(data.sync));
  async function submit(action: Action | "save") {
    if (!selected || !data || writing.current || wait || conflict) return;
    if (action === "save" ? !draft : draft || busy || (action === "sync" ? !data.publisher.canSync : !data.canProbe)) return;
    writing.current = true;
    setMutation(action);
    setNotice("");
    try {
      const saving = action === "save";
      const body = saving ? OmniSettings.parse(draft) : OmniCenterAction.parse({ action, revision: data.revision });
      const raw = await apiFetch(endpoint, {
        method: saving ? "PUT" : "POST", body: JSON.stringify(body), cache: "no-store",
        signal: AbortSignal.timeout(12_000), redirect: "error",
      });
      if (saving) {
        setData(OmniCenter.parse(raw));
        setDraft(undefined);
        setNotice("设置已保存。");
      } else {
        setPending({ action, id: OmniCenterAccepted.parse(raw).taskId });
        setNotice(action === "probe" ? "已提交连接测试，正在读取结果…" : "已提交同步，正在读取结果…");
      }
    } catch (e) {
      if (e instanceof ApiFetchError && e.status >= 400 && e.status < 500)
        setNotice(e.status === 409 ? "设置或任务已变化，正在读取最新状态。" : "操作未获准，请核对当前权限与配置。");
      else if (action === "save") setNotice("保存结果待确认，请先核对后台设置。");
      else setUncertain(action);
    } finally {
      writing.current = false;
      setMutation(undefined);
      reload();
    }
  }

  function edit(changes: Partial<OmniPolicy>) {
    if (!selected || !data || conflict || writing.current) return;
    if (setup && !data.publisher.canManage) return;
    const policy = setup
      ? { ...data.policy, receiveEnabled: changes.receiveEnabled ?? data.policy.receiveEnabled }
      : { ...(draft?.policy ?? data.policy), ...changes };
    if (!policy.allowSearch) policy.allowRead = false;
    if (!policy.allowRead) policy.allowPlan = false;
    const changed = (Object.keys(policy) as (keyof OmniPolicy)[]).some(key => data.policy[key] !== policy[key]);
    setDraft(changed ? { policy, revision: data.revision } : undefined);
    setNotice("");
  }
  return { data, draft, edit, conflict, discard: () => setDraft(undefined), error, notice, submit, reload, busy, wait, checking, mutation,
    uncertain, unresolved: pending?.action ?? uncertain ?? mutation };
}

function TaskNote({ name, task }: { name: string; task: OmniCenterTask | null }) {
  if (!task) return null;
  return <p className={task.status === "FAILED" && !task.stopReason ? "text-destructive" : "text-muted-foreground"}>
    {name} · {task.stopReason ? "已停止" : status[task.status]} · <time dateTime={task.at}>{date(task.at)}</time>
    {task.message && !(active(task) && task.progress) && <span className="block text-foreground">{task.message}</span>}
  </p>;
}

function Connection({ configured, result }: { configured: boolean; result?: boolean | null }) {
  if (!configured) return <Badge tone="neutral">未配置</Badge>;
  if (typeof result !== "boolean") return <Badge tone="weak">待测试</Badge>;
  return result ? <Badge tone="pass">上次测试通过</Badge> : <Badge tone="danger">测试未通过</Badge>;
}

const metrics = [["added","新增"], ["updated","更新"], ["removed","移除"], ["unchanged","未变"]] as const;

export function OmniCenterPanel({ setupLibraryId }: { setupLibraryId?: string }) {
  const [trial, setTrial] = useState(false);
  const setup = !!setupLibraryId && trial;
  const current = useOmniCenter(false, !setup);
  const prepared = useOmniCenter(true, setup);
  const center = setup ? prepared : current;
  return <>
    {setupLibraryId && <div role="group" aria-label="选择接收库"
      className="mb-4 inline-flex max-w-full flex-wrap gap-1 rounded-2xl bg-muted p-1">
      {[false, true].map(value => <Button type="button" key={String(value)} size="sm" variant="ghost"
        aria-pressed={value === setup} disabled={!!center.mutation || !!center.draft}
        className="rounded-xl aria-pressed:bg-card aria-pressed:text-accent-deep aria-pressed:shadow-hairline"
        onClick={() => setTrial(value)}>{value ? "新库试接收" : "当前灵感库"}</Button>)}
    </div>}
    <CenterContent center={center} setupLibraryId={setup ? setupLibraryId : undefined}/>
  </>;
}

function CenterContent({ center, setupLibraryId }: {
  center: ReturnType<typeof useOmniCenter>; setupLibraryId?: string;
}) {
  const setup = !!setupLibraryId;
  const { data, notice, error, checking, reload, mutation, busy, draft, conflict, discard, edit, submit, wait, uncertain, unresolved } = center;
  const refresh = <Button type="button" variant="ghost" size="sm" disabled={checking || !!mutation} onClick={reload}>
    <RefreshCw size={14} aria-hidden className={checking ? "motion-safe:animate-spin" : ""}/>刷新状态
  </Button>;
  if (!data) return <Card className="flex flex-wrap items-center justify-between gap-3 rounded-2xl text-sm">
    <p role="status">{error || "正在读取连接与同步状态…"}</p>{refresh}
  </Card>;
  const { publisher, methods, probe, sync, canProbe } = data;
  const { source, automaticAllowed, canManage, canSync, lastReceipt, lastSyncAt, lastWithdrawalAt } = publisher;
  const archive = source === "archive";
  const policy = draft?.policy ?? data.policy;
  const presets = !methods.configured || methods.probeOnly;
  const testing = unresolved === "probe" || active(probe);
  const latestProbe = testing || error ? null : probe;
  return <section aria-label={setup ? "新库试接收" : "Omni 管理"} className="space-y-4 text-sm [overflow-wrap:anywhere]">
    <Card className="space-y-4 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{setup ? "新库接收测试" : "服务连接"}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {refresh}
          <Button type="button" size="sm" variant="outline" disabled={!!draft || busy || !canProbe} onClick={() => void submit("probe")}>
            <Radio size={14} aria-hidden/>{active(probe) || mutation === "probe" ? "测试中…" : "测试连接"}
          </Button>
        </div>
      </div>
      {setup && <div className="space-y-1 text-xs leading-5 text-muted-foreground">
        <p>预备库 · <span className="font-medium text-foreground">{setupLibraryId}</span></p>
        <p>在这里手动接收并验证新案例。当前灵感库保持不变，试接收不会自动切换。</p>
      </div>}
      <div className={setup ? "" : "grid gap-4 sm:grid-cols-2"}>
        <div className="rounded-xl bg-muted/60 p-4">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            <FileImage size={16} aria-hidden/>案例发布源
            {archive ? <Badge tone="neutral">固定归档</Badge> : !publisher.enabled ? <Badge>未启用</Badge> :
              <Connection configured={source === "publisher"} result={latestProbe?.publisher}/>}
          </div>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">{archive ? "可在灵感页核对固定归档，无法接收新案例和实时撤回。" :
            !canManage ? "请由部署管理员核对共享库、接收地址与读取权限。" :
            !data.policy.receiveEnabled ? "已暂停接收新灵感，仍会检查撤回。" :
            setup ? "请先测试连接，再手动接收。测试通过后仍需核对接收结果。" :
            automaticAllowed && data.policy.autoSync ? "自动接收 · 每 " + data.policy.intervalMinutes + " 分钟检查一次。" :
            "当前通过手动接收更新。"}</p>
        </div>
        {!setup && <div className="rounded-xl bg-muted/60 p-4">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            <Search size={16} aria-hidden/>Omni 方法库
            <Connection configured={methods.configured || !!methods.probeOnly} result={latestProbe?.methods}/>
          </div>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">{methods.probeOnly
            ? "仅限接口测试。Sol 模型研究尚未开放，测试内容不会发送给模型。"
            : presets
            ? "尚未接入专用只读服务，下方方法设置可提前保存。"
            : !data.policy.allowSearch ? "已暂停方法检索。" : "按项目权限提供方法研究，连接测试不调用模型。"}</p>
        </div>}
      </div>
      <div className="space-y-1 text-xs leading-5" aria-live="polite">
        <TaskNote name={unresolved==="probe" ? "历史记录 · 连接测试" : "连接测试"} task={probe}/>
        {!canProbe && <p className="text-muted-foreground">当前没有可测试的实时连接。</p>}
        {notice && <p role="status" className="text-accent-deep">{notice}</p>}
        {uncertain && <p role="alert" className="text-destructive">
          本次{uncertain==="probe" ? "连接测试" : "同步"}未收到任务编号，结果待确认。请核对后台记录，不要重复提交。
        </p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div>
          <h2 className="font-semibold">{archive ? "归档核对记录" :
            unresolved==="sync" || active(sync) ? "历史同步记录" : "最近同步记录"}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{lastSyncAt ? date(lastSyncAt) : "尚无成功记录"}
            {lastWithdrawalAt && !archive && " · 最近核对撤回 " + date(lastWithdrawalAt)}</p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={!!draft || busy || !canSync} onClick={() => void submit("sync")}>
          <RefreshCw size={14} aria-hidden className={active(sync) ? "motion-safe:animate-spin" : ""}/>
          {active(sync) || mutation === "sync" ? "处理中…" : archive ? "核对固定归档" : setup ? "手动接收新库" : "立即同步"}
        </Button>
      </div>
      {lastReceipt && <dl className="grid grid-cols-2 gap-y-3 sm:grid-cols-4">{metrics.map(([key, label]) =>
        <div key={key} className="border-l border-border pl-4 first:border-0 first:pl-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums">{lastReceipt[key]}</dd>
        </div>)}</dl>}
      <div role="status" className="text-xs leading-5">
        <TaskNote name={archive ? "归档核对" : unresolved==="sync" ? "历史记录 · 同步任务" : "同步任务"} task={sync}/>
        {active(sync) && sync?.progress && !error && <div className="my-2 max-w-md"><OmniTransferMeter progress={sync.progress}/></div>}
        {active(sync) && !error && <p className="text-muted-foreground">分批接收可能需要较长时间。可关闭页面，稍后返回查看。全部校验通过后更新统计。</p>}
      </div>
    </Card>
    {setup ? <Card className="min-w-0 rounded-2xl px-4 sm:px-5">
      <Toggle label="允许新库手动接收" checked={canManage && policy.receiveEnabled} disabled={!canManage || wait || conflict}
        hint="暂停会停止新库接收，保留已接收的内容并继续检查撤回。"
        onChange={receiveEnabled => edit({ receiveEnabled })}/>
    </Card> : <fieldset disabled={wait || conflict} className="grid min-w-0 items-start gap-4 md:grid-cols-2">
      <Card className="min-w-0 rounded-2xl p-4 sm:p-5">
        <h2 className="mb-1 flex items-center gap-2 font-semibold"><Clock3 size={17} aria-hidden/>案例更新</h2>
        <OmniReceptionControls value={policy} canManage={canManage} automaticAllowed={automaticAllowed} onChange={edit}/>
        <div className="border-t border-border">
          <Toggle label="允许研究已授权的原始参考图" checked={policy.allowImages}
            hint="仅影响灵感问答与案例研究。保留原图浏览权限，研究前仍逐张核对授权。"
            onChange={allowImages => edit({ allowImages })}/>
        </div>
      </Card>
      <Card className="min-w-0 rounded-2xl p-4 sm:p-5">
        <h2 className="mb-1 flex flex-wrap items-center gap-2 font-semibold"><Sparkles size={17} aria-hidden/>Sol 研究权限
          {presets && <Badge>仅预设</Badge>}
        </h2>
        <div className="divide-y divide-border">
          <Toggle label="主动检索 Omni 方法" checked={policy.allowSearch}
            hint="关闭后同时停用方法阅读和方案引用。" onChange={allowSearch => edit({ allowSearch })}/>
          <Toggle label="阅读方法详情" checked={policy.allowRead} disabled={!policy.allowSearch}
            onChange={allowRead => edit({ allowRead })}/>
          <Toggle label="在文字方案中引用研究成果" checked={policy.allowPlan} disabled={!policy.allowRead}
            hint="方法原文和案例图片不会随方案自动用于生图。" onChange={allowPlan => edit({ allowPlan })}/>
          <Toggle label="服务异常时独立构思" checked={policy.independentFallback}
            hint="自动研究可沿用已获准的资料。深度研究需要可核验的依据。"
            onChange={independentFallback => edit({ independentFallback })}/>
        </div>
      </Card>
    </fieldset>}
    {draft && <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-3 shadow-lg">
      <p role="status" className="text-xs leading-5">{conflict ? "其他管理员已更新设置。请载入最新设置后重新调整。" :
        error ? "状态待核对，修改仍保留。" : "修改尚未保存。保存后可测试连接或手动同步。"}</p>
      <div className="flex gap-2">
        <Button type="button" variant="ghost" disabled={!!mutation} onClick={discard}>{conflict ? "载入最新设置" : "放弃修改"}</Button>
        <Button type="button" disabled={wait || conflict} onClick={() => void submit("save")}>
          {mutation === "save" ? "正在保存…" : "保存设置"}
        </Button>
      </div>
    </div>}
  </section>;
}
