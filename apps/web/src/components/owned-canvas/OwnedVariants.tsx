"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, PanelsTopLeft, X } from "lucide-react";
import type { OwnedCanvasDocument as Doc } from "../../lib/owned-canvas-model";
import { encodeOwnedCanvas } from "../../lib/owned-canvas-codec";
import {
  createOwnedVariants, fitVariant, planVariantText, readOwnedVariants, syncVariantText, validVariantFrame, variantKeys,
  variantSizes, type OwnedVariant, type VariantAlignment, type VariantPlan, type VariantSize,
} from "../../lib/owned-canvas-variants";
import { canPackageMaster, exportVariantZip } from "../../lib/owned-canvas-variants-zip";

type Props = {
  document: Doc;
  selectedIds: readonly string[];
  readOnly: boolean;
  onChange: (doc: Doc) => void;
  currentDocument: () => Doc | null;
  onNotice: (message: string) => void;
  inspectSet?: (id: string) => void;
};

const button = "inline-flex items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40";
const primary = "rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40";
const toggle = <T,>(list: T[], value: T) => list.includes(value) ? list.filter(v => v !== value) : [...list, value];

export function OwnedVariants(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" data-testid="owned-variants-open" disabled={!!props.document.warnings.length} onClick={() => setOpen(true)}>多尺寸</button>
    {open && createPortal(<VariantsDialog {...props} close={() => setOpen(false)} />, document.body)}
  </>;
}

