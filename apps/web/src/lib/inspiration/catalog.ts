import type { InspirationCaseCard } from '@brandai/contracts';

/** Labels mirror Omni's versioned nova-1 vocabulary; values remain protocol IDs. */
export const taxonomy = {
  industry: { 'food-beverage': '食品饮料', fashion: '时尚服饰', beauty: '美妆护理', culture: '文化艺术', technology: '科技', lifestyle: '生活方式', services: '服务业', other: '其他' },
  medium: { packaging: '包装', identity: '品牌识别', editorial: '编辑出版', poster: '海报', digital: '数字界面', spatial: '空间导视' },
  task: { launch: '新品上市', rebrand: '品牌焕新', series: '系列扩展', campaign: '传播活动' },
} as const;
export const contentTypes = { advertisement: '广告案例', reference: '设计参考', unknown: '类型待补充' } as const;
export type CatalogFilters = { q?: string; kind?: string; industry?: string; medium?: string; task?: string };
/** Cursor paging for a filtered catalog. `cursor` is the last caseId already shown. */
export type CatalogPage = { limit?: number; cursor?: string | null };
export const CATALOG_PAGE_SIZE = 50;
export const CATALOG_MAX_PAGE_SIZE = 200;

// Keep case-level facts and claims supported entirely by the selected images.
// Retain the original image index so “图 2” stays “图 2” in Sol.
export function claimsForImages(card: InspirationCaseCard, ids: readonly string[]) {
  return ids.length ? card.claims.filter(claim=>claim.imageIds.every(id=>ids.includes(id))) : card.claims;
}

/** Use only observations that can be traced to a known picture and source. */
export function sourcedImageObservations(card: InspirationCaseCard) {
  if (!card.analysisAllowed) return [];
  const images = new Map(card.images.map(image => [image.imageId, image]));
  const sources = new Set(card.sources.map(source => source.sourceId));
  return card.claims.filter(claim =>
    claim.kind === 'visual_observation' && claim.text.trim() && claim.imageIds.length > 0
    && claim.sourceIds.every(id => sources.has(id))
    && claim.imageIds.every(id => {
      const image = images.get(id);
      return image && (claim.sourceIds.length > 0 || (image.sourceId && sources.has(image.sourceId)));
    }),
  );
}

/** Cache identity includes the exact text sent to the embedding provider. */
export function caseEmbeddingText(card: InspirationCaseCard) {
  const limit = 3500;
  const metadata = [card.title, card.summary, ...Object.values(card.tags).flat()].join("\n");
  const observations = [...new Set(sourcedImageObservations(card).map(claim => claim.text.trim().slice(0, 240)))];
  const evidence = observations.slice(0, 5).join("\n");
  return evidence ? metadata.slice(0, limit - evidence.length - 1) + "\n" + evidence : metadata.slice(0, limit);
}

export function tagLabel(group: string, value: string): string {
  return (taxonomy as Record<string, Record<string, string>>)[group]?.[value] ?? value;
}
const aliases: Record<string, string[]> = {
  'food-beverage': ['茶饮', '餐饮', '食品', '饮品'], fashion: ['服装', '时装'], beauty: ['护肤', '化妆品'],
  culture: ['展览', '博物馆', '艺术'], technology: ['数码', '软件'], lifestyle: ['家居', '生活用品'], services: ['酒店', '服务'],
  packaging: ['包装设计'], identity: ['品牌视觉', 'VI', '标志'], editorial: ['书籍', '杂志'], poster: ['招贴'],
  digital: ['网页', '界面'], spatial: ['导视', '环境图形'], rebrand: ['品牌升级'], series: ['系列化'], campaign: ['营销活动'],
};

export function catalogMetadata(record: { tags: Record<string, string[]>; editorial?: unknown }) {
  const editorial = record.editorial && typeof record.editorial === 'object'
    ? record.editorial as Record<string, unknown> : {};
  const contentType = editorial.material_kind === 'advertisement' || editorial.material_kind === 'reference'
    ? editorial.material_kind : 'unknown';
  const legacy = editorial.legacy_medium_fallback === true;
  // This projection never edits signed bytes. Historic compatibility defaults
  // are not evidence about a case's actual industry or medium.
  const tags = legacy ? { ...record.tags, industry: [], medium: [], task: [] } : record.tags;
  const taxonomyStatus = legacy ? 'legacy' : editorial.taxonomy_reviewed === true ? 'reviewed' : 'provided';
  return { contentType, taxonomyStatus, tags } as const;
}

