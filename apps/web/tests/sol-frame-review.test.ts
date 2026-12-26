import { createHash } from "node:crypto";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import type { ComplianceCheckRequest, VisualFidelityCheck, VisualFidelityReport } from "@brandai/contracts";
import { SolCanvasTaskView, SolReview } from "@brandai/contracts";
import { frameReviewForDisplay } from "../src/components/owned-canvas/SolFrameReview";
import { reviewRepairs } from "../src/components/owned-canvas/SolReviewRepair";
import { encodeOwnedCanvas } from "../src/lib/owned-canvas-codec";
import { selectOwnedExportScene } from "../src/lib/owned-canvas-export";
import { emptyOwnedDocument, type OwnedCanvasItem } from "../src/lib/owned-canvas-model";
import { composeMaster } from "../src/lib/owned-master";
import { inspectSavedCanvas } from "../src/lib/sol-canvas-vision";
import { canvasRepairTargets, canvasReviewEvidence, canvasStructureChecks, guardCanvasRecommendation } from "../src/lib/sol-canvas-fidelity";
import { defectPixels } from "../src/lib/sol-defect-box";
import { canvasReviewFinding, measureFrameRows } from "../src/lib/sol-frame-review";
import { newSolVisualExecution, type SolVisualExecution } from "../src/lib/sol-visual-receipt";

const f = vi.hoisted(() => ({ read: vi.fn(), inspect: vi.fn(), material: vi.fn() }));
vi.mock("../src/auth", () => ({ auth: vi.fn() }));
vi.mock("../src/lib/editor-documents", () => ({ readEditorDocument: f.read }));
vi.mock("../src/lib/sol-visual-inspection", () => ({ runSolVisualInspection: f.inspect }));
vi.mock("../src/lib/sol-pilot-binding", () => ({ pilotVisionModel: async () => ({}) }));
vi.mock("../src/lib/rules", () => ({ getConfirmedRules: async () => [] }));
vi.mock("../src/lib/compliance", () => ({ loadTermLib: async () => [] }));
vi.mock("../src/lib/sol-decomposition-target", () => ({ isSolDecompositionItem: () => false }));
vi.mock("../src/lib/studio-brand-materials", () => ({ requireTrustedStudioBrandProjectMaterial: f.material }));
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

// Synthetic rasters exercise the actual saved-document, clipping and single-render path.
// The fixed checks verify response handling only, not a provider's ability to see a defect.
const square = { ...frame, id:"shape:square", x:0, y:0, w:300, h:300 };
const wide = { ...square, id:"shape:wide", x:320, w:480 };
const card = { ...square, id:"shape:card", x:820, w:160 };
const overview:VisualFidelityCheck = { ...finding, objectRegion:"上方标题", observation:"上方文字清晰。", evidence:"字形与底色对比明显。" };
const first:VisualFidelityCheck = { id:"structure-1", status:"pass", objectRegion:"左侧方稿顶部",
  observation:"两条提手分别连接两侧，未见额外挂件或遮挡。", evidence:"右侧参照区也有两条，左右接点可见。" };
const second:VisualFidelityCheck = { id:"structure-2", status:"fail", objectRegion:"中间横稿下沿",
  observation:"两条提手以外还有一条下垂带，接在侧面。", evidence:"右侧参照区仅有两条，侧面轮廓连续且无遮挡。" };
