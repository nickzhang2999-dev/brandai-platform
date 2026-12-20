"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, ImageOff, Layers, LoaderCircle,
  LockKeyhole, LocateFixed, Maximize2, Minus, Plus, Scan, Search } from "lucide-react";
import { exportOwnedSvg, selectOwnedExportScene, type OwnedExportScope, type OwnedExportScene } from "../../lib/owned-canvas-export";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import { ownedImageName, type OwnedCanvasDocument } from "../../lib/owned-canvas-model";
import { type compareSolProofs, collectSolProofs, proofTextPlacement, type SolProof } from "./sol-proof-scenes";
import { checkProofSet } from "./sol-set-check";
import { appendProofCopy, inspectProofCopy, inspectProofEdges, measureProofImage } from "./sol-proof-inspection";

type Props = {
  document: OwnedCanvasDocument;
  mode: "gallery" | "review";
  activeId?: string;
  onActive(id: string): void;
  onReview(id: string): void;
  onLocate(id: string): void;
  onRequestCritique?(id:string, label:string): void;
  onPack?(master:string): void;
  onExport(format: "png" | "svg" | "psd", scope: OwnedExportScope): Promise<void>;
  readOnly: boolean;
  revision?: number;
  projectCopy?: { revision: number; text: string };
};

const action = "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const subtle = action + " h-9 w-9 hover:bg-muted max-[370px]:w-8";
const secondary = action + " h-9 border border-border bg-card px-3 hover:bg-muted";
const number = (n: number) => String(n).padStart(2, "0");
const pageSize = 4;

type Preview = { doc: OwnedCanvasDocument; proof: SolProof; attempt: number; blob?: Blob; url?: string; error?: string };

// Only the current gallery page or the focused artwork is mounted. An earlier document's
// blob must never appear under a new revision, even if a slow image finishes out of order.
function usePreview(doc: OwnedCanvasDocument, proof: SolProof) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Preview>();
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    async function render() {
      try {
        const svg = await exportOwnedSvg(doc, {
          ...proof.scope,
          fetcher: (input, init) => fetch(input, { ...init,
            signal: init?.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal }),
        });
        if (controller.signal.aborted) return;
        const blob = new Blob([svg], { type: "image/svg+xml" });
        url = URL.createObjectURL(blob);
        const img = new Image();
        img.src = url;
        await img.decode();
        if (!controller.signal.aborted) setResult({ doc, proof, attempt, url, blob });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ doc, proof, attempt, error: error instanceof Error && error.name === "Error"
          ? error.message : "无法读取这件作品，请检查素材后再试。" });
      }
    }
    void render();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, doc, proof]);
  const current = result?.doc === doc && result.proof === proof && result.attempt === attempt ? result : undefined;
  return { url: current?.url, blob: current?.blob, error: current?.error, retry: () => retry(n => n + 1) };
}

function Empty({ message }: { message: string }) {
  return <div role="status" className="m-auto max-w-md px-6 py-14 text-center text-sm leading-6 text-muted-foreground">
    <Layers className="mx-auto mb-4 text-primary" size={30} strokeWidth={1.5} />{message}
  </div>;
}

function Pager({ index, count, move, pages = false }: {
  index: number; count: number; move: (index: number) => void; pages?: boolean;
}) {
  return <div className="flex shrink-0 items-center gap-1 max-[370px]:gap-0">
    <button type="button" className={subtle} aria-label={pages ? "上一页" : "上一件"} disabled={index <= 0}
      onClick={() => move(index - 1)}><ChevronLeft size={17} /></button>
    <span className="text-xs font-medium tabular-nums" aria-live="polite">{number(index + 1)} <span className="text-muted-foreground">/ {number(count)}</span></span>
    <button type="button" className={subtle} aria-label={pages ? "下一页" : "下一件"} disabled={index + 1 >= count}
      onClick={() => move(index + 1)}><ChevronRight size={17} /></button>
  </div>;
}

function ComparePicture({ doc, scope, label }: { doc: OwnedCanvasDocument; scope: SolProof; label: string }) {
  const { url, error, retry } = usePreview(doc, scope);
  return <figure className="flex min-w-0 flex-col gap-3">
    <figcaption className="text-sm font-medium">{label}</figcaption>
    <div className="grid min-h-32 flex-1 place-items-center rounded-xl bg-background p-3">
      {url ?
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={url} draggable={false} alt={label} className="max-h-[33dvh] max-w-full object-contain md:max-h-[67dvh]" />
        : error ? <button type="button" onClick={retry} className={secondary}>预览加载失败，重试</button>
          : <LoaderCircle className="animate-spin" aria-label="正在渲染" size={18} />}
    </div>
  </figure>;
}

