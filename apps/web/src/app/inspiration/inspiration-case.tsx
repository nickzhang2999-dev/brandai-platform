"use client";

import { memo, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Bookmark, ChevronLeft, ChevronRight, ImageOff, Images, Layers, Plus, X } from "lucide-react";
import type { InspirationCaseCard, InspirationBookmark, InspirationFeedbackList } from "@brandai/contracts";
import { Button } from "@brandai/ui";
import { apiFetch } from "@/lib/client";
import { contentTypes, tagLabel } from "@/lib/inspiration/catalog";
import { useInspirationProjects } from "./inspiration-sol";
import { accessError, errorText, inputClass, type CaseSelection, type SelectedImage } from "./inspiration-ui";

const evidenceLabels: Record<string, string> = { author_statement: "作者自述", media_statement: "媒体观点", visual_observation: "图像观察", analysis_inference: "分析推断" };
function sourceLink(value: string) { try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.href : null; } catch { return null; } }

function CaseLabels({ item, compact = false }: { item: InspirationCaseCard; compact?: boolean }) {
  const tags = Object.entries(item.tags).flatMap(([group, values]) => values.map(value => tagLabel(group, value)));
  return <span className={compact
    ? "mt-1.5 line-clamp-1 text-xs leading-5 text-muted-foreground"
    : "mt-3 flex flex-wrap gap-1.5 text-xs text-muted-foreground"}>
    {[contentTypes[item.contentType ?? "unknown"], ...(item.taxonomyStatus === "legacy" ? ["分类待补审"] : tags)].map((label, i) =>
      <span key={i} className={compact ? "mr-3 whitespace-nowrap" : "rounded-full bg-muted px-2 py-1"}>{label}</span>)}
  </span>;
}

function CaseImage({ url, title, cover = false, detail = false }: { url?: string; title: string; cover?: boolean; detail?: boolean }) {
  const [failed, setFailed] = useState<string>();
  return url && failed !== url
    ? <img src={url} alt={title} loading="lazy" decoding="async" onError={() => setFailed(url)}
        className={`block ${detail ? "max-h-[50dvh] max-w-full object-contain lg:max-h-[56dvh]" : cover ? "size-full object-cover" : "size-full object-contain"}`} />
    : <span className="flex size-full flex-col items-center justify-center gap-2 bg-muted px-2 text-center text-xs text-muted-foreground">
        <ImageOff aria-hidden className="size-5" />
        <span>图片暂不可用<span className="block text-[11px]">仍可查看文字和来源</span></span>
      </span>;
}

// Keep stable cards out of the typing and receive-progress render path.
export const CaseTile = memo(function CaseTile({ item, saved, onOpen, onAdd }: {
  item: InspirationCaseCard; saved: boolean;
  onOpen: (target: CaseSelection) => void; onAdd?: (card: InspirationCaseCard, imageId?: string) => void;
}) {
  const id = useId();
  return <article className="group relative min-w-0 self-start">
    <button type="button" onClick={() => onOpen({caseId: item.caseId, libraryId: item.libraryId, revision: String(item.revision)})}
    data-testid="inspiration-case" aria-labelledby={id}
    className="block w-full min-w-0 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4">
    <span className="relative block aspect-[5/4] w-full overflow-hidden rounded-xl bg-muted transition-shadow group-hover:shadow-md sm:rounded-2xl">
      <CaseImage url={item.images[0]?.url} title={item.title} />
      {item.images.length > 1 && <span className="absolute bottom-3 right-3 flex items-center gap-1 rounded-full bg-card/95 px-2 py-1 text-xs shadow-sm">
        <Images className="size-3.5" aria-hidden />{item.images.length}
      </span>}
      {saved && <span className="absolute left-3 top-3 rounded-full bg-card/95 p-2 text-accent-deep shadow-sm" title="已收藏">
        <Bookmark className="size-3.5 fill-current" aria-label="已收藏" />
      </span>}
    </span>
    <span className="block min-w-0 px-1 pt-3">
      <span id={id} role="heading" aria-level={3} className="line-clamp-2 break-words text-sm font-semibold leading-5 tracking-tight group-hover:text-accent-deep sm:text-base sm:leading-6">{item.title}</span>
      <CaseLabels item={item} compact />
    </span>
    </button>
    {onAdd && <button type="button" onClick={() => onAdd(item, item.images[0]?.imageId)} aria-label={"加入灵感板 · " + item.title} title="加入灵感板"
      className="absolute right-2 top-2 flex min-h-9 min-w-9 items-center justify-center rounded-full bg-card/95 px-2.5 text-sm font-medium shadow-sm hover:bg-accent-soft hover:text-accent-deep focus-visible:ring-2 focus-visible:ring-ring sm:right-3 sm:top-3">
      <Plus aria-hidden className="size-4" /><span className="hidden pl-1 text-xs sm:group-hover:inline sm:group-focus-within:inline">灵感板</span>
    </button>}
  </article>;
});

