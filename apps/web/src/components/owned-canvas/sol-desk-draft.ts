import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { SOL_REQUEST_MAX_LENGTH, SolInspirationReferences, SolObjectSelection, SolResearchId, SolResearchMode, type InspirationBoardReference } from "@brandai/contracts";
import type { OwnedCanvasItem } from "../../lib/owned-canvas-model";
import { ownedImageName } from "../../lib/owned-canvas-model";
import { canvasReceiptJournal } from "./sol-object-chat";

export type DeskMode = "objects" | "plan" | "discuss" | "image";
// The tab remembers a display preference only. Never restore an action, a
// target, approval or permission from it. A pending canvas receipt takes priority.
export function readDeskChoice(scope: string, identity: {workspaceId:string; projectId:string; userId:string}): DeskMode | undefined {
  try {
    if (canvasReceiptJournal(sessionStorage, identity).read()) return "objects";
    const choice = sessionStorage.getItem("deepflare:sol-mode:v1:" + scope);
    if (choice === "objects" || choice === "plan" || choice === "discuss" || choice === "image") return choice;
    // A draft may have been started in the default channel without ever
    // touching the switcher. Do not hide it behind newer finished work.
    for (const kind of ["objects", "plan"] as const) {
      if (parseSlot(sessionStorage.getItem("deepflare:sol-draft:v1:" + kind + ":" + scope)).current.pin) return kind;
    }
  } catch { /* Let the server-backed panels recover if browser storage is unavailable. */ }
}

export function rememberDeskChoice(scope: string, choice: DeskMode) {
  try { sessionStorage.setItem("deepflare:sol-mode:v1:" + scope, choice); }
  catch { /* Selecting a mode must still work when storage is disabled. */ }
}

type Pin = { ids: string[]; revision: number };
// A preference travels only with an unsent draft. Standalone is narrower than
// independent: an empty parent, no inherited references, no previous direction.
export type DraftResearch = SolResearchMode | "standalone";
type Draft = { text: string; pin?: Pin; inspiration?:InspirationBoardReference[]; researchId?:string; research?: DraftResearch };
type Slot = { current: Draft; previous?: Draft };
const blank = (): Slot => ({ current: { text: "" } });

export function parseSlot(raw: string | null): Slot {
  if (!raw) return blank();
  const parse = (draft: Draft): Draft => {
    if (typeof draft.text !== "string" || draft.text.length > SOL_REQUEST_MAX_LENGTH) throw Error();
    if (!draft.pin) {
      if (draft.text) throw Error();
      return { text: "" };
    }
    const { revision, ids } = draft.pin;
    if (!Number.isSafeInteger(revision)) throw Error();
    return { text: draft.text, pin: { revision, ids: SolObjectSelection.parse(ids) },
      ...(draft.text && !draft.inspiration && draft.research && {research:draft.research==="standalone" ? "standalone" : SolResearchMode.parse(draft.research)}),
      ...(draft.inspiration!==undefined && {inspiration:SolInspirationReferences.parse(draft.inspiration),
        researchId:SolResearchId.optional().parse(draft.researchId)}) };
  };
  try {
    const value = JSON.parse(raw);
    return { current: parse(value.current), previous: value.previous ? parse(value.previous) : undefined };
  } catch { return blank(); }
}

export function objectName(item: OwnedCanvasItem) {
  if (item.kind === "image") return ownedImageName(item);
  const label = item.text?.trim().replace(/\s+/g, " ");
  return label?.slice(0, 45) || ({ text: "文字", frame: "画框", stroke: "画笔", shape: "形状" })[item.kind];
}

// Only unsent text and explicit references live in the current tab. Never persist
// a permission, approved action, service status or executable request here.
export function useSolDraft(scope: string, kind: "objects" | "plan", selected: string[], revision?: number) {
  const key = "deepflare:sol-draft:v1:" + kind + ":" + scope;
  const [state, set] = useState({ key: "", slot: blank(), lost: false });
  const live = useRef(state);
  useLayoutEffect(() => {
    let slot = blank(), lost = false;
    try { slot = parseSlot(sessionStorage.getItem(key)); } catch { lost = true; }
    set(live.current = { key, slot, lost });
  }, [key]);
  const save = useCallback((edit: (slot: Slot) => Slot) => {
    if (live.current.key !== key) return;
    const slot = edit(live.current.slot);
    let lost = false;
    try {
      if (!slot.current.text && !slot.current.pin && !slot.previous) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(slot));
    } catch { lost = true; }
    set(live.current = { key, slot, lost });
  }, [key]);
  const { current, previous } = state.key === key ? state.slot : blank();
  const ids = current.pin?.ids ?? selected;
  const pin = (value: string[]) => ({ ids: [...value], revision: revision ?? -1 });
  const invalid = !SolObjectSelection.safeParse(ids).success;
  return {
    ids, invalid, pinned: !!current.pin,
    stale: invalid || !!current.pin && current.pin.revision !== revision,
    storageError: state.lost, draft: current.text, previous: previous?.text,
    inspiration:kind==="plan" ? current.inspiration : undefined,
    researchId:kind==="plan" ? current.researchId : undefined,
    research:kind==="plan" ? current.research : undefined,
    chooseResearch(research: DraftResearch) {
      if(kind==="plan")save(slot => slot.current.inspiration ? slot : { ...slot, current: {...slot.current, research} });
    },
    setDraft(value: string, references?:InspirationBoardReference[] | null, researchId?:string) {
      // While rewriting a question the editor explicitly passes its attachments,
      // even with empty text. A programmatic setDraft("") still clears the slot.
      save(slot => {
        const keep=kind==="plan" && (value || references);
        const inspiration=keep ? (references===undefined ? slot.current.inspiration : references??undefined) : undefined;
        return { ...slot, current: { text:value, pin:value || inspiration ? slot.current.pin ?? pin(selected) : undefined,
          inspiration,researchId:inspiration ? (references===undefined ? slot.current.researchId : researchId) : undefined,
          research:keep && !inspiration ? slot.current.research : undefined } };
      });
    },
    bind(value: string[]) { save(slot => ({...slot, current: { ...slot.current, pin: pin(value) } })); },
    newChat() {
      save(slot => ({ current: { text: "" }, previous: slot.current.text ? slot.current : slot.previous }));
    },
    restore() { save(slot => slot.previous ? { current: slot.previous, previous: slot.current.text ? slot.current : undefined } : slot); },
  };
}
