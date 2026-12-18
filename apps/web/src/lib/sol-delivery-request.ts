import { SolCanvasDelivery } from "@brandai/contracts";
import { variantKeys, variantSizes, type VariantSize } from "./owned-canvas-variants";
import { deliverySize } from "./sol-delivery-sizes";

type Copy = Partial<Pick<SolCanvasDelivery, "title" | "subtitle" | "kicker">>;
export type DeliveryRequest = {
  requested: boolean;
  blocked: boolean;
  sizes: VariantSize[];
  layout?: SolCanvasDelivery["layout"];
  copy: Copy;
};

// Extract only labelled values. Do not parse a slogan as a size request, a
// permission to edit, or a request to review. Preserve internal whitespace.
const labelled = /(?:^|(?<=[，,。；;、！!\n]))[ \t]*(?:请)?(主标题|标题|副标题|眉题)[ \t]*(?:原样|原封不动)?(?:使用|保留|设为|[改换][成为]|写作|写成|写|用|为|是)?[ \t]*[：:]?[ \t]*(?:「([^「」\r\n]*)」|“([^“”\r\n]*)”|"([^"\r\n]*)")[ \t]*(?=$|[，,。；;、！!\n])/gu;
const plain = /(?:^|(?<=[，,。；;、！!\n]))[ \t]*(?:请)?(主标题|标题|副标题|眉题)[ \t]*(?:原样|原封不动)?(?:使用|设为|改为|写作|写成|用|为|是|[：:])[ \t]*[：:]?[ \t]*([^「」“”"\r\n，,。；;、！!？?]+)/gu;
const layout = /母稿(?:版式)?\s*(?:为|用|选|采用|做成|使用|[：:])?\s*(左右编排|左右排版|左文右图|方形画册|方版|方图|竖版海报|竖版|editorial|square|poster)/giu;
const convert = /(?:做|排|改|换|转换?|扩|适配)(?:成|为|到)/u;
const create = /制作|创建|新建|生成|适配|做|来一套|出一套|设计(?=\s*[一二三两\d])|排版(?=[：:])/u;
const want = /需要|我要|想要|给我|准备/u;
const packageName = /多尺寸|多渠道|跨渠道|母稿/u;
const refuse = /拒绝|取消|不要|不得|不用|不必|不需要|无需|禁止|暂不|不能|不准|勿|(?:不|(?<!分)别)(?:再)?(?:做|生成|改|新建|创建|制作|适配)/u;
const destinations = /(方图|方版|正方形|主图|\bsquare\b)|(竖版|竖图|竖幅|\bportrait\b)|(横幅|横版|横图|\b(?:banner|landscape)\b)|\d+\s*(?:px\s*)?[x×*]\s*\d+\s*(?:px)?|(\d+)\s*[:：]\s*(\d+)/giu;
const mentionsOutput = (text: string) => packageName.test(text) || text.search(destinations) >= 0;
const inspect = /预演|预览|看|查|核对|统计|对比|比较|分析|讲讲|解释|描述|告诉|知道|确认|找出|列出|建议/u;

// A size describes an output only when it belongs to the request. A source
// before the verb, a question or an existing canvas label grants no such intent.
function outputClause(part: string, listing: boolean) {
  if (/[?？]|请问|怎么|如何|是否|能否|可否|能不能|可不可以|哪[个种里儿]|什么|如果|假如|吗\s*$/u.test(part)) return;
  const each = /(?:各|都|分别)\s*(?:做|制作|出)\s*[一二三两\d]*[张幅份版个套]?\s*$/u.exec(part);
  if (each) return part.slice(0, each.index);
  const verb = convert.exec(part) ?? create.exec(part);
  const request = verb ?? want.exec(part);
  if (!request && !listing) return;
  const before = request ? part.slice(0, request.index) : "";
  if (inspect.test(before) || /(?:已经?|刚才|之前|原先|上次|曾经)\s*$/u.test(before)) return;
  const outputs = (request ? part.slice(request.index + request[0].length) : part).trim();
  if (/^(?:的|过|好|了)|(?:标题|文字|文案)(?:的|改|换|位置|坐标|$)|(?:上|里|中|的)(?:主标题|副标题|标题|文字|文案|位置|尺寸)/u.test(outputs)) return;
  // In "给我方图上的编号", the requested object is the number. In
  // "给我一张新的方图" it is the square image. Lists follow the same rule.
  if (!verb) {
    const object = outputs.slice(outputs.lastIndexOf("的") + 1);
    if (!mentionsOutput(object) || inspect.test(outputs) ||
        /参考|现有|已有|已经|原图|原稿|当前|现在|保留|不动|不变/u.test(outputs)) return;
  }
  return outputs;
}

export function deliveryRequest(message: string): DeliveryRequest {
  const goal: DeliveryRequest = {requested:false, blocked:false, sizes:[], copy:{}};
  function copy(label: string, text: string) {
    const key = label === "眉题" ? "kicker" : label === "副标题" ? "subtitle" : "title";
    const value = text.trim();
    if (goal.copy[key] !== undefined && goal.copy[key] !== value) goal.blocked = true;
    goal.copy[key] = value;
    return "";
  }
  const prose = message.replace(labelled, (_, label, a, b, c) => copy(label, a ?? b ?? c))
    .replace(plain, (_, label, value) => copy(label, value))
    .replace(/「[^「」\n]*」|“[^“”\n]*”|"[^"\n]*"/gu, "");
  let listing = false;
  for (const raw of prose.split(/[，,。；;！!\n]|(?<=[？?])/u)) {
    if (/审稿|点评|评审|评价|分析一下|怎么做|如何做|只(?:看|分析|检查|提供建议|给建议|提建议)|不要(?:新增|加)?(?:文案|文字|标题)|无字版/.test(raw) ||
        /^\s*(?:拒绝|取消|不要|无需|停下|停止|不做)\s*$/.test(raw)) goal.blocked = true;
    if (refuse.test(raw)) {
      if (mentionsOutput(raw) || /排版|提案|画框|制作|创建|新建|适配|不要做|不做|(?:做|生成)了?$/u.test(raw)) goal.blocked = true;
      continue;
    }
    const part = raw.replace(layout, (match, text:string, offset:number) => {
      const prefix = raw.slice(0, offset).trim();
      if (prefix && prefix !== "请" && !create.test(prefix) && !want.test(prefix) && !convert.test(prefix)) return match;
      const key = /方|square/i.test(text) ? "square" : /竖|poster/i.test(text) ? "poster" : "editorial";
      if (goal.layout && goal.layout !== key) goal.blocked = true;
      goal.layout = key;
      return "母稿";
    });
    const outputs = outputClause(part, listing);
    if (outputs === undefined) continue;
    const namedOutput = mentionsOutput(outputs);
    if (namedOutput || /(?:一套|图|物料|尺寸|排版|画框|[：:])$/u.test(outputs)) listing = true;
    if (!namedOutput) continue;
    goal.requested = true;
    for (const channel of outputs.split(/[、+＋和及与&/]/u)) {
      const named = new Set<VariantSize>();
      let measured = false;
      for (const [token, square, portrait, landscape, w, h] of channel.matchAll(destinations)) {
        const key = square ? "square" : portrait ? "portrait" : landscape ? "landscape"
          : w ? variantKeys.find(k => +w > 0 && variantSizes[k].w * Number(h) === variantSizes[k].h * +w)
          : deliverySize(token);
        if (!square && !portrait && !landscape) measured = true;
        if (!key) goal.blocked = true;
        else {
          named.add(key);
          if (!goal.sizes.includes(key)) goal.sizes.push(key);
        }
      }
      if (measured && named.size > 1) goal.blocked = true;
    }
  }
  const editing = /移动|挪动|往[左右上下]|向[左右上下]|旋转|扶正|改标题|改字|替换|删除|缩小|放大|对齐|(?:标题|文字|文案)\s*(?:改|换|写)(?:成|为)/u.test(prose);
  if (goal.blocked || editing) goal.requested = false;
  return goal;
}

export function deliveryMismatch(plan: SolCanvasDelivery, goal: DeliveryRequest) {
  const fields: ("sizes" | "layout")[] = [];
  if (goal.sizes.length && (goal.sizes.length !== plan.sizes.length || goal.sizes.some(size => !plan.sizes.includes(size)))) fields.push("sizes");
  if (goal.layout && goal.layout !== plan.layout) fields.push("layout");
  return fields;
}

export function applyDeliveryRequest(plan: SolCanvasDelivery, goal: DeliveryRequest) {
  if (goal.blocked || deliveryMismatch(plan, goal).length) return;
  const validated = SolCanvasDelivery.safeParse({...plan, ...goal.copy});
  return validated.success ? validated.data : undefined;
}