function CaseGallery({ item, canEdit, selectedImages, onImages, current, setCurrent }: {
  item: InspirationCaseCard;
  canEdit: boolean;
  selectedImages: SelectedImage[];
  onImages: (next: SelectedImage[]) => void;
  current: number;
  setCurrent: (index: number) => void;
}) {
  const image = item.images[current];
  const count = item.images.length;
  const gallery = useRef<HTMLDivElement>(null);
  function select(index: number) {
    if (index < 0 || index >= count) return;
    setCurrent(index);
    gallery.current?.children.item(index)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  return <div className="min-w-0 bg-background p-4 md:p-6">
    <div className="relative flex min-h-32 items-center justify-center overflow-hidden rounded-lg bg-muted lg:h-[min(56dvh,42rem)]"
      role="group" aria-label="查看案例图片" tabIndex={count > 1 ? 0 : undefined}
      onKeyDown={e => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          select(current + (e.key === "ArrowRight" ? 1 : -1));
        }
      }}>
      <CaseImage url={image?.url} title={item.title} detail />
    </div>
    {count > 1 && <div className="mt-3 flex items-center justify-between gap-2">
      <div ref={gallery} className="flex min-w-0 gap-2 overflow-x-auto p-1">
      {item.images.map((img, i) => <button key={img.imageId} type="button" onClick={() => select(i)} aria-label={`查看第 ${i + 1} 张图片`} aria-pressed={i === current}
        className="size-11 shrink-0 overflow-hidden rounded-md bg-muted md:size-14 ring-offset-2 aria-pressed:ring-2 aria-pressed:ring-ring">
        <img loading="lazy" decoding="async" className="size-full object-cover" alt="" src={img.url} />
      </button>)}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" variant="outline" size="icon" aria-label="上一张图片" className="rounded-full" disabled={!current} onClick={() => select(current - 1)}><ChevronLeft className="size-4" aria-hidden /></Button>
        <span aria-live="polite" className="text-xs tabular-nums text-muted-foreground">{current + 1} / {count}</span>
        <Button type="button" variant="outline" size="icon" aria-label="下一张图片" className="rounded-full" disabled={current === count - 1} onClick={() => select(current + 1)}><ChevronRight className="size-4" aria-hidden /></Button>
      </div>
    </div>}
    {item.analysisAllowed && count > 0 && item.imageResearchAllowed === false &&
      <p className="mt-4 text-xs leading-5 text-muted-foreground">管理员已关闭原图研究。你仍可浏览图片，也可根据案例文字提问。</p>}
    {item.analysisAllowed && count > 0 && item.imageResearchAllowed !== false && <fieldset disabled={!canEdit} className="mt-4 min-w-0">
      <legend className="text-sm font-medium">选图追问</legend>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">最多选择两张图。关闭详情后可向灵感助手提问，发送时才会提交选图。</p>
      <div className="mt-2 flex max-h-20 flex-wrap gap-2 overflow-auto">{item.images.map((img, index) => {
        const matches = (entry: SelectedImage) => entry.libraryId === item.libraryId && entry.caseId === item.caseId && entry.imageId === img.imageId;
        const checked = selectedImages.some(entry => matches(entry) && entry.revision === item.revision);
        return <label key={img.imageId} title={img.imageId} className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs has-[:checked]:border-primary has-[:checked]:text-accent-deep has-[:disabled]:opacity-60">
          <input aria-label={img.imageId} className="accent-primary" type="checkbox" checked={checked} disabled={!checked && selectedImages.length >= 2}
            onChange={() => onImages(checked ? selectedImages.filter(entry => !matches(entry))
              : [...selectedImages, { caseId: item.caseId, libraryId: item.libraryId, revision: item.revision, imageId: img.imageId, title: item.title }])} />
          图 {index + 1}
        </label>;
      })}</div>
    </fieldset>}
  </div>;
}

