"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { composeMaster, layouts, type MasterCopy, type MasterLayout } from "../../lib/owned-master";
import type { SolCanvasDelivery } from "@brandai/contracts";
import { composeMasterChannels, readOwnedVariants, variantSizes } from "../../lib/owned-canvas-variants";
import { createOwnedExportImages, exportOwnedPng } from "../../lib/owned-canvas-export";
import { encodeOwnedCanvas } from "../../lib/owned-canvas-codec";
import type { OwnedCanvasDocument as Doc } from "../../lib/owned-canvas-model";

type Draft = ReturnType<typeof composeMaster>;
type Props = { workspaceId: string; source: Doc; sourceId: string; copy?: string; proposal?: SolCanvasDelivery; verifyProposal?: () => Promise<void>; disabled: boolean; close(): void; onApply(draft: Draft): void };
const field = "mt-1 block w-full rounded-xl border border-border bg-background px-3 py-2 text-sm";

export function OwnedMaster({ workspaceId, source, sourceId, copy, proposal, verifyProposal, disabled, close, onApply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [style, setStyle] = useState<MasterLayout>(proposal?.layout ?? "editorial");
  const [values, setValues] = useState<MasterCopy>({ kicker: proposal?.kicker ?? "", title: proposal?.title ?? "", subtitle: proposal?.subtitle ?? "" });
  const [preview, setPreview] = useState<{ urls: { label: string; url: string }[]; draft: Draft; values: MasterCopy; style: MasterLayout }>();
  const [shown, setShown] = useState(0);
  const [message, setMessage] = useState("");
  const [channels, setChannels] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    const modal = dialog.current!;
    modal.showModal();
    return () => { active.current = false; modal.close(); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    const urls: { label: string; url: string }[] = [];
    const controller = new AbortController();
    setPreview(undefined); setMessage("");
    if (!values.title.trim()) return;
    const timer = setTimeout(async () => {
      try {
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) throw new Error("浏览器无法测量文字。");
        const measure = (text: string, size: number, family: string) => {
          ctx.font = size + "px " + family;
          return ctx.measureText(text).width;
        };
        let draft = composeMaster(source, sourceId, style, values, workspaceId, measure);
        const frames = [{label:"母稿", id:draft.frameId}];
        if (proposal) {
          draft = await composeMasterChannels(draft, sourceId, values, workspaceId, measure, proposal.sizes);
          for (const link of readOwnedVariants(draft.doc).filter(link => link.master === draft.frameId)) {
            frames.push({label:variantSizes[link.size].label, id:link.frame});
          }
        }
        const images = createOwnedExportImages({
          fetcher: (input, options) => fetch(input, { ...options, signal: options?.signal
            ? AbortSignal.any([options.signal, controller.signal]) : controller.signal })
        }, () => controller.signal.throwIfAborted());
        for (const frame of frames) {
          if (cancelled) return;
          const data = await exportOwnedPng(draft.doc, { frameId: frame.id, pngResolution: 1 }, images);
          if (cancelled) return;
          urls.push({label:frame.label, url:URL.createObjectURL(data)});
        }
        setPreview({ urls, draft, values, style });
      } catch (err) {
        if (!cancelled) setMessage(err instanceof Error ? err.message : "预览未完成，原图已保留。");
      }
    }, 320);
    return () => { clearTimeout(timer); cancelled = true; controller.abort(); urls.forEach(entry => URL.revokeObjectURL(entry.url)); };
  }, [values, workspaceId, source, sourceId, style, proposal]);
  const ready = preview && preview.values === values && preview.style === style ? preview : undefined;
  const approved = (copy ?? "").split(/\r?\n/).map(line => line.trim()).filter(line => line && line.length <= 80);
  async function apply() {
    if (!ready || disabled || busy) return;
    setBusy(true);
    try {
      let draft = ready.draft;
      if (channels) {
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) throw new Error("浏览器无法测量文字。");
        draft = await composeMasterChannels(draft, sourceId, values, workspaceId, (text, size, family) => {
          ctx.font = size + "px " + family;
          return ctx.measureText(text).width;
        });
      }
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
    className="m-auto max-h-[90dvh] w-[min(960px,94vw)] overflow-auto rounded-3xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/40">
    <header className="flex items-center justify-between border-b border-border px-6 py-4">
      <h2 className="text-base font-semibold">编排母稿</h2>
      <button type="button" aria-label="关闭编排" onClick={close} className="rounded-lg p-2 hover:bg-muted"><X size={17}/></button>
    </header>
    <div className="grid md:grid-cols-[1fr_340px]">
      <div className="grid min-h-48 place-content-center bg-muted p-6">
        {ready ? <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img alt={ready.urls[shown]!.label + "预览"} src={ready.urls[shown]!.url} className="mx-auto max-h-[50dvh] max-w-full object-contain shadow-md"/>
          {proposal && <div className="mt-5 flex flex-wrap justify-center gap-1.5" aria-label="预览画框">
            {ready.urls.map(({label}, i) => <button type="button" key={label} aria-pressed={shown===i} onClick={()=>setShown(i)}
              className="rounded-full bg-card px-3 py-2 text-xs aria-pressed:bg-primary aria-pressed:text-primary-foreground">{label}</button>)}
          </div>}
        </>
          : <p role="status" className="max-w-72 text-sm leading-6 text-muted-foreground">{message || (values.title.trim() ? "排版中…" : "输入标题，预览图文组合。")}</p>}
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-4 p-6 text-sm">
        <div className="flex flex-wrap gap-1 rounded-xl bg-muted p-1">
          {(Object.keys(layouts) as MasterLayout[]).map(key => <button type="button" key={key} aria-pressed={style === key}
            className={"grow rounded-lg p-2 text-xs " + (style === key ? "bg-card text-primary shadow-sm" : "")}
            onClick={() => setStyle(key)}>{layouts[key].label}</button>)}
        </div>
        <label className="block">主标题<textarea className={field} rows={2} maxLength={80} value={values.title}
          onChange={e=>setValues({ ...values, title:e.target.value })} placeholder="输入设计标题" /></label>
        {!proposal && approved.length > 0 && <select className={field} aria-label="从已确认文案选标题" value="" onChange={e => {
          if(e.target.value) setValues({ ...values, title:e.target.value });
        }}><option value="">从项目已确认文案选标题</option>{approved.map((line,n)=><option key={n}>{line}</option>)}</select>}
        <label className="block">眉题<input className={field} maxLength={60} value={values.kicker}
          onChange={e=>setValues({ ...values, kicker:e.target.value })} placeholder="品牌或系列名（可选）"/></label>
        <label className="block">副标题<textarea className={field} rows={2} maxLength={140} value={values.subtitle}
          onChange={e=>setValues({ ...values, subtitle:e.target.value })} placeholder="卖点或活动信息（可选）"/></label>
        <p className="text-xs leading-5 text-muted-foreground">{layouts[style].width} × {layouts[style].height} px · {ready ? ready.draft.sourceCount + " 个图片层 · " : ""}新增文字可编辑。保留原图，不调用模型。</p>
        {proposal ? <p className="rounded-xl bg-accent-soft p-3 text-xs leading-5">
          文字为待确认草稿。确认后在原图旁新建母稿及{proposal.sizes.map(size=>variantSizes[size].label).join("、")}，保留原图。
          {ready && ready.draft.sourceCount > 1 && "图片组将整体复用，移动单层前请检查残影。"}
        </p> : <label className="flex items-start gap-2 text-xs leading-5">
          <input className="mt-1" type="checkbox" checked={channels} onChange={e=>{ setChannels(e.target.checked); setMessage(""); }}/>
          <span>同时创建方图、竖版和横幅<br/>各自重排版式，保留图片层与文案关联</span>
        </label>}
        {disabled && <p role="alert">原画布已变化或暂不可写，请关闭后重新选择。</p>}
        {message && ready && <p role="alert">{message}</p>}
        <button className="w-full rounded-xl bg-primary px-4 py-3 font-medium text-primary-foreground disabled:opacity-50" type="button"
          disabled={!ready || disabled || busy} onClick={() => void apply()}>{proposal ? "确认文案与排版，创建画框" : channels ? "新建母稿与三种尺寸" : "新建母稿画框"}</button>
      </fieldset>
    </div>
  </dialog>, document.body);
}
