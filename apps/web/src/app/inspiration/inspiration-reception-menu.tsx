"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, History, RefreshCw, Settings2, X } from "lucide-react";
import { Button } from "@brandai/ui";
import type { InspirationReceiveStatus, InspirationReceptionUpdate, OmniReceptionPreferences } from "@brandai/contracts";
import { OmniReceptionControls } from "@/components/OmniReceptionControls";
import type { ReceiveController } from "./inspiration-receive";
import { automaticReception, ReceiveProgress, ReceiveSummary, receiveTime } from "./inspiration-receive-summary";

type Reception = NonNullable<InspirationReceiveStatus["reception"]>;

function RecentReceipts({ history }: Pick<Reception, "history">) {
  if (!history.length) return <p className="py-5 text-sm text-muted-foreground">暂无接收记录</p>;
  return <ol className="divide-y divide-border text-xs leading-5">
    {history.map(({ id, status, updatedAt, receipt, error, stopReason }) => <li key={id} className="py-3">
      <div className="flex items-center justify-between gap-2">
        <time dateTime={updatedAt} className="font-medium">{receiveTime(updatedAt)}</time>
        {stopReason ? <span className="text-muted-foreground">已停止</span>
          : status === "FAILED" ? <span className="text-destructive">未完成</span>
          : <span className="text-accent-deep">{receipt?.source === "archive" ? "固定归档核对" : "已完成"}</span>}
      </div>
      <p className="mt-1 text-muted-foreground">{error || (receipt
        ? `新增 ${receipt.added} · 更新 ${receipt.updated} · 移除 ${receipt.removed} · 未变 ${receipt.unchanged}`
        : "暂无可核实的变更统计。")}</p>
    </li>)}
  </ol>;
}

/** Keep the trigger in the gallery toolbar and let the native dialog manage
 * focus, keyboard dismissal and layering over the gallery's other controls. */