async function inspectPosters(checks:VisualFidelityCheck[], frameId?:string, override:Partial<VisualFidelityReport>={}, overlays:OwnedCanvasItem[]=[]) {
  f.material.mockReset();
  f.inspect.mockReset();
  const objects:OwnedCanvasItem[] = [];
  const materials = new Map();
  for (const [i,box] of [square,wide,card].entries()) {
    const assetId="private-asset-"+i;
    const bytes=await sharp({create:{width:box.w,height:box.h,channels:3,background:["#001133","#000044","#eeeeee"][i]!}}).png().toBuffer();
    materials.set(assetId,{imageUrl:"data:image/png;base64,"+bytes.toString("base64"),generationVersionId:i<2?"version-"+i:null});
    objects.push(box,{...box,kind:"image",id:"shape:photo"+i,frameId:box.id,url:"/api/workspaces/ws/assets/"+assetId+"/raw",
      assetId,assetSha256:createHash("sha256").update(bytes).digest("hex")});
  }
  f.material.mockImplementation(async(_db,ws,project,id)=>{
    expect([ws,project]).toEqual(["ws","project"]);
    return materials.get(id);
  });
  f.read.mockResolvedValue({canvas:await encodeOwnedCanvas(doc(...objects,...overlays)),revision:7,checksum:"same",readOnly:false});
  f.inspect.mockImplementation(async(request:ComplianceCheckRequest,_signal,_pilot,execution:SolVisualExecution)=>{
    await execution.record({serviceDispatch:"attempted"});
    await execution.providerEvidence({requestId:execution.current.requestId,dispatch:"attempted"});
    return {report:{visualFidelityReport:{...report,inputSha256:request.visualFidelityPlan!.inputSha256,outputSha256:request.outputSha256,
      overall:"pass",checks,...override}}};
  });
  const result=await inspectSavedCanvas("ws","project","user",{revision:7,question:"这组设计怎么样？",
    inspect:frameId ? {scope:"rendered_frame",frameId} : {scope:"rendered_canvas"}},new AbortController().signal,
    {workspaceId:"ws",projectId:"project",userId:"user",bindingId:"fixture"},newSolVisualExecution("sco_"+"1".repeat(64),"canvas"));
  expect(f.inspect).toHaveBeenCalledTimes(1);
  const request=f.inspect.mock.calls[0]![0] as ComplianceCheckRequest;
  expect(request.referenceImages).toEqual([]);
  expect(request.fidelitySourceImages).toBeUndefined();
  expect(request.providerRetryPolicy).toBe("never");
  expect(JSON.stringify(request.visualFidelityPlan)).not.toMatch(/private-asset|shape:|\/api\/|version-|提手|提带|下垂带|帆布袋/u);
  return {...result,plan:request.visualFidelityPlan!};
}

it("links a sorted finding to its checked draft and drops all actions on stale or unverified canvas data", async()=>{
  const defectBox:[number,number,number,number]=[60,150,230,770];
  const {receipt,plan, ...visual}=await inspectPosters([overview,{...second,defectBox},first]);
  expect(visual.evidence[0]).toMatch(/^可见结构有差异 · 图区 2/);
  expect(visual.repairTargets).toEqual([{area:2,shapeId:"shape:photo1",assetSha256:expect.any(String),defectBox}]);
  const target=visual.repairTargets![0]!;
  const item:OwnedCanvasItem={...wide,id:target.shapeId,kind:"image",assetId:"private-asset-1",assetSha256:target.assetSha256,frameId:wide.id};
  const row=SolCanvasTaskView.parse({id:"sco_"+"1".repeat(64),status:"SUCCEEDED",error:null,revision:7,visual,visualReceipt:receipt});
  const current=doc(wide,item);
  expect(reviewRepairs(row,current,7)[0]).toMatchObject({target,origin:{area:2,revision:7,taskId:row.id}});
  expect(reviewRepairs(row,current,8)).toEqual([]);
  expect(reviewRepairs({...row,visualReceipt:{...receipt,state:"unknown"}},current,7)).toEqual([]);
  expect(reviewRepairs({...row,visual:{...visual,repairTargets:undefined}},current,7)).toEqual([]);
  for(const change of [{hidden:true},{locked:true},{rotation:0.2},{assetSha256:"9".repeat(64)}])
    expect(reviewRepairs(row,doc(wide,{...item,...change}),7)).toEqual([]);
  expect(reviewRepairs(row,doc({...wide,locked:true},item),7)).toEqual([]);
  expect(JSON.stringify(plan)).not.toContain("shape:photo1");
  expect((await inspectPosters([overview,{...second,status:"unknown",defectBox},first])).repairTargets).toBeUndefined();
});

