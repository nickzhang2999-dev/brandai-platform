import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { assertSafePublicUrl } from "@/lib/ssrf";
import { boundedBody } from "./config";
import { validVector } from "./semantic";

type Route = { endpoint: string; key: string };
type Modality = { text: string } | { image: string };
type Input = { text?: string; image?: string };
export type SemanticOperation = "embedding" | "rerank";

const embeddingModel = "qwen3-vl-embedding";
const rerankModel = "qwen3-vl-rerank";
const dimensions = 1024;
const maxTextLength = 3500;
const maxImageBytes = 512 * 1024;
const maxShortlist = 20;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

const usageSchema = z.object({
  input_tokens: z.number().int().nonnegative().safe().optional(),
  image_tokens: z.number().int().nonnegative().safe().optional(),
  total_tokens: z.number().int().nonnegative().safe().optional(),
});
const providerReceipt = z.object({request_id:z.string().regex(/^[a-z0-9-]{1,128}$/i),usage:usageSchema.optional()});
const envelope = providerReceipt.extend({
  output: z.unknown(),
  code: z.never().optional(),
});
const embeddingOutput = z.object({
  embeddings: z.array(z.object({ embedding: z.unknown() })).length(1),
});
const rerankOutput = z.object({
  results: z.array(z.object({ index: z.number().int().nonnegative(), relevance_score: z.number().finite() })).max(maxShortlist),
});

export type SemanticReceipt = {
  operation: SemanticOperation;
  row: string;
  inputSha256: string;
  stage: "started" | "returned" | "unknown";
  elapsedMs?: number;
  providerRequestId?: string;
  usage?: z.infer<typeof usageSchema>;
  status?: number;
};
type RecordEvent = (event: SemanticReceipt) => Promise<void>;

function approvedRoute(endpoint: string | undefined, key: string | undefined): Route | null {
  if (!endpoint || !key) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        (url.port && url.port !== "443")) return null;
    return { endpoint: url.toString(), key };
  } catch {
    return null;
  }
}

export function requireMultimodalRoutes(env = process.env) {
  const embedding = approvedRoute(env.SOL_RAG_VL_EMBEDDING_ENDPOINT, env.SOL_RAG_VL_EMBEDDING_API_KEY);
  const rerank = approvedRoute(env.SOL_RAG_VL_RERANK_ENDPOINT, env.SOL_RAG_VL_RERANK_API_KEY);
  if (!embedding || !rerank) throw new Error("OMNI_MULTIMODAL_BINDINGS_REQUIRED");
  return { embedding, rerank };
}

export async function prepareMultimodalImage(bytes: Buffer) {
  if (!bytes.length || bytes.length > 24 * 1024 * 1024) throw new Error("OMNI_MULTIMODAL_IMAGE_OUT_OF_BOUNDS");
  const resized = await sharp(bytes, { limitInputPixels: 40_000_000, failOn: "error" }).timeout({ seconds: 6 })
    .rotate().resize(512, 512, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#fff" }).jpeg({ quality: 83 }).toBuffer();
  return "data:image/jpeg;base64," + resized.toString("base64");
}

function toModalities({ text, image }: Input): Modality[] {
  const items: Modality[] = [];
  if (text?.trim()) {
    if (text.length > maxTextLength) throw new Error("OMNI_MULTIMODAL_TEXT_OUT_OF_BOUNDS");
    items.push({ text: text.trim() });
  }
  if (image) {
    if (image.length > maxImageBytes * 4 / 3 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image))
      throw new Error("OMNI_MULTIMODAL_IMAGE_OUT_OF_BOUNDS");
    items.push({ image });
  }
  if (!items.length) throw new Error("OMNI_MULTIMODAL_EMPTY_INPUT");
  return items;
}

export function createMultimodalProvider(routes: ReturnType<typeof requireMultimodalRoutes>, record: RecordEvent) {
  async function post<T>(operation: SemanticOperation, row: string, body: object, parse: (output: unknown) => T) {
    const route = routes[operation];
    await assertSafePublicUrl(route.endpoint);
    const bytes = JSON.stringify(body);
    const base = { operation, row, inputSha256: digest(bytes) };
    await record({ ...base, stage: "started" });
    const start = performance.now();
    let status: number | undefined;
    let requestId: string | undefined;
    let usage: z.infer<typeof usageSchema> | undefined;
    let value: T;
    try {
      const response = await fetch(route.endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
        headers: { Authorization: `Bearer ${route.key}`, "Content-Type": "application/json" }, body: bytes,
      });
      status = response.status;
      const payload:unknown = JSON.parse((await boundedBody(response, 512 * 1024,{readErrorBody:true})).toString("utf8"));
      const receipt=providerReceipt.safeParse(payload);
      if(receipt.success){requestId=receipt.data.request_id;usage=receipt.data.usage;}
      if(!response.ok)throw new Error("OMNI_MULTIMODAL_PROVIDER_HTTP_ERROR");
      const raw = envelope.parse(payload);
      value = parse(raw.output);
    } catch {
      // A provider may have processed a request even when transport/response validation fails.
      await record({ ...base, stage: "unknown", elapsedMs: performance.now() - start, status, providerRequestId: requestId, usage });
      throw new Error("OMNI_MULTIMODAL_PROVIDER_RESULT_UNCONFIRMED");
    }
    const elapsedMs = performance.now() - start;
    await record({ ...base, stage: "returned", elapsedMs, status, providerRequestId: requestId, usage });
    return { value, elapsedMs };
  }

  return {
    dimensions, embeddingModel, rerankModel,
    embed(row: string, input: Input) {
      const contents = toModalities(input);
      return post("embedding", row, { model: embeddingModel, input: { contents },
        parameters: { dimension: dimensions, enable_fusion: contents.length > 1 } }, output => {
        const vector = embeddingOutput.parse(output).embeddings[0]!.embedding;
        if (!validVector(vector, dimensions)) throw new Error("INVALID_MULTIMODAL_VECTOR");
        return vector;
      });
    },
    rerank(row: string, query: Required<Pick<Input, "text">> | Required<Pick<Input, "image">>, images: string[]) {
      const queries = toModalities(query);
      if (queries.length !== 1 || !images.length || images.length > maxShortlist)
        throw new Error("OMNI_MULTIMODAL_RERANK_INPUT_OUT_OF_BOUNDS");
      const documents = images.map(image => toModalities({ image })[0]!);
      return post("rerank", row, { model: rerankModel, input: { query: queries[0], documents },
        parameters: { top_n: documents.length, return_documents: false } }, output => {
        const results = rerankOutput.parse(output).results;
        if (results.length !== documents.length || new Set(results.map(item => item.index)).size !== documents.length ||
            results.some(item => item.index >= documents.length)) throw new Error("UNBOUND_MULTIMODAL_RANK");
        return [...results].sort((a, b) => b.relevance_score - a.relevance_score || a.index - b.index).map(item => item.index);
      });
    },
  };
}
