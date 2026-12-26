/* Local DF-03 integration. Run with NOVART_CHROMIUM_EXECUTABLE pointing at Chrome:
 * node scripts/test-sol-design-journey.cjs
 * Real editor, pointer input, object tools, codecs and PNG downloads. The brief,
 * two archive receipts, planner and in-memory save endpoint are test doubles.
 * The synthetic artwork is never a provider result or designer acceptance. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const title = '把山风带在身边', replacement = '把山风装进杯里';
const frames = [
  {id:'square', ratio:'1:1', x:0, w:648, h:648, title:'方图 · 晨光', direction:'雾青山脊与日出，同款随行杯居右。'},
  {id:'wide', ratio:'16:9', x:712, w:1152, h:648, title:'横图 · 日暮', direction:'暖色山谷，标题与商品各占一侧。'},
];
// These additional channel exports stay outside the two-draft brief.
const channels = [
  {id:'hero', x:2064, w:800, h:800},
  {id:'detail', x:2992, w:720, h:1440},
];
const frameId = f => 'shape:frame-' + f.id;
const headingId = f => 'shape:title-' + f.id;
const productId = f => 'shape:bottle-' + f.id;

// Draw a fictional SKU and two backdrops locally, with no public or user assets.
// The PNG product itself is shared. Each frame has editable type and placement.
async function artwork(page) {
  return page.evaluate(frames => {
    function surface(w,h) {
      const node = document.createElement('canvas');
      node.width=w;node.height=h;
      const c=node.getContext('2d');
      const gradient=(vertical,size,...stops)=>{
        const g=c.createLinearGradient(0,0,vertical?0:size,vertical?size:0);
        stops.forEach(([offset,color])=>g.addColorStop(offset,color));return g;
      };
      const rect=(x,y,w,h,r,fill)=>{
        c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=fill;c.fill();
      };
      return {c,gradient,rect,bytes:()=>node.toDataURL().split(',')[1]};
    }
    const {c,gradient,rect,bytes}=surface(720,1380);
    c.scale(3,3);
    c.fillStyle='#1329294d';c.filter='blur(7px)';c.beginPath();c.ellipse(122,428,98,11,0,0,Math.PI*2);c.fill();
    c.filter='none';
    const enamel=gradient(false,210,[0,'#0f2828'],[.19,'#163e3c'],[.36,'#577c71'],[.48,'#386359'],[.78,'#173b38'],[.98,'#102a28'],[1,'#537661']);
    rect(58,70,124,60,12,'#183735');
    rect(42,94,156,332,33,enamel);
    rect(50,22,140,63,14,enamel);
    for(let i=56;i<188;i+=5)rect(i,30,1,48,1,'#ffffff26');
    rect(54,85,132,7,3,'#d49d6b');
    rect(53,90,134,2,1,'#ffe4ae');
    rect(52,418,136,2,1,'#bed9c12b');
    c.strokeStyle='#eed4ac';c.lineWidth=3;
    c.beginPath();c.moveTo(90,213);c.lineTo(111,184);c.lineTo(130,212);c.moveTo(120,196);c.lineTo(131,180);c.lineTo(151,213);c.stroke();
    c.textAlign='center';c.fillStyle='#fff0c7';c.font='bold 18px Arial';c.fillText('S A N O',120,244);
    const result={bottle:bytes()};
    for(const {id,w,h} of frames) {
      const sky=surface(w,h),ctx=sky.c,warm=id==='wide';
      sky.rect(0,0,w,h,0,sky.gradient(true,h,[0,warm?'#ffe6c7':'#c5dfd8'],[.66,warm?'#ffbd91':'#ffebc7'],[1,'#e4b572']));
      ctx.fillStyle=warm?'#fff4cc':'#f79565';
      ctx.beginPath();ctx.arc(.78*w,181,warm?130:105,0,Math.PI*2);ctx.fill();
      const palette=warm?['#e4986b','#be7061','#754653','#432f3a']:['#95b5a7','#648d83','#335d59','#163a39'];
      palette.forEach((fill,n)=>{
        ctx.fillStyle=fill;ctx.beginPath();ctx.moveTo(0,h);
        for(let x=0;x<=w;x++) {
          const k=x/w;
          ctx.lineTo(x,317+76*n+Math.cos(k*6+1.1*n)*48+Math.sin(k*17+n)*19+Math.cos(k*90)*2);
        }
        ctx.lineTo(w,h);ctx.fill();
      });
      sky.rect(w*.55,524,w*.44,23,11,'#efcb98');
      sky.rect(w*.55,539,w*.44,13,6,'#946849');
      result[id]=sky.bytes();
    }
    return result;
  },frames);
}

function scene(contracts,assets) {
  const doc=contracts.emptyOwnedDocument();
  doc.camera={zoom:.67,x:78,y:177};
  let serial=0;
  for(const f of frames) {
    const wide=f.id==='wide', margin=wide?88:40, ink=wide?'#572f39':'#133d39';
    const add=(id,kind,x,y,w,h,props)=>doc.items.push({
      id,kind,x:f.x+x,y,w,h,parentId:doc.pageId,rotation:0,opacity:1,
      ...(kind!=='frame' && {frameId:frameId(f)}),...props,
    });
    const picture=asset=>({url:asset.url,assetId:asset.assetId,assetSha256:asset.assetSha256,imageNumber:++serial});
    const copy=(role,text,y,size,w,h,props)=>add('shape:'+role+'-'+f.id,'text',margin,y,w,h,
      {fontSize:size,text,fill:ink,...props});
    add(frameId(f),'frame',0,0,f.w,f.h,{fill:'#ffffff',strokeWidth:0});
    add('shape:sky-'+f.id,'image',0,0,f.w,f.h,{...picture(assets.get(f.id)),locked:true});
    add(productId(f),'image',wide?724:365,98,240,460,picture(assets.get('bottle')));
    copy('brand','SANO   /   山野',40,20,345,40,{fontWeight:'bold',letterSpacing:3});
    copy('title',title,wide?151:117,wide?57:39,wide?608:337,96,{fontWeight:'bold'});
    copy('sub','轻装出发，慢慢喝一口。',wide?248:189,wide?24:19,344,45,{letterSpacing:1});
    copy('series','随行杯    /    松石绿',548,22,326,44,{fill:'#fff1d8',fontWeight:'bold'});
    copy('spec','FIELD  01    •    450 mL',588,15,350,35,{fill:'#fff1d8',letterSpacing:2});
  }
  for(const f of channels) {
    const add=(id,kind,x,y,w,h,props)=>doc.items.push({
      id:'shape:'+id+'-'+f.id,kind,x:f.x+x,y,w,h,parentId:doc.pageId,rotation:0,opacity:1,
      ...(kind!=='frame' && {frameId:frameId(f)}),...props,
    });
    const bottle=assets.get('bottle');
    const picture=()=>({url:bottle.url,assetId:bottle.assetId,assetSha256:bottle.assetSha256,imageNumber:++serial});
    const heading=(id,text,y,size,fill='#173b36')=>add(id,'text',52,y,600,size*1.55,{text,fontSize:size,fill,fontWeight:'bold'});
    add('frame','frame',0,0,f.w,f.h,{fill:'#ffffff',strokeWidth:0});
    if(f.id==='hero'){
      add('bottle','image',202,20,396,759,picture());
      continue;
    }
    add('paper','shape',0,0,720,1440,{shape:'rect',fill:'#f4f1e6',strokeWidth:0});
    add('tint','shape',0,0,720,780,{shape:'rect',fill:'#c7e1d8',strokeWidth:0});
    add('sun','shape',250,138,422,422,{shape:'ellipse',fill:'#ffbc87',strokeWidth:0});
    add('bottle','image',280,76,336,644,picture());
    heading('brand','SANO  /  山野',46,24);
    heading('one','松石绿',211,60);heading('two','随行杯',286,60);
    heading('spec','450 mL',492,44);heading('volume','标称容量',554,20);
    heading('label','01    /    细节',824,21);
    heading('name','从瓶盖到杯身',879,48);
    heading('note','细竖纹杯盖，衔接一圈暖金色。',966,23);
    add('cap','image',52,1040,616,316,{...picture(),crop:{x:0,y:0,w:1,h:.26765}});
  }
  return contracts.assignOwnedImageNames(doc);
}

const button=(page,name)=>page.getByRole('button',{name,exact:true});
const node=(page,id)=>page.locator('[data-owned-id="'+id+'"]');
async function exportFrame(page,f,file) {
  await button(page,'图层').click();
  await page.locator('[data-layer-id="'+frameId(f)+'"]').getByRole('button',{name:/选择图层/}).click();
  await button(page,'图层').click();
  await button(page,'更多画布工具').click();
  await button(page,'导出').click();
  await page.getByRole('combobox',{name:'PNG 导出像素',exact:true}).selectOption('1');
  const [download]=await Promise.all([page.waitForEvent('download'),button(page,'导出当前画框PNG').click()]);
  assert.equal(await download.failure(),null);
  await download.saveAs(file);
  const bytes=fs.readFileSync(file);
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[f.w,f.h]);
  return bytes;
}

// Compare decoded pixels. A different PNG container alone is not an edit.
async function pixels(page,bytes,heading,product,f) {
  return page.evaluate(async({bytes,heading,product,x})=>{
    const bitmap=await createImageBitmap(await (await fetch('data:image/png;base64,'+bytes)).blob());
    const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d');
    ctx.drawImage(bitmap,0,0);bitmap.close();
    async function digest(rect) {
      const data=ctx.getImageData(rect.x-x,rect.y,rect.w,rect.h).data;
      const hash=await crypto.subtle.digest('SHA-256',data);
      return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
    }
    const regions={heading:await digest(heading),product:await digest(product)};
    ctx.clearRect(heading.x-x,heading.y,heading.w,heading.h);
    return {...regions,outsideHeading:await digest({x,y:0,w:ctx.canvas.width,h:ctx.canvas.height})};
  },{bytes:bytes.toString('base64'),heading,product,x:f.x});
}

// Exercise the same approved document in the other two surfaces. A mode switch,
// inspection or locate operation must not invalidate the saved canvas revision.
async function proofHash(locator) {
  return locator.evaluate(async img=>{
    await img.decode();
    const raw=await (await fetch(img.currentSrc)).arrayBuffer();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),n=>n.toString(16).padStart(2,'0')).join('');
  });
}

async function verifyProofDesk({page,output,expected,start,approved,state,read,saved,screenshot,check,setStage,evidence}) {
  const editor=page.getByTestId('owned-editor'),canvas=page.getByTestId('owned-canvas');
  const [square,wide]=frames;
  const mode=name=>page.getByTestId('sol-mode-'+name);
  const card=f=>page.locator('[data-testid="sol-proof-card"][data-proof-id="'+frameId(f)+'"]');
  const review=page.getByTestId('sol-proof-review'),art=review.getByTestId('sol-proof-artwork');
  const show=async name=>{
    await mode(name).click();
    await page.locator('[data-testid="owned-editor"][data-sol-mode="'+name+'"]').waitFor();
  };
  const artwork=async f=>{
    await page.locator('[data-testid="sol-proof-review"][data-proof-id="'+frameId(f)+'"]').waitFor();
    await art.waitFor();
    const ratio=await art.evaluate(async img=>{await img.decode();return img.naturalWidth/img.naturalHeight;});
    assert.ok(Math.abs(ratio-f.w/f.h)<.01,'Review must show the selected frame, not a stale thumbnail');
  };
  const fits=async locator=>{
    const rect=await locator.boundingBox();
    assert.ok(rect && rect.width>0 && rect.x>=-1 && rect.x+rect.width<=page.viewportSize().width+1,
      'Control or fitted artwork clipped horizontally: '+JSON.stringify(rect));
  };

  // The deployment badge is injected outside React on previews. Keep it
  // present and hit-testable while exercising both native export controls.
  async function checkExportTargets() {
    const badge=await page.evaluateHandle(()=>{
      const overlay=document.createElement('div');
      overlay.style.cssText='position:fixed;z-index:99999;right:min(108px,8vw);bottom:12px;width:min(384px,92vw);height:29px;pointer-events:auto';
      document.body.append(overlay);
      return overlay;
    });
    try {
      for(const control of [review.getByTestId('sol-proof-export-png'),button(review,'导出 SVG')]) {
        await control.scrollIntoViewIfNeeded();
        await fits(control);
        const hit=await control.evaluate(el=>{
          const box=el.getBoundingClientRect();
          return [0.25,0.5,0.75].every(f=>el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height*f)));
        });
        assert.ok(hit,'Review exports must clear the preview toolbar at '+page.viewportSize().width+'px');
      }
    } finally {await badge.evaluate(el=>el.remove());await badge.dispose();}
  }

  setStage('sol-gallery-saved-frames');
  await saved();
  const {revision,writes,canvas:encoded}=state(),mutations=[];
  const observe=req=>{if(['PUT','POST','DELETE','PATCH'].includes(req.method()))mutations.push([req.method(),new URL(req.url()).pathname]);};
  page.on('request',observe);
  try {
    // Match the 1x native PNG exported before undo/reopen. The default uses source pixels.
    await button(canvas,'更多画布工具').click();
    await button(canvas,'导出').click();
    await canvas.getByRole('combobox',{name:'PNG 导出像素'}).selectOption('1');
    await canvas.press('Escape');
    await page.setViewportSize({width:1440,height:900});
    await show('gallery');
    await page.getByTestId('sol-proof-gallery').waitFor();
    for(const f of [...frames,...channels]){
      await card(f).scrollIntoViewIfNeeded();
      const ratio=await card(f).locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth/img.naturalHeight;});
      assert.ok(Math.abs(ratio-f.w/f.h)<.01,'Wrong thumbnail for '+f.id);
    }
    await card(square).scrollIntoViewIfNeeded();
    await screenshot('10-gallery');
    await page.setViewportSize({width:390,height:844});
    for(const name of ['canvas','gallery','review'])await fits(mode(name));
    await fits(card(wide));
    await screenshot('10-gallery-mobile');
    await card(wide).click();
    await artwork(wide);
    await fits(art);
    await screenshot('11-review-mobile');
    await checkExportTargets();
    check('gallery-renders-four-native-frames-and-opens-the-correct-landscape-on-a-narrow-screen');

    setStage('sol-review-export-and-locate');
    await page.setViewportSize({width:1440,height:900});
    await button(review,'上一件').click();
    await artwork(square);
    await button(review,'下一件').click();
    await artwork(wide);
    assert.equal(await proofHash(art),evidence.comparison.after);
    check('unsaved-comparison-never-writes-and-its-proposed-svg-matches-the-reopened-review');
    const fitWidth=(await art.boundingBox()).width;
    await button(review,'放大').click();
    await page.waitForFunction(width=>document.querySelector('[data-testid="sol-proof-artwork"]')?.getBoundingClientRect().width>width,fitWidth);
    await button(review,'适应窗口').click();
    await fits(art);
    const copy=review.locator('[data-testid="sol-proof-copy"][data-item-id="'+headingId(wide)+'"]');
    assert.ok((await copy.innerText()).includes(replacement));
    await screenshot('11-review');
    await checkExportTargets();
    const [download]=await Promise.all([page.waitForEvent('download'),review.getByTestId('sol-proof-export-png').click()]);
    const file=path.join(output,'11-proof-wide.png');
    await download.saveAs(file);
    const bytes=fs.readFileSync(file);
    assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[wide.w,wide.h]);
    const byId=id=>start.items.find(item=>item.id===id);
    const regions=await pixels(page,bytes,byId(headingId(wide)),byId(productId(wide)),wide);
    for(const key of Object.keys(regions))assert.equal(regions[key],expected[key],'Review differs from native export: '+key);
    check('review-follows-frame-navigation-and-exports-identical-heading-product-and-outside-pixels');

    await show('canvas');
    await show('review');
    await artwork(wide);
    await copy.click();
    await page.locator('[data-testid="owned-editor"][data-sol-mode="canvas"]').waitFor();
    await canvas.locator('[data-owned-id="'+headingId(wide)+'"][data-selected="true"]').waitFor();
    await fits(node(page,headingId(wide)));
    await screenshot('12-located-title');
    assert.equal(await editor.getAttribute('data-save-state'),'saved');
    assert.deepEqual((await read()).items,approved.items);
    assert.equal(state().canvas,encoded);
    assert.equal(state().revision,revision);
    assert.equal(state().writes,writes);
    assert.deepEqual(mutations,[]);
    evidence.proofDesk={revision,writes:0,mutations,frameId:frameId(wide),located:headingId(wide),
      export:{name:path.basename(file),sha256:hash(bytes),...regions}};
    check('review-locates-the-right-same-name-title-with-no-model-request-or-canvas-write');
  } finally {page.off('request',observe);}
}

exports.run=async({page,origin,fixture,contracts,check,fixtureSettled,report,setStage,restart,seed,state,commit,preview,directory:temporary})=>{
  const directory=path.resolve(__dirname,'..','.novart-build','reports');
  fs.mkdirSync(directory,{recursive:true});
  const output=preview?temporary:fs.mkdtempSync(path.join(directory,'sol-design-journey-'));
  if(!preview)process.env.NOVART_OWNED_REPORT ||= path.join(output,'journey.json');
  const save=(name,data)=>!preview && fs.writeFileSync(path.join(output,name),JSON.stringify(data,null,2));
  const screenshot=name=>page.screenshot({path:path.join(output,name+'.png'),fullPage:true});
  const read=()=>contracts.decodeOwnedCanvas(state().canvas);
  const saved=()=>page.waitForFunction(()=>document.querySelector('[data-testid="owned-editor"]')?.dataset.saveState==='saved');
  const {workspaceId,projectId,userId}=fixture;
  const assets=new Map(),files=new Map(),receipts=[],requests=[],archiveReads=[];
  const evidence=report.designJourney={output,scope:'Local synthetic brief and archives, deterministic planner, in-memory HTTP. Automated input only.',
    requests,archiveReads,exports:[],versions:[],humanApproval:false,humanAcceptance:false};
  const publish=(id,bytes,width,height)=>{
    const assetId='journey-'+id,url='/api/workspaces/'+workspaceId+'/assets/'+assetId+'/raw';
    const asset={id:assetId,assetId,url,width,height,kind:'image',fileName:id+'.png',mimeType:'image/png',
      sizeBytes:bytes.length,assetSha256:hash(bytes)};
    assets.set(id,asset);files.set(url,bytes);return asset;
  };
  const contents=await artwork(page);
  for(const f of [...frames,{id:'bottle',w:720,h:1380}])publish(f.id,Buffer.from(contents[f.id],'base64'),f.w,f.h);
  let doc=scene(contracts,assets);
  if (!preview && process.env.NOVART_OWNED_MASTER==='1' && process.env.NOVART_OWNED_PRODUCT_MASTER==='1') {
    // A saved aligned stack. The lower layer is opaque, the upper layer is
    // the transparent cup cutout. Both go through the normal raw-asset route.
    const index=doc.items.findIndex(i=>i.id===productId(frames[1])), cup=doc.items[index];
    const plate=assets.get('wide');
    cup.groupId='group:journey-stack';
    doc.items.splice(index,0,{...cup,id:'shape:photo-plate',url:plate.url,assetId:plate.assetId,
      assetSha256:plate.assetSha256,imageNumber:undefined});
    doc=contracts.assignOwnedImageNames(doc);
  }
  if(preview)await preview.setup(page,doc);
  await seed(doc,[...assets.values()]);
  const start=await read();
  const item=(doc,id)=>doc.items.find(value=>value.id===id);
  const [square,wide]=frames,product=productId(wide);
  const target=item(start,product);
  const timestamp=new Date().toISOString();
  const brief=contracts.SolPosterReceipt.parse({id:'spb_'+hash('journey'),mutationId:crypto.randomUUID(),
    product:'松石绿随行杯',brand:'SANO 山野',createdAt:timestamp,target:{shapeId:product,assetSha256:target.assetSha256},
    contextRevision:1,documentRevision:state().revision,status:'SUCCEEDED',error:null,result:null,goalStatus:'delivered',
    planningRecord:{skill:'brand-campaign/v1',planner:'dsh',parentId:null,lastSequence:1,toolReads:[]},
    conversation:{message:'同一款松石绿随行杯，做一张正方形主视觉和一张横版海报。',audience:'轻户外爱好者',question:null,resumed:false,reusedDirection:false},
    design:{items:frames.map(({title,ratio,direction})=>({title,ratio,direction}))},
    deliveries:frames.map(f=>'sgr_'+hash(f.id).slice(0,32))});
  const snapshot=async label=>{
    const {revision,writes,canvas}=state();
    const items=(await read()).items;
    const record={label,revision,writes,sha256:hash(canvas),productX:items.find(i=>i.id===product).x};
    evidence.versions.push(record);
    save(label+'.json',{...record,items});return record;
  };
  const download=async(f,label)=>{
    const name=label+'-'+f.id+'.png';
    const bytes=await exportFrame(page,f,path.join(output,name));
    const digests=await pixels(page,bytes,item(start,headingId(f)),item(start,productId(f)),f);
    const receipt={name,width:f.w,height:f.h,sha256:hash(bytes),...digests};
    evidence.exports.push(receipt);return {bytes,receipt};
  };
  const masterOnly=!preview && process.env.NOVART_OWNED_MASTER==='1';
  let current=null,routeError;
  async function planOrCommit(input) {
    const doc=await read();
    if(input.action==='approve-objects') {
      const approved=contracts.SolCanvasTaskApproval.parse(input);
      assert.equal(approved.id,current.id);assert.equal(approved.previewId,current.preview.previewId);
      assert.ok(!current.execution);
      const preview=contracts.previewSolObjects(doc,current.preview.operations);
      assert.equal(preview.ok,true);assert.deepEqual(preview.affected,[headingId(wide)]);
      await commit(preview.document,current.revision);
      return contracts.SolCanvasTaskView.parse({...current,execution:{revision:state().revision,
        objects:contracts.solObjectReadback(await read(),preview.affected)}});
    }
    const req=contracts.SolCanvasTaskRequest.parse(input);
    assert.equal(req.revision,state().revision);
    if (masterOnly && req.inspect) {
      assert.equal(req.inspect.scope,'rendered_frame');
      assert.deepEqual(req.selectedIds,[req.inspect.frameId]);
      assert(!req.parentTaskId && !req.constraints && !req.candidateId);
      const saved=await read();
      const frame=saved.items.find(i=>i.id===req.inspect.frameId);
      assert.equal(frame.kind,'frame');
      const requestId='svi_'+hash(req.mutationId).slice(0,32);
      // The UI fixture binds the simulated review and its receipt to one
      // snapshot. sol-frame-review.test.ts checks the actual rendered bytes.
      const renderSha256=hash(JSON.stringify([saved,req.revision,frame.id]));
      return contracts.SolCanvasTaskView.parse({
        id:'sco_'+hash(req.mutationId),mutationId:req.mutationId,revision:req.revision,status:'SUCCEEDED',error:null,
        recommendation:'试着缩短副标题和主标题的距离。',message:req.message,
        visual:{...req.inspect,revision:req.revision,renderSha256,width:frame.w,height:frame.h,evidence:['固定观察']},
        visualReceipt:{requestId,inputSha256:renderSha256,scope:req.inspect.scope,state:'valid',serviceDispatch:'attempted',
          provider:{requestId,dispatch:'attempted'},localReservation:'reserved',settlement:'pending',updatedAt:new Date().toISOString()},
      });
    }
    assert.equal(req.inspect,undefined);
    const row={id:'sco_'+hash(req.mutationId),mutationId:req.mutationId,revision:req.revision,status:'SUCCEEDED',
      sourceBriefId:brief.id,parentTaskId:req.parentTaskId,message:req.message,goal:brief.conversation.message,error:null};
    if(masterOnly){
      assert.deepEqual(req.selectedIds,[product]);
      return contracts.SolCanvasTaskView.parse({...row,delivery:{sourceId:product,layout:'editorial',
        title:'风起山间',kicker:'SANO',subtitle:'一路轻行',sizes:['square','portrait','landscape']}});
    }
    if(!req.candidateId) {
      assert.equal(req.parentTaskId,brief.id);assert.equal(req.requery,true);
      const found=contracts.querySolObjects(doc,{mode:'find',kind:'text',text:title},req.selectedIds);
      assert.equal(found.status,'ok');assert.equal(found.items.length,2);
      const candidates=found.items.map(({id})=>contracts.querySolObjects(doc,{mode:'read',id},req.selectedIds));
      return contracts.SolCanvasTaskView.parse({...row,requery:true,question:'两稿中都有相同的标题。要改哪一个？',candidates});
    }
    assert.equal(req.parentTaskId,current.id);
    assert.equal(req.candidateId,current.candidates[1].id);
    const preview=contracts.previewSolObjects(doc,[{action:'text',id:req.candidateId,value:replacement},
      {action:'typography',id:req.candidateId,size:68,color:'#432536'}]);
    assert.equal(preview.ok,true);assert.deepEqual(preview.affected,[headingId(wide)]);
    const [before]=contracts.solObjectReadback(doc,preview.affected),[after]=contracts.solObjectReadback(preview.document,preview.affected);
    return contracts.SolCanvasTaskView.parse({...row,candidateId:req.candidateId,preview:{
      previewId:crypto.randomUUID(),operations:preview.operations,changes:[{before,after}]}});
  }
  async function intercept(route) {
    const request=route.request(),url=new URL(request.url()),query=url.searchParams;
    if(!['http:','https:'].includes(url.protocol))return route.continue();
    if(url.origin!==origin){report.externalRequests.push(url.hostname);return route.abort();}
    if(files.has(url.pathname))return route.fulfill({contentType:'image/png',body:files.get(url.pathname)});
    if(url.pathname==='/studio/generation' && request.method()==='GET' && query.has('requestId')){
      assert.equal(query.get('projectId'),projectId);assert.equal(query.get('workspaceId'),workspaceId);
      assert.equal(request.headers()['x-novart-user'],userId);
      const result=receipts.find(r=>r.requestId===query.get('requestId'));
      assert.ok(result);archiveReads.push(result.requestId);return route.fulfill({json:result});
    }
    if(url.pathname!=='/api/workspaces/'+workspaceId+'/projects/'+projectId+'/sol-poster-brief') {
      if(preview && request.method()!=='GET' && !url.pathname.endsWith('/editor-document') &&
        !(request.method()==='PUT' && url.pathname.endsWith('/studio-conversation')) &&
        !['/workflow','/studio/draft'].includes(url.pathname))
        return route.fulfill({status:422,json:{error:'本机预演不提供模型、上传或其他项目操作。'}});
      return route.continue();
    }
    assert.equal(request.headers()['x-novart-user'],userId);
    if(request.method()==='POST') {
      const input=request.postDataJSON();
      if(preview){
        const error=preview.validate({input,current,brief,target,moved:item(await read(),product),revision:state().revision});
        if(error)return route.fulfill({status:422,json:{error}});
      } else requests.push(input);
      current=await planOrCommit(input);
      save('receipt-'+requests.length+'.json',current);
      return route.fulfill({json:current});
    }
    if(query.has('canvasTask')) {
      if(query.has('canvasBrief'))assert.equal(query.get('canvasBrief'),brief.id);
      return route.fulfill({body:JSON.stringify(current),contentType:'application/json'});
    }
    if(query.has('canvasSource')) {
      assert.equal(query.get('canvasSource'),brief.id);return route.fulfill({json:brief});
    }
    return route.fulfill({headers:{'X-Sol-Conversation':'1','X-Sol-Pilot':'1','X-Sol-Agent':'1'},json:[brief]});
  }
  async function open() {
    if(!preview)await page.setViewportSize({width:1800,height:960});
    page.setDefaultTimeout(9000);
    await page.route('**/*',route=>intercept(route).catch(error=>{
      if(preview && !preview.testing)return route.fulfill({status:422,json:{error:'本机预设对象已变化，请关窗重启预演。'}}).catch(()=>{});
      routeError=error;return route.abort();
    }));
    await page.goto(origin+'/studio-editor');
    await node(page,product).waitFor();await saved();
    await page.waitForFunction(()=>document.querySelector('[data-testid="owned-conversation"]')?.dataset.conversationReady==='true');
    await page.locator('[data-owned-id] img').evaluateAll(images=>Promise.all(images.map(img=>img.decode())));
  }
  try {
    setStage('df03-original-archive-pair');
    await open();
    const initial=await snapshot('01-original');
    assert.equal(initial.revision,brief.documentRevision);
    assert.equal(initial.writes,0);
    if (masterOnly) {
      setStage('master-to-variants');
      await require('./check-sol-master.cjs').run({page,product,check,requests,saved,read,screenshot,state,
        currentTask:()=>current});
      if(routeError)throw routeError;
      return;
    }
    if (!preview && process.env.NOVART_OWNED_IMPORT_HANDOFF==='1') {
      setStage('import-handoff');
      await require('./check-sol-import-handoff.cjs').run({page,origin,fixture,product,check,requests,assets,publish,saved,read,screenshot});
      if(routeError)throw routeError;
      return;
    }
    if(!preview){
      await require('./check-sol-desk.cjs').run({page,check,screenshot,title,id:headingId(wide),product,state,requests});
      await screenshot('01-editor');
    }
    const originals=[];
    for(const [i,f] of frames.entries()) {
      const {bytes,receipt}=await download(f,'01-original');
      originals.push(receipt);
      const asset=publish('archive-'+f.id,bytes,f.w,f.h);
      receipts.push(contracts.StudioGenerationView.parse({requestId:brief.deliveries[i],projectId,mutationId:crypto.randomUUID(),
        generationId:'generation-'+f.id,displayText:f.title,progress:null,expiresAt:timestamp,status:'SUCCEEDED',
        resultState:'READY',archiveExpiresAt:null,archiveProcessingExpiresAt:null,error:null,archiveError:null,canRetryArchive:false,
        results:[{versionId:'version-'+f.id,assetId:asset.assetId,assetSha256:asset.assetSha256,mimeType:'image/png',
          width:f.w,height:f.h,url:asset.url}]}));
    }
    save('archives.json',{brief,receipts});
    await node(page,product).click();
    await page.getByRole('button',{name:/^工作方式/}).click();
    await page.getByRole('button',{name:/^设计方案/}).click();
    await button(page,'在画布中继续').click();
    // Neither original is in the recent task feed. Use the actual lookup for
    // each older work, including after the browser cache is gone.
    const verifyArchives=async()=>{
      const works=page.getByRole('region',{name:'原对话作品'});
      await works.getByText('尚未读取，待核对').nth(1).waitFor();
      for(const [i,f] of frames.entries()) {
        await works.getByRole('button',{name:new RegExp('第 '+(i+1)+' 稿.*'+f.ratio)}).click();
        const selector='[data-task-id="'+brief.deliveries[i]+'"] [data-version-id="version-'+f.id+'"] img';
        const image=page.locator(selector);
        // The result card can mount before Chromium starts its lazy image load.
        await image.scrollIntoViewIfNeeded();
        await page.waitForFunction(selector=>{
          const img=document.querySelector(selector);
          return img?.complete && img.naturalWidth>0;
        },selector,{timeout:10000});
        const actual=await image.evaluate(async img=>{
          await img.decode();
          const response=await fetch(img.currentSrc,{cache:'no-store'});
          if(!response.ok)throw new Error('Archive image unavailable');
          const sha256=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());
          return [img.naturalWidth,img.naturalHeight,Array.from(new Uint8Array(sha256),n=>n.toString(16).padStart(2,'0')).join('')];
        });
        assert.deepEqual(actual,[f.w,f.h,originals[i].sha256],'The displayed archive must match the original download, including same-size substitutions');
        await page.getByRole('button',{name:'画布设计',exact:true}).click();
        await works.getByText(new RegExp('归档版本 version-'+f.id)).waitFor();
      }
    };
    await verifyArchives();
    assert.deepEqual(archiveReads,brief.deliveries);
    assert.equal(state().writes,initial.writes);
    assert.equal(await button(page,'沿用目标，在新版本重新查找').count(),0);
    if(preview) {
      setStage('sol-interactive-preview');
      await preview.start({page,output,product,heading:headingId(wide),replacement,state,saved,fixtureSettled,check,
        downloadFrame:index=>exportFrame(page,frames[index],path.join(output,'preview-'+frames[index].id+'.png'))});
      if(routeError)throw routeError;
      return;
    }
    await screenshot('02-archive-pair');
    check('linked-conversation-opens-both-native-exports-from-separate-archive-lookups');
    setStage('df03-drag-and-requery');
    const box=await node(page,product).boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+38,y,{steps:12});await page.mouse.up();
    await fixtureSettled(()=>state().revision>initial.revision);await saved();
    const moved=await snapshot('03-moved');
    assert.ok(moved.productX>target.x+30);
    assert.equal(moved.revision,initial.revision+1);
    const movedDoc=await read();
    assert.deepEqual(movedDoc.items.filter(i=>i.id!==product),start.items.filter(i=>i.id!==product));
    const manual=(await download(wide,'03-moved')).receipt;
    assert.equal(manual.heading,originals[1].heading);
    assert.notEqual(manual.product,originals[1].product);
    await page.getByTestId('owned-canvas').click({position:{x:125,y:115}});
    await button(page,'沿用目标，在新版本重新查找').click();
    await page.getByRole('textbox',{name:'画布设计要求'}).fill('把标题“'+title+'”改为“'+replacement+'”，加大字号并加深颜色。');
    await button(page,'准备画布操作').click();
    const choices=page.getByRole('list',{name:'上次查找的对象'}).locator('button[aria-pressed]');
    await choices.nth(1).waitFor();
    for(const [i,f] of frames.entries()) {
      const content=await choices.nth(i).innerText();
      const choice=current.candidates[i], heading=item(movedDoc,headingId(f));
      assert.equal(choice.id,headingId(f));
      assert.equal(choice.frameId,frameId(f));
      const frameLabel=(f.w===f.h?'方形':'横向')+' · '+f.w+' × '+f.h;
      assert.equal(await choices.nth(i).getAttribute('title'),'对象编号 '+headingId(f));
      assert.ok(content.includes(title) && !content.includes(headingId(f)),content);
      assert.ok(content.includes('画框 '+frameLabel) && content.includes('位置 ('+heading.x+', '+heading.y+')'),content);
    }
    const originalWorks=page.locator('summary').filter({hasText:'原对话作品'});
    await originalWorks.waitFor();
    assert.equal(await page.getByRole('region',{name:'原对话作品'}).count(),0);
    await originalWorks.click();
    await page.getByRole('region',{name:'原对话作品'}).getByText(/归档版本 version-wide/).waitFor();
    await originalWorks.click();
    await screenshot('04-clarification');
    check('pointer-drag-persists-before-current-revision-search-and-two-title-choices');
    setStage('df03-only-second-title-approved');
    await choices.nth(1).click();
    await page.getByTestId('sol-composer').getByText(/已选第 2 处.*横向.*发送后先看预演/).waitFor();
    assert.deepEqual(requests.map(r=>r.action),['plan-objects']);
    const sendChoice=button(page,'准备画布操作');
    assert.equal(await sendChoice.isEnabled(),true);
    await sendChoice.evaluate(async element=>{
      await Promise.all(element.getAnimations().filter(effect=>effect instanceof CSSTransition)
        .map(transition=>transition.finished.catch(()=>{})));
    });
    await screenshot('04-selected');
    await sendChoice.click();
    const affected=page.getByRole('region',{name:'预演影响对象'});
    const approve=button(affected,'确认并保存 1 个对象');
    await approve.scrollIntoViewIfNeeded();
    const shown=await affected.innerText();
    assert.ok(shown.includes(headingId(wide)) && !shown.includes(headingId(square)) && shown.includes(replacement));
    assert.equal(hash(state().canvas),moved.sha256);
    assert.equal(state().writes,moved.writes);
    await affected.getByRole('img',{name:'原稿'}).waitFor();
    await affected.getByRole('img',{name:'预演'}).waitFor();
    await screenshot('05-preview');
    await button(affected,'对照修改前后').click();
    const compare=page.getByRole('dialog',{name:'整图对照'});
    const before=await proofHash(compare.getByRole('img',{name:'当前画布'}));
    const after=await proofHash(compare.getByRole('img',{name:'拟修改效果'}));
    assert.notEqual(before,after);
    evidence.comparison={before,after};
    await screenshot('05-comparison');
    await page.keyboard.press('Escape');
    await compare.waitFor({state:'hidden'});
    assert.equal(hash(state().canvas),moved.sha256);
    assert.equal(state().writes,moved.writes);
    assert.deepEqual(requests.map(r=>r.action),['plan-objects','plan-objects']);
    await approve.click();
    await page.getByRole('region',{name:'已保存对象'}).getByText('已回读版本 '+(moved.revision+1),{exact:false}).waitFor();
    await node(page,headingId(wide)).filter({hasText:replacement}).waitFor();
    await saved();
    const final=await snapshot('06-approved');
    const approved=await read();
    assert.equal(final.revision,moved.revision+1);
    assert.equal(final.productX,moved.productX);
    assert.deepEqual(approved.items.filter(i=>i.id!==headingId(wide)),movedDoc.items.filter(i=>i.id!==headingId(wide)));
    assert.equal(item(approved,headingId(wide)).text,replacement);
    await screenshot('06-approved');
    check('preview-no-write-then-one-explicit-approval-and-one-title-changed-on-readback');
    setStage('df03-clean-browser-and-export');
    page=await restart();page.on('pageerror',error=>report.errors.push(error.name));
    await open();
    assert.equal(hash(state().canvas),final.sha256);
    await page.getByRole('button',{name:'工作方式 · 画布设计',exact:true}).waitFor();
    await page.getByRole('region',{name:'已保存对象'}).getByText('已回读版本 '+final.revision,{exact:false}).waitFor();
    await page.getByRole('region',{name:'原对话作品'}).waitFor();
    await screenshot('07-new-browser-before-lookup');
    await button(page,'查看原对话').click();
    const source=page.locator('[data-brief-id="'+brief.id+'"]');
    await button(source,'在画布中继续').click();
    await verifyArchives();
    assert.deepEqual(archiveReads,[...brief.deliveries,...brief.deliveries]);
    await screenshot('07-new-browser');
    check('fresh-browser-can-open-original-conversation-and-verify-both-archive-bytes');
    const first=(await download(square,'07-final')).receipt;
    const second=(await download(wide,'07-final')).receipt;
    assert.equal(first.sha256,originals[0].sha256);
    assert.equal(second.product,manual.product);
    assert.equal(second.outsideHeading,manual.outsideHeading,'Pixels outside the approved title must remain unchanged');
    assert.notEqual(second.heading,manual.heading);
    assert.notEqual(second.sha256,manual.sha256);
    check('fresh-chromium-restores-same-project-and-exports-unchanged-square-moved-product-new-heading');
    setStage('df03-supplementary-channel-exports');
    for(const f of channels) {
      const name='08-channel-'+f.id+'.png';
      const bytes=await exportFrame(page,f,path.join(output,name));
      const samples=await page.evaluate(async data=>{
        const bitmap=await createImageBitmap(await (await fetch('data:image/png;base64,'+data)).blob());
        const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d');
        ctx.drawImage(bitmap,0,0);
        const sample=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
        const result=[sample(1,1),bitmap.height===800?sample(398,321):sample(370,1190)];
        bitmap.close();
        return result;
      },bytes.toString('base64'));
      assert.deepEqual(samples[0],f.id==='hero'?[255,255,255,255]:[199,225,216,255]);
      const [r,g,b,a]=samples[1];
      assert.ok(g>r && b>r && g<150 && a===255,'A dark green product pixel must be present');
      evidence.exports.push({name,width:f.w,height:f.h,sha256:hash(bytes),samples});
    }
    assert.equal(hash(state().canvas),final.sha256);
    assert.equal(state().writes,final.writes);
    check('separate-hero-and-detail-channel-exports-have-product-and-background-pixels');

    // Exercise editability only after all acceptance exports have been checked.
    // Save, undo, and reopen to leave the same approved artwork in the fixture.
    setStage('df03-edit-after-export');
    const subId='shape:sub-wide',newLine='下一站，去山里。';
    await node(page,subId).dblclick();
    const input=page.getByRole('textbox',{name:'编辑画布文字',exact:true});
    await input.fill(newLine);await input.press('ControlOrMeta+Enter');
    await fixtureSettled(()=>state().revision>final.revision);await saved();
    const edited=await read();
    assert.equal(item(edited,subId).text,newLine);
    assert.deepEqual(edited.items.filter(i=>i.id!==subId),approved.items.filter(i=>i.id!==subId));
    await screenshot('09-edit-after-export');
    evidence.afterExport={editRevision:state().revision,changedId:subId,text:newLine};
    await button(page,'撤销').click();
    await fixtureSettled(()=>state().revision>evidence.afterExport.editRevision);await saved();
    evidence.afterExport.undoRevision=state().revision;
    await page.reload();await node(page,subId).filter({hasText:item(approved,subId).text}).waitFor();await saved();
    assert.deepEqual((await read()).items,approved.items);
    assert.deepEqual(requests.map(r=>r.action),['plan-objects','plan-objects','approve-objects']);
    if(routeError)throw routeError;
    check('post-export-native-text-edit-save-undo-reopen-retains-approved-scene');
    await verifyProofDesk({page,output,expected:second,start,approved,state,read,saved,screenshot,check,setStage,evidence});
    if(routeError)throw routeError;
  } catch(error) {
    if(!preview)await screenshot('failure').catch(()=>{});
    throw routeError||error;
  }
};

if(require.main===module) {
  process.env.NOVART_OWNED_DESIGN_JOURNEY='1';
  require('./test-novart-owned-canvas-browser.cjs');
}
