import { open } from "node:fs/promises";
import type { InspirationCaseCard } from "@brandai/contracts";
import { caseEmbeddingText, catalogKeywordScore } from "../src/lib/inspiration/catalog";
import { rankEmbeddings, rankHybrid, type CachedEmbedding } from "../src/lib/inspiration/semantic";
import {
  createMultimodalProvider, prepareMultimodalImage, requireMultimodalRoutes,
  type SemanticReceipt,
} from "../src/lib/inspiration/sol-multimodal-provider";
import {
  appearanceSeed, judgeResearchRanking, researchJudgmentsFingerprint, researchQueryHandle, type RetrievalExperiment,
} from "../src/lib/inspiration/sol-retrieval-evaluation";
import { sourceBackedImages } from "../src/lib/inspiration/sol-retrieval";

const cutoff = 20;
const methods = ["keyword", "multimodal", "hybrid", "rerank", "hybridRerank"] as const;
type Method = typeof methods[number];
type QueryReceipt = {
  queryNumber: number;
  queryHandle: string;
  modality: "text" | "image" | "image+text";
  rerankQueryModality: "text" | "image";
  metrics: Record<Method, ReturnType<typeof judgeResearchRanking>>;
  coverJudgmentsAt5: Record<string, (boolean | null)[]>;
  rankMs: number;
  embeddingMs: number;
  rerankMs: number;
};

function mean(values: number[]) { return values.reduce((sum, value) => sum + value, 0) / values.length; }
function p95(values: number[]) { return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]; }

type FrozenStudy = {
  args: RetrievalExperiment;
  corpus: string;
  cases: InspirationCaseCard[];
  outputPath?: string;
  canary?: boolean;
  checkScope: () => Promise<void>;
  readSignedPhoto: (card: InspirationCaseCard, imageId: string) => Promise<Buffer>;
};

