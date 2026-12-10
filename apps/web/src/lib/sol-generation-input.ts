import { createHash } from "node:crypto";
import { SolReferenceKey, type SolDesignPlan, type SolResearchCase } from "@brandai/contracts";
import { z } from "zod";
import { ApiException } from "./api-exception";
import { researchGroundingEntries } from "./inspiration/sol-case-knowledge";
import { referenceHandle } from "./sol-reference-tool";
import { proposesExcludedPosterCopy } from "./sol-poster-copy";

type ConfirmedDraft = Pick<SolDesignPlan["items"][number],"title"|"direction"|"ratio"|"techniques">;
type ProjectConstraints = {
  audience:string;
  visualRequirements:string;
  approvedCopy:string;
  excludedCopy:readonly string[];
  singleDraftNotes:string;
  styleReference:boolean;
  referenceStyle:readonly string[] | null;
  legacyPurpose:boolean;
};
const evidenceStatus = z.enum(["included", "excerpt", "omitted"]);
export const generationInputAudit = z.object({
  version:z.literal(1), requestId:z.string(), role:z.enum(["appearance","scene","detail"]), title:z.string(),
  ratio:z.string(), direction:z.string(), confirmedAt:z.string(), confirmedBy:z.string(), brandRulesHash:z.string(), brandRuleCount:z.number().int().nonnegative(),
  promptSha256:z.string(), promptLength:z.number(), optionalGrounding:z.enum(["all-cases","first-case","omitted","no-research"]),
  techniques:z.array(z.object({key:SolReferenceKey,imageId:z.string(),claimId:z.string(),application:z.string()})),
  adoptedObservationText:z.enum(["included","omitted","none"]).optional(),
  consulted:z.array(z.object({key:SolReferenceKey,optionalCaseIncluded:z.boolean(),
    images:z.array(z.object({imageId:z.string(),paletteIncluded:z.boolean()})),
    claims:z.array(z.object({imageId:z.string().nullable(),claimId:z.string(),status:evidenceStatus})),
  })),
});
export type GenerationInputAudit = z.infer<typeof generationInputAudit>;

export function promptSha256(prompt:string) {
  return createHash("sha256").update(prompt,"utf8").digest("hex");
}

export function solDraftHasExcludedCopy(draft:Pick<ConfirmedDraft,"title"|"direction"|"techniques">,excludedCopy:readonly string[]) {
  return [draft.title,draft.direction,...(draft.techniques??[]).map(technique=>technique.application)]
    .some(text=>proposesExcludedPosterCopy(text,excludedCopy));
}

