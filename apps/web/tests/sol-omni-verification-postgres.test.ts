import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import type { Job } from "bullmq";
import { Prisma, prisma } from "@brandai/db";
import { readOmniSettings, saveOmniSettings } from "@/lib/omni-policy";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getTask } from "@/lib/async-tasks";
import { createOmniMethodTool, type OmniMethodKey } from "@/lib/sol-omni-methods";
import { dispatchOmniVerifications, omniBriefDigest, runOmniVerification, verifyOmniBrief } from "@/lib/sol-omni-verification";
import { runStudioCopywriting } from "@/lib/workers/studio-copywriting.worker";
import { detail, http, resetReader, response, search, stubReader } from "./sol-omni-methods-fixture";

vi.mock("@/lib/api", async () => ({ ApiException: (await import("@/lib/api-exception")).ApiException }));
vi.mock("@/lib/queue", () => ({ connection: {}, queuePrefix: "isolated-methods", enqueueImagePreview: vi.fn() }));
const queue = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock("@/lib/studio-bounded-queue", () => ({
  createStudioBoundedQueue: (name: string) => ({
    run: async (op: (q: typeof queue, current: () => void) => Promise<void>) => {
      expect(name).toBe("studio-copywriting");
      await op(queue, () => {});
      return true;
    },
  }),
}));
vi.mock("@/lib/sol-omni-methods-protocol", async original => {
  const protocol = await original<typeof import("@/lib/sol-omni-methods-protocol")>();
  return { ...protocol, OMNI_ORIGIN_HASH: protocol.omniDigest("https://omni.invalid") };
});
vi.mock("node:fs/promises", async original => ({
  ...await original<typeof import("node:fs/promises")>(), open: vi.fn(),
}));

const db = process.env.SOL_AGENT_TEST_DB;
const isolated = !!db && db === process.env.DATABASE_URL && new URL(db).hostname === "127.0.0.1" &&
  new URL(db).pathname === "/sol_agent_test";
const scope = { workspaceId: randomUUID(), userId: randomUUID(), projectId: randomUUID() };
const { workspaceId, userId, projectId } = scope;
const ownerId = randomUUID();
const briefId = () => "spb_" + randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
const kind = "SOL_OMNI_METHOD_VERIFY_V1";
const session = { id: "a".repeat(64) };
const data = (keys: OmniMethodKey[]) => ({
  userId, session, planner: "dsh", pilotBindingId: "test-binding", seenMethods: keys,
});

async function seed() {
  const seen: OmniMethodKey[] = [];
  const tool = createOmniMethodTool({ scope, validateTask: async () => {}, remember: async keys => { seen.push(...keys); } });
  http.mockResolvedValueOnce(response(search));
  const hits = await tool.search({ q: "系列" });
  if (!("items" in hits) || hits.status !== "found") throw new Error("Synthetic search failed");
  http.mockResolvedValueOnce(response(detail));
  const read = await tool.read({ methodRef: hits.items[0]!.methodRef });
  expect(read.status).toBe("read");
  http.mockClear();
  vi.mocked(open).mockClear();
  const row = await prisma.asyncTask.create({ data: {
    id: briefId(), workspaceId, refId: projectId, kind: "SOL_POSTER_BRIEF_V1", status: "SUCCEEDED",
    inputJson: data([seen[1]!]), resultJson: { review: { recommendation: "保持间距" } },
  } });
  return { row, keys: seen };
}

async function issue(id: string) {
  const result = await verifyOmniBrief(scope, id);
  if (result.status !== "pending") throw new Error("Expected a fresh ticket");
  return result.ticket;
}

