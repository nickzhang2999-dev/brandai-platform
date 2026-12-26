"use client";

import React from "react";
import type { SolPosterReceipt } from "@brandai/contracts";
import type { GenerationTask } from "./owned-editor-api";
import { posterRoleLabels, posterRoles, posterTaskLabel } from "./sol-poster-work";

type Props = {
  brief: SolPosterReceipt;
  generations: readonly GenerationTask[];
  compact?: boolean;
  onOpenTask: (id: string) => void;
};

type Slot = { title: string; id?: string; expectedVersion?: string };

// Keep approved order even when the general task list is reversed or truncated.
function deliverySlots(brief: SolPosterReceipt) {
  const slots: Slot[] = [];
  const add = (title: string, id?: string) => {
    if (id && slots.some(slot => slot.id === id)) return;
    const iteration = brief.iteration;
    const expectedVersion = id && iteration?.targetRequestId === id ? iteration.versionId
      : id && iteration?.editRequestId === id ? iteration.editedVersionId : undefined;
    slots.push({ title, id, expectedVersion });
  };
  if (brief.deliveries) {
    const count = Math.max(brief.deliveries.length, brief.design?.items.length ?? 0);
    for (let index = 0; index < count; index++) {
      const item = brief.design?.items[index];
      add(`第 ${index + 1} 稿` + (item ? ` · ${item.title} · ${item.ratio}` : ""), brief.deliveries[index]);
    }
  }
  if (brief.imageSet) for (const role of posterRoles) add(posterRoleLabels[role], brief.imageSet[role]);
  if (brief.imageRequestId) add(posterRoleLabels.appearance, brief.imageRequestId);
  if (brief.iteration) add("定向修改原稿", brief.iteration.targetRequestId);
  if (brief.iteration?.editRequestId) add("定向修改稿", brief.iteration.editRequestId);
  if (brief.editRequestId) add("修改稿", brief.editRequestId);
  return slots;
}

function deliveryStatus(task: GenerationTask | undefined, expectedVersion?: string) {
  if (!task) return "尚未读取，待核对";
  // A partially archived multi-output task can have both results and an archive failure.
  if (task.status === "SUCCEEDED") {
    if (task.resultState === "FAILED") return task.results.length ? "部分归档失败" : "归档失败";
    if (task.resultState === "READY") {
      if (!task.results.length || (expectedVersion && !task.results.some(r => r.versionId === expectedVersion)))
        return "归档版本待核对";
      return posterTaskLabel(task);
    }
  }
  const label = posterTaskLabel(task.results.length ? { ...task, results: [] } : task);
  return label === "未完成" ? (task.mode === "modify" ? "修改失败" : "生成失败") : label;
}

export function SolCanvasDeliveries({ brief, generations, onOpenTask, compact }: Props) {
  if (brief.withdrawnAt || brief.sessionStopped)
    return <p className="text-xs text-muted-foreground">{brief.withdrawnAt ? "原方案已撤回。" : "原会话已停止。"}</p>;

  const slots = deliverySlots(brief);
  if (!slots.length) return null;
  const works=<section aria-label="原对话作品" className="space-y-2 rounded-xl border border-border p-3 text-xs">
    {!compact && <h4 className="font-semibold">原对话作品</h4>}
    <ol className="space-y-2">
      {slots.map(({ title, id, expectedVersion }, index) => {
        const task = id ? generations.find(item => item.requestId === id) : undefined;
        const status = id ? deliveryStatus(task, expectedVersion) : "没有对应的任务记录";
        return <li key={id ?? index} className="space-y-1 break-words">
          <p className="font-medium">{title}</p>
          <p>{status}{id && <button type="button" className="ml-2 text-primary underline"
            aria-label={`${status === "已归档" ? "查看作品" : "查看任务"} · ${title}`} onClick={() => onOpenTask(id)}>
            {status === "已归档" ? "查看作品" : "查看任务"}
          </button>}</p>
          {task?.results.map(result => <p key={result.versionId} className="break-all text-muted-foreground">
            归档版本 {result.versionId} · {result.width} × {result.height}
          </p>)}
        </li>;
      })}
    </ol>
  </section>;
  return compact ? <details className="space-y-2 text-xs text-muted-foreground">
    <summary>原对话作品 · {slots.length} 项</summary>{works}
  </details> : works;
}
