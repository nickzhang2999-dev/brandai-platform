import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ tx: vi.fn(), query: vi.fn(), read: vi.fn(), update: vi.fn(), generation: vi.fn(), output: vi.fn(), clear: vi.fn(), gate: vi.fn(), config: vi.fn(), context: vi.fn(), reason: vi.fn() }));
vi.mock("../../../packages/db/src/index", () => ({ prisma: { $transaction: f.tx }, Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" }, PrismaClientKnownRequestError: class extends Error {} } }));
vi.mock("../src/lib/api", () => ({ ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } } }));
vi.mock("../src/lib/studio-generation-policy", () => ({ requireStudioGenerationServices: f.config, studioGenerationContextHash: f.context, validateStudioOutputSource: () => "bytes" }));
vi.mock("../src/lib/studio-generation-artifacts", () => ({ requireArtifactWrite: f.gate }));
vi.mock("../src/lib/studio-generation-edit", () => ({ studioEditSourceFailureReason: f.reason }));
import { claimStudioGeneration, assertStudioGenerationReady, stageStudioGenerationOutput, finishStudioGeneration } from "../src/lib/studio-generation-lifecycle";
import { ApiException } from "../src/lib/api";
import { Prisma } from "../../../packages/db/src/index";
import { AiServiceFailure, imageEditResponseMessage, reviewRepairFailureMessage } from "../src/lib/ai-failure";
import { inspectStudioLayerRepair } from "../src/lib/studio-layer-repair";
import { STUDIO_GENERATION_TTL_MS } from "@brandai/contracts";
let row: any, tx: any;
beforeEach(() => {
  vi.resetAllMocks(); row = { id: "sgr_1", workspaceId: "w", projectId: "p", userId: "u", generationId: "g", contextHash: "same", status: "PENDING", providerStartedAt: null, expiresAt: new Date(Date.now() + 60000), jobData: { generationId: "g", assetUsages: [] } };
  f.context.mockResolvedValue("same"); f.reason.mockReturnValue(null); f.read.mockImplementation(async () => ({ ...row }));
  f.update.mockImplementation(async ({ where, data }) => {
    if (row.status !== where.status || ("providerStartedAt" in where && row.providerStartedAt?.getTime() !== where.providerStartedAt?.getTime()) || (where.expiresAt?.gt && row.expiresAt <= where.expiresAt.gt)) return { count: 0 };
    Object.assign(row, data); return { count: 1 };
  });
  tx = { $queryRaw: f.query, studioGenerationRequest: { findUnique: f.read, updateMany: f.update }, generation: { update: f.generation, updateMany: f.generation }, studioGenerationOutput: { create: f.output, updateMany: f.clear } };
  f.tx.mockImplementation(async fn => { const prior = { ...row }; try { return await fn(tx); } catch (error) { row = prior; throw error; } });
});
describe("safe public generation failures", () => {
  it.each([
    ["EDIT_PAYLOAD", "无法读取"], ["EDIT_REMOTE_ONLY", "外部链接"], ["EDIT_IMAGE", "PNG"],
    ["EDIT_ASPECT", "宽高比"], ["EDIT_RESOLUTION", "分辨率"], ["EDIT_NO_CHANGE", "选区内没有可见变化"],
  ] as const)("persists and displays only the exact public %s diagnosis", async (imageIssue, reason) => {
    row.id = "sgr_" + "c".repeat(32);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const claim = await claimStudioGeneration(row);
      const failure = new AiServiceFailure({ code:"PROVIDER_INVALID_RESPONSE", stage:"response", upstreamStatus:null, imageIssue });
      const safe = failure.message;
      failure.message = "private-provider-body";
      await finishStudioGeneration(claim!, "FAILED", failure);
      expect(row.error).toBe(safe);
      expect(safe).toContain(reason);
      expect(safe).toContain("未替换原图，系统不会自动重发。");
      expect(imageEditResponseMessage(row.error)).toBe(safe);
      expect(reviewRepairFailureMessage(row.error)).toBe(safe);
      expect(imageEditResponseMessage(safe + "private")).toBeUndefined();
      expect(reviewRepairFailureMessage(safe + "private")).not.toContain(reason);
      expect(reviewRepairFailureMessage(safe + "private")).not.toContain("private");
      expect(warn).toHaveBeenCalledWith("[studio-generation] AI request failed", {
        requestId:row.id, code:"PROVIDER_INVALID_RESPONSE", stage:"response", upstreamStatus:null, imageIssue,
      });
      expect(f.output).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });
  it("retains actual edit sizes in task history after failure but never arbitrary provider text",async()=>{
    const editSize={inputWidth:512,inputHeight:512,requestedWidth:816,requestedHeight:816,returnedWidth:511,returnedHeight:511};
    const claim=await claimStudioGeneration(row);
    const error=new AiServiceFailure({code:"PROVIDER_INVALID_RESPONSE",stage:"response",upstreamStatus:null,imageIssue:"EDIT_RESOLUTION",editSize});
    const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    try {
      await finishStudioGeneration(claim!, "FAILED", error);
      expect(row.status).toBe("FAILED");
      expect(row.error).toContain("送图 512×512，请求 816×816，收到 511×511。");
      expect(warn).toHaveBeenCalledWith("[studio-generation] AI request failed",expect.objectContaining({editSize}));
      expect(imageEditResponseMessage(row.error)).toBe(row.error);
      expect(reviewRepairFailureMessage(row.error)).toBe(row.error);
      for(const invalid of [row.error+"secret",row.error.replace("816","9999"),row.error.replace("512","0")])
        expect(imageEditResponseMessage(invalid)).toBeUndefined();
      expect(f.output).not.toHaveBeenCalled();
    } finally {warn.mockRestore();}
  });
  it("keeps legacy response and rate-limit diagnostics without guessing an edit outcome", () => {
    const old = new AiServiceFailure({ code:"PROVIDER_INVALID_RESPONSE", stage:"response", upstreamStatus:null }).message;
    const rate = new AiServiceFailure({ code:"PROVIDER_RATE_LIMITED", stage:"provider", upstreamStatus:429 }).message;
    expect(imageEditResponseMessage(old)).toBe(old);
    expect(reviewRepairFailureMessage(old)).toBe(old);
    expect(imageEditResponseMessage(rate)).toBeUndefined();
    expect(reviewRepairFailureMessage(rate)).toBe(rate);
    expect(reviewRepairFailureMessage(null)).toContain("核对原任务");
    expect(reviewRepairFailureMessage("图片服务 private")).toBe(reviewRepairFailureMessage(null));
  });
  it("persists safe provider classification and correlates only the failing task", async () => {
    row.id = "sgr_" + "b".repeat(32);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const claim = await claimStudioGeneration(row);
      const error = new AiServiceFailure({code:"PROVIDER_RATE_LIMITED",stage:"provider",upstreamStatus:429});
      error.message = "private-provider-body";
      await finishStudioGeneration(claim!, "FAILED", error);
      expect(row.error).toContain("限制请求"); expect(row.error).not.toContain("private");
      expect(warn).toHaveBeenCalledWith("[studio-generation] AI request failed", {requestId:row.id,code:"PROVIDER_RATE_LIMITED",stage:"provider",upstreamStatus:429});
      expect(f.output).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });
  it.each([[502, "暂时异常"], [503, "暂时异常"], [504, "暂时异常"], [429, "限制请求"], [401, "授权异常"], [403, "授权异常"]])("classifies only the guarded HTTP %i failure", async (status, expected) => {
    const claim = await claimStudioGeneration(row);
    await finishStudioGeneration(claim!, "FAILED", new Error(`图片服务请求失败（HTTP ${status}），请稍后重试或联系管理员。`));
    expect(row.error).toContain(expected); expect(row.status).toBe("FAILED");
    expect(f.clear).toHaveBeenCalledWith({ where: { requestId: row.id }, data: { imageUrl: null } });
  });
  it.each(["HTTP 429 private-token", "AI /v1/generate failed: 502 secret-response", "图片服务请求失败（HTTP 502），请稍后重试或联系管理员。token=secret", "timeout /private/path"])('does not expose or classify arbitrary exception %s', async message => {
    const claim = await claimStudioGeneration(row); await finishStudioGeneration(claim!, "FAILED", new Error(message));
    expect(row.error).toContain("具体原因尚未确认");expect(row.error).not.toContain("secret");expect(row.error).not.toContain("private");expect(row.error).not.toContain("限制请求");
  });
});

describe("product single execution and private output atomicity", () => {
  it("lets an on-time response complete a delayed permission check but refuses a response first seen after expiry", async () => {
    vi.useFakeTimers();
    try {
      const claim = (await claimStudioGeneration(row))!;
      const end = claim.expiresAt.getTime(), output = { imageUrl: "data:image/png;base64,YQ==", width: 32, height: 32, params: {} };
      vi.setSystemTime(end - 1);
      f.gate.mockImplementationOnce(async () => { vi.setSystemTime(end + 100); });
      await stageStudioGenerationOutput(claim, output, 0);
      await expect(stageStudioGenerationOutput(claim, output, 0)).rejects.toThrow("期限");
      expect(f.output).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("starts a fresh execution window once for a job claimed at the end of its queue window", async () => {
    const now = Date.now();
    vi.useFakeTimers(); vi.setSystemTime(now);
    try {
      row.expiresAt = new Date(now + 1);
      const claimed = await claimStudioGeneration(row);
      expect(claimed?.expiresAt.getTime()).toBe(now + STUDIO_GENERATION_TTL_MS);
      expect(row.expiresAt).toEqual(claimed?.expiresAt);
      vi.setSystemTime(now + 10_000);
      expect(await claimStudioGeneration(row)).toBeNull();
      expect(row.expiresAt.getTime()).toBe(now + STUDIO_GENERATION_TTL_MS);
    } finally { vi.useRealTimers(); }
  });
  it.each(["claim", "pre-provider"])("revalidates the durable layer parent at %s without replacing the accepted request", async stage => {
    const source = { assetId: "a", sha256: "a".repeat(64), shapeId: "shape:source", width: 96, height: 64 };
    const layerRepair = { decompositionRequestId: "parent", sourceShapeId: source.shapeId, assetId: source.assetId,
      assetSha256: source.sha256, width: 96, height: 64, mode: "inferred-completion", independentQuality: "NOT_REVIEWED" };
    row.jobData = { ...row.jobData, studioEdit: source, studioImageTool: { operation: "inpaint" }, studioLayerRepair: layerRepair };
    const parent = { id: "parent", workspaceId: "w", projectId: "p", status: "SUCCEEDED", sourceShapeId: source.shapeId,
      assetId: source.assetId, assetSha256: source.sha256, sourceWidth: 96, sourceHeight: 64 };
    const readParent = vi.fn().mockResolvedValue(stage === "claim" ? null : parent);
    tx.studioDecompositionRequest = { findFirst: readParent };
    f.context.mockImplementation(async (db, ws, projectId, job) => {
      await inspectStudioLayerRepair(db, ws, projectId, job.studioLayerRepair, job.studioEdit, job.studioImageTool.operation);
      return "same";
    });
    const claim = await claimStudioGeneration(row);
    if (stage === "claim") {
      expect(claim).toBeNull(); expect(row.status).toBe("FAILED"); expect(row.providerStartedAt).toBeNull();
    } else {
      expect(claim).not.toBeNull(); readParent.mockResolvedValue(null);
      await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409 });
      expect(f.context).toHaveBeenCalledTimes(2);
    }
    expect(f.context).toHaveBeenCalledWith(tx, "w", "p", expect.objectContaining({ studioLayerRepair: layerRepair }), "u");
    expect(f.output).not.toHaveBeenCalled();
  });
  it("logs only the fixed source reason and safe request identity before failing an unclaimed request", async () => {
    row.id = "sgr_" + "a".repeat(32);
    const failure = Object.assign(new ApiException(422, "修改目标已失效、归属不符或原始配方发生变化，请重新选择图片。"), {
      prompt: "private-prompt", url: "https://private.invalid/secret", storageKey: "private-key", token: "private-token",
    });
    f.context.mockRejectedValue(failure); f.reason.mockReturnValue("SOURCE_SNAPSHOT_CHANGED");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await claimStudioGeneration(row)).toBeNull();
      expect(row).toMatchObject({ status: "FAILED", providerStartedAt: null, error: failure.message });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[studio-generation] edit source validation rejected", {
        requestId: row.id, stage: "claim", reasonCode: "SOURCE_SNAPSHOT_CHANGED",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private-prompt|private\.invalid|private-key|private-token|imageUrl/);
      expect(f.output).not.toHaveBeenCalled();
      expect(f.generation).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
    } finally { warn.mockRestore(); }
  });

  it("redacts malformed request identities and does not log unrelated failures as source diagnoses", async () => {
    row.id = "https://private.invalid/request?token=private-token";
    f.context.mockRejectedValue(new ApiException(422, "Safe source failure")); f.reason.mockReturnValue("SOURCE_ASSET_UNAVAILABLE");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await claimStudioGeneration(row);
      expect(warn.mock.calls[0]?.[1]).toEqual({ requestId: "unavailable", stage: "claim", reasonCode: "SOURCE_ASSET_UNAVAILABLE" });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private\.invalid|private-token/);
      warn.mockClear(); row.status = "PENDING"; f.reason.mockReturnValue(null);
      f.context.mockRejectedValue(new Error("private-provider-token"));
      await claimStudioGeneration(row);
      expect(warn).not.toHaveBeenCalled(); expect(row.status).toBe("FAILED"); expect(row.error).not.toContain("private-provider-token");
    } finally { warn.mockRestore(); }
  });

  it("preserves a preparation-stage source diagnosis without claiming that its asset was deleted", async () => {
    row.id = "sgr_" + "b".repeat(32);
    const claim = await claimStudioGeneration(row);
    f.context.mockRejectedValue(Object.assign(new ApiException(422, "Safe source failure"), {
      url: "https://private.invalid/source", storageKey: "private-key", prompt: "private-prompt",
    }));
    f.reason.mockReturnValue("SOURCE_SNAPSHOT_CHANGED");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409,
        message: "修改目标在准备期间无法通过来源校验，未调用生成服务。请重新选择图片后提交。" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[studio-generation] edit source validation rejected", {
        requestId: row.id, stage: "preflight", reasonCode: "SOURCE_SNAPSHOT_CHANGED",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private\.invalid|private-key|private-prompt/);
      expect(f.output).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it("records a post-claim byte mismatch only when it commits a new terminal failure", async () => {
    row.id = "sgr_" + "c".repeat(32);
    const claim = await claimStudioGeneration(row);
    f.reason.mockReturnValue("SOURCE_BYTES_CHANGED");
    const error = new ApiException(422, "修改目标的实际图片内容发生变化，未调用改图服务。");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await finishStudioGeneration(claim!, "FAILED", error)).toBe(true);
      expect(await finishStudioGeneration(claim!, "FAILED", error)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[studio-generation] edit source validation rejected", {
        requestId: row.id, stage: "finish", reasonCode: "SOURCE_BYTES_CHANGED",
      });
      expect(row).toMatchObject({ status: "FAILED", error: error.message });
      expect(f.output).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it("leaves serialization contention pending for the outbox without failing or claiming the provider", async () => {
    const conflict = Object.assign(new Prisma.PrismaClientKnownRequestError("transaction conflict", { code: "P2034", clientVersion: "test" }), { code: "P2034" });
    f.context.mockRejectedValue(conflict);
    await expect(claimStudioGeneration(row)).rejects.toBe(conflict);
    expect(row).toMatchObject({ status: "PENDING", providerStartedAt: null });
    expect(f.update).not.toHaveBeenCalled(); expect(f.generation).not.toHaveBeenCalled(); expect(f.output).not.toHaveBeenCalled();
  });

  it("revalidates accepted context and the same live claim after source I/O without re-claiming", async () => {
    const claim = await claimStudioGeneration(row); f.update.mockClear(); f.context.mockClear(); f.gate.mockClear();
    await assertStudioGenerationReady(claim!);
    expect(f.query).toHaveBeenCalled();
    expect(f.gate).toHaveBeenCalledWith(tx, "w", "p", "u");
    expect(f.context).toHaveBeenCalledWith(tx, "w", "p", row.jobData, "u");
    expect(f.update).not.toHaveBeenCalled(); expect(row.status).toBe("RUNNING");
    // EditorDocument/WorkbenchProjectState are deliberately absent from this
    // DB fixture: ordinary later document autosaves are not a cancellation.
    expect(await assertStudioGenerationReady(claim!)).toBeUndefined();
  });
  it("rejects rules changed during source preparation with a readable 409 before dispatch", async () => {
    const claim = await claimStudioGeneration(row); f.context.mockResolvedValue("new-brand-policy");
    await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409 });
    expect(f.output).not.toHaveBeenCalled();
  });
  it("turns a removed accepted source into a readable context conflict without masking DB failures", async () => {
    const claim = await claimStudioGeneration(row);
    f.context.mockRejectedValueOnce(new ApiException(422, "Accepted image sources are no longer available."));
    await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409 });
    f.context.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(assertStudioGenerationReady(claim!)).rejects.toThrow("database unavailable");
  });
  it.each(["FAILED", "SUCCEEDED", "PENDING"])("rejects a claim that became %s during preflight", async status => {
    const claim = await claimStudioGeneration(row); row.status = status; f.context.mockClear();
    await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409 });
    expect(f.context).not.toHaveBeenCalled();
  });
  it("rejects replaced provider identity, expired requests, revoked membership and late DB work", async () => {
    const claim = await claimStudioGeneration(row);
    row.providerStartedAt = new Date(claim!.providerStartedAt!.getTime() + 1);
    await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409 });
    row.providerStartedAt = claim!.providerStartedAt; row.expiresAt = new Date(Date.now() - 1);
    await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409 });
    row.expiresAt = new Date(Date.now() + 60000); f.gate.mockRejectedValueOnce(Object.assign(new Error("membership revoked"), { status: 403 }));
    await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 403 });
    const c = new AbortController(); f.context.mockImplementationOnce(async () => { c.abort(new Error("deadline")); return "same"; });
    await expect(assertStudioGenerationReady(claim!, c.signal)).rejects.toThrow("deadline");
  });
  it("checks expiry again after a slow hash query and honors abort before DB work", async () => {
    const claim = await claimStudioGeneration(row);
    f.read.mockImplementation(async () => row);
    f.context.mockImplementationOnce(async () => { row.expiresAt = new Date(Date.now() - 1); return "same"; });
    await expect(assertStudioGenerationReady(claim!)).rejects.toMatchObject({ status: 409 });
    const c = new AbortController(); c.abort(new Error("already expired")); f.tx.mockClear();
    await expect(assertStudioGenerationReady(claim!, c.signal)).rejects.toThrow("already expired");
    expect(f.tx).not.toHaveBeenCalled();
  });
  it("claims once, restores stored input and makes a duplicate/restarted provider invocation a no-op", async () => {
    const first = await claimStudioGeneration(row); expect(first?.status).toBe("RUNNING");
    expect(await claimStudioGeneration(row)).toBeNull(); expect(f.generation).toHaveBeenCalledTimes(1);
    expect(f.update).toHaveBeenCalledWith({ where: expect.objectContaining({ status: "PENDING", providerStartedAt: null, expiresAt: { gt: expect.any(Date) } }),
      data: { status: "RUNNING", providerStartedAt: first!.providerStartedAt, expiresAt: first!.expiresAt } });
    expect(f.context).toHaveBeenCalledWith(tx, "w", "p", row.jobData, "u");
  });
  it("rejects changed permissions or accepted source identity before claiming", async () => {
    f.context.mockResolvedValue("changed"); expect(await claimStudioGeneration(row)).toBeNull();
    expect(row.status).toBe("FAILED"); expect(row.providerStartedAt).toBeNull();
    expect(f.output).not.toHaveBeenCalled();
  });
  it("does not revive expired or terminal requests", async () => {
    row.expiresAt = new Date(Date.now() - 1); expect(await claimStudioGeneration(row)).toBeNull();
    row.status = "FAILED"; expect(await claimStudioGeneration(row)).toBeNull(); expect(f.generation).not.toHaveBeenCalled();
  });
  it("commits private bytes with success in one transaction; no public Version exists in this boundary", async () => {
    const claim = await claimStudioGeneration(row);
    expect(await stageStudioGenerationOutput(claim!, { imageUrl: "data:image/png;base64,YWJjZA==", width: 20, height: 10, params: { studioPostprocess: {} } }, 0)).toBe("sgr_1-0");
    expect(row.status).toBe("SUCCEEDED"); expect(f.output).toHaveBeenCalledWith({ data: expect.objectContaining({ id: "sgr_1-0", requestId: "sgr_1", workspaceId: "w", projectId: "p", params: { studioPostprocess: {}, studioSourceRetention: "bytes" } }) });
    expect(await finishStudioGeneration(claim!, "FAILED", new Error("late watchdog"))).toBe(false);
    expect(await finishStudioGeneration(claim!, "SUCCEEDED")).toBe(true); expect(f.clear).not.toHaveBeenCalled();
  });
  it("rolls back success if staging fails and rejects expired late output before writing raw bytes", async () => {
    const claim = await claimStudioGeneration(row); f.output.mockRejectedValue(new Error("database full"));
    await expect(stageStudioGenerationOutput(claim!, { imageUrl: "data:image/png;base64,YWJjZA==", width: 20, height: 10, params: {} }, 0)).rejects.toThrow("database full");
    expect(row.status).toBe("RUNNING"); row.expiresAt = new Date(Date.now() - 1); f.output.mockClear();
    await expect(stageStudioGenerationOutput(claim!, { imageUrl: "data:image/png;base64,YWJjZA==", width: 20, height: 10, params: {} }, 0)).rejects.toThrow(); expect(f.output).not.toHaveBeenCalled();
  });
  it("terminal failure clears private output and never records provider secrets", async () => {
    const claim = await claimStudioGeneration(row); expect(await finishStudioGeneration(claim!, "FAILED", "Bearer private-secret")).toBe(true);
    expect(row.error).not.toContain("private-secret"); expect(f.clear).toHaveBeenCalledWith({ where: { requestId: "sgr_1" }, data: { imageUrl: null } });
    expect(await finishStudioGeneration(claim!, "SUCCEEDED")).toBe(false);
  });
});
