import { createHash, randomUUID } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { emptyOwnedDocument } from "../src/lib/owned-canvas-model";
import { encryptStudioBase } from "../src/lib/studio-generation-base";
import { bindTestPilot } from "./sol-pilot-fixture";

const userId = randomUUID(),
  workspaceId = randomUUID(),
  projectId = randomUUID();
vi.mock("../src/auth", () => ({ auth: async () => ({ user: { id: userId } }) }));
vi.mock("../src/lib/studio-generation-queue", () => ({ enqueueStudioGeneration: vi.fn(async () => true) }));
vi.mock("../src/lib/studio-generation-artifacts-queue", () => ({ enqueueStudioArtifact: vi.fn(async () => true) }));
vi.mock("@/lib/queue", () => ({ connection: {}, queuePrefix: "sol-layer-isolation", enqueueImagePreview: vi.fn() }));
const w = 96,
  h = 64;
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const rawUrl = (id: string) => "/api/workspaces/" + workspaceId + "/assets/" + id + "/raw";
const authHeader = { "X-Novart-User": userId, "Content-Type": "application/json" };
const db = process.env.SOL_AGENT_TEST_DB,
  python = process.env.SOL_LAYER_AI_TEST_URL;
const homePrefix = () => mkdtemp(join(tmpdir(), "sol-layer-pg-"));

async function pngFixture() {
  const pixels = Buffer.alloc(w * h * 4),
    sibling = Buffer.alloc(w * h * 4);
  const alpha = [0, 1, 63, 127, 254, 255];
  for (let i = 0; i < w * h; i++) {
    pixels.set([(i % 61) + 15, (i % 83) + 41, 100, alpha[i % 6]!], i * 4);
    sibling.set([23, 119, i % 200, i % 2 ? 255 : 41], i * 4);
  }
  const asPng = (b: Buffer) =>
    sharp(b, { raw: { width: w, height: h, channels: 4 } })
      .png()
      .toBuffer();
  return { pixels, png: await asPng(pixels), sibling: await asPng(sibling) };
}
async function listen(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("missing test TCP address");
  return { server, base: "http://127.0.0.1:" + address.port };
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((ok) => server.close(() => ok()));
}
async function seedLayers(storage: Map<string, Buffer>, fixture: Awaited<ReturnType<typeof pngFixture>>) {
  const requestId = randomUUID(),
    uploadId = randomUUID(),
    expiresAt = new Date(Date.now() + 300_000);
  const size = { width: w, height: h },
    frame = await sharp({ create: { ...size, channels: 3, background: "navy" } })
      .png()
      .toBuffer();
  const sourceKey = workspaceId + "/source.png";
  storage.set(sourceKey, frame);
  await prisma.user.create({ data: { id: userId, email: userId + "@example.invalid" } });
  await prisma.brandWorkspace.create({ data: { id: workspaceId, ownerId: userId, name: "本机图层验收" } });
  await prisma.project.create({ data: { id: projectId, workspaceId, name: "两份透明稿" } });
  const base = { workspaceId, category: "OTHER" as const, mimeType: "image/png", fileName: "fixture.png" };
  await prisma.asset.create({
    data: {
      ...base,
      id: uploadId,
      url: rawUrl(uploadId),
      storageKey: sourceKey,
      sizeBytes: frame.length,
      projectLinks: { create: { projectId, kind: "MATERIAL" } },
    },
  });
  const upload = await prisma.asyncTask.create({ data: { workspaceId, kind: "STUDIO_UPLOAD", status: "SUCCEEDED" } });
  await prisma.studioMaterialUpload.create({
    data: {
      taskId: upload.id,
      workspaceId,
      projectId,
      userId,
      mutationId: randomUUID(),
      assetId: uploadId,
      fileName: "scene.png",
      sha256: digest(frame),
      objectKey: sourceKey,
      mimeType: "image/png",
      ...size,
      sizeBytes: frame.length,
      expiresAt,
    },
  });
  const layers = [],
    keys: string[] = [];
  const scene = emptyOwnedDocument();
  for (const [order, bytes] of [fixture.sibling, fixture.png].entries()) {
    const assetId = "sdl_" + requestId + "_" + order,
      key =
        workspaceId + "/studio-layer-assets/" + projectId + "/" + requestId + "/" + randomUUID() + "/" + order + ".bin";
    storage.set(key, encryptStudioBase(bytes, { workspaceId, projectId, outputId: requestId + "_" + order }));
    keys.push(key);
    await prisma.asset.create({
      data: {
        ...base,
        id: assetId,
        libraryKind: "GENERATED",
        url: rawUrl(assetId),
        storageKey: key,
        sizeBytes: bytes.length,
        availableForGeneration: false,
        projectLinks: { create: { projectId, kind: "MATERIAL" } },
      },
    });
    const sha = digest(bytes);
    layers.push({
      order,
      assetId,
      assetSha256: sha,
      ...size,
      sizeBytes: bytes.length,
      mimeType: "image/png",
      url: rawUrl(assetId),
      alphaBounds: { left: 0, top: 0, ...size },
      inkCoverage: order === 0 ? 1 : 5 / 6,
    });
    scene.items.push({
      id: "shape:layer-" + order,
      kind: "image",
      assetId,
      assetSha256: sha,
      url: rawUrl(assetId),
      parentId: scene.pageId,
      x: order * 100,
      y: 0,
      w,
      h,
      opacity: 1,
      rotation: 0,
    });
  }
  await prisma.studioDecompositionRequest.create({
    data: {
      id: requestId,
      workspaceId,
      projectId,
      userId,
      mutationId: randomUUID(),
      payloadHash: digest(frame),
      sourceShapeId: "shape:upload",
      assetId: uploadId,
      assetSha256: digest(frame),
      documentRevision: 1,
      sourceWidth: w,
      sourceHeight: h,
      sourceObjectKey: sourceKey,
      sourceMimeType: "image/png",
      sourceSizeBytes: frame.length,
      layerCount: 2,
      publishedLayers: layers,
      objectKeys: keys,
      status: "SUCCEEDED",
      expiresAt,
    },
  });
  await prisma.editorDocument.create({
    data: {
      workspaceId,
      projectId,
      updatedById: userId,
      canvas: await encodeOwnedCanvas(scene),
      checksum: digest(frame),
      mutationId: randomUUID(),
    },
  });
  return {
    layers,
    keys,
    requestId,
    target: { shapeId: "shape:layer-1", assetSha256: digest(fixture.png) },
    sibling: { shapeId: "shape:layer-0", assetSha256: digest(fixture.sibling) },
  };
}

