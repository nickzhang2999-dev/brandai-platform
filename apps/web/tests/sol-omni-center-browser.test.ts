import {expect, it} from "vitest";
import type {Page} from "playwright";
import { OmniCenter, OmniCenterAction, OmniSettings, SolPosterInput, SolPosterReceipt } from "@brandai/contracts";
import {parseSlot} from "../src/components/owned-canvas/sol-desk-draft";

const test = it.skipIf(!process.env.TEST_CHROME);
const workspaceId = "studio", projectId = "journey", userId = "owner";
const target = {shapeId:"shape:archive",assetSha256:"a".repeat(64)};
const brief = {workspaceId,projectId,userId,endpoint:"/api/workspaces/studio/projects/journey/sol-poster-brief",briefDesk:"persist",
  scope:{target,documentRevision:7,contextRevision:1}};
const headers = {"X-Sol-Conversation":"1","X-Sol-Agent":"1","X-Sol-Pilot":"1","X-Sol-Omni-Methods":"1",
  "X-Sol-Omni-Plan":"1","X-Sol-Omni-Fallback":"1","X-Sol-Pilot-Budget":JSON.stringify(
    Object.fromEntries(["text","generate","edit","vision"].map(k=>[k,{limit:8,used:0,state:"available"}])))};
const baseRow = { ...brief.scope, id:"spb_"+"1".repeat(64), mutationId:crypto.randomUUID(), createdAt:new Date().toISOString(),
  status:"SUCCEEDED",error:null,brand:"案例品牌",product:"青釉瓶",result:null };

it("keeps the scope of a standalone draft without persisting method text, evidence or previous grants", () => {
  const pin = {ids:[target.shapeId],revision:7};
  const current = {text:"请使用侧光",pin,research:"standalone"};
  expect(parseSlot(JSON.stringify({current:{...current,methodAccess:"verified",review:"旧方法",inspectImage:true}})).current)
    .toEqual(current);
});

function archiveCenter() {
  return OmniCenter.parse({revision:4,policy:{receiveEnabled:true,autoSync:true,intervalMinutes:30,allowSearch:true,allowRead:true,
    allowPlan:true,allowImages:true,independentFallback:true},publisher:{source:"archive",enabled:true,automaticAllowed:false,
    canManage:false,canSync:false,lastSyncAt:null,lastWithdrawalAt:null,lastReceipt:null},methods:{configured:false},canProbe:false,probe:null,sync:null});
}

