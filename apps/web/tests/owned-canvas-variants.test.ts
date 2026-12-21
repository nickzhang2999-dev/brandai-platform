import { crc32 } from "node:zlib";
import { writePsd } from "ag-psd";
import sharp from "sharp";
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { decodeOwnedCanvas, encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { emptyOwnedDocument, type OwnedCanvasDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import * as render from "../src/lib/owned-canvas-export";
import * as psd from "../src/lib/owned-canvas-psd";
import { OwnedCanvasHistory } from "../src/lib/owned-canvas-engine/history";
import { createOwnedVariants, planVariantText, readOwnedVariants, syncVariantText, variantKeys, variantSizes } from "../src/lib/owned-canvas-variants";
import { exportVariantZip } from "../src/lib/owned-canvas-variants-zip";

const master = "shape:master";
function fixture() {
  const doc = emptyOwnedDocument();
  const common = { parentId: doc.pageId, x: 20, y: -100, rotation: 0, opacity: 1 };
  const child = { ...common, frameId: master };
  doc.items = [
    { ...common, id: master, kind: "frame", w: 540, h: 540, fill: "#ffffff" },
    { ...child, id: "shape:product", kind: "image", imageNumber: 1, url: "/image.png", assetId: "a", assetSha256: "a".repeat(64),
      w: 240, h: 350, crop: { x: .1, y: .1, w: .8, h: .8 }, flipX: true, groupId: "group:two" },
    { ...child, id: "shape:price", kind: "text", w: 100, h: 40, text: "￥89", fontSize: 20, groupId: "group:two" },
    { ...child, id: "shape:locked", kind: "text", w: 100, h: 40, text: "品牌", locked: true },
    { ...child, id: "shape:old", kind: "text", w: 100, h: 40, text: "已隐藏", hidden: true },
    { ...child, id: "shape:stroke", kind: "stroke", w: 100, h: 40, points: [{ x: 1, y: 2 }, { x: 4, y: 5 }] },
  ];
  return doc;
}
const edit = (doc: OwnedCanvasDocument, id: string, patch: Partial<OwnedCanvasItem>) => ({
  ...doc, items: doc.items.map(i => i.id === id ? { ...i, ...patch } : i),
});

describe("multi-size native delivery", () => {
  it("round trips independent frames, asset hashes, crops, groups, image numbers, paths and locks", async () => {
    const source = fixture(), snapshot = structuredClone(source);
    const doc = await decodeOwnedCanvas(await encodeOwnedCanvas(await createOwnedVariants(source, master, variantKeys)));
    expect(source).toEqual(snapshot);
    expect(doc.warnings).toEqual([]);
    const links = readOwnedVariants(doc);
    expect(links).toHaveLength(3);
    const groups = new Set();
    for (const v of links) {
      const frame = doc.items.find(i => i.id === v.frame)!;
      const { w, h } = variantSizes[v.size];
      expect(frame).toMatchObject({ w, h });
      const children = doc.items.filter(i => i.frameId === v.frame);
      expect(children.map(i => i.kind)).toEqual(["image", "text", "text", "stroke"]);
      const image = children[0]!;
      expect(image).toMatchObject({ w: 480, h: 700, crop: source.items[1]!.crop, flipX: true, assetSha256: "a".repeat(64), sourceShapeId: "shape:product" });
      expect(image.x - frame.x).toBe((w - 1080) / 2);
      expect(image.y - frame.y).toBe((h - 1080) / 2);
      expect(image.groupId).toBe(children[1]?.groupId);
      groups.add(image.groupId);
      expect(children[1]?.fontSize).toBe(40);
      expect(children[2]?.locked).toBe(true);
      expect(children[3]?.points).toEqual([{ x: 2, y: 4 }, { x: 8, y: 10 }]);
    }
    expect(groups.size).toBe(3);
    expect(doc.items.filter(i => i.kind === "image").map(i => i.imageNumber)).toEqual([1, 2, 3, 4]);
  });
  it("requires an exact checked diff and does not overwrite manual text, locks, moved-out text or local layout", async () => {
    const doc = await createOwnedVariants(fixture(), master, variantKeys);
    const links = readOwnedVariants(doc);
    const [a,b,c] = links.map(l => l.texts[0]!.to) as [string,string,string];
    const changed = edit(edit(edit(edit(doc, "shape:price", { text: "￥79" }), a, { x: 1500, fill: "black" }), b, { text: "独立价格" }), c, { frameId: undefined, groupId: undefined });
    // Detaching a member drops its former sibling's group too.
    const valid = { ...changed, items: changed.items.map(i => i.frameId === links[2]!.frame ? { ...i, groupId: undefined } : i) };
    const plan = await planVariantText(valid, master, links.map(v => v.frame));
    expect(plan.changes.map(r => r.target)).toEqual([a]);
    expect(plan.skipped).toBe(5);
    await expect(syncVariantText(valid, master, [])).rejects.toThrow();
    await expect(syncVariantText(edit(valid, a, { locked: true }), master, plan.changes)).rejects.toThrow();
    await expect(syncVariantText(edit(valid, "shape:price", { text: "重新定价" }), master, plan.changes)).rejects.toThrow();
    await expect(syncVariantText(valid, master, [{ ...plan.changes[0]!, after: "恶意替换" }])).rejects.toThrow();
    const next = await syncVariantText(valid, master, plan.changes);
    expect(next.items.find(i => i.id === a)).toMatchObject({ text: "￥79", x: 1500, fill: "black" });
    expect(next.items.find(i => i.id === b)?.text).toBe("独立价格");
    expect(next.items.filter(i => i.id !== a)).toEqual(valid.items.filter(i => i.id !== a));
    const restored = await decodeOwnedCanvas(await encodeOwnedCanvas(next));
    expect((await planVariantText(edit(restored, "shape:price", { text: "￥69" }), master, [links[0]!.frame])).changes[0]?.before).toBe("￥79");
  });
  it.each([["start", 0, 0], ["center", 420, 180], ["end", 840, 360]] as const)("aligns %s without stretching or changing the master", async (align, dx, dy) => {
    const doc = await createOwnedVariants(fixture(), master, ["portrait", "landscape"], align);
    for (const entry of readOwnedVariants(doc)) {
      const frame = doc.items.find(i => i.id === entry.frame)!;
      const product = doc.items.find(i => i.frameId === frame.id && i.kind === "image")!;
      expect([product.w,product.h]).toEqual([480,700]);
      expect([product.x-frame.x, product.y-frame.y]).toEqual(entry.size === "portrait" ? [0,dy] : [dx,0]);
    }
    expect(doc.items.slice(0,fixture().items.length)).toEqual(fixture().items);
  });
  it("preserves editable associations across creation and sync undo/redo without changing unrelated metadata", async () => {
    const history = new OwnedCanvasHistory(), initial = fixture();
    const made = await createOwnedVariants(initial, master, ["square"]);
    history.record(initial, made);
    const undo = history.undo(made)!;
    expect(readOwnedVariants(undo)).toEqual([]);
    const back = history.redo(undo)!;
    const frames = readOwnedVariants(back).map(l => l.frame);
    const changed = edit(back, "shape:price", { text: "￥69" });
    const plan = await planVariantText(changed, master, frames);
    const next = await syncVariantText(changed, master, plan.changes);
    history.record(changed, next);
    const reverted = history.undo({ ...next, source: { ...next.source, custom: "keep" } })!;
    expect(reverted.source.custom).toBe("keep");
    expect(await planVariantText(reverted, master, frames)).toEqual(plan);
    expect(history.redo(reverted)?.items).toEqual(next.items);
    const reloaded = await decodeOwnedCanvas(await encodeOwnedCanvas(next));
    expect(history.undo(reloaded)).toBeNull();
    expect(history.canUndo || history.canRedo).toBe(false);
  });
  it("blocks clipping, nested or locked originals, invalid document metadata and duplicate targets", async () => {
    const doc = fixture();
    await expect(createOwnedVariants(edit(doc, master, { locked: true }), master, ["square"])).rejects.toThrow();
    await expect(createOwnedVariants(edit(doc, "shape:product", { x: 10 }), master, ["square"])).rejects.toThrow();
    await expect(createOwnedVariants(doc, master, ["portrait","portrait"])).rejects.toThrow();
    await expect(createOwnedVariants(edit(doc, "shape:old", { kind: "frame" }), master, ["portrait"])).rejects.toThrow();
    const made = await createOwnedVariants(doc, master, ["portrait"]);
    await expect(createOwnedVariants(made, master, ["portrait"])).rejects.toThrow();
    const entry = readOwnedVariants(made)[0]!;
    expect(() => readOwnedVariants({ ...made, source: { ...made.source, novartCanvasVariants: { version: 1, frames: [entry, entry] } } })).toThrow();
  });
});

describe("PNG delivery archive", () => {
  // The browser test exercises real frame clipping. Here we control the
  // renderer boundary to exercise failures, CRC and archive budget.
  let painted = true;
  beforeEach(() => {
    painted = true;
    vi.spyOn(render, "ownedLayerRenderer").mockReturnValue(vi.fn());
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({
      clearRect() {}, drawImage() {}, getImageData: () => ({ data: [0,0,0,painted ? 255 : 0] }),
    }) }) });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("rejects fully clipped objects even if the frame itself has a fill", async () => {
    painted = false;
    const doc = await createOwnedVariants(fixture(), master, ["square"]);
    const encode = vi.spyOn(render,"exportOwnedPng");
    await expect(exportVariantZip(doc, master, [readOwnedVariants(doc)[0]!.frame])).rejects.toThrow(/画框内没有可见图文/);
    expect(encode).not.toHaveBeenCalled();
  });
  it("packs only selected frames at their actual pixel size with CRC32 and central directory", async () => {
    const doc = await createOwnedVariants(fixture(), master, variantKeys);
    const selected = readOwnedVariants(doc).slice(0, 2);
    const encoder = vi.spyOn(render, "exportOwnedPng").mockImplementation(async (_, scope) => {
      const frame = doc.items.find(i => i.id === scope?.frameId)!;
      expect(scope?.pngResolution).toBe(1);
      const pixels = await sharp({ create: { width: frame.w, height: frame.h, channels: 4, background: "white" } }).png().toBuffer();
      return new Blob([new Uint8Array(pixels)], { type: "image/png" });
    });
    const file = await exportVariantZip(doc, master, selected.map(l => l.frame));
    const bytes = Buffer.from(await file.arrayBuffer());
    expect(encoder).toHaveBeenCalledTimes(2);
    expect(bytes.readUInt32LE(bytes.length - 22)).toBe(0x06054b50);
    expect(bytes.readUInt16LE(bytes.length - 12)).toBe(4);
    let central = bytes.readUInt32LE(bytes.length - 6);
    for (const v of selected) {
      expect(bytes.readUInt32LE(central)).toBe(0x02014b50);
      const start = bytes.readUInt32LE(central + 42);
      expect(bytes.readUInt32LE(start)).toBe(0x04034b50);
      const { w, h } = variantSizes[v.size];
      const n = bytes.readUInt16LE(start + 26);
      expect(bytes.subarray(start + 30, start + 30 + n).toString()).toBe(v.size + "-" + w + "x" + h + ".png");
      const png = bytes.subarray(start + 30 + n, start + 30 + n + bytes.readUInt32LE(start + 18));
      expect(bytes.readUInt32LE(central + 16)).toBe(crc32(png));
      expect(await sharp(png).metadata()).toMatchObject({ width: w, height: h });
      central += n + 46;
    }
    const readmeLength = bytes.readUInt16LE(central + 28);
    expect(bytes.subarray(central + 46, central + 46 + readmeLength).toString()).toBe("README.txt");
    const readmeOffset = bytes.readUInt32LE(central + 42) + 30 + readmeLength;
    const readme = bytes.subarray(readmeOffset, readmeOffset + bytes.readUInt32LE(central + 20)).toString();
    expect(readme).toContain("本包仅含平面 PNG");
    expect(readme).toContain("square-1080x1080.png");
    expect(readme).not.toMatch(/￥89|已隐藏|shape:|image\.png|landscape|\.psd/);
    central += 46 + readmeLength;
    const nameLength = bytes.readUInt16LE(central + 28);
    expect(bytes.subarray(central + 46, central + 46 + nameLength).toString()).toBe("manifest.json");
    const offset = bytes.readUInt32LE(central + 42) + 30 + nameLength;
    const body = bytes.subarray(offset, offset + bytes.readUInt32LE(central + 20)).toString();
    const manifest = JSON.parse(body);
    expect(manifest.frames).toHaveLength(2);
    expect(manifest.frames[0]).toMatchObject({ width: 1080, height: 1080, canvasTextLayers: 2, canvasImageLayers: 1 });
    expect(manifest.frames[0]).not.toHaveProperty("psd");
    expect(body).not.toMatch(/￥89|已隐藏|shape:|image\.png|landscape/);
    expect(central + 46 + nameLength).toBe(bytes.length - 22);
  });
  it("rejects stale or hidden frames and missing render before returning a partial archive", async () => {
    const doc = await createOwnedVariants(fixture(), master, ["square"]);
    const frame = readOwnedVariants(doc)[0]!.frame;
    await expect(exportVariantZip(doc, master, ["shape:unrelated"])).rejects.toThrow();
    await expect(exportVariantZip(doc, master, [frame], { active: () => false })).rejects.toThrow();
    await expect(exportVariantZip(edit(doc, frame, { hidden: true }), master, [frame])).rejects.toThrow();
    const png = await sharp({ create: { width: 1080, height: 1080, channels: 4, background: "white" } }).png().toBuffer();
    const renderPng = vi.spyOn(render,"exportOwnedPng").mockResolvedValue(new Blob([new Uint8Array(png.subarray(0, 33))]));
    await expect(exportVariantZip(doc, master, [frame])).rejects.toThrow(/图片格式/);
    const blob = new Blob([new Uint8Array(png)]);
    let active = true;
    const stream = blob.stream.bind(blob);
    vi.spyOn(blob, "stream").mockImplementation(() => { active = false; return stream(); });
    renderPng.mockResolvedValue(blob);
    await expect(exportVariantZip(doc, master, [frame], { active: () => active })).rejects.toThrow(/画布已变化/);
  });
  it("requires an existing link and a safely renderable master, even when no channels are checked",async()=>{
    const doc=await createOwnedVariants(fixture(),master,["square"]);
    const frame=readOwnedVariants(doc)[0]!.frame;
    const spy=vi.spyOn(render,"exportOwnedPng");
    await expect(exportVariantZip(doc,master,[])).rejects.toThrow();
    await expect(exportVariantZip(doc,frame,[],{includeMaster:true})).rejects.toThrow();
    for(const damaged of [{hidden:true},{rotation:.1},{w:8193},{w:5000,h:5000}]){
      await expect(exportVariantZip(edit(doc,master,damaged),master,[frame],{includeMaster:true})).rejects.toThrow(/母稿/);
    }
    expect(spy).not.toHaveBeenCalled();
    const bytes=await sharp({create:{width:540,height:540,channels:4,background:"white"}}).png().toBuffer();
    spy.mockResolvedValue(new Blob([new Uint8Array(bytes)]));
    const zip=await exportVariantZip(doc,master,[],{includeMaster:true});
    const data=Buffer.from(await zip.arrayBuffer());
    expect(data.readUInt16LE(data.length-12)).toBe(3);
    expect(data.includes("master-540x540.png")).toBe(true);
  });
  it("bounds file size before reading the PSD, verifies its frame and never publishes a partial ZIP", async () => {
    const doc = await createOwnedVariants(fixture(), master, ["square","portrait"]);
    const frame = readOwnedVariants(doc)[0]!.frame;
    const png = await sharp({ create: { width: 1080, height: 1080, channels: 4, background: "white" } }).png().toBuffer();
    vi.spyOn(render, "exportOwnedPng").mockResolvedValue(new Blob([new Uint8Array(png)]));
    const invalid = vi.spyOn(psd, "exportOwnedPsd").mockResolvedValue(new Blob(["bad"]));
    await expect(exportVariantZip(doc, master, [frame], { includePsd: true })).rejects.toThrow(/PSD 格式/);
    expect(invalid).toHaveBeenCalledWith(doc, { frameId: frame }, expect.objectContaining({ read: expect.any(Function) }), expect.any(Function));
    const header = new DataView(new ArrayBuffer(26));
    header.setUint32(0,0x38425053); header.setUint16(4,1); header.setUint32(14,1080); header.setUint32(18,1080);
    const large = new Blob([header.buffer]);
    Object.defineProperty(large, "size", { value: 64 * 1024 * 1024 });
    invalid.mockResolvedValue(large);
    await expect(exportVariantZip(doc, master, [frame], { includePsd: true })).rejects.toThrow(/64 MiB/);
    const onRasterizedText = vi.fn();
    invalid.mockResolvedValue(new Blob([header.buffer]));
    await expect(exportVariantZip(doc, master, [frame], { includePsd: true })).rejects.toThrow(/PSD 格式/);
    const width = 1080, height = 1080;
    const pixels = { width: 1, height: 1, data: Uint8ClampedArray.from([10, 15, 20, 255]) };
    const psdFile = new Blob([writePsd({ width, height, imageData: { width, height, data: new Uint8ClampedArray(width * height * 4) },
      children: [{ name: "文字 1", imageData: pixels }] }, { noBackground: true, generateThumbnail: false })]);
    invalid.mockResolvedValue(psdFile);
    await expect(exportVariantZip(doc, master, [frame], { includePsd: true, onRasterizedText })).rejects.toThrow(/图层清单/);
    expect(onRasterizedText).not.toHaveBeenCalled();
    const layerReport: psd.OwnedPsdReport = { rasterizedTextLayers: 1, layers: [{ kind: "text", mode: "pixels" }] };
    invalid.mockImplementation(async (_doc, _scope, _images, report) => {
      report?.({ ...layerReport, rasterizedTextLayers: 0 });
      return psdFile;
    });
    await expect(exportVariantZip(doc, master, [frame], { includePsd: true, onRasterizedText })).rejects.toThrow(/图层清单/);
    expect(onRasterizedText).not.toHaveBeenCalled();
    invalid.mockImplementation(async (_doc, _scope, _images, report) => {
      report?.(layerReport);
      return psdFile;
    });
    const packed = await exportVariantZip(doc, master, [frame], { includePsd: true, onRasterizedText });
    expect(onRasterizedText.mock.calls).toEqual([[1]]);
    const data = Buffer.from(await packed.arrayBuffer());
    const central = data.length - 22 - 46 - "manifest.json".length;
    const start = data.readUInt32LE(central + 42) + 30 + "manifest.json".length;
    const manifest = JSON.parse(data.subarray(start, start + data.readUInt32LE(central + 20)).toString());
    expect(manifest.frames).toMatchObject([{ psd: "square-1080x1080.psd", rasterizedTextLayers: 1, editableTextLayers: 0,
      psdLayers: layerReport.layers, psdCheck: { bytes: psdFile.size, crc32: crc32(Buffer.from(await psdFile.arrayBuffer())).toString(16).padStart(8, "0") } }]);
    invalid.mockImplementation(async (_doc, _scope, _images, report) => {
      report?.(layerReport);
      return new Blob(["invalid"]);
    });
    onRasterizedText.mockClear();
    await expect(exportVariantZip(doc, master, [frame], { includePsd: true, onRasterizedText })).rejects.toThrow(/PSD 格式/);
    expect(onRasterizedText).not.toHaveBeenCalled();
  });
});
