/**
 * Worker entrypoint — `pnpm --filter @brandai/web worker`.
 *
 * Starts every BullMQ worker the web app owns (recognize / parse-manual /
 * generate / edit). The single most important invariant here, learned the
 * hard way on CDS: **this process must not silently exit.** A top-level throw
 * (or an unhandled 'error'/rejection from the shared ioredis connection)
 * exits the container with code 1, the placeholder is already gone, and CDS
 * just shows "stopped" with no stdout — invisible from the API. So we bind a
 * health server FIRST and keep it alive reporting whatever went wrong, which
 * /api/health proxies out for an operator to read. Invalid production auth
 * configuration is the deliberate exception: the first dependency below
 * rejects it before any connection, consumer or health listener is created.
 */
import "./runtime-env";
import { dispatchSolPrimary } from "../deepflare-v2/native-dispatch";
import { createInspirationWorker } from "../inspiration/worker";
import { startOmniProbeWorker } from "../inspiration/omni-probe";
import { startSolResearchWorker } from "../sol-case-research";
import { startSnapshotImageMeasurementWorker } from "../inspiration/snapshot-image-measurement-worker";
import { createOmniAnalysisWorker } from "../omni-analysis/worker";
import { createStudioCopywritingWorker } from "./studio-copywriting.worker";
import { createStudioWritingWorker } from "./studio-writing.worker";
import http from "node:http";
import { watchSourceRevision } from "./source-revision";
import { createRecognizeWorker } from "./recognize.worker";
import { createParseManualWorker } from "./parse-manual.worker";
import { createGenerateWorker } from "./generate.worker";
import { createEditWorker } from "./edit.worker";
import { createDescribeWorker } from "./describe.worker";
import { createIngestWorker } from "./ingest.worker";
import { createSummarizeWorker } from "./summarize.worker";
import { createDecomposeWorker } from "./decompose.worker";
import { createImagePreviewWorker } from "./image-preview.worker";
import { createStudioMaterialWorker } from "./studio-materials.worker";
import { createStudioBrandMaterialWorker } from "./studio-brand-materials.worker";
import { createStudioGenerationArtifactWorker } from "./studio-generation-artifacts.worker";
import { createStudioGenerationComplianceWorker } from "./studio-generation-compliance.worker";
import { createStudioDecompositionWorker } from "./studio-decomposition.worker";
import { createStudioConversationWorker, dispatchStudioConversations } from "./studio-conversation.worker";
import { createComplianceTaskWorker } from "./compliance-task.worker";
import { sweepStaleLegacyTasks } from "@/lib/legacy-task-runtime";
import { sweepStaleGenerations } from "@/lib/generations";
import { dispatchStudioGenerations } from "@/lib/studio-generation";
import { dispatchStudioGeneratedPsds } from "@/lib/studio-generated-psd";
import { generationPoolSettings, prepareGenerationPool } from "./generation-pool";
import { generateQueue, queuePrefix } from "@/lib/queue";
import {
  REQUIRED_AI_GENERATION_REVISION,
  REQUIRED_AI_PARSER_REVISION,
  resolveAiService,
  type AiServiceResolution,
} from "@/lib/ai-service";

const healthPort = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
export const WORKER_REVISION = "ai-discovery-r2";
const workers: { close: () => Promise<void> }[] = [];
const startup = new AbortController();
let pool: ReturnType<typeof generationPoolSettings> | undefined;
let workersReady = false;
let bootError: string | null = null;
let aiService: AiServiceResolution | null = null;

// Bind the health server before constructing anything. Reports:
//   { worker: "starting" }            — port bound, workers not yet created
//   { worker: "ok", count }           — all workers constructed
//   { worker: "error", error, count } — a constructor / runtime error; the
//                                        process stays up so the error is
//                                        visible via /api/health instead of
//                                        an opaque exitCode=1.
http
  .createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        worker: bootError ? "error" : workersReady ? "ok" : "starting",
        workerRevision: WORKER_REVISION,
        commit: process.env.CDS_COMMIT_SHA?.slice(0, 12) ?? null,
        count: workers.length,
        queuePrefix,
        generationPool: pool,
        requiredAiParserRevision: REQUIRED_AI_PARSER_REVISION,
        requiredAiGenerationRevision: REQUIRED_AI_GENERATION_REVISION,
        aiResolution: aiService?.source ?? "checking",
        aiParserRevision: aiService?.parserRevision ?? null,
        aiGenerationRevision: aiService?.generationRevision ?? null,
        ...(bootError ? { error: bootError } : {}),
      }),
    );
  })
  .listen(healthPort, () => {
    console.log(`[workers] health server on :${healthPort}`);
  });

