import { assertOwnedDocumentWritable, assignOwnedImageNames, validateOwnedCanvasItems, type OwnedCanvasDocument as Doc, type OwnedCanvasItem as Item } from "./owned-canvas-model";
import { getSceneFlags } from "./owned-canvas-operations";
import { bounds, corners } from "./owned-canvas-engine/geometry";
import { getOwnedFontFamily } from "./owned-canvas-style";

export const layouts = {
  editorial: { label: "左右编排", width: 1584, height: 1024, image: [560, 0, 1024, 1024], ink: "#302820", paper: "#f8f6f1" },
  poster: { label: "竖版海报", width: 1080, height: 1440, image: [0, 0, 1080, 1080], ink: "#fafafa", paper: "#181b22" },
  square: { label: "方形画册", width: 1080, height: 1080, image: [168, 54, 744, 744], ink: "#162e2b", paper: "#f1f4ef" },
} as const;
export type MasterLayout = keyof typeof layouts;
export type MasterCopy = { title: string; subtitle: string; kicker: string };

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
  const sources = masterSources(doc, sourceId, workspace), original = sources[0]!;
  const area = bounds(doc.items)!;
  const x = Math.ceil(area.x + area.w) + 96, y = Math.round(original.y);
  const { width: w, height: h, image: [ix, iy, iw, ih], ink, paper } = wide && key === "editorial"
    ? { ...layouts.editorial, width: 1920, height: 1080, image: [840, 0, 1080, 1080] as const }
    : layouts[key];
  const uid = () => "shape:" + crypto.randomUUID();
  const frame: Item = { kind: "frame", id: uid(), parentId: doc.pageId, x, y, w, h,
    rotation: 0, opacity: 1, fill: paper, stroke: "none", strokeWidth: 0 };
  const factor = Math.min(iw / original.w, ih / original.h);
  const width = original.w * factor, height = original.h * factor;
  const groupId = sources.length > 1 ? "group:" + crypto.randomUUID() : undefined;
  const items: Item[] = [...doc.items, frame];
  for (const source of sources) {
    const fresh = { ...source, id: uid(), groupId, parentId: doc.pageId, frameId: frame.id,
      sourceShapeId: source.id, x: x + ix + (iw - width) / 2, y: y + iy + (ih - height) / 2, w: width, h: height };
    delete fresh.imageNumber;
    items.push(fresh);
  }
  const side = key === "editorial", center = key === "square";
  const left = side ? (wide ? 84 : 60) : 70, span = side ? ix - left * 2 : w - left * 2;
  const group = { parentId: doc.pageId, frameId: frame.id, opacity: 1, rotation: 0 };
  function addText(value: string, top: number, max: number, min: number, family: "serif" | "sans", limit: number) {
    if (!value.trim()) return;
    const lines = value.trim().split(/\r?\n/);
    if (lines.length > limit || value.length > 240) throw new Error("文字行数超出当前版式，请精简或改用左右编排。");
    let size = max;
    while (size >= min && lines.some(line => measure(line, size, getOwnedFontFamily(family)) > span - 8)) size--;
    if (size < min) throw new Error("当前文字过长，排版可能溢出。请缩短或换行后再创建。");
    items.push({ ...group, id: uid(), kind: "text", x: x + left, y: y + top, w: span,
      h: Math.ceil(size * 1.38 * lines.length + 3), text: value.trim(), textAlign: center ? "center" : "left",
      fontSize: size, lineHeight: 1.32, fontFamily: family, fill: ink });
  }
  if (!copy.title.trim()) throw new Error("先填写主标题。");
  addText(copy.kicker, side ? 72 : center ? 830 : 1122, 20, 16, "sans", 1);
  if (side) items.push({ ...group, id: uid(), kind: "shape", shape: "rect", x: x + left, y: y + 131,
    w: span, h: 2, fill: ink, stroke: "none", strokeWidth: 0 });
  addText(copy.title, side ? 360 : center ? 882 : 1180, side ? (wide ? 88 : 74) : 68, 26, "serif", side ? 2 : 1);
  addText(copy.subtitle, side ? 742 : center ? 993 : 1306, 26, 17, "sans", side ? 3 : 2);
  validateOwnedCanvasItems(items, doc.pageId);
  return { frameId: frame.id, doc: assignOwnedImageNames({ ...doc, items }), sourceCount: sources.length };
}
