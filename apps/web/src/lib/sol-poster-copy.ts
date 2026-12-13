// A quoted ban is a constraint, never a line of poster copy.
export function posterCopyPolicy(notes:string, approved:string) {
  const excluded=new Set<string>();
  // Only an explicit, standalone reversal can lift an earlier quoted ban.
  // It cannot add a line to the project's confirmed copy.
  const ban=/(?:不要(?:使用|用|写|出现|保留)?|不得(?:使用|出现)?|禁用|别(?:用|写)|去掉|排除)\s*(?:旧(?:的)?(?:口号|文案))?\s*[：:]?\s*[「“"]([^」”"\n]{1,120})[」”"]/gu;
  const restore=/(?:^|(?<=[。！!；;\n]))[ \t]*(?:请)?(?:恢复使用|取消禁用|重新允许使用)[ \t]*[「“"]([^」”"\n]{1,120})[」”"][ \t]*(?=$|[。！!；;\n])/u;
  const designNotes=notes.replace(new RegExp(ban.source+"|"+restore.source,"gu"), (_match,remove:string|undefined,allow:string|undefined)=>{
    if(remove!==undefined){
      excluded.add(remove.trim());
      return "排除已指明的旧文案";
    }
    const term=allow!.trim();
    if(term && approved.includes(term))excluded.delete(term);
    return "可用文案以本次确认清单为准";
  });
  const copy=approved.split(/\r?\n/).filter(line=>![...excluded].some(term=>term&&line.includes(term))).join("\n");
  return {designNotes,copy,excluded:[...excluded]};
}

// Composition can describe light, typography or a decision to omit text. Only
// treat an explicit instruction to place lettering as proposed on-image copy.
export function proposesExcludedPosterCopy(description:string,excluded:readonly string[]) {
  if(!excluded.length)return false;
  const negated=(index:number)=>/(?:不要|不用|无需|避免|不再|不得|禁止|别|排除|禁用|不)(?:将|把|给|让|在(?:画面|海报)?(?:上|的)?)?\s*[「“"'‘]?\s*$/u.test(description.slice(0,index));
  const quotedPlacement=/[「“"'‘]([^」”"'’\n]+)[」”"'’]\s*(?:作为|用作|设为|用于)\s*(?:海报)?(?:主标题|副标题|标题|口号|标语|文案|配字)/gu;
  for(const match of description.matchAll(quotedPlacement)){
    if(!negated(match.index)&&excluded.some(term=>term&&match[1]!.includes(term)))return true;
  }
  const placement=/(?:主标题|副标题|标题|口号|标语|文案|配字|文字)(?:\s*(?:要|直接)?\s*(?:写(?:上|成|为|入)?|印(?:上|成)|改为|设为|(?<styleOrCopy>使用|采用|用|为))|\s*(?=[:：]))|写上|印上|加上字样/gu;
  for(const match of description.matchAll(placement)){
    if(negated(match.index))continue;
    const after=description.slice(match.index+match[0].length).replace(/^[\s：:]+/u,"");
    const quoted=/^[「“"'‘]([^」”"'’\n]*)[」”"'’]/u.exec(after);
    const copy=quoted ? quoted[1]! : after.split(/[。；;，,！？!?\n]|同时|并(?:用|以|将|配)|搭配|配合|采用/u,1)[0]!;
    // With verbs such as 使用, unquoted text can also describe typography.
    const styleOrCopy=!quoted&&match.groups?.styleOrCopy;
    if(excluded.some(term=>term.length>0&&(styleOrCopy?copy.trim()===term:copy.includes(term))))return true;
  }
  return false;
}
