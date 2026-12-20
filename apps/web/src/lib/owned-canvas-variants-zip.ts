import type { OwnedCanvasDocument, OwnedCanvasItem } from "./owned-canvas-model";
import { createOwnedExportImages, exportOwnedPng, ownedLayerRenderer, selectOwnedExportScene, type OwnedExportScene } from "./owned-canvas-export";
import { readOwnedVariants, validVariantFrame, variantSizes, type VariantSize } from "./owned-canvas-variants";

// No server-side archiver. ZIP method 0 retains existing PNG/PSD blobs without
// copying all their bytes into a second contiguous buffer. One renderer at a time.
const MAX_ZIP_BYTES = 64 * 1024 * 1024;

// Unlike the fixed channel sizes a manually drawn master can be arbitrarily
// large. Bound it before allocating the first alpha-inspection canvas.
export function canPackageMaster(item?: OwnedCanvasItem) {
  if (item?.kind !== "frame" || item.frameId || item.groupId || item.hidden || !item.opacity || item.rotation) return false;
  const w = Math.ceil(item.w), h = Math.ceil(item.h);
  return w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16_000_000;
}

// The frame can have an opaque fill even with no usable artwork. Reuse the PSD
// renderer's exact frame clip, then read alpha in strips, not a full image copy.
async function inspectContent(scene: OwnedExportScene, check: () => void, images: ReturnType<typeof createOwnedExportImages>) {
  const items = scene.document.items.filter(item => item.kind !== "frame" && item.opacity > 0);
  const { w, h } = scene.bounds;
  if (items.length * w * h > 96_000_000) throw new Error("图层像素过多，请减少画框中的对象再打包。");
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("浏览器无法核对画框图层。");
  const render = ownedLayerRenderer(scene, {}, images);
  let painted = false, canvasTextLayers = 0, canvasImageLayers = 0;
  try {
    for (const item of items) {
      check();
      if (painted && item.kind !== "image" && item.kind !== "text") continue;
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = item.opacity;
      ctx.drawImage(await render(item), 0, 0, w, h);
      for (let y = 0; y < h; y += 64) {
        const pixels = ctx.getImageData(0, y, w, Math.min(64, h - y)).data;
        let alpha = 3;
        while (alpha < pixels.length && !pixels[alpha]) alpha += 4;
        if (alpha >= pixels.length) continue;
        painted = true;
        if (item.kind === "image") canvasImageLayers++;
        if (item.kind === "text") canvasTextLayers++;
        break;
      }
    }
  } finally { canvas.width = canvas.height = 0; }
  if (!painted) throw new Error("画框内没有可见图文，请检查裁切、位置和透明度。");
  return { canvasTextLayers, canvasImageLayers };
}
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let n = index;
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});
async function checksum(blob: Blob) {
  const reader = blob.stream().getReader();
  let crc = 0xffffffff;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return crc ^ 0xffffffff;
      for (const byte of chunk.value) crc = crcTable[(crc ^ byte) & 255]! ^ (crc >>> 8);
    }
  } finally { reader.releaseLock(); }
}
function header(name: Uint8Array, length: number, crc: number, offset?: number) {
  const central = offset !== undefined;
  const view = new DataView(new ArrayBuffer(central ? 46 : 30));
  view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
  if (central) {
    view.setUint16(4, 20, true);
    view.setUint32(42, offset, true);
  }
  const p = central ? 6 : 4;
  view.setUint16(p, 20, true);
  view.setUint16(p + 8, 33, true); // DOS date 1980-01-01
  view.setUint32(p + 10, crc, true);
  view.setUint32(p + 14, length, true);
  view.setUint32(p + 18, length, true);
  view.setUint16(p + 22, name.length, true);
  return view.buffer;
}

