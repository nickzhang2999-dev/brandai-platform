"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, AtSign, Check, ChevronDown, Files, Folder, Frame, History,
  Image as ImageIcon, Images, Layers, LockKeyhole, MessageCircle, PanelRightClose, PenLine,
  Plus, Scan, Search, Settings2, Shapes, SlidersHorizontal, SquarePen, Type, Upload, X } from "lucide-react";
import { SolMark, solThemeInk, type SolPreferences } from "./SolPersonalization";
import { objectName, type DeskMode, type DraftResearch } from "./sol-desk-draft";
import { imageEditTarget, isImageEditRequest } from "./sol-image-handoff";
import { ResearchOptions, researchLabel, type ResearchSettings } from "./SolResearchMode";
import type { OwnedCanvasItem } from "../../lib/owned-canvas-model";
import type { InspirationBoardReference, StudioConversationReference } from "@brandai/contracts";
import { solDeskWidth } from "./sol-personal";
import "./sol-desk.css";

export type SolDesk = {
  prefs: SolPreferences;
  reset: number;
  active: boolean;
  mode: DeskMode;
  draft: string;
  inspiration?:InspirationBoardReference[];
  researchId?:string;
  research?:DraftResearch;
  chooseResearch?(preference:DraftResearch):void;
  setDraft(value: string, references?:InspirationBoardReference[] | null, researchId?:string): void;
  items: OwnedCanvasItem[];
  ids: string[];
  stale: boolean;
  pinned?: boolean;
  storageError?: boolean;
  previous?: string;
  restore?(): void;
  selected?: string[];
  carry?: string;
  carryIds?: string[];
  resolveCarryImage?(): StudioConversationReference | undefined;
  stageImageEdit?(text: string, shapeId: string): void;
  dismissCarry?(): void;
  switchWithDraft?(mode: DeskMode, text: string, ids: string[], target?: StudioConversationReference): void;
  bind(ids: string[]): void;
  personalize(): void;
  highlight(id?: string): void;
  locate(id: string): void;
  switchMode(mode: DeskMode): void;
  plus(action: "writing" | "upload" | "materials" | "project"): void;
  readOnly: boolean;
  notice(text: string): void;
};

const modes = {
  objects: ["画布设计", "查找对象，预演后由你批准", Layers],
  discuss: ["仅讨论", "针对商品给建议，不准备修改", MessageCircle],
  plan: ["设计方案", "研究商品、提案，确认后生成", Scan],
  image: ["对话改图", "直接生成或改图，可能消耗额度", Images],
} as const;

export function deskStyle(p: SolPreferences): CSSProperties {
  return {
    "--desk-width": solDeskWidth(p) + "px",
    "--desk-font": [13, 14, 16][p.size] + "px",
    "--desk-gap": [12, 20, 28][p.density] + "px",
    "--desk-color": p.color, "--desk-ink": solThemeInk(p.color),
    "--desk-bubble": ["rgb(var(--fg) / .049)", "color-mix(in srgb, var(--desk-color) 11%, transparent)", "transparent"][p.bubble],
  } as CSSProperties;
}

export function SolDeskHeader({ desk, history, running, toggleHistory, newChat, collapse }: {
  desk: SolDesk; history: boolean; running: boolean; toggleHistory(): void; newChat(): void; collapse(): void;
}) {
  return <header className="sd-head">
    <button type="button" className="sd-person" title="个性化" aria-label={"个性化设置 · " + desk.prefs.name} onClick={desk.personalize}>
      <SolMark prefs={desk.prefs} size={23}/><strong>{desk.prefs.name}</strong><ChevronDown size={13}/>
    </button>
    <button type="button" title="新对话" aria-label="新对话" onClick={newChat}><SquarePen/></button>
    <button type="button" title={history ? "返回对话" : "任务记录"} aria-label="任务记录" aria-pressed={history} data-pending={running || undefined} onClick={toggleHistory}><History/></button>
    <button type="button" title="收起面板" aria-label="收起面板" onClick={collapse}><PanelRightClose/></button>
  </header>;
}

function TokenIcon({ item }: {item: OwnedCanvasItem}) {
  if (item.kind === "image" && item.url?.startsWith("/api/")) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img loading="lazy" src={item.url} alt=""/>;
  }
  const Icon = { frame: Frame, image: ImageIcon, shape: Shapes, text: Type, stroke: PenLine }[item.kind];
  return <Icon size={15}/>;
}

