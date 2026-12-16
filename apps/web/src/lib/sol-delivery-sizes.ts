import { SolCanvasDelivery, SolReview } from "@brandai/contracts";
import { z } from "zod";
import { variantKeys, variantSizes } from "./owned-canvas-variants";
import { layouts } from "./owned-master";
import type { DeliveryRequest } from "./sol-delivery-request";

const pixels = z.object({
  width: z.number().int().positive(), height: z.number().int().positive(),
}).strict();

// Accept exact dimensions only at the model boundary. Never use ratios,
// approximate sizes or an object's label as a substitute for the pixel pair.
function sizeKey(value: unknown) {
  let width: number, height: number;
  if (typeof value === "string") {
    const match = /^([1-9]\d{0,4})[ \t]*(?:px[ \t]*)?[x×*][ \t]*([1-9]\d{0,4})(?:[ \t]*px)?$/i.exec(value.trim());
    if (!match) return value;
    width = Number(match[1]);
    height = Number(match[2]);
  } else {
    const pair = pixels.safeParse(value);
    if (!pair.success) return value;
    ({ width, height } = pair.data);
  }
  return variantKeys.find(key => variantSizes[key].w === width && variantSizes[key].h === height) ?? value;
}

const sizes = SolCanvasDelivery.shape.sizes;
export const modelDeliverySize = z.preprocess(sizeKey, sizes.innerType().element);
export function deliverySize(value: string) {
  const parsed = modelDeliverySize.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
export const modelDelivery = SolCanvasDelivery.extend({
  sizes: z.preprocess(value => Array.isArray(value) && value.length <= variantKeys.length
    ? value.map(sizeKey) : value, sizes),
});
export const modelDeliveryOffer = z.object({
  recommendation: SolReview.shape.recommendation.optional(), delivery: modelDelivery,
}).strict();

// A model may repeat the full answer despite a field-only request. Require
// the same source and a valid envelope, then consume only the requested slots.
export function permitsDeliveryCorrection(value: unknown, fields: {name: string; schema: z.ZodTypeAny}[], source: unknown) {
  const slots = Object.fromEntries(fields.map(field => [field.name, field.schema]));
  if (z.object({fields: z.object(slots).strict()}).strict().safeParse(value).success) return true;
  const offer = modelDeliveryOffer.extend({ primarySkill: z.literal("targeted-revision").optional() }).safeParse(value);
  return offer.success && offer.data.delivery.sourceId === source;
}

const mapping = variantKeys.map(key => {
  const { label, w, h } = variantSizes[key];
  return JSON.stringify(key) + " " + label + " " + w + "×" + h;
}).join("、");
const choices = "delivery.sizes 只填不重复的英文字符串数组，按用户要求选择 " + mapping +
  "。主图、竖版海报、横幅分别对应这三种。不要填对象、比例或像素值。delivery.layout 只选一个母稿版式，允许 " +
  SolCanvasDelivery.shape.layout.options.map(key => JSON.stringify(key) + " " + layouts[key].label).join("、") + "。";

function requiredChannels(goal?: DeliveryRequest) {
  return goal?.sizes.length ? goal.sizes : variantKeys;
}

export function deliveryInstructions(sourceId: string, goal: DeliveryRequest) {
  return [
    "用户明确要求把现有图排成母稿、跨渠道物料或多个尺寸时，用 targeted-revision。先 query_objects(" +
      JSON.stringify({ mode: "read", id: sourceId }) + ") 核对来源。新建关联画框不调用 preview_objects。",
    choices,
    '最终 JSON 的 primarySkill 为 "targeted-revision"，delivery 对象必填 sourceId、layout、title 和 sizes。只返回提案或待确认的问题。无需调用 inspect_visual、prepare_edit 或 prepare_generation。',
    goal.sizes.length ? "本单明确指定的全部尺寸，不能增减" : "三种尺寸的 sizes 字段示例",
    JSON.stringify({sizes: requiredChannels(goal)}),
    goal.layout ? "指定母稿版式为 " + goal.layout + "。" : "",
    Object.keys(goal.copy).length ? "已指定原文的字段须逐字保留 " + Object.keys(goal.copy).join("、") : "",
    "原样保留指定文案。眉题 kicker 和副标题 subtitle 可省略。仅提供可校对的短文案，勿编造价格、品牌或功效。不支持的尺寸、不要文字或缺少必要资料时先提问。不得声称已创建、已核准或已导出。普通编辑和审稿不返回 delivery。",
  ].join("\n");
}

export function deliveryCorrection(fields: string[], goal?: DeliveryRequest) {
  const keys = requiredChannels(goal);
  const example = Object.fromEntries(fields.map(name =>
    [name, name === "delivery.layout" ? goal?.layout ?? "editorial" : name === "delivery.sizes" ? keys
      : keys[Number(name.split(".").at(-1))] ?? keys[0]]));
  return "仅修正 " + fields.join("、") + "。" + choices +
    (goal?.sizes.length ? "明确要求的全部尺寸为 " + JSON.stringify(goal.sizes) + "，不能增减。" : "") +
    "按本单实际需求填写。只返回这些字段，保留其他尺寸、来源和全部文案。勿调用工具。格式示例\n" +
    JSON.stringify({ fields: example });
}
