import type { SolMemoryCategory, SolMemoryEntry } from "@brandai/contracts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const stopWords = new Set([
  "的", "和", "与", "把", "在", "里", "是", "我", "做", "请", "这", "这次", "这张", "一下", "用", "也",
  "设计", "确认", "之前", "参考", "经验", "偏好", "希望", "可以", "即可", "建议", "喜欢", "使用", "采用",
  "避免", "禁止", "不要", "不能", "不得", "必须", "需要", "保持", "不", "勿", "的确", "放在", "放", "位于", "尽量", "安排", "选择",
  "the", "with", "a", "an", "and", "for", "of", "to", "on", "use", "avoid", "never", "not", "no", "must", "should",
]);
const negation = /不要|不得|不应|不使用|不用|不允许|不可|禁止|禁用|避免|切勿|请勿|不能|\b(?:avoid|never|no|not|without)\b/iu;
const formattedValue = /^([^：:=]{1,32})\s*[：:=]\s*(.+)$/u;
const positions = [["左侧", "右侧"], ["居左", "居右"], ["左对齐", "右对齐"], ["上方", "下方"], ["横排", "竖排"], ["left", "right"]];

export type SolMemoryConstraints = {
  userRequest?: string;
  brandRules?: readonly string[];
  expectedScopeVersion?: string;
};

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().trim();
}

function terms(text: string) {
  return [...new Set(Array.from(segmenter.segment(normalize(text)))
    .filter(token => token.isWordLike && !stopWords.has(token.segment))
    .map(token => token.segment))];
}

function assertions(text: string) {
  return normalize(text).split(/[，,。；;！？!?\n]/u).filter(Boolean);
}

/** Only settle explicit textual conflicts here. The normal brand checks still run at execution. */
function incompatible(a: string, b: string, forbidden = false) {
  const left = terms(a);
  const right = terms(b);
  if (!left.length || !right.length) return false;
  const common = left.filter(term => right.includes(term));
  const negativeLeft = negation.test(a);
  const negativeRight = forbidden || negation.test(b);
  if (negativeLeft !== negativeRight) {
    // "禁止红色背景" and "使用红色背景" refer to the same restriction.
    return common.length === Math.min(left.length, right.length);
  }
  if (negativeLeft || !common.length) return false;
  const l = a.match(formattedValue);
  const r = b.match(formattedValue);
  if (l && r && l[1]!.trim() === r[1]!.trim()) return l[2]!.trim() !== r[2]!.trim();
  return positions.some(([one, other]) => one && other &&
    ((a.includes(one) && b.includes(other)) || (a.includes(other) && b.includes(one))));
}

type BrandConstraint = { summary: string; forbidden?: boolean };
type ConflictReason = "品牌规范" | "本轮明确要求" | "本项目经验" | "已确认经验存在分歧";

export function rankDesignMemories(entries: SolMemoryEntry[], query: string, category: SolMemoryCategory | undefined,
  brandRules: readonly BrandConstraint[] = [], userRequest = "") {
  const key = normalize(query);
  const tokens = terms(key);
  const tokenFrequency = new Map<string, number>();
  const ranked = entries.flatMap(entry => {
    if (category && category !== entry.category) return [];
    const text = normalize(entry.category + " " + entry.note);
    const matchedTerms = tokens.filter(word => text.includes(word));
    if (!matchedTerms.length && (key || !category)) return [];
    for (const word of matchedTerms) tokenFrequency.set(word, (tokenFrequency.get(word) ?? 0) + 1);
    return [{ entry, matchedTerms, phrase: key.length > 1 && text.includes(key) }];
  }).map(item => ({
    ...item,
    score: (item.phrase ? 2 : 0) + item.matchedTerms.reduce((sum, word) =>
      sum + 1 + Math.log((entries.length + 1) / (tokenFrequency.get(word)! + 1)), 0),
  })).sort((a, b) => b.score - a.score || Number(b.entry.scope === "项目经验") - Number(a.entry.scope === "项目经验")
    || b.entry.confirmedAt.localeCompare(a.entry.confirmedAt) || a.entry.id.localeCompare(b.entry.id));

  const matches: Array<SolMemoryEntry & { matchedTerms: string[] }> = [];
  const conflicts: Array<Pick<SolMemoryEntry, "id" | "version" | "category" | "source"> & { reason: ConflictReason }> = [];
  const hard = brandRules.flatMap(rule => assertions(rule.summary).map(text => ({ text, forbidden: rule.forbidden })));
  const requested = assertions(userRequest);
  const statements = new Map(entries.map(entry => [entry.id, assertions(entry.note)]));
  for (const { entry, matchedTerms } of ranked) {
    const notes = statements.get(entry.id)!;
    let reason: ConflictReason | undefined;
    if (notes.some(a => hard.some(rule => incompatible(a, rule.text, rule.forbidden)))) reason = "品牌规范";
    else if (notes.some(a => requested.some(b => incompatible(a, b)))) reason = "本轮明确要求";
    else {
      const other = entries.find(peer => peer.id !== entry.id && peer.category === entry.category &&
        (entry.scope === "个人偏好" || peer.scope === "项目经验") &&
        notes.some(a => statements.get(peer.id)!.some(b => incompatible(a, b))));
      if (other) reason = other.scope !== entry.scope ? "本项目经验" : "已确认经验存在分歧";
    }
    if (reason) {
      if (conflicts.length < 6) conflicts.push({ id: entry.id, version: entry.version, source: entry.source, category: entry.category, reason });
    } else if (matches.length < 6) {
      matches.push({ ...entry, matchedTerms: matchedTerms.slice(0, 8) });
    }
  }
  return { status: matches.length ? "found" as const : conflicts.length ? "conflict" as const : "empty" as const, matches, conflicts };
}
