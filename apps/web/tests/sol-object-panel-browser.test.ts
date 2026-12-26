import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { expect, it } from "vitest";
import { SolCanvasTaskRecovery, SolCanvasTaskApproval, SolCanvasTaskRequest, SolCanvasTaskView } from "@brandai/contracts";
import { asksForPhotoFeedback } from "../src/components/owned-canvas/SolObjectPanel";

it("offers inspection for feedback only and leaves scope changes or edit requests alone",()=>{
  for(const text of ["你觉得有优化的地方吗","请点评一下构图","这张照片有什么不足？","帮我看看这幅作品怎么样",
    "你看哪里还可以改进","给我优化建议","有没有提升空间？","这张图如何？"])
    expect(asksForPhotoFeedback(text),text).toBe(true);
  for(const text of ["优化一下照片","直接把背景换成白色","帮我调整构图","你觉得这张图如何？顺便把商品放大",
    "能否帮我优化并保存","给第二张一些建议","只看布局，哪里可以改进？","不要看图，给点建议",
    "整张画布有什么问题","预演调整后的排版","这张图有优化的地方吗？换掉标题","已经有优化思路"])
    expect(asksForPhotoFeedback(text),text).toBe(false);
});

const workspaceId = "fixture-brand", projectId = "fixture-complex-canvas", userId = "fixture-designer";
const endpoint = "/api/workspaces/" + workspaceId + "/projects/" + projectId + "/sol-poster-brief";
const scope = { revision: 7, selectedIds: ["shape:display"], frameId: "shape:display" };
const task = { id: "sco_" + "1".repeat(64), status: "PENDING" as const, revision: scope.revision, error: null };
const bounds = { parentId: "shape:display", x: 20, y: 40, width: 500, height: 200, degrees: 0, opacity: 1 };
const heading = { ...bounds, id: "shape:heading", kind: "text", label: "设计验收", text: "设计验收" };
const product = { ...bounds, id: "shape:product", kind: "image", label: "瓶装饮品" };
const revisedHeading = { ...heading, text: "夏日随行", label: "夏日随行" };
const revisedProduct = { ...product, x: 160, opacity: 0.85 };
const preview = {
  previewId: randomUUID(),
  operations: [
    { id: heading.id, action: "text", value: revisedHeading.text },
    { id: product.id, action: "move", dx: 140, dy: 0 },
    { id: product.id, action: "opacity", value: revisedProduct.opacity },
  ],
  changes: [
    { before: heading, after: revisedHeading },
    { before: product, after: revisedProduct },
  ],
};
const plan = SolCanvasTaskView.parse({ ...task, status: "SUCCEEDED", recommendation: "同一画框内更新标题和瓶装饮品。", preview });
const executed = SolCanvasTaskView.parse({
  ...plan, execution: { revision: 8, objects: [revisedHeading, revisedProduct] },
});

const failedImageTurn={
  ...task,status:"FAILED",message:"背景换成公路，参考越野车的宣传海报。车身颜色不好看 换一个",
  error:"请提交最后一次有效预演的 previewId 和 recommendation。",
};
const car={id:"shape:car",kind:"image",x:0,y:0,w:600,h:600,rotation:0,opacity:1,imageNumber:1,
  assetId:"asset-car",assetSha256:"a".repeat(64),url:"/car.png"};

