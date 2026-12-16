"use client";

import { useEffect, useRef, useState } from "react";
import type { DecompositionTask } from "./owned-editor-api";
import { LAYER_COMPARISON_TIMEOUT_MS, loadOwnedLayerComparison, type LayerComparisonImages } from "./owned-layer-comparison";
import { ownedLayerQualityLabel } from "./owned-layer-options";
import { StudioLayerSeparation } from "../../lib/studio-layer-separation";
import { OwnedLayerResolution } from "./OwnedLayerResolution";

const control = "rounded-full border border-border bg-card px-3 py-2 text-xs text-foreground disabled:opacity-40";
const checkerboard = { backgroundColor: "rgb(var(--background))", backgroundImage: "conic-gradient(rgb(var(--muted)) 25%, transparent 0 50%, rgb(var(--muted)) 0 75%, transparent 0)", backgroundSize: "16px 16px" };
const warningLabels: Record<string, string> = { COMPOSITE_DIFFERENCE: "重合成与原图存在明显差异", LOCAL_DIFFERENCE: "部分区域有明显变化", WEAK_LAYER: "有图层内容很淡，请检查是否有用", NEAR_DUPLICATE_LAYERS: "有图层内容相近，请检查是否重复", QUALITY_CHECK_UNAVAILABLE: "这次未能完成像素检查" };

export function OwnedLayerQualitySummary({ task }: { task: DecompositionTask }) {
  const quality = task.quality;
  return <div className="space-y-1 rounded-xl bg-accent-soft p-3 text-xs leading-5" data-testid="owned-layer-quality" data-quality={quality?.status ?? "UNCHECKED"}>
    <p className="font-medium">{ownedLayerQualityLabel(task)}</p>
    <OwnedLayerResolution task={task} />
    <p>合成检查只比较整图。请在对照中隐藏或移开主体，确认轮廓、残影和投影。独立图层质量尚未审核。</p>
    {quality?.warnings.length ? <ul className="list-inside list-disc">{quality.warnings.map(warning => <li key={warning}>{warningLabels[warning] ?? "请查看原图与图层对照"}</li>)}</ul> : null}
    {quality?.metrics && <details><summary className="cursor-pointer text-muted-foreground">查看初检详情</summary><p className="mt-1 text-muted-foreground">按 {quality.sampleWidth} × {quality.sampleHeight} 像素预览检查；变化像素约 {(quality.metrics.changedPixelRatio * 100).toFixed(1)}%。{quality.regions.length > 0 && `有 ${quality.regions.length} 处区域需要留意，可在对照中标出。`}</p></details>}
  </div>;
}

// Archived tasks may predate the server check. Use only the bounded, hash-verified
// comparison bitmaps. No archive writes, additional requests or native-size buffers.
function checkArchivedLayers(images: LayerComparisonImages) {
  const canvas = document.createElement("canvas");
  try {
    const { width, height, layers } = images;
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const check = new StudioLayerSeparation(width, height, layers.length);
    for (const [order, layer] of layers.entries()) {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(layer.bitmap, 0, 0);
      check.addDecoded(ctx.getImageData(0, 0, width, height), order);
    }
    return check.finish();
  } catch { return; }
  finally { canvas.width = canvas.height = 0; }
}

/** Mounted only for the one explicitly opened task. All controls are local
 * inspection; they never mutate the canvas, task or provider request. */
