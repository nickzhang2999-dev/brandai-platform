"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { InspirationLibraryCreateResult, InspirationReceiveStatus, InspirationReceptionSaved, InspirationReceptionUpdate } from "@brandai/contracts";
import { Button } from "@brandai/ui";
import { ApiFetchError, apiFetch } from "@/lib/client";
import { automaticReception, ReceiveProgress } from "./inspiration-receive-summary";
import { inspirationRead } from "./inspiration-request";

const active = (status?: string) => status === "PENDING" || status === "RUNNING";

function useInspirationReceiveStatus(wsId: string, userId: string | undefined, enabled: boolean, setupOnly: boolean) {
  return useQuery({
    queryKey: ["inspiration-receive", wsId, userId],
    queryFn: async ({ signal }) => InspirationReceiveStatus.parse(await inspirationRead(
      `/api/workspaces/${encodeURIComponent(wsId)}/inspiration/sync`, signal, userId ? {"X-Novart-User":userId} : undefined)),
    enabled, retry: false, networkMode: "always", refetchOnReconnect: true,
    refetchInterval: query => active(query.state.data?.task?.status) ? 2000 : setupOnly ? false : 15000,
  });
}

type Receipt = NonNullable<NonNullable<InspirationReceiveStatus["task"]>["receipt"]>;
function ReceiptSummary({ receipt }: { receipt?: Receipt | null }) {
  if (!receipt) return <p role="status">接收检查已完成。本次没有可核实的变更统计。</p>;
  const changed = receipt.added + receipt.updated + receipt.removed;
  return <div role="status" className="break-words">
    <p className="font-medium">{receipt.source === "archive" ? "固定归档核对完成" : "发布源检查完成"}{changed ? "。" : "，可见案例没有变化。"}</p>
    <p>新增 {receipt.added} 个 · 更新 {receipt.updated} 个 · 移除 {receipt.removed} 个 · 未变 {receipt.unchanged} 个</p>
    <p className="text-muted-foreground">
      {receipt.newImages === null ? "新增图片未计量" : `首次计入日额度的图片 ${receipt.newImages} 张`}
      {receipt.initializedImages ? ` · 初始化另计 ${receipt.initializedImages} 张` : ""}
      {receipt.toReleaseId && <span className="break-all"> · 核对后版本 {receipt.toReleaseId}</span>}
    </p>
  </div>;
}

