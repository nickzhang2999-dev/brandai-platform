"use client";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { PersistentImage } from "./owned-editor-api";
import { defectPixels } from "../../lib/sol-defect-box";
type Point = { x: number; y: number };
type Stroke = { points: Point[]; radius: number; rectangle?: [number,number,number,number] };
function drawStrokes(context:CanvasRenderingContext2D, strokes:Stroke[]) {
  for (const stroke of strokes) {
    if (stroke.rectangle) { context.fillRect(...stroke.rectangle); continue; }
    context.lineWidth = stroke.radius * 2;
    context.beginPath();
    if (stroke.points.length === 1) {
      context.arc(stroke.points[0]!.x, stroke.points[0]!.y, stroke.radius, 0, Math.PI * 2);
      context.fill();
    } else {
      stroke.points.forEach((p,i)=>i ? context.lineTo(p.x,p.y) : context.moveTo(p.x,p.y));
      context.stroke();
    }
  }
}
type Props = { source: PersistentImage; name: string; readOnly: boolean; initialInstruction?: string; description?: string; title?: string;
  suggestion?: [number,number,number,number]; finding?:string; reviewPending?:boolean;
  fixedInstruction?: boolean; confirmLabel?: string; onSubmit(mask: string, instruction: string): Promise<void>; onClose(): void };

/** Mask pixels use source dimensions. CSS-scaled painting never becomes a
 * screen-coordinate mask, and a submitted mask is frozen with its target. */
