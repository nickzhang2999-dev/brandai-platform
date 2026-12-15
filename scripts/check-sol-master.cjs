/* Exercise the editor menu, draft, reopening and channel handoff with local fixtures. */
'use strict';
const assert = require('node:assert/strict');

exports.run = async ({ page, product, check, requests, saved, read, screenshot }) => {
  const initial = await read();
  const selected = initial.items.find(item => item.id === product);
  const open = async () => {
    await page.locator('[data-owned-id="' + product + '"]').click();
    await page.getByRole('button', { name: '编排母稿', exact:true }).click();
    await page.getByTestId('owned-master').waitFor();
  };
  await open();
  const modal = page.getByTestId('owned-master');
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
};
if (require.main===module) {
  process.env.NOVART_OWNED_MASTER='1';
  process.env.NOVART_OWNED_DESIGN_JOURNEY='1';
  require('./test-novart-owned-canvas-browser.cjs');
}
