import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { InspirationSnapshotManifest, InspirationSnapshotRecipient } from "@brandai/contracts";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { assertRuntimeDataScope, dataScope, scopedObjectKey } from "../runtime-data-scope.mjs";
import { previewArchiveScope, protectedPreviewArchiveEndpoint } from "../src/lib/inspiration/preview-archive-scope";
import type { StorageConfig } from "../src/lib/settings";

const DATA_SCOPE = "novart_preview_df_2_sol";
const ARCHIVE_DATA_ENV = { NOVART_DATA_SCOPE: DATA_SCOPE, NODE_ENV: process.env.NODE_ENV };
const LIBRARY_ID = "df-2-sol-open-design-201";
const RECEIVER_ORIGIN = "https://df-2-sol-brandai-platform.geole.me";
const OBJECT_LIMIT = 8 * 1024 * 1024;
const PLAN_LIMIT = 2 * 1024 * 1024;
const DIGEST = /^[a-f0-9]{64}$/;

const PlannedObject = z.object({
  route: z.string(),
  relativeKey: z.string(),
  scopedKey: z.string(),
  size: z.number().int().min(1).max(OBJECT_LIMIT),
  sha256: z.string().regex(DIGEST),
  contentType: z.enum(["image/jpeg", "application/json"]),
  writePolicy: z.literal("create_or_verify_identical"),
  sourcePath: z.string().optional(),
  inlineUtf8: z.string().optional(),
}).strict();

const PublicationPlan = z.object({
  schemaVersion: z.literal(1),
  scope: z.literal("sealed_managed_delivery"),
  dataScope: z.literal(DATA_SCOPE),
  recipient: InspirationSnapshotRecipient,
  releaseId: z.string(),
  signedManifestSha256: z.string().regex(DIGEST),
  imageCount: z.literal(201),
  caseCount: z.literal(201),
  imageBytes: z.number().int().positive(),
  parts: z.number().int().positive(),
  objectsInWriteOrder: z.array(PlannedObject),
}).strict();

type ArchiveScope = ReturnType<typeof previewArchiveScope>;
type ArchiveObject = { key: string; sha256: string; size: number; contentType: string };

class ArchiveError extends Error {}

function requireArchive(value: unknown, code: string): asserts value {
  if (!value) throw new ArchiveError(code);
}

const sha256 = (value: Buffer) => createHash("sha256").update(value).digest("hex");
const httpStatus = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
const sameRecipient = (value: unknown) => {
  const parsed = InspirationSnapshotRecipient.safeParse(value);
  return parsed.success && parsed.data.library_id === LIBRARY_ID && parsed.data.origin === RECEIVER_ORIGIN;
};

export function readApprovedArchivePlan(raw: Buffer, scope: ArchiveScope) {
  requireArchive(raw.length <= PLAN_LIMIT && sha256(raw) === scope.planSha256, "PLAN_SHA_MISMATCH");
  const plan = PublicationPlan.parse(JSON.parse(raw.toString("utf8")));
  requireArchive(scope.libraryId === LIBRARY_ID && sameRecipient(plan.recipient) && plan.releaseId === scope.releaseId &&
    plan.signedManifestSha256 === scope.manifestSha256, "ARCHIVE_SCOPE_MISMATCH");
  const release = `snapshots/releases/${scope.releaseId}`;
  const objects = plan.objectsInWriteOrder;
  requireArchive(objects.length === plan.imageCount + plan.parts + 3, "ARCHIVE_OBJECT_COUNT_MISMATCH");
  const tail = [`${release}/manifest`, "withdrawals/latest", "snapshots/latest"];
  const sourcePrefix = `inspiration-publisher/${LIBRARY_ID}/`;
  let computedImageBytes = 0;
  const uploads = objects.map((object, index) => {
    const image = index < plan.imageCount;
    const pointer = index >= objects.length - 2;
    const route = index < objects.length - 3
      ? `${release}/${image ? "objects" : "parts"}/${object.sha256}`
      : tail[index - objects.length + 3];
    requireArchive(object.route === route && object.relativeKey === sourcePrefix + route &&
      object.scopedKey === `deployments/${DATA_SCOPE}/${object.relativeKey}` &&
      object.contentType === (image ? "image/jpeg" : "application/json"), "INVALID_ARCHIVE_OBJECT");
    requireArchive(pointer ? object.inlineUtf8 !== undefined && object.sourcePath === undefined
      : object.inlineUtf8 === undefined && object.sourcePath !== undefined, "INVALID_ARCHIVE_SOURCE");
    if (object.inlineUtf8 !== undefined) {
      const bytes = Buffer.from(object.inlineUtf8, "utf8");
      requireArchive(bytes.length === object.size && sha256(bytes) === object.sha256, "INVALID_ARCHIVE_POINTER_BYTES");
    }
    if (image) computedImageBytes += object.size;
    // The approved export layout describes the source. Destination keys always come from the running preview.
    const key = scopedObjectKey(scope.objectPrefix + "/" + route, ARCHIVE_DATA_ENV);
    return { key, sha256: object.sha256, size: object.size, contentType: object.contentType };
  });
  requireArchive(computedImageBytes === plan.imageBytes &&
    uploads.at(-3)?.sha256 === scope.manifestSha256 &&
    new Set(uploads.map(object => object.key)).size === uploads.length, "ARCHIVE_INVENTORY_MISMATCH");
  const { releaseId, imageCount, caseCount, imageBytes, parts, signedManifestSha256 } = plan;
  return { releaseId, imageCount, caseCount, imageBytes, parts, signedManifestSha256, uploads };
}