/** The header, activity panel and chat share one poll and one mutation lock. */
export function useInspirationReceive(wsId: string, userId: string | undefined, enabled: boolean, setupOnly: boolean) {
  const cache = useQueryClient();
  const base = `/api/workspaces/${encodeURIComponent(wsId)}/inspiration`;
  const [submitting, setSubmitting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<{previous?:string; id?:string} | null>(null);
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const submittingRef = useRef(false);
  const alive = useRef(true);
  const completed = useRef<string | null>(null);
  const status = useInspirationReceiveStatus(wsId,userId,enabled,setupOnly);
  // Preserve a visible settings editor across a failed background read. A
  // permission or identity error still drops the complete panel immediately.
  const interrupted = status.isError && status.error instanceof ApiFetchError &&
    (status.error.status === 0 || status.error.status === 408 || status.error.status >= 500);
  const data = enabled && (status.isSuccess || interrupted && status.data?.reception) ? status.data : undefined;
  const task = data?.task;
  const archive = data?.source === "archive";
  const canInitialize = data?.canInitializeSharedLibrary === true;
  const paused = data?.source === "publisher" && data.reception?.receiveEnabled === false;
  const deadline = active(task?.status) && task?.expiresAt ? Date.parse(task.expiresAt) : 0;
  const expired = active(task?.status) && (!deadline || deadline <= now);
  const running = Boolean(task && active(task.status) && !expired);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    // A previous successful task cannot confirm a newer request whose response was lost.
    if (!unconfirmed || status.isFetching || status.isError || !data) return;
    const tracked = unconfirmed.id;
    if (tracked ? tracked === task?.id || data.reception?.history.some(row => row.id === tracked)
      : task && unconfirmed.previous !== task.id) {
      setUnconfirmed(null);
      setNotice("");
    }
  }, [status.isFetching, status.isError, data, task, unconfirmed]);
  useEffect(() => {
    // Nothing displays elapsed seconds. Wake once at the actual deadline,
    // even if a stalled connection delays the next server poll.
    if (!deadline || expired) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, Math.max(0, deadline-Date.now())+1));
    return () => clearTimeout(timer);
  }, [deadline, expired, now]);
  useEffect(() => {
    if (task?.status !== "SUCCEEDED" || completed.current === task.id) return;
    completed.current = task.id;
    for (const prefix of ["inspiration", "inspiration-detail", "inspiration-bookmarks"]) {
      void cache.invalidateQueries({ queryKey: [prefix, wsId] });
    }
  }, [task?.id, task?.status, cache, wsId]);

  async function refreshSetup() {
    const refreshed = await status.refetch();
    if (!refreshed.isSuccess || refreshed.data.sourceLibrary?.kind !== "SHARED") return false;
    if (alive.current) setNotice("公司灵感库已就绪，请查看当前接收来源。");
    for (const prefix of ["inspiration", "inspiration-detail", "inspiration-bookmarks"]) {
      void cache.invalidateQueries({ queryKey: [prefix, wsId] });
    }
    return true;
  }

  async function save(input: InspirationReceptionUpdate) {
    if (submittingRef.current || !status.isSuccess || !userId || !data?.reception?.canManage || data.source !== "publisher" ||
        input.libraryId !== data.sourceLibrary?.id || input.revision !== data.reception.revision) return false;
    submittingRef.current = true;
    setSaving(true);
    try {
      await cache.cancelQueries({ queryKey: ["inspiration-receive", wsId, userId] });
      const receipt = InspirationReceptionSaved.parse(await apiFetch(`${base}/sync`, {
        method: "PUT", body: JSON.stringify(InspirationReceptionUpdate.parse(input)),
        headers: { "X-Novart-User": userId }, signal: AbortSignal.timeout(12000),
      }));
      const result = await status.refetch();
      const current = result.data?.reception;
      if (!result.isSuccess) return "unverified" as const;
      return result.data.sourceLibrary?.id === input.libraryId &&
        current?.revision === receipt.revision && current.receiveEnabled === input.receiveEnabled &&
        current.autoSync === input.autoSync && current.intervalMinutes === input.intervalMinutes;
    } catch (error) {
      // Reconcile a competing administrator or a missing PUT receipt with a read only.
      const result = await status.refetch();
      if (error instanceof ApiFetchError && error.status >= 400 && error.status < 500 && error.status !== 408) return false;
      if (!result.isSuccess) return "unverified" as const;
      const current = result.data.reception;
      if (current?.canManage && result.data.sourceLibrary?.id === input.libraryId) {
        if (current.revision === input.revision) return "unverified" as const;
        if (current.revision > input.revision && current.receiveEnabled === input.receiveEnabled &&
            current.intervalMinutes === input.intervalMinutes && current.autoSync === input.autoSync) return "matches" as const;
      }
      return false;
    } finally {
      submittingRef.current = false;
      if (alive.current) setSaving(false);
    }
  }

  async function submit() {
    if (submittingRef.current || !status.isSuccess || running || unconfirmed || paused || (!canInitialize && !data?.canReceive)) return;
    const setup = canInitialize;
    let setupFailure = "";
    submittingRef.current = true; setSubmitting(true); setNotice("");
    try {
      // Cancel an older GET so it cannot overwrite the immediate post-submit refresh.
      await cache.cancelQueries({ queryKey: ["inspiration-receive", wsId] });
      const signal = AbortSignal.timeout(12000);
      const headers = userId ? {"X-Novart-User":userId} : undefined;
      if (setup) {
        const result = InspirationLibraryCreateResult.parse(await apiFetch(`${base}/library/setup`, {
          method: "POST", body: "{}", headers, signal,
        }));
        if (result.sourceLibrary.kind !== "SHARED") throw new Error("Unexpected library scope");
      } else {
        const library = data?.sourceLibrary;
        const query = library?.kind === "SHARED" ? `?libraryId=${encodeURIComponent(library.id)}` : "";
        const result = await apiFetch<{id:string}>(`${base}/sync${query}`, { method: "POST", headers, signal });
        if (alive.current) {
          setUnconfirmed({ previous: task?.id, id: result.id });
          setNotice("已提交接收请求，正在读取后台进度。可以离开页面，稍后回来查看。");
        }
      }
    } catch (error) {
      if (setup) {
        if (error instanceof ApiFetchError && error.status >= 400 && error.status < 500) setupFailure = error.message;
      } else if (alive.current) {
        if (error instanceof ApiFetchError && error.status >= 400 && error.status < 500 && error.status !== 408) setNotice(error.message);
        else {
          setUnconfirmed({ previous: task?.id });
          setNotice("接收请求暂未确认，请核对接收记录。系统不会自动重复提交。");
        }
      }
    } finally {
      // The status read reconciles a lost POST response without issuing another write.
      if (setup) {
        const ready = await refreshSetup();
        if (!ready && alive.current) setNotice(setupFailure || "初始化结果暂未确认，请重新读取状态后再操作。");
      } else await status.refetch();
      submittingRef.current = false;
      if (alive.current) setSubmitting(false);
    }
  }

  const disabledReason = canInitialize ? null : status.isPending ? "正在读取接收状态…"
    : status.isError ? status.error instanceof ApiFetchError && status.error.status===409 ? status.error.message : "暂时无法读取接收状态，请刷新后再操作。"
    : !status.data?.enabled ? "灵感接收尚未开放。" : !status.data.configured ? status.data.canReceiveReason || "接收连接尚未配置，请联系管理员。"
      : paused ? "公司灵感库已暂停接收，已有案例仍可浏览。"
      : !status.data.canReceive ? status.data.canReceiveReason || "当前账号不能接收新灵感，请联系公司灵感库管理员；已有案例仍可浏览。" : null;
  return {
    status, data, task, archive, canInitialize, paused, expired, running, submitting, saving, notice, interrupted,
    refreshSetup, submit, save, disabledReason, unconfirmed,
    disabled: Boolean(disabledReason || !status.isSuccess || submitting || saving || running || unconfirmed),
    state: status.isError || expired || (task?.status === "FAILED" && !task.stopReason) ? "error" : running || submitting ? "running" : "idle",
  };
}

