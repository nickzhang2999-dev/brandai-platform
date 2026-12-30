import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ assets: vi.fn(), read: vi.fn(), inspect: vi.fn() }));
vi.mock("../../../packages/db/src/index", () => ({ prisma: { asset: { findMany: f.assets } } }));
vi.mock("../src/lib/api", () => ({ ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } } }));
vi.mock("../src/lib/studio-generation-artifacts-image", () => ({ readArtifactImageBytes: f.read, inspectArtifactImage: f.inspect }));
import { inlineStudioGenerationReferences, studioProviderParams } from "../src/lib/studio-generation-references";
beforeEach(() => { vi.resetAllMocks(); f.assets.mockResolvedValue([{ id: "asset", url: "http://private-minio/w/object", storageKey: "w/object" }]); f.read.mockResolvedValue(Buffer.from("bytes")); f.inspect.mockResolvedValue({ mimeType: "image/png", sha256: "a".repeat(64) }); });
describe("private source transport and public audit", () => {
  const refs = [{ url: "http://private-minio/w/object", source: "asset:asset", polarity: "positive" as const, mode: "STRICT" as const, note: "ASSET_USAGE:ADAPTIVE:1" }];
  it("uses actual authenticated object bytes for provider and only identity/hash for audit", async () => {
    const signal = new AbortController().signal;
    const result = await inlineStudioGenerationReferences("w", refs, signal, { asset: "a".repeat(64) });
    expect(f.assets).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ workspaceId: "w", availableForGeneration: true, deprecatedAt: null }) }));
    expect(f.read).toHaveBeenCalledWith({ imageUrl: refs[0].url, objectKey: "w/object" }, signal);
    expect(result.references[0].url).toBe("data:image/png;base64,Ynl0ZXM=");
    expect(JSON.stringify(result.audit)).not.toMatch(/private-minio|data:image/); expect(result.audit[0]).toMatchObject({ assetId: "asset", sha256: "a".repeat(64) });
  });
  it("fails missing/foreign/ambiguous sources and invalid brand logos rather than omitting them", async () => {
    f.assets.mockResolvedValue([]); await expect(inlineStudioGenerationReferences("w", refs, new AbortController().signal, { asset: "a".repeat(64) })).rejects.toThrow(); expect(f.read).not.toHaveBeenCalled();
    f.assets.mockResolvedValue([{ id: "asset", url: refs[0].url, storageKey: "w/key" }]); f.inspect.mockRejectedValue(new Error("SVG unsupported")); await expect(inlineStudioGenerationReferences("w", refs, new AbortController().signal, { asset: "a".repeat(64) })).rejects.toThrow("SVG unsupported");
  });
  it("never copies upstream request echoes, base64 or signed URL params into visible version metadata", () => {
    expect(studioProviderParams({ actualWidth: 20, model: "model", request: { secret: true }, appliedReferenceImages: refs, quality: "data:image/png;base64,raw", provider: "https://signed/x" })).toEqual({ actualWidth: 20, model: "model" });
  });
  it("rejects changed bytes under the same accepted object key before producing a provider reference", async () => {
    f.inspect.mockResolvedValue({ mimeType: "image/png", sha256: "b".repeat(64) });
    await expect(inlineStudioGenerationReferences("w", refs, new AbortController().signal, { asset: "a".repeat(64) })).rejects.toMatchObject({ status: 422 });
    expect(f.read).toHaveBeenCalledWith({ imageUrl: refs[0].url, objectKey: "w/object" }, expect.any(AbortSignal));
  });
  it("rejects a missing or malformed expected SHA instead of downgrading to URL identity", async () => {
    for (const expected of [undefined, {}, { asset: "missing" }]) {
      await expect(inlineStudioGenerationReferences("w", refs, new AbortController().signal, expected)).rejects.toMatchObject({ status: 422 });
    }
    expect(f.read).not.toHaveBeenCalled();
  });
  it("rejects an accepted active asset dropped from the final reference payload, even if present as a brand reference", async () => {
    const expected = { asset: "a".repeat(64) };
    await expect(inlineStudioGenerationReferences("w", [], new AbortController().signal, expected)).rejects.toMatchObject({ status: 422 });
    await expect(inlineStudioGenerationReferences("w", [{ ...refs[0], source: "brand_rule:logo" }], new AbortController().signal, expected)).rejects.toMatchObject({ status: 422 });
    expect(f.read).not.toHaveBeenCalled();
  });
  it("keeps brand-only source preflight without inventing an accepted workflow digest", async () => {
    const result = await inlineStudioGenerationReferences("w", [{ ...refs[0], source: "brand_rule:logo" }], new AbortController().signal, {});
    expect(result.audit[0]).toMatchObject({ assetId: "asset", sha256: "a".repeat(64) });
    expect(result.references[0].url).toBe("data:image/png;base64,Ynl0ZXM=");
  });
});