it.skipIf(!process.env.TEST_CHROME)("recovers an old failed image edit only as a draft with the sole original image",async()=>{
  const {emptyOwnedDocument}=await import("../src/lib/owned-canvas-model");
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,endpoint,objectPanel:true,objectDesk:"image-recovery",
    scope:{revision:7,selectedIds:[]},savedDocument:{...emptyOwnedDocument(),items:[car]},
    handler:async()=>Response.json({...failedImageTurn,selectedIds:[]}),
    exercise:async(page:Page,requests:unknown[])=>{
      const handoff=page.getByRole("button",{name:"带到对话改图"});
      const box=page.getByLabel("画布设计要求");
      await page.getByText(/原图未改动/).waitFor();
      await page.getByText(/只有一张可编辑的图片.*图片1/).waitFor();
      expect(await page.getByText(/previewId|recommendation/).count()).toBe(0);
      await box.fill("保留这条未发的草稿");
      expect(await handoff.count()).toBe(0);
      expect(await box.inputValue()).toBe("保留这条未发的草稿");
      await box.clear();
      expect(await page.evaluate("window.stagedImage")).toBeUndefined();
      await handoff.click();
      expect(await page.evaluate("window.stagedImage")).toEqual({text:failedImageTurn.message,shapeId:car.id});
      await page.evaluate("window.reviseFixture(8)");
      await page.getByText(/画布已更新，无法确认原图/).waitFor();
      expect(await handoff.count()).toBe(0);
      const choose=page.getByRole("button",{name:"用当前选图继续"});
      expect(await choose.count()).toBe(0);
      await page.evaluate("window.stagedImage=undefined");
      await page.getByRole("button",{name:"只带文字到对话改图"}).click();
      expect(await page.evaluate("window.textTransfer")).toEqual({mode:"image",text:failedImageTurn.message,ids:[]});
      await page.evaluate("window.selectFixture({selectedIds:['shape:car']})");
      await page.getByText(/改用当前选中的「图片1」/).waitFor();
      expect(await page.evaluate("window.stagedImage")).toBeUndefined();
      await choose.click();
      expect(await page.evaluate("window.stagedImage")).toEqual({text:failedImageTurn.message,shapeId:car.id});
      expect(requests).toHaveLength(0);
    },
  });
},20000);

it.skipIf(!process.env.TEST_CHROME)("never guesses the original subject from a later selection in a multi-image document",async()=>{
  const {emptyOwnedDocument}=await import("../src/lib/owned-canvas-model");
  const bag={...car,id:"shape:bag",imageNumber:2,assetId:"asset-bag",assetSha256:"b".repeat(64)};
  let original:string[]|undefined=[];
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,endpoint,objectPanel:true,objectDesk:"image-recovery",
    scope:{revision:7,selectedIds:[bag.id]},savedDocument:{...emptyOwnedDocument(),items:[car,bag]},
    handler:async()=>Response.json({...failedImageTurn,selectedIds:original}),
    exercise:async(page:Page,requests:unknown[])=>{
      const handoff=page.getByRole("button",{name:"带到对话改图"});
      for(const selection of [[],undefined,[car.id]]){
        original=selection;
        await page.reload();
        await page.getByText(/无法确认原图/).waitFor();
        expect(await handoff.count()).toBe(0);
        expect(await page.evaluate("window.stagedImage")).toBeUndefined();
        expect(await page.getByRole("button",{name:"用当前选图继续"}).count()).toBe(selection?.length ? 0 : 1);
      }
      await page.evaluate("window.selectFixture({selectedIds:['shape:car']})");
      await handoff.click();
      expect(await page.evaluate("window.stagedImage")).toEqual({text:failedImageTurn.message,shapeId:car.id});
      expect(requests).toHaveLength(0);
    },
  });
},20000);

it.skipIf(!process.env.TEST_CHROME)("shows every area before expanding, distinguishes historical and mismatched render receipts",async()=>{
  const hash="2".repeat(64), requestId="svi_"+"7".repeat(32);
  const row=SolCanvasTaskView.parse({...task,status:"SUCCEEDED",recommendation:"请核对长带。",
    visual:{scope:"rendered_canvas",revision:7,width:1600,height:692,renderSha256:hash,evidence:[
      "可见结构有差异 · 图区 2 · 横稿多出长带","同图结构观察 · 图区 1 · 方稿双提手","画面观察 · 右下有参照区"]},
    visualReceipt:{requestId,inputSha256:hash,scope:"rendered_canvas",state:"valid",serviceDispatch:"attempted",
      provider:{requestId,dispatch:"attempted"},localReservation:"reserved",settlement:"pending",updatedAt:new Date().toISOString()}});
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,scope,endpoint,objectPanel:true,objectDesk:true,
    handler:async()=>Response.json(row),
    exercise:async(page:Page,requests:unknown[])=>{
      const summary=page.getByRole("region",{name:"整图审稿"});
      await summary.getByText("横稿多出长带").waitFor();
      await summary.getByText("方稿双提手").waitFor();
      expect(await summary.getByText(/右下有参照区/).isVisible()).toBe(false);
      await page.evaluate(()=> (window as unknown as {reviseFixture:(n:number)=>void}).reviseFixture(8));
      await summary.getByText(/历史逐稿观察/).waitFor();
      row.visualReceipt!.inputSha256="3".repeat(64);
      await page.reload();
      await page.getByText(/整图审稿依据未核实/).waitFor();
      expect(await summary.count()).toBe(0);
      expect(await page.getByText("请核对长带。").count()).toBe(0);
      // Reopen a legacy failed whole-canvas inspection. Its skill-scope
      // error must not hide the earlier unusable receipt or imply a retry.
      row.status="FAILED";
      row.error="本轮仅允许准备所选对象的原生画布操作。";
      delete row.recommendation;
      row.visualReceipt!.state="result_unqualified";
      row.visualReceipt!.inputSha256=hash;
      row.visual!.evidence=["未收到与本次渲染相符的整体审稿证据。"];
      await page.reload();
      await page.getByText(/本次看图未取得有效审稿证据/).waitFor();
      expect(await page.getByText(/仅允许准备所选对象|整图审稿依据未核实/).count()).toBe(0);
      await page.getByText(/整张画布视觉回执/).click();
      await page.getByText(/客户端请求/).waitFor();
      expect(requests).toHaveLength(0);
    },
  });
});

