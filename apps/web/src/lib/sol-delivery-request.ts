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
const labelled = /(?:^|(?<=[，,。；;、！!\n]))[ \t]*(?:请)?(主标题|标题|副标题|眉题)[ \t]*(?:原样|原封不动)?(?:使用|保留|设为|改为|写作|写成|写|用|为|是)?[ \t]*[：:]?[ \t]*(?:「([^「」\r\n]*)」|“([^“”\r\n]*)”|"([^"\r\n]*)")[ \t]*(?=$|[，,。；;、！!\n])/gu;
const plain = /(?:^|(?<=[，,。；;、！!\n]))[ \t]*(?:请)?(主标题|标题|副标题|眉题)[ \t]*(?:原样|原封不动)?(?:使用|设为|改为|写作|写成|用|为|是|[：:])[ \t]*[：:]?[ \t]*([^「」“”"\r\n，,。；;、！!？?]+)/gu;
const layout = /母稿(?:版式)?\s*(?:为|用|选|采用|做成|使用|[：:])?\s*(左右编排|左右排版|左文右图|方形画册|方版|方图|竖版海报|竖版|editorial|square|poster)/giu;
const create = /做|制作|排成|适配|创建|准备|生成|需要|我要|来一套|出一套|给我|新建/;
const refuse = /拒绝|取消|不要|不得|不做|不用|不必|不需要|无需|禁止|暂不|别做|别生成|别改/;
const destinations = /(方图|方版|正方形|主图|\bsquare\b)|(竖版|竖图|竖幅|\bportrait\b)|(横幅|横版|横图|\b(?:banner|landscape)\b)|\d+\s*(?:px\s*)?[x×*]\s*\d+\s*(?:px)?|(\d+)\s*[:：]\s*(\d+)/giu;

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
  for (const raw of prose.split(/[，,。；;！!？?\n]/u)) {
    if (/审稿|点评|评审|评价|分析一下|怎么做|如何做|只(?:看|分析|检查|提供建议|给建议|提建议)|不要(?:新增|加)?(?:文案|文字|标题)|无字版/.test(raw) ||
        /^\s*(?:拒绝|取消|不要|无需|停下|停止|不做)\s*$/.test(raw)) goal.blocked = true;
    if (refuse.test(raw)) {
      if (/多尺寸|多渠道|母稿|排版|提案|画框|制作|创建|适配|不要做|不做/.test(raw) || raw.match(destinations)) goal.blocked = true;
      continue;
    }
    const part = raw.replace(layout, (_, text:string) => {
      const key = /方|square/i.test(text) ? "square" : /竖|poster/i.test(text) ? "poster" : "editorial";
      if (goal.layout && goal.layout !== key) goal.blocked = true;
      goal.layout = key;
      return "";
    });
    // In "把方图适配成横幅", the source is not itself an output.
    const outputs = part.replace(/^.*?(?:做成|改成|排成|适配成|扩成|转成)/, "");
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
  const editing = /移动|挪动|往[左右上下]|向[左右上下]|旋转|扶正|改标题|改字|替换|删除|缩小|放大|对齐/.test(prose);
  goal.requested = !goal.blocked && !editing && (/(?:多尺寸|多渠道|跨渠道|母稿)/.test(prose) ||
    !!goal.sizes.length && (create.test(prose) || goal.sizes.length > 1 || !!goal.copy.title));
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
