import { randomUUID } from "node:crypto";
import { prisma } from "@brandai/db";
import { expect, it, vi } from "vitest";
import { initializeDailyPolicy } from "../src/lib/inspiration/daily-receipts";
import { canonical, sha256 } from "../src/lib/inspiration/protocol";
import { createSnapshotImport, syncSnapshotTick } from "../src/lib/inspiration/snapshot-import";
import { requireSelectedSource, searchPosterSources, sourceView } from "../src/lib/sol-poster-references";
import { bytes, fixture, keys, recipient, replaceParts } from "./helpers/inspiration-snapshot-fixture";

vi.mock("@/lib/api", () => ({
  ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));

const database = process.env.SOL_AGENT_TEST_DB;
it.skipIf(!database)("reads signed Omni cases through Sol's project search and invalidates a withdrawn selection", async () => {
  const url = new URL(database!);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/sol_agent_test" || database !== process.env.DATABASE_URL) {
    throw new Error("Requires dedicated loopback Sol test database");
  }
  const owner = randomUUID(), workspace = randomUUID(), project = randomUUID();
  const library = { id: "research-" + randomUUID(), ownerId: owner, kind: "SHARED" as const, legacyWorkspaceId: null };
  const receiver = { ...recipient, library_id: library.id };
  vi.stubEnv("INSPIRATION_ENABLED", "true");
  vi.stubEnv("INSPIRATION_SNAPSHOT_V3_ENABLED", "true");
  vi.stubEnv("INSPIRATION_SHARED_LIBRARY_ID", library.id);
  vi.stubEnv("INSPIRATION_RECEIVER_ORIGIN", receiver.origin);
  vi.stubEnv("INSPIRATION_DAILY_RECEIPTS_ENABLED", "true");
  vi.stubEnv("INSPIRATION_RECEIPT_OWNER_ID", owner);
  vi.stubEnv("INSPIRATION_SNAPSHOT_BOOTSTRAP", "");
  vi.stubGlobal("fetch", () => { throw new Error("This scenario must remain offline"); });
  try {
    await prisma.user.create({ data: { id: owner, email: owner + "@example.invalid" } });
    await prisma.brandWorkspace.create({ data: { id: workspace, name: "研究测试", ownerId: owner } });
    await prisma.project.create({ data: { id: project, name: "案例参考", workspaceId: workspace } });
    await prisma.inspirationLibraryIdentity.create({ data: { id: library.id, ownerId: owner } });
    await prisma.inspirationLibrary.create({ data: library });
    await initializeDailyPolicy(owner);

    const input = await fixture(4);
    for (const part of input.parts) for (const record of part.records) {
      const index = Number(record.case_id.slice(-6));
      const body = record.case;
      const editorial = body.editorial as { publication_use_basis: { recipient: typeof receiver } };
      editorial.publication_use_basis.recipient = receiver;
      body.permissions = { display: "allowed", analysis: index === 1 ? "denied" : "allowed" };
      body.sources[0]!.permissions = { display: "allowed", analysis: index === 2 ? "denied" : "allowed" };
      body.images[0]!.permissions = { display: "allowed", analysis: index === 3 ? "denied" : "allowed" };
      record.content_hash = sha256(canonical(body));
    }
    const manifest = replaceParts({ ...input.manifest, recipient: receiver }, input.parts);
    const session = await createSnapshotImport(library, bytes(manifest), keys);
    let complete = false;
    for (let tick = 0; tick < 5 && !complete; tick++) {
      ({ complete } = await syncSnapshotTick(library, {
        sessionId: session.id, workerId: "sol-research", maxObjects: 64, beforeActivate: async () => {},
        fetchPart: async hash => bytes(input.parts[manifest.parts.findIndex(part => part.sha256 === hash)]!),
        fetchObject: async () => input.image,
      }));
    }
    expect(complete).toBe(true);

    const results = await searchPosterSources(workspace, project, { kind: "inspiration", query: "合成契约案例", year: null });
    expect(results.candidates.map(entry => entry.id)).toEqual(["synthetic-000000"]);
    const card = await requireSelectedSource(prisma, workspace, project, results);
    expect(card).toMatchObject({ id: "synthetic-000000", libraryId: library.id, style: expect.arrayContaining(["poster"]) });
    expect(card?.thumbnail).toContain("/api/workspaces/" + workspace + "/inspiration/cases/synthetic-000000/");

    await prisma.inspirationState.update({ where: { libraryId: library.id }, data: { withdrawn: ["synthetic-000000"], withdrawalSequence: 1 } });
    expect(await sourceView(prisma, workspace, project, results)).toMatchObject({ stale: true, selected: null, candidates: [] });
    await expect(requireSelectedSource(prisma, workspace, project, results)).rejects.toMatchObject({ status: 409 });
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await prisma.inspirationSnapshotReleasePart.deleteMany({ where: { libraryId: library.id } });
    await prisma.inspirationSnapshotImport.deleteMany({ where: { libraryId: library.id } });
    await prisma.inspirationSnapshotCatalogPart.deleteMany({ where: { libraryId: library.id } });
    await prisma.inspirationImageReceipt.deleteMany({ where: { ownerId: owner } });
    await prisma.inspirationDailyPolicy.deleteMany({ where: { ownerId: owner } });
    await prisma.inspirationLibrary.deleteMany({ where: { id: library.id } });
    await prisma.inspirationLibraryIdentity.deleteMany({ where: { id: library.id } });
    await prisma.project.deleteMany({ where: { id: project } });
    await prisma.brandWorkspace.deleteMany({ where: { id: workspace } });
    await prisma.user.deleteMany({ where: { id: owner } });
  }
}, 20_000);
