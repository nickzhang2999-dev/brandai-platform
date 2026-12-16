import { expect, it } from "vitest";
import { SolCanvasTaskRequest, SolStoredCanvasTaskRequest } from "../src/sol-canvas";

const frameId = "shape:one";
const request = { action:"plan-objects", revision:4, mutationId:"11111111-1111-4111-8111-111111111111",
  selectedIds:[frameId], message:"核对标题" };

it("requires explicit visual scope and binds a frame to the single selection", () => {
  const frame = {scope:"rendered_frame", frameId};
  expect(SolCanvasTaskRequest.parse({...request, inspect:frame}).inspect).toEqual(frame);
  const canvas = {scope:"rendered_canvas"};
  const review = {...request, inspect:frame, reviewOnly:true};
  expect(SolCanvasTaskRequest.parse(review)).toEqual(review);
  for (const override of [{reviewOnly:false}, {inspect:undefined}, {inspect:canvas}, {inspect:{frameId}},
    {selectedIds:["shape:other"]}, {parentTaskId:"sco_"+"a".repeat(64)}, {constraints:{onlyTargets:true}}]) {
    expect(SolStoredCanvasTaskRequest.safeParse({...review, ...override}).success).toBe(false);
  }
  expect(SolCanvasTaskRequest.parse({...request, selectedIds:[], inspect:canvas}).inspect).toEqual(canvas);
  expect(SolCanvasTaskRequest.parse(request).inspect).toBeUndefined();
  for (const inspect of [{}, {frameId}, {scope:"rendered_frame"}, {...canvas, frameId}, {...frame, frameId:"shape:other"}]) {
    expect(SolCanvasTaskRequest.safeParse({...request, inspect}).success).toBe(false);
  }
  expect(SolCanvasTaskRequest.safeParse({...request, selectedIds:[frameId,"shape:two"], inspect:frame}).success).toBe(false);
});

it("reads historical inspection shapes without upgrading them to execution consent", () => {
  for (const inspect of [{}, {frameId}]) {
    const saved = SolStoredCanvasTaskRequest.parse({...request, inspect});
    expect(saved.inspect).toEqual(inspect);
    expect(SolCanvasTaskRequest.safeParse(saved).success).toBe(false);
  }
});
