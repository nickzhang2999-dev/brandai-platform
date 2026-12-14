import type { OwnedCanvasItem } from "./owned-canvas-model";
import type { OwnedSceneFlags } from "./owned-canvas-operations";
import { getOwnedArrowBoundsPoints, getOwnedLinePoints } from "./owned-canvas-style";

// The native SVG clips descendants in the requested frame's coordinates. Nested
// items are already in world space. Project their painted bounds just once.
function coverage(frame: OwnedCanvasItem, item: OwnedCanvasItem) {
  const dx = item.x - frame.x, dy = item.y - frame.y;
  const x = dx * Math.cos(frame.rotation) + dy * Math.sin(frame.rotation);
  const y = dy * Math.cos(frame.rotation) - dx * Math.sin(frame.rotation);
  const angle = item.rotation - frame.rotation, cos = Math.cos(angle), sin = Math.sin(angle);
  const pad = item.kind === "image" || item.kind === "text" || item.stroke === "none" || item.stroke === "transparent"
    ? 0 : (item.strokeWidth ?? 2) / 2;
  const points = item.kind === "stroke" ? item.points!
    : item.kind === "shape" && item.shape === "arrow" ? getOwnedArrowBoundsPoints(item)
    : item.kind === "shape" && item.shape === "line" ? getOwnedLinePoints(item)
    : [{ x: 0, y: 0 }, { x: item.w, y: 0 }, { x: item.w, y: item.h }, { x: 0, y: item.h }];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    const u = x + p.x * cos - p.y * sin, v = y + p.x * sin + p.y * cos;
    left = Math.min(left, u - pad); right = Math.max(right, u + pad);
    top = Math.min(top, v - pad); bottom = Math.max(bottom, v + pad);
  }
  const cuts = [-left, -top, right - frame.w, bottom - frame.h].map(n => Math.max(n, 0));
  const state = right <= 0 || bottom <= 0 || left >= frame.w || top >= frame.h ? "outside"
    : cuts.some(n => n > 1e-8) ? "partial" : "inside";
  return { state, cuts, angle };
}

function clipChange(frame: OwnedCanvasItem, oldFrame: OwnedCanvasItem, item: OwnedCanvasItem, oldItem: OwnedCanvasItem) {
  if (!item.opacity && !oldItem.opacity) return;
  const before = coverage(oldFrame, oldItem), after = coverage(frame, item);
  if (before.state === after.state) {
    if (before.state !== "partial") return;
    // An existing bleed at one edge can stay unchanged when another edge moves.
    if (before.angle === after.angle && oldItem.w === item.w && oldItem.h === item.h
      && before.cuts.every((cut, i) => Math.abs(cut - after.cuts[i]!) <= 1e-8)) return;
  }
  return { before: before.state, after: after.state };
}

/** Approval only displays direct property changes. Refuse a changed export
 * clip until the proposed final layout preserves all visible descendants. */
function transformedFrameConflict(original: OwnedCanvasItem[], items: OwnedCanvasItem[],
  flags: Map<string, OwnedSceneFlags>, previous: Map<string, OwnedCanvasItem>) {
  const frames = items.filter((item, i) => item.kind === "frame" &&
    (item.rotation !== original[i]!.rotation || item.w !== original[i]!.w || item.h !== original[i]!.h));
  if (!frames.length) return;
  const children = new Map<string, OwnedCanvasItem[]>();
  for (const item of items) {
    if (!item.frameId || flags.get(item.id)?.hidden) continue;
    const members = children.get(item.frameId) ?? [];
    members.push(item);
    children.set(item.frameId, members);
  }
  for (const frame of frames) {
    const queue = [...(children.get(frame.id) ?? [])];
    const impacts = [];
    for (const item of queue) {
      if (item.kind === "frame") queue.push(...(children.get(item.id) ?? []));
      const change = clipChange(frame, previous.get(frame.id)!, item, previous.get(item.id)!);
      if (change) impacts.push({ id: item.id, locked: !!flags.get(item.id)?.locked, ...change });
    }
    if (!impacts.length) continue;
    // Keep tool replies bounded even for large frames. Always show the locked blocker first.
    const locked = impacts.find(impact => impact.locked);
    if (locked) impacts.unshift(...impacts.splice(impacts.indexOf(locked), 1));
    return {
      ok: false as const, code: locked ? "object_protected" as const : "outside_frame" as const,
      reason: "frame_clip_changed", frameId: frame.id, count: impacts.length, impacts: impacts.slice(0, 16),
      hint: locked ? "画框变换可能改变锁定内容的导出范围，请保留锁定内容并重新预演。"
        : "画框变换可能改变子对象的导出范围，请调整画框或同时调整子对象后重新预演。",
    };
  }
}

/** The SVG clips text and images to their own boxes. Check moved children
 * against each independently exportable ancestor, even if the frame stayed put.
 * Image bleed is useful in layouts, but a missing product is not. */
function contentClipConflict(items: OwnedCanvasItem[], previous: Map<string, OwnedCanvasItem>,
  current: Map<string, OwnedCanvasItem>, flags: Map<string, OwnedSceneFlags>) {
  for (const item of items) {
    const old = previous.get(item.id)!;
    if (item === old || !isContent(item) || flags.get(item.id)?.hidden) continue;
    for (let frameId = item.frameId; frameId; frameId = current.get(frameId)!.frameId) {
      const change = clipChange(current.get(frameId)!, previous.get(frameId)!, item, old);
      if (!change || change.before === "outside") continue;
      if (change.after !== "outside" && !(item.kind === "text" && change.before === "inside" && change.after === "partial")) continue;
      return {
        ok: false as const, code: "outside_frame" as const, reason: "content_clip_changed", frameId,
        count: 1, impacts: [{ id: item.id, ...change }],
        hint: "该对象在画框导出时会被裁掉，请读取对象和画框的位置、尺寸、角度，调整后重新预演。",
      };
    }
  }
}

