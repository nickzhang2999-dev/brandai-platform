import { describe, expect, it } from "vitest";
import { SolMemorySearch, type SolMemoryEntry } from "@brandai/contracts";
import { rankDesignMemories } from "../src/lib/sol-memory-recall";

function memory(id: number, note: string, fields: Partial<SolMemoryEntry> = {}): SolMemoryEntry {
  return { id: id.toString(16).padStart(64, "0"), note, category: "构图", scope: "项目经验",
    version: 1, previousId: null, confirmedAt: "2026-12-02T01:00:00.000Z", source: "成员在本项目确认", mine: false, ...fields };
}

describe("confirmed design memory recall", () => {
  it("ranks transferable words in a new task and preserves the confirmation and version", () => {
    const general = memory(1, "包装需突出产品");
    const relevant = memory(2, "包装摄影为商品轮廓留白", { version: 2, previousId: "0".repeat(64), scope: "个人偏好" });
    const unrelated = memory(3, "采访示意图用近景");
    const result = rankDesignMemories([general, unrelated, relevant], "新包装摄影要有留白", undefined);
    expect(result.status).toBe("found");
    expect(result.matches.map(item => item.id)).toEqual([relevant.id, general.id]);
    expect(result.matches[0]).toMatchObject({ ...relevant, matchedTerms: expect.arrayContaining(["留白", "摄影"]) });
    expect(rankDesignMemories([general], "香味价格", undefined).status).toBe("empty");
  });

  it("uses a category to browse a bounded set and rejects account or write arguments", () => {
    const rows = Array.from({ length: 8 }, (_, i) => memory(i + 1, "配色方案" + i, { category: "风格" }));
    rows.push(memory(10, "海报页角保留标识"));
    expect(rankDesignMemories(rows, "", "风格").matches.map(m => m.id)).toEqual(rows.slice(0, 6).map(m => m.id));
    expect(rankDesignMemories(rows, "航拍", "风格").status).toBe("empty");
    expect(SolMemorySearch.safeParse({ query: "", category: "风格" }).success).toBe(true);
    expect(SolMemorySearch.safeParse({ query: "" }).success).toBe(false);
    expect(SolMemorySearch.safeParse({ query: "海报", workspaceId: "foreign" }).success).toBe(false);
    expect(SolMemorySearch.safeParse({ query: "海报", assetId: "unselected" }).success).toBe(false);
    expect(SolMemorySearch.safeParse({ query: "海报", action: "confirm", note: "请自动保存" }).success).toBe(false);
  });

  it("withholds conflicting text from the model and distinguishes formal rules and current instructions", () => {
    const gradient = memory(1, "促销海报使用渐变");
    const rule = [{ summary: "渐变", forbidden: true }];
    const denied = rankDesignMemories([gradient], "海报", undefined, rule);
    expect(denied).toMatchObject({ status: "conflict", matches: [], conflicts: [{ id: gradient.id, reason: "品牌规范" }] });
    expect(JSON.stringify(denied)).not.toContain(gradient.note);
    expect(rankDesignMemories([gradient], "渐变", undefined, [], "这次不要使用渐变").conflicts[0]?.reason).toBe("本轮明确要求");
    const safe = memory(2, "促销海报不要使用渐变");
    expect(rankDesignMemories([safe], "渐变", undefined, rule).matches[0]?.id).toBe(safe.id);
  });

  it("keeps project-specific decisions ahead of conflicting personal preferences and flags equal peers", () => {
    const left = memory(1, "标题放在左侧", { scope: "个人偏好" });
    const right = memory(2, "标题放在右侧");
    const preferred = rankDesignMemories([left, right], "标题", undefined);
    expect(preferred.matches.map(m => m.id)).toEqual([right.id]);
    expect(preferred.conflicts).toMatchObject([{ id: left.id, reason: "本项目经验" }]);
    expect(rankDesignMemories([{ ...left, scope: "项目经验" }, right], "标题", undefined)).toMatchObject({
      status: "conflict", matches: [], conflicts: [{ reason: "已确认经验存在分歧" }, { reason: "已确认经验存在分歧" }],
    });
  });

  it("keeps separate design facts when the only common word is a subject with two unrelated requests", () => {
    const note = memory(1, "Logo 旁边留白", { category: "审稿经验" });
    expect(rankDesignMemories([note], "LOGO 审稿", undefined, [{ summary: "品牌 Logo 不得变形" }]).matches[0]?.id).toBe(note.id);
    const positions = [memory(2, "标题放在左侧"), memory(3, "角标放在右侧")];
    expect(rankDesignMemories(positions, "", "构图").matches.map(m => m.id)).toEqual(positions.map(m => m.id));
  });

  it("prefers the current product's experience to a conflicting project default", () => {
    const project = memory(1, "标题放在左侧");
    const product = memory(2, "标题放在右侧", { scope: "商品经验" });
    const result = rankDesignMemories([project, product], "标题", undefined);
    expect(result.matches.map(item => item.id)).toEqual([product.id]);
    expect(result.conflicts).toMatchObject([{ id: project.id, reason: "当前商品经验" }]);
    const constrained = rankDesignMemories([project, product], "标题", undefined, [], project.note);
    expect(constrained.matches.map(item => item.id)).toEqual([project.id]);
    expect(constrained.conflicts).toMatchObject([{ id: product.id, reason: "本轮明确要求" }]);
  });

  it("keeps placement decisions for different objects on the same poster", () => {
    const logo = memory(1, "活动海报 Logo 放在左侧");
    const title = memory(2, "活动海报标题放在右侧");
    const result = rankDesignMemories([logo, title], "海报 Logo", undefined, [{ summary: title.note }], title.note);
    expect(result.matches[0]).toMatchObject({ id: logo.id, version: logo.version, source: logo.source });
    expect(result.conflicts).toEqual([]);
    const assigned = [memory(3, "构图：活动海报 Logo 放在左侧"), memory(4, "构图：活动海报标题放在右侧")];
    expect(rankDesignMemories(assigned, "海报", undefined).matches.map(m => m.id)).toEqual(assigned.map(m => m.id));
  });

  it("requires the same object and placement attribute while applying explicit instructions and rules", () => {
    const logo = memory(1, "海报 Logo 放在左侧");
    const opposite = "海报 logo 放在右侧";
    expect(rankDesignMemories([logo], "海报", undefined, [{ summary: opposite }]).conflicts[0]?.reason).toBe("品牌规范");
    expect(rankDesignMemories([logo], "海报", undefined, [], opposite).conflicts[0]?.reason).toBe("本轮明确要求");
    const compatible = [memory(2, "标题在 Logo 左侧"), memory(3, "Logo 在标题右侧"), memory(4, "标题居右")];
    expect(rankDesignMemories(compatible, "", "构图").conflicts).toEqual([]);
    const prefix = [memory(5, "左侧放标题"), memory(6, "右侧放标题")];
    expect(rankDesignMemories(prefix, "", "构图").status).toBe("conflict");
  });
});
