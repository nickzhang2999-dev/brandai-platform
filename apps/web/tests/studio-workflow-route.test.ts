import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
const f = vi.hoisted(() => ({ session: vi.fn(), read: vi.fn(), assets: vi.fn(), save: vi.fn(), image: vi.fn(), upload: vi.fn(), task: vi.fn(), materials: vi.fn(), generate: vi.fn(), generation: vi.fn(), retryArchive: vi.fn(), compliance: vi.fn(), retryCompliance: vi.fn() }));
vi.mock("../src/lib/api", () => ({ ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } } }));
vi.mock("../src/lib/studio-session", () => ({ studioSession: f.session }));
vi.mock("../src/lib/studio-assets", async importOriginal => ({ ...await importOriginal<typeof import("../src/lib/studio-assets")>(), studioAsset: vi.fn(), studioManifest: vi.fn() }));
vi.mock("../src/lib/editor-documents", () => ({ readEditorDocument: vi.fn() }));
vi.mock("../src/lib/studio-state", () => ({}));
vi.mock("../src/lib/studio-workflow", () => ({ readStudioWorkflow: f.read, readStudioWorkflowAssets: f.assets, saveStudioWorkflow: f.save, studioWorkflowImage: f.image }));
vi.mock("../src/lib/studio-materials", () => ({ submitStudioMaterial: f.upload, readStudioMaterialUpload: f.task, listStudioMaterials: f.materials }));
vi.mock("../src/lib/studio-generation", () => ({ submitStudioGeneration: f.generate, readStudioGeneration: f.generation }));
vi.mock("../src/lib/studio-generation-artifacts", () => ({ retryStudioGenerationArtifacts: f.retryArchive }));
vi.mock("../src/lib/studio-generation-compliance", () => ({ readStudioGenerationCompliance: f.compliance, retryStudioGenerationCompliance: f.retryCompliance }));
import { studioRoute } from "../src/lib/studio-route";
import { studioAsset, studioManifest } from "../src/lib/studio-assets";
import { readEditorDocument } from "../src/lib/editor-documents";

const base = "http://127.0.0.1:3000";
const sha = "a".repeat(64);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(studioManifest).mockResolvedValue({ format: "novart-studio-assets-v1", files: {
    "/novart-product-bootstrap.js": { file: "novart-product-bootstrap.js", mime: "application/javascript", sha256: sha, bytes: 123 },
  }, external: {} });
  f.session.mockResolvedValue({ user: { id: "server-user" }, workspaceId: "server-workspace", session: {} });
  f.read.mockResolvedValue({ revision: 1 }); f.assets.mockResolvedValue({ assets: [] }); f.save.mockResolvedValue({ revision: 2 });
  f.image.mockResolvedValue("/api/workspaces/server-workspace/assets/a/raw");
  f.upload.mockResolvedValue({ taskId: "task", status: "PENDING" }); f.task.mockResolvedValue({ tasks: [] }); f.materials.mockResolvedValue([]);
  f.generate.mockResolvedValue({ requestId: "gen", status: "PENDING" });
  f.generation.mockResolvedValue({ requestId: "gen", status: "SUCCEEDED", resultState: "PENDING", results: [] });
  f.compliance.mockResolvedValue({ versionId: "v", status: "FAILED", report: null });
  f.retryCompliance.mockResolvedValue({ versionId: "v", status: "PENDING", report: null });
});
afterEach(() => vi.unstubAllEnvs());
const request = (path: string, body?: unknown) => new Request(base + path, body === undefined ? {} : {
  method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(body),
});

