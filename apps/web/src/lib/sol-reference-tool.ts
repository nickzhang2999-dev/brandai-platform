import { SolReferenceLookup } from "@brandai/contracts";
import { ApiException } from "./api-exception";
import type { PosterSources } from "./sol-poster-references";

type Card = {title:string; style:string[]; date:string|null};
type Lookup = (query:SolReferenceLookup)=>Promise<{sources:PosterSources;cards:Card[]}>;

function userReferenceIntent(message:string){
  const quoted=message.match(/(?:参考|借鉴|查找|查阅|寻找|沿用|检索|搜索)[^。！？，《“「『"\n]{0,24}[《“「『"]([^》”」』"\n]{1,256})[》”」』"]/u);
  const subject=message.match(/(?:参考|借鉴|查找|查阅|寻找|沿用|检索|搜索)(?:一下)?\s*(?:(?:当前品牌|本品牌|品牌)的?)?((?:历史|往期|过去)的?(?:设计)?(?:案例|活动|项目|作品)|活动|项目|作品|案例)([^，。；！？、,\n]*)/u);
  const subjectName=subject?.[1];
  const qualifier=subject?.[2]??"";
  const label=qualifier.match(/^\s*(?:名称为|名为|叫做|叫)\s*[：:]?\s*(\S.*)$/u)?.[1]?.trim();
  const keyword=qualifier.match(/^(?:\s*[：:]\s*|\s+)(\S.*)$/u)?.[1]?.trim();
  const searchTerm=keyword && !/^20\d{2}\s*年$/u.test(keyword) ? keyword : undefined;
  const title=quoted?.[1]?.trim() || label || (subjectName?.endsWith("案例") ? undefined : searchTerm);
  const searchText=SolReferenceLookup.shape.query.safeParse(title || searchTerm);
  const target=searchText.success ? {
    text:searchText.data, mode:title ? "exact" as const : "keyword" as const,
    kind:subjectName && (/(?:历史|往期|过去)/u.test(subjectName) || /^(?:活动|项目)$/u.test(subjectName)) ? "campaign" as const : undefined,
  } : undefined;
  const year=message.replace(/[《“「『"][^》”」』"]*[》”」』"]/gu,"").match(/\b(20\d{2})\s*年/u);
  return {target,year:year?Number(year[1]):null};
}

export function createReferenceTool(validate:()=>Promise<void>, lookup:Lookup, userMessage="") {
  const {target,year}=userReferenceIntent(userMessage);
  const seen=new Set<string>();
  let latest:PosterSources|undefined;
  let issue:"denied"|"unavailable"|undefined;
  return {
    hasTarget:!!target,
    get sources(){return latest;},
    get issue(){return issue;},
    async search(args:unknown){
      await validate();
      if(latest?.candidates.length && !latest.alternative)return {status:"already_returned"};
      const parsed=SolReferenceLookup.extend({query:SolReferenceLookup.shape.query.default(""),year:SolReferenceLookup.shape.year.default(null)}).safeParse(args);
      if(!parsed.success)return {status:"invalid_query"};
      const query={...parsed.data};
      if(year)query.year=year;
      else if(target?.mode==="exact" && !/(?:去年|前年|今年|上年)/u.test(userMessage))query.year=null;
      // Start with the designer's literal target. Later tool calls may broaden the search.
      if(!seen.size && target){
        query.query=target.text;
        query.kind=target.kind??query.kind;
        if(target.mode==="exact")query.mode="exact";
        else if(query.kind==="campaign")query.mode??="structured";
      }
      query.mode??=query.kind==="campaign" && !query.query?"structured":"fuzzy";
      if(query.kind==="inspiration" && (query.product || query.campaignType || query.year))
        return {status:"unsupported_filter"};
      if(!query.query && !(query.kind==="campaign" && query.mode==="structured"))return {status:"invalid_query"};
      const key=JSON.stringify({...query,query:query.query.toLowerCase()});
      if(seen.has(key))return {status:"duplicate"};
      if(seen.size>=3)return {status:"limit"};
      seen.add(key);
      const empty={search:query,candidates:[],selected:null,currentOnly:false};
      latest??=empty;
      try {
        const found=await lookup(query);
        await validate();
        issue=undefined;
        const literal=target && (!target.kind || target.kind===query.kind) && query.query.toLowerCase()===target.text.toLowerCase();
        const direct=literal && (query.mode==="exact" || (target.mode==="keyword" && query.mode==="structured"));
        const alternative=!!(target && found.cards.length && !direct);
        const result:PosterSources=alternative?{...found.sources,selected:null,alternative:true}:found.sources;
        if(result.candidates.length || !latest.candidates.length)latest=result;
        return {status:result.selected?"selected":result.candidates.length?"choose":"empty",
          ...(alternative && {alternative:true}),
          cards:found.cards.map(c=>({title:c.title.slice(0,160),style:c.style.slice(0,8),date:c.date})),
          remaining:3-seen.size};
      } catch(error){
        issue=error instanceof ApiException && [401,403].includes(error.status)?"denied":"unavailable";
        return {status:issue,remaining:3-seen.size};
      }
    },
  };
}
