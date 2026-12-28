// Run from a checkout root. Use a freshly migrated, empty dfcheck_* database
// and a disposable local Redis. See docs/worklog/2026-12-29-generation-delivery.md.
// The application workers are real; the AI and object endpoints are loopback
// fixtures, so this measures scheduling and delivery, never model performance.
"use strict";
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");

const root = process.cwd();
const db = new URL(process.env.DATABASE_URL);
const redis = new URL(process.env.REDIS_URL);
assert.equal(db.protocol, "postgresql:");
assert.equal(redis.protocol, "redis:");
for (const url of [db, redis]) {
  assert.equal(url.hostname, "127.0.0.1");
  assert(!url.search && url.port, "Specify only an explicit local port and database");
}
assert(/^\/dfcheck_[a-z0-9_]+$/.test(db.pathname));
const direct = process.env.DIRECT === "1";
const phase = Number(process.env.PHASE ?? 260);
const delay = Number(process.env.MODEL_MS ?? 13629);
const count = Number(process.env.TRIALS ?? 2);
for (const [value, max] of [[count, 25], [phase, 15000], [delay, 30000]]) {
  assert(Number.isSafeInteger(value) && value >= 0 && value <= max);
}
assert(count > 0);
process.chdir(path.join(root, "apps/web"));
const web = require("node:module").createRequire(path.resolve("package.json"));
web("tsx/cjs");
const { prisma } = web("@brandai/db");
const ws = "w-test", uid = "u-test", project = "p-test";
const read = name => web("./src/lib/" + name);
const deadline = setTimeout(() => { console.error("Timed out"); process.exit(1); }, 100000 + (delay + 5000) * count);

// Separate process: Web and the recovery sweeper must not share connections.
async function submitter() {
  const { submitStudioConversation } = read("studio-conversation");
  const { submitStudioGeneration } = read("studio-generation");
  await prisma.$connect();
  process.on("message", async () => {
    const common = { mutationId: randomUUID(), workflowRevision: 0, documentRevision: 0,
      sizeSelection: { ratioKey: "1:1", resolutionTier: "1K" } };
    const text = "生成一张蓝色圆形海报";
    const row = direct
      ? await submitStudioGeneration(ws, uid, { ...common, projectId: project, prompt: text })
      : await submitStudioConversation(ws, uid, project, { ...common, text, references: [], quickEditTargetId: null });
    process.send(row.messageId ?? row.requestId);
  });
  process.send("ready");
}

async function fixtures() {
  const png = await web("sharp")({ create: { width: 1024, height: 1024, channels: 3, background: "#2266ef" } }).png().toBuffer();
  const objects = new Map(), calls = [];
  const server = http.createServer(async (req, res) => {
    const route = new URL(req.url, "http://127.0.0.1").pathname;
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const reply = data => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(data)); };
    if (route === "/health") return reply({ status: "ok", providerRetryRevision: "single-provider-attempt-r2",
      generationRevision: "gpt-image-2-6-size-quality-r2", parserRevision: "grounded-six-slot-r6" });
    if (route === "/v1/compliance/check") return reply({ results: [], report: { overall: "PASS", checkedAt: new Date().toISOString() } });
    if (route === "/v1/generate") {
      const call = { sent: Date.now() };
      calls.push(call);
      await sleep(delay);
      call.recv = Date.now();
      return reply({ versions: [{ imageUrl: "data:image/png;base64," + png.toString("base64"), width: 1024, height: 1024, params: {} }],
        usage: { imageCount: 1, provider: "loopback", model: "fixture", latencyMs: delay } });
    }
    if (route.startsWith("/local/") && req.method === "PUT") {
      objects.set(route, Buffer.concat(parts));
      res.writeHead(200, { ETag: '"local-object"' });
      return res.end();
    }
    if (objects.has(route)) {
      res.writeHead(200, { "Content-Type": route.endsWith(".webp") ? "image/webp" : "image/png", "Content-Length": objects.get(route).length });
      return res.end(objects.get(route));
    }
    throw Error("Unexpected local endpoint");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const host = "http://127.0.0.1:" + server.address().port;
  Object.assign(process.env, { AI_SERVICE_URL: host, BRANDAI_AI_SERVICE_URL: host,
    IMAGE_PROVIDER: "openai", IMAGE_PROVIDER_API_KEY: "only-local-inert", IMAGE_PROVIDER_BASE_URL: host,
    VLM_PROVIDER_API_KEY: "", VLM_PROVIDER: "", S3_ENDPOINT: host, S3_PUBLIC_URL: host + "/local",
    S3_BUCKET: "local", S3_ACCESS_KEY: "local", S3_SECRET_KEY: "local", BRANDAI_QUEUE_PREFIX: "dfbench-" + randomUUID() });
  await prisma.appSetting.create({ data: { id: "singleton", storageEndpoint: host, storageBucket: "local" } });
  await prisma.user.create({ data: { id: uid, email: "probe@example.invalid", isActive: true } });
  await prisma.brandWorkspace.create({ data: { id: ws, ownerId: uid, name: "Timing" } });
  await prisma.project.create({ data: { id: project, workspaceId: ws, name: "Probe" } });
  return { server, calls };
}

