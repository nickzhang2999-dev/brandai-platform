import { decodeOwnedCanvas } from "./owned-canvas-codec";
import { selectedLayerFacts } from "./sol-canvas-layer";

export async function savedLayerFacts(canvas: string, target: {shapeId: string; assetSha256: string}) {
  return selectedLayerFacts(await decodeOwnedCanvas(canvas), target);
}
