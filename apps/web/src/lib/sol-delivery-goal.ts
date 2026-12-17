// Read the designer's saved turns, including revisions. Never accept a quantity from a model reply.
function quantity(token:string) {
  if(/^\d+$/.test(token))return Number(token);
  const digits="零一二三四五六七八九";
  token=token.replace(/两/g,"二");
  if(token.length===1 && token!=="十")return digits.indexOf(token);
  const parts=token.split("十");
  return parts.length===2 ? (parts[0]?digits.indexOf(parts[0]):1)*10+(parts[1]?digits.indexOf(parts[1]):0) : NaN;
}

export function requestedQuantity(turns:string) {
  let target:number|undefined;
  for(const raw of turns.split("\n")){
    const turn=raw.normalize("NFKC").replace(/[《「“][^》」”]*[》」”]/gu,"");
    const revised=turn.match(/^(?:数量)?(?:改为|改成|减到|增加到|只要)\s*([0-9]+|[一二两三四五六七八九十]+)\s*(?:个|种|套|款|份|版|张|组|条)[吧。！\s]*$/u);
    if(revised && target!==undefined){target=quantity(revised[1]!);continue;}
    // A revision to one direction does not resize the set. Counts can describe the unchanged directions.
    if(singleDirectionRevision(turn)!==undefined)continue;
    const matches=Array.from(turn.matchAll(/(?<![第\d一二两三四五六七八九十])([0-9]+|[一二两三四五六七八九十]+)\s*(?:个|种|套|款|份|版|张|组|条)?\s*(?:不同的?|差异(?:明显|较大)的?|有(?:明显)?差异的?|独立的?|新品|商品|主图的|海报的|设计的?|创意的?|视觉|方案的|备选|文字|具体|可选|全新|的|\s)*(?:方向|方案|建议|海报|主图|效果图|商品图|草图|初稿|图片|图稿|图|构图)/gu));
    if(matches.length){
      const counts=new Set(matches.map(m=>quantity(m[1]!)));
      const range=matches.some(match=>/[零一二两三四五六七八九十\d]+\s*(?:至|到|或|[-~～])\s*$/.test(turn.slice(0,match.index)));
      target=counts.size===1 && !range ? [...counts][0] : NaN;
    }
  }
  return target;
}
const editVerb="(?:改(?:一下|一改|动|写)?|修改|调整|优化|细化|重写|换|动)";
const negativeEdit="(?:不(?:要|用|必)?|别|禁止|无需)\\s*(?:再|继续|只|仅)?"+editVerb;
const preserveDirection=new RegExp(negativeEdit+"|保持原样|不变|沿用原稿|照旧","u");
const cancelEdit=new RegExp("^(?:但是?|不过)?\\s*(?:先|暂时|都|还是)?"+negativeEdit+"(?:了|吧)?$","u");
const editBefore=new RegExp(editVerb+"\\s*$","u"), editAfter=new RegExp("^.{0,12}"+editVerb,"u");
const onlyEdit=new RegExp("(?:只|仅)(?:想|要)?"+editVerb+"\\s*$","u");
const namesOtherDirections=/(?:其他|其它|其余|剩下的|另外).{0,14}(?:方向|方案|构思|提案|都|也)/u;
const mentionsEdit=new RegExp(editVerb,"u");

function directionInstruction(message:string){
  const instruction=message.normalize("NFKC").replace(/「[^」\n]*」|“[^”\n]*”|"[^"\n]*"/gu,quoted=>{
    const text=quoted.slice(1,-1).trim();
    return /^第\s*(?:[0-9]+|[一二两三四五六七八九十]+)\s*(?:个|项|条)?\s*(?:创意)?(?:方向|方案|构思|提案|稿)$/u.test(text)?text:"〔文案〕";
  });
  // Treat a numbered draft as a direction within a saved text group.
  // Keep quantities of images (第二张海报) outside this parser.
  return instruction.replace(/(第\s*(?:[0-9]+|[一二两三四五六七八九十]+))\s*稿(?!件)/gu,"$1个方向");
}