async function measure(sender, calls, n) {
  const start = Date.now();
  const id = await new Promise(resolve => { sender.once("message", resolve); sender.send("submit"); });
  const accept = Date.now() - start;
  assert(id && id !== "ready");
  for (;;) {
    const m = direct ? null : await prisma.studioConversationMessage.findUniqueOrThrow({ where: { id } });
    const requestId = direct ? id : m.generationRequestId;
    const g = requestId && await prisma.studioGenerationRequest.findUniqueOrThrow({ where: { id: requestId }, include: { generation: true } });
    const a = g && await prisma.studioGeneratedMaterial.findFirst({ where: { requestId } });
    const state = [m?.status, g?.status, a?.status].join("/");
    if (/FAILED|CLARIFICATION/.test(state)) throw Error(state);
    if (a?.status === "SUCCEEDED") {
      assert.equal(calls.length, n + 1);
      assert.equal(a.attempts, 1);
      return { n, direct, phase, totalMs: a.updatedAt - start, accept,
        conversationQueue: m && m.startedAt - m.createdAt, intakeToRequest: m && g.createdAt - m.startedAt,
        record: g.generation.finishedAt - g.generation.createdAt,
        generationQueue: g.providerStartedAt - g.generation.createdAt, workerBeforeAI: calls[n].sent - g.providerStartedAt,
        ai: calls[n].recv - calls[n].sent, workerAfterAI: g.generation.finishedAt - calls[n].recv,
        archiveReady: a.createdAt - g.generation.finishedAt, archiveQueue: a.startedAt - a.createdAt,
        archiveWork: a.updatedAt - a.startedAt, localPosts: calls.length, hash: a.sha256 };
    }
    await sleep(100);
  }
}

async function run() {
  assert.equal(await prisma.user.count(), 0, "Requires a new local database");
  assert.equal(await prisma.appSetting.count(), 0);
  const { server, calls } = await fixtures();
  const conversation = read("workers/studio-conversation.worker");
  const generation = read("studio-generation");
  const workers = [conversation.createStudioConversationWorker(), read("workers/generate.worker").createGenerateWorker(),
    read("workers/studio-generation-artifacts.worker").createStudioGenerationArtifactWorker(),
    read("workers/image-preview.worker").createImagePreviewWorker()];
  await Promise.all(workers.map(w => w.waitUntilReady()));
  const sender = fork(__filename, ["submitter"], { cwd: root });
  process.on("exit", () => sender.kill());
  await new Promise((resolve, reject) => { sender.once("message", resolve); sender.once("exit", () => reject(Error("Web stopped"))); });
  // Match the normal 15s cadence. Archive recovery belongs to its own worker.
  let running = false;
  async function sweep() {
    if (running) return;
    running = true;
    try { await conversation.dispatchStudioConversations(); await generation.dispatchStudioGenerations(); }
    finally { running = false; }
  }
  await sweep();
  const timer = setInterval(sweep, 15000);
  await sleep(phase);
  for (let i = 0; i < count; i++) console.log("ROW " + JSON.stringify(await measure(sender, calls, i)));
  await sleep(300);
  const versions = await prisma.generationVersion.count();
  assert.equal(versions, count);
  assert.equal(calls.length, count);
  console.log("CHECK " + JSON.stringify({ tasks: count, localPosts: calls.length, versions,
    previews: await prisma.asset.count({ where: { previewStorageKey: { not: null } } }) }));
  clearInterval(timer);
  sender.kill();
  await Promise.all(workers.map(w => w.close()));
  server.close();
  await prisma.$disconnect();
  clearTimeout(deadline);
  process.exit(0);
}
(process.argv[2] === "submitter" ? submitter() : run()).catch(error => { console.error(error); process.exit(1); });