export type ReceiveController = ReturnType<typeof useInspirationReceive>;

export default function InspirationReceive({ receive, setupOnly, setupFallback }: {
  receive: ReceiveController; setupOnly: boolean; setupFallback?: ReactNode;
}) {
  const { status, task, archive, canInitialize, paused, expired, running, submitting, notice,
    refreshSetup, submit, disabledReason, disabled, unconfirmed } = receive;
  if (setupOnly && !canInitialize && !submitting && !notice) return setupFallback ?? null;
  return <section aria-label="灵感接收" className="mb-4 rounded-2xl border border-border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-60"><h2 className="text-sm font-semibold">{archive ? "固定归档 · 手动核对" : "灵感接收"}</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">
        {canInitialize ? "首次接收前需初始化公司灵感库。库归属绑定到当前品牌的所有者，后续可按已有品牌权限使用。"
          : archive ? "当前预览只读取指定版本的归档。重复核对不会拉取 Omni 的新案例或实时撤回记录。"
          : status.isError || !status.data?.configured ? "连接确认后可查看接收范围和更新方式。"
          : paused ? "暂停期间不会接收新案例，后台仍会检查撤回记录。"
          : status.data?.sourceLibrary?.kind === "SHARED"
          ? (status.data.reception ? automaticReception(status.data) : status.data.mode === "automatic")
            ? "公司灵感库定期检查发布源。也可以手动接收已发布的案例。" : "公司灵感库手动接收已发布的案例。后台单独检查撤回记录。"
          : status.data?.sourceLibrary?.kind === "WORKSPACE"
            ? "接收与当前品牌匹配的已发布案例，仅更新当前品牌私有库；公司共享库需由管理员另行接入。"
            : "读取当前灵感库的接收范围和后台状态，确认后可接收已发布案例。"}
      </p></div>
      <Button type="button" onClick={() => void submit()} disabled={disabled}>
        {canInitialize ? submitting ? "正在初始化…" : "初始化公司灵感库"
          : submitting ? "正在提交…" : running ? task?.status === "PENDING" ? "接收排队中…" : "正在接收…" : archive ? "核对固定归档" : "接收最新灵感"}
      </Button>
    </div>
    {disabledReason && <p role="status" className="mt-3 text-xs text-muted-foreground">{disabledReason}</p>}
    {receive.data?.sourceLibrary?.kind === "WORKSPACE" && <p className="mt-2 text-xs text-muted-foreground">当前显示品牌原有灵感库；原有内容不会自动转入公司共享范围。</p>}
    {(status.isError || unconfirmed || (canInitialize && notice)) && <button type="button" className="mt-2 text-xs text-primary underline"
      onClick={() => void (setupOnly ? refreshSetup() : status.refetch())}>重新读取接收状态</button>}
    {!status.isError && notice && notice!==disabledReason && <p role="status" className="mt-3 text-xs leading-5 text-muted-foreground">{notice}</p>}
    {task && <div className="mt-3 border-t border-border pt-3 text-xs leading-5" aria-live="polite">
      {unconfirmed && <p className="mb-1 font-medium">上次记录</p>}
      {running ? <ReceiveProgress task={task} />
        : task.stopReason ? <p role="status" className="text-muted-foreground">{task.error || "上次接收任务已按设置停止。"}</p>
        : expired || task.status === "FAILED" ? <p role="alert" className="text-destructive">{expired ? "本次接收已超时，请先刷新状态；确认未完成后可再次点击接收。" : task.error || "本次接收未完成，可以再次点击接收。"} 已有案例保留。</p>
          : <ReceiptSummary receipt={!receive.data?.source || task.receipt?.source === receive.data.source ? task.receipt : null} />}
      <p className="mt-1 text-muted-foreground">最近状态时间：{new Date(task.updatedAt).toLocaleString("zh-CN")}</p>
    </div>}
  </section>;
}
