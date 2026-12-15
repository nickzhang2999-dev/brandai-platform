"use client";

import { Cat, Check, Feather, Flower, Gem, MoonStar, Orbit, Plus, RotateCcw, Sprout, Upload, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  DEFAULT_SOL_PREFERENCES, SOL_ICONS, cropSolAvatar, nameLength, parseSolPreferences,
  solDeskWidth, solPreferenceKey, solThemeInk, validName, type SolPreferences,
} from "./sol-personal";
import s from "./sol-personal.module.css";

export { DEFAULT_SOL_PREFERENCES, solThemeInk, type SolPreferences };

const icons = { orbit: Orbit, flower: Flower, moon: MoonStar, cat: Cat, seed: Sprout, gem: Gem, feather: Feather };
const hues = {
  "#7255ef": "鸢尾紫", "#346ae8": "晴空蓝", "#138579": "松石绿", "#47844c": "叶绿",
  "#cd652e": "陶橙", "#cf4778": "玫瑰", "#363945": "墨黑",
};
const tabs = ["助手形象", "对话外观", "操作习惯"];
const styles = [
  ["size", "正文字号", "偏小", "标准", "偏大"],
  ["density", "消息间距", "紧凑", "适中", "宽松"],
  ["width", "对话栏宽度", "窄", "标准", "宽"],
  ["bubble", "我的消息", "浅灰", "主题色", "无底色"],
] as const;
const toggles = [
  ["suggestions", "启动建议", "开始对话时显示常用操作"],
  ["expanded", "展开操作详情", "默认显示检查步骤和修改数值"],
  ["reduce", "减少动效", "减少对话和画面对照的过渡效果"],
] as const;

export function SolMark({ prefs, size = 22 }: { prefs: SolPreferences; size?: number }) {
  const Icon = prefs.icon !== "star" && prefs.icon !== "photo" ? icons[prefs.icon] : null;
  return <span className={s.mark} data-icon={prefs.icon} aria-hidden="true"
    style={{ width: size, height: size, "--mark": prefs.color, "--ink": solThemeInk(prefs.color) } as CSSProperties}>
    {/* The only accepted image is the small local, re-encoded avatar. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {prefs.icon === "photo" ? <img src={prefs.photo} alt="" draggable={false} /> : Icon && <Icon size={size}/>}
  </span>;
}

type Scoped = { userId: string; value: SolPreferences };

function read(userId: string) {
  try { return userId ? parseSolPreferences(localStorage.getItem(solPreferenceKey(userId))) : DEFAULT_SOL_PREFERENCES; }
  catch { return DEFAULT_SOL_PREFERENCES; }
}

/** Device-local presentation only. Changing accounts must never reuse an open draft. */
export function useSolPreferences(userId: string) {
  const [saved, setSaved] = useState<Scoped>();
  const [draft, setDraft] = useState<Scoped>();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const reload = () => setSaved({ userId, value: read(userId) });
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === solPreferenceKey(userId)) reload();
    };
    reload();
    setDraft(undefined);
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [userId]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 1900);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const current = saved?.userId === userId ? saved.value : DEFAULT_SOL_PREFERENCES;
  const edit = draft?.userId === userId ? draft.value : undefined;
  const prefs = edit ? { ...edit, name: validName(edit.name) ? edit.name.trim() : current.name } : current;
  function show() {
    setNotice("");
    setDraft({ userId, value: current });
  }
  let dialog: ReactNode = null;
  if (edit) {
    dialog = createPortal(<Personalization key={userId} value={edit}
      update={change => setDraft(prev => prev?.userId === userId ? { userId, value: { ...prev.value, ...change } } : prev)}
      close={() => setDraft(undefined)}
      save={() => {
        if (!userId) return false;
        const value = { ...prefs, photo: prefs.icon === "photo" ? prefs.photo : "" };
        try { localStorage.setItem(solPreferenceKey(userId), JSON.stringify(value)); }
        catch { return false; }
        setSaved({ userId, value });
        setDraft(undefined);
        setNotice(userId);
        return true;
      }} />, document.body);
  } else if (notice && notice === userId) {
    dialog = createPortal(<div role="status" className={s.notice}>已保存至本浏览器</div>, document.body);
  }
  function resize(widthPx?: number) {
    if (!userId || edit || current.widthPx === widthPx) return;
    const value = { ...current, widthPx };
    setSaved({ userId, value });
    try { localStorage.setItem(solPreferenceKey(userId), JSON.stringify(value)); }
    catch { /* Keep the width for this session when browser storage is blocked. */ }
  }
  return { prefs, open: Boolean(edit), show, dialog, resize };
}

