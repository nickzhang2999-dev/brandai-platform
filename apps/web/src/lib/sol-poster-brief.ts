import { createHash, randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@brandai/db";
import { SolImageSet, type SolImageRole, SolPosterConfirm, SolPosterInput, SolPosterModelInput, SolPosterModelReply, SolPosterReceipt, StudioGenerationInput } from "@brandai/contracts";
import { acceptStudioGeneration, readStudioGeneration, expireStudioGenerations, runStudioGenerationIntake } from "./studio-generation";
import { hashStudioPayload, requireStudioGenerationServices } from "./studio-generation-policy";
import { lockStudioIntake } from "./studio-intake-lock";
import { enqueueStudioGeneration } from "./studio-generation-queue";
import type { GenerateJobData } from "./workers/generate.worker";
import { ApiException } from "./api";
import { ai } from "./ai";
import { isDeepFlareV2Enabled, nativeDispatchEnabled, posterPlanner } from "./deepflare-v2/feature";
import { requireStudioMaterialProject } from "./studio-materials";
import { requireArtifactWrite } from "./studio-generation-artifacts";
import { resolveStudioSelectedMaterial } from "./studio-generation-edit";
import { requireTrustedStudioBrandProjectMaterial } from "./studio-brand-materials";
import { freezeStudioProjectContext } from "./studio-project-context";
import { getConfirmedRules } from "./rules";
import { enqueueStudioCopywriting } from "./studio-copywriting-queue";
import { recordUsage } from "./usage";
import { z } from "zod";
import { posterCopyPolicy } from "./sol-poster-copy";
import { PosterSources, asSourceKey, searchPosterSources, sourceView, requireSelectedSource, sameSource } from "./sol-poster-references";
import { planSessionBrief, SessionBinding, SolSessionReplyError } from "./sol-brief-session";
import { SolPosterStop, SOL_QUEUED_IMAGE_CANCELLED } from "@brandai/contracts";

const kind = "SOL_POSTER_BRIEF_V1";
const waitMs = 6 * 60_000;
const active = ["PENDING", "RUNNING"] as const;
const expired = "简报等待超时。模型回执可能尚未到达，请核对后再提交。";
const Stored = z.object({ userId: z.string(), input: SolPosterInput, assetId: z.string(), facts: SolPosterModelInput,
  withdrawnAt: z.string().datetime().optional(),
  skill: z.literal("brand-poster/v1").optional(),
  inheritedSources: PosterSources.optional(),
  planner: z.enum(["dsh", "company"]).optional(),
  styleHash: SolPosterInput.shape.target.shape.assetSha256.optional(),
  brandRulesHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), session:SessionBinding.optional() });
type Row = { id: string; status: string; inputJson: unknown; resultJson: unknown; createdAt: Date; error: string | null };

