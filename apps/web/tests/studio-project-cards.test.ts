import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ gate: vi.fn(), projects: vi.fn() }));
vi.mock("../src/lib/workspace", () => ({ requireWorkspaceRole: fixture.gate }));
vi.mock("../src/lib/editor-documents", () => ({ readEditorDocument: vi.fn() }));
vi.mock("../src/lib/api", () => ({ ApiException: class extends Error {} }));
vi.mock("@brandai/db", () => ({ prisma: { project: { findMany: fixture.projects } }, Prisma: {} }));

import { studioProjects } from "../src/lib/studio-state";

const scope = { workspaceId: "brand", userId: "viewer" };
const original = new Date("2026-01-01T00:00:00Z"), finished = new Date("2026-01-01T00:02:00Z");
const later = new Date("2026-01-01T01:00:00Z"), expiry = new Date("2099-01-01T00:00:00Z");
const sha = "a".repeat(64);
const artifact = { ...scope, outputId: "out", projectId: "p", status: "SUCCEEDED", updatedAt: finished, expiresAt: expiry,
  assetId: "image", versionId: "v", width: 1280, height: 720, mimeType: "image/png", sha256: sha,
  asset: { id: "image", workspaceId: "brand", deprecatedAt: null, availableForGeneration: true, generationVersionId: "v", projectLinks: [{ projectId: "p" }] },
  version: { generationId: "gen" } };
const request = { ...scope, generationId: "gen", projectId: "p", status: "SUCCEEDED", createdAt: original, updatedAt: original,
  expiresAt: expiry, outputs: [{ id: "out", expiresAt: expiry }], artifacts: [artifact] };
const project = { id: "p", name: "项目", createdAt: original, archivedAt: null, editorDocument: null, workbenchState: null,
  studioConversations: [], generations: [{ studioRequest: request }] };
const card = async (changes = {}) => {
  fixture.projects.mockResolvedValueOnce([{ ...project, ...changes }]);
  return (await studioProjects("brand", "viewer")).projects[0]!;
};
const task = (changes: object) => card({ generations: [{ studioRequest: { ...request, ...changes } }] });

beforeEach(() => { vi.resetAllMocks(); fixture.gate.mockResolvedValue({ role: "VIEWER" }); });

describe("studio project card summaries", () => {
  it("checks access before listing and only selects the viewer's latest messages and generation metadata", async () => {
    fixture.gate.mockRejectedValueOnce(new Error("forbidden"));
    await expect(studioProjects("brand", "viewer")).rejects.toThrow("forbidden");
    expect(fixture.projects).not.toHaveBeenCalled();
    expect(await card()).toMatchObject({ generation: { state: "READY", previewSha256: sha }, hasCanvas: false, updatedAt: +finished });
    expect(fixture.gate).toHaveBeenCalledWith("brand", "viewer", "VIEWER");
    const query = fixture.projects.mock.calls[0]![0];
    expect(query).toMatchObject({ where: { workspaceId: "brand" }, select: {
      studioConversations: { where: scope, select: { messages: { take: 1 } } },
      generations: { where: { workspaceId: "brand", studioRequest: { is: scope } }, take: 1,
        select: { studioRequest: { select: { artifacts: { where: scope } } } } },
    } });
    expect(JSON.stringify(query)).not.toMatch(/"(?:prompt|jobData|imageUrl|receiptCheckpoint|text|acceptedCanvas|error)"/);
    expect(fixture.projects).toHaveBeenCalledTimes(1);
  });

  it("separates provider completion, pending archive, invalid assets and failure", async () => {
    expect((await task({ artifacts: [] })).generation).toEqual({ state: "SAVING" });
    expect((await task({ artifacts: [{ ...artifact, asset: { ...artifact.asset, deprecatedAt: finished } }] })).generation).toEqual({ state: "ARCHIVE_FAILED" });
    expect((await task({ artifacts: [{ ...artifact, projectId: "other" }] })).generation).toEqual({ state: "ARCHIVE_FAILED" });
    for (const status of ["FAILED", "PENDING", "RUNNING"]) expect((await task({ status })).generation).toEqual({ state: status });
    expect((await task({ status: "RUNNING", expiresAt: original })).generation).toEqual({ state: "CHECK" });
  });

  it("does not expose a mismatched receipt or an archived project preview", async () => {
    for (const key of ["projectId", "workspaceId", "userId"]) expect((await task({ [key]: "other" })).generation).toBeNull();
    expect((await card({ archivedAt: finished })).generation).toBeNull();
    expect((await card({ generations: [] })).generation).toBeNull();
  });

  it("reflects a newer conversation failure even without a generation, preserving the editor state", async () => {
    const message = { createdAt: later, updatedAt: later, status: "FAILED", generationRequestId: null, expiresAt: expiry };
    const summary = await card({ editorDocument: { revision: 5, updatedAt: original }, studioConversations: [{ messages: [message] }] });
    expect(summary).toMatchObject({ hasCanvas: true, version: "novart-5", updatedAt: +later, generation: { state: "FAILED" } });
    const linked = await card({ studioConversations: [{ messages: [{ ...message, generationRequestId: "paired" }] }] });
    expect(linked.generation?.state).toBe("READY");
  });
});