export function ReceptionMenu({ receive, needsAttention }: { receive: ReceiveController; needsAttention: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const [draft, setDraft] = useState<InspirationReceptionUpdate>();
  const [feedback, setFeedback] = useState("");
  const { data, archive, paused, saving, submitting, running, task, notice, unconfirmed } = receive;
  const config = data?.reception;
  const libraryId = data?.sourceLibrary?.id;

  useLayoutEffect(() => {
    const element = panel.current;
    const trigger = button.current;
    if (!open || !element || !trigger) return;
    element.showModal();
    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const maxLeft = innerWidth - element.offsetWidth - 12;
      const maxTop = innerHeight - element.offsetHeight - 12;
      element.style.left = Math.max(12, Math.min(maxLeft, anchor.right - element.offsetWidth)) + "px";
      element.style.top = Math.max(12, Math.min(maxTop, anchor.bottom + 8)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      element.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  if (!config || !data || !libraryId) return null;
  const publisher = data.source === "publisher" && data.configured;
  const editable = publisher && config.canManage;
  const stale = draft && (draft.revision !== config.revision || draft.libraryId !== libraryId);
  const automatic = automaticReception(data);
  const mode = automatic ? `每 ${config.intervalMinutes} 分钟检查一次发布源` : "采用手动接收";
  const last = config.lastReceipt?.source === data.source ? config.lastReceipt : null;
  const label = receive.interrupted ? "待核对" : archive ? "固定归档" : !publisher ? "未配置" : paused ? "已暂停"
    : submitting || running ? "正在接收" : unconfirmed ? "待确认" : needsAttention ? "需检查"
    : !config.lastSyncAt || !last ? "待接收" : automatic ? "自动接收" : "手动接收";
  const dot = label === "自动接收" ? "bg-success" : label === "手动接收" || label === "待确认" || label === "需检查"
    ? "bg-warning" : label === "正在接收" || archive ? "bg-primary" : "bg-muted-foreground/60";

  function edit(changes: Partial<OmniReceptionPreferences>) {
    if (!config || !libraryId) return;
    setFeedback("");
    const { revision, receiveEnabled, autoSync, intervalMinutes } = config;
    const next = { revision, libraryId, receiveEnabled, autoSync, intervalMinutes, ...draft, ...changes };
    setDraft(next.receiveEnabled === receiveEnabled && next.autoSync === autoSync && next.intervalMinutes === intervalMinutes ? undefined : next);
  }

  async function save() {
    if (!draft || stale || saving || receive.interrupted) return;
    const saved = await receive.save(draft);
    if (saved === "unverified") {
      setFeedback("保存结果暂时无法确认。已保留你的修改，请核对后再保存。");
      return;
    }
    setDraft(undefined);
    setFeedback(saved === "matches" ? "已重新核对，当前设置与你的修改一致。"
      : saved ? "接收设置已保存。" : "未确认保存，已重新读取当前设置。请核对后再修改。");
  }

  return <>
    <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" aria-expanded={open}
      aria-label="接收设置" aria-describedby="reception-state" title={`接收设置 · ${label}`} ref={button} className="gap-1.5 rounded-full px-2.5"
      onClick={() => {
        setDraft(undefined); setFeedback(""); setHistory(false); setOpen(true);
        void receive.status.refetch({ cancelRefetch: false });
      }}>
      <span className={`size-1.5 rounded-full ${dot}`} aria-hidden />
      <span id="reception-state" className="border-r border-border pr-2 text-muted-foreground">{publisher && <span className="hidden lg:inline">Omni </span>}{label}</span>
      <Settings2 className="hidden size-3.5 sm:block" aria-hidden />接收设置
    </Button>
    {open && <dialog ref={panel} aria-label="Omni 灵感接收"
      className="fixed inset-auto m-0 max-h-[calc(100dvh-1.5rem)] w-[min(22rem,calc(100vw-1.5rem))] max-w-none overflow-y-auto overscroll-contain rounded-3xl border border-border bg-card p-0 text-foreground shadow-xl backdrop:bg-foreground/10 sm:backdrop:bg-transparent"
      onCancel={event => { if (saving) event.preventDefault(); else setOpen(false); }}
      onClick={event => { if (event.target === event.currentTarget && !saving) setOpen(false); }}>
      <div className="px-5 pb-4 pt-3">
        <header className="flex items-center gap-2 border-b border-border pb-2">
          {history && <Button size="icon" variant="ghost" type="button" aria-label="返回接收设置" className="-ml-2 rounded-full"
            onClick={() => setHistory(false)}><ArrowLeft className="size-4" aria-hidden /></Button>}
          <h2 className="mr-auto text-base font-semibold">{history ? "最近接收记录" : "Omni 灵感接收"}</h2>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className={`size-1.5 rounded-full ${dot}`} />{label}</span>
          <Button size="icon" variant="ghost" type="button" aria-label="关闭接收设置" disabled={saving} className="-mr-2 rounded-full"
            onClick={() => setOpen(false)}><X className="size-4" aria-hidden /></Button>
        </header>
        {receive.interrupted && <div className="mt-3 rounded-xl bg-muted p-3 text-xs leading-5" role="status">
          <p>{draft ? "暂时连不上，已保留你的修改。重新读取后可继续保存。" : "暂时连不上，以下是上次读到的设置。"}</p>
          <button className="mt-1 min-h-8 text-accent-deep underline" type="button"
            disabled={receive.status.isFetching} onClick={() => void receive.status.refetch({ cancelRefetch:false })}>重新读取设置</button>
        </div>}
        {running && task && !receive.interrupted && <ReceiveProgress task={task} />}
        {history ? <RecentReceipts history={config.history} /> : <>
          {editable ? <fieldset disabled={saving || submitting || !!stale} className="min-w-0">
            <legend className="sr-only">公司共享库接收设置</legend>
            <OmniReceptionControls value={draft ?? config} canManage automaticAllowed={config.automaticAllowed} onChange={edit}/>
          </fieldset> : <p className="py-4 text-sm leading-6">
            {archive ? "当前仅核对固定归档，无法接收 Omni 新案例或实时撤回。"
              : !publisher ? "公司共享库尚未配置实时发布源，请联系管理员。"
              : paused ? "公司共享库已暂停接收，已有案例可以继续浏览。"
              : `公司共享库${mode}，由管理员调整设置。`}
          </p>}
          <ReceiveSummary data={data} awaiting={submitting || running || !!unconfirmed} needsAttention={needsAttention} />
          {stale ? <p role="alert" className="mt-3 text-xs text-destructive">设置已更新，请先放弃旧修改再重新选择。</p>
            : draft ? <p role="status" className="mt-3 text-xs text-muted-foreground">{feedback || "保存后将对整个公司共享库生效。"}</p>
            : (feedback || notice || (!task?.stopReason && task?.error)) && <p role="status" className="mt-3 text-xs leading-5 text-muted-foreground">{notice || feedback || task?.error}</p>}
          <div className="mt-4 flex items-center justify-between gap-2">
            {draft && editable ? <>
              <Button type="button" variant="ghost" disabled={saving} onClick={() => { setDraft(undefined); setFeedback(""); }}>放弃修改</Button>
              <Button type="button" className="rounded-full" disabled={saving || !!stale || receive.interrupted} onClick={() => void save()}>{saving ? "正在保存…" : "保存设置"}</Button>
            </> : <>
              <Button type="button" variant="ghost" className="-ml-2 gap-1.5 px-2 text-xs text-muted-foreground"
                onClick={() => setHistory(true)}><History className="size-4" aria-hidden />查看接收记录</Button>
              {unconfirmed ? <Button variant="outline" className="rounded-full" type="button"
                onClick={() => void receive.status.refetch()}>刷新接收状态</Button>
                : (editable || data.canReceive) && <Button type="button" className="rounded-full"
                  disabled={receive.disabled} onClick={() => { setFeedback(""); void receive.submit(); }}>
                  <RefreshCw className={`size-3.5 ${running || submitting ? "motion-safe:animate-spin" : ""}`} aria-hidden />
                  {submitting ? "提交中…" : running ? "接收中…" : archive ? "核对固定归档" : "立即接收"}
                </Button>}
            </>}
          </div>
        </>}
      </div>
    </dialog>}
  </>;
}