/** Explicit operator-run experiment, independent of the serving search path and legacy text caches. */
export async function runMultimodalStudy({ args, corpus, cases, outputPath, canary = false, checkScope, readSignedPhoto }: FrozenStudy) {
  const judgments = researchJudgmentsFingerprint(args, corpus);
  if (args.corpusSha256 !== corpus || args.judgmentsSha256 && args.judgmentsSha256 !== judgments ||
      outputPath && (process.env.SOL_RAG_MULTIMODAL_CORPUS_SHA256 !== corpus ||
        process.env.SOL_RAG_MULTIMODAL_JUDGMENTS_SHA256 !== judgments))
    throw new Error("OMNI_MULTIMODAL_FROZEN_SCOPE_REQUIRED");
  const coverIds = new Map(cases.map(card => [card.caseId, sourceBackedImages(card)[0]?.imageId]));
  const byCase = new Map(cases.map(card => [card.caseId, card]));
  if (cases.length < 200 || !args.queries.length || cases.some(card => !card.analysisAllowed || !coverIds.get(card.caseId)) ||
      args.queries.some(query => !query.query.trim() && !appearanceSeed(query)))
    throw new Error("OMNI_MULTIMODAL_CORPUS_INCOMPLETE");
  if (canary && !outputPath) throw new Error("OMNI_MULTIMODAL_CANARY_JOURNAL_REQUIRED");
  const canaryQuery = canary ? args.queries.find(query => appearanceSeed(query) && query.query.trim()) : undefined;
  if (canary && !canaryQuery) throw new Error("OMNI_MULTIMODAL_CANARY_NEEDS_TEXT_AND_IMAGE");
  const requestCount = canary ? 4 : cases.length + 2 * args.queries.length;
  const cap = Number(process.env.SOL_RAG_MULTIMODAL_MAX_REQUESTS);
  if (outputPath && (!Number.isSafeInteger(cap) || cap < requestCount || cap > 700))
    throw new Error("OMNI_MULTIMODAL_BUDGET_REQUIRED");
  const routes = outputPath ? requireMultimodalRoutes() : null;
  const canaryCases=canaryQuery ? cases.filter(card=>card.caseId!==appearanceSeed(canaryQuery)!.caseId).slice(0,2) : [];
  // Read exactly the materials paid requests will use, after the frozen corpus has passed identity checks.
  const previews = new Map<string, Map<string, string>>();
  async function loadPhoto(caseId: string, imageId: string) {
    const images = previews.get(caseId) ?? new Map<string, string>();
    previews.set(caseId, images);
    let image = images.get(imageId);
    if (!image) {
      const card = byCase.get(caseId);
      if (!card) throw new Error("OMNI_MULTIMODAL_PHOTO_OUTSIDE_CORPUS");
      image = await prepareMultimodalImage(await readSignedPhoto(card, imageId));
      images.set(imageId, image);
    }
    return image;
  }
  for (const card of canaryQuery ? canaryCases : cases) await loadPhoto(card.caseId, coverIds.get(card.caseId)!);
  for (const query of canaryQuery ? [canaryQuery] : args.queries) {
    const seed = appearanceSeed(query);
    if (seed) await loadPhoto(seed.caseId, seed.imageId);
  }
  await checkScope();
  if (!outputPath || !routes) return { status: "frozen_inputs_validated", corpus, judgments,
    cases: cases.length, queries: args.queries.length, photoInputs: [...previews.values()].reduce((n, images) => n + images.size, 0),
    plannedPosts: requestCount, providerPosts: 0 };
  const journal = await open(outputPath, "wx", 0o600);
  const usage: SemanticReceipt[] = [];
  const write = async (data: unknown) => { await journal.writeFile(JSON.stringify(data) + "\n"); await journal.sync(); };
  try {
    const provider = createMultimodalProvider(routes, async event => {
      await write({ kind: "provider", ...event });
      if (event.stage === "returned") usage.push(event);
    });
    const { dimensions, embeddingModel, rerankModel } = provider;
    await write({ kind: "start", format: "omni-multimodal-study-v1", corpus, judgments, cutoff,
      mode: canary ? "canary" : "comparison", models: { embeddingModel, rerankModel, dimensions }, plannedPosts: requestCount });
    if (canaryQuery) {
      const seed = appearanceSeed(canaryQuery)!;
      const row = researchQueryHandle(args, corpus, canaryQuery);
      const image = await loadPhoto(seed.caseId, seed.imageId);
      // Verify both real operations before paying to embed the full collection. This sample has no relevance claim.
      const candidatePhotos = [];
      for (const [index, card] of canaryCases.entries()) {
        const preview = await loadPhoto(card.caseId, coverIds.get(card.caseId)!);
        await checkScope();
        await provider.embed("canary-case-" + (index + 1), { text: caseEmbeddingText(card), image: preview });
        candidatePhotos.push(preview);
      }
      await checkScope();
      const query = await provider.embed(row, { text: canaryQuery.query, image });
      await checkScope();
      const ranking = await provider.rerank(row, { image }, candidatePhotos);
      await checkScope();
      const summary = { status: "provider_canary_confirmed", corpus, judgments, confirmedPosts: usage.length,
        embeddingMs: query.elapsedMs, rerankMs: ranking.elapsedMs, rerankedCases: ranking.value.length,
        relevanceJudged: false, billedCost: null };
      await write({ kind: "complete", ...summary });
      return summary;
    }
    const vector = (values: number[]): CachedEmbedding => ({ space: embeddingModel, dimensions, vector: values });
    const gallery = new Map<string, { preview: string; embedding: CachedEmbedding }>();
    for (const [i, card] of cases.entries()) {
      const preview = await loadPhoto(card.caseId, coverIds.get(card.caseId)!);
      await checkScope();
      const result = await provider.embed(`case-${i + 1}`, { text: caseEmbeddingText(card), image: preview });
      gallery.set(card.caseId, { preview, embedding: vector(result.value) });
    }

    const rows: QueryReceipt[] = [];
    for (const [i, query] of args.queries.entries()) {
      const seed = appearanceSeed(query);
      const image = seed && await loadPhoto(seed.caseId, seed.imageId);
      const text = query.query.trim();
      const row = researchQueryHandle(args, corpus, query);
      await checkScope();
      const returned = await provider.embed(row, { text, image });
      const start = performance.now();
      const candidates = cases.filter(card => card.caseId !== query.image?.caseId).map(card => ({
        caseId: card.caseId, allowed: true, keywordScore: catalogKeywordScore(card, text),
        embedding: gallery.get(card.caseId)!.embedding,
      }));
      const queryVector = vector(returned.value);
      const keyword = [...candidates].filter(item => item.keywordScore > 0)
        .sort((a, b) => b.keywordScore - a.keywordScore || a.caseId.localeCompare(b.caseId)).slice(0, cutoff).map(item => item.caseId);
      const multimodal = rankEmbeddings(queryVector, candidates).slice(0, cutoff).map(item => item.caseId);
      const hybrid = rankHybrid(candidates, queryVector, cutoff).cases.map(item => item.caseId);
      const rankMs = performance.now() - start;
      await checkScope();
      const secondPass = await provider.rerank(row, image ? { image } : { text }, hybrid.map(id => gallery.get(id)!.preview));
      const rerank = secondPass.value.map(index => hybrid[index]!);
      // Native Qwen reranks one query modality. Test retaining the original mixed
      // intent alongside the visual ranking, using the same request and judgments.
      const rerankPositions=new Map(rerank.map((id,index)=>[id,index]));
      const hybridRerank=image && text ? hybrid.map((id,index)=>({id,score:
        1/(61+index)+1/(61+(rerankPositions.get(id)??cutoff))}))
        .sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).map(item=>item.id) : rerank;
      const relevant = new Set(query.relevant);
      const lists = { keyword, multimodal, hybrid, rerank, hybridRerank };
      const metrics = Object.fromEntries(methods.map(method => [method, judgeResearchRanking(lists[method], relevant)])) as
        Record<Method, ReturnType<typeof judgeResearchRanking>>;
      const imageLabels = new Map((query.imageJudgments ?? []).map(label => [JSON.stringify([label.caseId, label.imageId]), label.relevant]));
      const coverJudgmentsAt5 = Object.fromEntries(methods.map(method => [method, lists[method].slice(0, 5).map(caseId =>
        method === "keyword" ? null : imageLabels.get(JSON.stringify([caseId, coverIds.get(caseId)])) ?? null)]));
      const receipt: QueryReceipt = { queryNumber: i + 1, queryHandle: row, modality: image ? text ? "image+text" : "image" : "text",
        rerankQueryModality: image ? "image" : "text", metrics, coverJudgmentsAt5,
        rankMs, embeddingMs: returned.elapsedMs, rerankMs: secondPass.elapsedMs };
      await write({ kind: "query", ...receipt, ranks: lists });
      rows.push(receipt);
    }
    await checkScope();
    const totals = methods.map(method => {
      const measures = rows.map(row => row.metrics[method]);
      return { method, queries: measures.length, hitAt5: mean(measures.map(row => row.hitAt5)),
        recallAt10: mean(measures.map(row => row.recallAt10)), mrrAt20: mean(measures.map(row => row.mrr)),
        ndcgAt10: mean(measures.map(row => row.ndcgAt10)) };
    });
    const summary = { corpus, judgments, queries: rows.length, cases: gallery.size, cutoff, totals,
      timingMs: { embeddingP95: p95(rows.map(row => row.embeddingMs)), rerankP95: p95(rows.map(row => row.rerankMs)),
        localRankingP95: p95(rows.map(row => row.rankMs)) },
      usage: (["embedding", "rerank"] as const).map(operation => {
        const receipts = usage.filter(event => event.operation === operation);
        return { operation, confirmedPosts: receipts.length,
          reportedTotalTokens: receipts.reduce((sum, event) => sum + (event.usage?.total_tokens ?? 0), 0),
          receiptsMissingTotalTokens: receipts.filter(event => event.usage?.total_tokens === undefined).length,
          billedCost: null };
      }),
    };
    await write({ kind: "complete", ...summary });
    return { ...summary, rows };
  } finally {
    await journal.close();
  }
}