it.skipIf(!process.env.TEST_CHROME)("opens a saved photo discussion without resending and hides the link when the canvas changes",async()=>{
  const {emptyOwnedDocument}=await import("../src/lib/owned-canvas-model");
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,scope,endpoint,objectPanel:true,objectDesk:true,savedDocument:emptyOwnedDocument(),
    handler:async()=>Response.json(null,{headers:{"X-Sol-Photo-Review":"7"}}),
    exercise:async(page:Page,requests:unknown[])=>{
      const link=page.getByRole("button",{name:/查看上次原图审阅/});
      await link.click();
      await page.evaluate(()=> (window as unknown as {reviseFixture:(n:number)=>void}).reviseFixture(8));
      await link.waitFor({state:"hidden"});
      expect(requests).toHaveLength(0);
    },
  });
});

it.skipIf(!process.env.TEST_CHROME)("blocks approval when a same-version preview differs from the saved canvas",async()=>{
  const { emptyOwnedDocument }=await import("../src/lib/owned-canvas-model");
  const savedDocument={...emptyOwnedDocument(),items:[
    {id:scope.frameId,kind:"frame",x:0,y:0,w:800,h:400,rotation:0,opacity:1},
    {id:heading.id,kind:"text",text:heading.text,frameId:scope.frameId,x:20,y:40,w:500,h:200,rotation:0,opacity:1},
  ]};
  const suspect={...plan,preview:{...preview,operations:preview.operations.slice(0,1),
    changes:[{before:heading,after:{...revisedHeading,x:120}}]}};
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,scope,endpoint,objectPanel:true,savedDocument,
    handler:async (request:Request)=>{
      expect(request.method).toBe("GET");
      return Response.json(suspect);
    },
    exercise:async(page:Page,requests:Array<{action:string}>)=>{
      const approve=page.getByRole("button",{name:"确认并保存 1 个对象"});
      await approve.waitFor();
      expect(await approve.isDisabled()).toBe(true);
      await page.getByRole("button",{name:"对照修改前后"}).click();
      await page.getByRole("dialog").getByRole("alert").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({state:"hidden"});
      expect(await approve.isDisabled()).toBe(true);
      expect(requests).toHaveLength(0);
    },
  });
});

type ObjectFixture = Window & {
  reviseFixture: (revision: number) => void;
  selectFixture: (selection: { selectedIds: string[] }) => void;
  refreshedFixture?: number;
  savedRevision?: number;
};

