import { getSceneFlags } from "./owned-canvas-operations";
import type { OwnedCanvasDocument, OwnedCanvasItem } from "./owned-canvas-model";

export function solDetailFrameId(briefId: string) {
  return "shape:sol_detail_" + briefId;
}

export function detailPartId(frameId: string, part: "title" | "image", index: number) {
  return `${frameId}_${part}_${index}`;
}

/** Only a title belonging to this placed module can be changed through its image. */
export function editableModuleTitle(doc: OwnedCanvasDocument, image: OwnedCanvasItem) {
  const frameId = image.frameId;
  const placed = doc.source.novartSolDetailPages;
  if (!frameId || !Array.isArray(placed) || !placed.some(id => typeof id === "string" && solDetailFrameId(id) === frameId)) return;
  const index = [0, 1, 2].find(i => detailPartId(frameId, "image", i) === image.id);
  if (index === undefined || !doc.items.some(item => item.kind === "frame" && item.id === frameId)) return;
  const title = doc.items.find(item => item.id === detailPartId(frameId, "title", index) && item.kind === "text" && item.frameId === frameId);
  if (title) {
    const flags = getSceneFlags(doc.items).get(title.id);
    if (flags && !flags.locked && !flags.hidden) return title;
  }
}

export function selectedLayerFacts(doc: OwnedCanvasDocument, target: { shapeId: string; assetSha256: string }) {
  if (doc.warnings.length) return;
  const image = doc.items.find(item => item.id === target.shapeId && item.kind === "image" && item.assetSha256 === target.assetSha256);
  if (!image) return;
  const flags = getSceneFlags(doc.items).get(image.id);
  if (!flags || flags.hidden || flags.locked) return;
  const title = editableModuleTitle(doc, image);
  const degrees = image.rotation * 180 / Math.PI;
  return { angleDegrees: Math.round(((degrees % 360 + 540) % 360 - 180) * 100) / 100,
    opacity: image.opacity, flippedHorizontally: !!image.flipX,
    ...(title && { moduleTitle: { alignment: title.textAlign ?? "left" } }) };
}