function hashBrandRules(rules: Awaited<ReturnType<typeof getConfirmedRules>>) {
  return hashStudioPayload([...rules].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function savedSources(row:Row) {
  return z.object({sources:PosterSources.optional()}).parse(row.resultJson??{}).sources;
}

function receipt(row: Row) {
  const { input, facts, session, withdrawnAt, skill, planner } = Stored.parse(row.inputJson);
  const saved = row.status==="SUCCEEDED" ? SolPosterModelReply.extend({
    imageRequestId: SolPosterReceipt.shape.imageRequestId, imageSet: SolPosterReceipt.shape.imageSet, sources:PosterSources.optional(),
    audit:z.object({nextStep:z.enum(["ask_audience","ready"]).optional()}).passthrough().optional(),
  }).parse(row.resultJson) : null;
  const result=saved;
  const copy=posterCopyPolicy(session?.designNotes??"",facts.approvedCopy);
  const trace = z.object({ seq: z.number().int().nonnegative(), reads: z.array(z.object({
    name: z.enum(["get_brand_context","get_project_context","get_selected_product"]), source:z.enum(["agent","snapshot"]),
  })) }).safeParse(saved?.audit);
  return SolPosterReceipt.parse({ id: row.id, withdrawnAt, mutationId: input.mutationId, target: input.target,
    planningRecord: skill && planner ? { skill, planner, parentId: input.conversation?.parentId ?? null,
      lastSequence: trace.success ? trace.data.seq : null,
      toolReads: trace.success ? trace.data.reads.filter(r=>r.source==="agent").map(r=>r.name) : [] } : undefined,
    product: facts.product, brand: facts.brand, createdAt: row.createdAt.toISOString(), status: row.status, imageRequestId: saved?.imageRequestId, imageSet:saved?.imageSet,
    styleReference: input.styleAssetId && facts.styleReferenceName ? { assetId: input.styleAssetId, name: facts.styleReferenceName } : undefined,
    conversation: session && input.conversation && {message:input.conversation.message, audience:session.audience,
      designNotes:session.designNotes,
      question:saved && (saved.audit?.nextStep==="ask_audience" || (!saved.audit?.nextStep && !session.audience)) ? "这张海报主要给谁看？" : null,resumed:session.resume,
      reusedDirection:!!input.conversation.direction},
    contextRevision: input.contextRevision, documentRevision: input.documentRevision, error: row.error,
    result: result && { choices: result.choices, approvedCopy: copy.copy, excludedCopy:copy.excluded, rules: facts.rules,
      visualRequirements: facts.visualRequirements } });
}

function permit(workspaceId: string, writing: boolean) {
  if (!isDeepFlareV2Enabled(workspaceId)) throw new ApiException(404, "当前工作区未开放 Sol 简报。");
  if (writing && process.env.DEEPFLARE_V2_NATIVE_DISPATCH === "paused") throw new ApiException(503, "Sol 已暂停，仍可查看已有简报。");
}

export async function listPosterBriefs(workspaceId: string, projectId: string, userId: string, before?: string | null) {
  permit(workspaceId, false);
  await requireStudioMaterialProject(workspaceId, userId, projectId);
  const where = { workspaceId, refId: projectId, kind, inputJson: { path: ["userId"], equals: userId } };
  await prisma.asyncTask.updateMany({ where: { ...where, status: { in: [...active] }, expiresAt: { lte: new Date() } },
    data: { status: "FAILED", error: expired } });
  let cutoff: Prisma.AsyncTaskWhereInput = {};
  if (before !== null && before !== undefined) {
    const id = SolPosterConfirm.shape.briefId.parse(before);
    const anchor = await prisma.asyncTask.findFirst({where:{...where,id},select:{createdAt:true}});
    if (!anchor) throw new ApiException(404,"这份历史方案不可用，请刷新后重试。");
    cutoff = { OR: [{createdAt:{lt:anchor.createdAt}},{createdAt:anchor.createdAt,id:{lt:id}}] };
  }
  const rows=await prisma.asyncTask.findMany({ where: {...where,...cutoff}, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 20 });
  return Promise.all(rows.map(async row=>{
    const r=receipt(row), sources=savedSources(row);
    return sources ? {...r,references:await sourceView(prisma,workspaceId,projectId,sources)} : r;
  }));
}

export async function createPosterBrief(workspaceId: string, projectId: string, userId: string, raw: unknown) {
  permit(workspaceId, true);
  await requireStudioMaterialProject(workspaceId, userId, projectId, true);
  const input = SolPosterInput.parse(raw);
  const id = "spb_" + createHash("sha256").update(JSON.stringify([workspaceId, projectId, userId, input.mutationId])).digest("hex");
  const row = await prisma.$transaction(async tx => {
    // Serialize the per-workspace budget even when two projects submit simultaneously.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await requireArtifactWrite(tx, workspaceId, projectId, userId);
    const previous = await tx.asyncTask.findUnique({ where: { id } });
    if (previous) {
      if (JSON.stringify(Stored.parse(previous.inputJson).input) !== JSON.stringify(input)) throw new ApiException(409, "同一次提交的商品或版本已经变化。");
      return previous;
    }
    const now = new Date();
    const pending = await tx.asyncTask.count({ where: { kind, workspaceId, refId: projectId,
      inputJson: { path: ["userId"], equals: userId }, status: { in: [...active] }, expiresAt: { gt: now } } });
    if (pending) throw new ApiException(409, "上一次简报仍在处理，请查看记录。");
    if (await tx.asyncTask.count({ where: { kind, workspaceId, createdAt: { gt: new Date(+now - 60000) } } }) >= 5)
      throw new ApiException(429, "本分钟简报已达上限，请稍后再试。");
    const doc = await tx.editorDocument.findUnique({ where: { projectId }, select: { canvas: true, workspaceId: true, revision: true } });
    if (doc?.workspaceId !== workspaceId || doc.revision !== input.documentRevision) throw new ApiException(409, "画布已更新，请保存后再选商品。");
    const { assetId } = await resolveStudioSelectedMaterial(tx, workspaceId, projectId, input.target, doc.canvas);
    const material = await requireTrustedStudioBrandProjectMaterial(tx, workspaceId, projectId, assetId, input.target.assetSha256);
    const context = await freezeStudioProjectContext(tx, workspaceId, projectId, input.contextRevision);
    const style = input.styleAssetId ? context.materials.find(item => item.role === "STYLE" && item.assetId === input.styleAssetId) : undefined;
    if (input.styleAssetId && (!style || style.assetId === assetId))
      throw new ApiException(422, "请从本项目已保存的风格素材中选择另一张参考图。");
    const brand = await tx.brandWorkspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } });
    const rules = await getConfirmedRules(workspaceId, { respectKitAvailability: true, client: tx });
    const products = context.materials.filter(item => item.role === "PRODUCT");
    const matched = products.length === 1 && products[0]?.assetId === assetId
      && products[0].assetSha256 === input.target.assetSha256;
    // A project can hold several products. Keep product-specific claims and styling tied to the selected material.
    const useProjectGoal = matched || products.length === 0;
    const parsed = SolPosterModelInput.safeParse({ product: material.fileName, brand: brand.name,
      ...(style && { styleReferenceName: style.name }),
      goal: useProjectGoal ? context.facts.goal : "", audience: useProjectGoal ? context.facts.audience : "",
      visualRequirements: matched ? context.facts.visualRequirements : "", approvedCopy: matched ? context.facts.approvedCopy : "",
      rules: rules.map(rule => rule.summary) });
    if (!parsed.success) throw new ApiException(422, "已确认的项目或品牌资料超过本次简报的容量，请检查资料。");
    const brandRulesHash = hashBrandRules(rules);
    let session: SessionBinding | undefined;
    let inheritedSources: PosterSources | undefined;
    const planner = posterPlanner(workspaceId);
    if (input.conversation) {
      if (!planner) throw new ApiException(503, "当前环境未启用 Sol 连续对话。");
      const last = await tx.asyncTask.findFirst({where:{kind,workspaceId,refId:projectId,
        inputJson:{path:["userId"],equals:userId}},orderBy:[{createdAt:"desc"},{id:"desc"}]});
      if (input.conversation.parentId && input.conversation.parentId!==last?.id)
        throw new ApiException(409, "对话已有更新，请刷新记录后继续。");
      const affinity = createHash("sha256").update(JSON.stringify([workspaceId,projectId,userId,assetId,
        input.target.assetSha256,input.target.shapeId,input.contextRevision,parsed.data,brandRulesHash,
        ...(style ? [style.assetId, style.assetSha256] : []), ...(planner === "company" ? [planner] : [])])).digest("hex");
      const previous = last?.status==="SUCCEEDED" && input.conversation.parentId
        ? Stored.parse(last.inputJson) : undefined;
      const previousSession = previous?.session;
      const resume = !previous?.withdrawnAt && previousSession?.affinity===affinity;
      if(resume && last)inheritedSources=savedSources(last);
      const pick=input.conversation.reference;
      if(pick){
        if(!inheritedSources)throw new ApiException(409,"参考列表已变化，请在当前商品重新查找。");
        if(pick==="current-only")inheritedSources={...inheritedSources,selected:null,currentOnly:true};
        else {
          if(!inheritedSources.candidates.some(k=>sameSource(k,pick)))throw new ApiException(409,"请从本次找到的参考中选择。");
          inheritedSources={...inheritedSources,selected:pick,currentOnly:false};
          await requireSelectedSource(tx,workspaceId,projectId,inheritedSources);
        }
      }
      const history = resume ? previousSession?.designNotes || previous?.input.conversation?.message : undefined;
      const message = input.conversation.message;
      const designNotes = history && !history.endsWith("\n" + message) && history !== message ? history + "\n" + message : history || message;
      if (designNotes.length > 4000) throw new ApiException(422, "累计需求过长，请选择「从新需求开始」，提交整理后的要求。");
      session = {id:resume ? previousSession!.id : id.slice(4),affinity,resume,designNotes,
        audience:input.conversation.audience || (resume ? previousSession?.audience : "") || parsed.data.audience};
    }
    return tx.asyncTask.create({ data: { id, jobId: id, kind, workspaceId, refId: projectId,
      inputJson: { userId, input, assetId, facts: parsed.data, skill:"brand-poster/v1", ...(inheritedSources && {inheritedSources}), brandRulesHash,
        ...(style && {styleHash: style.assetSha256}), ...(session && planner && {session, planner}) }, expiresAt: new Date(+now + waitMs) } });
  });
  return receipt(row);
}