it.skipIf(!process.env.TEST_CHROME)("compares the reviewed and saved layout of one frame locally without submitting another inspection",async()=>{
  const {emptyOwnedDocument}=await import("../src/lib/owned-canvas-model");
  const {measureFrameRows}=await import("../src/lib/sol-frame-review");
  const {selectOwnedExportScene}=await import("../src/lib/owned-canvas-export");
  const frame={id:scope.frameId,kind:"frame" as const,x:0,y:0,w:800,h:400,rotation:0,opacity:1};
  const text={...frame,id:heading.id,frameId:frame.id,kind:"text" as const,text:"晨光",x:100,y:40,w:220,h:40};
  const rule={...text,id:"shape:line",kind:"shape" as const,text:undefined,shape:"rect" as const,x:20,y:60,w:60,h:2,stroke:"none"};
  const savedDocument={...emptyOwnedDocument(),items:[frame,{...text,x:20},rule]};
  const before=measureFrameRows(selectOwnedExportScene({...savedDocument,items:[frame,text,rule]},{frameId:frame.id}));
  const renderSha256="4".repeat(64),requestId="svi_"+"5".repeat(32);
  const row=SolCanvasTaskView.parse({...task,status:"SUCCEEDED",recommendation:"先核对装饰线。",
    visual:{scope:"rendered_frame",frameId:frame.id,revision:7,width:800,height:400,renderSha256,evidence:["左侧有横线。",...before]},
    visualReceipt:{requestId,inputSha256:renderSha256,scope:"rendered_frame",state:"valid",serviceDispatch:"attempted",
      provider:{requestId,dispatch:"attempted"},localReservation:"reserved",settlement:"pending",updatedAt:new Date().toISOString()}});
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,scope:{...scope,revision:8},endpoint,objectPanel:true,objectDesk:true,savedDocument,
    handler:async(request:Request)=>{expect(request.method).toBe("GET");return Response.json(row);},
    exercise:async(page:Page,requests:unknown[])=>{
      await page.getByText(/历史审稿意见/).waitFor();
      await page.getByText("对照修改前后的文字与横线").click();
      await page.getByText("审稿时 · 版本 7").waitFor();
      await page.getByText(/间距 20 px/).waitFor();
      await page.getByText("当前 · 版本 8").waitFor();
      await page.getByText(/横线与文字框相交/).waitFor();
      await page.getByText("视觉审稿 · 版本 7").click();
      await page.getByText("左侧有横线。").waitFor();
      expect(requests).toHaveLength(0);
    },
  });
});

