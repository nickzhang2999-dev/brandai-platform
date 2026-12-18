import { assertOwnedDocumentWritable, assignOwnedImageNames, validateOwnedCanvasItems, type OwnedCanvasDocument as Doc, type OwnedCanvasItem as Item } from "./owned-canvas-model";
import { getSceneFlags } from "./owned-canvas-operations";
import { bounds, corners } from "./owned-canvas-engine/geometry";
import { getOwnedFontFamily } from "./owned-canvas-style";

export const layouts = {
  editorial: { label: "左右编排", width: 1584, height: 1024, image: [560, 0, 1024, 1024] },
  poster: { label: "竖版海报", width: 1080, height: 1440, image: [0, 0, 1080, 1080] },
  square: { label: "方形画册", width: 1080, height: 1080, image: [168, 48, 744, 744] },
} as const;
// Artwork colours, independent of the editor theme. Saved as ordinary editable
// fills, strokes and type attributes so existing documents need no migration.
export const masterStyles = {
  paper: { label: "纸感", paper: "#f8f6ee", plate: "#ebd8c2", ink: "#233b32", accent: "#826441", title: "serif" },
  forest: { label: "墨绿", paper: "#153931", plate: "#e6dfce", ink: "#fffaf0", accent: "#e1c38e", title: "serif" },
  minimal: { label: "极简", paper: "#ffffff", plate: "#f1f2f3", ink: "#191a1d", accent: "#53555c", title: "sans" },
} as const;
export type MasterLayout = keyof typeof layouts;
export type MasterCopy = {
  title: string; subtitle: string; kicker: string; style?: keyof typeof masterStyles;
  /** Explicit selection in the local preview only. The default keeps the full stack. */
  foregroundId?: string;
};

export function masterSources(doc: Doc, id: string, workspace: string) {
  assertOwnedDocumentWritable(doc);
  const main = doc.items.find(i => i.id === id);
  if (!main || main.kind !== "image") throw new Error("请先选中一张图片。");
  const flags = getSceneFlags(doc.items);
  const sources = main.groupId ? doc.items.filter(i => i.groupId === main.groupId) : [main];
  if (sources.length > 10 || sources.some(i => i.kind !== "image" || !i.assetId || !/^[A-Za-z0-9_-]{1,128}$/.test(i.assetId) ||
    !/^[a-f0-9]{64}$/.test(i.assetSha256 ?? "") || !workspace ||
    i.url !== '/api/workspaces/' + encodeURIComponent(workspace) + '/assets/' + encodeURIComponent(i.assetId) + '/raw' || !i.opacity || i.rotation || flags.get(i.id)?.hidden || flags.get(i.id)?.locked ||
    i.frameId !== main.frameId || i.x !== main.x || i.y !== main.y || i.w !== main.w || i.h !== main.h)) {
    throw new Error("请选择未锁定、未旋转的归档图片，或位置和尺寸一致的可见图片图层组。");
  }
  const frame = main.frameId && doc.items.find(i => i.id === main.frameId);
  if (main.frameId && (!frame || frame.kind !== "frame" || frame.rotation || frame.opacity !== 1 ||
    corners(main).some(p => p.x < frame.x || p.y < frame.y || p.x > frame.x + frame.w || p.y > frame.y + frame.h))) {
    throw new Error("图片可能被画框裁切，请先在原画布确认可见范围。");
  }
  return sources;
}

