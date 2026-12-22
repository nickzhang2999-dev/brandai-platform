import { readEditorDocument } from "./editor-document-codec";
import { createHash } from "node:crypto";

import { type Prisma } from "@brandai/db";
import { CreateGenerationInput, StudioGenerationInput, StudioWorkflowSaveInput, resolveGenerationSize } from "@brandai/contracts";
import { pilotModel, type PilotScope } from "./sol-pilot-binding";
import { ApiException } from "./api";
import { getEffectiveAiSettings, getEffectiveStorage } from "./settings";
import { prepareGeneration } from "./generation-prepare";
import { getConfirmedRules } from "./rules";
import { workflowAssets, workflowIssues } from "./studio-workflow-codec";
import { listStudioProjectMaterials } from "./studio-project-materials";
import { requireArtifactWrite } from "./studio-generation-artifacts";
import { deriveStudioExactLayout } from "./studio-exact-geometry";
import { resolveStudioEditSource, inspectStudioEditSource, assertStudioEditNotModelReference, type StudioEditSourceSnapshot } from "./studio-generation-edit";
import { generatedPsdIntent } from "./studio-generated-psd-state";
import type { StudioConversationReference, StudioConversationIntent, StudioImageToolSpec, StudioLayerRepairContext, StudioProjectContextSnapshot } from "@brandai/contracts";
import { inspectStudioLayerRepair } from "./studio-layer-repair";
import { assertStudioProjectContextSources } from "./studio-project-context";
import type { SolDecompositionTarget } from "./sol-decomposition-identity";
import type { StudioFidelityBrief } from "./studio-visual-fidelity";

/** Only a server-persisted conversation may supply this snapshot. It is never
 * accepted as part of StudioGenerationInput or from browser JSON. */
export type StudioConversationAcceptance = {
  solPilotBindingId?: string;
  solKnowledgeBriefId?: string;
  studioFidelityBrief?: StudioFidelityBrief;
  solLayer?: SolDecompositionTarget;
  solIteration?: import("./sol-iteration").IterationOrigin & { reviewBriefId:string };
  solReference?: import("@brandai/contracts").SolReferenceKey;
  canvas: string;
  references: StudioConversationReference[];
  intent: StudioConversationIntent;
  imageTool?: StudioImageToolSpec;
  imageToolInputHash?: string;
  reviewOrigin?: import("@brandai/contracts").StudioReviewOrigin;
  layerRepair?: StudioLayerRepairContext;
  projectContext?: StudioProjectContextSnapshot;
};

function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export const hashStudioPayload = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
export async function requireStudioGenerationServices(pilot?: {scope:PilotScope;operation:"generate"|"edit"}) {
  if (pilot) {
    pilotModel(pilot.scope,pilot.operation);
    pilotModel(pilot.scope,"text"); // The image worker runs a copy precheck.
    if (!(await getEffectiveStorage()).configured) throw new ApiException(503,"对象存储尚未配置。");
    return;
  }
  const reason = await studioImageBlocker();
  if (reason === "image") throw new ApiException(503, "真实图片生成服务尚未配置，请联系管理员。演示模型不会用于产品生成。");
  if (reason === "storage") throw new ApiException(503, "对象存储尚未配置，暂时无法保存生成图片。");
}

async function studioImageBlocker() {
  const [settings, storage] = await Promise.all([getEffectiveAiSettings(), getEffectiveStorage()]);
  const provider = settings.image.provider.trim().toLowerCase();
  if (!provider || provider === "mock" || !settings.image.apiKey.trim()) return "image";
  return storage.configured ? null : "storage";
}

// Bootstrap hint for ordinary Studio only. Never expose the route or credentials,
// never call a provider, and keep the authoritative check on the write path.
export async function studioImageNotice() {
  try {
    const reason = await studioImageBlocker();
    if (reason === "image") return "生图服务尚未配置。";
    if (reason === "storage") return "图片存储尚未配置，暂时无法出图。";
    return null;
  } catch {
    return "暂时无法确认生图服务状态。";
  }
}

/** Read authoritative saved workflow and native shapes under the same Project
 * lock as document saves. SHA is only a consistency check, never an owner ID. */
