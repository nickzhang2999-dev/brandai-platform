import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { expect, it } from "vitest";
import { appendProofCopy, inspectProofCopy, visibleSpan } from "../src/components/owned-canvas/sol-proof-inspection";
import { selectOwnedExportScene } from "../src/lib/owned-canvas-export";
import { emptyOwnedDocument, type OwnedCanvasDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { checkProofSet } from "../src/components/owned-canvas/sol-set-check";
import { getSceneFlags } from "../src/lib/owned-canvas-operations";
import { previewSolObjects } from "../src/lib/sol-object-harness";
import { makeAssets, createScene } from "./sol-design-acceptance-scene.mjs";
import { orders } from "./sol-design-acceptance-cases.mjs";

it("counts the span across separate islands and ignores faint pixels", () => {
  const data = new Uint8ClampedArray(40);
  const read = () => visibleSpan({ width: 5, height: 2, data });
  data[3] = 127;
  expect(read()).toBe(0);
  data[15] = 128;
  data[27] = 255;
  expect(read()).toBe(.6);
});

it("compares whole native labels in the exported scope, including inherited locks and clipped copy", () => {
  const frame: OwnedCanvasItem = { id: "shape:f", kind: "frame", x: 0, y: 0, w: 500, h: 500, rotation: 0, opacity: 1, locked: true };
  const text: OwnedCanvasItem = { ...frame, kind: "text", frameId: frame.id, locked: false, id: "shape:t", text: "A\nB", w: 80, h: 80 };
  const doc = { ...emptyOwnedDocument(), items: [frame, text, { ...text, id: "shape:old", x: 480, text: "A  B  OLD" },
    { ...text, id: "shape:out", y: 600 }, { ...text, id: "shape:hidden", hidden: true },
    { ...text, id: "shape:none", fill: "#fff0" }, { ...text, id: "shape:other", frameId: undefined }] };
  const original = structuredClone(doc);
  const scene = selectOwnedExportScene(doc, { frameId: frame.id });
  const check = (lines: string) => inspectProofCopy(scene, getSceneFlags(doc.items), lines);
  expect(check(" \n\t")).toMatchObject({ checking: false, locked: 2, unmatched: 0, missing: [] });
  const audit = check("A    B\nNEW");
  expect(audit.warnings).toEqual([
    { id: "shape:old", text: "A B OLD", reasons: ["文字框部分出界", "锁定文字未列入清单"] },
    { id: "shape:out", text: "A B", reasons: ["文字框完全在画框外"] },
  ]);
  expect(audit).toMatchObject({ locked: 2, unmatched: 1, missing: ["NEW"] });
  expect(audit.rows.map(r => [r.item.id, r.placement, r.unmatched])).toEqual([
    ["shape:old", "clipped", true], ["shape:t", "inside", false],
  ]);
  expect(doc).toEqual(original);
});

it("appends unique project lines without rewriting the working list or truncating a price", () => {
  const working = "  手工文案\n标价  200元\n";
  expect(appendProofCopy(working, "标价 200元\r\n新行\n 新行 ")).toEqual({ text: working + "新行", added: 1, tooLong: false });
  expect(appendProofCopy(working, "手工文案")).toEqual({ text: working, added: 0, tooLong: false });
  const full = "字".repeat(7996);
  expect(appendProofCopy(full, "￥125")).toEqual({ text: full, added: 0, tooLong: true });
});

it("flags comparable single prices without guessing at units, quantity, currencies or multiple offers", () => {
  const doc = { ...emptyOwnedDocument(), items: ["到手 ￥199.50", "折扣 50%", "容量 20ml", "售价 $12", "原价 90元", "第2件 15元", "特惠 €100"].map(
    (text, n): OwnedCanvasItem => ({ id: "shape:t" + n, kind: "text", text, x: 20, y: 30 * n, w: 100, h: 20, rotation: 0, opacity: 1 })) };
  const scene = selectOwnedExportScene(doc, {});
  const audit = inspectProofCopy(scene, getSceneFlags(doc.items),
    "到手¥189\n折扣 80%\n容量 30ml\n售价 £12\n原价 100元\n原价 110元\n第2件 18元\n特惠 €100.00");
  expect(audit.warnings).toEqual([{ id: "shape:t0", text: "到手 ￥199.50", reasons: ["价格待核对 · 画面 199.5 / 清单 189"] }]);
});

it.skipIf(!process.env.TEST_CHROME)("checks transparent margins, foreground occlusion and locked copy without a new request or edit", async () => {
  const assets = await makeAssets();
  const prepare = (n: number) => {
    const { panels, ops } = orders[n]!;
    const plan = previewSolObjects(createScene(panels, assets), ops.map(op => ({ ...op, id: "shape:" + op.id })));
    if (!plan.ok) throw new Error(plan.code);
    return plan.document;
  };
  const cup = prepare(0), serum = prepare(1);
  const fromWeb = createRequire(import.meta.url);
  const fromVite = createRequire(createRequire(fromWeb.resolve("vitest/package.json")).resolve("vite/package.json"));
  const { chromium } = fromWeb("playwright") as typeof import("playwright");
  const bundle = await fromVite("esbuild").build({
    stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), loader: "tsx", contents: [
      'import {createRoot} from "react-dom/client";',
      'import {SolProofDesk} from "./src/components/owned-canvas/SolProofDesk";',
      'const root=createRoot(document.getElementById("root"));',
      'window.renderProof=({doc,activeId,revision,projectCopy})=>{window.doc=doc;root.render(<SolProofDesk document={doc} projectCopy={projectCopy} readOnly',
      '  mode="review" activeId={activeId} revision={revision} onLocate={id=>window.located=id} />)};',
    ].join("\n") },
    write: false, jsx: "automatic", bundle: true, platform: "browser", logLevel: "silent",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROME, headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(6000);
    const base = "http://127.0.0.1:26490/";
    const reads: string[] = [], issues: string[] = [];
    page.on("pageerror", e => issues.push(e.message));
    await page.route("**/*", route => {
      const url = route.request().url();
      if (url === base) return route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><div id="root"></div>' });
      const path = new URL(url).pathname;
      if (url.startsWith(base) && route.request().method() === "GET" && assets.has(path)) {
        reads.push(path);
        return route.fulfill({ contentType: "image/png", body: assets.get(path).bytes });
      }
      issues.push(url);
      return route.abort();
    });
    await page.goto(base);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const run = async (doc: OwnedCanvasDocument, activeId: string, revision: number, projectCopy?: { revision: number; text: string }) => {
      await page.evaluate(input => (window as any).renderProof(input), { doc, activeId, revision, projectCopy });
      await page.getByText(new RegExp("画布版本 " + revision)).waitFor();
      await page.getByTestId("sol-proof-artwork").waitFor();
    };
    const measure = page.getByRole("button", { name: "测量占宽", exact: true });
    const width = page.getByTestId("sol-proof-width");
    await run(cup, "shape:b", 1);
    await measure.click();
    await width.getByText("对象框 35%").waitFor();
    // The cap spans 224/400 of a 35% box. Allow one sampled pixel at each edge plus display rounding.
    const percent = Number((await width.textContent())?.match(/可见像素约 ([0-9.]+)%/)?.[1]);
    expect(Math.abs(percent - 35 * 224 / 400)).toBeLessThanOrEqual(200 / 1280 + .05);
    const edges = page.getByTestId("sol-proof-edges");
    expect(await edges.textContent()).toContain("仅用于需要铺满画框的图片");
    expect(await edges.textContent()).not.toContain("全透明");
    expect(reads).toEqual(["/fixture/cup"]);
    expect(await page.evaluate(() => (window as any).doc)).toEqual(cup);

    const cover: OwnedCanvasItem = { id: "shape:cover", kind: "shape", shape: "rect", frameId: "shape:b",
      x: 1608, y: 72, w: 448, h: 560, fill: "#fff", strokeWidth: 0, opacity: 1, rotation: 0 };
    await run({ ...cup, items: [...cup.items, cover] }, "shape:b", 2);
    expect(await width.textContent()).toBe("");
    await measure.click();
    await width.getByText("没有达到阈值的像素").waitFor();

    await run(serum, "shape:a", 3, { revision: 4, text: "精华液 · 30 mL\n晚间系列 / 精华液" });
    await page.getByText("对照本单文案", { exact: true }).click();
    await page.getByLabel("本单文案清单").fill("晚间仪式");
    const bring = page.getByRole("button", { name: "带入项目文案" });
    await bring.click();
    expect(await bring.isDisabled()).toBe(true);
    expect(await page.getByLabel("本单文案清单").inputValue()).toBe("晚间仪式\n精华液 · 30 mL\n晚间系列 / 精华液");
    await page.getByText("画面中有 1 处文字未列入清单").waitFor();
    const issue = page.locator('[data-proof-issue="shape:aLabel"]');
    expect(await issue.textContent()).toContain("锁定文字未列入清单");
    await issue.click();
    expect(await page.evaluate(() => (window as any).located)).toBe("shape:aLabel");
    const stale = page.locator('[data-item-id="shape:aLabel"]');
    expect(await stale.textContent()).toMatch(/已锁定.*未列入清单.*MIRA\s+\/\s+NEW FORMULA/);
    await stale.click();
    expect(await page.evaluate(() => (window as any).located)).toBe("shape:aLabel");
    expect(await page.evaluate(() => (window as any).doc)).toEqual(serum);
    const noText = page.getByRole("checkbox", { name: "本稿应无原生文字" });
    await noText.check();
    expect(await bring.count()).toBe(0);
    await page.getByText("当前画面有 4 处原生文字").waitFor();
    expect(await page.getByText("本稿不应有文字", { exact: true }).count()).toBe(4);
    await noText.uncheck();
    expect(await page.getByLabel("本单文案清单").inputValue()).toContain("晚间仪式");
    await noText.check();
    await run({ ...serum, items: serum.items.filter(item => item.kind !== "text") }, "shape:a", 4);
    const list = page.getByLabel("本单文案清单");
    if (!await list.isVisible()) await page.getByText("对照本单文案", { exact: true }).click();
    expect(await noText.isChecked()).toBe(false);
    expect(await list.inputValue()).toBe("");
    await list.fill("晚间仪式");
    await page.getByText("未找到的清单文字 · 晚间仪式").waitFor();
    await noText.check();
    await page.getByText("当前画面有 0 处原生文字").waitFor();
    expect(reads).toEqual(["/fixture/cup", "/fixture/cup", "/fixture/serum", "/fixture/serum"]);

    // A single clear column on a 2048 px image is easy to miss at preview
    // resolution. The backing and a foreground overlay hide it on the PNG.
    const w = 2048, h = 128;
    const raw = Buffer.alloc(w * h * 4, 255);
    const png = () => sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
    assets.set("/fixture/full", { bytes: await png() });
    for (let row = 1; row <= h; row++) raw[row * w * 4 - 1] = 0;
    assets.set("/fixture/gap", { bytes: await png() });
    const frame: OwnedCanvasItem = { id: "shape:art", kind: "frame", x: 30, y: 12, w, h, rotation: 0, opacity: 1, fill: "#fff", strokeWidth: 0 };
    const image: OwnedCanvasItem = { ...frame, frameId: frame.id, kind: "image", id: "shape:gap", url: "/fixture/gap" };
    const full = { ...emptyOwnedDocument(), items: [
      frame, image, { ...image, id: "shape:full", url: "/fixture/full" },
    ] };
    const check = page.getByRole("button", { name: "检查满版边缘" });
    await run(full, frame.id, 5);
    const beforeCheck = [...reads];
    await check.click();
    await edges.getByText("右侧整列（128 px）全透明，可能露出底板。").waitFor();
    await page.getByLabel("选择测量图片").selectOption("shape:full");
    expect(await edges.textContent()).not.toContain("全透明");
    await check.click();
    await edges.getByText("外沿未发现全透明的整行或整列。").waitFor();
    expect(reads).toEqual(beforeCheck);
    expect(await page.evaluate(() => (window as any).doc)).toEqual(full);
    await run({ ...full, items: [frame, { ...image, flipX: true }] }, frame.id, 6);
    expect(await edges.textContent()).not.toContain("全透明");
    await check.click();
    await edges.getByText("左侧整列（128 px）全透明，可能露出底板。").waitFor();
    expect(issues).toEqual([]);
  } finally { await browser.close(); }
}, 30_000);

