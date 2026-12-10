import { SolLayerChange, StudioGenerationView, type SolPosterReceipt } from "@brandai/contracts";
import { z } from "zod";
import { solDetailFrameId, detailPartId, editableModuleTitle, layoutFrame } from "../../lib/sol-canvas-layer";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import { assertOwnedDocumentWritable, validateOwnedCanvasItems, type OwnedCanvasItem, type OwnedCanvasDocument } from "../../lib/owned-canvas-model";

export const SolCanvasCommand = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("layer"),change:SolLayerChange}).strict(),
  z.object({kind:z.literal("detail"),modules:z.array(z.object({
    title:z.string().min(1).max(60),image:StudioGenerationView.innerType().shape.results.element
  }).strict()).min(1).max(3)}).strict(),
]);

export { solDetailFrameId, detailPartId } from "../../lib/sol-canvas-layer";

function isPlaced(doc: OwnedCanvasDocument, briefId: string) {
  const placed = doc.source.novartSolDetailPages;
  return Array.isArray(placed) && placed.includes(briefId);
}

/** The PNG renderer clips at the rotated frame, with both origins at the top left. */
function intersectsFrame(item: OwnedCanvasItem, frame: OwnedCanvasItem) {
  const frameCos = Math.cos(frame.rotation), frameSin = Math.sin(frame.rotation);
  const turn = item.rotation - frame.rotation;
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const dx = item.x - frame.x, dy = item.y - frame.y;
  const fw = frame.w / 2, fh = frame.h / 2, iw = item.w / 2, ih = item.h / 2;
  const x = dx * frameCos + dy * frameSin + iw * cos - ih * sin - fw;
  const y = -dx * frameSin + dy * frameCos + iw * sin + ih * cos - fh;
  const absCos = Math.abs(cos), absSin = Math.abs(sin);
  // The projections must overlap on both rectangles' axes. A shared edge
  // contributes no visible area, even when its coordinates have rounding noise.
  const epsilon = 1e-7;
  return Math.abs(x) < fw + iw * absCos + ih * absSin - epsilon &&
    Math.abs(y) < fh + iw * absSin + ih * absCos - epsilon &&
    Math.abs(x * cos + y * sin) < iw + fw * absCos + fh * absSin - epsilon &&
    Math.abs(-x * sin + y * cos) < ih + fw * absSin + fh * absCos - epsilon;
}

export type SolDetailPageCheck = { missing: string[]; blocked: string[] };

/** Use the confirmed module count, including the last module if its objects were deleted. */
export function checkSolDetailPage(doc: OwnedCanvasDocument | null, briefId: string, moduleCount: number): SolDetailPageCheck | null {
  if (!doc || !isPlaced(doc, briefId)) return null;
  const frameId = solDetailFrameId(briefId);
  const items = new Map(doc.items.map(item => [item.id, item]));
  const flags = getSceneFlags(doc.items);
  const frame = items.get(frameId);
  const visibleFrame = frame?.kind === "frame" && !flags.get(frameId)?.hidden ? frame : undefined;
  const missing: string[] = [], blocked: string[] = [];
  if (!frame) missing.push("详情页画框");
  else if (!visibleFrame) blocked.push(frame.kind === "frame" ? "详情页画框已隐藏" : "详情页画框被其他对象占用");

  for (let index = 0; index < moduleCount; index++) {
    for (const part of ["title", "image"] as const) {
      const label = `第 ${index + 1} 个模块${part === "title" ? "标题" : "图片"}`;
      const item = items.get(detailPartId(frameId, part, index));
      if (!item) {
        missing.push(label);
      } else if (item.kind !== (part === "title" ? "text" : "image")) {
        blocked.push(`${label}被其他对象占用`);
      } else if (visibleFrame) {
        if (flags.get(item.id)?.hidden || item.opacity === 0) {
          blocked.push(`${label}已隐藏`);
          continue;
        }
        let ancestor = item.frameId;
        while (ancestor && ancestor !== frameId) ancestor = items.get(ancestor)?.frameId;
        if (ancestor !== frameId || !intersectsFrame(item, visibleFrame)) blocked.push(`${label}在详情页画框外`);
      }
    }
  }
  return { missing, blocked };
}

export function solDetailPageIssueText(check: SolDetailPageCheck) {
  return [...check.missing.map(name => `缺少${name}`), ...check.blocked].join("、");
}

