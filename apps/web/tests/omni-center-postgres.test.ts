// Run this singleton-settings test serially, only in the temporary Sol test database.
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { Prisma, prisma } from "@brandai/db";
import { InspirationReceiveStatus, OmniCenter } from "@brandai/contracts";
import { GET as getStatus, POST, PUT } from "@/app/api/admin/inspiration/omni/route";
const GET = () => getStatus(new Request('http://localhost/api/admin/inspiration/omni'));
import { GET as overview, POST as receive, PUT as edit } from "@/app/api/workspaces/[wsId]/inspiration/sync/route";
import { queueDueCompanySync } from "@/lib/inspiration/sync-schedule";
import { readOmniSettings } from "@/lib/omni-policy";
import { createChat } from "@/lib/inspiration/service";

const actor = vi.hoisted(() => ({ id: "" }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { ...actor, email: actor.id + "@example.invalid" } }) }));
const db = process.env.SOL_AGENT_TEST_DB;
const input = (body: unknown, method = "PUT") => new Request("http://127.0.0.1/api/admin/inspiration/omni", {
  method, body: JSON.stringify(body), headers: { "content-type": "application/json" },
});

it.skipIf(!db)("persists one concurrent policy edit, isolates library receipts and blocks image intake before quota", async () => {
  if (db !== process.env.DATABASE_URL || new URL(db!).hostname !== "127.0.0.1" ||
      new URL(db!).pathname !== "/sol_agent_test") throw Error("Dedicated loopback database required");
  const owner = randomUUID(), outsideAdmin = randomUUID(), viewer = randomUUID();
  const workspaceId = randomUUID(), libraryId = randomUUID();
  const where = { id: "singleton" };
  const before = await prisma.appSetting.findUnique({ where, select: {
    omniPolicy: true, updatedById: true, updatedAt: true, registrationOpen: true,
  } });
  const blocked = vi.fn(() => { throw new Error("Network forbidden"); });
  vi.stubGlobal("fetch", blocked);
  try {
    vi.stubEnv("ADMIN_EMAILS", "");
    vi.stubEnv("SOL_OMNI_METHODS_ENABLED", "false");
    vi.stubEnv("INSPIRATION_ENABLED", "true");
    vi.stubEnv("INSPIRATION_SHARED_LIBRARY_ID", libraryId);
    vi.stubEnv("INSPIRATION_SHARED_PUBLISHER_TRANSPORT", "http");
    vi.stubEnv("INSPIRATION_SHARED_PUBLISHER_URL", "https://publisher.example.invalid/releases");
    vi.stubEnv("INSPIRATION_RECEIVER_ORIGIN", "https://receiver.example.invalid");
    vi.stubEnv("INSPIRATION_READ_TOKEN", "fixture-only");
    vi.stubEnv("INSPIRATION_TRUSTED_KEYS_JSON", JSON.stringify({ test: "fixture-only" }));
    vi.stubEnv("INSPIRATION_CONTENT_SYNC_MODE", "manual");
    await prisma.user.createMany({ data: [owner, outsideAdmin, viewer].map(id => ({
      id, email: id + "@example.invalid", isActive: true, isAdmin: id !== viewer,
    })) });
    await prisma.brandWorkspace.create({ data: { id: workspaceId, ownerId: owner, name: "隔离工作区" } });
    await prisma.inspirationLibraryIdentity.create({ data: { id: libraryId, ownerId: owner } });
    await prisma.inspirationLibrary.create({ data: { id: libraryId, ownerId: owner, kind: "SHARED" } });
    const now = new Date();
    await prisma.inspirationState.create({ data: { libraryId, lastSyncAt: now, activeRelease: "fixture-release" } });
    const receipt = {
      source: "publisher", fromReleaseId: null, toReleaseId: "fixture-release",
      added: 2, updated: 0, removed: 1, unchanged: 10, newImages: 2, initializedImages: 0,
    };
    await prisma.inspirationLibraryTask.create({ data: {
      workspaceId, inspirationLibraryId: libraryId, kind: "INSPIRATION_SYNC", status: "SUCCEEDED",
      resultJson: { libraryId, receipt }, inputJson: { internal: "must-not-leak" },
    } });
    actor.id = viewer;
    expect((await GET()).status).toBe(403);
    expect((await PUT(input({}))).status).toBe(403);
    actor.id = outsideAdmin;
    const outsider = OmniCenter.parse(await (await GET()).json());
    expect(outsider.publisher.lastSyncAt).toBeNull();
    expect(outsider.publisher.canSync).toBe(false);
    expect(outsider.sync).toBeNull();
    expect((await POST(input({ action: "sync", revision: outsider.revision }, "POST"))).status).toBe(403);
    actor.id = owner;
    const initial = OmniCenter.parse(await (await GET()).json());
    expect(initial.publisher).toMatchObject({ automaticAllowed: false, canSync: true,
      lastSyncAt: now.toISOString(), lastReceipt: { added: 2, removed: 1 } });
    expect(JSON.stringify(initial)).not.toContain("must-not-leak");
    const responses = await Promise.all([true, false].map(independentFallback => PUT(input({
      revision: initial.revision, policy: { ...initial.policy, allowImages: false, independentFallback },
    }))));
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const updated = await readOmniSettings();
    expect(updated).toMatchObject({ revision: initial.revision + 1, policy: { allowImages: false } });
    expect(OmniCenter.parse(await (await GET()).json())).toMatchObject(updated);
    expect((await prisma.appSetting.findUniqueOrThrow({ where, select: { registrationOpen: true } })).registrationOpen)
      .toBe(before?.registrationOpen ?? false);
    expect((await POST(input({ action: "sync", revision: initial.revision }, "POST"))).status).toBe(409);
    await expect(createChat(workspaceId, owner, {
      libraryId, requestId: randomUUID(), question: "查看颜色", selectedImages: [{ caseId: "example", imageId: "01", revision: 1 }],
    })).rejects.toMatchObject({ status: 403 });
    expect(await prisma.inspirationChat.count({ where: { workspaceId } })).toBe(0);
    expect(await prisma.inspirationLibraryTask.count({ where: { workspaceId } })).toBe(1);
    expect(blocked).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    const own = { id: "singleton", updatedById: owner };
    if (before) await prisma.appSetting.updateMany({ where: own, data: {
      updatedAt: before.updatedAt, updatedById: before.updatedById,
      omniPolicy: before.omniPolicy === null ? Prisma.DbNull : before.omniPolicy as Prisma.InputJsonValue,
    } });
    else await prisma.appSetting.deleteMany({ where: own });
    await prisma.inspirationLibraryTask.deleteMany({ where: { workspaceId } });
    await prisma.inspirationLibrary.deleteMany({ where: { id: libraryId } });
    await prisma.inspirationLibraryIdentity.deleteMany({ where: { id: libraryId } });
    await prisma.brandWorkspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [owner, outsideAdmin, viewer] } } });
  }
}, 15_000);