function Personalization({ value: p, update, close, save }: {
  value: SolPreferences;
  update: (change: Partial<SolPreferences>) => void;
  close: () => void;
  save: () => boolean;
}) {
  const id = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const attempt = useRef({ number: 0 });
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(0);
  const [error, setError] = useState("");
  const nameError = !validName(p.name);
  useLayoutEffect(() => {
    const node = modal.current!, uploads = attempt.current;
    node.showModal();
    node.querySelector<HTMLButtonElement>("[role=tab]")?.focus();
    return () => { uploads.number++; node.close(); };
  }, []);
  function choose(change: Partial<SolPreferences>) {
    if (change.icon) { attempt.current.number++; setBusy(false); }
    setError("");
    update(change.width === undefined ? change : { ...change, widthPx: undefined });
  }
  async function uploadPhoto(file: File) {
    const token = ++attempt.current.number;
    setBusy(true);
    setError("");
    try {
      const photo = await cropSolAvatar(file);
      if (token === attempt.current.number) choose({ icon: "photo", photo });
    } catch {
      if (token === attempt.current.number) {
        setBusy(false);
        setError("请选用 1 MB 以内、可打开的 PNG、JPG 或 WebP 小图。");
      }
    }
  }
  const variables = {
    "--tint": p.color,
    "--ink": solThemeInk(p.color),
    "--side": "min(" + solDeskWidth(p) + "px, 50vw)",
  } as CSSProperties;
  return <dialog className={s.modal} ref={modal} aria-labelledby={id} style={variables} data-reduce={p.reduce}
    onCancel={e => { e.preventDefault(); close(); }}
    onPointerDown={e => e.stopPropagation()} onKeyDown={e => {
      e.stopPropagation();
      if (e.nativeEvent.isComposing && e.key === "Escape") e.preventDefault();
    }}
    onClick={e => {
      e.stopPropagation();
      if (e.target !== e.currentTarget) return;
      const r = e.currentTarget.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
    }}>
    <form onSubmit={e => {
      e.preventDefault();
      e.stopPropagation();
      if (busy) return;
      if (nameError) {
        setTab(0);
        requestAnimationFrame(() => nameInput.current?.focus());
      } else if (!save()) setError("设置未保存。请允许浏览器使用本地存储，或清理站点存储空间后再试。");
    }}>
      <div className={s.head}>
        <h2 id={id}>个性化</h2>
        <button type="button" aria-label="关闭并取消" onClick={close}><X size={18}/></button>
      </div>
      <div className={s.tabs} role="tablist" aria-label="个性化分类" onKeyDown={e => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const index = (tab + (e.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
        setTab(index);
        e.currentTarget.querySelectorAll<HTMLButtonElement>("button")[index]?.focus();
      }}>
        {tabs.map((text, i) => <button type="button" key={text} id={id+"tab"+i} role="tab"
          aria-selected={i === tab} aria-controls={id+"section"+i} tabIndex={i === tab ? 0 : -1}
          onClick={() => setTab(i)}>{text}</button>)}
      </div>
      <div className={s.body} key={tab}>
        <section role="tabpanel" hidden={tab !== 0} aria-labelledby={id+"tab0"} id={id+"section0"}>
          <div className={s.identity}>
            <div className={s.hero}><SolMark prefs={p} size={p.icon === "photo" ? 56 : 42}/></div>
            <div className={s.name}>
              <label htmlFor={id+"name"}>助手名字</label>
              <div>
                <input ref={nameInput} id={id+"name"} autoComplete="off" placeholder="Sol" spellCheck={false}
                  maxLength={256} value={p.name} aria-invalid={nameError} aria-describedby={id+"count"}
                  onChange={e => choose({ name: e.target.value })}/>
                <span id={id+"count"}>{nameLength(p.name)} / 16</span>
              </div>
            </div>
          </div>
          <div className={s.field}>
            助手图标
            <button type="button" onClick={() => upload.current?.click()} title="1 MB 以内，居中裁切">
              <Upload size={15}/> {busy ? "读取中…" : "自选图片"}
            </button>
            <input ref={upload} type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label="选择头像文件"
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void uploadPhoto(file);
              }}/>
          </div>
          <div className={s.icons} role="group" aria-label="助手图标">
            {(Object.keys(SOL_ICONS) as (keyof typeof SOL_ICONS)[]).map(icon =>
              <button key={icon} type="button" aria-pressed={p.icon === icon} aria-label={SOL_ICONS[icon]}
                title={SOL_ICONS[icon]} onClick={() => choose({ icon })}>
                <SolMark prefs={{ ...p, icon }} size={22}/>
              </button>)}
            {p.photo && <button type="button" aria-label="自选头像" aria-pressed={p.icon === "photo"}
              onClick={() => choose({ icon: "photo" })}><SolMark prefs={{ ...p, icon: "photo" }} size={26}/></button>}
          </div>
          <div className={s.field}>主题色<label htmlFor={id+"color"}>{p.color.toUpperCase()}</label></div>
          <div className={s.colors} role="group" aria-label="主题色">
            {Object.entries(hues).map(([color, label]) =>
              <button type="button" key={color} aria-pressed={p.color === color} aria-label={label} title={label}
                style={{ background: color }} onClick={() => choose({ color })}>
                {p.color === color && <Check size={15} strokeWidth={2.5}/>}
              </button>)}
            <label title="自定义颜色" data-custom={!Object.hasOwn(hues, p.color)}>
              <Plus size={16}/>
              <input type="color" id={id+"color"} aria-label="自定义颜色" value={p.color}
                onChange={e => choose({ color: e.target.value })}/>
            </label>
          </div>
          <div className={s.help}>设置仅保存在本浏览器中，不改变画布作品。</div>
        </section>

        <section role="tabpanel" hidden={tab !== 1} aria-labelledby={id+"tab1"} id={id+"section1"}>
          <div className={s.sample} aria-label="样式预览" style={{ fontSize: [13, 15, 17][p.size], gap: [11, 18, 26][p.density] }}>
            <span data-bubble={p.bubble}>再多留一点空间。</span>
            <div><SolMark prefs={p} size={18}/>好，保留包型和颜色，只调整留白。</div>
          </div>
          {styles.map(([key, title, ...choices]) => <div key={key} className={s.row}>
            <span>{title}{key === "width" && p.widthPx && <small className="block">{p.widthPx} px</small>}</span>
            <div role="group" aria-label={title} className={s.segments}>
              {choices.map((text, i) => <button key={text} type="button" aria-pressed={p[key] === i && !(key === "width" && p.widthPx)}
                onClick={() => choose({ [key]: i })}>{text}</button>)}
            </div>
          </div>)}
        </section>

        <section role="tabpanel" hidden={tab !== 2} aria-labelledby={id+"tab2"} id={id+"section2"}>
          <div className={s.field}>发送消息</div>
          <div className={s.segments} role="group" aria-label="发送消息">
            <button type="button" aria-pressed={p.send === "enter"} onClick={() => choose({ send: "enter" })}>Enter</button>
            <button type="button" aria-pressed={p.send === "ctrl"} onClick={() => choose({ send: "ctrl" })}>Ctrl / ⌘ + Enter</button>
          </div>
          <div className={s.help}>{p.send === "ctrl" ? "Enter 换行，Mac 可用 ⌘ + Enter 发送。" : "Shift + Enter 换行。中文选词不会触发发送。"}</div>
          {toggles.map(([key, title, note]) =>
            <label key={key} className={s.toggle}>
              <span>{title}<span className={s.help}>{note}</span></span>
              <input type="checkbox" role="switch" aria-label={title} checked={p[key]} onChange={e => choose({ [key]: e.target.checked })}/>
            </label>)}
        </section>
      </div>
      {(error || nameError) && <p className={s.alert} role="alert">{error || "请输入 1 到 16 个可见字符的名字。"}</p>}
      <div className={s.actions}>
        <button type="button" onClick={() => choose(DEFAULT_SOL_PREFERENCES)}><RotateCcw size={14}/> 恢复默认</button>
        <button type="button" onClick={close}>取消</button>
        <button type="submit" disabled={busy}>保存设置</button>
      </div>
    </form>
  </dialog>;
}
