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
globalThis.fetch = async (input, init) => {
  const req = new Request(input,init);
  assert.equal(req.url,"http://127.0.0.1:1/v1/chat/completions");
  const body = await req.json();
  if(step===0)frameReview=JSON.stringify(body.messages).includes("仅点评茶叶海报");
  if (step === 2) {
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
  const response = (frameReview ? critique : steps)[step++];
  assert(response);
  const tools = Array.isArray(response);
  const payload = tools ? { tool_calls:response.map(([name,args], index)=>({
    index, id:"offline_"+step+"_"+index, type:"function", function:{name,arguments:JSON.stringify(args)},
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
