// Synthetic DSH responses only. Block socket access before loading the shipped sidecar.
import { Socket, Server } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname } from "node:path";
import assert from "node:assert/strict";

const blocked = () => { throw Error("Offline test forbids network access"); };
Socket.prototype.connect = Server.prototype.listen = blocked;
syncBuiltinESMExports();

const arm = basename(dirname(process.env.DSH_HOME));
const skills = ["design-research", "brand-poster"].map(name => ["skill", {name}]);
const tools = [["read_reference", {ref:"R-test"}], ["prepare_generation", {}]];
const answers = {
  seed: [skills, "seeded"],
  recover: [tools, skills, tools, "continued"],
  stop: [tools, "stopped"],
  invalid: [[["read_skill_reference", {skill:"brand-poster", scene:"../invalid"}]]],
}[arm];
assert(answers);
let step = 0;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  assert.equal(req.url, "http://127.0.0.1:1/v1/chat/completions");
  const body = await req.json();
  assert(body.stream);
  if (arm === "seed" && step === 0) {
    // Check the actual model request after DSH compiles nested parameter descriptions.
    const tool = name => body.tools.find(t => t.function?.name === name).function;
    assert.match(tool("query_objects").description, /absolute angles in degrees/);
    const preview = tool("preview_objects");
    assert.match(preview.description, /goal_mismatch.*no_change/);
    assert.match(preview.description, /designer approval.*Never claim/);
    const item = preview.parameters.properties.operations.items;
    assert.equal(item.additionalProperties, false);
    assert.deepEqual(item.required.slice().sort(), ["action","id"]);
    const p = item.properties;
    assert.match(p.degrees.description, /absolute final angle.*0 for upright.*-15 ends at -15°/);
    for (const axis of [p.dx, p.dy]) assert.match(axis.description, /move: relative/);
    for (const length of [p.width, p.height]) assert.match(length.description, /resize.*absolute final/);
    for (const ratio of [p.left, p.top, p.width]) assert.match(ratio.description, /frame-layout.*fraction of frame/);
  }
  if (step === 1 && (arm === "recover" || arm === "stop")) {
    const results = body.messages.filter(m => m.role === "tool").slice(-2).map(m => JSON.parse(m.content));
    assert.deepEqual(results[0].loadOneOf, ["design-research"]);
    assert(results[1].loadOneOf.includes("brand-poster"));
    for (const r of results) {
      assert(r.status === "denied" && r.code === "skill_required" && r.recoverable === true);
      assert(!("target" in r || "mayPropose" in r));
    }
    if (arm === "stop") assert.equal(body.tool_choice, "none");
  }
  const item = answers[step++];
  assert(item, "unexpected model turn");
  const calls = Array.isArray(item);
  const answer = calls ? {
    tool_calls:item.map(([name, args], index) => ({
      index, id:"call_" + arm + "_" + step + "_" + index, type:"function",
      function:{name, arguments:JSON.stringify(args)},
    })),
  } : {content:JSON.stringify({recommendation:item})};
  const event = (delta, finish_reason) => "data: " + JSON.stringify({
    id:"offline-" + step, model:"synthetic", object:"chat.completion.chunk", created:1,
    choices:[{index:0, delta, finish_reason}],
  }) + "\n\n";
  return new Response(event({role:"assistant", ...answer}, null) +
    event({}, calls ? "tool_calls" : "stop") + "data: [DONE]\n\n",
  {status:200, headers:{"Content-Type":"text/event-stream"}});
};
await import("../sidecar.mjs");
