import { describe, expect, it } from "vitest";
import { LayerPlanRejection, readAiFailure } from "../src/lib/ai-failure";
import { studioConversationNonActionable } from "../src/lib/studio-conversation-intent";

describe("only real design instructions may start generation", () => {
  it.each(["我只想看建议", "这次先只帮我分析配色", "只点评这两张", "先只给建议，检查构图和留白", "帮我看看，不要改图", "先别动手，比较一下配色"])("%s", text => {
    expect(studioConversationNonActionable({ text })).toBe(true);
  });
  it.each(["做一张海报，标题写“只给建议”", "把背景换成蓝色，不要修改瓶身", "换成白色，保留文字不变"])("%s", text => {
    expect(studioConversationNonActionable({ text })).toBe(false);
  });
  const problem = (code: string, status = 422) => new Response(JSON.stringify({ detail: { code } }), { status });
  it("only a known plan diagnosis can reveal a manual option", async () => {
    const e = await readAiFailure(problem("EVIDENCE_INVALID"), undefined, true);
    expect(e).toBeInstanceOf(LayerPlanRejection);
    expect(e.message).toContain("可改为手动指定层数");
    for (const res of [problem("UNSPLITTABLE"), problem("IMAGE_INVALID"), problem("PLAN_FORMAT", 503), problem("secret-input")]) {
      expect((await readAiFailure(res, undefined, true)).message).not.toMatch(/手动|secret-input/);
    }
    expect(await readAiFailure(problem("PLAN_FORMAT"))).not.toBeInstanceOf(LayerPlanRejection);
  });
});
