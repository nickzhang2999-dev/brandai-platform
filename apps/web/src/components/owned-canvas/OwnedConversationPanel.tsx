"use client";

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { GenerationAspectRatioKey, StudioConversationInput, StudioConversationMessage, type StudioConversationDraftInput, type StudioConversationReference, type StudioConversationMessage as Message } from "@brandai/contracts";
import type { z } from "zod";
import { NovartApiError } from "../../lib/novart-api-client";
import { createOwnedConversationApi } from "./owned-conversation-api";
import { chooseOwnedConversationTarget, mergeOwnedConversationReferences, ownedConversationDraftEqual, ownedConversationSizePreview, requireOwnedConversationTargetEditable } from "./owned-conversation-references";
import { ownedConversationActive as active, ownedConversationDeadline as deadline, ownedConversationGeneration } from "./owned-conversation-state";
import { ownedConversationChoices, ownedConversationDecisionInput, ownedConversationAcknowledges, ownedOriginalCreation } from "./owned-conversation-decisions";
import { BrandRuleStatus } from "./BrandRuleStatus";
import type { ReworkAction } from "./OwnedEditReview";
import { OwnedGenerationCard } from "./OwnedGenerationCard";
import type { createOwnedEditorApi, DecompositionTask, GenerationTask, PersistentImage } from "./owned-editor-api";

import { SolComposer, type SolDesk } from "./SolDesk";
import { imageEditDraft } from "./sol-image-handoff";
import { SolMark } from "./SolPersonalization";

type Draft = Omit<StudioConversationDraftInput, "revision">;
type Input = z.infer<typeof StudioConversationInput>;
export class UnsentHomeDraftConflict extends Error {
  override name = "UnsentHomeDraftConflict";
}
export type OwnedConversationHandle = { ready(): boolean; flush(): Promise<void>; confirmed(): boolean; chooseCanvasTarget(reference: StudioConversationReference | null, implicit?: boolean): void; addReferences(refs: StudioConversationReference[], quickEditTargetId?: string): void; configureReferences(refs: StudioConversationReference[], managedHashes: string[], targetId?: string): void; restoreText(text: string): void; stageWritingPrompt(text: string): void;
  stageImageEdit(reference: StudioConversationReference, text: string): void;
  sizeSelection(): Draft["sizeSelection"]; quickEdit(ref: StudioConversationReference, text: string): Promise<void>; startHome(text: string, mutationId: string, refs: StudioConversationReference[]): Promise<void> };
type Props = { imageNotice?: string | null; desk?: SolDesk; start?: ReactNode; workspaceId: string; projectId: string; userId: string; readOnly: boolean;
  onHistoryReady?(hasConversation: boolean): void;
  resultReference?(task: GenerationTask, image: PersistentImage): StudioConversationReference;
  api: ReturnType<typeof createOwnedEditorApi> | null;
  prepare(target?: StudioConversationReference): Promise<{ documentRevision: number; workflowRevision: number; outputFrameId?: string }>;
  projectContext?: { enabled: boolean; available: boolean; blocked: boolean; onChange(value: boolean): void; onOpen(): void; prepare(): Promise<number | undefined> };
  selectedReferenceIds?(references: StudioConversationReference[]): string[];
  onRework?: ReworkAction;
  isImagePlaced?(image: PersistentImage): boolean; onNotice(message: string): void; onGeneration(task: GenerationTask): void; onInsert(image: PersistentImage, sourceShapeId?: string): Promise<void>;
  onInsertLayers(task: DecompositionTask, source: PersistentImage): Promise<void>; onAddReference?(): void; onAdvancedSettings?(): void; outputFrameId?: string; activity?: ReactNode };
const button = "rounded-full border border-border px-3 py-2 text-xs disabled:opacity-40";
// Compact controls share the available composer width and may wrap on narrow panes.
const compact = "rounded-full border border-border bg-card px-2 py-1.5 text-[11px] leading-none shrink-0 disabled:opacity-40";
const empty = (): Draft => ({ text: "", references: [], quickEditTargetId: null, sizeSelection: { ratioKey: "1:1", resolutionTier: "1K" } });
const draftValue = (value: StudioConversationDraftInput): Draft => ({ text: value.text, references: value.references, quickEditTargetId: value.quickEditTargetId, sizeSelection: value.sizeSelection, ...(value.psdLayerMode ? { psdLayerMode: value.psdLayerMode, ...(value.psdLayerCount ? { psdLayerCount: value.psdLayerCount } : {}) } : {}) });
const same = ownedConversationDraftEqual;
const explain = (error: unknown) => error instanceof Error ? error.message : "对话暂未确认，原需求仍保留。";

/** A persistent conversation UI, separate from the technical workflow controls.
 * Local storage is only an unacknowledged mutation journal; server state is authoritative. */
