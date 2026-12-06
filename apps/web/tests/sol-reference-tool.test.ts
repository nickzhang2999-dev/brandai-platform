import {expect,it,vi} from "vitest";
import {createReferenceTool,referenceHandle} from "../src/lib/sol-reference-tool";
import {ApiException} from "../src/lib/api-exception";
import {InspirationLibraryNotReady,SolReferenceImageUnavailable} from "../src/lib/inspiration/library-scope";
import type {SolReferenceKey,SolReferenceSearch,SolResearchCase} from "@brandai/contracts";
import type {SolImageQuery} from "../src/lib/inspiration/sol-retrieval";

const query:SolReferenceSearch={kind:"inspiration",query:"夏季",year:null};
const history={...query,kind:"campaign" as const};
const card={kind:"campaign" as const,id:"ref",version:"a".repeat(64)};
const empty=(search:SolReferenceSearch)=>({sources:{search,selected:null,candidates:[],currentOnly:false},cards:[]});
it("returns empty then actionable evidence from another authorized source",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>q.kind==="campaign"?{
    sources:{...empty(q).sources,candidates:[card],selected:card},
    cards:[{title:"夏季活动",style:["留白"],date:null}]}:empty(q));
  const tool=createReferenceTool(async()=>{},lookup);
  expect(await tool.search(query)).toMatchObject({status:"empty"});
  expect(await tool.search(history)).toMatchObject({status:"selected",cards:[{style:["留白"]}]});
  expect(tool.sources?.selected).toEqual(card);
});
it("limits attempts and rejects duplicate or out-of-scope arguments",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{},lookup);
  expect(await tool.search({...query,workspaceId:"other"})).toMatchObject({status:"invalid_query"});
  await tool.search(query);
  expect(await tool.search(query)).toMatchObject({status:"duplicate"});
  await tool.search(history);await tool.search({...query,query:"海报"});
  expect(await tool.search({...query,query:"活动"})).toMatchObject({status:"limit"});
  expect(lookup).toHaveBeenCalledTimes(3);
});
it.each([[new ApiException(403,"private"),"denied"],[new Error("internal"),"unavailable"]] as const)(
  "reports lookup failures separately from an empty result",async(error,status)=>{
    const tool=createReferenceTool(async()=>{},async()=>{throw error;});
    expect(await tool.search(query)).toMatchObject({status});
    expect(tool.sources).toMatchObject({selected:null,lookupIssue:status});
});
it("keeps an unavailable Omni lookup distinct from an empty history search and can still select an authorized alternative",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>{
    if(q.kind==="inspiration")throw new InspirationLibraryNotReady("internal receiver identity");
    return q.query==="海报" ? {sources:{...empty(q).sources,candidates:[card],selected:card},
      cards:[{title:"海报",style:[],date:null}]} : empty(q);
  });
  const tool=createReferenceTool(async()=>{},lookup);
  expect(await tool.search(query)).toEqual({status:"library_not_ready",remaining:2});
  expect(await tool.search(history)).toMatchObject({status:"empty",cards:[]});
  expect(tool.sources).toMatchObject({lookupIssue:"library_not_ready",search:{kind:"inspiration",query:"夏季"}});
  expect(await tool.search({...history,query:"海报"})).toMatchObject({status:"selected"});
  expect(tool.sources?.lookupIssue).toBeUndefined();
  expect(tool.sources?.selected).toEqual(card);
});
it.each([[new ApiException(403,"private"),"denied"],[new Error("internal"),"unavailable"]] as const)(
  "retains the original failed source after another source misses, then clears %s when the original source responds",async(error,status)=>{
    const lookup=vi.fn(async(q:SolReferenceSearch)=>{
      if(q.kind==="inspiration" && q.query===query.query)throw error;
      return empty(q);
    });
    const tool=createReferenceTool(async()=>{},lookup);
    expect(await tool.search(query)).toMatchObject({status});
    expect(await tool.search(history)).toMatchObject({status:"empty"});
    expect(tool.sources).toMatchObject({search:{kind:"inspiration",query:query.query},lookupIssue:status});
    expect(await tool.search({...query,query:"灯具"})).toMatchObject({status:"empty"});
    expect(tool.sources?.lookupIssue).toBeUndefined();
    expect(tool.sources?.search).toMatchObject({kind:"inspiration",query:"灯具"});
});
it("requires confirmation for a broader result when the design's exact reference cannot be read",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>{
    if(q.kind==="inspiration")throw new InspirationLibraryNotReady();
    return {sources:{...empty(q).sources,candidates:[card],selected:card},cards:[{title:"其他活动",style:[],date:null}]};
  });
  const tool=createReferenceTool(async()=>{},lookup,"参考《原版海报》");
  expect(await tool.search(query)).toMatchObject({status:"library_not_ready"});
  expect(await tool.search(history)).toMatchObject({status:"choose",alternative:true});
  expect(tool.sources).toMatchObject({alternative:true,selected:null,candidates:[card]});
  expect(tool.sources?.lookupIssue).toBeUndefined();
});
it("stops before reading when project access has been revoked",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{throw new ApiException(403,"revoked");},lookup);
  await expect(tool.search(query)).rejects.toThrow("revoked");
  expect(lookup).not.toHaveBeenCalled();
});

