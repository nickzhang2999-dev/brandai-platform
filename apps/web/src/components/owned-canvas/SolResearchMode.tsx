"use client";

import { Check, Compass, BookOpen, PenLine } from "lucide-react";
import type { SolResearchMode, SolResearchStatus } from "@brandai/contracts";

export const researchLabel = { auto: "自动研究", deep: "深度研究", independent: "独立创作" };
const outcome: Record<SolResearchStatus, string> = {
  independent: "只用项目资料和本次需求",
  fallback: "实时方法暂不可用，本轮沿用已获准的资料构思",
  skipped: "本轮未检索实时方法",
  empty: "未找到匹配的 Omni 方法",
  searched: "已找到方法候选，未核实详情",
  read: "已读方法详情，本轮未标注采用",
  applied: "文字方案已采用所列方法",
};

export function ResearchStatus({ mode, status }: { mode?: SolResearchMode; status?: SolResearchStatus }) {
  if (!status) return null;
  return <p className="text-xs leading-5 text-muted-foreground">
    {mode && <span className="font-medium">{researchLabel[mode]} · </span>}{outcome[status]}
  </p>;
}

export type ResearchSettings = {
  value: SolResearchMode;
  disabled: boolean;
  deepIssue?: string;
  fallback: boolean;
  onChange(mode: SolResearchMode): void;
};

export function ResearchOptions({ value, onChange, disabled, deepIssue, fallback }: ResearchSettings) {
  return <>
    {([
      ["auto", Compass, "按需查找设计方法。" + (fallback ? "服务异常时沿用已获准的资料。" : "检索失败时暂停。")],
      ["deep", BookOpen, deepIssue ?? "先查找并核实 Omni 方法，再提出文字方案。"],
      ["independent", PenLine, "只用当前项目和你的要求，不检索 Omni 或案例库。"],
    ] as const).map(([mode, Icon, hint]) =>
      <button key={mode} className="sd-option" type="button" disabled={disabled || (mode === "deep" && !!deepIssue)}
        aria-pressed={mode === value} aria-label={researchLabel[mode]} onClick={() => onChange(mode)}>
        <Icon size={16} aria-hidden/><span className="sd-research-option">{researchLabel[mode]}<small>{hint}</small></span>
        {mode === value && <Check size={14} aria-hidden/>}
      </button>)}
  </>;
}
