import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { prisma } from "@brandai/db";
import { StudioConversationMessage } from "@brandai/contracts";
import { submitStudioConversation, readStudioConversation } from "../src/lib/studio-conversation";
import { runStudioConversationJob } from "../src/lib/workers/studio-conversation.worker";

// Real intake, PostgreSQL, authorization, job handler and HTTP adapter.
// Only the queue, AI endpoint and final image boundary are replaced.
const boundary = vi.hoisted(() => ({ ai: vi.fn(), enqueue: vi.fn(), image: vi.fn() }));
vi.mock("@/lib/ai-service", () => ({ resolveAiService: boundary.ai }));
vi.mock("@/lib/api", async () => ({ ApiException: (await import("../src/lib/api-exception")).ApiException }));
vi.mock("@/lib/queue", () => ({ connection: {}, queuePrefix: "conversation-fixture" }));
vi.mock("@/lib/studio-conversation-queue", () => ({ enqueueStudioConversation: boundary.enqueue }));
vi.mock("@/lib/studio-generation", () => ({ submitStudioGeneration: boundary.image }));
vi.mock("@/lib/settings", () => ({ getEffectiveAiSettings: async () =>
  ({ image: {}, layer: {}, vlm: { provider: "local-fixture", apiKey: "loopback-only" } }) }));

const db = process.env.SOL_AGENT_TEST_DB;
it.skipIf(!db)("keeps one unresolved planner attempt and one confirmed child across concurrent tabs and workers", async () => {
  if (db !== process.env.DATABASE_URL || new URL(db!).hostname !== "127.0.0.1" || new URL(db!).pathname !== "/sol_agent_test")
    throw new Error("Requires a dedicated loopback sol_agent_test database");
  const userId = randomUUID(), ownerId = randomUUID(), workspaceId = randomUUID(), projectId = randomUUID();
  const calls: unknown[] = [];
  const service = createServer((req, response) => {
    req.resume();
    calls.push([req.method, req.url, req.headers["x-novart-request-id"]]);
    response.writeHead(502, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ schemaVersion: 1, error: { code: "PROVIDER_TIMEOUT", stage: "provider", upstreamStatus: null } }));
  });
  await new Promise<void>(resolve => service.listen(0, "127.0.0.1", resolve));
  try {
    const address = service.address();
    if (!address || typeof address === "string") throw new Error("Loopback fixture did not bind");
    boundary.ai.mockResolvedValue({ base: "http://127.0.0.1:" + address.port });
    boundary.image.mockRejectedValue(new Error("Stop at the image boundary"));
    vi.stubEnv("STUDIO_CONVERSATION_INTENT_ENABLED", "1");
    vi.stubEnv("VITE_GIT_BRANCH", "local");
    vi.stubEnv("NOVART_DATA_SCOPE", "local");
    await prisma.user.createMany({ data: [ownerId, userId].map(id => ({ id, email: id + "@example.invalid" })) });
    await prisma.brandWorkspace.create({ data: { id: workspaceId, ownerId, name: "Intent recovery test" } });
    await prisma.membership.create({ data: { workspaceId, userId, role: "EDITOR" } });
    await prisma.project.create({ data: { id: projectId, workspaceId, name: "Conversation test" } });
    const input = { text: "胡桃木音箱摄影，窗边暖光", references: [], mutationId: randomUUID(), documentRevision: 0, workflowRevision: 0,
      sizeSelection: { ratioKey: "1:1", resolutionTier: "1K" }, psdLayerMode: "AUTO" };
    const submit = (payload: unknown) => submitStudioConversation(workspaceId, userId, projectId, payload);
    const receipt = async (messageId: string) => StudioConversationMessage.parse(await readStudioConversation(workspaceId, userId, projectId, { messageId }));
    const run = (messageId: string) => runStudioConversationJob({ data: { messageId } } as Parameters<typeof runStudioConversationJob>[0]);
    const source = await submit(input);
    await Promise.all([run(source.messageId), run(source.messageId)]);
    const stopped = await receipt(source.messageId);
    expect(stopped).toMatchObject({ status: "CLARIFICATION", generation: null, intent: { modelStatus: "UNKNOWN",
      action: "clarify", modelFailure: { code: "PROVIDER_TIMEOUT", upstreamStatus: null } } });
    expect(boundary.image).not.toHaveBeenCalled();
    const direct = () => submit({ ...input, mutationId: randomUUID(),
      decision: { sourceMessageId: source.messageId, kind: "direct", optionId: "original-text" } });
    const role = (role: "VIEWER" | "EDITOR") => prisma.membership.update({
      where: { userId_workspaceId: { userId, workspaceId } }, data: { role } });
    await role("VIEWER");
    await expect(direct()).rejects.toMatchObject({ status: 403 });
    await role("EDITOR");
    const children = await Promise.all([direct(), direct(), direct()]);
    expect(new Set(children.map(child => child.messageId)).size).toBe(1);
    const child = children[0]!;
    expect(child.mutationId).not.toBe(input.mutationId);
    expect(child.originalInput?.psdLayerMode).toBe("AUTO");
    await Promise.all([run(child.messageId), run(child.messageId), run(source.messageId)]);
    expect(calls).toEqual([["POST", "/v1/studio/conversation-intent", source.messageId]]);
    expect(boundary.image).toHaveBeenCalledOnce();
    expect(boundary.image.mock.calls[0]![2]).toMatchObject({ prompt: input.text, mutationId: child.mutationId });
    expect((await receipt(child.messageId)).status).toBe("FAILED");
    expect((await direct()).messageId).toBe(child.messageId);
    expect(await receipt(source.messageId)).toEqual(stopped);
    expect(await prisma.studioConversationMessage.count({ where: { conversation: { workspaceId, projectId, userId } } })).toBe(2);
    expect(await prisma.studioGenerationRequest.count({ where: { workspaceId } })).toBe(0);
  } finally {
    service.closeAllConnections();
    service.close();
    vi.unstubAllEnvs();
    await prisma.brandWorkspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, ownerId] } } });
  }
}, 30_000);