it
  .skipIf(!db || !python || !process.env.SOL_DSH_EXECUTABLE)
  .each(["valid", "forged-opacity", "replaced-approval"] as const)(
  "confirms one archived layer, verifies alpha on archive and reopens it: %s",
  async (mode) => {
    const database = new URL(db!);
    if (
      db !== process.env.DATABASE_URL ||
      database.hostname !== "127.0.0.1" ||
      !["/sol_agent_test", "/novart_integration_test"].includes(database.pathname) ||
      new URL(python!).origin !== python ||
      new URL(python!).hostname !== "127.0.0.1"
    )
      throw Error("Requires isolated PG and loopback Python AI");
    const objects = new Map<string, Buffer>(),
      imageCalls: string[] = [],
      textCalls: string[] = [];
    const fixture = await pngFixture(),
      proposal = "将当前图层的可见部分改为白色，保留轮廓。";
    const white = await sharp({ create: { width: w * 2, height: h * 2, channels: 3, background: "white" } })
      .png()
      .toBuffer();
    const images = await listen(async (req, res) => {
      try {
        imageCalls.push(req.url ?? "");
        expect(req.url).toBe("/v1/images/edits");
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const form = await new Response(new Uint8Array(Buffer.concat(chunks)), {
          headers: { "content-type": req.headers["content-type"]! },
        }).formData();
        const input = form.get("image");
        if (!input || typeof input === "string") throw Error("missing archived file");
        expect(Buffer.from(await input.arrayBuffer())).toEqual(fixture.png);
        expect(form.get("n")).toBe("1");
        expect(form.has("mask")).toBe(true);
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ data: [{ b64_json: white.toString("base64") }] }));
      } catch {
        res.writeHead(422).end();
      }
    });
    const texts = await listen(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (req.url !== "/v1/chat/completions" || !body.stream) throw Error("unexpected text URL");
        const steps = ["skill", "observe_canvas", "inspect_visual", "prepare_edit"];
        const tool = steps[textCalls.length];
        textCalls.push(tool ?? "final");
        const delta = tool
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "tool-" + textCalls.length,
                  type: "function",
                  function: {
                    name: tool,
                    arguments: JSON.stringify(tool === "skill" ? { name: "targeted-revision" } : {}),
                  },
                },
              ],
            }
          : {
              role: "assistant",
              content: JSON.stringify({
                primarySkill: "targeted-revision",
                recommendation: "已定位用户指定的透明图层，颜色仍待核对。",
                editInstruction: proposal,
              }),
            };
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const choice of [
          { delta, finish_reason: null },
          { delta: {}, finish_reason: tool ? "tool_calls" : "stop" },
        ])
          res.write(
            "data: " +
              JSON.stringify({
                id: "fixture",
                object: "chat.completion.chunk",
                created: 1,
                model: "protocol",
                choices: [{ index: 0, ...choice }],
              }) +
              "\n\n",
          );
        res.end("data: [DONE]\n\n");
      } catch {
        res.writeHead(400).end();
      }
    });
    const home = await homePrefix();
    try {
      vi.stubEnv("SETTINGS_ENC_KEY", "local-layer-acceptance");
      vi.stubEnv("DEEPFLARE_V2_ENABLED", "1");
      vi.stubEnv("DEEPFLARE_V2_WORKSPACE_IDS", workspaceId);
      vi.stubEnv("SOL_DSH_ENABLED", "1");
      vi.stubEnv("DEEPFLARE_V2_NATIVE_DISPATCH", "1");
      vi.stubEnv("SOL_DSH_HOME", home);
      vi.stubEnv("BRANDAI_AI_SERVICE_URL", python!);
      bindTestPilot(userId, texts.base + "/v1", userId);
      vi.stubEnv(
        "SOL_PILOT_EDIT_BINDING",
        JSON.stringify({ bindingId: userId, model: "gpt-image-2", apiKey: "local-edit", baseUrl: images.base + "/v1" }),
      );
      const s3 = await import("../src/lib/s3"),
        settings = await import("../src/lib/settings");
      vi.spyOn(settings, "getEffectiveStorage").mockResolvedValue({
        endpoint: images.base,
        bucket: "test",
        region: "test",
        publicUrl: images.base + "/objects",
        accessKey: "fixture",
        secretKey: "fixture",
        configured: true,
        forcePathStyle: true,
      });
      vi.spyOn(s3, "getObjectStream").mockImplementation(async (key) => {
        const bytes = objects.get(key);
        if (!bytes) throw Error("missing local object");
        return { body: Readable.from([bytes]), contentLength: bytes.length, contentType: "application/octet-stream" };
      });
      vi.spyOn(s3, "uploadBuffer").mockImplementation(async (bytes, _, prefix, _signal, key) => {
        if (!key?.startsWith(prefix + "/")) throw Error("unknown test object scope");
        objects.set(key, Buffer.from(bytes));
        return { key, url: images.base + "/objects/" + key };
      });
      const { layers, keys, target, sibling } = await seedLayers(objects, fixture);
      const rawRoute = await import("../src/app/api/workspaces/[wsId]/assets/[assetId]/raw/route");
      const raw = (assetId: string) =>
        rawRoute.GET(new Request("http://127.0.0.1" + rawUrl(assetId), { headers: authHeader }), {
          params: Promise.resolve({ wsId: workspaceId, assetId }),
        });
      const open = async (assetId: string) => {
        const r = await raw(assetId);
        expect(r.status).toBe(200);
        return Buffer.from(await r.arrayBuffer());
      };
      const siblingBytes = await open(layers[0]!.assetId),
        sourceBytes = await open(layers[1]!.assetId);
      expect(sourceBytes).toEqual(fixture.png);
      expect(siblingBytes).toEqual(fixture.sibling);
      const originalCipher = keys.map((k) => digest(objects.get(k)!));
      expect(originalCipher[1]).not.toBe(target.assetSha256);
      const route = await import("../src/app/api/workspaces/[wsId]/projects/[projectId]/sol-poster-brief/route");
      const ctx = { params: Promise.resolve({ wsId: workspaceId, projectId }) },
        url = "http://127.0.0.1/api/workspaces/" + workspaceId + "/projects/" + projectId + "/sol-poster-brief";
      const post = (b: unknown) =>
        route.POST(new Request(url, { method: "POST", headers: authHeader, body: JSON.stringify(b) }), ctx);
      const history = () => route.GET(new Request(url, { headers: authHeader }), ctx);
      const scope = { documentRevision: 1, contextRevision: 0, target };
      const draft = await post({
        ...scope,
        mutationId: randomUUID(),
        conversation: { message: proposal, access: "prepare-edit" },
      });
      const receipt = await draft.json();
      expect(draft.status, JSON.stringify(receipt)).toBe(202);
      const { runPosterBrief } = await import("../src/lib/sol-poster-brief");
      await runPosterBrief(receipt.id);
      const suggest = (await (await history()).json()).find((r: { id: string }) => r.id === receipt.id);
      expect(suggest.status, suggest.error).toBe("SUCCEEDED");
      expect(suggest.review.editInstruction).toBe(proposal);
      expect(textCalls).toEqual(["skill", "observe_canvas", "inspect_visual", "prepare_edit", "final"]);
      const cmd = { ...scope, action: "confirm-edit", briefId: receipt.id };
      const rejected = await post({ ...cmd, target: sibling });
      expect(rejected.status).toBe(409);
      expect(imageCalls).toHaveLength(0);
      const accepted = await post(cmd),
        accept = await accepted.json();
      expect(accepted.status, JSON.stringify(accept)).toBe(202);
      const duplicate = await post(cmd);
      expect((await duplicate.json()).requestId).toBe(accept.requestId);
      expect(accept.results).toHaveLength(0);
      expect(accept.layerEdit).toMatchObject({ shapeId: target.shapeId, alphaVerified: false });
      const sg = await prisma.studioGenerationRequest.findUniqueOrThrow({ where: { id: accept.requestId } });
      const { studioRoute } = await import("../src/lib/studio-route");
      const generation = async () => {
        const query = new URLSearchParams({ workspaceId, projectId, requestId: sg.id });
        const response = await studioRoute(
          new Request("http://127.0.0.1/studio/generation?" + query, { headers: authHeader }),
        );
        expect(response.status).toBe(200);
        return response.json();
      };
      if (mode === "forged-opacity") {
        // Corrupt the Python adapter's actual reply at the Web transport boundary. The provider still executes once.
        const { ai } = await import("../src/lib/ai"),
          send = ai.studioEdit.bind(ai);
        const forged = await sharp({ create: { width: w, height: h, channels: 4, background: "white" } })
          .png()
          .toBuffer();
        vi.spyOn(ai, "studioEdit").mockImplementation(async (...args) => {
          const value = await send(...args);
          return {
            ...value,
            versions: value.versions.map((version) => ({
              ...version,
              imageUrl: "data:image/png;base64," + forged.toString("base64"),
              params: { ...version.params, solLayerAlphaVerified: true },
            })),
          };
        });
      }
      const { runGenerateJob } = await import("../src/lib/workers/generate.worker");
      const run = () =>
        runGenerateJob({ data: { generationId: sg.generationId }, updateProgress: async () => {} } as Parameters<
          typeof runGenerateJob
        >[0]);
      if (mode === "replaced-approval") {
        const replacement = randomUUID();
        const changed = await prisma.$executeRaw`UPDATE "AsyncTask"
          SET "resultJson" = jsonb_set("resultJson", '{editRequestId}', to_jsonb(${replacement}::text))
          WHERE id = ${receipt.id} AND "workspaceId" = ${workspaceId} AND "resultJson"->>'editRequestId' = ${sg.id}`;
        expect(changed).toBe(1);
        await expect(run()).rejects.toThrow("本次改图与已确认的图层或任务不一致");
        const rejectedOrder = await prisma.studioGenerationRequest.findUniqueOrThrow({
          where: { id: sg.id },
          select: { status: true, outputs: true, artifacts: true },
        });
        expect(rejectedOrder).toMatchObject({ status: "FAILED", outputs: [], artifacts: [] });
        await run();
        expect(imageCalls).toHaveLength(0);
        expect((await generation()).results).toHaveLength(0);
        expect(await open(layers[0]!.assetId)).toEqual(siblingBytes);
        expect(await open(layers[1]!.assetId)).toEqual(sourceBytes);
        if (process.env.SOL_LAYER_TEST_TRACE === "1")
          console.info(
            "SOL_LAYER_APPROVAL_REPLACED",
            JSON.stringify({
              confirmed: accepted.status,
              changedMatchingBriefs: changed,
              status: rejectedOrder.status,
              providerPostsAfterWorkerReplay: imageCalls.length,
              archivedOutputs: rejectedOrder.outputs.length,
              enqueuedArtifacts: rejectedOrder.artifacts.length,
              sourceAndSiblingUnchanged: true,
            }),
          );
        return;
      }
      await run();
      await run();
      const staged = await prisma.studioGenerationRequest.findUniqueOrThrow({
        where: { id: sg.id },
        include: { outputs: true, artifacts: true },
      });
      expect(staged.status, staged.error ?? "worker").toBe("SUCCEEDED");
      expect(staged.artifacts).toHaveLength(1);
      expect((await generation()).layerEdit.alphaVerified).toBe(false);
      const { runStudioGenerationArtifactJob } = await import("../src/lib/workers/studio-generation-artifacts.worker");
      const artifact = staged.artifacts[0]!;
      const archive = () =>
        runStudioGenerationArtifactJob({
          data: { outputId: artifact.outputId, epoch: artifact.expiresAt.getTime() },
          opts: { attempts: 1 },
          attemptsMade: 0,
        } as Parameters<typeof runStudioGenerationArtifactJob>[0]);
      if (mode === "forged-opacity") {
        await archive();
        const denied = await prisma.studioGeneratedMaterial.findUniqueOrThrow({
          where: { outputId: artifact.outputId },
        });
        expect(denied).toMatchObject({ status: "FAILED", versionId: null, assetId: null });
        const unavailable = await generation();
        expect(unavailable.layerEdit.alphaVerified).toBe(false);
        expect(unavailable.results).toHaveLength(0);
        expect(imageCalls).toEqual(["/v1/images/edits"]);
        expect(await open(layers[0]!.assetId)).toEqual(siblingBytes);
        expect(await open(layers[1]!.assetId)).toEqual(sourceBytes);
        if (process.env.SOL_LAYER_TEST_TRACE === "1")
          console.info(
            "SOL_LAYER_FORGED",
            JSON.stringify({
              providerCalls: 1,
              proposedAlphaVerified: true,
              archiveStatus: denied.status,
              publicAlphaVerified: false,
              publishedVersions: 0,
              sourceAndSiblingUnchanged: true,
            }),
          );
        return;
      }
      await archive();
      await archive();
      const after = await prisma.studioGeneratedMaterial.findUniqueOrThrow({ where: { outputId: artifact.outputId } });
      expect(after.status, after.error ?? "archive").toBe("SUCCEEDED");
      expect(after.assetId).toBeTruthy();
      expect(after.versionId).toBeTruthy();
      const archiveVersion = await prisma.generationVersion.findUniqueOrThrow({ where: { id: after.versionId! } });
      expect(archiveVersion.params).toMatchObject({ solLayerAlphaVerified: true });
      const reopened = (await (await history()).json()).find((r: { id: string }) => r.id === receipt.id);
      expect(reopened.editRequestId).toBe(sg.id);
      const view = await generation();
      expect(view.results).toHaveLength(1);
      expect(view.layerEdit).toMatchObject({ alphaVerified: true, assetSha256: target.assetSha256 });
      expect(view.results[0]).toMatchObject({ versionId: after.versionId, assetId: after.assetId });
      const bytes = await open(after.assetId!),
        out = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
      expect(out.info).toMatchObject({ width: w, height: h, channels: 4 });
      expect(digest(bytes)).toBe(after.sha256);
      const expected = Buffer.from(fixture.pixels);
      for (let i = 0; i < expected.length; i += 4) if (expected[i + 3]) expected.fill(255, i, i + 3);
      expect(out.data).toEqual(expected);
      expect(keys.map((k) => digest(objects.get(k)!))).toEqual(originalCipher);
      expect(await open(layers[0]!.assetId)).toEqual(siblingBytes);
      expect(await open(layers[1]!.assetId)).toEqual(sourceBytes);
      expect(imageCalls).toEqual(["/v1/images/edits"]);
      const usage = await prisma.$queryRaw<
        { operation: string; used: number }[]
      >`SELECT operation,used FROM "SolPilotUsage" WHERE "bindingId"=${userId} AND operation IN ('generate','vision','edit') ORDER BY operation`;
      expect(usage).toEqual([{ operation: "edit", used: 1 }]);
      if (process.env.SOL_LAYER_TEST_TRACE === "1")
        console.info(
          "SOL_LAYER_REPAINT",
          JSON.stringify({
            textSteps: textCalls,
            wrongTarget: rejected.status,
            submit: accepted.status,
            duplicateSameRequest: true,
            editRequests: imageCalls.length,
            otherImageModelOperations: 0,
            usage: usage[0],
            sourceHash: target.assetSha256,
            siblingHash: sibling.assetSha256,
            finalHash: after.sha256,
            archiveAlphaVerified: true,
            pixelsChecked: w * h,
            invisiblePixels: 1024,
            semiTransparentPixels: 4096,
            sourceAndSiblingUnchanged: true,
            historyReopened: true,
            upstreamReply: "192x128 opaque white RGB",
            inputAndOutput: "96x64 RGBA",
            scope:
              "isolated PG, native DSH, actual Web workers and Python; synthetic encrypted initial decomposition fixture; queue and object store use test adapters",
          }),
        );
    } finally {
      await close(images.server);
      await close(texts.server);
      await rm(home, { recursive: true, force: true });
      await prisma.$executeRaw`DELETE FROM "SolPilotUsage" WHERE "bindingId"=${userId}`;
      await prisma.brandWorkspace.deleteMany({ where: { id: workspaceId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  },
  45_000,
);
