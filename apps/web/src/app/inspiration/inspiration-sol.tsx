"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Check, ChevronDown, FolderOpen, Sparkles, X } from "lucide-react";
import { Button } from "@brandai/ui";
import { apiFetch } from "@/lib/client";
import { openSolInspiration } from "@/lib/sol-inspiration-handoff";
import { InspirationFacets, SOL_REQUEST_MAX_LENGTH, type InspirationCaseCard, type InspirationChatState } from "@brandai/contracts";
import { researchExcerpt } from "@/lib/inspiration/research-excerpt";
import { boardItem, referenceOnly, type BoardItem } from "./inspiration-ui";

type Project = { id: string; name: string };

export function useInspirationFacets(wsId: string, userId: string | undefined, enabled: boolean, epoch: string | null, projectId?: string) {
  return useQuery({
    queryKey: ["inspiration-facets", wsId, userId, epoch, projectId],
    enabled: enabled && !!userId,
    retry: false,
    queryFn: async ({ signal }) => {
      const query = projectId ? "?" + new URLSearchParams({ projectId }) : "";
      return InspirationFacets.parse(await apiFetch(`/api/workspaces/${encodeURIComponent(wsId)}/inspiration/facets${query}`, {
        headers: { "X-Novart-User": userId! }, cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      }));
    },
  });
}

export function useInspirationProjects(wsId: string, userId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["inspiration-projects", wsId, userId],
    queryFn: ({ signal }) => apiFetch<Project[]>(`/api/workspaces/${encodeURIComponent(wsId)}/projects`, {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    }),
    enabled,
    retry: false,
  });
}

// These are editable questions, not retrieved examples or claims of Omni coverage.
const studies = [
  { name: "系列感", question: "同一款产品有三种颜色，怎样让三张海报单看各有特点，放在一起又像一个系列？" },
  { name: "边光", question: "深色产品放在黑色背景上，怎样用边光勾出轮廓又不抢走主体？" },
  { name: "留白", question: "横版主视觉改成竖版时，如何安排留白，让标题和商品都清楚？" },
];

function StudySketch({ index }: { index: number }) {
  return <svg viewBox="0 0 144 78" className="w-full" aria-hidden>
    {index === 0 ? <>
      <rect width="144" height="78" className="fill-accent-soft" />
      {[0, 1, 2].map(i => <g key={i} transform={`translate(${14 + i * 40},13)`}>
        <rect width="35" height="52" rx="1.5" className={["fill-card", "fill-accent", "fill-accent-deep"][i]} />
        <rect x="5" y="6" width="14" height="2" className={i ? "fill-card" : "fill-accent-deep"} />
        <circle cx="17.5" cy="32" r="11" className={i === 1 ? "fill-accent-soft" : "fill-primary"} />
      </g>)}
    </> : index === 1 ? <>
      <rect width="144" height="78" className="fill-foreground" />
      <rect x="51" y="12" width="42" height="54" rx="16" className="fill-primary/10" />
      <path d="M51 46V29Q51 12 68 12H73 M93 30V49Q93 66 76 66H71" strokeWidth="2.8" strokeLinecap="round" className="fill-none stroke-accent" />
      <path d="M51 37V29Q51 12 68 12 M93 44V49Q93 66 76 66" strokeWidth="1.1" className="fill-none stroke-card" />
    </> : <>
      <rect width="144" height="78" className="fill-accent-soft" />
      <rect x="16" y="14" width="112" height="50" className="fill-card" />
      <path d="M24 25H58 M24 31H44" strokeWidth="3" className="stroke-foreground" />
      <circle cx="101" cy="42" r="16" className="fill-primary" />
    </>}
  </svg>;
}

export function DesignQuestions({ choose, value, expanded = false }: { choose: (question: string) => void; value?: string; expanded?: boolean }) {
  return <div className={expanded ? "grid gap-3 md:grid-cols-3 md:gap-5" : "grid grid-cols-3 gap-2 sm:gap-3"}>
    {studies.map(({ name, question }, index) => <button key={name} type="button" onClick={() => choose(question)}
      aria-pressed={expanded ? undefined : value === question} title={question}
      className={`overflow-hidden border border-border bg-card text-left font-medium transition-colors hover:border-primary focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:text-accent-deep ${expanded ? "grid grid-cols-[30%_1fr] items-center rounded-xl text-base md:block md:self-start" : "rounded-md text-xs"}`}>
      <span className={expanded ? "ml-3 block overflow-hidden rounded-md md:ml-0 md:rounded-none" : "block"}>
        <StudySketch index={index} />
      </span>
      <span className={expanded ? "block p-4 sm:p-5" : "block p-2 sm:px-3 sm:py-2.5"}>
        <span className="flex items-center justify-between gap-1">{name}
          {value === question ? <Check className="size-3.5" aria-hidden /> : <ArrowUpRight className="size-3.5 text-muted-foreground" aria-hidden />}
        </span>
        {expanded && <span className="mt-1 block text-xs font-normal leading-5 text-muted-foreground sm:text-sm sm:leading-6">{question}</span>}
      </span>
    </button>)}
  </div>;
}