it.skipIf(!process.env.TEST_CHROME)("binds one visual consent to the selection and revision, recovers lost replies and rereads an approved batch", async () => {
  let mutationId: string | undefined, saved = false, approvals = 0;
  const followups: Array<ReturnType<typeof SolCanvasTaskRequest.parse>> = [];
  let interruptNext = false;
  const message = "把标题改成夏日随行，将瓶子右移并设为85%不透明度";
  await require("./sol-panel-browser.cjs")({
    workspaceId, projectId, userId, scope, endpoint, objectPanel: true,
    handler: async (request: Request) => {
      if (request.method === "GET") return Response.json(mutationId ? { ...(saved ? executed : plan), mutationId } : null);
      const body = await request.json();
      if (body.action === "plan-objects") {
        const accepted = SolCanvasTaskRequest.parse(body);
        if (saved) {
          followups.push(accepted);
          if (interruptNext) {
            interruptNext = false;
            return Response.json({ error: "暂未收到回执。" }, { status: 503 });
          }
          return Response.json({ ...task, status: "SUCCEEDED", revision: accepted.revision, mutationId: accepted.mutationId });
        }
        expect(accepted).toMatchObject({
          revision: 7, selectedIds: scope.selectedIds, message, inspect: { scope: "rendered_frame", frameId: scope.frameId },
        });
        expect(mutationId).toBeUndefined();
        mutationId = accepted.mutationId;
        return Response.json({ error: "服务响应已中断，请回读原任务。" }, { status: 503 });
      }
      expect(SolCanvasTaskApproval.parse(body)).toEqual({ action: "approve-objects", id: task.id, previewId: preview.previewId });
      expect(saved).toBe(false);
      saved = true;
      approvals++;
      return Response.json(executed);
    },
    exercise: async (page: Page, requests: Array<{ action: string }>) => {
      await page.getByText("已选 1 个对象").waitFor();
      await page.getByLabel("画布设计要求").fill(message);
      await page.getByLabel("允许一次所选画框视觉审稿").check();
      await page.getByRole("button", { name: "准备画布操作" }).click();
      await page.getByRole("alert").getByText("服务响应已中断，请回读原任务。").waitFor();
      const retry = page.getByRole("button", { name: "重试原提交" });
      expect(await retry.isEnabled()).toBe(true);
      await page.evaluate(() => (window as ObjectFixture).selectFixture({ selectedIds: [] }));
      await page.getByText(/选区或版本已变化/).waitFor();
      expect(await retry.isDisabled()).toBe(true);
      await page.getByRole("button", { name: "读取任务" }).click();
      const affected = page.getByRole("region", { name: "预演影响对象" });
      await affected.getByText("设计验收 · shape:heading").waitFor();
      await affected.getByText(/文字\s+设计验收 → 夏日随行/).waitFor();
      await affected.getByText(/横坐标\s+20 → 160/).waitFor();
      await affected.getByText(/不透明度\s+100% → 85%/).waitFor();
      expect(await page.getByLabel("画布设计要求").inputValue()).toBe("");
      expect(await page.getByRole("checkbox").isChecked()).toBe(false);
      expect(requests.map(r => r.action)).toEqual(["plan-objects"]);

      const approve = page.getByRole("button", { name: "确认并保存 2 个对象" });
      await page.evaluate(() => (window as ObjectFixture).reviseFixture(9));
      await page.getByText("画布版本已更新，请重新预演。").waitFor();
      expect(await approve.isDisabled()).toBe(true);
      expect(approvals).toBe(0);

      await page.reload();
      await approve.click();
      await page.getByText("已回读版本 8 · 2 个对象").waitFor();
      await page.waitForFunction(() => (window as ObjectFixture).refreshedFixture === 8);
      await page.getByRole("region", { name: "已保存对象" }).getByText("夏日随行 · shape:heading").waitFor();
      await page.reload();
      await page.getByText("已回读版本 8 · 2 个对象").waitFor();
      expect(await approve.count()).toBe(0);
      expect(requests.map(r => r.action)).toEqual(["plan-objects", "approve-objects"]);
      expect(approvals).toBe(1);

      const input = page.getByLabel("画布设计要求"), consent = page.getByRole("checkbox");
      const submit = page.getByRole("button", { name: "准备画布操作" });
      const select = async (ids: string[]) => {
        await page.evaluate(selectedIds => (window as ObjectFixture).selectFixture({ selectedIds }), ids);
        await page.getByText("已选 " + ids.length + " 个对象").waitFor();
      };
      const send = async () => {
        await submit.click();
        await page.waitForFunction(() => document.querySelector("textarea")?.value === "");
      };

      await input.fill("审稿当前画框");
      await consent.check();
      await send();
      expect(followups[0]?.inspect).toEqual({ scope: "rendered_frame", frameId: scope.frameId });
      expect(await consent.isChecked()).toBe(false);
      await consent.check();
      await select([heading.id, product.id]);
      expect(await page.getByLabel("允许一次整张画布视觉审稿").isChecked()).toBe(false);
      await input.fill("只移动标题");
      await send();
      expect(followups[1]?.inspect).toBeUndefined();

      await input.fill("审稿整张画布");
      await page.getByLabel("允许一次整张画布视觉审稿").check();
      await select([product.id, "shape:other"]);
      await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked);
      await consent.check();
      await page.evaluate(() => (window as ObjectFixture).reviseFixture(10));
      await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked);
      await consent.check();
      await page.evaluate(() => { (window as ObjectFixture).savedRevision = 11; });
      await submit.click();
      await page.getByRole("alert").getByText(/重新确认审稿范围/).waitFor();
      expect(followups).toHaveLength(2);
      expect(await consent.isChecked()).toBe(false);
      await page.evaluate(() => (window as ObjectFixture).reviseFixture(11));
      await consent.check();
      await send();
      expect(followups[2]).toMatchObject({ revision: 11, inspect: { scope: "rendered_canvas" } });
      expect(new Set(followups.map(r => r.mutationId)).size).toBe(3);
      expect(await consent.isChecked()).toBe(false);

      interruptNext = true;
      await input.fill("复核可读性");
      await consent.check();
      await submit.click();
      await page.getByText("暂未收到回执。").waitFor();
      expect(await consent.isChecked()).toBe(false);
      await retry.click();
      await page.waitForFunction(() => document.querySelector("textarea")?.value === "");
      expect(followups).toHaveLength(5);
      expect(followups[3]?.inspect).toEqual({ scope: "rendered_canvas" });
      expect(followups[4]).toEqual(followups[3]);
      expect(await consent.isChecked()).toBe(false);

      await page.reload();
      await page.evaluate(() => (window as ObjectFixture).reviseFixture(12));
      await consent.check();
      await page.getByRole("button",{name:"沿用目标，在新版本重新查找"}).click();
      await page.getByText(/沿用原目标，在版本 12 重新查找/).waitFor();
      expect(await consent.isChecked()).toBe(false);
      await send();
      expect(followups[5]).toMatchObject({parentTaskId:task.id,revision:12,requery:true});
      expect(followups[5]?.inspect).toBeUndefined();
      expect(followups[5]?.candidateId).toBeUndefined();
    },
  });
}, 30_000);

