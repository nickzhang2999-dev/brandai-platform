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

// A ratio identifies a delivered slot only when exactly one item has that orientation.
export function designFormatEdit(text: string, items: readonly {ratio:string}[], requests: readonly string[]) {
  const match = /^(?:请)?只(?:修改|改动|改)(横版|竖版|方图)/.exec(text.trim());
  if (!match) return null;
  const clarify = {kind:"choose-delivery" as const};
  if (/横版|竖版|方图|第.{1,3}[张项]/.test(text.trim().slice(match[0].length)) || items.length !== requests.length) return clarify;
  const ids = items.flatMap(({ratio},index) => {
    const [w,h] = ratio.split(":").map(Number);
    if (!w || !h) return [];
    return (w>h?"横版":w<h?"竖版":"方图") === match[1] ? [requests[index]!] : [];
  });
  return ids.length === 1 ? {kind:"edit-delivery" as const,requestId:ids[0]!} : clarify;
}

// Only resolve explicit references. An ambiguous edit stays in the composer for clarification.
export function posterFollowUp(text: string): { kind: "plan" | "clarify" | "status" | "stop" } | { kind: "edit"; role: SolImageRole } {
  const value = text.trim();
  if (/^(?:请|帮我|先)?(?:取消(?:排队|任务|方案|这组|第.{1,2}张|生成)?|撤回(?:方案|这组)?|停止(?:生成|任务)?|别生成了)[。！!\s]*$/.test(value)) return { kind: "stop" };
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
