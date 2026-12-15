import { rasterSize } from "../../lib/owned-canvas-export";

export const SOL_ICONS = {
  star: "星芒", orbit: "星环", flower: "花朵", moon: "弯月",
  cat: "小猫", seed: "嫩芽", gem: "宝石", feather: "羽毛",
};
export type SolPreferences = {
  name: string;
  icon: keyof typeof SOL_ICONS | "photo";
  photo: string;
  color: string;
  size: 0 | 1 | 2;
  width: 0 | 1 | 2;
  widthPx?: number;
  density: 0 | 1 | 2;
  bubble: 0 | 1 | 2;
  send: "enter" | "ctrl";
  suggestions: boolean;
  expanded: boolean;
  reduce: boolean;
};

export const SOL_DESK_MIN = 326;
export const SOL_DESK_MAX = 640;
export function solDeskWidth(p: SolPreferences) {
  return p.widthPx ?? ([370, 410, 472] as const)[p.width];
}

export const DEFAULT_SOL_PREFERENCES: SolPreferences = Object.freeze({
  name: "Sol", icon: "star", photo: "", color: "#7255ef",
  size: 1, width: 1, density: 1, bubble: 0, send: "enter",
  suggestions: true, expanded: false, reduce: false,
});

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "grapheme" }) : null;
export function nameLength(name: string) {
  return segmenter ? Array.from(segmenter.segment(name.trim())).length : Array.from(name.trim()).length;
}

export function validName(name: string) {
  return name.length <= 256 && /[^\s\p{Default_Ignorable_Code_Point}]/u.test(name) &&
    !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name) && nameLength(name) <= 16;
}

// White surfaces need a readable shade even when the chosen swatch is near white.
export function solThemeInk(hex: string): string {
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const linear = (n: number) => n <= 10 ? n / 3294.6 : ((n / 255 + .055) / 1.055) ** 2.4;
  for (let factor = 1; factor > 0; factor -= .03) {
    const channels = rgb.map(n => Math.floor(n * factor));
    const luminance = channels.reduce((sum, n, i) => sum + linear(n) * [.2126, .7152, .0722][i]!, 0);
    if (luminance <= .18) return "rgb(" + channels.join(",") + ")";
  }
  return "rgb(var(--fg))";
}

export function solPreferenceKey(userId: string) {
  return "deepflare.sol.appearance.v1:" + userId;
}

const PHOTO_SIZE = 128;
const PNG_PREFIX = "data:image/png;base64,";
// Read back only the small re-encoded PNG. Never load a URL stored in site data.
function validPhoto(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 100_000 || !value.startsWith(PNG_PREFIX)) return false;
  const data = value.slice(PNG_PREFIX.length);
  if (!/^iVBORw0KGgoAAAANSUhEUg[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) return false;
  const header = Uint8Array.from(atob(data.slice(0, 32)), c => c.charCodeAt(0));
  const size = rasterSize(header, "image/png");
  return size?.w === PHOTO_SIZE && size.h === PHOTO_SIZE;
}

/** Local UI only. Ignore unknown fields including any stale scope, permission or model data. */
export function parseSolPreferences(raw: string | null): SolPreferences {
  if (!raw || raw.length > 110_000) return DEFAULT_SOL_PREFERENCES;
  let value: Record<string, unknown>;
  try { value = JSON.parse(raw); }
  catch { return DEFAULT_SOL_PREFERENCES; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_SOL_PREFERENCES;
  const p = { ...DEFAULT_SOL_PREFERENCES };
  if (typeof value.name === "string" && validName(value.name)) p.name = value.name.trim();
  if (typeof value.color === "string" && /^#[\da-f]{6}$/i.test(value.color)) p.color = value.color.toLowerCase();
  if (typeof value.icon === "string" && Object.hasOwn(SOL_ICONS, value.icon)) p.icon = value.icon as keyof typeof SOL_ICONS;
  if (value.icon === "photo" && validPhoto(value.photo)) { p.icon = "photo"; p.photo = value.photo; }
  for (const k of ["size", "width", "density", "bubble"] as const) {
    const n = value[k];
    if (n === 0 || n === 1 || n === 2) p[k] = n;
  }
  for (const k of ["suggestions", "expanded", "reduce"] as const) {
    if (typeof value[k] === "boolean") p[k] = value[k];
  }
  const px = value.widthPx;
  if (typeof px === "number" && Number.isInteger(px) && px >= SOL_DESK_MIN && px <= SOL_DESK_MAX) p.widthPx = px;
  if (value.send === "ctrl") p.send = "ctrl";
  return p;
}

export async function cropSolAvatar(file: File): Promise<string> {
  const bad = () => new Error("请选用 1 MB 以内、可打开的 PNG、JPG 或 WebP 小图。");
  if (file.size > 1024 * 1024 || file.size < 12) throw bad();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const valid = file.type === "image/png" ? [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
    : file.type === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : file.type === "image/webp" && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  const size = valid && rasterSize(bytes, file.type);
  if (!size || !size.w || !size.h || size.w * size.h > 16_777_216 || Math.max(size.w, size.h) > 8192) throw bad();
  const bitmap = await createImageBitmap(new Blob([bytes], { type: file.type })).catch(() => { throw bad(); });
  try {
    const { width, height } = bitmap;
    if (width * height !== size.w * size.h) throw bad();
    const side = Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = PHOTO_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw bad();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, (width - side) / 2, (height - side) / 2, side, side, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
    // Strip metadata and animation. No original file goes to the network or browser storage.
    const data = canvas.toDataURL("image/png");
    if (!validPhoto(data)) throw bad();
    return data;
  } finally {
    bitmap.close();
  }
}
