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
async function run(arm, callBudget) {
  const home = join(root, arm), resume = arm !== "seed";
  if (resume) await cp(join(root, "seed", sessionId), join(home, sessionId), {recursive:true});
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
  let final, refs = 0, stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.on("error", () => {}); // the invalid request intentionally terminates Rust
  send({sessionId, resume, callBudget, streamEvidence:true, prompt:arm,
    facts:{product:"fixture", brand:"fixture", access:"suggest", canvas:{}, referencePlanning:true}});
  for await (const line of createInterface({input:child.stdout})) {
    const frame = JSON.parse(line);
    if (frame.op === "evidence") {
      if (frame.item.kind === "tool_start") assert.deepEqual(Object.keys(frame.item).sort(), ["kind","seq","tool"]);
      events.push(frame.item);
      send(true);
    } else if (frame.op === "read_reference") {
      refs++;
      send({status:"ok", ref:"R-test"});
    } else final = frame;
  }
  const [code] = await done;
  assert.equal(code, arm === "invalid" ? 1 : 0, stderr.slice(-256));
  assert.equal(refs, arm === "recover" ? 1 : 0);
  if (arm === "invalid") {
    assert.match(stderr, /scene outside the loaded skill/);
    assert.equal(events.at(-1).kind, "tool_start");
    assert.equal(events.at(-1).tool, "read_skill_reference");
    return;
  }
  assert.equal(final.providerCalls, callBudget);
  assert.equal(events.filter(e => e.kind === "model_dispatch").length, callBudget);
  const results = events.filter(e => e.kind === "tool_result");
  assert.deepEqual(events.filter(e => e.kind === "tool_start").map(e => e.tool), results.map(e => e.tool));
  if (resume) {
    assert.deepEqual(results.slice(0, 2).map(e => [e.tool, e.outcome, e.error]),
      [["read_reference", "denied", false], ["prepare_generation", "denied", false]]);
    const reads = final.reads.filter(r => r.source === "agent").map(r => r.name);
    assert.deepEqual(reads, arm === "recover" ? ["read_reference", "prepare_generation"] : []);
  }
  assert.deepEqual(final.skills.sort(), arm === "stop" ? [] : ["brand-poster", "design-research"]);
}
await run("seed", 2);
await run("recover", 4);
await run("stop", 2);
await run("invalid", 2);
console.log("PASS: resumed DSH requires this turn's skills, respects final-call budget and records failed tool start");
