import { SolReview, type SolPosterInput, type SolDesignPlan, type SolPosterChoices } from "@brandai/contracts";
import type { OmniMethodKey } from "./sol-omni-methods";
import { ApiException } from "./api-exception";
import type { z } from "zod";

type Turn = NonNullable<SolPosterInput["conversation"]>;

const decline=/((?:不(?:要|用|必)?|别|禁止|无需)\s*(?:再|去)?(?:用|查询?|搜索?|找|调用|参考|访问|借鉴|检索)?\s*omni|(?:只|仅)(?:使用|用|参考|看|依据|根据)(?:本|当前)?项目(?:资料|材料|素材))/iu;

export function methodResearchTurn(turn:Turn) {
  return (turn.access ?? "suggest")==="suggest" && !turn.inspectImage && !turn.nativeCanvasOnly &&
    !turn.compareEditFor && !turn.locateEditRegion && !turn.detailSelection && !turn.reference && !turn.inspiration && !decline.test(turn.message);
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
      uses.some(use=>!keys.some(key=>key.detailHash && key.methodId===use.methodId &&
        key.version===use.version && key.validation===use.validation)))
    throw new ApiException(409,"Omni 方法与本次文字方案不匹配，请重新研究。");
}
