import type { StudioConversationDraftInput, StudioConversationReference } from "@brandai/contracts";
import { ownedImageName, type OwnedCanvasItem } from "../../lib/owned-canvas-model";
import { getSceneFlags } from "../../lib/owned-canvas-operations";
import { isSolImageLayer } from "./sol-layer-edit";
import { chooseOwnedConversationTarget } from "./owned-conversation-references";

export { isImageEditRequest } from "../../lib/sol-image-edit-intent";

/** Pinned references and a fresh canvas selection must agree. Never fall back
 * from an invalid explicit target to some other available image. */
export function imageEditTarget(items: OwnedCanvasItem[], ids: readonly string[], selected: readonly string[] = []) {
  if (ids.length > 1 || selected.length > 1 || (ids.length && selected.length && ids[0] !== selected[0])) return;
  const id = ids[0] ?? selected[0];
  const flags = getSceneFlags(items);
  const images = items.filter(item => {
    const state = flags.get(item.id);
    return item.kind === "image" && item.assetId && item.assetSha256 && !isSolImageLayer(item) &&
      state && !state.hidden && !state.locked;
  });
  if (!id) return images.length === 1 ? images[0] : undefined;
  return images.find(item => item.id === id);
}

/** Apply text and the matching persisted reference as one draft update.
 * Do not merge a second image or displace an unrelated unsent draft. */
export function imageEditDraft(
  current: Omit<StudioConversationDraftInput, "revision">, reference: StudioConversationReference,
  text: string, ownedTargetId: string | null,
) {
  if (!text.trim() || text.length > 4000) throw new Error("请保留 1 到 4000 字的修改要求，原文不会被截断。");
  // The image editor deliberately prioritizes a bound target over natural
  // language. A conflicting canvas name must not silently change the subject.
  const named = text.normalize("NFKC").matchAll(/图片\s*#?\s*(\d+)(?!\d|\s*(?:px|[×x:]\s*\d))/gi);
  for (const [, number] of named) {
    if (ownedImageName({ kind: "image", imageNumber: Number(number) }) !== reference.name)
      throw new Error("要求里的图片编号与当前原图不一致，请核对选图和文字后再继续。");
  }
  if (current.text.trim() && current.text.trim() !== text.trim() ||
      current.references.some(ref => ref.shapeId !== reference.shapeId || ref.assetId !== reference.assetId ||
        ref.assetSha256 !== reference.assetSha256 || ref.versionId !== reference.versionId) ||
      current.quickEditTargetId && current.quickEditTargetId !== reference.referenceId) {
    throw new Error("对话改图里已有其他草稿或图片，请先处理。两边的内容都已保留。");
  }
  const next = chooseOwnedConversationTarget(current, reference, ownedTargetId);
  return {
    draft: { ...current, text, references: next.references, quickEditTargetId: next.quickEditTargetId },
    ownedTargetId: next.ownedTargetId,
  };
}
