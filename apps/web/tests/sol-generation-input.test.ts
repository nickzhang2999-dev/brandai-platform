import { describe,expect,it } from "vitest";
import type {SolResearchCase} from "@brandai/contracts";
import { SolDesignPlan } from "@brandai/contracts";
import {checkArchivedBrief,prepareSolGenerationPrompt,promptSha256,readGenerationInputAudit} from "../src/lib/sol-generation-input";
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
const direction=adopted.application;
const noteLength=(n:number)=>"\n已查阅的设计证据，仅作视觉参考：".length+renderResearchGrounding(cases.slice(0,n)).length;

describe("per-draft research input",()=>{
  it("retains an adopted observation from the second case through both optional downgrades",()=>{
    const full=prepareSolGenerationPrompt(direction,direction,cases,[adopted]);
    expect(full.audit.optionalGrounding).toBe("all-cases");
    const headroom=4000-full.prompt.length;
    const optional=noteLength(2)-noteLength(1);
    const first=prepareSolGenerationPrompt(direction+"x".repeat(headroom+optional),direction,cases,[adopted]);
    const none=prepareSolGenerationPrompt(direction+"x".repeat(headroom+noteLength(2)),direction,cases,[adopted]);
    expect(first.audit.optionalGrounding).toBe("first-case");
    expect(none.audit.optionalGrounding).toBe("omitted");
    for(const input of [full,first,none]){
      expect(input.prompt).toContain('"application":"'+direction+'"');
      expect(input.prompt).toContain('"observation":"从左侧照亮桌面。"');
      expect(input.audit.promptSha256).toBe(promptSha256(input.prompt));
      expect(input.audit.techniques).toEqual([{key:cases[1]!.key,imageId:"desk",claimId:"light",application:direction}]);
      expect(input.audit.consulted[1]?.claims[0]?.status).toBe("included");
    }
    expect(full.audit.consulted[1]?.claims[1]?.status).toBe("excerpt");
    expect(first.audit.consulted[1]).toMatchObject({optionalCaseIncluded:false,claims:[{status:"included"},{status:"omitted"}]});
    expect(none.audit.consulted[0]?.claims.every(c=>c.status==="omitted")).toBe(true);
    expect(()=>prepareSolGenerationPrompt(direction+"x".repeat(headroom+noteLength(2)+1),direction,cases,[adopted])).toThrow("超出");
  });
  it("distinguishes deliberate non-adoption, undeclared research, and a historic request without audit",()=>{
    expect(prepareSolGenerationPrompt(direction,direction,cases,[]).audit.techniques).toEqual([]);
    expect(()=>prepareSolGenerationPrompt(direction,direction,cases,undefined)).toThrow("逐稿标出");
    expect(prepareSolGenerationPrompt(direction,direction,[],undefined).audit.optionalGrounding).toBe("no-research");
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
  it("blocks an unseen application, an unauthorized case version, and unsupported image evidence",()=>{
    expect(SolDesignPlan.safeParse({items:[{title:"横稿",ratio:"16:9",direction:"不同的用法",techniques:[adopted]}]}).success).toBe(false);
    for(const changes of [{ref:"R-"+"1".repeat(24)},{imageId:"wall"},{claimId:"made-up"}]){
      expect(()=>prepareSolGenerationPrompt(direction,direction,cases,[{...adopted,...changes}])).toThrow("授权来源");
    }
    for(const field of [{kind:"analysis_inference" as const},{sourceIds:["revoked"]},{singleImageId:undefined}]){
      const changed=structuredClone(cases);
      Object.assign(changed[1]!.images[0]!.evidence[0]!,field);
      expect(()=>prepareSolGenerationPrompt(direction,direction,changed,[adopted])).toThrow("授权来源");
    }
  });
});
