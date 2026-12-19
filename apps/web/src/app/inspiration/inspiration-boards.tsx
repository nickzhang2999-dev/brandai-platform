"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Copy, ImageOff, Layers, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
import { InspirationBoardList, InspirationBoardResult, type InspirationBoard } from "@brandai/contracts";
import { Button } from "@brandai/ui";
import { ApiFetchError, apiFetch } from "@/lib/client";
import { useInspirationProjects, type HandoffDraft } from "./inspiration-sol";
import { errorText, inputClass, referenceOnly, type BoardItem, type CaseSelection } from "./inspiration-ui";

export type BoardAction = { kind: "add"; entry: BoardItem } | { kind: "new" } |
  { kind: "edit" | "copy" | "delete"; boardId: string };

const actionTitle = { add: "加入灵感板", new: "新建灵感板", edit: "编辑灵感板", copy: "复制灵感板", delete: "删除灵感板" };
const identity = (item: BoardItem) => JSON.stringify([item.libraryId, item.caseId, item.imageId]);
const unavailable = (item: BoardItem) => !item.card?.analysisAllowed;

function BoardThumbnail({ item }: { item: BoardItem }) {
  const image = item.imageId ? item.card?.images.find(i => i.imageId === item.imageId) : item.card?.images[0];
  const [failed, setFailed] = useState<string>();
  return <span className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted">
    {image && image.url !== failed && !unavailable(item)
      ? <img className="size-full object-contain" loading="lazy" alt="" src={image.url} onError={() => setFailed(image.url)} />
      : <ImageOff className="size-4 text-muted-foreground" aria-hidden />}
  </span>;
}

function itemLabel(item: BoardItem) {
  if (!item.card || unavailable(item)) return "引用已失效，请移除后重新选择";
  const index = item.card.images.findIndex(image => image.imageId === item.imageId);
  return item.card.title + (index >= 0 ? " · 图 " + (index + 1) : "");
}

type BoardProps = {
  wsId: string; userId: string; base: string; epoch: string | null; active: boolean;
  action: BoardAction | null; onAction: (action: BoardAction | null) => void;
  onOpen: (selection: CaseSelection) => void; onHandoff?: (draft: HandoffDraft) => void;
  onBrowse: () => void; onView: () => void;
};