it.skipIf(!db)("shares one intake policy, keeps observers read-only and invalidates outstanding work on pause", async () => {
  if (db !== process.env.DATABASE_URL || new URL(db!).hostname !== "127.0.0.1" ||
      new URL(db!).pathname !== "/sol_agent_test") throw Error("Dedicated loopback database required");
  const admin = randomUUID(), viewer = randomUUID(), outsider = randomUUID();
  const workspaceId = randomUUID(), libraryId = randomUUID();
  const before = await prisma.appSetting.findUnique({ where: { id: "singleton" } });
  const context = { params: Promise.resolve({ wsId: workspaceId }) };
  const url = "http://127.0.0.1/api/workspaces/" + workspaceId + "/inspiration/sync";
  const request = (method = "GET", body?: unknown, user = actor.id) => new Request(url, {
    method, headers: { "content-type": "application/json", "X-Novart-User": user }, body: JSON.stringify(body),
  });
  const gallery = async () => InspirationReceiveStatus.parse(await (await overview(request(), context)).json());
  const adminView = async () => OmniCenter.parse(await (await GET()).json());
  const update = (value: unknown) => edit(request("PUT", value), context);
  const where = { inspirationLibraryId: libraryId, kind: "INSPIRATION_SYNC" };
  const blocked = vi.fn(() => { throw new Error("External requests are forbidden"); });
  vi.stubGlobal("fetch", blocked);
  try {
    for (const [key, value] of Object.entries({
      ADMIN_EMAILS: "", INSPIRATION_ENABLED: "true", INSPIRATION_CONTENT_SYNC_MODE: "automatic",
      INSPIRATION_SHARED_LIBRARY_ID: libraryId, INSPIRATION_RECEIVER_ORIGIN: "https://receiver.example.invalid",
      INSPIRATION_SHARED_PUBLISHER_TRANSPORT: "http", INSPIRATION_SHARED_PUBLISHER_URL: "https://publisher.example.invalid",
      INSPIRATION_TRUSTED_KEYS_JSON: '{"local":"fixture-only"}', INSPIRATION_READ_TOKEN: "fixture-only",
      SOL_OMNI_METHODS_ENABLED: "false",
    })) vi.stubEnv(key, value);
    await prisma.user.createMany({ data: [admin, viewer, outsider].map(id => ({
      id, email: id + "@example.invalid", isActive: true, isAdmin: id !== viewer,
    })) });
    await prisma.brandWorkspace.create({ data: { id: workspaceId, ownerId: admin, name: "接收设置联验" } });
    await prisma.membership.create({ data: { userId: viewer, workspaceId, role: "VIEWER" } });
    await prisma.inspirationLibraryIdentity.create({ data: { id: libraryId, ownerId: admin } });
    await prisma.inspirationLibrary.create({ data: { id: libraryId, ownerId: admin, kind: "SHARED" } });
    const at = new Date(1_700_000_000_000);
    await prisma.inspirationState.create({ data: { libraryId, lastSyncAt: at, activeRelease: "old" } });
    const receipt = { source: "publisher", fromReleaseId: null, toReleaseId: "old", added: 5, removed: 0,
      updated: 0, unchanged: 0, newImages: 3, initializedImages: 0 };
    await prisma.inspirationLibraryTask.create({ data: {
      ...where, workspaceId, status: "SUCCEEDED", inputJson: { private: "not-for-gallery" },
      resultJson: { libraryId, receipt, private: "not-for-gallery" },
    } });
    actor.id = admin;
    const old = await adminView();
    const pause = { revision: old.revision, libraryId, receiveEnabled: false, autoSync: true, intervalMinutes: 60 };
    expect((await gallery()).reception).toMatchObject({ canManage: true, automaticAllowed: true, lastReceipt: receipt });
    expect((await update({ ...pause, allowImages: true })).status).toBe(422);
    expect((await update({ ...pause, libraryId: "different" })).status).toBe(409);
    expect((await edit(request("PUT", pause, viewer), context)).status).toBe(409);
    actor.id = outsider;
    expect((await update(pause)).status).toBe(404);
    expect((await PUT(input({ revision: old.revision, policy: { ...old.policy, receiveEnabled: false } }))).status).toBe(403);
    actor.id = viewer;
    const limited = await gallery();
    expect(limited).toMatchObject({ canReceive: false, reception: { canManage: false, history: [{ receipt }] } });
    expect(JSON.stringify(limited)).not.toMatch(/not-for-gallery|allowImages|allowSearch/);
    expect((await update(pause)).status).toBe(403);
    actor.id = admin;
    expect((await receive(request("POST"), context)).status).toBe(202);
    const pending = await prisma.inspirationLibraryTask.findFirstOrThrow({ where: { ...where, status: "PENDING" } });
    const edits = await Promise.all([update(pause), update(pause)]);
    expect(edits.map(r => r.status).sort()).toEqual([200, 409]);
    const paused = await adminView();
    expect(paused.publisher).toMatchObject({ canSync: false, canManage: true, automaticAllowed: true });
    expect(paused.policy).toEqual({ ...old.policy, receiveEnabled: false, intervalMinutes: 60 });
    expect(paused.sync).toMatchObject({ id: pending.id, status: "FAILED", stopReason: "paused" });
    expect(await gallery()).toMatchObject({ canReceive: false, reception: { receiveEnabled: false, lastReceipt: receipt },
      task: { id: pending.id, stopReason: "paused" } });
    expect((await receive(request("POST"), context)).status).toBe(409);
    expect((await POST(input({ action: "sync", revision: paused.revision }, "POST"))).status).toBe(409);
    expect((await PUT(input({ revision: old.revision, policy: old.policy }))).status).toBe(409);
    await queueDueCompanySync();
    expect(await prisma.inspirationLibraryTask.count({ where })).toBe(2);
    expect((await PUT(input({ revision: paused.revision, policy: { ...paused.policy, receiveEnabled: true, autoSync: false } }))).status).toBe(200);
    const manual = await gallery();
    expect(manual).toMatchObject({ canReceive: true, mode: "manual", reception: { autoSync: false, intervalMinutes: 60 } });
    await queueDueCompanySync();
    expect(await prisma.inspirationLibraryTask.count({ where })).toBe(2);
    expect((await receive(request("POST"), context)).status).toBe(202);
    expect(await prisma.inspirationLibraryTask.findUnique({ where: { id: pending.id } })).toMatchObject({ status: "FAILED" });
    vi.stubEnv("INSPIRATION_CONTENT_SYNC_MODE", "manual");
    const automatic = { ...pause, revision: manual.reception!.revision, receiveEnabled: true };
    expect((await update(automatic)).status).toBe(409);
    vi.stubEnv("INSPIRATION_CONTENT_SYNC_MODE", "automatic");
    expect((await update(automatic)).status).toBe(200);
    expect(await gallery()).toMatchObject({ mode: "automatic", reception: { autoSync: true } });
    expect((await adminView()).policy).toMatchObject({ receiveEnabled: true, autoSync: true, intervalMinutes: 60 });
    await prisma.inspirationLibraryTask.createMany({ data: Array.from({ length: 5 }, () => ({
      ...where, workspaceId, status: "FAILED" as const, error: "private-transport-error",
    })) });
    const recent = (await gallery()).reception!;
    expect(recent.history).toHaveLength(5);
    expect(JSON.stringify(recent.history)).not.toContain("private-transport-error");
    expect(recent.lastReceipt).toEqual(receipt);
    await prisma.inspirationState.update({ where: { libraryId }, data: { activeRelease: "other" } });
    expect((await gallery()).reception?.lastReceipt).toBeNull();
    expect(blocked).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    const owned = { id: "singleton", updatedById: admin };
    if (before) await prisma.appSetting.updateMany({ where: owned, data: {
      updatedById: before.updatedById, updatedAt: before.updatedAt,
      omniPolicy: before.omniPolicy === null ? Prisma.DbNull : before.omniPolicy as Prisma.InputJsonValue,
    } });
    else await prisma.appSetting.deleteMany({ where: owned });
    await prisma.inspirationLibraryTask.deleteMany({ where });
    await prisma.inspirationLibrary.deleteMany({ where: { id: libraryId } });
    await prisma.inspirationLibraryIdentity.deleteMany({ where: { id: libraryId } });
    await prisma.brandWorkspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [admin, outsider, viewer] } } });
  }
}, 20_000);
