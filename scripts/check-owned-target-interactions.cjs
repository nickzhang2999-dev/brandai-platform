/* Actual production React integration with explicitly synthetic images/API.
 * No real account, provider, database or paid model is used. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
async function tool(page,name) {
  if(await page.getByRole('button',{name:'工作方式 · '+name,exact:true}).isVisible())return;
  await page.getByRole('button',{name:/^工作方式/}).click();
  await page.getByRole('button',{name:new RegExp('^'+name)}).click();
}
const waitSaved=page=>page.locator('[data-testid=owned-editor][data-save-state=saved]').waitFor();
const settings=page=>page.getByRole('button',{name:'本轮设置',exact:true}).click();
const reference=async(page,id)=>{
  await page.getByRole('button',{name:'引用画布对象',exact:true}).click();
  await page.locator('[data-reference="shape:target-'+id+'"]').click();
};
exports.runOwnedTargetChecks=async({page,surface,origin,check,fixtureSettled,setStage,state,delays,seed,fixture,resetComposer,placeFixtureModuleAtX,holdWorkflowRead})=>{
  const input=()=>page.getByRole('textbox',{name:'对话设计需求',exact:true});
  const image=id=>page.locator('[data-owned-id="shape:target-'+id+'"]');
  const ready=async()=>{
    await page.waitForFunction(()=>document.querySelector('[data-testid="owned-conversation"]')?.dataset.conversationReady==='true');
    await tool(page,'对话改图');
    await waitSaved(page);
  };
  const saved=async()=>{await page.waitForFunction(()=>document.querySelector('[data-testid="conversation-draft-status"]')?.dataset.saved==='true');};
  const target=async id=>{await fixtureSettled(()=>state().conversationDraft?.quickEditTargetId==='shape:target-'+id);await saved();};
  const opener=()=>tool(page,'设计方案');
  const followUp=page.getByRole('textbox',{name:'设计需求',exact:true});
  const reworkCheck=()=>require('./check-owned-rework.cjs').run({page,fixture,check,state,seed,ready,image});
  if(process.env.NOVART_OWNED_TARGET_ONLY==='rework')return reworkCheck();
  if(process.env.NOVART_OWNED_TARGET_ONLY==='detail') {
    setStage('archived-detail-page-export');
    return checkClosedDetailPlacement({page,surface,fixture,check,fixtureSettled,state,seed,ready,saved,opener,image,followUp,target,input,placeFixtureModuleAtX});
  }
  await ready();await seed();await page.reload();await image('b').waitFor();await ready();
  {
    setStage('agent-photo-change-stages-a-draft-without-submission');
    const agent=page.getByRole('textbox',{name:'画布设计要求',exact:true});
    const ask='背景换成公路，参考越野车的宣传海报。车身颜色不好看 换一个';
    const canvasUrl=url=>url.pathname.endsWith('/sol-poster-brief') && url.searchParams.has('canvasTask');
    const posts=[];
    const watch=request=>{if(request.method()==='POST' && request.url().includes('/sol-poster-brief'))posts.push(request.url());};
    page.on('request',watch);
    await page.route(canvasUrl,route=>route.fulfill({body:'null',contentType:'application/json'}));
    // The preceding resume fixture deliberately leaves a restored unsent brief.
    await input().fill('');await saved();
    await tool(page,'画布设计');
    await agent.fill(ask);
    await page.getByRole('button',{name:'选择要修改的原图',exact:true}).waitFor();
    await agent.fill('');
    await image('b').click();await surface.focus();await page.keyboard.press('Delete');
    await image('b').waitFor({state:'detached'});await waitSaved(page);
    assert.equal(await page.locator('[data-owned-id][data-selected=true]').count(),0);
    const before=state().writes;
    await agent.fill(ask);
    const stage=page.getByRole('button',{name:'转到对话改图',exact:true});
    await stage.waitFor();await agent.press('Enter');
    await input().waitFor();await target('a');
    assert.equal(await input().inputValue(),ask);
    assert.equal(state().conversationDraft.text,ask);
    assert.deepEqual(state().conversationDraft.references.map(r=>r.assetId),['target-a']);
    await input().fill('对话改图中另一份未提交的草稿');await saved();
    await tool(page,'画布设计');
    assert.equal(await agent.inputValue(),ask);
    await image('a').click();await stage.click();
    await page.getByTestId('owned-notice').filter({hasText:'已有其他草稿'}).waitFor();
    assert.equal(await agent.inputValue(),ask);
    assert.equal(state().conversationDraft.text,'对话改图中另一份未提交的草稿');
    assert.deepEqual(posts,[]);assert.equal(state().conversationPosts.length,0);
    assert.equal(state().writes,before);
    await agent.fill('');await tool(page,'对话改图');
    await page.unroute(canvasUrl);page.off('request',watch);
    resetComposer();await seed();await page.reload();await image('b').waitFor();await ready();
    check('agent-image-edit-resolves-single-original-preserves-conflicts-and-never-auto-submits');
  }
  {
    setStage('change-mode-while-preparing-direct-image');
    await input().fill('用这张图准备主图');await saved();
    const workflowPath=url=>url.origin===origin && url.pathname==='/workflow';
    const release=holdWorkflowRead();
    const waiting=page.waitForRequest(request=>workflowPath(new URL(request.url())),{timeout:5000});
    try {
      await input().press('Enter');await waiting;
      await tool(page,'仅讨论');
      assert.equal(state().conversationPosts.length,0);
    } finally {release();}
    await tool(page,'对话改图');
    await page.locator('[data-testid=owned-notice]:visible').filter({hasText:'工作方式或项目资料已切换'}).waitFor({timeout:5000});
    assert.equal(state().conversationPosts.length,0);
    assert.equal(await input().inputValue(),'用这张图准备主图');
    await input().fill('');await saved();
    await page.reload();await image('b').waitFor();await ready();
    check('switching-to-discussion-cancels-unsubmitted-direct-image-and-keeps-draft');
  }
  setStage('target-click-and-resolving-lock');
  const reads=state().materialReads;delays([1200,60]);
  await image('a').click();await fixtureSettled(()=>state().materialReads===reads+1);
  assert.equal(await input().isDisabled(),true);assert.equal(await page.getByRole('button',{name:'发送',exact:true}).isDisabled(),true);
  check('explicit-image-click-locks-composer-during-material-lookup');
  await image('b').click();await target('b');await page.waitForTimeout(1300);
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-b');assert.equal(await input().isDisabled(),false);assert.equal(state().conversationPosts.length,0);
  setStage('late-image-shortcut-after-switching-layer');
  await image('a').click();await target('a');
  const slowRequest=page.waitForRequest(request=>new URL(request.url()).pathname==='/studio/materials');
  delays([1500,60]);
  await page.getByRole('button',{name:'更多图片操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'快捷编辑图片',exact:true}).click();
  const earlier=await slowRequest;
  const slowResponse=page.waitForResponse(response=>response.request()===earlier);
  assert.equal(await input().isDisabled(),true);
  await page.getByRole('button',{name:'图层',exact:true}).click();
  await page.getByRole('button',{name:'选择图层 图片2',exact:true}).click();
  await page.getByRole('button',{name:'图层',exact:true}).click();
  await target('b');
  await (await slowResponse).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await image('b').getAttribute('data-selected'),'true');
  assert.equal(await page.getByTestId('conversation-target').getByText('图片2',{exact:true}).isVisible(),true);
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-b');assert.equal(state().conversationPosts.length,0);
  check('rapid-a-to-b-selection-ignores-late-a-response-without-submitting');
  setStage('multiselection-cancels-target-lookup');delays([1000]);
  await image('a').click();assert.equal(await input().isDisabled(),true);
  await image('b').click({modifiers:['Shift']});await page.waitForTimeout(1100);
  assert.equal(await page.locator('[data-owned-id][data-selected="true"]').count(),2);assert.equal(await input().isDisabled(),false);
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-b');check('multiselection-cancels-pending-single-target-lookup');
  await input().fill('测试夹具：保留草稿，不调用模型');await saved();
  setStage('sol-canvas-focus-and-selection');
  const findCanvas=url=>url.pathname.endsWith('/sol-poster-brief') && url.searchParams.has('canvasTask');
  let priorFailure=null;
  await page.route(findCanvas,route=>route.fulfill({body:JSON.stringify(priorFailure),contentType:'application/json'}));
  const openCanvasChat=()=>tool(page,'画布设计');
  const instructions=page.getByRole('textbox',{name:'画布设计要求',exact:true});
  const allowReview=page.getByRole('checkbox',{name:/允许一次.*视觉审稿/});
  await openCanvasChat();
  await waitSaved(page);
  await instructions.fill('选中两张图，先调整间距');
  await image('b').click({modifiers:['Shift']});
  assert.equal(await page.locator('[data-owned-id][data-selected=true]').count(),1);
  assert.equal(await page.locator('[data-mode=objects] [data-object-id]').count(),2,'Draft stays pinned while the canvas selection changes');
  await image('a').click();await image('b').click({modifiers:['Shift']});
  assert.equal(await page.locator('[data-mode=objects] [data-object-id]').count(),2);
  assert.equal(await page.getByRole('button',{name:'工作方式 · 画布设计'}).isVisible(),true);
  await settings(page);await allowReview.check();
  await page.getByRole('button',{name:'收起面板',exact:true}).click();
  await page.getByRole('button',{name:'展开画布设计',exact:true}).click();
  assert.equal(await instructions.inputValue(),'选中两张图，先调整间距');
  await settings(page);assert.equal(await allowReview.isChecked(),false,'Reopening must not renew a single-use visual grant');
  assert.equal(await page.locator('[data-owned-id][data-selected="true"]').count(),2);
  await tool(page,'对话改图');
  assert.equal(await input().inputValue(),'测试夹具：保留草稿，不调用模型');
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-b','Design selection cannot retarget the hidden image composer');
  const question='你觉得有优化的地方吗？';
  priorFailure={id:'sco_'+'a'.repeat(64),revision:state().revision,status:'FAILED',message:question,error:'会话进程未正常结束',
    activity:{current:null,partial:false,recent:[{action:'query_objects',result:'interrupted'}]}};
  await openCanvasChat();assert.equal(await instructions.inputValue(),'选中两张图，先调整间距');
  assert.equal(state().conversationPosts.length,0);
  setStage('single-photo-review-permission');
  {
    let available=false;
    const posts=[],reviews=[],before=state().writes;
    await page.route('**/sol-poster-brief',route=>{
      if(route.request().method()==='GET'){
        const budget=Object.fromEntries(['text','vision','generate','edit'].map(k=>[k,
          {limit:8,used:0,state:k==='vision'&&!available?'disabled':'available'}]));
        return route.fulfill({headers:{'X-Sol-Conversation':'1','X-Sol-Pilot':'1','X-Sol-Agent':'1',
          'X-Sol-Pilot-Budget':JSON.stringify(budget)},json:reviews});
      }
      const req=route.request().postDataJSON();posts.push(req);
      const row={...req,conversation:undefined,id:'photo-review',status:'SUCCEEDED',product:'独立照片',brand:'品牌',
        createdAt:new Date().toISOString(),error:null,result:null,review:{versionId:null,checkedHash:req.target?.assetSha256,
          evidence:['右上角偏亮'],recommendation:'建议检查右上角反光。',editInstruction:null}};
      reviews.push(row);return route.fulfill({json:row});
    });
    const choose=page.getByRole('button',{name:'选择照片审阅范围',exact:true});
    const confirm=page.getByRole('button',{name:'确认审阅这张照片',exact:true});
    const back=page.getByRole('button',{name:'返回画布',exact:true});
    await instructions.fill(question);
    assert.equal(await choose.count(),0,'Multiple images must not grant single-photo review');
    await instructions.fill('');await image('b').click({modifiers:['Shift']});
    await page.getByRole('button',{name:'重新编辑原要求',exact:true}).click();
    assert.equal(await instructions.inputValue(),question);
    await choose.click();
    await page.getByText(/当前暂时无法看图/).waitFor();
    assert.equal(await confirm.isDisabled(),true);
    await back.click();assert.equal(await instructions.inputValue(),question);
    assert.equal(posts.length,0);
    available=true;
    await instructions.press('Enter');await confirm.waitFor();
    await image('b').click();await page.getByText('照片或版本已变化',{exact:true}).waitFor();
    assert.equal(await confirm.isDisabled(),true);
    await back.click();await image('a').click();assert.equal(await instructions.inputValue(),question);
    await choose.click();await confirm.waitFor();
    assert.equal(posts.length,0,'Selection and Enter only open a review card');
    await confirm.click();await page.getByText(/建议检查右上角反光/).waitFor();
    assert.equal(posts.length,1);
    assert.deepEqual(posts[0].conversation,{message:question,access:'review',inspectImage:true});
    assert.equal(posts[0].target.shapeId,'shape:target-a');
    assert.equal(posts[0].documentRevision,state().revision);
    assert.equal(posts[0].action,undefined);
    assert.equal(state().writes,before);
    await page.unroute('**/sol-poster-brief');
    check('photo-review-one-opt-in-no-generation-no-mutation-retains-draft-on-cancel-and-invalidation');
  }
  await tool(page,'对话改图');
  await page.unroute(findCanvas);
  check('sol-canvas-select-collapse-restore-clears-visual-consent-and-preserves-both-composers');
  setStage('sol-edit-selected-result');
  await page.getByRole('button',{name:'项目内容',exact:true}).click();
  const projectSide=page.getByTestId('owned-project-content');
  await projectSide.locator('[data-image-id="shape:target-a"]').click();
  await projectSide.getByRole('button',{name:'收起项目内容',exact:true}).click();
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-b');
  await reference(page,'a');await target('a');
  check('image-draft-keeps-its-target-until-an-explicit-reference');
  const product = state().conversationDraft.references.find(ref => ref.assetId === 'target-a');
  const ids = ['1','2','3'].map(n => 'sgr_' + n.repeat(32));
  const now = new Date().toISOString();
  const brief = { id:'sol-target-fixture', mutationId:crypto.randomUUID(), product:'商品', brand:'品牌',
    createdAt:now, target:{shapeId:product.shapeId,assetSha256:product.assetSha256}, contextRevision:1, documentRevision:1,
    status:'SUCCEEDED', error:null, imageSet:{appearance:ids[0],scene:ids[1],detail:ids[2]},
    result:{choices:{appearance:'正面主视',scene:'陈列台',detail:'局部放大'},approvedCopy:'',visualRequirements:'',rules:[]} };
  let briefPosts=0;
  await page.route('**/sol-poster-brief',route=>{
    if(route.request().method()!=='GET') briefPosts++;
    return route.fulfill({headers:{'X-Sol-Conversation':'1','X-Sol-Pilot':'1','X-Sol-Agent':'1','X-Sol-Appearance':'1'},json:[brief]});
  });
  await opener();
  let release;
  const hold = new Promise(resolve => {release=resolve;});
  const receiptUrl=url=>url.pathname.endsWith('/studio/generation') && url.searchParams.get('requestId')===ids[1];
  await page.route(receiptUrl,async route=>{
    await hold;
    await route.fulfill({status:503,json:{error:'夹具延迟读取失败'}});
  });
  const selectScene=page.getByRole('button',{name:'修改这张图',exact:true}).nth(1);
  const backgroundInput=page.locator('textarea[aria-label="对话设计需求"]');
  await selectScene.click(); assert.equal(await backgroundInput.isDisabled(),true);
  await page.keyboard.press('Enter'); assert.equal(state().conversationPosts.length,0);
  release();
  const cancel=page.getByRole('button',{name:'取消这次改稿选择'});
  await cancel.waitFor();assert.equal(await backgroundInput.isDisabled(),true);
  await page.unroute(receiptUrl);
  const assetUrl='/api/workspaces/'+fixture.workspaceId+'/assets/target-b/raw';
  await page.route(receiptUrl,route=>route.fulfill({json:{requestId:ids[1],mutationId:crypto.randomUUID(),projectId:fixture.projectId,
    generationId:'generation-fixture',status:'SUCCEEDED',progress:null,expiresAt:now,archiveExpiresAt:null,
    archiveProcessingExpiresAt:null,displayText:'场景图',resultState:'READY',results:[{versionId:'version-b',assetId:'target-b',
      assetSha256:product.assetSha256,width:192,height:128,mimeType:"image/png",url:assetUrl}],error:null,archiveError:null,canRetryArchive:false}}));
  const selectedScene=page.locator('[data-owned-id="shape:target-b"][data-selected="true"]');
  await selectScene.click(); await selectedScene.waitFor();await waitSaved(page); assert.equal(await backgroundInput.isEnabled(),true);
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-a');
  assert.equal(state().conversationPosts.length,0);
  await image('a').click(); await target('a');
  await settings(page);await page.getByLabel('从新需求开始').uncheck();await page.keyboard.press('Escape');
  const instruction='把第二张的墙色改暖，保留商品、桌面和文字';
  await followUp.fill(instruction);
  assert.equal(await page.getByRole('button',{name:'准备修改这张图'}).isDisabled(),true);
  await page.getByRole('button',{name:'按当前选区重新确认'}).click();
  await page.getByRole('button',{name:'准备修改这张图'}).click();
  await selectedScene.waitFor();await waitSaved(page);
  assert.equal(await followUp.inputValue(),instruction);
  await settings(page);assert.equal(await page.getByLabel('这次要 Sol 做什么').inputValue(),'prepare-edit');await page.keyboard.press('Escape');
  assert.equal(await backgroundInput.inputValue(),'测试夹具：保留草稿，不调用模型');
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-a');
  assert.equal(briefPosts,0);assert.equal(state().conversationPosts.length,0);
  check('sol-edit-pins-archived-scene-and-keeps-instruction-in-scoped-agent-without-changing-studio-draft');
  await tool(page,'对话改图'); await page.unroute(receiptUrl);
  check('sol-edit-locks-before-task-read-and-binds-the-selected-archived-image-after-recovery');
  setStage('sol-ordered-delivery-edit');
  await page.unroute('**/sol-poster-brief');
  await seed(true);await page.reload();await image('b').waitFor();await ready();
  const archivedHash=state().shapes.find(item=>item.id==='shape:target-b')?.meta.novartAssetSha256;
  assert.ok(archivedHash && archivedHash!==product.assetSha256);
  const groupId='spb_'+'d'.repeat(64);
  const group={...brief,id:groupId,imageSet:undefined,result:null,goalStatus:'delivered',
    conversation:{message:'规划两张同画幅图',audience:'',question:null,resumed:false,reusedDirection:false},
    design:{items:[{title:'第一张主题稿',ratio:'1:1',direction:'桌面陈列'},{title:'第二张主题稿',ratio:'1:1',direction:'靠窗陈列'}]},
    deliveries:ids.slice(0,2)};
  const posts=[];
  await page.route('**/sol-poster-brief',route=>{
    if(route.request().method()==='GET') return route.fulfill({headers:{'X-Sol-Conversation':'1','X-Sol-Pilot':'1','X-Sol-Agent':'1','X-Sol-Appearance':'1'},json:[group]});
    if(route.request().method()==='POST') posts.push(route.request().postDataJSON());
    return route.fulfill({status:422,json:{error:'合成验收，只检查请求'}});
  });
  let archived=false, archiveReads=0;
  await page.route(receiptUrl,route=>{
    archiveReads++;
    const results=archived?[{versionId:'version-b',assetId:'target-b',assetSha256:archivedHash,width:192,height:128,mimeType:'image/png',url:assetUrl}]:[];
    return route.fulfill({json:{requestId:ids[1],mutationId:crypto.randomUUID(),projectId:fixture.projectId,
      generationId:'generation-fixture',status:'SUCCEEDED',progress:null,expiresAt:now,archiveExpiresAt:null,
      archiveProcessingExpiresAt:null,displayText:'第二张主题稿',resultState:archived?'READY':'RUNNING',results,error:null,archiveError:null,canRetryArchive:false}});
  });
  try {
    await opener();await page.getByText('第二张主题稿',{exact:true}).waitFor();
    await settings(page);await page.getByLabel('这次要 Sol 做什么').selectOption('suggest');
    await page.getByLabel('从新需求开始').uncheck();await page.keyboard.press('Escape');
    await image('a').click();await target('a');await waitSaved(page);
    await followUp.fill('');
    const submit=name=>page.getByRole('button',{name,exact:true});
    const exactInstruction='这两张里改第二张，把背景改暖，第一张保持原样';
    await followUp.fill(exactInstruction);await submit('准备修改这张图').click();
    await page.getByText('归档版本尚未确认，请查看画布提示并重新选择。',{exact:true}).waitFor();
    assert.ok(archiveReads>0);assert.equal(posts.length,0);
    check('sol-ordinal-edit-waits-for-the-requested-archive-without-posting');
    await submit('取消这次改稿选择').click();
    await followUp.fill('第一张和第二张都改暖');await submit('核对修改对象').click();
    await page.getByText('请在要改的作品旁点「修改这张图」，确认具体版本。',{exact:true}).waitFor();
    assert.equal(posts.length,0);
    check('sol-ambiguous-ordinal-edit-asks-for-a-version-without-posting');
    const readsBeforeText=archiveReads;
    await followUp.fill('我不想改第二张');await submit('核对修改对象').click();
    await page.getByText('请在要改的作品旁点「修改这张图」，确认具体版本。',{exact:true}).waitFor();
    assert.equal(posts.length,0);assert.equal(archiveReads,readsBeforeText);
    check('sol-explicit-negation-does-not-prepare-or-send-an-edit');
    await followUp.fill('你觉得第二张哪里需要改？');await submit('发送给 Sol').click();
    await page.getByText('合成验收，只检查请求',{exact:true}).waitFor();
    assert.equal(posts.length,1);assert.equal(posts[0].conversation.access,'suggest');assert.equal(archiveReads,readsBeforeText);
    check('sol-ordinal-image-advice-remains-a-consultation');
    await followUp.fill('只改第二个创意方向');await submit('发送给 Sol').click();
    await page.getByText('合成验收，只检查请求',{exact:true}).waitFor();
    assert.equal(posts.length,2);assert.equal(posts[1].conversation.access,'suggest');assert.equal(posts[1].conversation.parentId,groupId);
    assert.equal(posts[1].target.shapeId,'shape:target-a');assert.equal(posts[1].target.assetSha256,product.assetSha256);
    check('sol-ordinal-text-direction-continues-as-a-text-turn');
    archived=true;
    await followUp.fill(exactInstruction);await submit('准备修改这张图').click();
    await selectedScene.waitFor();await waitSaved(page);
    await page.getByText('本次改稿对象 · 第二张主题稿 · 归档版本 version-b',{exact:true}).waitFor();
    assert.equal(await followUp.inputValue(),exactInstruction);assert.equal(posts.length,2);
    await followUp.fill('只改第一张，把背景改暖');await submit('发送给 Sol').click();
    await page.getByText('需求里指定的作品与已选版本不一致，请在要改的作品旁点「修改这张图」。',{exact:true}).waitFor();
    assert.equal(posts.length,2);
    check('sol-ordinal-edit-rejects-changed-scope-after-version-selection');
    await followUp.fill(exactInstruction);await submit('发送给 Sol').click();
    await fixtureSettled(()=>posts.length===3);
    assert.equal(posts[2].target.shapeId,'shape:target-b');assert.equal(posts[2].target.assetSha256,archivedHash);
    assert.equal(posts[2].conversation.access,'prepare-edit');assert.equal(posts[2].conversation.parentId,groupId);
    assert.equal(posts[2].conversation.message,exactInstruction);assert.equal(state().conversationPosts.length,0);
    check('sol-ordinal-edit-pins-the-second-archive-before-sending-an-edit-plan');
    await page.getByText('合成验收，只检查请求',{exact:true}).waitFor();
  } finally {
    await tool(page,'对话改图');await page.unroute(receiptUrl);await page.unroute('**/sol-poster-brief');
    await seed();await page.reload();await image('b').waitFor();await ready();
  }
  setStage('sol-edit-visual-comparison');
  await checkEditComparison({page,fixture,check,fixtureSettled,state,seed,ready,saved,opener,image,followUp});
  setStage('reopened-draft-has-stale-target');
  await reference(page,'b'); await target('b');
  const storedTarget=()=>state().conversationDraft.references.find(ref=>ref.referenceId==='shape:target-b');
  const correctHash=storedTarget().assetSha256;
  storedTarget().assetSha256='0'.repeat(64);
  await page.reload();await ready();
  await input().fill('只改变背景颜色，保留产品和标题'); await saved();
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'底图版本已变化'}).waitFor();
  assert.equal(state().conversationPosts.length,0);
  storedTarget().assetSha256=correctHash;
  await page.reload();await ready();await target('b');
  check('stale-saved-edit-target-cannot-submit-after-project-reopen');
  setStage('programmatic-insertion-keeps-target');
  await page.getByRole('button',{name:'项目内容',exact:true}).click();const sidebar=page.getByTestId('owned-project-content');
  await sidebar.getByRole('tab',{name:'素材',exact:true}).click();
  await sidebar.locator('article').filter({hasText:'target-c.png'}).getByRole('button',{name:'加入画布',exact:true}).click();
  await fixtureSettled(()=>state().shapes.length===3);await saved();
  assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-b');assert.equal(state().conversationPosts.length,0);
  check('programmatic-insert-and-focus-never-replace-user-selected-modification-target');
  await sidebar.locator('article').filter({hasText:'target-a.png'}).getByRole('button',{name:'用作参考',exact:true}).click();await saved();
  await sidebar.getByRole('button',{name:'收起项目内容',exact:true}).click();
  await input().fill('未发送的草稿：继续保留原图和参考');await saved();
  const draft=structuredClone(state().conversationDraft);
  await page.getByTestId('owned-conversation').evaluate(element=>{window.targetConversationNode=element;});
  setStage('tabs-preserve-composer');
  await page.getByRole('button',{name:'任务记录',exact:true}).click();assert.equal(await input().isVisible(),false);
  await page.getByRole('button',{name:'对话改图',exact:true}).click();assert.equal(await input().inputValue(),draft.text);
  await page.getByRole('button',{name:'添加与工具',exact:true}).click();await page.getByRole('button',{name:'AI 文案',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[data-testid="writing-workbench"]')?.dataset.ready==='true');
  await page.getByTestId('writing-workbench').getByRole('button',{name:'返回画布',exact:true}).click();
  assert.equal(await input().inputValue(),draft.text);assert.equal(await page.getByTestId('owned-conversation').evaluate(element=>element===window.targetConversationNode),true);
  assert.deepEqual(state().conversationDraft,draft);assert.equal(state().conversationPosts.length,0);
  check('task-and-writing-tabs-preserve-same-composer-node-text-target-and-references');
  const screenshots=path.resolve(__dirname,'../.novart-build/canvas-toolbar-browser');fs.mkdirSync(screenshots,{recursive:true});
  await page.screenshot({path:path.join(screenshots,'03-target-desktop.png')});
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:path.join(screenshots,'04-target-mobile.png')});await page.setViewportSize({width:1366,height:850});
  setStage('one-step-workflow-apply');
  await page.getByRole('button',{name:'取消修改对象',exact:true}).click();await saved();
  await settings(page);await page.getByRole('button',{name:'素材用途与输出画框',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="owned-workflow"]')?.dataset.workflowState==='ready');
  const candidate=await page.getByRole('combobox',{name:'添加画布素材用途',exact:true}).locator('option').evaluateAll(options=>options.find(option=>option.value&&option.textContent.includes('图片1'))?.value);
  assert.ok(candidate);await page.getByRole('combobox',{name:'添加画布素材用途',exact:true}).selectOption(candidate);await page.getByRole('button',{name:'添加用途',exact:true}).click();
  await page.getByRole('combobox',{name:'素材用途 1',exact:true}).selectOption('EXACT');
  await page.getByRole('button',{name:'按输出比例新建画框',exact:true}).click();
  const frameId=await page.getByRole('combobox',{name:'输出画框',exact:true}).inputValue();assert.ok(frameId);
  await page.waitForFunction(()=>document.querySelector('[data-testid="owned-editor"]')?.dataset.saveState==='saved');
  const workflowWrites=state().workflowWrites,conversationWrites=state().conversationWrites;
  await page.getByRole('button',{name:'完成并应用到对话',exact:true}).click();await page.getByRole('dialog',{name:'素材与画框',exact:true}).waitFor({state:'hidden'});await saved();
  assert.equal(state().workflowWrites,workflowWrites+1);assert.equal(state().conversationWrites,conversationWrites+1);
  assert.equal(state().conversationDraft.references.length,1);assert.equal(state().conversationDraft.references[0].purpose,'EXACT');assert.equal(state().draft.inputForm.outputFrameId,frameId);
  assert.equal(state().conversationPosts.length,0);check('advanced-workflow-completes-with-one-save-and-one-apply-preserving-exact-and-frame');
  setStage('frozen-input-does-not-follow-later-click');
  // Change the reference rule explicitly before selecting it as a modification target.
  await settings(page);await page.getByRole('button',{name:'素材用途与输出画框',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-testid="owned-workflow"]')?.dataset.workflowState==='ready');
  await page.getByRole('combobox',{name:'素材用途 1',exact:true}).selectOption('ADAPTIVE');await page.getByRole('button',{name:'完成并应用到对话',exact:true}).click();
  await page.getByRole('dialog',{name:'素材与画框',exact:true}).waitFor({state:'hidden'});await saved();
  await input().fill('');await saved();
  await page.getByRole('button',{name:'图层',exact:true}).click();await page.getByRole('button',{name:'选择图层 图片1',exact:true}).click();await page.getByRole('button',{name:'图层',exact:true}).click();await target('a');
  await input().fill('测试夹具：保持原尺寸并改变颜色');await saved();
  await page.getByRole('button',{name:'发送',exact:true}).click();await fixtureSettled(()=>state().conversationPosts.length===1);
  await page.getByRole('button',{name:'检查上次提交',exact:true}).waitFor();const frozen=structuredClone(state().conversationPosts[0]);
  await page.getByRole('button',{name:'图层',exact:true}).click();await page.getByRole('button',{name:'选择图层 图片2',exact:true}).click();await page.getByRole('button',{name:'图层',exact:true}).click();await page.waitForTimeout(300);
  assert.equal(state().conversationPosts.length,1);assert.deepEqual(state().conversationPosts[0],frozen);assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-a');assert.equal(await input().isDisabled(),true);
  check('unknown-submit-retains-original-target-and-request-when-another-image-is-clicked');
  await page.reload();await ready();await page.getByRole('button',{name:'检查上次提交',exact:true}).waitFor();assert.equal(state().conversationPosts.length,1);assert.equal(state().conversationDraft.quickEditTargetId,'shape:target-a');
  await page.getByRole('button',{name:'检查上次提交',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'还没有对应的回执'}).waitFor();
  assert.deepEqual(state().conversationPosts,[frozen]);
  assert.equal(await input().isDisabled(),true);
  check('refresh-with-unknown-request-is-read-only-and-restores-frozen-target');
  setStage('sol-closed-detail-placement');
  await page.evaluate(()=>{localStorage.clear();sessionStorage.clear();});
  resetComposer();
  await checkClosedDetailPlacement({page,surface,fixture,check,fixtureSettled,state,seed,ready,saved,opener,image,followUp,target,input,placeFixtureModuleAtX});
  setStage('sol-closed-layer-change');
  resetComposer();
  await checkClosedLayerChange({page,fixture,check,fixtureSettled,state,seed,ready,opener,image,target});
  await reworkCheck();
  setStage('sol-cached-canvas-frame');
  resetComposer();
  await seed();
  await page.route(findCanvas,route=>route.fulfill({body:'null',contentType:'application/json'}));
  await page.goto(origin+'/shell');
  await page.waitForFunction(()=>document.querySelector('iframe')?.dataset.ready==='true');
  const editor=page.frameLocator('iframe');
  const command=payload=>page.evaluate(message=>document.querySelector('iframe').contentWindow.postMessage(message,location.origin),{type:'nv-studio',projectId:fixture.projectId,...payload});
  await command({action:'open-panel',panel:'canvas'});
  const editorDraft=editor.getByRole('textbox',{name:'画布设计要求',exact:true});
  const grant=editor.getByRole('checkbox',{name:/允许一次.*视觉审稿/});
  await waitSaved(editor);
  await editorDraft.fill('这个工作页的未发送输入');
  await settings(editor);await grant.check();
  await editor.getByRole('button',{name:'返回项目库',exact:true}).click();
  await page.waitForFunction(()=>window.receipts.some(r=>r.action==='navigate'&&r.route==='projects'));
  await command({action:'frame-active',active:false});
  await editor.getByRole('button',{name:'本轮设置'}).and(editor.locator('[aria-expanded=false]')).waitFor();
  await command({action:'frame-active',active:true});
  await command({action:'open-panel',panel:'canvas'});
  await settings(editor);assert.equal(await grant.isChecked(),false);
  assert.equal(await editorDraft.inputValue(),'这个工作页的未发送输入');
  assert.equal(state().conversationPosts.length,0);
  await page.unroute(findCanvas);
  check('sol-cached-editor-reentry-keeps-unsubmitted-text-without-reinstating-visual-consent');

  setStage('sol-canvas-blocked-return');
  await editor.getByRole('button',{name:'项目内容',exact:true}).click();
  const info=editor.getByTestId('owned-project-context');
  await info.locator('summary').click();
  await info.getByRole('textbox',{name:'项目目标',exact:true}).fill('有待确认的商品设计目标');
  await editor.getByRole('button',{name:'收起项目内容',exact:true}).click();
  await editor.getByRole('button',{name:'返回项目库',exact:true}).click();
  await editor.getByRole('status').filter({hasText:'请展开「项目资料」'}).waitFor();
  assert.equal(await page.evaluate(()=>window.receipts.filter(r=>r.action==='navigate').length),1);
  await editor.getByRole('button',{name:'关闭提示',exact:true}).click();
  await info.locator('summary').click();
  assert.equal(await info.getByRole('textbox',{name:'项目目标',exact:true}).inputValue(),'有待确认的商品设计目标');
  await info.getByRole('button',{name:'保存项目资料',exact:true}).click();
  await info.locator('summary').filter({hasText:'已保存'}).waitFor();
  await editor.getByRole('button',{name:'返回项目库',exact:true}).click();
  await page.waitForFunction(()=>window.receipts.filter(r=>r.action==='navigate').length===2);
  assert.equal(state().conversationPosts.length,0);
  check('sol-canvas-dirty-project-blocks-return-with-recoverable-save-instructions');

  setStage('sol-open-existing-delivery');
  await seed();
  await page.goto(origin+'/studio-editor');await ready();
  await page.waitForFunction(()=>document.querySelector('[data-testid="owned-editor"]').dataset.saveState==='saved');
  const initialCanvas=state(),lookups=[],unexpectedWrites=[];
  const track=request=>{if(request.method()==='POST')unexpectedWrites.push(new URL(request.url()).pathname);};
  page.on('request',track);
  const workUrl=url=>url.pathname.endsWith('/sol-poster-brief');
  const archiveUrl=url=>url.pathname.endsWith('/studio/generation') && url.searchParams.has('requestId');
  const child={id:'sco_'+'8'.repeat(64),revision:initialCanvas.revision,status:'SUCCEEDED',sourceBriefId:groupId,error:null};
  await page.route(workUrl,route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.has('canvasTask'))return route.fulfill({json:child});
    if(params.get('canvasSource')===groupId)return route.fulfill({json:group});
    return route.fulfill({json:[]});
  });
  await page.route(archiveUrl,route=>{
    const query=new URL(route.request().url()).searchParams;
    lookups.push(query.get('requestId'));
    if(query.get('requestId')!==ids[1] || query.get('projectId')!==fixture.projectId || query.get('workspaceId')!==fixture.workspaceId)
      return route.fulfill({status:404,json:{error:'历史任务暂时无法核对'}});
    return route.fulfill({json:{requestId:ids[1],projectId:fixture.projectId,generationId:'archive',mutationId:crypto.randomUUID(),
      status:'SUCCEEDED',resultState:'READY',displayText:'第二张主题稿',progress:null,expiresAt:now,
      archiveExpiresAt:null,archiveProcessingExpiresAt:null,error:null,archiveError:null,canRetryArchive:false,
      results:[{versionId:'older-version',assetId:'target-c',assetSha256:product.assetSha256,width:192,height:128,
        mimeType:'image/png',url:'/api/workspaces/'+fixture.workspaceId+'/assets/target-c/raw'}]}});
  });
  await openCanvasChat();
  const works=page.getByRole('region',{name:'原对话作品'});
  await works.getByRole('button',{name:/查看任务 · 第 1 稿/}).click();
  await page.getByRole('status').filter({hasText:'历史任务暂时无法核对'}).waitFor();
  await works.getByRole('button',{name:/查看任务 · 第 2 稿/}).click();
  const originalSelector='[data-task-id="'+ids[1]+'"] [data-version-id="older-version"]';
  const original=page.locator(originalSelector);
  await original.getByRole('button',{name:'恢复到画布',exact:true}).waitFor();
  // The card can render before Chromium starts loading its lazy archive image.
  await original.scrollIntoViewIfNeeded();
  await page.waitForFunction(selector=>{
    const img=document.querySelector(selector);
    return img?.complete && img.naturalWidth>0;
  },originalSelector+' img',{timeout:10000});
  const decoded=await original.locator('img').evaluate(async img=>{
    await img.decode();
    return [img.currentSrc,img.naturalWidth,img.naturalHeight];
  });
  assert.deepEqual(decoded,[origin+'/api/workspaces/'+fixture.workspaceId+'/assets/target-c/raw',192,128]);
  await page.getByRole('button',{name:'画布设计',exact:true}).click();
  await works.getByText(/归档版本 older-version/).waitFor();
  assert.deepEqual(lookups,[ids[0],ids[1]]);
  assert.deepEqual(unexpectedWrites,[]);
  assert.equal(state().writes,initialCanvas.writes);
  assert.equal(await page.locator('[data-owned-id]').count(),initialCanvas.shapes.length);
  assert.equal(await page.getByTestId('owned-editor').getAttribute('data-save-state'),'saved');
  page.off('request',track);
  await page.unroute(workUrl);await page.unroute(archiveUrl);
  check('sol-canvas-open-archived-delivery-without-auto-placement-or-model-submit');
};

