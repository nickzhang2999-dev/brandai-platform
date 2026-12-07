import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import { GET, PUT } from "../src/app/api/workspaces/[wsId]/projects/[projectId]/edit-review/[versionId]/route";

// Only the Next session is replaced. Membership, the route, source lookup,
// archive binding and concurrent writes all run against PostgreSQL.
const auth = vi.hoisted(() => ({ user: "" }));
vi.mock("@/lib/api", () => ({
  ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } },
  requireUser: async () => ({ id: auth.user }),
}));
const isolated = process.env.SOL_EDIT_REVIEW_TEST_DB;
const replayDir = process.env.SOL_EDIT_REVIEW_REPLAY_DIR;
const suite = isolated ? describe : describe.skip;
suite("archived edit review", () => {
  const archive = replayDir && isolated ? JSON.parse(readFileSync(join(replayDir, "edit-review-private.json"), "utf8").replace(/^\uFEFF/, "")).message : null;
  const oldSource = archive?.references.find((r: { referenceId: string }) => r.referenceId === archive.intent.targetReferenceId);
  const oldOutput = archive?.generation.results[0];
  const owner = archive ? "fixture-user" : randomUUID(), viewer = randomUUID();
  const wsId = archive ? "fixture-workspace" : randomUUID(), projectId = archive ? "fixture-project" : randomUUID();
  const versionId: string = oldOutput?.versionId ?? randomUUID(), requestId: string = archive?.generation.requestId ?? randomUUID();
  const assetId: string = oldOutput?.assetId ?? randomUUID(), sourceAssetId: string = oldSource?.assetId ?? randomUUID();
  const shapeId = oldSource?.shapeId ?? "shape:review", sourceSha256: string = oldSource?.assetSha256 ?? "a".repeat(64), outputSha256: string = oldOutput?.assetSha256 ?? "b".repeat(64);
  const expiresAt = new Date(Date.now() + 60000);
  const input = { requestId, sourceAssetId, sourceSha256, outputSha256, revision: 0, decision: "NEEDS_CHANGES" };
  let seeded = false;
  beforeAll(async () => {
    const url = new URL(isolated!);
    if (url.hostname !== "127.0.0.1" || url.pathname !== "/sol_edit_review_test" || process.env.DATABASE_URL !== isolated)
      throw new Error("Requires an isolated local review database");
    auth.user = owner;
    await prisma.$transaction(async tx => {
      await tx.user.createMany({ data: [owner, viewer].map(id => ({ id, email: id + "@example.invalid" })) });
      await tx.brandWorkspace.create({ data: { id: wsId, name: "Review fixture", ownerId: owner } });
      await tx.membership.create({ data: { workspaceId: wsId, userId: viewer, role: "VIEWER" } });
      await tx.project.create({ data: { id: projectId, workspaceId: wsId, name: "Edit review" } });
      const base = { workspaceId: wsId, userId: owner, projectId };
      const gen = await tx.generation.create({ data: { workspaceId: wsId, projectId, sceneType: "SCENE", scene: "review", sellingPoint: "test", status: "SUCCEEDED" } });
      const version = await tx.generationVersion.create({ data: { id: versionId, generationId: gen.id, imageUrl: "/fixture/output", complianceReport: { overall: "PASS" } } });
      for (const id of [sourceAssetId, assetId]) {
        await tx.asset.create({ data: { id, workspaceId: wsId, category: "PRODUCT", fileName: id + ".png", url: id === assetId ? version.imageUrl : "/fixture/source",
          mimeType: "image/png", storageKey: id, generationVersionId: id === assetId ? versionId : null, projectLinks: { create: { projectId } } } });
      }
      const task = await tx.asyncTask.create({ data: { workspaceId: wsId, kind: "STUDIO_UPLOAD", status: "SUCCEEDED" } });
      await tx.studioMaterialUpload.create({ data: { ...base, taskId: task.id, mutationId: randomUUID(), assetId: sourceAssetId, sha256: sourceSha256,
        width: 360, height: 300, fileName: "before.png", mimeType: "image/png", sizeBytes: 100, objectKey: sourceAssetId, expiresAt } });
      await tx.studioGenerationRequest.create({ data: { ...base, id: requestId, mutationId: randomUUID(), payloadHash: "fixture", prompt: "change only the wall",
        jobData: { studioEdit: { assetId: sourceAssetId, sha256: sourceSha256, width: 360, height: 300, shapeId, recipeHash: sourceSha256 } },
        sizeSelection: {}, workflowRevision: 1, documentRevision: 1, generationId: gen.id, contextHash: "fixture", expiresAt, status: "SUCCEEDED" } });
      const output = await tx.studioGenerationOutput.create({ data: { id: randomUUID(), requestId, workspaceId: wsId, projectId,
        widthHint: 360, heightHint: 300, params: {}, index: 0, expiresAt } });
      await tx.studioGeneratedMaterial.create({ data: { ...base, requestId, outputId: output.id, objectKey: assetId, status: "SUCCEEDED",
        versionId, assetId, sha256: outputSha256, mimeType: "image/png", width: 360, height: 300, expiresAt } });
    });
    seeded = true;
  });
  afterAll(async () => {
    if (seeded) {
      await prisma.brandWorkspace.delete({ where: { id: wsId } });
      await prisma.asyncTask.deleteMany({ where: { workspaceId: wsId } });
      await prisma.user.deleteMany({ where: { id: { in: [owner, viewer] } } });
    }
  });
  function call(body?: typeof input & {reason?:string;sourceVersionId?:string|null}, scope = projectId, origin = "http://localhost") {
    const req = new Request("http://localhost/review", { method: body ? "PUT" : "GET",
      headers: { origin, "Content-Type": "application/json", "X-Novart-User": auth.user },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return (body ? PUT : GET)(req, { params: Promise.resolve({ wsId, projectId: scope, versionId }) });
  }
  it.runIf(archive)("replays archived images in the editor and persists its decision through the real route", async () => {
    const server = createServer(async (req, res) => {
      try {
        if (req.url !== "/" || !["GET", "PUT"].includes(req.method ?? "")) { res.writeHead(404).end(); return; }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const result = await call(req.method === "PUT" ? JSON.parse(Buffer.concat(chunks).toString()) : undefined);
        res.writeHead(result.status, { "Content-Type": "application/json" }).end(await result.text());
      } catch { res.writeHead(500).end(); }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test port");
      const runner = fileURLToPath(new URL("../../../scripts/test-novart-owned-canvas-browser.cjs", import.meta.url));
      const { stdout } = await promisify(execFile)(process.execPath, [runner], { timeout: 90_000,
        env: { ...process.env, SOL_EDIT_REVIEW_TEST_ORIGIN: `http://127.0.0.1:${address.port}` } });
      const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
      expect(result).toMatchObject({ passed: true, providerCalls: 0, errors: [], externalRequests: [] });
      expect(await (await call()).json()).toMatchObject({ decision: "NEEDS_CHANGES", revision: 1 });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 100_000);
  it("keeps a brand pass pending, rejects swapped inputs, persists a revision-specific human decision and fences stale writers", async () => {
    if (archive) {
      const { Prisma } = await import("@brandai/db");
      await prisma.studioGeneratedMaterial.update({ where: { versionId }, data: { editReview: Prisma.DbNull, editReviewRevision: 0 } });
    }
    expect(await (await call()).json()).toMatchObject({ decision: null, source: { assetId: sourceAssetId, sha256: sourceSha256 } });
    expect((await call(input, projectId, "https://other.invalid")).status).toBe(403);
    expect((await call(input, randomUUID())).status).toBe(404);
    expect((await call({ ...input, sourceAssetId: assetId })).status).toBe(409);
    expect((await call({ ...input, outputSha256: sourceSha256 })).status).toBe(409);
    const pair = await Promise.all([call(input), call(input)]);
    expect(pair.map(r => r.status).sort()).toEqual([200, 409]);
    // Older versions stored the unwrapped input with no source version or reason.
    await prisma.studioGeneratedMaterial.update({ where: { versionId }, data: { editReview: input } });
    expect(await (await call()).json()).toMatchObject({ decision: "NEEDS_CHANGES", reason: null, revision: 1,
      source: { versionId: null, requestId: null, shapeId } });
    const note = { ...input, revision: 1, reason: "只改墙色；请保护桌面。" };
    expect((await call({ ...note, sourceVersionId: versionId })).status).toBe(409);
    expect((await call({ ...note, reason: "  " })).status).toBe(422);
    expect((await call({ ...note, decision: "ACCEPTED" })).status).toBe(422);
    expect(await (await call({ ...note, sourceVersionId: null })).json()).toMatchObject({ decision: "NEEDS_CHANGES", reason: note.reason, revision: 2 });
    expect((await call(note)).status).toBe(409);
    expect(await (await call({ ...input, revision: 2 })).json()).toMatchObject({ reason: note.reason, revision: 2 });
    auth.user = viewer;
    expect((await call()).status).toBe(404);
    expect((await call(input)).status).toBe(403);
    auth.user = owner;
    await prisma.asset.update({ where: { id: sourceAssetId }, data: { deprecatedAt: new Date() } });
    expect(await (await call()).json()).toMatchObject({ source: null, decision: null, reason: null });
    expect((await call({ ...input, revision: 1 })).status).toBe(409);
    expect(await prisma.generation.count({ where: { workspaceId: wsId } })).toBe(1);
  });
});
