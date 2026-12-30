/** Real authenticated owned-editor acceptance against a disposable database.
 * Actual pointer gestures drive the shipped UI; Prisma only verifies its data.
 * Uploads use the real worker/storage. Provider calls require an explicit flag.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { chromium, expect, type Browser, type BrowserContext, type Frame, type Locator, type Page, type Route } from "playwright/test";
import { prisma } from "@brandai/db";
import sharp from "sharp";
import { hashPassword } from "../src/lib/password";
import { uploadReceiptMatches, summarizeUploadReceipt, summarizeUploadRow, type AcceptedUpload, type UploadEvidenceRow } from "./studio-upload-evidence";
import { classifyUploadFailure, uploadTaskToken } from "../src/lib/studio-upload-diagnostics";
import { assertOwnedDocumentWritable, parseOwnedDocument } from "../src/lib/owned-canvas-model";

const base = new URL(process.env.WORKBENCH_TEST_URL ?? "http://127.0.0.1:3000");
const database = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (database.pathname !== "/novart_integration_test" || !["localhost", "127.0.0.1"].includes(database.hostname)
  || !["localhost", "127.0.0.1"].includes(base.hostname)) throw new Error("Owned UI acceptance requires a loopback app and disposable novart_integration_test database.");
if (process.env.WORKBENCH_TEST_IMAGE_EDIT === "1") throw new Error("The modification UI is available, but this script does not yet verify a real image-edit provider round trip. Do not count workflow persistence as image-edit acceptance.");
const artifacts = path.resolve(process.env.WORKBENCH_UI_ARTIFACTS ?? ".novart-ui-artifacts", `port-${base.port || "80"}`);
const networkProblems: string[] = [], browserErrors: string[] = [], requests: Array<{ path: string; method: string; status: number }> = [];
const privateValues: string[] = [], contexts: BrowserContext[] = [], fixtureUsers: string[] = [];
const acceptedUploads: AcceptedUpload[] = [], uploadReceipts = new Map<string, ReturnType<typeof summarizeUploadReceipt>>();
const deferred = ["Homepage attachments handoff", "Unsent creation draft autosave/pagehide recovery", "Workflow purpose and modification-target persistence", "Real EXACT-generation output frames", "Real image-modification provider acceptance", "Real AI decomposition quality, private layer storage and editable result round trip", "Per-object/nested-frame export", "Compliance UI and notification deep links"];
const knowledgeChecks: string[] = [];
let browser: Browser | undefined, currentPage: Page | undefined, step = "initialize", passed = 0, realHomepageHandoff = false, realDraftPersistence = false, realWorkflowPersistence = false, realConversationPersistence = false, realOrderedConversationReferences = false, realKnowledge = false, realBrands = false;
const check = (label: string) => { passed++; console.log(`PASS ${label}`); };
const knowledgeCheck = (label: string) => { knowledgeChecks.push(label); check(label); };
const enter = (label: string) => { step = label; console.log(`STEP ${label}`); };
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function safe(value: string) {
  let result = value; privateValues.forEach(secret => { result = result.replaceAll(secret, "[private fixture]"); });
  return result.replace(/https?:\/\/[^\s"'<>]+/g, value => { try { const url = new URL(value); return url.origin + url.pathname; } catch { return "[URL]"; } }).slice(0, 1200);
}
async function eventually<T>(label: string, read: () => Promise<T | null | false | undefined>, timeout = 45000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const result = await read(); if (result !== null && result !== false && result !== undefined) return result as T; await new Promise(resolve => setTimeout(resolve, 250)); }
  throw new Error(`Timed out: ${label}`);
}
type Shape = { id: string; typeName: string; type: string; x: number; y: number; rotation: number; props: Record<string, any>; meta?: Record<string, any> };
function store(canvas: string): Record<string, Shape> {
  assert.ok(canvas.startsWith("SHAKKERDATA://"));
  const value = JSON.parse(gunzipSync(Buffer.from(canvas.slice("SHAKKERDATA://".length), "base64")).toString("utf8"));
  assert.ok([1, 2, 3].includes(value.novartOwnedCanvas?.version), "Document must use a recognized owned model version");
  assertOwnedDocumentWritable(parseOwnedDocument(value));
  assert.ok(value.tldrawSnapshot?.document?.store, "Compatible envelope must retain a document store"); return value.tldrawSnapshot.document.store;
}
async function saved(frame: Frame, projectId: string, predicate: (items: Shape[]) => boolean = () => true) {
  await expect(frame.getByTestId("owned-editor")).toHaveAttribute("data-save-state", "saved", { timeout: 45000 });
  return eventually("real saved document", async () => { const row = await prisma.editorDocument.findUnique({ where: { projectId } }); if (!row?.canvas) return null;
    const items = Object.values(store(row.canvas)).filter(item => item.typeName === "shape"); return predicate(items) ? { row, items } : null; });
}
type DraftExpectation = { prompt: string; ratio: string; quality: string };
type WorkflowExpectation = { mode: "generate" | "modify"; target: { shapeId: string; assetSha256: string } | null; references: Array<{ shapeId: string; assetSha256: string; purpose: "EXACT" | "ADAPTIVE" | "REFERENCE"; participates: boolean }> };
async function persistedDraft(userId: string, workspaceId: string, projectId: string, expected: DraftExpectation, expectedTarget?: string | null) {
  const row = await eventually("real composer draft row", async () => {
    const value = await prisma.studioConversation.findUnique({ where: { workspaceId_userId_projectId: { workspaceId, userId, projectId } } });
    const form = value?.draft as any;
    return value && form?.text === expected.prompt && form?.sizeSelection?.ratioKey === expected.ratio && form?.sizeSelection?.resolutionTier === expected.quality
      && (expectedTarget === undefined || form.quickEditTargetId === expectedTarget) ? value : null;
  });
  assert.equal(row.userId, userId); assert.equal(row.workspaceId, workspaceId); assert.equal(row.projectId, projectId); assert.ok(row.draftRevision >= 1);
  return row;
}
async function restoredDraft(frame: Frame, expected: DraftExpectation) {
  await openConversation(frame);
  await expect(frame.getByTestId("conversation-draft-status")).toHaveAttribute("data-saved", "true");
  await expect(frame.getByRole("textbox", { name: "对话设计需求", exact: true })).toHaveValue(expected.prompt);
  await expect(frame.getByRole("combobox", { name: "对话图片比例", exact: true })).toHaveValue(expected.ratio);
  await expect(frame.getByRole("combobox", { name: "对话图片画质", exact: true })).toHaveValue(expected.quality);
  await expect(frame.getByRole("combobox", { name: "对话图片比例", exact: true })).toBeVisible();
  await expect(frame.getByRole("combobox", { name: "对话图片画质", exact: true })).toBeVisible();
}
async function persistedWorkflow(projectId: string, workspaceId: string, expected: WorkflowExpectation, revision: number) {
  const row = await prisma.workbenchProjectState.findUniqueOrThrow({ where: { projectId } });
  assert.equal(row.workspaceId, workspaceId); assert.equal(row.workflowRevision, revision);
  assert.equal(row.workflowMode, expected.mode); assert.deepEqual(row.workflowTarget, expected.target); assert.deepEqual(row.workflowReferences, expected.references);
  assert.ok(row.workflowUpdatedAt); return row;
}
async function restoredWorkflow(frame: Frame, expected: WorkflowExpectation) {
  await openWorkflow(frame);
  const panel = frame.getByTestId("owned-workflow");
  await expect(panel).toHaveAttribute("data-workflow-state", "ready"); await expect(panel).toHaveAttribute("data-workflow-dirty", "false");
  // Modification targets now live in the conversation draft, not this drawer.
  await expect(frame.getByRole("combobox", { name: "创作方式", exact: true })).toHaveCount(0);
  await expect(frame.getByTestId("owned-workflow-reference")).toHaveCount(expected.references.length);
  for (const [index, ref] of expected.references.entries()) {
    await expect(frame.getByRole("combobox", { name: `素材用途 ${index + 1}`, exact: true })).toHaveValue(ref.purpose);
    await expect(frame.getByRole("checkbox", { name: `参与生成 ${index + 1}`, exact: true })).toBeChecked({ checked: ref.participates });
  }
  await expect(frame.getByRole("button", { name: "完成并应用到对话", exact: true })).toBeVisible();
}
async function openConversation(frame: Frame) {
  const close = frame.getByRole("button", { name: "关闭工具窗口", exact: true });
  if (await close.isVisible()) await close.click();
  const expand = frame.getByRole("button", { name: "展开对话", exact: true });
  if (await expand.isVisible()) await expand.click();
  const tab = frame.getByRole("tab", { name: "对话改图", exact: true });
  if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(frame.getByTestId("owned-conversation")).toBeVisible();
  await expect(frame.getByTestId("owned-conversation")).toHaveAttribute("data-conversation-ready", "true");
  const settings = frame.getByTestId("conversation-settings");
  if (await settings.getAttribute("aria-expanded") === "true") await settings.click();
}
async function openAdvancedGeneration(frame: Frame) {
  await openConversation(frame);
  const settings = frame.getByTestId("conversation-settings");
  if (await settings.getAttribute("aria-expanded") === "false") await frame.getByLabel("生成设置", { exact: true }).click();
  await expect(frame.getByRole("textbox", { name: "对话设计需求", exact: true })).toBeVisible();
}
async function openWorkflow(frame: Frame) {
  await openAdvancedGeneration(frame);
  await frame.getByRole("button", { name: "素材用途与输出画框", exact: true }).click();
  await expect(frame.getByTestId("owned-workflow")).toHaveAttribute("data-workflow-state", "ready");
}
async function openTasks(frame: Frame) {
  await openConversation(frame);
  await frame.getByRole("tab", { name: "任务记录", exact: true }).click();
  await expect(frame.getByRole("region", { name: "项目任务记录", exact: true })).toBeVisible();
  await expect(frame.getByRole("button", { name: "刷新任务", exact: true })).toBeVisible();
}
async function conversationDraft(userId: string, workspaceId: string, projectId: string, text: string, assetIds: string[] = [], size?: { ratioKey: string; resolutionTier: string }, expectedTarget?: string | null) {
  return eventually("real persistent conversation draft", async () => {
    const row = await prisma.studioConversation.findUnique({ where: { workspaceId_userId_projectId: { workspaceId, userId, projectId } } });
    const value = row?.draft as any;
    return row && value?.text === text && JSON.stringify(value.references.map((ref: any) => ref.assetId)) === JSON.stringify(assetIds)
      && (!size || value.sizeSelection?.ratioKey === size.ratioKey && value.sizeSelection?.resolutionTier === size.resolutionTier)
      // Explicit null waits for a cleared target in SQL; unchanged text and
      // references alone can still match the row before debounced autosave.
      && (expectedTarget === undefined || value.quickEditTargetId === expectedTarget) ? row : null;
  });
}
async function saveWorkflow(frame: Frame) {
  await expect(frame.getByTestId("owned-workflow")).toHaveAttribute("data-workflow-dirty", "true");
  // The shipped control saves and applies in one operation, then closes the
  // modal. Reopen its readback to retain the original ready/clean assertions.
  await frame.getByRole("button", { name: "完成并应用到对话", exact: true }).click();
  await expect(frame.getByRole("dialog", { name: "素材与画框", exact: true })).toBeHidden();
  await openWorkflow(frame);
  await expect(frame.getByTestId("owned-workflow")).toHaveAttribute("data-workflow-state", "ready");
  await expect(frame.getByTestId("owned-workflow")).toHaveAttribute("data-workflow-dirty", "false");
  await expect(frame.getByRole("button", { name: "完成并应用到对话", exact: true })).toBeVisible();
  await openConversation(frame);
}
async function openCanvasTools(surface: Frame | Page) {
  const more = surface.getByRole("button", { name: "更多画布工具", exact: true });
  if (await more.getAttribute("aria-expanded") !== "true") await more.click();
  await expect(surface.getByRole("toolbar", { name: "更多画布工具面板", exact: true })).toBeVisible();
}
async function pinSelectedCanvasReference(frame: Frame, workspaceId: string, shapeId: string, assetId: string) {
  await frame.locator(`[data-testid="owned-layer-row"][data-layer-id="${shapeId}"] .oc-layer-select`).click();
  const original = `/api/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}/raw`;
  const selected = frame.locator(`[data-owned-id="${shapeId}"]`);
  await expect(selected).toHaveAttribute("data-selected", "true");
  await assertRenderedImage(selected, original);
  await expect(frame.getByTestId("conversation-target").locator("img")).toHaveAttribute("src", materialSource(original));
  await expect(frame.getByRole("button", { name: "取消修改对象", exact: true })).toBeEnabled();
  // A previous toast cannot acknowledge this asynchronous material readback.
  const dismiss = frame.getByRole("button", { name: "关闭提示", exact: true });
  if (await dismiss.isVisible()) await dismiss.click();
  await frame.getByRole("button", { name: "加入对话", exact: true }).click();
  await expect(frame.getByTestId("owned-notice")).toContainText("图片已加入对话；改变画布选择不会替换这些引用。");
}
async function newPage(serviceWorkers: "allow" | "block" = "allow") {
  const context = await browser!.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN", serviceWorkers }); contexts.push(context);
  await context.route("**/*", async route => { const url = new URL(route.request().url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== base.origin) { networkProblems.push(`${url.origin}${url.pathname}`); await route.abort("blockedbyclient"); } else await route.continue(); });
  context.on("request", request => { const url = new URL(request.url());
    if (request.serviceWorker() && ["http:", "https:"].includes(url.protocol) && url.origin !== base.origin) networkProblems.push(`worker ${url.origin}${url.pathname}`);
    if (/\/(?:originals|m12-native)\//.test(url.pathname)) networkProblems.push(`product loaded retired captured SDK: ${url.pathname}`); });
  context.on("response", response => { requests.push({ path: new URL(response.url()).pathname, method: response.request().method(), status: response.status() }); if (requests.length > 50) requests.shift(); });
  const page = await context.newPage(); currentPage = page; page.setDefaultTimeout(30000);
  page.on("pageerror", error => browserErrors.push(safe(error.message))); page.on("dialog", dialog => { void dialog.accept(); }); return page;
}
async function login(page: Page, email: string, password: string, destination = "/") {
  // Login fetches providers from useEffect, after React has attached the form
  // handlers. DOMContentLoaded alone allows a cold browser to submit the SSR
  // form natively and lose both the controlled input and callback URL.
  const initialized = page.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/providers"
    && response.request().method() === "GET");
  await page.goto(new URL(destination, base).href, { waitUntil: "domcontentloaded" }); await expect(page).toHaveURL(/\/login(?:\?|$)/);
  if (destination === "/") assert.equal(new URL(page.url()).searchParams.get("callbackUrl"), "/studio");
  assert.equal((await initialized).status(), 200, "Login provider initialization must succeed before input");
  await page.locator('input[type="email"]').fill(email); await page.locator('input[type="password"]').fill(password); await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/studio(?:-editor)?(?:[?#]|$)/, { timeout: 30000 });
}
async function studioReady(page: Page) {
  await expect(page.locator(".np-startup")).toHaveCount(0, { timeout: 45000 });
  await page.waitForFunction(() => { const state = (window as any).NovartStudio?.snapshot(); return state?.stateLoaded === true && state.homeStart?.loaded === true; }, undefined, { timeout: 30000 }); await expect(page.locator("#ns-meta-alert")).toBeHidden();
}
async function editorFrame(page: Page, projectId: string) {
  const element = page.locator(`iframe[data-testid="studio-canvas-frame"][data-project-id="${projectId}"]`); await expect(element).toBeVisible({ timeout: 45000 });
  const frame = await (await element.elementHandle())!.contentFrame(); assert.ok(frame); await frame.waitForURL(url => url.pathname === "/studio-editor", { timeout: 45000 });
  await expect(frame.getByTestId("owned-canvas")).toBeVisible(); await openCanvasTools(frame); await expect(frame.getByRole("button", { name: "画笔", exact: true })).toBeVisible();
  await frame.getByRole("button", { name: "更多画布工具", exact: true }).click();
  await frame.waitForFunction(() => document.documentElement.dataset.nvStudioCanvasReady === "true");
  assert.equal(await frame.evaluate(() => Boolean((window as any).webpackChunk_lovartai_lovart_shell)), false, "Owned frame must not mount vendor webpack"); await expect(frame.locator(".tl-container, .tl-canvas")).toHaveCount(0); return frame;
}
async function knowledgeFrame(page: Page, workspaceId: string) {
  await page.locator("#ns-brand-knowledge-tab").click();
  const iframe = page.locator("iframe.ns-knowledge-frame"); await expect(iframe).toBeVisible();
  const frame = await (await iframe.elementHandle())!.contentFrame(); assert.ok(frame);
  await expect(frame.getByTestId("brand-knowledge-editor")).toHaveAttribute("data-workspace-id", workspaceId);
  assert.equal(new URL(frame.url()).pathname, "/studio-brand-knowledge");
  assert.equal(new URL(frame.url()).searchParams.get("workspaceId"), workspaceId);
  return frame;
}
function knowledgeRuleCard(surface: Frame | Page, summary: string) {
  return surface.locator("div.group.relative").filter({ has: surface.locator("div.mt-1\\.5 > span").filter({ hasText: summary }) });
}
async function knowledgeRuleMenu(surface: Frame | Page, summary: string) {
  const card = knowledgeRuleCard(surface, summary); await expect(card).toBeVisible(); await card.hover();
  const trigger = card.getByRole("button", { name: "规则操作", exact: true });
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  return card.getByRole("menu", { name: "规则操作菜单", exact: true });
}
async function gesture(page: Page, frame: Frame, points: Array<[number, number]>) {
  const box = await frame.getByTestId("owned-canvas").boundingBox(); assert.ok(box); await page.mouse.move(box.x + points[0]![0], box.y + points[0]![1]); await page.mouse.down();
  for (const [x, y] of points.slice(1)) await page.mouse.move(box.x + x, box.y + y, { steps: 5 }); await page.mouse.up();
}
async function exportScene(page: Page, frame: Frame, format: "png" | "svg", label: string) {
  await openConversation(frame);
  await openCanvasTools(frame);
  await frame.getByRole("button", { name: "导出", exact: true }).click(); const pending = page.waitForEvent("download"); await frame.getByRole("button", { name: format === "png" ? "导出PNG" : "导出SVG", exact: true }).click();
  const download = await pending; assert.equal(await download.failure(), null); await mkdir(artifacts, { recursive: true }); const filename = path.join(artifacts, `${label}.${format}`); await download.saveAs(filename);
  const bytes = await readFile(filename); assert.ok(bytes.length > 50);
  if (format === "png") { const image = await sharp(bytes, { failOn: "error" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true }); assert.ok(image.info.width > 0 && image.info.height > 0); return { bytes, pixels: image.data }; }
  assert.ok(bytes.toString("utf8").includes("<svg")); return { bytes, pixels: null };
}
const uploadFixture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAN0lEQVR4nO3OQQ0AMAgEMHSiBNmTMBccjyYV0Jp+p1R8ICQkJJQeCAkJCaUHQkJCQumBkJDQsg+b+YyX6uuGDAAAAABJRU5ErkJggg==", "base64");
async function upload(page: Page, frame: Frame, name: string) {
  const chooser = page.waitForEvent("filechooser"); await frame.getByRole("button", { name: "上传图片", exact: true }).first().click();
  const projectId = new URL(frame.url()).searchParams.get("projectId"), workspaceId = new URL(frame.url()).searchParams.get("workspaceId");
  assert.ok(projectId && workspaceId);
  const submitted = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.origin === base.origin && url.pathname === "/studio/material-upload" && request.method() === "POST" && request.frame() === frame;
  });
  await (await chooser).setFiles({ name, mimeType: "image/png", buffer: uploadFixture });
  // Chromium intentionally omits file multipart bodies from postDataBuffer.
  // Bind the response to the exact Request object, then verify its mutation
  // against the real outbox row for this unique file, user, project and SHA.
  const request = await submitted, response = await request.response(); assert.ok(response, "Upload request must receive a response");
  assert.equal(response.status(), 202, "Upload requires the real worker and configured storage");
  const receipt: unknown = await response.json();
  const rows = await prisma.studioMaterialUpload.findMany({ where: { workspaceId, projectId, userId: fixtureUsers[0], fileName: name, sha256: digest(uploadFixture), sizeBytes: uploadFixture.length },
    select: { taskId: true, projectId: true, mutationId: true, fileName: true, sha256: true, sizeBytes: true } });
  assert.equal(rows.length, 1, "This chosen file must have exactly one real durable upload");
  const storedRow = rows[0]!;
  if (storedRow.projectId === null || storedRow.projectId !== projectId) throw new Error("Project upload was not bound to the actual target project");
  const captured = { ...storedRow, projectId: storedRow.projectId }; acceptedUploads.push({ ...captured, workspaceId });
  uploadReceipts.set(captured.taskId, summarizeUploadReceipt(receipt));
  assert.ok(uploadReceiptMatches(receipt, captured), "Upload receipt must match the actual file's persisted task, project and mutation");
  return receipt;
}
async function materialReceipt(page: Page, workspaceId: string, projectId: string, taskId: string) {
  return eventually("real material worker", async () => { const response = await page.context().request.get(new URL(`/studio/material-upload?workspaceId=${workspaceId}&projectId=${projectId}&taskId=${taskId}`, base).href);
    assert.equal(response.status(), 200); const value = await response.json();
    uploadReceipts.set(taskId, summarizeUploadReceipt(value));
    assert.ok(value.taskId === taskId && value.projectId === projectId, "Upload poll must return the requested task and project");
    assert.notEqual(value.status, "FAILED", "Real material task failed"); return value.status === "SUCCEEDED" ? value : null; }, 120000);
}
async function uploadFailureEvidence() {
  if (!acceptedUploads.length) return { beforeFixtureCleanup: true, records: [], jobs: [] };
  const records = [];
  // Captured before fixture cleanup. Only accepted uploads from this test are
  // queried; no file bytes, object keys, names or error messages leave memory.
  for (const accepted of acceptedUploads.slice(-8)) {
    try {
      const rows = await prisma.$queryRaw<UploadEvidenceRow[]>`SELECT u."taskId", u."workspaceId", u."projectId", u."mutationId", u."fileName", u."sha256", u."sizeBytes",
        octet_length(u."body") AS "bodyBytes", u."assetId", u."attemptToken", u."width", u."height", u."expiresAt", t."status", t."progress", t."error",
        (a."id" IS NOT NULL) AS "assetPresent", (a."deprecatedAt" IS NOT NULL) AS "assetDeprecated"
        FROM "StudioMaterialUpload" u JOIN "AsyncTask" t ON t."id" = u."taskId" LEFT JOIN "Asset" a ON a."id" = u."assetId"
        WHERE u."taskId" = ${accepted.taskId} AND u."workspaceId" = ${accepted.workspaceId} AND u."projectId" = ${accepted.projectId} AND u."userId" = ${fixtureUsers[0] ?? ""}`;
      records.push({ ...summarizeUploadRow(rows[0], accepted), api: uploadReceipts.get(accepted.taskId) ?? null });
    } catch (error) { records.push({ task: uploadTaskToken(accepted.taskId), readable: false, failure: classifyUploadFailure(error), api: uploadReceipts.get(accepted.taskId) ?? null }); }
  }
  let redis: import("ioredis").default | undefined, queue: import("bullmq").Queue | undefined;
  const jobs = [];
  let queueError: ReturnType<typeof classifyUploadFailure> | undefined;
  try {
    const redisUrl = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
    if (redisUrl.protocol !== "redis:" || !["127.0.0.1", "localhost"].includes(redisUrl.hostname)) throw new Error("Diagnostic Redis must be loopback");
    const [{ default: IORedis }, { Queue }, { queuePrefix }] = await Promise.all([import("ioredis"), import("bullmq"), import("../src/lib/queue-prefix")]);
    redis = new IORedis(redisUrl.href, { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 2000, commandTimeout: 2000, retryStrategy: () => null });
    redis.on("error", () => undefined); await redis.connect();
    queue = new Queue("studio-material-upload", { connection: redis, prefix: queuePrefix, skipMetasUpdate: true }); queue.on("error", () => undefined);
    // Initialization reads Redis INFO under the existing 2-second command
    // deadline. Finish it before querying or closing the shared connection.
    await queue.waitUntilReady();
    for (const accepted of acceptedUploads.slice(-8)) {
      const job = await queue.getJob(accepted.taskId);
      jobs.push({ task: uploadTaskToken(accepted.taskId), present: !!job, ...(job ? { state: await job.getState(), attemptsMade: job.attemptsMade, failure: classifyUploadFailure(job.failedReason) } : {}) });
    }
  } catch (error) { queueError = classifyUploadFailure(error); }
  finally {
    try { await queue?.close(); } catch (error) { queueError ??= classifyUploadFailure(error); }
    finally { redis?.disconnect(); }
  }
  return { beforeFixtureCleanup: true, records, jobs, ...(queueError ? { queueError } : {}) };
}
async function assertMaterial(page: Page, workspaceId: string, projectId: string, material: { assetId: string; url: string; assetSha256: string }, expected?: Buffer) {
  assert.equal(material.url, `/api/workspaces/${workspaceId}/assets/${material.assetId}/raw`); const asset = await prisma.asset.findUniqueOrThrow({ where: { id: material.assetId } });
  assert.equal(asset.workspaceId, workspaceId); assert.ok(asset.storageKey); assert.ok(!/^(?:blob|data):/.test(asset.url)); assert.equal(await prisma.projectAsset.count({ where: { projectId, assetId: asset.id } }), 1);
  const raw = await page.context().request.get(new URL(material.url, base).href); assert.equal(raw.status(), 200); const bytes = await raw.body(); assert.equal(digest(bytes), material.assetSha256);
  if (expected) { assert.equal(asset.source, "UPLOAD"); assert.equal(asset.sizeBytes, expected.length); assert.deepEqual(bytes, expected); } return bytes;
}
// The unselected canvas and conversation chip can display an authenticated
// derivative. Scope it to this exact asset; a selected image must be the original.
function materialSource(url: string) {
  assert.match(url, /^\/api\/workspaces\/[\w-]+\/assets\/[\w-]+\/raw$/);
  return new RegExp(`^${url}(?:\\?w=320)?$`);
}
function materialOnCanvas(frame: Frame, url: string) {
  return frame.locator('[data-testid="owned-canvas-item"][data-kind="image"]').filter({
    has: frame.locator(`svg image[href="${url}"], svg image[href="${url}?w=320"]`),
  });
}
async function assertRenderedImage(node: Locator, url: string, dimensions?: { width: number; height: number }, mode: "original" | "display" = "original") {
  const image = node.locator("svg image");
  await expect(image).toHaveCount(1);
  const expected = mode === "display" ? materialSource(url) : url;
  await expect(image).toHaveAttribute("href", expected);
  // SVGImageElement has no complete/naturalWidth fields. Decode exactly the
  // rendered href with the browser's raster decoder, within the previous
  // default 5-second assertion window, and retain natural-size verification.
  const decoded = await image.evaluate(async element => {
    const probe = new Image(), source = (element as SVGImageElement).href.baseVal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      probe.src = source;
      await Promise.race([probe.decode(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Rendered image decode timed out")), 5000); })]);
      return { source, complete: probe.complete, width: probe.naturalWidth, height: probe.naturalHeight };
    } finally { if (timer !== undefined) clearTimeout(timer); }
  });
  if (mode === "original" || await node.getAttribute("data-selected") === "true") assert.equal(decoded.source, url);
  else assert.match(decoded.source, materialSource(url));
  assert.equal(decoded.complete, true); assert.ok(decoded.width > 0 && decoded.height > 0, "Rendered image must decode real pixels");
  if (dimensions) assert.deepEqual({ width: decoded.width, height: decoded.height }, dimensions);
  await expect(node).not.toHaveAttribute("data-image-error", "true");
}
async function homepageDraft(page: Page) {
  // Inspect recoverable inputs only. Do not inject a receipt or manufacture a
  // successful handoff: only the shipped UI can clear this real IndexedDB row.
  return page.evaluate(() => new Promise<{ version: number; items: Array<{ id: string; name: string; size: number; taskId: string | null }>; submitted: unknown } | null>((resolve, reject) => {
    const request = indexedDB.open("novart-owned-home-start", 1);
    const timer = setTimeout(() => reject(new Error("Homepage draft inspection timed out")), 8000);
    request.onupgradeneeded = () => { request.transaction?.abort(); };
    request.onerror = request.onblocked = () => { clearTimeout(timer); reject(new Error("Homepage draft store is unavailable")); };
    request.onsuccess = () => {
      const db = request.result, transaction = db.transaction("draft", "readonly"), read = transaction.objectStore("draft").get("owned-home-start-v1:" + (window as unknown as { __NOVART_PRODUCT__: { workspaceId: string } }).__NOVART_PRODUCT__.workspaceId);
      transaction.oncomplete = () => { clearTimeout(timer); db.close(); const value = read.result;
        resolve(value ? { version: value.version, items: value.items.map((item: { id: string; name: string; file: Blob; taskId?: string }) => ({ id: item.id, name: item.name, size: item.file?.size, taskId: item.taskId ?? null })), submitted: value.submitted } : null); };
      transaction.onerror = transaction.onabort = () => { clearTimeout(timer); db.close(); reject(new Error("Homepage draft could not be inspected")); };
    };
  }));
}

try {
  const run = randomUUID().slice(0, 8), password = randomUUID(), email = `owned-ui-${run}@example.invalid`, nickname = `UI account ${run}`; privateValues.push(email, password);
  const user = await prisma.user.create({ data: { email, name: nickname, passwordHash: await hashPassword(password) } }); fixtureUsers.push(user.id);
  browser = await chromium.launch({ headless: true }); const page = await newPage(); enter("password login and first brand"); await login(page, email, password);
  await expect(page.getByRole("heading", { name: "创建你的第一个品牌" })).toBeVisible(); assert.equal(await prisma.brandWorkspace.count({ where: { ownerId: user.id } }), 0);
  const brandName = `Owned UI ${run}`; await page.getByRole("textbox", { name: "品牌名称", exact: true }).fill(brandName); await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await studioReady(page); const workspace = await prisma.brandWorkspace.findFirstOrThrow({ where: { ownerId: user.id, name: brandName } }); assert.equal(new URL(page.url()).searchParams.get("workspaceId"), workspace.id); await expect(page.locator("#ns-greeting")).toContainText(nickname);
  check("real login and first brand remain server-authoritative");

  enter("create additional real brands and return through server-confirmed selection");
  const createdBrandIds: string[] = [];
  for (let index = 1; index <= 2; index++) {
    await page.getByTestId("product-brand-trigger").click();
    await page.getByTestId("product-brand-add").click();
    const dialog = page.getByTestId("product-create-brand");
    await expect(dialog).toBeVisible();
    const nextName = `Owned multiple brand ${index} ${run}`;
    await dialog.getByRole("textbox", { name: "品牌名称", exact: true }).fill(nextName);
    const createdResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/workspaces" && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "创建并进入", exact: true }).click();
    const receipt = await createdResponse;
    assert.equal(receipt.status(), 201);
    const created = await receipt.json();
    createdBrandIds.push(created.id);
    await page.waitForURL(url => url.searchParams.get("workspaceId") === created.id && url.hash === "#/brand");
    await studioReady(page);
    await expect(page.getByTestId("product-brand-trigger")).toContainText(nextName);
    assert.equal(await prisma.project.count({ where: { workspaceId: created.id } }), 0);
    const membership = await prisma.membership.findUniqueOrThrow({ where: { userId_workspaceId: { userId: user.id, workspaceId: created.id } } });
    assert.equal(membership.role, "OWNER");
  }
  assert.equal(await prisma.brandWorkspace.count({ where: { ownerId: user.id } }), 3);
  check("real UI creates three independent brands through authenticated API and database");
  const lastBrandId = createdBrandIds.at(-1)!;
  await page.reload();
  await studioReady(page);
  assert.equal(new URL(page.url()).searchParams.get("workspaceId"), lastBrandId);
  const selectedBrand = await page.context().request.get(new URL("/api/workbench/session", base).href);
  assert.equal((await selectedBrand.json()).activeWorkspaceId, lastBrandId);
  check("whole-page refresh retains the selected brand through server session and URL");
  await page.getByTestId("product-brand-trigger").click();
  await page.locator(`[data-testid="product-brand-option"][data-workspace-id="${workspace.id}"]`).click();
  await page.waitForURL(url => url.searchParams.get("workspaceId") === workspace.id && url.hash === "#/home");
  await studioReady(page);
  await expect(page.getByTestId("product-brand-trigger")).toContainText(brandName);
  const originalBrand = await prisma.brandWorkspace.findUniqueOrThrow({ where: { id: workspace.id } });
  assert.equal(originalBrand.name, brandName);
  check("real UI returns to the original brand without replacing its data");
  realBrands = true;

  const startupSource = await page.locator('script[defer][src^="/novart-product-bootstrap.js"]').getAttribute("src");
  assert.ok(startupSource, "Authenticated HTML must declare its startup script");
  const startupUrl = new URL(startupSource, base), startupVersion = startupUrl.searchParams.get("v");
  assert.equal(startupUrl.origin, base.origin);
  assert.match(startupVersion ?? "", /^[a-f0-9]{64}$/, "The startup URL must use its compiled content digest");
  const startupResponse = await page.request.get(startupUrl.href);
  assert.equal(startupResponse.status(), 200);
  assert.equal(digest(await startupResponse.body()), startupVersion, "The versioned resource must match the HTML digest");
  check("authenticated HTML versions its startup script with the served compiled content hash");

  if (process.env.WORKBENCH_TEST_MATERIAL_UPLOAD === "1") {
    enter("homepage attachment, actual project/worker save and input cleanup");
    await page.waitForFunction(() => (window as any).NovartStudio?.snapshot().homeStart.loaded === true);
    const brief = `首页带图创建，保存原始图片和需求 ${run}`, name = `owned-home-${run}.png`;
    await page.locator("#ns-home-brief").fill(brief);
    await page.locator("#hs-file-input").setInputFiles({ name, mimeType: "image/png", buffer: uploadFixture });
    const attachment = page.locator("#hs-attachments .hs-attachment"); await expect(attachment).toHaveCount(1);
    const attachmentId = await attachment.getAttribute("data-id"); assert.ok(attachmentId);
    await eventually("original homepage input persisted before submission", async () => { const draft = await homepageDraft(page);
      return draft?.version === 1 && draft.items.length === 1 && draft.items[0]?.id === attachmentId && draft.items[0]?.size === uploadFixture.length && draft.submitted === null ? draft : null; });
    const homeCreation = page.waitForResponse(response => new URL(response.url()).pathname === "/compare/api/create" && response.request().method() === "POST");
    const homeUpload = page.waitForResponse(response => new URL(response.url()).pathname === "/studio/material-upload" && response.request().method() === "POST", { timeout: 90000 });
    await page.locator("#ns-create").click(); const homeCreated = await homeCreation; assert.ok(homeCreated.ok()); const { projectId: homeProjectId } = await homeCreated.json();
    const homeProject = await prisma.project.findUniqueOrThrow({ where: { id: homeProjectId } }); assert.equal(homeProject.workspaceId, workspace.id);
    assert.equal((await prisma.workbenchProjectState.findUniqueOrThrow({ where: { projectId: homeProjectId } })).brief, brief);
    assert.equal(await prisma.project.count({ where: { workspaceId: workspace.id } }), 1, "Homepage creates exactly one real project");
    const homeFrame = await editorFrame(page, homeProjectId), homeAccepted = await homeUpload; assert.equal(homeAccepted.status(), 202);
    const homeTask = await homeAccepted.json(); assert.equal(homeTask.projectId, homeProjectId); assert.equal(homeTask.mutationId, attachmentId);
    const homeReceipt = await materialReceipt(page, workspace.id, homeProjectId, homeTask.taskId); await assertMaterial(page, workspace.id, homeProjectId, homeReceipt.material, uploadFixture);
    const uploadRow = await prisma.studioMaterialUpload.findUniqueOrThrow({ where: { taskId: homeTask.taskId } });
    assert.equal(uploadRow.workspaceId, workspace.id); assert.equal(uploadRow.userId, user.id); assert.equal(uploadRow.projectId, homeProjectId);
    assert.equal(uploadRow.mutationId, attachmentId); assert.equal(uploadRow.sha256, digest(uploadFixture)); assert.equal(uploadRow.assetId, homeReceipt.material.assetId); assert.equal(uploadRow.body, null);
    const homeImageId = "shape:home-" + attachmentId, homeImage = homeFrame.locator(`[data-owned-id="${homeImageId}"][data-kind="image"]`);
    await expect(homeImage).toHaveCount(1, { timeout: 45000 }); await assertRenderedImage(homeImage, homeReceipt.material.url, { width: 48, height: 32 }, "display");
    const homeSaved = await saved(homeFrame, homeProjectId, items => items.length === 1 && items[0]?.id === homeImageId && items[0]?.type === "c-image"
      && items[0]?.props.url === homeReceipt.material.url && items[0]?.meta?.novartAssetId === homeReceipt.material.assetId && items[0]?.meta?.novartAssetSha256 === homeReceipt.material.assetSha256);
    assert.ok(homeSaved.row.revision >= 1); await expect(page.locator("#hs-handoff")).toBeHidden({ timeout: 45000 });
    await page.waitForFunction(() => { const home = (window as any).NovartStudio?.snapshot().homeStart; return home?.attachmentCount === 0 && home.submittedRequestId === null && home.running.length === 0; });
    await eventually("confirmed handoff clears original input recovery row", async () => { const draft = await homepageDraft(page); return draft?.version === 1 && draft.items.length === 0 && draft.submitted === null ? draft : null; });
    await expect(page.locator("#hs-file-input")).toHaveValue(""); await expect(page.locator("#ns-home-brief")).toHaveValue("");
    assert.equal(await page.locator(`iframe[data-project-id="${homeProjectId}"]`).evaluate(node => (node as HTMLIFrameElement).inert), false);
    assert.equal(await prisma.generation.count({ where: { projectId: homeProjectId } }), 0, "Homepage upload must not submit a paid generation");
    check("homepage original file becomes a real persisted image before handoff/input recovery clears");

    enter("fresh browser restores homepage image without IndexedDB input"); const homeFresh = await newPage();
    await login(homeFresh, email, password, "/login"); await studioReady(homeFresh);
    await homeFresh.getByTestId("studio-nav-projects").click(); await homeFresh.locator(`#ns-project-library [data-project-id="${homeProjectId}"] [data-action="open-project"]`).click();
    const restoredHomeFrame = await editorFrame(homeFresh, homeProjectId);
    await expect(restoredHomeFrame.getByTestId("owned-canvas-item")).toHaveCount(1); const restoredHomeImage = restoredHomeFrame.locator(`[data-owned-id="${homeImageId}"]`);
    await assertRenderedImage(restoredHomeImage, homeReceipt.material.url, { width: 48, height: 32 }, "display");
    await restoredHomeImage.click();
    await expect(restoredHomeImage).toHaveAttribute("data-selected", "true");
    await assertRenderedImage(restoredHomeImage, homeReceipt.material.url, { width: 48, height: 32 });
    await assertMaterial(homeFresh, workspace.id, homeProjectId, homeReceipt.material, uploadFixture); await expect(homeFresh.locator("#hs-handoff")).toBeHidden();
    const freshDraft = await homepageDraft(homeFresh); assert.equal(freshDraft?.items.length ?? 0, 0); assert.equal(freshDraft?.submitted ?? null, null);
    assert.equal((await prisma.editorDocument.findUniqueOrThrow({ where: { projectId: homeProjectId } })).checksum, homeSaved.row.checksum);
    assert.equal(await prisma.studioMaterialUpload.count({ where: { projectId: homeProjectId } }), 1, "Fresh restore must not submit another upload");
    realHomepageHandoff = true; deferred.splice(deferred.indexOf("Homepage attachments handoff"), 1); check("fresh browser restores the homepage image from the server without duplicate upload");
    await homeFresh.context().close(); currentPage = page;
    await page.goto(new URL(`/studio?workspaceId=${workspace.id}#/home`, base).href); await studioReady(page);
  }

  enter("blank project opens owned editor"); const creation = page.waitForResponse(response => new URL(response.url()).pathname === "/compare/api/create" && response.request().method() === "POST"); await page.locator("#ns-create-blank").click();
  const created = await creation; assert.ok(created.ok()); const { projectId } = await created.json(); const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } }); assert.equal(project.workspaceId, workspace.id);
  let frame = await editorFrame(page, projectId); assert.equal(new URL(frame.url()).searchParams.get("workspaceId"), workspace.id); check("reviewed shell opens authenticated /studio-editor without tldraw or vendor webpack");

  enter("pointer rectangle, Chinese text, stroke, resize and history"); await frame.getByRole("button", { name: "图形", exact: true }).click(); await gesture(page, frame, [[180, 160], [330, 260]]);
  const rectangle = frame.locator('[data-testid="owned-canvas-item"][data-kind="shape"]'); await expect(rectangle).toHaveCount(1); const rectangleId = await rectangle.getAttribute("data-owned-id"); assert.ok(rectangleId);
  await frame.getByRole("button", { name: "选择", exact: true }).click(); const initialBox = await rectangle.boundingBox(); assert.ok(initialBox);
  await page.mouse.move(initialBox.x + 30, initialBox.y + 30); await page.mouse.down(); await page.mouse.move(initialBox.x + 75, initialBox.y + 60, { steps: 5 }); await page.mouse.up();
  const moved = await rectangle.boundingBox(); assert.ok(moved && moved.x > initialBox.x + 35 && moved.y > initialBox.y + 20);
  const handle = await frame.getByRole("button", { name: "调整右下尺寸", exact: true }).boundingBox(); assert.ok(handle); await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down(); await page.mouse.move(handle.x + 70, handle.y + 50, { steps: 5 }); await page.mouse.up();
  const resized = await rectangle.boundingBox(); assert.ok(resized && resized.width > moved.width + 45);
  await frame.getByRole("button", { name: "文字", exact: true }).click(); await gesture(page, frame, [[470, 160], [660, 230]]); const chinese = `中文保存重开 ${run}`;
  await frame.getByRole("textbox", { name: "编辑画布文字", exact: true }).fill(chinese); await frame.getByRole("textbox", { name: "编辑画布文字", exact: true }).press("Control+Enter");
  await openCanvasTools(frame); await frame.getByRole("button", { name: "画笔", exact: true }).click(); await gesture(page, frame, [[150, 430], [190, 400], [240, 445], [280, 410]]);
  const strokes = frame.locator('[data-testid="owned-canvas-item"][data-kind="stroke"]'); await expect(strokes).toHaveCount(1); await frame.getByRole("button", { name: "撤销", exact: true }).click(); await expect(strokes).toHaveCount(0); await frame.getByRole("button", { name: "重做", exact: true }).click(); await expect(strokes).toHaveCount(1);
  const initial = await saved(frame, projectId, items => items.length === 3 && items.some(item => item.props.text === chinese) && items.some(item => item.props.novartKind === "stroke")); assert.ok(initial.items.find(item => item.id === rectangleId)!.props.w > 190);
  check("actual pointer editing, Chinese input and undo/redo save into the real database");

  enter("real conversation draft, server clarification and idempotent message receipt without provider calls");
  await openConversation(frame);
  const conversationPanel = frame.getByTestId("owned-conversation");
  const conversationInput = conversationPanel.getByRole("textbox", { name: "对话设计需求", exact: true });
  const chatDraftText = `真实对话草稿 ${run}\n不发送、不调用模型。`;
  await conversationInput.fill(chatDraftText);
  await expect(conversationPanel.getByRole("combobox", { name: "对话图片比例", exact: true })).toBeVisible();
  await expect(conversationPanel.getByRole("combobox", { name: "对话图片画质", exact: true })).toBeVisible();
  await conversationPanel.getByRole("combobox", { name: "对话图片比例", exact: true }).selectOption("16:9");
  await conversationPanel.getByRole("combobox", { name: "对话图片画质", exact: true }).selectOption("2K");
  const chatDraftRow = await conversationDraft(user.id, workspace.id, projectId, chatDraftText, [], { ratioKey: "16:9", resolutionTier: "2K" });
  assert.ok(chatDraftRow.draftRevision >= 1);
  assert.deepEqual((chatDraftRow.draft as any).sizeSelection, { ratioKey: "16:9", resolutionTier: "2K" });
  await page.reload(); await studioReady(page); frame = await editorFrame(page, projectId); await openConversation(frame);
  await expect(frame.getByRole("textbox", { name: "对话设计需求", exact: true })).toHaveValue(chatDraftText);
  const restoredSettings = frame.getByTestId("owned-conversation");
  await expect(restoredSettings.getByRole("combobox", { name: "对话图片比例", exact: true })).toBeVisible();
  await expect(restoredSettings.getByRole("combobox", { name: "对话图片画质", exact: true })).toBeVisible();
  await expect(restoredSettings.getByRole("combobox", { name: "对话图片比例", exact: true })).toHaveValue("16:9");
  await expect(restoredSettings.getByRole("combobox", { name: "对话图片画质", exact: true })).toHaveValue("2K");
  const restoredChatDraft = await conversationDraft(user.id, workspace.id, projectId, chatDraftText, [], { ratioKey: "16:9", resolutionTier: "2K" });
  assert.equal(restoredChatDraft.draftRevision, chatDraftRow.draftRevision, "Restoring a saved conversation draft must not rewrite it");
  check("real SQL conversation draft and image controls restore after a whole-page refresh");
  const chatEndpoint = `/api/workspaces/${workspace.id}/projects/${projectId}/studio-conversation`;
  const ambiguousText = `背景改成蓝色 ${run}`;
  const compose = frame.getByRole("textbox", { name: "对话设计需求", exact: true });
  await compose.dispatchEvent("compositionstart"); await compose.fill(ambiguousText); await compose.press("Enter");
  assert.equal(await prisma.studioConversationMessage.count({ where: { conversationId: chatDraftRow.id } }), 0, "IME composition Enter must not submit a message");
  await compose.dispatchEvent("compositionend");
  const chatAcceptedResponse = page.waitForResponse(response => new URL(response.url()).pathname === chatEndpoint && response.request().method() === "POST");
  await frame.getByTestId("owned-conversation").getByRole("button", { name: "发送", exact: true }).click();
  const chatAccepted = await chatAcceptedResponse; assert.equal(chatAccepted.status(), 202); const chatReceipt = await chatAccepted.json();
  assert.equal(chatReceipt.text, ambiguousText); assert.equal(chatReceipt.projectId, projectId);
  const verifiedConversationId: string = chatReceipt.messageId;
  const clarified = await eventually("conversation worker must persist clarification before any provider generation", async () => {
    const message = await prisma.studioConversationMessage.findUnique({ where: { id: verifiedConversationId }, include: { conversation: true } });
    if (message?.status === "FAILED") throw new Error("Real conversation worker failed before clarification");
    return message?.status === "CLARIFICATION" ? message : null;
  });
  assert.equal(clarified.conversation.workspaceId, workspace.id); assert.equal(clarified.conversation.userId, user.id); assert.equal(clarified.conversation.projectId, projectId);
  assert.deepEqual(clarified.references, []); assert.equal(clarified.generationRequestId, null); assert.equal((clarified.intent as any).action, "clarify");
  await expect(frame.getByTestId("owned-conversation")).toContainText((clarified.intent as any).clarification);
  const originalCount = await prisma.studioConversationMessage.count({ where: { conversationId: chatDraftRow.id } });
  const repeat = await page.context().request.post(new URL(chatEndpoint, base).href, { headers: { Origin: base.origin, "X-Novart-User": user.id }, data: clarified.input });
  assert.equal(repeat.status(), 202); assert.equal((await repeat.json()).messageId, verifiedConversationId);
  const conflicting = await page.context().request.post(new URL(chatEndpoint, base).href, { headers: { Origin: base.origin, "X-Novart-User": user.id }, data: { ...(clarified.input as object), text: "changed same mutation" } });
  assert.equal(conflicting.status(), 409); assert.equal(await prisma.studioConversationMessage.count({ where: { conversationId: chatDraftRow.id } }), originalCount);
  assert.equal(await prisma.generation.count({ where: { projectId } }), 0, "Clarification and mutation readback must never create a provider generation");
  await conversationDraft(user.id, workspace.id, projectId, "");
  check("real worker clarification, ordered message storage, IME and same-mutation recovery never call a generation provider");

  enter("unsent composer autosave and actual page-unload recovery");
  let expectedDraft: DraftExpectation = { prompt: `草稿自动保存 ${run}\n中文第二行，不提交生成。`, ratio: "4:3", quality: "2K" };
  await openAdvancedGeneration(frame);
  await expect(frame.getByRole("textbox", { name: "对话设计需求", exact: true })).toBeEnabled();
  enter("real product automatic PSD controls do not submit a model task");
  const psdChoice = frame.getByRole("checkbox", { name: "同时准备可编辑PSD", exact: true });
  await expect(psdChoice).toBeEnabled(); await expect(psdChoice).not.toBeChecked();
  await psdChoice.check();
  const psdLayers = frame.getByRole("spinbutton", { name: "PSD图层数量", exact: true });
  await expect(psdLayers).toHaveCount(0);
  await expect(frame.getByRole("combobox", { name: "PSD分层方式", exact: true })).toHaveValue("AUTO");
  await frame.getByRole("combobox", { name: "PSD分层方式", exact: true }).selectOption("MANUAL");
  await expect(psdLayers).toHaveValue("4"); await psdLayers.fill("2");
  await expect(psdLayers).toHaveValue("2"); await psdChoice.uncheck();
  assert.equal(await prisma.studioDecompositionRequest.count({ where: { workspaceId: workspace.id, projectId } }), 0);
  assert.equal(await prisma.generation.count({ where: { projectId } }), 0);
  check("actual product defaults PSD to content analysis and retains advanced manual count without model calls");
  enter("unsent composer autosave and actual page-unload recovery");
  await frame.getByRole("textbox", { name: "对话设计需求", exact: true }).fill(expectedDraft.prompt);
  await frame.getByRole("combobox", { name: "对话图片比例", exact: true }).selectOption(expectedDraft.ratio);
  await frame.getByRole("combobox", { name: "对话图片画质", exact: true }).selectOption(expectedDraft.quality);
  await frame.getByLabel("生成设置", { exact: true }).click();
  await expect(frame.getByTestId("conversation-draft-status")).toHaveAttribute("data-saved", "true");
  const autoDraft = await persistedDraft(user.id, workspace.id, projectId, expectedDraft);
  expectedDraft = { ...expectedDraft, prompt: `离开前最后输入 ${run}\n这份需求仍未提交，只保存草稿。` };
  await frame.getByRole("textbox", { name: "对话设计需求", exact: true }).fill(expectedDraft.prompt);
  await expect(frame.getByTestId("conversation-draft-status")).toHaveAttribute("data-saved", "false");
  // Leave a genuinely dirty page. Do not synthesize pagehide, call the hook, or
  // write the database to imitate the browser's close-time save.
  await page.goto("about:blank", { waitUntil: "domcontentloaded" });
  const unloadedDraft = await persistedDraft(user.id, workspace.id, projectId, expectedDraft); assert.ok(unloadedDraft.draftRevision > autoDraft.draftRevision);
  await page.goto(new URL(`/studio?workspaceId=${workspace.id}#/workspace/${projectId}`, base).href); await studioReady(page); frame = await editorFrame(page, projectId);
  await restoredDraft(frame, expectedDraft); assert.equal((await persistedDraft(user.id, workspace.id, projectId, expectedDraft)).draftRevision, unloadedDraft.draftRevision, "Opening must not rewrite an already saved draft");
  assert.equal(await prisma.generation.count({ where: { projectId } }), 0, "Draft save and recovery must not invoke image generation");
  check("unsent Chinese draft and image options persist through autosave and a real dirty-page navigation");

  let expectedWorkflow: WorkflowExpectation | undefined, finalWorkflowRevision: number | undefined;
  let uploadedId: string | undefined;
  if (process.env.WORKBENCH_TEST_MATERIAL_UPLOAD === "1") {
    enter("real worker upload, authenticated bytes and undoable insertion"); const task = await upload(page, frame, `owned-ui-${run}.png`); assert.equal(task.projectId, projectId);
    const receipt = await materialReceipt(page, workspace.id, projectId, task.taskId); await assertMaterial(page, workspace.id, projectId, receipt.material, uploadFixture);
    const image = materialOnCanvas(frame, receipt.material.url);
    await expect(image).toHaveCount(1, { timeout: 45000 });
    await assertRenderedImage(image, receipt.material.url, { width: 48, height: 32 }, "display");
    uploadedId = (await image.getAttribute("data-owned-id"))!;
    await frame.getByRole("button", { name: "撤销", exact: true }).click(); await expect(image).toHaveCount(0); await frame.getByRole("button", { name: "重做", exact: true }).click(); await expect(image).toHaveCount(1);
    await saved(frame, projectId, items => items.some(item => item.id === uploadedId && item.type === "c-image" && item.props.url === receipt.material.url)); check("durable upload preserves bytes, ownership and undoable persistent image");

    enter("accepted upload survives page unload and restores from server receipt"); const detachedName = `owned-detached-${run}.png`, detached = await upload(page, frame, detachedName); await page.goto("about:blank", { waitUntil: "domcontentloaded" });
    const detachedReceipt = await materialReceipt(page, workspace.id, projectId, detached.taskId); await assertMaterial(page, workspace.id, projectId, detachedReceipt.material, uploadFixture);
    await page.goto(new URL(`/studio?workspaceId=${workspace.id}#/workspace/${projectId}`, base).href); await studioReady(page); frame = await editorFrame(page, projectId);
    await openTasks(frame); await frame.getByRole("button", { name: "刷新任务", exact: true }).click(); const row = frame.locator(`section[data-task-id="${detached.taskId}"]`); await expect(row).toContainText("已存入素材库");
    // The worker may finish before unload: do not intentionally insert a second copy.
    const existing = materialOnCanvas(frame, detachedReceipt.material.url);
    // Rendering is lazy. Decide whether to insert from the restored document,
    // never from a momentary absence of a loaded SVG href.
    const containsDetached = (item: Shape) => item.type === "c-image" && item.props.url === detachedReceipt.material.url;
    const restored = await saved(frame, projectId);
    if (!restored.items.some(containsDetached)) await row.getByRole("button", { name: "加入画布", exact: true }).click();
    await expect(existing).toHaveCount(1);
    await assertRenderedImage(existing, detachedReceipt.material.url, { width: 48, height: 32 }, "display");
    const inserted = await saved(frame, projectId, items => items.some(containsDetached));
    assert.equal(inserted.items.filter(containsDetached).length, 1, "The detached upload must have exactly one persisted layer");
    check("accepted upload completes without a live page and inserts without reupload");

    enter("real uploaded assets become explicit ordered conversation references and clarify without fees");
    await openConversation(frame);
    // One composer now owns both unsent text and reference selection.
    expectedDraft = { ...expectedDraft, prompt: "" };
    await frame.getByRole("textbox", { name: "对话设计需求", exact: true }).fill("");
    await persistedDraft(user.id, workspace.id, projectId, expectedDraft);
    const layerToggle = frame.getByRole("button", { name: "图层", exact: true });
    if (await layerToggle.getAttribute("aria-expanded") !== "true") await layerToggle.click();
    const detachedId = await existing.getAttribute("data-owned-id"); assert.ok(detachedId);
    await pinSelectedCanvasReference(frame, workspace.id, uploadedId, receipt.material.assetId);
    await pinSelectedCanvasReference(frame, workspace.id, detachedId, detachedReceipt.material.assetId);
    const orderedIds = [receipt.material.assetId, detachedReceipt.material.assetId];
    const withReferences = await conversationDraft(user.id, workspace.id, projectId, "", orderedIds, undefined, detachedId);
    assert.deepEqual((withReferences.draft as any).references.map((ref: any) => ref.shapeId), [uploadedId, detachedId]);
    // Single-image selection now sets an explicit edit target. Both pictures
    // were pinned with 加入对话; cancelling the target keeps those references.
    await frame.getByRole("button", { name: "取消修改对象", exact: true }).click();
    await frame.getByTestId("owned-canvas").press("Escape");
    const unselectedDraft = await conversationDraft(user.id, workspace.id, projectId, "", orderedIds, undefined, null);
    assert.equal((unselectedDraft.draft as any).quickEditTargetId, null, "The intentional ambiguity check must have no explicit modification target");
    const multiPrompt = `背景改成蓝色，多图目标待确认 ${run}`;
    await frame.getByRole("textbox", { name: "对话设计需求", exact: true }).fill(multiPrompt);
    const multiAcceptedResponse = page.waitForResponse(response => new URL(response.url()).pathname === chatEndpoint && response.request().method() === "POST");
    await frame.getByTestId("owned-conversation").getByRole("button", { name: "发送", exact: true }).click();
    const multiAccepted = await multiAcceptedResponse; assert.equal(multiAccepted.status(), 202); const multiReceipt = await multiAccepted.json();
    const multiMessage = await eventually("real multi-image clarification", async () => {
      const row = await prisma.studioConversationMessage.findUnique({ where: { id: multiReceipt.messageId } });
      if (row?.status === "FAILED") throw new Error("Real multi-image conversation worker rejected its trusted references");
      return row?.status === "CLARIFICATION" ? row : null;
    });
    assert.deepEqual((multiMessage.references as any[]).map(ref => ref.assetId), orderedIds);
    assert.equal(multiMessage.generationRequestId, null); assert.equal((multiMessage.intent as any).action, "clarify");
    assert.equal(await prisma.generation.count({ where: { projectId } }), 0);
    await conversationDraft(user.id, workspace.id, projectId, "", orderedIds, undefined, null);
    realOrderedConversationReferences = true;
    check("actual worker-uploaded references preserve asset/shape identity and order while ambiguous target selection creates no paid task");

    enter("echoed source error with a real editable image never starts a paid generation");
    const feedbackInput = { ...(multiMessage.input as object), mutationId: randomUUID(),
      text: "修改目标已失效、归属不符或原始配方发生变化，请重新选择图片。",
      references: [(multiMessage.references as any[])[0]], quickEditTargetId: (multiMessage.references as any[])[0].referenceId };
    const feedbackResponse = await page.context().request.post(new URL(chatEndpoint, base).href,
      { headers: { Origin: base.origin, "X-Novart-User": user.id }, data: feedbackInput });
    assert.equal(feedbackResponse.status(), 202);
    const feedbackReceipt = await feedbackResponse.json();
    const feedbackMessage = await eventually("real worker identifies a complete source notice before model calls", async () => {
      const message = await prisma.studioConversationMessage.findUnique({ where: { id: feedbackReceipt.messageId } });
      if (message?.status === "FAILED") throw new Error("Echoed source notice failed instead of clarifying");
      return message?.status === "CLARIFICATION" ? message : null;
    });
    assert.equal(feedbackMessage.generationRequestId, null);
    assert.equal(feedbackMessage.intentModelStartedAt, null);
    assert.equal((feedbackMessage.intent as any).action, "clarify");
    assert.match((feedbackMessage.intent as any).clarification, /不会据此发起新的模型调用/);
    assert.equal(await prisma.generation.count({ where: { projectId } }), 0);
    await page.reload(); await studioReady(page); frame = await editorFrame(page, projectId); await openConversation(frame);
    await expect(frame.getByTestId("owned-conversation")).toContainText((feedbackMessage.intent as any).clarification);
    check("real uploaded single-image source notice is stored as clarification without intent-model or generation calls");

    enter("real uploaded-image purposes and explicit modification target persist");
    assert.ok(uploadedId);
    const target = { shapeId: uploadedId, assetSha256: receipt.material.assetSha256 }, selected = JSON.stringify([target.shapeId, target.assetSha256]);
    await restoredDraft(frame, expectedDraft); await openWorkflow(frame);
    const workflowBefore = await prisma.workbenchProjectState.findUniqueOrThrow({ where: { projectId } });
    await frame.getByRole("combobox", { name: "添加画布素材用途", exact: true }).selectOption(selected);
    await frame.getByRole("button", { name: "添加用途", exact: true }).click();
    await expect(frame.getByRole("checkbox", { name: "参与生成 1", exact: true })).toBeChecked();
    await frame.getByRole("combobox", { name: "素材用途 1", exact: true }).selectOption("ADAPTIVE");
    await expect(frame.getByTestId("owned-workflow")).toHaveAttribute("data-workflow-dirty", "true");
    expectedWorkflow = { mode: "generate", target: null, references: [{ ...target, purpose: "ADAPTIVE", participates: true }] };
    await saveWorkflow(frame); await persistedWorkflow(projectId, workspace.id, expectedWorkflow, workflowBefore.workflowRevision + 1);
    const configured = await eventually("applied purpose in real conversation draft", async () => {
      const value = await persistedDraft(user.id, workspace.id, projectId, expectedDraft);
      return (value.draft as any).references.find((ref: any) => ref.shapeId === uploadedId && ref.purpose === "ADAPTIVE") ? value : null;
    });
    const targetReference = (configured.draft as any).references.find((ref: any) => ref.shapeId === uploadedId);
    const currentTarget = frame.getByRole("button", { name: "取消修改对象", exact: true });
    if (await currentTarget.isVisible()) await currentTarget.click();
    await frame.getByRole("button", { name: `设为修改对象 ${targetReference.name}`, exact: true }).click();
    const modifying = await persistedDraft(user.id, workspace.id, projectId, expectedDraft, targetReference.referenceId);
    assert.equal((modifying.draft as any).quickEditTargetId, targetReference.referenceId);
    await persistedWorkflow(projectId, workspace.id, expectedWorkflow, workflowBefore.workflowRevision + 1);
    assert.equal(await prisma.generation.count({ where: { projectId } }), 0, "Saving purposes and a modification target must not call a provider");

    enter("fresh browser restores modification mode, original target and active purpose");
    const workflowFresh = await newPage(); await login(workflowFresh, email, password, `/studio?workspaceId=${workspace.id}`); await studioReady(workflowFresh);
    await workflowFresh.getByTestId("studio-nav-projects").click(); await workflowFresh.locator(`#ns-project-library [data-project-id="${projectId}"] [data-action="open-project"]`).click();
    const workflowFrame = await editorFrame(workflowFresh, projectId); await restoredDraft(workflowFrame, expectedDraft); await restoredWorkflow(workflowFrame, expectedWorkflow);
    await persistedWorkflow(projectId, workspace.id, expectedWorkflow, workflowBefore.workflowRevision + 1);
    await openConversation(workflowFrame);
    await expect(workflowFrame.getByTestId("conversation-target")).toContainText(targetReference.name);
    await expect(workflowFrame.getByRole("button", { name: "取消修改对象", exact: true })).toBeVisible();
    assert.deepEqual((await persistedDraft(user.id, workspace.id, projectId, expectedDraft, targetReference.referenceId)).draft, modifying.draft);
    await workflowFresh.context().close(); currentPage = page;
    check("real workflow rows and a fresh authenticated browser preserve mode, exact target, purpose and participation without generation");

    // Return to an explicit plain-generation selection before the opt-in
    // provider test. Never spend a model request as a side effect of this test.
    await frame.getByRole("button", { name: "取消修改对象", exact: true }).click();
    await expect(frame.getByTestId("conversation-draft-status")).toHaveAttribute("data-saved", "true");
    assert.equal(((await persistedDraft(user.id, workspace.id, projectId, expectedDraft, null)).draft as any).quickEditTargetId, null);
    await openWorkflow(frame);
    await frame.getByRole("combobox", { name: "素材用途 1", exact: true }).selectOption("REFERENCE");
    await frame.getByRole("checkbox", { name: "参与生成 1", exact: true }).uncheck();
    expectedWorkflow = { mode: "generate", target: null, references: [{ ...target, purpose: "REFERENCE", participates: false }] };
    await saveWorkflow(frame); finalWorkflowRevision = workflowBefore.workflowRevision + 2;
    await persistedWorkflow(projectId, workspace.id, expectedWorkflow, finalWorkflowRevision);
    // Applying references awaits document/workflow/material readback. Wait for
    // its completed UI transition before inspecting or removing the new refs.
    await expect(frame.getByRole("dialog", { name: "素材与画框", exact: true })).toBeHidden();
    // Explicitly remove all references before the opt-in plain-generation check.
    while (await frame.getByRole("button", { name: /^移除参考 / }).count()) await frame.getByRole("button", { name: /^移除参考 / }).first().click();
    await conversationDraft(user.id, workspace.id, projectId, "", [], undefined, null);
  } else console.log("SKIP real upload acceptance: enable WORKBENCH_TEST_MATERIAL_UPLOAD with disposable storage/worker.");

  if (process.env.WORKBENCH_TEST_GENERATION === "1") {
    enter("real provider, lost-202 confirmation and undoable automatic insertion"); await openAdvancedGeneration(frame); const prompt = `Create one violet geometric poster on white with no text. Acceptance ${run}`;
    expectedDraft = { prompt, ratio: "1:1", quality: "1K" };
    await frame.getByRole("textbox", { name: "对话设计需求", exact: true }).fill(prompt); await frame.getByRole("combobox", { name: "对话图片比例", exact: true }).selectOption("1:1"); await frame.getByRole("combobox", { name: "对话图片画质", exact: true }).selectOption("1K");
    await frame.getByLabel("生成设置", { exact: true }).click();
    let lost = false; const mutations: string[] = []; const fault = async (route: Route) => { if (route.request().method() !== "POST") return route.continue(); mutations.push(String(route.request().postDataJSON().mutationId));
      if (!lost) { const actual = await route.fetch(); assert.equal(actual.status(), 202, "Opt-in run requires real provider/storage"); lost = true; return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Acceptance receipt loss; confirm existing operation" }) }); } return route.continue(); };
    await page.route("**/studio-conversation", fault); let accepted: any;
    try { await frame.getByRole("button", { name: "发送", exact: true }).click(); await expect(frame.getByTestId("owned-conversation").getByRole("alert")).toContainText("Acceptance receipt loss");
      const next = page.waitForResponse(response => new URL(response.url()).pathname === chatEndpoint && response.request().method() === "POST" && response.status() === 202); await frame.getByRole("button", { name: "检查上次提交", exact: true }).click(); accepted = await (await next).json();
    } finally { await page.unroute("**/studio-conversation", fault); }
    assert.equal(mutations.length, 2); assert.equal(mutations[0], mutations[1]); assert.equal(accepted.mutationId, mutations[0]);
    expectedDraft = { ...expectedDraft, prompt: "" };
    const complete = await eventually("real generation and archive", async () => { const response = await page.context().request.get(new URL(`${chatEndpoint}?messageId=${accepted.messageId}`, base).href);
      assert.equal(response.status(), 200); const message = await response.json(); assert.notEqual(message.status, "FAILED", "Real conversation generation failed");
      const value = message.generation; if (!value) return null;
      assert.notEqual(value.status, "FAILED", "Real generation failed"); assert.notEqual(value.resultState, "FAILED", "Real archive failed"); return value.status === "SUCCEEDED" && value.resultState === "READY" ? value : null; }, 720000);
    assert.equal(complete.results.length, 1); const result = complete.results[0], bytes = await assertMaterial(page, workspace.id, projectId, result);
    const version = await prisma.generationVersion.findUniqueOrThrow({ where: { id: result.versionId } }); assert.equal(version.generationId, complete.generationId); const gen = await prisma.generation.findUniqueOrThrow({ where: { id: complete.generationId } }); assert.equal(gen.workspaceId, workspace.id); assert.equal(gen.projectId, projectId); assert.equal(gen.status, "SUCCEEDED");
    assert.equal(await prisma.generation.count({ where: { projectId } }), 1, "Lost response must not create a second paid generation"); const dimensions = await sharp(bytes).metadata(); assert.deepEqual([dimensions.width, dimensions.height], [result.width, result.height]);
    const image = materialOnCanvas(frame, result.url); await openTasks(frame); await frame.getByRole("button", { name: "刷新任务", exact: true }).click(); const row = frame.getByRole("region", { name: "项目任务记录", exact: true }).locator(`section[data-task-id="${complete.requestId}"]`);
    await expect(row).toContainText("图片已生成并保存"); await expect(image).toHaveCount(1, { timeout: 45000 }); await assertRenderedImage(image, result.url); await openConversation(frame); await frame.getByRole("button", { name: "撤销", exact: true }).click(); await expect(image).toHaveCount(0); await frame.getByRole("button", { name: "重做", exact: true }).click(); await expect(image).toHaveCount(1);
    await saved(frame, projectId, items => items.some(item => item.props.url === result.url)); check("real provider, idempotent conversation receipt, persisted bytes and automatically inserted undoable result");
  } else console.log("SKIP real generation acceptance: no provider result is claimed by this run.");

  enter("whole-scene PNG/SVG export"); await saved(frame, projectId); const png = await exportScene(page, frame, "png", "owned-scene"), svg = await exportScene(page, frame, "svg", "owned-scene"); assert.ok(svg.bytes.toString("utf8").includes(chinese));
  if (uploadedId) assert.ok(svg.bytes.toString("utf8").includes(uploadFixture.toString("base64")), "SVG must embed actual persisted image bytes"); check("whole-scene PNG decodes and SVG includes saved Chinese text and actual image bytes");

  enter("profile and favorite persistence"); await page.getByTestId("studio-nav-settings").click(); const newNickname = `Saved profile ${run}`;
  await page.locator("#ns-settings-nickname").fill(newNickname); await page.locator("#ns-settings-density").selectOption("compact"); await page.locator("#ns-settings-motion").selectOption("reduce"); await page.locator("#ns-settings-save").click();
  await eventually("real profile row", async () => { const row = await prisma.workbenchUserState.findUnique({ where: { userId_workspaceId: { userId: user.id, workspaceId: workspace.id } } }); const profile = row?.profile as any; return profile?.nickname === newNickname && profile.density === "compact" && profile.motion === "reduce" ? row : null; }); await expect(page.locator("#ns-settings-status")).toHaveAttribute("data-state", "saved");
  await page.getByTestId("studio-nav-projects").click(); await page.locator("#ns-project-refresh").click(); const card = page.locator(`#ns-project-library [data-project-id="${projectId}"]`); await expect(card).toContainText("已保存画布"); await card.locator('[data-action="favorite"]').click();
  await eventually("real favorite row", async () => { const row = await prisma.workbenchUserState.findUnique({ where: { userId_workspaceId: { userId: user.id, workspaceId: workspace.id } } }); return row?.favorites.includes(projectId) ? row : null; }); check("profile and favorites persist through reviewed shell");

  enter("fresh browser restores scene and matching export pixels"); const finalRow = await prisma.editorDocument.findUniqueOrThrow({ where: { projectId } }), finalShapes = Object.values(store(finalRow.canvas)).filter(item => item.typeName === "shape");
  const finalDraft = await persistedDraft(user.id, workspace.id, projectId, expectedDraft);
  // The first-party shell and owned editor must work when this browser cannot
  // be controlled by a resource service worker. Keep other journeys ordinary.
  const fresh = await newPage("block"); await login(fresh, email, password, `/studio?workspaceId=${workspace.id}`); await studioReady(fresh);
  assert.equal(await fresh.evaluate(() => navigator.serviceWorker.controller), null);
  await expect(fresh.locator("#ns-greeting")).toContainText(newNickname); await fresh.getByTestId("studio-nav-projects").click(); const freshCard = fresh.locator(`#ns-project-library [data-project-id="${projectId}"]`);
  await expect(freshCard.locator('[data-action="favorite"]')).toHaveAttribute("aria-pressed", "true"); await freshCard.locator('[data-action="open-project"]').click(); frame = await editorFrame(fresh, projectId); await expect(frame.getByTestId("owned-canvas-item")).toHaveCount(finalShapes.length);
  check("same-origin homepage and existing owned canvas open with service workers blocked");
  for (const item of finalShapes) { const node = frame.locator(`[data-owned-id="${item.id}"]`); await expect(node).toHaveCount(1); if (item.type === "c-image") await assertRenderedImage(node, item.props.url, undefined, "display"); }
  await restoredDraft(frame, expectedDraft); assert.equal((await persistedDraft(user.id, workspace.id, projectId, expectedDraft)).draftRevision, finalDraft.draftRevision);
  await openConversation(frame);
  await expect(frame.getByTestId("owned-conversation").locator(`[data-message-id="${verifiedConversationId}"]`)).toContainText(ambiguousText);
  const conversationRead = await fresh.context().request.get(new URL(`${chatEndpoint}?messageId=${verifiedConversationId}`, base).href);
  assert.equal(conversationRead.status(), 200); const serverMessage = await conversationRead.json();
  assert.equal(serverMessage.status, "CLARIFICATION"); assert.equal(serverMessage.generation, null);
  realConversationPersistence = true;
  check("fresh authenticated browser restores persistent conversation history without local storage or model calls");
  realDraftPersistence = true; deferred.splice(deferred.indexOf("Unsent creation draft autosave/pagehide recovery"), 1);
  check("fresh browser restores the exact server draft without browser storage or a revision rewrite");
  if (expectedWorkflow && finalWorkflowRevision !== undefined) {
    await restoredWorkflow(frame, expectedWorkflow); await persistedWorkflow(projectId, workspace.id, expectedWorkflow, finalWorkflowRevision);
    realWorkflowPersistence = true; deferred.splice(deferred.indexOf("Workflow purpose and modification-target persistence"), 1);
    check("fresh browser restores explicit inactive references and generate mode after modification-target persistence was verified");
  }
  await expect(frame.getByTestId("owned-canvas")).toContainText(chinese); const freshPng = await exportScene(fresh, frame, "png", "fresh-owned-scene"); assert.deepEqual(freshPng.pixels, png.pixels, "Fresh server restore must export identical decoded pixels"); assert.equal((await prisma.editorDocument.findUniqueOrThrow({ where: { projectId } })).checksum, finalRow.checksum, "Opening/exporting must not rewrite the document"); check("fresh browser restores all scene objects without browser cache");

  enter("direct route membership and archived-project protection"); const outsiderEmail = `owned-outsider-${run}@example.invalid`; privateValues.push(outsiderEmail); const outsider = await prisma.user.create({ data: { email: outsiderEmail, passwordHash: await hashPassword(password) } }); fixtureUsers.push(outsider.id);
  const unauthorized = await newPage(); await login(unauthorized, outsiderEmail, password, `/studio-editor?workspaceId=${workspace.id}&projectId=${projectId}`); await expect(unauthorized.getByTestId("owned-editor")).toHaveCount(0); await expect(unauthorized.getByTestId("owned-editor-access-error")).toBeVisible(); const denied = await unauthorized.context().request.get(new URL(`/api/workspaces/${workspace.id}/projects/${projectId}/editor-document`, base).href); assert.equal(denied.status(), 404);
  const deniedConversation = await unauthorized.context().request.get(new URL(`${chatEndpoint}?messageId=${verifiedConversationId}`, base).href);
  assert.ok([403, 404].includes(deniedConversation.status()), "An outsider cannot read another brand's conversation messages");
  const crossBrandConversation = await fresh.context().request.get(new URL(`/api/workspaces/${createdBrandIds[0]}/projects/${projectId}/studio-conversation?messageId=${verifiedConversationId}`, base).href);
  assert.equal(crossBrandConversation.status(), 404, "Owned brands cannot resolve another brand's project/conversation by ID");
  const archived = await fresh.context().request.patch(new URL(`/api/workspaces/${workspace.id}/projects/${projectId}`, base).href, { headers: { Origin: base.origin }, data: { archive: true } }); assert.equal(archived.status(), 200);
  await fresh.goto(new URL(`/studio-editor?workspaceId=${workspace.id}&projectId=${projectId}`, base).href); await expect(fresh.getByTestId("owned-canvas")).toBeVisible(); await openCanvasTools(fresh); await expect(fresh.getByRole("button", { name: "画笔", exact: true })).toBeDisabled(); await expect(fresh.getByRole("button", { name: "上传图片", exact: true }).first()).toBeDisabled();
  const refused = await fresh.context().request.put(new URL(`/api/workspaces/${workspace.id}/projects/${projectId}/editor-document`, base).href, { headers: { Origin: base.origin }, data: { format: "novart-native-v1", canvas: finalRow.canvas, revision: finalRow.revision, mutationId: randomUUID() } }); assert.equal(refused.status(), 409); assert.equal((await prisma.editorDocument.findUniqueOrThrow({ where: { projectId } })).checksum, finalRow.checksum); check("direct route membership and archived read-only protections remain enforced");
  const refusedChat = await fresh.context().request.post(new URL(chatEndpoint, base).href, { headers: { Origin: base.origin, "X-Novart-User": user.id }, data: { ...(clarified.input as object), mutationId: randomUUID() } });
  assert.equal(refusedChat.status(), 409, "Archived projects cannot accept conversation generation intents");
  assert.equal(await prisma.generation.count({ where: { projectId } }), process.env.WORKBENCH_TEST_GENERATION === "1" ? 1 : 0);
  check("real conversation API enforces outsider, cross-brand project and archived-write isolation");

  // Use this browser suite's own real brand/accounts, never the parallel HTTP
  // runner's fixtures. These journeys run after generation so confirming a
  // knowledge rule cannot change any previously accepted provider request.
  enter("reviewed shell opens real brand knowledge and saves source draft"); currentPage = fresh;
  await fresh.goto(new URL(`/studio?workspaceId=${workspace.id}#/home`, base).href); await studioReady(fresh);
  await fresh.getByTestId("studio-nav-brand").click(); await expect(fresh.locator("#ns-brand-draft-panel")).toBeVisible();
  const knowledgeColors = ["#123456", "#ABCDEF", "#7C5CFF"], knowledgeNotes = `真实浏览器品牌草稿 ${run}：导入后仍需人工启用。`;
  for (const [index, color] of knowledgeColors.entries()) await fresh.locator(`#ns-brand-color-${index}`).fill(color);
  await fresh.locator("#ns-brand-font").selectOption("serif"); await fresh.locator("#ns-brand-notes").fill(knowledgeNotes);
  await fresh.locator("#ns-brand-save").click(); await expect(fresh.locator("#ns-brand-status")).toHaveAttribute("data-state", "saved");
  const knowledgeDraft = await prisma.workbenchBrandDraft.findUniqueOrThrow({ where: { workspaceId: workspace.id } });
  assert.deepEqual(knowledgeDraft.colors, knowledgeColors); assert.equal(knowledgeDraft.font, "serif"); assert.equal(knowledgeDraft.notes, knowledgeNotes);
  let knowledge = await knowledgeFrame(fresh, workspace.id);
  await expect(knowledge.getByRole("textbox", { name: "品牌套件名称", exact: true })).toHaveValue(brandName);
  knowledgeCheck("real-knowledge-reviewed-shell-entry-and-source-draft-save");

  enter("actual knowledge manual draft confirmation and edit");
  const knowledgeSummary = `真实中文品牌规则 ${run}：措辞准确，不夸大。`, updatedKnowledgeSummary = `已核对的中文品牌规则 ${run}：表达清楚，有依据。`;
  await knowledge.getByRole("button", { name: "手动添加规则", exact: true }).click();
  await knowledge.getByRole("textbox", { name: "新规则说明", exact: true }).fill(knowledgeSummary);
  const createdKnowledgeResponse = fresh.waitForResponse(response => new URL(response.url()).pathname === `/api/workspaces/${workspace.id}/rules` && response.request().method() === "POST");
  await knowledge.getByRole("button", { name: "保存为草稿", exact: true }).click(); const createdKnowledge = await createdKnowledgeResponse;
  assert.equal(createdKnowledge.status(), 201); const knowledgeRule = await createdKnowledge.json(); assert.equal(knowledgeRule.type, "copy"); assert.equal(knowledgeRule.status, "DRAFT");
  await expect(knowledgeRuleCard(knowledge, knowledgeSummary)).toBeVisible();
  const draftRuleRow = await prisma.brandRule.findUniqueOrThrow({ where: { id: knowledgeRule.id } }); assert.equal(draftRuleRow.workspaceId, workspace.id); assert.equal(draftRuleRow.status, "DRAFT");
  let menu = await knowledgeRuleMenu(knowledge, knowledgeSummary);
  const confirmedKnowledgeResponse = fresh.waitForResponse(response => new URL(response.url()).pathname === `/api/workspaces/${workspace.id}/rules/${knowledgeRule.id}` && response.request().method() === "PATCH");
  await menu.getByRole("menuitem", { name: "启用", exact: true }).click(); assert.equal((await confirmedKnowledgeResponse).status(), 200);
  await expect(knowledgeRuleCard(knowledge, knowledgeSummary).locator("..")).toContainText("已启用");
  menu = await knowledgeRuleMenu(knowledge, knowledgeSummary); await menu.getByRole("menuitem", { name: "编辑", exact: true }).click();
  const ruleEditor = knowledge.getByRole("dialog", { name: "编辑文案语气", exact: true }); await expect(ruleEditor).toBeVisible();
  await ruleEditor.getByRole("textbox", { name: "规则说明", exact: true }).fill(updatedKnowledgeSummary);
  const editedKnowledgeResponse = fresh.waitForResponse(response => new URL(response.url()).pathname === `/api/workspaces/${workspace.id}/rules/${knowledgeRule.id}` && response.request().method() === "PATCH");
  await ruleEditor.getByRole("button", { name: "保存", exact: true }).click(); assert.equal((await editedKnowledgeResponse).status(), 200);
  await expect(knowledgeRuleCard(knowledge, updatedKnowledgeSummary)).toBeVisible();
  const editedRuleRow = await prisma.brandRule.findUniqueOrThrow({ where: { id: knowledgeRule.id } }); assert.equal(editedRuleRow.summary, updatedKnowledgeSummary); assert.equal(editedRuleRow.status, "CONFIRMED");
  knowledgeCheck("real-knowledge-chinese-rule-draft-confirm-edit-persists");

  enter("actual source draft import persists an explicit durable receipt");
  const importKnowledgeResponse = fresh.waitForResponse(response => new URL(response.url()).pathname === "/api/studio/brand-knowledge/import-draft" && response.request().method() === "POST");
  await knowledge.getByRole("button", { name: "导入为待确认规则", exact: true }).click(); const importKnowledge = await importKnowledgeResponse;
  assert.equal(importKnowledge.status(), 200); const knowledgeReceipt = await importKnowledge.json(); assert.equal(knowledgeReceipt.created, 2); assert.equal(knowledgeReceipt.replayed, false);
  await expect(knowledge.getByRole("button", { name: "此草稿版本已导入", exact: true })).toBeDisabled();
  const importRow = await prisma.workbenchKnowledgeImport.findUniqueOrThrow({ where: { workspaceId_userId_mutationId: { workspaceId: workspace.id, userId: user.id, mutationId: knowledgeReceipt.mutationId } } });
  assert.equal(importRow.draftRevision, knowledgeDraft.revision); assert.deepEqual(importRow.ruleIds, knowledgeReceipt.ruleIds); assert.equal(importRow.ruleCount, 2);
  const importedRuleRows = await prisma.brandRule.findMany({ where: { workspaceId: workspace.id, id: { in: knowledgeReceipt.ruleIds } } });
  assert.equal(importedRuleRows.length, 2); assert.ok(importedRuleRows.every(rule => rule.status === "DRAFT"));
  assert.deepEqual((importedRuleRows.find(rule => rule.type === "color")!.value as any).colors, knowledgeColors);
  assert.equal((await prisma.brandRule.findUniqueOrThrow({ where: { id: knowledgeRule.id } })).status, "CONFIRMED");
  knowledgeCheck("real-knowledge-source-import-creates-two-drafts-with-durable-receipt");

  enter("whole-page refresh and fresh password session restore saved knowledge without writes");
  const beforeKnowledgeReopen = await prisma.brandRule.findMany({ where: { workspaceId: workspace.id }, orderBy: { id: "asc" } });
  await fresh.reload({ waitUntil: "domcontentloaded" }); await studioReady(fresh); knowledge = await knowledgeFrame(fresh, workspace.id);
  await expect(knowledgeRuleCard(knowledge, updatedKnowledgeSummary).locator("..")).toContainText("已启用");
  assert.equal(await prisma.workbenchKnowledgeImport.count({ where: { workspaceId: workspace.id } }), 1, "Refresh must not submit the import automatically");
  const freshKnowledge = await newPage("block"); await login(freshKnowledge, email, password, `/studio?workspaceId=${workspace.id}`); await studioReady(freshKnowledge);
  await freshKnowledge.goto(new URL(`/studio-brand-knowledge?workspaceId=${workspace.id}`, base).href);
  await expect(freshKnowledge.getByTestId("studio-brand-knowledge")).toHaveAttribute("data-workspace-id", workspace.id);
  await expect(knowledgeRuleCard(freshKnowledge, updatedKnowledgeSummary).locator("..")).toContainText("已启用");
  await expect(freshKnowledge.getByRole("textbox", { name: "品牌套件名称", exact: true })).toHaveValue(brandName);
  assert.deepEqual(await prisma.brandRule.findMany({ where: { workspaceId: workspace.id }, orderBy: { id: "asc" } }), beforeKnowledgeReopen);
  assert.equal(await prisma.workbenchKnowledgeImport.count({ where: { workspaceId: workspace.id } }), 1);
  knowledgeCheck("real-knowledge-refresh-and-new-session-restore-without-auto-write");

  enter("real viewer membership renders read-only knowledge controls");
  // The existing outsider account has already proved nonmember canvas denial.
  // Invite it only now, through the real owner API, for a genuine VIEWER page.
  const viewerInvite = await fresh.context().request.post(new URL(`/api/workspaces/${workspace.id}/members`, base).href, { headers: { Origin: base.origin }, data: { email: outsiderEmail, role: "VIEWER" } });
  assert.equal(viewerInvite.status(), 201);
  const viewerKnowledgeWrites: string[] = [];
  const observeKnowledgeWrite = (request: import("playwright/test").Request) => {
    const url = new URL(request.url()); if (!["GET", "HEAD", "OPTIONS"].includes(request.method())
      && (url.pathname.startsWith(`/api/workspaces/${workspace.id}/rules`) || url.pathname === "/api/studio/brand-knowledge/import-draft")) viewerKnowledgeWrites.push(`${request.method()} ${url.pathname}`);
  };
  unauthorized.context().on("request", observeKnowledgeWrite); currentPage = unauthorized;
  await unauthorized.goto(new URL(`/studio-brand-knowledge?workspaceId=${workspace.id}`, base).href);
  await expect(unauthorized.getByTestId("brand-knowledge-editor")).toHaveAttribute("data-workspace-id", workspace.id);
  await expect(knowledgeRuleCard(unauthorized, updatedKnowledgeSummary)).toBeVisible();
  await expect(unauthorized.getByRole("textbox", { name: "品牌套件名称", exact: true })).toHaveAttribute("readonly", "");
  await expect(unauthorized.getByRole("checkbox", { name: "应用品牌知识到项目", exact: true })).toBeDisabled();
  await expect(unauthorized.getByRole("button", { name: "手动添加规则", exact: true })).toHaveCount(0);
  await expect(unauthorized.getByText("规则操作", { exact: true })).toHaveCount(0);
  await expect(unauthorized.getByRole("button", { name: "导入为待确认规则", exact: true })).toBeDisabled();
  await knowledgeRuleCard(unauthorized, updatedKnowledgeSummary).getByRole("button").click();
  const viewerRuleDialog = unauthorized.getByRole("dialog", { name: "查看文案语气", exact: true }); await expect(viewerRuleDialog).toBeVisible();
  await expect(viewerRuleDialog.getByRole("textbox", { name: "规则说明", exact: true })).toHaveValue(updatedKnowledgeSummary);
  await expect(viewerRuleDialog.getByRole("textbox", { name: "规则说明", exact: true })).toHaveAttribute("readonly", "");
  await expect(viewerRuleDialog.getByRole("button", { name: "保存", exact: true })).toHaveCount(0);
  await viewerRuleDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await unauthorized.getByRole("button", { name: "版本快照", exact: true }).click();
  await expect(unauthorized.getByRole("region", { name: "规则版本快照", exact: true })).toBeVisible();
  await expect(unauthorized.getByRole("button", { name: "保存当前规则版本", exact: true })).toHaveCount(0);
  await expect(unauthorized.getByRole("button", { name: "恢复此版本", exact: true })).toHaveCount(0);
  assert.deepEqual(viewerKnowledgeWrites, []); unauthorized.context().off("request", observeKnowledgeWrite);
  assert.deepEqual(await prisma.brandRule.findMany({ where: { workspaceId: workspace.id }, orderBy: { id: "asc" } }), beforeKnowledgeReopen);
  assert.equal(await prisma.workbenchKnowledgeImport.count({ where: { workspaceId: workspace.id } }), 1);
  assert.equal(await prisma.studioDecompositionRequest.count({ where: { workspaceId: workspace.id } }), 0, "Knowledge checks must not invoke AI decomposition");
  realKnowledge = true; knowledgeCheck("real-knowledge-viewer-read-only-page-hides-write-controls");

  assert.deepEqual(networkProblems, [], "Owned frame must not request captured SDK or remote business services"); assert.deepEqual(browserErrors, []); assert.equal(await prisma.generation.count({ where: { projectId } }), process.env.WORKBENCH_TEST_GENERATION === "1" ? 1 : 0);
  await mkdir(artifacts, { recursive: true }); await writeFile(path.join(artifacts, "acceptance.json"), JSON.stringify({ editor: "novart-owned", checksPassed: passed, realDatabase: true, realUploads: process.env.WORKBENCH_TEST_MATERIAL_UPLOAD === "1", realHomepageHandoff, realDraftPersistence, realWorkflowPersistence, realConversationPersistence, realOrderedConversationReferences, realConversationParser: "safe-rules-v1", realConversationGeneration: false, realKnowledge, knowledgeChecks, realBrands, realGeneration: process.env.WORKBENCH_TEST_GENERATION === "1", realImageModification: false, realExactGeneration: false, realDecomposition: false, deferred }, null, 2));
  console.log(`Owned studio UI: ${passed} checks passed against real app/database. Deferred UI journeys: ${deferred.join("; ")}`);
} catch (error) {
  const uploads = await uploadFailureEvidence();
  await mkdir(artifacts, { recursive: true }); await currentPage?.screenshot({ path: path.join(artifacts, "failure.png"), fullPage: true }).catch(() => undefined);
  const diagnostics = { step, error: safe(error instanceof Error ? error.message : String(error)), uploads, networkProblems: networkProblems.map(safe), browserErrors, requests, page: currentPage ? new URL(currentPage.url()).pathname : null, realKnowledge, knowledgeChecks, realDecomposition: false, deferred };
  await writeFile(path.join(artifacts, "diagnostics.json"), JSON.stringify(diagnostics, null, 2)); console.error("Owned UI acceptance failed: " + JSON.stringify(diagnostics)); throw error;
} finally {
  await Promise.allSettled(contexts.map(context => context.close())); await browser?.close(); for (const id of fixtureUsers.reverse()) await prisma.user.delete({ where: { id } }); await prisma.$disconnect();
}