/** All requested images and their quota reservations commit together. Queue recovery reads the same durable requests. */
async function confirmPosterImages(workspaceId:string, projectId:string, userId:string, raw:unknown) {
  permit(workspaceId,false);
  const confirmation=SolPosterConfirm.parse(raw);
  const roles:SolImageRole[]=confirmation.action==="confirm-set"?["appearance","scene","detail"]:["appearance"];
  await requireStudioMaterialProject(workspaceId,userId,projectId,true);
  const scope={kind,workspaceId,refId:projectId,inputJson:{path:["userId"],equals:userId}};
  const briefWhere={...scope,id:confirmation.briefId};
  function savedIds(row:Row|null){
    if(!row)return null;
    const view=receipt(row);
    if(view.imageSet)return roles.map(role=>view.imageSet![role]);
    return roles.length===1 && view.imageRequestId ? [view.imageRequestId] : null;
  }
  const read=(ids:string[])=>Promise.all(ids.map(requestId=>readStudioGeneration(workspaceId,userId,{projectId,requestId})));
  const initial=await prisma.asyncTask.findFirst({where:briefWhere});
  if(!initial)throw new ApiException(404,"找不到这份简报。");
  const replay=savedIds(initial);
  if(replay)return read(replay);
  if (receipt(initial).withdrawnAt) throw new ApiException(409, "方案已撤回，请提交新方案后确认。");
  permit(workspaceId,true);
  if(!nativeDispatchEnabled(workspaceId))throw new ApiException(503,"当前工作区仅开放简报，尚未开启生图。");
  await requireStudioGenerationServices();
  await expireStudioGenerations();
  const accepted=await runStudioGenerationIntake(async tx=>{
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await lockStudioIntake(tx,2);
    await requireArtifactWrite(tx,workspaceId,projectId,userId);
    const row=await tx.asyncTask.findFirst({where:briefWhere});
    if(!row)throw new ApiException(404,"找不到这份简报。");
    const existing=savedIds(row);
    if(existing)return {ids:existing,jobs:[]};
    const view=receipt(row);
    if (view.withdrawnAt) throw new ApiException(409, "方案已撤回，请提交新方案后确认。");
    const { input, assetId, facts, session, brandRulesHash, styleHash } = Stored.parse(row.inputJson);
    if (view.status !== "SUCCEEDED" || !view.result || !session?.audience || view.conversation?.question)
      throw new ApiException(409, "请先完成简报并确认受众。");
    const latest = await tx.asyncTask.findFirst({ where: scope, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
    if (latest?.id !== row.id) throw new ApiException(409, "简报已有更新，请确认最新一版。");
    if (confirmation.target.shapeId !== input.target.shapeId || confirmation.target.assetSha256 !== input.target.assetSha256 ||
        confirmation.contextRevision !== input.contextRevision) throw new ApiException(409, "商品或项目资料已变化，请重新生成简报。");
    const doc = await tx.editorDocument.findUnique({ where: { projectId } });
    if (doc?.workspaceId !== workspaceId || doc.revision !== confirmation.documentRevision) throw new ApiException(409, "画布已更新，请重新读取。");
    const selected = await resolveStudioSelectedMaterial(tx, workspaceId, projectId, input.target, doc.canvas);
    if (selected.assetId !== assetId) throw new ApiException(409, "选中的商品已被替换。");
    const material = await requireTrustedStudioBrandProjectMaterial(tx, workspaceId, projectId, assetId, input.target.assetSha256);
    const context = await freezeStudioProjectContext(tx, workspaceId, projectId, input.contextRevision);
    const style = input.styleAssetId ? context.materials.find(item => item.assetId === input.styleAssetId && item.role === "STYLE") : undefined;
    if (input.styleAssetId && (!style || style.assetSha256 !== styleHash || style.name !== facts.styleReferenceName))
      throw new ApiException(409, "风格参考已更新，请重新生成简报。");
    const currentRules = await getConfirmedRules(workspaceId, { respectKitAvailability: true, client: tx });
    const brand = await tx.brandWorkspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { name: true } });
    if (brand.name !== facts.brand || material.fileName !== facts.product ||
        brandRulesHash !== hashBrandRules(currentRules))
      throw new ApiException(409, "商品或品牌规范已更新，请重新生成简报。");
    const source=await requireSelectedSource(tx,workspaceId,projectId,savedSources(row));
    const workflow = await tx.workbenchProjectState.findUnique({ where: { projectId }, select: { workflowRevision: true } });
    const ids:Partial<Record<SolImageRole,string>>={};
    if(view.imageRequestId)ids.appearance=view.imageRequestId;
    const jobs:{id:string;job:GenerateJobData}[]=[];
    const copy=posterCopyPolicy(session.designNotes??input.conversation?.message??"",facts.approvedCopy);
    const descriptors={appearance:["商品外观海报",view.result.choices.appearance],scene:["商品使用场景海报",view.result.choices.scene],detail:["商品卖点细节海报",view.result.choices.detail]};
    for(const role of roles){
      if(ids[role])continue;
      const [label,composition]=descriptors[role];
      const prompt = [
      "品牌：" + facts.brand, "商品：" + facts.product, "受众：" + session.audience,
      facts.goal && "项目目标：" + facts.goal,
      "设计需求（按时间顺序，调整处以最后一次为准）：\n" + copy.designNotes,
      facts.visualRequirements && "视觉要求：" + facts.visualRequirements,
      copy.copy ? "画面文字仅限本次确认的文案，不添加历史活动口号：" + copy.copy : "画面不添加文字或旧口号。",
      source && "参考来源的视觉标签（仅借用风格，禁止复制旧活动的口号、商品和标识）：" + source.style.join("、"),
      "本次仅生成一张" + label + "。构图：" + composition + "。按选中原图保留商品颜色、形状与标识。",
      style && "第二张图片仅参考构图、用光与氛围。商品、商标和文案以第一张商品图和本次要求为准。",
    ].filter(Boolean).join("\n");
    if (prompt.length > 4000) throw new ApiException(422, "已确认内容超出单次生图容量，请精简项目资料后重新生成简报。");
    const sizeSelection = { ratioKey: "1:1", resolutionTier: "1K" } as const;
    const request = StudioGenerationInput.parse({ projectId, mutationId: randomUUID(), prompt, sizeSelection,
      documentRevision: doc.revision, workflowRevision: workflow?.workflowRevision ?? 0 });
    const native = await acceptStudioGeneration(tx, { workspaceId, userId, projectId, mutationId: request.mutationId }, request,
      hashStudioPayload({ briefId: row.id, role, request }), { canvas: doc.canvas, ...(source && {solReference:asSourceKey(source)}),
        references: [{ referenceId: assetId, assetId, ...input.target, name: material.fileName,
          width: material.width, height: material.height, purpose: "ADAPTIVE" },
          ...(style ? [{referenceId: style.assetId, assetId: style.assetId, assetSha256: style.assetSha256, name: style.name,
            width: style.width, height: style.height, ...(style.versionId && {versionId: style.versionId}), purpose: "REFERENCE" as const}] : [])],
        intent: { action: "generate", referenceIds: style ? [assetId, style.assetId] : [assetId], targetReferenceId: null, requestedSize: null,
          prompt, clarification: null, sizeSource: "default", sizeSelection, parser: "safe-rules-v1" } });
      ids[role]=native.id;
      jobs.push({id:native.id,job:native.jobData as unknown as GenerateJobData});
    }
    const imageSet=roles.length===3 ? SolImageSet.parse(ids) : undefined;
    await tx.asyncTask.update({where:{id:row.id},data:{resultJson:{...(row.resultJson as Prisma.JsonObject),
      imageRequestId:ids.appearance!,...(imageSet && {imageSet})} as Prisma.InputJsonValue}});
    return {ids:roles.map(role=>ids[role]!),jobs};
  }).catch(async error=>{
    const persisted=savedIds(await prisma.asyncTask.findFirst({where:briefWhere}));
    if(persisted)return {ids:persisted,jobs:[]};
    throw error;
  });
  await Promise.all(accepted.jobs.map(({id,job})=>enqueueStudioGeneration(id,job)));
  return read(accepted.ids);
}

