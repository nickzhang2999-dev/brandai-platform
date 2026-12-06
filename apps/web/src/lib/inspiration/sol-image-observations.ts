import type { InspirationCaseCard } from "@brandai/contracts";
import { sourcedImageObservations } from "./catalog";
import { SOL_TOOL_CLAIM_LENGTH } from "./sol-case-knowledge";

const words = new Intl.Segmenter("zh", { granularity: "word" });
const han = /^\p{Script=Han}+$/u;
const particles = new Set("的地得了着过和与及或在对把被由又也就还才请给很是都能要将跟而从向");
const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase();
// Only link a recorded detail when its clause is readable and unambiguous.
// Case ranking and read_reference still expose the original notes, including counterevidence.
const uncertain = /是否|有无|不详|不明|难以|无法|(?:不能|未能)(?:确认|判断|辨认|确定)|不确定|不清楚|看不[清出见]|辨不清|模糊不清|如果|假如|建议|拟添加|待添加|疑似|似乎|好像|可能|或许|也许|推测|待核|待确认|被遮挡|[?？]|吗$|\b(?:unclear|unknown|uncertain|unconfirmed|whether|possibly|perhaps|might|may|obscured)\b/iu;
const absent = /没有|没见|没能|未(?:见|显示|出现|呈现|露出|观察到|发现|标出|包含|绘制)|无|缺少|缺失|缺乏|并非|不是|不(?:含|带|存在|可见|可辨)|看不到|\b(?:no|not|without|absent|missing|lacks?)\b/iu;
// A standalone qualifier applies to its sentence: “有底框，仅属推测。”
const qualifierOnly = /^(?:但|仍|尚|仅属|只是|还|目前|暂时)*(?:不确定|看不清|无法确认|待核实|待确认|推测|未能确认|unclear|unconfirmed)$/iu;
type Clause = {text: string; readable: boolean; uncertain: boolean};
type ImageObservation = {claimId: string; text: string; clauses: Clause[]};

function evidenceClauses(text: string): Clause[] {
  // Check the complete clause before trusting a prefix clipped by the tool.
  const clauses: Clause[] = [];
  for (const sentence of text.matchAll(/[^。.!！;；\n?？]+[?？]?/gu)) {
    const parts = Array.from(sentence[0].matchAll(/[^,，]+/gu));
    const qualified = /[?？]$/u.test(sentence[0]) || parts.some(part => qualifierOnly.test(normalize(part[0]).trim()));
    for (const part of parts) {
      const value = normalize(part[0]);
      clauses.push({text: value, uncertain: qualified || uncertain.test(value),
        readable: sentence.index + part.index + part[0].length <= SOL_TOOL_CLAIM_LENGTH});
    }
  }
  return clauses;
}

function detailSubject(detail: string) {
  // Check both “有底框” and “无底框” when looking for conflicting notes about 底框.
  const subject = detail.replace(/^(?:没有|并无|有|无|without\s+|with\s+|no\s+)/u, "").trim();
  return subject.length >= 2 ? subject : detail;
}

function disagrees(clause: Clause, detail: string, subject: string) {
  if (!clause.text.includes(subject)) return false;
  if (clause.uncertain) return true;
  if (absent.test(detail)) {
    // An explicitly requested absence needs that literal wording, without a second negation.
    return !absent.test(clause.text) || (clause.text.includes(detail) && absent.test(clause.text.replace(detail, "")));
  }
  const index = clause.text.indexOf(subject);
  // “海报没有标题” denies the title, while “底框不存在” denies the subject itself.
  const before = clause.text.slice(0,index);
  const after = clause.text.slice(index + subject.length).trim();
  return absent.test(before) || /^(?:并|仍|明显|完全|在图中|在本图中|在画面中|is |was )*(?:不存在|不可见|不可辨|看不到|缺失|未见|没有(?:出现|显示|呈现|$)|absent\b|missing\b|not\b)/iu.test(after);
}

