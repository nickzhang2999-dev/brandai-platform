import { SolReview, type SolPosterInput, type SolDesignPlan, type SolPosterChoices, type OmniPolicy, type SolResearchStatus } from "@brandai/contracts";
import type { OmniMethodKey, OmniMethodOutcome } from "./sol-omni-methods";
import { methodBasisBound } from "./sol-omni-methods-protocol";
import { ApiException } from "./api-exception";
import type { z } from "zod";

type Turn = NonNullable<SolPosterInput["conversation"]>;

const decline=/((?:不(?:要|用|必)?|别|禁止|无需)\s*(?:再|去)?(?:用|查询?|搜索?|找|调用|参考|访问|借鉴|检索)?\s*omni|(?:只|仅)(?:使用|用|参考|看|依据|根据)(?:本|当前)?项目(?:资料|材料|素材))/iu;

export function methodResearchTurn(turn:Turn) {
  return turn.researchMode!=="independent" && (turn.access ?? "suggest")==="suggest" && !turn.inspectImage && !turn.nativeCanvasOnly &&
    !turn.compareEditFor && !turn.locateEditRegion && !turn.detailSelection && !turn.reference && !turn.inspiration && !decline.test(turn.message);
}

// Every method exposed in a Sol planning turn is subject to external detail
// verification, even an unopened hit. A connection probe never grants plan use.
export function allowsMethodPlanning(p: OmniPolicy) {
  return p.allowSearch && p.allowRead && p.allowPlan;
}

export function requiresMethodResearch(turn:Turn) {
  return turn.researchMode==="deep" || (turn.researchMode!=="independent" && asksForMethods(turn.message));
}

export function hasMethodUse(review?:z.infer<typeof SolReview>, revised?: readonly number[]) {
  // A merged response still includes the previous attributions on untouched
  // directions. Those are not evidence that this turn adopted a method.
  return !!(review?.methodUses?.length || review?.directions?.items.some((item,index)=>
    (!revised || revised.includes(index+1)) && item.methodUses?.length));
}

type ResearchResult = { status: SolResearchStatus; question?: string };

// An empty page, an unread hit and a provider failure have different recovery
// paths. No second model turn or image approval is manufactured here.
export function methodOutcome(turn:Turn, outcome:OmniMethodOutcome, fallbackAllowed:boolean):ResearchResult {
  const required=requiresMethodResearch(turn);
  if(outcome==="read") return {status:"read"};
  if(outcome==="empty") return {status:"empty",...(required && {question:"没有找到匹配的 Omni 方法。请换个设计问题，或选择独立创作。"})};
  if(outcome==="skipped" || outcome==="searched") return {status:outcome,...(required && {
    question:outcome==="searched" ? "已找到候选，但本轮未核实方法详情。要调整研究问题，还是改用独立创作？" :
      "本轮未取得 Omni 检索记录。请调整研究问题，或选择独立创作。",
  })};
  if(!required && fallbackAllowed && outcome==="unavailable") return {status:"fallback"};
  throw new ApiException(409,"Omni 研究未完成，已停止本轮。请核对访问权限，或另开独立创作需求。");
}

export function asksForMethods(message:string) {
  return !decline.test(message) && /(?:omni[^。！？\n]{0,20}(?:方法|做法|手法)|(?:方法|做法|手法)[^。！？\n]{0,16}omni)/iu.test(message);
}

// The preview authorizes textual experimentation only. Keep the actual draft
// ideas and their attribution, but never mint a confirmation payload.
export function methodDraftsAsText(draft: {design:SolDesignPlan}|{choices:z.infer<typeof SolPosterChoices>}) {
  const items="design" in draft ?
    draft.design.items.map(({title,ratio,direction,methodUses,techniques})=>({
      title:title+" · "+ratio, idea:direction, methodUses, techniques,
    })) :
    (["appearance","scene","detail"] as const).map((key,i)=>({
      title:["外观","场景","细节"][i],idea:draft.choices[key],
    }));
  return SolReview.parse({recommendation:"design" in draft && draft.design.rationale && draft.design.rationale.length<=800
    ?draft.design.rationale:"以下为文字构思，请在不同画幅下核对适用条件。",directions:{items},
    editInstruction:null,evidence:[],versionId:null,checkedHash:null});
}

export function requireMethodAttributions(review:z.infer<typeof SolReview>,keys:readonly OmniMethodKey[]) {
  const uses=[...(review.methodUses??[]),...(review.directions?.items.flatMap(item=>item.methodUses??[])??[])];
  if (review.editInstruction || review.layerChange || review.detailLayoutProposal ||
      uses.some(use=>!keys.some(key=>key.methodId===use.methodId && key.version===use.version &&
        key.validation===use.validation && methodBasisBound(key,use.basis))))
    throw new ApiException(409,"Omni 方法与本次文字方案不匹配，请重新研究。");
}