function Welcome({ desk, append }: {desk: SolDesk; append(text:string): void}) {
  const chosen = desk.items.find(x => x.id === desk.ids[0]);
  const multi = desk.ids.length > 1;
  const brief = desk.mode === "plan" || desk.mode === "discuss";
  const image = desk.mode === "image";
  const suggestions: [string, () => void][] = !desk.items.length && !image ? [
    ["上传商品图", () => desk.plus("upload")], ["从素材库选择", () => desk.plus("materials")],
  ] : desk.mode === "discuss" ? [
    ["点评主次关系", () => append("这个商品的视觉重点清楚吗？请给我两条具体建议。")],
    ["聊聊配色", () => append("围绕当前商品，推荐适合品牌的配色并说明理由。")],
  ] : brief || image ? [
    ["做一张电商主图", () => append("做一张电商主图，保留商品原色和外形，不加文字。")],
    ["试试杂志风", () => append("做一张克制的杂志风海报，用留白突出商品。")],
  ] : [
    [multi ? "对齐所选对象" : chosen?.kind === "image" ? "突出商品" : "梳理层级",
      () => append(multi ? "保持尺寸，把所选对象的垂直中心对齐。" : chosen?.kind === "image" ? "适当放大选中的商品，保持比例和中心位置，先给我看预演。" : "检查画面里的主次关系，预演调整后的排版。")],
    [chosen?.kind === "image" && !multi ? "做一张电商主图" : "查找标题",
      () => chosen?.kind === "image" && !multi ? desk.switchMode("plan") : append("找出画布中的标题，列出各自的位置。")],
  ];
  return <section className="sd-welcome">
    <SolMark prefs={desk.prefs} size={34}/>
    <h3>我是 {desk.prefs.name}。{desk.mode === "discuss" ? "想聊聊什么？" : !multi && chosen?.kind === "image" ? "这张图想怎么改？" : "想做点什么？"}</h3>
    <p>{brief ? "选一张商品图，说说你的想法。" : image ? "描述画面，或选一张图开始修改。" : "可以直接描述，也可以从这里开始。"}</p>
    {desk.prefs.suggestions && !desk.readOnly && suggestions.map(([name, act], i) => <button type="button" key={name} onClick={act}>
      {i ? <Scan size={15}/> : <Layers size={15}/>}{name}
    </button>)}
  </section>;
}