it.skipIf(!process.env.TEST_CHROME)("shows same-named text by frame and restores the brief product only by explicit choice",async()=>{
  const {emptyOwnedDocument}=await import("../src/lib/owned-canvas-model");
  const briefId="spb_"+"e".repeat(64),goal="双稿排版",message="先列出「夏日随行」让我选择，选定后改为「清风徐来」。";
  const brief={id:briefId,mutationId:randomUUID(),target:{shapeId:car.id,assetSha256:car.assetSha256},
    product:"商品原件",brand:"样本",contextRevision:1,documentRevision:3,status:"SUCCEEDED",error:null,
    createdAt:new Date().toISOString(),result:null,
    planningRecord:{skill:"targeted-revision/v1",planner:"dsh",parentId:null,lastSequence:1,toolReads:[]},
    conversation:{message:goal,audience:"通勤族",question:null,resumed:false,reusedDirection:false}};
  const box={x:0,y:0,w:800,h:800,rotation:0,opacity:1};
  const frames=[{...box,id:"shape:square",kind:"frame"},{...box,id:"shape:wide",kind:"frame",x:900,w:1200}];
  const titles=frames.map((frame,i)=>({...box,x:frame.x+20,y:60,w:200,h:40,frameId:frame.id,
    id:"shape:title"+i,kind:"text",text:"夏日随行"}));
  const listing=SolCanvasTaskView.parse({...task,status:"SUCCEEDED",message,editIntent:{message},sourceBriefId:briefId,
    parentTaskId:briefId,goal,selectedIds:[car.id],question:"请选择要修改的一处。",
    candidates:titles.map(item=>({...item,parentId:item.frameId,label:item.text}))});
  let current=listing;
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,endpoint,objectPanel:true,objectDesk:"candidate",scope:{revision:task.revision,selectedIds:[]},
    savedDocument:{...emptyOwnedDocument(),items:[car,...frames,...titles]},
    handler:async(req:Request)=>{
      if(req.method==="GET")return Response.json(new URL(req.url).searchParams.has("canvasSource")?brief:current);
      const body=SolCanvasTaskRequest.parse(await req.json());
      current=SolCanvasTaskView.parse({...task,id:"sco_"+"3".repeat(64),status:"SUCCEEDED",mutationId:body.mutationId,
        parentTaskId:listing.id,sourceBriefId:briefId,goal,message:body.message,recommendation:"选定范围已核对。"});
      return Response.json(current);
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const panel=page.getByRole("region",{name:"Sol 画布设计"});
      const pick=panel.getByRole("button",{name:/2\. 夏日随行.*横向.*1200 × 800/});
      await pick.waitFor();
      await page.reload();
      const first=panel.getByRole("button",{name:/1\. 夏日随行.*方形.*800 × 800/});
      await first.waitFor();
      const composer=panel.getByTestId("sol-composer");
      await pick.click();
      const send=panel.getByRole("button",{name:"准备画布操作"});
      const bind=composer.getByRole("button",{name:/引用原商品/});
      await bind.waitFor({timeout:5000});
      expect(await pick.getAttribute("title")).toBe("对象编号 "+titles[1]!.id);
      expect(await pick.innerText()).not.toContain("shape:");
      expect(await send.isDisabled()).toBe(true);
      expect(await pick.getAttribute("aria-pressed")).toBe("true");
      await first.click();
      await composer.getByText(/已选第 1 处.*方形/).waitFor();
      expect(await pick.getAttribute("aria-pressed")).toBe("false");
      await pick.click();
      await composer.getByText(/已选第 2 处.*横向/).waitFor();
      await page.evaluate(id=>(window as any).selectFixture({selectedIds:[id]}),titles[0]!.id);
      await composer.getByText(/替换当前引用/).waitFor();
      expect(await send.isDisabled()).toBe(true);
      expect(requests).toHaveLength(0);
      await bind.click();
      await composer.getByText(/发送后先看预演/).waitFor();
      expect(await bind.count()).toBe(0);
      expect(requests).toHaveLength(0);
      await send.click();
      await panel.getByText("选定范围已核对。").waitFor();
      expect(requests).toMatchObject([{parentTaskId:listing.id,candidateId:titles[1]!.id,
        selectedIds:[car.id],revision:task.revision,message:"按原要求修改我指定的对象。"}]);
      expect(requests[0]).not.toHaveProperty("inspect");
    },
  });
},30_000);