export async function confirmPosterAppearance(workspaceId:string,projectId:string,userId:string,raw:unknown) {
  return (await confirmPosterImages(workspaceId,projectId,userId,raw))[0];
}
export async function confirmPosterSet(workspaceId:string,projectId:string,userId:string,raw:unknown) {
  return {requests:await confirmPosterImages(workspaceId,projectId,userId,raw)};
}

export async function stopPosterWork(workspaceId: string, projectId: string, userId: string, raw: unknown) {
  permit(workspaceId, false);
  const command = SolPosterStop.parse(raw);
  await requireStudioMaterialProject(workspaceId, userId, projectId, true);
  return runStudioGenerationIntake(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(20261126, hashtext(${workspaceId}))::text`;
    await requireArtifactWrite(tx, workspaceId, projectId, userId);
    const row = await tx.asyncTask.findFirst({ where: { id: command.briefId, kind, workspaceId, refId: projectId,
      inputJson: { path: ["userId"], equals: userId } } });
    if (!row) throw new ApiException(404, "找不到这份简报。");
    const view = receipt(row);
    const children = view.imageSet ?? { appearance: view.imageRequestId, scene: undefined, detail: undefined };
    const ids = command.action === "withdraw-brief" ? Object.values(children) : [children[command.role]];
    if (command.action === "cancel-queued-image" && !ids[0]) throw new ApiException(409, "该作品尚未提交。");
    for (const requestId of ids) {
      if (!requestId) continue;
      const scope = { id: requestId, workspaceId, projectId, userId };
      const task = await tx.studioGenerationRequest.findFirstOrThrow({ where: scope, select: { generationId: true, error: true } });
      const stopped = await tx.studioGenerationRequest.updateMany({ where: { ...scope, status: "PENDING", providerStartedAt: null },
        data: { status: "FAILED", error: SOL_QUEUED_IMAGE_CANCELLED } });
      if (stopped.count) {
        await tx.generation.update({ where: { id: task.generationId }, data: { status: "FAILED", finishedAt: new Date(), error: SOL_QUEUED_IMAGE_CANCELLED } });
      } else if (command.action === "cancel-queued-image" && task.error !== SOL_QUEUED_IMAGE_CANCELLED) {
        throw new ApiException(409, "任务已离开队列，请查看原任务结果。");
      }
    }
    if (command.action === "cancel-queued-image" || view.withdrawnAt) return view;
    const inputJson = { ...(row.inputJson as Prisma.JsonObject), withdrawnAt: new Date().toISOString() };
    const activeBrief = row.status === "PENDING" || row.status === "RUNNING";
    return receipt(await tx.asyncTask.update({ where: { id: row.id }, data: { inputJson,
      ...(activeBrief && { status: "FAILED", error: "方案已撤回。" }) } }));
  });
}

export async function dispatchPosterBriefs() {
  await prisma.asyncTask.updateMany({ where: { kind, status: { in: [...active] }, expiresAt: { lte: new Date() } },
    data: { status: "FAILED", error: expired } });
  const pending = await prisma.asyncTask.findMany({ where: { kind, status: "PENDING", expiresAt: { gt: new Date() } },
    select: { id: true }, orderBy: { createdAt: "asc" }, take: 30 });
  await Promise.all(pending.map(row => enqueueStudioCopywriting(row.id, "sol-poster-brief")));
}

export async function runPosterBrief(id: string) {
  const row = await prisma.asyncTask.findUnique({ where: { id } });
  if (!row?.refId || row.kind !== kind || !row.expiresAt || row.status !== "PENDING") return;
  const expiresAt = row.expiresAt;
  const projectId = row.refId;
  const live = { id, kind, expiresAt: { gt: new Date() } };
  const claim = await prisma.asyncTask.updateMany({ where: { ...live, status: "PENDING" }, data: { status: "RUNNING" } });
  if (!claim.count) return;
  try {
    const { userId, input, facts, assetId, session, planner = "dsh", styleHash, inheritedSources } = Stored.parse(row.inputJson);
    const validate = async () => {
      permit(row.workspaceId, true);
      const planning = await prisma.asyncTask.count({ where: { id, kind, status: "RUNNING", expiresAt: { gt: new Date() } } });
      if (!planning) throw new ApiException(409, "简报已结束。");
      if (!(await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true } }))?.isActive)
        throw new ApiException(403, "账号已停用。");
      await requireStudioMaterialProject(row.workspaceId, userId, projectId, true);
      await requireTrustedStudioBrandProjectMaterial(prisma, row.workspaceId, projectId, assetId, input.target.assetSha256);
      if (input.styleAssetId && styleHash) {
        const context = await freezeStudioProjectContext(prisma, row.workspaceId, projectId, input.contextRevision);
        if (!context.materials.some(item => item.role === "STYLE" && item.assetId === input.styleAssetId && item.assetSha256 === styleHash))
          throw new ApiException(409, "风格参考已变化，请重新选择。");
      }
    };
    await validate();
    if (+expiresAt <= Date.now()) throw new Error("expired");
    const signal = AbortSignal.timeout(Math.max(1, Math.min(90_000, +expiresAt - Date.now())));
    let sources=inheritedSources;
    let audit;
    let result;
    if (session && input.conversation) {
      if (posterPlanner(row.workspaceId) !== planner) throw new ApiException(503,"简报模型配置已变更，请重新核对。");
      const turn=input.conversation;
      async function plan(referenceStyle:string[]|undefined, referencePlanning:boolean, resume = session!.resume) {
        const request=SolPosterModelInput.parse({...facts,audience:session!.audience,designNotes:session!.designNotes,
          referencePlanning,referenceDate:row!.createdAt.toISOString().slice(0,10),referenceStyle});
        if(planner==="company"){
          const reply=SolPosterModelReply.parse(await ai.solPosterBrief(request,signal));
          return {reply:{...reply,choices:turn.direction??reply.choices},audit:{planner,nextStep:session!.audience?"ready":"ask_audience"}};
        }
        const dsh=await planSessionBrief(request,turn,{...session!,resume},Math.min(90_000,+expiresAt!-Date.now()));
        return {reply:SolPosterModelReply.parse({choices:dsh.choices,model:dsh.model,search:dsh.search}),audit:dsh.audit};
      }
      const chosen=sources?.selected ? await requireSelectedSource(prisma,row.workspaceId,projectId,sources) : null;
      let pass=await plan(chosen?.style, !chosen && !sources?.currentOnly);
      const modelSearch=!chosen && !sources?.currentOnly ? pass.reply.search : null;
      if(modelSearch){
        sources=await searchPosterSources(row.workspaceId,projectId,modelSearch,row.createdAt);
        if(sources.selected){
          await recordUsage({workspaceId:row.workspaceId,userId,kind,status:"SUCCEEDED",model:pass.reply.model,totalTokens:pass.reply.totalTokens});
          await validate();
          const found=await requireSelectedSource(prisma,row.workspaceId,projectId,sources);
          pass=await plan(found!.style,false,true);
        }
      }
      result=pass.reply;
      audit={...pass.audit,...(modelSearch && {referenceSearch:modelSearch}),referenceDecision:modelSearch?"model-search":sources?"resumed":"draft"};
    } else { result=SolPosterModelReply.parse(await ai.solPosterBrief(facts,signal)); }
    await recordUsage({ workspaceId: row.workspaceId, userId, kind, status: "SUCCEEDED", model: result.model, totalTokens: result.totalTokens });
    await validate();
    if(sources?.selected)await requireSelectedSource(prisma,row.workspaceId,projectId,sources);
    await prisma.asyncTask.updateMany({ where: { id, kind, status: "RUNNING", expiresAt: { gt: new Date() } },
      data: { status: "SUCCEEDED", progress: 100, resultJson: {...result,...(audit && {audit}),...(sources && {sources})} as Prisma.InputJsonValue } });
  } catch (err) {
    await prisma.asyncTask.updateMany({ where: { id, kind, status: "RUNNING" }, data: { status: "FAILED",
      error: err instanceof ApiException ? err.message : err instanceof SolSessionReplyError
        ? "文本模型回复的构图格式有误，本次简报未保存。"
        : "简报未取得有效模型回执，请检查模型连接。系统不会自动重发。" } });
  }
}
