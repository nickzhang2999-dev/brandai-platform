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
export function singleDirectionRevision(message:string):number|undefined {
  const turn=message.normalize("NFKC").trim();
  const ordinals=[...turn.matchAll(/第\s*([0-9]+|[一二两三四五六七八九十]+)/gu)];
  if(ordinals.length!==1 || /(?:不要|别|禁止)\s*(?:改|调整|修改|换)/u.test(turn))return;
  const position=ordinals[0]!.index!;
  const before=turn.slice(0,position),after=turn.slice(position+ordinals[0]![0].length);
  const verb="(?:改(?:一下|一改|动|写)?|修改|调整|优化|细化|重写|换)";
  const item=/^\s*(?:个|条|种|款|项|套)?\s*(?:创意)?(?:方向|构思|想法|方案|提案)/u.test(after);
  if(!(item && (new RegExp(verb+"\\s*$","u").test(before) || new RegExp("^.{0,12}"+verb,"u").test(after))) &&
    !(new RegExp("(?:只|仅)(?:想|要)?"+verb+"\\s*$","u").test(before) && /^\s*(?:个|项)(?:[，。,:：\s]|$)/u.test(after)))return;
  const value=quantity(ordinals[0]![1]!);
  if(Number.isInteger(value) && value>=1)return value;
}
type Direction={title:string;idea:string};
export function reviseOneDirection(original:Direction[],suggestion:Direction[],ordinal:number):Direction[]|undefined {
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