// Identify control clauses before looking for edit verbs: "取消修改" must not become "修改".
// Keep a clear command in one clause even when a later detail is conditional or a question.
const directionName=String.raw`第\s*(?:\d+|[一二两三四五六七八九十]+)\s*(?:个|条|种|款|项|套)?\s*(?:创意)?(?:方向|构思|想法|方案|提案)`;
const cancelRevision=new RegExp(
  "^(?:先|暂时)?取消(?:这次|本次|上次|刚才的?)?\\s*(?:(?:对\\s*)?"+directionName+"\\s*的?\\s*(?:"+editVerb+"|改稿)|"+
  "(?:"+editVerb+"|改稿)(?:\\s*"+directionName+")?)?(?:了|吧)?$","u");
function revisionClauses(message:string) {
  const clauses:string[]=[];
  let stopped=false;
  const sentences=directionInstruction(message).split(/(?<=\?)|[。!;\n]/u);
  for(const sentence of sentences){
    for(const part of sentence.split(",")){
      const clause=part.trim().replace(/^请\s*/u,"");
      // The outcome of "如果…，修改全部" is still hypothetical until the next sentence.
      if(/(?:如果|假如|是否|能否|要不要)/u.test(clause))break;
      if(!clause || clause.includes("?"))continue;
      if(cancelEdit.test(clause) || cancelRevision.test(clause)){
        stopped=true;
        clauses.length=0;
      }else clauses.push(clause.replace(/^(?:请)?(?:保留|沿用|保持)\s*(第.+?(?:方向|方案|提案|构思))$/u,"$1保持原样"));
    }
  }
  return {clauses,stopped};
}

export function singleDirectionRevision(message:string):number|undefined {
  return singleSelection(revisionClauses(message).clauses);
}

function singleSelection(parts:string[]):number|undefined {
  // A negative clause may protect a sibling. Keep its scope separate from the requested edit.
  const clauses=parts.flatMap(part=>part.split(/(?=(?:其他|其它|其余|剩下的).{0,12}(?:不要|别|不动|不改|保持|沿用))/u));
  const protectedPositions=new Set<number>();
  let target:number|undefined;
  for(const part of clauses){
    const clause=part.trim();
    if(cancelEdit.test(clause))return;
    const ordinals=[...clause.matchAll(/第\s*([0-9]+|[一二两三四五六七八九十]+)/gu)];
    if(preserveDirection.test(clause)){
      for(const ordinal of ordinals)protectedPositions.add(quantity(ordinal[1]!));
      continue;
    }
    const ordinal=ordinals[0];
    if(!ordinal){
      if(namesOtherDirections.test(clause) && mentionsEdit.test(clause))return;
      continue;
    }
    if(ordinals.length>1)return;
    const before=clause.slice(0,ordinal.index), after=clause.slice(ordinal.index!+ordinal[0].length);
    const item=/^\s*(?:个|条|种|款|项|套)?\s*(?:创意)?(?:方向|构思|想法|方案|提案)/u.test(after);
    const implicit=onlyEdit.test(before) && /^\s*(?:个|项)(?:[:：\s]|$)/u.test(after);
    if(!(item && (editBefore.test(before) || editAfter.test(after))) && !implicit)return;
    const value=quantity(ordinal[1]!);
    if(!Number.isInteger(value) || value<1 || (target!==undefined && target!==value))return;
    target=value;
  }
  if(target!==undefined && !protectedPositions.has(target))return target;
}
// Only explicit scope changes replace a pending selection. A missing ordinal is
// a detail, not permission to revise the whole set. [] records a cancellation.
export function directionSelection(message:string, pending:number[]|undefined, count:number):number[]|undefined {
  const current=pending?.length ? pending : undefined;
  const {clauses,stopped}=revisionClauses(message);
  const instruction=clauses.join(",");
  const first=clauses[0]??"";
  const protectedItems=new Set<number>();
  for(const c of clauses){
    if(preserveDirection.test(c) && /(?:方向|方案|构思|提案|第.+项)/u.test(c))
      for(const m of c.matchAll(/第\s*([0-9]+|[一二两三四五六七八九十]+)/gu))protectedItems.add(quantity(m[1]!));
  }
  const allowed=(selected:number[])=>selected.filter(i=>!protectedItems.has(i));
  const single=singleSelection(clauses);
  if(single){
    const command=clauses.find(c=>c.includes("第") && !preserveDirection.test(c)) ?? first;
    const exclusive=onlyEdit.test(command.split("第",1)[0]!) || /(?:只|仅)(?:把|将|对)?\s*第/u.test(command);
    const add=!stopped && !exclusive && current && (/^(?:另外|再|也|同时|还要)/u.test(command) || /(?:方向|方案)也/u.test(command));
    return allowed(add ? [...new Set([...current,single])].sort((a,b)=>a-b) : [single]);
  }
  const command=first.replace(/^(?:改为|改成|现在|这次)/u,"");
  // A subset must explicitly name the items. A whole-set command cannot override a protected sibling.
  const subset=command.match(/^(?:只|仅)?(?:修改|调整|改|重写)(第.+(?:方向|方案))$/u);
  if(subset){
    const parts=subset[1]!.split(/[、和与及]/u);
    const names=parts.map(s=>s.match(/^第([一二两三四五六七八九十0-9]+)(?:个|项)?(?:方向|方案)?$/u));
    if(parts.length>1 && names.every(m=>m!==null))
      return allowed([...new Set(names.map(m=>quantity(m![1]!)))].sort((a,b)=>a-b));
  }
  if(stopped)return [];
  if(!current)return;
  const all=/^(?:把)?(?:全部|所有|每个|每一个)(?:的)?(?:创意)?(?:方案|方向)?(?:都)?(?:修改|重写|调整|改|重做)(?:一下|一遍|掉|了)?$/u;
  const editAll=/^(?:修改|重写|调整|改|重做)(?:全部|所有)(?:的)?(?:创意)?(?:方案|方向)$/u;
  if((all.test(command) || editAll.test(command)) && !preserveDirection.test(instruction) && !/(?:除外|除了|除第|取消|暂缓)/u.test(instruction))
    return Array.from({length:count},(_,i)=>i+1);
  return allowed(current);
}

