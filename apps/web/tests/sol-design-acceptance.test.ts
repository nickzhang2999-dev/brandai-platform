import { describe, expect, it } from "vitest";
import { emptyEvidence, summarize, weights } from "./sol-design-acceptance-report.mjs";

const row = (id: string) => ({ id, review: ["check"], ...emptyEvidence() });
const formal = (sequence: number) => ({
  ...row("order-" + sequence), intakeRef: "intake-" + sequence, brief: "test", outcome: "completed",
  sequence, startedAt: "2026-12-12T00:00:0" + sequence + "Z",
});
const input = () => ({
  candidate: "1".repeat(40), environment: "local",
  regression: Array.from({ length: 6 }, (_, i) => row("m8-" + (i+1))),
  simulation: Array.from({ length: 10 }, (_, i) => row("s" + String(i+1).padStart(2,"0"))),
  formal: [] as ReturnType<typeof formal>[],
});
const evidence = (kind: string) => ({ kind, state: "pass", ref: "fixture" });
const outputSha256 = "a".repeat(64);

describe("offline design evidence", () => {
  it("keeps execution, unknown provider result, agent opinion, approvals and formal adoption separate", () => {
    const ledger = input(), sample = ledger.simulation[0]!;
    Object.assign(sample, { model: evidence("provider"), tool: evidence("preset"),
      requests: [{ requestId: "one", state: "unknown", localReservation: "reserved",
        provider: { requestId: "one", gatewayRequestId: "gw1", usage: { totalTokens: 500 } } }],
      confirmation: evidence("automation"), signoff: { ...evidence("agent"), adopted: true } });
    const report = summarize(ledger);
    expect(report.simulation.cases[0]).toMatchObject({ model: "unknown", tool: "pass", confirmation: "unknown", adopted: false });
    expect(report.simulation.costs).toMatchObject({ reserved: 1, gatewayLinked: 1, confirmedMicros: null, pending: ["one"] });
    expect(report.simulation.timing.humanMs.total).toBeNull();
    expect(report.formal.adoptionRate).toBeNull();
  });
  it("scores only reviewed outputs with all checks, and a veto overrides any score", () => {
    const ledger = input(), design = ledger.simulation[0]!.design;
    Object.assign(design, evidence("agent"), { outputSha256, scores: { ...Object.fromEntries(Object.keys(weights).map(k => [k,100])), product: 0 } });
    const score = () => summarize(ledger).simulation.cases[0].quality;
    expect(score().state).toBe("unknown");
    design.checks = [true];
    expect(score().score).toBe(75);
    design.veto = ["商品主体错误"];
    expect(score()).toEqual({ state: "fail", score: null });
  });
  it("keeps cancelled and failed orders in the denominator and links invoices by exact request", () => {
    const ledger = input();
    const order = formal(1);
    order.design.outputSha256 = outputSha256;
    order.signoff = { ...evidence("human"), actor: "designer", adopted: true, outputSha256 };
    order.timing.humanMs = 400;
    order.requests = [{ requestId: "paid", state: "valid", invoice: { requestId: "paid", ref: "bill", currency: "CNY", micros: 70 } }];
    ledger.formal = [order, { ...formal(2), outcome: "cancelled" }, { ...formal(3), outcome: "failed" }];
    const report = summarize(ledger).formal;
    expect(report.adoptionRate).toBe(1/3);
    expect(report.adoptedOrders[0].timing.humanMs.total).toBe(400);
    expect(report.costs.confirmedMicros).toEqual({ CNY: 70 });
    order.signoff.outputSha256 = "b".repeat(64);
    expect(summarize(ledger).formal.adopted).toBe(0);
    ledger.formal[2]!.requests = order.requests;
    expect(() => summarize(ledger)).toThrow(/duplicate/);
  });
  it("rejects reordered formal intake and reuse of a preset case", () => {
    const ledger = input();
    ledger.formal = [formal(2), formal(1)];
    expect(() => summarize(ledger)).toThrow(/intake/);
    ledger.formal = [{ ...formal(1), tool: evidence("preset") }];
    expect(() => summarize(ledger)).toThrow(/simulation/);
  });
});
