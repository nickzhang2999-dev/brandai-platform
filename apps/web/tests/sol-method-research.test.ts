import { describe, expect, it, vi } from "vitest";
import { SolDesignPlan } from "@brandai/contracts";
import { asksForMethods, methodDraftsAsText, methodResearchTurn, requireMethodAttributions } from "@/lib/sol-method-research";
import { bindOmniProposals } from "@/lib/sol-method-proposal";
import type { OmniMethodKey } from "@/lib/sol-omni-methods";

const handle="M-"+"f".repeat(24);
const key:OmniMethodKey={methodId:"em_"+"a".repeat(32), version:2, validation:"hypothesis",
  detailHash:"a".repeat(64),searchHash:"b".repeat(64),bindingHash:"c".repeat(64)};
const application="给黑色音箱右侧加一条很窄的冷色边光。";
const check="若缩略图中高光比音箱更抢眼，去掉边光。";
const use={methodRef:handle,application,check};
const server={methodId:key.methodId,version:key.version,validation:key.validation,application,check};
const tools={search:vi.fn(),read:vi.fn(),resolve:(ref:string)=>ref===handle?key:undefined};

describe("Omni method intake",()=>{
  const message="请用 Omni 查找合适的设计方法，只给文字建议。";
  it("never grants method access for read exclusions, edit or inspection",()=>{
    expect(asksForMethods(message)).toBe(true);
    expect(methodResearchTurn({message})).toBe(true);
    for(const constraint of ["不要查询 Omni 方法","不用 Omni，自己想方法","只看项目资料","仅参考当前项目素材"]){
      expect(methodResearchTurn({message:constraint})).toBe(false);
      expect(asksForMethods(constraint)).toBe(false);
    }
    expect(methodResearchTurn({message,access:"review"})).toBe(false);
    expect(methodResearchTurn({message,access:"prepare-edit"})).toBe(false);
    expect(methodResearchTurn({message,inspectImage:true})).toBe(false);
    expect(methodResearchTurn({message,reference:"current-only"})).toBe(false);
    expect(methodResearchTurn({message,inspiration:[{libraryId:"team",caseId:"item",revision:1,aspect:"风格"}]})).toBe(false);
  });
  it("keeps the dark-product experiment on the draft it actually influenced, text only",()=>{
    const design=SolDesignPlan.parse(bindOmniProposals({design:{items:[
      {title:"暗场",ratio:"1:1",direction:"背景微亮，保留产品真实材质。"},
      {title:"侧光",ratio:"4:5",direction:application,methodUses:[use]},
    ]}},tools).design);
    const review=methodDraftsAsText({design});
    expect(review.directions?.items.map(i=>i.methodUses)).toEqual([undefined,[server]]);
    expect(review.editInstruction).toBeNull();
    expect(review).not.toHaveProperty("design");
    expect(JSON.stringify(review)).not.toContain(handle);
    requireMethodAttributions(review,[key]);
    for(const invalid of [{detailHash:undefined},{validation:"contested" as const},{version:3},{methodId:"em_"+"b".repeat(32)}])
      expect(()=>requireMethodAttributions(review,[{...key,...invalid}])).toThrow();
    expect(()=>requireMethodAttributions({...review,editInstruction:"立即执行"},[key])).toThrow();
  });
  it("rejects author-supplied IDs, duplicate citations, ambiguous locations and cross-turn handles",()=>{
    for(const input of [
      {methodUses:[server]}, {methodUses:[use,use]}, {methodUses:[{...use,version:2}]},
      {methodUses:[{...use,application:" "} ]}, {methodUses:[{...use,check:"a".repeat(241)}]},
      {methodUses:[use],directions:{items:[{methodUses:[use]}]}},
      {design:{methodUses:[use]}},{directions:{items:[{methodUses:[{...use,methodRef:"M-"+"a".repeat(24)}]}]}},
    ])expect(()=>bindOmniProposals(input,tools)).toThrow();
    expect(()=>bindOmniProposals({methodUses:[use]})).toThrow();
    expect(()=>bindOmniProposals({methodUses:[use]},{...tools,resolve:()=>({...key,detailHash:undefined})})).toThrow();
  });
});
