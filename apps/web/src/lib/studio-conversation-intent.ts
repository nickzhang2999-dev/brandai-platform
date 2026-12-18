import { StudioConversationIntent, StudioConversationPixels, type StudioConversationInput, type StudioConversationReference, resolveGenerationSize } from "@brandai/contracts";
import { studioConversationFeedback } from "./studio-conversation-feedback";

/** A free-form scene can be a creation brief without a generation keyword.
 * These are only negative boundaries, shared with the worker so commentary
 * cannot incur a semantic-model charge before it is rejected by the parser.
 * Quoted image copy is not an instruction to the application. */
export function studioConversationNonActionable(input: Pick<StudioConversationInput, "text">): boolean {
  const text = input.text.replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’/g, "").trim();
  if (!text) return true;
  // An explicit request for advice or a pause cannot buy an image or an intent call.
  if (/(?:^|[，,。；;\n！!\s])(?:请|麻烦|帮我|我)?(?:这次|本次)?(?:先)?(?:只|仅)(?:需要|要|想|做|给我|给|帮我|看|进行){0,3}\s*(?:点评|评价|分析|审稿|建议|意见|比较|对比|讨论|说说|提建议)|(?:先别|别急着|先不|暂不|不要|不用|无需|禁止)\s*(?:动手|改图|出图|重绘|修改|执行操作)(?=$|[，,。；;\n！!\s])/u.test(text)) return true;
  if (/(?:先别|暂时不要|暂不|不要|别|不用|无需)\s*(?:生成|生图|制作|创作|开始|执行)|(?:先|只是|仅供)\s*(?:看看|讨论|参考)|(?:do not|don't)\s+(?:generate|create)/i.test(text)) return true;
  if (/[？?]|(?:是不是|能不能|可不可以|是否|为什么|为啥|怎么回事|怎么会|咋回事)|(?:怎么样|如何评价|好不好|是什么|为什么|觉得如何|吗)\s*[。！!]?\s*$/.test(text)) return true;
  const clauses = text.split(/[，,。；;\n！!]/).map(clause => clause.trim()).filter(Boolean);
  return clauses.length > 0 && clauses.every(clause => {
    // A negative-only clause is not an action. A complete scene may still
    // contain constraints ("小狐狸在门口等朋友，不要红色背景").
    if (/^(?:请|我)?\s*(?:图片\s*\d+\s*(?:的)?)?\s*(?:(?:构图|场景|环境|画面|背景|光影|光照|光线|颜色|色调|阳光)\s*)?(?:不要|不需要|无需|不用|不必|禁止|不想|不能|不准|别让|别把)|^(?:do not|don't)\s+edit/i.test(clause)) return true;
    if (/^(?:(?:图片\s*\d+\s*(?:的)?)?\s*(?:构图\s*(?:保持|维持)(?:不变|原样)|(?:保持|维持|保留)\s*(?:原有|原|当前)?构图(?:不变|原样)?|不(?:改|改变|修改|调整)\s*(?:原有|原|当前)?构图))$/.test(clause)) return true;
    if (/(?:很(?:好|自然|真实|漂亮|棒)|不错|好看|很好看|真好看|效果不错|非常漂亮|非常好看)\s*(?:啊|呀|呢|的)?$/.test(clause)) return true;
    if (/^(?:参考|看看|看一下|我觉得|我感觉).*(?:效果|样子|风格|照片|图片)$/.test(clause)) return true;
    if (/^(?:阳光|月光)\s*(?:洒下|洒下来|照进|洒进)(?:来)?$/.test(clause)) return true;
    if (/^(?:文案为|文字为|标题为|写上|写着|标注|印上|text\s+(?:says|is))\s*$/i.test(clause)) return true;
    return /^(?:(?:这是|这张|这几张|图片\s*\d+|参考图|参考|看看|看一下|好[的]?|谢谢|继续|根据这张图|根据图片\s*\d+|用这张参考)[\s]*)+$/.test(clause);
  });
}

/** A reference alone never implies editing it. A clear scene brief can create
 * a new image; ambiguity about multiple images still requires clarification. */
export function parseStudioConversationIntent(input: StudioConversationInput, previous?: StudioConversationReference, decision?: { action: "generate" | "modify"; targetReferenceId: string | null }): StudioConversationIntent {
  const text = input.text.trim();
  const refs = [...input.references];
  const forcedId = input.quickEditTargetId ?? (decision?.action === "modify" ? decision.targetReferenceId : null);
  const forced = forcedId ? refs.find(ref => ref.referenceId === forcedId) : undefined;
  const clarify = (message: string) => StudioConversationIntent.parse({ action: "clarify", targetReferenceId: null, referenceIds: refs.map(ref => ref.referenceId), prompt: text,
    clarification: message, requestedSize: null, sizeSource: "default", sizeSelection: input.sizeSelection, parser: "safe-rules-v1" });
  const feedback = studioConversationFeedback(input);
  if (feedback) return clarify(feedback);
  if (studioConversationNonActionable(input)) return clarify("这次要参考图片创作，还是修改已有图片？确认后再开始。");
  if (forcedId && !forced) return clarify("指定的修改对象不在本次引用中，请重新选择修改对象。");
  if (decision?.action === "modify" && !forced) return clarify("请选择可编辑的修改对象。");
  const explicitNew = decision?.action === "generate" || /(?:重新(?:生成|设计|制作)|新建|新做|全新|另做|另外|再生成|(?:生成|设计|制作)\s*(?:一|1)\s*(?:张|幅|个)|合成|融合|组合|结合|new\s+(?:image|design)|combine|compose)/i.test(text);
  const compositionPattern = "(?:构图\\s*(?:保持|维持)(?:不变|原样)|(?:保持|维持|保留)\\s*(?:原有|原|当前)?构图(?:不变|原样)?|不(?:改|改变|修改|调整)\\s*(?:原有|原|当前)?构图)";
  // Negation applies only to these new natural-language rules, not the legacy
  // editor commands. Keep separate affirmative clauses so a negative lighting
  // constraint does not suppress an explicit scene replacement elsewhere.
  const affirmativeClauses = text.split(/[，,。；;\n]/).filter(clause => !/(?:不要|不需要|无需|不用|不必|禁止|不想|不能|不准|别(?=\s*(?:把|将|再|做|进行|让|使|弄|给|对|场景|环境|渲染|增强|改善|优化|增加|补充)))/.test(clause));
  const preservesComposition = affirmativeClauses.some(clause => new RegExp(compositionPattern).test(clause));
  const atmosphereAdjustment = affirmativeClauses.some(clause => /(?:场景|画面|环境)\s*(?:要|需要|应当|变得|变为)\s*(?:更)?(?:有|具有|呈现)?\s*(?:更)?(?:真实感|真实|写实|逼真)|(?:^|并|同时)\s*(?:请|帮我|需要|要|希望)?\s*(?:渲染|增强|改善|优化|增加|补充)\s*(?:光影|光照|光线|灯光|日照|阳光|真实感)/i.test(clause));
  const sceneReplacementPattern = "(?:场景|环境)\\s*(?:替换|更换)\\s*(?:为|成|到)";
  // A description such as "阳光很好" or a preservation request alone is
  // not a paid edit. Existing composition + a concrete visual instruction is.
  const contextualEdit = preservesComposition && atmosphereAdjustment;
  const sceneReplacementClauses = affirmativeClauses.filter(clause => new RegExp(sceneReplacementPattern).test(clause));
  const sceneReplacement = sceneReplacementClauses.length > 0;
  // A comparative visual request is actionable without requiring a magic edit
  // verb or a composition constraint. Quotes, commentary and questions aren't.
  const visualClauses = text.replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’/g, "").split(/[，,。；;\n]/)
    .filter(clause => !/[“”"「」？?]|(?:参考|效果|觉得|是不是|能不能|可不可以|是否|吗|不要|不需要|无需|不用|不必|禁止|不想|不能|不准)|(?:不|别).{0,8}(?:更|一点|一些|阳光)/.test(clause));
  const visualAdjustment = (clause: string) => /(?:光影|光照|光线|灯光|色调|颜色|背景|场景|画面|环境)\s*(?:请|要|需要|变得|变为|显得)?\s*(?:(?:更|再)\s*(?:自然|真实|写实|逼真|明亮|柔和|温暖|清晰|暗|亮)(?:一些|一点)?|(?:自然|真实|写实|逼真|明亮|柔和|温暖|清晰|暗|亮)(?:一些|一点))(?:吧)?\s*[！!]?\s*$/.test(clause)
    || /(?:请|让|使)\s*阳光\s*(?:洒下|洒进|照进)/.test(clause);
  const naturalEditClauses = visualClauses.filter(visualAdjustment);
  const edit = /(?:修改|改成|改为|改一下|改图|调整|换成|变成|去掉|删除|移除|背景.*(?:改|换)|(?:改|换).*背景|edit|change|remove)/i.test(text) || contextualEdit || sceneReplacement || naturalEditClauses.length > 0;
  const continuing = /(?:继续|上一张|刚才那张|上张|last\s+(?:image|result))/i.test(text);
  let target = forced;
  if (!decision && !target && !explicitNew) {
    const named = refs.filter(ref => {
      const escaped = ref.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:修改|调整|改|edit|change)\\s*(?:一下\\s*)?${escaped}(?![0-9])|${escaped}(?![0-9])\\s*(?:的)?[^，。;]{0,16}(?:改成|改为|换成|修改)`, "i").test(text)
        || sceneReplacementClauses.some(clause => new RegExp(`${escaped}(?![0-9])\\s*(?:的)?[^，。;]{0,16}${sceneReplacementPattern}`, "i").test(clause))
        || contextualEdit && affirmativeClauses.some(clause => new RegExp(`${escaped}(?![0-9])\\s*(?:的)?${compositionPattern}`, "i").test(clause))
        || naturalEditClauses.some(clause => new RegExp(`${escaped}(?![0-9])\\s*(?:的)?\\s*(?:光影|光照|光线|灯光|色调|颜色|背景|场景|画面|环境)`, "i").test(clause));
    });
    if (named.length > 1) return clarify("这次要修改哪张图片？请明确写出图片名称，其他图片可以作为参考。");
    target = named[0];
    if (!target && continuing) {
      if (!previous) return clarify("无法唯一确定上一张结果，请把要继续修改的图片加入对话。");
      target = refs.find(ref => ref.assetId === previous.assetId);
      if (!target) return clarify("请将上一张结果加入本次对话引用，再继续修改。");
    }
    if (!target && edit && refs.length === 1) target = refs[0];
  }
  if (target && !target.shapeId) return clarify("快捷改图需要画布中的图片，请先将这张素材加入画布再选择它。");
  if (!decision && !forced && !explicitNew && refs.length > 1 && !target) return clarify("你引用了多张图片：要合成一张新图，还是修改其中一张？请写明图片名称。");
  if (!decision && !forced && edit && !target && !explicitNew) return clarify("请把要修改的图片加入对话，或明确说明需要设计一张新图。");
  if (!target && refs.some(ref => ref.purpose === "EXACT") && !input.outputFrameId) return clarify("严格保留素材需要指定输出画框，请选择画框，或将素材用途改为参考后发送。");

  // Quoted/copywriting dimensions are poster content, not output settings.
  const sizeText = text.replace(/“[^”]*”|"[^"]*"|'[^']*'|「[^」]*」|『[^』]*』|‘[^’]*’/g, "").replace(/(?:写上|写着|文字为|文案为|标注|印上|标题为|text\s+(?:says|is))[^，。;]*/gi, "");
  const dimensions = [...sizeText.matchAll(/(\d{2,5})\s*(?:×|x|X|\*|乘)\s*(\d{2,5})(?:\s*(?:像素|px))?/g)].map(match => ({ width: Number(match[1]), height: Number(match[2]) }));
  if (/(?:\d+(?:\.\d+)?)\s*(?:厘米|毫米|英寸|cm|mm|inch)/i.test(sizeText)) return clarify("请用像素宽高指定图片尺寸，例如 1080×1920；印刷单位需要先确定 DPI。");
  if (dimensions.length > 1 && dimensions.some(value => value.width !== dimensions[0]!.width || value.height !== dimensions[0]!.height)) return clarify("对话里有不同的输出尺寸，请只保留这次需要的宽×高。");
  const ratios = [...sizeText.matchAll(/(?:比例\s*(?:为|是|用)?\s*)?(1:1|4:5|3:4|2:3|9:16|5:4|4:3|3:2|16:10|16:9|2\.35:1|3:1)(?![\d:])/g)].map(match => match[1]!);
  if (new Set(ratios).size > 1) return clarify("对话里出现了多个比例，请确认这次的输出比例。");
  const tiers = [...sizeText.matchAll(/\b([1248])\s*[kK]\b/g)].map(match => `${match[1]}K`);
  if (tiers.some(tier => !["1K", "2K"].includes(tier)) || new Set(tiers).size > 1) return clarify("当前对话生成支持 1K 和 2K；更大的文件请通过图片尺寸工具明确设置。");
  let sizeSelection = { ...input.sizeSelection };
  let requestedSize = dimensions[0] ?? input.requestedSize ?? null;
  let sizeSource: StudioConversationIntent["sizeSource"] = requestedSize ? "dialog-pixels" : "control";
  if (!requestedSize && (ratios.length || tiers.length)) {
    sizeSelection = { ratioKey: (ratios[0] ?? input.sizeSelection.ratioKey) as typeof input.sizeSelection.ratioKey, resolutionTier: (tiers[0] ?? input.sizeSelection.resolutionTier) as "1K" | "2K" };
    if (sizeSelection.ratioKey === "custom") sizeSelection.customRatio = input.sizeSelection.customRatio;
    const resolved = resolveGenerationSize(sizeSelection);
    requestedSize = { width: resolved.width, height: resolved.height };
    sizeSource = "dialog-ratio";
  } else if (!requestedSize && target) {
    requestedSize = { width: target.width, height: target.height }; sizeSource = "target";
  } else if (!requestedSize) { const resolved = resolveGenerationSize(sizeSelection); requestedSize = { width: resolved.width, height: resolved.height }; }
  if (!StudioConversationPixels.safeParse(requestedSize).success) return clarify("该尺寸超过支持范围：单边 32–8192 像素，总量不超过 1677 万像素，比例在 1:3 到 3:1 之间。");
  if (dimensions.length && ratios.length) {
    const [w, h] = ratios[0]!.split(":").map(Number);
    if (Math.abs(requestedSize.width / requestedSize.height - w! / h!) > 0.01) return clarify("宽高和比例要求不一致，请确认一个输出尺寸。");
  }
  return StudioConversationIntent.parse({ action: target ? "modify" : "generate", targetReferenceId: target?.referenceId ?? null,
    referenceIds: refs.filter(ref => ref.referenceId !== target?.referenceId).map(ref => ref.referenceId), prompt: text, clarification: null,
    requestedSize, sizeSource, sizeSelection, parser: "safe-rules-v1" });
}

/** Only an independent, text-only brief can become a new image job after an
 * unresolved planner attempt. Never use a model rewrite or a guessed target. */
export function originalTextCreation(input: StudioConversationInput, intent: StudioConversationIntent) {
  if (intent.modelStatus !== "UNKNOWN" || intent.action !== "clarify" || intent.targetReferenceId ||
      intent.referenceIds.length || intent.options?.length || intent.correctionOptions?.length || intent.imagePrompt ||
      input.decision || input.quickEditTargetId || input.references.length || input.outputFrameId ||
      intent.prompt !== input.text || intent.parser !== "structured-model-v2") return null;
  if (intent.modelFailure && !["PROVIDER_TIMEOUT", "PROVIDER_NETWORK", "PROVIDER_UNAVAILABLE"].includes(intent.modelFailure.code)) return null;
  const original = parseStudioConversationIntent(input);
  return original.action === "generate" ? original : null;
}
