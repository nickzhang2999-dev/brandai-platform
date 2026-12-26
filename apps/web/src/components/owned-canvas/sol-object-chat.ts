import { SolCanvasTaskId, type SolCanvasTaskView } from "@brandai/contracts";
import { SOL_CANVAS_OUTPUT_ERRORS as output } from "../../lib/sol-canvas-output-errors";
import { isImageEditRequest } from "./sol-image-handoff";

// Old tasks stored the model's repair instruction as their public error.
// An execution or a checkpoint still takes precedence over that old message.
export function canvasFailure(row: SolCanvasTaskView): { message: string; imageEdit?: boolean } | undefined {
  const { error } = row;
  if (!error) return;
  if (row.status === "FAILED" && error === output.skillScope && !row.execution && !row.preview && !row.recoverablePreviewId &&
      row.visualReceipt?.state === "result_unqualified" && row.visual?.scope === row.visualReceipt.scope &&
      row.visual.revision === row.revision && row.visualReceipt.inputSha256 === row.visual.renderSha256)
    return { message: output.incompleteVisual };
  if (error === output.legacyPreview || error === output.previewFormat || error === output.previewMismatch ||
      error === output.observation || error === output.imageEdit) {
    if (row.execution) return;
    if (row.preview || row.recoverablePreviewId) return { message: "这次回复未能核对，已保留预演。" };
    if (row.message && isImageEditRequest(row.message)) return { message: output.imageEdit, imageEdit: true };
    if (error === output.legacyPreview) return { message: "这次没有得到可核对的预演，画布未修改。" };
  }
  const last = row.activity?.recent.at(-1);
  if (error === "会话进程未正常结束" && last?.action === "query_objects" && last.result === "interrupted" &&
      !row.execution && !row.visualReceipt && !row.visual) {
    return { message: "查找画布对象时中断了。这次没有读取图片内容，也没有保存修改。可以重新编辑原问题，确认看图范围后再发送。" };
  }
  return { message: error };
}

// Only display text survives a turn. No older preview, approval, inspection
// or selected target can be replayed from the conversation timeline.
export function canvasTranscript(row: SolCanvasTaskView) {
  return {
    id: row.id,
    parentTaskId: row.parentTaskId,
    message: row.message,
    reply: row.execution
      ? "已回读版本 " + row.execution.revision + " · " + row.execution.objects.length + " 个对象"
      : canvasFailure(row)?.message || row.question || row.recommendation,
  };
}
export type CanvasTurn = ReturnType<typeof canvasTranscript>;

export function previousTaskId(first: {parentTaskId?:string} | undefined, seen: readonly string[]) {
  const id = first?.parentTaskId;
  return id && SolCanvasTaskId.safeParse(id).success && !seen.includes(id) ? id : undefined;
}

export function canvasReceiptJournal(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  scope: { userId: string; workspaceId: string; projectId: string }) {
  // Session only, scoped by the actual viewer. Never cache messages, assets,
  // operation parameters or consent here. The server owns every receipt.
  const key = "sol.canvas.sent.v1:" + JSON.stringify([scope.userId, scope.workspaceId, scope.projectId]);
  const read = () => storage.getItem(key) || undefined;
  return {
    read,
    remember(id: string) {
      if (read()) throw new Error("请先核对上一条画布请求。");
      storage.setItem(key, id);
    },
    confirm(id: string) {
      if (read() === id) storage.removeItem(key);
    },
  };
}
