import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { expect } from "vitest";
import { getOwnedBounds, renderOwnedReviewSvg, selectOwnedExportScene } from "../src/lib/owned-canvas-export";
import type { OwnedCanvasDocument } from "../src/lib/owned-canvas-model";

// Give the product and each archived module distinct, lossless markers. Their
// digests are registered before placement, not assigned to the reopened canvas.
export async function detailMarkers() {
  return Promise.all(["#aa3322", "#2255aa", "#558800"].map(async background => {
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background } }).png().toBuffer();
    return { png, sha256: createHash("sha256").update(png).digest("hex"), rgba: Number.parseInt(background.slice(1)+"ff", 16) };
  }));
}

type Marker = Awaited<ReturnType<typeof detailMarkers>>[number];
const origin = "http://127.0.0.1";

export async function verifyDetailExport(before: OwnedCanvasDocument, after: OwnedCanvasDocument,
  titleId: string, markers: { id: string; marker: Marker }[]) {
  const title = after.items.find(item => item.id === titleId)!;
  expect(after.items).toEqual(before.items.map(item => item.id === titleId ? { ...item, text: "午后清风" } : item));
  const images = new Map<string, Buffer>();
  const samples = markers.map(({ id, marker }) => {
    const item = after.items.find(item => item.id === id)!;
    expect(item).toMatchObject({ kind: "image", assetSha256: marker.sha256 });
    images.set(origin + item.url, marker.png);
    return { x: item.x + item.w/2, y: item.y + item.h/2, rgba: marker.rgba };
  });
  expect(images.size).toBe(3);
  const svg = (doc: OwnedCanvasDocument) => renderOwnedReviewSvg(selectOwnedExportScene(doc), async (item, budget) => {
    const png = images.get(origin + item.url);
    if (!png) throw new Error("Unregistered export image");
    expect(png.length).toBeLessThanOrEqual(budget);
    return { data: "data:image/png;base64,"+png.toString("base64"), bytes: png.length, w: 100, h: 100 };
  });
  const original = await svg(before), updated = await svg(after);
  expect(original.match(/>活动标题<\/tspan>/g)).toHaveLength(2);
  expect(updated).toContain(">午后清风</tspan>");
  expect(updated.replace(">午后清风</tspan>", ">活动标题</tspan>")).toBe(original);
  if (!process.env.TEST_CHROME) return;

  // Exercise the editor's own full-canvas PNG exporter with no network or storage service.
  const fromWeb = createRequire(import.meta.url);
  const fromVite = createRequire(createRequire(fromWeb.resolve("vitest/package.json")).resolve("vite/package.json"));
  const bundle = await fromVite("esbuild").build({ stdin: {
    contents: 'import { exportOwnedPng } from "./src/lib/owned-canvas-export"; window.exportOwnedPng = exportOwnedPng;',
    resolveDir: fileURLToPath(new URL("../", import.meta.url)), loader: "ts"
  }, bundle: true, write: false, platform: "browser", logLevel: "silent" });
  const { chromium } = fromWeb("playwright") as typeof import("playwright");
  const browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_CHROME });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.route("**/*", route => {
      const url = route.request().url(), body = images.get(url);
      if (url === origin + "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
      return body ? route.fulfill({ contentType: "image/png", body }) : route.abort();
    });
    await page.goto(origin);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const bounds = getOwnedBounds(before);
    expect(getOwnedBounds(after)).toEqual(bounds);
    const pixels = async (doc: OwnedCanvasDocument) => {
      const encoded = await page.evaluate(async value => {
        const exporter = (window as unknown as { exportOwnedPng: typeof import("../src/lib/owned-canvas-export").exportOwnedPng }).exportOwnedPng;
        const blob = await exporter(value);
        return new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
      }, doc);
      expect(encoded).toMatch(/^data:image\/png;base64,/);
      const png = sharp(Buffer.from(encoded.split(",")[1]!, "base64"));
      expect(await png.metadata()).toMatchObject({ format: "png", width: bounds.w, height: bounds.h });
      const data = await png.ensureAlpha().raw().toBuffer();
      for (const { x, y, rgba } of samples) {
        expect(data.readUInt32BE(4 * ((Math.floor(y) - bounds.y) * bounds.w + Math.floor(x) - bounds.x))).toBe(rgba);
      }
      return data;
    };
    const a = await pixels(before), b = await pixels(after);
    let changed = 0, outside = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (a.readUInt32BE(i) === b.readUInt32BE(i)) continue;
      const x = bounds.x + (i/4) % bounds.w, y = bounds.y + Math.floor(i/4/bounds.w);
      changed++;
      if (x < title.x || x >= title.x + title.w || y < title.y || y >= title.y + title.h) outside++;
    }
    expect(changed).toBeGreaterThan(0);
    expect(outside).toBe(0);
    console.info("Reopened detail PNG", { width: bounds.w, height: bounds.h, changed, outside });
  } finally {
    await browser.close();
  }
}
