import { createHash } from "node:crypto";
import { z } from "zod";
import { SolReferenceLookup, SolResearchSelection, type SolReferenceKey, type SolReferenceLookupIssue, type SolResearchCase } from "@brandai/contracts";
import { ApiException } from "./api-exception";
import { InspirationLibraryNotReady, SolReferenceImageUnavailable } from "./inspiration/library-scope";
import type { PosterImageMatch, PosterSources, ReferenceEvidenceReadOptions } from "./sol-poster-references";
import { researchBasis,researchSelection,searchCardBasis,SOL_IMAGE_EVIDENCE_LIMIT,SOL_TOOL_CLAIM_LENGTH } from "./inspiration/sol-case-knowledge";
import type { SolImageQuery } from "./inspiration/sol-retrieval";

type Card = {title:string; style:string[]; date:string|null};
type Lookup = (query:SolReferenceLookup,image?:SolImageQuery,requiredDetails?:readonly string[],depth?:"fast")=>
  Promise<{sources:PosterSources;cards:Card[];imageMatches?:PosterImageMatch[]}>;
type Research = {
  read:(keys:SolReferenceKey[],query?:string,imageId?:string,offset?:number,options?:ReferenceEvidenceReadOptions)=>Promise<SolResearchCase[]>;
  previous?:PosterSources;
  background?:(query:string)=>Promise<
    {state:"queued"|"researching"|"reranking"|"busy"|"cancelled"|"failed"|"withdrawn"} |
    {state:"complete";sources:PosterSources;cards:Card[]}
  >;
};
export function referenceHandle(key:SolReferenceKey) {
  return "R-"+createHash("sha256").update(JSON.stringify([key.kind,key.libraryId??null,key.id,key.version])).digest("hex").slice(0,24);
}
const handle=z.string().regex(/^(?:selected|R-[a-f0-9]{24})$/);
const readArgs=z.object({ref:handle,compareWith:handle.optional(),imageId:z.string().min(1).max(128).optional(),
  query:z.string().trim().max(256).optional(),offset:z.number().int().min(0).max(8192).optional()}).strict();
function mergeSelections(existing:SolResearchSelection[],read:SolResearchCase[]) {
  const byKey=new Map(existing.map(s=>[referenceHandle(s.key),s]));
  for(const c of read){
    const s=researchSelection(c), id=referenceHandle(c.key), previous=byKey.get(id);
    const merged={key:c.key,imageIds:[...new Set([...(previous?.imageIds??[]),...s.imageIds])],
      claimIds:[...new Set([...(previous?.claimIds??[]),...s.claimIds])]};
    if(!SolResearchSelection.safeParse(merged).success)return null;
    byKey.set(id,merged);
  }
  return byKey.size<=4?[...byKey.values()]:null;
}
// Only verified IDs and excerpts cross the DSH IPC boundary. The browser gets authorized links on receipt read.
function toolCase(c:SolResearchCase) {
  const claim=(x:SolResearchCase["statements"][number])=>({
    claimId:x.claimId,kind:x.kind,text:x.text.slice(0,SOL_TOOL_CLAIM_LENGTH),sourceIds:x.sourceIds,
    ...(x.singleImageId && {singleImageId:x.singleImageId}),
  });
  return {ref:referenceHandle(c.key),kind:c.key.kind,title:c.title.slice(0,160),summary:c.summary.slice(0,320),
    basis:researchBasis(c),industries:c.industries,imageCount:c.imageCount,nextOffset:c.nextOffset,
    images:c.images.map(i=>({imageId:i.imageId,...(i.sourceId&&{sourceId:i.sourceId}),evidence:i.evidence.map(claim),
      ...(i.measurements&&{measurements:i.measurements})})),
    statements:c.statements.map(claim)};
}

