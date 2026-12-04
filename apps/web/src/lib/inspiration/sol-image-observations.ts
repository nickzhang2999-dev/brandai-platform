import type { InspirationCaseCard } from "@brandai/contracts";
import { sourcedImageObservations } from "./catalog";

const words = new Intl.Segmenter("zh", { granularity: "word" });
const han = /^\p{Script=Han}+$/u;
const particles = new Set("的地得了着过和与及或在对把被由又也就还才请给很是都能要将跟而从向");
const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase();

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
export function rankObservedImages(cards: readonly InspirationCaseCard[], query: string) {
  const { features, weak } = queryFeatures(query);
  if (features.length < 2) return [];
  const photos = cards.flatMap(card => {
    const sources = new Set(card.sources.map(source => source.sourceId));
    const imageObservations = new Map<string, Map<string, string>>();
    for (const claim of sourcedImageObservations(card)) {
      if (claim.imageIds.length !== 1) continue;
      const id = claim.imageIds[0]!;
      const notes = imageObservations.get(id) ?? new Map<string, string>();
      // Match the excerpt returned as evidence by read_reference.
      const excerpt = normalize(claim.text.slice(0, 279));
      if (!notes.has(excerpt)) notes.set(excerpt, claim.claimId);
      imageObservations.set(id, notes);
    }
    return card.images.flatMap(image => {
      const notes = imageObservations.get(image.imageId);
      return notes && image.sourceId && sources.has(image.sourceId)
        ? [{ card, imageId: image.imageId, notes: [...notes].map(([text, claimId])=>({text,claimId})) }]
        : [];
    });
  });
  if (!photos.length) return [];
  const termWeights = new Map([...features, ...weak].map(term => {
    const frequency = photos.reduce((count, photo) => count + Number(photo.notes.some(note => note.text.includes(term))), 0);
    const idf = Math.log(1 + (photos.length - frequency + 0.5) / (frequency + 0.5));
    return [term, idf * (term.length === 1 ? 0.25 : 1)] as const;
  }));
  return photos.flatMap(({ card, imageId, notes }) => notes.flatMap(({text,claimId}) => {
    const matched = features.filter(term => text.includes(term));
    const distinct = matched.filter(term => !matched.some(other => other !== term && other.includes(term)));
    // A single keyword or only character overlap leaves the case available without pinning a photograph.
    if (distinct.length < 2) return [];
    const score = [...matched, ...weak.filter(term => text.includes(term))]
      .reduce((sum, term) => sum + termWeights.get(term)!, 0);
    return [{ card, imageId, claimId, score }];
  })).sort((a, b) => b.score - a.score || a.card.caseId.localeCompare(b.card.caseId));
}
