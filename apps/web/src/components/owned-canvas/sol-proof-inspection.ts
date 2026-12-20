import type { OwnedExportScene } from "../../lib/owned-canvas-export";
import type { OwnedSceneFlags } from "../../lib/owned-canvas-operations";
import { isProofText, proofTextPlacement } from "./sol-proof-scenes";

const normalize = (text: string) => text.trim().replace(/\s+/gu, " ");

/** Append missing whole lines only. Never rewrite a user's list or truncate
 * an approved price to fit the text field. */
export function appendProofCopy(reference: string, projectCopy: string) {
  const known = new Set(reference.split(/\r\n?|\n/u).map(normalize));
  const lines = projectCopy.split(/\r\n?|\n/u).filter(line => {
    const key = normalize(line);
    if (!key || known.has(key)) return false;
    known.add(key);
    return true;
  });
  const next = reference + (reference && !/[\r\n]$/u.test(reference) && lines.length ? "\n" : "") + lines.join("\n");
  return next.length > 8000
    ? { text: reference, added: 0, tooLong: true }
    : { text: next, added: lines.length, tooLong: false };
}

// Compare only a single price with identical surrounding text and currency.
// Multiple amounts, percentages, dates and bare quantities stay manual.
function priceLabel(text: string) {
  const line = text.normalize("NFKC").replace(/\s+/gu, "");
  const amounts = [...line.matchAll(/\d+(?:[.,]\d+)*/gu)];
  const amount = amounts[0];
  if (amounts.length !== 1 || !amount || !/^\d{1,9}(?:\.\d{1,2})?$/u.test(amount[0])) return;
  const before = line.slice(0, amount.index), after = line.slice(amount.index! + amount[0].length);
  if ((!/[¥$€£]$/u.test(before) && !after.startsWith("元")) || /[.,+-]$/u.test(before) || /^[.,%]/u.test(after)) return;
  return { key: JSON.stringify([before, after]), amount: Number(amount[0]) };
}

type CopyWarning = { id: string; text: string; reasons: string[] };

// The reference is a temporary manual checklist, never an approval or a source of authority.
export function inspectProofCopy(scene: OwnedExportScene, flags: Map<string, OwnedSceneFlags>, reference: string, noText = false) {
  const expected = new Set((noText ? "" : reference).split(/\r\n?|\n/u).map(normalize).filter(Boolean));
  const checking = noText || expected.size > 0;
  const present = new Set<string>();
  const warnings: CopyWarning[] = [];
  const prices = new Map<string, number | null>();
  for (const line of expected) {
    const price = priceLabel(line);
    if (price) prices.set(price.key, prices.has(price.key) && prices.get(price.key) !== price.amount ? null : price.amount);
  }
  const rows = scene.document.items.flatMap(item => {
    if (!isProofText(item) || flags.get(item.id)?.hidden) return [];
    const placement = proofTextPlacement(item, scene.frame);
    const text = normalize(item.text!);
    if (placement === "outside") {
      warnings.push({ id: item.id, text, reasons: ["文字框完全在画框外"] });
      return [];
    }
    present.add(text);
    const locked = !!flags.get(item.id)?.locked, unmatched = checking && !expected.has(text);
    const reasons: string[] = [];
    if (placement === "clipped") reasons.push("文字框部分出界");
    if (locked && unmatched) reasons.push(noText ? "无字稿含锁定文字" : "锁定文字未列入清单");
    const price = unmatched && prices.size ? priceLabel(text) : undefined;
    const expectedAmount = price && prices.get(price.key);
    if (price && expectedAmount != null && price.amount !== expectedAmount)
      reasons.push("价格待核对 · 画面 " + price.amount + " / 清单 " + expectedAmount);
    if (reasons.length) warnings.push({ id: item.id, text, reasons });
    return [{ item, placement, locked, unmatched }];
  });
  rows.sort((a, b) => Number(b.unmatched) - Number(a.unmatched) || Number(b.locked) - Number(a.locked));
  return {
    rows, warnings, locked: rows.filter(row => row.locked).length, checking,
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
async function proofImageLayer(scene: OwnedExportScene, preview: Blob, id: string, signal: AbortSignal) {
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

  for (const layer of layers) if (layer !== target) layer.remove();
  return { item, index, root, target, parent, layers };
}

// Opt-in only. A full-frame image can expose the backing even when its object box
// fits and its flattened PNG is opaque. Read the isolated layer at 1× before any
// foreground occlusion. Check complete outer lines, never infer missing subjects.
export async function inspectProofEdges(scene: OwnedExportScene, preview: Blob, id: string, signal: AbortSignal) {
  if (!scene.frame) throw new Error("Missing proof frame");
  const { root } = await proofImageLayer(scene, preview, id, signal);
  const { w, h } = scene.bounds;
  if (Number(root.getAttribute("width")) !== w || Number(root.getAttribute("height")) !== h)
    throw new Error("Unexpected proof resolution");
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  try {
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas unavailable");
    await drawLayer(root, context, signal);
    const clear = (x: number, y: number, width: number, height: number) => {
      const { data } = context.getImageData(x, y, width, height);
      for (let i = 3; i < data.length; i += 4) if (data[i]) return false;
      return true;
    };
    return [
      clear(0, 0, 1, h) && "左侧整列（" + h + " px）",
      clear(w - 1, 0, 1, h) && "右侧整列（" + h + " px）",
      clear(0, 0, w, 1) && "顶部整行（" + w + " px）",
      clear(0, h - 1, w, 1) && "底部整行（" + w + " px）",
    ].filter((edge): edge is string => !!edge);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function measureProofImage(scene: OwnedExportScene, preview: Blob, id: string, signal: AbortSignal) {
  const { item, index, root, target, parent, layers } = await proofImageLayer(scene, preview, id, signal);
  const { w, h } = scene.bounds;
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  root.setAttribute("width", String(canvas.width));
  root.setAttribute("height", String(canvas.height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");

  await drawLayer(root, context, signal);
  if (index < layers.length - 1) {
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