it.skipIf(!process.env.TEST_CHROME)("links an explicit conversation and reopens ordered candidates without carrying visual consent",async()=>{
  const briefId="spb_"+"b".repeat(64),goal="给通勤水杯设计两处标题";
  const id="sco_"+"a".repeat(64),question="要改哪处标题？";
  const second={...heading,id:"shape:subtitle",label:"随行杯"};
  const brief={id:briefId,mutationId:randomUUID(),target:{shapeId:product.id,assetSha256:"a".repeat(64)},
    product:"通勤水杯",brand:"测试品牌",contextRevision:1,documentRevision:7,status:"SUCCEEDED",error:null,
    createdAt:new Date().toISOString(),result:null,
    planningRecord:{skill:"targeted-revision/v1",planner:"dsh",parentId:null,lastSequence:1,toolReads:[]},
    conversation:{message:goal,audience:"通勤族",question:null,resumed:false,reusedDirection:false}};
  let current:SolCanvasTaskView|null=null;
  const seen:string[]=[];
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,endpoint,handoff:true,scope:{target:brief.target,documentRevision:7},
    handler:async(req:Request)=>{
      const params=new URL(req.url).searchParams;
      if(req.method==="GET"){
        if(params.has("canvasSource"))return Response.json(brief);
        if(!params.has("canvasTask"))return Response.json([brief],{headers:{"X-Sol-Agent":"1","X-Sol-Conversation":"1"}});
        seen.push(params.toString());
        if(params.has("canvasBrief"))expect(params.get("canvasBrief")).toBe(briefId);
        return Response.json(current);
      }
      const body=SolCanvasTaskRequest.parse(await req.json());
      current=SolCanvasTaskView.parse({...task,id:body.candidateId?task.id:id,mutationId:body.mutationId,goal,
        sourceBriefId:briefId,status:"SUCCEEDED",message:body.message,parentTaskId:body.parentTaskId,
        ...(body.candidateId?{recommendation:"已定位第二处标题"}:{
          editIntent:{message:"把标题改成午后清风，保持中心、保持尺寸"},question,candidates:[heading,second]})});
      return Response.json(current);
    },
    exercise:async(page:Page,requests:Array<ReturnType<typeof SolCanvasTaskRequest.parse>>)=>{
      const enter=page.getByRole("button",{name:"在画布中继续"});
      await enter.click();
      const panel=page.getByRole("region",{name:"Sol 画布设计"});
      await panel.getByText(goal).waitFor();
      await panel.getByLabel("画布设计要求").fill("把标题改成午后清风，保持中心、保持尺寸");
      const submit=panel.getByRole("button",{name:"准备画布操作"});
      await submit.click();
      await panel.getByText("Sol 待确认 · "+question).waitFor();
      expect(requests[0]).toMatchObject({parentTaskId:briefId,selectedIds:[product.id],revision:7});
      expect(requests[0]?.inspect).toBeUndefined();
      await panel.getByRole("checkbox").check();
      await panel.getByRole("button",{name:"查看原对话"}).click();
      await enter.waitFor();
      await page.waitForFunction(()=>document.activeElement?.getAttribute("data-brief-id")!==null);
      await page.reload();
      await page.locator("summary").first().click();
      await enter.click();
      const candidate=panel.getByRole("button",{name:/2\. 随行杯/});
      await candidate.waitFor();
      expect(await panel.getByRole("checkbox").isChecked()).toBe(false);
      await candidate.click();
      await panel.getByText(/已指定 随行杯/).waitFor();
      await panel.getByText(/改稿要求 · 把标题改成午后清风/).waitFor();
      for(const name of [/保持中心/,/保持尺寸/,/只改指定对象/]){
        const guard=panel.getByRole("button",{name});
        expect(await guard.getAttribute("aria-pressed")).toBe("true");
        expect(await guard.isDisabled()).toBe(true);
      }
      await submit.click();
      await panel.getByText("已定位第二处标题").waitFor();
      expect(requests).toHaveLength(2);
      expect(requests[1]).toMatchObject({parentTaskId:id,candidateId:second.id});
      expect(requests[1]?.inspect).toBeUndefined();
      expect(seen.some(q=>q.includes("canvasBrief="+briefId))).toBe(true);
    },
  });
},30_000);