it("offers a repair only on the uncovered side of a draft with independent native titles", async()=>{
  const title={...copy,frameId:wide.id,x:580,y:120,w:150};
  const subtitle={...title,id:"shape:subtitle",y:180};
  const hint:[number,number,number,number]=[90,210,240,870];
  const inspect=(defectBox?:typeof hint)=>inspectPosters([overview,{...second,defectBox},first],undefined,{},[title,subtitle]);
  expect((await inspect(hint)).repairTargets).toEqual([{area:2,shapeId:"shape:photo1",assetSha256:expect.any(String),defectBox:hint}]);
  for(const box of [undefined,[540,340,700,460],[540,620,700,805]] as const) {
    const result=await inspect(box && [...box]);
    expect(result.evidence[0]).toMatch(/^可见结构有差异 · 图区 2/);
    expect(result.repairTargets).toBeUndefined();
  }
});

it("rejects ambiguous coverage, including source-pixel rounding, stale dimensions and complex overlays", ()=>{
  const picture:OwnedCanvasItem={...wide,id:"shape:target",kind:"image",frameId:wide.id,url:"/a",assetId:"asset",assetSha256:"e".repeat(64)};
  const title={...copy,frameId:wide.id,x:580,y:120,w:150};
  const reference:OwnedCanvasItem={...square,id:"shape:reference",kind:"image",url:"/b"};
  const inspect=(hint:[number,number,number,number], change:Partial<OwnedCanvasItem>={}, width=80)=>{
    const scene=selectOwnedExportScene(doc(reference,wide,picture,{...title,...change}));
    const result={...report,checks:[overview,{...second,id:"structure-1",defectBox:hint}]};
    return canvasRepairTargets(scene,new Set(["/b"]),7,result,canvasReviewEvidence(result,[])!,
      {sizes:new Map([["/a",{width,height:50}]]),width:800,height:300});
  };
  const hint:[number,number,number,number]=[200,200,400,600];
  expect(inspect(hint)).toHaveLength(1);
  // 539/1000 is clear in world coordinates, but rounds up to source column 44 of 80.
  expect(inspect([200,200,539,600])).toEqual([]);
  expect(inspect([200,200,537,600],{x:579})).toEqual([]);
  expect(inspect([200,200,1100,300])).toEqual([]);
  expect(inspect([0,0,500,720])).toEqual([]);
  // A nominal quarter becomes 41 by 26 after rounding on an 80 by 50 source.
  expect(inspect([1,1,501,501])).toEqual([]);
  // On unobstructed pictures, keep manual painting but never pass an unsafe hint to the editor.
  expect(inspect([1,1,501,501],{hidden:true})).toEqual([{area:1,shapeId:picture.id,assetSha256:picture.assetSha256}]);
  expect(inspect(hint,{},79)).toEqual([]);
  for(const overlay of [{locked:true},{rotation:0.01},{frameId:undefined},{kind:"shape",shape:"rect"}] as const)
    expect(inspect(hint,overlay)).toEqual([]);
});

it("maps a partial local hint to its actual source pixels without extending the selected area",()=>{
  expect(defectPixels([130,230,195,535],{width:1280,height:720})).toEqual({left:166,top:165,w:84,h:221});
  expect(defectPixels([800,500,1000,1000],{width:333,height:500})).toEqual({left:266,top:250,w:67,h:250});
});

it("retains both drafts and prioritizes a visible structural contradiction over the overview and provider verdict", async()=>{
  const {plan,receipt,evidence}=await inspectPosters([overview,second,first]);
  expect(plan.constraints.map(c=>c.id)).toEqual(["review","structure-1","structure-2"]);
  for (const row of plan.constraints.slice(1)) {
    const instruction=row.attribute+row.expected;
    for (const word of ["数量","连接","附属","遮挡","unknown","fail","本图区","千分比","两端","完整","省略"]) expect(instruction).toContain(word);
  }
  expect(receipt.state).toBe("valid");
  expect(evidence[0]).toContain("下垂带");
  expect(evidence.join("")).toContain("左侧方稿");
  expect(evidence.join("")).not.toMatch(/\bpass\b|通过|可直接交付/iu);
  const advice=guardCanvasRecommendation("已对照原件，整套通过，可直接交付。",evidence);
  expect(advice).toContain("中间横稿");
  const multiple=guardCanvasRecommendation("可直接交付。",[
    ...evidence, "可见结构有差异 · 图区 3 · 封口多出一条线", "结构待核对 · 图区 4 · 遮挡",
  ]);
  expect(multiple).toContain("中间横稿");
  expect(multiple).toContain("封口多出一条线");
  expect(multiple).toContain("另有 1 处结构待核对");
  expect(advice).not.toMatch(/通过|可直接交付|已对照原件/u);
  expect(SolReview.shape.evidence.safeParse(evidence).success).toBe(true);
});