export function InspirationBoards({ wsId, userId, base, epoch, active, action, onAction, onOpen, onHandoff, onBrowse, onView }: BoardProps) {
  const cache = useQueryClient();
  const url = base + "/boards";
  const key = ["inspiration-boards", wsId, userId, epoch];
  const boards = useQuery({
    queryKey: key, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => InspirationBoardList.parse(await apiFetch(url, {
      headers: { "X-Novart-User": userId }, cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    })).items,
  });
  const projects = useInspirationProjects(wsId, userId, true);
  const options = projects.isSuccess && Array.isArray(projects.data) ? projects.data : [];
  const current = boards.isSuccess ? boards.data : [];
  const selected = action && "boardId" in action ? current.find(board => board.id === action.boardId) : undefined;
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const problem = boards.isError ? <p role="alert" className="text-sm">
    {errorText(boards.error)} <button type="button" className="text-accent-deep underline" onClick={() => void boards.refetch()}>重新读取灵感板</button>
  </p> : boards.isPending ? <p role="status" className="text-sm text-muted-foreground">正在读取灵感板…</p> : null;

  return <>
    {active && <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm leading-6 text-muted-foreground">灵感板仅自己可见。每块板可放 4 条参考，按顺序标注想借鉴和避开的地方。</p>
        <Button className="rounded-full" type="button" onClick={() => onAction({ kind: "new" })} disabled={!boards.isSuccess}>
          <Plus className="size-4" aria-hidden />新建灵感板
        </Button>
      </div>
      {problem}
      {notice && <p role="status" className="mb-3 break-words text-sm text-accent-deep">{notice}</p>}
      {boards.isSuccess && !current.length && <div className="rounded-2xl border border-dashed border-border p-9 text-center">
        <Layers className="mx-auto mb-3 size-6 text-muted-foreground" aria-hidden />
        <p className="text-sm text-muted-foreground">从一张图开始，在案例上点「加入灵感板」。</p>
        <Button type="button" className="mt-4 rounded-full" variant="outline" onClick={onBrowse}>逛逛案例</Button>
      </div>}
      <div className="grid gap-5 lg:grid-cols-2">
        {current.map(board => <article key={board.id} className="flex min-w-0 flex-col rounded-2xl border border-border bg-card p-4 sm:p-5">
          <header className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-words text-lg font-semibold tracking-tight">{board.name}</h2>
              <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">{board.projectId
                ? options.find(p => p.id === board.projectId)?.name ?? (projects.isPending ? "读取项目中…" : "关联项目暂不可用")
                : "未关联项目"} · {board.items.length} / 4</p>
            </div>
            <Button type="button" variant="outline" className="rounded-full" onClick={() => onAction({ kind: "edit", boardId: board.id })}>
              <Pencil className="size-3.5" aria-hidden />编辑
            </Button>
          </header>
          <ol className="my-4 flex-1 divide-y divide-border">
            {board.items.map((item, i) => <li key={identity(item)}>
              <button type="button" disabled={unavailable(item)} className="flex w-full items-center gap-3 py-3 text-left text-sm hover:text-accent-deep disabled:text-muted-foreground"
                onClick={() => onOpen({ caseId: item.caseId, libraryId: item.libraryId, revision: String(item.revision), imageId: item.imageId })}>
                <BoardThumbnail item={item} />
                <span className="min-w-0 break-words">
                  <span className="block font-medium">{i + 1}. {itemLabel(item)}</span>
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    <span className="text-accent-deep">{item.aspect}</span>{item.note && " · " + item.note}
                    {item.avoid && <span className="block">避开　{item.avoid}</span>}
                  </span>
                </span>
              </button>
            </li>)}
          </ol>
          {board.items.length < 4 && <button type="button" className="mb-3 rounded-xl border border-dashed border-border py-3 text-sm text-muted-foreground hover:border-primary hover:text-accent-deep"
            onClick={onBrowse}>去案例库挑选参考</button>}
          <div className="flex flex-wrap items-center gap-1 border-t border-border pt-3">
            <Button type="button" variant="ghost" size="sm" onClick={() => onAction({ kind: "copy", boardId: board.id })}>
              <Copy className="size-3.5" aria-hidden />复制
            </Button>
            <Button type="button" variant="ghost" size="sm" className="hover:text-destructive" onClick={() => onAction({ kind: "delete", boardId: board.id })}>
              <Trash2 className="size-3.5" aria-hidden />删除
            </Button>
            {onHandoff && <Button type="button" className="ml-auto rounded-full" disabled={!board.items.length || board.items.some(unavailable) || boards.isFetching}
              onClick={() => onHandoff({ references: board.items, projectId: board.projectId,
                question: "请按顺序比较这些参考，结合我的批注和限制，给出适合当前项目的设计建议。" })}>
              <Sparkles className="size-4" aria-hidden />带到 Sol
            </Button>}
          </div>
        </article>)}
      </div>
    </>}
    {action && <BoardDialog title={actionTitle[action.kind]} busy={busy} onDismiss={() => onAction(null)}>
      {problem ?? ("boardId" in action && !selected
        ? <p role="alert">灵感板已删除或不可访问，请关闭后重新选择。</p>
        : <BoardForm action={action} url={url} userId={userId} boards={current} selected={selected} projects={options}
            busy={busy} setBusy={setBusy} projectError={projects.isError} onView={onView} onDismiss={() => onAction(null)}
            onUpdate={async (result, message) => {
              await cache.cancelQueries({ queryKey: key });
              cache.setQueryData<InspirationBoard[]>(key, rows => rows && [
                ...(result ? [result] : []), ...rows.filter(row => row.id !== (result?.id ?? selected?.id)),
              ]);
              setNotice(message);
              if (action.kind !== "add") onAction(null);
            }}
            reload={() => { onAction(null); void boards.refetch(); }} />)}
    </BoardDialog>}
  </>;
}

