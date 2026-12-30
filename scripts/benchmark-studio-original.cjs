// From a checkout containing the Studio preview PR (#71), run this script with
// the same Chromium executable on both revisions. Local synthetic images only.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { createRequire } = require("node:module");
const { setTimeout: wait } = require("node:timers/promises");
const root = process.cwd();
const web = path.join(root, "apps/web");
const sharp = createRequire(path.join(web, "package.json"))("sharp");
const { chromium, webkit } = createRequire(path.join(root, "package.json"))("playwright-core");
const store = path.join(root, "node_modules/.pnpm");
const build = require(path.join(store, fs.readdirSync(store).find(n => n.startsWith("esbuild@0.28.")), "node_modules/esbuild"));

async function run() {
  const result = await build.build({
    stdin: { contents: `
      import {createRoot} from "react-dom/client";
      import {OwnedCanvas} from "./src/components/owned-canvas/OwnedCanvas";
      import {assignOwnedImageNames} from "./src/lib/owned-canvas-model";
      const items = Array.from({length:9}, (_,i) => ({
        id:'i'+i, kind:'image', x:140+(i%3)*260, y:60+Math.floor(i/3)*184, w:225, h:150,
        opacity:1, rotation:0, assetId:'a'+i, url:'/api/workspaces/w/assets/a'+i+'/raw'
      }));
      window.loaded = [];
      window.changes = 0;
      document.addEventListener("load", e => {
        if(e.target.localName === 'image') window.loaded.push({src:e.target.getAttribute('href'), t:performance.now()});
      }, true);
      document.addEventListener("pointerdown", () => {window.down=performance.now()}, true);
      createRoot(document.getElementById("root")).render(<OwnedCanvas
        originalDownloadUrl={item=>item.url}
        document={assignOwnedImageNames({pageId:'p',camera:{x:0,y:0,zoom:1},items,source:{},warnings:[]})} onChange={()=>window.changes++} />);
    `, loader: "tsx", resolveDir: web },
    bundle: true, write: false, outdir: "out", platform: "browser", jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"), define: { "process.env.NODE_ENV": '"production"' }
  });
  const pixels = Buffer.alloc(1536 * 1024 * 3);
  let seed = 753;
  for (let i=0; i<pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  const raw = await sharp(pixels, {raw:{width:1536,height:1024,channels:3}}).png().toBuffer();
  const thumb = await sharp(raw).resize(768).webp({quality:80}).toBuffer();
  const recovery = process.argv.includes("--check-recovery");
  const target = "/api/workspaces/w/assets/a4/raw";
  let events, offline = false;
  const server = http.createServer(async (req,res) => {
    if (req.url === "/") return res.end('<!doctype html><link rel="stylesheet" href="/app.css"><style>body{margin:0}#root{height:700px}</style><div id="root"></div><script src="/app.js"></script>');
    for (const ext of ["css","js"]) if (req.url === "/app."+ext) {
      res.setHeader("Content-Type",ext === "js" ? "application/javascript" : "text/css");
      return res.end(result.outputFiles.find(f => f.path.endsWith("."+ext)).contents);
    }
    if (!/^\/api\/workspaces\/w\/assets\/a\d\/raw(\?w=320)?$/.test(req.url)) {
      res.writeHead(404); return res.end();
    }
    const small = req.url.endsWith("?w=320"), bytes = small ? thumb : raw;
    const fail = offline && req.url === target;
    events.push({url:req.url,small,bytes:fail ? 0 : bytes.length,status:fail ? 503 : 200});
    if (fail) {
      res.writeHead(503, {"Content-Type":"text/plain","Cache-Control":"no-store"});
      return res.end("Temporarily unavailable");
    }
    await wait(recovery ? (small ? 35 : 150) : (small ? 150 : 4700));
    res.writeHead(200, {"Content-Type":small?"image/webp":"image/png","Cache-Control":"private, max-age=3600"});
    res.end(bytes);
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  let browser;
  try {
    browser = process.argv.includes("--webkit") ? await webkit.launch() : await chromium.launch({ executablePath:process.env.NOVART_CHROMIUM_EXECUTABLE, args:["--disable-background-networking"] });
    const origin = "http://127.0.0.1:"+server.address().port;
    if (process.argv.includes("--check-intent")) {
      events = [];
      const page = await browser.newPage({viewport:{width:1100,height:700}});
      await page.goto(origin);
      await page.waitForFunction(()=>window.loaded?.length === 9, null, {timeout:10000});
      const check = async (name,n=9) => {
        await wait(300);
        assert.equal(events.length,n,name);
      };
      await page.mouse.move(500,300);
      await page.mouse.move(10,30);
      await check("moving away");
      await page.evaluate(()=>Object.defineProperty(document,"hidden",{configurable:true,value:true}));
      await page.mouse.move(505,300);
      await check("hidden");
      await page.evaluate(()=>{delete document.hidden; Object.defineProperty(navigator,"connection",{configurable:true,value:{saveData:true}});});
      await page.mouse.move(510,300);
      await check("save data");
      await page.evaluate(()=>{Object.defineProperty(navigator,"connection",{configurable:true,value:{effectiveType:"3g"}});});
      await page.mouse.move(515,300);
      await check("slow link");
      await page.evaluate(()=>{delete navigator.connection;});
      await page.mouse.move(520,300);
      await page.mouse.wheel(0,1);
      await check("wheel cancels pending hint");
      await page.mouse.move(525,300);
      await check("one hint",10);
      await page.mouse.move(800,300);
      await check("no competing hint",10);
      await page.waitForFunction(url=>performance.getEntriesByType("resource").some(e=>e.name.endsWith(url) && e.responseEnd > 0),target,{timeout:8000});
      await page.mouse.move(805,300);
      await check("one speculative request even after completion",10);
      assert.equal(events.at(-1).url,"/api/workspaces/w/assets/a4/raw");
      await page.close();
      console.log("Intent guards passed");
      return;
    }
    const trials = Number(process.env.TRIALS || 3);
    assert(Number.isInteger(trials) && trials > 0 && trials <= 10);
    if (recovery) {
      const selector = '[data-owned-id="i4"]';
      const results = [];
      console.log("Browser", browser.version());
      for (let i = 1; i <= trials; i++) {
        for (const mode of ["hover", "reselect", "same", "layer", "offline"]) {
          const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
          const errors = [];
          page.on("pageerror", e => errors.push(e.message));
          events = [];
          offline = false;
          await page.goto(origin);
          await page.waitForFunction(() => window.loaded.length === 9, null, { timeout: 5000 });
          assert.equal(events.length, 9);
          assert(events.every(r => r.small), "Use the combined checkout with #71");
          const statuses = () => events.filter(r => r.url === target).map(r => r.status);
          const click = () => page.mouse.click(500, 300);
          const item = page.locator(selector);
          offline = true;
          if (mode === "hover") {
            // Only the speculative request is down. Restore the network BEFORE selection.
            await page.mouse.move(500, 300);
            await wait(820);
            assert.deepEqual(statuses(), [503]);
            assert.equal(await item.getAttribute("data-image-error"), null);
          } else {
            await click();
            await page.waitForSelector(selector + "[data-image-error]", { timeout: 2500 });
            await wait(300);
            assert.deepEqual(statuses(), [503]);
            if (mode === "reselect" || mode === "layer") {
              await page.mouse.click(780, 300);
              await page.waitForSelector('[data-owned-id="i5"][data-selected]');
            }
            if (mode === "offline") {
              await click();
              await wait(650);
            }
          }
          offline = false;
          if (mode === "layer") {
            await page.getByRole("button", { name: "图层", exact: true }).click();
            await page.locator('[data-layer-id="i4"] .oc-layer-select').click();
          } else {
            await click();
            if (mode === "offline") await click(); // A click during the retry must coalesce.
          }
          await page.waitForSelector(selector + "[data-selected]", { timeout: 2000 });
          const loaded = await page.waitForFunction(url => window.loaded.some(e => e.src === url),
            target, { timeout: 1600 }).then(() => true, e => {
              if (e.name !== "TimeoutError") throw e;
              return false;
            });
          await wait(120);
          const visible = loaded && !(await item.getAttribute("data-image-error"));
          assert.equal(await item.locator("svg image").getAttribute("href"), target);
          assert.equal(await page.evaluate(() => window.changes), 0, "Selection must not edit the document");
          assert.deepEqual(errors, []);
          const codes = statuses();
          // Count automatic traffic before the separate, explicit download.
          if (visible && (mode === "hover" || mode === "reselect")) {
            await page.mouse.click(500, 300, { button: "right" });
            const link = page.getByRole("menuitem", { name: "下载原文件", exact: true });
            assert.equal(await link.getAttribute("href", { timeout: 3000 }), target);
            const [download] = await Promise.all([page.waitForEvent("download", { timeout: 5000 }), link.click()]);
            assert(fs.readFileSync(await download.path()).equals(raw), "Downloaded bytes changed");
          }
          const expected = mode === "offline" ? "503,503,200" : "503,200";
          results.push({ i, mode, visible, codes, passed: visible && codes.join() === expected });
          console.log(JSON.stringify(results.at(-1)));
          await page.close();
        }
      }
      assert(results.every(r => r.passed), "Failed original did not recover exactly once per explicit selection");
      return;
    }
    for (let i=0; i<trials; i++) for (const dwell of [0, 2000, 5200]) {
      events = [];
      const page = await browser.newPage({viewport:{width:1100,height:700}});
      page.on("pageerror", e=>console.error(e.message));
      await page.goto(origin);
      await page.waitForFunction(()=>window.loaded?.length === 9, null, {timeout:10000});
      assert.equal(events.length,9);
      assert(events.every(r=>r.small),"Use a revision containing the Studio preview PR");
      const initialBytes = events.reduce((n,r)=>n+r.bytes,0);
      await page.mouse.move(500,300);
      await wait(dwell);
      const early = events.length-9;
      await page.mouse.down();
      await page.mouse.up();
      const selector = '[data-owned-id="i4"]';
      await page.waitForSelector(selector+'[data-selected]');
      await page.waitForFunction(()=>window.loaded.some(e=>e.src?.endsWith('/a4/raw')), null, {timeout:10000});
      const ms = await page.evaluate(()=>Math.round(window.loaded.find(e=>e.src.endsWith('/a4/raw')).t - window.down));
      const originals = events.filter(r=>!r.small);
      console.log(JSON.stringify({i,dwell,initialBytes,early,ms,originals:originals.length,bytes:raw.length}));
      assert.deepEqual(originals.map(o=>o.url),["/api/workspaces/w/assets/a4/raw"]);
      await page.close();
    }
  } finally {
    await browser?.close();
    server.close();
  }
}
run().catch(e=>{ console.error(e); process.exitCode=1; });
