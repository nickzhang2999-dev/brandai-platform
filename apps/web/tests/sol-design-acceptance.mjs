// cd apps/web
// node --import tsx tests/sol-design-acceptance.mjs run <full-SHA> <new-dir> [sealed-brief.json]
// node --import tsx tests/sol-design-acceptance.mjs report <dir>/ledger.json
// No provider, API, DB, approval or retry path. Inputs and all receipts stay local.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import { parseOwnedDocument, serializeOwnedDocument } from "../src/lib/owned-canvas-model.ts";
import { OwnedCanvasHistory } from "../src/lib/owned-canvas-engine/history.ts";
import { renderOwnedReviewSvg, selectOwnedExportScene } from "../src/lib/owned-canvas-export.ts";
import { previewSolObjects, querySolObjects, solObjectReadback } from "../src/lib/sol-object-harness.ts";
import { blindHash, orders } from "./sol-design-acceptance-cases.mjs";
import { makeAssets, createScene, hash } from "./sol-design-acceptance-scene.mjs";
import { emptyEvidence, summarize } from "./sol-design-acceptance-report.mjs";

const json = value => JSON.stringify(value, null, 2) + "\n";
const id = key => "shape:" + key;
const ms = start => Math.round(performance.now() - start);
const reopen = doc => {
  const saved = serializeOwnedDocument(doc);
  const parsed = parseOwnedDocument(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(parsed.warnings, []);
  return parsed;
};

function fixedSix() {
  const source = new URL("../../../docs/deepflare-2.0/logs/2026-12-10-sol-m9-design-harness.md", import.meta.url);
  const rows = [...readFileSync(source, "utf8").matchAll(/^\| ([1-6]) · (.+?)。(.+?) \| (.+?) \| (.+?) \|\r?$/gm)];
  assert.deepEqual(rows.map(row => row[1]), ["1", "2", "3", "4", "5", "6"]);
  return rows.map(([, n, title, brief, prior, checks]) =>
    ({ id: "m8-" + n, title, brief, prior, review: [checks], ...emptyEvidence() }));
}

async function render(doc, frame, assets) {
  const scope = selectOwnedExportScene(doc, { frameId: frame.id });
  const svg = await renderOwnedReviewSvg(scope, async (item, budget) => {
    const { bytes, sha256 } = assets.get(item.url);
    assert.equal(sha256, item.assetSha256);
    assert(bytes.length <= budget);
    const { width: w, height: h } = await sharp(bytes).metadata();
    return { data: "data:image/png;base64," + bytes.toString("base64"), bytes: bytes.length, w, h };
  });
  for (const item of doc.items.filter(item => item.frameId === frame.id)) {
    if (item.kind === "text") assert.equal(svg.includes(">" + item.text + "</tspan>"), !item.hidden, item.id);
    if (item.kind === "image") {
      const asset = assets.get(item.url);
      assert.equal(asset.sha256, item.assetSha256);
      assert(svg.includes(asset.bytes.toString("base64")));
    }
  }
  const { data, info } = await sharp(Buffer.from(svg)).png().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [frame.w, frame.h]);
  return { svg, data };
}

