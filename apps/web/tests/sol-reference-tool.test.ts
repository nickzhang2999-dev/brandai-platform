import {expect,it,vi} from "vitest";
import {createReferenceTool} from "../src/lib/sol-reference-tool";
import {ApiException} from "../src/lib/api-exception";
import type {SolReferenceSearch} from "@brandai/contracts";

const query:SolReferenceSearch={kind:"inspiration",query:"夏季",year:null};
const history={...query,kind:"campaign" as const};
const card={kind:"campaign" as const,id:"ref",version:"a".repeat(64)};
const empty=(search:SolReferenceSearch)=>({sources:{search,selected:null,candidates:[],currentOnly:false},cards:[]});
it("returns empty then actionable evidence from another authorized source",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>q.kind==="campaign"?{
    sources:{...empty(q).sources,candidates:[card],selected:card},
    cards:[{title:"夏季活动",style:["留白"],date:null}]}:empty(q));
  const tool=createReferenceTool(async()=>{},lookup);
  expect(await tool.search(query)).toMatchObject({status:"empty"});
  expect(await tool.search(history)).toMatchObject({status:"selected",cards:[{style:["留白"]}]});
  expect(tool.sources?.selected).toEqual(card);
});
it("limits attempts and rejects duplicate or out-of-scope arguments",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{},lookup);
  expect(await tool.search({...query,workspaceId:"other"})).toMatchObject({status:"invalid_query"});
  await tool.search(query);
  expect(await tool.search(query)).toMatchObject({status:"duplicate"});
  await tool.search(history);await tool.search({...query,query:"海报"});
  expect(await tool.search({...query,query:"活动"})).toMatchObject({status:"limit"});
  expect(lookup).toHaveBeenCalledTimes(3);
});
it.each([[new ApiException(403,"private"),"denied"],[new Error("internal"),"unavailable"]] as const)(
  "reports lookup failures separately from an empty result",async(error,status)=>{
    const tool=createReferenceTool(async()=>{},async()=>{throw error;});
    expect(await tool.search(query)).toMatchObject({status});
    expect(tool.sources?.selected).toBeNull();
});
it("stops before reading when project access has been revoked",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  const tool=createReferenceTool(async()=>{throw new ApiException(403,"revoked");},lookup);
  await expect(tool.search(query)).rejects.toThrow("revoked");
  expect(lookup).not.toHaveBeenCalled();
});

it("restores a named title and discovers history even when the model guesses another topic",async()=>{
  const lookup=vi.fn(async(q:SolReferenceSearch)=>empty(q));
  await createReferenceTool(async()=>{},lookup,"参考品牌历史活动《北岸灯具 春季上市》，给我三个方向").search(query);
  expect(lookup.mock.calls[0]?.[0]).toMatchObject({kind:"campaign",mode:"exact",query:"北岸灯具 春季上市"});
  await createReferenceTool(async()=>{},lookup,"参考历史设计案例，给三个方向").search(query);
  expect(lookup.mock.calls[1]?.[0]).toMatchObject({kind:"campaign",mode:"structured",query:""});
});
