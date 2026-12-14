import type { OwnedExportScene } from "../../lib/owned-canvas-export";
import type { OwnedSceneFlags } from "../../lib/owned-canvas-operations";
import { isProofText, proofTextPlacement } from "./sol-proof-scenes";

const normalize = (text: string) => text.trim().replace(/\s+/gu, " ");

// The reference is a temporary manual checklist, never an approval or a source of authority.
export function inspectProofCopy(scene: OwnedExportScene, flags: Map<string, OwnedSceneFlags>, reference: string, noText = false) {
  const expected = new Set((noText ? "" : reference).split(/\r?\n/).map(normalize).filter(Boolean));
  const checking = noText || expected.size > 0;
  const present = new Set<string>();
  const rows = scene.document.items.flatMap(item => {
    if (!isProofText(item) || flags.get(item.id)?.hidden) return [];
    const placement = proofTextPlacement(item, scene.frame);
    if (placement === "outside") return [];
    const text = normalize(item.text!);
    present.add(text);
    return [{ item, placement, locked: !!flags.get(item.id)?.locked, unmatched: checking && !expected.has(text) }];
  });
  rows.sort((a, b) => Number(b.unmatched) - Number(a.unmatched) || Number(b.locked) - Number(a.locked));
  return {
    rows, locked: rows.filter(row => row.locked).length, checking,
    unmatched: rows.filter(row => row.unmatched).length,
    missing: [...expected].filter(line => !present.has(line)),
  };
}

// Horizontal span of pixels contributing >= 50% alpha, not a segmentation of the product.
export function visibleSpan({ data, width, height }: Pick<ImageData, "data" | "width" | "height">) {
  let left = width, right = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width * 4 + 3; x < width; x++, i += 4) {
      if (data[i]! < 128) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  return right < left ? 0 : (right - left + 1) / width;
}

async function drawLayer(root: Element, context: CanvasRenderingContext2D, signal: AbortSignal) {
  signal.throwIfAborted();
  const svg = new XMLSerializer().serializeToString(root);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const image = new Image();
  const abort = () => image.removeAttribute("src");
  signal.addEventListener("abort", abort, { once: true });
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    context.drawImage(image, 0, 0);
  } finally {
    signal.removeEventListener("abort", abort);
    URL.revokeObjectURL(url);
  }
}

// Use only the native preview already assembled from validated, embedded raster assets.
// Keep its frame transform, clip, crop and flips. If the exporter changes shape, fail
// closed instead of attributing another layer's pixels to the selected object.
export async function measureProofImage(scene: OwnedExportScene, preview: Blob, id: string, signal: AbortSignal) {
  const items = scene.document.items;
  const index = items.findIndex(item => item.id === id && item.kind === "image");
  const item = items[index];
  if (!item || preview.type !== "image/svg+xml") throw new Error("Missing proof image");
  const source = await preview.text();
  signal.throwIfAborted();
  const root = new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
  const layers = Array.from(root.querySelectorAll("g[opacity]"));
  const target = layers[index];
  const parent = target?.parentElement;
  if (root.localName !== "svg" || !target || !parent || layers.length !== items.length ||
      layers.some(layer => layer.parentElement !== parent) || !target.querySelector("#owned-image-" + index) ||
      !target.querySelector("image")) throw new Error("Unexpected proof layout");

  const { w, h } = scene.bounds;
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  root.setAttribute("width", String(canvas.width));
  root.setAttribute("height", String(canvas.height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");

  for (const layer of layers) if (layer !== target) layer.remove();
  await drawLayer(root, context, signal);
  if (index < items.length - 1) {
    target.remove();
    for (const layer of layers.slice(index + 1)) parent.appendChild(layer);
    context.globalCompositeOperation = "destination-out";
    await drawLayer(root, context, signal);
  }
  const visible = visibleSpan(context.getImageData(0, 0, canvas.width, canvas.height));
  const angle = item.rotation - (scene.frame?.rotation ?? 0);
  const box = (Math.abs(item.w * Math.cos(angle)) + Math.abs(item.h * Math.sin(angle))) / (scene.frame?.w ?? w);
  return { box, visible };
}
