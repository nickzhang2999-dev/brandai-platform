import {describe,expect,it} from "vitest";
import {completeDelivery,requestedQuantity} from "../src/lib/sol-delivery-goal";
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
});