(db ? describe : describe.skip)("Omni preview recheck on isolated PostgreSQL", () => {
  beforeAll(async () => {
    if (!isolated) throw new Error("Requires dedicated loopback database");
    await prisma.user.createMany({ data: [ownerId, userId].map(id => ({ id, email: id + "@example.invalid" })) });
    await prisma.brandWorkspace.create({ data: { id: workspaceId, ownerId, name: "Method test" } });
    await prisma.membership.create({ data: { userId, workspaceId, role: "EDITOR" } });
    await prisma.project.create({ data: { id: projectId, workspaceId, name: "Project" } });
  });
  beforeEach(async () => {
    if (!isolated) throw new Error("Requires dedicated loopback database");
    stubReader(scope);
    await prisma.membership.updateMany({ where: { workspaceId, userId }, data: { role: "EDITOR" } });
    await prisma.project.updateMany({ where: { workspaceId, id: projectId }, data: { archivedAt: null } });
  });
  afterEach(async () => {
    resetReader();
    queue.add.mockReset();
    if (isolated) await prisma.asyncTask.deleteMany({ where: { workspaceId, kind: { in: [kind, "SOL_POSTER_BRIEF_V1"] } } });
  });
  afterAll(async () => {
    if (!isolated) return;
    await prisma.project.deleteMany({ where: { id: projectId, workspaceId } });
    await prisma.membership.deleteMany({ where: { workspaceId, userId } });
    await prisma.brandWorkspace.deleteMany({ where: { id: workspaceId, ownerId } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, userId] } } });
  });

  it("queues only IDs, dispatches once under contention and allows exactly one scoped consumption", async () => {
    const { row } = await seed();
    const [one, two] = await Promise.all([issue(row.id), issue(row.id)]);
    expect(two).toBe(one);
    expect(await verifyOmniBrief(scope, row.id, one)).toEqual({ status: "pending", ticket: one });
    expect(await getTask(workspaceId, one, userId)).toBeNull();
    expect(await getTask(workspaceId, one, ownerId)).toBeNull();
    expect(http).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await dispatchOmniVerifications();
    expect(queue.add).toHaveBeenCalledOnce();
    expect(queue.add).toHaveBeenCalledWith("sol-omni-verify", { taskId: one }, {
      jobId: one, attempts: 1, removeOnComplete: true, removeOnFail: true,
    });
    const [name, data] = queue.add.mock.calls[0]!;
    const job = { name, data } as Job<{ taskId: string }>;
    http.mockResolvedValueOnce(response(detail));
    await Promise.all([runStudioCopywriting(job), runStudioCopywriting(job)]);
    expect(http).toHaveBeenCalledOnce();
    const proof = omniBriefDigest(row);
    const ticket = await prisma.asyncTask.findUniqueOrThrow({ where: { id: one } });
    expect(ticket).toMatchObject({ status: "SUCCEEDED", resultJson: null });
    expect(ticket.inputJson).toEqual({ userId, briefId: row.id, proof });
    expect(await verifyOmniBrief({ ...scope, userId: ownerId }, row.id, one)).toEqual({ status: "unavailable" });
    expect(await verifyOmniBrief({ ...scope, projectId: ownerId }, row.id, one)).toEqual({ status: "unavailable" });
    const results = await Promise.all([verifyOmniBrief(scope, row.id, one), verifyOmniBrief(scope, row.id, one)]);
    expect(results).toHaveLength(2);
    expect(results).toContainEqual({ status: "verified", proof });
    expect(results).toContainEqual({ status: "unavailable" });
    expect(await verifyOmniBrief(scope, row.id, one)).toEqual({ status: "unavailable" });
    expect(await issue(row.id)).not.toBe(one);
  });

  it("drops a ready proof after the admin pauses plan use and never reopens through an old ticket",async()=>{
    const { row }=await seed();
    const ticket=await issue(row.id);
    http.mockResolvedValueOnce(response(detail));
    await runOmniVerification(ticket);
    const where={id:"singleton"};
    const before=await prisma.appSetting.findUnique({where,select:{omniPolicy:true,updatedById:true,updatedAt:true}});
    const settings=await readOmniSettings();
    try {
      const paused=await saveOmniSettings(ownerId,{revision:settings.revision,policy:{...settings.policy,allowPlan:false}});
      const calls=http.mock.calls.length;
      expect(await verifyOmniBrief(scope,row.id,ticket)).toEqual({status:"unavailable"});
      expect(await verifyOmniBrief(scope,row.id)).toEqual({status:"unavailable"});
      await saveOmniSettings(ownerId,{revision:paused.revision,policy:settings.policy});
      expect(await verifyOmniBrief(scope,row.id,ticket)).toEqual({status:"unavailable"});
      expect(await issue(row.id)).not.toEqual(ticket);
      expect(http.mock.calls).toHaveLength(calls);
    } finally {
      if(before)await prisma.appSetting.update({where,data:{...before,
        omniPolicy:before.omniPolicy===null ? Prisma.DbNull : before.omniPolicy as Prisma.InputJsonValue}});
      else await prisma.appSetting.deleteMany({where});
    }
  });

  it("the worker holds no project lock during HTTPS and discards late replies after withdrawal", async () => {
    const { row, keys } = await seed();
    const ticket = await issue(row.id);
    let unlocked = false;
    http.mockImplementationOnce(async () => {
      await prisma.$transaction(async tx => {
        const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(20261126, hashtext(${workspaceId})) AS ok`;
        unlocked = !!lock?.ok;
        await tx.asyncTask.update({ where: { id: row.id }, data: {
          inputJson: { ...data([keys[1]!]), withdrawnAt: new Date().toISOString() },
        } });
      });
      return response(detail);
    });
    await runOmniVerification(ticket);
    expect(unlocked).toBe(true);
    expect((await prisma.asyncTask.findUniqueOrThrow({ where: { id: ticket } })).status).toBe("FAILED");
    expect(await verifyOmniBrief(scope, row.id, ticket)).toEqual({ status: "unavailable" });
    await runOmniVerification(ticket);
    expect(http).toHaveBeenCalledOnce();
  });

  it("rejects cross-project access, missing method state, revoked membership and stopped siblings", async () => {
    const { row, keys } = await seed();
    expect(await verifyOmniBrief({ ...scope, workspaceId: ownerId }, row.id)).toEqual({ status: "unavailable" });
    expect(await verifyOmniBrief({ ...scope, userId: ownerId }, row.id)).toEqual({ status: "unavailable" });
    await prisma.asyncTask.update({ where: { id: row.id }, data: { inputJson: data([]) } });
    expect(await verifyOmniBrief(scope, row.id)).toEqual({ status: "unavailable" });
    await prisma.asyncTask.update({ where: { id: row.id }, data: { inputJson: data([keys[0]!]) } });
    const ticket = await issue(row.id);
    await prisma.membership.updateMany({ where: { workspaceId, userId }, data: { role: "VIEWER" } });
    await runOmniVerification(ticket);
    expect(await verifyOmniBrief(scope, row.id, ticket)).toEqual({ status: "unavailable" });
    await prisma.membership.updateMany({ where: { workspaceId, userId }, data: { role: "EDITOR" } });
    await prisma.asyncTask.create({ data: {
      id: briefId(), workspaceId, refId: projectId, kind: row.kind, status: "FAILED",
      inputJson: { userId, session, sessionStopped: true },
    } });
    expect(await verifyOmniBrief(scope, row.id)).toEqual({ status: "unavailable" });
    expect(http).not.toHaveBeenCalled();
  });

  it("a verified ticket cannot be transferred, replayed after mutation or consumed after expiry", async () => {
    const { row, keys } = await seed();
    const peer = await prisma.asyncTask.create({ data: { id: briefId(), workspaceId, refId: projectId, kind: row.kind,
      status: "SUCCEEDED", inputJson: data([keys[1]!]), resultJson: { review: { recommendation: "相同方案" } } } });
    const t = await issue(row.id);
    http.mockResolvedValueOnce(response(detail));
    await runOmniVerification(t);
    expect(await verifyOmniBrief(scope, peer.id, t)).toEqual({ status: "unavailable" });
    await prisma.asyncTask.update({ where: { id: row.id }, data: { resultJson: { review: { recommendation: "已变化" } } } });
    expect(await verifyOmniBrief(scope, row.id, t)).toEqual({ status: "unavailable" });
    const second = await issue(peer.id);
    http.mockResolvedValueOnce(response(detail));
    await runOmniVerification(second);
    await prisma.asyncTask.update({ where: { id: second }, data: { expiresAt: new Date(Date.now() - 100) } });
    expect(await verifyOmniBrief(scope, peer.id, second)).toEqual({ status: "unavailable" });
    vi.stubEnv("SOL_OMNI_METHODS_ENABLED", "false");
    expect(await verifyOmniBrief(scope, row.id)).toEqual({ status: "unavailable" });
  });

  it("a denied method blocks the proof and duplicate dispatch cannot recheck it automatically", async () => {
    const { row } = await seed();
    const t = await issue(row.id);
    http.mockResolvedValueOnce(response({}, 404));
    await runOmniVerification(t);
    await runOmniVerification(t);
    expect(http).toHaveBeenCalledOnce();
    expect(await verifyOmniBrief(scope, row.id, t)).toEqual({ status: "unavailable" });
    await dispatchOmniVerifications();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("a stale queued job cannot touch the ticket in an unrelated Worker role or deployment", async () => {
    const { row } = await seed();
    const ticket = await issue(row.id);
    vi.stubEnv("DF_WORKER_ROLE", "generate");
    await dispatchOmniVerifications();
    await runOmniVerification(ticket);
    vi.stubEnv("DF_WORKER_ROLE", "all");
    vi.stubEnv("VITE_GIT_BRANCH", "main");
    await dispatchOmniVerifications();
    await runOmniVerification(ticket);
    expect(await prisma.asyncTask.findUnique({ where: { id: ticket }, select: { status: true } })).toEqual({ status: "PENDING" });
    expect(queue.add).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
  });

  it("bounds active work and cleans up only the expired ticket rows in this preview workspace", async () => {
    const { row, keys } = await seed();
    const first = await issue(row.id);
    for (let i = 0; i < 4; i++) {
      const peer = await prisma.asyncTask.create({ data: { id: briefId(), workspaceId, refId: projectId, kind: row.kind,
        status: "SUCCEEDED", inputJson: data([keys[1]!]), resultJson: { test: i } } });
      expect((await verifyOmniBrief(scope, peer.id)).status).toBe(i === 3 ? "unavailable" : "pending");
    }
    await prisma.asyncTask.update({ where: { id: first }, data: { createdAt: new Date(Date.now() - 120_000), expiresAt: new Date(Date.now() - 100) } });
    await dispatchOmniVerifications();
    expect(queue.add).toHaveBeenCalledTimes(3);
    expect(await prisma.asyncTask.findUnique({ where: { id: first } })).toBeNull();
    expect(await prisma.asyncTask.count({ where: { workspaceId, kind: row.kind } })).toBe(5);
  });
});
