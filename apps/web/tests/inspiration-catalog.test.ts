import { describe, expect, it } from 'vitest';
import type { InspirationCaseCard } from '@brandai/contracts';
import { CATALOG_MAX_PAGE_SIZE, catalogKeywordScore, catalogMetadata, catalogQuery, catalogSearchText, filterCatalog, pageCatalog, tagLabel } from '@/lib/inspiration/catalog';
import { snapshotScoreSql } from '@/lib/inspiration/snapshot-catalog';

function card(id: string, overrides: Partial<InspirationCaseCard> = {}): InspirationCaseCard {
  return { caseId: id, revision: 1, title: '项目', summary: '审核案例', brandOrTeam: '团队', analysisAllowed: false,
    contentType: 'reference', taxonomyStatus: 'reviewed', tags: { industry: ['food-beverage'], medium: ['packaging'], task: ['series'] }, images: [], sources: [], claims: [], ...overrides };
}
describe('reviewed inspiration catalog', () => {
  it('projects explicit material kind and labels without changing the signed record', () => {
    const original = { tags: { industry: ['other'], medium: ['digital'] }, editorial: { material_kind: 'reference', legacy_medium_fallback: true } };
    const frozen = JSON.stringify(original), projected = catalogMetadata(original);
    expect(projected).toEqual({ contentType: 'reference', taxonomyStatus: 'legacy', tags: { industry: [], medium: [], task: [] } });
    expect(JSON.stringify(original)).toBe(frozen);
    expect(filterCatalog([card('legacy', projected)], { medium: 'digital' })).toEqual([]);
    expect(catalogKeywordScore(card('legacy', projected), '数字界面')).toBe(0);
  });
  it('does not infer an advertisement or human review when metadata is absent', () => {
    const projected = catalogMetadata({ tags: { industry: ['culture'], medium: ['poster'] } });
    expect(projected.contentType).toBe('unknown'); expect(projected.taxonomyStatus).toBe('provided');
    expect(projected.tags.medium).toEqual(['poster']);
  });
  it('matches every selected dimension together and distinguishes ads from design references', () => {
    const cards = [card('pack'), card('ad', { contentType: 'advertisement', tags: { industry: ['technology'], medium: ['poster'], task: ['campaign'] } })];
    expect(filterCatalog(cards, { kind: 'reference', industry: 'food-beverage', medium: 'packaging', task: 'series' }).map(c => c.caseId)).toEqual(['pack']);
    expect(filterCatalog(cards, { kind: 'advertisement', medium: 'packaging' })).toEqual([]);
    expect(filterCatalog(cards, { kind: 'advertisement', task: 'campaign' }).map(c => c.caseId)).toEqual(['ad']);
    expect(filterCatalog(cards, { industry: 'unsupported' })).toEqual([]);
  });
  it('finds English protocol IDs using Chinese labels and common Chinese terms', () => {
    for (const query of ['食品饮料', '茶饮', '包装', '系列扩展']) expect(filterCatalog([card('pack')], { q: query }).length).toBe(1);
    expect(tagLabel('medium', 'digital')).toBe('数字界面');
    expect(tagLabel('unknown-group', 'existing-tag')).toBe('existing-tag');
  });
  it('keeps deterministic ordering and preserves inputs without silently truncating', () => {
    const cards = Array.from({ length: 205 }, (_, n) => card(`case-${String(n).padStart(3, '0')}`)).reverse();
    const first = cards[0];
    // filterCatalog is the pure match+sort step. It must not cap the result:
    // a silent cap here is what made 229 stored cases render as 200.
    expect(filterCatalog(cards)).toHaveLength(205);
    expect(filterCatalog(cards)[0]?.caseId).toBe('case-000'); expect(cards[0]).toBe(first);
  });
  it('pages a filtered catalog by caseId cursor and reports the full matched total', () => {
    const cards = Array.from({ length: 205 }, (_, n) => card(`case-${String(n).padStart(3, '0')}`));
    const first = pageCatalog(cards, {}, { limit: 50 });
    expect(first.cases).toHaveLength(50); expect(first.matchedCount).toBe(205); expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBe('case-049');
    const second = pageCatalog(cards, {}, { limit: 50, cursor: first.nextCursor });
    expect(second.cases[0]?.caseId).toBe('case-050'); expect(second.nextCursor).toBe('case-099');
    // Walk to the end: every case is reachable, and the last page closes the cursor.
    const ids = new Set<string>(); let page = first; let guard = 0;
    while (page.cases.length) {
      for (const item of page.cases) ids.add(item.caseId);
      if (!page.hasMore) { expect(page.nextCursor).toBeNull(); break; }
      page = pageCatalog(cards, {}, { limit: 50, cursor: page.nextCursor });
      if (++guard > 10) throw new Error('Cursor did not terminate');
    }
    expect(ids.size).toBe(205);
  });
  it('applies filters before paging so the total describes the filtered result, not the library', () => {
    const cards = [card('pack'), ...Array.from({ length: 80 }, (_, n) => card(`ad-${n}`, { contentType: 'advertisement' }))];
    const page = pageCatalog(cards, { kind: 'advertisement' }, { limit: 50 });
    expect(page.matchedCount).toBe(80); expect(page.cases).toHaveLength(50); expect(page.hasMore).toBe(true);
  });
  it('never resurrects a filtered-out cursor and never exceeds the page ceiling', () => {
    const cards = Array.from({ length: 5 }, (_, n) => card(`case-${n}`));
    // A cursor that no longer matches the filters ends the walk instead of
    // silently restarting from the top.
    expect(pageCatalog(cards, { kind: 'advertisement' }, { limit: 2, cursor: 'case-1' }).cases).toEqual([]);
    const many = Array.from({ length: CATALOG_MAX_PAGE_SIZE + 50 }, (_, n) => card(`big-${String(n).padStart(3, '0')}`));
    expect(pageCatalog(many, {}, { limit: 10_000 }).cases).toHaveLength(CATALOG_MAX_PAGE_SIZE);
  });
  it('never lets a single shared bigram turn an unrelated query into a hit', () => {
    const prose = card('prose', { summary: '这套方案存在明显的视觉层级问题，包装的正面信息偏满。' });
    // "不存在的词" shares the bigram "存在" with the summary, but that alone must
    // not surface the case: a lone bigram is too weak to mean anything.
    expect(catalogKeywordScore(prose, '不存在的词')).toBe(0);
    expect(filterCatalog([prose], { q: '不存在的词' })).toEqual([]);
    // A phrase the text really contains still matches, whole word first.
    expect(catalogKeywordScore(prose, '视觉层级')).toBeGreaterThan(0);
    expect(filterCatalog([prose], { q: '视觉层级' })).toHaveLength(1);
    // Unrelated Chinese queries stay empty.
    for (const query of ['量子力学', '区块链', '雪山']) expect(filterCatalog([prose], { q: query })).toEqual([]);
  });
});