type ComparisonProps = { doc: OwnedCanvasDocument; comparison: ReturnType<typeof compareSolProofs> };
function CompareDialog({ doc, comparison, close }: ComparisonProps & { close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const scope = comparison?.scopes[index];
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label="整图对照" onCancel={close}
    className="dark m-auto max-h-[95dvh] w-[96vw] max-w-[1540px] overflow-auto rounded-2xl border border-border bg-card p-4 text-foreground shadow-xl backdrop:bg-black/65 md:p-6">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
      <h3 className="max-w-full truncate text-base font-semibold">{scope?.title ?? "整图对照"}</h3>
      {comparison && comparison.scopes.length > 1 && <Pager index={index} count={comparison.scopes.length} move={setIndex} />}
      <button type="button" onClick={close} className={secondary}>返回预演</button>
    </div>
    {scope && comparison ? <>
      <div className="grid gap-5 md:grid-cols-2">
        <ComparePicture doc={doc} scope={scope} label="当前画布" />
        <ComparePicture doc={comparison.after} scope={scope} label="拟修改效果" />
      </div>
      <p className="mt-4 text-xs text-muted-foreground">
        {comparison.moveHint ?? "按整幅内容适应窗口。"}尚未保存，返回预演后可核对数值并确认。
      </p>
    </> : <p role="alert">无法核对当前画布和预演记录。请返回并重新预演。</p>}
  </dialog>;
}

function InlineProof({doc, scope, label}: {doc:OwnedCanvasDocument;scope:SolProof;label:string}) {
  const { url, error } = usePreview(doc,scope);
  return <span className="min-w-0 space-y-1 text-center text-xs">
    <span className="grid h-24 place-items-center overflow-hidden rounded-xl bg-muted">
      {url ?
        /* eslint-disable-next-line @next/next/no-img-element */
        <img className="h-24 max-w-full object-contain" src={url} draggable={false} alt={label}/> :
        error ? "点开查看" : <LoaderCircle className="motion-safe:animate-spin" size={16}/>}
    </span>
    <span className="block">{label}</span>
  </span>;
}

export function SolCompareButton({ doc, comparison, inline }: ComparisonProps & {inline?:boolean}) {
  const [open, setOpen] = useState(false);
  return <>
    {inline && comparison?.scopes.length===1 ?
      <button type="button" aria-label="对照修改前后" title="放大对照修改前后" className="grid w-full grid-cols-2 gap-2 rounded-xl" onClick={()=>setOpen(true)}>
        <InlineProof doc={doc} scope={comparison.scopes[0]!} label="原稿"/>
        <InlineProof doc={comparison.after} scope={comparison.scopes[0]!} label="预演"/>
      </button> :
      <button type="button" className={secondary + " w-full"} onClick={() => setOpen(true)}><Scan size={15}/>对照修改前后</button>}
    {open && <CompareDialog doc={doc} comparison={comparison} close={() => setOpen(false)} />}
  </>;
}

function ProofCard({ doc, proof, open, selected }: {
  doc: OwnedCanvasDocument; proof: SolProof; open: () => void; selected: boolean;
}) {
  const { url, error } = usePreview(doc, proof);
  const scene = useMemo(() => selectOwnedExportScene(doc, proof.scope), [doc, proof]);
  const { w, h } = scene.bounds;
  return <button type="button" data-testid="sol-proof-card" data-proof-id={proof.id} aria-label={"审稿 · " + proof.label + (proof.title !== proof.label ? " · " + proof.title : "")}
    aria-current={selected ? "true" : undefined} onClick={open}
    className="group min-w-0 rounded-2xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <span className={"relative flex aspect-[5/4] w-full items-center justify-center overflow-hidden rounded-2xl border bg-muted p-[7%] transition-colors group-hover:border-primary/60 " +
      (selected ? "border-primary/70" : "border-border")}>
      {url ?
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={url} alt="" draggable={false} className="max-h-full max-w-full object-contain shadow-md transition-transform duration-300 motion-safe:group-hover:scale-[1.025]" />
        : error ? <span className="space-y-2 text-center text-xs text-muted-foreground"><ImageOff className="mx-auto" size={22} /><span>预览不可用，打开查看</span></span>
          : <LoaderCircle className="animate-spin text-muted-foreground" aria-label="正在渲染" size={19} />}
      <span className="absolute right-3 top-3 grid h-8 w-8 place-items-center rounded-full bg-card text-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        <ArrowUpRight size={16} />
      </span>
    </span>
    <span className="mt-3 flex items-center gap-2 px-1">
      <strong className="min-w-0 flex-1 truncate text-sm font-semibold">{proof.title}</strong>
      {(proof.locked || scene.document.items.some(item => item.locked)) && <LockKeyhole size={13} aria-label="含锁定项" className="text-muted-foreground" />}
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{w} × {h}</span>
    </span>
    <span className="mt-1 block px-1 text-xs text-muted-foreground">{proof.title !== proof.label ? proof.label + " · " : ""}{w === h ? "方形" : w > h ? "横版" : "竖版"}</span>
  </button>;
}

