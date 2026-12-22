import { traceStudioDelivery } from "../studio-delivery-trace";
import { buildStudioVisualFidelitySnapshot, STUDIO_VISUAL_FIDELITY_PROMPT, type StudioFidelityBrief } from "@/lib/studio-visual-fidelity";
import { createWorkerDeadline, generationRunBudgetMs, settleWorkerCleanup, GENERATION_TARGET_MS } from "../worker-deadline";
import { inlineStudioGenerationReferences } from "@/lib/studio-generation-references";
import { claimStudioGeneration, assertStudioGenerationReady, finishStudioGeneration, stageStudioGenerationOutput } from "@/lib/studio-generation-lifecycle";
import { ensureStudioGenerationArtifacts } from "@/lib/studio-generation-artifacts";
import { studioExactIntent, preflightStudioExactSources, assertStudioExactNotModelInput, type StudioExactSnapshot } from "@/lib/studio-generation-exact";
import { loadStudioEditSource, assertStudioEditNotModelReference, type StudioEditSourceSnapshot } from "@/lib/studio-generation-edit";
import { requireStudioBaseEncryption } from "@/lib/studio-generation-base";
import { recoverSubmittedGeneration, saveStudioImageCheckpoint, studioReceiptOutputParams } from "@/lib/studio-generation-receipt";
import { brandPaletteFromRules } from "@/lib/brand-colour-fidelity";
import { StudioEditRequest, StudioEditResponse, type StudioImageToolSpec } from "@brandai/contracts";
import { Worker, type Job } from "bullmq";
import { prisma, Prisma } from "@brandai/db";
import {
  ComplianceCheckRequest,
  ComplianceCheckResponse,
  ComplianceReport,
  GenerateRequest,
  GenerateResponse,
  type AssetUsageInput,
  type BrandRule,
  type SizeSpec,
} from "@brandai/contracts";
import { connection, queuePrefix } from "@/lib/queue";
import { ai } from "@/lib/ai";
import { StudioImageReceiptUnavailable, StudioOutputCommitUnconfirmed } from "@/lib/ai-failure";
import { ApiException } from "@/lib/api-exception";
import { uploadDataUrlImage } from "@/lib/s3";
import { mirrorGenerationVersionToAsset } from "@/lib/asset-mirror";
import {
  applyWatermarksToImage,
  type ResolvedWatermarkOverlay,
} from "@/lib/watermark";
import { getConfirmedRules } from "@/lib/rules";
import { runPrecheck, type PrecheckResult } from "@/lib/precheck";
import {
  loadAssetUrlMap,
  loadProhibitionReferenceImages,
  serializeProhibition,
} from "@/lib/prohibitions";
import { loadTermLib } from "@/lib/compliance";
import { compileAIConstraints, constraintsEnabled } from "@/lib/ai-constraints";
import { recordUsage, fromGenerateUsage } from "@/lib/usage";
import { LOCAL_TEXT_PRECHECK } from "@/lib/usage-kind";
import { getEffectiveAiSettings } from "@/lib/settings";
import { resolveChatBrandPolicy } from "@/lib/chat-brand-policy";
import { studioConversationProviderSize } from "../studio-conversation-provider-size";
import {
  applyExactAssetLayers,
  type ResolvedExactAssetLayer,
} from "@/lib/exact-assets";

/**
 * K5 — zero-dependency pixel-size probe for a base64 `data:` URL, used as a
 * fallback when the AI service's own probe is unavailable (observed on the CDS
 * gray AI container). Reads the PNG IHDR (gpt-image-* returns PNG) or the JPEG
 * SOF marker directly from the decoded bytes. Returns null on anything it can't
 * parse, so a miss never breaks generation — the requested w×h stays the truth.
 */
function decodeImageSize(
  dataUrl: string,
): { width: number; height: number } | null {
  const m = /^data:[^;,]*(;base64)?,/.exec(dataUrl.slice(0, 256));
  if (!m) return null;
  let buf: Buffer;
  try {
    buf = Buffer.from(dataUrl.slice(m[0].length, m[0].length + (m[1] ? 87380 : 65535)), m[1] ? "base64" : "utf8");
  } catch {
    return null;
  }
  // PNG: 8-byte signature, then IHDR with width/height as big-endian uint32.
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }
  // JPEG: scan for an SOF marker (0xFFC0–0xFFCF, excluding DHT/JPG/DAC).
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length && buf[off] === 0xff) {
      const marker = buf[off + 1];
      if (marker === undefined) break;
      const len = buf.readUInt16BE(off + 2);
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        const height = buf.readUInt16BE(off + 5);
        const width = buf.readUInt16BE(off + 7);
        if (width > 0 && height > 0) return { width, height };
        break;
      }
      off += 2 + len;
    }
  }
  return null;
}

/** Raised when HIGH-severity prohibitions abort generation before any AI
 *  call. The route handler converts this into a 422 (when synchronous) or
 *  Generation.error (when async — which is the worker's job here). */
export class HardBlockError extends Error {
  constructor(public blockers: Array<{ reason: string; source: string }>) {
    super(
      "AI constraint hard-block: " +
        blockers.map((b) => `[${b.source}] ${b.reason}`).join("; "),
    );
    this.name = "HardBlockError";
  }
}

/** §2.2 — raised when the in-worker AI compliance precheck flags the selling
 *  point as FORBIDDEN. Caught by the same FAILED path as HardBlockError; the
 *  message becomes Generation.error and renders in the result panel + activity
 *  log. (Previously this lived in POST as a sync 422 → 529 on slow AI.) */
export class PrecheckBlockError extends Error {
  constructor(public result: PrecheckResult) {
    const reasons = [
      ...result.results,
      ...result.report.textResults,
      ...result.report.visualResults,
    ]
      .filter((r) => r.level === "FORBIDDEN")
      .map((r) => r.reason)
      .slice(0, 3);
    super(
      "卖点文案存在违禁风险：" +
        (reasons.length > 0 ? reasons.join("；") : "未通过合规预检"),
    );
    this.name = "PrecheckBlockError";
  }
}

/** Single-call/Studio budget. Legacy target batches instead receive 3 minutes
 * per size plus 1 minute, capped at 37 minutes. The client's six-minute watch
 * stops polling only; it must keep the receipt and never infer server failure. */
const TIMEOUT_MS = 5 * 60_000;
class GenerationTimeoutError extends Error {
  constructor(timeoutMs = TIMEOUT_MS) {
    super(`generation timed out after ${timeoutMs / 1000}s`);
    this.name = "GenerationTimeoutError";
  }
}

/**
 * Payload enqueued by POST /api/workspaces/[wsId]/generations (and the
 * "重新生成" re-enqueue). The BullMQ job id is what the client polls.
 *
 * The Generation row is created (status PENDING) before enqueuing; this
 * worker flips it RUNNING -> SUCCEEDED/FAILED and writes the version rows.
 */
