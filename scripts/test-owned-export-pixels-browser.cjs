/* Loopback-only PNG pixels and native layered PSD regression using production exporter and browser decoder. */
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), http=require('node:http');
const {chromium}=require('playwright-core');
const repo=path.resolve(__dirname,'..');
const esbuildName=fs.readdirSync(path.join(repo,'node_modules/.pnpm')).find(name=>name.startsWith('esbuild@0.28.'));
const esbuild=require(path.join(repo,'node_modules/.pnpm',esbuildName,'node_modules/esbuild'));
const temporaryRoot=path.join(repo,'.novart-build/temporary');
fs.mkdirSync(temporaryRoot,{recursive:true});
const directory=fs.mkdtempSync(path.join(temporaryRoot,'export-pixels-'));
let browser,server;
(async()=>{
  const entry=path.join(directory,'entry.ts');
  fs.writeFileSync(entry,`import {exportOwnedPng,exportOwnedSvg} from '${path.join(repo,'apps/web/src/lib/owned-canvas-export').replaceAll('\\','/')}'; import {emptyOwnedDocument} from '${path.join(repo,'apps/web/src/lib/owned-canvas-model').replaceAll('\\','/')}'; import {exportOwnedPsd} from '${path.join(repo,'apps/web/src/lib/owned-canvas-psd').replaceAll('\\','/')}'; import {readPsd} from '${path.join(repo,'apps/web/node_modules/ag-psd').replaceAll('\\','/')}'; Object.assign(window,{readPsd,exportOwnedPsd,exportOwnedPng,exportOwnedSvg,emptyOwnedDocument});`);
  await esbuild.build({entryPoints:[entry],outfile:path.join(directory,'app.js'),bundle:true,platform:'browser',format:'iife',logLevel:'silent'});
  server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'application/javascript':'text/html');res.end(req.url==='/app.js'?fs.readFileSync(path.join(directory,'app.js')):'<script src="/app.js"></script>');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:true,...(process.env.NOVART_CHROMIUM_EXECUTABLE?{executablePath:process.env.NOVART_CHROMIUM_EXECUTABLE}:{})});
  const page=await browser.newPage();await page.goto(`http://127.0.0.1:${server.address().port}`);
  const result=await page.evaluate(async()=>{
    const src=document.createElement('canvas');src.width=1024;src.height=1024;
    const ctx=src.getContext('2d');ctx.fillStyle='#7c5cff';ctx.fillRect(0,0,1024,1024);ctx.fillStyle='#fff';ctx.fillRect(0,0,512,512);
    const bytes=await new Promise(resolve=>src.toBlob(resolve,'image/png'));
    const fetcher=async()=>new Response(bytes,{headers:{'content-type':'image/png'}});
    const item={id:'shape:image',kind:'image',x:0,y:0,w:900,h:900,rotation:0,opacity:1,url:'/asset.png'};
    const doc={...window.emptyOwnedDocument(),items:[item]},before=JSON.stringify(doc);
    async function dimensions(options,document=doc){const blob=await window.exportOwnedPng(document,{fetcher,...options});const bitmap=await createImageBitmap(blob);const size=[bitmap.width,bitmap.height];bitmap.close();return size;}
    const sizes={source:await dimensions({pngResolution:'source'}),one:await dimensions({pngResolution:1}),two:await dimensions({pngResolution:2})};
    const cropped={...doc,items:[{...item,w:450,h:450,crop:{x:.25,y:.25,w:.5,h:.5},flipX:true}]};sizes.crop=await dimensions({pngResolution:'source'},cropped);
    const frame={id:'shape:frame',kind:'frame',x:0,y:0,w:300,h:200,rotation:0,opacity:1};
    sizes.frame=await dimensions({pngResolution:2,frameId:frame.id},{...doc,items:[frame,{...item,frameId:frame.id}]});
    const svg=await window.exportOwnedSvg(doc,{fetcher,pngResolution:2});
    const huge={...doc,items:[{...item,w:5000,h:5000}]};let failure='';try{await dimensions({pngResolution:2},huge);}catch(error){failure=error.message;}
    // Native source preservation may exceed the pixel cap even when canvas fits.
    const large=document.createElement('canvas');large.width=4096;large.height=4096;const largeBlob=await new Promise(resolve=>large.toBlob(resolve,'image/png'));
    let sourceFailure='';try{await window.exportOwnedPng(doc,{pngResolution:'source',fetcher:async()=>new Response(largeBlob,{headers:{'content-type':'image/png'}})});}catch(error){sourceFailure=error.message;}
    return {sizes,unchanged:before===JSON.stringify(doc),svgUnscaled:svg.includes('width="900" height="900" viewBox="0 0 900 900"'),failure,sourceFailure};
  });
  assert.deepEqual(result.sizes,{source:[1024,1024],one:[900,900],two:[1800,1800],crop:[512,512],frame:[600,400]});
  assert.equal(result.unchanged,true);assert.equal(result.svgUnscaled,true);assert.match(result.failure,/8192/);assert.match(result.sourceFailure,/1600/);
  // The editor scales long sides to 900 and can place results at non-integer
  // coordinates. Keep the actual source edge, including an existing alpha column.
  const solo = await page.evaluate(async () => {
    const cases = [];
    for (const [width, height, edge] of [[1024, 1024, 0], [1280, 720, 1], [721, 1279, 0]]) {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#233b50'; ctx.fillRect(0, 0, width - edge, height);
      ctx.fillStyle = '#f7f5ef'; ctx.fillRect(0, 0, 1, 1); ctx.fillRect(width - edge - 1, height - 1, 1, 1);
      const source = ctx.getImageData(0, 0, width, height).data;
      const bytes = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      let reads = 0;
      const fetcher = async () => { reads++; return new Response(bytes, { headers: { 'content-type': 'image/png' } }); };
      const scale = 900 / Math.max(width, height);
      const image = { id:'shape:solo', kind:'image', url:'/asset.png', x:-16.375, y:85.375,
        w:width*scale, h:height*scale, opacity:1, rotation:0 };
      const doc = { ...window.emptyOwnedDocument(), items:[image, { ...image, id:'shape:unselected', x:1700 }] };
      const before = JSON.stringify(doc);
      const scope = { itemIds:[image.id], fetcher };
      const png = await createImageBitmap(await window.exportOwnedPng(doc, { ...scope, pngResolution:'source' }));
      const psd = window.readPsd(await (await window.exportOwnedPsd(doc, scope)).arrayBuffer(), { useImageData:true });
      ctx.clearRect(0, 0, width, height); ctx.drawImage(png, 0, 0);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      cases.push({ source:[width, height], png:[png.width, png.height], psd:[psd.width, psd.height], layers:psd.children.length,
        exact:source.every((v,i) => pixels[i] === v && psd.imageData.data[i] === v),
        unchanged:JSON.stringify(doc) === before, reads });
      png.close();
    }
    return cases;
  });
  for (const row of solo) {
    assert.deepEqual(row.png, row.source); assert.deepEqual(row.psd, row.source);
    assert.ok(row.exact && row.unchanged); assert.equal(row.layers, 1); assert.equal(row.reads, 2);
  }
  console.log(JSON.stringify({solo}));
  // A 1.1x source is exactly 1408 x 792. In binary floating point,
  // 720 * 1.1 is 792.0000000000001, which must not create a 793rd row.
  const framePixels = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 1408; canvas.height = 792;
    const ctx = canvas.getContext('2d', { willReadFrequently:true });
    ctx.fillStyle = '#134e65'; ctx.fillRect(0, 0, 1408, 792);
    ctx.fillStyle = '#ff0000'; ctx.fillRect(1407, 791, 1, 1);
    const bytes = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const frame = { id:'shape:wide',kind:'frame',x:0,y:0,w:1280,h:720,rotation:0,opacity:0 };
    const photo = { ...frame, id:'shape:photo', kind:'image', url:'/asset.png', frameId:frame.id, opacity:1 };
    const doc = { ...window.emptyOwnedDocument(),items:[frame,photo] };
    const fetcher = async () => new Response(bytes,{headers:{'content-type':'image/png'}});
    const png = await createImageBitmap(await window.exportOwnedPng(doc, {frameId:frame.id, pngResolution:'source',fetcher}));
    ctx.clearRect(0, 0, 1408, 792); ctx.drawImage(png, 0, 0);
    const result = [png.width,png.height,...ctx.getImageData(1407, 791, 1, 1).data];
    png.close(); return result;
  });
  assert.deepEqual(framePixels, [1408,792,255,0,0,255]);
  const layers = await page.evaluate(async () => {
    const frame = { id: 'shape:paper', kind: 'frame', x: 120, y: 20, w: 240, h: 160, opacity: 1, rotation: Math.PI / 2, fill: '#ffffee' };
    const base = { x: 110, y: 30, rotation: frame.rotation, frameId: frame.id, opacity: 1, w: 100, h: 70 };
    const image = { ...base, kind: 'image', id: 'shape:photo', url: '/asset.png', flipX: true };
    const text = { ...base, id: 'shape:title', kind: 'text', text: '海盐\nSeaside', fontSize: 18, textAlign: 'center', fill: '#163030', fontWeight: 'bold' };
    const doc = { ...window.emptyOwnedDocument(), items: [
      frame, image, { ...image, id: 'shape:second', y: 155, opacity: .5 }, text,
      { ...text, id: 'shape:hidden', text: 'secret', hidden: true },
      { ...text, id: 'shape:invisible', text: 'invisible', opacity: 0 },
      { ...text, id: 'shape:elsewhere', frameId: undefined, y: 900 },
    ] };
    const original = JSON.stringify(doc);
    const source = document.createElement('canvas'); source.width = source.height = 32;
    const ctx = source.getContext('2d'); ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 16, 32);
    const bytes = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
    let reads = 0;
    const fetcher = async () => { reads++; return new Response(bytes, { headers: { 'content-type': 'image/png' } }); };
    const options = { frameId: frame.id, fetcher };
    const blob = await window.exportOwnedPsd(doc, options);
    const psd = window.readPsd(await blob.arrayBuffer(), { useImageData: true });
    const png = await createImageBitmap(await window.exportOwnedPng(doc, options));
    source.width = png.width; source.height = png.height; ctx.drawImage(png, 0, 0); png.close();
    const rgba = ctx.getImageData(0, 0, psd.width, psd.height).data;
    let diff = 0;
    for (let i = 0; i < rgba.length; i++) if (Math.abs(rgba[i] - psd.imageData.data[i]) > 2) diff++;
    const selected = await window.exportOwnedPsd(doc, { itemIds: [text.id], fetcher });
    const title = window.readPsd(await selected.arrayBuffer(), { useImageData: true }).children;
    const errors = [];
    for (const items of [[], [{ ...image, frameId: undefined, url: 'https://invalid.example/file' }],
      [{ ...text, frameId: undefined, w: 9000 }], [{ ...text, frameId: undefined, hidden: true }]]) {
      try { await window.exportOwnedPsd({ ...doc, items }, { fetcher }); } catch (e) { errors.push(e.message); }
    }
    const [paper, photo, copy, heading] = psd.children;
    return { reads, unchanged: original === JSON.stringify(doc), count: psd.children.length, type: blob.type,
      size: [psd.width, psd.height], diff, errors, first: paper.name, photo: [photo.left, photo.top, photo.right, photo.bottom],
      opacity: copy.opacity, text: heading.text.text, transform: heading.text.transform.map(x => Math.round(x) || 0),
      selection: title.map(x => x.text?.text) };
  });
  assert.equal(layers.type, 'image/vnd.adobe.photoshop');
  assert.deepEqual(layers.size, [240, 160]); assert.equal(layers.count, 4);
  assert.match(layers.first, /^画框/); assert.ok(Math.abs(layers.photo[0] - 60) <= 2); // Resampling feathers the flipped alpha edge.
  assert.deepEqual(layers.photo.slice(1), [10, 110, 80]);
  assert.ok(Math.abs(layers.opacity - .5) < .005); assert.equal(layers.diff, 0);
  assert.equal(layers.text, '海盐\nSeaside'); assert.deepEqual(layers.selection, [layers.text]);
  assert.deepEqual(layers.transform, [1, 0, 0, 1, 60, 28]);
  assert.equal(layers.reads, 2); assert.equal(layers.unchanged, true); assert.equal(layers.errors.length, 4);
  assert.match(layers.errors[1], /本站/); assert.match(layers.errors[2], /过多/);
  const clipped = await page.evaluate(async () => {
    const frame = { id:'shape:frame', kind:'frame', x:0, y:0, w:360, h:228, rotation:0, opacity:1, fill:'#fff', strokeWidth:0 };
    const label = { id:'shape:visible', kind:'text', frameId:frame.id, x:180, y:12, w:360, h:45, text:'MINT',
      fill:'#163030', fontSize:24, lineHeight:1.5, rotation:0, opacity:1 };
    const suffix = 'HIDDEN_NOTE';
    const row = 'MINT\n' + suffix;
    const tail = 'MINT                  ' + suffix;
    const doc = { ...window.emptyOwnedDocument(), items: [
      frame, label, // The box crosses the frame, but the actual letters fit.
      { ...label, id:'shape:box', text:row, x:15, h:35 },
      { ...label, id:'shape:boxWidth', text:tail, y:65, x:15, w:99 },
      { ...label, id:'shape:frameWidth', text:tail, y:112, x:250, w:580 },
      { ...label, id:'shape:frameHeight', text:row, y:195, x:15, h:90 },
      { ...label, id:'shape:nearZero', text:suffix, y:145, opacity:.001 },
      { ...label, id:'shape:empty', text:suffix, y:145, fill:'transparent' },
    ] };
    const reports = [], report = value => reports.push(value);
    const before = JSON.stringify(doc);
    const scope = {frameId:frame.id};
    const blob = await window.exportOwnedPsd(doc, scope, undefined, report);
    const bytes = await blob.arrayBuffer();
    const psd = window.readPsd(bytes, { useImageData:true });
    const children = psd.children;
    const image = await createImageBitmap(await window.exportOwnedPng(doc, scope));
    const canvas = document.createElement('canvas'); canvas.width=image.width; canvas.height=image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image,0,0); image.close();
    const rgba = ctx.getImageData(0,0,canvas.width,canvas.height).data;
    const payload = new TextDecoder('latin1').decode(bytes);
    const leaked = [suffix, [...suffix].map(ch=>'\x00'+ch).join(''), [...suffix].map(ch=>ch+'\x00').join('')].some(s=>payload.includes(s));
    const selected = await window.exportOwnedPsd(doc,{itemIds:[label.id]},undefined,report);
    const selectedText = window.readPsd(await selected.arrayBuffer(), {useImageData:true}).children[0].text?.text;
    let failed = false;
    try { await window.exportOwnedPsd(doc,{itemIds:['shape:nearZero']},undefined,report); } catch { failed=true; }
    return { reports, leaked, failed, unchanged:before===JSON.stringify(doc), selectedText,
      count:children.length, types:children.flatMap(l=>l.text ? [l.text.text] : []),
      exact:rgba.every((channel,i)=>channel===psd.imageData.data[i]),
      neutral:children.slice(2).every(layer=>/^文字 \d+$/.test(layer.name) && layer.imageData.data.some((n,i)=>i%4===3&&n>0)) };
  });
  const label={kind:'text',mode:'editable',font:'ArialMT'};
  assert.deepEqual(clipped, {reports:[
    {rasterizedTextLayers:4,layers:[...Array(4).fill({kind:'text',mode:'pixels'}),label,{kind:'frame'}]},
    {rasterizedTextLayers:0,layers:[label]}], leaked:false, failed:true,
    unchanged:true, selectedText:'MINT', count:6, types:['MINT'], exact:true, neutral:true});
  console.log(JSON.stringify(clipped));
  console.log(JSON.stringify(layers));
  console.log(JSON.stringify({loopback:true,providerCalls:0,...result},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());assert.equal(path.dirname(directory),path.join(repo,'.novart-build/temporary'));fs.rmSync(directory,{recursive:true,force:true});});
