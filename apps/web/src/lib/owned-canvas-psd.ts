import type { Layer, LayerTextData } from "ag-psd";
import { createOwnedExportImages, ownedLayerRenderer, selectOwnedExportScene, singleImageRasterScene, type OwnedExportScene, type OwnedExportScope } from "./owned-canvas-export";
import type { OwnedCanvasDocument, OwnedCanvasItem } from "./owned-canvas-model";
import { getOwnedTextLayout } from "./owned-canvas-style";

// Bound the live canvas buffers + retained RGBA + the writer's RLE and output buffers.
// Layer bounds are cropped before retaining pixels. No server upload or AI call.
const MAX_RETAINED_PIXELS = 12_000_000;
const tooLarge = () => new Error("PSD 图层或像素过多，请选择较小的画框或分批导出。");

function layerName(item: OwnedCanvasItem, index: number, editable: boolean) {
  const names = { image: "图片", text: "文字", frame: "画框", shape: "形状", stroke: "笔迹" };
  const name = editable ? item.text?.trim().replace(/\s+/g, " ") : undefined;
  return Array.from(name || names[item.kind] + " " + (item.imageNumber ?? index + 1)).slice(0, 80).join("");
}

function textLayer(item: OwnedCanvasItem, scene: OwnedExportScene, color: Uint8ClampedArray,
  ctx: CanvasRenderingContext2D) {
  const layout = getOwnedTextLayout(item), frame = scene.frame;
  const angle = item.rotation - (frame?.rotation ?? 0), c = Math.cos(angle), s = Math.sin(angle);
  const dx = item.x - (frame?.x ?? scene.bounds.x), dy = item.y - (frame?.y ?? scene.bounds.y);
  const fc = Math.cos(frame?.rotation ?? 0), fs = Math.sin(frame?.rotation ?? 0);
  // World space -> frame space -> first baseline, using the same anchor as the SVG.
  const x = fc * dx + fs * dy + c * layout.x - s * layout.fontSize;
  const y = fc * dy - fs * dx + s * layout.x + c * layout.fontSize;
  // Point text cannot carry the SVG clips. Only embed the source if each
  // line's ink fits its own box and the frame at the exported rotation.
  ctx.save();
  try {
    if (layout.letterSpacing && !("letterSpacing" in ctx)) return;
    ctx.font = layout.fontStyle + " " + layout.fontWeight + " " + layout.fontSize + "px " + layout.fontFamily;
    ctx.textAlign = layout.textAlign;
    ctx.direction = "ltr";
    if ("letterSpacing" in ctx) ctx.letterSpacing = (layout.letterSpacing ?? 0) + "px";
    for (const line of layout.lines) {
      if (!line.text.trim()) continue;
      const m = ctx.measureText(line.text);
      const left = line.x - m.actualBoundingBoxLeft, right = line.x + m.actualBoundingBoxRight;
      const top = line.y - m.actualBoundingBoxAscent, bottom = line.y + m.actualBoundingBoxDescent;
      if (!(left >= 0 && right <= item.w && left < right && top >= 0 && bottom <= item.h && top < bottom)) return;
      if (!frame) continue;
      for (const u of [left - layout.x, right - layout.x]) {
        for (const v of [top - layout.fontSize, bottom - layout.fontSize]) {
          const px = x + c * u - s * v, py = y + s * u + c * v;
          if (px < -1e-7 || py < -1e-7 || px > frame.w + 1e-7 || py > frame.h + 1e-7) return;
        }
      }
    }
  } finally {
    ctx.restore();
  }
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
  } satisfies LayerTextData;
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

/** Panel order, top first. Never include layer names, source text, asset URLs or document IDs. */
export type OwnedPsdReport = {
  rasterizedTextLayers: number;
  layers: ({ kind: Exclude<OwnedCanvasItem["kind"], "text"> }
    | { kind: "text"; mode: "pixels" }
    | { kind: "text"; mode: "editable"; font: string })[];
};

export async function exportOwnedPsd(doc: OwnedCanvasDocument, scope: OwnedExportScope = {},
    images = createOwnedExportImages(scope), onReport?: (report: OwnedPsdReport) => void) {
  const selected = selectOwnedExportScene(doc, scope);
  // Match the PSD writer's 8-bit opacity. No recoverable type data at zero.
  const visible = selected.document.items.filter(item => Math.round(item.opacity * 255) > 0);
  const count = visible.length;
  if (!count) throw new Error("请先添加可见内容再导出 PSD。");
  const checkSize = ({ w, h }: { w: number; h: number }) => {
    if (w > 8192 || h > 8192 || count > 160 || w * h > 8_000_000 || w * h * count > 96_000_000) throw tooLarge();
  };
  // Check the full selection before discarding zero-opacity layers. Otherwise a
  // multi-object selection could switch size compared to its matching PNG.
  const single = await singleImageRasterScene(selected, images, "source", checkSize);
  const scene = single ?? { ...selected, document: { ...selected.document, items: visible } };
  const { w, h } = scene.bounds;
  checkSize(scene.bounds);
  const { writePsd } = await import("ag-psd");
  const render = ownedLayerRenderer(scene, scope, images);
  const scratch = context(w, h, true), composite = context(w, h);
  const children: Layer[] = [];
  const layers: OwnedPsdReport["layers"] = [];
  let remaining = MAX_RETAINED_PIXELS;
  try {
    composite.drawImage(await render(), 0, 0, w, h);
    for (const item of scene.document.items) {
      const image = await render(item);
      scratch.clearRect(0, 0, w, h);
      scratch.drawImage(image, 0, 0);
      const pixels = trim(scratch, w, h, remaining);
      if (!pixels) continue; // Fully clipped or transparent, like the canvas export.
      let text: ReturnType<typeof textLayer>;
      if (item.kind === "text" && item.text) {
        if (item.opacity < 1 && !pixels.imageData.data.some((byte, i) => i % 4 === 3 && Math.round(byte * item.opacity) > 0)) continue;
        scratch.clearRect(0, 0, 1, 1);
        scratch.fillStyle = item.fill ?? "#202027";
        scratch.fillRect(0, 0, 1, 1);
        text = textLayer(item, scene, scratch.getImageData(0, 0, 1, 1).data, scratch);
      }
      remaining -= pixels.imageData.width * pixels.imageData.height;
      children.push({ ...pixels, opacity: item.opacity, name: layerName(item, children.length, !!text), text });
      if (item.kind !== "text") layers.push({ kind: item.kind });
      else if (text) layers.push({ kind: "text", mode: "editable", font: text.style.font.name });
      else layers.push({ kind: "text", mode: "pixels" });
    }
    if (!children.length) throw new Error("画面内没有可见像素，请检查选区或图层。");
    const result = writePsd({ width: w, height: h, imageData: composite.getImageData(0, 0, w, h), children },
      { noBackground: true, generateThumbnail: false, trimImageData: false });
    const blob = new Blob([result], { type: "image/vnd.adobe.photoshop" });
    onReport?.({ layers: layers.reverse(), rasterizedTextLayers: layers.filter(l => l.kind === "text" && l.mode === "pixels").length });
    return blob;
  } finally {
    scratch.canvas.width = composite.canvas.width = 0;
  }
}