type ComposerProps = {
  desk: SolDesk; value: string; onChange(text:string): void; maxLength: number;
  imageTarget?: StudioConversationReference;
  canStageImage?: boolean;
  onCarryImage?(reference: StudioConversationReference): void;
  label: string; placeholder: string; onSend(): void; disabled: boolean; locked?: boolean;
  action: string; busy?: boolean; settings?: ReactNode; notice?: ReactNode; empty?: boolean;
  research?: ResearchSettings;
  extra?: ReactNode; inputRef?: RefObject<HTMLTextAreaElement | null>;
  onCompose?(active:boolean): void;
};
type Menu = "mode" | "add" | "settings" | "find" | "research";
export function SolComposer(p: ComposerProps) {
  const { desk: d, value, onChange } = p;
  const node = useRef<HTMLDivElement>(null), inner = useRef<HTMLTextAreaElement>(null);
  const input = p.inputRef ?? inner;
  const [popup, setPopup] = useState<Menu>();
  const [filter, setFilter] = useState("");
  const [thread, setThread] = useState<HTMLElement | null>(null);
  const [above, setAbove] = useState(false);
  const composing = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const image = d.mode === "image";
  const objects = d.mode === "objects";
  const blocked = p.disabled || !d.active || d.stale || d.readOnly;
  const byId = useMemo(() => new Map(d.items.map(x => [x.id, x])), [d.items]);
  const choices = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    return d.items.filter(x => (objects || x.kind === "image" && x.assetId && x.assetSha256)
      && (!q || [objectName(x), x.id, x.kind, x.frameId && byId.get(x.frameId)?.text].join(" ").toLocaleLowerCase().includes(q)));
  }, [byId, d.items, filter, objects]);

  useLayoutEffect(() => {
    if (!d.active) { setPopup(undefined); return; }
    const el = input.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = Math.min(120, el.scrollHeight) + "px";
    }
  }, [value, d.prefs.size, d.prefs.width, d.prefs.widthPx, d.active, input]);
  useLayoutEffect(() => {
    if (!d.active) return;
    const el = node.current?.closest(".sol-channel")?.querySelector<HTMLElement>(".sol-thread");
    if (!el) return;
    setThread(el);
    let follow = el.scrollHeight - el.clientHeight - el.scrollTop < 72 || el.scrollTop === 0;
    const track = () => {
      follow = el.scrollHeight - el.clientHeight - el.scrollTop < 72;
      setAbove(!follow);
    };
    const update = () => { if (follow) el.scrollTop = el.scrollHeight; };
    if (objects && el.childElementCount===0) update();
    const observer = new MutationObserver(update);
    // Brief records use a separate focus strategy for archive links.
    if (objects) observer.observe(el, { childList: true, subtree: true, characterData: true });
    el.addEventListener("scroll", track);
    return () => { el.removeEventListener("scroll", track); observer.disconnect(); };
  }, [d.active, objects]);
  useEffect(() => {
    if (!popup) return;
    const outside = (e: Event) => { if (!node.current?.contains(e.target as Node)) setPopup(undefined); };
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.stopPropagation(); setPopup(undefined); input.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", close, true);
    if (popup === "find") search.current?.focus();
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", close, true);
    };
  }, [popup, input]);
  function menu(key: Menu) {
    setFilter(""); setPopup(key === popup ? undefined : key);
    d.highlight();
  }
  function append(text: string) {
    if (p.locked) return;
    const next = value ? value + "\n" + text : text;
    if (next.length > p.maxLength) { d.notice("超过本轮输入上限，草稿仍保留。"); return; }
    onChange(next); input.current?.focus();
  }
  function toggle(id: string) {
    const ids = objects && d.ids.includes(id) ? d.ids.filter(v => v !== id) : objects ? [...d.ids, id] : [id];
    if (ids.length > 32) { d.notice("一次最多引用 32 个对象。"); return; }
    d.bind(ids); d.highlight(); setPopup(undefined); input.current?.focus();
  }
  const selected = d.selected ?? [];
  const refs = d.ids.length ? d.ids : selected;
  const offerEdit = !!(objects && p.canStageImage && d.stageImageEdit && !d.stale && !d.readOnly &&
    isImageEditRequest(value) && (refs.length ? refs.some(id => byId.get(id)?.kind === "image") :
      d.items.some(item => item.kind === "image")));
  const target = offerEdit ? imageEditTarget(d.items, d.ids, selected) : undefined;
  const action = offerEdit ? target ? "转到对话改图" : "选择要修改的原图" : p.action;
  function commit(canvasOnly = false) {
    if (blocked || composing.current) return;
    if (offerEdit && !canvasOnly && !target) { menu("find"); return; }
    setPopup(undefined);
    if (target && !canvasOnly) d.stageImageEdit?.(value, target.id);
    else p.onSend();
  }
  const title = {mode: "工作方式", add: "添加", settings: "本轮设置", find: "引用画布对象", research: "灵感研究"};
  useEffect(() => {
    if (!p.research && popup==="research") setPopup(undefined);
  }, [p.research, popup]);
  const showChips = !image && d.ids.length > 0;
  const changed = d.pinned && JSON.stringify(d.ids) !== JSON.stringify(selected);
  const carryIds = !value && !d.stale && !d.readOnly && (!image || p.onCarryImage) ? d.carryIds ?? [] : [];
  const subject = carryIds.length === 1 ? byId.get(carryIds[0]!) : undefined;
  return <div ref={node} className="sd-bottom" data-testid="sol-composer" data-mode={d.mode}>
    {d.active && thread && p.empty && !value && !p.locked && createPortal(<Welcome desk={d} append={append}/>, thread)}
    {above && objects && <button type="button" className="sd-latest" onClick={() => thread?.scrollTo({top: thread.scrollHeight})}><ArrowDown size={13}/>回到最新</button>}
    {p.notice && <div className="sd-notice">{p.notice}</div>}
    {d.carry && d.carry!==value && <div className="sd-hint">
      <button className="sd-link" type="button" title={d.carry} disabled={p.locked || d.readOnly} onClick={()=>{
        if (d.carry && value.length + d.carry.length + (value ? 1 : 0) <= p.maxLength) {
          if (carryIds.length) {
            if (image) {
              try {
                const reference = d.resolveCarryImage?.();
                if (!reference || !p.onCarryImage) throw new Error("请先核对最新画布与图片。");
                p.onCarryImage(reference);
              } catch (error) {
                d.notice(error instanceof Error ? error.message : "请重新选择修改对象。"); return;
              }
            } else d.bind(carryIds);
          }
          append(d.carry); d.dismissCarry?.();
        } else d.notice("文字超过本轮上限，请先在原对话精简。");
      }}>带入上一段草稿</button>
      <span>{subject ? "含" + objectName(subject) : carryIds.length ? "含 " + carryIds.length + " 个对象" : "仅追加文字"}</span><button type="button" aria-label="忽略上段草稿" onClick={d.dismissCarry}><X size={13}/></button>
    </div>}
    {d.storageError && <div role="status">浏览器未能暂存草稿，离开前请先复制。</div>}
    {!image && d.previous && d.restore && !value && <button type="button" className="sd-link" disabled={p.locked} title={d.previous} onClick={d.restore}>恢复上份草稿</button>}
    {d.stale ? <div className="sd-warn" role="alert">
      {d.ids.length > 32 ? "一次最多引用 32 个对象。" : "画布或引用已变化，草稿已保留。"}
      <button type="button" disabled={p.locked || selected.length > 32} onClick={() => d.bind(selected)}>按当前选区重新确认</button>
      {objects && <button type="button" disabled={p.locked} onClick={()=>d.bind([])}>清空引用</button>}
    </div> : !image && changed && <div className="sd-hint">
      引用已固定<button type="button" className="sd-link" disabled={p.locked} onClick={() => d.bind(selected)}>改用当前选区</button>
    </div>}
    {offerEdit && !blocked && <div className="sd-hint" role="status">
      <span>{target ? "将带入" + objectName(target) + "和要求，转到对话改图后再确认发送。" : "请在画布上选一张未锁定的原图，再转到对话改图。"}</span>
      <button type="button" className="sd-link" onClick={() => commit(true)}>仍用画布设计</button>
    </div>}
    <div className="sd-box">
      {showChips && <div className="sd-chips" aria-label="已引用对象">
        {d.ids.slice(0,32).map(id => {
          const item = byId.get(id);
          const name = item ? objectName(item) : "对象已失效";
          return <span key={id} data-object-id={id} onMouseEnter={() => d.highlight(id)} onMouseLeave={() => d.highlight()}>
            <button type="button" title={name} aria-label={"定位 " + name} disabled={!item} onClick={() => d.locate(id)}>
              {item && <TokenIcon item={item}/>}<span>{name}</span>
            </button>
            <button type="button" disabled={p.locked} aria-label={"移除引用 " + name} onClick={() => { d.highlight(); d.bind(d.ids.filter(x => x !== id)); }}><X size={12}/></button>
          </span>;
        })}
      </div>}
      {p.extra}
      <textarea ref={input} rows={1} maxLength={p.maxLength} aria-label={p.label} value={value} disabled={p.locked || d.readOnly}
        placeholder={p.busy ? "先写下补充要求，稍后手动发送" : p.placeholder}
        onCompositionStart={() => { composing.current = true; p.onCompose?.(true); }}
        onCompositionEnd={() => { composing.current = false; p.onCompose?.(false); }}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          e.stopPropagation();
          if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          const caret = e.currentTarget.selectionStart;
          if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === "@" || e.key === "/") &&
              (!caret || /\s/.test(value[caret - 1] ?? ""))) {
            e.preventDefault(); menu(e.key === "@" ? "find" : "add"); return;
          }
          if (e.key === "Enter" && !e.altKey && !e.shiftKey && (d.prefs.send === "enter" || e.metaKey || e.ctrlKey)) {
            e.preventDefault(); if (!e.repeat) commit();
          }
        }}/>
      <div className="sd-actions">
        <button type="button" aria-label="添加与工具" title="添加与工具 /" aria-expanded={popup === "add"} onClick={() => menu("add")}><Plus/></button>
        <button type="button" aria-label="引用画布对象" title="引用画布对象 @" aria-expanded={popup === "find"} disabled={p.locked} onClick={() => menu("find")}><AtSign/></button>
        <button type="button" className="sd-mode" title={modes[d.mode][1]} aria-label={"工作方式 · " + modes[d.mode][0]} aria-expanded={popup === "mode"} onClick={() => menu("mode")}>
          {objects ? "Agent" : modes[d.mode][0]}<ChevronDown size={13}/>
        </button>
        {p.research && <button type="button" className="sd-mode sd-research" title={"灵感研究 · " + researchLabel[p.research.value]}
          aria-label={"灵感研究 · " + researchLabel[p.research.value]} aria-expanded={popup==="research"}
          disabled={p.research.disabled} onClick={() => menu("research")}>
          {researchLabel[p.research.value].slice(0,2)}<span>{researchLabel[p.research.value].slice(2)}</span><ChevronDown size={13}/>
        </button>}
        <span className="sd-fill">{value.length >= p.maxLength * .9 && value.length + "/" + p.maxLength}</span>
        <button type="button" title="本轮设置" aria-label="本轮设置" aria-expanded={popup === "settings"} onClick={() => menu("settings")}><SlidersHorizontal/></button>
        <button type="button" className="sd-send" aria-label={action} title={p.busy ? "处理中，补充要求不会自动发送" : action}
          onClick={() => commit()} disabled={blocked}><ArrowUp/></button>
      </div>
    </div>
    {popup && <div role="group" aria-label={title[popup]} className="sd-pop" onKeyDown={e => e.stopPropagation()} onMouseLeave={() => d.highlight()}>
      <div className="sd-pophead"><span>{title[popup]}</span><button type="button" aria-label="关闭菜单" onClick={() => { menu(popup); input.current?.focus(); }}><X size={16}/></button></div>
      {popup === "mode" && (Object.keys(modes) as DeskMode[]).map(key => {
        const [name, note, Icon] = modes[key];
        return <button className="sd-option" type="button" key={key} aria-pressed={d.mode === key} onClick={() => { setPopup(undefined); if (d.switchWithDraft) d.switchWithDraft(key,value,d.stale ? [] : d.ids,p.imageTarget); else d.switchMode(key); }}>
          <Icon size={17}/><span>{name}<small>{note}</small></span>{d.mode === key && <Check size={14}/>}
        </button>;
      })}
      {popup === "add" && <>
        {([["upload","上传到画布",Upload],["materials","品牌素材",Files],["project","项目资料",Folder],["writing","AI 文案",PenLine]] as const).map(([key, text, Icon]) =>
          <button className="sd-option" type="button" key={key} disabled={key === "upload" && d.readOnly} onClick={() => { setPopup(undefined); d.plus(key); }}><Icon size={16}/>{text}</button>)}
      </>}
      {popup === "find" && <>
        <label className="sd-search"><Search size={15}/><input ref={search} aria-label="搜索画布对象" placeholder={objects ? "搜文字、图片名或画框…" : "搜索已保存的图片…"} value={filter} onChange={e => setFilter(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing && choices.length === 1) { e.preventDefault(); toggle(choices[0]!.id); } }}/></label>
        {!choices.length && <p className="p-3 text-muted-foreground">没有匹配的{objects ? "对象" : "已保存图片"}</p>}
        {choices.slice(0, 60).map(item => {
          const frame = item.frameId && byId.get(item.frameId);
          return <button className="sd-option" type="button" data-reference={item.id} key={item.id} onClick={() => toggle(item.id)}
            onMouseEnter={() => d.highlight(item.id)} onMouseLeave={() => d.highlight()} onFocus={() => d.highlight(item.id)} onBlur={() => d.highlight()}>
            <TokenIcon item={item}/><span>{objectName(item)}<small>{frame ? objectName(frame) + " · " : ""}{Math.round(item.w)} × {Math.round(item.h)} · ({Math.round(item.x)}, {Math.round(item.y)})</small></span>
            {item.locked && <LockKeyhole size={13}/>}{d.ids.includes(item.id) && <Check size={14}/>}
          </button>;
        })}
        {choices.length > 60 && <p>已显示前 60 个，请输入关键词缩小范围。</p>}
      </>}
      {popup === "settings" && <div className="sd-settings">
        {p.settings}
        <button type="button" className="sd-option" onClick={() => { setPopup(undefined); d.personalize(); }}><Settings2 size={16}/>助手与对话偏好</button>
      </div>}
      {popup === "research" && p.research && <ResearchOptions {...p.research} onChange={choice=>{
        p.research?.onChange(choice);setPopup(undefined);input.current?.focus();
      }}/>}
    </div>}
  </div>;
}