async function checkEditComparison({page,fixture,check,fixtureSettled,state,seed,ready,saved,opener,image,followUp}) {
  await seed(true);await page.reload();await image('b').waitFor();await ready();
  const hash=id=>state().shapes.find(item=>item.id==='shape:target-'+id).meta.novartAssetSha256;
  const [sourceSha256,outputSha256]=['a','b'].map(hash);
  assert.notEqual(sourceSha256,outputSha256);
  const originalId='spb_'+'5'.repeat(64), comparedId='spb_'+'6'.repeat(64), editRequestId='sgr_'+'7'.repeat(32);
  const outputVersionId='version-comparison-output',sourceVersionId='version-comparison-source';
  const sourceTarget={shapeId:'shape:target-a',assetSha256:sourceSha256}, outputTarget={shapeId:'shape:target-b',assetSha256:outputSha256};
  const receipt={id:originalId,mutationId:crypto.randomUUID(),product:'改稿夹具',brand:'测试品牌',createdAt:new Date().toISOString(),
    status:'SUCCEEDED',error:null,target:sourceTarget,contextRevision:0,documentRevision:1,result:null,
    review:{versionId:sourceVersionId,checkedHash:null,evidence:[],recommendation:'原建议测试夹具',editInstruction:'墙面改暖，保留商品'},editRequestId};
  let readOnlyResult, gate, release, reads=0, visionAvailable=false;
  const posts=[];
  const briefUrl='**/sol-poster-brief';
  const editUrl=url=>url.pathname.endsWith('/studio/generation')&&url.searchParams.get('requestId')===editRequestId;
  await page.route(editUrl,async route=>{
    reads++;
    if(gate)await gate;
    return route.fulfill({json:{requestId:editRequestId,mutationId:crypto.randomUUID(),projectId:fixture.projectId,
      generationId:'generation-edit',mode:'modify',status:'SUCCEEDED',progress:null,expiresAt:receipt.createdAt,archiveExpiresAt:null,
      archiveProcessingExpiresAt:null,displayText:'修改稿测试夹具',resultState:'READY',results:[{versionId:outputVersionId,
        assetId:'target-b',assetSha256:outputSha256,width:192,height:128,mimeType:'image/png',url:`/api/workspaces/${fixture.workspaceId}/assets/target-b/raw`}],
      error:null,archiveError:null,canRetryArchive:false}});
  });
  await page.route(briefUrl,route=>{
    if (route.request().method()==='GET') {
      const available=limit=>({limit,used:0,remaining:limit,state:'available'});
      const exhausted=limit=>({limit,used:limit,remaining:0,state:'exhausted'});
      const budget={text:available(24),generate:exhausted(2),edit:exhausted(1),vision:visionAvailable?available(1):exhausted(1)};
      return route.fulfill({headers:{'X-Sol-Conversation':'1','X-Sol-Pilot':'1','X-Sol-Agent':'1','X-Sol-Pilot-Budget':JSON.stringify(budget)},
        json:[readOnlyResult,receipt].filter(Boolean)});
    }
    const input=route.request().postDataJSON();posts.push(input);
    if(!input.conversation?.compareEditFor)return route.fulfill({status:422,json:{error:'合成测试捕获单图请求'}});
    readOnlyResult={...receipt,id:comparedId,editRequestId:undefined,mutationId:input.mutationId,target:input.target,
      status:'FAILED',error:'合成测试的后续文字失败',review:{versionId:outputVersionId,checkedHash:outputSha256,evidence:[],
        recommendation:'仅显示机器对照已存，需人工复核',editInstruction:null,
        comparison:{sourceVersionId,sourceSha256,outputVersionId,outputSha256,outcome:'pass'}}};
    return route.fulfill({status:202,json:readOnlyResult});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const selected=id=>page.locator('[data-owned-id="shape:target-'+id+'"][data-selected="true"]');
  const compare=button('核对修改前后'), confirm=page.locator('[data-sol-brief-panel] .sol-thread').getByRole('button',{name:'确认使用 1 次视觉检查',exact:true});
  try {
    const draft='合成测试的未提交文字草稿';
    await page.getByRole('textbox',{name:'对话设计需求',exact:true}).fill('保留普通画布草稿');await saved();
    await image('a').click();await selected('a').waitFor();
    await opener();await button('打开改稿任务').waitFor();await waitSaved(page);await followUp.fill('');
    assert.equal(await compare.count(),0);
    visionAvailable=true;
    await button('刷新记录').click();await compare.waitFor();
    await followUp.fill(draft);
    const beforeLate=reads;
    gate=new Promise(resolve=>{release=resolve;});
    await compare.click();
    await fixtureSettled(()=>reads===beforeLate+1);
    await image('b').click();await selected('b').waitFor();
    release();gate=undefined;
    await button('取消这次视觉对照选择').waitFor();
    assert.equal(await confirm.count(),0);assert.equal(posts.length,0);
    await button('取消这次视觉对照选择').click();assert.equal(await followUp.inputValue(),draft);
    check('sol-edit-comparison-discards-archived-response-after-selection-changed');

    await image('a').click();await selected('a').waitFor();
    await followUp.fill(draft);
    await compare.click();await confirm.waitFor();await selected('b').waitFor();
    await page.getByText('确认后，两张图会一起交给视觉模型，使用 1 次视觉检查。结果供人工核对。',{exact:true}).waitFor();
    assert.equal(posts.length,0);assert.equal(await followUp.inputValue(),draft);
    await image('a').click();await selected('a').waitFor();
    assert.equal(await confirm.isDisabled(),true);assert.equal(posts.length,0);
    await button('取消视觉对照').click();assert.equal(await confirm.count(),0);
    check('sol-edit-comparison-preparation-is-read-only-and-blocks-wrong-selected-asset');

    await waitSaved(page);
    const reconfirm=button('按当前选区重新确认');
    if(await reconfirm.isVisible())await reconfirm.click();
    await tool(page,'仅讨论');
    await settings(page);
    await page.getByRole('checkbox',{name:'缺少视觉报告时，允许模型检查本次选中的图片一次'}).check();
    await page.keyboard.press('Escape');
    await button('只讨论作品').click();await page.getByText('合成测试捕获单图请求',{exact:true}).waitFor();
    assert.equal(posts.length,1);
    assert.equal(posts[0].conversation.access,'review');assert.equal(posts[0].conversation.inspectImage,true);
    assert.equal(posts[0].conversation.compareEditFor,undefined);assert.deepEqual(posts[0].target,sourceTarget);
    check('sol-single-image-review-keeps-existing-authorization');

    await tool(page,'设计方案');await compare.click();await confirm.waitFor();await selected('b').waitFor();
    assert.equal(posts.length,1);assert.equal(await confirm.isEnabled(),true);
    await confirm.click();
    const result=page.getByRole('region',{name:'视觉对照结果'});
    await result.getByText('Sol 的文字说明尚未完成，已保存本次视觉对照。',{exact:true}).waitFor();
    assert.equal(posts.length,2);assert.equal(posts[1].conversation.access,'review');assert.equal(posts[1].conversation.inspectImage,true);
    assert.equal(posts[1].conversation.compareEditFor,originalId);assert.equal(posts[1].conversation.reference,undefined);
    assert.deepEqual(posts[1].target,outputTarget);assert.equal(await followUp.inputValue(),draft);
    check('sol-explicit-two-image-review-submits-one-archived-edit-identity');

    await page.reload();await ready();await opener();
    await result.getByText(`原稿 · 归档版本 ${sourceVersionId} · ${sourceSha256.slice(0,12)}`,{exact:true}).waitFor();
    await result.getByText(`修改稿 · 归档版本 ${outputVersionId} · ${outputSha256.slice(0,12)}`,{exact:true}).waitFor();
    await result.getByText('视觉对照 · 机器未发现不符项。请在改稿任务的「核对修改前后」确认人工验收。',{exact:true}).waitFor();
    assert.equal(posts.length,2);check('sol-edit-comparison-reopens-paired-evidence-after-text-failure-with-human-signoff-separate');
    const verified=readOnlyResult;
    const current=page.locator(`[data-brief-id="${comparedId}"]`);
    readOnlyResult={...verified,status:'RUNNING',error:null};
    await button('刷新记录').click();await result.waitFor({state:'hidden'});
    assert.equal(await current.getByText('机器建议',{exact:false}).count(),0);
    readOnlyResult={...verified,status:'SUCCEEDED',withdrawnAt:new Date().toISOString()};
    await button('刷新记录').click();await current.getByText('方案已撤回',{exact:true}).waitFor();
    assert.equal(await result.count(),0);assert.equal(await current.getByText('机器建议',{exact:false}).count(),0);
    assert.equal(posts.length,2);check('sol-edit-comparison-does-not-display-an-incomplete-or-withdrawn-pair-as-passed');
  } finally {
    release?.();await page.unroute(briefUrl);await page.unroute(editUrl);
    await seed();await page.reload();await image('b').waitFor();await ready();
  }
}

async function checkClosedDetailPlacement({page,surface,fixture,check,fixtureSettled,state,seed,ready,saved,opener,image,followUp,target,input,placeFixtureModuleAtX}){
  await seed(true);await page.reload();await image('b').waitFor();await ready();
  const shape=id=>state().shapes.find(value=>value.id===id);
  const source={shapeId:'shape:target-a',assetSha256:shape('shape:target-a').meta.novartAssetSha256};
  const now=new Date().toISOString(), id='spb_'+'e'.repeat(64);
  const titles=['商品外观','商品使用场景'];
  const repeats=['a','b'];
  const receipt={id,mutationId:crypto.randomUUID(),product:'详情页夹具商品',brand:'品牌',createdAt:now,target:source,
    contextRevision:0,documentRevision:1,status:'SUCCEEDED',error:null,result:null,goalStatus:'delivered',
    conversation:{message:'用已归档模块做详情页',audience:'',question:null,resumed:false,reusedDirection:false},
    planningRecord:{skill:'product-detail/v1',planner:'dsh',parentId:null,lastSequence:null,toolReads:[]},
    design:{items:titles.map(title=>({title,direction:'说明这张图上的商品信息',ratio:'1:1'}))},
    deliveries:repeats.map(n=>'sgr_'+n.repeat(32))};
  const detail={kind:'detail',modules:repeats.map((suffix,index)=>{
    const assetId='target-'+suffix;
    return {title:titles[index],image:{assetId,assetSha256:shape('shape:'+assetId).meta.novartAssetSha256,
      url:`/api/workspaces/${fixture.workspaceId}/assets/${assetId}/raw`,versionId:'archive-version-'+suffix,
      width:192,height:128,mimeType:'image/png'}};
  })};
  const frameId='shape:sol_detail_'+id, titleId=frameId+'_title_0', firstImageId=frameId+'_image_0', imageId=frameId+'_image_1';
  const plan=()=>page.getByRole('button',{name:'将已归档模块排成可编辑详情页',exact:true});
  const editSecondTitle=page.getByRole('button',{name:'编辑第 2 屏标题',exact:true});
  const repair=()=>page.getByRole('button',{name:'从本单归档补回缺件',exact:true});
  const notice=page.getByText('详情页已保存，可分别编辑标题、移动或替换模块图。',{exact:true});
  const downloadButton=page.getByRole('button',{name:'导出这份详情页 PNG',exact:true});
  const exportBlocked=message=>page.getByRole('status').filter({hasText:message});
  const canvasSaved=()=>page.getByTestId('owned-editor').and(page.locator('[data-save-state="saved"]')).waitFor();
  async function reopenDetail() {
    await page.reload();await ready();await opener();await downloadButton.waitFor();await canvasSaved();
  }
  async function downloadDetailPage() {
    await canvasSaved();
    assert.equal(await downloadButton.isDisabled(),false);
    const [file]=await Promise.all([page.waitForEvent('download'),downloadButton.click()]);
    assert.equal(await file.failure(),null);
    assert.equal(file.suggestedFilename(),'DeepFlare-'+fixture.projectId+'-detail-'+id+'.png');
    const bytes=fs.readFileSync(await file.path());
    const size=await page.evaluate(async base64=>{
      const image=await createImageBitmap(await (await fetch('data:image/png;base64,'+base64)).blob());
      const dimensions=[image.width,image.height];
      image.close();
      return dimensions;
    },bytes.toString('base64'));
    assert.deepEqual(size,[768,1168]);
    return bytes;
  }
  const closed=page.getByText('文字规划尚未启用，可以查看已有方案。',{exact:true});
  const posts=[];
  let mayLayout=true, agentAvailable=false, suggestedLayout=null, currentReceipt=receipt;
  const endpoint=`**/api/workspaces/${fixture.workspaceId}/projects/${fixture.projectId}/sol-poster-brief`;
  await page.route(endpoint,route=>{
    const req=route.request();
    if(req.method()==='GET')return route.fulfill({headers:{'X-Sol-Pilot':agentAvailable?'1':'0','X-Sol-Agent':agentAvailable?'1':'0','X-Sol-Appearance':'0',
      'X-Sol-Conversation':'1','X-Sol-Detail-Layout':mayLayout?'1':'0'},json:suggestedLayout?[suggestedLayout,currentReceipt]:[currentReceipt]});
    const body=req.postDataJSON();
    if(body.conversation?.detailSelection){
      assert.deepEqual(body.conversation.detailSelection,{briefId:id,indices:[0,1]});
      assert.equal(body.conversation.message,'让两屏的左边距一致');
      assert.equal(body.conversation.nativeCanvasOnly,true);
      suggestedLayout={...receipt,id:'spb_'+'7'.repeat(64),mutationId:body.mutationId,documentRevision:body.documentRevision,
        target:body.target,deliveries:undefined,design:undefined,planningRecord:{...receipt.planningRecord,skill:'targeted-revision/v1'},
        review:{recommendation:'两屏标题与配图沿同一左边线排版。',editInstruction:null,versionId:null,checkedHash:null,
          evidence:[],detailLayoutProposal:{briefId:id,indices:[0,1],mode:'align-left'}}};
      return route.fulfill({json:suggestedLayout});
    }
    if(body.detailLayout){
      const layout=body.detailLayout;
      assert.deepEqual(layout,{indices:[0,1],mode:'align-left'});
      assert.equal(body.briefId,id);
      if(suggestedLayout)assert.equal(body.layoutProposalId,suggestedLayout.id);
      assert.equal(body.documentRevision,state().revision);
      return route.fulfill({json:{kind:'detail-layout',layout,modules:layout.indices.map(index=>{
        const {assetId,assetSha256,versionId}=detail.modules[index].image;return {index,assetId,assetSha256,versionId};
      })}});
    }
    posts.push(body);
    const change = currentReceipt.review?.layerChange;
    return route.fulfill({json:change ? {kind:'layer',change} : detail});
  });
  try {
    await image('b').click();await target('b');await canvasSaved();
    await input().fill('已有草稿，排版时保留');
    await fixtureSettled(()=>state().conversationDraft?.text==='已有草稿，排版时保留');await saved();
    await opener();await closed.waitFor();await plan().waitFor();
    await followUp.fill('还在编辑的 Sol 草稿');
    assert.equal(await page.getByRole('button',{name:'生成海报简报',exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'修改这张图',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'确认生成这 2 张图',exact:true}).count(),0);
    assert.equal(await downloadButton.count(),0);
    await canvasSaved();
    const {writes:startWrites,revision:startRevision}=state();
    await plan().click();await notice.waitFor();
    assert.deepEqual(posts,[{action:'prepare-canvas',briefId:id,target:source,documentRevision:startRevision,contextRevision:0}]);
    assert.equal(state().writes,startWrites+1);
    assert.equal(state().shapes.filter(value=>value.id.startsWith(frameId)).length,5);
    assert.equal(shape(imageId).meta.novartVersionId,detail.modules[1].image.versionId);
    assert.equal(await image('b').getAttribute('data-selected'),'true');
    assert.equal(await followUp.inputValue(),'还在编辑的 Sol 草稿');
    assert.equal(await page.locator('textarea[aria-label="对话设计需求"]').inputValue(),'已有草稿，排版时保留');

    const otherImages=[shape('shape:target-a'),shape('shape:target-b')];
    await page.getByText('调整多个模块的排版',{exact:true}).click();
    const group=page.getByRole('group',{name:'选择一起移动的模块'});
    await group.getByLabel('第 1 屏 · 商品外观').check();
    assert.equal(await group.getByRole('button').isDisabled(),true);
    await group.getByLabel('第 2 屏 · 商品使用场景').check();
    await group.getByRole('button',{name:'确认左对齐第 1、2 屏'}).click();
    await page.getByText('这些模块已经符合所选排版。',{exact:true}).waitFor();
    assert.equal(state().writes,startWrites+1);
    agentAvailable=true;
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await group.getByLabel('希望改善什么（选填）').fill('让两屏的左边距一致');
    await group.getByRole('button',{name:'请 Sol 为所选模块提议排版'}).click();
    const suggestion=page.getByRole('region',{name:'所选模块的排版方案'});
    if(process.env.NOVART_DETAIL_PROPOSAL_SCREENSHOT){
      await suggestion.scrollIntoViewIfNeeded();
      await page.screenshot({path:process.env.NOVART_DETAIL_PROPOSAL_SCREENSHOT});
    }
    await suggestion.getByRole('button',{name:'确认左对齐所选模块'}).click();
    await page.getByText('这些模块已经符合所选排版。',{exact:true}).waitFor();
    assert.equal(state().writes,startWrites+1);
    assert.equal(await followUp.inputValue(),'还在编辑的 Sol 草稿');
    suggestedLayout=null;agentAvailable=false;
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await closed.waitFor();
    const initialDownload=await downloadDetailPage();
    await page.getByRole('button',{name:'适合画布',exact:true}).click();
    const title=page.locator(`[data-owned-id="${titleId}"]`);
    await title.dblclick();
    const text=page.getByRole('textbox',{name:'编辑画布文字',exact:true});
    await text.fill('设计师已修订标题');await text.press('Escape');
    await fixtureSettled(()=>shape(titleId)?.props.text==='设计师已修订标题');
    const firstImage=page.locator(`[data-owned-id="${firstImageId}"]`);
    await firstImage.click();await firstImage.and(page.locator('[data-selected="true"]')).waitFor();
    await page.getByRole('button',{name:'更多图片操作',exact:true}).click();
    const [chooser]=await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('menuitem',{name:'替换图片',exact:true}).click(),
    ]);
    const replacement=await page.request.get(new URL(detail.modules[0].image.url,page.url()).href);
    assert.equal(replacement.ok(),true);
    await chooser.setFiles({name:'designer-replacement.png',mimeType:'image/png',buffer:await replacement.body()});
    await fixtureSettled(()=>shape(firstImageId)?.meta.novartAssetId==='fixture-asset');
    const x=shape(imageId).x, moduleImage=page.locator(`[data-owned-id="${imageId}"]`);
    await moduleImage.click();await moduleImage.and(page.locator('[data-selected="true"]')).waitFor();
    await surface.focus();await page.keyboard.press('ArrowRight');
    await fixtureSettled(()=>shape(imageId)?.x===x+1);
    const editedDownload=await downloadDetailPage();
    assert.notDeepEqual(editedDownload,initialDownload);

    await reopenDetail();await editSecondTitle.waitFor();
    await page.getByText('设计师已修订标题',{exact:true}).waitFor();
    assert.equal(shape(imageId).x,x+1);
    assert.equal(await plan().count(),0);
    await editSecondTitle.click();await text.waitFor();
    assert.equal(await text.inputValue(),titles[1]);
    await text.fill('第二屏新标题');await text.press('Escape');
    await fixtureSettled(()=>shape(frameId+'_title_1')?.props.text==='第二屏新标题');await canvasSaved();
    await reopenDetail();await editSecondTitle.click();await text.waitFor();
    assert.equal(await text.inputValue(),'第二屏新标题');await text.press('Escape');
    assert.equal(shape(titleId).props.text,'设计师已修订标题');
    assert.equal(state().shapes.filter(value=>value.id.startsWith(frameId)).length,5);
    assert.equal(posts.length,1);assert.equal(state().conversationPosts.length,0);

    await moduleImage.click();await moduleImage.and(page.locator('[data-selected="true"]')).waitFor();
    await surface.focus();await page.keyboard.press('Delete');
    await fixtureSettled(()=>!shape(imageId));await canvasSaved();
    await page.reload();await ready();await opener();
    await exportBlocked('缺少第 2 个模块图片').waitFor();
    assert.equal(await downloadButton.isDisabled(),true);
    currentReceipt={...receipt,sessionStopped:true};
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await repair().and(page.locator(':disabled')).waitFor();
    currentReceipt=receipt;
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await repair().and(page.locator(':enabled')).waitFor();
    const retained=state().shapes.map(({index,...item})=>item);
    const {writes:beforeRepair,revision:repairRevision}=state();
    await repair().click();await notice.waitFor();await canvasSaved();
    assert.equal(state().writes,beforeRepair+1);
    assert.deepEqual(state().shapes.filter(item=>item.id!==imageId).map(({index,...item})=>item),retained);
    assert.equal(shape(firstImageId).meta.novartAssetId,'fixture-asset');
    assert.equal(shape(titleId).props.text,'设计师已修订标题');
    assert.equal(shape(imageId).meta.novartVersionId,detail.modules[1].image.versionId);
    assert.equal(shape(imageId).meta.novartAssetSha256,detail.modules[1].image.assetSha256);
    assert.deepEqual(posts[1],{...posts[0],documentRevision:repairRevision});
    assert.equal(shape(frameId+'_title_1').props.text,'第二屏新标题');
    const repairedDownload=await downloadDetailPage();
    await reopenDetail();
    assert.deepEqual(await downloadDetailPage(),repairedDownload);
    check('sol-detail-repairs-only-missing-module-from-its-archive-and-reopens-the-same-png');

    const restoredX=shape(imageId).x;
    // Dragging across the border detaches the object. Load the saved geometry
    // of an attached object to exercise the PNG renderer's actual clip.
    await placeFixtureModuleAtX(imageId,restoredX+30);await reopenDetail();
    assert.notDeepEqual(await downloadDetailPage(),repairedDownload);
    await placeFixtureModuleAtX(imageId,shape(frameId).x+shape(frameId).props.w);await reopenDetail();
    await exportBlocked('第 2 个模块图片在详情页画框外').waitFor();
    assert.equal(await downloadButton.isDisabled(),true);
    assert.equal(await repair().count(),0);
    await placeFixtureModuleAtX(imageId,restoredX);await reopenDetail();
    check('sol-detail-png-permits-partial-crop-and-blocks-a-completely-clipped-module');

    const {writes:completeWrites}=state();
    assert.equal(await plan().count(),0);
    mayLayout=false;currentReceipt=receipt;
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await editSecondTitle.waitFor({state:'hidden'});
    assert.deepEqual(await downloadDetailPage(),repairedDownload);
    assert.deepEqual([shape('shape:target-a'),shape('shape:target-b')],otherImages);
    assert.equal(state().writes,completeWrites);
    assert.equal(state().conversationPosts.length,0);
    currentReceipt={...receipt,withdrawnAt:now};
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await downloadButton.waitFor({state:'hidden'});
    check('sol-receipt-exports-only-its-edited-detail-frame-after-reload-without-model-access');
    assert.equal(posts.length,2);
    await page.getByRole('button',{name:'适合画布',exact:true}).click();
    await moduleImage.click();
    await moduleImage.and(page.locator('[data-selected="true"]')).waitFor();
    await followUp.fill('');
    await canvasSaved();
    const frame = shape(frameId);
    const original = structuredClone(shape(imageId));
    const sibling = structuredClone(shape(firstImageId));
    const currentTarget = {shapeId:imageId,assetSha256:original.meta.novartAssetSha256};
    const revision = state().revision;
    currentReceipt = {...receipt,id:'spb_'+'9'.repeat(64),target:currentTarget,documentRevision:revision,
      design:undefined,deliveries:undefined,planningRecord:{...receipt.planningRecord,skill:'targeted-revision/v1'},
      review:{recommendation:'将独立配图放在画框右侧',evidence:[],editInstruction:null,versionId:null,checkedHash:null,
        layerChange:{kind:'frame-layout',left:.55,top:.2,width:.4}}};
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await page.getByRole('button',{name:'确认按画框排版 · 左距 55% · 顶距 20% · 宽 40%',exact:true}).click();
    await page.getByText('图层修改已保存。',{exact:true}).waitFor();
    await canvasSaved();
    assert.deepEqual(posts[2],{action:'prepare-canvas',briefId:currentReceipt.id,target:currentTarget,
      documentRevision:revision,contextRevision:0});
    for (const [change,label] of [
      [{kind:'module-title-align',value:'right'},'确认将模块标题右对齐'],
      [{kind:'module-title-text',value:'面料与尺寸'},'确认将模块标题改为「面料与尺寸」'],
    ]) {
      currentReceipt = {...currentReceipt,documentRevision:state().revision,
        review:{...currentReceipt.review,layerChange:change}};
      await page.getByRole('button',{name:'刷新记录',exact:true}).click();
      await page.getByRole('button',{name:label,exact:true}).click();
      await fixtureSettled(()=>change.kind==='module-title-text' ? shape(frameId+'_title_1').props.text===change.value :
        shape(frameId+'_title_1').props.textAlign===change.value);
      await canvasSaved();
    }
    const beforeBatch = state().writes;
    const change = {kind:'batch',changes:[
      {kind:'module-title-letter-spacing',value:3},
      {kind:'module-title-color',value:'#224466'},
      {kind:'module-title-weight',value:'bold'},
    ]};
    currentReceipt = {...currentReceipt,documentRevision:state().revision,review:{...currentReceipt.review,layerChange:change}};
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await page.getByRole('button',{name:'确认应用这 3 项画布修改',exact:true}).click();
    await fixtureSettled(()=>shape(frameId+'_title_1')?.props.letterSpacing===3);
    await canvasSaved();
    assert.equal(state().writes,beforeBatch+1);
    await page.reload();await ready();await canvasSaved();
    assert.equal(shape(frameId+'_title_1').props.letterSpacing,3);
    assert.equal(shape(frameId+'_title_1').props.fontWeight,'bold');
    const moved = shape(imageId);
    assert.equal(moved.x, frame.x + .55 * frame.props.w);
    assert.equal(moved.y, frame.y + .2 * frame.props.h);
    assert.equal(moved.props.w, .4 * frame.props.w);
    assert.equal(moved.props.h, moved.props.w * original.props.h / original.props.w);
    assert.deepEqual(moved.meta, original.meta);
    assert.deepEqual(shape(firstImageId), sibling);
    assert.equal(state().conversationPosts.length,0);
    assert.equal(shape(frameId+'_title_1').props.text,'面料与尺寸');
    if(process.env.NOVART_DETAIL_EXPORT_FILE){
      currentReceipt=receipt;mayLayout=true;
      await opener();
      fs.writeFileSync(process.env.NOVART_DETAIL_EXPORT_FILE,await downloadDetailPage());
    }
    check('sol-closed-detail-layout-saves-editable-archives-without-changing-selection');
  } finally {
    await page.unroute(endpoint);
  }
}

