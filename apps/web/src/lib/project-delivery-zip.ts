import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import archiver, { type Archiver } from "archiver";
import sharp from "sharp";
import { dataScope } from "../../runtime-data-scope.mjs";
import { IMAGE_PREVIEW_MAX_SOURCE_BYTES, webStreamToBuffer } from "./image-preview";
import { ApiException } from "./api-exception";
import { getEffectiveStorage } from "./settings";
import { safeFetch } from "./ssrf";
import { artifactDeadline, artifactOwnObjectKey, readArtifactImageBytes, STUDIO_ARTIFACT_MAX_PIXELS } from "./studio-generation-artifacts-image";

export const MAX_DELIVERY_BYTES = 256 * 1024 * 1024;
export const deliveryTooLarge = () => new ApiException(413, "单个交付包最多 256 MiB，请分批导出。");

type ArchiveReceipt = {
  workspaceId: string; projectId: string; status: string; objectKey: string; sha256: string | null;
};

export async function readDeliveryImage(
  url: string, receipt: ArchiveReceipt | null, workspaceId: string, projectId: string,
  complete: boolean, requestSignal: AbortSignal,
) {
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(30_000)]);
  let objectKey: string | null = null;
  if (complete && receipt) {
    if (receipt.workspaceId !== workspaceId || receipt.projectId !== projectId || receipt.status !== "SUCCEEDED") {
      throw new Error("Archive unavailable");
    }
    objectKey = receipt.objectKey;
  } else if (complete && !url.startsWith("data:")) {
    // Old generation versions can point directly at our private object store.
    // Derive a key only inside the configured deployment and workspace.
    const storage = await getEffectiveStorage();
    const scope = dataScope();
    const base = storage.publicUrl.replace(/\/+$/, "") + (scope ? `/deployments/${scope}` : "");
    objectKey = artifactOwnObjectKey(url, base, workspaceId);
  }

  let bytes: Buffer;
  let mediaType = "";
  if (objectKey) {
    bytes = await readArtifactImageBytes({ imageUrl: url, objectKey }, signal);
  } else {
    const response = complete && !url.startsWith("data:")
      ? await safeFetch(url, 4, signal)
      : await fetch(url, { signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`upstream ${response.status}`);
    }
    bytes = await webStreamToBuffer(response.body, IMAGE_PREVIEW_MAX_SOURCE_BYTES, signal);
    mediaType = response.headers.get("content-type")?.toLowerCase() ?? "";
  }

  if (!bytes.length) throw new Error("Empty image");
  if (complete) {
    if (receipt?.sha256 && createHash("sha256").update(bytes).digest("hex") !== receipt.sha256) {
      throw new Error("Archive checksum mismatch");
    }
    const image = sharp(bytes, { animated: true, failOn: "warning", limitInputPixels: STUDIO_ARTIFACT_MAX_PIXELS }).timeout({ seconds: 30 });
    const abortImage = () => image.destroy();
    signal.throwIfAborted();
    signal.addEventListener("abort", abortImage, { once: true });
    try {
      const { format, compression } = await artifactDeadline(image.metadata(), signal);
      if (!format) throw new Error("Unknown image format");
      // Older images may have no archive checksum. Decode them fully so a
      // valid header followed by a truncated payload cannot pass as deliverable.
      if (!receipt?.sha256) await artifactDeadline(image.stats(), signal);
      signal.throwIfAborted();
      const extension = format === "jpeg" ? "jpg" : compression === "av1" ? "avif" : format;
      return { bytes, extension };
    } finally {
      signal.removeEventListener("abort", abortImage);
      image.destroy();
    }
  }
  const extension = mediaType.includes("svg") ? "svg"
    : /jpe?g/.test(mediaType) ? "jpg" : mediaType.includes("webp") ? "webp"
    : mediaType.includes("gif") ? "gif" : "png";
  return { bytes, extension };
}

/** Commit the whole ZIP to private temporary storage before offering a download. */
export async function buildDeliveryZip(
  requestSignal: AbortSignal,
  write: (archive: Archiver, signal: AbortSignal) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "brandai-delivery-"));
  const path = join(dir, "delivery.zip");
  const archive = archiver("zip", { zlib: { level: 9 } });
  const failure = new AbortController();
  const deadline = AbortSignal.timeout(4 * 60_000);
  const signal = AbortSignal.any([requestSignal, failure.signal, deadline]);
  let archiveBytes = 0;
  const limitDisk = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      archiveBytes += chunk.length;
      if (archiveBytes > MAX_DELIVERY_BYTES) callback(deliveryTooLarge());
      else callback(null, chunk);
    },
  });
  const output = pipeline(archive, limitDisk, createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
  void output.catch(error => failure.abort(error));
  archive.on("warning", error => archive.destroy(error));
  try {
    await write(archive, signal);
    await Promise.all([archive.finalize(), output]);
    const file = await open(path, "r");
    try {
      // The open handle owns the download, including cancellation. No temporary
      // pathname remains when the response is returned or the client disconnects.
      return Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>;
    } catch (error) {
      await file.close();
      throw error;
    }
  } catch (error) {
    failure.abort(error);
    archive.abort();
    await output.catch(() => {});
    if (deadline.aborted) throw new ApiException(504, "交付包处理超时，请重试或分批导出。");
    throw failure.signal.reason;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Release each image buffer before the next file is fetched, even on a slow disk. */
export async function appendDeliveryImage(archive: Archiver, bytes: Buffer, name: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const written = once(archive, "entry", { signal });
  archive.append(bytes, { name });
  await written;
}