export type InspirationDestination = {
  wsId: string;
  userId: string;
  workspaceName: string;
};

export type HandoffDraft = {
  question: string;
  item?: InspirationCaseCard;
  references?: BoardItem[];
  projectId?: string | null;
  research?: { id: string; preview: string; truncated: boolean };
};

export function researchDraft(item: InspirationChatState): HandoffDraft | null {
  if (item.status !== "SUCCEEDED" || item.outcome !== "answered" || !item.answer?.trim() || !item.citations.length) return null;
  const references: BoardItem[] = [];
  for (const card of item.citations) {
    const entry = boardItem(card);
    if (!entry) return null;
    if (!references.some(r => r.libraryId === entry.libraryId && r.caseId === entry.caseId)) references.push(entry);
  }
  if (references.length > 4) return null;
  return {
    references, question:item.question,
    research: {id:item.id, ...researchExcerpt(item.answer, item.citations)},
  };
}

export function SolDraftDialog({ destination, draft, onDismiss }: {
  destination: InspirationDestination;
  draft: HandoffDraft;
  onDismiss: () => void;
}) {
  const { wsId, userId, workspaceName } = destination;
  const { item, references } = draft;
  const maxLength = references ? SOL_REQUEST_MAX_LENGTH : 600;
  const dialog = useRef<HTMLDialogElement>(null);
  const [question, setQuestion] = useState(draft.question);
  const [confirmedResearch,setConfirmedResearch]=useState(false);
  const [projectId, setProjectId] = useState(draft.projectId ?? "");
  const [notice, setNotice] = useState("");
  const [leaving, setLeaving] = useState(false);
  const projects = useInspirationProjects(wsId, userId, true);
  const options = !projects.isError && Array.isArray(projects.data) ? projects.data : [];
  const project = options.find(p => p.id === projectId);
  const methods = useInspirationFacets(wsId, userId, Boolean(project && !references && !item), null, project?.id);
  const ready = project && question.trim() && question.length <= maxLength && !leaving && !projects.isFetching
    && (!draft.research || confirmedResearch)
    && (!item || item.analysisAllowed) && (!references || references.every(ref => ref.card?.analysisAllowed));

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const returned = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setLeaving(false);
      setConfirmedResearch(false);
      setProjectId("");
    };
    window.addEventListener("pageshow", returned);
    return () => {
      window.removeEventListener("pageshow", returned);
      element.close();
    };
  }, []);

  function go() {
    if (!ready || !project) return;
    setNotice("");
    setLeaving(true);
    try {
      openSolInspiration({
        workspaceId: wsId, userId, projectId: project.id, question: question.trim(),
        ...(draft.research && confirmedResearch && {researchId:draft.research.id}),
        ...(references ? { references: references.map(referenceOnly) }
          : item ? { source: { caseId: item.caseId, libraryId: item.libraryId, revision: item.revision } } : {}),
      });
    } catch (error) {
      setLeaving(false);
      setNotice(error instanceof Error ? error.message : "无法带到项目，请稍后重试。");
    }
  }

  return <dialog ref={dialog} aria-labelledby="sol-draft-title" onCancel={onDismiss}
    className="m-auto max-h-[92dvh] w-[min(32rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl bg-card p-0 text-foreground shadow-lg backdrop:bg-foreground/30 backdrop:backdrop-blur-sm">
    <form className="space-y-5 p-5 sm:p-7" onSubmit={e => { e.preventDefault(); go(); }}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="sol-draft-title" className="flex items-center gap-2 text-xl font-semibold">
          <Sparkles className="size-5 text-primary" aria-hidden />{item || references ? "带到 Sol" : "找设计方法"}
        </h2>
        <Button type="button" aria-label="关闭项目选择" variant="ghost" size="icon" onClick={onDismiss}><X className="size-5" aria-hidden /></Button>
      </div>
      {references ? <div className="space-y-2 rounded-xl bg-muted p-3 text-sm">
        {references.map(({card, revision, imageId, aspect, note, avoid}, i) => <div key={i} className="break-words">
          <p className="font-medium">{i + 1}. {card?.title}{imageId && card && " · 图 " + (card.images.findIndex(image => image.imageId === imageId) + 1)}</p>
          <p className="text-xs leading-5 text-muted-foreground">引用第 {revision} 版 · {aspect}{note && " · " + note}{avoid && " · 避开 " + avoid}</p>
        </div>)}
        <p className="text-xs leading-5 text-muted-foreground">打开项目后重新核对引用，不复制原图。</p>
        {draft.research && <>
          <p className="font-medium">研究摘要{draft.research.truncated && "（节选）"}</p>
          <p className="max-h-28 overflow-auto whitespace-pre-wrap break-words">{draft.research.preview}{draft.research.truncated && "…"}</p>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1 accent-primary" checked={confirmedResearch}
            onChange={event=>setConfirmedResearch(event.target.checked)}/>确认附上这份摘要，仅用于文字讨论。移除引用时会一并移除摘要。</label>
        </>}
      </div> : item ? <div className="rounded-lg bg-muted p-3 text-sm">
        <p className="line-clamp-2 break-all font-medium">{item.title}</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">引用第 {item.revision} 版，打开项目后重新核对访问权限，不复制原图。</p>
      </div> : <section>
        <p className="mb-2 text-sm text-muted-foreground">先写设计问题，选择项目后再核对 Omni 方法检索是否可用。</p>
        <DesignQuestions choose={setQuestion} value={question} />
      </section>}
      <label className="block text-sm font-medium">
        <span className="flex justify-between pb-2">设计问题<span aria-hidden className="text-xs font-normal tabular-nums text-muted-foreground">{question.length} / {maxLength}</span></span>
        <textarea value={question} maxLength={maxLength} rows={draft.research ? 7 : 3} required aria-label="设计问题"
          placeholder="希望解决什么问题？有哪些必须保留的细节？"
          onChange={e => setQuestion(e.target.value)}
          className="block w-full resize-y rounded-lg border border-border bg-background px-3 py-2.5 text-sm font-normal leading-6 outline-none focus:ring-2 focus:ring-ring" />
      </label>
      <div>
        <label className="block text-sm font-medium">
          <span className="mb-2 block break-all">选择项目 · {workspaceName}</span>
          <span className="relative flex items-center">
            <FolderOpen className="pointer-events-none absolute left-3 size-4 text-muted-foreground" aria-hidden />
            <select aria-label="目标项目" required value={project?.id ?? ""} onChange={e => setProjectId(e.target.value)}
              disabled={!options.length || projects.isFetching}
              className="h-11 w-full appearance-none truncate rounded-lg border border-border bg-background px-10 text-sm font-normal outline-none focus:ring-2 focus:ring-ring disabled:text-muted-foreground">
              <option value="">{projects.isPending ? "正在读取项目…" : projects.isError ? "项目暂不可用" : options.length ? "选择要继续设计的项目" : "暂无可用项目"}</option>
              {options.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 size-4 text-muted-foreground" aria-hidden />
          </span>
        </label>
        {project && !item && !references && <p role="status" className="mt-2 text-xs leading-5 text-muted-foreground">
          {methods.isFetching ? "正在核对项目的检索权限…" : methods.isSuccess && methods.data.methodsReady
            ? "此项目已开放 Omni 方法检索，发送后再查找。"
            : methods.isError ? "暂时无法确认 Omni 方法检索状态，仍可带入问题。"
            : "此项目暂不支持 Omni 方法检索，只带入设计问题。"}
        </p>}
        {projects.isError && <p role="alert" className="mt-2 text-xs text-muted-foreground">未能读取项目，请确认项目权限。<button className="ml-2 text-accent-deep underline" type="button" onClick={() => void projects.refetch()}>重新读取</button></p>}
        {!projects.isPending && !projects.isError && !options.length && <p role="status" className="mt-2 text-xs text-muted-foreground">请先<a className="mx-1 text-accent-deep underline" href={"/studio?" + new URLSearchParams({ workspaceId: wsId })}>回工作台创建项目</a>，再选择灵感。</p>}
      </div>
      {notice && <p role="alert" className="text-sm text-destructive">{notice}</p>}
      <div>
        <Button className="h-11 w-full rounded-full" disabled={!ready} type="submit">{leaving ? "正在打开项目…" : "打开项目，带到 Sol"}<ArrowUpRight className="size-4" aria-hidden /></Button>
        <p className="mt-2 text-center text-xs leading-5 text-muted-foreground">{references ? "带入参考和文字草稿。" : "带入文字草稿。"}核对后再发送，不会自动发起任务。</p>
      </div>
    </form>
  </dialog>;
}