async function readBoundedFile(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await file.stat();
    requireArchive(info.isFile() && info.size > 0 && info.size <= limit, "INVALID_ARCHIVE_FILE_SIZE");
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      requireArchive(bytesRead > 0, "ARCHIVE_FILE_CHANGED");
      offset += bytesRead;
    }
    const tail = await file.read(Buffer.alloc(1), 0, 1, offset);
    requireArchive(tail.bytesRead === 0, "ARCHIVE_FILE_CHANGED");
    return data;
  } finally {
    await file.close();
  }
}

async function readLocalObject(root: string, object: ArchiveObject) {
  const filename = join(root, object.sha256);
  const data = await readBoundedFile(filename, object.size);
  requireArchive(data.length === object.size && sha256(data) === object.sha256, "ARCHIVE_OBJECT_SHA_MISMATCH");
  return data;
}

async function validatePinnedPublication(root: string, plan: ReturnType<typeof readApprovedArchivePlan>) {
  const [manifestFile, withdrawalFile, latestFile] = plan.uploads.slice(-3);
  const manifest = InspirationSnapshotManifest.parse(JSON.parse((await readLocalObject(root, manifestFile!)).toString("utf8")));
  const withdrawal = JSON.parse((await readLocalObject(root, withdrawalFile!)).toString("utf8"));
  const latest = JSON.parse((await readLocalObject(root, latestFile!)).toString("utf8"));
  const partObjects = plan.uploads.slice(plan.imageCount, -3);
  requireArchive(sameRecipient(manifest.recipient) && manifest.release_id === plan.releaseId &&
    manifest.records_count === plan.caseCount && manifest.image_count === plan.imageCount &&
    manifest.image_bytes === plan.imageBytes && manifest.parts.length === plan.parts &&
    manifest.parts.every((part, index) => part.sha256 === partObjects[index]?.sha256 &&
      part.size === partObjects[index]?.size), "ARCHIVE_MANIFEST_MISMATCH");
  requireArchive(latest?.schema_version === 3 && latest.status === "published" && sameRecipient(latest.recipient) &&
    latest.release?.release_id === manifest.release_id && latest.release?.sequence === manifest.sequence &&
    latest.release?.manifest_sha256 === plan.signedManifestSha256, "ARCHIVE_PUBLICATION_POINTER_MISMATCH");
  requireArchive(withdrawal?.schema_version === 2 && sameRecipient(withdrawal.recipient) &&
    (withdrawal.status === "empty" && withdrawal.withdrawal === null && manifest.withdrawal_sequence === 0 ||
     withdrawal.status === "published" && Number.isSafeInteger(withdrawal.withdrawal?.sequence) &&
     withdrawal.withdrawal.sequence >= Math.max(1, manifest.withdrawal_sequence)), "ARCHIVE_WITHDRAWAL_POINTER_MISMATCH");
}