export async function prepareStudioGeneration(db: Prisma.TransactionClient, ws: string, user: string, input: StudioGenerationInput, accepted?: StudioConversationAcceptance, pilotBindingId=accepted?.solPilotBindingId) {
  await requireArtifactWrite(db, ws, input.projectId, user);
  const [state, currentDocument] = await Promise.all([
    db.workbenchProjectState.findUnique({ where: { projectId: input.projectId } }),
    db.editorDocument.findUnique({ where: { projectId: input.projectId } }),
  ]);
  if ((state && state.workspaceId !== ws) || (currentDocument && currentDocument.workspaceId !== ws)) throw new ApiException(404, "项目内容不存在。");
  if (!accepted && ((state?.workflowRevision ?? 0) !== input.workflowRevision || (currentDocument?.revision ?? 0) !== input.documentRevision)) throw new ApiException(409, "画布或素材用途已变更，请保存最新内容后重新提交。");
  const document = accepted ? { canvas: accepted.canvas } : currentDocument;
  const selectedTarget = accepted?.references.find(ref => ref.referenceId === accepted.intent.targetReferenceId);
  if (accepted?.reviewOrigin) {
    if (!selectedTarget?.shapeId || accepted.imageTool?.operation!=="inpaint" || accepted.layerRepair ||
        currentDocument?.revision!==input.documentRevision || accepted.reviewOrigin.revision!==input.documentRevision ||
        currentDocument.canvas!==accepted.canvas || (state?.workflowRevision??0)!==input.workflowRevision)
      throw new ApiException(409,"画布或素材用途已经变化，请在新版本核对审稿意见。");
    const {requireReviewRepair}=await import("./sol-review-repair");
    await requireReviewRepair(db,ws,input.projectId,user,accepted.reviewOrigin,currentDocument.canvas,
      {shapeId:selectedTarget.shapeId,assetId:selectedTarget.assetId,assetSha256:selectedTarget.assetSha256});
  }
  const workflow = StudioWorkflowSaveInput.parse(accepted ? { projectId: input.projectId, revision: input.workflowRevision,
    mode: accepted.intent.action === "modify" ? "modify" : "generate",
    target: selectedTarget?.shapeId ? { shapeId: selectedTarget.shapeId, assetSha256: selectedTarget.assetSha256 } : null,
    references: accepted.references.filter(ref => accepted.intent.referenceIds.includes(ref.referenceId)).map(ref => ({ shapeId: ref.shapeId ?? null, assetSha256: ref.assetSha256, purpose: ref.purpose, participates: true }))
  } : { projectId: input.projectId, revision: state?.workflowRevision ?? 0,
    mode: state?.workflowMode ?? "generate", target: state?.workflowTarget ?? null, references: state?.workflowReferences ?? [] });
  const modifying = workflow.mode === "modify";
  if (modifying && !workflow.target) throw new ApiException(422, "请明确选择并保存一张要修改的图片。");
  if (!modifying && workflow.target) throw new ApiException(422, "生成新图不能携带改图目标，请先保存创作方式。");
  const active = workflow.references.filter(ref => ref.participates);
  const hasExact = active.some(ref => ref.purpose === "EXACT");
  if (!modifying && hasExact && !input.outputFrameId) throw new ApiException(422, "严格保留素材需要明确选择输出画框，请选择后重试。");
  if ((modifying || !hasExact) && input.outputFrameId) throw new ApiException(422, "当前操作不使用输出画框，请清除选框后提交。");
  if (!accepted && (input.sizeSelection.ratioKey === "custom" || input.sizeSelection.customRatio)) throw new ApiException(422, "当前生成仅支持预设比例，请选择预设比例后重试。");
  const materials = active.length || modifying ? await listStudioProjectMaterials(db, ws, input.projectId) : [];
  const view = workflowAssets(input.projectId, document?.canvas ?? "", materials);
  const layer=accepted?.solLayer;
  if (layer) {
    if (!modifying || !workflow.target || !pilotBindingId || !accepted.solKnowledgeBriefId || accepted.imageTool ||
      active.length || accepted.references.length!==1 || selectedTarget?.assetId!==layer.assetId ||
      workflow.target.shapeId!==layer.shapeId || workflow.target.assetSha256!==layer.assetSha256 ||
      accepted.intent.requestedSize?.width!==layer.width || accepted.intent.requestedSize?.height!==layer.height)
      throw new ApiException(409,"请重新确认要修改的单个图层、来源版本和原尺寸。");
    const {resolveSolDecompositionTarget}=await import("./sol-decomposition-target");
    if (!await resolveSolDecompositionTarget(db,{workspaceId:ws,projectId:input.projectId,userId:user},workflow.target,{expected:layer,documentRevision:input.documentRevision}))
      throw new ApiException(409,"已选图层被替换，请重新确认。");
  } else if (workflowIssues({ ...workflow, references: workflow.references.filter(ref => !accepted || ref.shapeId !== null) }, view.assets).some(issue => issue.blocking)) throw new ApiException(422, "参与生成的素材已删除、替换或不可用，请重新选择。");
  const store = document?.canvas && (active.length || modifying) ? readEditorDocument(document.canvas).store : {};
  if (accepted?.imageTool && (!modifying || active.length)) throw new ApiException(422, "图片工具只能操作明确的一张原图，不能携带其他参考。");
  const edit = layer ? {snapshot:{assetId:layer.assetId,shapeId:layer.shapeId,sha256:layer.assetSha256,width:layer.width,
    height:layer.height,recipeHash:layer.fileVersion,decomposition:layer},postprocess:null} : modifying ? accepted?.imageTool
    ? await resolveStudioEditSource(db, ws, input.projectId, workflow.target!, document?.canvas ?? "", true)
    : await resolveStudioEditSource(db, ws, input.projectId, workflow.target!, document?.canvas ?? "") : null;
  const expectedDigests: Array<[string, string]> = [];
  const exactReferences: Array<{ shapeId: string; assetId: string; sha256: string; width: number; height: number }> = [];
  const selected = active.map((ref, order) => {
    const shape = ref.shapeId ? view.assets.find(item => item.shapeId === ref.shapeId) : view.assets.find(item => item.assetSha256 === ref.assetSha256);
    const record = shape && store[shape.shapeId];
    const props = record && typeof record === "object" && "props" in record ? record.props : null;
    const url = props && typeof props === "object" && "url" in props ? props.url : null;
    const acceptedRef = accepted?.references.find(item => item.shapeId === (ref.shapeId ?? undefined) && item.assetSha256 === ref.assetSha256);
    const candidates = [...new Map(materials.filter(item => item.sha256 === ref.assetSha256 && (acceptedRef ? item.assetId === acceptedRef.assetId && (!ref.shapeId || item.url === url) : item.url === url)).map(item => [item.assetId, item])).values()];
    if (candidates.length !== 1) throw new ApiException(422, "素材关联不明确，请重新选择画布图片。");
    // Freeze the persistent material's digest, not a browser-supplied SHA.
    expectedDigests.push([candidates[0]!.assetId, candidates[0]!.sha256]);
    if (ref.purpose === "EXACT") {
      const material = candidates[0]!;
      if (!ref.shapeId || !Number.isSafeInteger(material.width) || !Number.isSafeInteger(material.height) || !material.width || !material.height || material.width < 1 || material.height < 1) {
        throw new ApiException(422, "严格保留需要明确的画布图片及已验证原图尺寸，请重新选择素材。");
      }
      exactReferences.push({ shapeId: ref.shapeId, assetId: material.assetId, sha256: material.sha256, width: material.width, height: material.height });
    }
    return { assetId: candidates[0]!.assetId, mode: ref.purpose, order };
  });
  if (new Set(selected.map(item => item.assetId)).size !== selected.length) throw new ApiException(422, "同一素材被重复选择，请明确保留一个用途。");
  const size = accepted?.intent.requestedSize ?? resolveGenerationSize(input.sizeSelection);
  const inherited = accepted?.imageTool ? undefined : edit?.postprocess?.exactLayout;
  if (edit) assertStudioEditNotModelReference(edit.snapshot, inherited, selected.filter(item => item.mode !== "EXACT").map(item => ({
    assetId: item.assetId, sha256: expectedDigests.find(([assetId]) => assetId === item.assetId)?.[1],
  })));
  if (modifying && exactReferences.some(ref => !inherited?.layers.some(layer => layer.assetId === ref.assetId && layer.sha256 === ref.sha256))) {
    throw new ApiException(422, "修改图片会沿用目标中已锁定的素材与位置；新增严格保留素材请使用生成新图。");
  }
  if (inherited) {
    const scale = Math.min(size.width / inherited.target.width, size.height / inherited.target.height);
    if (Math.abs(size.width - inherited.target.width * scale) > 0.5 || Math.abs(size.height - inherited.target.height * scale) > 0.5) {
      throw new ApiException(422, "该图片包含严格保留素材，请选择与原图相同的比例；可调整1K或2K清晰度。");
    }
    for (const layer of inherited.layers) expectedDigests.push([layer.assetId, layer.sha256]);
  }
  const exactLayout = modifying ? (inherited ? { ...inherited, target: { width: size.width, height: size.height } } : undefined)
    : hasExact ? deriveStudioExactLayout({ store, outputFrameId: input.outputFrameId!, outputWidth: size.width, outputHeight: size.height, references: exactReferences }) : undefined;
  const usages = modifying ? [...selected.filter(item => item.mode !== "EXACT"), ...(exactLayout?.assetUsages ?? [])]
    : selected.map(item => item.mode === "EXACT" ? exactLayout!.assetUsages.find(usage => usage.assetId === item.assetId)! : item);
  if (usages.length > 8 || new Set(usages.map(item => item.assetId)).size !== usages.length) throw new ApiException(422, "改图参考与继承的严格保留素材重复或合计超过8张，请调整素材用途。");
  const prepared = await prepareGeneration(ws, { ...CreateGenerationInput.parse({ projectId: input.projectId, sceneType: "SOCIAL_POSTER", sellingPoint: input.prompt,
    scene: "", chatDisplayText: "", versionCount: 1, textMode: "direct", sizeSelection: input.sizeSelection, assetUsages: usages }), chatDisplayText: input.prompt }, { client: db, persistHardBlock: false });
  const jobData = { ...prepared.jobData, ...(pilotBindingId && {solPilotBindingId:pilotBindingId}),
    ...(accepted?.solKnowledgeBriefId && {solKnowledgeBriefId:accepted.solKnowledgeBriefId}),
    ...(accepted?.studioFidelityBrief && { studioFidelityBrief: accepted.studioFidelityBrief }),
    ...(accepted?.solIteration && {solIteration:accepted.solIteration}),
    ...(accepted?.reviewOrigin && {studioReviewOrigin:accepted.reviewOrigin, studioInpaintContext:"review-region" as const}),
    ...(accepted?.solReference && {solReference:accepted.solReference}),
    ...(accepted ? { targets: [{ key: "conversation", label: "对话输出", width: size.width, height: size.height }],
    studioConversationSize: { requestedSize: { width: size.width, height: size.height }, sizeSource: accepted.intent.sizeSource, method: "deterministic-contain" } } : {}),
    ...generatedPsdIntent(input.psdLayerCount, input.psdLayerMode), ...(accepted?.imageTool ? { studioImageTool: accepted.imageTool, studioImageToolInputHash: accepted.imageToolInputHash } : {}),
    ...(accepted?.layerRepair ? { studioLayerRepair: accepted.layerRepair } : {}), ...(accepted?.projectContext ? { studioProjectContext: accepted.projectContext } : {}),
    studioExpectedAssetSha256: Object.fromEntries(expectedDigests), ...(exactLayout ? { studioExactLayout: exactLayout } : {}), ...(edit ? { studioEdit: edit.snapshot } : {}) };
  return { ...prepared, jobData, contextHash: await studioGenerationContextHash(db, ws, input.projectId, jobData,user) };
}

