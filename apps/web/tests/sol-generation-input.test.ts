import { describe,expect,it } from "vitest";
import type {SolResearchCase} from "@brandai/contracts";
import { SolDesignPlan } from "@brandai/contracts";
import {checkArchivedBrief,prepareSolGenerationPrompt,promptSha256,readGenerationInputAudit} from "../src/lib/sol-generation-input";
import {solGenerationSize,solGenerationSizeInstructions,solGenerationSizeIssue} from "../src/lib/sol-generation-size";
import {referenceHandle} from "../src/lib/sol-reference-tool";
import {renderResearchGrounding} from "../src/lib/inspiration/sol-case-knowledge";

function research(id:string):SolResearchCase {
  return {key:{kind:"inspiration",id,libraryId:"test",version:"a".repeat(64)},title:id,summary:"",industries:[],url:"/case/"+id,
    imageCount:1,nextOffset:null,sources:[{sourceId:"article",url:"/article"}],statements:[],
    images:[{imageId:"desk",title:"桌面",url:"/desk",evidence:[
      {claimId:"light",kind:"visual_observation",text:"从左侧照亮桌面。",sourceIds:["article"],singleImageId:"desk"},
      {claimId:"shadow",kind:"visual_observation",text:"白色墙面上的影子。".repeat(20),sourceIds:["article"],singleImageId:"desk"},
    ]}]};
}
const cases=[research("first"),research("second")];
const adopted={ref:referenceHandle(cases[1]!.key),imageId:"desk",claimId:"light",application:"保留桌面的左侧光。"};
const direction="商品靠左，右侧留白。";
const draft={title:"横稿",ratio:"16:9" as const,direction,techniques:[adopted]};
const constraints={audience:"",visualRequirements:"",approvedCopy:"",excludedCopy:[],
  singleDraftNotes:"",styleReference:false,referenceStyle:null,legacyPurpose:false};
const noteLength=(n:number)=>"\n已查阅的设计证据，仅作视觉参考：".length+renderResearchGrounding(cases.slice(0,n)).length;

describe("Sol generation output sizes",()=>{
  it("uses one fixed tier in the model instructions and in the service for every supported ratio",()=>{
    const sizes=[["1:1",1024,1024],["4:5",1024,1280],["3:4",960,1280],["16:9",1280,720],["9:16",720,1280]] as const;
    for(const [ratioKey,width,height] of sizes){
      expect(solGenerationSize(ratioKey)).toEqual({sizeSelection:{ratioKey,resolutionTier:"1K"},requestedSize:{width,height}});
      expect(solGenerationSizeInstructions).toContain(ratioKey+" 对应 "+width+"×"+height);
    }
  });
  it("separates requested output from source metadata, layout, physical units, and quoted copy",()=>{
    const plan={items:[{...draft,direction:"原图 2560×1440，图标 64×64，商品规格 200×120 mm。标题为「4K 电视」。"}]};
    expect(solGenerationSizeIssue(plan,"输出 1280×720，文案为 2048×2048")).toBeUndefined();
    expect(solGenerationSizeIssue(plan,"不要 2K，横版 1280×720")).toBeUndefined();
    for (const style of ["用 12×12 网格排版", "拍摄 X2K 型号", "突出 24K 金饰", "画面有 4K 电影质感", "留一个 140×140 px 的二维码"]) {
      expect(solGenerationSizeIssue(plan, style), style).toBeUndefined();
      expect(solGenerationSizeIssue({items:[{...draft, direction:style}]}), style).toBeUndefined();
    }
    expect(solGenerationSizeIssue(plan,"12×12 网格，成品输出 80×80 像素")).toContain("本轮要求");
    expect(solGenerationSizeIssue(plan,"X2K 型号，成图 2K")).toContain("本轮要求");
    expect(solGenerationSizeIssue(plan,"输出 2560 × 1440 px")).toContain("本轮要求");
    expect(solGenerationSizeIssue(plan,"输出 ２Ｋ")).toContain("本轮要求");
    expect(solGenerationSizeIssue({items:[{...draft,techniques:[{...adopted,application:"横稿用 2560×1440"}]}]})).toContain("第 1 稿");
  });
});

