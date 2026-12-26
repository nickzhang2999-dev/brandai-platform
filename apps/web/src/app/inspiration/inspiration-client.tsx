"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import type { InspirationCaseCard, InspirationListResponse, InspirationChatState, InspirationBookmark } from "@brandai/contracts";
import { Button } from "@brandai/ui";
import { apiFetch, ApiFetchError } from "@/lib/client";
import { INSPIRATION_CHAT_CANCELLED, InspirationChatReceipt } from "@brandai/contracts";
import { inspirationRead, useQuestionReceipt } from "./inspiration-request";
import { InspirationThread } from "./inspiration-thread";
import { OmniTransferMeter } from "@/components/OmniTransferMeter";
import {
  ArrowRight, ArrowUp, Bookmark, ChevronDown, Layers, LayoutGrid, MessageCircle,
  MessageSquareText, Plus, RefreshCw, Search, SlidersHorizontal, Sparkles, X,
} from "lucide-react";
import { BookmarkRow, CaseDetail, CaseTile, FeedbackQueue } from "./inspiration-case";
import { accessError, boardItem, errorText, type CaseSelection, type SelectedImage } from "./inspiration-ui";
import { DesignQuestions, SolDraftDialog, researchDraft, useInspirationFacets, type HandoffDraft } from "./inspiration-sol";
import { InspirationBoards, type BoardAction } from "./inspiration-boards";
import { taxonomy, contentTypes } from "@/lib/inspiration/catalog";
import InspirationSyncStatus from "./inspiration-sync-status";
import InspirationReceive, { useInspirationReceive } from "./inspiration-receive";
import { ReceptionMenu } from "./inspiration-reception-menu";

type Filters = { q: string; kind: string; industry: string; medium: string; task: string };
const emptyFilters: Filters = { q: "", kind: "", industry: "", medium: "", task: "" };
type Workspace = { wsId: string; workspaceName: string; canEdit: boolean; userId?: string };
const tabs = [
  { id: "cases", label: "全部案例", icon: LayoutGrid },
  { id: "boards", label: "灵感板", icon: Layers },
  { id: "saved", label: "我的收藏", icon: Bookmark },
  { id: "feedback", label: "案例反馈", icon: MessageSquareText },
] as const;
const dimensions = [
  { key: "kind", label: "案例类型", all: "全部类型", choices: contentTypes },
  { key: "industry", label: "行业筛选", all: "全部行业", choices: taxonomy.industry },
  { key: "medium", label: "媒介筛选", all: "全部媒介", choices: taxonomy.medium },
  { key: "task", label: "设计任务", all: "全部任务", choices: taxonomy.task },
] as const;

export default function InspirationClient({ wsId, userId, workspaceName = "当前品牌", canEdit = true }: {
  wsId: string; workspaceName?: string; canEdit?: boolean; userId?: string;
}) {
  return <InspirationWorkspace key={JSON.stringify([wsId, userId])} wsId={wsId} userId={userId} workspaceName={workspaceName} canEdit={canEdit} />;
}