it("keeps a located contradiction even if the overview and another region are inconclusive",async()=>{
  const unreadable={...overview,status:"unknown" as const,observation:"不能判断整体层次。",evidence:"无法确认"};
  const obscured={...first,status:"unknown" as const,observation:"左边被遮挡，无法判断。"};
  const {receipt,evidence}=await inspectPosters([second,unreadable,obscured]);
  expect(receipt.state).toBe("valid");
  expect(evidence[0]).toContain("可见结构有差异 · 图区 2");
  expect(evidence[0]).toContain("下垂带");
  expect(evidence.join("")).toContain("整体待核对");
  expect(evidence.join("")).toContain("结构待核对 · 图区 1");
  const advice=guardCanvasRecommendation("整套通过。",evidence);
  expect(advice).toContain("下垂带");
  expect(advice).toContain("整体待核对");
  expect(advice).not.toContain("通过");
});

it("never rescues a broken report, a generic verdict or a pass-only comparison as an overall review",()=>{
  const unknown={...overview,status:"unknown" as const};
  const checks=[unknown,first,second];
  for (const invalid of [{checks,checkPerformed:false},{checks,overall:"unknown" as const},
    {checks:[first,second]},{checks:[unknown,second]},{checks:[unknown,first,first]},
    {checks:[unknown,first]},{checks:[unknown,first,{...second,observation:"不一致",evidence:"不符"}]}]) {
    expect(canvasReviewEvidence({...report,...invalid},[])).toBeUndefined();
  }
});

it("never treats the original in a sibling frame as part of a selected-frame inspection",async()=>{
  const {plan,receipt,evidence}=await inspectPosters([{...overview,evidence:"已对照原件，审稿通过，可直接交付。"}],wide.id);
  expect(f.material.mock.calls.map(call=>call[3])).toEqual(["private-asset-1"]);
  expect(plan.constraints).toHaveLength(1);
  expect(plan.constraints[0]!.attribute).toContain("原件");
  expect(receipt.scope).toBe("rendered_frame");
  expect(evidence.join("")).not.toMatch(/已对照原件|\bpass\b|通过|可直接交付/iu);
  expect(evidence.join("")).toContain("上方文字清晰");
});

it("rejects mismatched, missing and duplicated checks instead of trusting the provider's pass",async()=>{
  for (const checks of [[overview,first],[overview,first,first,second],[overview,first,{...second,id:"different"}]]) {
    const inspected=await inspectPosters(checks);
    expect(inspected.receipt.state).toBe("result_unqualified");
    expect(inspected.issue).toContain("检查项");
    expect(inspected.evidence).toEqual([]);
    expect(inspected.evidence.join("")).not.toMatch(/标题|提手|通过/u);
  }
  const stale=await inspectPosters([overview,first,second],undefined,{outputSha256:"f".repeat(64)});
  expect(stale.receipt.state).toBe("result_unqualified");
  expect(stale.issue).toContain("不匹配");
  expect(stale.evidence).toEqual([]);
  expect(stale.evidence.join("")).not.toContain("下垂带");
});

it("preserves a visible discrepancy next to uncertainty and rejects a blanket verdict as structure evidence",()=>{
  const unsure={...first,status:"unknown" as const,observation:"左侧接点被遮挡，无法判断连接关系。",evidence:"无法判断"};
  const rows=canvasReviewEvidence({...report,checks:[overview,unsure,{...second,evidence:"右侧原件卡仅有两条，侧面无遮挡。"}]},[]);
  expect(rows?.[0]).toContain("下垂带");
  expect(rows?.join("")).toContain("左侧接点被遮挡");
  const uncertain=canvasReviewEvidence({...report,checks:[overview,{...first,observation:"一致",evidence:"符合要求"}]},[])!;
  expect(uncertain.join("")).toContain("待核对");
  expect(guardCanvasRecommendation("商品结构完全一致。",uncertain)).toContain("待核对");
  expect(canvasReviewEvidence({...report,checks:[{...overview,observation:"通过",evidence:"已核对原件。"}]},[])).toBeUndefined();
});

