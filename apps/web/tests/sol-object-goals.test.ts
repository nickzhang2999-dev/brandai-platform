import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { canvasEndState, resolveCanvasEdit, SolCanvasTaskRequest } from "@brandai/contracts";
import { emptyOwnedDocument } from "../src/lib/owned-canvas-model";
import { previewSolObjects, querySolObjects, solObjectReadback, solObjectCandidates } from "../src/lib/sol-object-harness";
import { matchesChoice, pendingTextChoice, requestedTextCopy, needsTextChoice } from "../src/lib/sol-object-choice";

const id="shape:one",other="shape:two";
const doc=emptyOwnedDocument();
doc.items=[id,other].map((key,n)=>({id:key,kind:"shape",shape:"ellipse",x:n*260,y:60,w:120,h:240,
  opacity:1,rotation:Math.PI/12}));
const request={action:"plan-objects",revision:3,mutationId:randomUUID(),selectedIds:[id],
  message:"请观察选中台灯图层，检查它是否竖直。若有倾斜，请自主选择适当的画布工具把它扶正，保持中心、原稿和标题不动。"};
const rotate={id,action:"rotate",degrees:0};
const move={id,action:"move",dx:6,dy:0};

it("requires complete exact text, editable ancestors and an explicit choice before narrowing a turn",()=>{
  const scene=emptyOwnedDocument();
  const text="清晨日记",box={x:0,y:0,w:300,h:50,opacity:1,rotation:0};
  const title={...box,id,kind:"text" as const,text};
  scene.items=[title,{...title,id:other,x:600},{...title,id:"shape:related",text:text+" · 第二章"},
    {...box,id:"shape:frame",kind:"frame",hidden:true},{...title,id:"shape:hidden",frameId:"shape:frame"},
    {...title,id:"shape:locked",locked:true}];
  const message="先列出两处「清晨日记」，由我指定后再改为「今日轻装」。商品不要移动。";
  const ids=pendingTextChoice(scene,{message})!;
  expect(ids).toEqual([id,other]);
  expect(requestedTextCopy(message)).toEqual({value:"今日轻装",extras:new Set()});
  expect(pendingTextChoice(scene,{message:"清晨日记的同名标题让我选，选定后改为“放晴”"})).toEqual(ids);
  expect(pendingTextChoice(scene,{message:"同名标题让我选，选定后改为“放晴”"})).toBeUndefined();
  expect(pendingTextChoice(scene,{message,protectedIds:[other]})).toBeUndefined();
  const candidates=solObjectCandidates(scene,[other,"shape:locked","shape:hidden",id,"shape:missing"]);
  expect(candidates.map(item=>item.id)).toEqual([other,id]);
  const row={id:"sco_"+"1".repeat(64),revision:1,error:null,status:"SUCCEEDED" as const,
    question:"请选择",editIntent:{message},candidates};
  expect(needsTextChoice(scene,row)).toBe(true);
  expect(needsTextChoice(scene,{...row,candidates:candidates.slice(1)})).toBe(false);
  for(const ask of ["同名标题「清晨日记」有什么问题？","先检查两处「清晨日记」的排版，不要让我选。",
    "先问我是否把其他文案改为「清晨日记」","先列出「清晨」让我选择","「清晨日记」全部改成「同名标题让我选择」"]){
    expect(pendingTextChoice(scene,{message:ask}),ask).toBeUndefined();
    expect(needsTextChoice(scene,{...row,editIntent:{message:ask}})).toBe(false);
  }
  for(const ask of ["字体改为「黑体」","不要改为「新标题」","改成「第一处」或改成「第二处」"])
    expect(requestedTextCopy(ask)).toBeUndefined();
  scene.items.push({...title,id:"shape:new",text:"今日轻装"},{...title,id:"shape:more",text:"今日轻装"});
  expect(pendingTextChoice(scene,{message})).toEqual(ids);
  expect(pendingTextChoice(scene,{message:"找出同名文字让我选择"})).toBeUndefined();
  expect(pendingTextChoice(scene,{message:"找出「清晨日记」和「今日轻装」让我选择"})).toBeUndefined();
  const long="相同的前缀".repeat(20);
  scene.items=[{...title,text:long+"一"},{...title,id:other,text:long+"二"}];
  expect(pendingTextChoice(scene,{message:"先列出同名文字让我选择"})).toBeUndefined();
});

it("binds the exact chosen copy even when the same title also needs formatting",()=>{
  const edit=(tail:string,operations:Parameters<typeof matchesChoice>[1]["operations"])=>matchesChoice({candidateId:id},
    {operations,affected:[id]},requestedTextCopy("先列出两处「清晨日记」让我选择，选定后改为「晴空」"+tail));
  const replace={id,action:"text" as const,value:"晴空"},bold={id,action:"typography" as const,weight:"bold" as const};
  expect(edit("并加粗",[{...replace,value:"晴天"},bold])).toBe(false);
  expect(edit("并加粗",[bold])).toBe(false);
  expect(edit("并加粗",[replace,bold])).toBe(true);
  expect(edit("，加大字号并加深颜色。",[replace,{id,action:"typography",size:68,color:"#432536"}])).toBe(true);
  expect(edit("并加粗",[replace,{...bold,id:other}])).toBe(false);
  expect(edit("并加粗",[replace,bold,move])).toBe(false);
  expect(edit("并加粗",[replace,{...bold,color:"#432536"}])).toBe(false);
  expect(edit("，不要加粗。",[replace,bold])).toBe(false);
  expect(edit("，请不要再加粗。",[replace,bold])).toBe(false);
  expect(edit("，加粗其他标题。",[replace,bold])).toBe(false);
  expect(edit("再加粗。",[replace,bold])).toBe(true);
  expect(edit("并加粗",[{...replace,value:"先改错"},replace,bold])).toBe(false);
  expect(edit("并右移 6 像素",[replace,move])).toBe(true);
  expect(edit("，不调整位置。",[replace,move])).toBe(false);
  expect(edit("，其他对象和排版不动。",[replace])).toBe(true);
  expect(edit("，其他对象和排版不动。",[replace,move])).toBe(false);
});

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
