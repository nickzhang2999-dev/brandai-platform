import { randomUUID } from "node:crypto";
import type { Job } from "bullmq";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import type { SolMemoryProduct, SolPosterModelInput } from "@brandai/contracts";
import { readEditorDocument, saveEditorDocument } from "../src/lib/editor-documents";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { emptyOwnedDocument } from "../src/lib/owned-canvas-model";
import { designMemories } from "../src/lib/sol-memory";
import { approveSolObjects, readSolObjects, runSolObjects, submitSolObjects } from "../src/lib/sol-object-task";
import { readStudioMaterialUpload, submitStudioMaterial } from "../src/lib/studio-materials";
import { saveStudioProjectContext } from "../src/lib/studio-project-context";
import { runStudioMaterialJob } from "../src/lib/workers/studio-materials.worker";
import { bindTestPilot } from "./sol-pilot-fixture";

// The upload worker validates real PNGs and writes the receipts. No object storage, queue or model traffic.
const { planner } = vi.hoisted(() => ({ planner: vi.fn() }));
vi.mock("../src/lib/sol-brief-session", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/sol-brief-session")>(), planSessionBrief: planner,
}));
vi.mock("@/lib/api", async () => ({ ApiException: (await import("../src/lib/api-exception")).ApiException }));
vi.mock("@/lib/queue", () => ({ connection: {}, queuePrefix: "sol-fixture", enqueueImagePreview: vi.fn() }));
vi.mock("@/lib/studio-materials-queue", () => ({ enqueueStudioMaterial: vi.fn() }));
vi.mock("@/lib/settings", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/settings")>(), getEffectiveStorage: async () => ({ configured: true }),
}));
vi.mock("@/lib/s3", () => ({
  uploadBuffer: async (_data: Buffer, _type: string, _path: string, _signal: AbortSignal, key: string) =>
    ({ key, url: "https://storage.example.invalid/" + key }),
}));