/** Search projection only; never modifies or re-signs source evidence. */
export function catalogSearchText(record:{title:string;summary_zh:string;brand_or_team:string;tags:Record<string,string[]>;claims:Array<{text:string}>;editorial?:unknown}) {
  const {tags}=catalogMetadata(record);
  const tagTerms=Object.entries(tags).flatMap(([group,values])=>values.flatMap(value=>[value,tagLabel(group,value),...(aliases[value]??[])]));
  return [record.title,record.summary_zh,record.brand_or_team,...tagTerms,...record.claims.map(claim=>claim.text)].join(' ').toLocaleLowerCase();
}

// Treat presentation and style as ranking hints when a subject is specified.
// These are query words only. We neither append inferred tags to a record nor
// change searchText on existing signed snapshots.
const formats = new Set([
  '海报','招贴','包装','画册','封面','插画','网页','界面','摄影','广告','主视觉','主图','详情页','宣传册',
  'poster','packaging','campaign','logo','banner','kv','photography',
]);
const modifiers = new Set([
  '风格','样式','风格化','创意','模板','品牌','视觉','产品','商品','系列','设计','宣传','展示','静物','背景','场景',
  '排版','构图','版式','配色','字体','光影','色块','留白','边光','逆光','侧光','质感','材质','层次','层级',
  '暗色','深色','浅色','冷色','暖色','黑白','黑底','白底','极简','简约','简洁','复古','高级感','高级','干净',
  '大面积','色彩','色调','颜色','对比','饱和度','低饱和','高饱和','主体','版面','画面','光线','效果','细节',
  '电商','渐变','边缘光','轮廓光','微距','无衬线','衬线','陈列','照明','布光','俯拍','特写','摆放',
  '清新','自然','现代','简约风','国潮','小众','时尚','科技感','氛围感','平面','创作','元素','印刷',
  'minimal','minimalist','design','creative','product','brand','visual','style','layout','background',
]);
const filler = new Set([
  '帮忙','麻烦','帮我','给我','推荐','我想','想要','想看','看看','寻找','找找','查找','搜索','有没有','有什么',
  '怎样','怎么','如何','适合','一些','一点','一下','几个','几种','一张','一组','一款','一套','这样','那种',
  '需要','做个','来点','可以','能否','关于','有关','相关','类似','使用','用于','作为','借鉴','参考','灵感',
  '案例','例子','作品','图片','方案','方向','感觉','比较','好看','比较好','突出','体现','看起来','带点',
  '最近','特别','最好','带有','偏向','就行','希望','这样的','适用','能不能','想看看','新款',
  '呈现','处理','值得','参照','拍摄','照片','方式','方法','表现','这类','这种','哪种','哪些',
  'a','an','the','and','of','in','for','with','show','me','please','find','some','ideas','references',
]);
const chinese = /^[\u3400-\u9fff]+$/u;
const separators = new RegExp('(' + [
  ...[...formats, ...modifiers, ...filler].filter(term => chinese.test(term)).sort((a,b) => b.length - a.length),
  '[黑白红橙黄绿蓝紫灰粉棕金银]色', '[边外内底画]框', '[一二三几多][张套组款个种幅]',
].join('|') + ')', 'gu');
const particles = new Set('请想找看给我做些能否在把的用来和与或要让帮点吗呢吧了个求拍搜查有谁是得');
const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
export const EXACT_TITLE_SCORE = 1024;
const MAX_TERMS = 16;

// A single leading verb may be attached to an unfamiliar subject. Only split
// when it is a standalone word, preserving nouns such as 日用品 and 羽毛球拍.
function keywordParts(part: string) {
  if (!chinese.test(part)) return [part];
  return part.split(separators).flatMap((term, i) => {
    if (!words || i % 2 || term.length < 2 || !Array.from(term).some(ch => particles.has(ch))) return [term];
    const parts: string[] = [];
    let phrase = '';
    for (const {segment} of words.segment(term)) {
      if (Array.from(segment).every(ch => particles.has(ch))) { if (phrase) parts.push(phrase); phrase = ''; }
      else phrase += segment;
    }
    if (phrase) parts.push(phrase);
    return parts;
  });
}

