"use client";

import { useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { Check, ChevronDown } from "lucide-react";

/** Navigation only lists the server-validated workspaces. Filters can follow, private context cannot. */
export default function InspirationBrandContext({ workspaceId, workspaceName, workspaces, query }: {
  workspaceId: string;
  workspaceName: string;
  workspaces: Array<{ id: string; name: string; role?: string }>;
  query: string;
}) {
  const params = useSearchParams();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);
  return <details className="group relative w-fit min-w-0 max-w-full text-sm" ref={menu}
    onKeyDown={e => {
      if (e.key === "Escape" && menu.current?.open) {
        menu.current.open = false;
        menu.current.querySelector("summary")?.focus();
      }
    }}
    onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.open = false; }}>
    <summary className="flex cursor-pointer list-none items-center gap-2 rounded-full border border-border bg-card px-3 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
      <span className="truncate"><span className="sr-only text-muted-foreground sm:not-sr-only">当前品牌：</span>{workspaceName}</span>
      <ChevronDown className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden />
    </summary>
    <div className="absolute right-0 z-20 mt-2 w-[min(21rem,calc(100vw-2rem))] rounded-xl border border-border bg-card p-2 shadow-lg">
      <p className="px-3 py-2 text-xs leading-5 text-muted-foreground">选择要使用的品牌。切换后，收藏、项目和对话也会切换。</p>
      <ul aria-label="选择引用品牌" className="max-h-[52vh] space-y-1 overflow-y-auto">{workspaces.map(brand => {
        const target = new URLSearchParams(params?.toString() ?? query);
        target.set("workspaceId", brand.id);
        for (const key of [...target.keys()]) {
          if (!["workspaceId", "kind", "industry", "medium", "task", "q"].includes(key)) target.delete(key);
        }
        return <li key={brand.id}><a aria-current={brand.id === workspaceId ? "page" : undefined}
          className="flex items-center justify-between gap-2 rounded-md px-3 py-2.5 hover:bg-muted aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-deep" href={"/inspiration?" + target}>
          <span className="break-all">{brand.name}{brand.role === "VIEWER" ? " · 只读" : ""}</span>
          {brand.id === workspaceId && <Check className="size-4 shrink-0" aria-hidden />}
        </a></li>;
      })}</ul>
    </div>
  </details>;
}
