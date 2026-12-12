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
export function frameClipConflict(original: OwnedCanvasItem[], items: OwnedCanvasItem[], flags: Map<string, OwnedSceneFlags>) {
  const frames = items.filter((item, i) => item.kind === "frame" &&
    (item.rotation !== original[i]!.rotation || item.w !== original[i]!.w || item.h !== original[i]!.h));
  if (!frames.length) return;
  const previous = new Map(original.map(item => [item.id, item]));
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
