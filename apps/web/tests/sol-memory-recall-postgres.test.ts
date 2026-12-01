import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { GET, POST } from "../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-design-memory/route";
import { designMemoryScopeVersion, searchConfirmedDesignMemories } from "../src/lib/sol-memory";

const { login } = vi.hoisted(() => ({ login: vi.fn() }));
vi.mock("../src/auth", () => ({ auth: login }));
const isolated = process.env.SOL_AGENT_TEST_DB;
const origin = "http://127.0.0.1:28477";

function confirmation(note: string, scope: "project" | "personal" = "project") {
  return { action: "confirm", scope, category: "构图", note, mutationId: randomUUID() };
}

function newScope() {
  const owner = randomUUID(), editor = randomUUID(), viewer = randomUUID();
  const ws = randomUUID(), otherWs = randomUUID();
  const project = randomUUID(), nextProject = randomUUID(), foreignProject = randomUUID();
  async function call(user: string, command?: object, wsId = ws, projectId = project) {
    login.mockResolvedValue({ user: { id: user } });
    const request = new Request(origin + "/api/workspaces/" + wsId + "/projects/" + projectId + "/sol-design-memory", {
      method: command ? "POST" : "GET", headers: { origin, "X-Novart-User": user, "Content-Type": "application/json" },
      body: command ? JSON.stringify(command) : undefined,
    });
    return (command ? POST : GET)(request, { params: Promise.resolve({ wsId, projectId }) });
  }
  return { owner, editor, viewer, ws, otherWs, project, nextProject, foreignProject, call };
}

async function withScope(run: (context: ReturnType<typeof newScope>) => Promise<void>) {
  if (!isolated || isolated !== process.env.DATABASE_URL || new URL(isolated).hostname !== "127.0.0.1" ||
      new URL(isolated).pathname !== "/sol_agent_test") throw new Error("An isolated loopback test database is required");
  const context = newScope();
  const { owner, editor, viewer, ws, otherWs, project, nextProject, foreignProject } = context;
  vi.stubEnv("AUTH_URL", origin);
  vi.stubEnv("DEEPFLARE_V2_ENABLED", "1");
  vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS", [ws, otherWs].join(","));
  try {
    await prisma.user.createMany({ data: [owner, editor, viewer].map(id => ({ id, email: id + "@example.invalid" })) });
    await prisma.brandWorkspace.createMany({ data: [ws, otherWs].map(id => ({ id, name: "设计经验验收", ownerId: owner })) });
    await prisma.project.createMany({ data: [
      { id: project, workspaceId: ws }, { id: nextProject, workspaceId: ws }, { id: foreignProject, workspaceId: otherWs },
    ].map(row => ({ ...row, name: "独立任务" })) });
    await prisma.membership.createMany({ data: [
      { workspaceId: ws, userId: editor, role: "EDITOR" }, { workspaceId: ws, userId: viewer, role: "VIEWER" },
    ] });
    await run(context);
  } finally {
    await prisma.brandWorkspace.deleteMany({ where: { id: { in: [ws, otherWs] } } });
    await prisma.user.deleteMany({ where: { id: { in: [owner, editor, viewer] } } });
    vi.unstubAllEnvs();
  }
}

it.skipIf(!isolated)("recalls human-confirmed experience in a new task with live project, brand and actor isolation", () =>
  withScope(async ({ owner, editor, viewer, ws, otherWs, project, nextProject, foreignProject, call }) => {
    const shared = confirmation("包装摄影保留瓶盖轮廓");
    const privatePreference = confirmation("包装摄影偏好晨光", "personal");
    const response = await call(owner, shared);
    expect(response.status).toBe(200);
    const [saved] = await response.json();
    expect(saved).toMatchObject({ version: 1, previousId: null, source: "你在本项目确认" });
    expect((await call(owner, privatePreference)).status).toBe(200);
    const query = { query: "新款包装摄影" };
    const initial = await searchConfirmedDesignMemories(ws, project, owner, query);
    expect(initial.matches.map(item => item.note).sort()).toEqual([shared.note, privatePreference.note].sort());
    expect(await designMemoryScopeVersion(prisma, ws, project, owner)).toBe(initial.scopeVersion);
    expect((await searchConfirmedDesignMemories(ws, nextProject, owner, query)).matches.map(item => item.note)).toEqual([privatePreference.note]);
    expect((await searchConfirmedDesignMemories(otherWs, foreignProject, owner, query)).status).toBe("empty");
    const team = await searchConfirmedDesignMemories(ws, project, viewer, query);
    expect(team.matches).toMatchObject([{ id: saved.id, version: 1, previousId: null, source: "成员在本项目确认", mine: false }]);
    expect((await call(viewer, confirmation("无权确认"))).status).toBe(403);
    expect((await call(editor, { action: "withdraw", id: saved.id })).status).toBe(404);
    expect((await call(editor, { action: "revise", id: saved.id, expectedVersion: 1, category: "构图", note: "无权更改", mutationId: randomUUID() })).status).toBe(404);
    expect((await call(editor, confirmation("包装摄影私人样片", "personal"))).status).toBe(200);
    expect((await searchConfirmedDesignMemories(ws, project, owner, query, { expectedScopeVersion: initial.scopeVersion })).scopeVersion).toBe(initial.scopeVersion);
    await prisma.membership.deleteMany({ where: { userId: viewer, workspaceId: ws } });
    // The existing tenant guard hides the existence of a workspace from non-members.
    await expect(searchConfirmedDesignMemories(ws, project, viewer, query)).rejects.toMatchObject({ status: 404 });
  }), 30_000);