describe("authenticated workflow and material routes", () => {
  it.each([
    ["/studio/assets/js/novart-product-bootstrap?v=" + sha, "/novart-product-bootstrap.js", 200, true],
    ["/studio/assets/css/m24-studio?novart_sha256=" + sha, "/m24-studio.css", 200, true],
    ["/studio/assets/svg/deepflare-mark", "/deepflare-mark.svg", 200, false],
    ["/studio/assets/css/m24-studio?novart_sha256=" + sha + "&novart_refresh=1234567890123", "/m24-studio.css", 200, false],
    ["/studio/assets/css/m24-studio?novart_sha256=" + sha + "&novart_sha256=expired", "/m24-studio.css", 409, false],
    ["/studio/assets/js/novart-product-bootstrap?v=old", "/novart-product-bootstrap.js", 409, false],
  ] as const)("maps the asset address %s without changing cache identity", async (path, name, code, reusable) => {
    const file = { bytes: Buffer.from("verified asset"), mime: "text/plain", sha256: sha };
    vi.mocked(studioAsset).mockResolvedValue(file);
    const r = await studioRoute(request(path));
    expect(studioAsset).toHaveBeenCalledWith(name);
    expect(f.session).not.toHaveBeenCalled();
    expect(r.status).toBe(code);
    for (const header of ["cache-control", "cdn-cache-control", "cloudflare-cdn-cache-control"]) {
      expect(r.headers.get(header)).toBe(reusable ? "public, max-age=31536000, immutable" : "no-store");
    }
    if (code === 409) expect(await r.text()).not.toContain("verified asset");
    else expect(await r.text()).toBe("verified asset");
  });

  it("does not resolve unlisted Studio resources", async () => {
    vi.mocked(studioAsset).mockResolvedValue(null);
    const response = await studioRoute(request("/studio/assets/js/unlisted"));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.session).not.toHaveBeenCalled();
  });

  it.each([
    ["", "no-store"],
    ["?novart_sha256=" + sha + "&theme=dark", "no-store"],
    ["?v=legacy", "no-store"],
    ["?novart_sha256=" + sha, "public, max-age=31536000, immutable"],
  ])("keeps the shared cache policy aligned with the verified asset %s", async (query, expected) => {
    vi.mocked(studioAsset).mockResolvedValue({ bytes: Buffer.from("/* asset */"), mime: "text/css", sha256: sha });
    const response = await studioRoute(request("/m24-studio.css" + query));
    expect(response.status).toBe(200);
    for (const header of ["cache-control", "cdn-cache-control", "cloudflare-cdn-cache-control"]) {
      expect(response.headers.get(header)).toBe(expected);
    }
    expect(f.session).not.toHaveBeenCalled();
  });

  it.each([
    "/home-start-studio.js?novart_sha256=" + "b".repeat(64),
    "/novart-product-bootstrap.js?v=" + "0".repeat(64),
    "/m24-studio.css?novart_sha256=" + sha + "&novart_sha256=" + "b".repeat(64),
    "/m24-studio.css?novart_sha256=not-a-digest",
    "/novart-product-bootstrap.js?v=" + "b".repeat(64) + "&v=" + sha,
  ])("does not serve a different build at an old asset address %s", async path => {
    vi.mocked(studioAsset).mockResolvedValue({ bytes: Buffer.from("current build bytes"), mime: "text/css", sha256: sha });
    const response = await studioRoute(request(path));
    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    for (const header of ["cache-control", "cdn-cache-control", "cloudflare-cdn-cache-control"]) {
      expect(response.headers.get(header)).toBe("no-store");
    }
    expect(await response.text()).not.toContain("current build bytes");
    expect(f.session).not.toHaveBeenCalled();
  });

  it("forwards the explicit retry to the current version of the bootstrap", async () => {
    vi.mocked(studioAsset).mockResolvedValue({ bytes: Buffer.from("<html><head></head><body></body></html>"), mime: "text/html" });
    const response = await studioRoute(request("/studio?novart_refresh=1798633433892"));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`?v=${sha}&amp;novart_refresh=1798633433892"`);
    expect(f.session).toHaveBeenCalled();
  });

  it("serves the reviewed shell without a canvas SDK license", async () => {
    vi.stubEnv("NOVART_TLDRAW_LICENSE_KEY", "synthetic-not-a-real-license");
    vi.stubEnv("CDS_COMMIT_SHA", "c".repeat(40));
    vi.mocked(studioAsset).mockResolvedValue({ bytes: Buffer.from('<html><head><script src="/native.js"></script></head><body></body></html>'), mime: "text/html" });
    vi.mocked(readEditorDocument).mockResolvedValue({ readOnly: true } as Awaited<ReturnType<typeof readEditorDocument>>);
    const response = await studioRoute(request("/studio?NOVART_TLDRAW_LICENSE_KEY=untrusted-query"));
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain(`defer src="/novart-product-bootstrap.js?v=${sha}"`);
    expect(html).not.toContain('src="/novart-product-bootstrap.js"');
    const serialized = html.match(/<script id="novart-product-context" type="application\/json">([^<]*)<\/script>/)?.[1];
    expect(JSON.parse(serialized!)).toMatchObject({ workspaceId: "server-workspace", readOnly: false });
    expect(JSON.parse(serialized!).canvasLicense).toBeUndefined();
    expect(html).not.toContain("synthetic-not-a-real-license");
    expect(html).not.toContain("untrusted-query");
  });
  it.each([undefined, null, "", "a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), '" onload="synthetic()'])(
    "returns 503 instead of unversioned HTML for an invalid manifest bootstrap hash: %s", async hash => {
      const manifest = await studioManifest();
      vi.mocked(studioManifest).mockResolvedValueOnce({ ...manifest, files: {
        "/novart-product-bootstrap.js": { ...manifest.files["/novart-product-bootstrap.js"], sha256: hash },
      } } as Awaited<ReturnType<typeof studioManifest>>);
      const response = await studioRoute(request("/studio"));
      expect(response.status).toBe(503); expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: "工作台启动资源版本无效，请重新构建。" });
      expect(studioAsset).not.toHaveBeenCalled();
    },
  );
  it("returns 503 when the compiled manifest has no bootstrap entry", async () => {
    vi.mocked(studioManifest).mockResolvedValueOnce({ format: "novart-studio-assets-v1", files: {}, external: {} });
    const response = await studioRoute(request("/studio/"));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("<script");
    expect(studioAsset).not.toHaveBeenCalled();
  });
  it("opens the owned editor only after checking the requested project", async () => {
    vi.mocked(readEditorDocument).mockResolvedValue({ projectId: "p", readOnly: false } as Awaited<ReturnType<typeof readEditorDocument>>);
    const response = await studioRoute(request("/canvas?projectId=p&workspaceId=untrusted-workspace"));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/studio-editor?workspaceId=server-workspace&projectId=p");
    expect(readEditorDocument).toHaveBeenCalledWith("server-workspace", "p", "server-user");
    expect(studioAsset).not.toHaveBeenCalled();
  });
  it("does not open an owned canvas when project access fails", async () => {
    vi.mocked(readEditorDocument).mockRejectedValueOnce(new Error("private detail"));
    const response = await studioRoute(request("/canvas?projectId=other-project"));
    expect(response.status).toBe(503); expect(response.headers.has("location")).toBe(false);
    expect(await response.text()).not.toContain("private detail");
  });
  it.each([["taskId", "upload-one"], ["requestId", "generation-one"]])("keeps an existing %s notification on the authorized owned-editor redirect", async (key, id) => {
    vi.mocked(readEditorDocument).mockResolvedValue({ projectId: "p", readOnly: false } as Awaited<ReturnType<typeof readEditorDocument>>);
    const response = await studioRoute(request(`/canvas?projectId=p&${key}=${id}&userId=untrusted`));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`/studio-editor?workspaceId=server-workspace&projectId=p&${key}=${id}`);
    expect(f.upload).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled();
  });
  it.each(["taskId=x&requestId=y", "taskId=x&taskId=y", "taskId=", "requestId=%2Fprivate", "taskId=" + "a".repeat(129)])("rejects ambiguous or malformed task links: %s", async query => {
    vi.mocked(readEditorDocument).mockResolvedValue({ projectId: "p", readOnly: false } as Awaited<ReturnType<typeof readEditorDocument>>);
    const response = await studioRoute(request(`/canvas?projectId=p&${query}`));
    expect(response.status).toBe(422); expect(response.headers.has("location")).toBe(false);
    expect(f.upload).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled();
  });
  it("does not serve license context before authentication succeeds", async () => {
    f.session.mockRejectedValue(new Error("session unavailable"));
    const response = await studioRoute(request("/studio"));
    expect(response.status).not.toBe(200); expect(studioAsset).not.toHaveBeenCalled();
    expect(studioManifest).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain("canvasLicense");
  });
  it("checks a published version by server identity and retries only the check", async () => {
    const read = await studioRoute(request("/studio/generation/compliance?projectId=p&versionId=v&userId=other"));
    expect(read.status).toBe(200); expect(f.compliance).toHaveBeenCalledWith("server-workspace", "server-user", { projectId: "p", versionId: "v" });
    const response = await studioRoute(request("/studio/generation/compliance/retry", { projectId: "p", versionId: "v" }));
    expect(response.status).toBe(202); expect(await response.json()).toEqual({ versionId: "v", status: "PENDING", report: null });
    expect(f.retryCompliance).toHaveBeenCalledWith("server-workspace", "server-user", { projectId: "p", versionId: "v" });
    expect(f.generate).not.toHaveBeenCalled(); expect(f.retryArchive).not.toHaveBeenCalled();
  });
  it("rejects cross-origin check retry before any paid check is accepted", async () => {
    const req = new Request(base + "/studio/generation/compliance/retry", { method: "POST", headers: { origin: "https://other.invalid", "content-type": "application/json" }, body: JSON.stringify({ projectId: "p", versionId: "v" }) });
    expect((await studioRoute(req)).status).toBe(403); expect(f.retryCompliance).not.toHaveBeenCalled();
  });
  it.each([["/workflow", "read"], ["/workflow/assets", "assets"], ["/studio/materials", "materials"]] as const)(
    "routes %s with server-resolved user/workspace and project query", async (path, method) => {
      const response = await studioRoute(request(path + "?projectId=p"));
      expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
      expect(f[method]).toHaveBeenCalledWith("server-workspace", "server-user", { projectId: "p" });
    },
  );
  it("passes the exact save body only after same-origin validation", async () => {
    const body = { projectId: "p", revision: 0, mode: "generate", target: null, references: [] };
    expect((await studioRoute(request("/workflow", body))).status).toBe(200);
    expect(f.save).toHaveBeenCalledWith("server-workspace", "server-user", body);
    f.save.mockClear();
    const crossOrigin = new Request(base + "/workflow", { method: "POST", headers: { origin: "https://other.invalid", "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await studioRoute(crossOrigin)).status).toBe(403); expect(f.save).not.toHaveBeenCalled();
  });
  it("passes multipart intact for asynchronous upload and returns an accepted receipt", async () => {
    const form = new FormData(); form.set("projectId", "p"); form.set("file", new Blob(["fixture"], { type: "image/png" }), "image.png");
    const req = new Request(base + "/studio/material-upload", { method: "POST", headers: { origin: base }, body: form });
    const response = await studioRoute(req);
    expect(response.status).toBe(202); expect(await response.json()).toEqual({ taskId: "task", status: "PENDING" });
    expect(f.upload).toHaveBeenCalledWith("server-workspace", "server-user", req); expect(req.bodyUsed).toBe(false);
  });
  it("supports upload task lookup and current-user task listing without inventing an absent task ID", async () => {
    expect((await studioRoute(request("/studio/material-upload?projectId=p&taskId=task"))).status).toBe(200);
    expect(f.task).toHaveBeenLastCalledWith("server-workspace", "server-user", { projectId: "p", taskId: "task" });
    await studioRoute(request("/studio/material-upload?projectId=p"));
    expect(f.task).toHaveBeenLastCalledWith("server-workspace", "server-user", { projectId: "p" });
  });
  it("accepts generation with server identity and rejects a cross-origin paid action", async () => {
    const body = { projectId: "p", mutationId: "mutation", prompt: "A new image" };
    const response = await studioRoute(request("/studio/generation", body));
    expect(response.status).toBe(202); expect(await response.json()).toEqual({ requestId: "gen", status: "PENDING" });
    expect(f.generate).toHaveBeenCalledWith("server-workspace", "server-user", body);
    f.generate.mockClear();
    const crossOrigin = new Request(base + "/studio/generation", { method: "POST", headers: { origin: "https://other.invalid", "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await studioRoute(crossOrigin)).status).toBe(403); expect(f.generate).not.toHaveBeenCalled();
  });
  it("looks up generation by server scope and does not forward query-supplied identity", async () => {
    await studioRoute(request("/studio/generation?projectId=p&requestId=gen&userId=victim&workspaceId=other"));
    expect(f.generation).toHaveBeenLastCalledWith("server-workspace", "server-user", { projectId: "p", requestId: "gen" });
    await studioRoute(request("/studio/generation?projectId=p"));
    expect(f.generation).toHaveBeenLastCalledWith("server-workspace", "server-user", { projectId: "p" });
  });
  it("archive retry returns a complete refreshed receipt and never invokes generation", async () => {
    const body = { projectId: "p", requestId: "gen" };
    const response = await studioRoute(request("/studio/generation/retry-archive", body));
    expect(response.status).toBe(202); expect(await response.json()).toMatchObject({ requestId: "gen", status: "SUCCEEDED", resultState: "PENDING" });
    expect(f.retryArchive).toHaveBeenCalledWith("server-workspace", "server-user", body);
    expect(f.generation).toHaveBeenCalledWith("server-workspace", "server-user", body);
    expect(f.generate).not.toHaveBeenCalled();
  });
  it("does not return a successful retry receipt when archive authorization fails", async () => {
    f.retryArchive.mockRejectedValueOnce(new Error("private detail"));
    const response = await studioRoute(request("/studio/generation/retry-archive", { projectId: "p", requestId: "gen" }));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("private detail");
    expect(f.generation).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled();
  });
  it("returns only the authorized same-origin image proxy with no-store headers", async () => {
    const response = await studioRoute(request(`/workflow/image/${sha}?projectId=p`));
    expect(response.status).toBe(307); expect(response.headers.get("location")).toBe("/api/workspaces/server-workspace/assets/a/raw");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(f.image).toHaveBeenCalledWith("server-workspace", "server-user", { projectId: "p" }, sha);
  });
  it("opts project thumbnails into a fixed compact preview after project authorization", async () => {
    const response = await studioRoute(request(`/workflow/image/${sha}?projectId=p&preview=1&w=999999`));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/api/workspaces/server-workspace/assets/a/raw?w=320");
    expect(f.image).toHaveBeenCalledWith("server-workspace", "server-user", { projectId: "p" }, sha);
    f.image.mockRejectedValueOnce(new Error("private detail"));
    const denied = await studioRoute(request(`/workflow/image/${sha}?projectId=p&preview=1`));
    expect(denied.status).toBe(503);
    expect(denied.headers.get("location")).toBeNull();
  });
  it("keeps input/authorization/availability failures visible and does not turn unknown actions into success", async () => {
    f.read.mockRejectedValueOnce(new ZodError([]));
    expect((await studioRoute(request("/workflow?projectId=p"))).status).toBe(422);
    f.session.mockRejectedValueOnce(new Error("private detail"));
    const response = await studioRoute(request("/workflow?projectId=p"));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("private detail");
    expect((await studioRoute(request("/workflow/unimplemented", {}))).status).toBe(503);
  });
});
