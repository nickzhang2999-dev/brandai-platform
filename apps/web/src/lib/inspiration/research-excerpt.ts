import { SOL_RESEARCH_EXCERPT_LENGTH } from '@brandai/contracts';

// Provider citations are stored as [caseId:claimId,...]. The designer and
// the text planner see identical local ordinals, including reordered results.
export function researchExcerpt(answer: string, citations: readonly {caseId: string}[]) {
  const numbers = new Map(citations.map((card, i) => [card.caseId, i + 1]));
  const text = answer.replace(/\[([A-Za-z0-9._-]{1,128}):[A-Za-z0-9._,-]*\]/gu,
    (_, id: string) => numbers.has(id) ? '〔参考 ' + numbers.get(id) + '〕' : '〔引用待核对〕');
  const preview = text.slice(0, SOL_RESEARCH_EXCERPT_LENGTH).replace(/[\uD800-\uDBFF]$/u, '');
  return {preview, truncated: preview.length < text.length};
}