export function OwnedImageMask({ source, name, readOnly, initialInstruction, description, title, fixedInstruction, confirmLabel, onSubmit, onClose, suggestion, finding, reviewPending }: Props) {
  const review = reviewPending !== undefined || !!(finding || suggestion);
  const canvas = useRef<HTMLCanvasElement>(null), strokes = useRef<Stroke[]>([]), active = useRef<{ id: number; stroke: Stroke } | null>(null);
  const [brush, setBrush] = useState(review ? 8 : 28), [count, setCount] = useState(0), [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [verified, setVerified] = useState(false);
  const [instruction, setInstruction] = useState(initialInstruction ?? "擦除涂抹区域中的内容，并自然补全背景"), lock = useRef(false), mounted = useRef(false);
  const editable = ready && !readOnly && !busy && !reviewPending;
  const canSubmit = ready && !readOnly && !busy && count > 0 && !!instruction.trim() && (!review || verified);
  useEffect(() => {
    mounted.current = true; const image = new Image(), timeout = setTimeout(() => { if (mounted.current) setError("原图读取超时，请重新打开，原图保留。"); }, 20_000);
    image.onload = () => { clearTimeout(timeout); if (!mounted.current) return; if (image.naturalWidth !== source.width || image.naturalHeight !== source.height || source.width * source.height > 16_777_216) setError("原图尺寸与结果不一致或超过处理预算。"); else setReady(true); };
    image.onerror = () => { clearTimeout(timeout); if (mounted.current) setError("原图暂不可读，请读取最新素材后重试。"); }; image.src = source.url;
    return () => { mounted.current = false; clearTimeout(timeout); image.src = ""; };
  }, [source.url, source.width, source.height]);
  function render() {
    const node = canvas.current, context = node?.getContext("2d"); if (!node || !context) return;
    context.clearRect(0, 0, node.width, node.height); context.strokeStyle = "rgba(124,92,255,.65)"; context.fillStyle = context.strokeStyle; context.lineCap = "round"; context.lineJoin = "round";
    drawStrokes(context,strokes.current);
  }
  const proposed=suggestion && defectPixels(suggestion,source);
  // The review hint is a drawing aid. Approval is only for the final painted
  // pixels and instruction, including any changes after a previous check.
  function updateSelection() {
    setVerified(false);
    setCount(strokes.current.length);
    render();
  }
  function applySuggestedBox() {
    if (!proposed || !editable || active.current || strokes.current.length) return;
    const {left,top,w,h}=proposed;
    strokes.current.push({points:[],radius:0,rectangle:[left,top,w,h]});
    updateSelection();
  }
  function undo(clear = false) {
    if (!editable || active.current) return;
    if (clear) strokes.current = [];
    else strokes.current.pop();
    updateSelection();
  }
  function point(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(source.width, (event.clientX - rect.left) / rect.width * source.width)), y: Math.max(0, Math.min(source.height, (event.clientY - rect.top) / rect.height * source.height)) };
  }
  function start(event: PointerEvent<HTMLCanvasElement>) {
    event.preventDefault();
    if (!editable || active.current || event.button !== 0) return;
    if (strokes.current.length >= 200) { setError("涂抹笔迹较多，请撤销或清空后继续。"); return; }
    const stroke: Stroke = { points: [point(event)], radius: brush / event.currentTarget.getBoundingClientRect().width * source.width / 2 };
    strokes.current.push(stroke);
    active.current = { id: event.pointerId, stroke };
    event.currentTarget.setPointerCapture(event.pointerId);
    setVerified(false);
    render();
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const current = active.current;
    if (!editable || !current || current.id !== event.pointerId || current.stroke.points.length >= 2000) return;
    const value = point(event), previous = current.stroke.points.at(-1)!;
    if (Math.hypot(value.x - previous.x, value.y - previous.y) > .5) { current.stroke.points.push(value); render(); }
  }
  function finish(event: PointerEvent<HTMLCanvasElement>) {
    if (active.current?.id !== event.pointerId) return;
    if (event.type !== "pointerup" || !editable) strokes.current.pop();
    else move(event);
    active.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    updateSelection();
  }
  async function submit() {
    if (!canSubmit || lock.current || !strokes.current.length || active.current) return; lock.current = true; setBusy(true); setError("");
    const mask = window.document.createElement("canvas"); mask.width = source.width; mask.height = source.height;
    try {
      const context = mask.getContext("2d"); if (!context) throw new Error("蒙版绘制暂不可用。");
      context.fillStyle = "black"; context.fillRect(0, 0, mask.width, mask.height); context.fillStyle = "white"; context.strokeStyle = "white"; context.lineCap = "round"; context.lineJoin = "round";
      drawStrokes(context,strokes.current);
      const encoded = mask.toDataURL("image/png"); if ((encoded.length - encoded.indexOf(",") - 1) * 3 / 4 > 1024 * 1024) throw new Error("蒙版超过 1 MiB，请减少涂抹复杂度后再提交。");
      await onSubmit(encoded, instruction.trim()); if (mounted.current) onClose();
    } catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : "局部修改未完成，原图和蒙版保留。"); }
    finally { mask.width = 0; mask.height = 0; lock.current = false; if (mounted.current) setBusy(false); }
  }
  return <div className="absolute inset-0 z-40 grid place-items-center bg-foreground/15 p-3" onPointerDown={event => event.stopPropagation()}>
    <section role="dialog" aria-modal="true" aria-label={confirmLabel ? title : "图片蒙版擦除"} className="max-h-[calc(100%-24px)] w-full max-w-lg space-y-3 overflow-y-auto rounded-3xl border border-border bg-card p-5 shadow-lg" onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape" && !busy) onClose(); }}>
      <div className="flex items-center gap-2"><h2 className="mr-auto font-semibold">{title ?? `${name} · 擦除并补全`}</h2><button aria-label="关闭蒙版工具" disabled={busy} onClick={onClose}>×</button></div>
      {finding && <p className="rounded-xl bg-muted p-3 text-xs leading-5 break-words">{finding}</p>}
      <p className="text-xs leading-6 text-muted-foreground">{description ?? "涂抹需要修改的区域，结果保存为新图片，原图保留。"}</p>
      <div className={`relative overflow-hidden bg-muted ${review ? "" : "rounded-2xl"}`} style={{ aspectRatio: `${source.width}/${source.height}`, width: `min(100%, calc(45dvh * ${source.width / source.height}))`, marginInline: "auto" }}>
        <img src={source.url} alt={confirmLabel ? "待修改原图" : "待擦除原图"} draggable={false} className="absolute inset-0 h-full w-full object-fill" />
        {proposed && !count && <span aria-hidden className="pointer-events-none absolute border-2 border-dashed border-primary"
          style={{left:proposed.left/source.width*100+"%",top:proposed.top/source.height*100+"%",
            width:proposed.w/source.width*100+"%",height:proposed.h/source.height*100+"%"}}/>}
        <canvas ref={canvas} data-testid="owned-inpaint-mask" width={source.width} height={source.height}
          className={`absolute inset-0 h-full w-full touch-none ${review ? "opacity-75" : ""} ${editable ? "cursor-crosshair" : ""}`}
          onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="mr-auto text-xs">画笔范围 <input aria-label="蒙版画笔范围" type="range" min={4} max={80} value={brush} disabled={!editable} onChange={event => setBrush(Number(event.target.value))} /></label>
        <button type="button" className="text-xs underline disabled:opacity-40" disabled={!editable || !count} onClick={() => undo()}>撤销涂抹</button>
        <button type="button" className="text-xs underline disabled:opacity-40" disabled={!editable || !count} onClick={() => undo(true)}>清空</button>
      </div>
      {proposed && !count && <div className="flex items-center justify-between gap-2 text-xs">
        <span>虚线框可能只标出一部分。范围不准时请直接涂抹。</span>
        <button type="button" disabled={!editable} className="sd-link min-h-8 shrink-0" onClick={applySuggestedBox}>采用建议框</button>
      </div>}
      {review && count > 0 && !reviewPending && <p className="text-xs leading-5 text-muted-foreground">细长部件请检查两端和转折处。漏选可补画，多选可清空重画。</p>}
      <textarea aria-label="蒙版修改说明" className="min-h-20 w-full rounded-2xl border border-border bg-background p-3 text-sm" maxLength={4000} value={instruction} disabled={busy || readOnly || reviewPending} readOnly={fixedInstruction} onChange={event => { setInstruction(event.target.value); setVerified(false); }} />
      {review && count > 0 && !reviewPending && <label className="flex items-center gap-2 text-sm leading-5">
        <input type="checkbox" className="shrink-0 accent-primary" disabled={!editable} checked={verified}
          onChange={event=>{if (!active.current) setVerified(event.target.checked);}} />
        已核对选区完整覆盖问题，未选中要保留的部分
      </label>}
      {error && <p role="alert" className="text-xs leading-6">{error}</p>}
      <button type="button" className="w-full rounded-full bg-primary py-3 text-sm text-primary-foreground disabled:opacity-40" disabled={!canSubmit} onClick={() => void submit()}>{busy ? "正在处理…" : confirmLabel ?? "擦除并补全"}</button>
    </section>
  </div>;
}