export interface GenerateJobData {
  workspaceId: string;
  generationId: string;
  /** Persisted by producers for one legacy submission; stale Redis jobs cannot
   * claim a newer retry on the same Generation row. Studio has its own receipt. */
  generationAttemptToken?: string;
  versionCount: number;
  /** Product-only, server-resolved accepted byte identities. Read from the
   * durable request jobData, never accepted from an HTTP caller. */
  studioExpectedAssetSha256?: Record<string, string>;
  studioExactLayout?: StudioExactSnapshot;
  solPilotBindingId?: string;
  solKnowledgeBriefId?: string;
  studioFidelityBrief?: StudioFidelityBrief;
  studioEdit?: StudioEditSourceSnapshot;
  studioImageTool?: StudioImageToolSpec;
  studioReviewOrigin?: import("@brandai/contracts").StudioReviewOrigin;
  studioInpaintContext?: "review-region";
  studioImageToolInputHash?: string;
  studioConversationSize?: { requestedSize: { width: number; height: number }; sizeSource: string; method: "deterministic-contain" };
  /**
   * M3 — text rendering strategy threaded into the AI GenerateRequest.
   * "direct" (default) keeps the model rendering any text; "layered" steers it
   * to leave clean negative space and render NO text. Optional for backward
   * compat with any in-flight jobs enqueued before this field existed.
   */
  textMode?: "direct" | "layered";
  /**
   * P2.0 — when present (and MULTI_SIZE_V1 != "0"), produce one
   * GenerationVersion per target size instead of `versionCount` same-size
   * versions. Each target is generated independently so a single failing size
   * doesn't sink the whole batch.
   */
  targets?: SizeSpec[];
  /**
   * F7 — per-generation style keywords appended into the compiled
   * `AIConstraints.promptAdditions` (so the AI service folds them into the
   * prompt). Optional for backward compat with in-flight jobs.
   */
  styleKeywords?: string[];
  /**
   * F9 / L8 — per-generation reference asset ids. The worker resolves each to
   * its asset URL (within the workspace) and pushes a positive `referenceImage`
   * into the compiled `AIConstraints`. Optional for backward compat.
   */
  referenceAssetIds?: string[];
  /**
   * V0.0.7 — per-generation reference assets with explicit usage mode.
   * STRICT = 必须 100% 调用；INSPIRATION = 仿制借鉴。 `referenceAssetIds`
   * remains a legacy shorthand for INSPIRATION.
   */
  referenceAssets?: {
    assetId: string;
    mode: "STRICT" | "INSPIRATION";
  }[];
  /**
   * V0.0.9 — template library references. These steer the AI only.
   */
  templateReferenceAssetIds?: string[];
  /**
   * V0.0.9 — material library deterministic overlays. These are composited
   * after the base image returns from the AI provider.
   */
  watermarkOverlays?: {
    assetId?: string;
    text?: string;
    enabled: boolean;
    anchor: "top-left" | "top-right" | "bottom-left" | "bottom-right";
    positionMode: "pixel" | "ratio";
    offsetX: number;
    offsetY: number;
    widthPx: number;
    fontFamily: string;
    fontSizePx: number;
    opacity: number;
    textColor: string;
    backgroundEnabled: boolean;
    backgroundColor: string;
    borderEnabled: boolean;
    borderColor: string;
    borderWidth: number;
    cornerRadius: number;
  }[];
  /**
   * V0.0.13 — 对话面板图生图/多图生图输入（有序，≤8）。worker 在 workspace
   * 作用域内把每个引用解析成 URL，并按序折成 STRICT referenceImages
   * （note=IMAGE_INPUT:{序号}）。单图与多图共用 AI 服务同一条
   * /images/edits multipart 路径（规避 prd_agent 多图独立 Vision 分支 bug）。
   */
  imageInputs?: { kind: "VERSION" | "ASSET"; id: string }[];
  /**
   * V0.0.21 — explicit project resource semantics. EXACT is post-composited;
   * ADAPTIVE/REFERENCE become real ordered /images/edits inputs.
   */
  assetUsages?: AssetUsageInput[];
}

/** P2.0 feature flag. Default on; set MULTI_SIZE_V1=0 to fall back to the
 *  P1.2 single-size versionCount path even when `targets` is present. */
export function multiSizeEnabled(): boolean {
  return (process.env.MULTI_SIZE_V1 ?? "1") !== "0";
}

export interface GenerateJobResult {
  generationId: string;
  versionIds: string[];
}

/** Auto-compliance feature flag. Default on; set AUTO_COMPLIANCE_V1=0 to skip
 *  the post-generation visual compliance pass (versions keep null reports,
 *  matching the legacy "manual 复检 only" behavior). */
export function autoComplianceEnabled(): boolean {
  return (process.env.AUTO_COMPLIANCE_V1 ?? "1") !== "0";
}

/**
 * Best-effort post-generation visual compliance. For each freshly created
 * version, runs the AI visual compliance check against the version's image
 * (plus the workspace's CONFIRMED brand rules + term library) and persists the
 * resulting `ComplianceReport` onto the version. So every output is
 * auto-verified instead of waiting for a manual "复检".
 *
 * Failure-safety: this NEVER throws. A per-version compliance failure (AI
 * service down, bad image, parse error) is logged and skipped — the version
 * simply keeps a null `complianceReport` and the generation still succeeds.
 */
async function runAutoCompliance(
  workspaceId: string,
  versionIds: string[],
  brandRules: BrandRule[],
  signal: AbortSignal,
  persist: <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>,
): Promise<void> {
  if (!autoComplianceEnabled() || versionIds.length === 0) return;

  let termLib: Awaited<ReturnType<typeof loadTermLib>> = [];
  // D5 — the workspace's prohibition example assets, fed to the VLM so it can
  // flag a generated image that resembles a negative example. Best-effort: a
  // load failure just means no references (the check still runs on rules+terms).
  let referenceImages: Awaited<
    ReturnType<typeof loadProhibitionReferenceImages>
  > = [];
  try {
    [termLib, referenceImages] = await Promise.all([
      loadTermLib(workspaceId),
      loadProhibitionReferenceImages(workspaceId, "validation"),
    ]);
  } catch (err) {
    console.error(
      `[generate] auto-compliance: failed to load termLib for ${workspaceId}:`,
      err,
    );
    return;
  }

  for (const versionId of versionIds) {
    if (signal.aborted) return;
    try {
      const version = await prisma.generationVersion.findUnique({
        where: { id: versionId },
        select: { imageUrl: true },
      });
      if (!version?.imageUrl) continue;

      const request = ComplianceCheckRequest.parse({
        imageUrl: version.imageUrl,
        brandRules,
        termLib,
        referenceImages,
      });
      const { report } = ComplianceCheckResponse.parse(
        await ai.complianceCheck(request, { signal }),
      );
      signal.throwIfAborted();
      await persist(tx => tx.generationVersion.update({ where: { id: versionId }, data: { complianceReport: ComplianceReport.parse(report) } }));
    } catch (err) {
      // Best-effort: a failed check must not sink the generation.
      console.error(
        `[generate] auto-compliance failed for version ${versionId}:`,
        err,
      );
    }
  }
}

/**
 * Consumes the `generate` queue: loads the workspace's CONFIRMED brand rule
 * library (M2 output), calls the AI service (mock provider by default so
 * this works with no API keys), validates the response against the frozen
 * contract, then persists one GenerationVersion per returned version with a
 * clean `index` and the applied rule ids recorded into `params` so M4/M6 can
 * trace which rules shaped the image.
 */