export function OwnedLayerComparison({ task, workspaceId, projectId, userId, onLocateRepair }: {
  task: DecompositionTask; workspaceId: string; projectId: string; userId: string;
  onLocateRepair?: () => void;
}) {
  const [attempt, setAttempt] = useState(0), [images, setImages] = useState<LayerComparisonImages | null>(null);
  const [error, setError] = useState(""), [hidden, setHidden] = useState<string[]>([]), [single, setSingle] = useState("");
  const [localReport, setLocalReport] = useState<ReturnType<typeof checkArchivedLayers>>();
  const [showRegions, setShowRegions] = useState(false);
  const [background, setBackground] = useState("checker"), [zoom, setZoom] = useState(1);
  const [moveLayer, setMoveLayer] = useState(""), [moveX, setMoveX] = useState(25);
  const sourceCanvas = useRef<HTMLCanvasElement>(null), compositeCanvas = useRef<HTMLCanvasElement>(null);
  const originalDetail = useRef<HTMLCanvasElement>(null), resultDetail = useRef<HTMLCanvasElement>(null);
  const [detailIndex, setDetailIndex] = useState(0);
  // Polling may replace the task object; only immutable image identity reloads it.
  const identity = JSON.stringify([workspaceId, projectId, userId, task.requestId, task.assetId, task.assetSha256,
    task.sourceWidth, task.sourceHeight, task.layers.map(layer => [layer.assetId, layer.assetSha256, layer.order, layer.width, layer.height, layer.url])]);
  useEffect(() => {
    const controller = new AbortController(); let active = true, loaded: LayerComparisonImages | null = null;
    setLocalReport(undefined); setImages(null); setError(""); setHidden([]); setSingle(""); setShowRegions(false); setMoveLayer(""); setMoveX(25); setZoom(1); setBackground("checker"); setDetailIndex(0);
    const timer = setTimeout(() => {
      if (!active) return;
      controller.abort(); setError("对照加载超时，可重试或下载 PSD 查看。原图和已保存图层不受影响。");
    }, LAYER_COMPARISON_TIMEOUT_MS);
    void loadOwnedLayerComparison(task, workspaceId, projectId, userId, controller.signal).then(value => {
      if (!active || controller.signal.aborted) { value.dispose(); return; }
      loaded = value;
      if (!task.quality?.separation?.contactRegions || task.quality.separation.status === "UNAVAILABLE")
        setLocalReport(checkArchivedLayers(value));
      setImages(value);
    }).catch(reason => { if (active && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : "对照加载失败，请重试。"); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; controller.abort(); clearTimeout(timer); loaded?.dispose(); };
    // Identity fully specifies the immutable task images and authenticated scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, attempt]);
  useEffect(() => {
    const source = sourceCanvas.current, composite = compositeCanvas.current;
    if (!images || !source || !composite) return;
    source.width = composite.width = images.width; source.height = composite.height = images.height;
    const sourceContext = source.getContext("2d"), context = composite.getContext("2d");
    if (!sourceContext || !context) { setError("浏览器暂时无法绘制对照，可下载 PSD 查看。"); return; }
    sourceContext.clearRect(0, 0, images.width, images.height); sourceContext.drawImage(images.source, 0, 0);
    // An empty canvas is intentional. The original never becomes a bottom layer.
    context.clearRect(0, 0, images.width, images.height);
    for (const layer of images.layers) if (single ? layer.assetId === single : !hidden.includes(layer.assetId))
      context.drawImage(layer.bitmap, !single && layer.assetId === moveLayer ? images.width * moveX / 100 : 0, 0);
    return () => { source.width = source.height = composite.width = composite.height = 0; };
  }, [images, hidden, single, moveLayer, moveX]);
  const layers = [...task.layers].sort((a, b) => a.order - b.order);
  // A local review of an older archive must never erase a server warning.
  const server = task.quality?.separation;
  const report = server?.status === "SUSPECTED_RESIDUE" ? server : localReport ?? server;
  const contactReport = localReport ?? server;
  const risk = report?.regions.filter(r => layers[r.upperOrder] && layers[r.lowerOrder]) ?? [];
  const contacts = contactReport?.contactRegions?.filter(r => layers[r.upperOrder] && layers[r.lowerOrder]) ?? [];
  const targets = [...new Set([...risk, ...contacts].map(r => r.upperOrder))];
  if (!targets.length && layers.length > 1) targets.push(layers.length - 1);
  const inspected = !single && (moveLayer && moveX ? moveLayer : hidden.length === 1 ? hidden[0] : "");
  const markers = risk.filter(r => layers[r.upperOrder]?.assetId === inspected);
  const contactMarkers = contacts.filter(r => layers[r.upperOrder]?.assetId === inspected);
  const details = [...markers, ...contactMarkers];
  const detail = details[detailIndex] ?? details[0];
  const localCoordinates = detail && ("matchedPixels" in detail ? report : contactReport) === localReport;
  // Draw matching crops from the actual previews. Do not paint diagnostic
  // overlays into either crop, or reload/upscale the archived assets.
  useEffect(() => {
    const original = originalDetail.current, result = resultDetail.current;
    if (!detail || !images || !original || !result || !sourceCanvas.current || !compositeCanvas.current) return;
    const sx = localCoordinates ? 1 : images.width / task.sourceWidth;
    const sy = localCoordinates ? 1 : images.height / task.sourceHeight;
    const pad = Math.ceil(Math.max(detail.width * sx, detail.height * sy) / 8);
    const left = Math.max(0, Math.floor(detail.left * sx) - pad), top = Math.max(0, Math.floor(detail.top * sy) - pad);
    const width = Math.min(images.width, Math.ceil((detail.left + detail.width) * sx) + pad) - left;
    const height = Math.min(images.height, Math.ceil((detail.top + detail.height) * sy) + pad) - top;
    for (const [to, from] of [[original, sourceCanvas.current], [result, compositeCanvas.current]] as const) {
      to.width = width; to.height = height;
      to.getContext("2d")?.drawImage(from, left, top, width, height, 0, 0, width, height);
    }
    return () => { original.width = original.height = result.width = result.height = 0; };
  }, [detail, localCoordinates, task.sourceWidth, task.sourceHeight, images, hidden, single, moveLayer, moveX]);
  const viewBox = (local: boolean) => local && images ? `0 0 ${images.width} ${images.height}` : `0 0 ${task.sourceWidth} ${task.sourceHeight}`;
  const restore = () => { setSingle(""); setMoveLayer(""); setMoveX(25); setHidden([]); setZoom(1); setDetailIndex(0); };
  const inspect = (order: number, move: boolean) => {
    const layer = layers[order]!;
    setSingle(""); setZoom(1); setDetailIndex(0);
    setMoveLayer(move ? layer.assetId : ""); setHidden(move ? [] : [layer.assetId]);
    const region = risk.find(r => r.upperOrder === order) ?? contacts.find(r => r.upperOrder === order);
    const local = region && ("matchedPixels" in region ? report : contactReport) === localReport;
    const width = local && images ? images.width : task.sourceWidth;
    setMoveX(region && region.left + region.width / 2 >= width / 2 ? -45 : 45);
  };
  const backdrop = background === "checker" ? checkerboard : { backgroundColor: background === "light" ? "#fff" : "#171717" };
  return <div className="space-y-3" data-testid="owned-layer-comparison" data-request-id={task.requestId} data-state={error ? "error" : images ? "ready" : "loading"}>
    {!images && !error && <p role="status" className="text-xs text-muted-foreground">正在读取原图和已保存图层…</p>}
    {error && <div role="alert" className="space-y-2 rounded-xl bg-muted p-3 text-xs leading-5"><p>{error}</p><button type="button" className={control} onClick={() => setAttempt(value => value + 1)}>重新加载对照</button></div>}
    {images && !error && <>
      <section className="space-y-2 rounded-xl border border-border bg-card p-3 text-xs leading-5"
        data-testid="layer-separation" data-result={report?.status ?? "UNAVAILABLE"}>
        <p className="font-medium">{risk.length ? "发现疑似残影" : contacts.length ? "请检查主体下缘" :
          report?.status === "INCONCLUSIVE" ? "未发现明显重复轮廓，仍需检查缺口和投影" : "暂时无法判断残影，请手动移开图层检查"}</p>
        {!!risk.length && <p>实线框标出下层可能保留的轮廓。</p>}
        {!!contacts.length && <p>虚线框标出下层的连续暗线，可能是投影、底座或台面纹理。请对照原图判断。</p>}
        <p className="text-muted-foreground">只改变预览。先移开看原位，再隐藏看下层。</p>
        {targets.map(order => {
          const primary = risk.some(r => r.upperOrder === order) ? risk : contacts;
          const lower = [...new Set(primary.filter(r => r.upperOrder === order).map(r => r.lowerOrder + 1))];
          const active = layers[order]?.assetId === inspected;
          const style = control + " aria-pressed:border-primary aria-pressed:text-primary";
          return <div key={order} className="flex flex-wrap gap-1.5">
            <button type="button" className={style} aria-pressed={active && !!moveLayer} onClick={() => inspect(order, true)}>移开第 {order + 1} 层</button>
            <button type="button" className={style} aria-pressed={active && !moveLayer} onClick={() => inspect(order, false)}>
              隐藏第 {order + 1} 层{lower.length ? `，检查第 ${lower.join("、")} 层` : ""}
            </button>
          </div>;
        })}
        <button type="button" className={control} onClick={restore}>恢复对照</button>
      </section>
      <div className={"grid min-w-0 gap-3 " + (zoom === 1 && inspected ? "grid-cols-2" : "grid-cols-1 sm:grid-cols-2")}>
        <figure className="min-w-0"><figcaption className="mb-2 text-xs font-medium">原图</figcaption><div className="max-h-96 overflow-auto rounded-lg"><div style={{ width: `${zoom * 100}%` }}><canvas ref={sourceCanvas} role="img" aria-label="保留的原图" className="block h-auto w-full rounded-lg border border-border" style={backdrop} /></div></div></figure>
        <figure className="min-w-0"><figcaption className="mb-2 text-xs font-medium">{single ? "单层查看" : moveLayer ? "移开后的原位置" : hidden.length ? "已选图层合成" : "全部图层重合成"}</figcaption><div className="max-h-96 overflow-auto rounded-lg"><div className="relative" style={{ width: `${zoom * 100}%` }}><canvas ref={compositeCanvas} role="img" aria-label="图片图层对照" className="block h-auto w-full rounded-lg border border-border" style={backdrop} />{markers.length > 0 && <svg aria-label="疑似残影区域" className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={viewBox(report === localReport)}>
          {markers.map((r, i) => <rect key={i} x={r.left} y={r.top} width={r.width} height={r.height} fill="none" stroke="rgb(var(--primary))" strokeWidth="2" vectorEffect="non-scaling-stroke"/>)}
        </svg>}{contactMarkers.length > 0 && <svg aria-label="接触边缘复查区域" className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox={viewBox(contactReport === localReport)}>
          {contactMarkers.map((r, i) => <rect key={i} x={r.left} y={r.top} width={r.width} height={r.height} fill="none" stroke="rgb(var(--primary))" strokeWidth="2" strokeDasharray="5 3" vectorEffect="non-scaling-stroke"/>)}
        </svg>}{showRegions && !single && !moveLayer && hidden.length === 0 && <svg aria-label="初检差异区域" className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${task.sourceWidth} ${task.sourceHeight}`}>{task.quality?.regions.map((region, index) => <rect key={index} x={region.left} y={region.top} width={region.width} height={region.height} fill="none" stroke="rgb(var(--primary))" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}</svg>}</div></div></figure>
      </div>
      {detail && <figure className="space-y-2 rounded-xl border border-border p-2 text-xs leading-5">
        <figcaption className="flex flex-wrap items-center justify-between gap-1">
          <span>第 {detail.lowerOrder + 1} 层附近 · {"matchedPixels" in detail ? "疑似残影" : "下缘暗线"}</span>
          {details.length > 1 && <button type="button" className={control} onClick={() => setDetailIndex((details.indexOf(detail) + 1) % details.length)}>
            下一处（{details.indexOf(detail) + 1}/{details.length}）
          </button>}
        </figcaption>
        <div className="grid grid-cols-2 gap-2">
          <div>原图局部<canvas ref={originalDetail} aria-label="原图局部" className="block h-auto max-h-48 w-full rounded-md object-contain" style={backdrop} /></div>
          <div>原位置局部<canvas ref={resultDetail} aria-label="原位置局部" className="block h-auto max-h-48 w-full rounded-md object-contain" style={backdrop} /></div>
        </div>
      </figure>}
      {inspected && <div className="space-y-2 rounded-xl bg-muted p-3 text-xs leading-5">
        <p>仍有轮廓或投影？只需整体排版时，保留原图即可。{onLocateRepair && "要单独移动主体，先查看能否修复背景。"}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={control} onClick={restore}>还原预览，保留原图</button>
          {onLocateRepair && <button type="button" className={control} onClick={onLocateRepair}>查看背景修复选项</button>}
        </div>
      </div>}
      <p className="text-xs leading-5 text-muted-foreground">仅用已保存图层重合成，棋盘格表示透明区域，深浅底色仅用于检查。预览最长边 1024 像素，请重点核对文字、主体和边缘。</p>
      {!!task.quality?.regions.length && <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="accent-primary" checked={showRegions} onChange={event => setShowRegions(event.target.checked)} />标出初检差异区域（全图层结果）</label>}
      <div className="flex flex-wrap gap-3 text-xs"><label>底色 <select aria-label="图层检查底色" className={control} value={background} onChange={event => setBackground(event.target.value)}><option value="checker">棋盘格</option><option value="light">浅色</option><option value="dark">深色</option></select></label><label>放大 <select aria-label="图层检查放大" className={control} value={zoom} onChange={event => setZoom(Number(event.target.value))}><option value={1}>适合窗口</option><option value={2}>2 倍</option><option value={4}>4 倍</option></select></label></div>
      <label className="flex flex-wrap items-center gap-2 text-xs">查看范围<select aria-label="对照查看范围" className={control + " min-w-0 max-w-full"} value={single} onChange={event => { setSingle(event.target.value); setHidden([]); setMoveLayer(""); }}><option value="">重合成</option>{layers.map(layer => <option key={layer.assetId} value={layer.assetId}>{layer.name || `图层 ${layer.order + 1}`}</option>)}</select></label>
      {!single && <fieldset className="flex flex-wrap gap-x-4 gap-y-2"><legend className="mb-2 text-xs text-muted-foreground">开关图层，检查是否混层或缺失</legend>{layers.map(layer => <label key={layer.assetId} className="flex min-w-0 items-center gap-2 text-xs"><input type="checkbox" className="accent-primary" checked={!hidden.includes(layer.assetId)} onChange={event => { setMoveLayer(""); setHidden(values => event.target.checked ? values.filter(id => id !== layer.assetId) : [...values, layer.assetId]); }} /><span className="break-all">{layer.name || `图层 ${layer.order + 1}`}</span></label>)}</fieldset>}
      {!single && <details className="space-y-2 text-xs"><summary className="cursor-pointer">移开图层，检查遮挡处</summary>
        <label className="block">移动对象 <select aria-label="检查时移动的图层" className={control} value={moveLayer} onChange={event => { setMoveLayer(event.target.value); setHidden([]); }}><option value="">不移动</option>{layers.map(layer => <option key={layer.assetId} value={layer.assetId}>{layer.name || `图层 ${layer.order + 1}`}</option>)}</select></label>
        {moveLayer && <label className="block">水平移动 {moveX}%<input aria-label="图层检查移动距离" className="mt-2 w-full accent-primary" type="range" min={-75} max={75} step={5} value={moveX} onChange={event => setMoveX(Number(event.target.value))} /></label>}
        <p className="text-muted-foreground">检查原位置是否有球形补丁、残影或孤立投影。此处移动只影响预览，不改画布、不调用模型。</p>
      </details>}
      {(single || hidden.length > 0 || moveLayer) && <button type="button" className={control} onClick={restore}>恢复全部图层</button>}
    </>}
  </div>;
}
