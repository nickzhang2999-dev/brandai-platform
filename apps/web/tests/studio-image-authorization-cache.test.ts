import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  membership: vi.fn(), asset: vi.fn(), version: vi.fn(), object: vi.fn(),
}));
vi.mock("@brandai/db", () => ({ prisma: {
  asset: { findUnique: f.asset }, generationVersion: { findFirst: f.version },
} }));
vi.mock("@/lib/api", () => ({
  requireUser: async () => ({ id: "viewer" }),
  ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } },
  handleError: (e: { status?: number }) => Response.json({}, { status: e.status ?? 500 }),
}));
vi.mock("@/lib/workspace", () => ({ requireWorkspaceRole: f.membership, requireOwnedWorkspace: f.membership }));
vi.mock("@/lib/ssrf", () => ({ safeFetch: vi.fn() }));
vi.mock("@/lib/s3", () => ({ getObjectStream: f.object }));
vi.mock("@/lib/settings", () => ({ getEffectiveStorage: async () => ({ configured: false, publicUrl: "" }) }));
vi.mock("@/lib/queue", () => ({ enqueueImagePreview: vi.fn() }));
vi.mock("@/lib/studio-decomposition", () => ({ readStudioLayerAsset: vi.fn() }));
import { GET as asset } from "../src/app/api/workspaces/[wsId]/assets/[assetId]/raw/route";
import { GET as version } from "../src/app/api/workspaces/[wsId]/versions/[versionId]/preview/route";

const requests = {
  asset: (r: Request) => asset(r, { params: Promise.resolve({ wsId: "studio", assetId: "a" }) }),
  version: (r: Request) => version(r, { params: Promise.resolve({ wsId: "studio", versionId: "v" }) }),
};
const url = "http://localhost/image?w=320";
beforeEach(() => {
  vi.resetAllMocks();
  f.membership.mockResolvedValue({ role: "VIEWER" });
  const row = { id: "a", workspaceId: "studio", storageKey: "a.png", previewStorageKey: "a.webp" };
  f.asset.mockResolvedValue(row);
  f.version.mockResolvedValue({ imageUrl: "", mirrorAsset: row });
  f.object.mockImplementation(async () => ({ body: Readable.from([Buffer.from("image")]) }));
});

describe("Studio private image cache", () => {
  it("rechecks membership and current object identity before reusing an original", async () => {
    const read = (tag?: string) => requests.asset(new Request("http://localhost/image", {
      headers: tag ? { "If-None-Match": tag } : {},
    }));
    const first = '"object-1"';
    const stream = Readable.from([Buffer.from("same")]);
    f.object
      .mockResolvedValueOnce({ contentType: "image/png", etag: first, body: Readable.from([Buffer.from("first")]) })
      .mockResolvedValueOnce({ contentType: "image/png", etag: first, body: stream })
      .mockResolvedValueOnce({ contentType: "image/png", etag: '"object-2"', body: Readable.from([Buffer.from("updated")]) });
    const initial = await read();
    expect(initial.status).toBe(200);
    expect(await initial.text()).toBe("first");
    const reused = await read(first);
    expect(reused.status).toBe(304);
    expect(reused.body).toBeNull();
    expect(stream.destroyed).toBe(true);
    for (const reply of [initial, reused]) {
      expect(reply.headers.get("cache-control")).toBe("private, no-cache, must-revalidate");
      expect(reply.headers.get("vary")).toBe("Cookie");
      expect(reply.headers.get("etag")).toBe(first);
    }
    const changed = await read(first);
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).toBe('"object-2"');
    expect(await changed.text()).toBe("updated");
    f.membership.mockRejectedValueOnce({ status: 404 });
    expect((await read('"object-2"')).status).toBe(404);
    expect(f.object).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["image/png", undefined], ["image/png", 'W/"old"'], ["image/png", "unquoted"],
    ["image/svg+xml", '"valid"'], ["text/html", '"valid"'],
  ])("does not cache %s with validator %s", async (contentType, etag) => {
    f.object.mockResolvedValueOnce({ contentType, etag, body: Readable.from([Buffer.from("file")]) });
    const response = await requests.asset(new Request("http://localhost/image"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.has("etag")).toBe(false);
  });

  it.each(["asset", "version"] as const)("rechecks %s membership even for a cached preview", async kind => {
    const request = requests[kind];
    const response = await request(new Request(url));
    expect(response.status).toBe(200);
    const etag = response.headers.get("etag");
    expect(etag).toBeTruthy();
    const conditional = () => new Request(url, { headers: { "If-None-Match": etag! } });
    const unchanged = await request(conditional());
    expect(unchanged.status).toBe(304);
    for (const reply of [response, unchanged]) {
      expect(reply.headers.get("cache-control")).toBe("private, no-cache, must-revalidate");
      expect(reply.headers.get("vary")).toBe("Cookie");
    }
    f.membership.mockRejectedValueOnce({ status: 404 });
    const denied = await request(conditional());
    expect(denied.status).toBe(404);
    expect(denied.headers.get("cache-control")).toBe("private, no-store");
    expect(f.membership).toHaveBeenCalledTimes(3);
    expect(f.object).toHaveBeenCalledTimes(1);
  });

  it("does not cache redirects to legacy version URLs", async () => {
    f.version.mockResolvedValue({ imageUrl: "https://example.invalid/legacy.png", mirrorAsset: null });
    const response = await requests.version(new Request(url));
    expect(response.status).toBe(307);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(f.object).not.toHaveBeenCalled();
  });
});