export function CaseDetail({ base, wsId, userId, workspaceName, canEdit, item, current, setCurrent, onSaved, selectedImages, onImages, onAdd }: {
  base: string; wsId: string; userId?: string; workspaceName: string; canEdit: boolean; item: InspirationCaseCard;
  onSaved: () => void; selectedImages: SelectedImage[]; onImages: (images: SelectedImage[]) => void;
  onAdd?: (imageId?: string) => void;
  current: number; setCurrent: (index: number) => void;
}) {
  const [note, setNote] = useState("");
  const [projectId, setProjectId] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const projects = useInspirationProjects(wsId, userId, canEdit);
  const panel = useRef<HTMLDivElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const savingNow = useRef(false);
  const projectOptions = Array.isArray(projects.data) && !projects.isError ? projects.data : [];
  const missingProject = projectId !== "" && !projectOptions.some(project => project.id === projectId);
  async function save() {
    if (!canEdit || savingNow.current || missingProject) return;
    savingNow.current = true;
    setSaving(true);
    setNotice("");
    try {
      await apiFetch(`${base}/bookmarks`, {
        method: "POST",
        body: JSON.stringify({ caseId: item.caseId, revision: item.revision, note,
          ...(item.libraryId ? { libraryId: item.libraryId } : {}), ...(projectId ? { projectId } : {}) }),
      });
      setNotice(`已保存到${workspaceName}${projectId ? "的项目收藏" : "的个人收藏"}，保留案例引用与借鉴点。`);
      onSaved();
    } catch (error) { setNotice(errorText(error)); }
    finally { savingNow.current = false; setSaving(false); }
  }
  return <div className="grid min-w-0 lg:grid-cols-[minmax(0,3fr)_minmax(22rem,2fr)]">
    <div className="min-w-0 scroll-mt-16 bg-background" ref={panel}>
      <CaseGallery item={item} canEdit={canEdit} current={current} setCurrent={setCurrent} selectedImages={selectedImages} onImages={onImages} />
    </div>
    <div className="min-w-0 p-5 [overflow-wrap:anywhere] sm:p-6 lg:max-h-[calc(93dvh-3.5rem)] lg:overflow-y-auto lg:overscroll-contain">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm text-muted-foreground">{item.brandOrTeam} · 修订 {item.revision}</p>
        {onAdd && <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => onAdd(item.images[current]?.imageId)}>
          <Layers className="size-3.5" aria-hidden />{item.images.length > 1 && "图 " + (current + 1) + " · "}加入灵感板
        </Button>}
        {canEdit && <Button type="button" size="sm" variant="outline" className="shrink-0 rounded-full" onClick={() => noteField.current?.focus()}><Bookmark className="size-3.5" aria-hidden />收藏</Button>}
      </div>
      <h2 className="mt-3 text-xl font-semibold tracking-tight sm:text-2xl">{item.title}</h2>
      <CaseLabels item={item} />
      <p className="my-4 whitespace-pre-wrap text-sm leading-7">{item.summary}</p>
      {item.taxonomyStatus === "legacy" && <p className="mt-2 text-xs text-muted-foreground">这是尚未补充分类审核的旧案例，原图、分析与来源仍可查看。</p>}
      {!item.analysisAllowed && <p className="mt-3 rounded-lg bg-muted p-3 text-sm leading-6">本案例尚未授权模型分析，可以浏览与收藏，暂不用于助手回答。</p>}

      {!!item.claims.length && <section className="mt-6 border-t border-border pt-5">
        <h3 className="font-semibold">分析与依据</h3>
        <div className="mt-4 space-y-5">{item.claims.map(claim => <article key={claim.claimId}>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-accent-deep">{evidenceLabels[claim.kind]}</span>
            {claim.imageIds.map(id => {
              const index = item.images.findIndex(image => image.imageId === id);
              if (index < 0) return <span key={id}>{id}</span>;
              return <button type="button" key={id} title={id} className="rounded-full bg-muted px-2 py-1 hover:text-accent-deep"
                onClick={() => { setCurrent(index); panel.current?.scrollIntoView({ block: "nearest" }); }}>图 {index + 1}</button>;
            })}
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6">{claim.text}</p>
          {!!claim.sourceIds.length && <p className="mt-1 text-xs text-muted-foreground">依据　{claim.sourceIds.join("、")}</p>}
        </article>)}</div>
      </section>}

      <h3 className="mt-6 border-t border-border pt-5 font-semibold">原始出处</h3>
      <ul className="mt-2 space-y-2">{item.sources.map(source => {
        const url = sourceLink(source.url);
        return <li key={source.sourceId} className="break-all text-sm">{url ?
          <a className="text-accent-deep hover:underline" href={url} target="_blank" rel="noopener noreferrer">
            {source.sourceId} · {url}<ArrowUpRight className="ml-1 inline size-3.5" aria-hidden />
          </a> : "来源地址不可用"}</li>;
      })}</ul>
      {!item.sources.length && <p className="text-sm text-muted-foreground">暂未提供可访问的来源链接。</p>}
      <CaseFeedback base={base} item={item} />
      <form className="mt-6 space-y-3 border-t border-border pt-5" onSubmit={e => { e.preventDefault(); void save(); }}>
        <h3 className="font-semibold">收藏与项目借鉴</h3>
        <p className="text-sm text-muted-foreground">保留在 {workspaceName} 中</p>
        <label className="block text-sm">保存位置
          <select aria-label="收藏项目" disabled={!canEdit || saving} className={`${inputClass} mt-1`} value={projectId} onChange={e => { setProjectId(e.target.value); setNotice(""); }}>
            <option value="">当前品牌下的我的收藏</option>
            {missingProject && <option disabled value={projectId}>项目已不可用，请重新选择</option>}
            {projectOptions.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        {projects.isError && <p className="text-xs text-muted-foreground">项目列表暂不可用，仍可保存到当前品牌下的我的收藏。</p>}
        <textarea ref={noteField} aria-label="案例借鉴点" disabled={!canEdit || saving} className={inputClass} rows={3} maxLength={2000}
          value={note} onChange={e => { setNote(e.target.value); setNotice(""); }} placeholder="哪些做法值得借鉴？哪些地方需要调整？" />
        <p className="text-xs leading-5 text-muted-foreground">收藏保留引用与批注，不会自动加入画布，也不获得原图下载或生成使用权限。</p>
        {!canEdit && <p className="text-xs text-muted-foreground">你在此品牌具有只读权限，收藏需要编辑权限。</p>}
        <Button disabled={!canEdit || saving || missingProject} type="submit" className="rounded-full"><Bookmark aria-hidden className="size-4" />{saving ? "保存中…" : "保存案例"}</Button>
        {notice && <p role="status" className="text-sm">{notice}</p>}
      </form>
    </div>
  </div>;
}

