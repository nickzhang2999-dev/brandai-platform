import {expect, it} from "vitest";
import type { Page } from "playwright";
import { SolCanvasTaskRequest } from "@brandai/contracts";
import { parseSlot } from "../src/components/owned-canvas/sol-desk-draft";

const workspaceId="studio", projectId="journey", userId="owner";
const config={workspaceId,projectId,userId,endpoint:"/api/workspaces/studio/projects/journey/sol-poster-brief"};
const target={shapeId:"shape:archive",assetSha256:"a".repeat(64)};
const headers={"X-Sol-Conversation":"1","X-Sol-Agent":"1","X-Sol-Pilot":"1","X-Sol-Pilot-Budget":JSON.stringify(
  Object.fromEntries(["text","generate","edit","vision"].map(k=>[k,{limit:8,used:0,state:"available"}])))};
const test=it.skipIf(!process.env.TEST_CHROME);

it("restores only typed text, scope and revision, never consent or an executable action",()=>{
  const pin={ids:[target.shapeId],revision:3};
  const current={text:"再来一版",pin};
  expect(parseSlot(JSON.stringify({current:{...current,inspect:true,access:"prepare-edit"},preview:{}})).current).toEqual(current);
  const text="图".repeat(4000);
  expect(parseSlot(JSON.stringify({current:{text,pin}})).current.text).toBe(text);
  const request={action:"plan-objects",revision:3,mutationId:"5754f00b-2958-4a43-b517-fac623486023",selectedIds:pin.ids,message:text};
  expect(SolCanvasTaskRequest.safeParse(request).success).toBe(true);
  expect(SolCanvasTaskRequest.safeParse({...request,message:text+"图"}).success).toBe(false);
  for(const malformed of [{text:"x"}, {...current,pin:{...pin,ids:[...pin.ids,...pin.ids]}}, {...current,text:"x".repeat(4001)}]){
    expect(parseSlot(JSON.stringify({current:malformed})).current).toEqual({text:""});
  }
});

test("the preview release bar leaves the desk mode and send buttons clickable",async()=>{
  await require("./sol-panel-browser.cjs")({...config,objectPanel:true,objectDesk:true,scope:{selectedIds:[],revision:7},
    handler:async()=>Response.json(null,{headers:{"X-Sol-Canvas-Submit":"ready"}}),
    exercise:async(page:Page,requests:unknown[])=>{
      // Size just the host that normally surrounds this panel. The composer
      // and all of its styles come from the production React bundle.
      await page.evaluate(()=>{
        const root=document.getElementById("root")!;
        const editor=document.createElement("main");
        editor.dataset.solMode="canvas";
        root.before(editor); editor.append(root);
        root.className="sol-desk";
        root.style.cssText="position:fixed;right:0;bottom:0;top:64px;width:410px;display:flex;flex-direction:column";
        const bar=document.createElement("div");
        bar.id="preview-bar";
        bar.style.cssText="position:fixed;bottom:12px;right:145px;width:350px;height:30px;z-index:99999";
        document.body.append(bar);
      });
      const mode=page.getByRole("button",{name:"工作方式 · 画布设计"});
      const bar=page.locator("#preview-bar");
      const covered=()=>mode.evaluate(node=>{
        const {x,y,width,height}=node.getBoundingClientRect();
        return document.elementFromPoint(x+width/2,y+height/2)?.id==="preview-bar";
      });
      for(const viewport of [{width:1800,height:1000},{width:1440,height:900}]){
        await page.setViewportSize(viewport);
        // Same obstructing geometry, first without the preview marker.
        await bar.evaluate(node=>node.removeAttribute("data-cds-widget-root"));
        expect(await covered()).toBe(true);
        await bar.evaluate(node=>node.setAttribute("data-cds-widget-root",""));
        expect(await covered()).toBe(false);
        await mode.click();
        await page.getByRole("group",{name:"工作方式"}).waitFor();
        await page.getByRole("button",{name:"关闭菜单"}).click();
        await page.getByLabel("画布设计要求").fill("查看选区");
        await page.getByRole("button",{name:"准备画布操作"}).click({trial:true});
        await page.getByLabel("画布设计要求").fill("");
      }
      expect(requests).toHaveLength(0);
    }});
},20000);

