import type { Layer, LayerTextData } from "ag-psd";
import { createOwnedExportImages, ownedLayerRenderer, selectOwnedExportScene, type OwnedExportScene, type OwnedExportScope } from "./owned-canvas-export";
import type { OwnedCanvasDocument, OwnedCanvasItem } from "./owned-canvas-model";
import { getOwnedTextLayout } from "./owned-canvas-style";

// Bound the live canvas buffers + retained RGBA + the writer's RLE and output buffers.
// Layer bounds are cropped before retaining pixels. No server upload or AI call.
const MAX_RETAINED_PIXELS = 12_000_000;
const tooLarge = () => new Error("PSD 图层或像素过多，请选择较小的画框或分批导出。");

function layerName(item: OwnedCanvasItem, index: number) {
  const names = { image: "图片", text: "文字", frame: "画框", shape: "形状", stroke: "笔迹" };
  const name = item.kind === "text" ? item.text?.trim().replace(/\s+/g, " ") : undefined;
  return Array.from(name || names[item.kind] + " " + (item.imageNumber ?? index + 1)).slice(0, 80).join("");
}

function textLayer(item: OwnedCanvasItem, scene: OwnedExportScene, color: Uint8ClampedArray): LayerTextData {
  const layout = getOwnedTextLayout(item), frame = scene.frame;
  const angle = item.rotation - (frame?.rotation ?? 0), c = Math.cos(angle), s = Math.sin(angle);
  const dx = item.x - (frame?.x ?? scene.bounds.x), dy = item.y - (frame?.y ?? scene.bounds.y);
  const fc = Math.cos(frame?.rotation ?? 0), fs = Math.sin(frame?.rotation ?? 0);
  // World space -> frame space -> first baseline, using the same anchor as the SVG.
  const x = fc * dx + fs * dy + c * layout.x - s * layout.fontSize;
  const y = fc * dy - fs * dx + s * layout.x + c * layout.fontSize;
  const text = (item.text ?? "").replace(/\r\n?/g, "\n");
  const chinese = /[\u3000-\u9fff]/u.test(text);
  const font = item.fontFamily === "serif" ? (chinese ? "SimSun" : "Georgia")
    : item.fontFamily === "mono" ? "CourierNewPSMT" : chinese ? "MicrosoftYaHei" : "ArialMT";
  return {
    text, shapeType: "point", transform: [c, s, -s, c, x, y],
    paragraphStyle: { justification: layout.textAlign, autoHyphenate: false },
    style: {
      font: { name: font }, fontSize: layout.fontSize, autoLeading: false, leading: layout.lineHeightPx,
      tracking: Math.round(1000 * (layout.letterSpacing ?? 0) / layout.fontSize),
      fauxBold: layout.fontWeight === "bold", fauxItalic: layout.fontStyle === "italic",
      fillColor: { r: color[0]!, g: color[1]!, b: color[2]! },
    },
  };
}

function context(width: number, height: number, willReadFrequently = false) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently });
  if (!ctx) throw new Error("浏览器无法创建 PSD 画布，请缩小导出范围。");
  return ctx;
}

function trim(ctx: CanvasRenderingContext2D, w: number, h: number, remaining: number) {
  const data = ctx.getImageData(0, 0, w, h);
  let left = w, right = -1, top = h, bottom = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0, offset = 4 * y * w + 3; x < w; x++, offset += 4) {
      if (!data.data[offset]) continue;
      left = Math.min(x, left); right = Math.max(x, right);
      top = Math.min(y, top); bottom = y;
    }
  }
  if (right < 0) return null;
  const width = right - left + 1, height = bottom - top + 1;
  if (width * height > remaining) throw tooLarge();
  return { left, top, imageData: width === w && height === h ? data : ctx.getImageData(left, top, width, height) };
}

export async function exportOwnedPsd(doc: OwnedCanvasDocument, scope: OwnedExportScope = {},
    images = createOwnedExportImages(scope)) {
  const scene = selectOwnedExportScene(doc, scope);
  // Never embed transparent text as recoverable type data.
  scene.document.items = scene.document.items.filter(item => item.opacity > 0);
  const { w, h } = scene.bounds, count = scene.document.items.length;
  if (!count) throw new Error("请先添加可见内容再导出 PSD。");
  if (w > 8192 || h > 8192 || count > 160 || w * h > 8_000_000 || w * h * count > 96_000_000) throw tooLarge();
  const { writePsd } = await import("ag-psd");
  const render = ownedLayerRenderer(scene, scope, images);
  const scratch = context(w, h, true), composite = context(w, h);
  const children: Layer[] = [];
  let remaining = MAX_RETAINED_PIXELS;
  try {
    composite.drawImage(await render(), 0, 0, w, h);
    for (const item of scene.document.items) {
      const image = await render(item);
      scratch.clearRect(0, 0, w, h);
      scratch.drawImage(image, 0, 0);
      const pixels = trim(scratch, w, h, remaining);
      if (!pixels) continue; // Fully clipped or transparent, like the canvas export.
      remaining -= pixels.imageData.width * pixels.imageData.height;
      const layer: Layer = { ...pixels, opacity: item.opacity, name: layerName(item, children.length) };
      if (item.kind === "text" && item.text) {
        scratch.clearRect(0, 0, 1, 1);
        scratch.fillStyle = item.fill ?? "#202027";
        scratch.fillRect(0, 0, 1, 1);
        layer.text = textLayer(item, scene, scratch.getImageData(0, 0, 1, 1).data);
      }
      children.push(layer);
    }
    if (!children.length) throw new Error("画面内没有可见像素，请检查选区或图层。");
    const result = writePsd({ width: w, height: h, imageData: composite.getImageData(0, 0, w, h), children },
      { noBackground: true, generateThumbnail: false, trimImageData: false });
    return new Blob([result], { type: "image/vnd.adobe.photoshop" });
  } finally {
    scratch.canvas.width = composite.canvas.width = 0;
  }
}
