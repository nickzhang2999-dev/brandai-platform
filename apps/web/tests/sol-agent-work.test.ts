import { describe, expect, it } from "vitest";
import { designDeliveryEdit, posterFollowUp, posterTaskLabel } from "../src/components/owned-canvas/sol-poster-work";
import { SOL_QUEUED_IMAGE_CANCELLED } from "@brandai/contracts";
import type { GenerationTask } from "../src/components/owned-canvas/owned-editor-api";

describe("Sol poster follow-up", () => {
  it("binds an explicit format to its delivered request and asks for a choice when ambiguous",()=>{
    const formats=[{ratio:"16:9"},{ratio:"4:5"}], ids=["landscape","portrait"];
    expect(designDeliveryEdit("只改横版，把背景改暖",formats,ids)).toEqual({kind:"edit-delivery",requestId:"landscape"});
    expect(designDeliveryEdit("请只修改竖版标题",formats,ids)).toEqual({kind:"edit-delivery",requestId:"portrait"});
    expect(designDeliveryEdit("只改横版",[{ratio:"16:9"},{ratio:"4:3"}],ids)).toEqual({kind:"choose-delivery"});
    expect(designDeliveryEdit("只改横版和竖版",formats,ids)).toEqual({kind:"choose-delivery"});
    expect(designDeliveryEdit("只改方图",formats,ids)).toEqual({kind:"choose-delivery"});
    expect(designDeliveryEdit("只改横版",formats,[])).toEqual({kind:"choose-delivery"});
    expect(designDeliveryEdit("先看看横版有什么能改",formats,ids)).toBeNull();
  });
  it("resolves the named format across edit and preserve clauses",()=>{
    const formats=[{ratio:"1:1"},{ratio:"16:9"},{ratio:"4:5"}], ids=["square","landscape","portrait"];
    for (const [request,expected] of [
      ["方稿别动，只改横稿墙色","landscape"],["只改横图墙色，竖稿保持原样","landscape"],
      ["方稿和竖图都别动，只改横稿","landscape"],["只改横稿墙色，其他图都别动","landscape"],
      ["只改方稿","square"],["只改方图的文案","square"],["请只修改竖稿标题","portrait"],["只改竖图","portrait"],
    ] as const) expect(designDeliveryEdit(request,formats,ids)).toEqual({kind:"edit-delivery",requestId:expected});
    for (const request of ["只改横稿和方稿","方稿标题改短，只改横图墙色","只改横稿墙色，横版别动",
      "只改横图墙色，另一张加字","只改横稿和这张","只改横稿墙色，再把标题换掉"]) {
      expect(designDeliveryEdit(request,formats,ids)).toEqual({kind:"choose-delivery"});
    }
    expect(designDeliveryEdit("只改横稿",[{ratio:"16:9"},{ratio:"4:3"}],ids.slice(0,2))).toEqual({kind:"choose-delivery"});
    for (const request of ["只改横向渐变","只改标题横排","只改横幅装饰"]) expect(designDeliveryEdit(request,formats,ids)).toBeNull();
  });
  const drafts=[{ratio:"1:1"},{ratio:"1:1"}], deliveries=["first","second"];
  it.each([
    "这两张里改第二张，把背景改暖",
    "第一张保持原样，只把第 ２ 幅图的背景调暖",
    "请把第2张图片的背景改暖，第一张不要动",
    "改第二张的背景，其他稿都不变",
  ])("prepares the second planned result for %s", prompt=>{
    expect(designDeliveryEdit(prompt,drafts,deliveries)).toEqual({kind:"edit-delivery",requestId:"second"});
  });
  it.each([
    "第一张和第二张都调亮",
    "改第二张，第二张不要动",
    "不要改第二张",
    "我不想改第二张",
    "把第三张改暖",
  ])("asks for an exact version without guessing for %s", prompt=>{
    expect(designDeliveryEdit(prompt,drafts,deliveries)).toEqual({kind:"choose-delivery"});
  });
  it("does not turn an unproduced draft, a writing change or a review into an image edit",()=>{
    expect(designDeliveryEdit("把第二张背景改暖",drafts,["first"])).toEqual({kind:"choose-delivery"});
    expect(designDeliveryEdit("把第二张背景改暖",[],[])).toEqual({kind:"choose-delivery"});
    expect(designDeliveryEdit("只改第二个创意方向",drafts,deliveries)).toBeNull();
    expect(designDeliveryEdit("只改第二个创意方向，第一张和第二张保持原样",drafts,deliveries)).toBeNull();
    expect(designDeliveryEdit("看看第二张要不要改",drafts,deliveries)).toBeNull();
    expect(designDeliveryEdit("你觉得第二张哪里需要改？",drafts,deliveries)).toBeNull();
  });
  it.each([
    ["把第二张的墙色调暖，保留标题", {kind:"edit",role:"scene"}],
    ["修改卖点图的文字", {kind:"edit",role:"detail"}],
    ["不要改第二张", {kind:"clarify"}],
    ["第一张和场景图都换成黄色", {kind:"clarify"}],
    ["把这张改暗一点", {kind:"clarify"}],
    ["改方案，第二张换陈列台", {kind:"plan"}],
    ["撤回方案", {kind:"stop"}],
    ["查看进度", {kind:"status"}],
  ])("routes %s", (prompt, action) => expect(posterFollowUp(prompt as string)).toEqual(action));
  it("distinguishes archive, cancellation and an unknown provider receipt", () => {
    const label=(status:string,error:string|null,resultState:string)=>posterTaskLabel({status,error,resultState,results:[]} as unknown as GenerationTask);
    expect(label("FAILED",SOL_QUEUED_IMAGE_CANCELLED,"NOT_REQUESTED")).toBe("已取消");
    expect(label("FAILED","生成任务超时，结果未确认；系统不会自动再次调用生成服务。","NOT_REQUESTED")).toBe("结果待核对");
    expect(label("SUCCEEDED",null,"RUNNING")).toBe("等待归档");
    expect(label("SUCCEEDED",null,"FAILED")).toBe("归档待处理");
    expect(posterTaskLabel()).toBe("待查询");
  });
});
