// Run only from sol-delivery-session.integration.ts. Block network access before
// loading the production DSH sidecar and feed fixed responses through its SDK.
import assert from "node:assert/strict";
import { Socket, Server } from "node:net";
import { syncBuiltinESMExports } from "node:module";
Socket.prototype.connect = Server.prototype.listen = () => { throw Error("Network disabled in this test"); };
syncBuiltinESMExports();

const sourceId = "shape:product";
const steps = process.env.SOL_REPAIR_ONLY === "1" ? [
  {fields:{"delivery.sizes":["square","portrait","landscape"]}},
] : [
  [["skill",{name:"targeted-revision"}]],
  [["inspect_visual",{}],["query_objects",{mode:"read",id:sourceId}]],
  {primarySkill:"targeted-revision",delivery:{sourceId,title:"替代标题",layout:"editorial",sizes:["square"]}},
];
const critique = [
  [["skill",{name:"design-critique"}]],
  [["inspect_visual",{}],["observe_canvas",{}]],
  {primarySkill:"design-critique",recommendation:"标题与商品的距离偏近。",editInstruction:null},
];
let step = 0;
let frameReview = false;
let study;
const product = ["skill",{name:"product-imagery"}];
const research = ["skill",{name:"design-research"}];
const read = ["read_reference",{ref:"R-studio"}];
const drafts = {primarySkill:"product-imagery",design:{items:[
  {title:"器物局部",ratio:"1:1",direction:"用窄侧光突出主体表面的纹理。"},
  {title:"清晨",ratio:"16:9",direction:"主体在左，右侧墙面保留晨光和留白。"},
]}};
const studies = {
  begin:[[product,research],[read],{primarySkill:"design-research",recommendation:"已读取工作室用光案例。"}],
  miss:[[research],[read],drafts],
  finish:[[research,product],[read],drafts],
};
globalThis.fetch = async (input, init) => {
  const req = new Request(input,init);
  assert.equal(req.url,"http://127.0.0.1:1/v1/chat/completions");
  const body = await req.json();
  if(step===0)frameReview=JSON.stringify(body.messages).includes("仅点评茶叶海报");
  if (step===0) study=Array.from(JSON.stringify(body.messages).matchAll(/study-(begin|miss|finish)/g)).at(-1)?.[1];
  if (step === 2 && study) {
    const result=JSON.parse(body.messages.at(-1).content);
    assert.deepEqual(result.currentProductionSkills,study==="miss" ? [] : ["product-imagery"]);
    assert.match(result.designStep,study==="miss" ? /本轮还没有制作技能/ : /无需重复加载/);
    assert.equal(result.remaining,0);
  } else if (step === 2) {
    const observed = JSON.parse(body.messages.find(item => item.tool_call_id === "offline_2_0").content);
    if(frameReview){
      assert.equal(observed.rendered.frameId,"shape:poster");
      assert.equal(observed.rendered.receiptState,"valid");
      assert.equal(observed.checkedHash,"a".repeat(64));
      const canvas=JSON.parse(body.messages.find(item=>item.tool_call_id==="offline_2_1").content);
      assert.equal(canvas.overview.editable,false);
      assert.deepEqual(canvas.overview.selectedIds,["shape:poster"]);
    } else assert.deepEqual(observed,{versionId:null, checkedHash:null, evidence:[]});
  }
  const response = (study ? studies[study] : frameReview ? critique : steps)[step++];
  assert(response);
  const tools = Array.isArray(response);
  const payload = tools ? { tool_calls:response.map(([name,args], index)=>({
    index, id:(study??"offline")+"_"+step+"_"+index, type:"function", function:{name,arguments:JSON.stringify(args)},
  })) } : {content:JSON.stringify(response)};
  const event = (delta, finish_reason) => "data: " + JSON.stringify({
    id:"offline-"+step,model:"synthetic",object:"chat.completion.chunk",created:1,
    choices:[{index:0,delta,finish_reason}],
  }) + "\n\n";
  return new Response(event({role:"assistant",...payload},null) +
    event({},tools?"tool_calls":"stop") + "data: [DONE]\n\n",
  {status:200,headers:{"Content-Type":"text/event-stream"}});
};
await import("../../sol-session/sidecar.mjs");
