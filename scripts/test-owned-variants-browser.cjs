/* Loopback React / canvas / ZIP integration with synthetic pixels. No model or DB. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright-core');
const root = path.resolve(__dirname, '..'), web = path.join(root, 'apps/web');
const temp = path.join(root, '.novart-build/temporary');
fs.mkdirSync(temp, {recursive:true});
const dir = fs.mkdtempSync(path.join(temp, 'variants-'));
const build = fs.readdirSync(path.join(root,'node_modules/.pnpm')).find(n => n.startsWith('esbuild@0.28.'));
const esbuild = require(path.join(root,'node_modules/.pnpm',build,'node_modules/esbuild'));
const sharp = require(path.join(web, 'node_modules/sharp'));
const { yauzl } = require(path.join(root,'node_modules/playwright-core/lib/utilsBundle.js'));
const { initializeCanvas, readPsd } = require(path.join(web, 'node_modules/ag-psd'));
initializeCanvas(()=>{throw Error('A canvas is not needed for raw PSD decoding');},
  (width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4),colorSpace:'srgb'}));
let browser, server;

async function inspectZip(file, includePsd) {
  // Use Playwright's independent ZIP reader. No archive path is written to disk.
  const entries = await new Promise((resolve,reject) => {
    yauzl.open(file,{lazyEntries:true},(error,zip) => {
      if(error)return reject(error);
      const content = new Map();
      zip.on('error',reject).on('end',()=>resolve(content));
      zip.on('entry', entry => zip.openReadStream(entry, (err,stream) => {
        if(err)return reject(err);
        const parts=[];
        stream.on('error',reject).on('data',part=>parts.push(part)).on('end',()=>{
          content.set(entry.fileName,Buffer.concat(parts));zip.readEntry();
        });
      }));
      zip.readEntry();
    });
  });
  assert.equal(entries.size,includePsd ? 5 : 4);
  const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
  assert.equal(manifest.frames.length,includePsd ? 2 : 3);
  assert.doesNotMatch(JSON.stringify(manifest),/shape:|NOT-EXPORTED|¥|product\.png/);
  for(const [key,w,h] of [['square',1080,1080],['portrait',1080,1440],['landscape',1920,1080]]) {
    const base=key+'-'+w+'x'+h;
    if(includePsd && key==='portrait') {
      assert.ok(!entries.has(base+'.png') && !entries.has(base+'.psd'));
      continue;
    }
    const infoRow=manifest.frames.find(row=>row.png===base+'.png');
    assert.deepEqual([infoRow.width,infoRow.height,infoRow.canvasTextLayers,infoRow.canvasImageLayers],[w,h,1,1]);
    const body=entries.get(base+'.png');
    const {info,data}=await sharp(body).ensureAlpha().raw().toBuffer({ resolveWithObject:true });
    assert.deepEqual([info.width,info.height],[w,h]);
    // Bottom/right alignment preserves the 1080 square and all its padding.
    const center=((h-540)*w + w-540)*4;
    assert.deepEqual(Array.from(data.subarray(center,center+4)),[35,91,165,255]);
    if(includePsd) {
      assert.equal(infoRow.psd,base+'.psd');
      const file=readPsd(entries.get(infoRow.psd),{useImageData:true,skipThumbnail:true,totalMemoryLimit:64*1024*1024});
      assert.deepEqual([file.width,file.height,file.children.length],[w,h,3]);
      assert.deepEqual(file.children.filter(l=>l.text).map(l=>l.text.text),[key==='square'?'¥99':'¥79']);
      assert.deepEqual(Array.from(file.imageData.data.subarray(center,center+4)),[35,91,165,255]);
    } else assert.ok(!infoRow.psd);
  }
}

(async()=>{
  const product = await sharp({create:{width:180,height:180,channels:4,background:'#235ba5'}}).png().toBuffer();
  const code = `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {OwnedCanvas} from '@/components/owned-canvas/OwnedCanvas';
    import {OwnedVariants} from '@/components/owned-canvas/OwnedVariants';
    import {emptyOwnedDocument,assignOwnedImageNames} from '@/lib/owned-canvas-model';
    import {readOwnedVariants} from '@/lib/owned-canvas-variants';
    import {decodeOwnedCanvas,encodeOwnedCanvas} from '@/lib/owned-canvas-codec';
    const master='shape:master';
    const base={opacity:1,rotation:0};
    function App() {
      const [doc,setDoc]=useState(()=>assignOwnedImageNames({...emptyOwnedDocument(),camera:{x:64,y:140,zoom:.5},items:[
        {...base,id:master,kind:'frame',x:0,y:0,w:540,h:540,fill:'#ffffff'},
        {...base,id:'shape:product',frameId:master,kind:'image',url:'/product.png',x:180,y:180,w:180,h:180,assetId:'sku',assetSha256:'${createHash('sha256').update(product).digest('hex')}'},
        {...base,id:'shape:price',frameId:master,kind:'text',text:'¥89',fontSize:38,x:90,y:50,w:250,h:70}
      ]}));
      const [epoch,setEpoch]=useState(0);
      const change=next=>setDoc(assignOwnedImageNames(next));
      window.copy=()=>doc.items.filter(i=>i.kind==='text'&&i.text.startsWith('¥')).map(i=>i.text);
      window.count=()=>readOwnedVariants(doc).length;
      window.titleId=n=>doc.items.filter(i=>i.kind==='text')[n].id;
      window.clipSquare=()=>{
        const frame=readOwnedVariants(doc).find(entry=>entry.size==='square').frame;
        setDoc({...doc,items:doc.items.map(item=>item.frameId===frame?{...item,x:-2000}:item)});
      };
      window.reopen=async()=>{
        const opened=await decodeOwnedCanvas(await encodeOwnedCanvas(doc));
        const extra={...base,x:60,y:355,w:50,h:50,kind:'text',text:'NOT-EXPORTED'};
        opened.items.push({...extra,id:'shape:unrelated'});
        for(const v of readOwnedVariants(opened)) {
          const frame=opened.items.find(i=>i.id===v.frame);
          opened.items.push({...extra,id:'shape:hidden-'+v.size,x:frame.x+3,y:frame.y+3,frameId:v.frame,hidden:true});
          opened.items.push({...extra,id:'shape:outside-'+v.size,x:frame.x-400,y:frame.y+3,frameId:v.frame});
        }
        setDoc(opened);setEpoch(n=>n+1);
      };
      return <><div style={{position:'absolute',top:4,left:4,zIndex:200}}>
        <details><summary>导出</summary><OwnedVariants document={doc} currentDocument={()=>doc} onChange={change} selectedIds={[master]} readOnly={false} onNotice={()=>{}}/></details>
      </div><div style={{position:'relative',width:'100vw',height:'100vh'}}>
        <OwnedCanvas key={epoch} document={doc} onChange={change} clipboardScope="variants"/>
      </div></>
    }
    createRoot(document.getElementById('root')).render(<App/>);`;
  await esbuild.build({stdin:{contents:code,loader:'tsx',resolveDir:web},bundle:true,outfile:path.join(dir,'app.js'),
    platform:'browser',jsx:'automatic',loader:{'.css':'css'},alias:{'@':path.join(web,'src')},nodePaths:[path.join(web,'node_modules')],logLevel:'silent'});
  const css=spawnSync(process.execPath,[path.join(web,'node_modules/tailwindcss/lib/cli.js'),'-i',path.join(root,'packages/ui/src/styles.css'),'-o',path.join(dir,'tokens.css'),'-c',path.join(web,'tailwind.config.ts'),'--content',path.join(web,'src/components/owned-canvas/*.{ts,tsx}')],{cwd:root,encoding:'utf8',timeout:60000});
  assert.equal(css.status,0,css.stderr);
  server=http.createServer((req,res)=>{
    const url=req.url;
    if (url==='/product.png') {res.setHeader('Content-Type','image/png');return res.end(product);}
    if (['/app.js','/app.css','/tokens.css'].includes(url)) {
      res.setHeader('Content-Type',url.endsWith('.css')?'text/css':'application/javascript');
      return res.end(fs.readFileSync(path.join(dir,url.slice(1))));
    }
    res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end('<!doctype html><html><head><meta charset="utf-8"/><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,...(process.env.NOVART_CHROMIUM_EXECUTABLE?{executablePath:process.env.NOVART_CHROMIUM_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:1500,height:940},acceptDownloads:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.route('**/*',route=>{
    if (!route.request().url().startsWith(origin+'/') || route.request().method()!=='GET') {errors.push('Unexpected network request');return route.abort();}
    return route.continue();
  });
  await page.goto(origin);
  const action=name=>page.getByTestId('owned-variants-'+name);
  const button=name=>page.getByRole('button',{name,exact:true});
  const open=async(names=['方图','竖版','横幅'])=>{
    if (!await action('open').isVisible())await page.locator('summary').click();
    await action('open').click();
    for(const name of names)await page.getByLabel(name,{exact:true}).check();
  };
  const checkCopy=async values=>{
    try {await page.waitForFunction(expected=>JSON.stringify(window.copy())===JSON.stringify(expected),values);}
    catch(e) { console.error('Copy mismatch',values,await page.evaluate(()=>window.copy()));throw e; }
  };
  const close=()=>button('关闭多尺寸').click();
  await open(['方图']);
  await action('create').click();
  await page.waitForFunction(()=>window.count()===1);
  for(const name of ['竖版','横幅'])await page.getByLabel(name,{exact:true}).check();
  await button('靠右或靠下').click();
  assert.equal(await button('靠右或靠下').getAttribute('aria-pressed'),'true');
  await action('create').click();
  await page.waitForFunction(()=>window.count()===3);
  for(const name of ['方图','竖版','横幅'])assert.equal(await page.getByLabel(name,{exact:true}).isChecked(),true);
  await close();
  await button('撤销').click();await checkCopy(['¥89','¥89']);
  await button('撤销').click();await checkCopy(['¥89']);
  await button('重做').click();await checkCopy(['¥89','¥89']);
  await button('重做').click();await checkCopy(['¥89','¥89','¥89','¥89']);
  await page.evaluate(()=>window.reopen());
  await page.waitForFunction(()=>window.count()===3);
  const edit=async(n,value)=>{
    const id=await page.evaluate(index=>window.titleId(index),n);
    await page.locator('[data-owned-id="'+id+'"]').dblclick();
    const input=page.getByLabel('编辑画布文字');
    await input.fill(value);await input.press('Control+Enter');
  };
  await edit(1,'¥99');
  await edit(0,'¥79');
  await checkCopy(['¥79','¥99','¥89','¥89']);
  await open();await action('sync').click();
  await action('confirm').waitFor();
  assert.equal(await action('confirm').isDisabled(),true);
  const changes=page.locator('dialog section label').filter({hasText:'¥89'}).locator('input[type=checkbox]');
  assert.equal(await changes.count(),2);
  await changes.nth(0).check();await changes.nth(1).check();
  await checkCopy(['¥79','¥99','¥89','¥89']);
  await action('confirm').click();
  await checkCopy(['¥79','¥99','¥79','¥79']);
  await close();await button('撤销').click();await checkCopy(['¥79','¥99','¥89','¥89']);
  await button('重做').click();await checkCopy(['¥79','¥99','¥79','¥79']);
  await open();
  for(const includePsd of [false,true]) {
    const checkbox=page.getByLabel('同时打包可编辑 PSD');
    assert.equal(await checkbox.isChecked(),false);
    if(includePsd) {
      await page.getByLabel('竖版',{exact:true}).uncheck();
      await checkbox.check();
    }
    const [download]=await Promise.all([page.waitForEvent('download',{timeout:30000}),action('download').click()]);
    const file=path.join(dir,includePsd?'layers.zip':'proof.zip');
    await download.saveAs(file);await inspectZip(file,includePsd);
  }
  await close();await page.evaluate(()=>window.clipSquare());await open(['方图']);
  let invalidDownload=false;
  page.on('download',()=>{invalidDownload=true;});
  await action('download').click();
  await page.getByText(/画框内没有可见图文/).waitFor();
  assert.equal(invalidDownload,false);
  assert.deepEqual(errors,[]);
  console.log('Passed: aligned variants + undo/redo, codec reopen, protected local override, explicit sync + undo/redo, PNG and PSD ZIP downloads, independent manifest, size, text, isolation and pixel verification. Loopback only, no provider calls.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());
  assert.equal(path.dirname(dir),temp);
  fs.rmSync(dir,{recursive:true,force:true});
});
