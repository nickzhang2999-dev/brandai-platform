import {measureMemoryLayout,describeLayout} from "../src/lib/sol-memory-layout";
import {emptyOwnedDocument,parseOwnedDocument,serializeOwnedDocument} from "../src/lib/owned-canvas-model";
import {placeSolDesign} from "../src/components/owned-canvas/sol-design-placement";
import { createHash, randomUUID } from "node:crypto";
import type { SolMemoryProduct } from "@brandai/contracts";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { GET, POST } from "../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-design-memory/route";
import { designMemoryScopeVersion, searchConfirmedDesignMemories } from "../src/lib/sol-memory";
import { requireSessionKnowledge, sessionKnowledge, sessionKnowledgeCurrent, sessionKnowledgeTools } from "../src/lib/sol-session-knowledge";

const { login } = vi.hoisted(() => ({ login: vi.fn() }));
vi.mock("../src/auth", () => ({ auth: login }));
const isolated = process.env.SOL_AGENT_TEST_DB;
const origin = "http://127.0.0.1:28477";

function confirmation(note: string, scope: "project" | "personal" | "product" = "project") {
  return { action: "confirm", scope, category: "构图", note, mutationId: randomUUID() };
}

function newScope() {
  const owner = randomUUID(), editor = randomUUID(), viewer = randomUUID();
  const ws = randomUUID(), otherWs = randomUUID();
  const project = randomUUID(), nextProject = randomUUID(), foreignProject = randomUUID();
  async function call(user: string, command?: object, wsId = ws, projectId = project, product?: SolMemoryProduct) {
    login.mockResolvedValue({ user: { id: user } });
    const endpoint = origin + "/api/workspaces/" + wsId + "/projects/" + projectId + "/sol-design-memory";
    const request = new Request(product ? endpoint + "?" + new URLSearchParams(product) : endpoint, {
      method: command ? "POST" : "GET", headers: { origin, "X-Novart-User": user, "Content-Type": "application/json" },
      body: command ? JSON.stringify(command) : undefined,
    });
    return (command ? POST : GET)(request, { params: Promise.resolve({ wsId, projectId }) });
  }
  return { owner, editor, viewer, ws, otherWs, project, nextProject, foreignProject, call };
}