async function verifyStored(
  client: S3Client, bucket: string, object: ArchiveObject, captureUrl?: (url: URL) => void,
) {
  const command = new GetObjectCommand({ Bucket: bucket, Key: object.key });
  if (captureUrl) {
    command.middlewareStack.add((next) => async (args) => {
      // Take only the SDK-resolved routing fields before signing. This works for both S3 addressing styles.
      const req = args.request as { protocol: string; hostname: string; port?: number; path: string };
      const host = req.hostname.includes(":") && !req.hostname.startsWith("[") ? `[${req.hostname}]` : req.hostname;
      captureUrl(storageUrl(`${req.protocol}//${host}${req.port ? `:${req.port}` : ""}${req.path}`));
      return next(args);
    }, { step: "build", name: "previewArchiveProbeRoute" });
  }
  const signal = AbortSignal.timeout(15_000);
  const result = await client.send(command, { abortSignal: signal });
  const body = result.Body;
  requireArchive(body && "destroy" in body && Symbol.asyncIterator in body, "OBJECT_BODY_UNAVAILABLE");
  const readable = body as import("node:stream").Readable;
  const abort = () => readable.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    requireArchive(result.ContentLength === object.size && result.ContentType === object.contentType, "STORED_OBJECT_METADATA_MISMATCH");
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of readable) {
      size += chunk.length;
      requireArchive(size <= object.size, "STORED_OBJECT_SIZE_MISMATCH");
      hash.update(chunk);
    }
    signal.throwIfAborted();
    requireArchive(size === object.size && hash.digest("hex") === object.sha256, "STORED_OBJECT_SHA_MISMATCH");
    return { etag: result.ETag, version: result.VersionId };
  } finally {
    signal.removeEventListener("abort", abort);
    readable.destroy();
  }
}

async function exists(client: S3Client, bucket: string, key: string) {
  const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key, MaxKeys: 1 }),
    { abortSignal: AbortSignal.timeout(15_000) });
  return listed.Contents?.some(item => item.Key === key) ?? false;
}

export async function storeApprovedArchive(
  client: S3Client, bucket: string, root: string, plan: ReturnType<typeof readApprovedArchivePlan>,
) {
  await validatePinnedPublication(root, plan);
  const withdrawal = plan.uploads.at(-2)!;
  const latest = plan.uploads.at(-1)!;
  const hasWithdrawal = await exists(client, bucket, withdrawal.key);
  if (hasWithdrawal) await verifyStored(client, bucket, withdrawal);
  if (await exists(client, bucket, latest.key)) {
    requireArchive(hasWithdrawal, "EXISTING_PUBLICATION_WITHOUT_WITHDRAWAL");
    await verifyStored(client, bucket, latest);
    for (const item of plan.uploads.slice(0, -2)) {
      await readLocalObject(root, item);
      await verifyStored(client, bucket, item);
    }
    return { written: 0, verifiedExisting: plan.uploads.length };
  }

  let written = 0;
  let verifiedExisting = 0;
  for (const item of plan.uploads) {
    const body = await readLocalObject(root, item);
    try {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: item.key, Body: body,
        ContentLength: item.size, ContentType: item.contentType, IfNoneMatch: "*" }),
        { abortSignal: AbortSignal.timeout(15_000) });
      written++;
    } catch (error) {
      if (httpStatus(error) !== 412) throw error;
      verifiedExisting++;
    }
    await verifyStored(client, bucket, item);
  }
  return { written, verifiedExisting };
}

