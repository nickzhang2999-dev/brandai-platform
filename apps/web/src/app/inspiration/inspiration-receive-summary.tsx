import React from "react";
import type { InspirationReceiveReceipt, InspirationReceiveStatus } from "@brandai/contracts";
import { OmniTransferMeter } from "@/components/OmniTransferMeter";

export function receiveTime(value: string | null) {
  return value ? new Date(value).toLocaleString("zh-CN", {
    month: "long", day: "numeric", hour: "2-digit", minute: "2-digit",
  }) : "暂无记录";
}

export function automaticReception(data: InspirationReceiveStatus) {
  const config = data.reception;
  return data.source === "publisher" && data.configured && data.mode === "automatic" &&
    config?.automaticAllowed && config.receiveEnabled && config.autoSync;
}

const changed = (receipt: InspirationReceiveReceipt) => receipt.added + receipt.updated + receipt.removed > 0;

/** The five recent tasks are a window, not a complete change log. The server
 * associates lastReceipt with the current release; never substitute a past one. */
export function ReceiveSummary({ data, awaiting, needsAttention }: {
  data: InspirationReceiveStatus; awaiting: boolean; needsAttention: boolean;
}) {
  const config = data.reception;
  if (!config) return null;
  const archive = data.source === "archive";
  const publisher = data.source === "publisher" && data.configured;
  const last = config.lastReceipt?.source === data.source ? config.lastReceipt : null;
  const recent = config.history.find(row => row.status === "SUCCEEDED" &&
    row.receipt?.source === data.source && row.receipt && changed(row.receipt));
  const changeAt = last && changed(last) ? config.lastSyncAt : recent?.updatedAt;
  const automatic = automaticReception(data);
  // Schedule windows start at the last successful check. A later failed attempt,
  // quota, queued job or missed check can delay it. Never promise a start time.
  const checked = config.lastSyncAt ? Date.parse(config.lastSyncAt) : 0;
  const expected = checked + config.intervalMinutes * 60_000;
  const now = Date.now();
  const estimate = automatic && !awaiting && !needsAttention && last && checked <= now &&
    expected > now && data.task?.status === "SUCCEEDED" && config.history[0]?.status !== "FAILED";
  return <dl className="space-y-2 rounded-2xl bg-muted px-4 py-3 text-xs tabular-nums">
    <div className="flex justify-between gap-2">
      <dt className="text-muted-foreground">接收来源</dt>
      <dd>{archive ? "固定归档" : publisher ? "Omni 发布源" : "尚未配置"}</dd>
    </div>
    <div className="flex justify-between gap-2">
      <dt className="text-muted-foreground">{archive ? "最近核对" : "最近检查成功"}</dt>
      <dd>{receiveTime(config.lastSyncAt)}</dd>
    </div>
    <div className="flex justify-between gap-2">
      <dt className="text-muted-foreground">当次新增</dt>
      <dd>{last ? `${last.added} 个案例` : "暂无统计"}</dd>
    </div>
    {publisher && <div className="flex justify-between gap-2">
      <dt className="text-muted-foreground">最近已知变更</dt>
      <dd>{changeAt ? receiveTime(changeAt) : "暂无可核实记录"}</dd>
    </div>}
    {publisher && config.receiveEnabled && config.autoSync && <div className="flex justify-between gap-2">
      <dt className="text-muted-foreground">{automatic ? "预计下次检查" : "自动接收"}</dt>
      <dd>{!automatic ? `每 ${config.intervalMinutes} 分钟 · 仅预设` :
        estimate ? receiveTime(new Date(expected).toISOString()) : "待后台确认"}</dd>
    </div>}
  </dl>;
}

/** A long import renews expiresAt between batches. It is not a completion ETA. */
export function ReceiveProgress({ task }: { task: NonNullable<InspirationReceiveStatus["task"]> }) {
  const minutes = Math.floor((Date.now() - Date.parse(task.createdAt)) / 60_000);
  return <div className="mt-2 space-y-1 text-xs leading-5 text-muted-foreground">
    {task.progress && <OmniTransferMeter progress={task.progress}/>}
    <p role="status">{task.progress ? task.progress.stage === "images" ? "整批核验通过后更新灵感库。" : "核对清单后接收图片。"
      : task.progressMessage ?? (task.status === "PENDING" ? "等待后台处理。" : "正在接收并校验。")}
      {minutes > 0 ? `已提交 ${minutes} 分钟。` : ""}可离开页面，稍后查看进度。
    </p>
  </div>;
}
