import {
  GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import {
  probeArchivePrivacy, readApprovedArchivePlan, storeApprovedArchive,
} from "../scripts/sol-preview-archive.mts";

const dataScope = "novart_preview_df_2_sol";
const libraryId = "df-2-sol-open-design-201";
const recipient = {
  kind: "library", origin: "https://df-2-sol-brandai-platform.geole.me", library_id: libraryId,
};
const digest = (body: Buffer) => createHash("sha256").update(body).digest("hex");
const json = (value: unknown) => Buffer.from(JSON.stringify(value) + "\n");

function publicationFixture() {
  const archive = new Map<string, Buffer>();
  const release = `snapshots/releases/${libraryId}`;
  function entry(route: string, body: Buffer, contentType: string, pointer = false) {
    const sha256 = digest(body);
    archive.set(sha256, body);
    const relativeKey = `inspiration-publisher/${libraryId}/${route}`;
    return { route, relativeKey, scopedKey: `deployments/${dataScope}/${relativeKey}`, sha256,
      size: body.length, contentType, writePolicy: "create_or_verify_identical",
      ...(pointer ? { inlineUtf8: body.toString("utf8") } : { sourcePath: `unused/${sha256}` }) };
  }
  const images = Array.from({ length: 201 }, (_, index) => {
    const body = Buffer.from(`fixture ${index}`);
    return entry(`${release}/objects/${digest(body)}`, body, "image/jpeg");
  });
  const imageBytes = images.reduce((sum, image) => sum + image.size, 0);
  const partBody = json({ fixture: true });
  const part = entry(`${release}/parts/${digest(partBody)}`, partBody, "application/json");
  // The test exercises the writer with a synthetic, already attested plan and no signer or live storage.
  const manifest = entry(`${release}/manifest`, json({
    schema_version: 3, kind: "snapshot", recipient, release_id: libraryId, sequence: 1,
    parent_release_id: null, created_at: "2026-01-01T00:00:00Z", taxonomy_version: "fixture",
    request_hash: "1".repeat(64), records_count: 201, image_count: 201, image_bytes: imageBytes,
    withdrawal_sequence: 0, parts: [{ prefix: "ab", sha256: part.sha256, size: part.size, records_count: 201 }],
    key_id: "fixture", signature: Buffer.alloc(64).toString("base64"),
  }), "application/json");
  const withdrawal = entry("withdrawals/latest", json({ schema_version: 2, recipient,
    status: "empty", withdrawal: null }), "application/json", true);
  const latest = entry("snapshots/latest", json({ schema_version: 3, recipient, status: "published",
    release: { release_id: libraryId, sequence: 1, manifest_sha256: manifest.sha256 } }), "application/json", true);
  const raw = json({ schemaVersion: 1, scope: "sealed_managed_delivery", recipient, dataScope, releaseId: libraryId,
    signedManifestSha256: manifest.sha256, imageCount: images.length, caseCount: 201, imageBytes, parts: 1,
    objectsInWriteOrder: [...images, part, manifest, withdrawal, latest] });
  const scope = { libraryId, releaseId: libraryId, manifestSha256: manifest.sha256, planSha256: digest(raw),
    bucket: `df-2-sol-archive-${manifest.sha256.slice(0,20)}`,
    objectPrefix: `inspiration-preview-bootstrap/${libraryId}/${manifest.sha256}` };
  return { archive, raw, scope };
}

class MemoryStore {
  objects = new Map<string, { body: Buffer; contentType: string }>();
  putKeys: string[] = [];

  async send(command: GetObjectCommand | ListObjectsV2Command | PutObjectCommand) {
    if (command instanceof ListObjectsV2Command) {
      const key = command.input.Prefix!;
      return { Contents: this.objects.has(key) ? [{ Key: key }] : [] };
    }
    const key = command.input.Key!;
    if (command instanceof PutObjectCommand) {
      expect(command.input.IfNoneMatch).toBe("*");
      this.putKeys.push(key);
      if (this.objects.has(key)) throw Object.assign(new Error(), { $metadata: { httpStatusCode: 412 } });
      this.objects.set(key, { body: Buffer.from(command.input.Body as Buffer), contentType: command.input.ContentType! });
      return {};
    }
    const object = this.objects.get(key)!;
    return { Body: Readable.from(object.body), ContentLength: object.body.length, ContentType: object.contentType };
  }
}

it("keeps the snapshot unavailable on checksum failure, then resumes and replays without replacing pointers", async () => {
  const { archive, raw, scope } = publicationFixture();
  expect(() => readApprovedArchivePlan(raw, { ...scope, planSha256: "0".repeat(64) })).toThrow("PLAN_SHA_MISMATCH");
  const plan = readApprovedArchivePlan(raw, scope);
  expect(plan.uploads.every(object => object.key.startsWith(`deployments/${dataScope}/${scope.objectPrefix}/`))).toBe(true);
  const root = await mkdtemp(join(tmpdir(), "sol-archive-publication-"));
  const storage = new MemoryStore();
  const client = storage as unknown as S3Client;
  try {
    for (const [sha, body] of archive) await writeFile(join(root, sha), body);
    const first = plan.uploads[0]!;
    const second = plan.uploads[1]!;
    const latest = plan.uploads.at(-1)!;
    await writeFile(join(root, second.sha256), Buffer.alloc(second.size));
    await expect(storeApprovedArchive(client, "fixture", root, plan)).rejects.toThrow("ARCHIVE_OBJECT_SHA_MISMATCH");
    expect(storage.putKeys).toEqual([first.key]);
    expect(storage.objects.has(latest.key)).toBe(false);

    await writeFile(join(root, second.sha256), archive.get(second.sha256)!);
    expect(await storeApprovedArchive(client, "fixture", root, plan)).toEqual({ written: 204, verifiedExisting: 1 });
    expect(storage.putKeys.slice(-3)).toEqual(plan.uploads.slice(-3).map(object => object.key));
    const before = storage.putKeys.length;
    expect(await storeApprovedArchive(client, "fixture", root, plan)).toEqual({ written: 0, verifiedExisting: 205 });
    storage.objects.set(latest.key, { body: Buffer.alloc(latest.size), contentType: latest.contentType });
    await expect(storeApprovedArchive(client, "fixture", root, plan)).rejects.toThrow("STORED_OBJECT_SHA_MISMATCH");
    expect(storage.putKeys).toHaveLength(before);
  } finally {
    for (const filename of await readdir(root)) await unlink(join(root, filename));
    await rmdir(root);
  }
});

it.each([403, 200])("checks both anonymous routes and removes its single canary even when public GET returns %i", async status => {
  const { scope } = publicationFixture();
  const calls: string[] = [];
  let payload: Buffer | undefined;
  let canaryPath = "";
  const etag = '"fixture"';
  const client = new S3Client({ endpoint: "https://storage.invalid", region: "us-east-1", forcePathStyle: true,
    credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" }, requestChecksumCalculation: "WHEN_REQUIRED",
    requestHandler: { async handle(request: { method: string; path: string; headers: Record<string, string>;
      query?: Record<string, unknown>; body?: unknown }) {
      calls.push(request.method);
      if (request.method === "PUT") {
        expect(request.headers["if-none-match"]).toBe("*");
        payload = Buffer.from(request.body as Buffer);
        canaryPath = request.path;
      }
      if (request.method === "GET" && !request.query?.["list-type"]) {
        expect(request.path).toBe(canaryPath);
        return { response: { statusCode: 200, headers: { etag, "content-type": "application/octet-stream",
          "content-length": String(payload!.length) }, body: Readable.from(payload!) } };
      }
      if (request.method === "DELETE") {
        expect(request.path).toBe(canaryPath);
        expect(request.headers["if-match"]).toBe(etag);
        payload = undefined;
      }
      return { response: { statusCode: request.method === "DELETE" ? 204 : 200, headers: {},
        body: Readable.from(Buffer.from("<ListBucketResult></ListBucketResult>")) } };
    } },
  });
  const anonymous = vi.fn(async (url: URL) => new Response(null, { status: url.hostname === "public.invalid" ? status : 403 }));
  vi.stubGlobal("fetch", anonymous);
  try {
    const operation = probeArchivePrivacy(client, { bucket: "fixture", publicUrl: "https://public.invalid/assets" }, scope);
    if (status === 403) await expect(operation).resolves.toMatchObject({ ownProbeDeleted: true });
    else await expect(operation).rejects.toThrow("PROBE_PREFIX_NOT_PRIVATE");
    expect(calls).toEqual(["PUT", "GET", "DELETE", "GET"]);
    expect(payload).toBeUndefined();
    expect(anonymous.mock.calls.map(([url]) => url.toString())).toEqual([
      `https://storage.invalid${canaryPath}`, `https://public.invalid/assets${canaryPath.replace(/^\/fixture/, "")}`,
    ]);
  } finally {
    vi.unstubAllGlobals();
    client.destroy();
  }
});
