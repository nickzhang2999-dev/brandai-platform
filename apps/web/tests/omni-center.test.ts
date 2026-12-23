import { beforeEach, describe, expect, it, vi } from "vitest";
import { OmniCenter, OmniPolicy, OmniSettings } from "@brandai/contracts";
import { ApiException } from "@/lib/api-exception";

const doubles = vi.hoisted(() => ({
  admin: vi.fn(), settings: vi.fn(), write: vi.fn(), lock: vi.fn(),
  state: vi.fn(), task: vi.fn(), scope: vi.fn(), queue: vi.fn(),
  enabled: vi.fn(), source: vi.fn(), mode: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/admin", () => ({ requireAdmin: doubles.admin }));
vi.mock("@brandai/db", () => {
  const tx = { appSetting: { findUnique: doubles.settings, upsert: doubles.write }, $executeRaw: doubles.lock };
  return { Prisma: {}, prisma: {
    ...tx, $transaction: (callback: (db: typeof tx) => unknown) => callback(tx),
    inspirationState: { findUnique: doubles.state }, inspirationLibraryTask: { findFirst: doubles.task },
  } };
});
vi.mock("@/lib/inspiration/config", () => ({
  inspirationEnabled: doubles.enabled, receiveSource: doubles.source, contentSyncMode: doubles.mode,
}));
vi.mock("@/lib/inspiration/omni-admin-actions", () => ({
  canManageReception: async () => true,
  omniActionScope: doubles.scope, queueOmniAction: doubles.queue, probeKind: "OMNI_CONNECTION_TEST",
}));
vi.mock("@/lib/inspiration/library", () => ({ sharedLibraryId: () => "company" }));
vi.mock("@/lib/inspiration/replica", () => ({ lockLibrary: async () => {} }));
import { GET as getStatus, POST, PUT } from "@/app/api/admin/inspiration/omni/route";
const GET = () => getStatus(new Request('http://localhost/api/admin/inspiration/omni'));
import { readOmniPolicy, readOmniSettings } from "@/lib/omni-policy";

const at = new Date("2026-12-22T04:05:06.000Z");
const task = (id: string, resultJson: unknown, status = "SUCCEEDED") => ({
  id, status, updatedAt: at, expiresAt: new Date(Date.now() + 120_000), resultJson,
  inputJson: { token: "worker-private" }, error: "private-network-url",
});
const counters = { added: 4, updated: 1, removed: 2, unchanged: 25 };
const receipt = { ...counters, source: "publisher", toReleaseId: "r2", fromReleaseId: "r1", newImages: 4, initializedImages: 0 };
const policy: OmniPolicy = {
  receiveEnabled: true, autoSync: true, intervalMinutes: 30, allowSearch: true, allowRead: true,
  allowPlan: true, allowImages: true, independentFallback: true,
};
const live = { libraryId: "company", workspaceId: "team", methodsConfigured: true, canSync: true, canProbe: true };
const input = (body: unknown, method = "PUT", headers?: Record<string, string>) =>
  new Request("http://localhost/api/admin/inspiration/omni", {
    method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
  });

beforeEach(() => {
  vi.resetAllMocks();
  doubles.admin.mockResolvedValue({ id: "operator" });
  doubles.settings.mockResolvedValue(null);
  doubles.write.mockImplementation(async ({ update }) => { doubles.settings.mockResolvedValue(update); });
  doubles.scope.mockResolvedValue(live);
  doubles.enabled.mockReturnValue(true);
  doubles.source.mockReturnValue("publisher");
  doubles.mode.mockReturnValue("automatic");
  doubles.state.mockResolvedValue({ activeRelease: "r2", lastSyncAt: at, lastWithdrawalAt: null });
  doubles.task.mockImplementation(async ({ where }) => where.kind === "OMNI_CONNECTION_TEST"
    ? task("probe", { publisher: "empty", methods: "failed" }, "FAILED")
    : task("sync", { libraryId: "company", receipt }));
});

describe("Omni center policy", () => {
  it("keeps deployment gates separate from selected preferences", async () => {
    expect(await readOmniSettings()).toEqual({ revision: 0, policy });
    doubles.settings.mockResolvedValue({ omniPolicy: null });
    expect(await readOmniPolicy()).toEqual(policy);
    doubles.source.mockReturnValue("archive");
    doubles.scope.mockResolvedValue({ ...live, methodsConfigured: false, canProbe: false, canSync: false });
    const view = OmniCenter.parse(await (await GET()).json());
    expect(view.publisher).toMatchObject({ source: "archive", automaticAllowed: false, canSync: false, lastReceipt: null });
    expect(view.methods.configured).toBe(false);
    expect(view.canProbe).toBe(false);
    expect(view.probe).toBeNull();
    expect(doubles.queue).not.toHaveBeenCalled();
  });
  it("rejects corrupt stored policy rather than enabling a default", async () => {
    doubles.settings.mockResolvedValue({ omniPolicy: { revision: 2, policy: { ...policy, allowSearch: false } } });
    await expect(readOmniPolicy()).rejects.toMatchObject({ status: 503 });
    expect((await GET()).status).toBe(503);
    expect(doubles.queue).not.toHaveBeenCalled();
  });
  it("accepts a pre-switch database record but never lets an older editor accidentally resume intake", async () => {
    const { receiveEnabled, ...legacy } = policy;
    doubles.settings.mockResolvedValue({ omniPolicy: { revision: 1, policy: legacy } });
    expect(await readOmniPolicy()).toEqual(policy);
    doubles.settings.mockResolvedValue({ omniPolicy: { revision: 2, policy: { ...legacy, receiveEnabled: false } } });
    expect((await PUT(input({ revision: 2, policy: legacy }))).status).toBe(422);
    expect(doubles.write).not.toHaveBeenCalled();
    expect(OmniCenter.parse(await (await GET()).json()).publisher)
      .toMatchObject({ canManage: true, canSync: false, automaticAllowed: true });
  });
  it("checks the administrator before reads, writes or queue submissions", async () => {
    doubles.admin.mockRejectedValue(new ApiException(403, "Admin access required"));
    for (const response of [await GET(), await PUT(input({})), await POST(input({}, "POST"))]) expect(response.status).toBe(403);
    for (const fn of [doubles.settings, doubles.lock, doubles.scope, doubles.write, doubles.queue]) expect(fn).not.toHaveBeenCalled();
  });
  it("rejects forged scopes, credentials and policy combinations", async () => {
    for (const invalid of [
      { allowSearch: false }, { allowRead: false }, { intervalMinutes: 0 }, { intervalMinutes: 16 },
      { allowPlan: "yes" }, { token: "x" }, { url: "https://example.invalid" }, { workspaceId: "other" },
    ]) expect((await PUT(input({ revision: 0, policy: { ...policy, ...invalid } }))).status).toBe(422);
    expect((await POST(input({ action: "probe", revision: 0, libraryId: "other" }, "POST"))).status).toBe(422);
    expect((await PUT(input({ revision: 0, policy }, "PUT", { "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await POST(input({ action: "probe", revision: 0 }, "POST", { "content-type": "text/plain" }))).status).toBe(415);
    expect(doubles.lock).not.toHaveBeenCalled();
    expect(doubles.queue).not.toHaveBeenCalled();
  });
  it("changes only restricted settings and rejects stale browser saves", async () => {
    const changes: OmniSettings = { revision: 0, policy: { ...policy, intervalMinutes: 60, allowImages: false } };
    const first = await PUT(input(changes));
    expect(first.status).toBe(200);
    expect(OmniCenter.parse(await first.json())).toMatchObject({ ...changes, revision: 1 });
    expect(doubles.lock).toHaveBeenCalledOnce();
    expect(doubles.write.mock.calls[0]![0].update).toEqual({
      updatedById: "operator", omniPolicy: { ...changes, revision: 1 },
    });
    expect((await PUT(input({ revision: 0, policy }))).status).toBe(409);
    expect(doubles.write).toHaveBeenCalledOnce();
    expect((await readOmniPolicy()).allowImages).toBe(false);
    expect(doubles.queue).not.toHaveBeenCalled();
  });
});

describe("Omni center receipts", () => {
  it.each([
    ["SNAPSHOT_CAPACITY", "暂存空间不足"],
    ["DAILY_IMAGE_LIMIT", "今日剩余接收额度"],
    ["IMAGE_BATCH_EXCEEDS_DAY", "初始化版本和图片数"],
    ["unknown-private", "检查发布源和接收权限"],
  ])("explains %s without exposing the worker payload", async (failureCode, reason) => {
    doubles.task.mockImplementation(async ({ where }) => where.kind === "OMNI_CONNECTION_TEST" ? null :
      task("sync", { failureCode, message: "private-network-url" }, "FAILED"));
    const view = OmniCenter.parse(await (await GET()).json());
    expect(view.sync?.message).toContain(reason);
    expect(JSON.stringify(view)).not.toContain("private");
  });

  it("exposes only validated, scope-bound counts and per-channel probe outcomes", async () => {
    const response = await GET();
    expect(response.headers.get("cache-control")).toContain("no-store");
    const view = OmniCenter.parse(await response.json());
    expect(view.publisher).toMatchObject({ lastSyncAt: at.toISOString(), lastWithdrawalAt: null, lastReceipt: counters });
    expect(view.probe).toMatchObject({ status: "FAILED", publisher: true, methods: false });
    expect(view.probe?.message).toContain("暂无发布");
    expect(JSON.stringify(view)).not.toMatch(/private|company|operator|token/);
    for (const [{ where, select }] of doubles.task.mock.calls) {
      expect(where.inspirationLibraryId).toBe("company");
      expect(select).not.toHaveProperty("inputJson");
      expect(select).not.toHaveProperty("error");
      if (where.kind === "OMNI_CONNECTION_TEST") expect(where).toMatchObject({
        workspaceId: "team", inputJson: { path: ["revision"], equals: 0 }, AND: [
          { inputJson: { path: ["publisher"], equals: true } },
          { inputJson: { path: ["methods"], equals: true } },
        ],
      });
    }
  });
  it("hides stale and unrelated change counts even for the same shared library", async () => {
    doubles.state.mockResolvedValueOnce({ activeRelease: "r3", lastSyncAt: at });
    expect((await (await GET()).json()).publisher.lastReceipt).toBeNull();
    doubles.state.mockResolvedValueOnce({ activeRelease: "r2", lastSyncAt: new Date(+at + 1000) });
    expect((await (await GET()).json()).publisher.lastReceipt).toBeNull();
  });
  it("does not fetch history for unauthorized members or disabled deployments", async () => {
    doubles.scope.mockResolvedValueOnce(null);
    const first = OmniCenter.parse(await (await GET()).json());
    expect(first.publisher).toMatchObject({ source: "unconfigured", canSync: false, automaticAllowed: false, lastReceipt: null });
    doubles.enabled.mockReturnValue(false);
    const off = OmniCenter.parse(await (await GET()).json());
    expect(off.publisher.enabled).toBe(false);
    expect(off.canProbe).toBe(false);
    expect(doubles.task).not.toHaveBeenCalled();
    expect(doubles.state).not.toHaveBeenCalled();
  });
  it("marks expired tasks and invalid proof as failed without leaking job errors", async () => {
    doubles.task.mockImplementation(async ({ where }) => where.kind === "OMNI_CONNECTION_TEST"
      ? task("probe", { publisher: "connected", methods: "connected", accessKey: "private" })
      : { ...task("sync", { libraryId: "wrong", receipt }, "RUNNING"), expiresAt: new Date(0) });
    const view = OmniCenter.parse(await (await GET()).json());
    expect(view.sync?.status).toBe("FAILED");
    expect(view.publisher.lastReceipt).toBeNull();
    expect(view.probe?.status).toBe("FAILED");
    expect(view.probe?.methods).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain("private");
  });
  it.each([
    ["connected", "历史检索成功，详情尚未核实"],
    ["search-only", "仅验证检索"],
    ["detail-verified", "方法检索与版本详情已核对"],
  ])("keeps the recorded method verification level for %s", async (methods, note) => {
    doubles.task.mockImplementation(async ({where}) => where.kind === "OMNI_CONNECTION_TEST"
      ? task("probe", {publisher:"disabled",methods}) : null);
    const view = OmniCenter.parse(await (await GET()).json());
    expect(view.probe?.message).toContain(note);
  });

  it.each(["sync", "probe"])("queues %s without sending or claiming an outcome", async action => {
    doubles.queue.mockResolvedValue({ id: "ticket", status: "PENDING", inputJson: "private" });
    const response = await POST(input({ action, revision: 4 }, "POST"));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ taskId: "ticket" });
    expect(doubles.queue).toHaveBeenCalledWith("operator", action, 4);
    expect(doubles.queue).toHaveBeenCalledOnce();
    expect(doubles.write).not.toHaveBeenCalled();
  });
});
