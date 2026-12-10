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
const positions = [["左侧", "右侧"], ["靠左", "靠右"], ["居左", "居右"], ["左对齐", "右对齐"], ["上方", "下方"], ["横排", "竖排"], ["left", "right"]] as const;
const prefixPlacement = /^\s*(?:放置|放入|放|摆放|摆|排列|排|(?:put|place|align)\s+)\s*(.+)$/u;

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

function readPlacement(text: string) {
  const statement = text.trim();
  for (const pair of positions) {
    for (const position of pair) {
      let target = "";
      if (statement.endsWith(position)) {
        const before = statement.slice(0, -position.length);
        if ((position !== "left" && position !== "right") || !/\w$/u.test(before)) target = before;
      } else if (statement.startsWith(position)) {
        const after = statement.slice(position.length);
        if ((position !== "left" && position !== "right") || !/^\w/u.test(after)) target = after.match(prefixPlacement)?.[1] ?? "";
      }
      if (!target) continue;
      const key = terms(target).join(" ");
      if (key) return { pair, position, key };
    }
  }
  return null;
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
  const placementA = readPlacement(a);
  const placementB = readPlacement(b);
  if (placementA && placementB) {
    // Keep the whole target in order, including any reference object.
    return placementA.key === placementB.key && placementA.pair === placementB.pair && placementA.position !== placementB.position;
  }
  const l = a.match(formattedValue);
  const r = b.match(formattedValue);
  return !!(l && r && l[1]!.trim() === r[1]!.trim() && l[2]!.trim() !== r[2]!.trim());
}

type BrandConstraint = { summary: string; forbidden?: boolean };
type ConflictReason = "品牌规范" | "本轮明确要求" | "本项目经验" | "当前商品经验" | "已确认经验存在分歧";
function layoutAssertion(entry:SolMemoryEntry){
  return entry.layoutSide==="left"?"商品靠左":entry.layoutSide==="right"?"商品靠右":"";
}
const scopePriority = { 商品经验: 2, 项目经验: 1, 个人偏好: 0 } satisfies Record<SolMemoryEntry["scope"], number>;

export function rankDesignMemories(entries: SolMemoryEntry[], query: string, category: SolMemoryCategory | undefined,
  brandRules: readonly BrandConstraint[] = [], userRequest = "") {
  const key = normalize(query);
  const tokens = terms(key);
  const tokenFrequency = new Map<string, number>();
  const ranked = entries.flatMap(entry => {
    if (category && category !== entry.category) return [];
    const text = normalize(entry.category + " " + entry.note+" "+layoutAssertion(entry));
    const matchedTerms = tokens.filter(word => text.includes(word));
    if (!matchedTerms.length && (key || !category)) return [];
    for (const word of matchedTerms) tokenFrequency.set(word, (tokenFrequency.get(word) ?? 0) + 1);
    return [{ entry, matchedTerms, phrase: key.length > 1 && text.includes(key) }];
  }).map(item => ({
    ...item,
    score: (item.phrase ? 2 : 0) + item.matchedTerms.reduce((sum, word) =>
      sum + 1 + Math.log((entries.length + 1) / (tokenFrequency.get(word)! + 1)), 0),
  })).sort((a, b) => b.score - a.score || scopePriority[b.entry.scope] - scopePriority[a.entry.scope]
    || b.entry.confirmedAt.localeCompare(a.entry.confirmedAt) || a.entry.id.localeCompare(b.entry.id));

  const matches: Array<SolMemoryEntry & { matchedTerms: string[] }> = [];
  const conflicts: Array<Pick<SolMemoryEntry, "id" | "version" | "category" | "source"> & { reason: ConflictReason }> = [];
  const hard = brandRules.flatMap(rule => assertions(rule.summary).map(text => ({ text, forbidden: rule.forbidden })));
  const requested = assertions(userRequest);
  const statements = new Map(entries.map(entry => [entry.id, assertions([entry.note,layoutAssertion(entry)].filter(Boolean).join("，"))]));
  const rejected = new Map<string, ConflictReason>();
  for (const [id, notes] of statements) {
    if (notes.some(a => hard.some(rule => incompatible(a, rule.text, rule.forbidden)))) rejected.set(id, "品牌规范");
    else if (notes.some(a => requested.some(b => incompatible(a, b)))) rejected.set(id, "本轮明确要求");
  }
  for (const { entry, matchedTerms } of ranked) {
    const notes = statements.get(entry.id)!;
    let reason = rejected.get(entry.id);
    if (!reason) {
      const other = entries.find(peer => peer.id !== entry.id && peer.category === entry.category &&
        !rejected.has(peer.id) &&
        scopePriority[peer.scope] >= scopePriority[entry.scope] &&
        notes.some(a => statements.get(peer.id)!.some(b => incompatible(a, b))));
      if (other) reason = other.scope === entry.scope ? "已确认经验存在分歧" :
        other.scope === "商品经验" ? "当前商品经验" : "本项目经验";
    }
    if (reason) {
      if (conflicts.length < 6) conflicts.push({ id: entry.id, version: entry.version, source: entry.source, category: entry.category, reason });
    } else if (matches.length < 6) {
      matches.push({ ...entry, matchedTerms: matchedTerms.slice(0, 8) });
    }
  }
  return { status: matches.length ? "found" as const : conflicts.length ? "conflict" as const : "empty" as const, matches, conflicts };
}