export async function exportVariantZip(doc: OwnedCanvasDocument, master: string, frames: readonly string[],
  options: { includePsd?: boolean; includeMaster?: boolean; active?: () => boolean;
    onRasterizedText?: (count: number) => void;
    progress?: (label: string, index: number, total: number) => void } = {}) {
  const links = readOwnedVariants(doc).filter(e => e.master === master);
  const entries = links.filter(e => frames.includes(e.frame));
  if (!links.length || (!entries.length && !options.includeMaster) || entries.length !== frames.length || entries.length > 3)
    throw new Error("请选择需要导出的渠道画框。");
  const requested: { frame: string; size: VariantSize | "master" }[] = [...entries];
  if (options.includeMaster) {
    if (!canPackageMaster(doc.items.find(i => i.id === master))) throw new Error("母稿不可用或尺寸过大，请取消勾选母稿。");
    requested.push({ frame: master, size: "master" });
  }
  const files: BlobPart[] = [], directory: BlobPart[] = [];
  const manifest = [];
  let count = 0, offset = 0, directorySize = 0, rasterizedTotal = 0;
  function check() {
    if (options.active && !options.active()) throw new Error("画布已变化，已停止打包。");
  }
  async function add(filename: string, blob: Blob) {
    check();
    const name = new TextEncoder().encode(filename);
    if (!blob.size || offset + directorySize + 98 + 2 * name.length + blob.size > MAX_ZIP_BYTES)
      throw new Error("文件为空或交付包超出 64 MiB，请减少尺寸或关闭 PSD。");
    const crc = await checksum(blob);
    const local = header(name, blob.size, crc), index = header(name, blob.size, crc, offset);
    files.push(local, name, blob);
    directory.push(index, name);
    offset += local.byteLength + name.length + blob.size;
    directorySize += index.byteLength + name.length;
    count++;
  }
  const images = createOwnedExportImages({}, check);
  for (const [index, e] of requested.entries()) {
    check();
    const frame = doc.items.find(i => i.id === e.frame);
    if ((e.size !== "master" && !validVariantFrame(frame, e.size)) || !doc.items.some(i => i.frameId === e.frame && !i.hidden && i.opacity > 0))
      throw new Error("存在尺寸已变化、隐藏或空白的画框，请取消勾选后重新打包。");
    const scope = { frameId: e.frame };
    const scene = selectOwnedExportScene(doc, scope);
    const { w, h } = scene.bounds;
    const label = e.size === "master" ? "母稿" : variantSizes[e.size].label;
    options.progress?.(label, index + 1, requested.length);
    images.retain(scene);
    const visible = await inspectContent(scene, check, images);
    check();
    const base = e.size + "-" + w + "x" + h;
    const png = await exportOwnedPng(doc, { ...scope, pngResolution: 1 }, images);
    const view = new DataView(await png.slice(0, 24).arrayBuffer());
    if (view.byteLength < 24 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a || view.getUint32(16) !== w || view.getUint32(20) !== h)
      throw new Error("图片格式或尺寸核验失败，已停止打包。");
    await add(base + ".png", png);
    let rasterizedTextLayers = 0;
    if (options.includePsd) {
      check();
      const { exportOwnedPsd } = await import("./owned-canvas-psd");
      const psd = await exportOwnedPsd(doc, scope, images, report => { rasterizedTextLayers = report.rasterizedTextLayers; });
      const data = new DataView(await psd.slice(0, 26).arrayBuffer());
      if (data.byteLength !== 26 || data.getUint32(0) !== 0x38425053 || data.getUint16(4) !== 1 ||
          data.getUint32(14) !== h || data.getUint32(18) !== w)
        throw new Error("PSD 格式或尺寸核验失败，已停止打包。");
      await add(base + ".psd", psd);
      rasterizedTotal += rasterizedTextLayers;
    }
    manifest.push({ label, width: w, height: h, png: base + ".png", ...(options.includePsd ? { psd: base + ".psd", rasterizedTextLayers } : {}), ...visible });
  }
  await add("manifest.json", new Blob([JSON.stringify({ frames: manifest,
    note: "单位为像素。文字与图片分别按本画框逐层渲染，完全裁掉、隐藏或透明的图层不计入数量。" +
      (options.includePsd ? "rasterizedTextLayers 表示 PSD 中仅保留可见像素的画布文字层数。" : "") }, null, 2)]));
  check();
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  const archive = new Blob([...files, ...directory, end.buffer], { type: "application/zip" });
  if (rasterizedTotal) options.onRasterizedText?.(rasterizedTotal);
  return archive;
}
