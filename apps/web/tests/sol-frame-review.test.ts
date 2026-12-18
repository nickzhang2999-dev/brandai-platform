import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { ComplianceCheckRequest, VisualFidelityReport } from "@brandai/contracts";
import { SolCanvasTaskView, SolReview } from "@brandai/contracts";
import { frameReviewForDisplay } from "../src/components/owned-canvas/SolFrameReview";
import { encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { selectOwnedExportScene } from "../src/lib/owned-canvas-export";
import { emptyOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { composeMaster } from "../src/lib/owned-master";
import { inspectSavedCanvas } from "../src/lib/sol-canvas-vision";
import { canvasReviewFinding, measureFrameRows } from "../src/lib/sol-frame-review";
import { newSolVisualExecution, type SolVisualExecution } from "../src/lib/sol-visual-receipt";

const f = vi.hoisted(() => ({ read: vi.fn(), inspect: vi.fn() }));
vi.mock("../src/auth", () => ({ auth: vi.fn() }));
vi.mock("../src/lib/editor-documents", () => ({ readEditorDocument: f.read }));
vi.mock("../src/lib/sol-visual-inspection", () => ({ runSolVisualInspection: f.inspect }));
vi.mock("../src/lib/sol-pilot-binding", () => ({ pilotVisionModel: async () => ({}) }));
vi.mock("../src/lib/rules", () => ({ getConfirmedRules: async () => [] }));
vi.mock("../src/lib/compliance", () => ({ loadTermLib: async () => [] }));
vi.mock("../src/lib/sol-decomposition-target", () => ({}));
vi.mock("../src/lib/studio-brand-materials", () => ({}));
vi.mock("@brandai/db", async load => ({ ...await load<object>(), prisma: { user: { findUnique: async () => ({ isActive:true }) } } }));

const frame: OwnedCanvasItem = { id: "shape:frame", kind: "frame", x: 400, y: 60, w: 720, h: 350, rotation: 0, opacity: 1 };
const copy: OwnedCanvasItem = { ...frame, id:"shape:label", frameId:frame.id, kind:"text", text:"私人文案", x:520, y:130, w:250, h:32 };
const line: OwnedCanvasItem = { ...copy, id:"shape:rule", kind:"shape", shape:"rect", x:450, y:146, w:50, h:2, stroke:"none", text:undefined };
const doc = (...items:OwnedCanvasItem[]) => ({...emptyOwnedDocument(),items});
const measure = (...items:OwnedCanvasItem[]) => measureFrameRows(selectOwnedExportScene(doc(...items),{frameId:frame.id}));
const finding = { id:"review", objectRegion:"左侧眉题", status:"pass" as const,
  observation:"左侧有装饰线，提手数量不确定。", evidence:"线段与文字形成一组。" };
const report:VisualFidelityReport = { revision:"visual-fidelity-guard/1",inputSha256:"1".repeat(64),outputSha256:"2".repeat(64),
  checkPerformed:true, overall:"not_applicable", warnings:[], checks:[finding] };

it("measures the actual editorial master without sending copy, URLs, IDs or unrelated frames", () => {
  const image:OwnedCanvasItem = { ...frame,id:"shape:product",kind:"image",url:"/api/workspaces/ws/assets/product/raw",
    assetId:"product",assetSha256:"a".repeat(64) };
  const master = composeMaster(doc(image),image.id,"editorial",
    {kicker:"PRIVATE",title:"轻装去远方",subtitle:"新系列",style:"forest"},"ws",text=>text.length*20);
  const scene = selectOwnedExportScene(master.doc,{frameId:master.frameId});
  const rows = measureFrameRows(scene);
  expect(rows).toHaveLength(4);
  expect(rows[1]).toContain("同排横线 x=56–114，间距 20 px");
  expect(rows[2]).toContain("文字框 (56,");
  expect(rows.join("")).not.toMatch(/shape:|PRIVATE|轻装|系列|\/api\//u);
  expect(measureFrameRows(selectOwnedExportScene(master.doc))).toEqual([]);
});

it("uses frame-local coordinates, respects clipping, ancestor visibility, alpha, line endpoints and bounds", () => {
  const rows = measure(frame,copy,line);
  expect(rows[1]).toContain("间距 20 px");
  expect(measure(frame,copy,{...line,shape:"line",points:[{x:49,y:1},{x:1,y:1}],stroke:"#111111",strokeWidth:2})).toEqual(rows);
  const turn = (item:OwnedCanvasItem) => ({...item,x:frame.x-(item.y-frame.y),y:frame.y+(item.x-frame.x),rotation:Math.PI/2});
  expect(measure(turn(frame),turn(copy),turn(line))).toEqual(rows);
  for (const skip of [{hidden:true},{opacity:0},{fill:"#fff0"},{x:390},{rotation:0.4}]) {
    expect(measure(frame,{...copy,...skip},line)).toEqual([]);
    expect(measure(frame,copy,{...line,...skip}).join("")).not.toContain("同排横线");
  }
  const hidden={...frame,frameId:frame.id,id:"shape:inner",hidden:true};
  const sibling={...frame,id:"shape:sibling"};
  expect(measure(frame,hidden,sibling,{...copy,frameId:hidden.id},{...copy,frameId:sibling.id,id:"shape:other"})).toEqual([]);
  const cover={...line,id:"shape:cover",x:440,y:100,w:400,h:150,fill:"#ffffff"};
  expect(measure(frame,copy,line,cover)).toEqual([]);
  expect(measure(frame,cover,copy,line)).toEqual(rows);
  expect(measure(frame,copy,line,{...cover,opacity:0.5})).toEqual(rows);
  expect(measure(frame,...Array.from({length:18},(_,i)=>({...copy,id:"shape:text"+i,y:100+i*5})))).toHaveLength(5);
});

it("ignores empty verdicts without discarding an observation with one uncertain detail", () => {
  expect(canvasReviewFinding(report)).toEqual(finding);
  expect(canvasReviewFinding({...report,checks:[{...finding,status:"fail"}]})?.status).toBe("fail");
  for(const check of [{...finding,status:"unknown" as const},{...finding,objectRegion:"看不清"},
    {...finding,observation:"无法辨认。",evidence:"无法确认"}]){
    expect(canvasReviewFinding({...report,checks:[check]})).toBeUndefined();
  }
  expect(canvasReviewFinding({...report,overall:"unknown"})).toBeUndefined();
});

it("binds the geometry to one actual saved render and separates it from later layouts and failed receipts", async () => {
  const saved={canvas:await encodeOwnedCanvas(doc(frame,copy,line)),revision:4,checksum:"one",readOnly:false};
  f.read.mockResolvedValue(saved);
  const id="sco_"+"1".repeat(64);
  const pilot={workspaceId:"ws",projectId:"project",userId:"user",bindingId:"fixture"};
  const inspect = () => inspectSavedCanvas("ws","project","user",{revision:4,inspect:{scope:"rendered_frame",frameId:frame.id},
    question:"检查布局"},new AbortController().signal,pilot,newSolVisualExecution(id,"canvas"));
  f.inspect.mockImplementation(async (request:ComplianceCheckRequest,_signal:unknown,_pilot:unknown,execution:SolVisualExecution)=>{
    await execution.record({serviceDispatch:"attempted"});
    await execution.providerEvidence({requestId:execution.current.requestId,dispatch:"attempted"});
    const plan=request.visualFidelityPlan!;
    const bytes=Buffer.from(request.imageUrl!.split(",")[1]!,"base64");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(request.outputSha256);
    expect(plan.constraints[0]?.attribute).toContain("间距 20 px");
    expect(JSON.stringify(plan)).not.toMatch(/私人文案|shape:/u);
    expect(request.providerRetryPolicy).toBe("never");
    return {report:{visualFidelityReport:{...report,inputSha256:plan.inputSha256,outputSha256:request.outputSha256}}};
  });
  const { receipt, ...visual }=await inspect();
  expect(receipt).toMatchObject({state:"valid",scope:"rendered_frame",inputSha256:visual.renderSha256});
  expect(visual.evidence[0]).toContain("装饰线");
  expect(visual.evidence.slice(1)).toEqual(measure(frame,copy,line));
  expect(SolReview.shape.evidence.safeParse(visual.evidence).success).toBe(true);
  const row=SolCanvasTaskView.parse({id,revision:4,status:"SUCCEEDED",error:null,visual,visualReceipt:receipt});
  expect(frameReviewForDisplay(row,doc(frame,copy,line),4)?.state).toBe("current");
  const revised=doc(frame,{...copy,x:450},line);
  expect(frameReviewForDisplay(row,revised,4)?.state).toBe("unverified");
  const comparison=frameReviewForDisplay(row,revised,5);
  expect(comparison?.state==="changed" && comparison.after.join("")).toContain("文字框相交");
  expect(frameReviewForDisplay(row,doc({...frame,hidden:true},copy,line),5)?.state).toBe("history");
  expect(frameReviewForDisplay(row,doc({...frame,id:"shape:other"}),5)?.state).toBe("history");
  for(const override of [{revision:3},{renderSha256:"d".repeat(64)},{width:0}])
    expect(frameReviewForDisplay({...row,visual:{...visual,...override}},revised,5)?.state).toBe("unverified");
  expect(frameReviewForDisplay({...row,visualReceipt:{...receipt,provider:undefined}},revised,5)?.state).toBe("unverified");
  expect(frameReviewForDisplay({...row,visualReceipt:{...receipt,requestId:"svi_"+"a".repeat(32)}},revised,5)?.state).toBe("unverified");
  expect(f.inspect).toHaveBeenCalledTimes(1);
  f.inspect.mockImplementationOnce(async()=>{
    f.read.mockResolvedValue({...saved,checksum:"changed"});
    return {report:{visualFidelityReport:null}};
  });
  await expect(inspect()).rejects.toMatchObject({status:409});
});