async function checkClosedLayerChange({page,fixture,check,fixtureSettled,state,seed,ready,opener,image,target}){
  await seed(true);await page.reload();await image('a').waitFor();await ready();
  await page.getByTestId('owned-editor').and(page.locator('[data-save-state="saved"]')).waitFor();
  const shape=id=>state().shapes.find(value=>value.id==='shape:target-'+id);
  const source={shapeId:shape('a').id,assetSha256:shape('a').meta.novartAssetSha256};
  const {revision,writes}=state(), untouched=structuredClone(shape('b'));
  const id='spb_'+'f'.repeat(64);
  const change={kind:'opacity',value:0.6};
  const receipt={id,mutationId:crypto.randomUUID(),product:'设为半透明的参考图',brand:'品牌',
    createdAt:new Date().toISOString(),target:source,contextRevision:0,documentRevision:revision,
    status:'SUCCEEDED',error:null,result:null,goalStatus:'delivered',
    conversation:{message:'仅降低当前图层的不透明度',audience:'',question:null,resumed:false,reusedDirection:false},
    planningRecord:{skill:'targeted-revision/v1',planner:'dsh',parentId:null,lastSequence:null,toolReads:[]},
    review:{recommendation:'让参考图略透明',evidence:[],editInstruction:null,versionId:null,checkedHash:null,layerChange:change}};
  const endpoint=`**/api/workspaces/${fixture.workspaceId}/projects/${fixture.projectId}/sol-poster-brief`;
  const posts=[];
  let stopped=false;
  await page.route(endpoint,route=>{
    const req=route.request();
    if(req.method()==='GET')return route.fulfill({headers:{'X-Sol-Pilot':'0','X-Sol-Agent':'0','X-Sol-Appearance':'0',
      'X-Sol-Conversation':'1','X-Sol-Layer-Edit':'0'},json:[{...receipt,sessionStopped:stopped}]});
    const body=req.postDataJSON();
    posts.push(body);
    if(body.documentRevision!==receipt.documentRevision || stopped)return route.fulfill({status:409,json:{error:'画布或作品已变化。'}});
    return route.fulfill({json:{kind:'layer',change}});
  });
  const confirm=page.getByRole('button',{name:'确认设置不透明度 60%',exact:true});
  try {
    await image('a').click();await target('a');await opener();
    await page.getByText('文字规划尚未启用，可以查看已有方案。',{exact:true}).waitFor();
    await confirm.click();
    await page.getByText('图层修改已保存。',{exact:true}).waitFor();
    assert.deepEqual(posts,[{action:'prepare-canvas',briefId:id,target:source,documentRevision:revision,contextRevision:0}]);
    await fixtureSettled(()=>shape('a').opacity===0.6);
    assert.equal(state().writes,writes+1);
    assert.deepEqual(shape('b'),untouched);
    assert.equal(state().conversationPosts.length,0);

    await page.reload();await image('a').waitFor();await ready();
    assert.equal(await image('a').evaluate(element=>getComputedStyle(element).opacity),'0.6');
    await opener();await confirm.waitFor();
    stopped=true;
    await page.getByRole('button',{name:'刷新记录',exact:true}).click();
    await confirm.and(page.locator(':disabled')).waitFor();
    assert.equal(posts.length,1);
    assert.equal(state().writes,writes+1);
    check('sol-closed-layer-change-saves-and-reopens-the-same-shape');
  } finally {
    await page.unroute(endpoint);
  }
}