async function startWorkers() {
  pool = generationPoolSettings();
  await prepareGenerationPool(generateQueue, pool, startup.signal);
  if (startup.signal.aborted) return;
  if (pool.role === "generate") {
    workers.push(createGenerateWorker(pool.local));
    workersReady = true;
    watchSourceRevision(process.env.CDS_COMMIT_SHA, shutdown);
    return;
  }
  workers.push(
    createInspirationWorker(),
    startOmniProbeWorker(),
    createOmniAnalysisWorker(),
    createStudioCopywritingWorker(),
    createStudioWritingWorker(),
    createRecognizeWorker(),
    createParseManualWorker(),
    createGenerateWorker(pool.local),
    createEditWorker(),
    createDescribeWorker(),
    createIngestWorker(),
    createSummarizeWorker(),
    createDecomposeWorker(),
    createImagePreviewWorker(),
    createStudioMaterialWorker(),
    createStudioBrandMaterialWorker(),
    createStudioGenerationArtifactWorker(),
    createStudioGenerationComplianceWorker(),
    createStudioDecompositionWorker(),
    createStudioConversationWorker(),
    createComplianceTaskWorker(),
  );
  workers.push(startSolResearchWorker());
  const imageMeasurements = startSnapshotImageMeasurementWorker();
  if (imageMeasurements) workers.push(imageMeasurements);
  workersReady = true;
  console.log(`[workers] started: ${workers.length} worker(s)`);
  void resolveAiService()
    .then((resolution) => {
      aiService = resolution;
      console.log(
        `[workers] AI service: ${resolution.source} parser=${
          resolution.parserRevision ?? "unknown"
        } generation=${resolution.generationRevision ?? "unknown"}`,
      );
    })
    .catch((error) => {
      console.error("[workers] AI service discovery failed:", error);
    });

  // §2.4 (server side) — sweep orphaned PENDING/RUNNING generations whose
  // BullMQ job died with a previous worker/Redis. Run once on boot, then on
  // an interval, so the queue widget never shows a row that nobody will
  // finish. Best-effort: a sweep failure must not crash the worker.
  let sweeping = false;
  const sweep = async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      const generations = await sweepStaleGenerations();
      const tasks = await sweepStaleLegacyTasks();
      if (generations + tasks > 0) console.log(`[sweep] failed ${generations} stale generation(s), ${tasks} stale task(s)`);
    } catch (error) { console.error("[sweep] failed:", error); }
    finally { sweeping = false; }
  };
  void sweep();
  setInterval(sweep, 5 * 60_000).unref();

  // Product requests are durable before Redis enqueue. Recover lost queue
  // delivery after a web crash/Redis outage without issuing a second paid call.
  // The actual DB provider claim lives in the generation processor.
  let dispatchingStudio = false;
  const dispatchStudio = async () => {
    if (dispatchingStudio) return;
    dispatchingStudio = true;
    try { await dispatchStudioConversations(); await dispatchStudioGenerations(); await dispatchStudioGeneratedPsds(); }
    catch { console.error("[studio-generation] outbox recovery unavailable"); }
    finally { dispatchingStudio = false; }
  };
  let dispatchingSol = false;
  const dispatchSol = async () => {
    if (dispatchingSol) return;
    dispatchingSol = true;
    try { await dispatchSolPrimary(); }
    catch { console.error("[sol] native intake unavailable"); }
    finally { dispatchingSol = false; }
  };
  void dispatchSol();
  setInterval(() => { void dispatchSol(); }, 15_000).unref();

  void dispatchStudio();
  setInterval(() => { void dispatchStudio(); }, 15_000).unref();

  watchSourceRevision(process.env.CDS_COMMIT_SHA, shutdown);

}

void startWorkers().catch((err) => {
  bootError = String(err);
  console.error("[workers] FAILED to construct workers:", err);
  // Deliberately do NOT exit — keep the health server up so the cause is
  // observable. CDS readiness already passed (placeholder); a crash here
  // would just produce an invisible stopped container.
});

// The shared ioredis connection emits 'error' on an unreachable/misconfigured
// Redis. An unhandled 'error' event on an EventEmitter throws and crashes the
// process (classic Node footgun) — capture it instead so it surfaces in
// /api/health and the worker stays alive to retry the connection.
process.on("uncaughtException", (err) => {
  bootError = `uncaughtException: ${String(err)}`;
  console.error("[workers] uncaughtException:", err);
});
process.on("unhandledRejection", (reason) => {
  bootError = `unhandledRejection: ${String(reason)}`;
  console.error("[workers] unhandledRejection:", reason);
});

async function shutdown() {
  startup.abort();
  console.log("[workers] shutting down…");
  await Promise.all(workers.map((w) => w.close()));
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
