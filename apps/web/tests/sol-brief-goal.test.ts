import {describe,expect,it} from "vitest";
import {directionGoal} from "../src/lib/sol-brief-goal";
import {directionSelection,reviseDirections} from "../src/lib/sol-delivery-goal";
import {posterCopyPolicy} from "../src/lib/sol-poster-copy";

const items=[
  {title:"整器",idea:"以窗框分割侧光"},
  {title:"叶影",idea:"将茶叶的影子打在杯壁上"},
  {title:"新品特惠",idea:"杯口留白，写上「特惠」",techniques:[
    {ref:"R-"+"a".repeat(24),imageId:"image1",claimId:"source1",application:"历史参考的构图"},
  ]},
];

describe("current Sol direction goal",()=>{
  it("uses the changed scope after a failed edit and keeps only usable creative text",()=>{
    const ordinals=["只改第二个方向","只改第三个方向","继续"].reduce<number[]|undefined>(
      (previous,message)=>directionSelection(message,previous,items.length),undefined);
    const policy=posterCopyPolicy("不要使用「特惠」。恢复使用「特惠」。","春日新品");
    const goal=directionGoal({items},ordinals!,"周末露营人群",policy.excluded);
    expect(goal).toEqual({audience:"周末露营人群",groupSize:3,preserve:[1,2],
      revise:[{ordinal:3,title:"新品…",idea:"杯口留白，写上「…」"}]});
    expect(items[2]!.title).toBe("新品特惠");
    expect(policy.copy).toBe("春日新品");
  });

  it("preserves original numbering for multiple edits and merges only their returned positions",()=>{
    const ordinals=directionSelection("只改第一和第三个方向，第二个方向保持原样。",[2],3)!;
    const policy=posterCopyPolicy("不要使用「特惠」。恢复使用「特惠」。","春日新品\n特惠");
    const goal=directionGoal({items},ordinals,"",policy.excluded);
    expect(goal.preserve).toEqual([2]);
    expect(goal.revise.map(({ordinal,title})=>[ordinal,title])).toEqual([[1,"整器"],[3,"新品特惠"]]);
    expect(JSON.stringify(goal)).not.toContain("历史参考");
    const proposed=items.map((item,i)=>({title:i===1?"越界标题":item.title,idea:"回到自然光"}));
    expect(reviseDirections(items,proposed,ordinals)).toEqual([proposed[0],items[1],proposed[2]]);
  });

  it("bounds large historical groups without splitting a code point or dropping selected positions",()=>{
    const group={items:Array.from({length:12},(_,i)=>({title:"方向"+i,idea:"光"+"🌱".repeat(399)}))};
    const audience="当前受众".repeat(250);
    const goal=directionGoal(group,group.items.map((_,i)=>i+1),audience,[]);
    expect(goal.audience).toBe(audience);
    expect(goal.revise).toHaveLength(12);
    expect(goal.revise.every(item=>item.excerpt && item.idea.endsWith("🌱"))).toBe(true);
    expect(goal.revise.reduce((sum,item)=>sum+Array.from(item.idea).length,0)).toBeLessThanOrEqual(3200);
    expect(directionGoal(group,[12],audience,[]).revise).toEqual([{ordinal:12,...group.items[11]}]);
  });
});