async function exercise(order, assets, save, timing) {
  const start = performance.now();
  const original = reopen(createScene(order.panels, assets)), history = new OwnedCanvasHistory();
  const before = serializeOwnedDocument(original);
  const frames = original.items.filter(item => item.kind === "frame");
  const steps = [];
  let scene = original;
  function commit(next, detail) {
    assert(history.record(scene, next));
    scene = reopen(next);
    assert.deepEqual(scene.items, next.items);
    steps.push({ ...detail, items: scene.items });
  }
  function execute(ops) {
    const actions = ops.map(o => ({ ...o, id: id(o.id) }));
    // A proposed target must be discoverable in the correct frame even with duplicate titles.
    for (const action of actions) {
      const obj = querySolObjects(scene, { mode: "read", id: action.id }, []);
      assert(obj.capabilities.includes(action.action));
      const find = querySolObjects(scene, { mode: "find", kind: obj.kind, parentId: obj.frameId,
        ...(obj.kind === "text" ? { text: obj.text } : {}) }, []);
      assert(find.items.some(i => i.id === action.id));
    }
    const preview = previewSolObjects(scene, actions);
    assert(preview.ok, preview.code);
    assert.deepEqual(preview.affected.toSorted(), [...new Set(actions.map(action => action.id))].sort());
    commit(preview.document, { actions, affected: preview.affected });
  }

  const rejected = previewSolObjects(original, [order.ops[0], order.bad].map(o => ({ ...o, id: id(o.id) })));
  assert(!rejected.ok);
  assert.equal(rejected.code, order.failure);
  assert.deepEqual(serializeOwnedDocument(original), before);
  if (order.first) execute(order.first);
  if (order.manual) {
    const items = scene.items.map(i => order.manual[i.id.slice(6)] ? { ...i, text: order.manual[i.id.slice(6)] } : i);
    commit({ ...scene, items }, { simulatedManualEdit: order.manual });
  }
  execute(order.ops);
  const expected = original.items.map(item => ({ ...item, ...order.expected[item.id.slice(6)] }));
  assert.deepEqual(scene.items, expected, "unexpected change after native reopen");
  const readback = solObjectReadback(scene, Object.keys(order.expected).map(id));
  for (const row of readback) {
    const item = expected.find(i => i.id === row.id);
    assert.deepEqual([row.text, row.x, row.y, row.width, row.height, row.opacity],
      [item.text, item.x, item.y, item.w, item.h, item.opacity]);
  }
  for (let i = steps.length - 1; i >= 0; --i) {
    scene = history.undo(scene);
    assert.deepEqual(reopen(scene).items, i ? steps[i-1].items : original.items);
  }
  for (const step of steps) {
    scene = history.redo(scene);
    assert.deepEqual(reopen(scene).items, step.items);
  }
  assert.deepEqual(serializeOwnedDocument(original), before);
  timing.canvasMs = ms(start);
  const exportStart = performance.now();
  const outputs = [];
  for (const frame of frames) {
    const filename = order.id + "-" + frame.id.slice(6);
    const prior = await render(original, frame, assets);
    const { svg, data } = await render(scene, frame, assets);
    const modified = Object.keys(order.expected).some(key => id(key).startsWith(frame.id));
    assert.equal(hash(prior.data) !== hash(data), modified, "render impact: " + frame.id);
    save(filename + ".svg", svg);
    save(filename + ".png", data);
    save(filename + "-before.png", prior.data);
    outputs.push({ filename, width: frame.w, height: frame.h, modified, beforeSha256: hash(prior.data), sha256: hash(data) });
  }
  timing.exportMs = ms(exportStart);
  const receipt = { id: order.id, rejected, steps, readback, outputs, original: before, saved: serializeOwnedDocument(scene) };
  const ref = order.id + ".json";
  save(ref, json(receipt));
  return { kind: "preset", state: "pass", ref, outputs };
}

async function run(candidate, directory, sealed) {
  assert(/^[0-9a-f]{40}$/.test(candidate), "full SHA required");
  let tenth;
  if (sealed) {
    const bytes = readFileSync(sealed);
    assert.equal(hash(bytes), blindHash, "independent brief changed");
    tenth = JSON.parse(bytes);
    assert.equal(tenth.id, "s10");
  }
  const scenarios = [...orders, tenth];
  // The supplied SHA labels the base checkout. Fingerprint the running worktree as it may be uncommitted.
  const sources = ["./sol-design-acceptance.mjs", "./sol-design-acceptance-cases.mjs", "./sol-design-acceptance-scene.mjs",
    "./sol-design-acceptance-report.mjs", "../src/lib/sol-object-harness.ts", "../src/lib/sol-object-frame-impact.ts",
    "../src/lib/owned-canvas-export.ts", "../src/lib/owned-canvas-model.ts", "../src/lib/owned-canvas-operations.ts",
    "../src/lib/owned-canvas-engine/history.ts", "../../../packages/contracts/src/sol-canvas.ts"];
  const sourceHashes = Object.fromEntries(sources.map(name => [name, hash(readFileSync(new URL(name, import.meta.url)))]));
  const ledger = { candidate, environment: "local", source: "preset-native-canvas", blindHash, sourceHashes,
    regression: fixedSix(), simulation: [], formal: [] };
  mkdirSync(directory); // No reusing, overwriting or merging an earlier run.
  const save = (name, data) => writeFileSync(join(directory, name), data, { flag: "wx" });
  const assets = await makeAssets();
  for (const order of scenarios) {
    const row = { id: order?.id ?? "s10", title: order?.title ?? "独立盲题待解封",
      brief: order?.brief ?? null, review: order?.review ?? [], ...emptyEvidence() };
    ledger.simulation.push(row);
    if (!order) continue;
    const start = performance.now();
    try {
      row.tool = await exercise(order, assets, save, row.timing);
    } catch (error) {
      const ref = row.id + "-failure.txt";
      save(ref, String(error.stack ?? error));
      row.tool = { kind: "preset", state: "fail", ref };
      process.exitCode = 1;
    }
    row.timing.elapsedMs = ms(start);
  }
  save("ledger.json", json(ledger));
  return summarize(ledger);
}

const [command, ...args] = process.argv.slice(2);
if (command === "run" && [2, 3].includes(args.length)) console.log(json(await run(...args)));
else if (command === "report" && args.length === 1) console.log(json(summarize(JSON.parse(readFileSync(args[0], "utf8")))));
else throw new Error("run <full-SHA> <new-dir> [sealed-brief.json] | report <ledger.json>");