it.each([
  ["参考品牌历史活动《北岸灯具 春季上市》，给我三个方向","exact","北岸灯具 春季上市"],
  ["查找历史案例 样本001","structured","样本001"],
  ["查找本品牌的往期设计案例：样本001，给我三个方向","structured","样本001"],
  ["查找历史案例名为样本001","exact","样本001"],
] as const)("starts with the designer's literal target in %s",async(message,mode,keyword)=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  await createReferenceTool(async()=>{},lookup,message).search(query);
  expect(lookup).toHaveBeenCalledWith(expect.objectContaining({kind:"campaign",mode,query:keyword}));
});

it("uses separate searches for keyword exploration and browsing history",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{},lookup,"参考历史设计案例，给三个方向");
  await tool.search({kind:"campaign",mode:"fuzzy",query:"夏季留白"});
  await createReferenceTool(async()=>{},lookup,"查找历史案例 2025年").search({kind:"campaign",mode:"structured"});
  const longBrief="参考历史案例 "+"需要便于延伸为一系列夏季设计的构图和色彩".repeat(20);
  await createReferenceTool(async()=>{},lookup,longBrief).search({kind:"campaign",mode:"fuzzy",query:"夏季系列"});
  expect(lookup.mock.calls.map(([input])=>input)).toEqual([
    {kind:"campaign",mode:"fuzzy",query:"夏季留白",year:null},
    {kind:"campaign",mode:"structured",query:"",year:2025},
    {kind:"campaign",mode:"fuzzy",query:"夏季系列",year:null},
  ]);
});

it.each([
  "参考历史案例中常见的「留白」构图，给我三个海报方向",
  "参考历史案例中的『留白』",
  "参考历史案例的「包豪斯」风格，给我三个海报方向",
  "参考历史案例 里的『纸张质感』，给我三个海报方向",
  "借鉴“圆形窗口”构图，给我三个海报方向",
  "沿用「向风出发」作为海报文案",
] as const)("keeps an ordinary design instruction open to research in %s",async message=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>exactMatch(q,card,"获准的开放研究结果"));
  const tool=createReferenceTool(async()=>{},lookup,message);
  const exploratory={...history,mode:"fuzzy",query:"暖色 主体偏右"} as const;
  expect(tool.hasTarget).toBe(false);
  expect(await tool.search(exploratory)).toMatchObject({status:"selected"});
  expect(lookup).toHaveBeenCalledWith(exploratory);
  expect(tool.sources?.selected).toEqual(card);
});

it.each([
  ["参考历史活动「北岸夏季上新」的构图，给我三个方向","北岸夏季上新"],
  ["借鉴「留白」构图，再参考历史活动「北岸夏季上新」，给我三个方向","北岸夏季上新"],
  ["参考我们去年做的项目『春日橱窗』，给我几个方向","春日橱窗"],
  ["查找名为「春日橱窗」的历史项目","春日橱窗"],
] as const)("keeps the named campaign binding in %s",async(message,title)=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{},lookup,message);
  expect(tool.hasTarget).toBe(true);
  await tool.search(query);
  expect(lookup).toHaveBeenCalledWith({...history,mode:"exact",query:title});
});