export function catalogQuery(query: string) {
  const exact = query.slice(0, 500).trim().normalize('NFKC').toLowerCase().replaceAll('\0','').slice(0, 500);
  const subjects = new Set<string>(), media = new Set<string>(), styles = new Set<string>();
  for (const part of exact.match(/[a-z0-9]+|[\u3400-\u9fff]+/gu) ?? []) {
    for (const term of keywordParts(part)) {
      if (term.length < 2 || filler.has(term)) continue;
      if (formats.has(term)) media.add(term);
      else if (modifiers.has(term) || /^[黑白红橙黄绿蓝紫灰粉棕金银]色$|^[边外内底画]框$/u.test(term)) styles.add(term);
      else if (!/^[一二三几多][张套组款个种幅]$/u.test(term)) {
        subjects.add(term);
        // Preserve short compound names intact. For a longer uninterrupted
        // phrase, use dictionary words instead of every overlapping bigram.
        if (term.length > 4 && chinese.test(term) && words) {
          for (const {segment} of words.segment(term)) {
            if (segment.length > 1 && !filler.has(segment)) subjects.add(segment);
            if (subjects.size >= MAX_TERMS) break;
          }
        }
      }
    }
  }
  if (/^[a-z0-9\u3400-\u9fff]$/u.test(exact) || (!subjects.size && !media.size && !styles.size && chinese.test(exact))) subjects.add(exact);
  const primary = subjects.size ? subjects : media.size ? media : styles;
  const terms = [...subjects, ...media, ...styles].slice(0, MAX_TERMS).map(term => ({
    term, anchor: primary.has(term), weight: subjects.has(term) ? 24 : media.has(term) ? 8 : 6,
    // Protocol IDs and English titles should not match substrings of other words.
    pattern: /^[a-z0-9]+$/.test(term) ? new RegExp('(^|[^a-z0-9])' + term + '([^a-z0-9]|$)') : null,
  }));
  return {exact, terms, hasSubject: subjects.size > 0};
}
type CatalogQuery = ReturnType<typeof catalogQuery>;

function scoreText(text: string, title: string, plan: CatalogQuery, observation = false) {
  if (!plan.exact) return 0;
  if (title === plan.exact) return EXACT_TITLE_SCORE;
  let anchored = false, score = 0;
  for (const {term, anchor, weight, pattern} of plan.terms) {
    if (pattern ? !pattern.test(text) : !text.includes(term)) continue;
    anchored ||= anchor;
    score += weight + (title.includes(term) ? 4 : 0);
  }
  // One observation can contribute a style clue to a larger design search.
  // It does not by itself establish that a catalog entry has the requested medium.
  if (!anchored && !(observation && !plan.hasSubject)) return 0;
  return score;
}

function scoreCard(card: InspirationCaseCard, plan: CatalogQuery) {
  if (!plan.exact) return 0;
  const text = catalogSearchText({
    title: card.title, summary_zh: card.summary, brand_or_team: card.brandOrTeam,
    tags: card.tags, claims: card.claims,
  });
  return scoreText(text, card.title.toLowerCase(), plan);
}

export function catalogKeywordScore(card: InspirationCaseCard, query: string) {
  return scoreCard(card, catalogQuery(query));
}

export function scoreSearchText(value: string, query: string) {
  return scoreText(value.toLowerCase(), '', catalogQuery(query), true);
}

export function filterCatalog(cards: InspirationCaseCard[], filters: CatalogFilters = {}) {
  const plan = catalogQuery(filters.q ?? '');
  return cards.filter(card => (!filters.kind || (card.contentType ?? 'unknown') === filters.kind)
    && (!filters.industry || card.tags.industry?.includes(filters.industry))
    && (!filters.medium || card.tags.medium?.includes(filters.medium))
    && (!filters.task || card.tags.task?.includes(filters.task)))
    .map(card => ({ card, score: scoreCard(card, plan) }))
    .filter(row => !filters.q?.trim() || row.score > 0)
    // Case IDs are ASCII. Match PostgreSQL COLLATE "C", including case and punctuation.
    .sort((a, b) => b.score - a.score || (a.card.caseId < b.card.caseId ? -1 : a.card.caseId > b.card.caseId ? 1 : 0))
    .map(row => row.card);
}

/**
 * One page of a filtered catalog. The ordering above is total (score desc, then
 * caseId asc), so the last caseId of a page is a stable cursor: a later page
 * starts strictly after it even if new cases were published between requests.
 *
 * A page never silently claims to be the whole result — `matchedCount` is the
 * full filtered total and `hasMore` says whether the cursor can advance.
 */
export function pageCatalog(cards: InspirationCaseCard[], filters: CatalogFilters = {}, page: CatalogPage = {}) {
  const matched = filterCatalog(cards, filters);
  const size = Math.min(Math.max(Math.trunc(page.limit ?? CATALOG_PAGE_SIZE), 1), CATALOG_MAX_PAGE_SIZE);
  const cursor = page.cursor?.trim() || null;
  // The cursor is a caseId, not an index: resolve it inside the *filtered* order
  // so a case that no longer matches the filters cannot resurrect as a page anchor.
  const start = cursor ? matched.findIndex(card => card.caseId === cursor) + 1 : 0;
  const offset = cursor ? (start > 0 ? start : matched.length) : 0;
  const items = matched.slice(offset, offset + size);
  const hasMore = offset + items.length < matched.length;
  return {
    cases: items,
    matchedCount: matched.length,
    hasMore,
    nextCursor: hasMore && items.length ? items[items.length - 1]!.caseId : null,
  };
}