// Fixed cross-product: each independently worded request has seven distractors
// for the same product, plus seven near matches with the right art direction
// but the wrong product. Neither product-only nor style-only retrieval is sufficient.
const briefs = [
  ['台灯', '能帮我找点台灯的灵感吗？想看用边光的海报。', '海报中一圈边光勾勒外轮廓。'],
  ['香水', '我想给香水做一套极简包装，有什么好看的？', '极简的纸盒包装，仅用线条标注。'],
  ['耳机', '有没有拍耳机的案例，黑底就行。', '黑底静物摄影，侧面特写。'],
  ['咖啡', '推荐几个咖啡的广告，复古一点的那种', '复古广告采用印刷颗粒。'],
  ['山地车', '求山地车的主视觉参考，最好有逆光', '主视觉使用逆光呈现动态姿态。'],
  ['旅行箱', '详情页要做得简洁些，能不能看看旅行箱的？', '详情页上采用简洁分栏。'],
  ['冰淇淋', '来点清新的插画吧，给冰淇淋用的', '清新水彩插画，以浅蓝为主。'],
  ['相机', '关于相机的那种封面，留白多一点', '封面有大面积留白，标题靠右。'],
] as const;
const inventory = briefs.flatMap(([product], i) => briefs.map(([, , treatment], j) => card(`entry-${i}-${j}`, {
  tags: {}, analysisAllowed: true, title: i % 2 ? '品牌研究 ' + j : product + '图集',
  summary: (i % 2 ? '展品为' + product + '。' : '') + treatment,
})));
const mismatch = [
  '液压阀门', '给液压阀门做一张极简海报，想要大面积留白', '有没有关于深海潜艇的插画参考',
  'minimalist packaging for carburetors', '不存在的词',
];
const duplicates = [
  card('case-2', { title: 'Daily Light', brandOrTeam: 'North' }),
  card('case-1', { title: 'Daily Light', brandOrTeam: 'South' }),
  card('Case-0', { title: 'Daily Lightbox', brandOrTeam: 'Elsewhere' }),
  card('case-3', { title: 'A different series', summary: 'Daily Light' }),
];

