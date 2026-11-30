import { SolReferenceSearch } from "@brandai/contracts";
import { ApiException } from "./api-exception";
import type { PosterSources } from "./sol-poster-references";

type Card = {title:string; style:string[]; date:string|null};
type Lookup = (query:SolReferenceSearch)=>Promise<{sources:PosterSources;cards:Card[]}>;

export function createReferenceTool(validate:()=>Promise<void>, lookup:Lookup) {
  const seen=new Set<string>();
  let latest:PosterSources|undefined;
  let issue:"denied"|"unavailable"|undefined;
  return {
    get sources(){return latest;},
    get issue(){return issue;},
    async search(args:unknown){
      await validate();
      if(latest?.candidates.length)return {status:"already_returned"};
      const parsed=SolReferenceSearch.extend({year:SolReferenceSearch.shape.year.default(null)}).safeParse(args);
      if(!parsed.success)return {status:"invalid_query"};
      const query=parsed.data;
      const key=JSON.stringify([query.kind,query.query.toLowerCase(),query.year]);
      if(seen.has(key))return {status:"duplicate"};
      if(seen.size>=3)return {status:"limit"};
      seen.add(key);
      latest={search:query,candidates:[],selected:null,currentOnly:false};
      try {
        const found=await lookup(query);
        await validate();
        latest=found.sources;
        return {status:latest.selected?"selected":latest.candidates.length?"choose":"empty",
          cards:found.cards.map(c=>({title:c.title.slice(0,160),style:c.style.slice(0,8),date:c.date})),
          remaining:3-seen.size};
      } catch(error){
        issue=error instanceof ApiException && [401,403].includes(error.status)?"denied":"unavailable";
        return {status:issue,remaining:3-seen.size};
      }
    },
  };
}
