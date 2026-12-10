import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { SolCanvasTaskApproval, SolCanvasTaskRequest, SolCanvasTaskView } from "@brandai/contracts";

const workspaceId = "fixture-brand", projectId = "fixture-complex-canvas", userId = "fixture-designer";
const endpoint = "/api/workspaces/" + workspaceId + "/projects/" + projectId + "/sol-poster-brief";
const scope = { revision: 7, selectedIds: ["shape:heading", "shape:product"], frameId: "shape:display" };
const task = { id: "sco_" + "1".repeat(64), status: "PENDING" as const, revision: scope.revision, error: null };
const bounds = { parentId: "shape:display", x: 20, y: 40, width: 500, height: 200, degrees: 0, opacity: 1 };
const heading = { ...bounds, id: "shape:heading", kind: "text", label: "设计验收", text: "设计验收" };
const product = { ...bounds, id: "shape:product", kind: "image", label: "瓶装饮品" };
const revisedHeading = { ...heading, text: "夏日随行", label: "夏日随行" };
const revisedProduct = { ...product, x: 160, opacity: 0.85 };
const preview = {
  previewId: randomUUID(),
  operations: [
    { id: heading.id, action: "text", value: revisedHeading.text },
    { id: product.id, action: "move", dx: 140, dy: 0 },
    { id: product.id, action: "opacity", value: revisedProduct.opacity },
  ],
  changes: [
    { before: heading, after: revisedHeading },
    { before: product, after: revisedProduct },
  ],
};
const plan = SolCanvasTaskView.parse({ ...task, status: "SUCCEEDED", recommendation: "同一画框内更新标题和瓶装饮品。", preview });
const executed = SolCanvasTaskView.parse({
  ...plan, execution: { revision: 8, objects: [revisedHeading, revisedProduct] },
});

it.skipIf(!process.env.TEST_CHROME)("recovers an accepted mixed selection after a lost reply, blocks stale approval, and rereads the saved revision", async () => {
  let mutationId: string | undefined, saved = false, approvals = 0;
  const message = "把标题改成夏日随行，将瓶子右移并设为85%不透明度";
  await require("./sol-panel-browser.cjs")({
    workspaceId, projectId, userId, scope, endpoint, objectPanel: true,
    handler: async (request: Request) => {
      if (request.method === "GET") return Response.json(mutationId ? { ...(saved ? executed : plan), mutationId } : null);
      const body = await request.json();
      if (body.action === "plan-objects") {
        const accepted = SolCanvasTaskRequest.parse(body);
        expect(accepted).toMatchObject({
          revision: 7, selectedIds: scope.selectedIds, message, inspect: { frameId: scope.frameId },
        });
        expect(mutationId).toBeUndefined();
        mutationId = accepted.mutationId;
        return Response.json({ error: "服务响应已中断，请回读原任务。" }, { status: 503 });
      }
      expect(SolCanvasTaskApproval.parse(body)).toEqual({ action: "approve-objects", id: task.id, previewId: preview.previewId });
      expect(saved).toBe(false);
      saved = true;
      approvals++;
      return Response.json(executed);
    },
    exercise: async (page: Page, requests: Array<{ action: string }>) => {
      await page.getByText("已选 2 个对象").waitFor();
      await page.getByLabel("画布设计要求").fill(message);
      await page.getByLabel("允许一次所选画框视觉审稿").check();
      await page.getByRole("button", { name: "准备画布操作" }).click();
      await page.getByRole("alert").getByText("服务响应已中断，请回读原任务。").waitFor();
      expect(await page.getByRole("button", { name: "重试原提交" }).isEnabled()).toBe(true);
      await page.getByRole("button", { name: "读取任务" }).click();
      const affected = page.getByRole("region", { name: "预演影响对象" });
      await affected.getByText("设计验收 · shape:heading").waitFor();
      await affected.getByText(/文字\s+设计验收 → 夏日随行/).waitFor();
      await affected.getByText(/横坐标\s+20 → 160/).waitFor();
      await affected.getByText(/不透明度\s+100% → 85%/).waitFor();
      expect(await page.getByLabel("画布设计要求").inputValue()).toBe("");
      expect(requests.map(r => r.action)).toEqual(["plan-objects"]);

      const approve = page.getByRole("button", { name: "确认并保存 2 个对象" });
      await page.evaluate(() => (window as Window & { reviseFixture: (rev: number) => void }).reviseFixture(9));
      await page.getByText("画布版本已更新，请重新预演。").waitFor();
      expect(await approve.isDisabled()).toBe(true);
      expect(approvals).toBe(0);

      await page.reload();
      await approve.click();
      await page.getByText("已回读版本 8 · 2 个对象").waitFor();
      await page.waitForFunction(() => (window as Window & { refreshedFixture?: number }).refreshedFixture === 8);
      await page.getByRole("region", { name: "已保存对象" }).getByText("夏日随行 · shape:heading").waitFor();
      await page.reload();
      await page.getByText("已回读版本 8 · 2 个对象").waitFor();
      expect(await approve.count()).toBe(0);
      expect(requests.map(r => r.action)).toEqual(["plan-objects", "approve-objects"]);
      expect(approvals).toBe(1);
    },
  });
}, 30_000);
