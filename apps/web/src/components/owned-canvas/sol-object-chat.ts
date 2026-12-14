import { SolCanvasTaskId, type SolCanvasTaskView } from "@brandai/contracts";

// Only display text survives a turn. No older preview, approval, inspection
// or selected target can be replayed from the conversation timeline.
export function canvasTranscript(row: SolCanvasTaskView) {
  return {
    id: row.id,
    parentTaskId: row.parentTaskId,
    message: row.message,
    reply: row.execution
      ? "已回读版本 " + row.execution.revision + " · " + row.execution.objects.length + " 个对象"
      : row.error || row.question || row.recommendation,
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