async function productFixture(workspaceId: string, projectId: string, userId: string): Promise<SolMemoryProduct> {
  const assetId = randomUUID(), assetSha256 = "a".repeat(64);
  const objectKey = workspaceId + "/studio-uploads/" + assetId;
  const fileName = assetId + ".png", mimeType = "image/png", sizeBytes = 100;
  await prisma.asset.create({data:{ id:assetId, workspaceId, category:"PRODUCT", fileName, mimeType, sizeBytes,
    storageKey:objectKey, url:"/api/workspaces/"+workspaceId+"/assets/"+assetId+"/raw", projectLinks:{create:{ projectId }} }});
  const task = await prisma.asyncTask.create({data:{ workspaceId, kind:"STUDIO_UPLOAD", status:"SUCCEEDED" }});
  await prisma.studioMaterialUpload.create({data:{
    workspaceId, projectId, userId, taskId:task.id, mutationId:randomUUID(), assetId, sha256:assetSha256,
    width:100, height:100, fileName, mimeType, sizeBytes, objectKey, expiresAt:new Date(Date.now()+60_000),
  }});
  return { assetId, assetSha256 };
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

it.skipIf(!isolated)("binds memory recall and resume to the verified product image in the same project", () =>
  withScope(async ({ owner, editor, ws, project, nextProject, call }) => {
    // An identical hash on a different asset does not make it the same selected product.
    const a = await productFixture(ws, project, owner), b = await productFixture(ws, project, owner);
    const foreign = await productFixture(ws, nextProject, owner);
    const projectMemory = confirmation("包装摄影强调轮廓");
    const memoryA = {...confirmation("包装摄影保留左侧反光，商品靠右", "product"),layoutSide:"right"};
    const memoryB = confirmation("包装摄影增加留白", "product");
    expect((await call(owner, projectMemory)).status).toBe(200);
    expect((await call(owner, memoryA)).status).toBe(422);
    expect((await call(owner, memoryB, ws, project, foreign)).status).toBe(409);
    expect((await call(owner, memoryB, ws, project, {...b,assetSha256:"b".repeat(64)})).status).toBe(409);
    const savedA = await call(owner, memoryA, ws, project, a);
    const savedB = await call(owner, memoryB, ws, project, b);
    expect([savedA.status,savedB.status]).toEqual([200,200]);
    const readA = await savedA.json(), readB = await savedB.json();
    expect(readA.map((entry:{note:string})=>entry.note)).toEqual(expect.arrayContaining([memoryA.note,projectMemory.note]));
    expect(readB.map((entry:{note:string})=>entry.note)).toEqual(expect.arrayContaining([memoryB.note,projectMemory.note]));
    expect(JSON.stringify(readA)).not.toContain(memoryB.note);
    expect(JSON.stringify(readB)).not.toContain(memoryA.note);
    const entryA = readA.find((entry:{note:string})=>entry.note===memoryA.note);
    const entryB = readB.find((entry:{note:string})=>entry.note===memoryB.note);
    const doc=emptyOwnedDocument(), target={shapeId:"shape:product",assetSha256:a.assetSha256};
    const base={x:0,y:0,rotation:0,opacity:1,parentId:doc.pageId};
    doc.items.push({...base,id:"shape:frame",kind:"frame",w:1000,h:600},
      {...base,id:target.shapeId,kind:"image",...a,w:120,h:120,frameId:"shape:frame",url:"/api/workspaces/"+ws+"/assets/"+a.assetId+"/raw"});
    const before=measureMemoryLayout(doc,target,1);
    expect(describeLayout(entryA.layoutSide,a,before)).toContain("未达到");
    const moved=placeSolDesign(doc,ws,{id:"layout-test",target},{kind:"layer",change:{kind:"frame-layout",left:0.55,top:0.2,width:0.4}});
    const reopened=parseOwnedDocument(serializeOwnedDocument(moved));
    const after=measureMemoryLayout(reopened,target,2);
    expect(after?.centerX).toBe(0.75);
    expect(describeLayout(entryA.layoutSide,a,after)).toContain("符合已确认的右半区");
    expect(describeLayout(entryA.layoutSide,b,after)).toContain("请选择");
    expect(measureMemoryLayout(reopened,{...target,shapeId:"shape:other"},2)).toBeNull();
    expect(reopened.items[0]).toMatchObject(doc.items[0]!);
    expect(entryA).toMatchObject({scope:"商品经验",layoutSide:"right"});
    expect((await call(owner,{...memoryA,layoutSide:"left"},ws,project,a)).status).toBe(409);
    expect((await call(owner, memoryA, ws, project, b)).status).toBe(409);
    expect((await (await call(editor,undefined,ws,project,b)).json()).map((entry:{id:string})=>entry.id)).toContain(entryB.id);

    const task = await prisma.asyncTask.create({data:{ workspaceId:ws, refId:project, kind:"SOL_POSTER_BRIEF_V1",
      status:"RUNNING", expiresAt:new Date(Date.now()+60_000), inputJson:{ memoryProduct:a } }});
    const query = { query:"包装摄影" };
    const tools = sessionKnowledgeTools(task.id, ws, project, owner, task.inputJson, "", async () => {});
    expect(await tools.recall(query)).toMatchObject({ matches:expect.arrayContaining([{...entryA,matchedTerms:expect.any(Array)}]) });
    const recall = sessionKnowledge.parse((await prisma.asyncTask.findUniqueOrThrow({where:{id:task.id}})).inputJson);
    expect(recall.memoryEvidence?.map(entry=>entry.id)).toContain(entryA.id);
    expect(recall.memoryEvidence?.map(entry=>entry.id)).not.toContain(entryB.id);
    expect(await sessionKnowledgeCurrent(prisma,ws,project,owner,recall)).toBe(true);
    await expect(searchConfirmedDesignMemories(ws,project,owner,query,{expectedScopeVersion:recall.memoryScopeVersion},b))
      .rejects.toMatchObject({status:409});
    const bState = await searchConfirmedDesignMemories(ws,project,owner,query,{},b);
    expect(await sessionKnowledgeCurrent(prisma,ws,project,owner,{...recall,memoryProduct:b})).toBe(false);
    expect(JSON.stringify(await (await call(owner)).json())).not.toContain(memoryA.note);

    expect((await call(editor,{action:"withdraw",id:entryA.id},ws,project,a)).status).toBe(404);
    expect((await call(owner,{action:"withdraw",id:entryA.id},ws,project,a)).status).toBe(200);
    expect(await sessionKnowledgeCurrent(prisma,ws,project,owner,recall)).toBe(false);
    await expect(requireSessionKnowledge(prisma,ws,project,owner,recall)).rejects.toMatchObject({status:409});
    expect(await designMemoryScopeVersion(prisma,ws,project,owner,b)).toBe(bState.scopeVersion);
    expect(JSON.stringify(await (await call(owner,undefined,ws,project,a)).json())).not.toContain(memoryA.note);

    await prisma.asset.update({where:{id:b.assetId},data:{availableForGeneration:false}});
    await expect(searchConfirmedDesignMemories(ws,project,owner,query,{},b)).rejects.toMatchObject({status:409});
    expect(JSON.stringify(await (await call(owner,undefined,ws,project,b)).json())).not.toContain(memoryB.note);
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
