import { PassThrough, Writable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { planSessionBrief } from "../src/lib/sol-brief-session";
import type { ExecutionJournal } from "../src/lib/sol-execution-evidence";

const native = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: native }));
afterEach(() => { vi.unstubAllEnvs(); native.mockReset(); });

const items = ["投影", "对角线", "负空间"].map(title => ({ title, idea: "保留原风扇轮廓" }));
const corrected = { recommendation: "围绕风扇轮廓展开", directions: { items } };
function run(responses: unknown[], reads = ["get_project_context"], budget = 3) {
  vi.stubEnv("SOL_DSH_EXECUTABLE", "test-session");
  const record = vi.fn<ExecutionJournal["record"]>().mockResolvedValue(undefined);
  const claimRepair = vi.fn<ExecutionJournal["claimRepair"]>().mockResolvedValue(true);
  const frames: { sessionId: string; repairOnly?: boolean; callBudget: number }[] = [];
  native.mockImplementation((_file, _args, _options, done) => {
    const stdout = new PassThrough();
    const stdin = new Writable({ write(chunk, _encoding, next) {
      next();
      if (String(chunk).trim() === "true") return;
      const frame = JSON.parse(String(chunk));
      frames.push(frame);
      const repair = frames.length === 2;
      const calls = repair ? 1 : 2;
      const seq = repair ? 9 : 5;
      const answer = JSON.stringify(responses[frames.length - 1]);
      const evidence = (item: unknown) => stdout.write(JSON.stringify({ op: "evidence", item }) + "\n");
      for (let call = 1; call <= calls; call++) {
        evidence({ kind: "model_dispatch", call });
        evidence({ kind: "model_response", call, status: 200 });
      }
      evidence({ kind: "answer_received", bytes: Buffer.byteLength(answer), seq: seq - 1 });
      stdout.end();
      const receipt = { sessionId: frame.sessionId, messageId: String(seq), seq, providerCalls: calls,
        libraryRevision: "b".repeat(64), skills: repair ? [] : ["design-research"],
        reads: repair ? [] : reads.map(name => ({ name, source: "agent" })), events: [{ seq, kind: "turn/end" }],
        text: answer, model: "protocol", version: "0.2.1-rc.2" };
      setImmediate(() => done(null, JSON.stringify(receipt), ""));
    } });
    return { stdin, stdout, kill: vi.fn() };
  });
  const result = planSessionBrief({ product: "风扇", brand: "试点", goal: "", audience: "", approvedCopy: "",
    visualRequirements: "", rules: [] }, { message: "给我三个创意方向", access: "review" },
    { id: "a".repeat(64), affinity: "test", resume: false, audience: "" }, 5000,
    { canvas: { shapeId: "fan", assetSha256: "c".repeat(64), name: "风扇", revision: 1 },
      work: [], vision: { versionId: null, checkedHash: null, evidence: [] } },
    budget, new AbortController().signal, undefined, undefined, { record, claimRepair });
  return { result, frames, record, claimRepair };
}

it("repairs a bare list of creative directions once within the original turn budget", async () => {
  const { result, frames, record, claimRepair } = run([items, corrected]);
  await expect(result).resolves.toMatchObject({ kind: "review", review: corrected, audit: { providerCalls: 3 } });
  expect(frames).toHaveLength(2);
  expect(frames[1]).toMatchObject({ sessionId: frames[0].sessionId, repairOnly: true, callBudget: 1 });
  expect(claimRepair).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith({ kind: "invalid_output", detail: expect.stringContaining("JSON 对象") }, false);
});

it("still requires the original tool evidence after repairing the output shape", async () => {
  const { result, frames } = run([items, corrected], []);
  await expect(result).rejects.toThrow("缺少必要的资料读取");
  expect(frames).toHaveLength(2);
});

it("preserves a substantive creative direction longer than 400 characters", async () => {
  const longIdea = "用逐层折叠的窗影表现气流方向，保留商品轮廓。".repeat(25);
  expect(longIdea.length).toBeGreaterThan(400);
  const answer = { ...corrected, directions: { items: [{ ...items[0], idea: longIdea }, ...items.slice(1)] } };
  const { result, frames, claimRepair } = run([answer]);
  await expect(result).resolves.toMatchObject({ kind: "review", review: answer });
  expect(frames).toHaveLength(1);
  expect(claimRepair).not.toHaveBeenCalled();
});

it("keeps undeclared skill names outside the output repair path", async () => {
  const { result, claimRepair } = run([{ primarySkill: "not-a-skill", ...corrected }]);
  await expect(result).rejects.toThrow("主技能标识无效");
  expect(claimRepair).not.toHaveBeenCalled();
});

it("preserves the original budget when no correction fits", async () => {
  const { result, frames, claimRepair } = run([items], ["get_project_context"], 2);
  await expect(result).rejects.toThrow("JSON 对象");
  expect(frames).toHaveLength(1);
  expect(claimRepair).not.toHaveBeenCalled();
});

it("records a second malformed answer and stops", async () => {
  const { result, frames, record } = run([items, null]);
  await expect(result).rejects.toThrow("JSON 对象");
  expect(frames).toHaveLength(2);
  expect(record).toHaveBeenCalledWith({ kind: "invalid_output", detail: expect.stringContaining("JSON 对象") }, true);
});
