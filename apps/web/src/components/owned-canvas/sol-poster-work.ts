import { SOL_QUEUED_IMAGE_CANCELLED, type SolImageRole } from "@brandai/contracts";
import type { GenerationTask } from "./owned-editor-api";
import type { OwnedCanvasItem } from "../../lib/owned-canvas-model";

export const posterRoles = ["appearance", "scene", "detail"] as const;
export const posterRoleLabels = { appearance: "外观图", scene: "场景图", detail: "卖点图" } as const;

export function locateArchivedWork(task:Pick<GenerationTask,"requestId"|"results">,
  target:{requestId:string;versionId?:string},items:readonly Pick<OwnedCanvasItem,"id"|"kind"|"assetId"|"assetSha256"|"versionId">[]) {
  if(task.requestId!==target.requestId)throw new Error("归档请求已变化，请重新读取作品进度。");
  if(!target.versionId && task.results.length>1)throw new Error("这个任务有多个归档版本，请先读取作品进度并指定具体版本。");
  const asset=target.versionId?task.results.find(item=>item.versionId===target.versionId):task.results[0];
  if(!asset)throw new Error(target.versionId?"所选归档版本暂不可用，请重新读取作品进度。":"图片尚未归档，请先查看这张图的任务。");
  // Historical shapes may lack versionId. The archive ties each assetId to a unique version.
  const shape=items.find(item=>item.kind==="image" && item.assetId===asset.assetId &&
    item.assetSha256===asset.assetSha256 && (!item.versionId || item.versionId===asset.versionId));
  if(!shape)throw new Error("请先在任务记录中把这个归档版本放入画布。");
  return {shapeId:shape.id,asset};
}

const imageOrdinal = /第\s*([零一二三四五六七八九十]+|\d+)\s*(?:张|幅)(?:图片?)?/g;
const deliveryFormat = /[横竖方][版稿图]/g;
const explicitFormatEdit = /^(?:请\s*)?只(?:修改|改动|改)\s*([横竖方])[版稿图]/;
const otherImage = /[这那另]一?[张幅版](?:图片?)?|其[他余](?:几张|所有|的)?(?:图片?|稿件?|版本)/;
const imageChange = /改|换|调|加深|变浅|变亮|变暗|变暖|变冷/;
const keepImage = /^(?:请\s*)?(?:保留|保持|维持|不变|(?:我\s*)?(?:不(?:要|用|必|能|可|许|得|想|愿)?|别|禁止)(?:把|将)?(?:修改|改|动|换|调))/;
const asksForAdvice = /(?:怎么|怎样|如何|哪[里儿]|哪些|什么地方|要不要|是否需要|需不需要)\s*(?:还\s*)?(?:需要|应该|可以|值得)?\s*(?:修改|改|调整)/;
const namedOrdinals = new Map([["一",1],["二",2],["三",3]]);