it("keeps ordinary layout advice, separates lack of an original from a visible fault, and does not grant sign-off",()=>{
  for (const evidence of [[],["pass · 右侧眉题 · 对比鲜明"],["画面观察 · 对齐良好","框内测量 · 文字框 (50,50)"]]) {
    for (const advice of ["通过减少字距留出呼吸感。","可以通过增加留白扩大层次。","标题与横线对齐，建议保持。","原件未展示，建议人工对照原件。"])
      expect(guardCanvasRecommendation(advice,evidence)).toBe(advice);
    for (const advice of ["标题清楚，已对照原图。","已与参考原稿比对。","通过。","已通过本次审稿。","可以直接交付。"])
      expect(guardCanvasRecommendation(advice,evidence)).not.toMatch(/已对照原图|已与参考原稿|通过|直接交付|有差异/u);
  }
});

it("never promotes a generic or obscured detail to a structural defect",()=>{
  for (const result of [{objectRegion:"全图",observation:"不一致",evidence:"看起来不一样。"},
    {objectRegion:"顶部",observation:"连接点被挡住，无法判断数量。",evidence:"参照区可见两个接点。"}]) {
    const rows=canvasReviewEvidence({...report,checks:[overview,{...first,status:"fail",...result}]},[])!;
    expect(rows.join("")).toContain("待核对");
    expect(rows.join("")).not.toContain("有差异");
  }
  const unknown={...first,status:"unknown" as const,observation:"无法判断",evidence:"看不清"};
  expect(canvasReviewEvidence({...report,checks:[{...overview,observation:"已核对原件。",evidence:"可直接交付。"},unknown]},[])).toBeUndefined();
});

it("keeps five original geometry rows distinct at the eight-entry review limit",()=>{
  const layout=measure(frame,line,...[0,1,2,3].map(i=>({...copy,id:"shape:label"+i,y:100+i*50})));
  const rows=canvasReviewEvidence({...report,checks:[{...overview,evidence:"清晰".repeat(800)},first,
    {...second,evidence:second.evidence+"连续".repeat(800)}]},layout)!;
  expect(rows).toHaveLength(8);
  expect(rows.slice(-5)).toEqual(layout);
  expect(SolReview.shape.evidence.safeParse(rows).success).toBe(true);
});

it("restricts comparison candidates to the same rotated frame, clipped area and visible placements",()=>{
  const image=(box:OwnedCanvasItem):OwnedCanvasItem=>({...box,kind:"image",frameId:frame.id,url:"/api/workspaces/ws/assets/"+box.id.slice(6)+"/raw"});
  const raw=image({...card,x:920,y:60}), generated=image({...square,x:420,y:60});
  const outside={...image({...wide,x:1200,y:60})};
  const materials=new Set([raw.url!,outside.url!]);
  const inspect=(...items:OwnedCanvasItem[])=>canvasStructureChecks(selectOwnedExportScene(doc(...items),{frameId:frame.id}),materials,2);
  const ref=inspect(frame,generated,raw);
  expect(ref).toHaveLength(1);
  expect(ref[0]!.attribute).toContain("候选参照");
  const rotateItem=(item:OwnedCanvasItem)=>({...item,x:frame.x-(item.y-frame.y),y:frame.y+(item.x-frame.x),rotation:Math.PI/2});
  expect(inspect(...[frame,generated,raw,outside].map(rotateItem))).toEqual(ref);
  const cover={...raw,kind:"shape" as const,shape:"rect" as const,id:"shape:cover",url:undefined,fill:"#fff"};
  expect(inspect(frame,generated,raw,cover)).toEqual([]);
  for(const skip of [{hidden:true},{opacity:0},{x:1200}]) expect(inspect(frame,generated,{...raw,...skip})).toEqual([]);
  const peer={...raw,url:"/api/workspaces/ws/assets/peer/raw"};
  const comparisons=inspect(frame,generated,peer);
  expect(comparisons).toHaveLength(2);
  expect(comparisons.every(row=>row.attribute.includes("未指定原件"))).toBe(true);
  expect(canvasStructureChecks(selectOwnedExportScene(doc(frame,generated,peer)),materials,1)).toEqual([]);
});