export function BookmarkRow({ base, canEdit, item, onOpen, onChange }: {
  base: string; canEdit: boolean; item: InspirationBookmark; onOpen: () => void; onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <article className="min-w-0 rounded-xl border border-border bg-card p-4">
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5"><Bookmark aria-hidden className="size-3.5 text-accent-deep" />{item.projectId ? "项目收藏" : "我的收藏"} · 修订 {item.revision}</span>
      <button type="button" className="flex items-center gap-1 py-1 hover:text-destructive disabled:opacity-50" disabled={!canEdit || busy}
        onClick={async () => {
          setBusy(true); setError("");
          try { await apiFetch(`${base}/bookmarks/${encodeURIComponent(item.id)}`, { method: "DELETE" }); onChange(); }
          catch (e) { setError(errorText(e)); } finally { setBusy(false); }
        }}><X aria-hidden className="size-3.5" />移除收藏</button>
    </div>
    <button disabled={item.unavailable || !item.case} aria-label={item.unavailable ? "案例已撤回或不可访问" : item.case?.title}
      className="group mt-2 flex w-full items-center gap-4 text-left hover:text-accent-deep disabled:text-muted-foreground" onClick={onOpen}>
      {!item.unavailable && item.case?.images[0] && <span className="block size-20 shrink-0 overflow-hidden rounded-md">
        <CaseImage url={item.case.images[0].url} title={item.case.title} cover />
      </span>}
      <span className="min-w-0 break-words font-semibold">{!item.unavailable && item.case ? item.case.title : "案例已撤回或不可访问 · 保留个人批注"}</span>
    </button>
    <p className="mt-3 whitespace-pre-wrap break-words border-t border-border pt-3 text-sm leading-6">{item.note || "尚未记录借鉴点"}</p>
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
  </article>;
}

function CaseFeedback({ base, item }: { base: string; item: InspirationCaseCard }) {
  const [kind, setKind] = useState("ANALYSIS_ERROR"); const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState("");
  return <details className="mt-4 rounded-xl border border-border p-3"><summary className="cursor-pointer text-sm text-muted-foreground">反馈案例问题</summary><form className="mt-3 space-y-3" onSubmit={async (event) => { event.preventDefault(); if (busy) return; setBusy(true); setNotice(""); try { await apiFetch(`${base}/feedback`, { method: "POST", body: JSON.stringify({ caseId: item.caseId, revision: item.revision, kind, note, ...(item.libraryId ? { libraryId: item.libraryId } : {}) }) }); setNotice("反馈已进入工作区审核队列。"); setNote(""); } catch (error) { setNotice(errorText(error)); } finally { setBusy(false); } }}><select aria-label="反馈类型" className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}><option value="IRRELEVANT">案例不相关</option><option value="ANALYSIS_ERROR">分析错误</option><option value="UNSUPPORTED_CITATION">引用不支持结论</option><option value="BROKEN_IMAGE">图片失效</option></select><textarea aria-label="反馈说明" className={inputClass} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="描述问题，方便审核人修订。" /><Button type="submit" variant="outline" disabled={busy}>{busy ? "提交中…" : "提交反馈"}</Button>{notice && <p role="status" className="text-sm">{notice}</p>}</form></details>;
}