type Direction={title:string;idea:string};
export function reviseDirections<T extends Direction>(original:T[],suggestion:T[],ordinals:number[]):T[]|undefined {
  if(ordinals.length===1)return reviseOneDirection(original,suggestion,ordinals[0]!);
  if(!ordinals.length || suggestion.length!==original.length || new Set(ordinals).size!==ordinals.length)return;
  const merged=original.slice();
  for(const ordinal of ordinals){
    const update=reviseOneDirection(original,suggestion,ordinal);
    if(!update)return;
    merged[ordinal-1]=update[ordinal-1]!;
  }
  return merged;
}
export function reviseOneDirection<T extends Direction>(original:T[],suggestion:T[],ordinal:number):T[]|undefined {
  if(!Number.isSafeInteger(ordinal) || ordinal<1 || ordinal>original.length)return;
  const correction=suggestion.length===1?suggestion[0]:suggestion.length===original.length?suggestion[ordinal-1]:undefined;
  if(!correction)return;
  const old=original[ordinal-1]!;
  if(old.title.normalize("NFKC").trim()===correction.title.normalize("NFKC").trim() &&
    old.idea.normalize("NFKC").trim()===correction.idea.normalize("NFKC").trim())return;
  return original.map((item,index)=>index===ordinal-1?correction:item);
}
type Item={title:string};
export function completeDelivery(turns:string,directions:{items:(Item&{idea:string})[]}|undefined,design:{items:(Item&{direction:string})[]}|undefined,hasPreset:boolean){
  const wanted=requestedQuantity(turns);
  const items=directions?.items.map(i=>[i.title,i.idea]) ?? design?.items.map(i=>[i.title,i.direction]);
  if(!items)return wanted===undefined && hasPreset;
  if(wanted===undefined && directions && !/(?:方向|构思|创意|方案|提案|构图|设计想法|给.{0,12}建议|想.{0,8}点子)/u.test(turns.replace(/[《「“][^》」”]*[》」”]/gu,"")))return false;
  return (wanted===undefined || items.length===wanted) && items.length>0 &&
    [0,1].every(column=>new Set(items.map(i=>i[column]!.normalize("NFKC").trim().toLowerCase())).size===items.length);
}