// Restrict occluders to known solid fills. A transparent PNG, a star, and
// the bounding box of a line cannot establish that the pixels underneath vanish.
export function fillAlpha(fill: string | undefined) {
  if (fill === undefined || fill === "white" || fill === "black") return 1;
  if (fill === "transparent" || fill === "none") return 0;
  if (fill.startsWith("#")) {
    if (fill.length === 5) return parseInt(fill.slice(-1), 16) / 15;
    if (fill.length === 9) return parseInt(fill.slice(-2), 16) / 255;
    return 1;
  }
  if (fill.length > 128) return;
  const parts = fill.slice(fill.indexOf("(") + 1, -1).split(",").map(part => part.trim());
  if (![3, 4].includes(parts.length) || parts.some(part => !/^(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(part))) return;
  const alpha = parts[3] ?? "1";
  return parseFloat(alpha) / (alpha.endsWith("%") ? 100 : 1);
}

function isContent(item: OwnedCanvasItem, locked = false) {
  if (!item.opacity) return false;
  if (item.kind === "image") return true;
  if (item.kind === "text") return !!item.text?.trim() && fillAlpha(item.fill) !== 0;
  // Locked artwork can be a vector emblem or a handwritten signature.
  if (!locked || item.kind === "frame") return false;
  const filled = item.kind === "shape" && item.shape !== "line" && item.shape !== "arrow" && fillAlpha(item.fill) !== 0;
  return filled || ((item.strokeWidth ?? 2) > 0 && fillAlpha(item.stroke) !== 0);
}

function opaqueBox(item: OwnedCanvasItem) {
  return (item.kind === "shape" || item.kind === "frame") && (!item.shape || item.shape === "rect")
    && item.opacity === 1 && fillAlpha(item.fill) === 1;
}

/** Every root frame exports its own descendants in document order. Independent
 * drafts can overlap in world coordinates without obscuring one another. */
function exportRoots(items: OwnedCanvasItem[], current: Map<string, OwnedCanvasItem>) {
  const roots = new Map<string, string | null>();
  for (const item of items) {
    const path = [];
    let node = item;
    while (node.frameId && !roots.has(node.id)) {
      path.push(node.id);
      node = current.get(node.frameId)!;
    }
    const root = roots.get(node.id) ?? (node.kind === "frame" ? node.id : null);
    roots.set(node.id, root);
    for (const id of path) roots.set(id, root);
  }
  return roots;
}

function coverConflict(items: OwnedCanvasItem[], previous: Map<string, OwnedCanvasItem>,
  current: Map<string, OwnedCanvasItem>, flags: Map<string, OwnedSceneFlags>) {
  const roots = exportRoots(items, current);
  const content: OwnedCanvasItem[] = [], changed: OwnedCanvasItem[] = [];
  const impacts = new Map<string, { id: string; coverId: string; frameId: string | null; locked: boolean }>();
  // Only visit pairs with at least one changed layer (at most 32 changed objects).
  for (const layer of items) {
    if (flags.get(layer.id)?.hidden) continue;
    const oldLayer = previous.get(layer.id)!;
    if (isContent(layer, flags.get(layer.id)?.locked)) {
      content.push(layer);
      if (layer !== oldLayer) changed.push(layer);
    }
    if (!opaqueBox(layer)) continue;
    const frameId = roots.get(layer.id) ?? null;
    for (const item of layer === oldLayer ? changed : content) {
      if (roots.get(item.id) !== frameId || impacts.has(item.id) || coverage(layer, item).state !== "inside") continue;
      if (frameId && coverage(current.get(frameId)!, item).state === "outside") continue;
      const oldItem = previous.get(item.id)!;
      const locked = !!flags.get(item.id)?.locked;
      if (opaqueBox(oldLayer) && isContent(oldItem, locked) && coverage(oldLayer, oldItem).state === "inside") continue;
      impacts.set(item.id, { id: item.id, coverId: layer.id, frameId, locked });
    }
  }
  if (!impacts.size) return;
  const affected = [...impacts.values()];
  const locked = affected.find(impact => impact.locked);
  if (locked) affected.unshift(...affected.splice(affected.indexOf(locked), 1));
  return {
    ok: false as const, code: locked ? "object_protected" as const : "invalid_geometry" as const,
    reason: "object_fully_covered", count: affected.length, impacts: affected.slice(0, 16),
    hint: "上层不透明矩形会完全盖住文字、图片或锁定图形，请读取遮挡层和被遮挡对象，保留锁定内容并调整本次操作后重新预演。",
  };
}

export function frameClipConflict(original: OwnedCanvasItem[], items: OwnedCanvasItem[], flags: Map<string, OwnedSceneFlags>) {
  if (!items.some((item, i) => item !== original[i])) return;
  const previous = new Map(original.map(item => [item.id, item]));
  const current = new Map(items.map(item => [item.id, item]));
  return transformedFrameConflict(original, items, flags, previous)
    ?? contentClipConflict(items, previous, current, flags)
    ?? coverConflict(items, previous, current, flags);
}