function Gallery({ doc, pieces, selected, open }: {
  doc: OwnedCanvasDocument; pieces: SolProof[]; selected?: SolProof; open(id: string): void;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(() => selected ? Math.floor(pieces.indexOf(selected) / pageSize) : 0);
  const visible = pieces.filter(p => (p.label + " " + p.title).toLowerCase().includes(search.trim().toLowerCase()));
  const pages = Math.ceil(visible.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const cards = visible.slice(current * pageSize, (current + 1) * pageSize);
  return <section data-testid="sol-proof-gallery" aria-label="作品陈列" className="h-full min-h-0 w-full min-w-0 flex-1 overflow-auto bg-background text-foreground">
    <div className="mx-auto w-full max-w-[1560px] px-5 py-6 sm:px-9 sm:py-10 xl:px-14">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 sm:mb-9">
        <div>
          <h2 className="flex items-baseline gap-2.5 text-2xl font-semibold tracking-tight">画布作品
            <span className="text-sm font-normal tabular-nums text-muted-foreground">{number(pieces.length)}</span>
          </h2>
          <p className="mt-1.5 text-xs text-muted-foreground">选择作品，查看整幅效果与文案。</p>
        </div>
        <div className="flex max-w-full items-center gap-2">
          {(pieces.length > pageSize || search) && <label className="flex min-w-0 items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
            <Search size={15} className="shrink-0" />
            <input type="search" aria-label="查找作品" placeholder="查找标题或画框" value={search}
              onChange={e => { setSearch(e.target.value); setPage(0); }} className="min-w-0 bg-transparent text-xs text-foreground outline-none" />
          </label>}
          {pages > 1 && <Pager pages index={current} count={pages} move={setPage} />}
        </div>
      </div>
      {!pieces.length ? <Empty message="画布还没有可展示的作品。回到画布，添加图片、文字或画框。" />
        : !visible.length ? <Empty message="没有找到匹配的作品。请更换标题或画框编号。" />
        : <div className={"grid gap-x-6 gap-y-8 sm:grid-cols-2 " + (cards.length === 4 ? "xl:grid-cols-4 xl:[&>button>span:first-child]:aspect-square" : cards.length === 3 ? "lg:grid-cols-3" : "")}>
          {cards.map(proof => <ProofCard key={proof.id} doc={doc} proof={proof} selected={selected === proof} open={() => open(proof.id)} />)}
        </div>}
    </div>
  </section>;
}

const percent = (value: number) => Number((value * 100).toFixed(1)) + "%";

function ImageMeasure({ scene, blob }: { scene: OwnedExportScene; blob: Blob }) {
  const images = scene.document.items.filter(item => item.kind === "image" && item.opacity > 0
    && proofTextPlacement(item, scene.frame) !== "outside");
  const [selected, setSelected] = useState(images[0]?.id);
  const [measure, setMeasure] = useState<"busy" | "error" | Awaited<ReturnType<typeof measureProofImage>>>();
  const [edges, setEdges] = useState<"busy" | "error" | string[]>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  if (!selected) return null;
  const label = (i: number) => images[i]!.imageNumber ? ownedImageName(images[i]!) : "图层 " + (i + 1);
  async function run(id: string, fullBleed = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const setStatus = (status: "busy" | "error") => fullBleed ? setEdges(status) : setMeasure(status);
    setStatus("busy");
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      if (fullBleed) {
        const result = await inspectProofEdges(scene, blob, id, signal);
        if (!controller.signal.aborted) setEdges(result);
      } else {
        const result = await measureProofImage(scene, blob, id, signal);
        if (!controller.signal.aborted) setMeasure(result);
      }
    } catch {
      if (!controller.signal.aborted) setStatus("error");
    }
  }
  return <div className="space-y-2 border-b border-border px-5 py-4 text-xs leading-5">
    <div className="flex items-center justify-between gap-2">
      <h3 className="shrink-0 text-sm font-semibold">图片占宽</h3>
      {images.length > 1
        ? <select aria-label="选择测量图片" value={selected} className="min-w-0 truncate rounded-md border border-border bg-card p-1"
            onChange={e => { request.current?.abort(); setSelected(e.target.value); setMeasure(undefined); setEdges(undefined); }}>
            {images.map((image, i) => <option key={image.id} value={image.id}>{label(i)}</option>)}
          </select>
        : <span className="truncate text-muted-foreground">{label(0)}</span>}
      <button type="button" disabled={measure === "busy" || edges === "busy"} onClick={() => void run(selected)}
        className="shrink-0 font-medium text-primary hover:underline disabled:opacity-60">
        {measure === "busy" ? "测量中…" : measure ? "重新测量" : "测量占宽"}
      </button>
    </div>
    <div aria-live="polite" data-testid="sol-proof-width" className="space-y-1">
      {measure === "error" ? <p>这次无法测量，请对照整图检查或重试。</p> : typeof measure === "object" && <>
        <p className="flex flex-wrap justify-between gap-x-3 font-medium tabular-nums">
          <span>对象框 {percent(measure.box)}</span>
          <span>{measure.visible ? "可见像素约 " + percent(measure.visible) : "没有达到阈值的像素"}</span>
        </p>
        <p className="text-muted-foreground">按整幅宽度估算，计入透明度、裁切和遮挡。仅统计可见度至少 50% 的像素，图片内的背景也会计入。</p>
      </>}
    </div>
    {scene.frame && <div className="space-y-1" data-testid="sol-proof-edges">
      <button type="button" disabled={edges === "busy" || measure === "busy"} onClick={() => void run(selected, true)}
        className="font-medium text-primary hover:underline disabled:opacity-60">
        {edges === "busy" ? "检查中…" : "检查满版边缘"}
      </button>
      <div aria-live="polite">
        {edges === "error" ? <p>未能检查边缘，请对照原图核对。</p> : Array.isArray(edges) ? <>
          <p className="font-medium">{edges.length ? edges.join("、") + "全透明，可能露出底板。" : "外沿未发现全透明的整行或整列。"}</p>
          <p className="text-muted-foreground">按 1× 画框单独检查所选图片，局部缺口和遮挡需另行核对。</p>
        </> : !edges && <p className="text-muted-foreground">仅用于需要铺满画框的图片。</p>}
      </div>
    </div>}
  </div>;
}

function Review({ document: doc, pieces, proof, readOnly, revision, projectCopy, onLocate, onActive, onExport, onRequestCritique, onPack }: Props & { pieces: SolProof[]; proof: SolProof }) {
  const { url, blob, error, retry } = usePreview(doc, proof);
  const scene = useMemo(() => selectOwnedExportScene(doc, proof.scope), [doc, proof]);
  const { w, h } = scene.bounds;
  const items = scene.document.items;
  const flags = useMemo(() => getSceneFlags(doc.items), [doc]);
  const [checklist, setChecklist] = useState<{ scene: OwnedExportScene; text: string; noText: boolean; sourceRevision?: number }>();
  const reference = checklist?.scene === scene ? checklist.text : "";
  const noText = checklist?.scene === scene && checklist.noText;
  const sourceRevision = checklist?.scene === scene ? checklist.sourceRevision : undefined;
  const addition = !noText && projectCopy?.text.trim() ? appendProofCopy(reference, projectCopy.text) : undefined;
  const copy = useMemo(() => inspectProofCopy(scene, flags, reference, noText), [scene, flags, reference, noText]);
  const set = useMemo(()=>{
    try { return checkProofSet(doc,proof.id); }
    catch { return null; }
  },[doc,proof.id]);
  const index = pieces.indexOf(proof);
  const [busy, setBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = stage.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      setFit(Math.min(Math.max(1, node.clientWidth - 48) / w, Math.max(1, node.clientHeight - 48) / h));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [w, h]);
  useEffect(() => {
    const node = stage.current;
    if (node && url) {
      node.scrollTop = (node.scrollHeight - node.clientHeight) / 2;
      node.scrollLeft = (node.scrollWidth - node.clientWidth) / 2;
    }
  }, [fit, zoom, url]);
  async function download(format: "png" | "svg" | "psd") {
    if (!url || busy) return;
    setBusy(true);
    setExportError("");
    try { await onExport(format, proof.scope); }
    catch (cause) { setExportError(cause instanceof Error ? cause.message : "导出失败，请重试。"); }
    finally { setBusy(false); }
  }
  return <section data-testid="sol-proof-review" data-proof-id={proof.id} aria-label="作品审稿"
    className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-auto bg-background text-foreground">
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2 max-[370px]:gap-0 max-[370px]:px-1 md:px-5">
      <Pager index={index} count={pieces.length} move={n => onActive(pieces[n]!.id)} />
      <div className="flex items-center gap-1 max-[370px]:gap-0">
        <button type="button" aria-label="缩小" className={subtle} disabled={!url || zoom <= .5} onClick={() => setZoom(z => Math.max(.5, z / 1.5))}><Minus size={16} /></button>
        <span className="min-w-12 text-center text-xs tabular-nums">{Math.round(fit * zoom * 100)}%</span>
        <button type="button" aria-label="放大" className={subtle} disabled={!url || zoom >= 5} onClick={() => setZoom(z => Math.min(5, z * 1.5))}><Plus size={16} /></button>
        <button type="button" aria-label="适应窗口" title="适应窗口" className={subtle} disabled={!url} onClick={() => setZoom(1)}><Maximize2 size={15} /></button>
      </div>
      <button type="button" data-testid="sol-proof-locate" onClick={() => onLocate(proof.id)} aria-label="回到画布" title="回到画布" className={secondary}>
        <LocateFixed size={15} /><span className="hidden sm:inline">回到画布</span>
      </button>
    </div>
    <div className="flex shrink-0 flex-col md:min-h-0 md:flex-1 md:flex-row">
      <div ref={stage} style={{ aspectRatio: `${w}/${h}` }}
        className="max-h-[52dvh] min-h-[26dvh] w-full min-w-0 overflow-auto overscroll-contain md:max-h-none md:min-h-0 md:w-auto md:flex-1 md:!aspect-auto" role="region" aria-label="作品预览" tabIndex={0}>
        <div className="flex min-h-full w-max min-w-full items-center justify-center p-6">
          {url ?
            /* eslint-disable-next-line @next/next/no-img-element */
            <img data-testid="sol-proof-artwork" src={url} alt={proof.title} draggable={false} className="max-w-none shrink-0 shadow-lg"
              style={{ width: Math.max(1, w * fit * zoom), height: Math.max(1, h * fit * zoom) }} />
            : error ? <div role="alert" className="w-[min(18rem,72vw)] text-center text-sm leading-6 text-muted-foreground">
              <ImageOff className="mx-auto mb-3" size={28} />{error}
              <div className="mt-4"><button type="button" className={secondary} onClick={retry}>重试预览</button></div>
            </div> : <LoaderCircle size={22} className="animate-spin text-muted-foreground" aria-label="正在渲染" />}
        </div>
      </div>
      <aside aria-label="核对作品" className="flex w-full shrink-0 flex-col border-t border-border bg-card md:w-72 md:overflow-auto md:border-l md:border-t-0 lg:w-80">
        {/* Keep exports above the preview toolbar and reachable while reviewing long copy. */}
        <div className="sticky top-0 z-10 shrink-0 border-b border-border bg-card px-5 py-4">
          {exportError && <p role="alert" className="mb-3 text-xs text-destructive">{exportError}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={!url || busy} data-testid="sol-proof-export-png" onClick={() => void download("png")}
              className={action + " h-10 flex-1 bg-primary px-3 text-primary-foreground hover:bg-accent-deep"}>
              <Download size={15} />导出 PNG
            </button>
            <button type="button" disabled={!url || busy} onClick={() => void download("svg")} className={secondary + " min-h-10"}>导出 SVG</button>
            <button type="button" disabled={!url || busy} onClick={() => void download("psd")} className={secondary + " min-h-10"}>导出 PSD</button>
          </div>
        </div>
        <div className="border-b border-border p-5">
          <p className="mb-2 text-xs text-muted-foreground">{proof.label}{revision !== undefined && "  ·  画布版本 " + revision}{readOnly && "  ·  只读"}</p>
          <h2 className="break-words text-lg font-semibold leading-snug">{proof.title}</h2>
          <dl className="mt-5 space-y-2 text-xs tabular-nums">
            <div className="flex justify-between"><dt className="text-muted-foreground">画布尺寸</dt><dd>{w} × {h} px</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">图层</dt><dd>{items.length} 项 · {items.filter(i => flags.get(i.id)?.locked).length} 锁定</dd></div>
          </dl>
        </div>
        {proof.scope.frameId && onRequestCritique && !readOnly && <div className="border-b border-border px-5 py-4">
          <button type="button" data-testid="sol-proof-ask" disabled={!url || busy || revision===undefined}
            onClick={()=>onRequestCritique(proof.scope.frameId!,proof.label)} className={secondary+" w-full"}>
            <Scan size={14}/>请设计助手审这张</button>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">下一步确认后才会发送当前画框，可能产生视觉与文字模型费用。</p>
        </div>}
        {set===null ? <p role="alert" className="p-5 text-xs text-warning">尺寸关联不完整，请回到画布核对。</p> : set.length>0 &&
          <section aria-label="整套校对" className="border-b border-border p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">整套校对 · {set.length} 幅</h3>
              {onPack && <button type="button" className={action+" underline"} disabled={busy || revision===undefined}
                onClick={()=>onPack(set[0]!.id)}>返回打包</button>}
            </div>
            <p className="my-2 text-xs leading-5 text-muted-foreground">比对尺寸、原生文字和图片来源。图内文字与实际效果请逐幅查看。</p>
            {set.map(entry=><button type="button" key={entry.id} data-testid="sol-set-piece" data-frame={entry.id}
              disabled={entry.hidden || busy} aria-pressed={entry.id===proof.id} onClick={()=>onActive(entry.id)}
              className="mt-1 block w-full rounded-lg px-2 py-2 text-left text-xs hover:bg-muted aria-pressed:bg-accent-soft disabled:opacity-60">
              <span className="flex justify-between gap-2"><strong>{entry.label}</strong><span className="tabular-nums">{entry.dimensions}</span></span>
              {entry.issues.length>0 && <span className="mt-1 block text-warning">{entry.issues.join(" · ")}</span>}
            </button>)}
          </section>}
        {blob && <ImageMeasure key={url} scene={scene} blob={blob} />}
        <div className="flex-1 p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Scan size={16} />原生文字 <span className="font-normal text-muted-foreground">{copy.rows.length}</span></h3>
          {copy.locked > 0 && <p className="mt-2 text-xs leading-5">{copy.locked} 处文字已锁定，请核对是否仍适用于本稿。</p>}
          <p className="mt-2 text-xs leading-5 text-muted-foreground">点文字回到画布定位。图片里的字和遮挡情况，请对照整图检查。</p>
          <details className="mt-3 text-xs leading-5">
            <summary className="cursor-pointer font-medium text-primary">对照本单文案</summary>
            {projectCopy && addition && <div className="mt-2">
              <button type="button" className={secondary} disabled={!addition.added}
                onClick={() => setChecklist({ scene, text: addition.text, noText: false, sourceRevision: sourceRevision ?? projectCopy.revision })}>
                带入项目文案
              </button>
              <p className="mt-1 text-muted-foreground">项目资料第 {projectCopy.revision} 版 · {addition.tooLong
                ? "合并后超过 8000 字，请先精简清单。"
                : addition.added ? "仅追加缺少的 " + addition.added + " 行" : "清单已含全部项目文案"}</p>
            </div>}
            {!noText && sourceRevision !== undefined && sourceRevision !== projectCopy?.revision &&
              <p className="mt-1 text-warning">项目资料已变化，清单曾带入第 {sourceRevision} 版内容，请手动核对。</p>}
            <label className="mt-2 flex min-h-8 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={noText}
                onChange={e => setChecklist({ scene, text: reference, noText: e.target.checked, sourceRevision })} />
              本稿应无原生文字
            </label>
            {!noText && <textarea aria-label="本单文案清单" value={reference} rows={3} maxLength={8000} spellCheck={false}
              onChange={e => setChecklist({ scene, text: e.target.value, noText: false, sourceRevision: e.target.value.trim() ? sourceRevision : undefined })}
              placeholder="粘贴本单文案，每个文字对象一行"
              className="mt-2 w-full resize-y rounded-lg border border-border bg-background px-2.5 py-2 text-sm" />}
            <p className="text-muted-foreground">{noText ? "只核对原生文字对象。" : "按整句核对，合并连续空白。"}仅供本次查看，不保存或批准文案。</p>
            {copy.checking && <div role="status" className="mt-2">
              {noText ? <span>当前画面有 {copy.rows.length} 处原生文字</span> : <span>画面中有 {copy.unmatched} 处文字未列入清单</span>}
              {copy.missing.length > 0 && <p className="mt-1 break-words">未找到的清单文字 · {copy.missing.join("、")}</p>}
            </div>}
          </details>
          {copy.warnings.length > 0 && <section aria-label="交付预检" data-testid="sol-proof-preflight" className="mt-3 rounded-lg border border-border p-3 text-xs leading-5">
            <h4 className="font-semibold">交付预检 · {copy.warnings.length} 处需核对</h4>
            <p className="text-muted-foreground">仅检查原生文字和文字框，提示不代表批准。</p>
            {copy.warnings.map(issue => <button type="button" key={issue.id} data-proof-issue={issue.id}
              onClick={() => onLocate(issue.id)} className="mt-2 block w-full border-t border-border pt-2 text-left hover:text-primary focus-visible:outline-primary">
              <span className="flex items-center gap-1"><LocateFixed size={13} /><span className="truncate">{issue.text}</span></span>
              <span className="block text-warning">{issue.reasons.join(" · ")}</span>
            </button>)}
          </section>}
          <div className="mt-3 divide-y divide-border">
            {copy.rows.map(({ item, placement, locked, unmatched }) => <button key={item.id} type="button" data-testid="sol-proof-copy" data-item-id={item.id}
              onClick={() => onLocate(item.id)} className="group block w-full py-3 text-left text-sm hover:text-primary focus-visible:outline-primary">
              <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="flex flex-wrap items-center gap-1">{Math.round(item.fontSize ?? 24)} px
                  {locked && <><LockKeyhole size={12} />已锁定</>}
                  {unmatched && <span className="font-semibold text-warning">{noText ? "本稿不应有文字" : "未列入清单"}</span>}
                  {placement === "clipped" && <span className="text-warning">超出画框</span>}
                </span>
                <ArrowUpRight size={14} />
              </span>
              <span className="mt-1 block whitespace-pre-wrap break-words leading-6">{item.text}</span>
            </button>)}
          </div>
        </div>
      </aside>
    </div>
  </section>;
}

export function SolProofDesk(props: Props) {
  const { document: doc, activeId, mode, onReview, onActive } = props;
  const collection = useMemo(() => {
    try { return collectSolProofs(doc); }
    catch { return null; }
  }, [doc]);
  const firstId = collection?.pieces[0]?.id;
  // Pin an implicit first selection too. Deletion must never silently switch the export target.
  useEffect(() => {
    if (mode === "review" && !activeId && firstId) onActive(firstId);
  }, [mode, activeId, firstId, onActive]);
  if (!collection) return <Empty message="这份画布中仍有无法完整显示的内容，已暂停预览和导出。请回到画布核对原稿。" />;
  const { pieces, owner } = collection;
  const selected = activeId ? pieces.find(p => p.id === owner.get(activeId)) : undefined;
  if (mode === "gallery") return <Gallery doc={doc} pieces={pieces} selected={selected} open={onReview} />;
  const proof = activeId ? selected : pieces[0];
  if (!proof) return <div className="m-auto text-center">
    <Empty message={pieces.length ? "原作品已隐藏或移除。请重新选择一件作品。" : "还没有可供审稿的作品，请先在画布中创作。"} />
    {pieces[0] && <button type="button" className={secondary} onClick={() => onActive(pieces[0]!.id)}>查看第一件作品</button>}
  </div>;
  return <Review key={JSON.stringify([proof.id, props.revision])} {...props} pieces={pieces} proof={proof} />;
}