test("admin distinguishes an archive, saves only allowed policy changes and follows the submitted task", async () => {
  const state = archiveCenter();
  let showProgress = false;
  let fail = false;
  await require("./sol-panel-browser.cjs")({adminCenter:true,endpoint:"/api/admin/inspiration/omni",
    handler:async(req:Request)=>{
      if(req.method==="GET"){
        if (state.probe && showProgress) state.probe={...state.probe,status:"SUCCEEDED",publisher:true,methods:true,message:"方法库连接成功，暂无可见内容。"};
        return Response.json(state);
      }
      if(req.method==="PUT"){
        const {revision,policy}=OmniSettings.parse(await req.json());
        if (revision!==state.revision) return Response.json({error:"请重新核对"},{status:409});
        state.revision++; state.policy=policy; return Response.json(state);
      }
      const {action}=OmniCenterAction.parse(await req.json());
      if(fail) return Response.json({error:"response lost"},{status:502});
      const id="request-"+action;
      const at=new Date().toISOString();
      if(action==="probe") state.probe={id,status:"RUNNING",at,message:null};
      else {
        state.sync={id,status:"SUCCEEDED",at,message:null};
        state.publisher.lastSyncAt=at;
        state.publisher.lastReceipt={added:14,updated:3,removed:2,unchanged:121};
      }
      return Response.json({taskId:id},{status:202});
    },
    exercise:async(page:Page,requests:unknown[])=>{
      await page.getByText("固定归档",{exact:true}).waitFor();
      const button=(name:string)=>page.getByRole("button",{name,exact:true});
      expect(await button("测试连接").isDisabled()).toBe(true);
      expect(await button("核对固定归档").isDisabled()).toBe(true);
      const reception=page.getByRole("switch",{name:"接收最新灵感",exact:true});
      expect(await reception.isChecked()).toBe(false);
      expect(await reception.isDisabled()).toBe(true);
      expect(await page.getByRole("radiogroup",{name:"接收方式"}).count()).toBe(0);
      await page.getByRole("switch",{name:"主动检索 Omni 方法"}).click();
      for(const name of ["阅读方法详情","在文字方案中引用研究成果"]){
        const toggle=page.getByRole("switch",{name});
        expect(await toggle.isDisabled()).toBe(true);
        expect(await toggle.isChecked()).toBe(false);
      }
      state.revision++;
      await button("保存设置").click();
      await button("载入最新设置").click();
      expect(state.policy.allowRead).toBe(true);
      state.publisher={...state.publisher,source:"publisher",canManage:true,automaticAllowed:true,canSync:true};
      state.methods.configured=state.canProbe=true;
      await button("刷新状态").click();
      await button("立即同步").waitFor();
      await page.getByLabel("同步周期",{exact:true}).selectOption("60");
      await page.getByRole("switch",{name:"服务异常时独立构思"}).click();
      expect(await button("立即同步").isDisabled()).toBe(true);
      await button("保存设置").click();
      await page.getByText("设置已保存。").waitFor();
      expect(state.policy).toMatchObject({intervalMinutes:60,independentFallback:false});
      await button("测试连接").click();
      await page.getByText(/连接测试 · 执行中/).waitFor();
      expect(await button("立即同步").isDisabled()).toBe(true);
      showProgress=true;
      await button("刷新状态").click();
      await page.getByText("方法库连接成功，暂无可见内容。").waitFor();
      await button("立即同步").click();
      await page.getByText(/同步任务 · 已完成/).waitFor();
      expect(await page.locator("dd").allTextContents()).toEqual(["14","3","2","121"]);
      expect(requests).toHaveLength(4);
      expect(requests.slice(2)).toEqual([{action:"probe",revision:6},{action:"sync",revision:6}]);
      expect(await page.getByText("上次测试通过").count()).toBe(2);
      fail=true;
      await button("测试连接").click();
      await page.getByText(/本次连接测试未收到任务编号/).waitFor();
      await button("刷新状态").click();
      await page.getByText(/历史记录 · 连接测试/).waitFor();
      expect(await page.getByText("上次测试通过").count()).toBe(0);
      expect(await button("测试连接").isDisabled()).toBe(true);
      expect(requests).toHaveLength(5);
    }});
},30000);

test("the reception switch pauses manual and scheduled imports, retains preferences and honors manual-only service", async () => {
  const state = archiveCenter();
  state.publisher={...state.publisher,source:"publisher",canManage:true,automaticAllowed:true,canSync:true};
  const original=state.policy;
  await require("./sol-panel-browser.cjs")({adminCenter:true,endpoint:"/api/admin/inspiration/omni",
    handler:async(req:Request)=>{
      if(req.method==="GET") return Response.json(state);
      if(req.method!=="PUT") return Response.json({error:"意外发起同步"},{status:400});
      const update=OmniSettings.parse(await req.json());
      if(update.revision!==state.revision) return Response.json({error:"版本已更改"},{status:409});
      state.revision++;
      state.policy=update.policy;
      state.publisher.canSync=state.publisher.canManage && state.policy.receiveEnabled;
      return Response.json(state);
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const master=page.getByRole("switch",{name:"接收最新灵感",exact:true});
      const sync=page.getByRole("button",{name:"立即同步"});
      const cycle=page.getByLabel("同步周期",{exact:true});
      const auto=page.getByRole("radio",{name:"自动接收"});
      const manual=page.getByRole("radio",{name:"手动接收"});
      const save=async()=>{
        await page.getByRole("button",{name:"保存设置"}).click();
        await page.getByText("设置已保存。").waitFor();
      };
      await cycle.selectOption("120");
      await master.click();
      expect(await auto.count()).toBe(0);
      expect(await sync.isDisabled()).toBe(true);
      await save();
      expect(state.policy).toEqual({...original,receiveEnabled:false,intervalMinutes:120});
      await page.reload();
      await page.getByText(/已暂停接收新灵感/).waitFor();
      expect(await master.isChecked()).toBe(false);
      expect(await sync.isDisabled()).toBe(true);
      await master.click();
      expect(await auto.isChecked()).toBe(true);
      expect(await cycle.inputValue()).toBe("120");
      await manual.click();
      expect(await cycle.count()).toBe(0);
      expect(await sync.isDisabled()).toBe(true);
      await save();
      expect(state.policy).toEqual({...original,autoSync:false,intervalMinutes:120});
      await page.locator('button:enabled').filter({hasText:"立即同步"}).waitFor();
      await auto.click();
      await save();
      expect(state.policy).toEqual({...original,intervalMinutes:120});
      state.publisher.automaticAllowed=false;
      await page.reload();
      await page.getByText("当前服务只允许手动接收。").waitFor();
      expect(await manual.isChecked()).toBe(true);
      expect(await auto.isDisabled()).toBe(true);
      expect(await cycle.count()).toBe(0);
      await master.click();
      await save();
      await master.click();
      expect(await manual.isChecked()).toBe(true);
      expect(await auto.isDisabled()).toBe(true);
      await save();
      expect(state.policy).toEqual({...original,intervalMinutes:120});
      state.publisher={...state.publisher,source:"unconfigured",canManage:false,canSync:false};
      await page.reload();
      await page.getByText(/请由部署管理员核对/).waitFor();
      expect(await master.isDisabled()).toBe(true);
      expect(await master.isChecked()).toBe(false);
      expect(await sync.isDisabled()).toBe(true);
      expect(requests).toHaveLength(5);
    }});
},30000);

