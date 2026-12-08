import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InspirationCaseCard } from "@brandai/contracts";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMultimodalProvider, prepareMultimodalImage, requireMultimodalRoutes, type SemanticReceipt,
} from "../src/lib/inspiration/sol-multimodal-provider";

import { runMultimodalStudy } from "../scripts/sol-multimodal-study";
import { researchJudgmentsFingerprint } from "../src/lib/inspiration/sol-retrieval-evaluation";

vi.mock("@/lib/ssrf", () => ({ assertSafePublicUrl: vi.fn() }));
vi.mock("../src/auth", () => ({ auth: vi.fn() }));

const config = {
  SOL_RAG_VL_EMBEDDING_ENDPOINT: "https://approved.example/vl/embed",
  SOL_RAG_VL_EMBEDDING_API_KEY: "test-embedding",
  SOL_RAG_VL_RERANK_ENDPOINT: "https://approved.example/vl/rerank",
  SOL_RAG_VL_RERANK_API_KEY: "test-reranker",
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const example = "data:image/jpeg;base64,YWJj";
const vector = [1, ...Array<number>(1023).fill(0)];
const reply = (output: unknown, request_id = "test-request") => Response.json({ request_id, output, usage: { total_tokens: 7 } });

describe("Omni native multimodal study provider", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const events: SemanticReceipt[] = [];
  const record = async (event: SemanticReceipt) => { events.push(event); };
  beforeEach(() => { vi.stubGlobal("fetch", fetchMock); fetchMock.mockReset(); events.length = 0; });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("fuses verified image bytes and text once and writes attributable evidence before and after transport", async () => {
    const raster = await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#5d53ce" } }).png().toBuffer();
    const image = await prepareMultimodalImage(raster);
    const sentImage = await sharp(Buffer.from(image.split(",")[1]!, "base64")).metadata();
    expect([sentImage.width, sentImage.height, sentImage.format]).toEqual([512, 256, "jpeg"]);
    fetchMock.mockImplementation(async (_, init) => {
      expect(events).toMatchObject([{ operation: "embedding", row: "case-1", stage: "started" }]);
      expect(events[0]?.inputSha256).toBe(hash(init?.body as string));
      expect(JSON.parse(init?.body as string)).toEqual({
        model: "qwen3-vl-embedding", input: { contents: [{ text: "斜构图" }, { image }] },
        parameters: { dimension: 1024, enable_fusion: true },
      });
      return reply({ embeddings: [{ embedding: vector }] });
    });
    const provider = createMultimodalProvider(requireMultimodalRoutes(config), record);
    expect((await provider.embed("case-1", { text: "斜构图", image })).value).toEqual(vector);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events[1]).toMatchObject({ stage: "returned", providerRequestId: "test-request", usage: { total_tokens: 7 } });
  });

  it("binds native multimodal rerank scores to the ordered candidate images", async () => {
    const images = [example, "data:image/jpeg;base64,ZGVm"];
    fetchMock.mockResolvedValue(reply({ results: [{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 }] }));
    const provider = createMultimodalProvider(requireMultimodalRoutes(config), record);
    expect((await provider.rerank("question", { image: example }, images)).value).toEqual([1, 0]);
    const [endpoint, request] = fetchMock.mock.calls[0]!;
    expect(endpoint).toBe(config.SOL_RAG_VL_RERANK_ENDPOINT);
    expect(request).toMatchObject({ redirect: "error", method: "POST" });
    expect(JSON.parse(request?.body as string)).toEqual({
      model: "qwen3-vl-rerank", input: { query: { image: example }, documents: images.map(image => ({ image })) },
      parameters: { top_n: 2, return_documents: false },
    });
  });

  it("preserves unknown receipts on duplicate result indices without issuing a second paid request", async () => {
    const images = [example, "data:image/jpeg;base64,ZGVm"];
    fetchMock.mockResolvedValue(reply({ results: [{ index: 0, relevance_score: 1 }, { index: 0, relevance_score: 0.1 }] }));
    const provider = createMultimodalProvider(requireMultimodalRoutes(config), record);
    await expect(provider.rerank("question", { text: "留白" }, images)).rejects.toThrow("OMNI_MULTIMODAL_PROVIDER_RESULT_UNCONFIRMED");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events.map(event => event.stage)).toEqual(["started", "unknown"]);
    expect(events[1]).toMatchObject({ providerRequestId: "test-request", status: 200 });
  });

  it("retains the upstream receipt for a failed HTTP status without counting it as a result",async()=>{
    const provider=createMultimodalProvider(requireMultimodalRoutes(config),record);
    const body={request_id:"retained-http-receipt",output:{results:[{index:0,relevance_score:1}]}};
    fetchMock.mockResolvedValue(Response.json(body,{status:409}));
    await expect(provider.rerank("query",{text:"contrast"},[example])).rejects.toThrow("OMNI_MULTIMODAL_PROVIDER_RESULT_UNCONFIRMED");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toMatchObject({stage:"unknown",status:409,providerRequestId:body.request_id});
  });

  it("validates both providers in four journaled calls without paying for the other cases", async () => {
    const cases: InspirationCaseCard[] = Array.from({ length: 200 }, (_, i) => ({
      libraryId: "library", caseId: "gallery-" + i, revision: 1, title: "馆藏 " + i,
      summary: "开放馆藏的视觉资料", brandOrTeam: "馆藏", analysisAllowed: true, tags: {},
      images: [{ imageId: "photo", url: "/photo", sourceId: "public-source" }],
      sources: [{ sourceId: "public-source", url: "https://museum.example/catalogue" }], claims: [],
    }));
    const corpus = "a".repeat(64);
    const args = { workspaceId: "work", projectId: "project", userId: "tester", corpusSha256: corpus,
      queries: [{ id: "query", query: "斜构图", image: { caseId: "gallery-0", imageId: "photo" }, relevant: ["gallery-1"] }] };
    const fixture = await sharp({ create: { width: 12, height: 8, channels: 3, background: "green" } }).png().toBuffer();
    const directory = await mkdtemp(join(tmpdir(), "tests-only-canary-"));
    const journal = join(directory, "trial.private.jsonl");
    for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value);
    vi.stubEnv("SOL_RAG_MULTIMODAL_CORPUS_SHA256", corpus);
    vi.stubEnv("SOL_RAG_MULTIMODAL_JUDGMENTS_SHA256", researchJudgmentsFingerprint(args, corpus));
    vi.stubEnv("SOL_RAG_MULTIMODAL_MAX_REQUESTS", "4");
    try {
      fetchMock.mockResolvedValueOnce(reply({ embeddings: [{ embedding: vector }] }, "receipt-a"));
      fetchMock.mockResolvedValueOnce(reply({ embeddings: [{ embedding: vector }] }, "receipt-b"));
      fetchMock.mockResolvedValueOnce(reply({ embeddings: [{ embedding: vector }] }, "receipt-query"));
      fetchMock.mockResolvedValueOnce(reply({ results: [{ index: 0, relevance_score: 0.9 }, { index: 1, relevance_score: 0.5 }] }, "receipt-rerank"));
      const result = await runMultimodalStudy({ args, corpus, cases, outputPath: journal, canary: true,
        checkScope: async () => {}, readSignedPhoto: async () => fixture });
      expect(result).toMatchObject({ status: "provider_canary_confirmed", confirmedPosts: 4, relevanceJudged: false });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      const entries = (await readFile(journal, "utf8")).trim().split("\n").map(line => JSON.parse(line));
      expect(entries.filter(x => x.stage === "returned").map(x => x.providerRequestId))
        .toEqual(["receipt-a", "receipt-b", "receipt-query", "receipt-rerank"]);
      expect(entries.at(-1)).toMatchObject({ kind: "complete", rerankedCases: 2 });
    } finally {
      await rm(journal, { force: true });
      // The isolated test only owns the named journal and its empty temporary directory.
      await rmdir(directory);
    }
  });

  it("requires dedicated route bindings and rejects image URLs without sending a request", () => {
    expect(() => requireMultimodalRoutes({ ...config, SOL_RAG_VL_RERANK_API_KEY: undefined })).toThrow("OMNI_MULTIMODAL_BINDINGS_REQUIRED");
    const provider = createMultimodalProvider(requireMultimodalRoutes(config), record);
    expect(() => provider.embed("case-1", { image: "https://unverified.example/catalog.png" })).toThrow("OMNI_MULTIMODAL_IMAGE_OUT_OF_BOUNDS");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
