"use client";

import { useEffect, useRef, useState } from "react";
import { Clock3, FileImage, Radio, RefreshCw, Search, Sparkles } from "lucide-react";
import {
  OmniCenter, OmniCenterAccepted, OmniCenterAction, OmniSettings,
  type OmniCenterTask, type OmniPolicy,
} from "@brandai/contracts";
import { Badge, Button, Card } from "@brandai/ui";
import { apiFetch, ApiFetchError } from "@/lib/client";

const endpoint = "/api/admin/inspiration/omni";
const status = { PENDING: "排队中", RUNNING: "执行中", SUCCEEDED: "已完成", FAILED: "未完成" };
const active = (task: OmniCenterTask | null) => task?.status === "PENDING" || task?.status === "RUNNING";
const date = (at: string) => new Date(at).toLocaleString("zh-CN", { hour12: false });
type Action = "probe" | "sync";
type Pending = { action: Action; id: string };

// The status endpoint is the source of truth. Only reads may repeat. Never let a
// stale receipt or a dropped response enable a second click on the same task.
function useOmniCenter() {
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
    const controller = new AbortController();
    const until = Date.now() + 60_000;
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
          if (Date.now() < until) timer = window.setTimeout(read, 2000);
          else setError("任务结果仍待核对。请稍后刷新状态，系统不会重复提交。");
        }
      } catch (e) {
        if (!controller.signal.aborted && !writing.current) {
          if(e instanceof ApiFetchError && [401,403,404].includes(e.status)) {
            setData(undefined); setDraft(undefined); setPending(undefined);
          }
          setError("无法读取最新状态，请刷新核对。已提交的任务不会自动重发。");
        }
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [refresh, pending]);

  const conflict = !!draft && draft.revision !== data?.revision;
  const wait = checking || !!mutation || !!error;
  const busy = wait || !!pending || !!uncertain || !!data && (active(data.probe) || active(data.sync));
  async function submit(action: Action | "save") {
    if (!data || writing.current || wait || conflict) return;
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
    if (!data || conflict || writing.current) return;
    const policy = { ...(draft?.policy ?? data.policy), ...changes };
    if (!policy.allowSearch) policy.allowRead = false;
    if (!policy.allowRead) policy.allowPlan = false;
    const changed = (Object.keys(policy) as (keyof OmniPolicy)[]).some(key => data.policy[key] !== policy[key]);
    setDraft(changed ? { policy, revision: data.revision } : undefined);
    setNotice("");
  }
  return { data, draft, edit, conflict, discard: () => setDraft(undefined), error, notice, submit, reload, busy, wait, checking, mutation,
    uncertain, unresolved: pending?.action ?? uncertain ?? mutation };
}

function Toggle({ label, hint, checked, disabled, onChange }: {
  label: string; hint?: string; checked: boolean; disabled?: boolean; onChange(value: boolean): void;
}) {
  return <label className="flex items-center justify-between gap-4 py-3">
    <span className="min-w-0">
      <span className="block text-sm font-medium">{label}</span>
      {hint && <span className="mt-1 block text-xs leading-5 text-muted-foreground">{hint}</span>}
    </span>
    <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)}
      className="h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-muted-foreground/40 p-1 transition-colors before:block before:h-4 before:w-4 before:rounded-full before:bg-card before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-4 focus-visible:outline focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none motion-reduce:before:transition-none"/>
  </label>;
}

function TaskNote({ name, task }: { name: string; task: OmniCenterTask | null }) {
  if (!task) return null;
  return <p className={task.status === "FAILED" ? "text-destructive" : "text-muted-foreground"}>
    {name} · {status[task.status]} · <time dateTime={task.at}>{date(task.at)}</time>
    {task.message && <span className="block text-foreground">{task.message}</span>}
  </p>;
}

function Connection({ configured, result }: { configured: boolean; result?: boolean | null }) {
  if (!configured) return <Badge tone="neutral">未配置</Badge>;
  if (typeof result !== "boolean") return <Badge tone="weak">待测试</Badge>;
  return result ? <Badge tone="pass">上次测试通过</Badge> : <Badge tone="danger">测试未通过</Badge>;
}

const metrics = [["added","新增"], ["updated","更新"], ["removed","移除"], ["unchanged","未变"]] as const;

