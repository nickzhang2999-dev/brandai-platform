import { z } from "zod";
import { composeMaster, type MasterCopy, type MasterMeasure } from "./owned-master";
import { assertOwnedDocumentWritable, assignOwnedImageNames, validateOwnedCanvasItems, type OwnedCanvasDocument as Doc, type OwnedCanvasItem as Item } from "./owned-canvas-model";
import { getSceneFlags } from "./owned-canvas-operations";
import { bounds, corners } from "./owned-canvas-engine/geometry";

export const variantSizes = {
  square: { label: "方图", w: 1080, h: 1080 },
  portrait: { label: "竖版", w: 1080, h: 1440 },
  landscape: { label: "横幅", w: 1920, h: 1080 },
} as const;
export type VariantSize = keyof typeof variantSizes;
export const variantKeys = Object.keys(variantSizes) as VariantSize[];

const id = z.string().regex(/^shape:[A-Za-z0-9_-]{1,128}$/);
const link = z.object({ from: id, to: id, baseline: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const variant = z.object({
  master: id, frame: id, size: z.enum(["square", "portrait", "landscape"]), texts: z.array(link).max(80),
}).strict();
export type OwnedVariant = z.infer<typeof variant>;
const schema = z.object({ version: z.literal(1), frames: z.array(variant).max(60) }).strict();
const invalid = () => new Error("多尺寸关联不完整，请核对画框，原稿已保留。");

// Persist only scene IDs and one-way text fingerprints inside the existing document.
// A reloaded document cannot impersonate a freshly approved local history transaction.
const edits = new WeakSet<object>();
export function isLocalVariantEdit(before: Doc, after: Doc) {
  const next = after.source.novartCanvasVariants;
  return before.source.novartCanvasVariants !== next && typeof next === "object" && next !== null && edits.has(next);
}
function commit(doc: Doc, frames: OwnedVariant[], items: Item[]) {
  validateOwnedCanvasItems(items, doc.pageId);
  if (frames.length > 60) throw new Error("每个项目最多关联 60 个渠道画框。");
  const next = schema.parse({ version: 1, frames });
  edits.add(next);
  return assignOwnedImageNames({ ...doc, items, source: { ...doc.source, novartCanvasVariants: next } });
}

export function readOwnedVariants(doc: Doc): OwnedVariant[] {
  const raw = doc.source.novartCanvasVariants;
  if (raw === undefined) return [];
  const result = schema.safeParse(raw);
  if (!result.success) throw invalid();
  const entries = result.data.frames;
  const masters = new Set(entries.map(e => e.master)), targets = new Set<string>(), sizes = new Set<string>();
  for (const entry of entries) {
    const key = entry.master + "/" + entry.size;
    if (targets.has(entry.frame) || masters.has(entry.frame) || sizes.has(key)) throw invalid();
    sizes.add(key);
    targets.add(entry.frame);
    const sources = new Set<string>();
    for (const t of entry.texts) {
      if (targets.has(t.to) || sources.has(t.from) || t.from === t.to) throw invalid();
      targets.add(t.to);
      sources.add(t.from);
    }
  }
  const frames = new Set(doc.items.filter(i => i.kind === "frame").map(i => i.id));
  return entries.filter(e => frames.has(e.master) && frames.has(e.frame));
}

function checkMaster(doc: Doc, master: string) {
  assertOwnedDocumentWritable(doc);
  const frame = doc.items.find(i => i.id === master);
  if (!frame || frame.kind !== "frame" || frame.frameId || frame.groupId || frame.rotation || frame.hidden || !frame.opacity || frame.locked)
    throw new Error("请选择可编辑、未旋转的独立母稿画框。");
  if (doc.items.some(i => i.frameId === master && i.kind === "frame")) throw new Error("请先移出嵌套画框。");
  if (readOwnedVariants(doc).some(e => e.frame === master)) throw invalid();
  return frame;
}

async function fingerprint(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(text)));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

/** Only on a freshly composed draft. No heuristic reflow of a designer's existing frames. */
export async function composeMasterChannels(draft: ReturnType<typeof composeMaster>, sourceId: string,
    copy: MasterCopy, workspace: string, measure: MasterMeasure, sizes: readonly VariantSize[] = variantKeys) {
  if (!sizes.length || sizes.length !== new Set(sizes).size || sizes.some(size => !variantKeys.includes(size))) throw invalid();
  const { frameId: master } = draft;
  let { doc } = draft;
  checkMaster(doc, master);
  const entries = readOwnedVariants(doc);
  const textsIn = (frame: string) => doc.items.filter(i => i.frameId === frame && i.kind === "text");
  const originals = textsIn(master);
  const baseline = await Promise.all(originals.map(i => fingerprint(i.text!)));
  for (const size of sizes) {
    const { frameId: frame, doc: next } = composeMaster(doc, sourceId,
      size === "square" ? "square" : size === "portrait" ? "poster" : "editorial",
      copy, workspace, measure, size === "landscape");
    doc = next;
    const targets = textsIn(frame);
    if (targets.length !== originals.length || targets.some((t, i) => t.text !== originals[i]!.text)) throw invalid();
    entries.push({ master, frame, size, texts: targets.map((t, i) => ({
      from: originals[i]!.id, to: t.id, baseline: baseline[i]!,
    })) });
  }
  return { ...draft, doc: commit(doc, entries, doc.items) };
}

export type VariantAlignment = "start" | "center" | "end";
export function fitVariant(source: Pick<Item, "w" | "h">, size: VariantSize, align: VariantAlignment) {
  if (!["start", "center", "end"].includes(align)) throw new Error("请选择画面位置。");
  const { w, h } = variantSizes[size];
  const scale = Math.min(w / source.w, h / source.h);
  const fraction = align === "start" ? 0 : align === "end" ? 1 : .5;
  return { scale, left: (w - source.w * scale) * fraction, top: (h - source.h * scale) * fraction };
}

export async function createOwnedVariants(doc: Doc, master: string, sizes: readonly VariantSize[], align: VariantAlignment = "center"): Promise<Doc> {
  const source = checkMaster(doc, master), entries = readOwnedVariants(doc);
  if (!sizes.length || sizes.length > 3 || new Set(sizes).size !== sizes.length || sizes.some(k => !variantKeys.includes(k)
      || entries.some(e => e.master === master && e.size === k))) throw new Error("请选择尚未创建的尺寸。");
  const children = doc.items.filter(i => i.frameId === master && !i.hidden && i.opacity > 0);
  if (!children.length) throw new Error("画框内暂无可见对象。请把图文移入母稿画框。");
  if (children.length > 200 || children.filter(i => i.kind === "text").length > 80) throw new Error("一次最多适配 200 个可见对象，其中最多 80 个文字层。");
  const groups = new Map<string, number>();
  for (const child of children) {
    if (child.groupId) groups.set(child.groupId, (groups.get(child.groupId) ?? 0) + 1);
    if (corners(child).some(p => p.x < source.x - .001 || p.y < source.y - .001 ||
        p.x > source.x + source.w + .001 || p.y > source.y + source.h + .001))
      throw new Error("有对象超出母稿，请先裁剪或移入画框，避免原先遮挡的内容露出。");
  }
  const hashes = new Map(await Promise.all(children.filter(i => i.kind === "text").map(async item =>
    [item.id, await fingerprint(item.text!)] as const)));
  const area = bounds(doc.items)!;
  let left = Math.ceil(area.x + area.w) + 96;
  const items = [...doc.items];
  for (const size of sizes) {
    const { w, h } = variantSizes[size];
    const fit = fitVariant(source, size, align);
    const x = left + fit.left, y = source.y + fit.top, scale = fit.scale;
    const frame = "shape:" + crypto.randomUUID();
    const groupIds = new Map<string, string>(), texts: OwnedVariant["texts"] = [];
    const stroke = (item: Item) => (item.strokeWidth ?? 2) * scale;
    items.push({ ...source, id: frame, x: left, w, h, strokeWidth: stroke(source) });
    for (const child of children) {
      const next: Item = { ...child, id: "shape:" + crypto.randomUUID(), frameId: frame,
        x: x + (child.x - source.x) * scale, y: y + (child.y - source.y) * scale,
        w: child.w * scale, h: child.h * scale };
      if (child.kind === "shape" || child.kind === "stroke") next.strokeWidth = stroke(child);
      if (child.points) next.points = child.points.map(p => ({ x: p.x * scale, y: p.y * scale }));
      if (child.groupId) {
        if (!groupIds.has(child.groupId)) groupIds.set(child.groupId, "group:" + crypto.randomUUID());
        next.groupId = groups.get(child.groupId)! > 1 ? groupIds.get(child.groupId) : undefined;
      }
      if (child.kind === "image") {
        delete next.imageNumber;
        next.sourceShapeId = child.id;
        if (child.crop) next.crop = { ...child.crop };
      }
      if (child.kind === "text") {
        next.fontSize = (child.fontSize ?? 24) * scale;
        if (child.letterSpacing !== undefined) next.letterSpacing = child.letterSpacing * scale;
        texts.push({ from: child.id, to: next.id, baseline: hashes.get(child.id)! });
      }
      items.push(next);
    }
    entries.push({ master, frame, size, texts });
    left += w + 96;
  }
  return commit(doc, entries, items);
}

export type VariantChange = { size: VariantSize; frame: string; target: string; before: string; after: string };
export type VariantPlan = { changes: VariantChange[]; skipped: number };
export function validVariantFrame(item: Item | undefined, size: VariantSize) {
  return item?.kind === "frame" && !item.frameId && !item.groupId && !item.hidden && item.opacity > 0 && item.rotation === 0
    && item.w === variantSizes[size].w && item.h === variantSizes[size].h;
}

export async function planVariantText(doc: Doc, master: string, frames: readonly string[]): Promise<VariantPlan> {
  checkMaster(doc, master);
  const entries = readOwnedVariants(doc).filter(e => e.master === master && frames.includes(e.frame));
  if (!entries.length || entries.length !== frames.length) throw invalid();
  const byId = new Map(doc.items.map(i => [i.id, i])), flags = getSceneFlags(doc.items);
  const editable = (item: Item | undefined, frame: string) => item?.kind === "text" && item.frameId === frame &&
    item.opacity > 0 && !flags.get(item.id)?.locked && !flags.get(item.id)?.hidden;
  const result: VariantPlan = { changes: [], skipped: 0 };
  for (const entry of entries) {
    for (const t of entry.texts) {
      const from = byId.get(t.from), to = byId.get(t.to);
      if (!validVariantFrame(byId.get(entry.frame), entry.size) || !editable(from, master) || !editable(to, entry.frame) ||
          !from?.text?.trim() || !to?.text?.trim() || await fingerprint(to.text) !== t.baseline) {
        result.skipped++; continue;
      }
      if (from.text !== to.text) result.changes.push({ frame: entry.frame, size: entry.size, target: t.to, before: to.text, after: from.text });
    }
  }
  return result;
}

/** Only exact changes shown and checked by the user may be applied. Recheck all links before mutation. */
export async function syncVariantText(doc: Doc, master: string, confirmed: readonly VariantChange[]): Promise<Doc> {
  const targets = new Set(confirmed.map(c => c.target));
  if (!confirmed.length || targets.size !== confirmed.length) throw invalid();
  const plan = await planVariantText(doc, master, [...new Set(confirmed.map(c => c.frame))]);
  const updates = new Map<string, { text: string; baseline: string }>();
  for (const c of confirmed) {
    const allowed = plan.changes.find(d => d.frame === c.frame && d.target === c.target && d.size === c.size && d.before === c.before && d.after === c.after);
    if (!allowed) throw new Error("画框或文案已变化，请重新核对。");
    updates.set(c.target, { text: allowed.after, baseline: await fingerprint(allowed.after) });
  }
  const entries = readOwnedVariants(doc);
  for (const entry of entries) for (const t of entry.texts) {
    const update = updates.get(t.to);
    if (update) t.baseline = update.baseline;
  }
  return commit(doc, entries, doc.items.map(i => updates.has(i.id) ? { ...i, text: updates.get(i.id)!.text } : i));
}
