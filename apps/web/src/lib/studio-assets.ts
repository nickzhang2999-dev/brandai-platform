import { readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

type Manifest = { format: string; files: Record<string, { file: string; mime: string; sha256: string; bytes: number }>; external: Record<string, string> };
const root = path.resolve(process.cwd(), "../../.novart-build/studio");
let manifestPromise: Promise<Manifest> | undefined;
export function studioManifest() {
  return manifestPromise ??= readFile(path.join(root, "manifest.json"), "utf8").then(text => {
    const value = JSON.parse(text) as Manifest;
    if (value.format !== "novart-studio-assets-v1") throw new Error("Invalid studio asset manifest");
    return value;
  }).catch(error => { manifestPromise = undefined; throw error; });
}
export async function studioAsset(urlPath: string, allowHtml = false) {
  const manifest = await studioManifest();
  const entry = Object.hasOwn(manifest.files, urlPath) ? manifest.files[urlPath] : undefined;
  if (!entry || !allowHtml && entry.mime.includes("html")) return null;
  const filename = await realpath(path.join(root, entry.file));
  const relative = path.relative(await realpath(root), filename);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Invalid studio asset path");
  const bytes = await readFile(filename);
  if (bytes.length !== entry.bytes || createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw new Error("Studio asset checksum mismatch");
  return { bytes, mime: entry.mime, sha256: entry.sha256 };
}

function versionKey(url: URL) {
  return url.pathname === "/novart-product-bootstrap.js" ? "v" : "novart_sha256";
}

// A proxy can override no-store during a rollout. Never put the current build
// at a previous build's address, even with additional or repeated parameters.
export function conflictsWithStudioVersion(url: URL, digest: string) {
  return url.searchParams.getAll(versionKey(url)).some(version => version !== digest);
}

// Only canonical pins on checksum-verified public manifest entries are immutable.
export function studioAssetCacheControl(url: URL, digest: string) {
  return url.search === "?" + versionKey(url) + "=" + digest
    ? "public, max-age=31536000, immutable"
    : "no-store";
}

export function studioHtml(html: string, data: unknown, bootstrapSha256: string, refresh?: string | null) {
  if (typeof bootstrapSha256 !== "string" || !/^[a-f0-9]{64}$/.test(bootstrapSha256)) throw new Error("Invalid studio bootstrap checksum");
  // A normal reload can reuse the same fresh but incorrect HTTP response.
  // On explicit retry, give only compiler-pinned resources a fresh, uncacheable URL.
  const suffix = refresh && /^\d{13}$/.test(refresh) ? "&amp;novart_refresh=" + refresh : "";
  const source = suffix
    ? html.replace(/((?:\?|&amp;)novart_sha256=[a-f0-9]{64})(?=["'#])/g, "$1" + suffix)
    : html;
  // Delay owned shell scripts until the authenticated bootstrap has installed the
  // transport and scoped browser state. Preserve their original source order.
  const deferred = source.replace(/<script\b([^>]*)>/g, (_all, attrs: string) => `<script type="application/x-novart"${attrs.replace(/\s+type=["'][^"']*["']/g, "")}>`);
  const json = JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const integrity = "sha256-" + Buffer.from(bootstrapSha256, "hex").toString("base64");
  // This failure can occur before the bootstrap has installed its own retry UI.
  const onFailure = "const show=()=>document.getElementById('novart-startup-error')?.showModal();if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',show,{once:true});else show()";
  return deferred.replace("</head>", () => `<script id="novart-product-context" type="application/json">${json}</script><script integrity="${integrity}" onerror="${onFailure}" defer src="/novart-product-bootstrap.js?v=${bootstrapSha256}${suffix}"></script></head>`);
}
