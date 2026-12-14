'use strict';
const assert = require('node:assert/strict');

exports.run = async ({page, fixture, state, seed, ready, image, check}) => {
  await seed(true);
  const shapeHash = id => state().shapes.find(item => item.id === 'shape:target-' + id).meta.novartAssetSha256;
  const source = {shapeId:'shape:target-a',assetId:'target-a',sha256:shapeHash('a'),width:192,height:128,versionId:null,requestId:null};
  const target = {shapeId:source.shapeId,assetSha256:source.sha256};
  const requestId='sgr_'+'e'.repeat(32), versionId='rejected-version', outputSha256=shapeHash('b');
  const resumeBriefId='spb_'+'1'.repeat(64);
  const originBriefId='spb_'+'f'.repeat(64), now=new Date().toISOString();
  const reason='只改墙色，桌面被改暖。请保留桌面原色。';
  const task={requestId,mutationId:crypto.randomUUID(),projectId:fixture.projectId,generationId:'returned-edit',
    mode:'modify',status:'SUCCEEDED',progress:null,expiresAt:now,archiveExpiresAt:null,archiveProcessingExpiresAt:null,
    displayText:'只改墙色',resultState:'READY',results:[{versionId,assetId:'target-b',assetSha256:outputSha256,
      width:192,height:128,mimeType:'image/png',url:'/api/workspaces/'+fixture.workspaceId+'/assets/target-b/raw'}],error:null,archiveError:null,canRetryArchive:false};
  const brief={id:originBriefId,mutationId:crypto.randomUUID(),product:'横稿',brand:'测试品牌',createdAt:now,
    status:'SUCCEEDED',error:null,target,contextRevision:0,documentRevision:1,result:null,editRequestId:requestId};
  let receipt={requestId,versionId,outputSha256,source,decision:'NEEDS_CHANGES',reason:null,revision:1,originBriefId,resumeBriefId,resumeStyleAssetId:'target-c'};
  const writes=[], posts=[];
  let followup;
  const genRoute=url=>url.pathname==='/studio/generation';
  await page.route(genRoute,route=>route.request().method()==='GET'?route.fulfill({json:new URL(route.request().url()).searchParams.has('requestId')?task:{requests:[task]}}):route.fallback());
  await page.route('**/edit-review/*',route=>{
    if(route.request().method()==='PUT'){
      const input=route.request().postDataJSON(); writes.push(input);
      receipt={...receipt,reason:input.reason,decision:input.decision,revision:receipt.revision+1};
    }
    return route.fulfill({json:receipt});
  });
  const available={limit:4,used:0,remaining:4,state:'available'};
  await page.route('**/sol-poster-brief',route=>{
    if(route.request().method()==='GET')return route.fulfill({headers:{'X-Sol-Conversation':'1','X-Sol-Pilot':'1','X-Sol-Agent':'1',
      'X-Sol-Pilot-Budget':JSON.stringify({text:available,generate:available,edit:available,vision:available})},json:[followup,{...brief,id:'spb_'+'2'.repeat(64),editRequestId:undefined}].filter(Boolean)});
    const request=route.request().postDataJSON();posts.push(request);
    followup={...brief,id:'spb_'+'9'.repeat(64),product:'返工方案夹具',editRequestId:undefined,
      mutationId:request.mutationId,reworkReview:request.reworkReview};
    return route.fulfill({json:followup});});
  const review=page.getByRole('region',{name:'修改前后核对'});
  const button=name=>page.getByRole('button',{name,exact:true});
  async function openReview(){
    await page.reload();await image('b').waitFor();await ready();
    await button('任务记录').click();await review.getByText('核对修改前后',{exact:true}).click();
    await review.getByText('人工核对：需要返工',{exact:true}).waitFor();
  }
  try{
    await openReview();
    const note=review.getByRole('textbox',{name:'返工原因'});
    await note.waitFor({timeout:3500});
    assert.equal(await review.getByRole('button',{name:'保存返工原因'}).isDisabled(),true);
    await note.fill(reason);await review.getByRole('button',{name:'保存返工原因'}).click();
    await review.getByRole('paragraph').filter({hasText:reason}).waitFor();
    await openReview();await review.getByRole('paragraph').filter({hasText:reason}).waitFor();
    assert.equal(writes.length,1);assert.equal(writes[0].sourceAssetId,'target-a');assert.equal(writes[0].sourceVersionId,null);
    assert.equal(writes[0].reason,reason);assert.equal(writes[0].revision,1);
    assert.equal(posts.length,0);check('saved-rework-reason-survives-reopen-on-legacy-rejected-edit');
    // Another reviewer accepts before the open dialog hands off the stale rejection.
    receipt={...receipt,decision:'ACCEPTED',reason:null,revision:3};
    await review.getByRole('button',{name:'从原稿继续返工'}).click();
    await review.getByRole('alert').filter({hasText:'退稿记录或底图已变化'}).waitFor();
    assert.equal(await page.getByRole('region',{name:'返工交接'}).count(),0);assert.equal(posts.length,0);
    receipt={...receipt,decision:'NEEDS_CHANGES',reason,revision:4};
    await openReview();
    check('stale-rejection-cannot-start-a-rework-handoff-after-acceptance');
    const beforeHandoff=state();
    await review.getByRole('button',{name:'从原稿继续返工'}).click();
    const panel=page.getByRole('region',{name:'返工交接'});
    await panel.getByText('返工原因 · '+reason,{exact:true}).waitFor();
    const prepare=page.locator('[data-sol-brief-panel] .sol-thread').getByRole('button',{name:'请 Sol 准备返工方案',exact:true});
    assert.equal(posts.length,0);await image('b').click();
    assert.equal(await prepare.isDisabled(),true);
    await image('a').click();await prepare.click();
    const linkText='返工来源 · 退回稿 '+versionId+' · 核对修订 4';
    await page.getByText(linkText,{exact:true}).waitFor({timeout:8000}).catch(async error=>{
      const notices=await page.locator('[data-sol-brief-panel] [role=alert]').allTextContents();
      throw new Error('Rework handoff failed ('+posts.length+' requests): '+notices.join(' | '),{cause:error});
    });
    assert.equal(state().writes,beforeHandoff.writes,'locating the original must not save the camera');
    assert.equal(posts[0].documentRevision,beforeHandoff.revision);
    assert.equal(posts.length,1);assert.deepEqual(posts[0].target,target);assert.equal(posts[0].conversation.parentId,resumeBriefId);
    assert.equal(posts[0].styleAssetId,'target-c');assert.equal(posts[0].conversation.access,'prepare-edit');assert.equal(posts[0].conversation.message,reason);
    assert.deepEqual(posts[0].reworkReview,{requestId,versionId,outputSha256,revision:4});
    await page.reload();await ready();await page.getByRole('button',{name:/^工作方式/}).click();await page.getByRole('button',{name:/^设计方案/}).click();
    await page.getByText(linkText,{exact:true}).waitFor();await button('打开退回稿和原稿对照').click();
    await review.getByText('核对修改前后',{exact:true}).click();await review.getByRole('paragraph').filter({hasText:reason}).waitFor();
    assert.equal(posts.length,1);
    check('rework-handoff-pins-actual-source-and-parent-without-automatic-model-submission');
  } finally {
    await page.unroute(genRoute);await page.unroute('**/edit-review/*');await page.unroute('**/sol-poster-brief');
  }
};
