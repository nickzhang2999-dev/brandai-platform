/* Local guided exercise, separate from the unattended regression.
 * node scripts/run-sol-design-preview.cjs [--check]
 * Only the bundled product and a fixed editing scenario are supplied. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

const testing=process.argv.includes('--check');
const search='按原目标在当前版本重新查找对象，遇到同名对象先让我选择。';
const choose='按原要求修改我指定的对象。';
const unsupported='本机预演仅接受预设任务。恢复默认文字，或点“重开画布”。';
const button=(page,name)=>page.getByRole('button',{name,exact:true});
exports.testing=testing;

exports.validate=({input,current,brief,target,moved,revision})=>{
  if(input.action==='approve-objects') {
    if(!current?.preview || current.execution || current.revision!==revision ||
       current.id!==input.id || current.preview.previewId!==input.previewId)return '预演已失效。请重开画布，按当前版本重新查找。';
    return;
  }
  if(input.action!=='plan-objects'||input.inspect||input.revision!==revision)return unsupported;
  if(input.candidateId) {
    if(input.parentTaskId!==current?.id || current?.revision!==revision || input.message!==choose)return unsupported;
    if(input.candidateId!==current.candidates?.[1]?.id)return '本机只预设修改横图。请点“编辑需求”，再选第 2 个标题。';
    return;
  }
  if(input.parentTaskId!==brief.id || !input.requery || input.message!==search)return unsupported;
  if(!moved || (target.x===moved.x && target.y===moved.y))return '请先拖动右图的随行杯，等显示“已保存”后再重开画布。';
};

exports.setup=async(page,doc)=>{
  const {width,height}=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  const zoom=Math.max(.15,Math.min(.75,(width-452)/1864,(height-360)/648));
  doc.camera={x:44,y:Math.max(111,(height-zoom*648-150)/2),zoom};
};

// This notice belongs to the loopback fixture alone. It never ships with the editor.
async function mount(page,folder) {
  await page.evaluate(folder=>{
    if(document.getElementById('local-exercise'))return;
    document.title='DeepFlare 本机预演 · 无真实模型';
    const panel=document.createElement('aside');
    panel.id='local-exercise';
    panel.style.cssText='position:fixed;bottom:12px;left:12px;z-index:10000;max-width:min(390px,42vw);font:13px/1.6 sans-serif;background:#fffbee;border:1px solid #b37827;color:#473008;padding:10px 12px;border-radius:8px';
    panel.innerHTML='<details open><summary style="font-weight:700;cursor:pointer">本机预演 · 仅固定任务 · 无真实模型 · 关窗清空内存</summary>'+
      '<div>① 拖动横图中的杯子，等右上角显示“已保存”。</div>'+
      '<div>② 点“沿用目标，在新版本重新查找”，保留默认文字，点右下角 ↑。</div>'+
      '<div>③ 选第 2 个标题，再点右下角 ↑。核对改为“把山风装进杯里”，点“确认并保存 1 个对象”。</div>'+
      '<div>重开仅保留已保存修改。关闭演示窗口即停服，下载文件保留。</div></details>'+
      '<div style="display:flex;gap:7px;margin-top:7px"><button>重开画布</button><button>下载方图 PNG</button><button>下载横图 PNG</button></div>'+
      '<div role="status" style="overflow-wrap:anywhere"></div>';
    document.body.appendChild(panel);
    const notice=panel.querySelector('[role=status]');
    const controls=[...panel.querySelectorAll('button')];
    for(const [i,control] of controls.entries()){
      control.style.cssText='border:1px solid #b37827;border-radius:5px;background:white;padding:4px 7px;cursor:pointer';
      control.onclick=async()=>{
        if(document.querySelector('[data-testid="owned-editor"]')?.dataset.saveState!=='saved'){
          notice.textContent='请先完成保存，再操作。';return;
        }
        if(i===0){location.reload();return;}
        controls.forEach(b=>b.disabled=true);
        notice.textContent='正在使用画框导出…';
        panel.hidden=true;
        try{await window.downloadExerciseFrame(i-1);}
        catch{notice.textContent='请先关闭编辑菜单，返回画布再试。';}
        finally{panel.hidden=false;controls.forEach(b=>b.disabled=false);}
      };
    }
    notice.textContent='下载目录 '+folder;
  },folder);
}

exports.start=async({page,output,downloadFrame,product,heading,replacement,state,saved,fixtureSettled,check})=>{
  const folder=testing?path.join(output,'downloads'):path.resolve('DeepFlare 预演导出');
  const pending=new Set(),downloads=[];
  let exporting=false;
  const notice=msg=>page.locator('#local-exercise [role=status]').evaluate((n,m)=>{n.textContent=m;},msg,{timeout:1000}).catch(()=>{});
  page.on('download',file=>{
    const save=async()=>{
      const ext=path.extname(file.suggestedFilename()).toLowerCase();
      if(!['.png','.svg','.json'].includes(ext)){await notice('本机预演仅保存 PNG、SVG 和 JSON。');return;}
      fs.mkdirSync(folder,{recursive:true});
      const name='画布-'+Date.now()+'-'+crypto.randomUUID().slice(0,6)+ext;
      const filePath=path.join(folder,name);
      await file.saveAs(filePath);
      downloads.push(filePath);
      console.log('已下载 '+filePath);
      await notice('已下载 '+filePath);
    };
    const work=save().catch(()=>notice('导出没有保存成功，请检查磁盘空间和目录。'));
    pending.add(work);work.finally(()=>pending.delete(work));
  });
  // The only browser binding takes one of two indices. File paths are local constants.
  await page.exposeBinding('downloadExerciseFrame',async({frame},index)=>{
    if(frame!==page.mainFrame() || ![0,1].includes(index) || exporting)throw new Error('无效画框');
    exporting=true;
    try{
      const layers=button(page,'图层');
      if(await layers.getAttribute('aria-expanded')==='true')await layers.click();
      await downloadFrame(index);
      await Promise.all([...pending]);
    }catch(error){if(testing)console.error(error.message);throw error;}
    finally{exporting=false;}
  });
  const restore=async()=>{
    await saved();
    await page.getByRole('button',{name:/^工作方式/}).click();
    await page.getByRole('button',{name:/^设计方案/}).click();
    await button(page,'在画布中继续').click();
    await page.getByRole('region',{name:'原对话作品'}).waitFor();
    await mount(page,folder);
  };
  page.on('load',()=>restore().catch(()=>{if(!page.isClosed())void mount(page,folder).catch(()=>{});}));
  await mount(page,folder);
  console.log('本机预演已就绪。请使用刚打开的浏览器窗口。仅预设任务，无真实模型。');
  console.log('画布在内存中保存。关闭浏览器即停止。下载目录 '+folder);
  if(!testing){
    await new Promise(resolve=>{if(page.isClosed())resolve();else page.once('close',resolve);});
    await Promise.allSettled([...pending]);return;
  }
  // Drive the same controls offered to a person, including a rejected free-form request.
  const box=await page.locator('[data-owned-id="'+product+'"]').boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+24,y,{steps:8});await page.mouse.up();
  await fixtureSettled(()=>state().revision===2);await saved();
  await button(page,'沿用目标，在新版本重新查找').click();
  const text=page.getByRole('textbox',{name:'画布设计要求'});
  assert.equal(await text.inputValue(),search);
  await text.fill('另做一个新商品');
  await button(page,'准备画布操作').click();
  await page.getByText(unsupported,{exact:true}).waitFor();
  assert.equal(state().revision,2);
  assert.equal(await text.inputValue(),'另做一个新商品');await text.fill(search);
  await button(page,'准备画布操作').click();
  const choices=page.getByRole('list',{name:'上次查找的对象'}).locator('button[aria-pressed]');
  await choices.nth(1).click();await button(page,'准备画布操作').click();
  await button(page,'确认并保存 1 个对象').click();
  await page.locator('[data-owned-id="'+heading+'"]').filter({hasText:replacement}).waitFor();
  await saved();
  assert.equal(state().revision,3);
  await Promise.all([page.waitForEvent('load'),button(page,'重开画布').click()]);
  await page.locator('[data-owned-id="'+heading+'"]').filter({hasText:replacement}).waitFor();
  await page.getByRole('region',{name:'已保存对象'}).waitFor();
  for(const [index,label] of ['方图','横图'].entries()){
    await button(page,'下载'+label+' PNG').click();
    await fixtureSettled(()=>downloads.length===index+1);
    const contents=fs.readFileSync(downloads[index]);
    assert.deepEqual([contents.readUInt32BE(16),contents.readUInt32BE(20)],[index?1152:648,648]);
  }
  assert.equal(state().revision,3);
  check('manual-only-preset-rejects-unrelated-request-saves-reopens-and-downloads-both-frames');
  await page.close();
};

if(require.main===module){
  process.env.NOVART_OWNED_DESIGN_JOURNEY='1';
  require('./test-novart-owned-canvas-browser.cjs');
}
