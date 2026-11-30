import test from "node:test";
import assert from "node:assert/strict";
import {lunaToolEndpoint, lunaToolRequest} from "../luna-tool-request.mjs";

const base = "https://pilot.example.test/v1";
const model = "gpt-6-luna";
const body = {model, messages:[{role:"user", content:"Read the brand rules"}], stream:true, reasoning_effort:"high",
  tools:[{type:"function", function:{name:"read_brand", parameters:{type:"object"}}}], tool_choice:"auto"};
function request(payload) {
  const text = JSON.stringify(payload);
  return new Request(base+"/chat/completions", {method:"POST", redirect:"error", body:text,
    headers:{"content-type":"application/json", "content-length":String(Buffer.byteLength(text)), authorization:"Bearer fixture"}});
}

test("requires the exact opted-in bound HTTPS gateway and model", () => {
  const url = new URL(base+"/");
  assert.equal(lunaToolEndpoint(url, model, true, base), base+"/chat/completions");
  for (const args of [[url,model,false,base], [url,"other",true,base], [url,model,true,undefined],
    [url,model,true,base+"/other"], [new URL("https://other.example.test/v1"),model,true,base],
    [new URL("http://127.0.0.1/v1"),model,true,"http://127.0.0.1/v1"]]) {
    assert.equal(lunaToolEndpoint(...args), null);
  }
});

test("wire request keeps function tools, messages, stream and auth", async () => {
  for (const previous of ["medium", undefined]) {
    const r = request({...body, reasoning_effort:previous});
    const fixed = await lunaToolRequest(r);
    assert.deepEqual(await fixed.json(), {...body, reasoning_effort:"none"});
    assert.equal(fixed.url,r.url);
    assert.equal(fixed.redirect,"error");
    assert.equal(fixed.headers.get("authorization"),"Bearer fixture");
    assert.equal(fixed.headers.has("content-length"),false);
  }
});

test("other model, no function tools or disabled tools keep original body and effort", async () => {
  for (const change of [{model:"other"},{tools:[]},{tools:undefined},{tools:[{type:"custom"}]},
    {tool_choice:"none"},{reasoning_effort:"none"}]) {
    const r=request({...body,...change});
    assert.equal(await lunaToolRequest(r),r);
    assert.deepEqual(await r.json(),JSON.parse(JSON.stringify({...body,...change})));
  }
});