it("keeps a broader result as a candidate even when it is the only result",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>q.query==="夏季"?{
    sources:{...empty(q).sources,candidates:[card],selected:card},
    cards:[{title:"南岸 夏季活动",style:["留白"],date:null}],
  }:empty(q));
  const tool=createReferenceTool(async()=>{},lookup,"参考历史活动《北岸 夏季活动》");
  expect(await tool.search(history)).toMatchObject({status:"empty"});
  expect(await tool.search({...history,mode:"fuzzy"})).toMatchObject({status:"choose",alternative:true});
  expect(tool.sources).toMatchObject({selected:null,alternative:true,candidates:[card]});
  expect(await tool.search({...history,query:"台灯",mode:"fuzzy"})).toMatchObject({status:"empty"});
  expect(tool.sources?.candidates).toEqual([card]);
});

function exactMatch(search:SolReferenceSearch,key:SolReferenceKey,title:string){
  return {sources:{...empty(search).sources,candidates:[key],selected:key},cards:[{title,style:[],date:null}]};
}

function researchCase(key:SolReferenceKey,title:string):SolResearchCase {
  return {key,title,url:"/source",summary:"",industries:[],images:[],sources:[],statements:[],imageCount:0,nextOffset:null};
}

it("finds a newly named case before using earlier references for comparison",async()=>{
  const earlier={...card,id:"earlier"};
  const requested={...card,id:"requested"};
  const previous=exactMatch({...history,query:"案例 A"},earlier,"案例 A").sources;
  const lookup=vi.fn(async(q:SolReferenceSearch)=>exactMatch(q,requested,"案例 B"));
  const read=vi.fn(async(keys:SolReferenceKey[])=>keys.map(key=>researchCase(key,key.id===earlier.id?"案例 A":"案例 B")));
  const tool=createReferenceTool(async()=>{},lookup,"请参考历史项目《案例 B》，给三个设计方向。",{previous,read});
  const earlierRef=referenceHandle(earlier);
  const next={status:"search_required",nextTool:"search_references",query:"案例 B"};
  expect(await tool.read({ref:"selected"})).toMatchObject(next);
  expect(await tool.read({ref:earlierRef})).toMatchObject(next);
  expect(await tool.search({...query,imageRef:earlierRef,imageId:"earlier-image"})).toMatchObject(next);
  expect(tool.sources).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();

  expect(await tool.search(query)).toMatchObject({status:"selected"});
  expect(lookup).toHaveBeenCalledWith({...history,mode:"exact",query:"案例 B"});
  expect(await tool.read({ref:"selected",compareWith:earlierRef})).toMatchObject({
    status:"compared",cases:[{title:"案例 B"},{title:"案例 A"}],
  });
  expect(tool.sources).toMatchObject({selected:requested,consulted:[{key:requested},{key:earlier}]});
});

it.each(["empty","denied"] as const)("keeps earlier cases out of a new target lookup with status %s",async(status)=>{
  const earlier={...card,id:"earlier"};
  const previous={...exactMatch(history,earlier,"案例 A").sources,consulted:[{key:earlier,imageIds:[],claimIds:[]}]};
  const lookup=vi.fn(async(q:SolReferenceSearch)=>{
    if(status==="denied")throw new ApiException(403,"unavailable");
    return empty(q);
  });
  const read=vi.fn(async()=>[researchCase(earlier,"案例 A")]);
  const tool=createReferenceTool(async()=>{},lookup,"参考历史项目《案例 B》",{previous,read});
  expect(await tool.search(query)).toMatchObject({status});
  expect(await tool.read({ref:"selected"})).toMatchObject({status:"unknown_reference"});
  expect(await tool.read({ref:referenceHandle(earlier)})).toMatchObject({status:"unknown_reference"});
  expect(read).not.toHaveBeenCalled();
  expect(tool.sources).toMatchObject({search:{query:"案例 B"},selected:null,candidates:[]});
  expect(tool.sources?.consulted).toBeUndefined();
});

it("reuses the selected reference when an ordinary follow-up does not request a new one",async()=>{
  const previous=exactMatch(history,card,"案例 A").sources;
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{},lookup,"只修改第二个方向，让构图更简洁。",{
    previous,read:async()=>[researchCase(card,"案例 A")],
  });
  expect(await tool.read({ref:"selected"})).toMatchObject({status:"read",cases:[{title:"案例 A"}]});
  expect(tool.sources?.selected).toEqual(card);
  expect(lookup).not.toHaveBeenCalled();
});

