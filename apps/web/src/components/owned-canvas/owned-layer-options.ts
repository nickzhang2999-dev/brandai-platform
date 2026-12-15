import type { DecompositionInput, DecompositionTask, GenerationInput, GenerationTask } from "./owned-editor-api";

export type OwnedLayerMode = "AUTO" | "MANUAL";
type PsdSelection = Pick<GenerationInput, "psdLayerMode" | "psdLayerCount"> | Pick<GenerationTask, "psdLayerMode" | "psdLayerCount">;

/** Legacy requests with only a count are manual. A null count is not an
 * unrequested PSD when the immutable request explicitly chose AUTO. */
export function ownedPsdSelection(value?: PsdSelection | null) {
  return { requested: value?.psdLayerMode === "AUTO" || value?.psdLayerCount != null,
    mode: value?.psdLayerMode === "AUTO" ? "AUTO" as const : "MANUAL" as const,
    count: value?.psdLayerCount ?? 4 };
}
export function matchesOwnedPsdSelection(input: GenerationInput, task: GenerationTask) {
  const wanted = ownedPsdSelection(input), received = ownedPsdSelection(task);
  return wanted.requested === received.requested && (!wanted.requested || wanted.mode === received.mode
    && (wanted.mode === "AUTO" || wanted.count === received.count));
}
export function matchesOwnedDecomposition(input: DecompositionInput, task: DecompositionTask) {
  const mode = input.layerMode ?? "MANUAL";
  return input.mutationId === task.mutationId && input.projectId === task.projectId
    && input.assetId === task.assetId && input.assetSha256 === task.assetSha256 && input.sourceShapeId === task.sourceShapeId
    && input.documentRevision === task.documentRevision && mode === (task.layerMode ?? "MANUAL")
    && (mode === "AUTO" || input.layerCount === (task.requestedLayerCount ?? task.layerCount));
}
export function ownedLayerTaskTitle(task: DecompositionTask) {
  if (task.status === "SUCCEEDED") return `${task.layers.length} 个图片图层`;
  if ((task.layerMode ?? "MANUAL") !== "AUTO") return `${task.layerCount} 层分解`;
  return task.analysisStatus === "SUCCEEDED" ? `按内容拆分 · ${task.layerCount} 层方案` : "按内容自动分层";
}
export function ownedLayerTaskStatus(task: DecompositionTask) {
  if (task.status === "SUCCEEDED") return "图层已保存";
  if (task.status === "FAILED") return "未完成，原图保留";
  if (Date.parse(task.expiresAt) <= Date.now()) return "等待确认超时，可刷新任务";
  if (task.workflow?.stage === "CHECKING_AND_SAVING") return "正在检查并保存图层";
  if (task.layerMode === "AUTO" && ["PENDING", "RUNNING"].includes(task.analysisStatus)) {
    return task.analysisStatus === "RUNNING" ? "正在分析图片内容" : "等待内容分析";
  }
  return task.status === "RUNNING" ? "正在拆分图层" : "等待处理";
}

export function partitionOwnedLayerTasks(tasks: DecompositionTask[]) {
  const sorted = [...tasks].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { current: sorted.filter((task, index) => index === 0 || ["PENDING", "RUNNING"].includes(task.status)),
    history: sorted.filter((task, index) => index !== 0 && !["PENDING", "RUNNING"].includes(task.status)) };
}

/** Asset identity survives moves and canvas revisions. Keep a different
 * placement of the same asset distinct when offering a saved result. */
export function ownedLayerChoices(tasks: DecompositionTask[], projectId: string, source?: { id: string; assetId?: string; assetSha256?: string }) {
  const same = source?.assetId && source.assetSha256 ? tasks.filter(task => task.projectId === projectId
    && task.assetId === source.assetId && task.assetSha256 === source.assetSha256)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)) : [];
  const saved = same.filter(task => task.status === "SUCCEEDED" && task.layers.length >= 2);
  const reuse = saved.find(task => task.sourceShapeId === source?.id) ?? saved[0];
  const active = same.find(task => task.status === "PENDING" || task.status === "RUNNING");
  const recovery = same.find(task => task.status === "FAILED" && task.canRetryArchive);
  const failed = same[0]?.status === "FAILED" && !same[0].canRetryArchive ? same[0] : undefined;
  const priority = [active, recovery, reuse, failed].filter((value): value is DecompositionTask => !!value);
  return { reuse, active, recovery, priority, latestId: same[0]?.requestId };
}

/** Only a known, definitive content-plan rejection offers the shortcut.
 * Timeouts and upstream failures can also say "未调用分层模型". */
export function canChooseManualLayers(task: DecompositionTask) {
  return task.status === "FAILED" && task.layerMode === "AUTO" && task.analysisStatus === "FAILED"
    && !task.canRetryArchive && !!task.error?.includes("未调用分层模型")
    && (task.error.endsWith("可改为手动指定层数。") || task.error.startsWith("图片未得到可靠的可拆分内容方案"));
}

export function ownedLayerTaskNotice(task: DecompositionTask) {
  if (task.status === "SUCCEEDED") return `图片图层已保存，${ownedLayerQualityLabel(task)}。可查看原图对照，再展开到画布或下载 PSD；文字仍是图片。`;
  if (task.status === "FAILED") return task.error || "分层未完成，原图片保留。任务已停止，不会自动重复调用模型。";
  if (Date.parse(task.expiresAt) <= Date.now()) return "分层等待已超时，请刷新查看最终结果；不会自动重新提交。";
  return `${ownedLayerTaskStatus(task)}。关闭页面后任务仍会继续，可稍后回到此项目查看。`;
}

export function ownedLayerQualityLabel(task: DecompositionTask) {
  if (!task.quality) return "尚未做质量初检";
  if (task.quality.status === "REVIEW_REQUIRED") return "质量初检发现需复核的问题";
  if (task.quality.status === "UNAVAILABLE") return "质量初检暂不可用";
  return "像素初检未见明显重合成差异";
}
