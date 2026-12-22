"use client";

import { useId } from "react";
import type { OmniReceptionPreferences } from "@brandai/contracts";

export function OmniToggle({ label, hint, checked, disabled, onChange }: {
  label: string; hint?: string; checked: boolean; disabled?: boolean; onChange(value: boolean): void;
}) {
  return <label className="flex items-center justify-between gap-4 py-3">
    <span className="min-w-0">
      <span className="block text-sm font-medium">{label}</span>
      {hint && <span className="mt-1 block text-xs leading-5 text-muted-foreground">{hint}</span>}
    </span>
    <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)}
      className="h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-muted-foreground/40 p-1 transition-colors before:block before:h-4 before:w-4 before:rounded-full before:bg-card before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-4 focus-visible:outline focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none motion-reduce:before:transition-none"/>
  </label>;
}

// The receiving page and the admin page edit the same preferences. Pausing
// hides the schedule without overwriting it, even for manual-only deployments.
export function OmniReceptionControls({ value, canManage, automaticAllowed, onChange }: {
  value: OmniReceptionPreferences; canManage: boolean; automaticAllowed: boolean;
  onChange(changes: Partial<OmniReceptionPreferences>): void;
}) {
  const group = useId();
  const enabled = canManage && value.receiveEnabled;
  const automatic = automaticAllowed && value.autoSync;
  return <>
    <OmniToggle label="接收最新灵感" checked={enabled} disabled={!canManage}
      hint={canManage ? "暂停后保留已有案例，继续检查撤回。" : undefined}
      onChange={receiveEnabled => onChange({ receiveEnabled })}/>
    {enabled && <div className="space-y-3 pb-4">
      <div role="radiogroup" aria-label="接收方式"
        className="grid grid-cols-2 gap-1 rounded-full bg-muted p-1 text-sm">
        {[true, false].map(autoSync => <label key={String(autoSync)} className="relative">
          <input className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            type="radio" name={group} checked={automatic === autoSync} disabled={!automaticAllowed}
            onChange={() => onChange({ autoSync })}/>
          <span className="block rounded-full py-1.5 text-center text-muted-foreground transition-colors peer-checked:bg-accent-soft peer-checked:font-medium peer-checked:text-accent-deep peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-70">
            {autoSync ? "自动接收" : "手动接收"}
          </span>
        </label>)}
      </div>
      {!automaticAllowed && <p className="text-xs leading-5 text-muted-foreground">当前服务只允许手动接收。</p>}
      {automatic && <label className="flex items-center justify-between gap-2 text-sm">
        同步周期
        <select aria-label="同步周期" className="rounded-lg border border-border bg-background px-3 py-2 text-sm disabled:text-muted-foreground"
          value={value.intervalMinutes}
          onChange={event => onChange({ intervalMinutes: Number(event.target.value) as OmniReceptionPreferences["intervalMinutes"] })}>
          {[15, 30, 60, 120].map(n => <option key={n} value={n}>每 {n} 分钟</option>)}
        </select>
      </label>}
    </div>}
  </>;
}