const referenceAction=/(?:参考|借鉴|查找|查阅|寻找|沿用|检索|搜索)(?:一下)?/u.source;
const referenceScope=/\s*(?:(?:当前品牌|本品牌|品牌)的?)?/u.source;
const referenceSubject=/(?:(?:历史|往期|过去)的?(?:设计)?(?:案例|活动|项目|作品)|活动|项目|作品|案例)/u.source;
const referenceNaming=/\s*(?<named>名称为|名为|叫做|叫)?\s*[：:]?\s*$/u.source;
const quotedReference=new RegExp(referenceAction+
  /(?<prefix>[^。！？!?,；;，、《“「『"\n]{0,24})(?<mark>[《“「『"])(?<title>[^》”」』"\n]{1,256})[》”」』"]/u.source,"gu");
const unquotedReference=new RegExp(referenceAction+referenceScope+"("+referenceSubject+")"+/([^，。；！？、,\n]*)/u.source,"u");
const recordNamePrefix=new RegExp("(?<subject>"+referenceSubject+")"+/\s*(?<connector>的|[中里内上]的?)?/u.source+referenceNaming,"u");
const standaloneNamePrefix=new RegExp("^"+referenceScope+referenceNaming,"u");
const subjectAfterName=new RegExp(/^\s*的?\s*/u.source+"("+referenceSubject+")","u");

function namedQuotedReference(message:string){
  for(const match of message.matchAll(quotedReference)){
    const {prefix="",mark,title=""}=match.groups!;
    const typed=prefix.match(recordNamePrefix)?.groups;
    if(typed?.connector && !typed.named)continue;
    const standalone=prefix.match(standaloneNamePrefix);
    const suffix=message.slice((match.index??0)+match[0].length);
    const closesObject=/^\s*(?:$|[，。；！？、,.!?;\n]|(?:这|那)(?:个|件|张|份|次)?(?:案例|活动|项目|作品))/u.test(suffix);
    // A record's visual motif or a quoted slogan can be part of the brief.
    if(typed || mark==="《" || (standalone && (standalone.groups?.named || closesObject))){
      return {title:title.trim(),subject:typed?.subject??suffix.match(subjectAfterName)?.[1]};
    }
  }
}

export function userReferenceIntent(message:string){
  const quoted=namedQuotedReference(message);
  const subject=message.match(unquotedReference);
  const subjectName=quoted ? quoted.subject : subject?.[1];
  const qualifier=subject?.[2]??"";
  const label=qualifier.match(/^\s*(?:名称为|名为|叫做|叫)\s*[：:]?\s*(\S.*)$/u)?.[1]?.trim();
  const keyword=qualifier.match(/^(?:\s*[：:]\s*|\s+)(\S.*)$/u)?.[1]?.trim();
  const searchTerm=keyword && !/[《“「『"]/u.test(keyword) && !/^20\d{2}\s*年$/u.test(keyword) ? keyword : undefined;
  const title=quoted?.title || label || (subjectName?.endsWith("案例") ? undefined : searchTerm);
  const searchText=SolReferenceLookup.shape.query.safeParse(title || searchTerm);
  const target=searchText.success ? {
    text:searchText.data, mode:title ? "exact" as const : "keyword" as const,
    kind:subjectName && (/(?:历史|往期|过去)/u.test(subjectName) || /^(?:活动|项目)$/u.test(subjectName)) ? "campaign" as const : undefined,
  } : undefined;
  const year=message.replace(/[《“「『"][^》”」』"]*[》”」』"]/gu,"").match(/\b(20\d{2})\s*年/u);
  return {target,year:year?Number(year[1]):null};
}

export function createReferenceTool(validate:()=>Promise<void>, lookup:Lookup, userMessage="",research?:Research) {
  const {target,year}=userReferenceIntent(userMessage);
  const matchesTarget=(query:SolReferenceLookup)=>!!target && (!target.kind || target.kind===query.kind) &&
    query.query.toLowerCase()===target.text.toLowerCase();
  const searchRequired=target && {
    status:"search_required",nextTool:"search_references",query:target.text,...(target.kind && {kind:target.kind}),
  };
  const seen=new Set<string>();
  const reads=new Set<string>();
  const available=new Map<string,SolReferenceKey>();
  const inherited=new Map<string,SolReferenceKey>();
  const previous=research?.previous?.currentOnly ? undefined : research?.previous;
  for(const k of [...(previous?.candidates??[]),...(previous?.consulted??[]).map(c=>c.key),...(previous?.selected?[previous.selected]:[])])
    inherited.set(referenceHandle(k),k);
  const matchedImages=new Map(previous?.imageMatches?.filter(match=>inherited.has(referenceHandle(match.key)))
    .map(match=>[referenceHandle(match.key),match]));
  function retainMatches(state:PosterSources):PosterSources{
    const keys=state.selected?[state.selected,...state.candidates]:state.candidates;
    const handles=new Set([...keys,...(state.consulted??[]).map(item=>item.key)].map(referenceHandle));
    const imageMatches=[...handles].flatMap(handle=>{
      const match=matchedImages.get(handle);
      return match?[match]:[];
    }).slice(0,6);
    return {...state,imageMatches:imageMatches.length?imageMatches:undefined};
  }
  let latest:PosterSources|undefined;
  let backgroundMessage:string|undefined;
  let issue:SolReferenceLookupIssue|undefined;
  function resolveReference(ref:string){
    const state=latest??(target?undefined:previous);
    if(ref==="selected")return state?.selected;
    return available.get(ref)??(!target || state?.selected ? inherited.get(ref) : undefined);
  }
  return {
    hasTarget:!!target,
    get sources(){return latest;},
    get backgroundMessage(){return backgroundMessage;},
    get issue(){return issue;},
    async search(args:unknown){
      await validate();
      if(backgroundMessage)return {status:"research_paused",finishTurn:true,guidance:backgroundMessage};
      const parsed=SolReferenceLookup.extend({query:SolReferenceLookup.shape.query.default(""),year:SolReferenceLookup.shape.year.default(null),
        imageRef:handle.optional(),imageId:z.string().min(1).max(128).optional(),
        researchDepth:z.enum(["fast","deep"]).optional(),
        imageUse:z.enum(["appearance","reference_only"]).optional(),
        requiredPhotoDetails:z.array(z.string().trim().min(1).max(60).regex(/[\p{L}\p{N}]/u))
          .min(1).max(SOL_IMAGE_EVIDENCE_LIMIT).optional(),
      }).safeParse(args);
      if(!parsed.success)return {status:"invalid_query"};
      const {imageRef,imageId,imageUse,requiredPhotoDetails,researchDepth,...query}=parsed.data;
      if(!!imageRef!==!!imageId || (imageUse && !imageRef))return {status:"invalid_query"};
      if(imageRef && imageId && searchRequired && !latest)return searchRequired;
      const seed=imageRef?resolveReference(imageRef):null;
      if(imageRef&&(!seed||!research||query.kind!=="inspiration"))return {status:"invalid_query"};
      const referenceOnly=imageUse==="reference_only";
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
      if(seed && (query.mode!=="fuzzy" || query.kind!=="inspiration"))return {status:"invalid_query"};
      if(requiredPhotoDetails && query.kind!=="inspiration")return {status:"invalid_query"};
      if(query.kind==="inspiration" && (query.product || query.campaignType || query.year))
        return {status:"unsupported_filter"};
      if(referenceOnly && !/[\p{L}\p{N}]/u.test(query.query))return {status:"invalid_query"};
      if(!query.query && !seed && !(query.kind==="campaign" && query.mode==="structured"))return {status:"invalid_query"};
      if(researchDepth && (query.kind!=="inspiration" || query.mode!=="fuzzy" || query.brand || imageRef || requiredPhotoDetails))
        return {status:"unsupported_filter",guidance:"快速和后台深度研究支持 Omni 文字主题。如需指定作品、图片或结构化筛选，保留原查法并省略 researchDepth。"};
      if(researchDepth==="deep" && !research?.background)return {status:"unavailable"};
      const key=JSON.stringify({...query,researchDepth,query:query.query.toLowerCase(),imageRef:seed?referenceHandle(seed):undefined,imageId,
        imageUse:seed?imageUse??"appearance":undefined,requiredPhotoDetails});
      if(seen.size>=3)return {status:"limit",remaining:0,
        guidance:latest?.selected ? "已有选中案例，请依据已读资料完成答复。" :
          "本轮查询次数已用完。请交付已有证据支持的内容，或说明需用户确认的资料。"};
      if(seen.has(key))return {status:"duplicate",remaining:3-seen.size};
      seen.add(key);
      const empty={search:query,candidates:[],selected:null,currentOnly:false};
      latest??=empty;
      try {
        let image:SolImageQuery|undefined;
        let inspected:SolResearchCase[]=[];
        if(seed && imageId && research){
          try{
            inspected=referenceOnly?await research.read([seed],"",imageId,0,{measurements:false}):await research.read([seed],"",imageId);
          }catch(error){
            if(error instanceof ApiException && [404,409].includes(error.status))throw new SolReferenceImageUnavailable();
            throw error;
          }
          const entry=inspected[0];
          const original=entry?.images.find(i=>i.imageId===imageId);
          if(inspected.length!==1||!entry||referenceHandle(entry.key)!==referenceHandle(seed)||!original)
            return {status:"image_unavailable"};
          if(referenceOnly){
            if(!original.sourceId || !entry.sources.some(source=>source.sourceId===original.sourceId && source.url.trim()))
              return {status:"image_unavailable"};
            image={key:seed,imageId,use:"reference_only"};
          }else{
            if(!original.measurements)return {status:"image_unavailable"};
            image={key:seed,imageId,measurements:original.measurements};
          }
        }
        const background=researchDepth==="deep" ? await research!.background!(query.query) : undefined;
        await validate();
        if(background && background.state!=="complete"){
          const messages={
            queued:"等待研究，后台已排队。",researching:"等待研究，正在召回案例。",reranking:"等待研究，正在深度排序。",
            busy:"本项目已有其他案例研究在运行，本次主题尚未排队。",cancelled:"这次深度研究已取消。",
            failed:"这次深度研究失败。",withdrawn:"这次研究的引用已撤回或更新。"
          };
          backgroundMessage="「"+query.query+"」"+messages[background.state]+"可在「Omni 案例研究」查看或重新开始，在本会话用同一主题继续查阅。";
          return {status:"research_paused",state:background.state,finishTurn:true,guidance:backgroundMessage,remaining:0};
        }
        const found=background??(researchDepth==="fast"? await lookup(query,undefined,undefined,"fast"):
          requiredPhotoDetails ? await lookup(query,image,requiredPhotoDetails) :
          image ? await lookup(query,image) : await lookup(query));
        await validate();
        issue=undefined;
        const direct=matchesTarget(query) && (query.mode==="exact" || (target?.mode==="keyword" && query.mode==="structured"));
        const alternative=!!(target && found.cards.length && !direct);
        const result:PosterSources=alternative?{...found.sources,selected:null,alternative:true}:found.sources;
        result.candidates.forEach(k=>available.set(referenceHandle(k),k));
        const hits=found.sources.imageMatches??("imageMatches" in found?found.imageMatches:undefined)??[];
        const imageMatches=new Map<string,PosterImageMatch>();
        for(const match of hits){
          if(!match.observationId && (!image || referenceOnly || requiredPhotoDetails))continue;
          const handle=referenceHandle(match.key);
          if(!result.candidates.some(candidate=>referenceHandle(candidate)===handle))continue;
          imageMatches.set(handle,match);
        }
        const miss=!result.candidates.length;
        const current=miss && image && latest===empty && !target && previous?.selected ? previous : latest;
        const consulted=mergeSelections(current.consulted??(target?[]:previous?.consulted??[]),inspected);
        if(!consulted)return {status:"limit"};
        // A new set of required details invalidates earlier pins, even on an empty search.
        if (requiredPhotoDetails) matchedImages.clear();
        for (const [handle, match] of imageMatches) matchedImages.set(handle, match);
        // Keep the earlier selection or lookup issue when another search yields no new case.
        const keepEarlier=(miss && (current.candidates.length || (current.lookupIssue && current.search.kind!==query.kind))) ||
          (current.selected && !direct);
        if(!keepEarlier && !requiredPhotoDetails)for(const candidate of result.candidates){
          const handle=referenceHandle(candidate);
          if(!imageMatches.has(handle))matchedImages.delete(handle);
        }
        latest=retainMatches({...(keepEarlier?current:result),...(consulted.length&&{consulted})});
        const unproven=!!requiredPhotoDetails && !imageMatches.size;
        return {status:unproven?"photo_details_unproven":result.selected?"selected":result.candidates.length?"choose":"empty",
          ...(researchDepth && {researchDepth,...(background && {state:"complete"})}),
          ...(alternative && {alternative:true}),
          ...(requiredPhotoDetails && {photoEvidence:unproven?"required_details_unverified":"observation_terms_present"}),
          ...(found.cards.length>0 && {basis:searchCardBasis}),
          ...(image&&{comparison:referenceOnly?"text_with_reference_only":"palette_and_lightness_with_text"}),
          cards:found.cards.map((c,i)=>{
            const key=result.candidates[i], ref=key&&referenceHandle(key);
            const match=ref?imageMatches.get(ref):undefined;
            return {title:c.title.slice(0,160),style:c.style.slice(0,8),date:c.date,...(ref&&{ref}),
              ...(match&&{matchedImageId:match.imageId,...(match.observationId&&{imageMatchBasis:"observation_text"})})};
          }),
          remaining:3-seen.size};
      } catch(error){
        if(error instanceof SolReferenceImageUnavailable)
          return {status:"image_unavailable",remaining:3-seen.size};
        issue=error instanceof InspirationLibraryNotReady ? "library_not_ready" :
          error instanceof ApiException && [401,403].includes(error.status)?"denied":"unavailable";
        if(issue==="unavailable" && seed && latest===empty && !target && previous?.selected)latest=previous;
        const keepTargetIssue=latest.lookupIssue && matchesTarget(latest.search) && !matchesTarget(query);
        if(!latest.candidates.length && !keepTargetIssue)latest={...empty,lookupIssue:issue,...(latest.consulted?.length && {consulted:latest.consulted})};
        return {status:issue,remaining:3-seen.size};
      }
    },
    async read(input:unknown){
      await validate();
      const parsed=readArgs.safeParse(input);
      if(!research || !parsed.success)return {status:"invalid_request"};
      const {ref,compareWith,imageId,query,offset}=parsed.data;
      if(compareWith && imageId)return {status:"invalid_request"};
      if(searchRequired && !latest)return searchRequired;
      const state=latest??previous;
      if(!state)return {status:"unknown_reference"};
      const first=resolveReference(ref), second=compareWith?resolveReference(compareWith):null;
      if(!first || (compareWith && !second))return {status:"unknown_reference"};
      if(second && referenceHandle(first)===referenceHandle(second))return {status:"invalid_request"};
      const keys=second?[first,second]:[first];
      const preferred=imageId?[]:keys.flatMap(key=>{
        const match=matchedImages.get(referenceHandle(key));
        return match?[match]:[];
      });
      const token=JSON.stringify([keys.map(referenceHandle),imageId,query,offset??0,preferred]);
      if(reads.has(token))return {status:"duplicate"};
      if(reads.size>=8)return {status:"limit"};
      reads.add(token);
      try{
        const cases=preferred.length ? await research.read(keys,query,imageId,offset,{imageMatches:preferred}) :
          await research.read(keys,query,imageId,offset);
        await validate();
        if(cases.length!==keys.length || cases.some((c,i)=>referenceHandle(c.key)!==referenceHandle(keys[i]!)))return {status:"stale"};
        const current=latest??state;
        const consulted=mergeSelections(current.consulted??[],cases);
        if(!consulted)return {status:"limit"};
        const selected=current.selected??(!target&&!current.alternative?first:null);
        const candidates=selected&&!current.candidates.some(c=>referenceHandle(c)===referenceHandle(selected)) ?
          [selected,...current.candidates].slice(0,6) : current.candidates;
        latest=retainMatches({...current,selected,candidates,consulted});
        issue=undefined;
        return {status:second?"compared":"read",cases:cases.map(toolCase),remaining:8-reads.size};
      }catch(error){
        if(error instanceof ApiException && [404,409].includes(error.status))return {status:"stale"};
        issue=error instanceof ApiException && [401,403].includes(error.status)?"denied":"unavailable";
        return {status:issue};
      }
    },
  };
}
