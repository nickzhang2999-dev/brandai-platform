import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { createStudioProject } from "../src/lib/studio-state";
import { readHomeReceipt, releaseHomeDraft } from "../src/lib/studio-home";
import { submitStudioConversation } from "../src/lib/studio-conversation";

const enqueue = vi.hoisted(() => vi.fn(async () => false));
vi.mock("../src/lib/studio-conversation-queue", () => ({ enqueueStudioConversation: enqueue }));
vi.mock("../src/auth", () => ({ auth: vi.fn() }));

const db = process.env.SOL_AGENT_TEST_DB;
const isolated = it.skipIf(!db);
async function fixture() {
  const url = new URL(db!);
  if (db !== process.env.DATABASE_URL || url.hostname !== "127.0.0.1" || url.pathname !== "/sol_agent_test")
    throw new Error("Disposable local database required");
  const workspaceId = randomUUID(), user = randomUUID(), colleague = randomUUID();
  await prisma.user.createMany({ data: [user, colleague].map(id => ({ id, email: id + "@example.invalid" })) });
  await prisma.brandWorkspace.create({ data: { id: workspaceId, ownerId: user, name: "首页回执" } });
  await prisma.membership.create({ data: { workspaceId, userId: colleague, role: "EDITOR" } });
  enqueue.mockClear();
  return {
    async project() {
      const requestId = randomUUID(), text = "保留杯子原本的颜色和把手，做一张白底商品图";
      const input = { requestId, projectName: text, brief: text };
      const create = () => createStudioProject(workspaceId, user, input);
      const { projectId } = await create();
      const read = (actor = user) => readHomeReceipt(workspaceId, actor, { requestId });
      const { checksum } = await read();
      const close = (actor = user, target = projectId) => releaseHomeDraft(workspaceId, actor, { requestId, projectId: target, checksum });
      const send = (actor = user) => submitStudioConversation(workspaceId, actor, projectId, {
        text, mutationId: requestId, homeStart: true, references: [], workflowRevision: 0, documentRevision: 0,
        sizeSelection: { ratioKey: "1:1", resolutionTier: "1K" },
      });
      return { projectId, create, requestId, read, close, send, colleague };
    },
    async dispose() {
      await prisma.brandWorkspace.deleteMany({ where: { id: workspaceId } });
      await prisma.user.deleteMany({ where: { id: { in: [user, colleague] } } });
    },
  };
}

isolated("recovers the original project and closes only unaccepted home submissions", async () => {
  const f = await fixture();
  try {
    const p = await f.project(), other = await f.project();
    expect((await p.read()).status).toBe("NOT_ACCEPTED");
    await expect(p.read(p.colleague)).rejects.toMatchObject({ status: 404 });
    await expect(p.close(p.colleague)).rejects.toMatchObject({ status: 404 });
    await expect(p.send(p.colleague)).rejects.toMatchObject({ status: 409 });
    await expect(p.close(undefined, other.projectId)).rejects.toMatchObject({ status: 409 });
    expect((await other.read()).status).toBe("NOT_ACCEPTED");
    expect((await Promise.all([p.close(), p.close()])).map(r => r.status)).toEqual(["RELEASED", "RELEASED"]);
    expect((await p.read()).status).toBe("RELEASED");
    await expect(p.send()).rejects.toMatchObject({ status: 409 });
    expect(await p.create()).toEqual({ projectId: p.projectId });
    expect(enqueue).not.toHaveBeenCalled();
  } finally { await f.dispose(); }
});

isolated("home status and release never enqueue or withdraw an accepted message", async () => {
  const f = await fixture();
  try {
    const p = await f.project(), m = await p.send();
    expect((await p.read()).status).toBe("RUNNING");
    expect((await p.close()).status).toBe("RUNNING");
    expect(enqueue).toHaveBeenCalledTimes(1);
    await prisma.studioConversationMessage.update({ where: { id: m.messageId }, data: { status: "FAILED", intentModelStartedAt: new Date() } });
    expect((await p.read()).status).toBe("UNKNOWN");
    expect((await p.close()).status).toBe("UNKNOWN");
    expect(enqueue).toHaveBeenCalledTimes(1);
  } finally { await f.dispose(); }
});

isolated("a concurrent home send and draft release cannot both win", async () => {
  const f = await fixture();
  try {
    const p = await f.project();
    const [send, close] = await Promise.allSettled([p.send(), p.close()]);
    expect(close.status).toBe("fulfilled");
    if (close.status !== "fulfilled") throw close.reason;
    const accepted = send.status === "fulfilled";
    if (!accepted) expect(send.reason).toMatchObject({ status: 409 });
    expect(close.value.status).toBe(accepted ? "RUNNING" : "RELEASED");
    expect(await p.read()).toEqual(close.value);
    expect(enqueue).toHaveBeenCalledTimes(accepted ? 1 : 0);
  } finally { await f.dispose(); }
});
