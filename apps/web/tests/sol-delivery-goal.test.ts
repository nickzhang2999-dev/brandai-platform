import {describe,expect,it} from "vitest";
import {completeDelivery,directionSelection,requestedQuantity,reviseDirections,reviseOneDirection,singleDirectionRevision} from "../src/lib/sol-delivery-goal";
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
  it("binds a text edit to the named direction when siblings are explicitly protected",()=>{
    for(const message of [
      "只改第二个方向，其他两个方向不要改。",
      "其他两个方向别动，只改第二个方向。",
      "只改第二个方向，其余两个方向不要调整，标题不要改。",
      "第一个和第三个方向保持原样，只调整第二个方向。",
      "只改第二个方向其他两个方向都别改。",
      "第一和第三个方向不变，只改「第二个方向」。",
      "把第二个方向的标题改成「保持原样」。",
    ]){
      expect(singleDirectionRevision(message)).toBe(2);
      expect(requestedQuantity(goal+"\n"+message)).toBe(3);
    }
    for(const message of [
      "先不要改第二个方向。",
      "第二个方向保持原样，先别改。",
      "只改第二个方向，但是先别改了。",
      "只改第二个方向，第二个方向也不要动。",
      "调整第二个方向，第三个方向也要改。",
      "调整第二个方向，其余两个方向也要调整。",
      "调整第二个方向，下一步也调整其他两个方向。",
      "海报标题写「不要改第二个方向」。",
      "只改第二张海报，其他两张不要改。",
    ])expect(singleDirectionRevision(message)).toBeUndefined();
  });
  it("accepts an open creative brief but cannot claim completion for an unresolved count",()=>{
    expect(completeDelivery("帮我想一些包装创意方向",{items},undefined,false)).toBe(true);
    expect(completeDelivery("给我两到三个方向",{items},undefined,false)).toBe(false);
    expect(requestedQuantity("参考 2024 到 2025 年的活动，给三个主图方向")).toBe(3);
    expect(completeDelivery("参考《创意方向》分析一下",{items},undefined,false)).toBe(false);
  });
  it.each([
    ["继续"],["继续","继续"],["红绸换成蓝绸，其余要求不变。","继续"],
    ["继续刚才的工作"],["只改第二个方向，红绸换成蓝绸。","继续"],
  ])("limits resumed text to the second direction after %s",(...messages:string[])=>{
    const turns=["只改第二个方向，把风换成断续的红绸。其他两个方向不要改。",...messages];
    const scope=turns.reduce<number[]|undefined>((prev,text)=>directionSelection(text,prev,items.length),undefined);
    expect(scope).toEqual([2]);
    const suggestions=["X","Y","Z"].map(title=>({title,idea:title}));
    expect(reviseDirections(items,suggestions,scope!)).toEqual([items[0],suggestions[1],items[2]]);
  });
  it("accepts only explicit changes of scope, including cancellation and multiple named items",()=>{
    const select=(message:string)=>directionSelection(message,[2],3);
    expect(select("只改第三个方向")).toEqual([3]);
    expect(select("再改第三个方向")).toEqual([2,3]);
    expect(select("改第一和第三个方向")).toEqual([1,3]);
    expect(select("修改所有方向")).toEqual([1,2,3]);
    expect(select("再改第三个方向，第二个方向保持原样。")).toEqual([3]);
    expect(select("只改第一和第三个方向，第二个方向保持原样。")).toEqual([1,3]);
    for(const stop of ["取消这次修改。","先不要改第二个方向了。","取消本次修改，原方案不变。"])
      expect(select(stop)).toEqual([]);
    for(const detail of ["换一个配色","标题改为「修改所有方向」","不要修改所有方向","如果要修改所有方向呢？","全部改，第一项不变。"])
      expect(select(detail)).toEqual([2]);
    const suggestions=["X","Y","Z"].map(title=>({title,idea:title}));
    expect(reviseDirections(items,suggestions,[1,3])).toEqual([suggestions[0],items[1],suggestions[2]]);
    for(const invalid of [[1,4],[1,1],[]])expect(reviseDirections(items,suggestions,invalid)).toBeUndefined();
    expect(reviseDirections(items,suggestions.slice(1),[1,3])).toBeUndefined();
  });
  it("separates cancellations, questions and exclusive commands before inferring edit scope",()=>{
    const select=(text:string)=>directionSelection(text,[2],3);
    for(const message of ["取消对第二个方向的修改。","请取消修改第二个方向","取消这次对第２个方案的调整。"]){
      expect(select(message)).toEqual([]);
      expect(singleDirectionRevision(message)).toBeUndefined();
    }
    expect(select("取消修改第二个方向，只改第三个方向。")).toEqual([3]);
    expect(select("再帮我只改第三个方向")).toEqual([3]);
    expect(select("只改第三个方向。如果可以，把颜色调亮。")).toEqual([3]);
    expect(select("能否改第三个方向？")).toEqual([2]);
    expect(select("如果不行，修改所有方向。")).toEqual([2]);
    expect(select("如果是红色，取消对第二个方向的修改。")).toEqual([2]);
    expect(select("如果不能换色，先不改。只改第三个方向。")).toEqual([3]);
    expect(select("如果要取消对第二个方向的修改呢？")).toEqual([2]);
    expect(select("标题改为「取消修改第二个方向」")).toEqual([2]);
    expect(select("再调整第三个方向。可以吗？")).toEqual([2,3]);
    expect(directionSelection("只改第二个方向。可以吗？",undefined,3)).toEqual([2]);
    expect(directionSelection("只改第二个方向，如果可以，把颜色调亮。",undefined,3)).toEqual([2]);
  });
  it("keeps the selected draft when a sibling is explicitly preserved",()=>{
    for(const command of ["只改第二稿，保留第一稿。","保留第一稿，只改第二个方向。","只改第２稿，第一稿不变。",
      "只改第二个方向，保留第一稿。试试彩色边光，标题侧排。"]){
      expect(directionSelection(command,undefined,2)).toEqual([2]);
    }
    expect(directionSelection("保留第二稿。",[2],2)).toEqual([]);
    expect(directionSelection("取消对第二稿的修改。",[2],2)).toEqual([]);
    expect(directionSelection("标题改为「只改第二稿」",undefined,2)).toBeUndefined();
    expect(directionSelection("只改第二张海报",undefined,2)).toBeUndefined();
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
