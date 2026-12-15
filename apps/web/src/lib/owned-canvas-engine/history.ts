import type { OwnedCanvasDocument, OwnedCanvasItem } from "../owned-canvas-model";
import { applyEdit, createEdit, type CanvasEdit } from "./geometry";
import { isLocalVariantEdit } from "../owned-canvas-variants";

const DEFAULT_HISTORY_LIMIT = 60;
const MAX_HISTORY_LIMIT = 200;

function copyItem(item: OwnedCanvasItem | undefined): OwnedCanvasItem | undefined {
  if (!item) return undefined;
  return {
    ...item,
    ...(item.points ? { points: item.points.map(point => ({ ...point })) } : {}),
    ...(item.crop ? { crop: { ...item.crop } } : {}),
  };
}

function copyEdit(edit: CanvasEdit): CanvasEdit {
  return {
    changes: edit.changes.map(change => ({ id: change.id, before: copyItem(change.before), after: copyItem(change.after) })),
    beforeOrder: [...edit.beforeOrder],
    afterOrder: [...edit.afterOrder],
  };
}

type HistoryEdit = CanvasEdit & { variants?: { before: unknown; after: unknown } };

function restore(document: OwnedCanvasDocument, edit: HistoryEdit, direction: "before" | "after") {
  // Associations and art must move together. An older local operation cannot
  // overwrite a freshly loaded server snapshot, including newly locked text.
  if (edit.variants && document.source.novartCanvasVariants !== edit.variants[direction === "before" ? "after" : "before"]) return null;
  const next = applyEdit(document, copyEdit(edit), direction);
  if (!edit.variants) return next;
  const source = { ...document.source };
  if (edit.variants[direction] === undefined) delete source.novartCanvasVariants;
  else source.novartCanvasVariants = edit.variants[direction];
  return { ...next, source };
}

/**
 * Bounded, scene-delta history for the owned editor. Camera, metadata and later
 * uploads remain authoritative on the current document passed to undo/redo.
 * Call clear() when switching projects/pages; history is never persisted.
 */
export class OwnedCanvasHistory {
  private past: HistoryEdit[] = [];
  private future: HistoryEdit[] = [];

  constructor(private readonly limit = DEFAULT_HISTORY_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
      throw new RangeError(`Canvas history limit must be an integer between 1 and ${MAX_HISTORY_LIMIT}.`);
    }
  }

  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }

  record(before: OwnedCanvasDocument, after: OwnedCanvasDocument): boolean {
    const edit = createEdit(before, after);
    if (!edit) return false;
    // Copy only changed shapes: a later gesture must not mutate stored points/crop.
    const entry: HistoryEdit = copyEdit(edit);
    if (isLocalVariantEdit(before, after)) {
      entry.variants = { before: before.source.novartCanvasVariants, after: after.source.novartCanvasVariants };
    }
    this.past.push(entry);
    if (this.past.length > this.limit) this.past.splice(0, this.past.length - this.limit);
    this.future = [];
    return true;
  }

  undo(document: OwnedCanvasDocument): OwnedCanvasDocument | null {
    const edit = this.past.pop();
    if (!edit) return null;
    const next = restore(document, edit, "before");
    if (!next) { this.clear(); return null; }
    this.future.push(edit);
    return next;
  }

  redo(document: OwnedCanvasDocument): OwnedCanvasDocument | null {
    const edit = this.future.pop();
    if (!edit) return null;
    const next = restore(document, edit, "after");
    if (!next) { this.clear(); return null; }
    this.past.push(edit);
    return next;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}