export function placeSolDesign(doc:OwnedCanvasDocument, workspaceId:string, row:Pick<SolPosterReceipt,"id"|"target">, command:z.infer<typeof SolCanvasCommand>) {
  assertOwnedDocumentWritable(doc);
  const target=doc.items.find(item=>item.id===row.target.shapeId);
  if(target?.kind!=="image" || target.assetSha256!==row.target.assetSha256)throw new Error("所选作品已变化，请重新选择。");
  if(command.kind==="layer"){
    const flags=getSceneFlags(doc.items).get(target.id);
    if(!flags || flags.hidden || flags.locked)throw new Error("请先显示并解锁所选图层。");
    const change = command.change;
    if (change.kind === "module-title-align" || change.kind === "module-title-text") {
      const title = editableModuleTitle(doc, target);
      if (!title) throw new Error("这张图没有可编辑的配套模块标题。");
      const current = change.kind === "module-title-text" ? title.text : title.textAlign ?? "left";
      if (current === change.value) return doc;
      const updated = change.kind === "module-title-text" ? { ...title, text: change.value } : { ...title, textAlign: change.value };
      const items = doc.items.map(item => item === title ? updated : item);
      validateOwnedCanvasItems(items);
      return { ...doc, items };
    }
    let replacement: OwnedCanvasItem;
    if (change.kind === "frame-layout") {
      const frame = layoutFrame(doc,target);
      if (!frame) throw new Error("请选择未旋转画框中的独立正向图片。");
      const w = frame.w * change.width, h = w * target.h / target.w;
      if (w < 1 || h < 1 || change.left + change.width > 1 + 1e-9 || change.top + h/frame.h > 1 + 1e-9)
        throw new Error("图片会超出画框或小于一个像素，请调整排版。");
      const x = frame.x + frame.w * change.left, y = frame.y + frame.h * change.top;
      if (x === target.x && y === target.y && w === target.w && Math.abs(h-target.h) < 1e-9) return doc;
      replacement = { ...target, x, y, w, h };
    } else if (change.kind === "rotation") {
      const rotation = change.value * Math.PI / 180;
      if (target.rotation === rotation) return doc;
      // The canvas rotates around the top left. Keep the visual centre fixed.
      const cosDiff = Math.cos(target.rotation) - Math.cos(rotation);
      const sinDiff = Math.sin(target.rotation) - Math.sin(rotation);
      replacement = { ...target, rotation,
        x: target.x + (target.w * cosDiff - target.h * sinDiff) / 2,
        y: target.y + (target.w * sinDiff + target.h * cosDiff) / 2 };
    } else {
      replacement = change.kind === "opacity" ? { ...target, opacity: change.value } : { ...target, flipX: change.value };
    }
    const items=doc.items.map(item=>item===target?replacement:item);
    validateOwnedCanvasItems(items);
    return {...doc,items};
  }
  const frameId = solDetailFrameId(row.id);
  const existing = doc.items.find(item => item.id === frameId);
  if (existing && existing.kind !== "frame") throw new Error("详情页画框已被其他对象占用。");
  const width = 720, padding = 24, frameWidth = width + padding * 2;
  let top = padding;
  const base = { rotation: 0, opacity: 1, parentId: doc.pageId, frameId };
  const blocks: OwnedCanvasItem[] = [];
  command.modules.forEach(({ title, image }, index) => {
    if (image.url !== "/api/workspaces/" + encodeURIComponent(workspaceId) + "/assets/" + encodeURIComponent(image.assetId) + "/raw")
      throw new Error("模块图片与当前品牌不匹配。");
    blocks.push({ ...base, kind: "text", id: detailPartId(frameId, "title", index), x: padding, y: top, w: width, h: 60, fontSize: 26, text: title, fill: "#171717" });
    top += 68;
    const height = width * image.height / image.width;
    blocks.push({ ...base, kind: "image", id: detailPartId(frameId, "image", index), x: padding, y: top, w: width, h: height,
      url: image.url, assetId: image.assetId, assetSha256: image.assetSha256, versionId: image.versionId });
    top += height + padding;
  });
  const ids = new Set(doc.items.map(item => item.id));
  const absent = blocks.filter(block => !ids.has(block.id));
  const placed = isPlaced(doc, row.id);
  if (existing && absent.length === 0 && placed) return doc;
  if (existing && absent.length && getSceneFlags(doc.items).get(frameId)?.locked) throw new Error("请先解锁详情页画框，再补回模块。");
  const frame: OwnedCanvasItem = existing ?? {
    ...base, kind: "frame", id: frameId, frameId: undefined,
    x: doc.items.reduce((x, item) => Math.max(x, item.x + item.w), 0) + 80, y: 0,
    w: frameWidth, h: top, text: "商品详情页", fill: "#ffffff",
  };
  const scale = Math.min(1, frame.w / frameWidth, frame.h / top);
  const cos = Math.cos(frame.rotation), sin = Math.sin(frame.rotation);
  const restored = absent.map(block => ({
    ...block,
    x: frame.x + scale * (block.x * cos - block.y * sin),
    y: frame.y + scale * (block.x * sin + block.y * cos),
    w: block.w * scale, h: block.h * scale, rotation: frame.rotation,
    ...(block.fontSize && { fontSize: Math.max(1, block.fontSize * scale) }),
  }));
  const frameIndex = existing ? doc.items.indexOf(existing) + 1 : doc.items.length;
  const items = [...doc.items.slice(0, frameIndex), ...(existing ? [] : [frame]), ...restored, ...doc.items.slice(frameIndex)];
  validateOwnedCanvasItems(items);
  const previous = doc.source.novartSolDetailPages;
  const source = placed ? doc.source : { ...doc.source, novartSolDetailPages: [...(Array.isArray(previous) ? previous : []), row.id] };
  return { ...doc, items, source };
}
