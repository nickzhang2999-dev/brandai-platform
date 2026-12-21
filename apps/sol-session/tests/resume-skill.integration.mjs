// Run with node tests/resume-skill.integration.mjs <compiled Rust executable> <DSH module root> <new test directory>.
// Uses a fresh synthetic session and the installed SDK. No provider, service account or database.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, cp } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

assert.equal(process.argv.length, 5, "Expected BINARY SDK_ROOT NEW_DIRECTORY");
const [exe, sdk, root] = process.argv.slice(2).map(p => resolve(p));
await mkdir(root);
const sessionId = randomBytes(32).toString("hex");
async function run(arm, callBudget, expectedCalls=callBudget) {
  const home = join(root, arm), resume = arm !== "seed";
  const lookup = ["cycle","changed","freshPage","mixedLookup"].includes(arm);
  const editing = lookup || ["canvas","repeat","ignoreFinal","mixed","correct","uncertain","page"].includes(arm);
  const recover = arm === "recover" || arm === "prerequisite";
  const source = arm === "proposal" ? "canvas" : "seed";
  if (resume) await cp(join(root, source, sessionId), join(home, sessionId), {recursive:true});
  const child = spawn(exe, [], {
    cwd:root, windowsHide:true, timeout:15000,
    env:{
      SYSTEMROOT:process.env.SYSTEMROOT, WINDIR:process.env.WINDIR,
      SOL_DSH_HOME:home, SOL_DSH_NODE:process.execPath, SOL_DSH_MODULE_ROOT:sdk,
      SOL_DSH_SIDECAR:fileURLToPath(new URL("./offline-resume-fixture.mjs", import.meta.url)),
      SOL_DSH_MODEL:"deepseek-v4.1-flash", SOL_DSH_MODEL_URL:"http://127.0.0.1:1/v1",
    },
  });
  const done = once(child, "close");
  const send = value => child.stdin.write(JSON.stringify(value) + "\n");
  const events = [];
  let final, refs = 0, stderr = "", previews = 0, reads = 0;
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.on("error", () => {}); // the invalid request intentionally terminates Rust
  send({sessionId, resume, callBudget, streamEvidence:true, prompt:arm,
    facts:{product:"fixture", brand:"fixture", access:editing ? "prepare-edit" : "suggest",
      objectQuery:editing, objectPreview:editing, canvas:{}, referencePlanning:true}});
  for await (const line of createInterface({input:child.stdout})) {
    const frame = JSON.parse(line);
    if (frame.op === "evidence") {
      if (frame.item.kind === "tool_start") assert.deepEqual(Object.keys(frame.item).sort(), ["kind","seq","tool"]);
      events.push(frame.item);
      send(true);
    } else if (frame.op === "read_reference") {
      refs++;
      send({status:"ok", ref:"R-test"});
    } else if (frame.op === "query_objects" || frame.op === "preview_objects") {
      assert(editing, "denied object call reached the host");
      if (frame.op === "preview_objects") previews++;
      if (arm === "page") {
        send({status:"invalid_query"});
        continue;
      }
      if (arm === "uncertain") {
        send({status:"unavailable"});
        continue;
      }
      if (frame.op === "preview_objects" && frame.args.operations[0].degrees !== 0) {
        send({status:"goal_mismatch",ok:false,field:"degrees",expected:0,actual:-15});
        continue;
      }
      if (frame.op === "query_objects") reads++;
      send(frame.op === "query_objects"
        ? {status:"ok",id:frame.args.id,degrees:arm === "changed" && reads === 4 ? 20 : 15}
        : {status:"ok",approvalRequired:true,previewId:"cd0c6000-722d-48b4-9045-78c46206374b"});
    } else final = frame;
  }
  const [code] = await done;
  assert.equal(code, arm === "invalid" || arm === "ignoreFinal" ? 1 : 0, stderr.slice(-256));
  assert.equal(refs, recover ? 1 : 0);
  if (arm === "invalid") {
    assert.match(stderr, /scene outside the loaded skill/);
    assert.equal(events.at(-1).kind, "tool_start");
    assert.equal(events.at(-1).tool, "read_skill_reference");
    return;
  }
  const dispatch = events.filter(e => e.kind === "model_dispatch");
  assert.equal(dispatch.length, expectedCalls, arm);
  const responses = events.filter(e=>e.kind==="model_response");
  const request = ({clientRequestId,call,purpose})=>({clientRequestId,call,purpose});
  assert.deepEqual(responses.map(request),dispatch.map(request));
  if (arm === "ignoreFinal") {
    assert.equal(previews, 3, "a tool escaped the final-output guard");
    assert.equal(dispatch.at(-1).purpose, "final_output");
    assert.equal(events.some(e=>e.kind==="answer_received"), false);
    assert.match(stderr, /model turn budget exhausted/);
    return;
  }
  assert.equal(final.providerCalls, expectedCalls, arm);
  const results = events.filter(e => e.kind === "tool_result");
  assert.deepEqual(events.filter(e => e.kind === "tool_start").map(e => e.tool), results.map(e => e.tool));
  if (editing && arm !== "canvas") {
    const outcomes = results.slice(1).map(e=>e.outcome);
    const failures = n=>Array(n).fill("goal_mismatch");
    if (arm === "repeat") {
      assert.deepEqual(outcomes, failures(3));
      assert.deepEqual(JSON.parse(final.text), {question:"对象未改动。请选择允许编辑的目标。"});
    } else if (arm === "page") {
      assert.deepEqual(outcomes, Array(6).fill("invalid_query"));
    } else if (arm === "uncertain") {
      assert.deepEqual(outcomes, Array(4).fill("unavailable"));
    } else if (lookup) {
      assert.equal(reads,arm === "mixedLookup" ? 5 : 4);
      assert.equal(previews,arm === "cycle" ? 0 : 1);
      assert.deepEqual(outcomes,Array(reads+previews).fill("ok"));
      if (arm === "cycle") assert.ok(JSON.parse(final.text).question);
      else assert.equal(JSON.parse(final.text).previewId, "cd0c6000-722d-48b4-9045-78c46206374b");
    } else {
      assert.deepEqual(outcomes, arm === "mixed" ? [...failures(3),"ok",...failures(2),"ok"] : [...failures(6),"ok"]);
      assert.equal(JSON.parse(final.text).previewId, "cd0c6000-722d-48b4-9045-78c46206374b");
    }
    const forced=dispatch.filter(e=>e.purpose==="final_output");
    assert.deepEqual(forced.map(e=>e.call), arm==="repeat" || arm==="cycle" || expectedCalls===callBudget ? [expectedCalls] : []);
    return;
  }
  if (arm === "proposal" || arm === "canvas") {
    const allowed = arm === "canvas", outcome = allowed ? "ok" : "denied";
    assert.deepEqual(results.slice(1).map(e => [e.tool, e.outcome, e.error]),
      [["query_objects", outcome, false], ["preview_objects", outcome, false]]);
    assert.deepEqual(final.reads.filter(r => r.source === "agent").map(r => r.name),
      allowed ? ["query_objects", "preview_objects"] : []);
    assert.deepEqual(final.skills, [allowed ? "targeted-revision" : "brand-poster"]);
    if (!allowed) assert.deepEqual(JSON.parse(final.text).design.items.map(item => item.ratio), ["1:1","16:9"]);
    return;
  }
  if (resume) {
    assert.deepEqual(results.slice(0, 2).map(e => [e.tool, e.outcome, e.error]),
      [["read_reference", "denied", false], ["prepare_generation", "denied", false]]);
    const reads = final.reads.filter(r => r.source === "agent").map(r => r.name);
    assert.deepEqual(reads, recover ? ["read_reference", "prepare_generation"] : []);
  }
  assert.deepEqual(final.skills.sort(), arm === "stop" ? [] : ["brand-poster", "design-research"]);
}
await run("seed", 2);
await run("recover", 4);
await run("stop", 2);
await run("invalid", 2);
await run("canvas", 4);
await run("proposal", 3);
await run("repeat", 8, 5);
await run("ignoreFinal", 8, 5);
await run("mixed", 8);
await run("correct", 8, 7);
await run("uncertain", 8, 6);
await run("page", 8);
await run("prerequisite", 8, 5);
await run("cycle", 8, 6);
await run("changed", 8, 7);
await run("freshPage", 8, 7);
await run("mixedLookup", 8, 7);
console.log("PASS: resumed DSH checks scope, stops repeated failures and lookup cycles, and preserves changed results, paging and parallel progress");
