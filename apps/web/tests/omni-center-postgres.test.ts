// Run this singleton-settings test serially, only in the temporary Sol test database.
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { Prisma, prisma } from "@brandai/db";
import { OmniCenter } from "@brandai/contracts";
import { GET, POST, PUT } from "@/app/api/admin/inspiration/omni/route";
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