function linkedPosters(): OwnedCanvasDocument {
  const doc = emptyOwnedDocument();
  const frame: OwnedCanvasItem = { id: "shape:main", kind: "frame", x: 0, y: 0, w: 1080, h: 1080, rotation: 0, opacity: 1, locked: false };
  const title: OwnedCanvasItem = { ...frame, kind: "text", id: "shape:one", text: "让午后慢下来", w: 300, h: 80, frameId: frame.id };
  const image: OwnedCanvasItem = { ...frame, kind: "image", id: "shape:photo", frameId: frame.id, assetId:"product", assetSha256: "a".repeat(64) };
  const variant = { ...frame, id: "shape:child", x: 1200 };
  const copy = { ...title, frameId: variant.id, id: "shape:two", x: 1200 };
  doc.items = [frame, image, title, variant, { ...image, frameId: variant.id, id: "shape:other", x: 1200 }, copy];
  doc.source.novartCanvasVariants = {version: 1, frames:[{
    master: frame.id, frame: variant.id, size: "square", texts: [{from: title.id, to: copy.id, baseline: "0".repeat(64)}],
  }]};
  return doc;
}

it("finds the set from a channel and checks live copy, clipping, asset identity and size", () => {
  const doc = linkedPosters();
  const audit = () => checkProofSet(doc, "shape:child");
  expect(audit().map(row => [row.id, row.issues])).toEqual([["shape:main", []], ["shape:child", []]]);
  doc.items[3].w = 960;
  doc.items[4].assetSha256 = "b".repeat(64);
  Object.assign(doc.items[5], {x: 2100, text: "午后慢下来"});
  expect(audit()[1].issues).toEqual(["尺寸有变", "文字超出画框", "文案与母稿有差异", "用图与母稿有差异"]);
  expect(audit()[0].issues).toEqual([]);
});

it("never treats a hidden frame as matching or a deleted text link as still present", () => {
  const doc = linkedPosters();
  doc.items[3].hidden = true;
  expect(checkProofSet(doc,"shape:main")[1].issues).toEqual(["画框不可见"]);
  doc.items[3].hidden = false;
  doc.items[5].id = "shape:replacement";
  expect(checkProofSet(doc,"shape:child")[1].issues).toEqual(["文案与母稿有差异"]);
  doc.items = doc.items.filter(i=>i.id !== "shape:main");
  expect(checkProofSet(doc,"shape:child")).toEqual([]);
});
