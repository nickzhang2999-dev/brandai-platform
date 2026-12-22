import { describe, expect, it } from "vitest";
import { AiFailureResponse } from "../../../packages/contracts/src/ai-failure";
import { AiServiceFailure, readAiFailure } from "../src/lib/ai-failure";

const envelope = { schemaVersion: 1, error: { code: "PROVIDER_RATE_LIMITED", stage: "provider", upstreamStatus: 429 } };
describe("bounded safe AI failure transport", () => {
  it("allows only bounded dimensions attached to size failures", async()=>{
    const editSize={inputWidth:720,inputHeight:720,requestedWidth:816,requestedHeight:816,returnedWidth:600,returnedHeight:600};
    const error={code:"PROVIDER_INVALID_RESPONSE",stage:"response",upstreamStatus:null,imageIssue:"EDIT_RESOLUTION",editSize};
    const result=await readAiFailure(Response.json({schemaVersion:1,error},{status:502}));
    expect(result.message).toContain("收到 600×600");
    for(const invalid of [{...error,imageIssue:"EDIT_IMAGE"},{...error,imageIssue:undefined},{...error,editSize:null},
      ...[{requestedWidth:5000},{returnedWidth:0},{inputWidth:"720"},{returnedHeight:1.5},{message:"raw"}].map(patch=>({...error,editSize:{...editSize,...patch}}))])
      expect(AiFailureResponse.safeParse({schemaVersion:1,error:invalid}).success).toBe(false);
  });
  it.each([
    ["EDIT_PAYLOAD","无法读取"],["EDIT_REMOTE_ONLY","外部链接"],["EDIT_IMAGE","PNG"],
    ["EDIT_ASPECT","宽高比"],["EDIT_RESOLUTION","分辨率"],["EDIT_NO_CHANGE","没有可见变化"],
  ])("identifies %s without disclosing the provider response or asking for resubmission",async(imageIssue,hint)=>{
    const error={code:"PROVIDER_INVALID_RESPONSE",stage:"response",upstreamStatus:null,imageIssue};
    const result=await readAiFailure(Response.json({schemaVersion:1,error},{status:502}));
    expect(result).toBeInstanceOf(AiServiceFailure);
    expect(result.message).toContain(hint);
    expect(result.message).toContain("未替换原图");
    expect(result.message).toContain("不会自动重发");
    expect(new AiServiceFailure((result as AiServiceFailure).info).message).toBe(result.message);
  });
  it("preserves model throttling through an internal 502 without exposing provider text", async () => {
    const result = await readAiFailure(Response.json(envelope, { status: 502 }));
    expect(result).toBeInstanceOf(AiServiceFailure);
    expect(result.message).toContain("限制请求");
    expect((result as AiServiceFailure).info.upstreamStatus).toBe(429);
  });
  it("separates supplier quota from the user's image count without suggesting another POST", async () => {
    const error = { ...envelope.error, code: "PROVIDER_QUOTA_EXHAUSTED" };
    const result = await readAiFailure(Response.json({ schemaVersion: 1, error }, { status: 502 }));
    expect(result).toBeInstanceOf(AiServiceFailure);
    expect(result.message).toContain("模型供应商");
    expect(result.message).toContain("上游余额");
    expect(result.message).not.toMatch(/稍后再试|重新提交/);
  });
  it.each([
    { ...envelope, private: "secret" },
    { ...envelope, error: { ...envelope.error, imageIssue: "EDIT_ASPECT" } },
    { ...envelope, error: { code:"PROVIDER_INVALID_RESPONSE",stage:"response",upstreamStatus:null,imageIssue:"private-content" } },
    { ...envelope, error: { ...envelope.error, detail: "private-token" } },
    { ...envelope, error: { ...envelope.error, code: "private-error" } },
    { ...envelope, error: { ...envelope.error, upstreamStatus: "429" } },
    { ...envelope, schemaVersion: 2 },
  ])("rejects noncanonical error data and uses safe fallback", async value => {
    expect(AiFailureResponse.safeParse(value).success).toBe(false);
    const error = await readAiFailure(Response.json(value, { status: 502 }));
    expect(error).not.toBeInstanceOf(AiServiceFailure);
    expect(error.message).toBe("图片服务请求失败（HTTP 502），请稍后重试或联系管理员。");
  });
  it("cancels oversized error streams", async () => {
    let cancelled = false;
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("private".repeat(1000))); }, cancel() { cancelled = true; } });
    const error = await readAiFailure(new Response(stream, { status: 502 }));
    expect(cancelled).toBe(true); expect(error.message).not.toContain("private");
  });
  it("bounds stalled error streams even when the parent has no deadline", async () => {
    let cancelled = false;
    const stream = new ReadableStream({ cancel() { cancelled = true; } });
    const started = Date.now();
    const error = await readAiFailure(new Response(stream, { status: 502 }));
    expect(cancelled).toBe(true); expect(Date.now() - started).toBeLessThan(3000);
    expect(error.message).toContain("HTTP 502");
  });
});
