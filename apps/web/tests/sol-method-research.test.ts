import { describe, expect, it, vi } from "vitest";
import { OmniPolicy, SolDesignPlan, SolMethodProposal, SolMethodUse, SolPosterInput } from "@brandai/contracts";
import { asksForMethods, allowsMethodPlanning, methodDraftsAsText, methodOutcome, methodResearchTurn, requireMethodAttributions, requiresMethodResearch } from "@/lib/sol-method-research";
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
  it("accepts a method-only record but never invents an observation for it",()=>{
    const basis={ref:"o1.2",revision:3,reason:"保持轮廓清晰，同时避免过曝。"};
    expect(SolMethodUse.parse(server)).toEqual(server);
    expect(()=>bindOmniProposals({methodUses:[{...use,basis}]},tools)).toThrow("unverified");
    for(const invalid of [null,{...basis,revision:0},{...basis,revision:"3"},{...basis,reason:" "},
      {...basis,reason:"🟣".repeat(121)},{...basis,ref:handle},{...basis,observation:"原文"}]){
      expect(SolMethodProposal.safeParse({...use,basis:invalid}).success).toBe(false);
      expect(SolMethodUse.safeParse({...server,basis:invalid}).success).toBe(false);
    }
  });
});
describe("explicit Sol research scopes",()=>{
  const turn={message:"先规划系列海报。",access:"suggest" as const};
  const deep={...turn,researchMode:"deep" as const};
  it("requires a real method detail for a deep turn and never converts a refusal into an independent result",()=>{
    expect(requiresMethodResearch(deep)).toBe(true);
    expect(methodOutcome(deep,"read",true)).toEqual({status:"read"});
    for (const status of ["empty","skipped","searched"] as const)
      expect(methodOutcome(deep,status,true).question).toBeTruthy();
    const auto={...turn,researchMode:"auto" as const};
    expect(methodOutcome(auto,"unavailable",true)).toEqual({status:"fallback"});
    expect(()=>methodOutcome(auto,"unavailable",false)).toThrow();
    expect(()=>methodOutcome(deep,"unavailable",true)).toThrow();
    for(const failure of ["denied","stale","disabled"] as const)
      expect(()=>methodOutcome(auto,failure,true)).toThrow();
    expect(methodResearchTurn({...turn,message:"查 Omni 方法",researchMode:"independent"})).toBe(false);
  });
  it("never broadens mandatory sources, review or editing to method planning",()=>{
    const schema=SolPosterInput.shape.conversation.unwrap();
    expect(schema.safeParse(deep).success).toBe(true);
    for(const extra of [{access:"prepare-edit"},{access:"review"},{reference:"current-only"},
        {inspectImage:true},{researchMode:"follow-any-source"},{researchStatus:"applied"}])
      expect(schema.safeParse({...deep,...extra}).success).toBe(false);
    const policy=OmniPolicy.parse({receiveEnabled:false,autoSync:false,intervalMinutes:30,allowSearch:true,allowRead:true,
      allowPlan:true,allowImages:false,independentFallback:true});
    expect(allowsMethodPlanning(policy)).toBe(true);
    for(const key of ["allowSearch","allowRead","allowPlan"] as const)
      expect(allowsMethodPlanning({...policy,[key]:false})).toBe(false);
  });
});