it.skipIf(!process.env.TEST_CHROME)("revalidates an interrupted preview separately from approval and never resubmits the model task",async()=>{
  const checkpoint=randomUUID();
  const failed={...task,status:"FAILED",error:"原答复格式不完整"};
  let recovered=false,committed=false;
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,scope,endpoint,objectPanel:true,
    handler:async (req:Request)=>{
      if(req.method==="GET")return Response.json(recovered ?
        {...failed,recoveredFrom:checkpoint,preview,...(committed && {execution:executed.execution})} :
        {...failed,recoverablePreviewId:checkpoint});
      const body=await req.json();
      if(body.action==="recover-objects"){
        expect(SolCanvasTaskRecovery.parse(body)).toEqual({action:"recover-objects",id:task.id,previewId:checkpoint});
        recovered=true;
        return Response.json({...failed,recoveredFrom:checkpoint,preview});
      }
      expect(SolCanvasTaskApproval.parse(body)).toEqual({action:"approve-objects",id:task.id,previewId:preview.previewId});
      committed=true;
      return Response.json({...failed,recoveredFrom:checkpoint,preview,execution:executed.execution});
    },
    exercise:async (page:Page,requests:Array<{action:string}>)=>{
      const recover=page.getByRole("button",{name:"重新核对并找回预演"});
      await recover.waitFor();
      const approve=page.getByRole("button",{name:"确认并保存 2 个对象"});
      expect(await approve.count()).toBe(0);
      await recover.click();
      await approve.waitFor();
      expect(await recover.count()).toBe(0);
      expect(requests.map(r=>r.action)).toEqual(["recover-objects"]);
      await page.getByRole("button",{name:"读取任务"}).click();
      await page.getByText(/已重新核对工具预演/).waitFor();
      await approve.click();
      await page.getByText(/已回读版本 8/).waitFor();
      expect(requests.map(r=>r.action)).toEqual(["recover-objects","approve-objects"]);
    },
  });
},30_000);

it.skipIf(!process.env.TEST_CHROME)("binds explicit end conditions to the selected IDs and clears them on scope change",async()=>{
  let posted:ReturnType<typeof SolCanvasTaskRequest.parse>|undefined;
  await require("./sol-panel-browser.cjs")({
    workspaceId,projectId,userId,scope,endpoint,objectPanel:true,
    handler:async (req:Request)=>{
      if(req.method==="GET")return Response.json(null);
      posted=SolCanvasTaskRequest.parse(await req.json());
      return Response.json({...task,status:"SUCCEEDED",message:posted.message,mutationId:posted.mutationId});
    },
    exercise:async (page:Page)=>{
      const condition=page.getByRole("button",{name:/保持尺寸/});
      await condition.click();
      expect(await condition.getAttribute("aria-pressed")).toBe("true");
      await page.evaluate(()=> (window as ObjectFixture).selectFixture({selectedIds:["shape:product"]}));
      await page.waitForFunction(()=>document.querySelector("fieldset button[aria-pressed=true]")===null);
      await page.getByLabel("画布设计要求").fill("请把商品扶正，中心不动");
      expect(await page.getByRole("button",{name:/角度归零/}).isDisabled()).toBe(true);
      await condition.click();
      await page.getByRole("button",{name:"准备画布操作"}).click();
      await page.getByText(/上次需求/).waitFor();
    },
  });
  expect(posted).toMatchObject({selectedIds:["shape:product"],constraints:{keepSize:true}});
},20_000);
