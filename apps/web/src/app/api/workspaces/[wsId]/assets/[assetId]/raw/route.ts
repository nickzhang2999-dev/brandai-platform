import { Readable } from "node:stream";
import { prisma } from "@brandai/db";
import { ApiException, handleError, requireUser } from "@/lib/api";
import { requireOwnedWorkspace } from "@/lib/workspace";
import { safeFetch } from "@/lib/ssrf";
import { getObjectStream } from "@/lib/s3";
import { getEffectiveStorage } from "@/lib/settings";
import {
  IMAGE_PREVIEW_WIDTH,
  imagePreviewEtag,
  imagePreviewHeaders,
  nodeStreamToBuffer,
  parseImagePreviewWidth,
} from "@/lib/image-preview";
import { enqueueImagePreview } from "@/lib/queue";
import { readStudioLayerAsset } from "@/lib/studio-decomposition";
import { isMissingStorageObject } from "@/lib/storage-failure";

/**
 * M-A · 资产公网代理 — streams an asset's bytes back over the canonical public
 * domain. The stored origin (MinIO for uploads, the source site for ingested
 * WEBSITE assets) is not reachable from a public browser; this same-origin
 * route lets the BFF fetch the object server-side and relay it. Ownership is
 * enforced per request (the session cookie travels with same-origin <img>
 * loads), so no storage bucket is ever exposed publicly. DoD D1.
 *
 * Two storage shapes are served:
 * - UPLOAD assets: `storageKey` is an S3 object key → read via the S3 client.
 * - WEBSITE assets: `storageKey`/`url` is an absolute URL → fetch server-side.
 */
function isAbsoluteUrl(s: string): boolean {
  return /^https?:\/\//i.test(s) || s.startsWith("data:");
}

/**
 * 可安全内联渲染的图片类型:光栅图。**排除 SVG**——SVG 是活动内容,直接打开会在
 * app 同源执行脚本(存储型 XSS),必须走附件下载。
 */