it("passes a text-linked image and observation to the read tool and drops a prior match in a new unpinned search",async()=>{
  const key:SolReferenceKey={...card,kind:"inspiration",libraryId:"library"};
  const base=exactMatch(query,key,"案例");
  const match={key,imageId:"detail",observationId:"observation-detail"};
  const read=vi.fn(async()=>[researchCase(key,"案例")]);
  const tool=createReferenceTool(async()=>{},async()=>({
    ...base,sources:{...base.sources,imageMatches:[match]},
  }),"",{read});
  expect(await tool.search(query)).toMatchObject({cards:[{matchedImageId:"detail",imageMatchBasis:"observation_text"}]});
  expect(tool.sources?.imageMatches).toEqual([match]);
  await tool.read({ref:"selected"});
  expect(read).toHaveBeenCalledWith([key],undefined,undefined,undefined,{imageMatches:[match]});

  const nextTurn=createReferenceTool(async()=>{},async()=>base,"",{previous:tool.sources,read});
  expect(await nextTurn.search({...query,query:"案例目录"})).not.toHaveProperty("cards.0.matchedImageId");
  expect(nextTurn.sources?.imageMatches).toBeUndefined();
});

it.each([true,false])("clears an earlier photo pin on a stricter search (case still returned: %s)",async(hasCase)=>{
  const key:SolReferenceKey={...card,kind:"inspiration",libraryId:"library"};
  const base=exactMatch(query,key,"鸵鸟火柴盒");
  const prior={...base.sources,imageMatches:[{key,imageId:"closed",observationId:"closed-note"}]};
  const lookup=vi.fn(async(_q:SolReferenceSearch,_image?:SolImageQuery,details?:readonly string[])=>({
    ...(details && !hasCase ? empty(_q) : {...base,sources:details ? base.sources : prior}),
  }));
  const read=vi.fn(async()=>[researchCase(key,"鸵鸟火柴盒")]);
  const tool=createReferenceTool(async()=>{},lookup,"",{read,previous:prior});
  const input={...query,query:"鸵鸟火柴盒"};
  expect(await tool.search(input)).toMatchObject({cards:[{matchedImageId:"closed"}]});
  const stricter=await tool.search({...input,requiredPhotoDetails:["内槽","红头火柴"]});
  expect(stricter).toMatchObject({
    status:"photo_details_unproven",photoEvidence:"required_details_unverified",cards:hasCase?[{title:"鸵鸟火柴盒",ref:referenceHandle(key)}]:[],
  });
  expect(stricter).not.toHaveProperty("cards.0.matchedImageId");
  expect(lookup).toHaveBeenLastCalledWith(expect.objectContaining({query:input.query}),undefined,["内槽","红头火柴"]);
  expect(tool.sources?.imageMatches).toBeUndefined();
  await tool.read({ref:referenceHandle(key)});
  expect(read).toHaveBeenCalledWith([key],undefined,undefined,undefined);
  const restored=createReferenceTool(async()=>{},lookup,"",{read,previous:tool.sources});
  await restored.read({ref:referenceHandle(key)});
  expect(read).toHaveBeenLastCalledWith([key],undefined,undefined,undefined);
});

it.each(["current","inherited"] as const)("keeps the %s selection and the verified seed when image search returns no match",async(selection)=>{
  const seed:SolReferenceKey={...card,kind:"inspiration",libraryId:"library"};
  const measurements={width:20,height:10,palette:["#657c31"],lightness:Array<number>(9).fill(48)};
  const seedCase={...researchCase(seed,"种子作品"),imageCount:1,images:[{
    imageId:"seed-image",title:"参考图",url:"/image",evidence:[],measurements,
  }]};
  const match=exactMatch(query,seed,seedCase.title);
  const lookup=vi.fn(async(q:SolReferenceSearch,image?:SolImageQuery)=>image?empty(q):match);
  const read=vi.fn(async()=>[seedCase]);
  const tool=createReferenceTool(async()=>{},lookup,"找找类似构图。",{read,
    ...(selection==="inherited" && {previous:match.sources}),
  });
  if(selection==="current")expect(await tool.search(query)).toMatchObject({status:"selected"});
  expect(await tool.search({...query,query:"圆形构图",imageRef:"selected",imageId:"seed-image"})).toMatchObject({
    status:"empty",comparison:"palette_and_lightness_with_text",
  });
  expect(lookup).toHaveBeenLastCalledWith(expect.objectContaining({query:"圆形构图"}),{key:seed,imageId:"seed-image",measurements});
  expect(read).toHaveBeenCalledOnce();
  expect(tool.sources).toMatchObject({selected:seed,consulted:[{key:seed,imageIds:["seed-image"],claimIds:[]}]});
});