test("discussion has review access only and a mode change invalidates in-flight preparation",async()=>{
  await require("./sol-panel-browser.cjs")({...config,briefDesk:true,scope:{target,documentRevision:7,contextRevision:1},
    handler:async(req:Request)=>req.method==="GET"?Response.json([],{headers}):Response.json({error:"测试已接收"}, {status:422}),
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("设计需求",{exact:true});
      await page.evaluate("window.changeDesk('discuss')");
      await box.fill("我想听听你的建议。");
      const button=page.getByRole("button",{name:"只讨论作品"});
      await button.click();
      await page.getByText("测试已接收",{exact:true}).waitFor();
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({target,conversation:{access:"review",message:"我想听听你的建议。"}});
      expect(requests[0]).not.toHaveProperty("conversation.inspectImage");
      await page.evaluate("window.beforeSolPrepare=()=>new Promise(resolve=>window.finishPrepare=resolve)");
      await button.click();
      await page.waitForFunction("!!window.finishPrepare");
      await page.evaluate("window.changeDesk('plan')");
      await page.getByRole("button",{name:"工作方式 · 设计方案"}).waitFor();
      await page.evaluate("window.finishPrepare()");
      await page.getByText(/会话或选区已切换/).waitFor();
      expect(requests).toHaveLength(1);
      expect(await box.inputValue()).toBe("我想听听你的建议。");
    }});
},20000);

test("an ambiguous canvas submission is read by its original mutation on reload and never resubmitted",async()=>{
  let mutation="", confirmed=false;
  const lookups:string[]=[];
  await require("./sol-panel-browser.cjs")({...config,objectPanel:true,objectDesk:true,scope:{selectedIds:[],revision:7},
    handler:async(req:Request)=>{
      if(req.method==="POST"){
        mutation=(await req.json()).mutationId;
        return Response.json({error:"传输中断，等待核对"},{status:502});
      }
      const lookup=new URL(req.url).searchParams.get("canvasMutation");
      if(lookup)lookups.push(lookup);
      return Response.json(confirmed && lookup===mutation?{
        id:"sco_"+"a".repeat(64),mutationId:mutation,status:"SUCCEEDED",revision:7,
        message:"查找标题",recommendation:"已核对旧任务",error:null,
      }:null);
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("画布设计要求");
      await box.fill("查找标题");
      await page.getByRole("button",{name:"准备画布操作"}).click();
      await page.getByText(/传输中断/).waitFor();
      await box.fill("还想修改字号");
      await box.press("Enter");
      expect(requests).toHaveLength(1);
      await page.reload();
      await page.getByText(/尚未找到这次提交/).waitFor();
      expect(lookups).toContain(mutation);
      confirmed=true;
      await page.getByRole("button",{name:"读取任务"}).click();
      await page.getByText("已核对旧任务").waitFor();
      expect(requests).toHaveLength(1);
      expect(lookups).toEqual([mutation,mutation]);
    }});
},20000);

test("revoking a visual grant during preparation invalidates the old request even after rechecking",async()=>{
  await require("./sol-panel-browser.cjs")({...config,briefDesk:true,scope:{target,documentRevision:7,contextRevision:1},
    handler:async(req:Request)=>req.method==="GET"?Response.json([],{headers}):Response.json({error:"测试已接收"}, {status:422}),
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("设计需求",{exact:true});
      await box.fill("请看看这件商品");
      const settings=page.getByRole("button",{name:"本轮设置"});
      await settings.click();
      const grant=page.getByRole("checkbox",{name:/允许模型检查/});
      await grant.check();
      await settings.click();
      await page.evaluate("window.beforeSolPrepare=()=>new Promise(resolve=>window.finishPrepare=resolve)");
      await box.press("Enter");
      await page.waitForFunction("!!window.finishPrepare");
      await settings.click();
      await grant.uncheck();
      await grant.check();
      await settings.click();
      expect(requests).toHaveLength(0);
      await page.evaluate("window.finishPrepare()");
      await page.getByText(/审稿范围已变化|测试已接收/).first().waitFor();
      expect(requests).toHaveLength(0);
      expect(await box.inputValue()).toBe("请看看这件商品");
      await page.evaluate("window.beforeSolPrepare=undefined");
      await box.press("Enter");
      await page.getByText("测试已接收",{exact:true}).waitFor();
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({conversation:{inspectImage:true}});
    }});
},20000);