describe('natural keyword retrieval on a fixed synthetic catalog', () => {
  it('measures one exact top-five target per product, without dropping failed queries', () => {
    expect(new Set(briefs.map(([product]) => product)).size).toBe(8);
    expect(inventory).toHaveLength(64);
    const runs = briefs.map(([product, q], i) => {
      const page = pageCatalog(inventory, {q}, {limit: 5});
      expect(page.cases.every(c => (c.title + c.summary).includes(product)), q).toBe(true);
      const index = page.cases.findIndex(c => c.caseId === `entry-${i}-${i}`);
      return {product, rank: index < 0 ? null : index + 1, matches: page.matchedCount};
    });
    expect(runs.filter(run => run.rank !== null).length / briefs.length, JSON.stringify(runs)).toBeGreaterThanOrEqual(0.85);
    // Every product occurs eight times. Generic clues must not flood results.
    expect(runs.map(run => run.matches), JSON.stringify(runs)).toEqual(briefs.map(() => 8));
  });
  it.each(mismatch)('does not return a style-only hit for %s', q => {
    expect(filterCatalog(inventory, {q})).toEqual([]);
  });
  it('separates casual request verbs from products without breaking compound nouns', () => {
    const pool = [card('racket',{title:'羽毛球拍'}),card('auction',{title:'拍卖会'}),card('other',{title:'日用品'})];
    expect(filterCatalog(pool,{q:'谁有羽毛球拍的照片'}).map(c=>c.caseId)).toEqual(['racket']);
    expect(filterCatalog(pool,{q:'最近在做拍卖会的主图'}).map(c=>c.caseId)).toEqual(['auction']);
    expect(filterCatalog(pool,{q:'日用品'}).map(c=>c.caseId)).toEqual(['other']);
    expect(filterCatalog([card('valve',{title:'阀门'}),card('hydraulic',{title:'液压'})],{q:'液压阀门'})).toEqual([]);
  });
  it('promotes a second independent clue and never boosts repeated words', () => {
    const broad = card('a', {title:'玻璃器皿', summary:'留白', tags:{}});
    const precise = card('z', {title:'玻璃器皿', summary:'留白，蓝色边光', tags:{}});
    expect(filterCatalog([broad,precise], {q:'玻璃器皿 留白 边光'})).toEqual([precise,broad]);
    expect(catalogKeywordScore(precise,'玻璃器皿 留白 留白')).toBe(catalogKeywordScore(precise,'玻璃器皿 留白'));
    expect(filterCatalog([card('a',{title:'茶器'})],{q:'茶'})).toHaveLength(1);
  });
  it('preserves duplicate titles and distinct attribution ahead of a partial title or a passing mention', () => {
    const page = pageCatalog(duplicates, {q:'DAILY LIGHT'}, {limit:2});
    expect(page.cases.map(c => [c.caseId,c.brandOrTeam])).toEqual([['case-1','South'],['case-2','North']]);
    expect(pageCatalog(duplicates, {q:'DAILY LIGHT'}, {limit:2,cursor:page.nextCursor}).cases.map(c=>c.caseId)).toContain('case-3');
    expect(filterCatalog([card('a',{title:'steam',brandOrTeam:'team'})], {q:'tea'})).toEqual([]);
  });
  it('bounds SQL terms independently of prompt length and never interpolates untrusted input', () => {
    const q = "prefix') OR TRUE -- " + Array.from({length:80},(_,i)=>'word'+i).join(' ');
    const compiled = snapshotScoreSql(q);
    expect(catalogQuery(q).terms).toHaveLength(16);
    expect(compiled.values.length).toBeLessThanOrEqual(66);
    expect(compiled.text).not.toContain('prefix');
    expect(compiled.text).not.toContain('word1');
    expect(snapshotScoreSql('包装'.repeat(250)).values.length).toBeLessThan(10);
  });
});

const isolated = process.env.INSPIRATION_SNAPSHOT_TEST_DATABASE_URL;
it.skipIf(!isolated)('matches JS scores and ordering for colloquial and English searches on isolated PostgreSQL', async () => {
  const target = new URL(isolated!);
  if (target.hostname !== '127.0.0.1' || target.port !== '55525' || target.pathname !== '/nova_snapshot_20261106_test' ||
      isolated !== process.env.DATABASE_URL) throw new Error('Dedicated local snapshot PostgreSQL required');
  const {Prisma, prisma} = await import('@brandai/db');
  const pool = [...inventory,...duplicates];
  const rows = pool.map(c => {
    const data = {title:c.title, summary_zh:c.summary, brand_or_team:c.brandOrTeam, tags:c.tags, claims:c.claims};
    return Prisma.sql`(${c.caseId}::text, ${catalogSearchText(data)}::text, ${JSON.stringify({title:c.title})}::jsonb)`;
  });
  for (const q of [...briefs.map(([,query])=>query), ...mismatch, 'Daily Light', 'FOOD-BEVERAGE', '茶饮', '参考']) {
    const actual = await prisma.$queryRaw<Array<{caseId:string;score:number}>>(Prisma.sql`
      WITH samples("caseId","searchText",body) AS (VALUES ${Prisma.join(rows)}),
      ranked AS (SELECT e."caseId", (${snapshotScoreSql(q)})::int AS score
        FROM samples e CROSS JOIN LATERAL (SELECT e.body AS body) r)
      SELECT * FROM ranked WHERE score>0 ORDER BY score DESC, "caseId" COLLATE "C" ASC`);
    expect(actual, q).toEqual(filterCatalog(pool,{q}).map(c=>({caseId:c.caseId,score:catalogKeywordScore(c,q)})));
  }
});
