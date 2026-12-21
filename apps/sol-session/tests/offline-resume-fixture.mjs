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
const preview = ["preview_objects", {operations:[{id:"shape:fixture",action:"rotate",degrees:0}]}];
const query = ["query_objects", {mode:"read",id:"shape:fixture"}];
const revision = [["skill",{name:"targeted-revision"}]];
const wrong = ["preview_objects", {operations:[{id:"shape:fixture",action:"rotate",degrees:-15}]}];
const reordered = ["preview_objects", {operations:[{degrees:-15,action:"rotate",id:"shape:fixture"}]}];
const page = (id,textOffset) => [["query_objects", {mode:"read",id,textOffset}]];
const other = ["query_objects", {mode:"read",id:"shape:other"}];
const clarification = {question:"对象未改动。请选择允许编辑的目标。"};
const proposed = {recommendation:"等待确认",previewId:"cd0c6000-722d-48b4-9045-78c46206374b"};
const proposal = {primarySkill:"brand-poster",design:{items:[
  {title:"展陈",direction:"器物与倒影构成中轴。",ratio:"1:1"},
  {title:"近景",direction:"釉面纹理与远景山形呼应。",ratio:"16:9"},
]}};
const answers = {
  seed: [skills, "seeded"],
  recover: [tools, skills, tools, "continued"],
  stop: [tools, "stopped"],
  repeat: [revision, [wrong], [reordered], [wrong], [wrong], [wrong], [wrong], clarification],
  ignoreFinal: [revision, [wrong], [reordered], [wrong], [preview]],
  page: [revision, page("shape:fixture",0), page("shape:fixture",0), page("shape:fixture",128),
    page("shape:fixture",128), page("shape:other",128), page("shape:other",128), clarification],
  prerequisite: [tools, tools, skills, tools, "continued"],
  mixed: [revision, [wrong], [wrong], [wrong,query], [wrong], [wrong], [preview], proposed],
  correct: [revision, [wrong,wrong], [wrong,wrong], [["preview_objects",{operations:[
    {id:"shape:other",action:"rotate",degrees:-15}]}]], [wrong], [preview], proposed],
  uncertain: [revision, [query], [query], [query], [query], "read unavailable"],
  cycle: [revision, [query], [other], [query], [other], [query], [other], clarification],
  changed: [revision, [query], [other], [query], [other], [preview], proposed],
  freshPage: [revision, [query], [other], [query], page("shape:other",1024), [preview], proposed],
  mixedLookup: [revision, [query], [other], [query], [other,preview], [query], proposed],
  canvas: [[["skill",{name:"targeted-revision"}]], [query], [preview],
    {primarySkill:"targeted-revision",recommendation:"扶正预演，等待确认。",previewId:"cd0c6000-722d-48b4-9045-78c46206374b"}],
  proposal: [[["skill",{name:"brand-poster"}]], [query, preview], proposal],
  invalid: [[["read_skill_reference", {skill:"brand-poster", scene:"../invalid"}]]],
}[arm];
assert(answers);
let step = 0;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  assert.equal(req.url, "http://127.0.0.1:1/v1/chat/completions");
  const body = await req.json();
  assert(body.stream);
  const tool = name => body.tools.find(t => t.function?.name === name).function;
  if (arm === "proposal" && step === 0) {
    assert.match(tool("query_objects").description, /不开放对象查询.*observe_canvas/);
    assert.match(tool("preview_objects").description, /不开放对象预演.*design\.items/);
  }
  if (arm === "proposal" && step === 1) {
    const brandPoster = body.messages.at(-1).content;
    assert.match(brandPoster, /"design":\{"items":/);
    assert.match(brandPoster, /"ref".*"imageId".*"claimId".*"application"/);
  }
  if (arm === "proposal" && step === 2) {
    const results = body.messages.filter(m => m.role === "tool").slice(-2).map(m => JSON.parse(m.content));
    assert.match(results[0].next, /observe_canvas/);
    assert.match(results[1].next, /design\.items/);
    for (const r of results) {
      assert(r.status === "denied" && r.code === "access_denied" && r.recoverable === false);
      assert(!("target" in r || "loadOneOf" in r || "previewId" in r));
    }
    assert.equal(body.tool_choice, "none");
  }
  if (arm === "canvas" && step === 0) {
    // Check the actual model request after DSH compiles nested parameter descriptions.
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
  if (arm === "canvas" && step === 3) {
    const receipt = JSON.parse(body.messages.at(-1).content);
    assert.equal(receipt.previewId, answers[step].previewId);
    assert.equal(receipt.approvalRequired, true);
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
  if ((arm === "repeat" || arm === "ignoreFinal") && step >= 2) {
    const outcome = JSON.parse(body.messages.at(-1).content);
    assert.equal(outcome.status, "goal_mismatch");
    assert.equal("repeatAdvice" in outcome, step >= 3);
    assert.equal(body.tool_choice === "none", step === 4);
  }
  if (["cycle","changed","freshPage"].includes(arm) && step === 5 &&
      (arm !== "cycle" || body.tool_choice === "none")) {
    const replies = body.messages.filter(m=>m.role==="tool").slice(-4).map(m=>JSON.parse(m.content));
    assert.deepEqual(replies.map(r=>"repeatAdvice" in r),[false,false,true,arm==="cycle"]);
    assert.equal(body.tool_choice === "none", arm === "cycle");
  }
  if (arm === "mixedLookup" && step === 6) {
    assert(!("repeatAdvice" in JSON.parse(body.messages.at(-1).content)));
  }
  const item = ["repeat","cycle"].includes(arm) && body.tool_choice === "none" ? clarification : answers[step];
  step++;
  assert(item, "unexpected model turn");
  const calls = Array.isArray(item);
  const answer = calls ? {
    tool_calls:item.map(([name, args], index) => ({
      index, id:"call_" + arm + "_" + step + "_" + index, type:"function",
      function:{name, arguments:JSON.stringify(args)},
    })),
  } : {content:JSON.stringify(typeof item === "string" ? {recommendation:item} : item)};
  const event = (delta, finish_reason) => "data: " + JSON.stringify({
    id:"offline-" + step, model:"synthetic", object:"chat.completion.chunk", created:1,
    choices:[{index:0, delta, finish_reason}],
  }) + "\n\n";
  return new Response(event({role:"assistant", ...answer}, null) +
    event({}, calls ? "tool_calls" : "stop") + "data: [DONE]\n\n",
  {status:200, headers:{"Content-Type":"text/event-stream"}});
};
await import("../sidecar.mjs");
