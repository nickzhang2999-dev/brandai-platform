import { gzipSync } from "node:zlib";
import { EDITOR_DOCUMENT_PREFIX, type StudioConversationReference } from "@brandai/contracts";
import { ApiException } from "./api";
import { readEditorDocument } from "./editor-document-codec";

/** Freeze only referenced shapes, their ancestor graph and an exact output
 * frame. Chat history must not duplicate every stroke in a 32 MiB document. */
export function freezeStudioConversationCanvas(canvas: string, references: StudioConversationReference[], outputFrameId?: string) {
  const requested = [...references.flatMap(ref => ref.shapeId ? [ref.shapeId] : []), ...(outputFrameId ? [outputFrameId] : [])];
  if (!requested.length) return "";
  const document = readEditorDocument(canvas);
  const retained: Record<string, unknown> = {};
  for (const id of requested) {
    let current: string | undefined = id; const path = new Set<string>();
    for (let depth = 0; current; depth++) {
      if (depth > 80 || path.has(current)) throw new ApiException(422, "引用图片的容器关系无效，请重新保存画布。");
      path.add(current);
      const shape: unknown = document.store[current];
      if (!shape || typeof shape !== "object" || !("id" in shape) || shape.id !== current) throw new ApiException(422, "引用图片所在的画布记录已失效。");
      retained[current] = shape;
      current = "parentId" in shape && typeof shape.parentId === "string" ? shape.parentId : undefined;
    }
  }
  const raw = JSON.stringify({ tldrawSnapshot: { document: { schema: document.schema, store: retained } } });
  if (Buffer.byteLength(raw) > 4 * 1024 * 1024) throw new ApiException(422, "本次引用快照过大，请整理图片内容后再发送。");
  const compressed = gzipSync(raw);
  if (compressed.length > 1024 * 1024) throw new ApiException(422, "本次引用快照过大，请减少参与图片后再发送。");
  return EDITOR_DOCUMENT_PREFIX + compressed.toString("base64");
}