describe("per-draft research input",()=>{
  it("retains an adopted observation from the second case through both optional downgrades",()=>{
    const full=prepareSolGenerationPrompt(draft,constraints,cases);
    expect(full.audit.optionalGrounding).toBe("all-cases");
    const headroom=4000-full.prompt.length;
    const optional=noteLength(2)-noteLength(1);
    const first=prepareSolGenerationPrompt({...draft,direction:direction+"x".repeat(headroom+optional)},constraints,cases);
    const none=prepareSolGenerationPrompt({...draft,direction:direction+"x".repeat(headroom+noteLength(2))},constraints,cases);
    expect(first.audit.optionalGrounding).toBe("first-case");
    expect(none.audit.optionalGrounding).toBe("omitted");
    for(const input of [full,first,none]){
      expect(input.prompt).toContain('"application":"'+adopted.application+'"');
      expect(input.prompt).toContain('"observation":"从左侧照亮桌面。"');
      expect(input.audit.promptSha256).toBe(promptSha256(input.prompt));
      expect(input.audit.techniques).toEqual([{key:cases[1]!.key,imageId:"desk",claimId:"light",application:adopted.application}]);
      expect(input.audit.consulted[1]?.claims[0]?.status).toBe("included");
    }
    expect(full.audit.consulted[1]?.claims[1]?.status).toBe("excerpt");
    expect(first.audit.consulted[1]).toMatchObject({optionalCaseIncluded:false,claims:[{status:"included"},{status:"omitted"}]});
    expect(none.audit.consulted[0]?.claims.every(c=>c.status==="omitted")).toBe(true);
    expect(()=>prepareSolGenerationPrompt(draft,{...constraints,approvedCopy:"x".repeat(4000)},cases)).toThrow("超出");
  });
  it("distinguishes deliberate non-adoption, undeclared research, and a historic request without audit",()=>{
    expect(prepareSolGenerationPrompt({...draft,techniques:[]},constraints,cases).audit.techniques).toEqual([]);
    expect(()=>prepareSolGenerationPrompt({...draft,techniques:undefined},constraints,cases)).toThrow("逐稿标出");
    expect(prepareSolGenerationPrompt({...draft,techniques:undefined},constraints,[]).audit.optionalGrounding).toBe("no-research");
    expect(readGenerationInputAudit({imageRequestId:"old"},"old")).toBeNull();
  });
  it("requires the archive response to preserve the actual accepted brief before reporting a wire match",()=>{
    const sha=promptSha256(direction);
    const raw={providerPromptSha256:"b".repeat(64),providerBriefSha256:sha,providerBriefVerbatim:true};
    expect(checkArchivedBrief(raw,sha)?.matchesAccepted).toBe(true);
    expect(checkArchivedBrief({...raw,providerBriefVerbatim:false},sha)?.matchesAccepted).toBe(false);
    expect(checkArchivedBrief(raw,"c".repeat(64))?.matchesAccepted).toBe(false);
    expect(checkArchivedBrief({},sha)).toBeNull();
  });
  it("links application by draft and rejects unauthorized evidence",()=>{
    expect(SolDesignPlan.safeParse({items:[{title:"横稿",ratio:"16:9",direction:"不同的用法",techniques:[adopted]}]}).success).toBe(true);
    for(const changes of [{ref:"R-"+"1".repeat(24)},{imageId:"wall"},{claimId:"made-up"}]){
      expect(()=>prepareSolGenerationPrompt({...draft,techniques:[{...adopted,...changes}]},constraints,cases)).toThrow("授权来源");
    }
    for(const field of [{kind:"analysis_inference" as const},{sourceIds:["revoked"]},{singleImageId:undefined}]){
      const changed=structuredClone(cases);
      Object.assign(changed[1]!.images[0]!.evidence[0]!,field);
      expect(()=>prepareSolGenerationPrompt(draft,constraints,changed)).toThrow("授权来源");
    }
  });
  it("preserves every approved application and copy when optional source text exceeds the provider capacity",()=>{
    const source=research("multi-technique");
    const techniques=Array.from({length:8},(_,i)=>({
      ...adopted,ref:referenceHandle(source.key),claimId:"claim-"+i,application:"采用观察 "+i+" 调整明暗层次。",
    }));
    source.images[0]!.evidence=techniques.map(t=>({claimId:t.claimId,kind:"visual_observation",text:"记录观察。".repeat(54),
      sourceIds:["article"],singleImageId:t.imageId}));
    const approvedCopy="获准文案";
    const result=prepareSolGenerationPrompt({...draft,techniques},
      {...constraints,approvedCopy,visualRequirements:"保留产品结构。".repeat(300)},[source]);
    expect(result.audit.adoptedObservationText).toBe("omitted");
    expect(result.prompt).toContain(approvedCopy);
    for(const t of techniques)expect(result.prompt).toContain(t.application);
    expect(result.audit.techniques).toHaveLength(8);
    expect(result.audit.techniques[5]).toMatchObject({key:source.key,claimId:"claim-5"});
    expect(result.audit.promptLength).toBeLessThanOrEqual(4000);
  });

  it("checks excluded copy in the adopted technique as well as the composition",()=>{
    const techniques=[{...adopted,application:"将「旧口号」作为主标题"}];
    expect(()=>prepareSolGenerationPrompt({...draft,techniques},{...constraints,excludedCopy:["旧口号"]},cases)).toThrow("排除的画面文案");
  });
});