describe("bounded private reference preparation", () => {
  const ids = ["a", "b", "c", "d"];
  const assets = ids.map(id => ({ id, url: "http://private/" + id, storageKey: "w/" + id, sizeBytes: 1000 }));
  const refs = assets.map(({ id, url }) => ({ url, source: "asset:" + id, polarity: "positive" as const }));
  const expected = Object.fromEntries(ids.map(id => [id, id.repeat(64)]));
  const prepare = (signal = new AbortController().signal) => inlineStudioGenerationReferences("w", refs, signal, expected);
  beforeEach(() => {
    f.assets.mockResolvedValue(assets);
    f.read.mockImplementation(async ({ objectKey }) => Buffer.from(objectKey.slice(-1)));
    f.inspect.mockImplementation(async (body: Buffer) => ({ mimeType: "image/png", sha256: body.toString().repeat(64) }));
  });
  it("overlaps two reads, but validates and serializes the exact references in order", async () => {
    let finishFirst!: (body: Buffer) => void;
    f.read.mockImplementationOnce(() => new Promise<Buffer>(done => { finishFirst = done; }));
    const result = prepare();
    await vi.waitFor(() => expect(f.read).toHaveBeenCalledTimes(2));
    expect(f.inspect).not.toHaveBeenCalled();
    finishFirst(Buffer.from("a"));
    const { references, audit } = await result;
    expect(f.read).toHaveBeenCalledTimes(4);
    expect(references).toEqual(refs.map((ref, i) => ({ ...ref, url: "data:image/png;base64," + Buffer.from(ids[i]!).toString("base64") })));
    expect(audit.map(item => item.assetId)).toEqual(ids);
  });
  it("rejects ambiguous or out-of-scope sources before starting either read", async () => {
    f.assets.mockResolvedValue(assets.slice(0, 3));
    await expect(prepare()).rejects.toMatchObject({ status: 422 });
    expect(f.read).not.toHaveBeenCalled();
  });
  it("cancels the second read on a digest mismatch and never starts the next pair", async () => {
    f.inspect.mockResolvedValueOnce({ mimeType: "image/png", sha256: "f".repeat(64) });
    let sibling: AbortSignal | undefined;
    f.read.mockResolvedValueOnce(Buffer.from("a")).mockImplementationOnce((_, signal: AbortSignal) => {
      sibling = signal;
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    await expect(prepare()).rejects.toMatchObject({ status: 422 });
    expect(sibling?.aborted).toBe(true);
    expect(f.read).toHaveBeenCalledTimes(2);
  });
  it("observes an early second failure without losing it or starting later reads", async () => {
    f.read.mockResolvedValueOnce(Buffer.from("a")).mockRejectedValueOnce(new Error("second unavailable"));
    await expect(prepare()).rejects.toThrow("second unavailable");
    expect(f.inspect).toHaveBeenCalledOnce();
    expect(f.read).toHaveBeenCalledTimes(2);
  });
  it("accounts for actual bytes even if the stored sizes are stale", async () => {
    f.read.mockResolvedValueOnce({ length: 32 * 1024 * 1024, toString: () => "a" });
    await expect(prepare()).rejects.toThrow("32MB");
    expect(f.inspect).toHaveBeenCalledOnce();
    expect(f.read).toHaveBeenCalledTimes(2);
  });
  it.each([{ sizeBytes: 0 }, { sizeBytes: 5 * 1024 * 1024 }, { storageKey: "https://external.invalid/source" }])(
    "keeps non-local, large or unknown-size inputs sequential (%j)", async change => {
      f.assets.mockResolvedValue([{ ...assets[0], ...change }, ...assets.slice(1)]);
      f.read.mockRejectedValueOnce(new Error("first failure"));
      await expect(prepare()).rejects.toThrow("first failure");
      expect(f.read).toHaveBeenCalledOnce();
    });
});