it.skipIf(!isolated)("replays one revision, keeps one concurrent winner, and removes obsolete text before a session resumes", () =>
  withScope(async ({ owner, ws, project, call }) => {
    const original = confirmation("包装摄影初版偏好侧光");
    const [old] = await (await call(owner, original)).json();
    const originalScope = await designMemoryScopeVersion(prisma, ws, project, owner);
    const revision = { action: "revise", id: old.id, expectedVersion: 1, mutationId: randomUUID(), category: "构图", note: "包装摄影新版需要背光" };
    const replayed = await Promise.all([call(owner, revision), call(owner, revision)]);
    expect(replayed.map(res => res.status)).toEqual([200, 200]);
    const [updated] = await replayed[0]!.json();
    expect(await replayed[1]!.json()).toMatchObject([{ id: updated.id, version: 2, previousId: old.id }]);
    expect((await call(owner, { ...revision, note: "并非同一次确认" })).status).toBe(409);
    expect((await call(owner, original)).status).toBe(409);
    expect(await prisma.solDesignMemory.findUnique({ where: { id: old.id } })).toMatchObject({ note: "", withdrawnAt: expect.any(Date) });
    const query = { query: "包装摄影" };
    await expect(searchConfirmedDesignMemories(ws, project, owner, query, { expectedScopeVersion: originalScope })).rejects.toMatchObject({ status: 409 });
    const refreshed = await searchConfirmedDesignMemories(ws, project, owner, query);
    expect(refreshed.matches).toMatchObject([{ id: updated.id, version: 2, previousId: old.id, note: revision.note }]);
    expect(JSON.stringify(refreshed)).not.toContain(original.note);
    const updates = ["只看包装顶部", "只看包装底部"].map(note => call(owner, { ...revision, id: updated.id, expectedVersion: 2, mutationId: randomUUID(), note }));
    expect((await Promise.all(updates)).map(res => res.status).sort()).toEqual([200, 409]);
    const [current] = await (await call(owner)).json();
    expect(current).toMatchObject({ version: 3, previousId: updated.id });
    expect((await call(owner, { action: "withdraw", id: current.id })).status).toBe(200);
    expect((await call(owner, { action: "withdraw", id: current.id })).status).toBe(200);
    expect((await searchConfirmedDesignMemories(ws, project, owner, query)).status).toBe("empty");
    await expect(searchConfirmedDesignMemories(ws, project, owner, query, { expectedScopeVersion: refreshed.scopeVersion })).rejects.toMatchObject({ status: 409 });
    expect((await prisma.solDesignMemory.findMany({ where: { workspaceId: ws }, select: { note: true } })).every(row => row.note === "")).toBe(true);
  }), 30_000);

it.skipIf(!isolated)("checks current brand policy before recalling confirmed preferences and invalidates earlier observations", () =>
  withScope(async ({ owner, ws, project, call }) => {
    const text = "促销海报使用渐变";
    const [entry] = await (await call(owner, confirmation(text))).json();
    const scope = await designMemoryScopeVersion(prisma, ws, project, owner);
    const query = { query: "促销海报" };
    const rule = await prisma.brandRule.create({ data: { workspaceId: ws, type: "color", strength: "FORBIDDEN", status: "CONFIRMED", summary: "渐变", value: {} } });
    await expect(searchConfirmedDesignMemories(ws, project, owner, query, { expectedScopeVersion: scope })).rejects.toMatchObject({ status: 409 });
    const result = await searchConfirmedDesignMemories(ws, project, owner, query);
    expect(result).toMatchObject({ status: "conflict", matches: [], conflicts: [{ id: entry.id, reason: "品牌规范" }] });
    expect(JSON.stringify(result)).not.toContain(text);
    expect(await designMemoryScopeVersion(prisma, ws, project, owner)).toBe(result.scopeVersion);
    await prisma.brandRule.update({ where: { id: rule.id }, data: { strength: "WEAK" } });
    const allowed = await searchConfirmedDesignMemories(ws, project, owner, query);
    expect(allowed.matches[0]?.id).toBe(entry.id);
    expect((await searchConfirmedDesignMemories(ws, project, owner, query, { userRequest: "禁止使用渐变" })).conflicts[0]?.reason).toBe("本轮明确要求");
  }), 30_000);

it.skipIf(!isolated)("enforces the personal cap across simultaneous projects and reads pre-revision rows", () =>
  withScope(async ({ owner, ws, project, nextProject, call }) => {
    await prisma.solDesignMemory.createMany({ data: Array.from({ length: 31 }, (_, index) => ({
      id: createHash("sha256").update(ws + index).digest("hex"), workspaceId: ws, authorId: owner, category: "构图", note: "已确认的排版偏好 " + index,
    })) });
    const old = await searchConfirmedDesignMemories(ws, project, owner, { query: "排版" });
    expect(old.matches[0]).toMatchObject({ version: 1, previousId: null });
    const attempts = await Promise.all([
      call(owner, confirmation("金色边框", "personal")),
      call(owner, confirmation("银色边框", "personal"), ws, nextProject),
    ]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.solDesignMemory.count({ where: { workspaceId: ws, withdrawnAt: null } })).toBe(32);
  }), 30_000);
