import { describe, expect, it } from "vitest";
import { SolDesignPlan, SolPosterChoices, SolPosterConfirm, SolPosterInput, SolPosterModelInput } from "../src/sol-poster-brief";

const request = {mutationId:"11111111-1111-4111-8111-111111111111",contextRevision:0,documentRevision:1,
  target:{shapeId:"shape:test",assetSha256:"a".repeat(64)}};
const direction={appearance:"轮廓留白",scene:"纯色摄影背景",detail:"引线标注"};

describe("poster conversation input",()=>{
  it("accepts only a saved brief and the selected canvas version for approval",()=>{
    const confirmation={action:"confirm-appearance",briefId:"spb_"+"a".repeat(64),target:request.target,
      documentRevision:2,contextRevision:0};
    expect(SolPosterConfirm.parse(confirmation)).toEqual(confirmation);
    for (const extra of [{prompt:"other"},{assetId:"another"},{copies:3},{mutationId:request.mutationId}])
      expect(SolPosterConfirm.safeParse({...confirmation,...extra}).success).toBe(false);
  });
  it("reads pre-session requests and accepts explicit composition choices",()=>{
    expect(SolPosterInput.parse(request)).toEqual(request);
    expect(SolPosterInput.parse({...request,conversation:{message:"沿用构图",direction}}).conversation?.direction).toEqual(direction);
  });
  it("requires explicit review of the two archived images and accepts only a Sol edit receipt",()=>{
    const comparison = {message:"对照修改前后", compareEditFor:"spb_"+"a".repeat(64), access:"review", inspectImage:true};
    expect(SolPosterInput.parse({...request,conversation:comparison}).conversation).toEqual(comparison);
    for (const change of [{inspectImage:undefined},{access:"prepare-edit"},{access:"suggest"},
      {compareEditFor:"asset-somewhere-else"},{sourceUrl:"https://example.invalid/another.png"}]) {
      expect(SolPosterInput.safeParse({...request,conversation:{...comparison,...change}}).success).toBe(false);
    }
    const single = {message:"只看看这张",access:"review",inspectImage:true};
    expect(SolPosterInput.parse({...request,conversation:single}).conversation).toEqual(single);
  });
  it("separates portable design choices from product facts and runtime identity",()=>{
    for(const conversation of [{message:"继续",direction:{...direction,approvedCopy:"old product"}},
      {message:"继续",sessionId:"client supplied"}, {message:"继续",parentId:"foreign"}]){
      expect(SolPosterInput.safeParse({...request,conversation}).success).toBe(false);
    }
  });
  it("accepts new compositions and bounds each one on both input and receipt",()=>{
    const choices={appearance:"用重复的影子引导视线",scene:"街窗的三重倒影",detail:"切片式排布让材质过渡可见"};
    expect(SolPosterInput.parse({...request,conversation:{message:"沿用刚才的设计",direction:choices}}).conversation?.direction).toEqual(choices);
    expect(SolPosterChoices.parse({...choices,appearance:" "+choices.appearance+" "})).toEqual(choices);
    for(const invalid of ["  ","🎨".repeat(241)])expect(SolPosterChoices.safeParse({...choices,scene:invalid}).success).toBe(false);
    const item={title:"双重反照",direction:choices.scene,ratio:"4:5"};
    for(const scene of [undefined,"玻璃中的街景"])expect(SolDesignPlan.safeParse({items:[{...item,scene}]}).success).toBe(true);
    expect(SolDesignPlan.safeParse({items:[{...item,ratio:"2:7"}]}).success).toBe(false);
  });
  it("keeps old unlabelled snapshots readable and requires one genuine strength per confirmed rule",()=>{
    const facts={product:"钢笔",brand:"文具",goal:"",audience:"",visualRequirements:"",approvedCopy:"",rules:["盖顶不可变形","偏好明亮氛围"]};
    expect(SolPosterModelInput.parse(facts)).toEqual(facts);
    expect(SolPosterModelInput.parse({...facts,ruleStrengths:["FORBIDDEN","WEAK"]}).ruleStrengths).toEqual(["FORBIDDEN","WEAK"]);
    for(const invalid of [["WEAK"],["REQUIRED","WEAK"]])expect(SolPosterModelInput.safeParse({...facts,ruleStrengths:invalid}).success).toBe(false);
  });
});