test("Sol exposes three research modes, blocks unavailable deep study and keeps the same draft", async () => {
  let available=false;
  await require("./sol-panel-browser.cjs")({...brief,
    handler:async(req:Request)=>req.method==="GET"
      ?Response.json([SolPosterReceipt.parse({...baseRow,researchMode:"auto",researchStatus:"fallback",
        memoryEvidence:[{id:"prior-entry",version:1,scope:"product",source:"manual",category:"layout",confirmedAt:new Date().toISOString()}]})],
        {headers:{...headers,"X-Sol-Omni-Methods":available?"1":"0"}})
      :Response.json({error:"测试已接收"},{status:422}),
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("设计需求",{exact:true});
      const menu=page.getByRole("button",{name:/灵感研究 ·/});
      const pick=(name:string)=>page.getByRole("button",{name,exact:true});
      await page.getByText(/本轮沿用已获准的资料构思/).waitFor();
      await box.fill("给青釉瓶规划一张方形主图");
      await menu.click();
      expect(await pick("深度研究").isDisabled()).toBe(true);
      await pick("独立创作").click();
      await page.reload();
      await pick("灵感研究 · 独立创作").waitFor();
      await box.press("Enter");
      expect(requests).toHaveLength(0);
      await pick("从新需求开始，保留当前输入").click();
      await box.press("Enter");
      await page.getByText("测试已接收").waitFor();
      expect(SolPosterInput.parse(requests[0]).conversation).toEqual({researchMode:"independent",access:"suggest",message:"给青釉瓶规划一张方形主图"});
      available=true;
      await pick("刷新记录").click();
      await menu.click();
      await pick("深度研究").click();
      await box.press("Enter");
      await page.getByText("测试已接收").waitFor();
      expect(SolPosterInput.parse(requests[1]).conversation?.researchMode).toBe("deep");
      available=false;
      await pick("刷新记录").click();
      await page.getByText(/本项目暂未开放 Omni 方法研究/).waitFor();
      await box.press("Enter");
      expect(requests).toHaveLength(2);
      expect(await box.inputValue()).toBe("给青釉瓶规划一张方形主图");
      await menu.click();
      await pick("自动研究").click();
      await box.press("Enter");
      await page.getByText("测试已接收").waitFor();
      expect(SolPosterInput.parse(requests[2]).conversation?.researchMode).toBe("auto");
      await page.evaluate("window.changeDesk('discuss')");
      await pick("工作方式 · 仅讨论").waitFor();
      expect(await menu.count()).toBe(0);
    }});
},30000);

