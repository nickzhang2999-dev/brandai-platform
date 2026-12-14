"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Download, ImageOff, Layers, LoaderCircle,
  LockKeyhole, LocateFixed, Maximize2, Minus, Plus, Scan, Search } from "lucide-react";
import { exportOwnedSvg, selectOwnedExportScene, type OwnedExportScope } from "../../lib/owned-canvas-export";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import type { OwnedCanvasDocument } from "../../lib/owned-canvas-model";
import { type compareSolProofs, collectSolProofs, isProofText, proofTextPlacement, type SolProof } from "./sol-proof-scenes";

type Props = {
  document: OwnedCanvasDocument;
  mode: "gallery" | "review";
  activeId?: string;
  onActive(id: string): void;
  onReview(id: string): void;
  onLocate(id: string): void;
  onExport(format: "png" | "svg", scope: OwnedExportScope): Promise<void>;
  readOnly: boolean;
  revision?: number;
};

const action = "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const subtle = action + " h-9 w-9 hover:bg-muted max-[370px]:w-8";
const secondary = action + " h-9 border border-border bg-card px-3 hover:bg-muted";
const number = (n: number) => String(n).padStart(2, "0");
const pageSize = 4;

type Preview = { doc: OwnedCanvasDocument; proof: SolProof; attempt: number; url?: string; error?: string };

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
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        const img = new Image();
        img.src = url;
        await img.decode();
        if (!controller.signal.aborted) setResult({ doc, proof, attempt, url });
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
  return { url: current?.url, error: current?.error, retry: () => retry(n => n + 1) };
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

function Review({ document: doc, pieces, proof, readOnly, revision, onLocate, onActive, onExport }: Props & { pieces: SolProof[]; proof: SolProof }) {
  const { url, error, retry } = usePreview(doc, proof);
  const scene = useMemo(() => selectOwnedExportScene(doc, proof.scope), [doc, proof]);
  const { w, h } = scene.bounds;
  const items = scene.document.items;
  const flags = useMemo(() => getSceneFlags(doc.items), [doc]);
  const copy = items.filter(isProofText).map(item => ({ item, placement: proofTextPlacement(item, scene.frame) }))
    .filter(entry => entry.placement !== "outside");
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
  async function download(format: "png" | "svg") {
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
        <div className="border-b border-border p-5">
          <p className="mb-2 text-xs text-muted-foreground">{proof.label}{revision !== undefined && "  ·  画布版本 " + revision}{readOnly && "  ·  只读"}</p>
          <h2 className="break-words text-lg font-semibold leading-snug">{proof.title}</h2>
          <dl className="mt-5 space-y-2 text-xs tabular-nums">
            <div className="flex justify-between"><dt className="text-muted-foreground">画布尺寸</dt><dd>{w} × {h} px</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">图层</dt><dd>{items.length} 项 · {items.filter(i => flags.get(i.id)?.locked).length} 锁定</dd></div>
          </dl>
        </div>
        <div className="flex-1 p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Scan size={16} />原生文字 <span className="font-normal text-muted-foreground">{copy.length}</span></h3>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">点文字回到画布定位。图片里的字和遮挡情况，请对照整图检查。</p>
          <div className="mt-3 divide-y divide-border">
            {copy.map(({ item, placement }) => <button key={item.id} type="button" data-testid="sol-proof-copy" data-item-id={item.id}
              onClick={() => onLocate(item.id)} className="group block w-full py-3 text-left text-sm hover:text-primary focus-visible:outline-primary">
              <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1">{Math.round(item.fontSize ?? 24)} px
                  {flags.get(item.id)?.locked && <><LockKeyhole size={12} />已锁定</>}
                  {placement === "clipped" && <span className="text-warning">超出画框</span>}
                </span>
                <ArrowUpRight size={14} />
              </span>
              <span className="mt-1 block whitespace-pre-wrap break-words leading-6">{item.text}</span>
            </button>)}
          </div>
        </div>
        <div className="sticky bottom-0 border-t border-border bg-card p-5">
          {exportError && <p role="alert" className="mb-3 text-xs text-destructive">{exportError}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={!url || busy} data-testid="sol-proof-export-png" onClick={() => void download("png")}
              className={action + " h-10 flex-1 bg-primary px-3 text-primary-foreground hover:bg-accent-deep"}>
              <Download size={15} />导出 PNG
            </button>
            <button type="button" disabled={!url || busy} onClick={() => void download("svg")} className={secondary + " min-h-10"}>导出 SVG</button>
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
  return <Review key={proof.id} {...props} pieces={pieces} proof={proof} />;
}