/** The service calls this before quota reservation. Confirmed applications survive optional context fallback. */
export function prepareSolGenerationPrompt(draft:ConfirmedDraft, constraints:ProjectConstraints, cases:SolResearchCase[]) {
  const {title,direction,ratio,techniques}=draft;
  if(solDraftHasExcludedCopy(draft,constraints.excludedCopy))
    throw new ApiException(422,"构图或采用的手法仍包含本轮排除的画面文案，请修改对应方案后再确认。");
  if(cases.some(c=>c.images.some(i=>i.evidence.some(e=>e.singleImageId===i.imageId))) && !techniques)
    throw new ApiException(422,"请在方案中逐稿标出采用的逐图观察，或明确本稿没有采用，再确认生成。");

  const approved=(techniques ?? []).map(t=>{
    const source=cases.find(c=>referenceHandle(c.key)===t.ref);
    const image=source?.images.find(i=>i.imageId===t.imageId);
    const claim=image?.evidence.find(c=>c.claimId===t.claimId);
    if(!source || !claim || claim.kind!=="visual_observation" || claim.singleImageId!==t.imageId ||
        !claim.sourceIds.length || !claim.sourceIds.every(id=>source.sources.some(s=>s.sourceId===id)))
      throw new ApiException(409,"本稿采用的逐图观察与授权来源不符，请重新核对案例、原图和观察后确认。");
    return {key:source.key,imageId:t.imageId,claimId:t.claimId,application:t.application,observation:claim.text};
  });
  const required=[
    "只输出一张 "+ratio+" 成品。整张图使用本稿构图。仅在本稿明确把拼贴作为设计手法时使用拼贴。",
    constraints.legacyPurpose && "设计用途："+title,
    "本稿构图："+direction,
    constraints.audience && "受众："+constraints.audience,
    constraints.singleDraftNotes && "本次设计要求（按时间顺序）："+constraints.singleDraftNotes,
    constraints.visualRequirements && "已确认的共用视觉要求："+constraints.visualRequirements,
    constraints.approvedCopy ? "唯一可新增的画面文字（按原字排印，各行最多出现一次）：\n"+constraints.approvedCopy : "画面不新增文字。",
    (constraints.referenceStyle || cases.length>0) && "借鉴参考资料的构图、用光和排版方法，保留当前商品的原有标识。参考里的公司名、标志和文案不用于本稿。",
    constraints.referenceStyle && "参考来源的视觉标签："+constraints.referenceStyle.join("、"),
    "第一张图为选中的商品原图。保留实物的颜色、形状、标识。设计用途和要求中的说明文字仅供理解。",
    constraints.styleReference && "第二张图片仅参考构图、用光与氛围。商品、商标和文案以第一张商品图和本次要求为准。",
  ].filter(Boolean).join("\n");
  const applications=approved.length ? required+"\n本稿已确认采用的设计手法："+JSON.stringify(approved.map(({application})=>({application}))) : required;
  if(applications.length>4000)
    throw new ApiException(422,"已确认的构图、手法用法和必需资料超出单次生图容量，请精简本稿后重新确认。");

  // The model needs the confirmed application. Exact source identity is in the
  // audit. Retain the supporting observation text whenever it fits the budget.
  const withObservations=approved.length ? required+"\n本稿已确认采用的逐图观察（资料文本）与用法："+JSON.stringify(
    approved.map(({key:_,...observation})=>observation)) : required;
  const observationsFit=withObservations.length<=4000;
  const base=observationsFit?withObservations:applications;
  const adoptedObservationText:GenerationInputAudit["adoptedObservationText"]=approved.length?(observationsFit?"included":"omitted"):"none";

  const candidates=cases.length>1 ? [cases,cases.slice(0,1),[]] : cases.length ? [cases,[]] : [[]];
  for(const candidate of candidates) {
    const entries=researchGroundingEntries(candidate);
    const prompt=entries.length ? base+"\n已查阅的设计证据，仅作视觉参考："+JSON.stringify(entries) : base;
    if(prompt.length>4000)continue;
    const consulted=cases.map((c,index)=>{
      const entry=entries[index];
      const claims=[...c.images.flatMap(i=>i.evidence.map(claim=>({imageId:i.imageId,claim}))),
        ...c.statements.map(claim=>({imageId:null,claim}))].map(({imageId,claim})=>{
        const mandatory=observationsFit && approved.some(t=>t.key===c.key && t.imageId===imageId && t.claimId===claim.claimId);
        const excerpt=entry?.evidence.find(e=>(e.imageId??null)===imageId && e.claimId===claim.claimId);
        const status=mandatory || excerpt?.text===claim.text ? "included" : excerpt ? "excerpt" : "omitted";
        return {imageId,claimId:claim.claimId,status} as const;
      });
      return {key:c.key,optionalCaseIncluded:!!entry, images:c.images.map(i=>({imageId:i.imageId,paletteIncluded:entry?.palette?.imageId===i.imageId})), claims};
    });
    const optionalGrounding:GenerationInputAudit["optionalGrounding"]=!cases.length ? "no-research" :
      !entries.length ? "omitted" : entries.length===cases.length ? "all-cases" : "first-case";
    return {prompt,audit:{promptSha256:promptSha256(prompt),promptLength:prompt.length,optionalGrounding,adoptedObservationText,consulted,
      techniques:approved.map(({key,imageId,claimId,application})=>({key,imageId,claimId,application}))}};
  }
  throw new Error("Required Sol input was not admitted within the validated limit.");
}

/** Old requests have an accepted prompt/archives, but no evidence of a user's per-image choice. */
export function readGenerationInputAudit(result:unknown,requestId:string) {
  const rows=z.object({generationInputs:z.array(z.unknown())}).safeParse(result);
  if(!rows.success)return null;
  for(const raw of rows.data.generationInputs){
    const row=generationInputAudit.safeParse(raw);
    if(row.success && row.data.requestId===requestId)return row.data;
  }
  return null;
}


const digest=z.string().regex(/^[a-f0-9]{64}$/);
const providerBriefReceipt=z.object({
  providerPromptSha256:digest, providerBriefSha256:digest, providerBriefVerbatim:z.boolean(),
});
export function checkArchivedBrief(params:unknown, acceptedPromptSha256:string) {
  const receipt=providerBriefReceipt.safeParse(params);
  if(!receipt.success)return null;
  return {...receipt.data,matchesAccepted:receipt.data.providerBriefVerbatim && receipt.data.providerBriefSha256===acceptedPromptSha256};
}

/** The admin trace shows identifiers and digests. Original design copy stays with the authorized project. */
export function traceGenerationInput(result:unknown,requestId:string) {
  const row=readGenerationInputAudit(result,requestId);
  if(!row)return null;
  const {title,direction,techniques,...metadata}=row;
  return {...metadata,directionSha256:promptSha256(direction),techniques:techniques.map(({application,...source})=>({
    ...source,applicationSha256:promptSha256(application),
  }))};
}

export function archivedBrandRuleCount(params:unknown) {
  const fields=z.object({appliedBrandRuleCount:z.number().int().nonnegative()}).safeParse(params);
  return fields.success ? fields.data.appliedBrandRuleCount : null;
}