function BoardDialog({ title, busy, onDismiss, children }: { title: string; busy: boolean; onDismiss: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="board-title" onCancel={event => {
      if (busy) event.preventDefault();
      else onDismiss();
    }}
    className="m-auto max-h-[92dvh] w-[min(36rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl bg-card p-0 text-foreground shadow-lg backdrop:bg-foreground/30 backdrop:backdrop-blur-sm">
    <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-card px-5 py-3">
      <h2 id="board-title" className="text-lg font-semibold">{title}</h2>
      <Button type="button" aria-label="关闭灵感板窗口" variant="ghost" size="icon" disabled={busy}
        onClick={onDismiss}><X className="size-5" aria-hidden /></Button>
    </div>
    <div className="p-5">{children}</div>
  </dialog>;
}

function BoardForm({ action, url, userId, boards, selected, projects, projectError, busy, setBusy, onUpdate, onView, onDismiss, reload }: {
  action: BoardAction; url: string; userId: string; boards: InspirationBoard[]; selected?: InspirationBoard;
  projects: { id: string; name: string }[]; projectError: boolean;
  busy: boolean; setBusy: (value: boolean) => void;
  onUpdate: (result: InspirationBoard | null, message: string) => Promise<void>;
  onView: () => void; onDismiss: () => void; reload: () => void;
}) {
  const [original] = useState(selected);
  const [targetId, setTargetId] = useState("");
  const [name, setName] = useState(action.kind === "copy" ? (original?.name.slice(0, 55) + " · 副本") : original?.name ?? "");
  const [projectId, setProjectId] = useState(original?.projectId ?? "");
  const [entries, setEntries] = useState(action.kind === "add" ? [action.entry] : original?.items ?? []);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const saving = useRef(false);
  const deleting = action.kind === "delete";
  const target = boards.find(board => board.id === targetId);
  const updating = action.kind === "edit" || deleting ? original : target;
  const missingProject = projectId && !projects.some(p => p.id === projectId);
  const changed = original && (original.revision !== selected?.revision || original.items.some((item, i) => Boolean(item.card) !== Boolean(selected.items[i]?.card)));
  const restriction = (board: InspirationBoard) => board.items.some(unavailable) ? "请先移除失效引用"
    : action.kind === "add" && board.items.some(item => identity(item) === identity(action.entry)) ? "已加入"
    : board.items.length >= 4 ? "已满" : "";
  const invalid = !deleting && (targetId ? !target || Boolean(restriction(target)) : !name.trim() || missingProject)
    || !deleting && entries.some(item => unavailable(item) || !item.aspect.trim());

  function move(index: number, to: number) {
    const next = [...entries];
    next.splice(to, 0, ...next.splice(index, 1));
    setEntries(next);
  }

  async function save() {
    if (invalid || changed || conflict || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    const path = updating ? url + "/" + encodeURIComponent(updating.id) : url;
    const init = { headers: { "X-Novart-User": userId }, signal: AbortSignal.timeout(12000) };
    try {
      if (deleting && updating) {
        const result = await apiFetch<{ok: boolean}>(path + "?revision=" + updating.revision, { ...init, method: "DELETE" });
        if (result.ok !== true) throw new Error("删除未确认");
        await onUpdate(null, "已删除「" + updating.name + "」");
      } else {
        const body = {
          name: target ? target.name : name.trim(), projectId: target ? target.projectId : projectId || null,
          items: [...(target?.items ?? []), ...entries].map(referenceOnly),
          ...(updating && { revision: updating.revision }),
        };
        const { board } = InspirationBoardResult.parse(await apiFetch(path, {
          ...init, method: updating ? "PUT" : "POST", body: JSON.stringify(body),
        }));
        const message = (action.kind === "add" ? "已加入「" : "已保存「") + board.name + "」";
        setNotice(message);
        await onUpdate(board, message);
      }
    } catch (e) {
      if (e instanceof ApiFetchError && e.status > 0 && e.status < 500) {
        setError(errorText(e));
        setConflict([401,403,404,409].includes(e.status));
      } else {
        setConflict(true);
        setError("还不能确认改动是否保存，请重新读取灵感板后再操作。");
      }
    } finally { saving.current = false; setBusy(false); }
  }
  if (notice) return <div className="space-y-4">
    <p role="status" className="break-words">{notice}</p>
    <div className="flex flex-wrap gap-3">
      <Button type="button" variant="outline" onClick={onDismiss}>继续浏览</Button>
      <Button type="button" onClick={onView}>查看灵感板</Button>
    </div>
  </div>;
  if (changed || conflict) return <p role="alert" className="text-sm leading-6">
    {error || "灵感板已变化，请重新读取。"} <button type="button" className="text-accent-deep underline" onClick={reload}>关闭并重新读取</button>
  </p>;
  return <form aria-busy={busy} onSubmit={event => { event.preventDefault(); void save(); }}>
    <fieldset className="min-w-0 space-y-4 text-sm" disabled={busy}>
      {deleting ? <p className="break-words leading-6">确定删除「{original?.name}」和板内的批注？此操作无法撤销，原案例和收藏会保留。</p> : <>
        {action.kind === "add" && !!boards.length && <label className="block">选择灵感板
          <select className={inputClass + " mt-1.5"} value={targetId} onChange={e => setTargetId(e.target.value)}>
            <option value="">＋ 新建灵感板</option>
            {boards.map(board => <option key={board.id} value={board.id} disabled={!!restriction(board)}>
              {board.name} · {restriction(board) || board.items.length + " / 4"}
            </option>)}
          </select>
        </label>}
        {!targetId && <div className="grid gap-3 sm:grid-cols-2">
          <label>灵感板名称<input className={inputClass + " mt-1.5"} maxLength={60} value={name} required
            placeholder="例如，秋季上新" onChange={e => setName(e.target.value)} /></label>
          <label>关联项目
            <select className={inputClass + " mt-1.5"} value={projectId} onChange={e => setProjectId(e.target.value)}>
              <option value="">暂不关联</option>
              {missingProject && <option value={projectId} disabled>请重选关联项目</option>}
              {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>
          {projectError && <p className="text-xs text-muted-foreground sm:col-span-2">项目暂不可用，仍可保存个人灵感板。</p>}
        </div>}
        {entries.length === 0 && <p className="rounded-lg bg-muted p-4 leading-6 text-muted-foreground">保存后，在案例上点「加入灵感板」，最多选择 4 条参考。</p>}
        <datalist id="reference-aspects">{["整体", "构图", "用色", "排版", "光影", "材质", "系列感"].map(aspect => <option key={aspect} value={aspect} />)}</datalist>
        {entries.map((entry, index) => <section key={identity(entry)} aria-label={"参考 " + (index + 1)} className="space-y-3 rounded-xl border border-border p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <BoardThumbnail item={entry} />
            <p className="min-w-24 flex-1 break-words font-medium">{index + 1}. {itemLabel(entry)}</p>
            {action.kind !== "add" && <div className="ml-auto flex">
              <Button type="button" size="icon" variant="ghost" aria-label="上移" disabled={!index} onClick={() => move(index, index - 1)}><ArrowUp className="size-4" aria-hidden /></Button>
              <Button type="button" size="icon" variant="ghost" aria-label="下移" disabled={index === entries.length - 1} onClick={() => move(index, index + 1)}><ArrowDown className="size-4" aria-hidden /></Button>
              <Button type="button" size="icon" variant="ghost" aria-label="移除参考" onClick={() => setEntries(entries.filter(e => e !== entry))}><Trash2 className="size-4" aria-hidden /></Button>
            </div>}
          </div>
          {(["aspect", "note", "avoid"] as const).map(field => <label key={field} className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="shrink-0">{{aspect:"参考方向", note:"借鉴要点", avoid:"需要避开"}[field]}</span>
            <input className={inputClass + " min-w-0 text-foreground"} value={entry[field] ?? ""} disabled={unavailable(entry)}
              required={field === "aspect"} maxLength={field === "aspect" ? 32 : 200} list={field === "aspect" ? "reference-aspects" : undefined}
              placeholder={{ aspect:"构图、用色、排版…", note:"例如，保留标题旁边的留白", avoid:"例如，不沿用原图的标志"}[field]}
              onChange={event => setEntries(entries.map(item => item === entry ? { ...item, [field]: event.target.value } : item))} />
          </label>)}
        </section>)}
        <p className="text-xs leading-5 text-muted-foreground">只保存引用和你的批注。关联项目后，仍需手动带到 Sol 并确认发送。</p>
      </>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="sticky bottom-0 flex justify-end gap-2 bg-card py-2">
        <Button type="button" variant="ghost" onClick={onDismiss}>取消</Button>
        <Button type="submit" variant={deleting ? "destructive" : "primary"} disabled={Boolean(invalid)} className="rounded-full">
          {busy ? "处理中…" : deleting ? "确认删除" : "保存灵感板"}
        </Button>
      </div>
    </fieldset>
  </form>;
}