/** A queued intent keeps its accepted selection while the user keeps editing.
 * Revalidate the authoritative sources and brand policy, not later canvas revisions. */
export async function studioGenerationContextHash(db: Prisma.TransactionClient, ws: string, projectId: string, job: { assetUsages?: {assetId: string}[]; generationId?: string; studioExpectedAssetSha256?: Record<string, string>; studioEdit?: StudioEditSourceSnapshot; studioGeneratedPsd?: unknown; studioImageTool?: StudioImageToolSpec; studioLayerRepair?: StudioLayerRepairContext; studioProjectContext?: StudioProjectContextSnapshot; solPilotBindingId?:string; solKnowledgeBriefId?:string }, layerUserId?:string) {
  // The PSD choice is immutable and remains in the context hash. Its terminal
  // continuation journal is operational state, never an accepted AI input.
  const { generationId: _generationId, studioGeneratedPsd: _continuationJournal, ...snapshot } = job;
  const usages = job.assetUsages ?? [];
  if (job.studioProjectContext !== undefined) await assertStudioProjectContextSources(db, ws, projectId, job.studioProjectContext);
  if (job.studioLayerRepair !== undefined) await inspectStudioLayerRepair(db, ws, projectId, job.studioLayerRepair, job.studioEdit, job.studioImageTool?.operation);
  if (job.studioEdit) {
    if (job.studioEdit.decomposition) {
      if (!layerUserId || !job.solPilotBindingId || !job.solKnowledgeBriefId || job.studioImageTool) throw new ApiException(409,"此图层未绑定到已确认的 Sol 改稿。");
      const {resolveSolDecompositionTarget}=await import("./sol-decomposition-target");
      const expected=job.studioEdit.decomposition;
      if (!await resolveSolDecompositionTarget(db,{workspaceId:ws,projectId,userId:layerUserId},{shapeId:expected.shapeId,assetSha256:expected.assetSha256},{expected}))
        throw new ApiException(409,"已确认的图层已变化，请重新选择。");
    } else if (job.studioImageTool) await inspectStudioEditSource(db, ws, projectId, job.studioEdit, true);
    else await inspectStudioEditSource(db, ws, projectId, job.studioEdit);
  }
  const [rules, prohibitions, assets] = await Promise.all([
    getConfirmedRules(ws, { order: "recency", respectKitAvailability: true, client: db }),
    db.prohibitionRule.findMany({ where: { workspaceId: ws, status: "ACTIVE", affectsGeneration: true }, orderBy: { id: "asc" } }),
    db.asset.findMany({ where: { workspaceId: ws, id: { in: usages.map(item => item.assetId) }, availableForGeneration: true, deprecatedAt: null,
      projectLinks: { some: { projectId, project: { workspaceId: ws } } } }, orderBy: { id: "asc" }, select: { id: true, storageKey: true, url: true } }),
  ]);
  if (assets.length !== usages.length) throw new ApiException(422, "Accepted image sources are no longer available.");
  const relatedIds = [...new Set([
    ...rules.flatMap(rule => (rule.type === "logo" || rule.type === "imagery") && Array.isArray(rule.evidence)
      ? rule.evidence.flatMap(item => item && typeof item === "object" && "assetId" in item && typeof item.assetId === "string" ? [item.assetId] : []) : []),
    ...prohibitions.flatMap(item => [item.positiveExampleAssetId, item.negativeExampleAssetId].filter((id): id is string => !!id)),
  ])];
  const relatedAssets = relatedIds.length ? await db.asset.findMany({ where: { workspaceId: ws, id: { in: relatedIds } }, orderBy: { id: "asc" },
    select: { id: true, storageKey: true, url: true, mimeType: true, availableForGeneration: true, deprecatedAt: true } }) : [];
  return hashStudioPayload({ rules: [...rules].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), prohibitions, assets, relatedAssets, jobData: snapshot });
}

export function assertStudioGenerationCapacity(local: number, global: number) {
  if (local >= 4 || global >= 16) throw new ApiException(429, "正在生成或等待归档的图片较多，请稍后重试。");
}

/** Providers may return data URLs or temporary HTTPS links. Links remain
 * private and are converted into bounded raw bytes by the archive worker. */
export function validateStudioOutputSource(value: string) {
  if (!value || Buffer.byteLength(value) > 48 * 1024 * 1024) throw new Error("生成结果超过可保存大小。");
  if (value.startsWith("data:")) {
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || match[2]!.length % 4 || Buffer.from(match[2]!, "base64").length > 32 * 1024 * 1024) throw new Error("生成结果格式或大小不受支持。");
    return "bytes";
  }
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || value.length > 8192) throw new Error("生成结果链接无效。");
  return "upstream-url";
}
