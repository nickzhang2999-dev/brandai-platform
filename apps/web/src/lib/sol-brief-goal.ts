import type { SolPosterReceipt } from "@brandai/contracts";

type Directions = NonNullable<NonNullable<SolPosterReceipt["review"]>["directions"]>;

// Project the server-merged group, never the assistant transcript. A compacted
// transcript may omit a direction or contain edits we never accepted.
export function directionGoal(group:Directions, ordinals:readonly number[], audience:string, excluded:readonly string[]) {
  const selected=new Set(ordinals);
  const preserve:number[]=[];
  const revise:{ordinal:number;title:string;idea:string;excerpt?:true}[]=[];
  // Bound only historical prose. Current instructions and scope remain intact.
  const limit=Math.floor(3200/Math.max(1,selected.size));
  const blocked=excluded.filter(Boolean).sort((a,b)=>b.length-a.length);
  const redact=(text:string)=>blocked.reduce((value,term)=>value.replaceAll(term,"…"),text);
  for(const [i,item] of group.items.entries()){
    const ordinal=i+1;
    if(!selected.has(ordinal)){
      preserve.push(ordinal);
      continue;
    }
    const idea=Array.from(redact(item.idea));
    revise.push({ordinal,title:redact(item.title),idea:idea.slice(0,limit).join(""),...(idea.length>limit && {excerpt:true as const})});
  }
  return {audience,groupSize:group.items.length,revise,preserve};
}

export type DirectionGoal = ReturnType<typeof directionGoal>;
