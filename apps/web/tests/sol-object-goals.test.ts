import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { canvasEndState, resolveCanvasEdit, SolCanvasTaskRequest } from "@brandai/contracts";
import { emptyOwnedDocument } from "../src/lib/owned-canvas-model";
import { previewSolObjects, querySolObjects, solObjectReadback } from "../src/lib/sol-object-harness";

const id="shape:one",other="shape:two";
const doc=emptyOwnedDocument();
doc.items=[id,other].map((key,n)=>({id:key,kind:"shape",shape:"ellipse",x:n*260,y:60,w:120,h:240,
  opacity:1,rotation:Math.PI/12}));
const request={action:"plan-objects",revision:3,mutationId:randomUUID(),selectedIds:[id],
  message:"请观察选中台灯图层，检查它是否竖直。若有倾斜，请自主选择适当的画布工具把它扶正，保持中心、原稿和标题不动。"};
const rotate={id,action:"rotate",degrees:0};
const move={id,action:"move",dx:6,dy:0};

it("reports absolute degrees across reads, previews and the terminal composite, never authorizing the opposite tilt",()=>{
  const goals=canvasEndState(request);
  expect(goals).toEqual({ids:[id],degrees:0,keepCenter:true,onlyTargets:true});
  const read=querySolObjects(doc,{mode:"read",id},[id]);
  expect(read).toMatchObject({degrees:15});
  expect(read).not.toHaveProperty("rotationRadians");
  expect(previewSolObjects(doc,[{...rotate,degrees:-15}],goals))
    .toMatchObject({ok:false,code:"goal_mismatch",field:"degrees",expected:0,actual:-15});
  expect(previewSolObjects(doc,[rotate,move],goals)).toMatchObject({ok:false,field:"center"});
  expect(previewSolObjects(doc,[rotate,{...move,id:other}],goals)).toMatchObject({ok:false,field:"onlyTargets"});
  const plan=previewSolObjects(doc,[move,rotate,{...move,dx:-6}],goals);
  expect(plan.ok).toBe(true);
  if(plan.ok)expect(solObjectReadback(plan.document,[id])).toMatchObject([{degrees:0}]);
  expect(doc.items[0]?.rotation).toBe(Math.PI/12);
});

it("checks all explicit targets, including untouched ones, and rejects conflicting or unbound constraints",()=>{
  const body={...request,selectedIds:[id,other],constraints:{degrees:-25,keepSize:true}};
  const goals=canvasEndState(SolCanvasTaskRequest.parse(body));
  const pair=[{...rotate,degrees:-25},{...rotate,id:other,degrees:-25}];
  expect(previewSolObjects(doc,pair.slice(0,1),goals)).toMatchObject({ok:false,field:"degrees",id:other});
  expect(previewSolObjects(doc,[...pair,{id,action:"resize",width:96,height:240}],goals))
    .toMatchObject({ok:false,field:"size"});
  expect(previewSolObjects(doc,pair,goals).ok).toBe(true);
  expect(SolCanvasTaskRequest.safeParse({...body,selectedIds:[]}).success).toBe(false);
  expect(SolCanvasTaskRequest.safeParse({...body,selectedIds:[id]}).success).toBe(false);
  expect(SolCanvasTaskRequest.safeParse({...body,constraints:{ids:[other],degrees:0}}).success).toBe(false);
});

it("does not guess a target for free text, negations or quoted copy",()=>{
  for(const message of ["不要扶正，保留原来的角度","标题改成“扶正”","能否扶正？","检查它是否竖直","只想了解构图"])
    expect(canvasEndState({...request,message})).toBeUndefined();
  expect(canvasEndState({...request,selectedIds:[]})).toBeUndefined();
  expect(canvasEndState({...request,message:"第二个",candidateId:other})).toEqual({ids:[other],onlyTargets:true});
});

it("retains an unresolved edit across a new search without trusting client intent or stale candidates",()=>{
  const initial={message:"把活动标题改成“午后清风”",selectedIds:[id,other],constraints:{keepSize:true,keepCenter:true} as const};
  const ask=resolveCanvasEdit(initial)!;
  const search=resolveCanvasEdit({message:"沿用目标，在当前版本重新查找",selectedIds:[other,id]},ask.intent)!;
  expect(search.intent.message).toBe(initial.message);
  const choose={message:"按原要求修改我指定的对象。",candidateId:other,selectedIds:[]};
  const answer=resolveCanvasEdit(choose,search.intent)!;
  expect(answer.goals).toEqual({ids:[other],keepCenter:true,keepSize:true,onlyTargets:true});
  expect(previewSolObjects(doc,[{...move,id:other}],answer.goals)).toMatchObject({ok:false,field:"center"});
  expect(previewSolObjects(doc,[{id:other,action:"resize",width:60,height:240}],answer.goals)).toMatchObject({ok:false,field:"size"});
  expect(resolveCanvasEdit({...choose,candidateId:"shape:outside"},search.intent)).toBeNull();
  expect(resolveCanvasEdit({message:"查找",selectedIds:[id]},search.intent)).toBeNull();
  expect(resolveCanvasEdit({...choose,constraints:{degrees:35}},{message:"扶正"})).toBeNull();
  expect(SolCanvasTaskRequest.safeParse({...request,editIntent:ask.intent}).success).toBe(false);
  const source=resolveCanvasEdit({message:"只修改指定标题，保持尺寸",selectedIds:[id]})!;
  expect(resolveCanvasEdit(choose,source.intent)?.goals).toEqual({ids:[other],keepSize:true,onlyTargets:true});
});