function inlineSafeImage(contentType: string): boolean {
  const t = ((contentType || "").toLowerCase().split(";", 1)[0] ?? "").trim();
  return t.startsWith("image/") && !t.includes("svg")
    && t !== "image/vnd.adobe.photoshop" && t !== "image/x-photoshop";
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ wsId: string; assetId: string }> },
) {
  try {
    const user = await requireUser();
    const { wsId, assetId } = await params;
    await requireOwnedWorkspace(wsId, user.id);

    const asset = await prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset || asset.workspaceId !== wsId) {
      throw new ApiException(404, "Asset not found");
    }
    // Layer blobs are encrypted on disk even on legacy public buckets. This
    // authorized branch never lets the generic preview worker see ciphertext.
    if (asset.storageKey.startsWith(`${wsId}/studio-layer-assets/`)) {
      const body = await readStudioLayerAsset(wsId, asset, AbortSignal.timeout(20_000));
      return new Response(new Uint8Array(body), { headers: { "Content-Type": "image/png", "Content-Length": String(body.length), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }

    const previewWidth = parseImagePreviewWidth(req);
    const previewEtag = previewWidth
      ? imagePreviewEtag(`asset-${asset.id}`, IMAGE_PREVIEW_WIDTH, "v2")
      : null;
    if (previewEtag && req.headers.get("if-none-match") === previewEtag) {
      return new Response(null, {
        status: 304,
        headers: imagePreviewHeaders(previewEtag),
      });
    }

    // A browser profile can outlive both a login and a workspace membership.
    // Unversioned remote images and downloads must not survive a sign-out.
    const cacheControl = "private, no-store";

    if (previewWidth && asset.previewStorageKey) {
      try {
      const readSignal = AbortSignal.timeout(10_000);
      const object = await getObjectStream(asset.previewStorageKey, readSignal);
      const preview = await nodeStreamToBuffer(
        object.body,
        4 * 1024 * 1024,
        readSignal,
      );
      return new Response(new Uint8Array(preview), {
        headers: {
          "content-type": "image/webp",
          ...imagePreviewHeaders(previewEtag!, preview.byteLength),
          "x-content-type-options": "nosniff",
        },
      });
      } catch (error) {
        if (!isMissingStorageObject(error)) throw error;
        // Do not clear a newer preview produced while this read was in flight.
        await prisma.asset.updateMany({ where: { id: assetId, workspaceId: wsId, previewStorageKey: asset.previewStorageKey }, data: { previewStorageKey: null } });
        console.warn("[asset-preview] missing derived object; rebuild requested", { assetId });
      }
    }

    if (previewWidth) {
      const hasInlineSource =
        asset.storageKey.startsWith("data:") || asset.url.startsWith("data:");
      const storage = hasInlineSource ? null : await getEffectiveStorage();
      if (!hasInlineSource && storage?.configured) {
        await enqueueImagePreview({ workspaceId: wsId, assetId });
        return Response.json(
          { status: "PENDING", message: "Asset preview is being prepared" },
          { status: 202, headers: { "retry-after": "2", "cache-control": "private, no-store" } },
        );
      }
      // Inline sources cannot be consumed as S3 keys, and without configured
      // storage no generated preview can be persisted. Fall through to the
      // existing authenticated raw path instead of polling an impossible job.
    }

    // An uploaded asset's object key is authoritative. Its presentation URL may
    // point to private storage or an old public host, and must not redirect this
    // authenticated object read into the remote-URL/SSRF path.
    if (isAbsoluteUrl(asset.storageKey) || (!asset.storageKey && isAbsoluteUrl(asset.url))) {
      const src = isAbsoluteUrl(asset.storageKey) ? asset.storageKey : asset.url;
      // SSRF 纵深防御:手动跟随重定向并逐跳校验(含历史数据里的内网地址 +
      // 公网 URL 302 跳内网的重定向型 SSRF)。
      const upstream = await safeFetch(src);
      if (!upstream.ok || !upstream.body) {
        throw new ApiException(502, "Failed to fetch source asset");
      }
      const upstreamType =
        upstream.headers.get("content-type") ??
        (asset.mimeType && asset.mimeType !== "image/*"
          ? asset.mimeType
          : "application/octet-stream");
      // 资产代理只应回放图片。WEBSITE 资产的 upstream content-type 不可信:显式
      // text/html 即使带 nosniff 也会在同源被当页面执行(存储型 XSS)。非图片一律
      // 降级为 octet-stream + attachment,绝不在 app 源下内联渲染。
      const isImg = inlineSafeImage(upstreamType);
      const headers: Record<string, string> = {
        "content-type": isImg ? upstreamType : "application/octet-stream",
        "cache-control": cacheControl,
        "x-content-type-options": "nosniff",
      };
      if (!isImg) headers["content-disposition"] = "attachment";
      return new Response(upstream.body, { headers });
    }

    if (!asset.storageKey) throw new ApiException(404, "Asset source not found");
    const { body, contentType, contentLength, etag } = await getObjectStream(
      asset.storageKey, AbortSignal.any([req.signal, AbortSignal.timeout(15_000)]),
    );
    // 上传端接受任意 File 并原样存 mimeType:上传 text/html 经此 /raw 会在 app 源
    // 内联执行(存储型 XSS)。与 WEBSITE 分支同策:非图片降级 octet-stream + 附件。
    const resolvedType =
      asset.mimeType && asset.mimeType !== "image/*"
        ? asset.mimeType
        : contentType;
    const isImg = inlineSafeImage(resolvedType || "");
    // Use only the current object's strong validator, after checking access.
    // Never reuse an old response solely because the asset ID is unchanged.
    const validator = isImg && etag && /^"[\x21\x23-\x7e]+"$/.test(etag) ? etag : null;
    if (validator && req.headers.get("if-none-match") === validator) {
      body.destroy();
      return new Response(null, { status: 304, headers: imagePreviewHeaders(validator) });
    }
    const headers: Record<string, string> = {
      "content-type": isImg ? resolvedType : "application/octet-stream",
      ...(contentLength ? { "content-length": String(contentLength) } : {}),
      ...(validator ? imagePreviewHeaders(validator) : { "cache-control": cacheControl }),
      "x-content-type-options": "nosniff",
    };
    if (!isImg) headers["content-disposition"] = "attachment";
    return new Response(Readable.toWeb(body) as ReadableStream, { headers });
  } catch (err) {
    const response = handleError(isMissingStorageObject(err)
      ? new ApiException(404, "原图片文件暂不可用，请联系管理员恢复文件。") : err);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
}