test("only a matching preflight refusal unlocks the draft, an ambiguous 503 stays frozen",async()=>{
  let paused=true;
  await require("./sol-panel-browser.cjs")({...config,objectPanel:true,objectDesk:true,scope:{selectedIds:[],revision:7},
    handler:async(req:Request)=>{
      if(req.method==="GET")return Response.json(null,{headers:{"X-Sol-Canvas-Submit":paused?"paused":"ready"}});
      const {mutationId,message}=await req.json();
      const matched=message==="查找标题";
      return Response.json({error:matched?"本次请求未建单":"原提交待核对",code:"SOL_CANVAS_NOT_SUBMITTED",
        mutationId:matched?mutationId:crypto.randomUUID()}, {status:503});
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("画布设计要求");
      const button=page.getByRole("button",{name:"准备画布操作"});
      await box.fill("查找标题");
      await page.getByText(/暂未开放画布任务/).waitFor({timeout:3000});
      expect(await button.isDisabled()).toBe(true);
      expect(requests).toHaveLength(0);
      paused=false;
      await page.reload();
      await box.fill("查找标题");
      await button.click();
      await page.getByText("本次请求未建单",{exact:true}).waitFor();
      expect(await button.isEnabled()).toBe(true);
      expect(await box.inputValue()).toBe("查找标题");
      await box.fill("修改标题");
      await button.click();
      await page.getByText("原提交待核对",{exact:true}).waitFor();
      expect(await button.isDisabled()).toBe(true);
      await page.reload();
      await page.getByText(/尚未找到这次提交/).waitFor();
      await box.fill("保留未完成的文字");
      await box.press("Enter");
      expect(requests).toHaveLength(2);
    }});
},20000);

const queuedObject={id:"sco_"+"a".repeat(64),mutationId:crypto.randomUUID(),status:"PENDING",message:"只调整第二处标题",revision:7,error:null};
const activity={current:"model",partial:false,recent:[{action:"query_objects",result:"confirmed"},{action:"preview_objects",result:"blocked"}]};

test("an interrupted lookup keeps one progress list and restores only the question without resending",async()=>{
  const failed={...queuedObject,message:"这张图片哪里能优化？",status:"FAILED",error:"会话进程未正常结束",
    activity:{current:null,partial:false,recent:[
      {action:"query_objects",result:"confirmed",count:18},{action:"query_objects",result:"interrupted"}]}};
  await require("./sol-panel-browser.cjs")({...config,objectPanel:true,objectDesk:true,scope:{selectedIds:[],revision:7},
    handler:async()=>Response.json(failed),
    exercise:async(page:Page,requests:unknown[])=>{
      await page.getByText(/查找画布对象时中断了/).waitFor();
      const header=page.getByText("工作记录",{exact:true});
      expect(await header.count()).toBe(1);
      const steps=page.getByRole("list",{name:"本轮已记录的操作"});
      if(!await steps.isVisible())await header.click();
      await steps.getByText("已查询 18 次").waitFor();
      await steps.getByText("未收到结果").waitFor();
      expect(await steps.getByRole("listitem").count()).toBe(2);
      await page.getByRole("button",{name:"重新编辑原要求"}).click();
      expect(await page.getByLabel("画布设计要求").inputValue()).toBe(failed.message);
      expect(await page.getByRole("button",{name:"重新编辑原要求"}).count()).toBe(0);
      expect(requests).toHaveLength(0);
    }});
},20000);