function queryFeatures(query: string) {
  const strong = new Set<string>();
  const singles = new Set<string>();
  let previous = "";
  for (const { segment, isWordLike } of words.segment(normalize(query))) {
    if (!isWordLike || particles.has(segment)) {
      previous = "";
    } else if (segment.length === 1 && han.test(segment)) {
      singles.add(segment);
      if (previous) strong.add(previous + segment);
      previous = segment;
    } else {
      previous = "";
      if (segment.length < 2) continue;
      strong.add(segment);
      // Keep subwords within a segment, without making phrases across a word boundary.
      if (han.test(segment)) {
        for (let i = 0; i < segment.length - 1; i++) strong.add(segment.slice(i, i + 2));
      }
    }
  }
  const features = [...strong];
  const weak = [...singles].filter(char => !features.some(word => word.includes(char)));
  return { features, weak };
}

/** Score only the observations attributable to an individual, source-backed image. */
export function rankObservedImages(cards: readonly InspirationCaseCard[], query: string, requiredDetails: readonly string[] = []) {
  const { features, weak } = queryFeatures(query);
  const required = [...new Set(requiredDetails.map(normalize))];
  if (!required.length && features.length < 2) return [];
  const photos = cards.filter(card=>card.analysisAllowed).flatMap(card => {
    const sources = new Set(card.sources.map(source => source.sourceId));
    const imageObservations = new Map<string, ImageObservation[]>();
    for (const claim of sourcedImageObservations(card)) {
      if (claim.imageIds.length !== 1) continue;
      const id = claim.imageIds[0]!;
      const notes = imageObservations.get(id) ?? [];
      notes.push({claimId:claim.claimId, text:normalize(claim.text.slice(0,279)), clauses:evidenceClauses(claim.text)});
      imageObservations.set(id, notes);
    }
    return card.images.flatMap(image => {
      const notes = imageObservations.get(image.imageId);
      return notes && image.sourceId && sources.has(image.sourceId)
        ? [{ card, imageId: image.imageId, notes }]
        : [];
    });
  });
  if (!photos.length) return [];
  const termWeights = new Map([...features, ...weak].map(term => {
    const frequency = photos.reduce((count, photo) => count + Number(photo.notes.some(note => note.text.includes(term))), 0);
    const idf = Math.log(1 + (photos.length - frequency + 0.5) / (frequency + 0.5));
    return [term, idf * (term.length === 1 ? 0.25 : 1)] as const;
  }));
  const score = (terms: readonly string[]) => terms
    .reduce((sum,term)=>sum+termWeights.get(term)!,0);
  return photos.flatMap(({ card, imageId, notes }) => {
    const clauses = notes.flatMap(note => note.clauses);
    const disputed = (detail: string) => {
      const subject = detailSubject(detail);
      return clauses.some(clause => disagrees(clause, detail, subject));
    };
    if (required.length) {
      if (required.some(detail => uncertain.test(detail) || disputed(detail))) return [];
      const supporting = required.map(detail=>notes.find(note=>
        note.clauses.some(clause => clause.readable && clause.text.includes(detail))));
      if(supporting.some(note=>!note))return [];
      const evidence=[...new Set(supporting.map(note=>note!))];
      const matched=[...features,...weak].filter(term=>evidence.some(note=>note.text.includes(term)));
      return [{card,imageId,claimIds:evidence.map(note=>note.claimId),score:score(matched)}];
    }
    if (features.some(disputed)) return [];
    return notes.flatMap(({clauses: noteClauses,claimId})=>{
      const supported = noteClauses.filter(clause => clause.readable && !clause.uncertain);
      const mentions = (term: string) => supported.some(clause => clause.text.includes(term));
      const matched=features.filter(mentions);
      const distinct=matched.filter(term=>!matched.some(other=>other!==term && other.includes(term)));
      // A single keyword or only character overlap leaves a case available without pinning a photo.
      return distinct.length<2 ? [] : [{card,imageId,claimIds:[claimId],score:score([...matched,...weak.filter(mentions)])}];
    });
  }).sort((a,b)=>b.score-a.score || a.card.caseId.localeCompare(b.card.caseId));
}
