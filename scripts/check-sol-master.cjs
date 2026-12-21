/* Exercise the editor menu, draft, reopening and channel handoff with local fixtures. */
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {readVariantZip} = require('./read-variant-zip.cjs');

const sizes=[['square','方图',1080,1080],['portrait','竖版',1080,1440],['landscape','横幅',1920,1080]];
const approvedText=['SANO','风起山野','一路轻行'];

async function checkDelivery(download,includeMaster=false,independent=false) {
  const modules=path.resolve(__dirname,'../apps/web/node_modules');
  const sharp=require(path.join(modules,'sharp'));
  const {initializeCanvas,readPsd}=require(path.join(modules,'ag-psd'));
  initializeCanvas(()=>{throw Error('Expected image data');},
    (width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4),colorSpace:'srgb'}));
  assert.equal(await download.failure(),null);
  const files=await readVariantZip(await download.path());
  const expected=includeMaster?[...sizes,['master','母稿',1584,1024]]:sizes;
  assert.equal(files.size,expected.length*2+2);
  const readme = files.get('README.txt').toString('utf8');
  for (const text of approvedText) assert.ok(!readme.includes(text));
  const manifest=JSON.parse(files.get('manifest.json').toString('utf8'));
  assert.equal(manifest.frames.length,expected.length);
  for(const [size,label,w,h] of expected) {
    const info=manifest.frames.find(f=>f.label===label), base=size+'-'+w+'x'+h;
    assert.deepEqual([info.png,info.psd,info.width,info.height,info.canvasTextLayers,info.canvasImageLayers],
      [base+'.png',base+'.psd',w,h,3,1]);
    const psd=readPsd(files.get(info.psd),{useImageData:true,skipThumbnail:true,totalMemoryLimit:64*1024*1024});
    assert.deepEqual([psd.width,psd.height],[w,h]);
    assert.deepEqual(psd.children.filter(l=>l.text).map(l=>l.text.text),approvedText);
    assert.equal(info.psdLayers.length,psd.children.length);
    assert.equal(info.editableTextLayers,approvedText.length);
    assert.ok(readme.includes(info.psd) && readme.includes(info.png));
    if(independent) {
      const [frame,plate,product]=psd.children;
      assert.match(frame.name,/画框/);
      assert.match(plate.name,/形状/);
      assert.match(product.name,/图片/);
      assert.equal(plate.imageData.width,plate.imageData.height);
      assert.ok(plate.imageData.width>=744);
      const rgba=Buffer.from(plate.imageData.data);
      assert.ok(rgba.equals(Buffer.alloc(rgba.length,Buffer.from([230,223,206,255]))),'Entire plate must be solid after hiding the cutout');
      assert.ok(product.imageData.data.some((a,i)=>i%4===3 && !a),'The editable product needs transparent pixels');
    }
    const png=await sharp(files.get(info.png)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([png.info.width,png.info.height],[w,h]);
    assert.ok(png.data.equals(Buffer.from(psd.imageData.data)), 'Merged PSD preview must match PNG');
  }
}

