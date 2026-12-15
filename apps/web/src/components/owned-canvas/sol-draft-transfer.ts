import type { StudioConversationReference } from "@brandai/contracts";
import type { OwnedCanvasItem } from "../../lib/owned-canvas-model";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import type { DeskMode } from "./sol-desk-draft";
import { isSolImageLayer } from "./sol-layer-edit";

type Target = Pick<StudioConversationReference, "shapeId" | "assetId" | "assetSha256" | "versionId">;
type Source = Pick<OwnedCanvasItem, "id" | "kind" | "assetId" | "assetSha256" | "versionId">;
export type DeskTransfer = {scope: string; mode: DeskMode; text: string; revision?: number; source: Source[]};

// Only the text and subject can travel. Never copy a grant, approval, request,
// selected skill or execution history from another mode.
export function captureDraftSource(items: OwnedCanvasItem[], ids: string[], image: boolean, target?: Target): Source[] {
  const keys = image ? (target?.shapeId ? [target.shapeId] : []) : ids;
  if (!keys.length || keys.length > 32 || new Set(keys).size !== keys.length) return [];
  const source: Source[] = [];
  const flags = getSceneFlags(items);
  for (const key of keys) {
    const item = items.find(value => value.id === key);
    const effective = flags.get(key);
    if (!item || !effective || effective.hidden || effective.locked) return [];
    const { id, kind, assetId, assetSha256, versionId } = item;
    if (image && (!target || kind !== "image" || target.assetId !== assetId || target.assetSha256 !== assetSha256
      || versionId !== target.versionId)) return [];
    source.push({ id, kind, assetId, assetSha256, versionId });
  }
  return source;
}

export function carryDraftIds(transfer: DeskTransfer | undefined, scope: string, mode: DeskMode, revision: number | undefined,
  items: OwnedCanvasItem[], selected: string[]) {
  if (!transfer || !transfer.source.length || transfer.scope !== scope || transfer.mode !== mode
    || revision === undefined || transfer.revision !== revision) return [];
  const ids = transfer.source.map(item => item.id);
  if (mode !== "objects" && (ids.length !== 1 || transfer.source[0]!.kind !== "image"
    || selected.length !== 1 || selected[0] !== ids[0])) return [];
  const flags = getSceneFlags(items);
  for (const source of transfer.source) {
    const item = items.find(value => value.id === source.id);
    const effective = flags.get(source.id);
    if (!item || !effective || effective.hidden || effective.locked || item.kind !== source.kind || item.assetId !== source.assetId
      || item.assetSha256 !== source.assetSha256 || item.versionId !== source.versionId
      || mode === "image" && isSolImageLayer(item)) return [];
  }
  return ids;
}
