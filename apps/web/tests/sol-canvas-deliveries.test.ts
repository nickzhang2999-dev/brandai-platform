import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SOL_QUEUED_IMAGE_CANCELLED, SolPosterReceipt, StudioGenerationView } from "@brandai/contracts";
import { SolCanvasDeliveries } from "../src/components/owned-canvas/SolCanvasDeliveries";
import type { GenerationTask } from "../src/components/owned-canvas/owned-editor-api";

const at = "2026-12-12T00:00:00.000Z";
const first = "sgr_" + "1".repeat(32), second = "sgr_" + "2".repeat(32), third = "sgr_" + "3".repeat(32);
const mutationId = "ed0958c0-dc9a-4fa7-9b59-37ca953f5582";
const base = SolPosterReceipt.parse({
  id: "spb_" + "d".repeat(64), mutationId, target: { shapeId: "shape:product", assetSha256: "f".repeat(64) },
  contextRevision: 1, documentRevision: 2, status: "SUCCEEDED", createdAt: at, result: null, error: null,
  brand: "品牌", product: "春茶",
  design: { items: ["封面", "茶汤", "包装"].map(title => ({ title, direction: "展示包装与茶汤", ratio: "1:1" })) },
  deliveries: [first, second, third],
});
const result = (versionId: string) => ({
  versionId, assetId: "asset", assetSha256: "b".repeat(64), url: "/api/workspaces/ws/assets/asset/raw",
  width: 1024, height: 1024, mimeType: "image/png" as const,
});
const task = (requestId: string, extra: Partial<GenerationTask> = {}) => StudioGenerationView.parse({
  requestId, mutationId, projectId: "project", generationId: "generation", status: "SUCCEEDED", progress: null,
  expiresAt: at, archiveExpiresAt: null, archiveProcessingExpiresAt: null, displayText: "不展示内部输入",
  resultState: "READY", results: [result("published-v1")], error: null, archiveError: null, canRetryArchive: false, ...extra,
});
function render(brief: SolPosterReceipt, generations: GenerationTask[]) {
  const onOpenTask = vi.fn();
  const html = renderToStaticMarkup(React.createElement(SolCanvasDeliveries, { brief, generations, onOpenTask }));
  expect(onOpenTask).not.toHaveBeenCalled();
  return html;
}

describe("Sol canvas delivery receipts", () => {
  it("keeps the approved order, including failure and unknown paid results, without showing unrelated versions", () => {
    const html = render(base, [
      task(third, { status: "FAILED", resultState: "NOT_REQUESTED", results: [], error: "生成任务超时，结果未确认" }),
      task(second, { status: "FAILED", resultState: "NOT_REQUESTED", results: [], error: "生成服务拒绝" }),
      task("other", { results: [result("unrelated-version")] }),
      task(first, { results: [result("first-v1"), result("first-v2")] }),
    ]);
    expect(html).toMatch(/封面.*已归档.*first-v1.*first-v2.*茶汤.*生成失败.*包装.*结果待核对/);
    expect(html).not.toMatch(/unrelated-version|不展示内部输入|再次生成/);
    expect(html.match(/<button/g)).toHaveLength(3);
  });

  it("keeps a missing task, a partial archive and a missing request distinct", () => {
    const html = render({ ...base, deliveries: [first, second] }, [task(second, { resultState: "FAILED" })]);
    expect(html).toMatch(/封面.*尚未读取，待核对.*茶汤.*部分归档失败.*published-v1.*包装.*没有对应的任务记录/);
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).not.toContain("已归档");
  });

  it("deduplicates legacy aliases and flags a changed iteration version", () => {
    const html = render({ ...base, deliveries: undefined, design: undefined, imageRequestId: first,
      imageSet: { appearance: first, scene: second, detail: third },
      iteration: { targetRequestId: first, versionId: "original-v1", editRequestId: "revision", editedVersionId: "expected",
        change: "调色", preserve: "保留商品", maxVision: 1, maxEdits: 1, index: 0 },
    }, [task(first, { results: [result("original-v1")] }),
      task(second, { status: "FAILED", resultState: "NOT_REQUESTED", results: [], error: SOL_QUEUED_IMAGE_CANCELLED }),
      task(third, { status: "RUNNING", resultState: "NOT_REQUESTED", results: [] }), task("revision")]);
    expect(html).toMatch(/外观图.*original-v1.*场景图.*已取消.*卖点图.*处理中.*定向修改稿.*归档版本待核对/);
    expect(html.match(/<button/g)).toHaveLength(4);
  });

  it("never reopens a withdrawn or stopped receipt, and skips unsubmitted plans", () => {
    for (const brief of [{ ...base, withdrawnAt: at }, { ...base, sessionStopped: true }])
      expect(render(brief, [task(first)])).not.toMatch(/button|published-v1|封面/);
    expect(render({ ...base, deliveries: undefined }, [task(first)])).toBe("");
  });
});
