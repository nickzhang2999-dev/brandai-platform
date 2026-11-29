import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SolPosterModelInput } from "@brandai/contracts";
import { planSessionBrief, SolSessionReplyError } from "../src/lib/sol-brief-session";

const fixture = vi.hoisted(() => ({ answer: {} as Record<string, unknown> }));
const sessionId = "a".repeat(64);
vi.mock("node:child_process", () => ({
  execFile: (_exe: string, _args: string[], _options: unknown, done: (err: null, stdout: string) => void) => ({
    stdin: {
      on: () => {},
      end: () => done(null, JSON.stringify({
        sessionId, messageId: "research", seq: 1, providerCalls: 2, libraryRevision: "b".repeat(64),
        skills: ["design-research"], reads: [{ name: "get_project_context", source: "agent" }],
        events: [{ seq: 1, kind: "turn/end" }], text: JSON.stringify(fixture.answer), model: "fixture", version: "0.2.1-rc.2",
      })),
    },
  }),
}));

const suggestion = { recommendation: "整理参考的留白手法", editInstruction: null };
const query = { kind: "inspiration", query: "留白", year: null };
beforeEach(() => vi.stubEnv("SOL_DSH_EXECUTABLE", "fixture"));
afterEach(() => vi.unstubAllEnvs());
function plan(referencePlanning: boolean, referenceStyle?: string[]) {
  const facts: SolPosterModelInput = { product: "台灯", brand: "配件", goal: "", audience: "设计师",
    approvedCopy: "", visualRequirements: "", rules: [], referencePlanning, referenceStyle, referenceDate: "2026-11-29" };
  return planSessionBrief(facts, { message: "找留白的参考" }, { id: sessionId, affinity: "test", resume: false, audience: facts.audience }, 5000,
    { canvas: { shapeId: "shape:lamp", assetSha256: "c".repeat(64), name: "台灯", revision: 1 },
      work: [], vision: { versionId: null, checkedHash: null, evidence: [] } }, 8, new AbortController().signal);
}
it.each([{}, { search: null }])("requires a usable query when research needs source discovery", async additional => {
  fixture.answer = { ...suggestion, ...additional };
  await expect(plan(true)).rejects.toBeInstanceOf(SolSessionReplyError);
});
it("returns the validated inspiration query for lookup by the project service", async () => {
  fixture.answer = { ...suggestion, search: query };
  await expect(plan(true)).resolves.toMatchObject({ kind: "review", search: query });
});
it("accepts a recommendation based on the selected source without running discovery again", async () => {
  fixture.answer = suggestion;
  await expect(plan(false, ["留白"])).resolves.toMatchObject({ kind: "review", search: undefined, review: suggestion });
});
it("discards unsolicited discovery when the user selected current project only", async () => {
  fixture.answer = { ...suggestion, search: query };
  await expect(plan(false)).resolves.toMatchObject({ kind: "review", search: undefined });
});
