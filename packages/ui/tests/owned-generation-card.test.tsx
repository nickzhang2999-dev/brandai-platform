import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnedGenerationCard } from "../../../apps/web/src/components/owned-canvas/OwnedGenerationCard";
import { createOwnedEditorApi, type GenerationTask, type GenerationCompliance } from "../../../apps/web/src/components/owned-canvas/owned-editor-api";

// Actual React card and product API adapter; only HTTP receipts are synthetic.
// These tests do not exercise any real provider, storage, account or database.
const image = { versionId: "fixture-version", assetId: "fixture-asset", assetSha256: "a".repeat(64), width: 16, height: 16, mimeType: "image/png" as const, url: "/api/workspaces/fixture-workspace/assets/fixture-asset/raw" };
const task = (override: Partial<GenerationTask> = {}): GenerationTask => ({ mode: "generate", requestId: "fixture-request", mutationId: "94f32517-d416-46ea-b8a0-401fe8d4ed65", projectId: "fixture-project", generationId: "fixture-generation", status: "SUCCEEDED", progress: null,
  expiresAt: "2099-01-01T00:00:00.000Z", archiveExpiresAt: "2099-01-02T00:00:00.000Z", archiveProcessingExpiresAt: null, appliedBrandRuleCount: null, brandRuleReceipts: [], displayText: "合成结果卡片交互", resultState: "READY", results: [image], error: null, archiveError: null, canRetryArchive: false, psdLayerCount: null, psdLayerMode: null, ...override });
