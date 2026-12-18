"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ZoomIn, ZoomOut } from "lucide-react";
import { composeMaster, layouts, masterSources, masterStyles, type MasterCopy, type MasterLayout } from "../../lib/owned-master";
import { centerForeground, inspectMasterForeground, type foregroundCoverage } from "../../lib/owned-master-foreground";
import type { SolCanvasDelivery } from "@brandai/contracts";
import { composeMasterChannels, readOwnedVariants, variantKeys, variantSizes } from "../../lib/owned-canvas-variants";
import { createOwnedExportImages, exportOwnedPng } from "../../lib/owned-canvas-export";
import { encodeOwnedCanvas } from "../../lib/owned-canvas-codec";
import type { OwnedCanvasDocument as Doc } from "../../lib/owned-canvas-model";

type Draft = ReturnType<typeof composeMaster>;
type Foreground = ReturnType<typeof foregroundCoverage>;
type Props = { workspaceId: string; source: Doc; sourceId: string; copy?: string; proposal?: SolCanvasDelivery; verifyProposal?: () => Promise<void>; disabled: boolean; close(): void; onApply(draft: Draft): void };
const field = "mt-1 block w-full min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-sm";

const option = "flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-1.5 text-xs hover:bg-card aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-primary aria-pressed:shadow-sm";
export function OwnedMaster({ workspaceId, source, sourceId, copy, proposal, verifyProposal, disabled, close, onApply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [style, setStyle] = useState<MasterLayout>(proposal?.layout ?? "editorial");
  const [values, setValues] = useState<MasterCopy>({ kicker: proposal?.kicker ?? "", title: proposal?.title ?? "", subtitle: proposal?.subtitle ?? "", style: "paper" });
  const [preview, setPreview] = useState<{ urls: string[]; frames: string[]; draft: Draft; values: MasterCopy; style: MasterLayout; channels: boolean; foreground?: Foreground }>();
  const [inspected, setInspected] = useState<Draft>();
  const [showBase, setShowBase] = useState<string>();
  const [base, setBase] = useState<{ original: string; url: string }>();
  const stack = useMemo(() => {
    try { return masterSources(source, sourceId, workspaceId); }
    catch { return []; } // The preview surfaces the original validation error.
  }, [source, sourceId, workspaceId]);
  const independent = values.foregroundId !== undefined;
  const [shown, setShown] = useState(0);
  const [detail, setDetail] = useState<string>();
  const viewport = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("");
  const [channels, setChannels] = useState(false);
  const [busy, setBusy] = useState(false);
  const sizes = proposal?.sizes ?? (channels ? variantKeys : undefined);
  const tabs = [{ label: "母稿", w: layouts[style].width, h: layouts[style].height }, ...(sizes ?? []).map(size => variantSizes[size])];
  const tab = tabs[shown] ?? tabs[0]!;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    const modal = dialog.current!;
    modal.showModal();
    return () => { active.current = false; modal.close(); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const urls: string[] = [];
    const controller = new AbortController();
    setPreview(undefined); setMessage(""); setInspected(undefined);
    if (!values.title.trim() || values.foregroundId === "") return;
    const timer = setTimeout(async () => {
      try {
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) throw new Error("浏览器无法测量文字。");
        const measure = (text: string, size: number, family: string) => {
          ctx.font = size + "px " + family;
          return ctx.measureText(text).width;
        };
        let draft = composeMaster(source, sourceId, style, values, workspaceId, measure);
        const frames = [draft.frameId];
        if (sizes) {
          draft = await composeMasterChannels(draft, sourceId, values, workspaceId, measure, sizes);
          for (const link of readOwnedVariants(draft.doc).filter(link => link.master === draft.frameId)) {
            frames.push(link.frame);
          }
        }
        let foreground: Foreground | undefined;
        const images = createOwnedExportImages({
          fetcher: (input, options) => fetch(input, { ...options, signal: options?.signal
            ? AbortSignal.any([options.signal, controller.signal]) : controller.signal })
        }, () => controller.signal.throwIfAborted(), !values.foregroundId ? undefined : async (item, bitmap, bytes) => {
          if (item.sourceShapeId !== values.foregroundId) throw new Error("前景已变化，请重新选择。");
          foreground = await inspectMasterForeground(item, bitmap, bytes);
        });
        if (values.foregroundId) {
          const cutout = draft.doc.items.find(i => i.frameId === draft.frameId && i.kind === "image");
          if (!cutout) throw new Error("无法定位前景，请重新选择。");
          await images.read(cutout, Infinity);
          const coverage = foreground;
          if (!coverage) throw new Error("暂时无法检查透明前景。");
          const items = draft.doc.items.map(i => i.frameId && frames.includes(i.frameId) && i.kind === "image"
            ? centerForeground(i, coverage) : i);
          draft = { ...draft, doc: { ...draft.doc, items } };
        }
        for (const frameId of frames) {
          if (cancelled) return;
          const data = await exportOwnedPng(draft.doc, { frameId, pngResolution: 1 }, images);
          if (cancelled) return;
          urls.push(URL.createObjectURL(data));
          // Show each frame as soon as it renders. Approval requires all of
          // them to be ready from the exact same revision of the copy.
          setPreview({ urls: [...urls], frames, draft, values, style, channels, foreground });
        }
      } catch (err) {
        if (!cancelled) setMessage(err instanceof Error ? err.message : "预览未完成，原图已保留。");
      }
    }, 320);
    return () => { clearTimeout(timer); cancelled = true; controller.abort(); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [values, workspaceId, source, sourceId, style, sizes, channels]);
  const current = preview && preview.values === values && preview.style === style && preview.channels === channels ? preview : undefined;
  const ready = current?.urls.length === tabs.length ? current : undefined;
  const original = current?.urls[shown];
  const checking = !!original && showBase === original;
  const url = checking ? (base?.original === original ? base.url : undefined) : original;
  const frameId = current?.frames[shown], draft = current?.draft;
  const image = current?.foreground && draft?.doc.items.find(i => i.frameId === frameId && i.kind === "image");
  const canApply = ready && !checking && (!independent || (ready.foreground && inspected === ready.draft));
  // Hide only the chosen foreground in a transient copy of this exact frame.
  // Render with the normal exporter so a stray layer cannot be hidden by a UI swatch.
  useEffect(() => {
    if (!checking || !original || !frameId || !draft || !image) return;
    let disposed = false, href: string | undefined;
    const items = draft.doc.items.map(i => i === image ? { ...i, hidden: true } : i);
    void exportOwnedPng({ ...draft.doc, items }, { frameId, pngResolution: 1 }).then(blob => {
      if (!disposed) {
        href = URL.createObjectURL(blob);
        setBase({ original, url: href });
      }
    }).catch(() => {
      if (!disposed) { setShowBase(undefined); setMessage("暂时无法检查底板，请重新预览。"); }
    });
    return () => { disposed = true; if (href) URL.revokeObjectURL(href); };
  }, [checking, original, frameId, draft, image]);
  const enlarged = !!url && detail === url;
  useEffect(() => {
    const box = viewport.current;
    if (!box || !enlarged) return;
    // Start at the editable type, not a blank corner. The full artwork can
    // be panned with the trackpad, keyboard or normal touch scrolling.
    box.scrollTop = (box.scrollHeight - box.clientHeight) * (tab.w > tab.h ? .5 : 1);
    box.scrollLeft = tab.w === tab.h ? (box.scrollWidth - box.clientWidth) / 2 : 0;
  }, [enlarged, tab.w, tab.h]);
  const approved = (copy ?? "").split(/\r?\n/).map(line => line.trim()).filter(line => line && line.length <= 80);
  async function apply() {
    if (!ready || !canApply || disabled || busy) return;
    setBusy(true);
    try {
      const draft = ready.draft;
      await encodeOwnedCanvas(draft.doc);
      if (proposal) {
        if (!verifyProposal) throw new Error("请重新读取排版建议。");
        await verifyProposal();
      }
      if (active.current) onApply(draft);
    } catch (error) {
      if (active.current) setMessage(error instanceof Error ? error.message : "当前画布无法容纳新稿。");
    } finally { if (active.current) setBusy(false); }
  }
  return createPortal(<dialog ref={dialog} onCancel={close} aria-label="编排母稿" data-testid="owned-master"
    className="m-auto max-h-[94dvh] w-[min(1040px,95vw)] overflow-auto rounded-3xl border border-border bg-card text-foreground shadow-xl backdrop:bg-foreground/30">
    <header className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-card px-4 py-2 md:px-6 md:py-3">
      <h2 className="text-base font-semibold">编排母稿</h2>
      <button type="button" aria-label="关闭编排" onClick={close} className="rounded-lg p-2 hover:bg-muted"><X size={17}/></button>
    </header>
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_344px]">
      <div className="flex min-w-0 flex-col items-center justify-center gap-3 bg-muted p-3 md:gap-4 md:p-6">
        <div ref={viewport} data-testid="owned-master-viewport" tabIndex={enlarged ? 0 : undefined}
          className={"h-[min(32dvh,300px)] w-full min-w-0 md:h-[min(50dvh,488px)] " +
            (enlarged ? "overflow-auto" : "flex items-center justify-center")}>
          {url ?
            // eslint-disable-next-line @next/next/no-img-element
            <img key={url} alt={tab.label + (checking ? "底板预览" : "预览")} src={url} className={enlarged ? "max-w-none" : "max-h-full max-w-full object-contain shadow-md"}/>
            : <p role="status" className="max-w-72 text-sm leading-6 text-muted-foreground">{message || (values.foregroundId === "" ? "选择透明前景，预览独立商品版。" : values.title.trim() ? "排版中…" : "输入标题，预览图文组合。")}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 text-xs">
          <p data-testid="owned-master-dimensions" aria-live="polite" className="tabular-nums text-muted-foreground">
            {tab.label} · {tab.w} × {tab.h} px
          </p>
          <button type="button" className="flex items-center gap-1 rounded-lg bg-card px-2 py-1.5 disabled:opacity-50"
            disabled={!url} onClick={()=>setDetail(enlarged ? undefined : url)}>
            {enlarged ? <><ZoomOut size={14}/>适应窗口</> : <><ZoomIn size={14}/>原始像素</>}
          </button>
          {image && original && <button type="button" aria-pressed={checking} disabled={busy}
            className="rounded-lg bg-card px-2 py-1.5 aria-pressed:text-primary"
            onClick={() => { setBase(undefined); setShowBase(checking ? undefined : original); }}>
            {checking ? "显示商品" : "隐藏商品查底板"}
          </button>}
        </div>
        {image && current?.foreground && <p className="text-xs text-muted-foreground" role="status">
          {checking ? "仅检查底板，画布未更改。" : <>前景可见宽度约占画幅 {Math.round(100 * current.foreground.width * image.w / (1 - 2 * Math.abs(current.foreground.dx)) / tab.w)}%
            {current.foreground.touchesEdge && " · 内容触边，请检查是否缺边"}</>}
        </p>}
        {sizes && <div className="flex max-w-full flex-wrap justify-center gap-1.5" role="group" aria-label="预览画框">
          {tabs.map(({label}, i) => <button type="button" key={label} aria-pressed={shown===i} onClick={()=>{ setShown(i); setDetail(undefined); setShowBase(undefined); }}
            className="rounded-full bg-card px-3 py-2 text-xs aria-pressed:bg-primary aria-pressed:text-primary-foreground">{label}</button>)}
        </div>}
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-3 p-4 text-sm md:p-5">
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">母稿版式</p>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1" role="group" aria-label="母稿版式">
            {(Object.keys(layouts) as MasterLayout[]).map(key => <button type="button" key={key} aria-pressed={style === key}
              className={option} onClick={() => { setStyle(key); setShown(0); }}>{layouts[key].label}</button>)}
          </div>
        </div>
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">整套风格</p>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1" role="group" aria-label="整套风格">
            {(Object.keys(masterStyles) as (keyof typeof masterStyles)[]).map(key => <button type="button" key={key} aria-pressed={values.style === key}
              className={option} onClick={() => setValues({ ...values, style: key })}>
              <span aria-hidden className="rounded border border-border px-1 text-xs" style={{ backgroundColor: masterStyles[key].paper, color: masterStyles[key].ink }}>Aa</span>
              {masterStyles[key].label}
            </button>)}
          </div>
        </div>
        {stack.length > 1 && <div className="space-y-1">
          <p className="text-xs text-muted-foreground">用图方式</p>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1" role="group" aria-label="用图方式">
            <button type="button" className={option} aria-pressed={!independent}
              onClick={() => { if (independent) setValues({ ...values, foregroundId: undefined }); }}>完整图片组</button>
            <button type="button" className={option} aria-pressed={independent}
              onClick={() => { if (!independent) setValues({ ...values, foregroundId: "" }); }}>独立商品</button>
          </div>
          {independent && <>
            <select className={field} aria-label="商品前景" value={values.foregroundId}
              onChange={e => setValues({ ...values, foregroundId: e.target.value })}>
              <option value="">选择透明前景</option>
              {stack.map((layer, i) => <option key={layer.id} value={layer.id}>第 {i + 1} 层{layer.imageNumber && " · 图片 " + layer.imageNumber}
                {i === 0 ? "（底层）" : i === stack.length - 1 ? "（顶层）" : ""}</option>)}
            </select>
            <p className="text-xs leading-5 text-muted-foreground">只复制前景到纯色底板，按轮廓居中并收窄极淡的留边。原组保留，缺失部分不会自动补全。</p>
          </>}
        </div>}
        <label className="block">主标题<textarea className={field} rows={2} maxLength={80} value={values.title}
          onChange={e=>setValues({ ...values, title:e.target.value })} placeholder="输入设计标题" /></label>
        {!proposal && approved.length > 0 && <select className={field} aria-label="从已确认文案选标题" value="" onChange={e => {
          if(e.target.value) setValues({ ...values, title:e.target.value });
        }}><option value="">从项目已确认文案选标题</option>{approved.map((line,n)=><option key={n}>{line}</option>)}</select>}
        <label className="block">眉题<input className={field} maxLength={60} value={values.kicker}
          onChange={e=>setValues({ ...values, kicker:e.target.value })} placeholder="品牌或系列名（可选）"/></label>
        <label className="block">副标题<textarea className={field} rows={2} maxLength={140} value={values.subtitle}
          onChange={e=>setValues({ ...values, subtitle:e.target.value })} placeholder="卖点或活动信息（可选）"/></label>
        <p className="text-xs leading-5 text-muted-foreground">{ready ? ready.draft.sourceCount + " 个图片层 · " : ""}文字可编辑，保留原图，不调用模型。</p>
        {proposal ? <p className="rounded-xl bg-accent-soft p-3 text-xs leading-5">
          请校对文案。确认后新建母稿及{proposal.sizes.map(size=>variantSizes[size].label).join("、")}。
          {ready && ready.draft.sourceCount > 1 && "图片组将整体复用，移动单层前请检查残影。"}
        </p> : <label className="flex items-start gap-2 text-xs leading-5">
          <input className="mt-1" type="checkbox" checked={channels} onChange={e=>{ setChannels(e.target.checked); setShown(0); setMessage(""); }}/>
          <span>同时创建方图、竖版和横幅<br/>各自重排版式，保留图片层与文案关联</span>
        </label>}
        {independent && <label className="flex items-start gap-2 text-xs leading-5">
          <input className="mt-1" type="checkbox" disabled={!ready?.foreground || checking}
            checked={!!ready && inspected === ready.draft} onChange={e => setInspected(e.target.checked ? ready?.draft : undefined)}/>
          已检查商品完整性，包括边缘、配件和投影
        </label>}
        {disabled && <p role="alert">原画布已变化或暂不可写，请关闭后重新选择。</p>}
        {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
        <button className="w-full rounded-xl bg-primary px-4 py-3 font-medium text-primary-foreground disabled:opacity-50" type="button"
          disabled={!canApply || disabled || busy} onClick={() => void apply()}>{proposal ? "确认文案与排版，创建画框" : channels ? "新建母稿与三种尺寸" : "新建母稿画框"}</button>
      </fieldset>
    </div>
  </dialog>, document.body);
}
