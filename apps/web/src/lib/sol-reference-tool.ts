import { SolReferenceLookup } from "@brandai/contracts";
import { ApiException } from "./api-exception";
import type { PosterSources } from "./sol-poster-references";

type Card = {title:string; style:string[]; date:string|null};
type Lookup = (query:SolReferenceLookup)=>Promise<{sources:PosterSources;cards:Card[]}>;

function userReferenceIntent(userMessage:string){
  const quoted=userMessage.match(/(?:参考|借鉴|查找|查阅|寻找|沿用|检索|搜索)[^。！？，《“「『"\n]{0,24}[《“「『"]([^》”」』"\n]{1,256})[》”」』"]/u);
  const named=userMessage.match(/(?:参考|借鉴|查找|沿用)(?:品牌)?(?:历史活动|活动|项目|作品)(?:名为|叫做|叫|名称为|：|:)?\s*([^，。；！？、\n《“「『"]{2,80})(?=[，。；！？\n]|$)/u);
  const bookTitle=/(?:参考|借鉴|查找|检索|沿用)/u.test(userMessage) ? userMessage.match(/《([^》\n]{1,256})》/u)?.[1] : undefined;
  const title=quoted?.[1] ?? bookTitle ?? named?.[1]?.trim();
  const specifiedYear=userMessage.replace(/[《“「][^》”」]*[》”」]/gu,"").match(/\b(20\d{2})\s*年/u);
  return {title,year:specifiedYear?Number(specifiedYear[1]):null};
}

export function createReferenceTool(validate:()=>Promise<void>, lookup:Lookup, userMessage="") {
  const {title,year}=userReferenceIntent(userMessage);
  const seen=new Set<string>();
  let latest:PosterSources|undefined;
  let issue:"denied"|"unavailable"|undefined;
  return {
    get sources(){return latest;},
    get issue(){return issue;},
    async search(args:unknown){
      await validate();
      if(latest?.candidates.length)return {status:"already_returned"};
      const parsed=SolReferenceLookup.extend({query:SolReferenceLookup.shape.query.default(""),year:SolReferenceLookup.shape.year.default(null)}).safeParse(args);
      if(!parsed.success)return {status:"invalid_query"};
      const query={...parsed.data};
      if(year)query.year=year;
      else if(title && !/(?:去年|前年|今年|上年)/u.test(userMessage))query.year=null;
      // Prefer the designer's literal title on the first search, even if the model paraphrased it.
      if(!seen.size){
        if(title && !/^(?:案例|设计案例|参考|作品)$/.test(title)){
          query.query=title;query.mode="exact";
          if(/(?:活动|项目)[《“「『"]|(?:品牌历史活动|历史活动|品牌项目)/u.test(userMessage))query.kind="campaign";
        }else if(/(?:参考|借鉴|查找)(?:一下)?(?:当前品牌|本品牌|品牌)?(?:的)?(?:历史|往期|过去的)(?:设计)?(?:案例|活动|项目)(?=[，。；、！？\s]|$)/u.test(userMessage)){
          query.kind="campaign";query.mode="structured";query.query="";
        }
      }
      query.mode??=query.kind==="campaign" && !query.query?"structured":"fuzzy";
      if(query.kind==="inspiration" && (query.product || query.campaignType || query.year))
        return {status:"unsupported_filter"};
      if(!query.query && !(query.kind==="campaign" && query.mode==="structured"))return {status:"invalid_query"};
      const key=JSON.stringify({...query,query:query.query.toLowerCase()});
      if(seen.has(key))return {status:"duplicate"};
      if(seen.size>=3)return {status:"limit"};
      seen.add(key);
      latest={search:query,candidates:[],selected:null,currentOnly:false};
      try {
        const found=await lookup(query);
        await validate();
        const alternative=title && query.query!==title && found.sources.selected &&
          !found.cards.some(c=>c.title.toLowerCase()===title.toLowerCase());
        latest=alternative?{...found.sources,selected:null}:found.sources;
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