function storageUrl(value: string) {
  const url = new URL(value);
  requireArchive(["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
    "INVALID_STORAGE_URL");
  return url;
}

async function anonymousStatus(url: URL) {
  const response = await fetch(url, { method: "GET", credentials: "omit", redirect: "manual", cache: "no-store",
    signal: AbortSignal.timeout(15_000) });
  void response.body?.cancel().catch(() => undefined);
  return response.status;
}

export async function probeArchivePrivacy(client: S3Client, storage: Pick<StorageConfig, "bucket" | "publicUrl">, scope: ArchiveScope) {
  const body = randomBytes(32);
  const digest = sha256(body);
  const prefix = scopedObjectKey(scope.objectPrefix, ARCHIVE_DATA_ENV);
  const key = `${prefix}/snapshots/releases/${scope.releaseId}/objects/${digest}`;
  const publicUrl = storageUrl(`${storage.publicUrl.replace(/\/+$/, "")}/${key}`);
  const object = { key, sha256: digest, size: body.length, contentType: "application/octet-stream" };
  const bucket = storage.bucket;
  let created = false;
  let verified: Awaited<ReturnType<typeof verifyStored>> | undefined;
  try {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body,
      ContentLength: object.size, ContentType: object.contentType, IfNoneMatch: "*" }),
      { abortSignal: AbortSignal.timeout(15_000) });
    created = true;
    let directUrl: URL | undefined;
    verified = await verifyStored(client, bucket, object, url => { directUrl = url; });
    requireArchive(directUrl, "PROBE_S3_ROUTE_UNAVAILABLE");
    const [direct, publicRead] = await Promise.allSettled([anonymousStatus(directUrl), anonymousStatus(publicUrl)]);
    requireArchive(direct.status === "fulfilled" && publicRead.status === "fulfilled", "PROBE_ANONYMOUS_PATH_UNREACHABLE");
    const denied = (status: number) => status === 401 || status === 403 || status === 404;
    requireArchive(denied(direct.value) && denied(publicRead.value), "PROBE_PREFIX_NOT_PRIVATE");
    return { s3AnonymousHttp: direct.value, publicAnonymousHttp: publicRead.value, ownProbeDeleted: true };
  } finally {
    if (!verified) {
      try { verified = await verifyStored(client, bucket, object); }
      catch (error) {
        if (created || httpStatus(error) !== 404) throw new ArchiveError("PROBE_OWNERSHIP_UNVERIFIED");
      }
    }
    if (verified) {
      requireArchive(verified.etag, "PROBE_ETAG_UNAVAILABLE");
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key,
        IfMatch: verified.etag, ...(verified.version && { VersionId: verified.version }) }),
        { abortSignal: AbortSignal.timeout(15_000) });
      requireArchive(!await exists(client, bucket, key), "PROBE_DELETE_UNVERIFIED");
    }
  }
}

async function main() {
  const mode = process.argv[2];
  requireArchive(process.argv.length === 3 && (mode === "probe" || mode === "publish"), "EXPECTED_PROBE_OR_PUBLISH");
  assertRuntimeDataScope();
  const scope = previewArchiveScope();
  requireArchive(dataScope() === DATA_SCOPE && process.env.VITE_GIT_BRANCH === "df-2-sol" &&
    scope.libraryId === LIBRARY_ID, "APPROVED_PREVIEW_ONLY");
  const root = `/tmp/sol-preview-archive-${scope.manifestSha256}`;
  let plan: ReturnType<typeof readApprovedArchivePlan> | undefined;
  if (mode === "publish") {
    requireArchive(await realpath(root) === root, "ARCHIVE_ROOT_CHANGED");
    plan = readApprovedArchivePlan(await readBoundedFile(join(root, "plan.json"), PLAN_LIMIT), scope);
  }
  const { getEffectiveStorage } = await import("../src/lib/settings");
  const { prisma } = await import("@brandai/db");
  let client: S3Client | undefined;
  try {
    const cfg = await getEffectiveStorage();
    requireArchive(cfg.configured && cfg.accessKey && cfg.secretKey, "APP_STORAGE_UNAVAILABLE");
    const endpoint = await protectedPreviewArchiveEndpoint(cfg.endpoint);
    const publicOrigin = storageUrl(cfg.publicUrl);
    requireArchive(cfg.forcePathStyle && publicOrigin.origin === endpoint.origin && endpoint.pathname === "/" &&
      publicOrigin.pathname.replace(/\/+$/, "") === "/" + cfg.bucket && cfg.bucket !== scope.bucket,
    "ARCHIVE_STORAGE_PATH_UNVERIFIED");
    client = new S3Client({
      endpoint: endpoint.href, region: cfg.region, forcePathStyle: cfg.forcePathStyle,
      credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
      maxAttempts: 2, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    });
    const privacy = await probeArchivePrivacy(client, {bucket:scope.bucket,publicUrl:new URL(`/${scope.bucket}/`,endpoint).href}, scope);
    const result = plan ? await storeApprovedArchive(client, scope.bucket, root, plan) : {};
    process.stdout.write(JSON.stringify({ mode, manifestSha256: scope.manifestSha256, ...privacy, ...result }) + "\n");
  } finally {
    client?.destroy();
    await prisma.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const status = httpStatus(error);
    const reason = error instanceof ArchiveError ? error.message : Number.isInteger(status) ? `HTTP_${status}` : "ARCHIVE_OPERATION_FAILED";
    process.stderr.write(`Sol preview archive: ${reason}\n`);
    process.exitCode = 1;
  });
}
