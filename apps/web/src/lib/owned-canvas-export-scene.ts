import { assertOwnedDocumentWritable, type OwnedCanvasDocument, type OwnedCanvasItem } from "./owned-canvas-model";
import { getOwnedArrowBoundsPoints, getOwnedLinePoints } from "./owned-canvas-style";

export type OwnedExportScope = { itemIds?: string[]; frameId?: string; expandGroups?: boolean };
export type OwnedPngResolution = "source" | 1 | 2;
export type OwnedExportOptions = OwnedExportScope & { origin?: string; fetcher?: typeof fetch; pngResolution?: OwnedPngResolution };
type ExportBounds = { x: number; y: number; w: number; h: number };
export type OwnedExportScene = { document: OwnedCanvasDocument; bounds: ExportBounds; frame?: OwnedCanvasItem };
/** Bounds use the same top-left rotation origin as the owned renderer. */
function boundsForItems(items: OwnedCanvasItem[]): ExportBounds {
  if (!items.length) return { x: 0, y: 0, w: 1200, h: 800 };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const item of items) {
    const cos = Math.cos(item.rotation), sin = Math.sin(item.rotation);
    const pad = item.kind === "image" || item.kind === "text" ? 0 : (item.strokeWidth ?? 2) / 2;
    const points = item.kind === "stroke" ? item.points! : item.kind === "shape" && item.shape === "arrow" ? getOwnedArrowBoundsPoints(item)
      : item.kind === "shape" && item.shape === "line" ? getOwnedLinePoints(item)
        : [{ x: 0, y: 0 }, { x: item.w, y: 0 }, { x: item.w, y: item.h }, { x: 0, y: item.h }];
    for (const point of points) {
      const x = item.x + point.x * cos - point.y * sin, y = item.y + point.x * sin + point.y * cos;
      left = Math.min(left, x - pad); right = Math.max(right, x + pad);
      top = Math.min(top, y - pad); bottom = Math.max(bottom, y + pad);
    }
  }
  return { x: Math.floor(left), y: Math.floor(top), w: Math.max(1, Math.ceil(right) - Math.floor(left)), h: Math.max(1, Math.ceil(bottom) - Math.floor(top)) };
}

/** Validate the WHOLE document before deriving a render-only subset. Never edit source. */
export function selectOwnedExportScene(doc: OwnedCanvasDocument, scope: OwnedExportScope = {}): OwnedExportScene {
  assertOwnedDocumentWritable(doc);
  const byId = new Map(doc.items.map(item => [item.id, item]));
  if (scope.itemIds !== undefined && (!Array.isArray(scope.itemIds) || scope.itemIds.length > 10_000
    || scope.itemIds.some(id => typeof id !== "string" || !byId.has(id)))) throw new Error("导出选区包含不存在的对象，请重新选择。");
  const frame = scope.frameId === undefined ? undefined : byId.get(scope.frameId);
  if (scope.frameId !== undefined && (!frame || frame.kind !== "frame")) throw new Error("请选择一个可见画框后再导出。");
  const groups = new Map<string, OwnedCanvasItem[]>(), children = new Map<string, OwnedCanvasItem[]>();
  for (const item of doc.items) {
    if (item.groupId) { const members = groups.get(item.groupId) ?? []; members.push(item); groups.set(item.groupId, members); }
    if (item.frameId) { const members = children.get(item.frameId) ?? []; members.push(item); children.set(item.frameId, members); }
  }
  const hidden = new Set(doc.items.filter(item => item.hidden).map(item => item.id)), hiddenQueue = [...hidden];
  for (let index = 0; index < hiddenQueue.length; index++) for (const child of children.get(hiddenQueue[index]!) ?? []) {
    if (!hidden.has(child.id)) { hidden.add(child.id); hiddenQueue.push(child.id); }
  }
  if (frame && hidden.has(frame.id)) throw new Error("请选择一个可见画框后再导出。");
  let selected: Set<string> | undefined;
  if (scope.itemIds !== undefined) {
    selected = new Set(scope.itemIds);
    const queue = [...selected], expandedGroups = new Set<string>();
    for (let index = 0; index < queue.length; index++) {
      const item = byId.get(queue[index]!)!;
      const related: OwnedCanvasItem[] = item.kind === "frame" ? [...(children.get(item.id) ?? [])] : [];
      if (scope.expandGroups !== false && item.groupId && !expandedGroups.has(item.groupId)) { expandedGroups.add(item.groupId); related.push(...(groups.get(item.groupId) ?? [])); }
      for (const member of related) if (!selected.has(member.id)) { selected.add(member.id); queue.push(member.id); }
    }
  }
  let inFrame: Set<string> | undefined;
  if (frame) {
    inFrame = new Set([frame.id]);
    const queue = [frame.id];
    for (let index = 0; index < queue.length; index++) for (const child of children.get(queue[index]!) ?? []) {
      if (!inFrame.has(child.id)) { inFrame.add(child.id); if (child.kind === "frame") queue.push(child.id); }
    }
  }
  const items = doc.items.filter(item => !hidden.has(item.id) && (!selected || selected.has(item.id)) && (!inFrame || inFrame.has(item.id)))
    .map(item => ({ ...item, ...(item.points ? { points: item.points.map(point => ({ ...point })) } : {}), ...(item.crop ? { crop: { ...item.crop } } : {}) }));
  if (scope.itemIds !== undefined && !items.length) throw new Error("当前选区没有可导出的可见对象。");
  const document = { ...doc, items };
  const bounds = frame ? { x: 0, y: 0, w: Math.ceil(frame.w), h: Math.ceil(frame.h) } : boundsForItems(items);
  return { document, bounds, ...(frame ? { frame: { ...frame } } : {}) };
}

/** This subset is for rendering only; retained membership references are not rewritten. */
export function getExportDocument(doc: OwnedCanvasDocument, scope: OwnedExportScope = {}): OwnedCanvasDocument {
  return selectOwnedExportScene(doc, scope).document;
}

export function getOwnedBounds(doc: OwnedCanvasDocument, scope: OwnedExportScope = {}): ExportBounds {
  return selectOwnedExportScene(doc, scope).bounds;
}