// Use the delivery order in the approved plan, regardless of which archive finished first.
export function designDeliveryEdit(text: string, items: readonly {ratio:string}[], requests: readonly string[]) {
  const value = text.trim().normalize("NFKC");
  const clarify = {kind:"choose-delivery" as const};
  if (!imageChange.test(value) || asksForAdvice.test(value) || /简报|构图方案|修改方案|改方案|下一组/.test(value)) return null;
  const clauses = value.split(/[,，。；;！!\n]/).map(clause => clause.trim()).filter(Boolean);
  const formatIndex = clauses.findIndex(clause => explicitFormatEdit.test(clause));
  if (formatIndex >= 0) {
    const formatClause = clauses[formatIndex]!;
    const [prefix, orientation] = explicitFormatEdit.exec(formatClause)!;
    // One format owns the edit. Other formats may be mentioned as protected.
    const remainder = formatClause.slice(prefix.length);
    if (remainder.match(deliveryFormat) || otherImage.test(remainder) || value.match(imageOrdinal) || items.length !== requests.length) return clarify;
    let hasDetail = Boolean(remainder);
    for (const [index, clause] of clauses.entries()) {
      if (index === formatIndex) continue;
      const formats = clause.match(deliveryFormat) ?? [];
      if (formats.length) {
        const action = clause.replaceAll(deliveryFormat, "").replace(/^[\s都也和及与、]+/, "");
        if (!keepImage.test(action) || formats.some(name => name[0] === orientation)) return clarify;
      } else if (otherImage.test(clause)) {
        if (!keepImage.test(clause.replace(otherImage, "").replace(/^[\s都也]+/, ""))) return clarify;
      } else if (imageChange.test(clause) && !keepImage.test(clause)) {
        if (hasDetail) return clarify;
        hasDetail = true;
      }
    }
    const ids = items.flatMap(({ratio},index) => {
      const [w,h] = ratio.split(":").map(Number);
      if (!w || !h) return [];
      return (w>h?"横":w<h?"竖":"方") === orientation ? [requests[index]!] : [];
    });
    return ids.length === 1 ? {kind:"edit-delivery" as const,requestId:ids[0]!} : clarify;
  }
  const wanted = new Set<number>(), protectedSlots = new Set<number>();
  let change = false;
  for (const clause of clauses) {
    const action = clause.replaceAll(imageOrdinal, "").replace(/^(?:\s|都|也|和|及|与|、|则)*/, "");
    const keep = keepImage.test(action);
    if (!keep && imageChange.test(clause)) change = true;
    for (const [,ordinal] of clause.matchAll(imageOrdinal)) {
      (keep?protectedSlots:wanted).add(namedOrdinals.get(ordinal!) ?? Number(ordinal));
    }
  }
  if (!wanted.size) {
    const textDirection = /第\s*(?:[一二三四五六七八九十]+|\d+)\s*(?:个\s*)?(?:创意|设计)?方向/.test(value);
    return protectedSlots.size && !textDirection ? clarify : null;
  }
  if (!change || wanted.size !== 1 || items.length !== requests.length || value.match(deliveryFormat)) return clarify;
  const [position] = wanted;
  const requestId = position && !protectedSlots.has(position) ? requests[position - 1] : undefined;
  return requestId ? {kind:"edit-delivery" as const,requestId} : clarify;
}

const scopedStopCommand = /^(?:(?:请|帮我)\s*)?(?:先\s*)?(?:取消|停止|终止)\s*(?:(?:这项|本项|这次|本次|这轮|本轮)(?:设计)?任务|(?:这(?:一)?|本)轮|(?:这次|本次)改稿|任务)[。！!\s]*$/;

// Only resolve explicit references. An ambiguous edit stays in the composer for clarification.
export function posterFollowUp(text: string): { kind: "plan" | "clarify" | "status" | "stop" } | { kind: "edit"; role: SolImageRole } {
  const value = text.trim();
  if (scopedStopCommand.test(value) || /^(?:请|帮我|先)?(?:取消(?:排队|任务|方案|这组|第.{1,2}张|生成)?|撤回(?:方案|这组)?|停止(?:生成|任务)?|别生成了)[。！!\s]*$/.test(value)) return { kind: "stop" };
  if (/^(?:查看|看看|查询)?(?:这组|这三张|海报|出图|生成|任务)?(?:进度|状态)(?:怎么样|如何)?[？?。！!]*$/.test(value)) return { kind: "status" };
  if (!/改|换|调|替换|加深|变浅|变亮/.test(value) || /简报|构图方案|修改方案|改方案|下一组/.test(value)) return { kind: "plan" };
  const refs = [/(?:第[一1１]张|外观图)/, /(?:第[二2２]张|场景图)/, /(?:第[三3３]张|卖点图)/];
  const roles = posterRoles.filter((_, i) => refs[i]!.test(value));
  if (roles.length === 1 && !/第[四五六七八九十4-9]张|第\d{2,}张|(?:不[要许用]?|别|禁止)改(?:动)?第/.test(value)) return { kind: "edit", role: roles[0]! };
  return roles.length || /第.{1,3}张|那张|这张|那幅|这幅|这几张|所有图|每张/.test(value) ? { kind: "clarify" } : { kind: "plan" };
}

export function posterTaskLabel(task?: GenerationTask) {
  if (!task) return "待查询";
  if (task.results.length) return "已归档";
  if (task.error === SOL_QUEUED_IMAGE_CANCELLED) return "已取消";
  if (task.error?.includes("结果未确认") || task.error?.includes("回执尚未确认")) return "结果待核对";
  if (task.status === "FAILED") return "未完成";
  if (task.resultState === "FAILED") return "归档待处理";
  if (task.status === "SUCCEEDED") return "等待归档";
  return task.status === "PENDING" ? "排队中" : "处理中";
}
