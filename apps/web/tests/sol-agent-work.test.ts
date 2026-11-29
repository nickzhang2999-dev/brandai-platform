import { describe, expect, it } from "vitest";
import { posterFollowUp, posterTaskLabel } from "../src/components/owned-canvas/sol-poster-work";
import { SOL_QUEUED_IMAGE_CANCELLED } from "@brandai/contracts";
import type { GenerationTask } from "../src/components/owned-canvas/owned-editor-api";

describe("Sol poster follow-up", () => {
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