test("only a verified method permits an opt-in independent draft with no previous prose, history or automatic send",async()=>{
  const row=SolPosterReceipt.parse({...baseRow,methodAccess:"check",researchMode:"deep",
    styleReference:{assetId:"past-style",name:"旧风格"}});
  const verified=SolPosterReceipt.parse({...row,methodAccess:"verified",researchStatus:"applied",
    review:{recommendation:"文字研究专用内容",editInstruction:null,versionId:null,checkedHash:null,evidence:[],
      methodUses:[{methodId:"em_"+"d".repeat(32),version:1,validation:"hypothesis",application:"透过分镜安排呼吸感",check:"检查信息节奏",
        basis:{ref:"o3.2",revision:4,reason:"画面之间的留白能区隔不同卖点"}}]}});
  const ticket=crypto.randomUUID();
  await require("./sol-panel-browser.cjs")({...brief,
    handler:async(req:Request)=>{
      if(req.method==="GET")return Response.json([row],{headers});
      if(new URL(req.url).searchParams.has("methodCheck")){
        const body=await req.json();
        return body.ticket===ticket ? Response.json(verified) : Response.json({ticket},{status:202});
      }
      return Response.json({error:"已读取新需求"},{status:422});
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const box=page.getByLabel("设计需求",{exact:true});
      await page.getByText(/文字方案已采用所列方法/).waitFor();
      await page.getByText("待试验 · 方法 v1").waitFor();
      await page.getByText(/观察 o3\.2 · 修订 4/).waitFor();
      await page.getByText(/画面之间的留白能区隔不同卖点/).waitFor();
      await page.getByText("用我的设计选择准备新稿").click();
      const fill=page.getByRole("button",{name:"填入新需求，暂不发送"});
      expect(await fill.isDisabled()).toBe(true);
      await page.getByLabel("光线").selectOption("柔和侧光");
      await page.getByLabel("画幅").selectOption("4:5");
      await box.fill("已有草稿请勿覆盖");
      expect(await fill.isDisabled()).toBe(true);
      await box.fill("");
      await fill.click();
      await page.getByText(/已填入你的选择/).waitFor();
      expect(requests).toHaveLength(2);
      const value=await box.inputValue();
      expect(value).toContain("柔和侧光、4:5");
      expect(value).not.toMatch(/文字研究专用内容|透过分镜|检查信息|区隔不同卖点|o3\.2|em_/);
      const storage=await page.evaluate(()=>JSON.stringify(sessionStorage));
      expect(storage).not.toMatch(/文字研究专用内容|透过分镜|检查信息|区隔不同卖点|o3\.2|em_/);
      await page.reload();
      await page.getByText(/已填入你的选择/).waitFor();
      expect(requests).toHaveLength(2);
      await box.press("Enter");
      await page.getByText("已读取新需求").waitFor();
      const texts=requests.filter((request:any)=>request.conversation);
      expect(texts).toHaveLength(1);
      const sent=SolPosterInput.parse(texts[0]);
      expect(sent.conversation).toEqual({access:"suggest",researchMode:"independent",message:value});
      expect(sent.styleAssetId).toBeUndefined();
    }});
},30000);

test("a method review rejects a different target and hides the old answer when rechecking is denied",async()=>{
  const row=SolPosterReceipt.parse({...baseRow,methodAccess:"check",researchMode:"deep"});
  const verified=SolPosterReceipt.parse({...row,methodAccess:"verified",researchStatus:"read",
    review:{recommendation:"原来的边光遮住皮纹，改为提亮背景。",editInstruction:null,versionId:null,checkedHash:null,evidence:[]}});
  let stage:"wrong"|"allowed"|"denied"="wrong";
  let ticket="";
  await require("./sol-panel-browser.cjs")({...brief,
    handler:async(req:Request)=>{
      if(req.method==="GET")return Response.json([row],{headers});
      const body=await req.json();
      if(!body.ticket){
        ticket=crypto.randomUUID();
        return Response.json({ticket},{status:202});
      }
      if(body.ticket!==ticket || stage==="denied")return Response.json({error:"当前来源不可用"},{status:409});
      return Response.json(stage==="wrong" ? {...verified,target:{...target,shapeId:"shape:unrelated"}} : verified);
    },
    exercise:async(page:Page,requests:unknown[])=>{
      const warning=page.getByText(/暂时无法核对来源，已隐藏相关建议/);
      const answer=page.getByText(verified.review!.recommendation);
      await warning.waitFor();
      expect(await answer.count()).toBe(0);
      stage="allowed";
      await page.getByRole("button",{name:"重新核对",exact:true}).click();
      await page.getByText(/已读方法详情，本轮未标注采用/).waitFor();
      await answer.waitFor();
      stage="denied";
      await page.getByRole("region",{name:"Omni 方法研究"}).getByRole("button",{name:"收起",exact:true}).click();
      await page.getByRole("button",{name:"核对并查看",exact:true}).click();
      await warning.waitFor();
      expect(await answer.count()).toBe(0);
      expect(await page.getByText("用我的设计选择准备新稿").count()).toBe(0);
      expect(await page.evaluate(()=>JSON.stringify([sessionStorage,localStorage]))).not.toContain("边光遮住皮纹");
      expect(requests).toHaveLength(6);
    }});
},30000);
