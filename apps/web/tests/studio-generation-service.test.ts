import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ tx: vi.fn(), gate: vi.fn(), projectGate: vi.fn(), read: vi.fn(), many: vi.fn(), expiring: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), gen: vi.fn(), clear: vi.fn(), query: vi.fn(), config: vi.fn(), prepare: vi.fn(), quota: vi.fn(), enqueue: vi.fn(), results: vi.fn() }));
const verifiedVersion=vi.hoisted(()=>vi.fn());
vi.mock("../../../packages/db/src/index", () => ({ prisma: { $transaction: f.tx, studioGenerationRequest: { findUnique: f.read, findMany: f.many }, generationVersion:{findFirst:verifiedVersion}, project: { findFirst: async () => ({ id: "p" }) } }, Prisma: { TransactionIsolationLevel: { Serializable: "Serializable" }, PrismaClientKnownRequestError: class extends Error {} } }));
vi.mock("../src/lib/api", () => ({ ApiException: class extends Error { constructor(public status: number, message: string) { super(message); } } }));
vi.mock("../src/lib/workspace", () => ({ requireWorkspaceRole: f.gate }));
vi.mock("../src/lib/studio-materials", () => ({ requireStudioMaterialProject: f.projectGate }));
vi.mock("../src/lib/studio-generation-policy", () => ({ prepareStudioGeneration: f.prepare, requireStudioGenerationServices: f.config, hashStudioPayload: (v: unknown) => JSON.stringify(v), assertStudioGenerationCapacity: (n: number) => { if(n >=4) throw new Error("capacity"); } }));
vi.mock("../src/lib/quota", () => ({ reserveGenerationQuotaInTransaction: f.quota }));
vi.mock("../src/lib/studio-generation-queue", () => ({ enqueueStudioGeneration: f.enqueue }));
vi.mock("../src/lib/studio-generation-artifacts", () => ({ readStudioGenerationResults: f.results }));
import { submitStudioGeneration, readStudioGeneration, expireStudioGenerations, dispatchStudioGenerations, runStudioGenerationIntake } from "../src/lib/studio-generation";
const input = { projectId: "p", mutationId: "831a0280-2cf1-41ba-ac94-621053c4a4c6", prompt: "tree", sizeSelection: { ratioKey: "1:1", resolutionTier: "1K" }, workflowRevision: 0, documentRevision: 0 };
let tx: any, row: any;
beforeEach(() => {
  vi.resetAllMocks(); row = undefined; f.read.mockResolvedValue(null); f.many.mockResolvedValue([]); f.expiring.mockResolvedValue([]); f.count.mockResolvedValue(0); f.gate.mockResolvedValue({ role: "OWNER" });
  f.prepare.mockResolvedValue({ contextHash: "context", generationData: { projectId: "p", workspaceId: "w" }, jobData: { workspaceId: "w", versionCount: 1 } }); f.quota.mockResolvedValue({ id: "g" }); f.enqueue.mockResolvedValue(false);
  f.create.mockImplementation(async ({ data }) => row = { ...data, status: "PENDING", error: null });
  tx = { $queryRaw: f.query, studioGenerationRequest: { findUnique: f.read, findMany: f.expiring, count: f.count, create: f.create, updateMany: f.update }, generation: { updateMany: f.gen }, studioGenerationOutput: { updateMany: f.clear } };
  f.tx.mockImplementation(fn => fn(tx)); f.results.mockResolvedValue({ resultState: "NOT_REQUESTED", results: [], archiveError: null, archiveExpiresAt: null, archiveProcessingExpiresAt: null, canRetryArchive: false });
});
describe("generation acceptance and DB outbox (transaction fixtures)", () => {
  it.each(["PENDING","FAILED","NO_MARK","WRONG_SIZE","MULTIPLE","VERIFIED"])("reopens exact layer scope and only trusts a single published verified archive: %s",async scenario=>{
    const sha="a".repeat(64);
    const src={assetId:"sdl_origin_1",assetSha256:sha,shapeId:"shape:layer1",width:48,height:32};
    const layer={...src,decompositionRequestId:"origin",order:1,sizeBytes:199,sourceShapeId:"shape:original",sourceAssetId:"original",
      sourceSha256:"c".repeat(64),fileVersion:"b".repeat(64)};
    f.prepare.mockResolvedValue({contextHash:"h",generationData:{},jobData:{studioEdit:{shapeId:src.shapeId,decomposition:layer}}});
    await submitStudioGeneration("w","u",input);
    row.status=scenario==="PENDING"?"RUNNING":"SUCCEEDED";
    const out={assetId:"output",versionId:"version",assetSha256:"d".repeat(64),width:scenario==="WRONG_SIZE"?12:48,height:32,mimeType:"image/png",url:"/api/workspaces/w/assets/output/raw"};
    f.results.mockResolvedValue({resultState:["PENDING","FAILED"].includes(scenario)?scenario:"READY",results:["PENDING","FAILED"].includes(scenario)?[]:
      scenario==="MULTIPLE"?[out,out]:[out],archiveError:null,archiveExpiresAt:null,archiveProcessingExpiresAt:null,canRetryArchive:false});
    verifiedVersion.mockResolvedValue(scenario==="VERIFIED"?{id:"version"}:null);
    f.many.mockImplementation(async({where})=>where.userId?[row]:[]);
    const view=await readStudioGeneration("w","u",{projectId:"p",requestId:row.id});
    expect(view).toMatchObject({layerEdit:{...src,alphaVerified:scenario==="VERIFIED"}});
    expect(JSON.stringify(view)).not.toMatch(/fileVersion|sourceSha256|decompositionRequestId/);
    if(["NO_MARK","VERIFIED"].includes(scenario)) expect(verifiedVersion).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({
      id:"version",generationId:"g",params:{path:["solLayerAlphaVerified"],equals:true},studioGeneratedMaterial:{requestId:row.id,workspaceId:"w",userId:"u",projectId:"p",assetId:"output",sha256:out.assetSha256,status:"SUCCEEDED"}})}));
    else expect(verifiedVersion).not.toHaveBeenCalled();
  });
  it.each(["P2034", "P2002"])("rechecks allocation in a fresh serializable transaction after %s", async code => {
    const conflict = Object.assign(new Error("database write conflict from another module instance"), { code });
    f.tx.mockRejectedValueOnce(conflict);
    const allocate = vi.fn().mockResolvedValue("existing receipt");
    await expect(runStudioGenerationIntake(allocate)).resolves.toBe("existing receipt");
    expect(f.tx).toHaveBeenCalledTimes(2);
    for (const [, options] of f.tx.mock.calls) expect(options.isolationLevel).toBe("Serializable");
    expect(allocate).toHaveBeenCalledOnce();
  });
  it("refuses a lost conversation lease before quota or generation creation", async () => {
    f.query.mockResolvedValue([]);
    await expect(submitStudioGeneration("w", "u", input, undefined, { messageId: "message", attemptToken: "expired-token" })).rejects.toMatchObject({ status: 409 });
    expect(f.quota).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled(); expect(f.enqueue).not.toHaveBeenCalled();
  });
  it("rechecks conversation TTL inside the intake transaction immediately before quota", async () => {
    let checks = 0;
    f.query.mockImplementation(async (sql: TemplateStringsArray) => sql.join("").includes('"StudioConversationMessage"') ? ++checks === 1 ? [{ id: "message" }] : [] : []);
    await expect(submitStudioGeneration("w", "u", input, undefined, { messageId: "message", attemptToken: "lease" })).rejects.toMatchObject({ status: 409 });
    expect(checks).toBe(2); expect(f.prepare).toHaveBeenCalledOnce(); expect(f.quota).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
  });
  it("returns only a schema-validated source shape from durable edited job data", async () => {
    f.prepare.mockResolvedValue({contextHash:"context",generationData:{projectId:"p",workspaceId:"w"},jobData:{workspaceId:"w",versionCount:1,studioEdit:{shapeId:"shape:source"}}});
    const view=await submitStudioGeneration("w","u",input);
    expect(view).toMatchObject({mode:"modify",sourceShapeId:"shape:source"});
    row.jobData.studioEdit.shapeId="invalid source";f.many.mockImplementation(async({where})=>where.userId?[row]:[]);
    const history:any=await readStudioGeneration("w","u",{projectId:"p"});expect(history.requests[0]).not.toHaveProperty("sourceShapeId");
  });
  it("accepts once with quota and receipt in the exact same SERIALIZABLE transaction even when Redis is down", async () => {
    const first = await submitStudioGeneration("w", "u", input);
    expect(first).toMatchObject({ status: "PENDING", projectId: "p", generationId: "g" });
    expect(f.quota).toHaveBeenCalledWith(tx, { workspaceId: "w", make: expect.any(Function) });
    expect(f.create.mock.calls[0][0].data).toMatchObject({ workspaceId: "w", userId: "u", projectId: "p", mutationId: input.mutationId, jobData: { generationId: "g", workspaceId: "w", versionCount: 1 } });
    expect(f.tx).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable", timeout: 15000 });
    f.read.mockResolvedValue(row); f.many.mockImplementation(async ({ where }) => where.userId ? [row] : []);
    expect(await submitStudioGeneration("w", "u", input)).toMatchObject({ requestId: first.requestId }); expect(f.quota).toHaveBeenCalledTimes(1); expect(f.create).toHaveBeenCalledTimes(1);
  });
  it("rejects identity reuse for a different prompt and never allocates an extra generation", async () => {
    await submitStudioGeneration("w", "u", input); f.read.mockResolvedValue(row);
    await expect(submitStudioGeneration("w", "u", { ...input, prompt: "other" })).rejects.toMatchObject({ status: 409 }); expect(f.quota).toHaveBeenCalledTimes(1);
  });
  it("fails role/config/selection/quota gates before durable receipt or enqueue", async () => {
    f.gate.mockRejectedValueOnce({ status: 403 }); await expect(submitStudioGeneration("w", "u", input)).rejects.toMatchObject({ status: 403 });
    f.config.mockRejectedValueOnce({ status: 503 }); await expect(submitStudioGeneration("w", "u", input)).rejects.toMatchObject({ status: 503 });
    f.prepare.mockRejectedValueOnce({ status: 422 }); await expect(submitStudioGeneration("w", "u", input)).rejects.toMatchObject({ status: 422 });
    f.quota.mockRejectedValueOnce({ status: 402 }); await expect(submitStudioGeneration("w", "u", input)).rejects.toMatchObject({ status: 402 });
    expect(f.create).not.toHaveBeenCalled(); expect(f.enqueue).not.toHaveBeenCalled();
  });
  it("current-user history hides private jobData and a downgraded viewer cannot retry archive", async () => {
    await submitStudioGeneration("w", "u", input); f.results.mockResolvedValue({ resultState: "FAILED", results: [], archiveError: "retry", archiveExpiresAt: null, archiveProcessingExpiresAt: null, canRetryArchive: true });
    f.gate.mockResolvedValue({ role: "VIEWER" }); f.many.mockImplementation(async ({ where }) => where.userId ? [row] : []);
    const view = await readStudioGeneration("w", "u", { projectId: "p", requestId: row.id }); expect(view).toMatchObject({ canRetryArchive: false }); expect(JSON.stringify(view)).not.toContain("jobData");
    expect(f.many).toHaveBeenLastCalledWith(expect.objectContaining({ where: { workspaceId: "w", userId: "u", projectId: "p", id: row.id } }));
  });
  it("expiry atomically terminalizes unclaimed/claimed tasks and clears only outputs of the winner", async () => {
    f.expiring.mockResolvedValue([{ id: "r", generationId: "g", providerStartedAt: new Date() }]); f.update.mockResolvedValue({ count: 1 }); await expireStudioGenerations(); expect(f.gen).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) })); expect(f.clear).toHaveBeenCalled();
    f.clear.mockClear(); f.update.mockResolvedValue({ count: 0 }); await expireStudioGenerations(); expect(f.clear).not.toHaveBeenCalled();
  });
  it("outbox dispatch selects pending claims and submitted single-image recovery before their deadlines", async () => {
    await dispatchStudioGenerations(); expect(f.many).toHaveBeenCalledWith({ where: { status: "PENDING", providerStartedAt: null, expiresAt: { gt: expect.any(Date) } }, take: 32, orderBy: { createdAt: "asc" } });
    expect(f.many).toHaveBeenCalledWith(expect.objectContaining({ where: { status: "RUNNING", receiptCheckpoint: { not: null }, expiresAt: { gt: expect.any(Date) } } }));
  });
  it("keeps the canvas polling while an on-time response can still be saved", async () => {
    const pending = await submitStudioGeneration("w", "u", input);
    expect(pending.expiresAt).toBe(row.expiresAt.toISOString());
    row.status = "RUNNING";
    f.many.mockImplementation(async ({ where }) => where.userId ? [row] : []);
    const history = await readStudioGeneration("w", "u", { projectId: "p" }) as { requests: { expiresAt: string }[] };
    expect(Date.parse(history.requests[0].expiresAt)).toBe(row.expiresAt.getTime() + 15_000);
  });
});
