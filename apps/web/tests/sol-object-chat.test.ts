import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { canvasReceiptJournal, canvasTranscript, previousTaskId } from "../src/components/owned-canvas/sol-object-chat";

it("keeps only the original receipt number, scoped to one viewer, workspace and project", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => { data.delete(key); },
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
  const scope = { userId: "A", workspaceId: "W", projectId: "P" };
  const initial = canvasReceiptJournal(storage, scope);
  const id = randomUUID();
  initial.remember(id);
  expect(Array.from(data.values())).toEqual([id]);
  const reopened = canvasReceiptJournal(storage, scope);
  expect(() => reopened.remember(randomUUID())).toThrow();
  for (const key of Object.keys(scope)) {
    expect(canvasReceiptJournal(storage, { ...scope, [key]: "different" }).read()).toBeUndefined();
  }
  reopened.confirm(randomUUID());
  expect(reopened.read()).toBe(id);
  reopened.confirm(id);
  expect(data.size).toBe(0);
});

it("keeps old turns inert and stops lookups at a brief, malformed ID or repeated ancestor", () => {
  const parentTaskId = "sco_" + "1".repeat(64), id = "sco_" + "2".repeat(64);
  const turn = canvasTranscript({
    id, parentTaskId, status: "SUCCEEDED", revision: 8, error: null,
    message: "调整第二个标题", recommendation: "已准备好修改。",
    mutationId: randomUUID(), candidateId: "shape:title",
    preview: { previewId: randomUUID(), operations: [], changes: [] },
    execution: { revision: 9, objects: [] },
  });
  expect(turn).toEqual({ id, parentTaskId, message: "调整第二个标题", reply: "已回读版本 9 · 0 个对象" });
  expect(previousTaskId(turn, [id])).toBe(parentTaskId);
  expect(previousTaskId(turn, [id, parentTaskId])).toBeUndefined();
  expect(previousTaskId({ parentTaskId: "spb_" + "1".repeat(64) }, [])).toBeUndefined();
  expect(previousTaskId({ parentTaskId: "../wrong" }, [])).toBeUndefined();
});