exports.run = async ({ page, product, check, requests, saved, read, screenshot, state, currentTask }) => {
  const initial = await read();
  const selected = initial.items.find(item => item.id === product);
  const open = async () => {
    await page.locator('[data-owned-id="' + product + '"]').click();
    await page.getByRole('button', { name: '编排母稿', exact:true }).click();
    await page.getByTestId('owned-master').waitFor();
  };
  await open();
  const modal = page.getByTestId('owned-master');
  if(process.env.NOVART_OWNED_PRODUCT_MASTER==='1') {
    const button=name=>modal.getByRole('button',{name,exact:true});
    const apply=button('新建母稿与三种尺寸');
    const initialState=state();
    await modal.getByPlaceholder('输入设计标题').fill(approvedText[1]);
    await modal.getByPlaceholder('品牌或系列名（可选）').fill(approvedText[0]);
    await modal.getByPlaceholder('卖点或活动信息（可选）').fill(approvedText[2]);
    await modal.getByLabel(/同时创建方图/).check();
    await modal.getByText(/2 个图片层/).waitFor();
    assert.equal(await button('完整图片组').getAttribute('aria-pressed'),'true');
    await button('独立商品').click();
    assert.ok(await apply.isDisabled());
    const pick=modal.getByLabel('商品前景'), inspected=modal.getByLabel(/已检查商品完整性/);
    await pick.selectOption('shape:photo-plate');
    await modal.getByRole('alert').filter({hasText:/背景仍有/}).waitFor();
    assert.ok(await apply.isDisabled());
    await button('完整图片组').click();
    await modal.getByText(/2 个图片层/).waitFor();
    await button('独立商品').click();
    const other=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=c.height=20;return c.toDataURL().split(',')[1];
    });
    await page.route(url=>url.pathname===selected.url,route=>route.fulfill({contentType:'image/png',body:Buffer.from(other,'base64')}),{times:1});
    await pick.selectOption(product);
    await modal.getByRole('alert').filter({hasText:/与归档版本不一致/}).waitFor();
    assert.ok(await apply.isDisabled());
    assert.deepEqual(state(),initialState);
    check('master-opaque-and-stale-foreground-rejected-full-stack-recoverable');
    await pick.selectOption('');
    await pick.selectOption(product);
    await inspected.check();
    assert.ok(await apply.isEnabled());
    await button('墨绿').click();
    assert.ok(await apply.isDisabled());
    assert.equal(await inspected.isChecked(),false);
    const pixel=alt=>modal.getByAltText(alt).evaluate(async img=>{
      await img.decode();const c=document.createElement('canvas');c.width=c.height=1;
      const g=c.getContext('2d');g.drawImage(img,-1072,-512);
      return Array.from(g.getImageData(0,0,1,1).data);
    });
    const visible=await pixel('母稿预览');
    assert.notDeepEqual(visible,[230,223,206,255]);
    await button('隐藏商品查底板').click();
    assert.deepEqual(await pixel('母稿底板预览'),[230,223,206,255]);
    assert.ok(await inspected.isDisabled());
    await button('显示商品').click();
    assert.deepEqual(await pixel('母稿预览'),visible);
    await inspected.check();
    await screenshot('independent-product-preview');
    assert.deepEqual(state(),initialState);
    check('master-hide-show-before-create-no-write-and-recheck-after-style-switch');
    await apply.click();
    await modal.waitFor({state:'detached'});await saved();
    const after=await read(), created=after.items.slice(initial.items.length);
    assert.deepEqual(after.items.slice(0,initial.items.length),initial.items);
    assert.equal(state().writes,initialState.writes+1);
    const frames=created.filter(i=>i.kind==='frame');
    assert.equal(frames.length,4);
    for(const frame of frames) {
      const images=created.filter(i=>i.kind==='image'&&i.frameId===frame.id);
      assert.deepEqual(images.map(i=>[i.sourceShapeId,i.assetSha256,i.groupId]),[[product,selected.assetSha256,undefined]]);
    }
    await page.reload();
    await page.locator('[data-owned-id="'+frames[0].id+'"]').waitFor({state:'attached'});
    await page.locator('details.sol-export summary').click();
    await page.getByTestId('owned-variants-open').click();
    const dialog=page.getByRole('dialog',{name:'多尺寸交付'});
    await dialog.locator('select').selectOption(frames[0].id);
    for(const name of [...sizes.map(s=>s[1]),'同时打包可编辑 PSD','同时打包母稿'])
      await dialog.getByLabel(name,{exact:true}).check();
    const [download]=await Promise.all([page.waitForEvent('download',{timeout:45000}),
      dialog.getByTestId('owned-variants-download').click()]);
    await checkDelivery(download,true,true);
    assert.deepEqual((await read()).items,after.items);
    assert.equal(requests.length,0);
    check('master-after-reopen-four-movable-psds-solid-plates-native-text-matching-png-no-model');
    return;
  }
  await modal.getByPlaceholder('输入设计标题').fill('风从山谷来');
  await modal.getByPlaceholder('品牌或系列名（可选）').fill('SANO');
  await modal.getByPlaceholder('卖点或活动信息（可选）').fill('轻装出发');
  for (const name of ['方形画册', '左右编排', '竖版海报']) {
    await modal.getByRole('button',{name}).click();
    await modal.getByAltText('母稿预览').evaluate(img=>img.decode());
  }
  assert.deepEqual((await read()).items, initial.items);
  await screenshot('master-preview');
  await modal.getByRole('button',{name:'新建母稿画框'}).click();
  await modal.waitFor({state:'detached'});
  await saved();
  const result = await read(), created = result.items.slice(initial.items.length);
  assert.deepEqual(result.items.slice(0,initial.items.length),initial.items);
  assert.equal(created.length,5);
  const frame = created[0];
  assert.equal(frame.kind,'frame');
  assert.deepEqual([frame.w,frame.h],[1080,1440]);
  assert.ok(created.slice(1).every(item=>item.frameId===frame.id));
  assert.equal(created[1].assetSha256,selected.assetSha256);
  assert.deepEqual(created.filter(i=>i.kind==='text').map(i=>i.text),['SANO','风从山谷来','轻装出发']);
  check('master-preview-three-compositions-one-apply-no-original-changes');
  await page.locator('details.sol-export summary').click();
  await page.getByTestId('owned-variants-open').click();
  await page.getByLabel('方图',{exact:true}).check();
  await page.getByTestId('owned-variants-create').click();
  await page.getByTestId('owned-variants-download').waitFor();
  await page.keyboard.press('Escape');
  await saved();
  const after = await read();
  const variants=after.source.novartCanvasVariants.frames;
  assert.ok(variants.some(v=>v.master===frame.id && v.size==='square'));
  await page.reload();
  await page.locator('[data-owned-id="'+frame.id+'"]').waitFor({state:'attached'});
  assert.deepEqual((await read()).items,after.items);
  assert.equal(requests.length,0);
  check('master-to-channel-reload-no-paid-generation');
  await open();
  await modal.getByPlaceholder('输入设计标题').fill('春日来信');
  await modal.getByLabel(/同时创建方图/).check();
  await modal.getByRole('button',{name:'新建母稿与三种尺寸'}).click();
  await modal.waitFor({state:'detached'});
  await saved();
  const full = await read(), frames = full.source.novartCanvasVariants.frames;
  assert.equal(frames.length,4);
  assert.equal(full.items.filter(i=>i.text==='春日来信').length,4);
  assert.deepEqual(full.items.slice(0,after.items.length),after.items);
  await page.reload();
  await page.locator('[data-owned-id="'+frame.id+'"]').waitFor({state:'attached'});
  assert.deepEqual((await read()).items,full.items);
  assert.equal(requests.length,0);
  check('master-plus-three-native-layouts-and-text-links');

  // One fixed Sol response, then the real editor, renderer, save and downloader.
  await saved();
  await page.locator('[data-owned-id="'+product+'"]').click();
  const input=page.getByRole('textbox',{name:'画布设计要求',exact:true});
  await input.fill('用选中的随行杯做一套主图、竖版海报和横幅。');
  await page.getByRole('button',{name:'准备画布操作',exact:true}).click();
  const card=page.getByRole('region',{name:'多尺寸排版建议'});
  const openProposal=card.getByRole('button',{name:'预览排版并校对文案'});
  await openProposal.waitFor();
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].selectedIds,[product]);
  const before=state();
  const confirm=modal.getByRole('button',{name:'确认文案与排版，创建画框'});
  const latest=url=>url.pathname.endsWith('/sol-poster-brief') && url.searchParams.get('canvasTask')==='';
  // Return a valid task with changed delivery content for the final read only.
  // Neither the original suggestion nor the changed one is an approval.
  const row=JSON.parse(JSON.stringify(currentTask())); // Same wire shape as the task response.
  await openProposal.click();
  await modal.waitFor();
  assert.equal(await modal.getByLabel('从已确认文案选标题').count(),0);
  await modal.getByAltText('母稿预览').waitFor();
  await page.route(latest,route=>route.fulfill({json:{...row,delivery:{...row.delivery,title:'新的要求'}}}),{times:1});
  await confirm.click();
  await modal.getByRole('alert').filter({hasText:/任务、画布或资料已变化/}).waitFor();
  assert.deepEqual(state(),before);
  await modal.getByRole('button',{name:'关闭编排'}).click();
  check('sol-delivery-changed-receipt-before-confirm-blocks-all-writes');
  await openProposal.click();
  const dimensions=async (label,w,h)=>{
    await modal.getByRole('button',{name:label,exact:true}).click();
    assert.deepEqual(await modal.getByAltText(label+'预览').evaluate(async img=>{
      await img.decode(); return [img.naturalWidth,img.naturalHeight];
    }),[w,h]);
    assert.equal(await modal.getByTestId('owned-master-dimensions').innerText(),label+' · '+w+' × '+h+' px');
  };
  assert.equal(await modal.getByPlaceholder('输入设计标题').inputValue(),'风起山间');
  await dimensions('母稿',1584,1024);
  const viewport=page.viewportSize();
  await page.setViewportSize({width:360,height:760});
  await modal.getByRole('button',{name:'极简',exact:true}).click();
  await dimensions('横幅',1920,1080);
  assert(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await modal.getByRole('button',{name:'原始像素',exact:true}).click();
  assert.equal(await modal.getByAltText('横幅预览').evaluate(img=>img.clientWidth),1920);
  assert(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await modal.getByRole('button',{name:'适应窗口',exact:true}).click();
  assert(await modal.getByAltText('横幅预览').evaluate(img=>img.clientWidth<360));
  await screenshot('sol-delivery-narrow');
  await page.setViewportSize(viewport);
  await modal.getByRole('button',{name:'关闭编排'}).click();
  assert.deepEqual(state(),before);
  await openProposal.click();
  await modal.getByPlaceholder('输入设计标题').fill(approvedText[1]);
  await modal.getByRole('button',{name:'墨绿',exact:true}).click();
  for(const [,label,w,h] of sizes)await dimensions(label,w,h);
  await screenshot('sol-delivery-preview');
  assert.deepEqual(state(),before);
  check('sol-proposal-preview-cancel-and-channel-switch-preserve-original');
  const [verified]=await Promise.all([page.waitForResponse(r=>r.request().method()==='GET' && latest(new URL(r.url()))),confirm.click()]);
  assert.deepEqual(await verified.json(),row);
  const dialog=page.getByRole('dialog',{name:'多尺寸交付'});
  await dialog.waitFor();
  await saved();
  const createdDoc=await read(), fresh=createdDoc.items.slice(full.items.length);
  assert.equal(state().writes,before.writes+1);
  assert.deepEqual(createdDoc.items.slice(0,full.items.length),full.items);
  const master=fresh[0];
  assert.deepEqual([master.kind,master.w,master.h],['frame',1584,1024]);
  const links=createdDoc.source.novartCanvasVariants.frames.filter(v=>v.master===master.id);
  assert.deepEqual(links.map(v=>v.size),sizes.map(s=>s[0]));
  assert.equal(fresh.filter(i=>i.kind==='frame').length,4);
  assert(fresh.filter(i=>i.kind==='frame').every(i=>i.fill==='#153931'));
  for(const id of [master.id,...links.map(v=>v.frame)]) {
    const items=fresh.filter(i=>i.frameId===id);
    assert.deepEqual(items.filter(i=>i.kind==='image').map(i=>i.assetSha256),[selected.assetSha256]);
    assert.deepEqual(items.filter(i=>i.kind==='text').map(i=>i.text),approvedText);
  }
  assert.equal(await dialog.locator('select').inputValue(),master.id);
  for(const name of [...sizes.map(s=>s[1]),'同时打包可编辑 PSD'])
    assert.equal(await dialog.getByLabel(name,{exact:true}).isChecked(),true);
  await screenshot('sol-delivery-download');
  const masterOption=dialog.getByTestId('owned-variants-include-master');
  assert.equal(await masterOption.isChecked(),false);
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:30000}),
    dialog.getByTestId('owned-variants-download').click()]);
  await checkDelivery(download);
  check('sol-delivery-saved-once-preselected-three-channels-zip-png-and-approved-psd-text');
  await masterOption.check();
  const [all]=await Promise.all([page.waitForEvent('download',{timeout:45000}),
    dialog.getByTestId('owned-variants-download').click()]);
  await checkDelivery(all,true);
  check('sol-delivery-current-preview-size-narrow-viewport-style-master-and-three-channel-zip');
  if(process.env.NOVART_OWNED_SET_REVIEW==='1'){
    const unchanged=state().writes;
    const go=()=>page.getByTestId('owned-variants-inspect').click();
    await go();
    const audit=page.getByRole('region',{name:'整套校对'});
    await audit.waitFor();
    assert.equal(await audit.getByTestId('sol-set-piece').count(),4);
    const other=links.find(e=>e.size==='portrait').frame;
    await audit.locator('[data-frame="'+other+'"]').click();
    await page.locator('[data-testid="sol-proof-review"][data-proof-id="'+other+'"]').waitFor();
    await audit.getByRole('button',{name:'返回打包'}).click();
    await dialog.waitFor();
    await go();
    await page.locator('[data-testid="sol-proof-review"][data-proof-id="'+master.id+'"]').waitFor();
    await page.locator('[data-testid="sol-proof-ask"]:enabled').waitFor();
    await screenshot('sol-proof-set');
    await page.getByTestId('sol-proof-ask').click();
    const send=page.getByRole('button',{name:'确认审稿一次'});
    await send.waitFor();
    assert.equal(requests.length,1);
    await screenshot('sol-proof-scope');
    await send.click({timeout:12000});
    await page.getByRole('button',{name:'对照审稿原画框'}).waitFor({timeout:9000});
    assert.equal(requests.length,2);
    assert.deepEqual(requests[1].inspect,{scope:'rendered_frame',frameId:master.id});
    assert.equal(requests[1].reviewOnly,true);
    await page.getByRole('button',{name:'对照审稿原画框'}).click();
    await page.locator('[data-testid="sol-proof-review"][data-proof-id="'+master.id+'"]').waitFor();
    assert.equal(requests.length,2);
    assert.equal(state().writes,unchanged);
    check('set-proof-unchanged-document-single-frame-consent-critique-return-to-original');
    return;
  }
  await page.reload();
  await page.locator('[data-owned-id="'+master.id+'"]').waitFor({state:'attached'});
  await card.getByText(/旧建议无法重复创建/).waitFor();
  assert.equal(await openProposal.count(),0);
  assert.equal(requests.length,1);
  assert.equal(state().writes,before.writes+1);
  assert.deepEqual((await read()).items,createdDoc.items);
  check('sol-delivery-reopened-with-stale-proposal-disabled-and-no-resubmission');
};
if (require.main===module) {
  process.env.NOVART_OWNED_MASTER='1';
  process.env.NOVART_OWNED_DESIGN_JOURNEY='1';
  require('./test-novart-owned-canvas-browser.cjs');
}
