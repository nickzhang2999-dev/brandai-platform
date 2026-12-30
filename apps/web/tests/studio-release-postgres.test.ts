import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import { IMAGE26_MODEL } from "../src/lib/image-model-upgrade";
import { requireConversationLease } from "../src/lib/studio-generation";

vi.mock("../src/lib/api", () => ({ ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } } }));
vi.mock("../src/lib/studio-generation-queue", () => ({}));
vi.mock("../src/lib/studio-generation-policy", () => ({}));
vi.mock("../src/lib/studio-generation-artifacts", () => ({}));
vi.mock("../src/lib/quota", () => ({}));
vi.mock("../src/lib/studio-materials", () => ({}));
vi.mock("../src/lib/workspace", () => ({}));

const db = process.env.WRITING_TEST_DATABASE_URL;
const suite = db ? describe : describe.skip;
suite("Studio release gates in isolated PostgreSQL", () => {
  beforeAll(() => {
    const url = new URL(db!);
    if (url.hostname !== "127.0.0.1" || url.pathname !== "/nova_writing_test" || process.env.DATABASE_URL !== db) throw new Error("Explicit isolated database required");
  });
  afterAll(() => prisma.$disconnect());

  it.each(["UTC", "Asia/Shanghai", "America/Los_Angeles"])("uses UTC leases and checks ownership in %s", async zone => {
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('TimeZone', ${zone}, true)`;
      const userId = randomUUID(), workspaceId = randomUUID(), projectId = randomUUID();
      await tx.user.create({ data: { id: userId, email: userId + "@example.invalid" } });
      await tx.brandWorkspace.create({ data: { id: workspaceId, name: "Lease test", ownerId: userId } });
      await tx.project.create({ data: { id: projectId, workspaceId, name: "Test" } });
      const c = await tx.studioConversation.create({ data: { workspaceId, userId, projectId } });
      const lease = { messageId: randomUUID(), attemptToken: randomUUID() };
      const where = { id: lease.messageId };
      await tx.studioConversationMessage.create({ data: { ...where, conversationId: c.id, mutationId: randomUUID(),
        text: "test", references: [], input: {}, payloadHash: "0".repeat(64), acceptedCanvas: "",
        status: "RUNNING", attemptToken: lease.attemptToken, expiresAt: new Date(Date.now() + 360_000) } });
      const check = () => requireConversationLease(tx, workspaceId, userId, projectId, lease);
      await check();
      await expect(requireConversationLease(tx, workspaceId, "other", projectId, lease)).rejects.toMatchObject({ status: 409 });
      await expect(requireConversationLease(tx, workspaceId, userId, projectId, { ...lease, attemptToken: "stale" })).rejects.toMatchObject({ status: 409 });
      await tx.studioConversationMessage.update({ where, data: { expiresAt: new Date(Date.now() - 60_000) } });
      await expect(check()).rejects.toMatchObject({ status: 409 });
      await tx.user.delete({ where: { id: userId } });
    });
  });

  it("requires a matching success and never creates its own receipt", async () => {
    const workspaceId = "release-test-" + randomUUID(), kind = "IMAGE_MODEL_UPGRADE";
    const run = () => spawnSync(process.execPath, ["scripts/check-studio-release.cjs"], { encoding: "utf8", timeout: 10000 });
    try {
      await prisma.usageLog.createMany({ data: [
        { workspaceId, kind, model: IMAGE26_MODEL, status: "FAILED" },
        { workspaceId, kind, model: "different-model", status: "SUCCEEDED" },
        { workspaceId, kind: "GENERATE", model: IMAGE26_MODEL, status: "SUCCEEDED" },
      ] });
      const missing = run();
      expect(missing.status).toBe(1);
      expect(JSON.parse(missing.stdout)).toMatchObject({ prior_image26_success: false });
      await prisma.usageLog.create({ data: { workspaceId, kind, model: IMAGE26_MODEL, status: "SUCCEEDED" } });
      const success = run();
      expect(success.status).toBe(0);
      expect(JSON.parse(success.stdout)).toMatchObject({ prior_image26_success: true, new_lease_valid: true, expired_lease_rejected: true });
      expect(await prisma.usageLog.count({ where: { workspaceId } })).toBe(4);
    } finally {
      await prisma.usageLog.deleteMany({ where: { workspaceId } });
    }
  }, 25_000);
});
