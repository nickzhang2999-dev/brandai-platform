import {describe,expect,it} from "vitest";
import {completeDelivery,requestedQuantity,reviseOneDirection,singleDirectionRevision} from "../src/lib/sol-delivery-goal";
const items=["明亮","柔和","对比"].map(title=>({title,idea:"构图"+title}));
const goal="参考品牌历史活动《三款海报》，给我三个新品主图的创意方向。";
describe("server evaluation of saved designer turns",()=>{
  it("cannot reduce a designer's target by declaring fewer directions",()=>{
    const short={requested:2,items:items.slice(0,2)};
    expect(completeDelivery(goal,short,undefined,false)).toBe(false);
    expect(completeDelivery(goal,{items},undefined,false)).toBe(true);
    expect(completeDelivery(goal,{items:[items[0]!,items[1]!,items[0]!]},undefined,false)).toBe(false);
    expect(completeDelivery(goal,undefined,undefined,true)).toBe(false);
    expect(completeDelivery(goal,undefined,{items:[{title:"1",direction:"单一方向"}]},false)).toBe(false);
  });
  it("uses the latest explicit target and retains it through clarification",()=>{
    expect(requestedQuantity(goal+"\n只要两套方案\n参考当前商品")).toBe(2);
    expect(requestedQuantity("把第十二张主图改暗")).toBeUndefined();
    expect(requestedQuantity(goal+"\n改为两个")).toBe(2);
    expect(requestedQuantity("给我１２个方向")).toBe(12);
    expect(completeDelivery("分析一下",{items},undefined,false)).toBe(false);
  });
  it("keeps a requested quantity when the designer qualifies the difference between directions",()=>{
    const request="请想三个差异明显的主图创意方向，先给文字。";
    expect(requestedQuantity(request)).toBe(3);
    expect(completeDelivery(request,{items:items.slice(0,1)},undefined,false)).toBe(false);
    expect(completeDelivery(request,{items},undefined,false)).toBe(true);
  });
  it("keeps the group quantity when the designer specifies which directions to preserve",()=>{
    const revision="只改第二个方向，把气流纸带换成断续红绸，其他两个方向沿用原稿。";
    const conversation=goal+"\n"+revision;
    expect(singleDirectionRevision(revision)).toBe(2);
    expect(requestedQuantity(conversation)).toBe(3);
    expect(completeDelivery(conversation,{items},undefined,false)).toBe(true);
    expect(requestedQuantity(conversation+"\n数量改为两个")).toBe(2);
  });
  it("accepts an open creative brief but cannot claim completion for an unresolved count",()=>{
    expect(completeDelivery("帮我想一些包装创意方向",{items},undefined,false)).toBe(true);
    expect(completeDelivery("给我两到三个方向",{items},undefined,false)).toBe(false);
    expect(requestedQuantity("参考 2024 到 2025 年的活动，给三个主图方向")).toBe(3);
    expect(completeDelivery("参考《创意方向》分析一下",{items},undefined,false)).toBe(false);
  });
  it("keeps every unselected direction when only one ordinal was revised",()=>{
    const newItem={title:"纸的轨迹",idea:"穿过三层折页"};
    const other={title:"不该修改",idea:"错误"};
    expect(requestedQuantity(goal+"\n只改第二个方向")).toBe(3);
    expect(singleDirectionRevision("只改第二个方向，使叙事更安静")).toBe(2);
    expect(singleDirectionRevision("把第二个创意方向改成折纸")).toBe(2);
    expect(singleDirectionRevision("不要改第二个方向")).toBeUndefined();
    expect(singleDirectionRevision("改第二和第三个方向")).toBeUndefined();
    expect(singleDirectionRevision("把第二张海报改暗")).toBeUndefined();
    for(const suggestion of [[newItem],[other,newItem,other]])expect(reviseOneDirection(items,suggestion,2)).toEqual([items[0],newItem,items[2]]);
    expect(reviseOneDirection(items,[newItem],4)).toBeUndefined();
    expect(reviseOneDirection(items,[newItem,other],2)).toBeUndefined();
    expect(reviseOneDirection(items,items,2)).toBeUndefined();
  });
});
