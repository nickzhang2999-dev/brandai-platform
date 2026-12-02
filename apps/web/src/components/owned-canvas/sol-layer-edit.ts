import type { SolPosterReceipt } from "@brandai/contracts";
import type { OwnedCanvasItem } from "../../lib/owned-canvas-model";
import type { GenerationTask } from "./owned-editor-api";

export function isSolImageLayer(item: OwnedCanvasItem) {
  return item.kind === "image" && (item.assetId?.startsWith("sdl_") || /^shape:layer-[a-f0-9]{64}-\d{1,2}$/.test(item.id));
}

export function matchesSolImageLayer(
  layer: NonNullable<SolPosterReceipt["layerEdit"]>,
  shapeId?: string,
  assetId?: string,
  sha?: string,
) {
  return shapeId === layer.shapeId && assetId === layer.assetId && sha === layer.assetSha256;
}

export function solLayerArchive(row: SolPosterReceipt, task: GenerationTask | undefined, workspaceId: string, projectId: string) {
  const layer = row.layerEdit;
  if (!layer || row.status !== "SUCCEEDED" || row.withdrawnAt || !task?.layerEdit?.alphaVerified ||
      task.mode !== "modify" || task.status !== "SUCCEEDED" || task.resultState !== "READY" ||
      task.projectId !== projectId || task.requestId !== row.editRequestId ||
      !matchesSolImageLayer(layer, row.target.shapeId, layer.assetId, row.target.assetSha256) ||
      !matchesSolImageLayer(layer, task.layerEdit.shapeId, task.layerEdit.assetId, task.layerEdit.assetSha256) ||
      task.layerEdit.width !== layer.width || task.layerEdit.height !== layer.height || task.results.length !== 1) return;

  const output = task.results[0];
  if (output?.mimeType === "image/png" && output.assetId !== layer.assetId &&
      output.width === layer.width && output.height === layer.height &&
      output.url === `/api/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(output.assetId)}/raw`) return output;
}
