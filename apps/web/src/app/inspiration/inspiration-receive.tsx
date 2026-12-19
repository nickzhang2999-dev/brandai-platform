"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { InspirationLibraryCreateResult, InspirationReceiveStatus } from "@brandai/contracts";
import { Button } from "@brandai/ui";
import { ApiFetchError, apiFetch } from "@/lib/client";

const active = (status?: string) => status === "PENDING" || status === "RUNNING";

export function useInspirationReceiveStatus(wsId: string, userId?: string, enabled=true, setupOnly=false) {
  return useQuery({
    queryKey: ["inspiration-receive", wsId, userId],
    queryFn: async ({ signal }) => InspirationReceiveStatus.parse(await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/inspiration/sync`, {
      cache: "no-store", headers: userId ? {"X-Novart-User":userId} : undefined, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    })),
    enabled, retry: false,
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

/** Workspace authenticates the consumer; receiving updates its resolved source library. */
export default function InspirationReceive({ wsId, userId, setupOnly, setupFallback, onState }: {
  wsId: string; userId?:string; setupOnly?: boolean; setupFallback?: ReactNode;
  onState?: (state: "running" | "error" | "idle") => void;
}) {
  const cache = useQueryClient();
  const base = `/api/workspaces/${encodeURIComponent(wsId)}/inspiration`;
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now());
  const submittingRef = useRef(false);
  const alive = useRef(true);
  const completed = useRef<string | null>(null);
  const status = useInspirationReceiveStatus(wsId,userId,true,setupOnly);
  const task = status.isError ? null : status.data?.task;
  const archive = !status.isError && status.data?.source === "archive";
  const canInitialize = !status.isError && status.data?.canInitializeSharedLibrary === true;
  const expired = Boolean(task && active(task.status) && (!task.expiresAt || Date.parse(task.expiresAt) <= now));
  const running = Boolean(task && active(task.status) && !expired);
  useEffect(() => {
    onState?.(status.isError || expired || task?.status === "FAILED" ? "error" : running || submitting ? "running" : "idle");
  }, [status.isError, expired, task?.status, running, submitting, onState]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    // A fresh authoritative task supersedes transient submit/uncertain text,
    // including failure and timeout. Never leave "正在读取" beside a failure.
    if (task && !status.isFetching) setNotice("");
  }, [status.dataUpdatedAt, status.isFetching, task, expired]);
  useEffect(() => {
    if (!active(task?.status)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [task?.status]);
  useEffect(() => {
    if (task?.status !== "SUCCEEDED" || completed.current === task.id) return;
    completed.current = task.id;
    setNotice("");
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

  async function submit() {
    if (submittingRef.current || running || status.isError || (!canInitialize && !status.data?.canReceive)) return;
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
        await apiFetch(`${base}/sync`, { method: "POST", headers, signal });
        if (alive.current) setNotice("已提交接收请求，正在读取后台进度。可以离开页面，稍后回来查看。");
      }
    } catch (error) {
      if (setup) {
        if (error instanceof ApiFetchError && error.status >= 400 && error.status < 500) setupFailure = error.message;
      } else if (alive.current) {
        setNotice(error instanceof ApiFetchError && error.status===409 ? error.message :
          "接收请求暂未确认，请查看下方后台状态。请求可能已经受理，系统不会自动重复提交。");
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

  if (setupOnly && !canInitialize && !submitting && !notice) return setupFallback ?? null;
  const disabledReason = canInitialize ? null : status.isPending ? "正在读取接收状态…"
    : status.isError ? status.error instanceof ApiFetchError && status.error.status===409 ? status.error.message : "暂时无法读取接收状态，请刷新后再操作。"
    : !status.data?.enabled ? "灵感接收尚未开放。" : !status.data.configured ? status.data.canReceiveReason || "接收连接尚未配置，请联系管理员。"
      : !status.data.canReceive ? status.data.canReceiveReason || "当前账号不能接收新灵感，请联系公司灵感库管理员；已有案例仍可浏览。" : null;
  return <section aria-label="灵感接收" className="mb-4 rounded-2xl border border-border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-60"><h2 className="text-sm font-semibold">{archive ? "固定归档 · 手动核对" : "灵感接收"}</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">
        {canInitialize ? "首次接收前需初始化公司灵感库。库归属绑定到当前品牌的所有者，后续可按已有品牌权限使用。"
          : archive ? "当前预览只读取指定版本的归档。重复核对不会拉取 Omni 的新案例或实时撤回记录。"
          : status.isError || !status.data?.configured ? "连接确认后可查看接收范围和更新方式。"
          : status.data?.sourceLibrary?.kind === "SHARED"
          ? status.data.mode === "automatic" ? "公司灵感库定期检查发布源。也可以手动接收已发布的案例。" : "公司灵感库手动接收已发布的案例。后台单独检查撤回记录。"
          : status.data?.sourceLibrary?.kind === "WORKSPACE"
            ? "接收与当前品牌匹配的已发布案例，仅更新当前品牌私有库；公司共享库需由管理员另行接入。"
            : "读取当前灵感库的接收范围和后台状态，确认后可接收已发布案例。"}
      </p></div>
      <Button type="button" onClick={() => void submit()} disabled={Boolean(disabledReason) || submitting || running}>
        {canInitialize ? submitting ? "正在初始化…" : "初始化公司灵感库"
          : submitting ? "正在提交…" : running ? task?.status === "PENDING" ? "接收排队中…" : "正在接收…" : archive ? "核对固定归档" : "接收最新灵感"}
      </Button>
    </div>
    {disabledReason && <p role="status" className="mt-3 text-xs text-muted-foreground">{disabledReason}</p>}
    {status.data?.sourceLibrary?.kind === "WORKSPACE" && <p className="mt-2 text-xs text-muted-foreground">当前显示品牌原有灵感库；原有内容不会自动转入公司共享范围。</p>}
    {(status.isError || (canInitialize && notice)) && <button type="button" className="mt-2 text-xs text-primary underline"
      onClick={() => void (setupOnly ? refreshSetup() : status.refetch())}>重新读取接收状态</button>}
    {notice && notice!==disabledReason && <p role="status" className="mt-3 text-xs leading-5 text-muted-foreground">{notice}</p>}
    {task && <div className="mt-3 border-t border-border pt-3 text-xs leading-5" aria-live="polite">
      {running ? <p role="status" className="text-muted-foreground">{task.status === "PENDING" ? "已进入后台队列" : "正在拉取并校验知识包"}，可以刷新或离开页面，任务会继续。最迟处理至 {task.expiresAt ? new Date(task.expiresAt).toLocaleTimeString("zh-CN") : "暂无时限记录"}。</p>
        : expired || task.status === "FAILED" ? <p role="alert" className="text-destructive">{expired ? "本次接收已超时，请先刷新状态；确认未完成后可再次点击接收。" : task.error || "本次接收未完成，可以再次点击接收。"} 已有案例保留。</p>
          : <ReceiptSummary receipt={task.receipt} />}
      <p className="mt-1 text-muted-foreground">最近状态时间：{new Date(task.updatedAt).toLocaleString("zh-CN")}</p>
    </div>}
  </section>;
}