export type MasterMeasure = (value: string, size: number, face: string) => number;
export function composeMaster(doc: Doc, sourceId: string, key: MasterLayout, copy: MasterCopy, workspace: string, measure: MasterMeasure, wide = false) {
  // Validate the complete selected stack before narrowing. A missing layer,
  // protected group or stale selection must never fall back to a different image.
  const stack = masterSources(doc, sourceId, workspace);
  const sources = copy.foregroundId === undefined ? stack : stack.filter(i => i.id === copy.foregroundId);
  if (copy.foregroundId !== undefined && (stack.length < 2 || sources.length !== 1 || sources[0]!.opacity !== 1))
    throw new Error("请从当前图片组中选择一层不透明度为 100% 的商品前景。");
  const original = sources[0]!;
  const area = bounds(doc.items)!;
  const x = Math.ceil(area.x + area.w) + 96, y = Math.round(original.y);
  const { paper, plate, ink, accent, title: face } = masterStyles[copy.style ?? "paper"];
  const { width: w, height: h, image: [ix, iy, iw, ih] } = wide && key === "editorial"
    ? { ...layouts.editorial, width: 1920, height: 1080, image: [840, 0, 1080, 1080] as const }
    : layouts[key];
  const uid = () => "shape:" + crypto.randomUUID();
  const frame: Item = { kind: "frame", id: uid(), parentId: doc.pageId, x, y, w, h,
    rotation: 0, opacity: 1, fill: paper, stroke: "none", strokeWidth: 0 };
  const factor = Math.min(iw / original.w, ih / original.h);
  const width = original.w * factor, height = original.h * factor;
  const groupId = sources.length > 1 ? "group:" + crypto.randomUUID() : undefined;
  const items: Item[] = [...doc.items, frame];
  if (copy.foregroundId) items.push({
    kind: "shape", shape: "rect", id: uid(), parentId: doc.pageId, frameId: frame.id,
    x: x + ix, y: y + iy, w: iw, h: ih, rotation: 0, opacity: 1,
    fill: plate, stroke: "none", strokeWidth: 0,
  });
  for (const source of sources) {
    const fresh = { ...source, id: uid(), groupId, parentId: doc.pageId, frameId: frame.id,
      sourceShapeId: source.id, x: x + ix + (iw - width) / 2, y: y + iy + (ih - height) / 2, w: width, h: height };
    delete fresh.imageNumber;
    items.push(fresh);
  }
  const side = key === "editorial", center = key === "square";
  const left = side ? (wide ? 88 : 56) : 68, span = (side ? ix : w) - left * 2;
  const group = { parentId: doc.pageId, frameId: frame.id, opacity: 1, rotation: 0 };
  // Measure the complete text block before placing it. Optional lines collapse
  // into the block and explicit line breaks remain editable in both exports.
  function text(value: string, max: number, min: number, family: "serif" | "sans", limit: number,
    tracking: number, fill: string = ink, indent = 0): Item | undefined {
    if (!value.trim()) return;
    const lines = value.trim().split(/\r?\n/);
    if (lines.length > limit || value.length > 240) throw new Error("文字行数超出当前版式，请精简或改用左右编排。");
    const width = span - indent;
    let size = max;
    const spacing = () => Math.floor(tracking * size / max);
    while (size >= min && lines.some(line =>
      measure(line, size, getOwnedFontFamily(family)) + Array.from(line).length * spacing() > width - 8)) size--;
    if (size < min) throw new Error("当前文字过长，排版可能溢出。请缩短或换行后再创建。");
    return { ...group, id: uid(), kind: "text", x: x + left + indent, y, w: width,
      h: Math.ceil(size * 1.32 * lines.length + 2), text: value.trim(), textAlign: center ? "center" : "left",
      fontSize: size, lineHeight: 1.32, letterSpacing: spacing(), fontFamily: family, fill };
  }
  const title = text(copy.title, side ? (wide ? 128 : 96) : center ? 82 : 94, 26, face, side ? 2 : 1, face === "serif" ? 4 : 1);
  if (!title) throw new Error("先填写主标题。");
  const rule = wide ? 84 : 58;
  const kicker = text(copy.kicker, side && wide ? 28 : 23, 16, "sans", 1, 3, accent, side ? rule + 20 : 0);
  const subtitle = text(copy.subtitle, side && wide ? 40 : 32, 17, "sans", side ? 3 : 2, 1);
  const topGap = side ? (wide ? 42 : 32) : center ? 9 : 18;
  const bottomGap = side ? (wide ? 22 : 16) : center ? 6 : 12;
  const lead = kicker ? kicker.h + topGap : side ? topGap : 0;
  const block = lead + title.h + (subtitle ? bottomGap + subtitle.h : 0);
  const start = side ? 0 : iy + ih;
  const top = y + start + Math.round((h - start - block) / 2);
  title.y = top + lead;
  if (kicker) items.push({ ...kicker, y: top });
  if (side) items.push({ ...group, id: uid(), kind: "shape", shape: "rect", x: x + left,
    y: top + Math.round((kicker?.fontSize ?? 0) * .62), w: rule, h: 2, fill: accent, stroke: "none", strokeWidth: 0 });
  items.push(title);
  if (subtitle) items.push({ ...subtitle, y: title.y + title.h + bottomGap });
  validateOwnedCanvasItems(items, doc.pageId);
  return { frameId: frame.id, doc: assignOwnedImageNames({ ...doc, items }), sourceCount: sources.length };
}
