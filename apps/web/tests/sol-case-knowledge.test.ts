import { describe,expect,it,vi } from "vitest";
import { SolResearchCase, type InspirationCaseCard, type SolReferenceCard, type SolReferenceKey } from "@brandai/contracts";
import { createReferenceTool, referenceHandle } from "../src/lib/sol-reference-tool";
import { designEvidenceScore,paletteAndLightSimilarity,readCaseKnowledge,renderResearchGrounding,researchSelection } from "../src/lib/inspiration/sol-case-knowledge";
import { measureDesignImage } from "../src/lib/inspiration/sol-image-measurements";
import sharp from "sharp";
import { ApiException } from "../src/lib/api-exception";
import { PosterSources } from "../src/lib/sol-poster-references";
vi.mock("../src/auth",()=>({auth:vi.fn()}));

const first={kind:"inspiration" as const,id:"one",libraryId:"studio",version:"a".repeat(64)};
const second={...first,id:"two"};
const link:SolReferenceCard={...first,title:"展览手册",url:"/inspiration?caseId=one",date:null,style:[],thumbnail:null};
const img=(id:string)=>({imageId:id,sourceId:id,url:"/images/"+id});
const raw:InspirationCaseCard={libraryId:"studio",caseId:"one",revision:1,title:link.title,brandOrTeam:"",summary:"编辑设计",analysisAllowed:true,
  tags:{industry:["culture"]},sources:["a","b","c"].map(sourceId=>({sourceId,url:"https://example.invalid/"+sourceId})),images:["a","b","c"].map(img),
  claims:[{claimId:"area",kind:"visual_observation",text:"阶梯色块形成纵深",sourceIds:[],imageIds:["c"]},
    {claimId:"editor",kind:"media_statement",text:"设计师采访",sourceIds:["a"],imageIds:[]},
    {claimId:"interpret",kind:"analysis_inference",text:"可能在传达递进关系",sourceIds:["b"],imageIds:["b"]}]};
describe("image-level design evidence",()=>{
  it("returns the relevant image, its actual source, and the signed observation kind",()=>{
    const found=readCaseKnowledge(raw,link,first,{query:"阶梯色块"})!;
    expect(SolResearchCase.parse(found).images[0]).toMatchObject({imageId:"c",sourceId:"c",evidence:[{claimId:"area",sourceIds:["c"],kind:"visual_observation"}]});
    expect(found.images[1]?.evidence).toEqual([]);
    expect(found.statements.map(c=>c.claimId)).toEqual(["editor"]);
    expect(found.sources).toContainEqual({sourceId:"c",url:"https://example.invalid/c"});
    expect(found.nextOffset).toBe(2);
    const next=readCaseKnowledge(raw,link,first,{query:"阶梯色块",offset:2})!;
    expect(next.images[0]).toMatchObject({imageId:"b",evidence:[{kind:"analysis_inference"}]});
    const persisted=researchSelection(found);
    expect(JSON.stringify(persisted)).not.toContain("阶梯");
    const restored=readCaseKnowledge(raw,link,first,{selection:persisted})!;
    expect(restored.images.map(i=>i.imageId).sort()).toEqual(["a","c"]);
    expect(renderResearchGrounding([restored])).toContain('"imageId":"c"');
    expect(renderResearchGrounding([restored])).not.toContain("分析推断");
    expect(readCaseKnowledge(raw,link,first,{imageId:"not-present"})).toBeNull();
    expect(readCaseKnowledge({...raw,analysisAllowed:false},link,first)).toBeNull();
  });
  it("ranks an actual visual method above a textual mention and ignores broken image associations",()=>{
    const description={...raw,claims:[],summary:raw.claims[0]!.text};
    const dangling={...raw,claims:[{...raw.claims[0]!,imageIds:["absent"]}]};
    expect(designEvidenceScore(raw,"阶梯色块")).toBeGreaterThan(designEvidenceScore(description,"阶梯色块"));
    expect(designEvidenceScore(dangling,"阶梯色块")).toBe(designEvidenceScore(description,"阶梯色块"));
  });
  it("measures real pixel colours and spatial brightness; ignores fully transparent RGB",async()=>{
    const width=36,height=36;
    const pixels=Buffer.alloc(width*height*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const idx=4*(y*width+x);pixels[idx]=y<12?255:0;pixels[idx+1]=y<12?255:0;pixels[idx+2]=y<12?255:0;pixels[idx+3]=255;
    }
    const top=await sharp(pixels,{raw:{width,height,channels:4}}).png().toBuffer();
    const bottom=await sharp(top).flip().png().toBuffer();
    const a=(await measureDesignImage(top))!, b=(await measureDesignImage(bottom))!;
    expect(a.palette).toEqual(["#000000","#ffffff"]);
    expect(a.lightness).toEqual([100,100,100,0,0,0,0,0,0]);
    expect(paletteAndLightSimilarity(a,b)).toBeLessThan(paletteAndLightSimilarity(a,a));
    expect(await measureDesignImage(await sharp({create:{width:2,height:2,channels:4,background:{r:255,g:0,b:0,alpha:0}}}).png().toBuffer())).toBeNull();
  });
});
describe("DSH research within its active project's scope",()=>{
  const search={kind:"inspiration" as const,query:"色块",year:null};
  const lookup=vi.fn(async()=>({sources:{search,selected:null,candidates:[first,second],currentOnly:false},cards:[link,{...link,id:"two"}]}));
  const read=vi.fn(async(keys:SolReferenceKey[])=>keys.map(key=>readCaseKnowledge(raw,link,key,{imageId:"c"})!));
  it("compares separate cases, continues exploring, and stores only bounded evidence IDs",async()=>{
    const tool=createReferenceTool(async()=>{},lookup,"比较两个行业的视觉手法",{read});
    const found=await tool.search(search);
    expect(found.cards?.[0]?.ref).toBe(referenceHandle(first));
    const result=await tool.read({ref:referenceHandle(first),compareWith:referenceHandle(second)});
    expect(result).toMatchObject({status:"compared",cases:[{images:[{imageId:"c"}]},{images:[{imageId:"c"}]}]});
    expect(JSON.stringify(result)).not.toContain("/images/");
    const stored=PosterSources.parse(tool.sources);
    expect(stored.consulted).toHaveLength(2);
    expect(JSON.stringify(stored)).not.toContain("阶梯");
    expect((await tool.search({...search,query:"另一种手法"})).status).toBe("choose");
    expect(stored.selected).toEqual(first);
    const resumed=createReferenceTool(async()=>{},lookup,"重开",{read,previous:stored});
    expect((await resumed.read({ref:"selected",imageId:"c"})).status).toBe("read");
  });
  it("rejects unknown handles, both-case reads if one source is withdrawn, and revoked callers",async()=>{
    const inaccessible=vi.fn(async()=>{throw new ApiException(409,"withdrawn");});
    const tool=createReferenceTool(async()=>{},lookup,"",{read:inaccessible});
    await tool.search(search);
    expect(await tool.read({ref:"R-"+"b".repeat(24)})).toEqual({status:"unknown_reference"});
    expect(await tool.read({ref:referenceHandle(first),compareWith:referenceHandle(second)})).toEqual({status:"stale"});
    expect(tool.sources?.consulted).toBeUndefined();
    expect(inaccessible).toHaveBeenCalledTimes(1);
    const denied=createReferenceTool(async()=>{throw new ApiException(403,"access changed");},lookup,"",{read});
    await expect(denied.read({ref:referenceHandle(first)})).rejects.toMatchObject({status:403});
  });
});
