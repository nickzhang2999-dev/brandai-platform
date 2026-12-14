import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { expect, it } from "vitest";
import { solPreferenceKey } from "../src/components/owned-canvas/sol-personal";

it.skipIf(!process.env.TEST_CHROME)("Sol personalization previews, rolls back, scopes to account and resizes local avatars", async () => {
  const fromWeb = createRequire(import.meta.url);
  const fromVite = createRequire(createRequire(fromWeb.resolve("vitest/package.json")).resolve("vite/package.json"));
  const bundle = await fromVite("esbuild").build({
    stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), loader: "tsx", contents: [
      'import { StrictMode, useState } from "react"; import { createRoot } from "react-dom/client";',
      'import { SolMark, useSolPreferences } from "./src/components/owned-canvas/SolPersonalization";',
      'function App(){ const [account,set] = useState("a"); window.switchAccount = set;',
      '  const { prefs, show, dialog } = useSolPreferences(account);',
      '  return <><button id="open" onClick={show}><SolMark prefs={prefs}/>{prefs.name}</button>{dialog}</> }',
      'createRoot(document.getElementById("root")).render(<StrictMode><App/></StrictMode>);',
    ].join("\n") },
    write: false, outfile: "bundle.js", jsx: "automatic", bundle: true, platform: "browser", logLevel: "silent",
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
  });
  const { chromium } = fromWeb("playwright") as typeof import("playwright");
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROME, headless: true });
  try {
    const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1440, height: 880 } });
    const issues: string[] = [];
    page.on("pageerror", e => issues.push(e.message));
    page.setDefaultTimeout(4000);
    const base = "http://127.0.0.1:26490/";
    const theme = readFileSync(new URL("../../../packages/ui/src/styles.css", import.meta.url), "utf8");
    await page.route("**/*", route => {
      if (route.request().url() === base) return route.fulfill({ contentType: "text/html", body:
        '<!doctype html><meta charset="utf-8"><div id="root"></div>' });
      issues.push(route.request().url());
      return route.abort();
    });
    async function mount() {
      await page.goto(base);
      await page.addStyleTag({ content: theme.replace(/@font-face\s*\{[^}]+\}/g, "") });
      await page.addStyleTag({ content: bundle.outputFiles.find((f: {path: string}) => f.path.endsWith(".css")).text });
      await page.addScriptTag({ content: bundle.outputFiles.find((f: {path: string}) => f.path.endsWith(".js")).text });
    }
    const menu = page.getByRole("dialog", { name: "个性化" });
    const name = page.getByRole("textbox", { name: "助手名字" });
    const open = page.locator("#open");
    const button = (label: string) => menu.getByRole("button", { name: label, exact: true });
    const getSaved = () => page.evaluate(key => localStorage.getItem(key), solPreferenceKey("a"));
    const account = (id: string) => page.evaluate(id => (window as Window & { switchAccount: (id: string) => void }).switchAccount(id), id);
    const fit = async () => {
      const rect = (await menu.boundingBox())!;
      const vp = page.viewportSize()!;
      expect(rect.x).toBeGreaterThan(0);
      expect(rect.y).toBeGreaterThan(0);
      expect(rect.x + rect.width).toBeLessThan(vp.width);
      expect(rect.y + rect.height).toBeLessThan(vp.height);
      expect(await menu.evaluate(node => Array.from([node, ...node.querySelectorAll("*")])
        .every(el => !el.clientWidth || el.scrollWidth <= el.clientWidth + 1 || el instanceof HTMLInputElement))).toBe(true);
    };
    await mount();
    await open.click();
    await name.fill("名字".repeat(9));
    await button("保存设置").click();
    await menu.getByRole("alert").waitFor();
    expect(await getSaved()).toBeNull();
    await name.fill("  小满  ");
    await button("花朵").click();
    await button("松石绿").click();
    await fit();
    expect(await open.textContent()).toBe("小满");
    expect(await getSaved()).toBeNull();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    expect(await open.textContent()).toBe("Sol");
    expect(await open.evaluate(el => el === document.activeElement)).toBe(true);
    await open.click();
    await name.fill("小满");
    await button("花朵").click();
    await button("松石绿").click();
    await page.setViewportSize({ width: 320, height: 512 });
    await fit();
    await menu.getByRole("tab", { name: "对话外观" }).click();
    await button("偏大").click();
    await button("主题色").click();
    await fit();
    await menu.getByRole("tab", { name: "对话外观" }).press("ArrowRight");
    await button("Ctrl / ⌘ + Enter").click();
    await menu.getByRole("switch", { name: "启动建议" }).click();
    await menu.getByRole("switch", { name: "减少动效" }).click();
    await fit();
    await button("保存设置").click();
    await menu.waitFor({ state: "detached" });
    const original = await getSaved();
    expect(JSON.parse(original!)).toMatchObject({ icon: "flower", name: "小满", size: 2, bubble: 1,
      reduce: true, suggestions: false, color: "#138579", send: "ctrl" });
    await mount();
    await page.getByRole("button", { name: "小满" }).waitFor();
    await open.click();
    await button("恢复默认").click();
    expect(await open.textContent()).toBe("Sol");
    await button("取消").click();
    expect(await getSaved()).toBe(original);
    await open.click();
    await name.fill("不应串号");
    await account("b");
    await menu.waitFor({ state: "detached" });
    expect(await open.textContent()).toBe("Sol");
    await account("a");
    await page.getByRole("button", { name: "小满" }).waitFor();
    await open.click();
    const upload = menu.locator('input[type=file]');
    const pixels = sharp({ create: { width: 140, height: 80, channels: 3, background: "#ff5500" } });
    const buffer = await pixels.png().toBuffer();
    for (const invalid of [Buffer.from("<svg/>"), Buffer.alloc(1_048_577), buffer.subarray(0, 35)]) {
      await upload.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: invalid });
      await menu.getByRole("alert").waitFor();
      expect(await getSaved()).toBe(original);
      await button("花朵").click();
    }
    for (const type of ["png", "jpeg", "webp"] as const) {
      await upload.setInputFiles({ name: "test." + type, mimeType: "image/" + type, buffer: await pixels[type]().toBuffer() });
      await button("自选头像").waitFor();
      await open.locator("img").waitFor();
      await fit();
      if (type !== "webp") await button("嫩芽").click();
    }
    await button("保存设置").click();
    const saved = JSON.parse((await getSaved())!);
    expect(saved.icon).toBe("photo");
    const photo = Buffer.from(saved.photo.split(",")[1], "base64");
    expect(await sharp(photo).metadata()).toMatchObject({ width: 128, height: 128, format: "png" });
    await mount();
    await open.locator("img").waitFor();
    await open.click();
    await button("恢复默认").click();
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error("blocked"); }; });
    await button("保存设置").click();
    await menu.getByRole("alert").waitFor();
    expect(JSON.parse((await getSaved())!)).toEqual(saved);
    await button("取消").click();
    await open.locator("img").waitFor();
    expect(issues).toEqual([]);
  } finally { await browser.close(); }
}, 30_000);