it("does not record a seed when its requested image could not be read or measured",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>exactMatch(q,card,"案例 A"));
  const tool=createReferenceTool(async()=>{},lookup,"",{read:async()=>[researchCase(card,"案例 A")]});
  await tool.search(history);
  expect(await tool.search({...query,imageRef:"selected",imageId:"missing-image"})).toMatchObject({status:"image_unavailable"});
  expect(lookup).toHaveBeenCalledOnce();
  expect(tool.sources?.selected).toEqual(card);
  expect(tool.sources?.consulted).toBeUndefined();
});

const imageSeed:SolReferenceKey={...card,kind:"inspiration",libraryId:"library"};
const sourceImage={imageId:"seed-image",title:"参考图",url:"/image",sourceId:"seed-source",evidence:[]};
const sourceEvidence={sourceId:"seed-source",url:"/licensed-source"};
const textImageQuery={...query,query:"蓝底黄色交叉纹样，保留均匀节奏",mode:"fuzzy" as const,imageRef:"selected",imageId:sourceImage.imageId};
const referenceOnlyQuery={...textImageQuery,imageUse:"reference_only" as const};
function seedResearch(overrides:Partial<SolResearchCase>={}):SolResearchCase {
  return {...researchCase(imageSeed,"种子作品"),imageCount:1,images:[sourceImage],sources:[sourceEvidence],...overrides};
}

it("uses a verified, unmeasured seed for text retrieval and labels only the evidence actually used",async()=>{
  const result={...imageSeed,id:"another-case"};
  const previous=exactMatch(query,imageSeed,"种子作品").sources;
  const read=vi.fn(async()=>[seedResearch()]);
  const lookup=vi.fn(async(q:SolReferenceSearch,image?:SolImageQuery)=>({
    ...exactMatch(q,result,"新案例"),imageMatches:image?[{key:result,imageId:"not-a-pixel-match"}]:[],
  }));
  const tool=createReferenceTool(async()=>{},lookup,"",{read,previous});
  for(const bad of [{...query,imageUse:"reference_only"},{...referenceOnlyQuery,imageId:undefined},
    {...referenceOnlyQuery,imageRef:undefined},{...referenceOnlyQuery,query:"  "},{...referenceOnlyQuery,query:"！。"},
    {...referenceOnlyQuery,imageUse:"unknown"}]){
    expect(await tool.search(bad)).toMatchObject({status:"invalid_query"});
  }
  expect(read).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  const reply=await tool.search(referenceOnlyQuery);
  expect(reply).toMatchObject({status:"selected",comparison:"text_with_reference_only",cards:[{ref:referenceHandle(result)}]});
  expect(reply).not.toHaveProperty("cards.0.matchedImageId");
  expect(lookup).toHaveBeenCalledWith({kind:"inspiration",query:textImageQuery.query,mode:"fuzzy",year:null},
    {key:imageSeed,imageId:sourceImage.imageId,use:"reference_only"});
  expect(read).toHaveBeenCalledWith([imageSeed],"",sourceImage.imageId,0,{measurements:false});
  expect(tool.sources?.consulted).toEqual([{key:imageSeed,imageIds:[sourceImage.imageId],claimIds:[]}]);
});

it("deduplicates the old and explicit appearance modes without suppressing a different use of the same seed",async()=>{
  const previous=exactMatch(query,imageSeed,"种子作品").sources;
  const measurements={width:20,height:10,palette:["#657c31"],lightness:Array<number>(9).fill(48)};
  const read=vi.fn(async()=>[seedResearch({images:[{...sourceImage,measurements}]})]);
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{},lookup,"",{read,previous});
  expect(await tool.search(textImageQuery)).toMatchObject({status:"empty",comparison:"palette_and_lightness_with_text"});
  expect(await tool.search({...textImageQuery,imageUse:"appearance"})).toMatchObject({status:"duplicate"});
  expect(await tool.search(referenceOnlyQuery)).toMatchObject({status:"empty",comparison:"text_with_reference_only"});
  expect(await tool.search(referenceOnlyQuery)).toMatchObject({status:"duplicate"});
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenNthCalledWith(1,expect.anything(),{key:imageSeed,imageId:sourceImage.imageId,measurements});
  expect(lookup).toHaveBeenNthCalledWith(2,expect.anything(),{key:imageSeed,imageId:sourceImage.imageId,use:"reference_only"});
});

