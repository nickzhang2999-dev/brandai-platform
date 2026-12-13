import { beforeEach, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityTable } from "../src/app/(admin)/admin/activity/activity-table";
import { ActivityResponse, AdminUsageResponse } from "@brandai/contracts";
const db = vi.hoisted(() => ({ admin: vi.fn(), usage: vi.fn(), versions: vi.fn(), create: vi.fn(), query: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({ useInfiniteQuery: db.query }));
vi.mock("@brandai/db", () => ({ prisma: {
  usageLog: { create: db.create, findMany: db.usage }, generationVersion: { findMany: db.versions },
} }));
vi.mock("@/lib/admin", () => ({ requireAdmin: db.admin }));
vi.mock("@/lib/api", () => ({ ok: Response.json, handleError: (error: Error) => {
  if (error.message !== "forbidden") throw error;
  return new Response("", { status: 403 });
} }));
import { GET } from "../src/app/api/admin/activity/route";
import { getUsageSummary, recordUsage } from "../src/lib/usage";

const request = () => new Request("http://localhost/api/admin/activity");
const base = {
  createdAt: new Date("2026-12-13T00:00:00.000Z"), workspaceId: "workspace", kind: "COMPLIANCE",
  provider: "local-lexicon", generationId: "private-generation-id", status: "SUCCEEDED", imageCount: 0,
};
beforeEach(() => { vi.resetAllMocks(); db.versions.mockResolvedValue([]); });

it("stores the owning generation and local marker without inventing price, token count or output", async () => {
  await recordUsage({ ...base, status: "SUCCEEDED" });
  expect(db.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    generationId: base.generationId, kind: "COMPLIANCE", provider: "local-lexicon",
    imageCount: 0, costUsd: null, totalTokens: null,
  }) });
});

it("links rows for admins without exposing the generation ID or borrowing another row's thumbnail", async () => {
  db.usage.mockResolvedValue([
    { ...base, id: "pre" },
    { ...base, id: "fail", kind: "GENERATE", provider: null, status: "FAILED" },
    { ...base, id: "success", kind: "GENERATE", provider: "example", imageCount: 1 },
    { ...base, id: "other", workspaceId: "other", generationId: "other-gen" },
    { ...base, id: "historical", generationId: null, provider: null },
  ]);
  db.versions.mockResolvedValue([{ generationId: base.generationId, imageUrl: "/assets/example" }]);
  const response = await GET(request());
  expect(response.status).toBe(200);
  const payload = await response.json();
  expect(JSON.stringify(payload)).not.toContain(base.generationId);
  const { rows } = ActivityResponse.parse(payload);
  expect(rows).toHaveLength(5);
  expect(rows[0]!.generationRef).toMatch(/^[a-f0-9]{16}$/);
  expect(rows[1]!.generationRef).toBe(rows[0]!.generationRef);
  expect(rows[2]!.generationRef).toBe(rows[0]!.generationRef);
  expect(rows[3]!.generationRef).not.toBe(rows[0]!.generationRef);
  expect(rows[4]!.generationRef).toBeUndefined();
  expect(rows.map(r => r.imageUrl)).toEqual([undefined, undefined, "/assets/example", undefined, undefined]);
  expect(db.versions.mock.calls[0]![0].where.generationId.in).toEqual([base.generationId]);
  db.query.mockReturnValue({ data: { pages: [payload] } });
  vi.stubGlobal("React", React);
  try {
    const html = renderToStaticMarkup(React.createElement(ActivityTable));
    expect(html.split(rows[0]!.generationRef!).length - 1).toBe(3);
    expect(html).toContain("本地词表预检");
    expect(html).not.toContain("local-lexicon");
    expect(html).toContain("50%");
    expect(html.match(/<img /g)).toHaveLength(1);
  } finally { vi.unstubAllGlobals(); }
});

it("leaves local-only activity in the log but skips the thumbnail query", async () => {
  db.usage.mockResolvedValue([{ ...base, id: "pre" }]);
  expect((await GET(request())).status).toBe(200);
  expect(db.versions).not.toHaveBeenCalled();
});

it("checks admin access before reading any activity", async () => {
  db.admin.mockRejectedValueOnce(new Error("forbidden"));
  expect((await GET(request())).status).toBe(403);
  expect(db.usage).not.toHaveBeenCalled();
  expect(db.versions).not.toHaveBeenCalled();
});

it("excludes only marked local prechecks from usage totals, preserving unknown and visual records", async () => {
  db.usage.mockResolvedValue([base, { ...base, status: "FAILED" },
    { ...base, generationId: null, provider: null },
    { ...base, generationId: null, provider: null, imageCount: 1, model: "visual", costUsd: .03 },
    { ...base, kind: "GENERATE", status: "FAILED", provider: null },
  ]);
  const summary = AdminUsageResponse.parse(await getUsageSummary());
  expect(db.usage.mock.calls[0]![0].select).toMatchObject({ kind: true, provider: true });
  expect(summary.totals).toEqual({ calls: 3, failures: 1, imageCount: 1, costUsd: .03 });
  expect(summary.rows).toHaveLength(2);
});