export function VariantsDialog({ document: doc, selectedIds, readOnly, currentDocument, onChange, onNotice, inspectSet, close, prepared }: Props & { close: () => void; prepared?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const allowed = useRef(!readOnly);
  allowed.current = !readOnly;
  const [busy, setBusy] = useState("");
  const download = useRef<AbortController | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const packaging = seconds !== null;
  useEffect(() => {
    if (!packaging) return;
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [packaging]);
  const [report, setReport] = useState("");
  const [review, setReview] = useState<(VariantPlan & { snapshot: Doc }) | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [sizes, setSizes] = useState<VariantSize[]>([]);

  const [align, setAlign] = useState<VariantAlignment>("center");
  const [includePsd, setIncludePsd] = useState(!!prepared);
  const [includeMaster, setIncludeMaster] = useState(false);
  let links: OwnedVariant[] = [], problem = "";
  try { links = readOwnedVariants(doc); }
  catch { problem = "多尺寸关联读取失败。请保留原稿并重新打开。"; }
  const byId = new Map(doc.items.map(i => [i.id, i]));
  const linked = new Set(links.map(e => e.frame));
  const masters = doc.items.filter(i => i.kind === "frame" && !i.hidden && i.opacity && !i.frameId && !linked.has(i.id));
  const titles = new Map<string, { size: number; text: string }>();
  for (const i of doc.items) {
    if (!i.frameId || i.kind !== "text" || i.hidden || !i.opacity || !i.text?.trim()) continue;
    const size = i.fontSize ?? 24;
    if (size > (titles.get(i.frameId)?.size ?? 0)) titles.set(i.frameId, { size, text: i.text });
  }
  const [master, setMaster] = useState(() => {
    if (prepared) return prepared;
    const selected = byId.get(selectedIds[0] ?? ""), frame = selected?.frameId ?? selected?.id;
    const id = links.find(e => e.frame === frame)?.master ?? frame;
    return masters.find(m => m.id === id)?.id ?? masters[0]?.id ?? "";
  });
  const variants = links.filter(e => e.master === master);
  const [targets, setTargets] = useState<string[]>(() => prepared ? variants.map(e=>e.frame) : []);
  const selected = variants.filter(e => targets.includes(e.frame)).map(e => e.frame);
  const changes = review?.changes.filter(c => picked.includes(c.target)) ?? [];
  const original = masters.find(m => m.id === master);
  const masterAvailable = canPackageMaster(original);
  const downloadCount = selected.length + Number(masterAvailable && includeMaster);
  const canWrite = !readOnly && original && !original.locked && !original.rotation && !original.groupId;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => { download.current?.abort(); element.close(); };
  }, []);

  function reset() {
    setReview(null); setPicked([]); setReport("");
  }
  async function run(action: "create" | "preview" | "sync" | "download") {
    if (busy || download.current) return;
    const controller = action === "download" ? new AbortController() : null;
    download.current = controller;
    if (controller) setSeconds(0);
    setBusy(action === "download" ? "正在逐张导出…" : "正在核对画框…");
    setReport("");
    const active = () => !controller?.signal.aborted && !!dialog.current?.open && currentDocument() === doc && (action === "download" || allowed.current);
    const check = () => { if (!active()) throw new Error("画布或编辑权限已变化，请重新核对。"); };
    try {
      check();
      if (action === "download") {
        let rasterized = 0;
        const zip = await exportVariantZip(doc, master, selected, {
          active, includePsd, includeMaster, signal: controller?.signal,
          onRasterizedText: count => { rasterized = count; },
          progress: (name, index, total, stage) => setBusy(name + " · " + index + " / " + total + " · " + stage),
        });
        check();
        const a = window.document.createElement("a");
        a.href = URL.createObjectURL(zip); a.download = "DeepFlare-" + downloadCount + "-sizes.zip";
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        setReport(rasterized
          ? "已开始下载。PSD 中有 " + rasterized + " 个文字层只保留可见像素，请在 README.txt 中核对各稿层号。"
          : "已开始下载。打开 ZIP 里的 README.txt 查看逐稿说明。");
        return;
      }
      if (action === "preview") {
        const plan = await planVariantText(doc, master, selected);
        check();
        setPicked([]); setReview({ ...plan, snapshot: doc });
        return;
      }
      if (action === "sync" && review?.snapshot !== doc) throw new Error("画布已变化，请重新核对。");
      const next = action === "create" ? await createOwnedVariants(doc, master, sizes, align) : await syncVariantText(doc, master, changes);
      await encodeOwnedCanvas(next);
      check();
      onChange(next);
      reset();
      if (action === "create") {
        setTargets(readOwnedVariants(next).filter(e => e.master === master &&
          (targets.includes(e.frame) || sizes.includes(e.size))).map(e => e.frame));
        setSizes([]);
      }
      const message = action === "create" ? "已在画布右侧创建 " + sizes.length + " 个画框。请检查留白与图文位置。" : "已同步 " + changes.length + " 处文案。请检查文字是否超出边界。";
      setReport(message); onNotice(message);
    } catch (error) {
      setReport(controller?.signal.aborted ? "已停止打包，未下载文件。可调整选择后重新打包。" :
        error instanceof Error ? error.message : "操作未完成，请重新查看画布。");
    } finally {
      download.current = null;
      setSeconds(null);
      setBusy("");
    }
  }

  return <dialog ref={dialog} aria-label="多尺寸交付" onCancel={close} onKeyDown={e => e.stopPropagation()}
    className="m-auto max-h-[92dvh] w-[min(520px,94vw)] overflow-auto rounded-3xl border border-border bg-card p-3 text-foreground shadow-xl backdrop:bg-foreground/30 sm:p-5">
    <div className="mb-4 flex items-center justify-between">
      <h2 className="flex items-center gap-2 font-semibold"><PanelsTopLeft size={18} className="text-primary"/>多尺寸交付</h2>
      <button type="button" className="rounded-full p-2 hover:bg-muted" aria-label="关闭多尺寸" onClick={close}><X size={17}/></button>
    </div>
    {problem || !masters.length ? <p className="text-sm">{problem || "先用画框工具框住要复用的图文，再来这里创建多种尺寸。"}</p> :
    <fieldset disabled={!!busy} className="min-w-0 space-y-4">
      <label className="block text-sm">母稿画框
        <select className="mt-1.5 w-full min-w-0 max-w-full rounded-xl border border-border bg-background p-2" value={master} onChange={e => {
          setMaster(e.target.value); setSizes([]); setTargets([]); setIncludePsd(false); setIncludeMaster(false); setAlign("center"); reset();
        }}>
          {masters.map((f, i) => <option key={f.id} value={f.id}>画框 {i + 1}　{Math.ceil(f.w)} × {Math.ceil(f.h)}　{titles.get(f.id)?.text.slice(0, 20)}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-3 gap-2">
        {variantKeys.map(key => {
          const size = variantSizes[key], entry = variants.find(e => e.size === key);
          const valid = entry ? validVariantFrame(byId.get(entry.frame), key) : !!canWrite;
          const checked = entry ? targets.includes(entry.frame) : sizes.includes(key);
          const fit = original && !entry ? fitVariant(original, key, align) : undefined;
          const unit = 43 / Math.max(size.w, size.h);
          return <label key={key} className={"flex flex-col items-center gap-1 rounded-2xl border py-3 text-xs " +
              (!valid ? "cursor-not-allowed border-border opacity-60" : checked ? "cursor-pointer border-primary bg-accent-soft" : "cursor-pointer border-border hover:bg-muted")}>
            <span aria-hidden className="flex h-12 items-center"><span className="relative block overflow-hidden rounded outline outline-1 outline-border"
              style={{ width: size.w * unit, height: size.h * unit }}>
              {fit && original ? <span className="absolute bg-primary/60" style={{ left: fit.left * unit, top: fit.top * unit,
                width: original.w * fit.scale * unit, height: original.h * fit.scale * unit }}/> :
                <span className="absolute inset-0 grid place-items-center bg-accent-soft text-primary">{checked && valid ? "✓" : ""}</span>}
            </span></span>
            <span className="font-medium"><input type="checkbox" aria-label={size.label} checked={checked} disabled={!valid}
              className="mr-1 accent-primary" onChange={() => { reset(); if (entry) setTargets(toggle(targets, entry.frame)); else setSizes(toggle(sizes, key)); }}/>{size.label}</span>
            <span className="text-center tabular-nums text-muted-foreground">{size.w} × {size.h}</span>
            <span className={entry ? "text-primary" : "text-muted-foreground"}>{entry ? valid ? "已创建" : "画框已变化" : "待创建"}</span>
          </label>;
        })}
      </div>
      {variants.length < 3 && canWrite && <div className="space-y-2">
        <div role="group" aria-label="新尺寸图文位置" className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
          {(["start", "center", "end"] as const).map(value => <button key={value} type="button"
            aria-pressed={align === value} onClick={() => setAlign(value)}
            className={"rounded-lg py-1.5 text-xs " + (align === value ? "bg-card font-medium text-primary shadow-sm" : "text-muted-foreground")}>
            {{ start: "靠左或靠上", center: "居中", end: "靠右或靠下" }[value]}
          </button>)}
        </div>
        <p className="text-xs leading-5 text-muted-foreground">色块示意新画框里的母稿位置。图文等比缩放，空余保留底色。不会裁图、补景或调用模型。</p>
      </div>}
      {!canWrite && <p className="text-xs text-muted-foreground">请选择可编辑、未旋转的独立画框作为母稿。</p>}
      {variants.length < 3 && <button type="button" className={primary + " w-full"} data-testid="owned-variants-create"
        disabled={!canWrite || !sizes.length} onClick={() => void run("create")}>创建所选新尺寸{sizes.length ? "（" + sizes.length + "）" : ""}</button>}
      {!!variants.length && <section className="space-y-3 border-t border-border pt-3">
        <label className="flex flex-wrap items-center gap-2 text-sm"><input className="accent-primary" type="checkbox"
          data-testid="owned-variants-include-master" aria-label="同时打包母稿" disabled={!masterAvailable} checked={includeMaster && masterAvailable}
          onChange={e => { setIncludeMaster(e.target.checked); setReport(""); }}/>同时打包母稿
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">{masterAvailable && original ?
            Math.ceil(original.w) + " × " + Math.ceil(original.h) + " px" : "母稿暂不可打包"}</span>
        </label>
        <label className="flex items-center gap-2 text-sm"><input className="accent-primary" type="checkbox" checked={includePsd}
          onChange={e => { setIncludePsd(e.target.checked); setReport(""); }}/>同时打包可编辑 PSD</label>
        <p className="text-xs leading-5 text-muted-foreground">PSD 尽量保留可编辑文字。被裁切的文字和图片内的字只保留可见像素。交付说明按稿列出 PSD 层号和字体。每包最多 64 MiB。</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">{downloadCount ?
            downloadCount + " PNG" + (includePsd ? " + " + downloadCount + " PSD" : "") + " + 清单和说明" : "请选择要打包的画框"}</span>
          <div className="flex flex-wrap gap-2">
            <button type="button" data-testid="owned-variants-sync" disabled={!selected.length || !canWrite} className={button} onClick={() => void run("preview")}>核对文案</button>
            {masterAvailable && inspectSet && <button type="button" data-testid="owned-variants-inspect" className={button}
              onClick={() => { if (currentDocument() === doc) { close(); inspectSet(master); } }}>整套校对</button>}
            <button type="button" data-testid="owned-variants-download" disabled={!downloadCount} className={primary+" inline-flex items-center gap-1.5"} onClick={() => void run("download")}><Download size={14}/>打包下载</button>
          </div>
        </div>
        {review && (review.snapshot !== doc ? <p className="text-xs">画布已变化，请重新核对。</p> : <>
          <p className="text-xs leading-5">{review.changes.length ? "请逐项勾选要同步的文案。只替换文字，保留各版布局。" : "没有可同步的文字变化。"}
            {!!review.skipped && " 已跳过 " + review.skipped + " 处手改、锁定、隐藏或失效的文字。"}</p>
          {review.changes.map(change => <label key={change.target} className="flex gap-2 rounded-xl bg-muted p-3 text-sm">
            <input type="checkbox" className="accent-primary" checked={picked.includes(change.target)} onChange={() => setPicked(toggle(picked, change.target))}/>
            <span className="min-w-0 whitespace-pre-wrap break-words"><strong>{variantSizes[change.size].label}</strong>
              <span className="block text-muted-foreground line-through">{change.before}</span>{change.after}</span>
          </label>)}
          {!!review.changes.length && <button type="button" data-testid="owned-variants-confirm" className={primary} disabled={!changes.length} onClick={() => void run("sync")}>确认同步 {changes.length} 处</button>}
        </>)}
      </section>}
    </fieldset>}
    <div className="mt-3 flex items-center justify-between gap-2 text-xs leading-5 text-muted-foreground">
      <p role="status">{busy || report}</p>
      {seconds !== null && <>
        <span className="shrink-0 tabular-nums">已用 {seconds} 秒</span>
        <button type="button" className={button+" shrink-0"} onClick={() => {
          download.current?.abort(); setBusy("正在停止打包…");
        }}>停止打包</button>
      </>}
    </div>
  </dialog>;
}