export function OmniCenterPanel() {
  const center = useOmniCenter();
  const { data, notice, error, checking, reload, mutation, busy, draft, conflict, discard, edit, submit, wait, uncertain, unresolved } = center;
  const refresh = <Button type="button" variant="ghost" size="sm" disabled={checking || !!mutation} onClick={reload}>
    <RefreshCw size={14} aria-hidden className={checking ? "motion-safe:animate-spin" : ""}/>刷新状态
  </Button>;
  if (!data) return <Card className="flex flex-wrap items-center justify-between gap-3 rounded-2xl text-sm">
    <p role="status">{error || "正在读取连接与同步状态…"}</p>{refresh}
  </Card>;
  const { publisher, methods, probe, sync, canProbe } = data;
  const { source, automaticAllowed, canSync, lastReceipt, lastSyncAt, lastWithdrawalAt } = publisher;
  const archive = source === "archive";
  const policy = draft?.policy ?? data.policy;
  const presets = !methods.configured;
  const testing = unresolved === "probe" || active(probe);
  const latestProbe = testing || error ? null : probe;
  return <section aria-label="Omni 管理" className="space-y-4 text-sm [overflow-wrap:anywhere]">
    <Card className="space-y-4 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">服务连接</h2>
        <div className="flex flex-wrap items-center gap-2">
          {refresh}
          <Button type="button" size="sm" variant="outline" disabled={!!draft || busy || !canProbe} onClick={() => void submit("probe")}>
            <Radio size={14} aria-hidden/>{active(probe) || mutation === "probe" ? "测试中…" : "测试连接"}
          </Button>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl bg-muted/60 p-4">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            <FileImage size={16} aria-hidden/>案例发布源
            {archive ? <Badge tone="neutral">固定归档</Badge> : !publisher.enabled ? <Badge>未启用</Badge> :
              <Connection configured={source === "publisher"} result={latestProbe?.publisher}/>}
          </div>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">{archive ? "可在灵感页核对固定归档，无法接收新案例和实时撤回。" :
            !publisher.enabled || source === "unconfigured" ? "请由部署管理员核对共享库、接收地址与读取权限。" :
            automaticAllowed && data.policy.autoSync ? "自动同步 · 每 " + data.policy.intervalMinutes + " 分钟检查一次。" :
            "当前通过手动同步接收更新。"}</p>
        </div>
        <div className="rounded-xl bg-muted/60 p-4">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            <Search size={16} aria-hidden/>Omni 方法库
            <Connection configured={methods.configured} result={latestProbe?.methods}/>
          </div>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">{presets
            ? "尚未接入专用只读服务，下方方法设置可提前保存。"
            : !data.policy.allowSearch ? "已暂停方法检索。" : "按项目权限提供方法研究，连接测试不调用模型。"}</p>
        </div>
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
          <h2 className="font-semibold">{archive ? "归档核对记录" : unresolved==="sync" ? "历史同步记录" : "最近同步记录"}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{lastSyncAt ? date(lastSyncAt) : "尚无成功记录"}
            {lastWithdrawalAt && !archive && " · 最近核对撤回 " + date(lastWithdrawalAt)}</p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={!!draft || busy || !canSync} onClick={() => void submit("sync")}>
          <RefreshCw size={14} aria-hidden className={active(sync) ? "motion-safe:animate-spin" : ""}/>
          {active(sync) || mutation === "sync" ? "处理中…" : archive ? "核对固定归档" : "立即同步"}
        </Button>
      </div>
      {lastReceipt && <dl className="grid grid-cols-2 gap-y-3 sm:grid-cols-4">{metrics.map(([key, label]) =>
        <div key={key} className="border-l border-border pl-4 first:border-0 first:pl-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums">{lastReceipt[key]}</dd>
        </div>)}</dl>}
      <div role="status" className="text-xs leading-5"><TaskNote name={archive ? "归档核对" : unresolved==="sync" ? "历史记录 · 同步任务" : "同步任务"} task={sync}/></div>
    </Card>
    <fieldset disabled={wait || conflict} className="grid min-w-0 items-start gap-4 md:grid-cols-2">
      <Card className="min-w-0 rounded-2xl p-4 sm:p-5">
        <h2 className="mb-1 flex items-center gap-2 font-semibold"><Clock3 size={17} aria-hidden/>案例更新</h2>
        <Toggle label="自动接收最新灵感" checked={automaticAllowed && policy.autoSync} disabled={!automaticAllowed}
          hint={!automaticAllowed ? ("当前接收源未开放自动同步。部署允许后将按" + (policy.autoSync ? "预设周期接收。" : "手动模式接收。")) : undefined}
          onChange={autoSync => edit({ autoSync })}/>
        <label className="flex items-center justify-between gap-2 pb-4">
          同步周期
          <select aria-label="同步周期" className="rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:text-muted-foreground"
            value={policy.intervalMinutes} disabled={!automaticAllowed || !policy.autoSync}
            onChange={event => edit({ intervalMinutes: Number(event.target.value) as OmniPolicy["intervalMinutes"] })}>
            {[15, 30, 60, 120].map(n => <option key={n} value={n}>每 {n} 分钟</option>)}
          </select>
        </label>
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
    </fieldset>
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