export async function runGenerateJob(
  job: Job<GenerateJobData>,
): Promise<GenerateJobResult> {
  // Resolve product ownership by DB generation ID, never a Redis-only marker.
  const studioRow = await prisma.studioGenerationRequest.findUnique({ where: { generationId: job.data.generationId } });
  // A redelivered job may have lost only the archive notification after commit.
  if (studioRow?.status === "SUCCEEDED") {
    await ensureStudioGenerationArtifacts(studioRow.id);
    return { generationId: studioRow.generationId, versionIds: [] };
  }
  if (studioRow?.status === "RUNNING") {
    if (studioRow.receiptCheckpoint) await recoverSubmittedGeneration(studioRow);
    return { generationId: studioRow.generationId, versionIds: [] };
  }
  const studio = studioRow ? await claimStudioGeneration(studioRow) : null;
  if (studioRow && !studio) return { generationId: studioRow.generationId, versionIds: [] };
  if (studio) job.data = studio.jobData as unknown as GenerateJobData;
  // Redis progress is advisory. A stalled update must never block the claim,
  // watchdog, or durable image write. Keep only the latest unsent percentage.
  let reporting = false;
  let nextProgress: number | undefined;
  function reportProgress(value: number) {
    nextProgress = value;
    if (reporting) return;
    reporting = true;
    void (async () => {
      while (nextProgress !== undefined) {
        const current = nextProgress;
        nextProgress = undefined;
        try { await job.updateProgress(current); }
        catch { /* The database receipt still records completion. */ }
      }
      reporting = false;
    })();
  }
  const controller = new AbortController();
  const solPilot = studio && job.data.solPilotBindingId ? {workspaceId:studio.workspaceId,userId:studio.userId,projectId:studio.projectId,bindingId:job.data.solPilotBindingId} : undefined;
  const transport = { ...(solPilot && {solPilot}), signal: controller.signal, ...(studio ? { maxResponseBytes: 48 * 1024 * 1024, requireRealImageProvider: true, requestId: studio.id, deadlineAt: studio.expiresAt.getTime() } : {}) };
  const { workspaceId, generationId, versionCount } = job.data;
  const attemptToken = job.data.generationAttemptToken;
  if (!studio && !attemptToken) {
    const error = new Error("生成任务缺少本轮凭据，请重新提交；未调用模型");
    // Upgrade-only exit: an old tokenless delivery must not fail a newer retry.
    await settleWorkerCleanup(prisma.generation.updateMany({
      where: { id: generationId, workspaceId, attemptToken: null, status: "PENDING", studioRequest: { is: null } },
      data: { status: "FAILED", error: error.message, finishedAt: new Date() },
    }));
    throw error;
  }
  const targets =
    (studio || multiSizeEnabled()) && job.data.targets && job.data.targets.length > 0
      ? job.data.targets
      : undefined;
  reportProgress(5);

  const generationRow = await prisma.generation.findUnique({
    where: { id: generationId },
  });
  if (!generationRow || generationRow.workspaceId !== workspaceId) {
    throw new Error(`Generation ${generationId} not found`);
  }
  // Alias to a definitely-non-null local so the nested runGenerationInner
  // (separate TS scope, narrowing doesn't carry across) doesn't need `!`s.
  const generation = generationRow;

  // §2 — wall-clock for the queue widget + activity log. Captured once so
  // every terminal write uses the same baseline.
  const startedAt = new Date();
  // §2.4 watchdog-race fence. Promise.race only decides which promise the
  // OUTER await sees — even an aborted provider may settle late. Without a
  // guard, a slow-but-eventual success would run its SUCCEEDED update and
  // overwrite the watchdog's FAILED (and could clobber a user-triggered
  // regenerate). `settled` makes the FIRST terminal writer win: whoever
  // (watchdog catch OR inner success) calls writeTerminal first wins, the
  // loser's call is a no-op. Local to this invocation, so a later regenerate
  // is a separate run with its own fence and can't be corrupted by this
  // run's orphan.
  let settled = false;
  let checkpointSaved = false;
  const awaitingReceipt = (error: unknown) => error instanceof StudioOutputCommitUnconfirmed
    || (checkpointSaved && (error instanceof StudioImageReceiptUnavailable || error instanceof GenerationTimeoutError
      || (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))));
  let studioOutputWrite: Promise<string> | undefined;
  let archiveWakeup: Promise<void> | undefined;
  function wakeArchive(requestId: string) {
    return archiveWakeup ??= ensureStudioGenerationArtifacts(requestId).catch(() => undefined);
  }
  async function settleLegacyGeneration(status: "SUCCEEDED" | "FAILED", message: string | null) {
    const finishedAt = new Date();
    const terminal = await prisma.generation.updateMany({
      where: { id: generationId, workspaceId, attemptToken, status: "RUNNING", startedAt },
      data: { status, error: message, finishedAt, durationMs: finishedAt.getTime() - startedAt.getTime() },
    });
    return terminal.count === 1;
  }
  const writeTerminal = async (
    extra: { status: "SUCCEEDED" | "FAILED"; error: unknown },
  ): Promise<boolean> => {
    if (settled) return false;
    settled = true;
    try {
      if (studio) return finishStudioGeneration(studio, extra.status, extra.error);
      return await settleLegacyGeneration(extra.status, typeof extra.error === "string" ? extra.error : null);
    } catch (error) { settled = false; throw error; }
  };

  async function writeGeneration<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, signal = controller.signal, completed = false): Promise<T> {
    signal.throwIfAborted();
    return prisma.$transaction(async tx => {
      const lease = await tx.generation.updateMany({
        where: { id: generationId, workspaceId, attemptToken, status: completed ? "SUCCEEDED" : "RUNNING", startedAt },
        data: { startedAt },
      });
      if (lease.count !== 1) throw new Error("Generation run is no longer active; discarding late result");
      signal.throwIfAborted();
      const value = await work(tx);
      signal.throwIfAborted();
      return value;
    }, { maxWait: 1_000, timeout: 5_000 });
  }

  // T-conn-b — owner id for per-user usage attribution (best-effort).
  let ownerId: string | undefined;

  // Abort the transport when the total budget ends. Conditional task claims
  // stop stalled-job replays, and transaction fences reject late persistence.
  const timeoutMs = studio ? Math.max(1, studio.expiresAt.getTime() - Date.now()) : generationRunBudgetMs(targets?.length);
  let watchdog: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_, reject) => {
    watchdog = setTimeout(
      () => { const error = new GenerationTimeoutError(timeoutMs); controller.abort(error); reject(error); },
      timeoutMs,
    );
  });

  try {
    const result = await Promise.race([claimAndRun(), timeout]);
    if (watchdog) clearTimeout(watchdog);
    return result;
  } catch (err) {
    controller?.abort();
    if (watchdog) clearTimeout(watchdog);
    // This transaction owns the paid result. A notification failure or watchdog
    // must not race it with a FAILED write. The sweep handles an uncertain commit.
    if (studio && studioOutputWrite) {
      const write = { status: "pending" as "pending" | "committed" | "rejected" | "unconfirmed" };
      await settleWorkerCleanup(studioOutputWrite.then(() => { write.status = "committed"; }, cause => {
        write.status = cause instanceof StudioOutputCommitUnconfirmed ? "unconfirmed" : "rejected";
      }));
      if (write.status === "committed") {
        await settleWorkerCleanup(wakeArchive(studio.id));
        return { generationId, versionIds: [] };
      }
      if (write.status === "pending" || write.status === "unconfirmed") throw err;
    }
    // A temporary read outage leaves the encrypted ticket eligible for the
    // outbox until the original deadline. No recovery delivery may POST.
    if (awaitingReceipt(err)) throw err;
    // writeTerminal no-ops if the inner already settled SUCCEEDED (can't
    // normally happen — a success clears the watchdog — but keeps the
    // invariant "first terminal write wins" airtight).
    await settleWorkerCleanup(writeTerminal({ status: "FAILED", error: studio ? err : String(err) }));
    throw err;
  }

  async function claimAndRun(): Promise<GenerateJobResult> {
    if (!studio) {
      const claim = await prisma.generation.updateMany({
        where: { id: generationId, workspaceId, attemptToken, status: "PENDING", studioRequest: { is: null } },
        data: { status: "RUNNING", error: null, startedAt, finishedAt: null },
      });
      if (claim.count === 1 && controller.signal.aborted) {
        await settleWorkerCleanup(settleLegacyGeneration("FAILED", String(controller.signal.reason)));
      }
      controller.signal.throwIfAborted();
      if (claim.count !== 1) return { generationId, versionIds: [] };
    }
    ownerId = (await prisma.brandWorkspace.findUnique({
      where: { id: workspaceId }, select: { ownerId: true },
    }))?.ownerId ?? undefined;
    controller.signal.throwIfAborted();
    return runGenerationInner();
  }

  async function runGenerationInner(): Promise<GenerateJobResult> {
    const layer = job.data.studioEdit?.decomposition;
    const maskedSol = Boolean(studio && solPilot && job.data.studioImageTool?.operation === "inpaint");
    const unbrandedTool = !!job.data.studioImageTool && !maskedSol;
    if (layer && (!studio || !solPilot || !job.data.solKnowledgeBriefId || job.data.studioImageTool)) {
      throw new ApiException(409,"图层改稿缺少试点授权或已确认的修改建议。");
    }
    const studioExact = studio ? studioExactIntent(job.data) : null;
    if (studioExact) await preflightStudioExactSources(workspaceId, generation.projectId, studioExact.layout, controller!.signal);
    const studioEdit = studio && job.data.studioEdit
      ? layer
        ? await loadStudioEditSource(workspaceId, generation.projectId, job.data.studioEdit, controller.signal, true, {userId:studio.userId,currentSelection:true})
        : job.data.studioImageTool
          ? await loadStudioEditSource(workspaceId, generation.projectId, job.data.studioEdit, controller.signal, true)
          : await loadStudioEditSource(workspaceId, generation.projectId, job.data.studioEdit, controller.signal)
      : null;
    if (studioEdit && targets?.length !== 1) throw new Error("Product edits require exactly one output size");
    // §V0.02 #6 — latest-first ONLY for the generation prompt: newly created /
    // just re-enabled rules take precedence in the constraint. Snapshots and the
    // hard-block gates keep the deterministic default order (docs/10 #4).
    const brandRules = await getConfirmedRules(workspaceId, {
      order: "recency",
      respectKitAvailability: true,
    });
    reportProgress(20);

    // The internal compliance service scans a local lexicon for text-only
    // requests. The existing pilot text allowance is still enforced separately.
    async function textPrecheck() {
      const pcStart = Date.now();
      let pc: PrecheckResult | undefined;
      try {
        pc = await runPrecheck({
          workspaceId,
          text: generation.sellingPoint,
        }, transport);
        if (pc.blocking) throw new PrecheckBlockError(pc);
      } catch (err) {
        if (err instanceof PrecheckBlockError || solPilot) throw err;
        // Infra failure of the precheck itself shouldn't sink the job — log
        // and continue. The downstream generate will surface any real model
        // error; visual compliance still runs post-gen.
        console.warn("[generate] precheck call failed, continuing:", err);
      } finally {
        await recordUsage({
          workspaceId,
          userId: ownerId,
          generationId,
          ...LOCAL_TEXT_PRECHECK,
          status: pc && !pc.blocking ? "SUCCEEDED" : "FAILED",
          latencyMs: pc?.latencyMs ?? Date.now() - pcStart,
        });
      }
      controller?.signal.throwIfAborted();
      reportProgress(25);
    }
    if (!studio) await textPrecheck();

    // P1.2 — aggregate ProhibitionRule + structured rule deltas into a
    // compiled `AIConstraints` payload. Feature-flagged so the legacy
    // summary-only P0 path remains reachable via AI_CONSTRAINTS_V1=0.
    let aiConstraints: ReturnType<
      typeof compileAIConstraints
    >["aiConstraints"] = {
      promptAdditions: [],
      negativePrompt: [],
      hardBlocks: [],
      referenceImages: [],
    };
    let blockers: Array<{ reason: string; source: string }> = [];
    let automaticBrandLogoAsset: {
      id: string;
      url: string;
      mimeType: string;
    } | null = null;
    if (constraintsEnabled()) {
      const prohRows = await prisma.prohibitionRule.findMany({
        where: {
          workspaceId,
          status: "ACTIVE",
          affectsGeneration: true,
        },
        orderBy: { createdAt: "asc" },
      });
      const prohibitions = prohRows.map(serializeProhibition);
      // D5 — resolve each prohibition's positive/negative example asset to a
      // fetchable URL so the compiler can emit `referenceImages` the AI service
      // folds into the prompt / forwards to the provider.
      const assetUrls = await loadAssetUrlMap(
        workspaceId,
        prohRows.flatMap((p) => [
          p.positiveExampleAssetId,
          p.negativeExampleAssetId,
        ]),
      );
      const compiled = compileAIConstraints(
        brandRules,
        prohibitions,
        assetUrls,
      );
      aiConstraints = compiled.aiConstraints;
      blockers = compiled.blockers;
      if (blockers.length > 0) {
        throw new HardBlockError(blockers);
      }

      // Brand-manual visual evidence is part of the active project-level kit,
      // not a one-off user pick. Feed the confirmed primary logo as the single
      // locked reference (exact pixels) and representative imagery as style
      // inspiration. This makes PDF-imported assets affect generation instead
      // of merely decorating the Brand Kit page.
      const evidenceRows = brandRules.flatMap((rule) =>
        (Array.isArray(rule.evidence) ? rule.evidence : [])
          .map((e) =>
            e && typeof e === "object" && "assetId" in e
              ? {
                  rule,
                  assetId: String((e as { assetId?: unknown }).assetId ?? ""),
                }
              : null,
          )
          .filter(
            (x): x is { rule: BrandRule; assetId: string } =>
              !!x?.assetId &&
              (x.rule.type === "logo" || x.rule.type === "imagery"),
          ),
      );
      const kitAssets = await prisma.asset.findMany({
        where: {
          id: { in: Array.from(new Set(evidenceRows.map((x) => x.assetId))) },
          workspaceId,
          libraryKind: "BRAND_KIT",
          availableForGeneration: true,
          deprecatedAt: null,
          mimeType: { startsWith: "image/" },
        },
        select: { id: true, url: true, mimeType: true, source: true },
      });
      const kitAssetMap = new Map(kitAssets.map((asset) => [asset.id, asset]));
      const primaryLogo = evidenceRows.find(
        (item) => item.rule.type === "logo" && kitAssetMap.has(item.assetId),
      );
      if (primaryLogo) {
        const asset = kitAssetMap.get(primaryLogo.assetId)!;
        automaticBrandLogoAsset = {
          id: asset.id,
          url: asset.url,
          mimeType: asset.mimeType,
        };
      }
      const imagery = evidenceRows
        .filter(
          (item) =>
            item.rule.type === "imagery" && kitAssetMap.has(item.assetId),
        )
        .slice(0, 4);
      const kitReferences = [
        ...(primaryLogo
          ? [
              {
                url: kitAssetMap.get(primaryLogo.assetId)!.url,
                polarity: "positive" as const,
                mode: "STRICT" as const,
                source: `brand_rule:${primaryLogo.rule.id}`,
                note: "BRAND_LOGO_LOCKED: authoritative project Brand Kit primary logo; reserve a safe area and never invent a substitute.",
                sourceHint: kitAssetMap.get(primaryLogo.assetId)!.source,
              },
            ]
          : []),
        ...imagery.map((item) => ({
          url: kitAssetMap.get(item.assetId)!.url,
          polarity: "positive" as const,
          mode: "INSPIRATION" as const,
          source: `brand_rule:${item.rule.id}`,
          note: `Project Brand Kit imagery reference: ${item.rule.summary}`,
          sourceHint: kitAssetMap.get(item.assetId)!.source,
        })),
      ];
      if (kitReferences.length > 0) {
        aiConstraints = {
          ...aiConstraints,
          referenceImages: [...aiConstraints.referenceImages, ...kitReferences],
        };
      }
    }

    // F7 / F9 / L8 — per-generation style keywords + reference assets. Merged
    // into the compiled AIConstraints regardless of the AI_CONSTRAINTS_V1 flag
    // so the user's explicit picks always reach the AI service:
    //  - styleKeywords → appended to promptAdditions (the AI service folds
    //    promptAdditions into the prompt; no AI-service contract change).
    //  - referenceAssetIds → each resolved to its asset URL (workspace-scoped)
    //    and pushed as a positive referenceImage. Ownership was IDOR-checked at
    //    the POST route; we re-scope the lookup to the workspace here too.
    // Track explicit user picks so we forward `aiConstraints` even when the
    // AI_CONSTRAINTS_V1 flag is off — the user's deliberate style/reference
    // choices must always reach the AI service.
    let hasExplicitPicks = false;
    const styleKeywords = (job.data.styleKeywords ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (styleKeywords.length > 0) {
      aiConstraints = {
        ...aiConstraints,
        promptAdditions: [...aiConstraints.promptAdditions, ...styleKeywords],
      };
      hasExplicitPicks = true;
    }
    const legacyReferenceItems = Array.from(
      new Map(
        [
          ...(job.data.referenceAssetIds ?? []).map((assetId) => ({
            assetId,
            mode: "INSPIRATION" as const,
          })),
          ...(job.data.referenceAssets ?? []),
        ]
          .filter((x) => !!x.assetId)
          .map((x) => [x.assetId, x]),
      ).values(),
    );
    const templateReferenceAssetIds = Array.from(
      new Set([
        ...(job.data.templateReferenceAssetIds ?? []),
        ...legacyReferenceItems
          .filter((r) => r.mode !== "STRICT")
          .map((r) => r.assetId),
      ]),
    );
    const legacyWatermarkOverlays =
      legacyReferenceItems
        .filter((r) => r.mode === "STRICT")
        .map((r) => ({
          assetId: r.assetId,
          enabled: true,
          anchor: "bottom-right" as const,
          positionMode: "pixel" as const,
          offsetX: 24,
          offsetY: 24,
          widthPx: 120,
          fontFamily: "Inter",
          fontSizePx: 28,
          opacity: 0.85,
          textColor: "#111827",
          backgroundEnabled: false,
          backgroundColor: "#FFFFFF",
          borderEnabled: false,
          borderColor: "#7C5CFF",
          borderWidth: 1,
          cornerRadius: 0,
        })) ?? [];
    const watermarkOverlays = [
      ...(job.data.watermarkOverlays ?? []),
      ...legacyWatermarkOverlays,
    ];
    if (templateReferenceAssetIds.length > 0) {
      const refAssets = await prisma.asset.findMany({
        // Only feed generatable IMAGE assets as visual references — mirror the
        // recognize path's lifecycle guard (skip deprecated/disabled) and
        // exclude non-image assets (e.g. VI_DOC/PDF) that can't steer image gen.
        where: {
          id: { in: templateReferenceAssetIds },
          workspaceId,
          availableForGeneration: true,
          deprecatedAt: null,
          mimeType: { startsWith: "image/" },
          libraryKind: { in: ["TEMPLATE", "MATERIAL"] },
        },
        select: { id: true, url: true, source: true, fileName: true },
      });
      const refImages = templateReferenceAssetIds
        .map((id) => {
          const a = refAssets.find((r) => r.id === id);
          if (!a?.url) return null;
          return {
            url: a.url,
            polarity: "positive" as const,
            source: `asset:${id}`,
            mode: "INSPIRATION" as const,
            note: `TEMPLATE_REFERENCE: use as style, composition, color or proportion inspiration only. Asset: ${a.fileName}`,
            // K7 — thread the asset's provenance so the AI service applies the
            // strict initial-host SSRF check to WEBSITE-harvested references
            // (DNS-rebinding guard). UPLOAD/storage keeps the trusting default.
            // `Asset.source` ("UPLOAD"|"WEBSITE") matches AssetSourceHint.
            sourceHint: a.source,
          };
        })
        .filter((r): r is NonNullable<typeof r> => r !== null);
      if (refImages.length > 0) {
        aiConstraints = {
          ...aiConstraints,
          promptAdditions: [
            ...aiConstraints.promptAdditions,
            `Use ${refImages.length} selected template image(s) only as inspiration references: borrow style, composition, color or visual language, but do not copy them as final content.`,
          ],
          referenceImages: [...aiConstraints.referenceImages, ...refImages],
        };
        hasExplicitPicks = true;
      }
    }
    const watermarkAssetIds = Array.from(
      new Set(
        watermarkOverlays
          .map((overlay) => overlay.assetId)
          .filter((id): id is string => !!id),
      ),
    );
    const watermarkAssets =
      watermarkAssetIds.length > 0
        ? await prisma.asset.findMany({
            where: {
              id: { in: watermarkAssetIds },
              workspaceId,
              availableForGeneration: true,
              deprecatedAt: null,
              mimeType: { startsWith: "image/" },
              libraryKind: "MATERIAL",
            },
            select: { id: true, url: true, mimeType: true },
          })
        : [];
    const watermarkAssetMap = new Map(watermarkAssets.map((a) => [a.id, a]));
    const missingWatermarkIds = watermarkAssetIds.filter(
      (id) => !watermarkAssetMap.has(id),
    );
    if (missingWatermarkIds.length > 0) {
      throw new Error(
        `watermark asset unavailable: ${missingWatermarkIds.join(", ")}`,
      );
    }
    const resolvedWatermarkOverlays: ResolvedWatermarkOverlay[] =
      watermarkOverlays.map((overlay) => {
        const asset = overlay.assetId
          ? watermarkAssetMap.get(overlay.assetId)
          : null;
        return {
          ...overlay,
          ...(asset
            ? { assetUrl: asset.url, assetMimeType: asset.mimeType }
            : {}),
        };
      });
    // Project-level Brand Kit logo composition is automatic and intentionally
    // has no workspace UI control. The model receives the logo as identity
    // context, then the worker composites the exact source pixels so an
    // invented/redrawn mark can never become the final authority.
    const automaticBrandLogoOverlay: ResolvedWatermarkOverlay | null =
      automaticBrandLogoAsset
        ? {
            assetId: automaticBrandLogoAsset.id,
            assetUrl: automaticBrandLogoAsset.url,
            assetMimeType: automaticBrandLogoAsset.mimeType,
            enabled: true,
            anchor: "top-left",
            positionMode: "ratio",
            offsetX: 0.035,
            offsetY: 0.035,
            widthPx: 196,
            fontFamily: "Inter",
            fontSizePx: 28,
            opacity: 1,
            textColor: "#111827",
            backgroundEnabled: false,
            backgroundColor: "#FFFFFF",
            borderEnabled: false,
            borderColor: "#7C5CFF",
            borderWidth: 1,
            cornerRadius: 0,
          }
        : null;
    const resolvedOutputOverlays = [
      ...resolvedWatermarkOverlays,
      ...(automaticBrandLogoOverlay ? [automaticBrandLogoOverlay] : []),
    ];

    const sceneType = generation.sceneType;

    // Re-generate: capture prior root versions but DON'T delete them yet —
    // only swap them out once the replacement has actually been generated +
    // persisted AND this run is the authoritative winner (writeTerminal true).
    // Deleting up-front lost the previous (possibly final) versions whenever the
    // provider timed out / all sizes failed / upload threw.
    //
    // Partial retry ({targets:[oneSize]}) must ONLY replace the retried target's
    // root — deleting every root would turn a complete multi-size kit into a
    // single version. So scope the stale set by params.targetKey for a partial
    // retry, and drop all roots only for a full regenerate. New rows for a
    // partial retry start above the highest existing index (siblings kept, no
    // collision); a full regenerate stays clean 0-based (all roots removed).
    const allRoots = await prisma.generationVersion.findMany({
      where: { generationId, parentVersionId: null },
      select: { id: true, index: true, params: true },
    });
    const retryKeys =
      targets && targets.length > 0 ? new Set(targets.map((t) => t.key)) : null;
    const staleRootIds = (
      retryKeys
        ? allRoots.filter((r) => {
            const k = (r.params as { targetKey?: unknown } | null)?.targetKey;
            return typeof k === "string" && retryKeys.has(k);
          })
        : allRoots
    ).map((r) => r.id);
    const baseIndex = retryKeys
      ? allRoots.reduce((m, r) => Math.max(m, r.index), -1) + 1
      : 0;
    async function dropStaleRoots() {
      if (staleRootIds.length > 0) {
        await writeGeneration(tx => tx.generationVersion.deleteMany({
          where: { id: { in: staleRootIds }, generationId },
        }), controller.signal, true);
      }
    }

    // V0.0.13 — 对话面板图像输入：workspace 作用域内解析（defense-in-depth，
    // route 层已 IDOR 校验过一次），按用户给定顺序折成 STRICT referenceImages。
    const imageInputs = job.data.imageInputs ?? [];
    if (imageInputs.length > 0) {
      const versionIds = imageInputs
        .filter((r) => r.kind === "VERSION")
        .map((r) => r.id);
      const assetIds = imageInputs
        .filter((r) => r.kind === "ASSET")
        .map((r) => r.id);
      const [versionRows, assetRows] = await Promise.all([
        versionIds.length > 0
          ? prisma.generationVersion.findMany({
              where: {
                id: { in: versionIds },
                // 与 route 层同口径按 Campaign 作用域（Codex P2）：VERSION
                // 输入必须属于本次出图所在 project，防止跨 Campaign 的出图
                // 经陈旧/构造 job 泄入本项目的生成输入。
                generation: { workspaceId, projectId: generation.projectId },
              },
              select: { id: true, imageUrl: true },
            })
          : Promise.resolve([]),
        assetIds.length > 0
          ? prisma.asset.findMany({
              where: {
                id: { in: assetIds },
                workspaceId,
                // 生命周期闸与 route 同口径：入队后素材被停用出图的窗口期
                // 也拦住（解析不到 → 抛可读错误 → FAILED）。
                availableForGeneration: true,
                deprecatedAt: null,
                mimeType: { startsWith: "image/" },
              },
              select: { id: true, url: true, source: true },
            })
          : Promise.resolve([]),
      ]);
      const versionMap = new Map(versionRows.map((v) => [v.id, v]));
      const assetMap = new Map(assetRows.map((a) => [a.id, a]));
      const inputRefs = imageInputs.map((r, i) => {
        const resolved =
          r.kind === "VERSION" ? versionMap.get(r.id) : assetMap.get(r.id);
        const url =
          resolved && "imageUrl" in resolved
            ? resolved.imageUrl
            : resolved?.url;
        if (!resolved || !url) {
          throw new Error(
            `对话引用的图片不可用（${r.kind === "VERSION" ? "出图版本" : "素材"} ${r.id} 不在本品牌空间或已失效）`,
          );
        }
        return {
          url,
          polarity: "positive" as const,
          source: `${r.kind === "VERSION" ? "version" : "asset"}:${r.id}`,
          mode: "STRICT" as const,
          // note 只承载机器可读的序号标记 —— 展示文本(chatContext.displayText)
          // 与模型层物理分离，绝不把文件名/URL 拼进用户可见消息。
          note: `IMAGE_INPUT:${i + 1}`,
          // K7 — WEBSITE 采集素材走严格 SSRF 初始 host 校验；出图版本存于
          // 自有存储，走 UPLOAD 信任策略。
          sourceHint:
            resolved && "source" in resolved && resolved.source === "WEBSITE"
              ? ("WEBSITE" as const)
              : ("UPLOAD" as const),
        };
      });
      aiConstraints = {
        ...aiConstraints,
        referenceImages: [...aiConstraints.referenceImages, ...inputRefs],
      };
      hasExplicitPicks = true;
    }

    // V0.0.21 — project resource semantics. EXACT sources are resolved for the
    // deterministic post-compositor only and are intentionally NOT appended to
    // referenceImages. ADAPTIVE/REFERENCE are real ordered model inputs.
    const assetUsages = [...(job.data.assetUsages ?? [])].sort(
      (a, b) => a.order - b.order,
    );
    const usageAssetIds = assetUsages.map((usage) => usage.assetId);
    const usageAssets =
      usageAssetIds.length > 0
        ? await prisma.asset.findMany({
            where: {
              id: { in: usageAssetIds },
              workspaceId,
              availableForGeneration: true,
              deprecatedAt: null,
              mimeType: { startsWith: "image/" },
            },
            select: {
              id: true,
              url: true,
              mimeType: true,
              source: true,
              fileName: true,
            },
          })
        : [];
    const usageAssetMap = new Map(
      usageAssets.map((asset) => [asset.id, asset]),
    );
    const missingUsageAssetIds = usageAssetIds.filter(
      (id) => !usageAssetMap.has(id),
    );
    if (missingUsageAssetIds.length > 0) {
      throw new Error(
        `project resource unavailable: ${missingUsageAssetIds.join(", ")}`,
      );
    }
    const resolvedExactAssetLayers: ResolvedExactAssetLayer[] = assetUsages
      .filter((usage) => usage.mode === "EXACT")
      .map((usage) => {
        const asset = usageAssetMap.get(usage.assetId)!;
        return {
          assetId: usage.assetId,
          assetUrl: asset.url,
          assetMimeType: asset.mimeType,
          transform: usage.exactTransform,
        };
      });
    const modelAssetUsages = assetUsages.filter(
      (usage) => usage.mode !== "EXACT",
    );
    if (resolvedExactAssetLayers.length > 0) {
      const slots = resolvedExactAssetLayers
        .map((layer, index) => {
          const t = layer.transform;
          return `slot ${index + 1}: center ${Math.round(t.xRatio * 100)}%/${Math.round(
            t.yRatio * 100,
          )}%, width ${Math.round(t.widthRatio * 100)}%, rotation ${Math.round(
            t.rotationDeg,
          )}°`;
        })
        .join("; ");
      aiConstraints = {
        ...aiConstraints,
        promptAdditions: [
          ...aiConstraints.promptAdditions,
          `[EXACT_LAYOUT] Generate the background around these reserved composition slots (${slots}). Do not draw substitute products, people, logos or objects inside them; the authoritative locked source pixels will be composited after generation.`,
        ],
      };
      hasExplicitPicks = true;
    }
    if (modelAssetUsages.length > 0) {
      const refs = modelAssetUsages.map((usage, index) => {
        const asset = usageAssetMap.get(usage.assetId)!;
        return {
          url: asset.url,
          polarity: "positive" as const,
          source: `asset:${usage.assetId}`,
          mode: "STRICT" as const,
          note: `ASSET_USAGE:${usage.mode}:${index + 1}`,
          sourceHint: asset.source,
        };
      });
      aiConstraints = {
        ...aiConstraints,
        referenceImages: [...aiConstraints.referenceImages, ...refs],
      };
      hasExplicitPicks = true;
    }

    // V0.0.13 — 管理员配置的图像系统提示词（AppSetting > env，空则不注入）。
    const { imageSystemPrompt } = await getEffectiveAiSettings();

    // V0.0.18 — chat uses one of two server-authoritative policies, without UI
    // switches: no active rules → free direct creation; active rules → compact
    // branded_direct. The latter MUST retain compiled additions and automatic
    // Brand Kit references. This replaces V0.0.13g's blanket clearing, which
    // made the "Brand Kit auto-applied" badge diverge from the real AI request.
    const chatOrigin = generation.chatContext != null;
    const chatBrandPolicy = resolveChatBrandPolicy({
      chatOrigin,
      brandRules,
      aiConstraints,
      preserveCompiledConstraints: !!studio,
    });
    aiConstraints = chatBrandPolicy.aiConstraints;

    if (layer || maskedSol) {
      // Local edits cannot overlay a mandatory mark or use a second strict reference.
      // Optional inspiration can be omitted; keep textual constraints and all hard blocks.
      if (studioExact?.layout || resolvedOutputOverlays.some(overlay => overlay.enabled) ||
        aiConstraints.referenceImages.some(ref => ref.mode !== "INSPIRATION" || ref.polarity !== "positive")) {
        throw new ApiException(422,layer ? "当前品牌或项目要求额外的图像参考、标识或水印，无法只修改这一层。请使用整稿编辑。"
          : "当前品牌或项目要求额外的图像参考、标识或水印，暂无法只修改涂抹区。请核对品牌要求。");
      }
      aiConstraints = {...aiConstraints, referenceImages:[]};
    }
    const studioReferences = studio ? await inlineStudioGenerationReferences(workspaceId, aiConstraints.referenceImages, controller!.signal, studioExact!.modelExpected) : null;
    if (studioReferences) assertStudioExactNotModelInput(studioExact!.layout, studioReferences.audit);
    if (studioEdit && job.data.studioEdit && studioReferences) assertStudioEditNotModelReference(job.data.studioEdit, studioExact?.layout, studioReferences.audit);
    if (studioReferences) aiConstraints = { ...aiConstraints, referenceImages: studioReferences.references };
    if (studio && !job.data.studioImageTool) aiConstraints = { ...aiConstraints,
      promptAdditions: [...aiConstraints.promptAdditions, STUDIO_VISUAL_FIDELITY_PROMPT] };

    // Check product sources and geometry before the local text precheck.
    // The company legacy sequence remains unchanged.
    if (studio) {
      if (studioExact?.layout || resolvedOutputOverlays.length) requireStudioBaseEncryption();
      await assertStudioGenerationReady(studio, controller!.signal);
      // This adapter reads the current copy term library, sends brandRules:[]
      // and no image; it does not reload the accepted image-generation rules.
      await textPrecheck();
    }

    const baseFields = {
      ...(studio && !job.data.studioImageTool ? { visualFidelityRevision: "visual-fidelity-guard/1" as const } : {}),
      providerRetryPolicy: "never" as const,
      sceneType: generation.sceneType,
      sellingPoint: generation.sellingPoint,
      scene: chatOrigin ? "" : generation.scene,
      brandRules: chatBrandPolicy.brandRules,
      ...(chatBrandPolicy.promptMode
        ? { promptMode: chatBrandPolicy.promptMode }
        : {}),
      // M3 — forward the chosen text mode (defaults to "direct" when a job was
      // enqueued before this field existed, preserving legacy behavior).
      textMode: job.data.textMode ?? "direct",
      ...((studio && !unbrandedTool) || constraintsEnabled() || hasExplicitPicks ? { aiConstraints } : {}),
      ...(imageSystemPrompt ? { systemPrompt: imageSystemPrompt } : {}),
    };
    // Bind the final request after the static instruction has been appended.
    // Reference bytes participate only in the hash, never the public receipt.
    const visualFidelitySnapshot = studio ? buildStudioVisualFidelitySnapshot({
      prompt: generation.sellingPoint, brandRules: chatBrandPolicy.brandRules,
      editSource: studioEdit ? job.data.studioEdit ?? null : null,
      referenceAudit: studioReferences?.audit ?? [], imageTool: job.data.studioImageTool,
      effectiveConstraints: baseFields.aiConstraints, brief: job.data.studioFidelityBrief,
    }) : null;
    const constraintEcho = (studio || constraintsEnabled())
      ? {
          // Persist the FINAL policy-adjusted payload, not the pre-chat draft,
          // so version params prove exactly which constraints/references reached
          // the AI service for this output.
          appliedNegativePrompt: aiConstraints.negativePrompt,
          appliedPromptAdditions: aiConstraints.promptAdditions,
          machineRulesApplied: aiConstraints.machineRules ?? {},
          appliedReferenceImages: studioReferences ? studioReferences.audit : aiConstraints.referenceImages,
        }
      : {};

    // 审计留痕与实际发给 AI 的规则同源（Codex P2）：chat-origin/direct 分支
    // 刻意不发品牌规则（baseFields.brandRules = []），若仍把全量 confirmed
    // 规则 id 盖进版本 params，导出/审计会声称这些规则塑造了图——与事实相反。
    const appliedRuleIds = unbrandedTool ? [] : baseFields.brandRules.map((r) => r.id);
    // Brand colours reach the model as prompt text, so a render can ignore them
    // (a green subject coming back red). Check the finished pixels against the
    // palette that was actually sent, and record the outcome on the version.
    // Only the rules that really went out count: chat-origin paths strip
    // brandRules, and claiming a check against rules that were never sent would
    // repeat the overclaiming this is meant to fix.
    const brandPalette = job.data.studioImageTool ? [] : brandPaletteFromRules(baseFields.brandRules);

    const archiveParams = studio ? {
      visualFidelitySnapshot, appliedRuleIds, appliedBrandRuleCount: appliedRuleIds.length,
      brandConstraintMode: appliedRuleIds.length ? "BRANDED" : "FREE",
      brandRuleApplicationReason: unbrandedTool ? "IMAGE_TOOL" : appliedRuleIds.length ? "APPLIED" : "NO_APPLICABLE_RULES", sceneType, ...constraintEcho,
      ...(job.data.studioImageTool ? { imageTool: job.data.studioImageTool.operation } : {}),
      textMode: job.data.textMode ?? "direct", imageKind: studioEdit ? "EDITED" : "GENERATED",
      ...(styleKeywords.length ? { styleKeywords } : {}),
      ...(templateReferenceAssetIds.length ? { templateReferenceAssetIds } : {}),
      ...(imageInputs.length ? { imageInputs } : {}), ...(assetUsages.length ? { assetUsages } : {}),
      ...(watermarkOverlays.length && !job.data.studioImageTool ? { watermarkOverlays } : {}),
      ...(legacyReferenceItems.length ? { referenceAssets: legacyReferenceItems } : {}),
      studioPostprocess: { watermarkOverlays: job.data.studioImageTool ? [] : resolvedOutputOverlays,
        ...(brandPalette.length ? { colourCheckPalette: brandPalette } : {}),
        ...(job.data.studioImageTool ? { imageTool: job.data.studioImageTool.operation } : {}),
        ...(job.data.studioConversationSize ? { conversationSize: job.data.studioConversationSize } : {}),
        automaticBrandLogoAssetId: job.data.studioImageTool ? null : automaticBrandLogoAsset?.id ?? null, brandRules: unbrandedTool ? [] : brandRules,
        ...(studioExact?.layout ? { exactLayout: studioExact.layout } : {}),
        ...(studioEdit ? { editSource: job.data.studioEdit } : {}),
        assetSha256: Object.fromEntries((studioReferences?.audit ?? []).map(item => [String(item.assetId), String(item.sha256)])) },
    } : {};
    const singleImage = targets ? targets.length === 1 : versionCount === 1;
    const imageTransport = studio && singleImage ? { ...transport, beforeStudioImagePost: async (base: string, key: string) => {
      await saveStudioImageCheckpoint(studio, base, key, archiveParams, ownerId);
      checkpointSaved = true;
    } } : transport;

    async function persist(
      v: GenerateResponse["versions"][number],
      index: number,
      signal = controller.signal,
    ): Promise<string> {
      signal.throwIfAborted();
      if (studio) {
        studioOutputWrite = stageStudioGenerationOutput(studio, { imageUrl: v.imageUrl, width: v.width, height: v.height,
          params: studioReceiptOutputParams(archiveParams, job.data, v.params) }, index);
        const outputId = await studioOutputWrite;
        // Fetch expiring sources immediately after the receipt commits, even
        // when usage accounting is slow. The outbox recovers a lost wakeup.
        if (!v.imageUrl.startsWith("data:")) void wakeArchive(studio.id);
        return outputId;
      }
      // gpt-image-* returns a giant base64 data: URL. Upload it to
      // object storage and persist the resulting public URL instead of bloating
      // Postgres. Non-data URLs (e.g. mock provider hosted URLs) pass through.
      // K5 — prefer the AI service's probed size; fall back to a local
      // header read of the original data: URL (the AI probe is unreliable on
      // the gray container, but the worker always has the raw bytes here).
      const baseImageUrl =
        resolvedExactAssetLayers.length > 0
          ? await uploadDataUrlImage(
              v.imageUrl,
              `generations/${workspaceId}/bases`,
              signal,
            )
          : null;
      const exactComposited =
        resolvedExactAssetLayers.length > 0
          ? await applyExactAssetLayers(v.imageUrl, resolvedExactAssetLayers)
          : { imageUrl: v.imageUrl, appliedAssetIds: [] };
      const watermarked =
        resolvedOutputOverlays.length > 0
          ? await applyWatermarksToImage(
              exactComposited.imageUrl,
              resolvedOutputOverlays,
            )
          : { imageUrl: exactComposited.imageUrl, appliedAssetIds: [] };
      const finalImageUrl = watermarked.imageUrl;
      const localSize =
        v.actualWidth && v.actualHeight ? null : decodeImageSize(finalImageUrl);
      const actualSize =
        v.actualWidth && v.actualHeight
          ? { actualWidth: v.actualWidth, actualHeight: v.actualHeight }
          : localSize
            ? { actualWidth: localSize.width, actualHeight: localSize.height }
            : {};
      const imageUrl = await uploadDataUrlImage(
        finalImageUrl,
        `generations/${workspaceId}`,
        signal,
      );
      const created = await writeGeneration(tx => tx.generationVersion.create({
        data: {
          generationId,
          index,
          imageUrl,
          width: v.width,
          height: v.height,
          params: {
            ...v.params,
            appliedRuleIds,
            brandConstraintMode: brandRules.length > 0 ? "BRANDED" : "FREE",
            appliedBrandRuleCount: appliedRuleIds.length,
            ...(automaticBrandLogoAsset &&
            watermarked.appliedAssetIds.includes(automaticBrandLogoAsset.id)
              ? {
                  appliedBrandLogoAssetId: automaticBrandLogoAsset.id,
                  brandLogoComposition: "deterministic-source-overlay",
                }
              : {}),
            sceneType,
            // K5 — persist the ACTUAL returned pixel size. gpt-image-2 keeps
            // validated literal sizes, while legacy models/gateways may differ.
            // The AI service also echoes these into
            // `v.params`; stamping from the typed response fields here makes the
            // record robust even if a provider drops the param echo. Absent when
            // the size probe failed / mock provider (requested w×h stays truth).
            ...actualSize,
            ...constraintEcho,
            // K5 / M3 — stamp the chosen text mode onto each version so 重新生成
            // can reconstruct it from prior roots (mirrors styleKeywords below;
            // defaults to "direct" for jobs enqueued before this field existed).
            textMode: job.data.textMode ?? "direct",
            // F7 / F9 / L8 — stamp the per-generation picks onto each version so
            // they display and so 重新生成 can reconstruct them from prior roots.
            ...(styleKeywords.length > 0 ? { styleKeywords } : {}),
            ...(templateReferenceAssetIds.length > 0
              ? { templateReferenceAssetIds }
              : {}),
            // V0.0.13 — 对话面板图像输入留痕（重试/审计可重建）。
            ...(imageInputs.length > 0 ? { imageInputs } : {}),
            ...(assetUsages.length > 0 ? { assetUsages } : {}),
            ...(baseImageUrl ? { baseImageUrl } : {}),
            ...(exactComposited.appliedAssetIds.length > 0
              ? {
                  appliedExactAssetIds: exactComposited.appliedAssetIds,
                  exactComposition: "identity-locked-source-layer",
                }
              : {}),
            ...(watermarkOverlays.length > 0 ? { watermarkOverlays } : {}),
            ...(watermarked.appliedAssetIds.filter((id) =>
              watermarkAssetIds.includes(id),
            ).length > 0
              ? {
                  appliedWatermarkAssetIds: watermarked.appliedAssetIds.filter(
                    (id) => watermarkAssetIds.includes(id),
                  ),
                }
              : {}),
            imageKind: "GENERATED",
            ...(legacyReferenceItems.length > 0
              ? { referenceAssets: legacyReferenceItems }
              : {}),
          } as Prisma.InputJsonValue,
          // complianceReport / parentVersionId / isFinal left null/default
          // for M5 / M4 / M6 to fill in.
        },
      }), signal);
      // F18 · 出图回流素材库 — 把刚落库的出图版本镜像成一条真实 Asset，使生成图与
      // 上传素材并列出现在素材库（P04）。best-effort：失败只 warn，绝不让出图 FAILED。
      const mWidth =
        (actualSize as { actualWidth?: number }).actualWidth ?? v.width;
      const mHeight =
        (actualSize as { actualHeight?: number }).actualHeight ?? v.height;
      await mirrorGenerationVersionToAsset({
        signal, persist: work => writeGeneration(work, signal),
        workspaceId,
        generationVersionId: created.id,
        imageUrl,
        dataUrl: finalImageUrl,
        width: mWidth,
        height: mHeight,
        sceneType,
        fileLabel: `${(generation.scene || "AI 出图").slice(0, 40)} #${index + 1}`,
        aiDescription: generation.scene || undefined,
      });
      return created.id;
    }

    const versionIds: string[] = [];

    if (targets) {
      // P2.0 — multi-size fan-out. One AI call per target (versionCount=1 at
      // that size). Each target is isolated: a single size failing does NOT
      // sink the batch. Failed sizes accumulate into Generation.error; the
      // batch is SUCCEEDED as long as ≥1 size produced a version.
      const failures: string[] = [];
      // 部分重试时从现有最大 index 之后开始,避免与保留的兄弟尺寸版本撞 index;
      // 全新多尺寸生成 baseIndex=0(无旧 root)。
      let index = baseIndex;
      for (const t of targets) {
        // §2.4 — stop persisting further sizes once the watchdog has FAILED
        // this run; don't attach orphan versions to a timed-out generation.
        if (settled) {
          console.warn(
            `[generate] ${generationId} settled (timeout) mid-batch; stopping at size ${t.key}`,
          );
          break;
        }
        // Keep this outside the per-size catch so an authoritative 409 remains
        // readable instead of becoming an opaque "all target sizes failed".
        if (studio) await assertStudioGenerationReady(studio, controller!.signal);
        const targetDeadline = createWorkerDeadline(
          studio ? Math.max(1, studio.expiresAt.getTime() - Date.now()) : GENERATION_TARGET_MS,
          `尺寸 ${t.key}`,
        );
        const targetSignal = AbortSignal.any([controller.signal, targetDeadline.signal]);
        try {
          await targetDeadline.run((async () => {
          const request = GenerateRequest.parse({
            ...baseFields,
            ...(unbrandedTool ? { brandRules: [], aiConstraints: { ...baseFields.aiConstraints, referenceImages: [] } } : {}),
            versionCount: 1,
            // Custom dialog pixels (e.g. 1080×1920 or 1024×576) can be valid
            // deliverables but invalid model inputs. Only adapt the transport;
            // jobData retains the exact output size for archival/composition.
            // Pixel mask tools already adapt their source size in the AI layer.
            targets: [studio && job.data.studioConversationSize && !job.data.studioImageTool && !layer
              ? { ...t, ...studioConversationProviderSize(t) } : t],
          });
          targetSignal.throwIfAborted();
          const targetTransport = { ...imageTransport, signal: targetSignal };
          const imageTool = layer ? { operation:"repaint-layer" as const, sourceSha256:layer.assetSha256 } : job.data.studioImageTool;
          const result = studioEdit
            ? StudioEditResponse.parse(await ai.studioEdit(StudioEditRequest.parse({ imageUrl: studioEdit.imageUrl, generation: request, ...(imageTool && {imageTool}),
                ...(imageTool?.operation === "inpaint" && job.data.studioReviewOrigin && job.data.studioInpaintContext
                  && { inpaintContext: job.data.studioInpaintContext }),
              }), targetTransport))
            : GenerateResponse.parse(await ai.generate(request, targetTransport));
          if (studio) traceStudioDelivery("model_response_received", studio.id);
          targetSignal.throwIfAborted();
          if (settled) {
            console.warn(
              `[generate] ${generationId} settled (timeout) after size ${t.key} AI call; discarding`,
            );
            throw new Error("Generation already settled; discarding late target");
          }
          if (studio && result.versions.length !== 1) throw new Error("Product generation must return exactly one image");
          for (const v of result.versions) {
            const id = await persist(v, index, targetSignal);
            targetSignal.throwIfAborted();
            versionIds.push(id);
            index += 1;
          }
          await recordUsage({
            workspaceId,
            userId: ownerId,
            kind: "GENERATE",
            status: "SUCCEEDED",
            generationId,
            ...fromGenerateUsage(result.usage),
          });
          })());
        } catch (sizeErr) {
          if (awaitingReceipt(sizeErr)) throw sizeErr;
          await recordUsage({
            workspaceId,
            userId: ownerId,
            kind: "GENERATE",
            status: "FAILED",
            generationId,
            size: `${t.width}x${t.height}`,
          });
          // One Studio target corresponds to one receipt. Keep its structured
          // failure, including the distinction between a rejection and a lost reply.
          if (studio && targets.length === 1) throw sizeErr;
          failures.push(`[${t.key} ${t.label} ${t.width}×${t.height}] ${String(sizeErr)}`);
        } finally { targetDeadline.dispose(); }
        controller.signal.throwIfAborted();
        reportProgress(
          25 + Math.round((index / Math.max(targets.length, 1)) * 70),
        );
      }

      if (versionIds.length === 0) {
        // All sizes failed → FAILED (the catch below records the error too).
        throw new Error("All target sizes failed: " + failures.join("; "));
      }
      // §2.4 — skip the terminal write if the watchdog already FAILED this
      // run (orphan after timeout): don't resurrect a timed-out generation.
      if (
        !(await writeTerminal({
          status: "SUCCEEDED",
          error: failures.length > 0 ? failures.join("; ") : null,
        }))
      ) {
        console.warn(
          `[generate] ${generationId} already settled (timeout); discarding late multi-size success`,
        );
        return { generationId, versionIds };
      }
      // Replacement is persisted and this run won → now safe to remove old roots.
      if (studio) { await wakeArchive(studio.id); return { generationId, versionIds: [] }; }
      await dropStaleRoots();
      // Best-effort auto visual compliance AFTER SUCCEEDED is written: it's
      // optional + can be slow (VLM calls); if the watchdog fires during it, the
      // FAILED write no-ops (settled), so a job with usable outputs stays
      // SUCCEEDED instead of being flipped to FAILED.
      await runAutoCompliance(workspaceId, versionIds, brandRules, controller.signal, work => writeGeneration(work, controller.signal, true));
      reportProgress(100);
      return { generationId, versionIds };
    }

    // Legacy P1.2 same-size versionCount path (unchanged).
    const request = GenerateRequest.parse({
      ...baseFields,
      versionCount,
    });
    if (studio) await assertStudioGenerationReady(studio, controller!.signal);
    let raw: unknown;
    try {
      controller.signal.throwIfAborted();
      raw = await ai.generate(request, imageTransport);
      if (studio) traceStudioDelivery("model_response_received", studio.id);
      controller.signal.throwIfAborted();
    } catch (genErr) {
      if (awaitingReceipt(genErr)) throw genErr;
      await recordUsage({
        workspaceId,
        userId: ownerId,
        kind: "GENERATE",
        status: "FAILED",
        generationId,
        size: generation.sceneType,
      });
      throw genErr;
    }
    // Re-validate AI output against the frozen contract before persisting.
    const result = GenerateResponse.parse(raw);
    if (studio) {
      if (result.versions.length !== 1) throw new Error("Product generation must return exactly one image");
      await persist(result.versions[0]!, 0);
    }
    await recordUsage({
      workspaceId,
      userId: ownerId,
      kind: "GENERATE",
      status: "SUCCEEDED",
      generationId,
      ...fromGenerateUsage(result.usage),
    });
    reportProgress(70);

    // §2.4 — if the watchdog already FAILED this run while ai.generate() was
    // in flight, do NOT write version rows: stale versions would attach to a
    // now-FAILED generation and mix with a user retry. Bail before persisting.
    if (settled) {
      console.warn(
        `[generate] ${generationId} settled (timeout) before persist; discarding ${result.versions.length} late version(s)`,
      );
      return { generationId, versionIds };
    }

    if (!studio) {
      for (const [index, version] of result.versions.entries()) {
        versionIds.push(await persist(version, index));
      }
    }

    // §2.4 — see multi-size path: don't overwrite a watchdog FAILED.
    if (!(await writeTerminal({ status: "SUCCEEDED", error: null }))) {
      console.warn(
        `[generate] ${generationId} already settled (timeout); discarding late success`,
      );
      return { generationId, versionIds };
    }
    // Replacement is persisted and this run won → now safe to remove old roots.
    if (studio) { await wakeArchive(studio.id); return { generationId, versionIds: [] }; }
    await dropStaleRoots();
    // Best-effort auto visual compliance AFTER SUCCEEDED is written (see
    // multi-size path): optional + slow, must not let the watchdog flip a job
    // with usable outputs to FAILED.
    await runAutoCompliance(workspaceId, versionIds, brandRules, controller.signal, work => writeGeneration(work, controller.signal, true));
    reportProgress(100);
    return { generationId, versionIds };
  }
}

export function createGenerateWorker(concurrency = 2) {
  const worker = new Worker<GenerateJobData, GenerateJobResult>(
    "generate",
    runGenerateJob,
    // A lost image worker leaves its job active until BullMQ detects the expired
    // lock. Scan more often without shortening a live worker's renewable lease.
    { connection, prefix: queuePrefix, concurrency, stalledInterval: 5_000 },
  );
  worker.on("failed", (job, err) => {
    console.error(`[generate] job ${job?.id} failed:`, err);
  });
  worker.on("completed", (job) => {
    console.log(`[generate] job ${job.id} completed`);
  });
  return worker;
}
