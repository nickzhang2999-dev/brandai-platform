import {expect, it} from "vitest";
import type { Page } from "playwright";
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
  for(const malformed of [{text:"x"}, {...current,pin:{...pin,ids:[...pin.ids,...pin.ids]}}, {...current,text:"x".repeat(601)}]){
    expect(parseSlot(JSON.stringify({current:malformed})).current).toEqual({text:""});
  }
});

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