const database = process.env.SOL_AGENT_TEST_DB;
it.skipIf(!database)("scopes a multi-object canvas task to one product and fences stale memory, copy and project links before approval", async () => {
  if (database !== process.env.DATABASE_URL || new URL(database!).hostname !== "127.0.0.1" ||
    new URL(database!).pathname !== "/sol_agent_test") throw new Error("Requires the isolated sol_agent_test database");
  const owner = randomUUID(), ws = randomUUID(), projectId = randomUUID();
  bindTestPilot(owner, "http://127.0.0.1:1/v1", owner);
  vi.stubEnv("DEEPFLARE_V2_ENABLED", "1");
  vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS", ws);
  vi.stubEnv("SOL_DSH_ENABLED", "1");
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "blue" } }).png().toBuffer();
  async function upload(fileName: string) {
    const form = new FormData();
    form.set("mutationId", randomUUID());
    form.set("projectId", projectId);
    form.set("file", new File([new Uint8Array(png)], fileName, { type: "image/png" }));
    const { taskId } = await submitStudioMaterial(ws, owner, new Request("http://127.0.0.1", { method: "POST", body: form }));
    await runStudioMaterialJob({ data: { taskId }, attemptsMade: 0, opts: {} } as Job<{ taskId: string }>);
    const saved = await readStudioMaterialUpload(ws, owner, { projectId, taskId });
    if (!("material" in saved) || !saved.material) throw new Error("Local fixture upload failed");
    const { assetId, assetSha256, url } = saved.material;
    return { key: { assetId, assetSha256 }, url };
  }
  async function remember(product: SolMemoryProduct, note: string) {
    const [saved] = await designMemories(ws, projectId, owner, {
      action: "confirm", scope: "product", category: "构图", note, mutationId: randomUUID(),
    }, product);
    return saved!;
  }
  try {
    await prisma.user.create({ data: { id: owner, email: owner + "@example.invalid" } });
    await prisma.brandWorkspace.create({ data: { id: ws, name: "多选隔离", ownerId: owner } });
    await prisma.project.create({ data: { workspaceId: ws, id: projectId, name: "商品文案" } });
    // Two independently uploaded assets with identical bytes must retain separate memories.
    const a = await upload("lamp.png"), b = await upload("cup.png");
    expect(a.key.assetSha256).toBe(b.key.assetSha256);
    expect(a.key.assetId).not.toBe(b.key.assetId);
    const left = await remember(a.key, "包装摄影放在左侧");
    const right = await remember(b.key, "包装摄影放在右侧");
    const facts = { goal: "推广台灯", audience: "学生", visualRequirements: "保留灯罩", approvedCopy: "柔和暖光" };
    async function revise(expectedRevision: number, approvedCopy: string) {
      await saveStudioProjectContext(ws, owner, projectId, { mutationId: randomUUID(), expectedRevision, master: null,
        facts: { ...facts, approvedCopy }, materials: [{ role: "PRODUCT", ...a.key }] });
    }
    await revise(0, facts.approvedCopy);
    const doc = emptyOwnedDocument();
    const box = { x: 0, y: 0, w: 100, h: 100, rotation: 0, opacity: 1 };
    doc.items = [
      { ...box, ...a.key, id: "shape:a", kind: "image", url: a.url },
      { ...box, ...a.key, id: "shape:copy", kind: "image", url: a.url, x: 110 },
      { ...box, ...b.key, id: "shape:b", kind: "image", url: b.url, x: 220 },
      { ...box, id: "shape:title", kind: "text", text: "原标题", fontSize: 16, y: 110 },
    ];
    const initial = await saveEditorDocument(ws, projectId, owner, { revision: 0, format: "novart-native-v1",
      mutationId: randomUUID(), canvas: await encodeOwnedCanvas(doc) });

    async function task(ids: string[], recall = true) {
      let observed: SolPosterModelInput | undefined, evidence: unknown, foreignPreview: unknown;
      planner.mockImplementationOnce(async (...args: Parameters<typeof import("../src/lib/sol-brief-session").planSessionBrief>) => {
        observed = args[0];
        const journal = args[9]!;
        const request = async (call: number) => {
          const clientRequestId = randomUUID();
          await journal.record({ kind: "model_dispatch", call, clientRequestId }, false);
          await journal.record({ kind: "model_response", call, clientRequestId, status: 200 }, false);
        };
        await request(1);
        const tools = args[11]!;
        if (recall) evidence = await tools.searchMemory!({ query: "包装摄影" });
        if (ids.includes("shape:a") && recall && !ids.includes("shape:b")) {
          foreignPreview = await tools.previewObjects!({ operations: [{ action: "move", id: "shape:b", dx: 8, dy: 0 }] });
        }
        const preview = await tools.previewObjects!({ operations: [{
          action: "text", id: "shape:title", value: observed.approvedCopy || "新标题",
        }] }) as { previewId: string };
        await request(2);
        await journal.record({ kind: "answer_received", bytes: 12, seq: 1 }, false);
        return { kind: "review", review: { recommendation: "替换标题" },
          objectPreviewId: preview.previewId, audit: { providerCalls: 2 } };
      });
      const row = await submitSolObjects(ws, projectId, owner, { action: "plan-objects", mutationId: randomUUID(),
        revision: initial.revision, selectedIds: ["shape:title", ...ids], message: "核对商品构图经验并更新标题" });
      await runSolObjects(row.id);
      const view = await readSolObjects(ws, projectId, owner, row.id);
      expect(view).toMatchObject({ status: "SUCCEEDED", preview: { previewId: expect.any(String) } });
      return { observed, evidence, foreignPreview, approve: () => approveSolObjects(ws, projectId, owner, {
        action: "approve-objects", id: row.id, previewId: view!.preview!.previewId,
      }) };
    }
    const same = await task(["shape:a", "shape:copy"]);
    expect(same.observed).toMatchObject({ ...facts, product: "lamp.png" });
    expect(same.foreignPreview).toMatchObject({ ok: false });
    expect(same.evidence).toMatchObject({ matches: [{ id: left.id }] });
    await designMemories(ws, projectId, owner, { action: "withdraw", id: left.id });
    await expect(same.approve()).rejects.toMatchObject({ status: 409 });

    const withheld = { goal: "", audience: "", visualRequirements: "", approvedCopy: "" };
    const mixed = await task(["shape:a", "shape:b"]);
    expect(mixed.observed).toMatchObject({ ...withheld, product: "当前设计画布" });
    expect(mixed.evidence).toMatchObject({ matches: [] });
    const different = await task(["shape:b"]);
    expect(different.observed).toMatchObject({ ...withheld, product: "cup.png" });
    expect(different.evidence).toMatchObject({ matches: [{ id: right.id }] });

    // A multi-size offer must name an actually read source and cannot authorize a write.
    const delivery = {sourceId:"shape:a",layout:"editorial" as const,title:"柔和暖光",sizes:["square" as const,"landscape" as const]};
    const reads: boolean[] = [];
    planner.mockImplementationOnce(async (...args: Parameters<typeof import("../src/lib/sol-brief-session").planSessionBrief>)=>{
      const tools = args[11]!, journal = args[9]!, clientRequestId=randomUUID();
      await journal.record({kind:"model_dispatch", call:1, clientRequestId},false);
      await journal.record({kind:"model_response", call:1, clientRequestId, status:200},false);
      reads.push(tools.acceptDelivery!(delivery));
      await tools.queryObjects!({mode:"find",kind:"image"});
      reads.push(tools.acceptDelivery!(delivery));
      await tools.queryObjects!({mode:"read",id:"shape:b"});
      reads.push(tools.acceptDelivery!({...delivery,sourceId:"shape:b"}));
      await tools.queryObjects!({mode:"read",id:"shape:a"});
      reads.push(tools.acceptDelivery!(delivery));
      await journal.record({kind:"answer_received", bytes:12, seq:1},false);
      return {kind:"review",delivery,review:{recommendation:"排版建议"},audit:{providerCalls:1}};
    });
    const request = await submitSolObjects(ws, projectId, owner, {
      action:"plan-objects",mutationId:randomUUID(),revision:initial.revision,selectedIds:["shape:a"],
      message:"台灯做方图和横幅，主标题「夜读时分」，眉题「HOME LIGHT」，副标题「在灯光里翻一页书」。",
    });
    await runSolObjects(request.id);
    const latest = await readSolObjects(ws,projectId,owner);
    expect(reads).toEqual([false,false,false,true]);
    expect(latest).toMatchObject({status:"SUCCEEDED",delivery:{
      ...delivery,title:"夜读时分",kicker:"HOME LIGHT",subtitle:"在灯光里翻一页书",
    }});
    expect(latest?.preview).toBeUndefined();
    expect((await readEditorDocument(ws,projectId,owner)).revision).toBe(initial.revision);
    const stale = await task(["shape:a"], false);
    await revise(1, "全新标题");
    expect((await readSolObjects(ws,projectId,owner,request.id))?.delivery).toBeUndefined();
    await expect(stale.approve()).rejects.toMatchObject({ status: 409 });
    const detached = await task(["shape:b"], false);
    await prisma.projectAsset.deleteMany({ where: { projectId, assetId: b.key.assetId } });
    await expect(detached.approve()).rejects.toMatchObject({ status: 409 });
    expect((await readEditorDocument(ws, projectId, owner)).revision).toBe(initial.revision);

    const updated = await task(["shape:a"], false);
    expect(updated.observed?.approvedCopy).toBe("全新标题");
    await updated.approve();
    const final = await readEditorDocument(ws, projectId, owner);
    expect(final.revision).toBe(initial.revision + 1);
    expect((await decodeOwnedCanvas(final.canvas)).items.find(item => item.kind === "text")?.text).toBe("全新标题");
  } finally {
    await prisma.solPilotUsage.deleteMany({ where: { bindingId: owner } });
    await prisma.brandWorkspace.deleteMany({ where: { id: ws } });
    await prisma.user.deleteMany({ where: { id: owner } });
    vi.unstubAllEnvs();
  }
}, 30_000);
