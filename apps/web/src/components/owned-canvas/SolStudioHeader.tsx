"use client";

import {useEffect, useRef, type ReactNode} from "react";
import {
  ArrowLeft, ChevronDown, CloudAlert, CircleCheck, CloudUpload, Download,
  FolderOpen, Frame, GalleryHorizontalEnd, LoaderCircle, PanelRightOpen,
  ScanEye,
} from "lucide-react";
import "./sol-studio.css";

export type StudioMode = "canvas" | "gallery" | "review";
const modes = [
  ["canvas", "工作画布", Frame],
  ["gallery", "作品", GalleryHorizontalEnd],
  ["review", "审稿", ScanEye],
] as const;

type Props = {
  project: string;
  mode: StudioMode;
  onMode(mode: StudioMode): void;
  onBack(): void;
  onProject(): void;
  onSave(): void;
  onOpenPanel(): void;
  panelLabel?: string;
  projectOpen: boolean;
  canEdit: boolean;
  saveState: "loading" | "saved" | "dirty" | "saving" | "error" | "conflict";
  saveLabel: string;
  blocked: boolean;
  busy: boolean;
  controls: ReactNode;
};

export function SolStudioHeader(p: Props) {
  const menu = useRef<HTMLDetailsElement>(null);
  const SaveIcon = p.saveState === "saving" || p.saveState === "loading" ? LoaderCircle :
    p.saveState === "saved" ? CircleCheck : p.saveState === "dirty" ? CloudUpload : CloudAlert;
  useEffect(() => {
    const outside = (e: Event) => {
      if(menu.current?.open && !menu.current.contains(e.target as Node))menu.current.open = false;
    };
    document.addEventListener("pointerdown",outside);
    document.addEventListener("focusin",outside);
    return () => {
      document.removeEventListener("pointerdown",outside);
      document.removeEventListener("focusin",outside);
    };
  },[]);
  return <header className="sol-head">
    <div className="sol-identity">
      <button aria-label="返回项目库" type="button" title="返回项目库" onClick={p.onBack}>
        <ArrowLeft size={17}/><span className="sol-wordmark">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/deepflare-mark.svg" width="27" height="27" alt=""/>DeepFlare
        </span>
      </button>
      <span aria-hidden="true" className="sol-slash">/</span>
      <strong title={p.project}>{p.project}</strong>
    </div>
    <nav aria-label="设计工作区" className="sol-modes">
      {modes.map(([mode,title,Icon])=><button key={mode} type="button" aria-pressed={p.mode===mode}
        disabled={mode!=="canvas" && (p.busy || p.blocked)}
        data-testid={"sol-mode-"+mode} onClick={()=>p.onMode(mode)}><Icon size={16}/>{title}</button>)}
    </nav>
    <div className="sol-head-actions">
      <span className="sol-save" title={p.saveLabel} role="status" data-testid="owned-save-status">
        <SaveIcon size={16} className={p.saveState==="saving"?"animate-spin":""}/><span>{p.saveLabel}</span>
      </span>
      {p.canEdit && p.saveState!=="saved" && <button type="button" disabled={p.saveState==="saving"}
        onClick={p.onSave}>{p.saveState==="error"?"确认保存":"保存"}</button>}
      {p.mode==="canvas" && <>
        <button type="button" aria-label="项目内容" title="项目内容" aria-expanded={p.projectOpen} onClick={p.onProject}>
          <FolderOpen size={16}/><span>项目内容</span>
        </button>
        {p.panelLabel && <button aria-label={p.panelLabel} title={p.panelLabel} type="button" onClick={p.onOpenPanel}>
          <PanelRightOpen size={17}/><span>{p.panelLabel}</span>
        </button>}
        <details ref={menu} className="sol-export" onKeyDown={e=>{
          if(e.key==="Escape" && menu.current?.open){
            menu.current.open=false;
            menu.current.querySelector("summary")?.focus();
          }
        }}>
          <summary><Download size={15}/>导出<ChevronDown size={13}/></summary>
          <div onClick={e=>{if((e.target as Element).closest("a,button") && menu.current)menu.current.open=false;}}>
            <strong>导出画布</strong>{p.controls}
          </div>
        </details>
      </>}
    </div>
  </header>;
}