const check = (override: Partial<GenerationCompliance> = {}): GenerationCompliance => ({ taskId: "fixture-check", versionId: image.versionId, status: "SUCCEEDED", progress: 100, expiresAt: "2099-01-01T00:00:00.000Z", checkedImageSha256: image.assetSha256, visualFidelityReport: null,
  report: { overall: "PASS", textResults: [{ level: "PASS", reason: "合成文字检查理由" }], visualResults: [{ level: "PASS", reason: "合成视觉检查理由", replacement: "合成建议" }], checkedAt: "2026-10-10T00:00:00.000Z" }, error: null, canRetry: false, ...override });
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const settle = async () => { await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); }); };
function fixture(initial: GenerationTask = task(), canEdit = true, respond: (url: URL, init: RequestInit) => Response | Promise<Response> = () => response(check())) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => respond(new URL(String(input), "https://novart.test"), init));
  const api = createOwnedEditorApi("fixture-workspace", "fixture-project", "fixture-user", { origin: "https://novart.test", fetcher });
  const submit = vi.spyOn(api, "submitGeneration"), archive = vi.spyOn(api, "retryArchive"), inspect = vi.spyOn(api, "readCompliance");
  const onTask = vi.fn(), onNotice = vi.fn(), onInsert = vi.fn(async () => undefined);
  const props = { task: initial, canEdit, api, onTask, onNotice, onInsert };
  const rendered = render(<OwnedGenerationCard {...props} />);
  return { ...rendered, fetcher, api, submit, archive, inspect, onTask, onNotice, onInsert, props };
}
// This package's test compiler uses classic JSX while the app uses automatic
// JSX. Supply the runtime binding only; the actual component is not mocked.
beforeEach(() => {
  vi.stubGlobal("React", React);
  // jsdom 25 does not implement AbortSignal.any; emulate signal composition
  // for the real API wrapper without changing or bypassing its HTTP checks.
  if (typeof AbortSignal.any !== "function") {
    const NativeSignal = AbortSignal, NativeController = AbortController;
    vi.stubGlobal("AbortSignal", class extends NativeSignal {
      static any(signals: AbortSignal[]) { const controller = new NativeController(); for (const signal of signals) { if (signal.aborted) controller.abort(signal.reason); else signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true }); } return controller.signal; }
    });
  }
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("owned generation card explicit actions", () => {
  it("reads an AUTO PSD without inventing a layer count or submitting another paid request", async () => {
    const f = fixture(task({ psdLayerMode: "AUTO" }), true, () => response({ projectId: "fixture-project", requestId: "fixture-request", requested: true, status: "PENDING", error: null, decomposition: null, downloadUrl: null }));
    await settle(); expect(screen.getByTestId("owned-generated-psd").textContent).toContain("按内容自动分层");
    expect(screen.getByTestId("owned-generated-psd").textContent).not.toContain("2 层");
    expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.fetcher.mock.calls[0]![1]!.method).not.toBe("POST");
    expect(f.submit).not.toHaveBeenCalled(); expect(f.onInsert).not.toHaveBeenCalled();
  });
  it.each([
    { selection: 3, accepted: 3, actual: 2, allowed: true },
    { selection: 2, accepted: 2, actual: 2, allowed: true },
    { selection: null, accepted: 3, actual: 2, allowed: true },
    { selection: 3, accepted: 4, actual: 3, allowed: false },
    { selection: 2, accepted: undefined, actual: 2, allowed: true },
    { selection: 3, accepted: undefined, actual: 2, allowed: false },
  ])("checks PSD selection $selection against accepted count $accepted with $actual published layers", async ({ selection, accepted, actual, allowed }) => {
    const mode = selection === null ? "AUTO" : "MANUAL";
    const initial = task({ psdLayerMode: mode, psdLayerCount: selection });
    const layers = Array.from({ length: actual }, (_, order) => {
      const assetId = "sdl_split_" + order;
      return { order, assetId, assetSha256: String(order).repeat(64), width: 16, height: 16, mimeType: "image/png",
        url: "/api/workspaces/fixture-workspace/assets/" + assetId + "/raw", sizeBytes: 200,
        alphaBounds: { left: 0, top: 0, width: 16, height: 16 }, inkCoverage: 0.5 };
    });
    const path = "/api/workspaces/fixture-workspace/studio/decomposition/split/export";
    const receipt = { projectId: initial.projectId, requestId: initial.requestId, requested: true, status: "READY", error: null,
      downloadUrl: path + "?projectId=fixture-project&format=psd",
      decomposition: { projectId: initial.projectId, requestId: "split", mutationId: initial.mutationId, status: "SUCCEEDED",
        layerMode: mode, requestedLayerCount: accepted, layerCount: actual, layers,
        sourceShapeId: "shape:source", assetId: image.assetId, assetSha256: image.assetSha256, sourceWidth: 16, sourceHeight: 16,
        analysisStatus: selection === null ? "SUCCEEDED" : "NOT_REQUESTED", analysisSummary: selection === null ? "商品与背景" : null,
        documentRevision: 1, createdAt: "2026-01-01T00:00:00.000Z", expiresAt: initial.expiresAt, archiveExpiresAt: null,
        canRetryArchive: false, error: null } };
    const f = fixture(initial, true, url => url.pathname === path ? response({ error: "测试导出已拒绝" }, 403) : response(receipt));
    await settle();
    const download = () => screen.queryByTestId("owned-generated-psd-download");
    expect(!!download()).toBe(allowed);
    fireEvent.click(screen.getByRole("button", { name: "刷新 PSD 进度" }));
    await settle();
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    if (allowed) {
      expect(screen.getByTestId("owned-generated-psd").textContent).toContain(actual + " 个图片图层");
      fireEvent.click(screen.getByRole("button", { name: "下载 PSD" }));
      await settle();
      expect(screen.getByTestId("owned-generated-psd-download-status").textContent).toContain("测试导出已拒绝");
      expect(f.fetcher).toHaveBeenCalledTimes(3);
    } else {
      expect(download()).toBeNull();
      expect(screen.getByTestId("owned-generated-psd-status").textContent).toContain("不一致");
    }
    expect(f.fetcher.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
    expect(f.submit).not.toHaveBeenCalled();
  });
  it("shows automatic-analysis failure while retaining the usable original image action", async () => {
    fixture(task({ psdLayerMode: "AUTO" }), true, () => response({ projectId: "fixture-project", requestId: "fixture-request", requested: true, status: "FAILED", error: "内容分析服务未配置", decomposition: null, downloadUrl: null }));
    await settle(); expect(screen.getByTestId("owned-generated-psd-status").textContent).toContain("内容分析服务未配置");
    expect(screen.getByTestId("owned-generated-psd-status").textContent).toContain("生成图片仍保留");
    expect((screen.getByRole("button", { name: "加入画布" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "下载 PSD" })).toBeNull();
  });
  it("shows the applied brand rule count only when the server recorded it", async () => {
    const f = fixture(task({ appliedBrandRuleCount: 3 })); await settle();
    // A count without per-rule receipts is a transfer record, not an application
    // record; the card must not claim the rules were applied.
    expect(screen.getByTestId("owned-generation-rule-count").textContent).toBe("已传入 3 条品牌规则；历史任务未记录明细。");
    f.rerender(<OwnedGenerationCard {...f.props} task={task({ appliedBrandRuleCount: 0 })} />);
    expect(screen.getByTestId("owned-generation-rule-count").textContent).toBe("本次未应用品牌规则；历史任务未记录原因。");
    f.rerender(<OwnedGenerationCard {...f.props} task={task({ appliedBrandRuleCount: null })} />);
    // null means the server kept no receipt at all; state that instead of
    // rendering an empty or misleading count.
    expect(screen.getByTestId("owned-generation-rule-count").textContent).toBe("历史任务未记录品牌规则应用证据。");
  });
  it("does not automatically generate, inspect, archive or insert on mount/rerender", async () => {
    const f = fixture(task({ canRetryArchive: true })); await settle(); f.rerender(<OwnedGenerationCard {...f.props} task={{ ...f.props.task }} />); await settle();
    expect(f.fetcher).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled(); expect(f.archive).not.toHaveBeenCalled(); expect(f.inspect).not.toHaveBeenCalled(); expect(f.onInsert).not.toHaveBeenCalled();
  });
  it("archive retry is available only with the explicit capability and calls archive without resubmitting generation", async () => {
    const updated = task({ resultState: "PENDING", results: [], canRetryArchive: false });
    const f = fixture(task({ resultState: "FAILED", results: [], archiveError: "合成归档失败", canRetryArchive: true }), true, () => response(updated));
    fireEvent.click(screen.getByRole("button", { name: "重试保存结果" })); await settle();
    expect(f.archive).toHaveBeenCalledWith("fixture-request"); expect(f.submit).not.toHaveBeenCalled(); expect(f.inspect).not.toHaveBeenCalled();
    expect(f.fetcher).toHaveBeenCalledTimes(1); const [url, init] = f.fetcher.mock.calls[0]!;
    expect(String(url)).toContain("/studio/generation/retry-archive?"); expect(init?.method).toBe("POST"); expect(JSON.parse(String(init?.body))).toEqual({ projectId: "fixture-project", requestId: "fixture-request" });
    expect(f.onTask).toHaveBeenCalledWith(expect.objectContaining({ requestId: updated.requestId, resultState: updated.resultState, canRetryArchive: updated.canRetryArchive, results: updated.results })); expect(f.onNotice).toHaveBeenCalledWith(expect.stringContaining("不会再次生成"));
    f.rerender(<OwnedGenerationCard {...f.props} task={updated} />); expect(screen.queryByRole("button", { name: "重试保存结果" })).toBeNull();
  });
  it("does not accept another mutation's archive receipt as the original task", async () => {
    const f = fixture(task({ resultState: "FAILED", results: [], canRetryArchive: true }), true, () => response(task({ mutationId: "8178f807-9234-4f0b-a7ab-11918576872b" })));
    fireEvent.click(screen.getByRole("button", { name: "重试保存结果" })); await settle(); expect(f.onTask).not.toHaveBeenCalled(); expect(f.onNotice).toHaveBeenCalledWith(expect.stringContaining("不一致")); expect(f.submit).not.toHaveBeenCalled();
  });
  it("reads a matching version and image digest only after clicking and renders actual report reasons", async () => {
    const f = fixture(); fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle();
    expect(f.inspect).toHaveBeenCalledWith(image.versionId, false); expect(f.fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = f.fetcher.mock.calls[0]!; expect(new URL(String(url), "https://novart.test").searchParams.get("versionId")).toBe(image.versionId); expect(init?.method).not.toBe("POST");
    expect(screen.getByTestId("owned-compliance-status").textContent).toBe("品牌检查：通过"); expect(screen.getByText("合成文字检查理由")).toBeTruthy(); expect(screen.getByText("合成视觉检查理由 · 建议：合成建议")).toBeTruthy();
    expect(f.submit).not.toHaveBeenCalled(); expect(f.archive).not.toHaveBeenCalled(); expect(f.onInsert).not.toHaveBeenCalled();
  });
  it("renders RISK from the actual contract as a review recommendation", async () => {
    fixture(task(), true, () => response(check({ report: { overall: "RISK", textResults: [], visualResults: [{ level: "RISK", reason: "颜色建议复核" }], checkedAt: "2026-10-10T00:00:00.000Z" } })));
    fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle(); expect(screen.getByTestId("owned-compliance-status").textContent).toBe("品牌检查：建议复核");
  });
  it("does not display PASS from a valid-looking receipt for a different SHA", async () => {
    const f = fixture(task(), true, () => response(check({ checkedImageSha256: "b".repeat(64) })));
    fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle(); expect(f.onNotice).toHaveBeenCalledWith(expect.stringContaining("不一致")); expect(screen.queryByText("品牌检查：通过")).toBeNull(); expect(screen.getByTestId("owned-compliance-status").textContent).toBe("尚未读取品牌检查");
  });
  it("rejects a foreign version through the real API adapter before showing a report", async () => {
    const f = fixture(task(), true, () => response(check({ versionId: "another-version" })));
    fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle(); expect(f.onNotice).toHaveBeenCalledWith(expect.stringContaining("不一致")); expect(screen.queryByText("品牌检查：通过")).toBeNull();
  });
  it("does not keep displaying an old PASS when the current result digest changes", async () => {
    const f = fixture(); fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle(); expect(screen.getByText("品牌检查：通过")).toBeTruthy();
    f.rerender(<OwnedGenerationCard {...f.props} task={task({ results: [{ ...image, assetSha256: "b".repeat(64) }] })} />); await settle(); expect(screen.queryByText("品牌检查：通过")).toBeNull(); expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects a late check for an image that changed while the read was in flight", async () => {
    let finish!: (response: Response) => void; const f = fixture(task(), true, () => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); f.rerender(<OwnedGenerationCard {...f.props} task={task({ results: [{ ...image, assetSha256: "b".repeat(64) }] })} />);
    await act(async () => finish(response(check()))); await settle(); expect(screen.queryByText("品牌检查：通过")).toBeNull(); expect(f.onNotice).toHaveBeenCalledWith(expect.stringContaining("不一致")); expect(f.submit).not.toHaveBeenCalled();
  });
  it("shows missing-VLM request errors without claiming successful checking", async () => {
    const f = fixture(task(), true, () => response({ error: "真实 VLM 服务尚未配置" }, 503));
    fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle(); expect(f.onNotice).toHaveBeenCalledWith("真实 VLM 服务尚未配置"); expect(screen.queryByText("品牌检查：通过")).toBeNull(); expect(f.submit).not.toHaveBeenCalled();
  });
  it("displays a FAILED check's own reason and retries only after a second explicit click", async () => {
    let calls = 0; const f = fixture(task(), true, () => response(++calls === 1 ? check({ status: "FAILED", report: null, checkedImageSha256: null, error: "VLM 检查超时，图片仍保留", canRetry: true, progress: 0 }) : check({ status: "PENDING", report: null, checkedImageSha256: null, error: null, canRetry: false, progress: 0 })));
    fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle(); expect(screen.getByTestId("owned-compliance-status").textContent).toBe("VLM 检查超时，图片仍保留"); expect(f.fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "重试品牌检查" })); await settle(); expect(f.inspect).toHaveBeenLastCalledWith(image.versionId, true); expect(f.fetcher).toHaveBeenCalledTimes(2); expect(f.fetcher.mock.calls[1]?.[1]?.method).toBe("POST"); expect(f.submit).not.toHaveBeenCalled(); expect(f.archive).not.toHaveBeenCalled();
    expect(screen.getByTestId("owned-compliance-status").textContent).toContain("处理中");
  });
  it("read-only users can read receipts but cannot insert, retry archive or start a new check", async () => {
    const f = fixture(task({ canRetryArchive: true }), false, () => response(check({ taskId: null, expiresAt: null, status: "NOT_REQUESTED", progress: 0, report: null, checkedImageSha256: null, canRetry: true })));
    expect((screen.getByRole("button", { name: "加入画布" }) as HTMLButtonElement).disabled).toBe(true); expect((screen.getByRole("button", { name: "重试保存结果" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); await settle(); expect(screen.getByTestId("owned-compliance-status").textContent).toBe("图片尚未检查"); expect((screen.getByRole("button", { name: "开始品牌检查" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "加入画布" })); fireEvent.click(screen.getByRole("button", { name: "重试保存结果" })); fireEvent.click(screen.getByRole("button", { name: "开始品牌检查" })); await settle(); expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.onInsert).not.toHaveBeenCalled(); expect(f.archive).not.toHaveBeenCalled(); expect(f.submit).not.toHaveBeenCalled();
  });
  it("does not emit late errors or archive task changes after unmount", async () => {
    let finish!: (response: Response) => void; const f = fixture(task({ resultState: "FAILED", results: [], canRetryArchive: true }), true, () => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "重试保存结果" })); f.unmount(); await act(async () => finish(response(task()))); await settle(); expect(f.onTask).not.toHaveBeenCalled(); expect(f.onNotice).not.toHaveBeenCalled();
    let reject!: (error: Error) => void; const g = fixture(task(), true, () => new Promise((_resolve, fail) => { reject = fail; })); fireEvent.click(screen.getByRole("button", { name: "读取品牌检查" })); g.unmount(); await act(async () => reject(new Error("synthetic late failure"))); await settle(); expect(g.onNotice).not.toHaveBeenCalled();
  });
});