export const OwnedConversationPanel = forwardRef<OwnedConversationHandle, Props>(function OwnedConversationPanel(props, ref) {
  const [composerCollapsed, setComposerCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [directSource, setDirectSource] = useState<string | null>(null);
  const [pollFailures, setPollFailures] = useState(0);
  const settingsPanelId = useId();
  const [writingPrompt, setWritingPrompt] = useState<string | null>(null);
  const [writingHandoffError, setWritingHandoffError] = useState("");
  const appendWritingButton = useRef<HTMLButtonElement>(null);
  const latest = useRef(props); latest.current = props;
  const [draft, setDraft] = useState<Draft>(empty), draftRef = useRef(draft), confirmedDraft = useRef<Draft | null>(null), revision = useRef(0);
  const [messages, setMessages] = useState<Message[]>([]), messagesRef = useRef<Message[]>([]), [nextCursor, setNextCursor] = useState<string | null>(null);
  const [ready, setReady] = useState(false), readyRef = useRef(false), [error, setError] = useState(""), [saving, setSaving] = useState(false), [sending, setSending] = useState(false);
  const [unknown, setUnknown] = useState(false), [paused, setPaused] = useState(false), mounted = useRef(false), composing = useRef(false), input = useRef<HTMLTextAreaElement>(null);
  const api = useRef<ReturnType<typeof createOwnedConversationApi> | null>(null), saveBusy = useRef(false), sendBusy = useRef(false), pollBusy = useRef(false);
  const pending = useRef<Input | null>(null), saveSnapshot = useRef<StudioConversationDraftInput | null>(null), timer = useRef<ReturnType<typeof setTimeout> | null>(null), history = useRef<HTMLDivElement>(null), follow = useRef(true);
  const journalKey = `deepflare:conversation-pending:${JSON.stringify([props.userId, props.workspaceId, props.projectId])}`;
  const keyRef = useRef(journalKey); keyRef.current = journalKey;
  const requestOrder = useRef(0), acceptedOrder = useRef(new Map<string, number>()), cursorOrder = useRef(0);
  const ownedTargetId = useRef<string | null>(null);
  const updateDraft = useCallback((value: Draft) => { draftRef.current = value; setDraft(value); }, []);
  const edit = (value: Partial<Draft>) => updateDraft({ ...draftRef.current, ...value });
  const chooseCanvasTarget = useCallback((reference: StudioConversationReference | null, implicit = false) => {
    if (implicit && (composing.current || draftRef.current.text.trim())) return;
    requireOwnedConversationTargetEditable({ ready: readyRef.current, readOnly: latest.current.readOnly, submitting: sendBusy.current, uncertain: !!pending.current || unknown });
    const next = chooseOwnedConversationTarget(draftRef.current, reference, ownedTargetId.current);
    ownedTargetId.current = next.ownedTargetId;
    const value = { ...draftRef.current, references: next.references, quickEditTargetId: next.quickEditTargetId };
    if (!same(value, draftRef.current)) updateDraft(value);
  }, [unknown, updateDraft]);
  const accept = useCallback((message: Message, order = ++requestOrder.current) => {
    if (message.projectId !== latest.current.projectId) throw new Error("对话结果不属于当前项目。");
    // A poll/list started before a newer read or explicit retry cannot undo it.
    // Do not freeze READY forever: a later authoritative read can revoke assets.
    if (order < (acceptedOrder.current.get(message.messageId) ?? 0)) return;
    acceptedOrder.current.set(message.messageId, order);
    const current = [...messagesRef.current.filter(value => value.messageId !== message.messageId), message].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-200);
    if (!messagesRef.current.length) latest.current.onHistoryReady?.(true);
    messagesRef.current = current; setMessages(current);
    if (message.generation) latest.current.onGeneration(message.generation);
  }, []);
  const acceptGeneration = useCallback((messageId: string, generation: GenerationTask) => {
    const current = messagesRef.current.find(message => message.messageId === messageId);
    if (!current) return;
    const updated = ownedConversationGeneration(current, generation);
    if (updated !== current) accept(updated);
  }, [accept]);
  const read = useCallback(async () => {
    const context = api.current; if (!context || pollBusy.current) return;
    pollBusy.current = true; const order = ++requestOrder.current;
    try {
      const page = await context.list(); if (!mounted.current || api.current !== context) return;
      for (const message of page.messages) accept(message, order);
      if (!readyRef.current) {
        revision.current = page.draft?.revision ?? 0;
        const restored = page.draft ? draftValue(page.draft) : empty();
        confirmedDraft.current = restored; updateDraft(restored); readyRef.current = true; setReady(true);
        if (!page.messages.length) latest.current.onHistoryReady?.(!!pending.current);
      }
      if (pending.current && (latest.current.desk || pending.current.homeStart || pending.current.decision?.kind === "direct") && !sendBusy.current) {
        const operation = pending.current;
        const found = page.messages.find(message => message.mutationId === operation.mutationId ||
          operation.decision?.kind === "direct" && ownedConversationAcknowledges(operation, message));
        if (found && ownedConversationAcknowledges(operation, found)) {
          localStorage.removeItem(keyRef.current); pending.current = null; setUnknown(false);
          if (!operation.decision && draftRef.current.text.trim() === operation.text.trim()
            && same(draftRef.current.references,operation.references) && draftRef.current.quickEditTargetId===operation.quickEditTargetId) updateDraft({ ...draftRef.current, text: "" });
        } else if (!found && operation.homeStart) {
          const result = await context.homeReceipt(operation.mutationId);
          if (!mounted.current || api.current !== context || pending.current !== operation || sendBusy.current) return;
          if (result.status !== "RELEASED") throw new Error(result.status === "NOT_ACCEPTED"
            ? "还没收到这次创作，请回首页继续创作或编辑需求。" : "原任务仍需核对，已保留需求和引用。");
          // Only the original closed request can leave this project's journal.
          const current = localStorage.getItem(keyRef.current);
          if (current && StudioConversationInput.parse(JSON.parse(current)).mutationId !== operation.mutationId)
            throw new Error("另一页面有新的提交，请刷新项目后核对。");
          localStorage.removeItem(keyRef.current); pending.current = null; setUnknown(false);
        } else if (readyRef.current) throw new Error("还没有对应的回执，保留原编号，稍后再查询。");
      }
      if (order >= cursorOrder.current) { cursorOrder.current = order; setNextCursor(page.nextCursor); setPollFailures(0); }
      setError("");
    } catch (failure) { if (mounted.current && api.current === context) setError(explain(failure)); }
    finally { if (api.current === context) pollBusy.current = false; }
  }, [accept, updateDraft]);
  const flush = useCallback(async (keepalive = false) => {
    if (timer.current) clearTimeout(timer.current);
    const context = api.current;
    if (!readyRef.current || !context) throw new Error("对话草稿还未恢复，请重新读取后再离开。");
    if (composing.current) throw new Error("请先完成当前中文输入，再保存对话。");
    if (same(draftRef.current, confirmedDraft.current!)) return;
    if (latest.current.readOnly) throw new Error("项目当前只读，对话草稿尚未保存。");
    if (saveBusy.current) throw new Error("对话正在保存，请稍后再确认。");
    saveBusy.current = true; setSaving(true);
    const operation = saveSnapshot.current ?? { ...structuredClone(draftRef.current), revision: revision.current }; saveSnapshot.current = operation;
    try {
      let receipt;
      try { receipt = await context.saveDraft(operation, keepalive); }
      catch (failure) {
        if (!(failure instanceof NovartApiError) || !failure.uncertain && failure.status !== 409) throw failure;
        const state = await context.list();
        if (!state.draft || state.draft.revision !== operation.revision + 1 || !same(draftValue(state.draft), draftValue(operation))) throw new Error("另一份对话草稿已更新，当前输入仍保留；请先核对服务器状态。");
        receipt = state.draft;
      }
      if (!mounted.current || api.current !== context) return;
      revision.current = receipt.revision; confirmedDraft.current = draftValue(receipt); saveSnapshot.current = null; setError("");
      // A recovered write can describe an older snapshot. Do not approve leave
      // or send until the CURRENT composer has also received a checked receipt.
      for (let attempt = 0; !same(draftRef.current, confirmedDraft.current) && attempt < 3; attempt++) {
        const newer = { ...structuredClone(draftRef.current), revision: revision.current }; saveSnapshot.current = newer;
        const saved = await context.saveDraft(newer, keepalive);
        if (!mounted.current || api.current !== context) return;
        revision.current = saved.revision; confirmedDraft.current = draftValue(saved); saveSnapshot.current = null;
      }
      if (!same(draftRef.current, confirmedDraft.current)) throw new Error("对话仍有新的输入，请停下输入后再确认保存。");
    } catch (failure) { if (mounted.current && api.current === context) setError(explain(failure)); throw failure; }
    finally { if (api.current === context) { saveBusy.current = false; setSaving(false); } }
  }, []);
  const sendEpoch = useRef(0);
  useLayoutEffect(() => {
    sendEpoch.current++;
    setDirectSource(null);
  }, [props.desk?.active, props.desk?.reset, props.readOnly, props.projectContext?.enabled, props.projectId, props.workspaceId, props.userId]);
  const send = useCallback(async (home?: { mutationId: string }, decision?: { messageId: string; optionId: string; kind: NonNullable<Input["decision"]>["kind"] }) => {
    const context = api.current;
    if (!context || !readyRef.current || latest.current.readOnly || composing.current || sendBusy.current) return;
    if (latest.current.imageNotice) {
      latest.current.onNotice(latest.current.imageNotice + "需求仍可编辑，服务开通后请刷新页面。");
      return;
    }
    // Home and quick-edit can start outside the visible composer.
    const epoch = !home && latest.current.desk?.active ? sendEpoch.current : undefined;
    sendBusy.current = true; setSending(true);
    try {
      if (pending.current && (decision || pending.current.decision?.kind === "direct")) throw new Error("请先检查上次提交，再选择这条需求的处理方式。");
      let operation = pending.current;
      if (!operation) {
        await flush();
        if (!mounted.current || api.current !== context) return;
        const target = decision ? undefined : draftRef.current.references.find(r => r.referenceId === draftRef.current.quickEditTargetId);
        const prepared = await latest.current.prepare(target);
        if (!mounted.current || api.current !== context) return;
        const projectContextRevision = !decision && latest.current.projectContext?.enabled ? await latest.current.projectContext.prepare() : undefined;
        if (!mounted.current || api.current !== context || latest.current.readOnly) return;
        if (epoch !== undefined && epoch !== sendEpoch.current) {
          // This is a local cancellation, not a failed draft save. Keep autosave available.
          latest.current.onNotice("工作方式或项目资料已切换，本次未发送。请核对后再提交。");
          return;
        }
        const source = decision ? messagesRef.current.find(message => message.messageId === decision.messageId) : undefined;
        if (decision && !source) throw new Error("原任务暂不可用，请读取最新对话。");
        const references = source?.originalInput?.references ?? draftRef.current.references;
        const activeTarget = references.find(r => r.referenceId === draftRef.current.quickEditTargetId);
        if (!decision && !same(target ?? null, activeTarget ?? null)) throw new Error("修改对象已变化，请核对底图后重新发送。");
        const selectedReferenceIds = latest.current.selectedReferenceIds?.(references) ?? [];
        operation = decision && source
          ? ownedConversationDecisionInput(source, decision.optionId, decision.kind, prepared, crypto.randomUUID(), selectedReferenceIds)
          : StudioConversationInput.parse({ ...structuredClone(draftRef.current), ...prepared, selectedReferenceIds, ...(projectContextRevision === undefined ? {} : { projectContextRevision }), mutationId: home?.mutationId ?? crypto.randomUUID(), ...(home ? { homeStart: true } : {}) });
        // Persist before sending. A storage error must not lead to an untracked paid request.
        localStorage.setItem(keyRef.current, JSON.stringify(operation)); pending.current = operation; setUnknown(true);
      }
      const order = ++requestOrder.current;
      const message = StudioConversationMessage.parse(await context.send(operation));
      if (!mounted.current || api.current !== context) return;
      if (!ownedConversationAcknowledges(operation, message)) throw new Error("对话提交结果与原请求不一致，原请求仍保留。");
      accept(message, order); localStorage.removeItem(keyRef.current); pending.current = null; setUnknown(false); setPaused(false); setError("");
      if (!operation.decision) updateDraft({ ...draftRef.current, text: "" });
      return message;
    } catch (failure) {
      if (mounted.current && api.current === context) {
        if (failure instanceof NovartApiError && !failure.uncertain && failure.status !== null && failure.status >= 400 && failure.status < 500) {
          localStorage.removeItem(keyRef.current); pending.current = null; setUnknown(false);
        }
        setError(explain(failure));
      }
      throw failure;
    }
    finally { if (api.current === context) { sendBusy.current = false; setSending(false); } }
  }, [accept, flush, updateDraft]);
  useImperativeHandle(ref, () => ({ ready: () => readyRef.current, flush, confirmed: () => readyRef.current && !composing.current && !saveBusy.current && !saveSnapshot.current && same(draftRef.current, confirmedDraft.current!), chooseCanvasTarget,
    async startHome(text, mutationId, refs) {
      if (!readyRef.current || latest.current.readOnly || sendBusy.current || composing.current) throw new Error("请先完成当前输入，等待对话恢复后继续创作。");
      const accepted = messagesRef.current.find(message => message.mutationId === mutationId);
      if (accepted) {
        if (accepted.text !== text.trim() || !same(accepted.references, refs)) throw new Error("首页恢复内容与原提交不一致，请核对原任务。");
        if (pending.current?.mutationId === mutationId) { localStorage.removeItem(keyRef.current); pending.current = null; setUnknown(false); setError(""); }
        if (draftRef.current.text.trim() === text.trim()) updateDraft({ ...draftRef.current, text: "" });
        return;
      }
      if (pending.current && pending.current.mutationId !== mutationId) throw new Error("请先确认上一份对话提交。");
      if (!pending.current) {
        const current = draftRef.current;
        // homeBriefDraft trims only the initial, reference-free brief. Never
        // apply that exception to an edited draft or an unconfirmed request.
        const restored = !unknown && !messagesRef.current.length && same(current, confirmedDraft.current);
        const initialBrief = restored && revision.current === 0 && same(current, { ...empty(), text: text.trim() });
        const homeDraft = { ...empty(), text, references: refs };
        if (!initialBrief && !same(current, empty()) && !same(current, homeDraft)) {
          const reason = "对话里已有另一份未发送需求，请先保留或清空，再继续首页创作。";
          // Only this pre-send guard can certify that the editor sent nothing.
          if (restored && !saveBusy.current && !saveSnapshot.current && !refs.length && same(current, { ...empty(), text: current.text })
            && current.text.trim() && current.text.trim() !== text.trim() && !localStorage.getItem(keyRef.current)) {
            throw new UnsentHomeDraftConflict(reason);
          }
          throw new Error(reason);
        }
        ownedTargetId.current = null;
        updateDraft(homeDraft);
      }
      const acceptedMessage = await send({ mutationId });
      if (!acceptedMessage || acceptedMessage.mutationId !== mutationId) throw new Error("首次创作还没确认提交结果，原需求仍保留。");
    },
    sizeSelection: () => structuredClone(draftRef.current.sizeSelection),
    stageImageEdit(reference, text) {
      requireOwnedConversationTargetEditable({ ready: readyRef.current, readOnly: latest.current.readOnly,
        submitting: sendBusy.current, uncertain: !!pending.current || unknown });
      if (writingPrompt !== null || composing.current || saveBusy.current || saveSnapshot.current)
        throw new Error("请先确认对话改图里的输入并等待草稿保存，原要求仍在画布设计里。");
      const next = imageEditDraft(draftRef.current, reference, text, ownedTargetId.current);
      ownedTargetId.current = next.ownedTargetId;
      updateDraft(next.draft);
      setComposerCollapsed(false);
    },
    stageWritingPrompt(text) {
      if (!readyRef.current || latest.current.readOnly || sendBusy.current || pending.current || composing.current || unknown) throw new Error("请先完成当前输入，并确认对话已恢复和上一份提交。");
      if (!text.trim()) throw new Error("没有可交接的文字。");
      if (text.length > 4000) throw new Error("生图需求最多 4000 字，请先精简这份文字；原稿不会被截断。");
      if (writingPrompt !== null) throw new Error("还有一份待确认的交接，请先追加或取消，再交接下一份。");
      setComposerCollapsed(false); setWritingHandoffError("");
      if (draftRef.current.text.trim()) { setWritingPrompt(text); requestAnimationFrame(() => appendWritingButton.current?.focus()); }
      else { updateDraft({ ...draftRef.current, text }); requestAnimationFrame(() => input.current?.focus()); }
    },
    restoreText(text) {
      if (!readyRef.current || latest.current.readOnly || sendBusy.current || pending.current || draftRef.current.text.trim()) throw new Error("请先确认或清空当前输入，原需求仍保留。");
      if (text.length > 4000) throw new Error("旧需求超过 4000 字，请先复制并精简后使用，不会截断原文。");
      setComposerCollapsed(false); updateDraft({ ...draftRef.current, text }); requestAnimationFrame(() => input.current?.focus());
    },
    configureReferences(refs, managedHashes, targetId) {
      if (!readyRef.current || latest.current.readOnly || sendBusy.current || pending.current) throw new Error("请先确认对话已恢复和上一份提交。");
      requireOwnedConversationTargetEditable({ ready: readyRef.current, readOnly: latest.current.readOnly, submitting: sendBusy.current, uncertain: !!pending.current || unknown });
      const merged = mergeOwnedConversationReferences(draftRef.current.references.filter(value => !managedHashes.includes(value.assetSha256)), refs);
      if (targetId && !merged.some(value => value.referenceId === targetId && value.shapeId)) throw new Error("修改目标尚未确认加入对话。");
      ownedTargetId.current = null;
      updateDraft({ ...draftRef.current, references: merged, quickEditTargetId: targetId ?? (merged.some(value => value.referenceId === draftRef.current.quickEditTargetId) ? draftRef.current.quickEditTargetId : null) });
    },
    addReferences(refs, quickEditTargetId) { if (!readyRef.current || latest.current.readOnly || sendBusy.current || pending.current) throw new Error("对话还没准备好，请稍候，或先检查上次提交。");
      requireOwnedConversationTargetEditable({ ready: readyRef.current, readOnly: latest.current.readOnly, submitting: sendBusy.current, uncertain: !!pending.current || unknown });
      const target = quickEditTargetId ? refs.find(value => value.referenceId === quickEditTargetId) : undefined;
      if (quickEditTargetId && !target) throw new Error("快捷编辑目标不在当前引用中。");
      if (target) {
        const next = chooseOwnedConversationTarget(draftRef.current, target, ownedTargetId.current);
        const merged = mergeOwnedConversationReferences(next.references, refs.filter(value => value.assetId !== target.assetId));
        ownedTargetId.current = next.ownedTargetId; updateDraft({ ...draftRef.current, references: merged, quickEditTargetId: next.quickEditTargetId });
      } else {
        const merged = mergeOwnedConversationReferences(draftRef.current.references, refs);
        if (refs.some(value => value.referenceId === ownedTargetId.current || value.assetId === draftRef.current.references.find(current => current.referenceId === ownedTargetId.current)?.assetId)) ownedTargetId.current = null;
        updateDraft({ ...draftRef.current, references: merged });
      }
      requestAnimationFrame(() => input.current?.focus()); },
    async quickEdit(reference, text) { if (!readyRef.current || pending.current || sendBusy.current || latest.current.readOnly) throw new Error("请先确认对话已恢复和上一份请求。");
      chooseCanvasTarget(reference); updateDraft({ ...draftRef.current, text }); await send(); },
  }), [flush, updateDraft, send, chooseCanvasTarget, unknown, writingPrompt]);
  useEffect(() => {
    mounted.current = true; const controller = new AbortController(); const context = createOwnedConversationApi(props.workspaceId, props.projectId, props.userId, controller.signal); api.current = context;
    readyRef.current = false; setReady(false); confirmedDraft.current = null; revision.current = 0; pending.current = null; ownedTargetId.current = null; saveSnapshot.current = null; messagesRef.current = []; setMessages([]); setUnknown(false); setError("");
    setWritingPrompt(null); setWritingHandoffError(""); setComposerCollapsed(false); updateDraft(empty()); setNextCursor(null); acceptedOrder.current.clear(); requestOrder.current = 0; cursorOrder.current = 0;
    saveBusy.current = false; sendBusy.current = false; pollBusy.current = false; composing.current = false; setSaving(false); setSending(false); setPaused(false); setPollFailures(0);
    try { const stored = localStorage.getItem(journalKey); if (stored) { pending.current = StudioConversationInput.parse(JSON.parse(stored)); setUnknown(true); } }
    catch { setError("上一份请求记录暂不可读，请先查看服务器任务；不会自动再次发送。"); setUnknown(true); }
    void read();
    return () => { mounted.current = false; controller.abort(); if (timer.current) clearTimeout(timer.current); api.current = null; };
  }, [props.workspaceId, props.projectId, props.userId, journalKey, read, updateDraft]);
  useEffect(() => { if (!ready || props.readOnly || error || composing.current || same(draft, confirmedDraft.current!)) return; if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => { void flush().catch(() => undefined); }, 700); return () => { if (timer.current) clearTimeout(timer.current); }; }, [draft, ready, props.readOnly, error, flush, saving]);
  useEffect(() => { const refresh = () => { if (document.visibilityState !== "hidden") void read(); }; window.addEventListener("focus", refresh); document.addEventListener("visibilitychange", refresh); return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); }; }, [read]);
  useEffect(() => {
    if (!ready || !messages.some(active) || pollFailures >= 3) return;
    const pending = messages.filter(value => active(value) && Date.now() < deadline(value));
    if (!pending.length) { if (!paused) setPaused(true); return; }
    if (paused) setPaused(false);
    const delay = Math.min(3500 * (1 + pollFailures), Math.max(1, Math.min(...pending.map(deadline)) - Date.now() + 1));
    const interval = setTimeout(() => { void (async () => {
      const context = api.current; if (!context) return;
      if (messagesRef.current.some(active) && !messagesRef.current.some(value => active(value) && Date.now() < deadline(value))) { setPaused(true); return; }
      try {
        for (const message of messagesRef.current.filter(value => active(value) && Date.now() < deadline(value)).slice(-8)) {
          if (!mounted.current || api.current !== context) return;
          const order = ++requestOrder.current, receipt = await context.read(message.messageId);
          if (mounted.current && api.current === context) accept(receipt, order);
        }
        if (mounted.current && api.current === context) setPollFailures(0);
      } catch (failure) {
        // Only the read can be retried. A read hiccup must not freeze draft
        // autosave or quietly leave the panel in a permanent loading state.
        if (mounted.current && api.current === context) setPollFailures(previous =>
          failure instanceof NovartApiError && [401, 403, 404].includes(failure.status ?? 0) ? 3 : previous + 1);
      }
    })(); }, delay);
    return () => clearTimeout(interval);
  }, [messages, ready, paused, accept, pollFailures]);
  useEffect(() => { if (follow.current) history.current?.scrollTo({ top: history.current.scrollHeight, behavior: "auto" }); }, [messages, props.desk?.active]);
  useEffect(() => {
    const saveOnLeave = () => {
      // Do not race an in-flight/uncertain write, commit an IME fragment, or
      // replay a pending paid request. The normal close warning stays active.
      if (readyRef.current && !latest.current.readOnly && !composing.current && !saveBusy.current && !sendBusy.current && !pending.current) void flush(true).catch(() => undefined);
    };
    const leaving = (event: BeforeUnloadEvent) => { if (readyRef.current && !same(draftRef.current, confirmedDraft.current!) || pending.current) { event.preventDefault(); event.returnValue = ""; saveOnLeave(); } };
    const hiding = () => { if (document.visibilityState === "hidden") saveOnLeave(); };
    window.addEventListener("beforeunload", leaving); window.addEventListener("pagehide", saveOnLeave); document.addEventListener("visibilitychange", hiding);
    return () => { window.removeEventListener("beforeunload", leaving); window.removeEventListener("pagehide", saveOnLeave); document.removeEventListener("visibilitychange", hiding); };
  }, [flush]);
  const desk = props.desk;
  const locked = props.readOnly || !ready || sending || unknown;
  const sendBlocked = locked || !!props.imageNotice;
  const target = draft.references.find(value => value.referenceId === draft.quickEditTargetId);
  const referenceOnly = draft.references.filter(value => value.referenceId !== draft.quickEditTargetId);
  const sizePreview = ownedConversationSizePreview(draft, props.outputFrameId);
  function clarify(message: Message, targetId?: string) {
    if (locked || message.intent?.modelStatus === "UNKNOWN") return;
    setComposerCollapsed(false);
    if (draftRef.current.text.trim()) { props.onNotice("输入框还有未发送内容，请先保留或清空，再选择这条需求的处理方式。"); input.current?.focus(); return; }
    ownedTargetId.current = null; updateDraft({ ...draftRef.current, text: targetId ? message.text : `生成一张新图：${message.text}`, references: message.references, quickEditTargetId: targetId ?? null }); input.current?.focus();
  }
  function continueEdit(task: GenerationTask, image: PersistentImage) {
    if (composing.current || !props.resultReference) return;
    const reference = props.resultReference(task, image);
    chooseCanvasTarget(reference);
    setComposerCollapsed(false);
    requestAnimationFrame(() => input.current?.focus());
    props.onNotice("已选中" + reference.name + "，写下修改要求后再发送。");
  }
  function reedit(message: Message) {
    // Recover a draft only. Never reuse an accepted mutation or call send().
    if (props.readOnly || !readyRef.current || sendBusy.current || pending.current || composing.current) return;
    setComposerCollapsed(false);
    // Intake may fail before there is an intent or a generation. Reuse only
    // the matching receipt's editable fields, never its mutation or decision.
    const original = message.originalInput?.mutationId === message.mutationId
      && same(message.originalInput.references, message.references) ? message.originalInput : undefined;
    const targetId = message.intent && message.intent.modelStatus !== "UNKNOWN" ? (message.intent.action === "modify" ? message.intent.targetReferenceId : null)
      : original?.quickEditTargetId;
    const target = message.references.find(value => value.shapeId && value.referenceId === targetId);
    const current = draftRef.current;
    if (current.text.trim() || current.references.length && !same(current.references, message.references)
      || current.quickEditTargetId && current.quickEditTargetId !== target?.referenceId) {
      props.onNotice("输入框中还有未发送的需求或不同引用，请先保留或清空，再重新编辑这条需求。");
      input.current?.focus(); return;
    }
    const psd = message.generation ?? original;
    ownedTargetId.current = null;
    updateDraft({ text: message.text, references: message.references, quickEditTargetId: target?.referenceId ?? null,
      sizeSelection: message.intent?.sizeSelection ?? original?.sizeSelection ?? current.sizeSelection,
      ...(psd?.psdLayerMode ? { psdLayerMode: psd.psdLayerMode,
        ...(psd.psdLayerMode === "MANUAL" && psd.psdLayerCount ? { psdLayerCount: psd.psdLayerCount } : {}) } : {}) });
    props.onNotice(message.intent?.modelStatus === "UNKNOWN"
      ? "原要求已放回输入框。重新发送会启动新任务，请先核对内容和图片。"
      : "需求已放回输入框，请确认图片和内容后点击发送。"); input.current?.focus();
  }
  function recoveryActions(message: Message) {
    if (message.status !== "CLARIFICATION" || message.intent?.modelStatus !== "UNKNOWN" || message.generation) return null;
    if (messages.some(child => child.originalInput?.decision?.sourceMessageId === message.messageId))
      return <p className="text-xs text-muted-foreground">已按原文另建任务，请查看下方进度。</p>;
    const direct = ownedOriginalCreation(message);
    if (direct && directSource === message.messageId) {
      return <div className="space-y-2 rounded-xl bg-accent-soft p-3 text-xs leading-5" role="group" aria-label="确认另建生图任务">
        <p>按上方原文另建任务，跳过需求识别，生成 {direct.requestedSize?.width} × {direct.requestedSize?.height} 新图。
          {message.originalInput?.projectContextRevision !== undefined && "将沿用原项目资料。"}
          {message.originalInput?.psdLayerMode ? "将使用生图和 PSD 分层额度。" : "将使用生图额度。"}
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={sendBlocked} onClick={() => {
            setDirectSource(null);
            void send(undefined, { messageId: message.messageId, kind: "direct", optionId: "original-text" }).catch(() => undefined);
          }}>确认生成新图</button>
          <button type="button" className={button} onClick={() => setDirectSource(null)}>取消</button>
        </div>
      </div>;
    }
    return <div className="flex flex-wrap gap-2">
      {direct && <button type="button" className={button} disabled={sendBlocked} onClick={() => setDirectSource(message.messageId)}>按原文生成新图</button>}
      <button type="button" className={button} disabled={locked} onClick={() => reedit(message)}>重新编辑</button>
    </div>;
  }
  const rules = <>
      <details className="text-[11px] text-muted-foreground" data-testid="conversation-brand-rules"><summary className="cursor-pointer">品牌规范</summary><div className="pt-1"><BrandRuleStatus workspaceId={props.workspaceId} userId={props.userId} /></div></details>
  </>;
  const handoff = <>
      {writingPrompt !== null && <section role="region" aria-label="确认写作交接" className="space-y-2 rounded-xl border border-border bg-accent-soft p-2 text-xs">
        <p>输入区已有未发送内容。可将这份文字追加到末尾，原草稿、引用、修改对象和规格都保留；仍需你点击发送。</p>
        <details><summary>查看待交接文字</summary><p className="max-h-32 overflow-y-auto whitespace-pre-wrap">{writingPrompt}</p></details>
        {writingHandoffError && <p role="alert">{writingHandoffError}</p>}
        <button ref={appendWritingButton} type="button" className={button} disabled={locked} onClick={() => {
          if (composing.current) { setWritingHandoffError("请先完成当前中文输入，再追加。"); return; }
          const text = draftRef.current.text ? `${draftRef.current.text}\n\n${writingPrompt}` : writingPrompt;
          if (text.length > 4000) { setWritingHandoffError("追加后超过 4000 字，请先精简输入区内容；两份文字都保留。"); return; }
          updateDraft({ ...draftRef.current, text }); setWritingPrompt(null); setWritingHandoffError(""); input.current?.focus();
        }}>追加到现有需求</button><button type="button" className={button} onClick={() => { setWritingPrompt(null); setWritingHandoffError(""); }}>取消交接</button>
      </section>}
  </>;
  const references = <>
        <section aria-label="本轮修改对象" data-testid="conversation-target" className={desk ? "" : "px-3 pt-2.5"}>
          {target ? <div className="flex items-center gap-2 rounded-xl bg-muted px-2 py-1.5">
            <a href={`/api/workspaces/${encodeURIComponent(props.workspaceId)}/assets/${encodeURIComponent(target.assetId)}/raw`} target="_blank" rel="noreferrer" aria-label="查看本轮底图原图">
              <img src={`/api/workspaces/${encodeURIComponent(props.workspaceId)}/assets/${encodeURIComponent(target.assetId)}/raw`} alt="本轮底图" className="h-9 w-10 shrink-0 rounded object-contain" />
            </a>
            <span className="min-w-0 flex-1"><strong className="block truncate text-xs"><span>本轮底图 · </span><span>{target.name}</span></strong><span className="block text-xs text-muted-foreground">{target.width} × {target.height} · 图像指纹 {target.assetSha256.slice(0, 8)}</span></span>
            <button type="button" className="shrink-0 rounded-full px-1 text-muted-foreground disabled:opacity-40" aria-label="取消修改对象" disabled={locked} onClick={() => { try { chooseCanvasTarget(null); } catch (failure) { setError(explain(failure)); } }}>×</button>
          </div> : desk ? null : <p className="text-[11px] leading-5 text-muted-foreground">选中画布图片，或直接描述</p>}
        </section>
        {!!referenceOnly.length && <section aria-label="仅参考图片" className="px-3 pt-2"><div className="flex gap-1.5 overflow-x-auto pb-0.5">{referenceOnly.map(value => <div key={value.referenceId} className="relative w-16 shrink-0 rounded-lg border border-border p-1">
          <img src={`/api/workspaces/${encodeURIComponent(props.workspaceId)}/assets/${encodeURIComponent(value.assetId)}/raw`} alt="" className="h-9 w-full rounded object-contain" loading="lazy" />
          <button type="button" aria-label={`移除参考 ${value.name}`} className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-[11px] leading-none text-muted-foreground disabled:opacity-40" disabled={locked} onClick={() => edit({ references: draft.references.filter(ref => ref.referenceId !== value.referenceId) })}>×</button>
          <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{value.name}</span>
          {value.shapeId && <button type="button" className="block truncate text-[10px] text-primary disabled:opacity-40" aria-label={`设为修改对象 ${value.name}`} title={value.purpose === "EXACT" ? "请先在素材用途中明确调整严格保留规则" : undefined} disabled={locked || value.purpose === "EXACT"} onClick={() => { try { chooseCanvasTarget(value); } catch (failure) { setError(explain(failure)); } }}>设为修改对象</button>}
        </div>)}</div></section>}
  </>;
  const contextFields = <>
        {props.projectContext && <div className="mx-3 mb-2 space-y-1 rounded-xl bg-muted px-2.5 py-2 text-xs" data-testid="conversation-project-context">
          <div className="flex flex-wrap items-center justify-between gap-2"><label className="flex items-center gap-2"><input type="checkbox" aria-label="沿用项目资料" checked={props.projectContext.enabled} disabled={locked || !props.projectContext.available && !props.projectContext.enabled} onChange={event => props.projectContext?.onChange(event.target.checked)} />沿用项目资料</label><button type="button" className="text-primary underline" onClick={props.projectContext.onOpen}>查看资料</button></div>
          {props.projectContext.blocked && <p className="leading-5 text-muted-foreground">资料有未保存修改，请先确认</p>}
        </div>}
  </>;
  const spec = <>
          {props.onAddReference && <button type="button" className={compact + " mr-auto"} aria-label="添加参考图片" title="从素材库添加参考图片" disabled={locked} onClick={props.onAddReference}>＋ 参考</button>}
          <label className="text-xs"><span className="sr-only">比例</span><select aria-label="对话图片比例" className={compact + " max-w-[68px]"} value={draft.sizeSelection.ratioKey} disabled={locked} onChange={event => edit({ sizeSelection: { ratioKey: event.target.value as Draft["sizeSelection"]["ratioKey"], resolutionTier: draft.sizeSelection.resolutionTier, ...(event.target.value === "custom" ? { customRatio: { width: 1, height: 1 } } : {}) } })}>{GenerationAspectRatioKey.options.map(value => <option key={value} value={value}>{value === "custom" ? "自定义" : value}</option>)}</select></label>
          <label className="text-xs"><span className="sr-only">画质</span><select aria-label="对话图片画质" className={compact + " max-w-[62px]"} value={draft.sizeSelection.resolutionTier} disabled={locked} onChange={event => edit({ sizeSelection: { ...draft.sizeSelection, resolutionTier: event.target.value as "1K" | "2K" } })}><option>1K</option><option>2K</option></select></label>
  </>;
  const advanced = <>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" aria-label="同时准备可编辑PSD" checked={!!draft.psdLayerMode} disabled={locked} onChange={event => edit({ psdLayerMode: event.target.checked ? "AUTO" : undefined, psdLayerCount: undefined })} />同时准备 PSD</label>
            {draft.psdLayerMode && <><div className="flex flex-wrap items-center gap-2"><select aria-label="PSD分层方式" className={button} disabled={locked} value={draft.psdLayerMode} onChange={event => edit({ psdLayerMode: event.target.value as "AUTO" | "MANUAL", psdLayerCount: event.target.value === "MANUAL" ? 4 : undefined })}><option value="AUTO">按内容自动分层</option><option value="MANUAL">指定层数</option></select>{draft.psdLayerMode === "MANUAL" && <input aria-label="PSD图层数量" className="w-16 rounded border border-border" type="number" min={2} max={10} value={draft.psdLayerCount} disabled={locked} onChange={event => edit({ psdLayerCount: Number(event.target.value) })} />}</div><p className="text-xs text-muted-foreground">会额外使用分层服务额度，原图先可用。</p></>}
            {props.onAdvancedSettings && <button className={button} type="button" onClick={() => { setSettingsOpen(false); props.onAdvancedSettings?.(); }}>素材用途与输出画框</button>}
  </>;
  const sizeHints = <>
      {draft.sizeSelection.ratioKey === "custom" && <div className="flex gap-2 px-1">{(["width", "height"] as const).map(axis => <input key={axis} aria-label={axis === "width" ? "自定义比例宽" : "自定义比例高"} className="w-20 rounded border border-border bg-background px-2 py-1 text-xs" type="number" min={1} max={10000} disabled={locked} value={draft.sizeSelection.customRatio?.[axis] ?? 1} onChange={event => edit({ sizeSelection: { ...draft.sizeSelection, customRatio: { width: 1, height: 1, ...draft.sizeSelection.customRatio, [axis]: Number(event.target.value) } } })} />)}</div>}
      <p className="text-[11px] leading-5 text-muted-foreground" role="status" data-testid="conversation-size-preview" data-source={sizePreview.source}>{sizePreview.text}</p>
      <details className="text-[11px] text-muted-foreground"><summary className="cursor-pointer">尺寸规则</summary><p className="mt-1 leading-5">需求里写明尺寸时以文字为准；改图未写明则保留原图像素；其余用上方下拉。发送后仍会按素材和模型能力校验。</p></details>
  </>;
  const draftStatus = <>
        <span role="status" className="min-w-0 truncate text-[11px] text-muted-foreground" data-testid="conversation-draft-status" data-saved={ready && !saving && same(draft, confirmedDraft.current!)}>{!ready ? "恢复中…" : saving || !same(draft, confirmedDraft.current!) ? "保存中…" : ""}</span>
  </>;
  return <section className={desk?"sol-channel":"flex h-full min-h-0 flex-col"} data-testid="owned-conversation" data-conversation-ready={ready}>
    {pollFailures > 0 && <p role="status" className="mx-3.5 mt-2 text-xs text-muted-foreground">{pollFailures >= 3 || paused
      ? "暂时无法读取进度，已暂停查询。请检查原任务，未重新提交。" : "暂时读不到进度，正在重新查询原任务。"}</p>}
    {(error || paused || pollFailures >= 3) && <div className="flex shrink-0 justify-end px-3.5 pt-2"><button className="rounded-full px-2 py-1 text-xs text-muted-foreground disabled:opacity-40" disabled={sending || saving} onClick={() => { setPaused(false); setPollFailures(0); void read(); }}>检查任务状态</button></div>}
    <div ref={history} className={desk?"sol-thread":"min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-3.5 pb-3 pt-4"} onScroll={event => { const node = event.currentTarget; follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80; }} aria-label="项目对话记录">
      {nextCursor && <button className={button + " w-full"} onClick={() => { const context = api.current, order = ++requestOrder.current; if (context) void context.list(nextCursor).then(page => { if (!mounted.current || api.current !== context) return; page.messages.forEach(message => accept(message, order)); if (order >= cursorOrder.current) { cursorOrder.current = order; setNextCursor(page.nextCursor); } }).catch(failure => { if (mounted.current && api.current === context) setError(explain(failure)); }); }}>读取更早对话</button>}
      {/* Empty state: one short line. The long explanation wrapped mid-phrase in a
          360px pane and pushed the composer down; the placeholder carries the rest. */}
      {!desk && !messages.length && (props.start ?? <div className="mx-auto max-w-[15rem] py-10 text-center"><p className="mb-3 text-xl text-accent" aria-hidden="true">✦</p><p className="text-xs leading-6 text-muted-foreground">选中画布图片，或直接描述想法</p></div>)}
      {messages.map(message => <article key={message.messageId} className="space-y-3" data-message-id={message.messageId}>
        {/* 用户需求：右侧气泡 + 头像，与参考稿一致 */}
        <div className="flex items-start justify-end gap-2">
          <div className={desk?"sol-user":"min-w-0 max-w-[calc(100%-36px)] rounded-2xl rounded-tr-sm bg-accent-soft px-3 py-2.5 text-sm leading-6"}>
            <p className="whitespace-pre-wrap break-words">{message.text}</p>
            {message.references.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{message.references.map(value => value.name).join("、")}</p>}
          </div>
          {!desk && <span aria-hidden="true" className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] text-primary">你</span>}
        </div>
        {/* 助手结果：左侧头像 + 正文 */}
        <div className="flex items-start gap-2">
          {desk?<SolMark prefs={desk.prefs} size={18}/>: <span aria-hidden="true" className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm text-primary">✦</span>}
          <div className="min-w-0 flex-1 space-y-2">
            {message.clarification && <p className="rounded-xl border border-border p-3 text-xs leading-6">{message.clarification}</p>}
            {ownedConversationChoices(message, "clarification").length > 0 && <div className="space-y-2" data-testid="conversation-clarification-options"><p className="text-xs text-muted-foreground">选择后会开始创作并消耗额度。</p><div className="flex flex-wrap gap-2">{ownedConversationChoices(message, "clarification").map(option => <button key={option.id} type="button" className={button} disabled={sendBlocked} onClick={() => void send(undefined, { messageId: message.messageId, optionId: option.id, kind: "clarification" }).catch(() => undefined)}>{option.label}</button>)}</div></div>}
            {message.status === "CLARIFICATION" && message.intent?.modelStatus !== "UNKNOWN" && !message.intent?.options?.length && <div className="flex flex-wrap gap-2"><button className={button} disabled={locked} onClick={() => clarify(message)}>参考生成新图</button>{message.references.filter(value => value.shapeId).map(value => <button key={value.referenceId} className={button} disabled={locked} onClick={() => clarify(message, value.referenceId)}>修改{value.name}</button>)}</div>}
            {recoveryActions(message)}
            {!!message.intent?.options?.length && !message.originalInput && message.intent.modelStatus !== "UNKNOWN" && <p className="text-xs text-muted-foreground">这条历史需求缺少原始设置，请重新选择图片并确认尺寸后提交。</p>}
            {message.intent?.imagePrompt && <details className="rounded-xl border border-border p-3 text-xs" data-testid="conversation-image-prompt"><summary className="cursor-pointer">实际生成描述</summary><p className="mt-2 text-muted-foreground">生成使用此需求描述，并应用当前品牌和尺寸规则。</p><p className="mt-2 whitespace-pre-wrap break-words leading-6">{message.intent.imagePrompt}</p></details>}
            {message.error && !message.generation && <p role="alert" className="p-2 text-xs leading-6">{message.error}</p>}
            {message.status === "FAILED" && !message.generation && <button type="button" className={button}
              disabled={locked} onClick={() => reedit(message)}>重新编辑</button>}
            {active(message) && !message.generation && !pollFailures && <p role="status" className="p-2 text-xs text-muted-foreground">{Date.now() >= deadline(message) ? "等待较久，请检查原任务，不会重复调用模型。"
              : message.intent?.action === "generate" || message.intent?.action === "modify" ? "需求已确认，正在准备图片…"
              : Date.now() - Date.parse(message.createdAt) > 12_000 ? "仍在确认需求，原文已保存。可以先离开，稍后回来查看。" : "需求已提交，正在核对图片和尺寸…"}</p>}
            {message.generation && <OwnedGenerationCard onContinueEdit={props.resultReference ? continueEdit : undefined} onRework={props.onRework} compact editInstruction={message.text} isImagePlaced={props.isImagePlaced} activityNotice={active(message) && Date.now() >= deadline(message) ? "等待较久，请读取任务确认；不会重复调用模型。" : undefined} task={message.generation} api={props.api} canEdit={!props.readOnly} recoveryDisabled={locked} onReedit={() => reedit(message)} onTask={task => acceptGeneration(message.messageId, task)} onNotice={props.onNotice} onInsert={image => props.onInsert(image, message.intent?.action === "modify" ? message.references.find(ref => ref.referenceId === message.intent?.targetReferenceId)?.shapeId : undefined)} onInsertLayers={props.onInsertLayers} />}
            {ownedConversationChoices(message, "correction").length > 0 && <details className="rounded-xl border border-border p-3 text-xs" data-testid="conversation-correction-options"><summary className="cursor-pointer">判断错了</summary><p className="my-2 leading-6 text-muted-foreground">选择下面的处理方式会重新生成并消耗额度，原图和当前输入都会保留。</p><div className="flex flex-wrap gap-2">{ownedConversationChoices(message, "correction").map(option => <button key={option.id} type="button" className={button} disabled={sendBlocked} onClick={() => void send(undefined, { messageId: message.messageId, optionId: option.id, kind: "correction" }).catch(() => undefined)}>{option.label}</button>)}</div></details>}
          </div>
        </div>
      </article>)}
      {props.activity}
    </div>
    {error && <div role="alert" className="mx-3.5 mb-2 rounded-xl bg-accent-soft p-3 text-xs leading-6">{error}{ready && !unknown && <button className="ml-2 underline" onClick={() => { setError(""); void flush().catch(() => undefined); }}>确认草稿</button>}</div>}
    {unknown && <div className="mx-3.5 mb-2 space-y-2 rounded-xl border border-border p-3"><p className="text-xs leading-6">{pending.current?.homeStart || pending.current?.decision?.kind === "direct" ? "需求和引用已保留。检查只读取原任务，不会发起生成。" : "上次提交的结果还没确认，需求和引用先保留不动。"}</p><button className={button} disabled={sending || !pending.current || props.readOnly} onClick={() => desk || pending.current?.homeStart || pending.current?.decision?.kind === "direct" ? void read() : void send().catch(() => undefined)}>检查上次提交</button></div>}
    {props.imageNotice && <p role="status" className="mx-3.5 mb-2 rounded-xl bg-accent-soft px-3 py-2 text-xs leading-5">
      {props.imageNotice}可以先编辑草稿，服务开通后刷新页面。
    </p>}
    {desk ? <SolComposer desk={desk} value={draft.text} inputRef={input}
      imageTarget={target} onCarryImage={!draft.references.length && !draft.quickEditTargetId ? chooseCanvasTarget : undefined}
      onChange={text=>edit({text})} maxLength={4000} label="对话设计需求"
      onCompose={active=>{
        composing.current=active;
        if(timer.current)clearTimeout(timer.current);
        if(!active)timer.current=setTimeout(()=>void flush().catch(()=>undefined),700);
      }}
      placeholder={target?"想改哪里？有哪些细节要保留？":"描述画面，或添加参考图…"}
      action="发送" disabled={sendBlocked || !draft.text.trim()} locked={locked} busy={sending}
      onSend={()=>void send().catch(()=>undefined)} empty={!messages.length && !writingPrompt && !error && (!Array.isArray(props.activity) || !props.activity.length)}
      notice={<>{handoff}<div className="sd-bill">
        <span>{props.imageNotice ? "仅保存草稿" : draft.psdLayerMode ? "直接出图 · 含额外分层，可能消耗额度" : "直接出图 · 可能消耗额度"}</span>
        <span>{draft.sizeSelection.ratioKey} · {draft.sizeSelection.resolutionTier}{props.projectContext?.enabled?" · 项目资料":""}</span>{draftStatus}
      </div>{props.projectContext?.blocked && <p>项目资料待确认，请打开本轮设置。</p>}</>}
      extra={references} settings={<>{rules}{contextFields}<div className="flex flex-wrap gap-2">{spec}</div>{sizeHints}{advanced}</>}/> :
    <div className="mt-auto flex min-h-0 max-h-[65%] shrink-0 flex-col border-t border-border bg-card" data-testid="conversation-composer">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3.5 pt-2.5">
        <span className="truncate text-xs font-medium text-muted-foreground">{composerCollapsed ? `${draft.text.length ? `草稿 ${draft.text.length} 字 · ` : ""}${draft.references.length ? `${draft.references.length} 张引用 · ` : ""}${target ? "有修改对象" : "创作新图"}` : "生图需求"}</span>
        {/* 箭头表示折叠方向：收起时朝上（可展开），展开时朝下（可收起）。
            无障碍名称保留完整文案，读屏仍能听到「展开输入 / 收起输入」。 */}
        <button type="button" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-primary disabled:opacity-40" aria-label={composerCollapsed ? "展开输入" : "收起输入"} title={composerCollapsed ? "展开输入" : "收起输入"} aria-expanded={!composerCollapsed} aria-controls="conversation-composer-controls" onClick={() => { if (composing.current) { props.onNotice("请先完成当前中文输入，再收起输入区。"); return; } setComposerCollapsed(value => !value); }}>
          <span aria-hidden="true" className="text-[11px] leading-none">{composerCollapsed ? "▲" : "▼"}</span>
        </button>
      </div>
      <div id="conversation-composer-controls" hidden={composerCollapsed} className="min-h-0 space-y-2 overflow-y-auto overscroll-contain px-3 pb-2 pt-1.5" style={{ display: composerCollapsed ? "none" : "block" }}>
      {rules}
      {handoff}

      {/* 一个大框装下修改对象、参考图、输入和"沿用项目资料"：
          边框只在最外层出现一次，内部各段不再画框，避免被切成多条。 */}
      <div className="overflow-hidden rounded-2xl border border-border bg-background focus-within:border-primary/50">
      {references}
        <div className="relative">
          {target && <span className="block px-3 pt-2 text-xs font-medium">修改与保留要求</span>}
          <textarea ref={input} aria-label="对话设计需求" className="block max-h-56 min-h-[88px] w-full resize-none bg-transparent px-3 pb-6 pt-3 text-sm leading-6 outline-none" placeholder={draft.quickEditTargetId ? "写明要改哪里，以及需要保留哪些内容" : "输入想法，或添加图片作为参考"} value={draft.text} maxLength={4000} disabled={locked} onChange={event => edit({ text: event.target.value })} onCompositionStart={() => { composing.current = true; if (timer.current) clearTimeout(timer.current); }} onCompositionEnd={() => { composing.current = false; if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => void flush().catch(() => undefined), 700); }} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current) { event.preventDefault(); if (draftRef.current.text.trim()) void send().catch(() => undefined); } }} />
          <span aria-hidden="true" className="pointer-events-none absolute bottom-1.5 right-3 text-[10px] text-muted-foreground">{draft.text.length}/4000</span>
        </div>
      {contextFields}
        {/* 设置展开体必须占独立整行；侧栏宽度还会被多层内边距扣减，不能强制全部控件不换行。 */}
        <div className="flex flex-wrap items-center gap-1 border-t border-border px-3 py-2" aria-label="本轮输出规格">
      {spec}
          <button type="button" className={compact} data-testid="conversation-settings" aria-label="生成设置" aria-expanded={settingsOpen} aria-controls={settingsPanelId} onClick={() => setSettingsOpen(value => !value)}>更多</button>
      {draftStatus}
        <button type="button" className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-40" disabled={sendBlocked || !draft.text.trim()} onClick={() => void send().catch(() => undefined)}>{sending ? "提交中" : "发送"}<span aria-hidden="true">↑</span></button>
          <div id={settingsPanelId} hidden={!settingsOpen} className="mt-2 w-full min-w-0 shrink-0 basis-full space-y-3 rounded-2xl border border-border bg-card p-4 shadow-lg" data-testid="conversation-settings-panel">
      {advanced}
          </div>
        </div>
      </div>
      {sizeHints}
      </div>
    </div>}
  </section>;
});
