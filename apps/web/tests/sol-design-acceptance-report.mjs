// Offline evidence accounting only. The operator links existing records, never triggers a provider.
// Fee amounts are integer micros in the stated currency. Null means unknown, including on missing invoices.
import assert from "node:assert/strict";

export const weights = { product: 25, commercial: 20, composition: 15, typography: 15, brand: 10, originality: 10, delivery: 5 };
export const vetoes = ["商品主体错误", "品牌标识错误", "虚构卖点", "关键文案错误", "严重遮挡", "未经批准修改原稿"];
const timingKeys = ["queueMs", "modelMs", "canvasMs", "exportMs", "humanMs", "elapsedMs"];
const blank = names => Object.fromEntries(names.map(key => [key, null]));
const ref = value => typeof value === "string" && value.trim().length > 0;
const measured = n => Number.isSafeInteger(n) && n >= 0;
const stage = () => ({ kind: null, state: "unrun", ref: null });
export function emptyEvidence() {
  return {
    model: stage(), tool: stage(), design: { ...stage(), scores: blank(Object.keys(weights)), veto: [], checks: [], outputSha256: null },
    confirmation: stage(), signoff: { ...stage(), actor: null, outputSha256: null, adopted: null }, timing: blank(timingKeys),
    // Keep SolVisualExecutionReceipt fields intact. Add invoice separately per request.
    requests: [],
  };
}
function result(stage, kinds) {
  if (["fail", "cancelled", "unrun"].includes(stage.state)) return stage.state;
  return stage.state === "pass" && kinds.includes(stage.kind) && ref(stage.ref) ? "pass" : "unknown";
}
function score(row) {
  const { design, review } = row;
  if (design.veto.length || design.checks.includes(false)) return { state: "fail", score: null };
  const state = result(design, ["agent", "human"]);
  if (state !== "pass") return { state, score: null };
  if (!review.length || review.length !== design.checks.length || !design.checks.every(x => x === true) ||
    !Object.keys(weights).every(k => Number.isFinite(design.scores[k]) && design.scores[k] >= 0 && design.scores[k] <= 100) ||
    !design.outputSha256?.match(/^[a-f0-9]{64}$/)) return { state: "unknown", score: null };
  return { state, score: Math.round(Object.entries(weights).reduce((n,[key,w]) => n + w * design.scores[key], 0)) / 100 };
}

function costs(rows) {
  const requests = rows.flatMap(r => r.requests);
  const missingReceipts = rows.filter(r => r.model.kind === "provider" && !r.requests.length).map(r => r.id);
  const confirmedMicros = new Map();
  let reserved = 0, gatewayLinked = 0, invoiced = 0;
  const pending = [];
  for (const request of requests) {
    const { requestId, provider, invoice } = request;
    if (request.localReservation === "reserved") reserved++;
    if (provider?.requestId === requestId && ref(provider.gatewayRequestId)) gatewayLinked++;
    assert(!provider || provider.requestId === requestId, "mismatched provider receipt");
    if (invoice?.requestId === requestId && ref(invoice.ref) && measured(invoice.micros) &&
      /^[A-Z]{3}$/.test(invoice.currency)) {
      const sum = (confirmedMicros.get(invoice.currency) ?? 0) + invoice.micros;
      assert(measured(sum));
      confirmedMicros.set(invoice.currency, sum);
      invoiced++;
    }
    if (!["not_sent", "provider_rejected", "response_parse_failed", "result_unqualified", "valid"].includes(request.state)) pending.push(requestId);
  }
  return { requests: requests.length, reserved, gatewayLinked, invoiced, pending, missingReceipts,
    confirmedMicros: invoiced ? Object.fromEntries(confirmedMicros) : null, unverified: requests.length - invoiced };
}

function timing(rows) {
  return Object.fromEntries(timingKeys.map(key => {
    const values = rows.map(row => row.timing[key]).filter(measured);
    const total = values.reduce((a,b) => a+b, 0);
    return [key, { measured: values.length, total: values.length ? total : null }];
  }));
}

export function summarize(ledger) {
  const { regression, simulation, formal, candidate, environment } = ledger;
  assert(/^[0-9a-f]{40}$/.test(candidate));
  assert.deepEqual(regression.map(r => r.id), Array.from({ length: 6 }, (_, i) => "m8-" + (i+1)));
  assert.deepEqual(simulation.map(r => r.id), Array.from({ length: 10 }, (_, i) => "s" + String(i+1).padStart(2,"0")));
  assert(formal.length <= 10);
  for (const [i,r] of formal.entries()) {
    assert(r.sequence === i + 1 && ref(r.id) && ref(r.brief) && ref(r.intakeRef), "formal intake evidence required");
    assert(Number.isFinite(Date.parse(r.startedAt)) && (!i || Date.parse(formal[i-1].startedAt) <= Date.parse(r.startedAt)), "out of order");
    assert(["started", "completed", "cancelled", "failed", "unknown"].includes(r.outcome), "formal status required");
    assert(r.tool.kind !== "preset" && r.model.kind !== "stub", "simulation is not a formal order");
  }
  const all = [...regression, ...simulation, ...formal];
  assert.equal(new Set(all.map(r => r.id)).size, all.length, "duplicate case");
  const requestIds = all.flatMap(r => r.requests.map(q => q.requestId));
  assert(requestIds.every(ref) && new Set(requestIds).size === requestIds.length, "duplicate or missing request ID");
  function group(rows, isFormal = false) {
    const cases = rows.map(row => {
      const quality = score(row);
      const signed = result(row.signoff, ["human"]);
      const signoff = signed === "pass" && (!isFormal || row.outcome !== "completed" || !ref(row.signoff.actor) ||
        !/^[a-f0-9]{64}$/.test(row.signoff.outputSha256) || row.design.outputSha256 !== row.signoff.outputSha256) ? "unknown" : signed;
      const verdict = result(row.model, ["provider"]);
      const model = verdict === "pass" && (!row.requests.some(q => q.state === "valid") ||
        costs([row]).pending.length) ? "unknown" : verdict;
      const tool = result(row.tool, ["preset", "live"]);
      const adopted = signoff === "pass" && row.signoff.adopted === true;
      return { id: row.id, outcome: row.outcome, model, tool, toolKind: row.tool.kind, quality, reviewer: row.design.kind,
        confirmation: result(row.confirmation, ["human"]), signoff, adopted };
    });
    return { cases, timing: timing(rows), costs: costs(rows) };
  }
  const business = group(formal, true);
  const adopted = formal.filter((_,i) => business.cases[i].adopted);
  return { candidate, environment, regression: group(regression), simulation: group(simulation),
    formal: { ...business, started: formal.length, target: 10, adopted: adopted.length,
      adoptionRate: formal.length ? adopted.length / formal.length : null,
      adoptedOrders: adopted.map(r => ({ id: r.id, timing: timing([r]), costs: costs([r]) })) } };
}
