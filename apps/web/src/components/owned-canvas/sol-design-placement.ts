import { SolDetailLayoutCommand, SolDetailLayoutMode, SolLayerChange, StudioGenerationView, type SolLayerOperation, type SolPosterReceipt } from "@brandai/contracts";
import { z } from "zod";
import { solDetailFrameId, detailPartId, editableModuleTitle, layoutFrame } from "../../lib/sol-canvas-layer";
import { alignItems, distributeItems, duplicateItems, groupItems, reorderItems, getSceneFlags } from "../../lib/owned-canvas-operations";
import { assertOwnedDocumentWritable, validateOwnedCanvasItems, type OwnedCanvasItem, type OwnedCanvasDocument } from "../../lib/owned-canvas-model";

export const SolCanvasCommand = z.discriminatedUnion("kind", [
  SolDetailLayoutCommand,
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

type TitleChange = Extract<SolLayerOperation, {kind:`module-title-${string}`}>;
const titleFields = {
  "module-title-align":"textAlign", "module-title-text":"text", "module-title-size":"fontSize",
  "module-title-weight":"fontWeight", "module-title-style":"fontStyle", "module-title-family":"fontFamily",
  "module-title-color":"fill", "module-title-line-height":"lineHeight", "module-title-letter-spacing":"letterSpacing",
} as const satisfies Record<TitleChange["kind"], keyof OwnedCanvasItem>;

function isTitleChange(change:SolLayerOperation):change is TitleChange {
  return Object.hasOwn(titleFields, change.kind);
}

function applyLayerOperation(doc:OwnedCanvasDocument, targetId:string, receiptId:string, change:SolLayerOperation):OwnedCanvasDocument {
  const target = doc.items.find(item => item.id === targetId)!;
  const flags = getSceneFlags(doc.items).get(targetId);
  if (!flags || flags.hidden || flags.locked || target.groupId) throw new Error("请选择单独显示且已解锁的图层。");
  if (change.kind === "layer-duplicate") {
    const id = "shape:sol_duplicate_" + receiptId;
    const previous = doc.items.find(item => item.id === id);
    if (previous) {
      if (previous.sourceShapeId === target.id && previous.assetId === target.assetId && previous.assetSha256 === target.assetSha256) return doc;
      throw new Error("副本位置已被其他对象占用。");
    }
    const {items,selectedIds} = duplicateItems(doc.items,[target.id],{x:change.dx,y:change.dy});
    if (selectedIds.length !== 1) throw new Error("只能复制当前选中的图片。");
    const copy = items.find(item => item.id === selectedIds[0])!;
    if (target.frameId) {
      const frame = layoutFrame(doc,target);
      if (!frame || copy.x < frame.x || copy.y < frame.y || copy.x+copy.w > frame.x+frame.w || copy.y+copy.h > frame.y+frame.h)
        throw new Error("复制后图片会超出画框或无法核准位置。");
    }
    return {...doc,items:[...doc.items,{...copy,id}]};
  }
  if (change.kind === "module-stack" || change.kind === "module-group") {
    const title = editableModuleTitle(doc,target);
    if (!title) throw new Error("请选择带独立标题的已归档模块图片。");
    if (change.kind === "module-group") {
      const grouped = groupItems(doc.items,[title.id,target.id]);
      if (!grouped.groupId || grouped.selectedIds.length !== 2) throw new Error("无法单独组合标题和图片。");
      return {...doc,items:grouped.items};
    }
    const a = doc.items.indexOf(title), b = doc.items.indexOf(target);
    const front = change.value === "title-front" ? title : target;
    if (doc.items[Math.max(a,b)] === front) return doc;
    if (Math.abs(a-b) !== 1) throw new Error("标题与图片之间还有其他对象，请在图层面板中确认层级。");
    return {...doc,items:reorderItems(doc.items,[front.id],"forward")};
  }
  if (isTitleChange(change)) {
    const title = editableModuleTitle(doc, target);
    if (!title) throw new Error("这张图没有可编辑的配套模块标题。");
    const key = titleFields[change.kind];
    if (title[key] === change.value || (key === "textAlign" && !title.textAlign && change.value === "left")) return doc;
    return {...doc,items:doc.items.map(item => item === title ? {...title,[key]:change.value} : item)};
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
  } else if (change.kind === "crop") {
    const {x,y,w,h} = change;
    const current = target.crop ?? {x:0,y:0,w:1,h:1};
    if (current.x === x && current.y === y && current.w === w && current.h === h) return doc;
    replacement = {...target, crop: x === 0 && y === 0 && w === 1 && h === 1 ? undefined : {x,y,w,h}};
  } else if (change.kind === "layer-lock") {
    replacement = {...target,locked:true};
  } else {
    if ((change.kind === "opacity" ? target.opacity : !!target.flipX) === change.value) return doc;
    replacement = change.kind === "opacity" ? { ...target, opacity: change.value } : { ...target, flipX: change.value };
  }
  return {...doc,items:doc.items.map(item => item === target ? replacement : item)};
}

/** Move each checked title and its own archived image together, using the editor's
 * native alignment math. The temporary grouping never enters the saved document. */
function detailLayoutInputs(doc:OwnedCanvasDocument, workspaceId:string, briefId:string, command:SolDetailLayoutCommand) {
  const {layout,modules} = SolDetailLayoutCommand.parse(command);
  const frameId = solDetailFrameId(briefId);
  const byId = new Map(doc.items.map(item => [item.id,item]));
  const flags = getSceneFlags(doc.items);
  const editable = (item:OwnedCanvasItem) => !flags.get(item.id)?.hidden && !flags.get(item.id)?.locked &&
    !item.groupId && item.rotation === 0 && item.opacity > 0;
  const frame = byId.get(frameId);
  if (!isPlaced(doc,briefId) || frame?.kind !== "frame" || frame.frameId || !editable(frame))
    throw new Error("详情页画框不可排版，请检查归属、锁定和旋转状态。");
  if (layout.indices.length !== modules.length || modules.some((mod,i) => mod.index !== layout.indices[i]))
    throw new Error("请选择与归档一致的详情页模块。");
  const inside = (item:OwnedCanvasItem) => item.x >= frame.x-1e-7 && item.y >= frame.y-1e-7 &&
    item.x+item.w <= frame.x+frame.w+1e-7 && item.y+item.h <= frame.y+frame.h+1e-7;
  const units = modules.flatMap(({index,assetId,assetSha256,versionId}) => {
    const title = byId.get(detailPartId(frameId,"title",index)), image = byId.get(detailPartId(frameId,"image",index));
    if (title?.kind !== "text" || image?.kind !== "image" || image.assetId !== assetId ||
      image.assetSha256 !== assetSha256 || image.versionId !== versionId ||
      image.url !== "/api/workspaces/"+encodeURIComponent(workspaceId)+"/assets/"+encodeURIComponent(assetId)+"/raw")
      throw new Error(`第 ${index+1} 个模块的标题或原配图已变化，请重新核对归档。`);
    return [title,image].map(item => {
      if (item.frameId !== frameId || !editable(item) || !inside(item))
        throw new Error(`第 ${index+1} 个模块存在受保护、旋转或超出画框的对象。`);
      return {...item,frameId:undefined,groupId:"group:module_"+index};
    });
  });
  return {units,inside,flags,frameId,frame};
}

export function observeDetailLayout(doc:OwnedCanvasDocument,workspaceId:string,briefId:string,command:SolDetailLayoutCommand) {
  assertOwnedDocumentWritable(doc);
  const {units,frame} = detailLayoutInputs(doc,workspaceId,briefId,command);
  const modes = SolDetailLayoutMode.options.filter(mode => {
    try {
      arrangeDetailModules(doc,workspaceId,briefId,{...command,layout:{...command.layout,mode}});
      return true;
    } catch { return false; }
  });
  return {modes,frame:{width:frame.w,height:frame.h},members:units.map((item,i)=>({
    module:command.modules[Math.floor(i/2)]!.index+1,part:item.kind,x:item.x-frame.x,y:item.y-frame.y,w:item.w,h:item.h,
  }))};
}

function arrangeDetailModules(doc:OwnedCanvasDocument,workspaceId:string,briefId:string,command:SolDetailLayoutCommand) {
  const {units,inside,flags,frameId} = detailLayoutInputs(doc,workspaceId,briefId,command);
  const {layout} = command;
  const ids = units.map(item => item.id);
  const arranged = layout.mode === "distribute-vertical" ? distributeItems(units,ids,"vertical") :
    alignItems(units,ids,layout.mode === "align-left" ? "left" : layout.mode === "align-right" ? "right" : "center");
  const positions = new Map(arranged.map(item => [item.id,item]));
  const moved = doc.items.filter(item => {
    const next = positions.get(item.id);
    return next && (Math.abs(next.x-item.x) > 1e-7 || Math.abs(next.y-item.y) > 1e-7);
  });
  if (!moved.length) return doc;
  for (const item of moved) {
    const next = positions.get(item.id)!;
    if (!inside(next)) throw new Error("排版后有对象超出详情页画框。");
    for (const other of doc.items) {
      if (other.id === frameId || flags.get(other.id)?.hidden || !other.opacity) continue;
      const neighbour = positions.get(other.id);
      if (neighbour?.groupId === next.groupId) continue;
      if (intersectsFrame(neighbour ?? other,next)) throw new Error("排版后与其他对象重叠，请调整选区或预留空间。");
    }
  }
  const items = doc.items.map(item => {
    const next = positions.get(item.id);
    return next && (next.x !== item.x || next.y !== item.y) ? {...item,x:next.x,y:next.y} : item;
  });
  validateOwnedCanvasItems(items);
  return {...doc,items};
}

export function placeSolDesign(doc:OwnedCanvasDocument, workspaceId:string, row:Pick<SolPosterReceipt,"id"|"target">, command:z.infer<typeof SolCanvasCommand>) {
  assertOwnedDocumentWritable(doc);
  const target=doc.items.find(item=>item.id===row.target.shapeId);
  if(target?.kind!=="image" || target.assetSha256!==row.target.assetSha256)throw new Error("所选作品已变化，请重新选择。");
  if (command.kind === "detail-layout") return arrangeDetailModules(doc,workspaceId,row.id,command);
  if (command.kind === "layer") {
    const proposal = SolLayerChange.parse(command.change);
    const changes = proposal.kind === "batch" ? proposal.changes : [proposal];
    const next = changes.reduce((snapshot, change) => applyLayerOperation(snapshot, target.id, row.id, change), doc);
    validateOwnedCanvasItems(next.items);
    return next;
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