it("checks required details in the same measured photo and treats a pixel-only match as a lead",async()=>{
  const result={...imageSeed,id:"candidate"};
  const previous=exactMatch(query,imageSeed,"参考图").sources;
  const measured={width:20,height:10,palette:["#657c31"],lightness:Array<number>(9).fill(48)};
  const read=vi.fn(async(keys:SolReferenceKey[])=>keys[0]?.id===imageSeed.id
    ? [seedResearch({images:[{...sourceImage,measurements:measured}]})] : [researchCase(result,"候选案例")]);
  const evidence={key:result,imageId:"view-with-details",observationId:"whole-photo"};
  const lookup=vi.fn(async(q:SolReferenceSearch,_image?:SolImageQuery,details?:readonly string[])=>({
    ...exactMatch(q,result,"候选案例"),
    imageMatches:details?.includes("内槽")?[evidence]:[{key:result,imageId:"similar-colors"}],
  }));
  const tool=createReferenceTool(async()=>{},lookup,"",{read,previous});
  const base={...textImageQuery,imageRef:referenceHandle(imageSeed),imageUse:"appearance" as const};
  expect(await tool.search({...base,requiredPhotoDetails:["内槽","红头火柴"]})).toMatchObject({
    comparison:"palette_and_lightness_with_text",photoEvidence:"observation_terms_present",
    cards:[{matchedImageId:evidence.imageId,imageMatchBasis:"observation_text"}],
  });
  expect(lookup).toHaveBeenLastCalledWith(expect.objectContaining({kind:"inspiration"}),
    {key:imageSeed,imageId:sourceImage.imageId,measurements:measured},["内槽","红头火柴"]);
  await tool.read({ref:referenceHandle(result)});
  expect(read).toHaveBeenLastCalledWith([result],undefined,undefined,undefined,{imageMatches:[evidence]});
  const emptyDetails=await tool.search({...base,requiredPhotoDetails:["未收录的细节"]});
  expect(emptyDetails).toMatchObject({status:"photo_details_unproven",photoEvidence:"required_details_unverified"});
  expect(emptyDetails).not.toHaveProperty("cards.0.matchedImageId");
  expect(tool.sources?.imageMatches).toBeUndefined();
});

it.each([
  seedResearch({sources:[]}),
  seedResearch({key:{...imageSeed,version:"b".repeat(64)}}),
])("requires the exact seed revision and its linked source before looking up text matches",async(returned)=>{
  const previous=exactMatch(query,imageSeed,"种子作品").sources;
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{},lookup,"",{read:async()=>[returned],previous});
  expect(await tool.search(referenceOnlyQuery)).toMatchObject({status:"image_unavailable"});
  expect(lookup).not.toHaveBeenCalled();
  expect(tool.sources?.consulted).toBeUndefined();
});

it.each([
  {error:new SolReferenceImageUnavailable(),status:"image_unavailable",keepsSelection:false},
  {error:new ApiException(409,"candidate changed"),status:"unavailable",keepsSelection:true},
  {error:new ApiException(503,"lookup temporarily unavailable"),status:"unavailable",keepsSelection:true},
])("discards a freshly read seed when the candidate lookup returns $status",async({error,status,keepsSelection})=>{
  const previous=exactMatch(query,imageSeed,"种子作品").sources;
  const read=vi.fn(async()=>[seedResearch()]);
  const lookup=vi.fn(async()=>{throw error;});
  const tool=createReferenceTool(async()=>{},lookup,"",{read,previous});
  expect(await tool.search(referenceOnlyQuery)).toMatchObject({status});
  expect(read).toHaveBeenCalledOnce();
  expect(lookup).toHaveBeenCalledOnce();
  expect(tool.sources?.consulted).toBeUndefined();
  expect(tool.sources?.selected).toEqual(keepsSelection?imageSeed:null);
});
