import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import { POST } from "../src/app/api/workspaces/[wsId]/projects/[projectId]/export/route";

const owner = randomUUID(), reviewer = randomUUID(), outsider = randomUUID();
let actor = owner;
const objects = new Map<string, Buffer>();
vi.mock("../src/auth", () => ({ auth: async () => ({ user: { id: actor } }) }));
// Python's independent ZIP/CRC reader verifies actual file contents, including
// the local headers, central directory, and per-member cryptographic hashes.
function inspectZip(bytes: Buffer) {
  const script = [
    "import hashlib, io, json, sys, zipfile",
    "z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))",
    "assert z.testzip() is None",
    "print(json.dumps({'files': {i.filename: hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist() if i.filename.startswith('images/')}, 'manifest': json.loads(z.read('manifest.json'))}))",
  ].join("\n");
  return JSON.parse(execFileSync(process.platform === "win32" ? "python" : "python3", ["-c", script], { input: bytes }).toString()) as {
    files: Record<string, string>;
    manifest: { versions: { versionId: string; imageFile: string; imageError?: string }[] };
  };
}

const db = process.env.SOL_AGENT_TEST_DB;
it.skipIf(!db)("builds complete selected ZIPs and identifies unreadable, missing or inaccessible selections without leaking another project", async () => {
  const database = new URL(db!);
  if (process.env.DATABASE_URL !== db || database.hostname !== "127.0.0.1" || !["/sol_agent_test", "/novart_integration_test"].includes(database.pathname)) {
    throw new Error("Local disposable test DB required");
  }
  const ws = randomUUID(), project = randomUUID(), otherProject = randomUUID();
  const image = await sharp({ create: { width: 5, height: 9, channels: 3, background: "red" } }).png().toBuffer();
  const sha = createHash("sha256").update(image).digest("hex");
  const url = "data:image/png;base64," + image.toString("base64");
  const call = (ids: string[], requireComplete = true) => POST(new Request("http://localhost/export", {
    method: "POST", body: JSON.stringify({ versionIds: ids, requireComplete }),
  }), { params: Promise.resolve({ wsId: ws, projectId: project }) });
  const makeVersion = (generationId: string, imageUrl: string, isFinal = true) =>
    prisma.generationVersion.create({ data: { generationId, imageUrl, isFinal, index: 0 } });
  const storage = createServer((req, res) => {
    const path = req.url?.split("?")[0] ?? "";
    const key = path.startsWith("/test-images/") ? path.slice("/test-images/".length) : "";
    const bytes = objects.get(key);
    if (!bytes) {
      res.writeHead(404, { "content-type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>");
      return;
    }
    res.writeHead(200, { "content-type": "image/png", "content-length": bytes.length }).end(bytes);
  });
  storage.listen(0, "127.0.0.1");
  await once(storage, "listening");
  const origin = "http://127.0.0.1:" + (storage.address() as { port: number }).port;
  vi.stubEnv("S3_ENDPOINT", origin);
  vi.stubEnv("S3_BUCKET", "test-images");
  vi.stubEnv("S3_PUBLIC_URL", origin + "/test-images");
  vi.stubEnv("S3_FORCE_PATH_STYLE", "true");
  vi.stubEnv("S3_ACCESS_KEY", "local-fixture");
  vi.stubEnv("S3_SECRET_KEY", "disposable-fixture");
  try {
    for (const id of [owner, reviewer, outsider]) await prisma.user.create({ data: { id, email: id + "@example.invalid" } });
    await prisma.brandWorkspace.create({ data: { id: ws, name: "Delivery test", ownerId: owner } });
    await prisma.membership.create({ data: { workspaceId: ws, userId: reviewer, role: "REVIEWER" } });
    for (const id of [project, otherProject]) await prisma.project.create({ data: { id, workspaceId: ws, name: "campaign" } });
    const gen = await prisma.generation.create({ data: { id: "test/" + randomUUID(), workspaceId: ws, projectId: project, sceneType: "SCENE", scene: "original", sellingPoint: "test" } });
    const other = await prisma.generation.create({ data: { workspaceId: ws, projectId: otherProject, sceneType: "SCENE", scene: "private metadata", sellingPoint: "private copy" } });
    const archive = await makeVersion(gen.id, "https://expired.invalid/not-a-public-download");
    const second = await makeVersion(gen.id, url);
    const third = await makeVersion(gen.id, url);
    const oldObjectKey = `generations/${ws}/old.png`;
    objects.set(oldObjectKey, image);
    const classic = await makeVersion(gen.id, `${origin}/test-images/${oldObjectKey}`);
    const classicZip = await call([classic.id]);
    expect(Object.values(inspectZip(Buffer.from(await classicZip.arrayBuffer())).files)).toEqual([sha]);
    const draft = await makeVersion(gen.id, url, false);
    const privateVersion = await makeVersion(other.id, url);
    const corrupt = await makeVersion(gen.id, "data:image/png;base64,PGh0bWw+");
    const truncated = image.subarray(0, image.indexOf(Buffer.from("IDAT")) + 5);
    expect((await sharp(truncated).metadata()).width).toBe(5);
    const brokenPng = await makeVersion(gen.id, "data:image/png;base64," + truncated.toString("base64"));
    const expiresAt = new Date(Date.now() + 3600000);
    const request = await prisma.studioGenerationRequest.create({ data: { workspaceId: ws, userId: owner, projectId: project,
      mutationId: randomUUID(), payloadHash: sha, prompt: "fixture", sizeSelection: {}, workflowRevision: 0,
      documentRevision: 1, generationId: gen.id, jobData: {}, contextHash: sha, status: "SUCCEEDED", expiresAt } });
    const output = await prisma.studioGenerationOutput.create({ data: { id: randomUUID(), requestId: request.id, workspaceId: ws,
      projectId: project, index: 0, widthHint: 5, heightHint: 9, params: {}, expiresAt } });
    const key = ws + "/approved.png";
    await prisma.studioGeneratedMaterial.create({ data: { outputId: output.id, requestId: request.id, workspaceId: ws, projectId: project,
      userId: owner, versionId: archive.id, objectKey: key, sha256: sha, status: "SUCCEEDED", expiresAt } });
    objects.set(key, image);

    const good = await call([archive.id, second.id, third.id, second.id]);
    expect(good.status).toBe(200);
    const zip = inspectZip(Buffer.from(await good.arrayBuffer()));
    expect(zip.manifest.versions.map(x => x.versionId)).toEqual([archive.id, second.id, third.id]);
    expect(Object.keys(zip.files)).toHaveLength(3);
    for (const v of zip.manifest.versions) {
      expect(v.imageFile).toMatch(/^images\/test%2F[\w-]+-v0(?:-\d+)?\.png$/);
      expect(zip.files[v.imageFile]).toBe(sha);
    }
    const unavailable = await call([second.id, randomUUID()]);
    const foreign = await call([second.id, privateVersion.id]);
    expect(foreign.status).toBe(409);
    expect(await foreign.json()).toEqual(await unavailable.json());
    actor = reviewer;
    expect(await (await call([second.id, draft.id])).json()).toMatchObject({ error: expect.stringContaining("第 2 件") });
    const legacy = await call([privateVersion.id, second.id, draft.id], false);
    expect(inspectZip(Buffer.from(await legacy.arrayBuffer())).manifest.versions.map(v => v.versionId)).toEqual([second.id]);
    actor = outsider;
    expect((await call([archive.id])).status).toBe(404);
    actor = owner;
    for (const failure of ["hash mismatch", "missing"]) {
      if (failure === "missing") objects.delete(key); else objects.set(key, Buffer.from("changed"));
      const broken = await call([second.id, archive.id]);
      expect(broken.status).toBe(409);
      expect(broken.headers.get("content-disposition")).toBeNull();
      expect(await broken.json()).toMatchObject({ error: expect.stringContaining("第 2 件") });
    }
    const overLimit = await call(Array.from({ length: 101 }, () => randomUUID()));
    expect(overLimit.status).toBe(413);
    const invalid = await call([second.id, corrupt.id, brokenPng.id, privateVersion.id]);
    expect(invalid.status).toBe(409);
    expect(await invalid.json()).toMatchObject({ details: { issues: [
      { selectionIndex: 1, reason: "归档图片不可读取或校验失败" },
      { selectionIndex: 2, reason: "归档图片不可读取或校验失败" },
      { selectionIndex: 3, reason: "所选版本不可交付，请核对选择或发布状态" },
    ] } });
  } finally {
    storage.closeAllConnections();
    await new Promise<void>(resolve => storage.close(() => resolve()));
    vi.unstubAllEnvs();
    objects.clear(); actor = owner;
    await prisma.brandWorkspace.deleteMany({ where: { id: ws } });
    await prisma.user.deleteMany({ where: { id: { in: [owner, reviewer, outsider] } } });
  }
}, 30_000);
