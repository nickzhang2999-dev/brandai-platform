import { describe,expect,it,vi } from "vitest";
import { createHash } from "node:crypto";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SolResearchCase, type InspirationCaseCard, type SolReferenceCard, type SolReferenceKey } from "@brandai/contracts";
import { createReferenceTool, referenceHandle } from "../src/lib/sol-reference-tool";
import { designEvidenceScore,paletteAndLightSimilarity,readCampaignKnowledge,readCaseKnowledge,renderResearchGrounding,researchBasis,researchSelection } from "../src/lib/inspiration/sol-case-knowledge";
import { SolResearchEvidence } from "../src/components/owned-canvas/SolResearchEvidence";
import { measureDesignImage } from "../src/lib/inspiration/sol-image-measurements";
import sharp from "sharp";
import { caseEmbeddingText } from "../src/lib/inspiration/catalog";
import { compareLabeledQueries,evaluateResearchLibrary,researchCorpusFingerprint,researchQueryHandle,RetrievalExperiment,withRetainedResearchVectors,type PrivateRerankShortlist } from "../src/lib/inspiration/sol-retrieval-evaluation";
import { rankTextDesignCases, rankVisualMatches } from "../src/lib/inspiration/sol-retrieval";
import { readRetainedVectors } from "../src/lib/inspiration/sol-retained-vectors";
import { embeddingCacheKey,embeddingCacheProfile,embeddingSpace,type CachedEmbedding } from "../src/lib/inspiration/semantic";
import { ApiException } from "../src/lib/api-exception";
import { PosterSources, type ReferenceEvidenceReadOptions } from "../src/lib/sol-poster-references";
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
const observation=(claimId:string,imageId:string,text:string)=>({
  claimId,kind:"visual_observation" as const,text,sourceIds:[imageId],imageIds:[imageId],
});
describe("image-level design evidence",()=>{
  it("locates the source-backed observation on one image, rather than mixing clues from several images",()=>{
    const search="木纹 圆形";
    const bad={...raw,caseId:"mixed",claims:[
      {claimId:"a-text",kind:"visual_observation" as const,text:"浅灰木纹",sourceIds:["a"],imageIds:["a"]},
      {claimId:"b-text",kind:"visual_observation" as const,text:"圆形文字框",sourceIds:["b"],imageIds:["b"]},
      {claimId:"shared",kind:"visual_observation" as const,text:"木纹 圆形",sourceIds:["a"],imageIds:["a","b"]},
      {claimId:"wrong-source",kind:"visual_observation" as const,text:"木纹 圆形",sourceIds:["missing"],imageIds:["c"]},
    ]};
    const good={...raw,claims:[
      {claimId:"older",kind:"visual_observation" as const,text:"独立标志",sourceIds:["c"],imageIds:["c"]},
      {claimId:"chosen",kind:"visual_observation" as const,text:"木纹底上置有圆形标志",sourceIds:["c"],imageIds:["c"]},
    ]};
    const ranked=rankTextDesignCases([bad,good],search,search,6);
    expect(ranked[0]).toMatchObject({caseId:good.caseId,matchedImageId:"c",matchedObservationId:"chosen"});
    expect(ranked.find(card=>card.caseId===bad.caseId)?.matchedImageId).toBeUndefined();
    expect(rankTextDesignCases([good],"圆形","圆形",6)[0]?.matchedImageId).toBeUndefined();
    const pinned={preferredImageId:"c",preferredObservationId:"chosen"};
    expect(readCaseKnowledge(good,link,first,{query:"独立标志",...pinned})).toMatchObject({
      images:[{imageId:"c",sourceId:"c",evidence:[{claimId:"chosen"},{claimId:"older"}]},{imageId:"a"}],
    });
    expect(readCaseKnowledge(good,link,first,{...pinned,preferredImageId:"a"})).toBeNull();
  });

  it("requires every requested photo detail on the same image and retains all supporting observations",()=>{
    const query="鸵鸟 火柴盒";
    const closed={...raw,claims:[
      observation("closed","a","鸵鸟印花的火柴盒闭合，端盖朝外。"),
      observation("grooves","b","画面露出盒体内槽。"),
      observation("match-heads","c","画面中有一排红头火柴。"),
    ]};
    const details=["内槽","红头火柴"];
    expect(rankTextDesignCases([closed],query,query,6)[0]?.matchedImageId).toBe("a");
    expect(rankTextDesignCases([closed],query,query,6,undefined,details)[0]).toMatchObject({caseId:first.id});
    expect(rankTextDesignCases([closed],query,query,6,undefined,details)[0]?.matchedImageId).toBeUndefined();

    const opened={...closed,claims:[...closed.claims.filter(c=>c.claimId!=="grooves"),
      observation("extra-view","c","俯拍画面露出盒体内槽。"),
    ]};
    expect(rankTextDesignCases([opened],query,query,6,undefined,details)[0]).toMatchObject({
      matchedImageId:"c",matchedObservationIds:["extra-view","match-heads"],
    });
    const match={preferredImageId:"c",preferredObservationIds:["extra-view","match-heads"]};
    expect(readCaseKnowledge(opened,link,first,match)?.images[0]?.evidence.map(c=>c.claimId))
      .toEqual(["extra-view","match-heads"]);
    expect(readCaseKnowledge(closed,link,first,match)).toBeNull();
    expect(rankTextDesignCases([{...opened,analysisAllowed:false}],query,query,6,undefined,details)).toEqual([]);
  });

  it.each([
    ["海报有底框。",true],
    ["海报没有底框。",false],
    ["下缘被遮挡，看不清是否有底框。",false],
    ["标题清晰，底框不可见。",false],
    ["海报上底框未能确认。",false],
    ["海报并非有底框。",false],
    ["海报有底框，仅属推测。",false],
    ["海报有底框吗？",false],
    ["海报只有标题。",false],
    ["没有标题，海报有底框。",true],
    ["海报没有标题，海报有底框。",true],
    ["这张海报建议加底框。",false],
  ] as const)("uses only affirming observations as photo evidence: %s",(text,supportsDetail)=>{
    const card={...raw,title:"海报",claims:[observation("frame","a",text)]};
    const query="海报 底框";
    for(const detail of ["有底框","底框"]){
      const [result]=rankTextDesignCases([card],query,query,6,undefined,[detail]);
      expect(result?.caseId).toBe(first.id);
      expect(result?.matchedImageId).toBe(supportsDetail ? "a" : undefined);
    }
    const [ordinary]=rankTextDesignCases([card],query,query,6);
    expect(ordinary?.caseId).toBe(first.id);
    expect(ordinary?.matchedImageId).toBe(supportsDetail ? "a" : undefined);
    expect(readCaseKnowledge(card,link,first,{imageId:"a"})?.images[0]?.evidence[0]?.text).toBe(text);
  });

  it("does not borrow affirmative evidence from a contradictory photo when a different photo supports the detail",()=>{
    const contradictory=[observation("first","a","海报有底框。"),observation("second","a","海报没有底框。")];
    const card={...raw,title:"海报",claims:contradictory};
    const query="海报 底框";
    const rank=(claims:InspirationCaseCard["claims"])=>
      rankTextDesignCases([{...card,claims}],query,query,6,undefined,["底框"])[0];
    expect(rank(contradictory)?.matchedImageId).toBeUndefined();
    expect(rank([...contradictory,observation("confirmed","b","海报有底框。")]))
      .toMatchObject({matchedImageId:"b",matchedObservationId:"confirmed"});
  });

  it("can find a stated absence and leaves a double negative unverified",()=>{
    const rank=(text:string)=>rankTextDesignCases(
      [{...raw,title:"海报",claims:[observation("caption","a",text)]}],
      "海报","海报",6,undefined,["没有底框"],
    )[0]?.matchedImageId;
    expect(rank("海报没有底框。")).toBe("a");
    expect(rank("海报并不是没有底框。")).toBeUndefined();
  });

  it("requires details in the excerpt returned to the Agent",()=>{
    const query="鸵鸟 火柴盒";
    const card={...raw,claims:[{claimId:"caption",kind:"visual_observation" as const,sourceIds:["a"],imageIds:["a"],
      text:"鸵鸟图案的火柴盒。"+"纹理".repeat(101)+"红头火柴"}]};
    expect(rankTextDesignCases([card],query,query,6,undefined,["红头火柴"])[0]?.matchedImageId).toBeUndefined();
  });

  it("does not raise a pixel match using a description tied to another image in the same case",()=>{
    const query="斜放留白";
    const seed={width:36,height:36,palette:["#eeeeee"],lightness:Array<number>(9).fill(90)};
    const dark={...seed,palette:["#111111"],lightness:Array<number>(9).fill(7)};
    const close={...seed,palette:["#dddddd"],lightness:Array<number>(9).fill(83)};
    const otherImage={...raw,caseId:"a-color-match",claims:[
      {claimId:"pose",kind:"visual_observation" as const,text:query,sourceIds:[],imageIds:["a"]},
    ]};
    const sameImage={...otherImage,caseId:"b-text-and-color",claims:[
      {...otherImage.claims[0]!,imageIds:["c"]},
    ]};
    const cases=[otherImage,sameImage];
    const measurements=new Map([
      [otherImage.caseId,new Map([["a",dark],["c",seed]])],
      [sameImage.caseId,new Map([["a",dark],["c",close]])],
    ]);
    expect(rankVisualMatches(cases,"",seed,measurements,6).map(c=>[c.caseId,c.matchedImageId]))
      .toEqual([["a-color-match","c"],["b-text-and-color","c"]]);
    expect(rankVisualMatches(cases,query,seed,measurements,6).map(c=>[c.caseId,c.matchedImageId]))
      .toEqual([["b-text-and-color","c"],["a-color-match","c"]]);
  });

  it("runs image study queries with the same Chinese search terms used on the canvas",()=>{
    const request="我想找一张在海报上使用留白的参考";
    const seed={width:36,height:36,palette:["#eeeeee"],lightness:Array<number>(9).fill(90)};
    const softer={...seed,palette:["#dddddd"],lightness:Array<number>(9).fill(83)};
    const photo={...raw,caseId:"seed",title:"封面",summary:"",tags:{},images:[img("a")],claims:[]};
    const closer={...photo,caseId:"a-color"};
    const withEvidence={...photo,caseId:"b-space",claims:[
      {claimId:"space",kind:"visual_observation" as const,text:"留白",sourceIds:[],imageIds:["a"]},
    ]};
    const experiment=RetrievalExperiment.parse({workspaceId:"brand",projectId:"project",userId:"pilot",queries:[
      {id:"image-query",query:request,image:{caseId:photo.caseId,imageId:"a"},relevant:[withEvidence.caseId]},
    ]});
    const pixels=new Map([
      [photo.caseId,new Map([["a",seed]])],
      [closer.caseId,new Map([["a",seed]])],
      [withEvidence.caseId,new Map([["a",softer]])],
    ]);
    const result=compareLabeledQueries(experiment,[photo,closer,withEvidence],pixels);
    expect(result.runs[0]?.measures).toContainEqual(expect.objectContaining({method:"imageText",mrrAt5:1}));
    expect(result.runs[0]?.measures).toContainEqual(expect.objectContaining({method:"keyword",hitAt5:0}));
  });

  it("reads the actual pixel match and excludes cached images outside the authorized case and its sources",async()=>{
    const query="极简留白";
    const card={...raw,claims:["a","b"].map(id=>({claimId:id,kind:"visual_observation" as const,text:query,sourceIds:[],imageIds:[id]}))};
    const seed={width:36,height:36,palette:["#eeeeee"],lightness:Array<number>(9).fill(90)};
    const dark={...seed,palette:["#111111"],lightness:Array<number>(9).fill(7)};
    const denied={...card,caseId:"denied",analysisAllowed:false};
    const noOrigin={...card,caseId:"no-origin",sources:[]};
    const measurements=new Map([
      [card.caseId,new Map([["a",dark],["b",dark],["c",seed],["outside-case",seed]])],
      [denied.caseId,new Map([["a",seed]])],
      [noOrigin.caseId,new Map([["a",seed]])],
    ]);
    const ranked=rankVisualMatches([denied,card,noOrigin],query,seed,measurements,6);
    expect(ranked.map(c=>[c.caseId,c.matchedImageId])).toEqual([[card.caseId,"c"]]);
    expect(readCaseKnowledge(card,link,first,{query})?.images.map(i=>i.imageId)).toEqual(["a","b"]);

    const search={kind:"inspiration" as const,query,year:null,mode:"fuzzy" as const};
    const previous={search,candidates:[second],selected:second,currentOnly:false};
    const lookup=async()=>({
      sources:{search,candidates:[first],selected:first,currentOnly:false},cards:[link],
      imageMatches:ranked.map(c=>({key:first,imageId:c.matchedImageId})),
    });
    const read=async(keys:SolReferenceKey[],phrase?:string,imageId?:string,offset?:number,options?:ReferenceEvidenceReadOptions)=>{
      const seedCard={...raw,images:[img("a")]};
      return keys.flatMap(key=>{
        const preferredImageId=options?.imageMatches?.find(match=>referenceHandle(match.key)===referenceHandle(key))?.imageId;
        const item=readCaseKnowledge(key.id===first.id?card:seedCard,link,key,{query:phrase,imageId,offset,preferredImageId});
        if(item && key.id===second.id)item.images[0]!.measurements=seed;
        return item?[item]:[];
      });
    };
    const tool=createReferenceTool(async()=>{},lookup,"",{previous,read});
    expect(await tool.search({...search,imageRef:"selected",imageId:"a"})).toMatchObject({cards:[{
      ref:referenceHandle(first),matchedImageId:"c",
    }]});
    expect(await tool.read({ref:referenceHandle(first),imageId:"c",query})).toMatchObject({status:"read",cases:[{images:[{imageId:"c",sourceId:"c"}]}]});
    expect(tool.sources?.consulted).toContainEqual({key:first,imageIds:["c"],claimIds:[]});
    const resumed=PosterSources.parse(JSON.parse(JSON.stringify(tool.sources)));
    expect(resumed.imageMatches).toEqual([{key:first,imageId:"c"}]);
    const nextTurn=createReferenceTool(async()=>{},lookup,"",{previous:resumed,read});
    const general=await nextTurn.read({ref:referenceHandle(first),query});
    expect(general).toHaveProperty("cases.0.images.0.imageId","c");
    expect(await nextTurn.read({ref:referenceHandle(first),imageId:"a",query})).toHaveProperty("cases.0.images.0.imageId","a");
    expect(nextTurn.sources?.imageMatches).toEqual([{key:first,imageId:"c"}]);
  });

  it("keeps an image-only observation on its own source in paired reads, replay and visible citations",async()=>{
    const a="a", b="b";
    const card:InspirationCaseCard={...raw,images:[img(a),img(b)],claims:[
      {claimId:"shared",kind:"visual_observation",text:"两幅作品都有留白",sourceIds:[],imageIds:[a,b]},
      {claimId:"explicit",kind:"author_statement",text:"创作者对留白的说明",sourceIds:["c"],imageIds:[a,b]},
    ]};
    const read=(imageId?:string)=>readCaseKnowledge(card,link,first,{imageId})!;
    const both=read();
    expect(both.images.map(i=>i.evidence.map(c=>c.sourceIds))).toEqual([[[a],["c"]],[[b],["c"]]]);
    for(const id of [a,b]){
      const found=read(id);
      const other=id===a?b:a;
      const tool=createReferenceTool(async()=>{},async()=>({sources:{search:{kind:"inspiration",query:"留白",year:null},
        candidates:[first],selected:first,currentOnly:false},cards:[link]}),"",{read:async()=>[found]});
      await tool.search({kind:"inspiration",query:"留白",year:null});
      expect(await tool.read({ref:"selected",imageId:id})).toMatchObject({status:"read",cases:[{images:[{imageId:id,
        evidence:[{claimId:"shared",sourceIds:[id]},{claimId:"explicit",sourceIds:["c"]}]}]}]});
      const selection=researchSelection(found);
      const reopened=readCaseKnowledge(card,link,first,{selection})!;
      const html=renderToStaticMarkup(React.createElement(SolResearchEvidence,{cases:[reopened]}));
      expect(html).toContain('href="https://example.invalid/'+id+'"');
      expect(html).not.toContain('href="https://example.invalid/'+other+'"');
      const revoked={...card,sources:card.sources.filter(s=>s.sourceId!==id)};
      expect(readCaseKnowledge(revoked,link,first,{selection})).toBeNull();
      expect(readCaseKnowledge(revoked,link,first,{imageId:id})?.images[0]?.evidence.map(c=>c.claimId)).toEqual(["explicit"]);
      const remaining={...revoked,images:card.images.filter(i=>i.imageId!==id)};
      expect(readCaseKnowledge(remaining,link,first,{selection})).toBeNull();
      expect(readCaseKnowledge(remaining,link,first,{selection:researchSelection(both)})).toBeNull();
      expect(readCaseKnowledge(remaining,link,first,{imageId:other})?.images[0]?.evidence[0]?.sourceIds).toEqual([other]);
    }
  });
  it("distinguishes explicit campaign notes from proposed methods in search, reading, generation and reopened history",async()=>{
    const key:SolReferenceKey={kind:"campaign",id:"archive",version:"b".repeat(64)};
    const card:SolReferenceCard={...key,title:"秋日活动",style:[],date:null,url:"/projects/archive",thumbnail:null};
    const search={kind:"campaign" as const,query:"秋日活动",mode:"exact" as const,year:null};
    const item=readCampaignKnowledge(card,key,{campaign:"新品上市"})!;
    const tool=createReferenceTool(async()=>{},async()=>({sources:{search,candidates:[key],selected:key,currentOnly:false},cards:[card]}),
      "",{read:async()=>[item]});
    expect(await tool.search(search)).toMatchObject({basis:expect.stringContaining("目录卡"),cards:[{title:card.title}]});
    const result=await tool.read({ref:"selected"});
    expect(result).toMatchObject({status:"read",cases:[{summary:"新品上市",imageCount:0,images:[],statements:[],
      basis:{scope:"campaign-metadata-only",note:expect.stringContaining("Sol 的设计建议")}}]});
    expect(JSON.parse(renderResearchGrounding([item]))[0]).toMatchObject({summary:"新品上市",basis:expect.stringContaining("没有原图")});
    const saved=SolResearchCase.parse(JSON.parse(JSON.stringify(item)));
    const html=renderToStaticMarkup(React.createElement(SolResearchEvidence,{cases:[saved],selected:card}));
    expect(html.match(/data-sol-evidence-scope="campaign-metadata-only"/g)).toHaveLength(1);
    expect(html).toContain("新品上市");expect(html).toContain("Sol 的设计建议");expect(html).not.toContain("<img");
    const cardOnly=renderToStaticMarkup(React.createElement(SolResearchEvidence,{cases:[],selected:card}));
    expect(cardOnly).toContain('data-sol-evidence-scope="campaign-metadata-only"');
    expect(cardOnly).toContain("目录卡");
    const linked=readCampaignKnowledge({...card,thumbnail:"/raw/photo"},key,{campaign:"新品上市",assetId:"photo"})!;
    expect(researchBasis(linked).note).toContain("原图链接");
    expect(researchBasis(linked).note).not.toContain("逐图观察记录");
    const notRead=renderToStaticMarkup(React.createElement(SolResearchEvidence,{cases:[{...linked,images:[]}]}));
    expect(notRead).toContain("本次引用 0 张，案例共 1 张");
    expect(notRead).toContain("本次引用未包含原图");
  });
  it("keeps measurements, interpretations, sources and traced image observations distinct",()=>{
    const inferred=readCaseKnowledge(raw,link,first,{imageId:"b"})!;
    inferred.images[0]!.measurements={width:36,height:36,palette:["#556677"],lightness:Array(9).fill(40)};
    expect(researchBasis(inferred).note).toContain("像素测量");
    expect(researchBasis(inferred).note).toContain("分析推断");
    expect(researchBasis(inferred).note).toContain("没有可核对的逐图观察");
    const observed=readCaseKnowledge({...raw,claims:[...raw.claims,{claimId:"author",kind:"author_statement",sourceIds:["a"],imageIds:[],text:"为纸面设计"}]},link,first,{imageId:"c"})!;
    const basis=researchBasis(observed);
    expect(basis.note).toContain("作者说明");expect(basis.note).toContain("来源说明");
    expect(basis.note).toContain("逐图观察记录");expect(basis.note).not.toContain("分析推断");
    expect(researchBasis({...observed,sources:[]}).note).toContain("尚无逐图观察或来源说明");
    const html=renderToStaticMarkup(React.createElement(SolResearchEvidence,{cases:[observed]}));
    expect(html).toContain('href="https://example.invalid/a"');
    expect(html).toContain('href="https://example.invalid/c"');
  });
  it("excludes unsourced archived claims from generation, even alongside sourced explanations and pixel measurements",()=>{
    const item=readCaseKnowledge(raw,link,first,{imageId:"c"})!;
    const claim=item.images[0]!.evidence[0]!;
    item.images[0]!.evidence=[{...claim,claimId:"untraceable",text:"无出处的构图断言",sourceIds:[]}];
    item.statements.unshift({...claim,claimId:"missing-source",text:"不存在的采访",sourceIds:["a","withdrawn"]});
    item.images[0]!.measurements={width:36,height:36,palette:["#556677"],lightness:Array(9).fill(40)};
    const text=renderResearchGrounding([item]);
    expect(text).not.toMatch(/无出处的构图断言|不存在的采访|untraceable|missing-source/);
    expect(JSON.parse(text)[0]).toMatchObject({basis:expect.stringContaining("没有可核对的逐图观察"),
      evidence:[{claimId:"editor",kind:"媒体说明",text:"设计师采访"}],palette:{imageId:"c",colors:["#556677"]}});
    expect(text).toContain("Sol 的设计建议");
  });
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
    const wrongSource={...raw,claims:[{...raw.claims[0]!,sourceIds:["other-case"]}]};
    expect(designEvidenceScore(raw,"阶梯色块")).toBeGreaterThan(designEvidenceScore(description,"阶梯色块"));
    expect(designEvidenceScore(dangling,"阶梯色块")).toBe(designEvidenceScore(description,"阶梯色块"));
    expect(designEvidenceScore(wrongSource,"阶梯色块")).toBe(designEvidenceScore(description,"阶梯色块"));
  });
  it("embeds bounded, deduplicated observations with an image and a valid source",()=>{
    const [observation]=raw.claims;
    const claims=[...raw.claims,{...observation!,claimId:"duplicate"},
      {...observation!,claimId:"wrong-source",text:"来自别案的文字",sourceIds:["other-case"]},
      {...observation!,claimId:"wrong-image",text:"图片已撤回",imageIds:["c","missing"]}];
    const metadata=[raw.title,raw.summary,...Object.values(raw.tags).flat()].join("\n");
    expect(caseEmbeddingText({...raw,claims})).toBe(metadata+"\n阶梯色块形成纵深");
    expect(caseEmbeddingText({...raw,claims:raw.claims.slice(1)})).toBe(metadata);
    expect(caseEmbeddingText({...raw,analysisAllowed:false})).toBe(metadata);
    expect(caseEmbeddingText({...raw,sources:[]})).toBe(metadata);
    const long=caseEmbeddingText({...raw,summary:"简报".repeat(2000)});
    expect(long).toHaveLength(3500);
    expect(long.endsWith("阶梯色块形成纵深")).toBe(true);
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
  it("only accepts an image issued in the active scope, and retains its origin when used for retrieval",async()=>{
    const inspect=vi.fn(async(keys:SolReferenceKey[],_q?:string,id?:string)=>keys.map(k=>{
      const c=readCaseKnowledge(raw,link,k,{imageId:id})!;
      c.images[0]!.measurements={width:36,height:36,palette:["#446688"],lightness:Array(9).fill(40)};
      return c;
    }));
    const find=vi.fn(lookup.getMockImplementation()!);
    const tool=createReferenceTool(async()=>{},find,"",{read:inspect});
    expect((await tool.search({...search,imageRef:referenceHandle(first),imageId:"c"})).status).toBe("invalid_query");
    await tool.search(search);
    expect(await tool.search({...search,query:"",imageRef:referenceHandle(first),imageId:"c"})).toMatchObject({comparison:"palette_and_lightness_with_text"});
    expect(find).toHaveBeenLastCalledWith(expect.objectContaining({query:""}),expect.objectContaining({key:first,imageId:"c"}));
    expect(tool.sources?.consulted?.[0]).toMatchObject({key:first,imageIds:["c"]});
    expect(JSON.stringify(tool.sources)).not.toContain("#446688");
  });
});
describe("frozen-corpus comparison",()=>{
  const study:RetrievalExperiment={userId:"editor",workspaceId:"brand",projectId:"active",queries:[{id:"direction",query:"阶梯色块",relevant:["one"]}]};
  const cases=[raw,{...raw,caseId:"two",title:"白底摄影",summary:"生活方式",claims:[]}];
  it("keeps unmeasured methods out of the common comparison and enforces the actual corpus size",()=>{
    const offline=compareLabeledQueries(study,cases,new Map());
    expect(offline).toMatchObject({status:"partial_method_coverage",judgedQueries:1,comparableQueries:0});
    expect(offline.perMethod.find(m=>m.method==="vector")).toMatchObject({judged:0,mrrAt5:null});
    expect(evaluateResearchLibrary(study,"studio",cases,new Map())).toMatchObject({status:"insufficient_authorized_cases",inventory:{cases:2}});
    expect(()=>evaluateResearchLibrary(study,"unrelated",cases,new Map())).toThrow("INVALID_CORPUS_SCOPE");
  });
  it("uses the actual catalog shortlist for text cases and never backfills an empty result from the study corpus",()=>{
    const shortlists:PrivateRerankShortlist[]=[];
    const result=compareLabeledQueries(study,cases,new Map(),row=>shortlists.push(row),new Map([["direction",new Set(["two"])]]));
    expect(result.perMethod.find(row=>row.method==="keyword")).toMatchObject({judged:1,hitAt5:1});
    expect(result.perMethod.find(row=>row.method==="imageText")).toMatchObject({judged:1,hitAt5:0});
    expect(shortlists[0]?.input).toEqual([]);
    expect(result.rerankCoverage.emptyShortlist).toBe(1);
    expect(()=>compareLabeledQueries(study,cases,new Map(),undefined,new Map())).toThrow("MISSING_TEXT_CATALOG_CANDIDATES");
  });
  it("replays a composition reference from the text catalog without using its palette",()=>{
    const image={caseId:"one",imageId:"a"};
    const card={...raw,caseId:"two",claims:[observation("grid","b","标题在右侧。")]};
    const base={id:"layout",query:"标题位置",image,relevant:["two"],
      imageJudgments:[{caseId:"two",imageId:"b",relevant:true}]};
    const q={...base,imageUse:"reference_only" as const,requiredPhotoDetails:["标题在右侧"]};
    const parsed=RetrievalExperiment.parse({...study,queries:[q]});
    expect(parsed.queries[0]).toEqual(q);
    const pool=[raw,card,{...card,caseId:"outside-catalog"}];
    const catalog=new Map([[q.id,new Set(["one","two"])]]);
    const result=compareLabeledQueries(parsed,pool,new Map(),undefined,catalog);
    const report=result.runs[0]!.measures.find(row=>row.method==="imageText");
    expect(report).toMatchObject({hitAt5:1,imageTop5:{positions:[{rank:1,judgment:"relevant"}]}});
    expect(compareLabeledQueries({...study,queries:[base]},pool,new Map()).runs[0]!.measures)
      .toContainEqual({method:"imageText",unavailable:"missing_measured_images"});
    const handle=(query:RetrievalExperiment["queries"][number])=>researchQueryHandle(study,"corpus",query);
    expect(handle(base)).toBe(handle({...base,imageUse:"appearance"}));
    expect(new Set([handle(base),handle({...base,imageUse:"reference_only"}),handle(q),
      handle({...q,requiredPhotoDetails:["标题在左侧"]})]).size).toBe(4);
    for(const invalid of [{...q,image:undefined},{...q,query:" ? "},{...q,requiredPhotoDetails:["?"]}]){
      expect(RetrievalExperiment.safeParse({...study,queries:[invalid]}).success).toBe(false);
    }
  });

  it("uses the measured photo that supports every requested detail when comparing appearances",()=>{
    const card={...raw,caseId:"two",claims:[observation("on-b","b","画面有浅色边框。")]};
    const q={id:"details",query:"相近外观",image:{caseId:"one",imageId:"a"},relevant:["two"],
      requiredPhotoDetails:["浅色边框"],imageJudgments:[{caseId:"two",imageId:"b",relevant:true}]};
    const pixels={width:32,height:32,palette:["#666666"],lightness:Array(9).fill(40)};
    const other=new Map([["a",pixels]]);
    const measurements=new Map([["one",new Map([["a",pixels]])],["two",other]]);
    const checked=()=>compareLabeledQueries({...study,queries:[q]},[raw,card],measurements).runs[0]!.measures;
    expect(checked()).toContainEqual({method:"imageText",unavailable:"missing_measured_images"});
    other.set("b",{...pixels,palette:["#eeeeee"]});
    expect(checked().find(row=>row.method==="imageText")).toMatchObject({imageTop5:{positions:[{judgment:"relevant"}]}});
  });
  it("scores the sixth and eleventh reranked cases without truncating the provider order",()=>{
    const pool=Array.from({length:12},(_,i)=>({...raw,caseId:"card-"+String(i+1).padStart(2,"0")}));
    const order=pool.map(c=>c.caseId);
    const q={id:"q",query:"阶梯色块",relevant:[order[5]!,order[10]!]};
    const run=compareLabeledQueries({...study,queries:[q],reranker:{providerRunId:"fixture",usage:{latencyMs:15},
      queries:{q:{input:order,scores:Object.fromEntries(order.map((id,i)=>[id,12-i]))}}}},pool,new Map());
    const rerank=run.runs[0]!.measures.find(m=>m.method==="rerank");
    expect(rerank).toMatchObject({basis:"recorded_scores",hitAt5:0,recallAt5:0,recallAt10:0.5,mrrAt5:0,mrr:1/6,imageTop5:null});
    expect(rerank!.ndcgAt10).toBeCloseTo((1/Math.log2(7))/(1+1/Math.log2(3)));
    expect(run.providerReceipts.reranker).toEqual({latencyMs:15,totalCost:null,currency:null});
    expect(run.perMethod.find(m=>m.method==="vector")).toMatchObject({ndcgAt10:null,recallAt10:null,mrr:null,imageTop5:null});
  });

  it("scores only explicitly matched photos, retaining unknowns and freezing labels independently of case relevance",()=>{
    const pool=[raw,{...raw,caseId:"two"},{...raw,caseId:"three"}];
    const image={caseId:"one",imageId:"a"}, q={id:"images",query:"",image,relevant:["two"]};
    const pixels={width:32,height:32,palette:["#666666"],lightness:Array(9).fill(40)};
    const measured=new Map(pool.map(c=>[c.caseId,new Map([["a",pixels],["b",pixels]])]));
    const labels=[{caseId:"two",imageId:"b",relevant:true},{caseId:"two",imageId:"a",relevant:false}];
    const evaluate=(imageJudgments:typeof labels,judgmentsSha256?:string)=>compareLabeledQueries(
      {...study,judgmentsSha256,queries:[{...q,imageJudgments}]},pool,measured);
    const checked=evaluate(labels);
    const found=checked.perMethod.find(m=>m.method==="imageText");
    expect(found).toMatchObject({hitAt5:1,imageTop5:{labeledQueries:1,knownHitQueries:0,hitRate:null,relevant:0,irrelevant:1,
      unknown:1,irrelevantRateAmongJudged:1}});
    const result=checked.runs[0]!.measures.find(m=>m.method==="imageText")!;
    expect(result.imageTop5?.positions.every(p=>p.imageHandle?.length===64)).toBe(true);
    const covered=evaluate([...labels,{caseId:"three",imageId:"a",relevant:true}]);
    expect(covered.perMethod.find(m=>m.method==="imageText")?.imageTop5).toMatchObject({hitRate:1,irrelevant:1,unknown:0});
    expect(()=>evaluate([...labels].reverse(),checked.judgmentsSha256)).not.toThrow();
    expect(()=>evaluate([{...labels[0]!,relevant:false}],checked.judgmentsSha256)).toThrow("JUDGMENTS_CHANGED");
    expect(()=>evaluate([...labels,labels[0]!])).toThrow("DUPLICATE_IMAGE_JUDGMENT");
    expect(()=>evaluate([{caseId:"two",imageId:"unseen",relevant:false}])).toThrow("JUDGMENT_OUTSIDE_CORPUS");
  });
  it("replays a separately recorded vector and matching rerank shortlist on the same labeled task",()=>{
    const inputs={...study,embeddings:{providerRunId:"fixture",space:"fixture",dimensions:2,cases:{one:[1,0],two:[0,1]},queries:{direction:[1,0]}},
      reranker:{providerRunId:"fixture",queries:{direction:{input:["one"],scores:{one:0.9}}}}};
    const result=compareLabeledQueries(inputs,cases,new Map());
    expect(result.status).toBe("four_methods_replayed");
    expect(result.onIdenticalQueries.every(m=>m.total===1&&m.mrrAt5===1)).toBe(true);
    inputs.reranker.queries.direction.input=["two"];
    expect(compareLabeledQueries(inputs,cases,new Map()).comparableQueries).toBe(0);
  });
  it("binds imported vectors to the issued corpus, every case revision, and the actual embedding input",()=>{
    const previous=Array.from({length:200},(_,i)=>({...raw,caseId:"fixture-input-"+i}));
    const changed=previous.map((c,i)=>i===0?{...c,revision:2,summary:"更新后的设计案例"}:c);
    const scope={workspaceId:study.workspaceId,libraryId:"studio"};
    const query={...study.queries[0]!,relevant:[changed[0]!.caseId]};
    const corpusSha256=researchCorpusFingerprint(scope,changed);
    const caseInput=(card:InspirationCaseCard)=>({revision:card.revision,
      inputSha256:createHash("sha256").update(caseEmbeddingText(card)).digest("hex")});
    const oldInputs=Object.fromEntries(previous.map(card=>[card.caseId,caseInput(card)]));
    const issued={providerRunId:"fixture",space:"fixture",dimensions:2,
      corpusSha256:researchCorpusFingerprint(scope,previous),caseInputs:oldInputs,
      queryHandles:{[query.id]:researchQueryHandle(study,corpusSha256,query)},queries:{[query.id]:[1,0]},
      cases:Object.fromEntries(previous.map(card=>[card.caseId,[1,0]])),usage:{latencyMs:50,totalCost:1,currency:"CNY"}};
    const evaluate=(embeddings:typeof issued)=>{
      const commandInput=RetrievalExperiment.parse({...study,corpusSha256,queries:[query],embeddings});
      return evaluateResearchLibrary(commandInput,"studio",changed,new Map());
    };
    const matchChangedCase={...oldInputs,[changed[0]!.caseId]:caseInput(changed[0]!)};
    for(const input of [
      {...issued,caseInputs:matchChangedCase},
      {...issued,corpusSha256},
      {...issued,corpusSha256,caseInputs:{...oldInputs,[changed[0]!.caseId]:{...oldInputs[changed[0]!.caseId]!,revision:2}}},
    ]){
      const result=evaluate(input);
      expect(result).toMatchObject({providerReceipts:{embeddings:null},runs:[{measures:expect.arrayContaining([
        expect.objectContaining({method:"vector",unavailable:"missing_approved_vectors"}),
      ])}]});
    }
    expect(evaluate({...issued,corpusSha256,caseInputs:matchChangedCase})).toMatchObject({
      providerReceipts:{embeddings:issued.usage},perMethod:expect.arrayContaining([expect.objectContaining({method:"vector",judged:1})]),
    });
  });
  it("uses an archived fourth image both as a query anchor and a ranking candidate",()=>{
    const extra={...cases[1]!,images:[...raw.images,img("d")],sources:[...raw.sources,{sourceId:"d",url:"https://example.invalid/d"}]};
    const pool=[raw,extra];
    const queries=[
      {id:"first-seed",query:"相近的光线",image:{caseId:raw.caseId,imageId:"a"},relevant:[extra.caseId]},
      {id:"fourth-seed",query:"相近的光线",image:{caseId:extra.caseId,imageId:"d"},relevant:[raw.caseId]},
    ];
    const pixels={width:36,height:36,palette:["#667788"],lightness:Array<number>(9).fill(45)};
    const otherImages=new Map<string,typeof pixels>();
    const measurements=new Map([[raw.caseId,new Map([["a",pixels]])],[extra.caseId,otherImages]]);
    const result=()=>compareLabeledQueries({...study,queries},pool,measurements).runs.map(run=>run.measures.find(row=>row.method==="imageText"));
    expect(result()).toMatchObject([{unavailable:"missing_measured_images"},{unavailable:"missing_measured_images"}]);
    otherImages.set("d",pixels);
    expect(result()).toMatchObject([{hitAt5:1},{hitAt5:1}]);
  });
  it("counts measured empty retrievals as misses and leaves missing provider receipts unscored",()=>{
    const empty={...study.queries[0]!,id:"empty",query:"no-overlap"};
    const input={...study,queries:[...study.queries,empty],
      embeddings:{providerRunId:"fixture",space:"fixture",dimensions:2,cases:{one:[1,0],two:[0,1]},queries:{direction:[1,0],empty:[1,0]}},
      reranker:{providerRunId:"fixture",queries:{direction:{input:["one"],scores:{one:0.9}}}}};
    const measured=compareLabeledQueries(input,cases,new Map());
    expect(measured).toMatchObject({comparableQueries:2,rerankCoverage:{recordedScores:1,emptyShortlist:1,missingReceipt:0,missingShortlist:0}});
    expect(measured.onIdenticalQueries.find(m=>m.method==="rerank")).toMatchObject({total:2,judged:2,hitAt5:0.5,recallAt5:0.5,mrrAt5:0.5});
    expect(measured.runs[1]?.measures.find(m=>m.method==="rerank")).toMatchObject({basis:"empty_shortlist",localRankMs:0});
    const absent=compareLabeledQueries({...input,reranker:undefined},cases,new Map());
    expect(absent).toMatchObject({status:"partial_method_coverage",comparableQueries:1,rerankCoverage:{recordedScores:0,emptyShortlist:1,missingReceipt:1}});
    expect(absent.perMethod.find(m=>m.method==="rerank")).toMatchObject({total:2,judged:1,hitAt5:0});
    const noCandidates=compareLabeledQueries({...input,queries:[empty],reranker:undefined},cases,new Map());
    expect(noCandidates).toMatchObject({status:"four_methods_scored",comparableQueries:1,rerankCoverage:{recordedScores:0,emptyShortlist:1},providerReceipts:{reranker:null}});
    const noPixels=compareLabeledQueries({...input,queries:[{...empty,image:{caseId:"two",imageId:"a"}}]},cases,new Map());
    expect(noPixels).toMatchObject({comparableQueries:0,rerankCoverage:{emptyShortlist:0,missingReceipt:0,missingShortlist:1}});
    expect(compareLabeledQueries({...study,queries:[]},cases,new Map())).toMatchObject({status:"awaiting_relevance_judgments",comparableQueries:0});
  });
  it("reads only retained vectors of the exact workspace, library, model version and input without provider credentials",async()=>{
    const env={INSPIRATION_EMBEDDING_ENDPOINT:"https://fixture.invalid/v1/embeddings",INSPIRATION_EMBEDDING_MODEL:"fixture",INSPIRATION_EMBEDDING_DIMENSIONS:"2"};
    const profile=embeddingCacheProfile(env)!;
    const key="studio:"+embeddingCacheKey("brand:studio",profile,"exact input");
    const staleKey="studio:"+embeddingCacheKey("brand:studio",profile,"bad payload");
    const entry={space:embeddingSpace(profile),dimensions:2,vector:[1,0]};
    const rows=vi.fn(async(workspace:string,keys:string[])=>workspace==="brand"?[{key,payloadJson:entry},
      {key:staleKey,payloadJson:{...entry,space:"old"}}].filter(row=>keys.includes(row.key)):[]);
    const texts=new Map([["first","exact input"],["duplicate","exact input"],["bad","bad payload"],["changed","edited input"]]);
    const found=await readRetainedVectors("brand","studio",profile,texts,rows);
    expect([...found.keys()]).toEqual(["first","duplicate"]);
    expect(rows.mock.calls[0]![1]).toHaveLength(3);
    expect((await readRetainedVectors("brand","other",profile,texts,rows)).size).toBe(0);
    expect((await readRetainedVectors("other","studio",profile,texts,rows)).size).toBe(0);
    expect((await readRetainedVectors("brand","studio",{...profile,version:"2"},texts,rows)).size).toBe(0);
  });
  it("prepares then replays the same top twenty in a 240-case synthetic study; edited queries, withdrawals and a changed version invalidate evidence",async()=>{
    const cards=Array.from({length:240},(_,i)=>({...raw,caseId:"fixture-private-"+String(i).padStart(3,"0")}));
    const relevant=cards[1]!.caseId;
    const args:RetrievalExperiment={...study,corpusSha256:researchCorpusFingerprint({workspaceId:"brand",libraryId:"studio"},cards),queries:[
      {id:"internal-first",query:"阶梯色块",relevant:[relevant]},
      {id:"internal-second",query:"编辑设计",image:{caseId:cards[0]!.caseId,imageId:"c"},relevant:[relevant]},
    ]};
    const profile={endpoint:"https://fixture.invalid/v1/embeddings",model:"fixture",version:"1",dimensions:2};
    const vector:CachedEmbedding={space:embeddingSpace(profile),dimensions:2,vector:[1,0]};
    const read=vi.fn(async(_ws:string,_lib:string,_profile:typeof profile,texts:ReadonlyMap<string,string>)=>new Map([...texts.keys()].map(id=>[id,vector])));
    const {experiment,source}=await withRetainedResearchVectors(args,"studio",cards,profile,read);
    expect(source).toBe("retained_cache");
    expect(read).toHaveBeenCalledTimes(2);
    const pixels=new Map(cards.map(c=>[c.caseId,new Map([["c",{width:36,height:36,palette:["#556677"],lightness:Array(9).fill(40)}]])]));
    const batches:PrivateRerankShortlist[]=[];
    const initial=evaluateResearchLibrary(experiment,"studio",cards,pixels,row=>batches.push(row));
    expect(initial).toMatchObject({comparableQueries:0,inventory:{cases:240,casesWithPixelMeasurements:240}});
    expect(batches.map(row=>row.input.length)).toEqual([20,20]);
    for(const row of batches)for(const token of [row.queryHandle,row.inputSha256,...row.input])expect(token).toMatch(/^[a-f0-9]{64}$/);
    const reranker={format:"scoped-handles-v1" as const,providerRunId:"synthetic-only",queries:Object.fromEntries(batches.map(row=>
      [row.queryHandle,{input:row.input,inputSha256:row.inputSha256,scores:Object.fromEntries(row.input.map((handle,i)=>[handle,20-i]))}]))};
    const replay={...experiment,reranker};
    const scored=evaluateResearchLibrary(replay,"studio",cards,pixels);
    expect(scored).toMatchObject({status:"four_methods_replayed",judgedQueries:2,comparableQueries:2});
    if(!("judgmentsSha256" in scored))throw new Error("Expected a scored study");
    expect(scored.judgmentsSha256).toMatch(/^[a-f0-9]{64}$/);
    const relabeled={...replay,queries:replay.queries.map((q,i)=>i===0?{...q,relevant:[cards[12]!.caseId]}:q)};
    const relabeledRows:PrivateRerankShortlist[]=[];
    const relabeledScores=evaluateResearchLibrary(relabeled,"studio",cards,pixels,row=>relabeledRows.push(row));
    expect(relabeledScores).toMatchObject({status:"four_methods_replayed",comparableQueries:2});
    expect(relabeledScores).not.toMatchObject({judgmentsSha256:scored.judgmentsSha256});
    expect(relabeledRows).toEqual(batches);
    expect(()=>evaluateResearchLibrary({...relabeled,judgmentsSha256:scored.judgmentsSha256},"studio",cards,pixels))
      .toThrow("JUDGMENTS_CHANGED");
    expect(evaluateResearchLibrary({...replay,judgmentsSha256:scored.judgmentsSha256},"studio",cards,pixels))
      .toMatchObject({status:"four_methods_replayed",comparableQueries:2});

    const changedTextCards=cards.map((card,i)=>i===1?{...card,summary:card.summary+"。校样也记录了左侧装订。"}:card);
    const changedTextRows:PrivateRerankShortlist[]=[];
    const changedText=evaluateResearchLibrary(replay,"studio",changedTextCards,pixels,row=>changedTextRows.push(row));
    expect(changedText.inventory.corpusSha256).toBe(args.corpusSha256);
    expect(changedTextRows.map(({queryHandle,input})=>({queryHandle,input})))
      .toEqual(batches.map(({queryHandle,input})=>({queryHandle,input})));
    expect(changedTextRows.map(row=>row.inputSha256)).not.toEqual(batches.map(row=>row.inputSha256));
    expect(changedText).toMatchObject({status:"partial_method_coverage",comparableQueries:0,
      rerankCoverage:{recordedScores:0,missingReceipt:2}});

    const legacy=RetrievalExperiment.parse({...replay,reranker:{...reranker,queries:Object.fromEntries(
      Object.entries(reranker.queries).map(([query,{input,scores}])=>[query,{input,scores}]))}});
    expect(evaluateResearchLibrary(legacy,"studio",cards,pixels)).toMatchObject({
      status:"partial_method_coverage",comparableQueries:0,rerankCoverage:{recordedScores:0,missingReceipt:2}});
    const changed={...replay,queries:replay.queries.map(q=>({...q,query:q.query+" "}))};
    expect(evaluateResearchLibrary(changed,"studio",cards,pixels)).toMatchObject({comparableQueries:0});
    const withoutCandidates={...experiment,queries:[{...args.queries[0]!,query:"not-in-any-synthetic-card"}]};
    const emptyShortlist:PrivateRerankShortlist[]=[];
    const empty=evaluateResearchLibrary(withoutCandidates,"studio",cards,pixels,row=>emptyShortlist.push(row));
    expect(empty).toMatchObject({comparableQueries:0,runs:[{measures:expect.arrayContaining([
      expect.objectContaining({method:"rerank",basis:"empty_shortlist",hitAt5:0}),
    ])}]});
    expect(emptyShortlist).toEqual([{queryHandle:expect.stringMatching(/^[a-f0-9]{64}$/),input:[],inputSha256:expect.stringMatching(/^[a-f0-9]{64}$/)}]);
    reranker.queries[batches[0]!.queryHandle]!.input=[...batches[0]!.input].reverse();
    expect(evaluateResearchLibrary(replay,"studio",cards,pixels)).toMatchObject({comparableQueries:1});
    const withdrawn=cards.map((c,i)=>i===1?{...c,analysisAllowed:false}:c);
    await expect(withRetainedResearchVectors(args,"studio",withdrawn,profile,read)).rejects.toThrow("INVALID_CORPUS_SCOPE");
    expect(()=>evaluateResearchLibrary(replay,"studio",cards.slice(1),pixels)).toThrow("CORPUS_CHANGED");
    expect(()=>evaluateResearchLibrary(replay,"studio",cards.map((c,i)=>i===1?{...c,revision:2}:c),pixels)).toThrow("CORPUS_CHANGED");
    expect(read).toHaveBeenCalledTimes(2);
  });
});