export function FeedbackQueue({ base, wsId, userId, epoch, onOpen }: { base: string; wsId: string; userId?: string; epoch: string | null; onOpen: (selection: CaseSelection) => void }) {
  const [scope, setScope] = useState<"mine" | "review">("mine"); const [error, setError] = useState(""); const [saving, setSaving] = useState<string | null>(null);
  const query = useQuery({ queryKey: ["inspiration-feedback", wsId, userId, epoch, scope], queryFn: ({ signal }) => apiFetch<InspirationFeedbackList>(`${base}/feedback?scope=${scope}`, { signal, cache: "no-store" }), retry: false });
  const labels = { IRRELEVANT: "案例不相关", ANALYSIS_ERROR: "分析错误", UNSUPPORTED_CITATION: "引用不支持结论", BROKEN_IMAGE: "图片失效" };
  return <div className="space-y-3"><div className="flex flex-wrap items-center gap-3"><h2 className="font-semibold">{scope === "review" ? "待审核反馈" : "我的反馈"}</h2>{query.data?.canReview && <button className="text-sm text-primary underline" onClick={() => setScope(scope === "mine" ? "review" : "mine")}>{scope === "mine" ? "查看工作区审核队列" : "查看我的反馈"}</button>}</div>{scope === "review" && <p className="text-xs text-muted-foreground">核查内容并在 Omni 修订发布后，可标记已处理；此操作只归档反馈。</p>}{query.isPending && <p role="status">正在读取反馈…</p>}{query.isError && <p role="alert">{errorText(query.error)}</p>}{query.data?.items.length === 0 && <p className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">暂无反馈记录。</p>}{!accessError(query.error) && query.data?.items.map((item) => <article key={item.id} className="rounded-xl border border-border p-4"><button disabled={item.unavailable} className="text-sm font-semibold text-primary underline disabled:text-muted-foreground" onClick={() => onOpen({ caseId: item.caseId, libraryId: item.libraryId, revision:item.revision?.toString() })}>{item.caseTitle ?? "案例已更新或不可访问"}</button><p className="mt-2 text-xs text-muted-foreground">{labels[item.kind]} · {item.status === "OPEN" ? "待处理" : "已处理"} · 修订 {item.revision}</p><p className="mt-2 whitespace-pre-wrap text-sm">{item.note || "未补充说明"}</p>{scope === "review" && <button className="mt-3 text-xs text-primary underline disabled:opacity-50" disabled={saving === item.id} onClick={async () => { setSaving(item.id); setError(""); try { await apiFetch(`${base}/feedback/${encodeURIComponent(item.id)}`, { method: "PATCH", body: JSON.stringify({ status: "RESOLVED" }) }); await query.refetch(); } catch (e) { setError(errorText(e)); } finally { setSaving(null); } }}>标记已处理</button>}</article>)}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}</div>;
}