test("withdraws only a pending entry and restores only text on demand, never overwriting the next draft",async()=>{
  let cancelled=false;
  await require("./sol-panel-browser.cjs")({...config,objectPanel:true,objectDesk:true,scope:{selectedIds:[],revision:7},
    handler:async(req:Request)=>{
      if(req.method==="POST")cancelled=true;
      return Response.json(cancelled ? {...queuedObject,status:"FAILED",cancelledBeforeStart:true,error:"已撤回排队任务，尚未开始执行。"} : queuedObject);
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("画布设计要求");
      const button=page.getByRole("button",{name:"撤回排队任务"});
      await button.waitFor();
      await box.fill("这句话留在草稿里");
      await button.click();
      await page.getByText("已撤回排队任务，尚未开始执行。",{exact:true}).waitFor();
      expect(await box.inputValue()).toBe("这句话留在草稿里");
      const restore=page.getByRole("button",{name:"重新编辑原要求"});
      expect(await restore.count()).toBe(0);
      await box.clear();
      await restore.click();
      expect(await box.inputValue()).toBe(queuedObject.message);
      expect(await button.count()).toBe(0);
      expect(requests).toEqual([{action:"cancel-queued-objects",id:queuedObject.id,mutationId:queuedObject.mutationId}]);
    }});
},20000);

test("a worker winning the claim leaves the original id active, with no false cancellation or redispatch",async()=>{
  let claimed=false,finished=false;
  await require("./sol-panel-browser.cjs")({...config,objectPanel:true,objectDesk:true,scope:{selectedIds:[],revision:7},
    handler:async(req:Request)=>{
      if(req.method==="POST"){
        claimed=true;
        return Response.json({error:"任务已离开队列，未撤回。请查看最新进度。"},{status:409});
      }
      return Response.json(finished?{...queuedObject,status:"SUCCEEDED",recommendation:"已核对原任务",activity:{...activity,current:null}}
        :claimed?{...queuedObject,status:"RUNNING",activity}:queuedObject);
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const button=page.getByRole("button",{name:"撤回排队任务"});
      await button.click();
      await page.getByText(/已离开队列/).waitFor();
      await page.getByText("等待模型回复…",{exact:true}).click();
      const steps=page.getByRole("list",{name:"本轮已记录的操作"});
      await steps.getByText("未执行").waitFor();
      expect(await steps.getByText("查找画布对象").isVisible()).toBe(true);
      expect(await button.count()).toBe(0);
      expect(await page.getByText(/已撤回排队任务/).count()).toBe(0);
      const box=page.getByLabel("画布设计要求");
      await box.fill("补充意图");
      await box.press("Enter");
      finished=true;
      await page.getByText("已核对原任务",{exact:true}).waitFor();
      expect(await box.inputValue()).toBe("补充意图");
      expect(await page.getByText(/已离开队列/).count()).toBe(0);
      expect(requests).toHaveLength(1);
    }});
},20000);

test("design dialogue reports compaction, keeps the next draft and shows verified history after completion",async()=>{
  const receipt={id:"spb_"+"a".repeat(64),mutationId:crypto.randomUUID(),status:"RUNNING",target,product:"通勤手提袋",brand:"",
    documentRevision:7,contextRevision:1,createdAt:new Date().toISOString(),error:null,result:null,
    activity:{recent:[{action:"read_reference",result:"empty"}],partial:true,current:"summary"}};
  let finished=false;
  await require("./sol-panel-browser.cjs")({...config,briefDesk:true,scope:{target,documentRevision:7,contextRevision:1},
    handler:async()=>Response.json([finished?{...receipt,status:"FAILED",error:"本次未取得完整方案",activity:{...receipt.activity,current:null}}:receipt],{headers}),
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("设计需求",{exact:true});
      await page.getByText("整理上下文…",{exact:true}).click();
      const steps=page.getByRole("list",{name:"本轮已记录的操作"});
      await steps.getByText("未找到").waitFor();
      await box.fill("保留原色");
      await box.press("Enter");
      finished=true;
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await page.getByText("工作记录",{exact:true}).waitFor();
      expect(await steps.isVisible()).toBe(true);
      expect(await box.inputValue()).toBe("保留原色");
      expect(requests).toHaveLength(0);
    }});
},20000);