function InspirationWorkspace({ wsId, userId, workspaceName, canEdit }: Workspace) {
  const params = useSearchParams();
  const cache = useQueryClient();
  const base = `/api/workspaces/${encodeURIComponent(wsId)}/inspiration`;
  const chatHeaders = userId ? { "X-Novart-User": userId } : undefined;
  const urlFilters = JSON.stringify(Object.fromEntries(Object.keys(emptyFilters).map(key => [key, params.get(key) ?? ""])));
  const [filters, setFilters] = useState<Filters>(() => JSON.parse(urlFilters));
  const [applied, setApplied] = useState<Filters>(() => JSON.parse(urlFilters));
  useEffect(() => { const restored: Filters = JSON.parse(urlFilters); setFilters(restored); setApplied(restored); }, [urlFilters]);
  const caseId=params.get("caseId"),libraryId=params.get("libraryId")??undefined,revision=params.get("revision")??undefined;
  const imageId = params.get("imageId") ?? undefined;
  const [selected, setSelected] = useState<CaseSelection | null>(caseId ? { caseId, libraryId, revision, imageId } : null);
  const [handoff, setHandoff] = useState<HandoffDraft | null>(null);
  const [boardAction, setBoardAction] = useState<BoardAction | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [questionId, setQuestionId] = useState(() => {
    if (params.get("workspaceId") !== wsId || params.getAll("questionRequest").length !== 1) return null;
    const value = InspirationChatReceipt.shape.requestId.safeParse(params.get("questionRequest"));
    return value.success ? value.data : null;
  });
  const [chatOpen, setChatOpen] = useState(Boolean(questionId || params.get("conversationId")));
  const [pageError, setPageError] = useState("");
  const chatToggle = useRef<HTMLButtonElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const activeView = params.get("view");
  const [view, setView] = useState(() => tabs.find(tab => tab.id === activeView)?.id ?? "cases");
  useEffect(() => { setView(tabs.find(tab => tab.id === activeView)?.id ?? "cases"); }, [activeView]);
  useEffect(() => {
    setSelected(caseId ? { caseId, libraryId, revision, imageId } : null);
  }, [caseId, libraryId, revision, imageId]);
  const [conversationId, setConversationId] = useState<string | null>(params.get("conversationId"));
  const [question, setQuestion] = useState("");
  const [selectedImages, setSelectedImages] = useState<SelectedImage[]>([]);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [accessRevokedAt, setAccessRevokedAt] = useState(0);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pendingRequest = useRef<{ requestId: string; question: string; selectedImages: SelectedImage[] } | null>(null);
  const setUrl = useCallback((values: Record<string, string | null>) => {
    const url = new URL(window.location.href);
    url.searchParams.set("workspaceId", wsId);
    for (const [key, value] of Object.entries(values)) {
      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
  }, [wsId]);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const key = ["inspiration", wsId, userId, applied];
  // A full page is ~500KB, so background polling is limited to what the reader
  // can actually see: no timer on a hidden tab, and a slower cadence once the
  // first page is on screen (the release id already gates real changes, and the
  // manual "刷新状态" button covers the impatient case).
  const list = useQuery({ queryKey: key, queryFn: ({ signal }) => inspirationRead<InspirationListResponse>(`${base}?${new URLSearchParams(applied)}`, signal),
    placeholderData: keepPreviousData, retry: false, networkMode:"always", refetchOnReconnect:true, refetchInterval: 300000, refetchIntervalInBackground: false });
  // Later pages are fetched on demand from the cursor the server returned. They
  // are keyed by the same filter set state, so changing filters drops them.
  const [more, setMore] = useState<{ scope: string; cursor: string; cases: InspirationCaseCard[]; hasMore: boolean; nextCursor: string | null }[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [autoLoadBlocked, setAutoLoadBlocked] = useState(false);
  const appliedKey = JSON.stringify(applied);

  // Only a user-initiated filter change should say "updating"; the background
  // poll must not flicker the result line the reader is looking at.
  const appliedRef = useRef(applied);
  const [filterPending, setFilterPending] = useState(false);
  useEffect(() => {
    if (appliedRef.current === applied) return;
    appliedRef.current = applied; setFilterPending(true);
  }, [applied]);
  useEffect(() => { if (filterPending && !list.isFetching) setFilterPending(false); }, [filterPending, list.isFetching]);
  const permissionError = accessError(list.error);
  const accessDenied = permissionError || accessRevokedAt > 0 && list.dataUpdatedAt <= accessRevokedAt;
  const enabled = list.data?.enabled === true && !accessDenied;
  useEffect(() => { if (permissionError) setAccessRevokedAt(list.errorUpdatedAt); }, [permissionError, list.errorUpdatedAt]);
  useEffect(() => {
    if (enabled && selected) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [enabled, selected]);
  useEffect(() => {
    if (list.data?.enabled !== false && !accessDenied) return;
    setSelected(null); setSelectedImages([]); setHandoff(null); setBoardAction(null); setPageError(""); setQuestion("");
    pendingRequest.current = null; setMessage("");
    if (questionId) { setQuestionId(null); setUrl({questionRequest:null}); }
    // Other filter keys may still hold previously enabled lists. Preserve only
    // disabled status responses, so a URL change cannot revive cached cards.
    if (!accessDenied) cache.removeQueries({ queryKey: ["inspiration", wsId], predicate: query => (query.state.data as InspirationListResponse | undefined)?.enabled !== false });
    for (const prefix of ["inspiration-detail", "inspiration-chat", "inspiration-question-receipt", "inspiration-bookmarks", "inspiration-feedback", "inspiration-projects", "inspiration-boards", "inspiration-facets", "inspiration-receive"]) {
      void cache.cancelQueries({ queryKey: [prefix, wsId] });
      cache.removeQueries({ queryKey: [prefix, wsId] });
    }
  }, [list.data?.enabled, accessDenied, cache, wsId, questionId, setUrl]);
  const contentEpoch = list.data ? `${list.data.sourceLibrary?.id ?? "legacy"}:${list.data.activeRelease?.id ?? "empty"}:${list.data.withdrawalSequence}` : null;
  const facets = useInspirationFacets(wsId, userId, enabled && view === "cases", contentEpoch);
  const canCheckFirstSetup = !enabled && canEdit && list.error instanceof ApiFetchError && list.error.status === 503;
  const receive = useInspirationReceive(wsId, userId, enabled || canCheckFirstSetup, !enabled);
  const quota = receive.data?.chatQuota;
  const quotaExhausted = quota && (quota.userRemaining === 0 || quota.tenantRemaining === 0);
  const bookmarks = useQuery({ queryKey: ["inspiration-bookmarks", wsId, userId, contentEpoch], queryFn: ({ signal }) => inspirationRead<{ items: InspirationBookmark[] }>(`${base}/bookmarks`, signal), retry: false, networkMode:"always", refetchOnReconnect:true, enabled });
  const detail = useQuery({ queryKey: ["inspiration-detail", wsId, userId, contentEpoch, selected?.libraryId, selected?.caseId, selected?.revision], queryFn: ({ signal }) => {
    const query=new URLSearchParams();
    if(selected!.libraryId!==undefined)query.set("libraryId",selected!.libraryId);
    if(selected!.revision!==undefined)query.set("revision",selected!.revision);
    return inspirationRead<InspirationCaseCard>(`${base}/cases/${encodeURIComponent(selected!.caseId)}${query.size?"?"+query:""}`, signal);
  }, enabled: enabled && Boolean(selected), retry: false, networkMode:"always", refetchOnReconnect:true });
  const imageIndex = selected?.imageId === undefined ? 0 : detail.data?.images.findIndex(img => img.imageId === selected.imageId) ?? -1;
  const historyKey = (id:string|null) => ["inspiration-chat", wsId, userId, contentEpoch, id];
  const history = useQuery({ queryKey: historyKey(conversationId), queryFn: ({ signal }) => inspirationRead<{ items: InspirationChatState[] }>(`${base}/chat?conversationId=${encodeURIComponent(conversationId!)}`, signal, chatHeaders), enabled: enabled && Boolean(conversationId), retry: false, networkMode:"always", refetchOnReconnect:true,
    refetchInterval: (q) => q.state.data?.items.some((item) => ["PENDING", "RUNNING"].includes(item.status)) ? 2000 : false });
  const pageScope = JSON.stringify([wsId, appliedKey, contentEpoch, enabled, accessRevokedAt]);
  const activePageScope = useRef(pageScope);
  activePageScope.current = pageScope;
  const pendingPage = useRef<AbortController | null>(null);
  useEffect(() => {
    setMore([]); setLoadingMore(false); setAutoLoadBlocked(false); setPageError("");
    pendingPage.current?.abort(); pendingPage.current = null;
    return () => { pendingPage.current?.abort(); pendingPage.current = null; };
  }, [pageScope]);
  const currentMore = useMemo(() => more.filter(page => page.scope === pageScope), [more,pageScope]);
  const previousEpoch = useRef<string | null>(null);
  useEffect(() => {
    if (!contentEpoch) return;
    if (previousEpoch.current && previousEpoch.current !== contentEpoch) {
      setSelectedImages([]); setHandoff(null); setBoardAction(null); pendingRequest.current = null;
      // Protect against briefly showing a previously cached filter or bookmark
      // after a withdrawal, even when its refetch is slow.
      for (const prefix of ["inspiration", "inspiration-detail", "inspiration-chat", "inspiration-bookmarks", "inspiration-feedback", "inspiration-boards", "inspiration-facets"]) {
        cache.removeQueries({ queryKey: [prefix, wsId], type: "inactive" });
      }
    }
    previousEpoch.current = contentEpoch;
  }, [contentEpoch, cache, wsId]);
  // Full case bodies and conversation history stay out of browser persistence.
  const lookup = useQuestionReceipt(wsId,userId,questionId,enabled && !sending);
  const acceptQuestion = useCallback((id: string, conversation: string) => {
    const request = pendingRequest.current;
    if (request && request.requestId !== id) return;
    setConversationId(conversation);
    setQuestionId(null);
    setUrl({conversationId:conversation,questionRequest:null});
    if (request) {
      setQuestion(current => current === request.question ? "" : current);
      setSelectedImages(current => current === request.selectedImages ? [] : current);
      pendingRequest.current = null;
    }
    void cache.invalidateQueries({queryKey:["inspiration-chat",wsId,userId,contentEpoch,conversation]});
    void cache.invalidateQueries({queryKey:["inspiration-receive",wsId,userId]});
  }, [cache,wsId,userId,contentEpoch,setUrl]);
  const matchingReceipt = lookup.data && lookup.data.requestId === questionId &&
    (!conversationId || lookup.data.conversationId === conversationId) ? lookup.data : undefined;
  useEffect(() => {
    if (enabled && !sending && matchingReceipt) acceptQuestion(matchingReceipt.requestId,matchingReceipt.conversationId);
  }, [enabled,sending,matchingReceipt,acceptQuestion]);
  const busy = sending || !!questionId || Boolean(history.data?.items.some((item) => ["PENDING", "RUNNING"].includes(item.status)));
  const lastTurn = history.data?.items.at(-1);
  const chatLibraryId = (conversationId ? lastTurn?.sourceLibrary?.id : undefined) ?? list.data?.sourceLibrary?.id;
  const historyUnconfirmed = Boolean(conversationId && (history.isPending || history.isError));
  function applyFilters(next: Filters) { const clean = { ...next, q: next.q.trim() }; setFilters(clean); setApplied(clean); setUrl(clean); }
  async function ask() {
    const text = question.trim(); if (!enabled || !canEdit || !text || busy || historyUnconfirmed || quotaExhausted) return;
    if (chatLibraryId && selectedImages.some(image => image.libraryId && image.libraryId !== chatLibraryId)) {
      setMessage("所选图片与当前对话来自不同灵感库，请开启新对话后选择当前库的图片。"); return;
    }
    const images = selectedImages.map(({ caseId, imageId, revision, libraryId }) => ({ caseId, imageId, revision, ...(libraryId ? { libraryId } : {}) }));
    const payload = { question: text, ...(chatLibraryId ? { libraryId: chatLibraryId } : {}), ...(conversationId ? { conversationId } : {}), ...(images.length ? { selectedImages: images } : {}) };
    if (pendingRequest.current) return;
    const request = { requestId: crypto.randomUUID(), question, selectedImages };
    pendingRequest.current = request;
    setQuestionId(request.requestId);
    setUrl({questionRequest:request.requestId});
    setSending(true); setMessage("");
    try {
      const result = await apiFetch<{ id: string; conversationId: string; requestId?: string }>(`${base}/chat`, {
        method: "POST", headers: chatHeaders, signal:AbortSignal.timeout(12_000), body: JSON.stringify({ ...payload, requestId: request.requestId }),
      });
      if (!alive.current || pendingRequest.current !== request) return;
      // Older servers return only the task and conversation on the POST. A
      // conflicting receipt must never select a different conversation.
      const acknowledgement = InspirationChatReceipt.safeParse({requestId:result?.requestId===undefined ? request.requestId : result.requestId,
        id:result?.id,conversationId:result?.conversationId});
      if (acknowledgement.success && acknowledgement.data.requestId===request.requestId &&
          (!conversationId || conversationId === result.conversationId))
        acceptQuestion(request.requestId, result.conversationId);
    } catch (error) {
      // For an incomplete reply perform only scoped reads. A different question
      // in the conversation cannot confirm this one, even after a reload.
      if (alive.current && pendingRequest.current === request && error instanceof ApiFetchError &&
          error.status >= 400 && error.status < 500 && error.status !== 408) {
        pendingRequest.current = null;
        setQuestionId(null); setUrl({questionRequest:null}); setMessage(errorText(error));
        void cache.invalidateQueries({ queryKey: ["inspiration-receive", wsId, userId] });
      }
    } finally {
      if (alive.current) setSending(false);
    }
  }
  // Every rendered card: the first page plus each explicitly loaded later page,
  // deduplicated by library+case so a case republished mid-walk cannot appear twice.
  const items = useMemo(() => {
    const seen = new Set<string>();
    const all = [...(list.data?.cases ?? []), ...currentMore.flatMap(page => page.cases)];
    return all.filter(item => { const id = `${item.libraryId}:${item.caseId}`; if (seen.has(id)) return false; seen.add(id); return true; });
  },[list.data?.cases,currentMore]);
  const hasMore = (currentMore.length ? currentMore[currentMore.length - 1]!.hasMore : list.data?.hasMore) === true;
  async function loadMore() {
    const cursor = currentMore.length ? currentMore[currentMore.length - 1]!.nextCursor : list.data?.nextCursor;
    if (!cursor || pendingPage.current || !enabled || list.isPlaceholderData || list.isError) return;
    const controller = new AbortController(); pendingPage.current = controller;
    const requestScope = pageScope;
    setAutoLoadBlocked(false); setLoadingMore(true); setPageError("");
    try {
      const page = await inspirationRead<InspirationListResponse>(`${base}?${new URLSearchParams({ ...applied, cursor })}`,controller.signal);
      if (!alive.current || controller.signal.aborted || activePageScope.current !== requestScope) return;
      const responseEpoch = `${page.sourceLibrary?.id ?? "legacy"}:${page.activeRelease?.id ?? "empty"}:${page.withdrawalSequence}`;
      if (!page.enabled || responseEpoch !== contentEpoch) { setMore([]); void list.refetch(); return; }
      setMore(previous => [...previous.filter(entry => entry.scope === requestScope), { scope: requestScope, cursor, cases: page.cases, hasMore: page.hasMore === true, nextCursor: page.nextCursor ?? null }]);
    } catch (error) {
      if (alive.current && !controller.signal.aborted && activePageScope.current === requestScope) {
        if (accessError(error)) { setAccessRevokedAt(Date.now()); setMore([]); }
        setAutoLoadBlocked(true); setPageError(errorText(error));
      }
    } finally {
      if (pendingPage.current === controller) { pendingPage.current = null; if (alive.current) setLoadingMore(false); }
    }
  }
  async function cancel(id: string) {
    setCancelling(id); setMessage("");
    try { await apiFetch(`${base}/chat/${encodeURIComponent(id)}/cancel`, { method: "POST", headers: chatHeaders, signal:AbortSignal.timeout(12_000) }); await history.refetch(); }
    catch (error) { if (alive.current) { setMessage(errorText(error)); void history.refetch(); } }
    finally { if (alive.current) setCancelling(null); }
  }
  // Infinite scroll: when the sentinel below the grid becomes visible, fetch the
  // next page. The button stays as a keyboard/manual fallback and as the
  // no-observer path, so neither is the only way to reach the remaining cases.
  const sentinel = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore || loadingMore || autoLoadBlocked || list.isPlaceholderData || list.isError) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMoreRef.current();
    }, { rootMargin: "200px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [view, hasMore, loadingMore, items.length, autoLoadBlocked, list.isPlaceholderData, list.isError]);
  const openCase = useCallback((target: CaseSelection) => {
    setSelected(target);
    setUrl({ caseId: target.caseId, libraryId: target.libraryId ?? null, revision: target.revision ?? null, imageId: target.imageId ?? null });
  }, [setUrl]);
  function closeCase() {
    setSelected(null);
    setBoardAction(null);
    setUrl({ caseId: null, libraryId: null, revision: null, imageId: null });
    setHandoff(null);
    if (selectedImages.length) showChat();
  }
  const addToBoard = useCallback((card: InspirationCaseCard, imageId?: string) => {
    const entry = boardItem(card, imageId);
    if (entry) setBoardAction({kind: "add", entry});
  }, []);
  function showChat() {
    setChatOpen(true);
    requestAnimationFrame(() => prompt.current?.focus());
  }
  function refresh() {
    void list.refetch();
    void bookmarks.refetch();
    void cache.invalidateQueries({ queryKey: ["inspiration-receive", wsId] });
    void cache.invalidateQueries({ queryKey: ["inspiration-facets", wsId, userId] });
    void cache.invalidateQueries({ queryKey: ["inspiration-boards", wsId, userId] });
    if (conversationId) void history.refetch();
    if (selected) void detail.refetch();
  }
  const dirty = JSON.stringify(filters) !== JSON.stringify(applied);
  const catalogError = list.isError && <div role="alert" className="rounded-2xl border border-border p-5"><p>{errorText(list.error)}</p><Button className="mt-3" onClick={() => void list.refetch()}>重新读取</Button></div>;
  const destination = userId && canEdit && !accessDenied && !list.isPending && (!list.isError || canCheckFirstSetup)
    ? { wsId, userId, workspaceName } : null;
  const sync = list.data?.syncStatus;
  const shared = list.data?.sourceLibrary?.kind === "SHARED" ? list.data.sourceLibrary.id : undefined;
  const hasReception = shared && receive.data?.sourceLibrary?.id === shared && !!receive.data.reception;
  const needsAttention = receive.state === "error" || Boolean(list.data?.error)
    || [sync?.content, sync?.withdrawals].some(channel => channel?.state === "stale" || channel?.state === "error");
  const empty = !list.isPending && !accessDenied && (list.data?.enabled === false || canCheckFirstSetup || enabled && !items.length && view === "cases");
  const showSuggestions = empty && destination && !chatOpen;
  const hasFilters = Object.values(applied).some(Boolean);
  const filterCount = [filters.industry, filters.task, filters.kind, filters.medium].filter(Boolean).length;
  // Counts cover all authorized records, never just the loaded page. Retain
  // an existing URL filter so an obsolete selection can always be cleared.
  const groups = dimensions.flatMap(({key, label, all, choices}) => {
    const counts = facets.isSuccess ? facets.data[key] : {};
    const options = Object.entries(choices).filter(([id]) => (counts[id] ?? 0) > 0)
      .map(([id, text]) => ({id, text, count: counts[id]!}));
    if (!filters[key] && !options.some(o => o.count < (list.data?.caseCount ?? 0))) return [];
    return [{key, label, all, options}];
  });
  const methodQuestion = filters.q.trim()
    ? `围绕“${filters.q.trim()}”，有哪些可迁移的设计方法？请说明如何运用、怎么判断效果以及何时不适用。` : "";
  const visibleBookmarks = accessError(bookmarks.error) ? [] : bookmarks.data?.items ?? [];
  const savedCases = new Set(visibleBookmarks.filter(row => !row.unavailable).map(row => `${row.libraryId ?? row.case?.libraryId}:${row.caseId}:${row.revision}`));

  return <div data-testid="inspiration-page" className="min-w-0">
    <div className="mb-3 flex flex-wrap items-center gap-2 sm:mb-5 sm:gap-3">
      <h1 className="mr-auto text-xl font-semibold tracking-tight sm:text-2xl md:text-3xl">统一灵感库</h1>
      {enabled && <Button type="button" variant="outline" className="h-10 rounded-full px-3 sm:px-4"
        ref={chatToggle} aria-label="灵感助手" title="灵感助手" aria-controls="inspiration-chat" aria-expanded={chatOpen}
        onClick={() => chatOpen ? setChatOpen(false) : showChat()}>
        <MessageCircle className="size-4 text-accent-deep" aria-hidden />
        <span className="hidden min-[430px]:inline">灵感助手</span>{busy && <span role="status" className="size-2 rounded-full bg-primary motion-safe:animate-pulse" aria-label="正在回答" />}
      </Button>}
      {destination && <Button type="button" className="h-10 rounded-full px-3 sm:px-4" onClick={() => setHandoff({ question: methodQuestion })}>
        <Sparkles className="size-4" aria-hidden />找设计方法
      </Button>}
    </div>

    {list.isPending && <div role="status">
      <p className="mb-4 text-sm text-muted-foreground">正在读取灵感库…</p>
      <div aria-hidden className="grid grid-cols-2 gap-4 motion-safe:animate-pulse md:grid-cols-3 xl:grid-cols-4">
        {[0, 1, 2, 3].map(i => <div key={i} className="aspect-[5/4] rounded-xl bg-muted" />)}
      </div>
    </div>}
    {!canCheckFirstSetup && catalogError}
    {accessDenied && !permissionError && <div role="alert" className="rounded-2xl border border-border p-5">
      <p>当前品牌的灵感库访问权限已失效，请重新读取。</p>
      <Button className="mt-3" onClick={() => void list.refetch()}>重新读取</Button>
    </div>}
    {list.data?.enabled === false && <div role="status" className="rounded-2xl border border-border bg-card p-6">
      <h2 className="text-lg font-semibold">灵感库尚未开放</h2>
      <p className="mt-2 text-sm text-muted-foreground">接通审核案例后，这里会显示可浏览和引用的设计内容。</p>
    </div>}

    {enabled && <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border">
      <div className="flex w-full justify-between gap-2 sm:w-auto sm:gap-6" role="group" aria-label="浏览范围">
        {tabs.filter(tab => tab.id !== "boards" || userId).map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-pressed={id === view} onClick={() => {
          setView(id); setUrl({ view: id === "cases" ? null : id });
        }} className="-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent py-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:text-accent-deep">
          <Icon className="hidden size-4 min-[450px]:block" aria-hidden />{label}
        </button>)}
      </div>
      <div className="flex w-full flex-wrap items-center gap-1.5 py-1 text-xs text-muted-foreground md:w-auto md:gap-3">
        <span className="mr-auto tabular-nums">库内 {list.data?.caseCount} 个案例</span>
        {sync?.source === "archive" && !hasReception && <span className="rounded-full bg-accent-soft px-2 py-1 text-accent-deep">固定归档</span>}
        <button type="button" aria-expanded={libraryOpen} aria-controls="inspiration-library" onClick={() => setLibraryOpen(open => !open)}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-md hover:text-accent-deep focus-visible:ring-2 focus-visible:ring-ring">
          <span className={hasReception ? "hidden sm:inline" : undefined}>{needsAttention ? <span className="text-destructive">更新需检查</span>
            : receive.state === "running" && !hasReception ? <span className="text-accent-deep">正在接收</span>
            : list.data?.sourceLibrary?.kind === "SHARED" ? "公司共享库" : list.data?.sourceLibrary ? "品牌私有库" : "灵感库"}</span>
          <span>动态</span><ChevronDown className={`size-3.5 ${libraryOpen ? "rotate-180" : ""}`} aria-hidden />
        </button>
        <Button type="button" variant="ghost" size="sm" className="gap-1.5 px-2 text-muted-foreground" aria-label="刷新状态" onClick={refresh}>
          <RefreshCw className={`size-3.5 ${list.isFetching ? "motion-safe:animate-spin" : ""}`} aria-hidden /><span className="hidden sm:inline">刷新</span>
        </Button>
        {hasReception && <ReceptionMenu key={`${shared}:${receive.data?.source}:${receive.data?.reception?.canManage}`}
          receive={receive} needsAttention={needsAttention} />}
      </div>
    </div>}
    {enabled && !libraryOpen && receive.running && receive.task?.progress && !receive.interrupted &&
      receive.data?.sourceLibrary?.id === list.data?.sourceLibrary?.id &&
      <div className="mb-3 flex max-w-xl items-center gap-3 rounded-xl bg-card px-3 py-1 ring-1 ring-inset ring-border">
        <div className="min-w-0 flex-1"><OmniTransferMeter progress={receive.task.progress}/></div>
        <button type="button" className="min-h-8 shrink-0 text-xs text-accent-deep hover:underline"
          onClick={() => setLibraryOpen(true)}>查看进度</button>
      </div>}
    {enabled && !canEdit && <p className="mb-4 text-sm text-muted-foreground">你在此品牌具有只读权限；收藏与问答需要编辑权限。你仍可整理个人灵感板。</p>}
    {enabled && !libraryOpen && needsAttention && <p className="mb-4 rounded-md bg-muted px-4 py-3 text-sm" role="status">
      {sync?.withdrawals.state === "error" || sync?.withdrawals.state === "stale"
        ? "撤回检查未能确认，新的撤回可能尚未收到。"
        : "最近更新还未完成，仍可浏览已同步的案例。"}
      <button type="button" className="ml-2 text-accent-deep underline" onClick={() => setLibraryOpen(true)}>查看库动态</button>
    </p>}
    {(enabled || canCheckFirstSetup) && <section id="inspiration-library" hidden={enabled && !libraryOpen} aria-label="库动态">
      {enabled && list.data && <div className="mb-4 text-xs leading-5 text-muted-foreground">
        {list.data.sourceLibrary && <p role="status" data-testid="inspiration-library-scope">
          {list.data.sourceLibrary.kind === "SHARED"
            ? "当前为公司共享灵感库。同公司内有品牌访问权限的成员可浏览，收藏与对话仍按品牌隔离。"
            : "当前为品牌私有灵感库。仅当前品牌成员可浏览，切换品牌不会共享这里的案例。"}
        </p>}
        <p className="break-all">当前品牌为 {workspaceName}，使用{list.data.searchMode === "hybrid" ? "关键词与语义检索" : "关键词与标签检索"}。刷新只读取已同步内容，不会触发新的模型分析。</p>
      </div>}
      <InspirationReceive receive={receive} setupOnly={!enabled} setupFallback={catalogError} />
      {enabled && list.data && <InspirationSyncStatus data={list.data} />}
    </section>}

    {enabled && list.data && <div className={chatOpen ? "grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_330px] xl:gap-7" : ""}>
      <section aria-label="案例浏览" className="min-w-0">
        {view === "cases" ? <>
          {(list.data.caseCount > 0 || hasFilters || dirty) && <form aria-label="筛选灵感案例" className="mb-3" onSubmit={event => { event.preventDefault(); applyFilters(filters); }}>
            <div className={`flex flex-col gap-3 ${chatOpen ? "2xl:flex-row" : "xl:flex-row"}`}>
              <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center rounded-full border border-border bg-card py-1.5 pl-5 pr-1.5 shadow-hairline transition-shadow focus-within:border-primary focus-within:shadow-focus">
                <Search aria-hidden className="size-[18px] shrink-0 text-muted-foreground" />
                <input aria-label="搜索案例" className="h-9 min-w-0 flex-1 bg-transparent px-3 text-sm outline-none" value={filters.q} maxLength={300} placeholder="搜索作品、品牌或设计手法" onChange={e => setFilters(previous => ({ ...previous, q: e.target.value }))} />
                {filters.q && <button type="button" className="mr-1 rounded-full p-2 text-muted-foreground hover:bg-muted" aria-label="清空关键词" onClick={() => setFilters(previous => ({ ...previous, q: "" }))}><X className="size-4" aria-hidden /></button>}
                <Button type="submit" className="rounded-full px-5">查找</Button>
              </div>
              {!!groups.length && <Button type="button" size="icon" aria-label="筛选条件" aria-expanded={filterOpen} aria-controls="catalog-filters"
                onClick={() => setFilterOpen(open => !open)} variant={filterCount ? "primary" : "outline"} className="relative size-11 shrink-0 rounded-full sm:hidden">
                <SlidersHorizontal className="size-4" aria-hidden />
                {!!filterCount && <span className="text-xs">{filterCount}</span>}
              </Button>}
              </div>
              {!!groups.length && <div id="catalog-filters" className={`${filterOpen ? "grid" : "hidden"} min-w-0 grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap`}>
                {groups.map(({key, label, all, options}) => <CatalogSelect key={key} label={label} all={all}
                  options={options} value={filters[key]} onChange={value => setFilters(previous => ({ ...previous, [key]: value }))} />)}
              </div>}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span role="status">{filterPending ? "正在更新筛选结果…" : `当前显示 ${items.length} 个案例${hasMore && list.data.matchedCount !== undefined ? `（共 ${list.data.matchedCount} 个）` : ""}`}</span>
                <span>{list.data.searchMode === "hybrid" ? "关键词与语义检索" : "关键词与标签检索"}</span>
                {facets.isError && <button type="button" className="text-accent-deep underline" onClick={() => void facets.refetch()}>重新读取分类</button>}
              </span>
              {dirty && <span className="text-accent-deep">筛选条件有改动，点“查找”后生效</span>}
              {(dirty || hasFilters) && <button type="button" className="min-h-7 hover:text-accent-deep" onClick={() => applyFilters(emptyFilters)}>清除筛选</button>}
            </div>
          </form>}

          {!items.length && <div className={showSuggestions ? "flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-muted px-4 py-3" : "rounded-2xl border border-dashed border-border bg-card p-6 text-center sm:p-9"} role="status">
            {!showSuggestions && <Search className="mx-auto mb-3 size-6 text-muted-foreground" aria-hidden />}
            <h2 className="font-medium">{list.data.caseCount ? "没有符合这些条件的案例" : "等待第一批审核案例"}</h2>
            <p className="text-sm leading-6 text-muted-foreground">{list.data.caseCount ? "试着减少筛选条件，或换一个关键词。" : "案例完成审核并同步后，会在这里出现图片、中文分析和原始出处。"}</p>
            {!list.data.caseCount && <Button className={showSuggestions ? "rounded-full sm:ml-auto" : "mt-4 rounded-full"} type="button" variant="outline" onClick={() => {
              setLibraryOpen(true);
              requestAnimationFrame(() => document.getElementById("inspiration-library")?.scrollIntoView({ block: "start" }));
            }}>查看库动态</Button>}
          </div>}
          <div className={`grid grid-cols-1 gap-x-4 gap-y-7 min-[380px]:grid-cols-2 sm:gap-x-5 ${chatOpen ? "md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3" : "md:grid-cols-3 xl:grid-cols-4"}`}>
            {items.map(item => <CaseTile key={`${item.libraryId}:${item.caseId}:${item.revision}`} item={item}
              saved={savedCases.has(`${item.libraryId}:${item.caseId}:${item.revision}`)}
              onAdd={userId && item.libraryId && item.analysisAllowed ? addToBoard : undefined}
              onOpen={openCase} />)}
          </div>
          {hasMore && <div ref={sentinel} className="flex justify-center py-6" data-testid="inspiration-sentinel">
            <Button type="button" variant="outline" className="rounded-full" disabled={loadingMore || list.isPlaceholderData || list.isError}
              onClick={() => void loadMore()}>{loadingMore ? "正在加载…" : "加载更多案例"}</Button>
          </div>}
          {pageError && <p role="alert" className="text-center text-sm text-destructive">{pageError}</p>}
        </> : view === "feedback" ? <FeedbackQueue base={base} wsId={wsId} userId={userId} epoch={contentEpoch} onOpen={openCase} /> : view === "saved" && <>
          {bookmarks.isPending && <p role="status">正在读取收藏…</p>}
          {bookmarks.isError && <p role="alert">{errorText(bookmarks.error)}</p>}
          {bookmarks.data?.items.length === 0 && <div className="rounded-2xl border border-dashed border-border p-10 text-center">
            <Bookmark aria-hidden className="mx-auto mb-3 size-6 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">尚未收藏案例。打开案例可以记录借鉴点并保存到项目。</p>
            <Button variant="outline" className="mt-4 rounded-full" onClick={() => { setView("cases"); setUrl({ view: null }); }}>逛逛案例<ArrowRight className="size-4" aria-hidden /></Button>
          </div>}
          <div className="grid gap-4 md:grid-cols-2">
            {visibleBookmarks.map(item => <BookmarkRow key={item.id} base={base} canEdit={canEdit} item={item}
              onOpen={() => openCase({ caseId: item.caseId, libraryId: item.libraryId ?? item.case?.libraryId, revision: String(item.revision) })} onChange={() => void bookmarks.refetch()} />)}
          </div>
        </>}
        {userId && (view === "boards" || boardAction) && <InspirationBoards key={contentEpoch} wsId={wsId} userId={userId} base={base}
          active={view === "boards"} epoch={contentEpoch} action={boardAction} onAction={setBoardAction}
          onOpen={openCase} onHandoff={destination ? setHandoff : undefined}
          onBrowse={() => { setView("cases"); setUrl({view: null}); }}
          onView={() => {
            setBoardAction(null); setSelected(null); setView("boards");
            setUrl({view: "boards", caseId: null, libraryId: null, revision: null, imageId: null});
          }} />}
      </section>
      {chatOpen && <section id="inspiration-chat" aria-label="灵感对话" className="order-first flex min-h-0 min-w-0 flex-col rounded-2xl border border-border bg-card p-4 shadow-sm lg:sticky lg:top-4 lg:order-last lg:max-h-[calc(100dvh-2rem)]">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><MessageCircle className="size-4 text-accent-deep" aria-hidden />灵感助手</h2>
          <Button variant="ghost" size="sm" disabled={sending} className="ml-auto px-2 text-muted-foreground" onClick={() => {
            setConversationId(null); setQuestion(""); setSelectedImages([]); setMessage("");
            pendingRequest.current = null; setQuestionId(null); setUrl({ conversationId: null, questionRequest:null }); prompt.current?.focus();
          }}><Plus className="size-3.5" aria-hidden />新对话</Button>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭灵感助手" onClick={() => {
            setChatOpen(false); chatToggle.current?.focus();
          }}><X className="size-4" aria-hidden /></Button>
        </div>
        {!conversationId && !questionId && <p className="mb-4 text-sm leading-6 text-muted-foreground">从案例中挑一两张图，比较构图、用色或排版。也可以直接提问。</p>}
        {canEdit && quota && <p className="mb-3 text-xs leading-5 text-muted-foreground" role="status">
          今日剩余　个人 {quota.userRemaining} / {quota.userLimit} · 团队 {quota.tenantRemaining} / {quota.tenantLimit}
          {quotaExhausted && <span className="block text-accent-deep">今日额度已用完，{new Date(quota.resetAt).toLocaleString("zh-CN", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit"})} 恢复。</span>}
        </p>}
        <InspirationThread key={conversationId} lastTurn={lastTurn && lastTurn.id + ":" + lastTurn.status}>
          {history.isError && <div role="alert"><p>{errorText(history.error)}</p><button className="text-accent-deep underline" onClick={() => void history.refetch()}>重新读取对话</button></div>}
          {conversationId && history.isPending && <p role="status" className="text-sm text-muted-foreground">正在读取上次对话…</p>}
          {!accessError(history.error) && history.data?.items.map(item => <article key={item.id} className="space-y-3 pb-4">
            <p className="ml-5 whitespace-pre-wrap rounded-lg rounded-tr-sm bg-accent-soft p-3 text-sm leading-6">{item.question}</p>
            {["PENDING", "RUNNING"].includes(item.status) ? <div>
              <p className="text-sm text-muted-foreground" role="status">正在整理证据与回答，可以离开页面后继续查看。</p>
              <button className="mt-2 text-xs text-accent-deep underline disabled:opacity-50" disabled={cancelling === item.id} onClick={() => void cancel(item.id)}>{cancelling === item.id ? "正在取消…" : "取消回答"}</button>
            </div> : item.status === "FAILED" && item.error === INSPIRATION_CHAT_CANCELLED
              ? <p role="status" className="text-sm text-muted-foreground">已取消这次回答</p>
              : item.status === "FAILED"
              ? <p role="alert" className="text-sm text-destructive">{item.error ?? "回答未完成，请稍后重试。"}</p>
              : <>
                {item.outcome && item.outcome !== "answered" && <p className="text-sm font-medium text-muted-foreground">
                  {{no_match:"暂无匹配案例", unavailable:"引用暂不可用", unknown:"回答依据待核对"}[item.outcome]}
                </p>}
                <p className="whitespace-pre-wrap text-sm leading-6">{item.answer}</p>
              </>}
            {item.citations.map((citation, i) => <button key={`${citation.libraryId}:${citation.caseId}:${citation.revision}`}
              className="block text-left text-sm text-accent-deep underline underline-offset-4"
              onClick={() => openCase({ caseId: citation.caseId, libraryId: citation.libraryId, revision: citation.revision?.toString() })}>[{i + 1}] {citation.title}</button>)}
            {destination && !history.isError && <ResearchAction item={item} onHandoff={setHandoff} />}
          </article>)}
        </InspirationThread>
        {questionId && <div role="status" className="mb-3 rounded-xl bg-muted px-3 py-2 text-xs leading-5">
          {sending ? "正在提交，你可以先写下一条。" : lookup.isFetching || lookup.isPending
            ? "正在核对刚才的提问，刷新后也能继续查找。"
            : <>
              <p>{lookup.error instanceof ApiFetchError && [401,403,409].includes(lookup.error.status)
                ? "当前账号无法核对这次提问，请检查登录账号。"
                : "暂时没查到这条提问。可以再查一次，不会重复发送。"}</p>
              <button type="button" className="min-h-8 text-accent-deep underline" onClick={() => void lookup.refetch({cancelRefetch:false})}>查找刚才的提问</button>
            </>}
        </div>}
        {!!selectedImages.length && <div className="mb-3 rounded-lg bg-accent-soft p-3 text-xs">
          <p>本次会发送以下图片供分析，最多 2 张。</p>
          {selectedImages.map(image => <div key={`${image.libraryId}:${image.caseId}:${image.imageId}`} className="mt-2 flex items-center justify-between gap-2">
            <span className="line-clamp-2 break-all">{image.title} · {image.imageId}</span>
            <button aria-label={`取消选择 ${image.imageId}`} className="shrink-0 text-accent-deep" onClick={() => setSelectedImages(previous => previous.filter(entry => entry !== image))}>移除</button>
          </div>)}
        </div>}
        <form className="rounded-xl border border-border bg-background p-2 focus-within:border-primary focus-within:shadow-focus" onSubmit={e => { e.preventDefault(); void ask(); }}>
          <textarea ref={prompt} aria-label="向灵感助手提问" className="block w-full resize-none bg-transparent p-2 text-sm leading-6 outline-none"
            rows={3} maxLength={3000} value={question} onChange={e => setQuestion(e.target.value)} placeholder="想从案例里了解什么？" />
          <div className="flex items-center justify-between gap-2">
            <span className="ml-2 text-xs tabular-nums text-muted-foreground">{question.length} / 3000</span>
            <Button type="submit" className="rounded-full px-3" disabled={!canEdit || busy || historyUnconfirmed || quotaExhausted || !question.trim() || !list.data.activeRelease}>
              {sending ? "提交中…" : questionId ? "待核对" : busy ? "处理中…" : "发送"}<ArrowUp className="size-4" aria-hidden />
            </Button>
          </div>
        </form>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">{!canEdit ? "本账号只能阅读，无法提问。" : !list.data.activeRelease ? "案例发布后即可向灵感助手提问。" : "只发送提问所需的资料和选中的图片。"}</p>
        {chatLibraryId && list.data.sourceLibrary?.id && chatLibraryId !== list.data.sourceLibrary.id && <p className="mt-2 text-xs leading-5 text-muted-foreground">此对话保留原灵感库引用。要讨论新案例，请开启新对话。</p>}
        {message && <p role="alert" className="mt-3 text-sm text-destructive">{message}</p>}
      </section>}
    </div>}

    {showSuggestions && <section aria-label="设计问题示例" className="mx-auto mt-8 max-w-6xl sm:mt-12">
      <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">从设计问题开始</h2>
      <p className="mb-5 mt-1.5 text-sm leading-6 text-muted-foreground">选择一个起点，改成你的问题，再带到项目里和 Sol 讨论。</p>
      <DesignQuestions expanded choose={question => setHandoff({ question })} />
    </section>}

    {enabled && <dialog ref={dialogRef} aria-label="案例详情" onCancel={closeCase}
      className="m-auto max-h-[93dvh] w-[min(76rem,calc(100vw-1.25rem))] overflow-y-auto overscroll-contain rounded-2xl bg-card p-0 text-foreground shadow-lg backdrop:bg-foreground/40 backdrop:backdrop-blur-sm">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-card px-4 py-2 md:px-6">
        <span className="text-sm font-medium text-muted-foreground">案例详情</span>
        <div className="flex items-center gap-2">
          {destination && detail.isSuccess && imageIndex >= 0 && detail.data.analysisAllowed && <Button type="button" size="sm" className="rounded-full" onClick={() => {
            const entry = boardItem(detail.data, detail.data.images[imageIndex]?.imageId);
            setHandoff({ question: "这件作品用了什么设计手法？如何在我的项目中运用，同时保留自己的风格？", item: detail.data,
              references: entry ? [entry] : undefined });
          }}><Sparkles className="size-3.5" aria-hidden />带到 Sol</Button>}
          <Button autoFocus aria-label="关闭详情" type="button" variant="ghost" size="icon" onClick={closeCase}><X className="size-5" aria-hidden /></Button>
        </div>
      </div>
      {detail.isPending && <p role="status" className="p-8">正在读取案例…</p>}
      {detail.isError && <p role="alert" className="p-8">{errorText(detail.error)}</p>}
      {detail.isSuccess && imageIndex < 0 && <p role="alert" className="p-8">引用的图片不可用，请关闭后重新选择。</p>}
      {detail.isSuccess && selected && imageIndex >= 0 && <CaseDetail key={`${detail.data.libraryId}:${detail.data.caseId}:${detail.data.revision}`} base={base}
        current={imageIndex} setCurrent={index => openCase({...selected, imageId: detail.data.images[index]?.imageId})}
        wsId={wsId} userId={userId} workspaceName={workspaceName} canEdit={canEdit} item={detail.data}
        onAdd={userId && detail.data.libraryId && detail.data.analysisAllowed ? imageId => addToBoard(detail.data, imageId) : undefined}
        onSaved={() => void bookmarks.refetch()} selectedImages={selectedImages} onImages={setSelectedImages} />}
    </dialog>}

    {handoff && destination && (!handoff.item || detail.isSuccess && handoff.item === detail.data && selected)
      && (!handoff.research || history.isSuccess && history.data.items.some(item => item.id === handoff.research?.id && item.outcome === "answered"))
      && <SolDraftDialog destination={destination} draft={handoff} onDismiss={() => setHandoff(null)} />}
  </div>;
}

function ResearchAction({item, onHandoff}: {item: InspirationChatState; onHandoff: (draft: HandoffDraft) => void}) {
  const draft = researchDraft(item);
  if (!draft && item.outcome === "answered" && item.citations.length > 4) {
    return <p className="text-xs leading-5 text-muted-foreground">项目一次最多带入 4 条引用。可以追问其中几个案例，或挑选参考加入灵感板。</p>;
  }
  return draft && <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => onHandoff(draft)}>
    <ArrowRight className="size-3.5" aria-hidden />把研究摘要带到项目
  </Button>;
}

function CatalogSelect({ label, all, options, value, onChange }: {
  label: string; all: string; options: {id: string; text: string; count: number}[]; value: string; onChange: (value: string) => void;
}) {
  return <label className="relative flex min-w-0 items-center">
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}
      className={`h-10 w-full min-w-0 appearance-none truncate rounded-full border pl-4 pr-8 text-sm outline-none transition-colors hover:border-primary focus:ring-2 focus:ring-ring sm:min-w-[7.25rem] ${value ? "border-primary/40 bg-accent-soft text-accent-deep" : "border-border bg-card"}`}>
      <option value="">{all}</option>
      {value && !options.some(o => o.id === value) && <option value={value}>当前条件待核对</option>}
      {options.map(({id, text, count}) => <option key={id} value={id}>{text} · {count}</option>)}
    </select>
    <ChevronDown aria-hidden className="pointer-events-none absolute right-3 size-3.5 text-muted-foreground" />
  </label>;
}
