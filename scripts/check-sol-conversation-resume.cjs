'use strict';
// Real Sol editor and loopback persistence. No provider or external account.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

exports.run = async ({ context, origin, fixture, material, contracts, check }) => {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const { projectId, workspaceId, userId } = fixture;
  const mutationId = crypto.randomUUID(), expiresAt = '2099-01-01T00:00:00.000Z';
  const text = '生成一张静物图片。\n保留右侧光影。';
  const reason = '图片服务请求失败，具体原因尚未确认。系统不会自动重新生成。';
  const row = error => {
    const status = error ? 'FAILED' : 'SUCCEEDED';
    const { assetId, assetSha256, url, mimeType, width, height } = material;
    const generation = contracts.StudioGenerationView.parse({
      projectId, mutationId, mode:'generate', requestId:'resume-image', generationId:'resume-result',
      status, error, progress:null, expiresAt, displayText:text, archiveExpiresAt:null, archiveProcessingExpiresAt:null,
      resultState:error ? 'NOT_REQUESTED' : 'READY', canRetryArchive:false, archiveError:null,
      results:error ? [] : [{versionId:'resume-version', assetId, assetSha256, url, mimeType, width, height}],
    });
    return contracts.StudioConversationMessage.parse({
      messageId:'resume-message', projectId, mutationId, text, references:[], status, intent:null,
      generation, error, clarification:null, createdAt:new Date().toISOString(), expiresAt,
    });
  };
  let messages = [], waitForHistory;
  const mode = name => page.getByRole('button',{name:'工作方式 · ' + name, exact:true});
  const resume = page.getByRole('button',{name:'查看原图对话', exact:true});
  const open = async () => {
    await page.goto(origin + '/studio-editor');
    await page.locator('[data-testid=owned-editor][data-save-state=saved]').waitFor();
    await page.locator('[data-conversation-ready=true]').waitFor({state:'attached'});
  };
  const scope = JSON.stringify([workspaceId,projectId,userId]);
  const key = 'deepflare:sol-mode:v1:' + scope;
  await page.route(url => url.origin === origin && url.pathname.endsWith('/studio-conversation'), async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    await waitForHistory;
    return route.fulfill({json:{messages,nextCursor:null,draft:null}});
  });
  await page.route(url => url.origin === origin && url.searchParams.has('canvasTask'), route =>
    route.fulfill({body:'null',contentType:'application/json',headers:{'X-Sol-Canvas-Submit':'paused'}}));
  try {
    await open();
    await page.getByText(/暂未开放画布任务/).waitFor();
    assert.equal(await mode('画布设计').isVisible(),true);
    assert.equal(await resume.count(),0);
    check('blank-project-keeps-canvas');
    messages = [row(reason)];
    await open();
    await mode('对话改图').waitFor();
    const alert = page.locator('[data-task-id=resume-image]:visible [role=alert]');
    assert.match(await alert.innerText(), /需求已保留。图片服务请求失败，具体原因尚未确认/);
    await page.getByRole('button',{name:'重新编辑',exact:true}).click();
    const input = page.getByRole('textbox',{name:'对话设计需求',exact:true});
    assert.equal(await input.inputValue(), text);
    await input.fill('');
    await page.locator('[data-testid=conversation-draft-status][data-saved=true]').waitFor({state:'attached'});
    check('failed-project-restores-original-text-without-resend');
    await mode('对话改图').click();
    await page.getByRole('button',{name:/^画布设计/}).click();
    await open();
    await resume.waitFor();
    assert.equal(await mode('画布设计').isVisible(),true);
    await resume.click(); await mode('对话改图').waitFor();
    await open(); await mode('对话改图').waitFor();
    check('explicit-mode-and-resume-link-persist-across-reload');
    await page.evaluate(({key,scope}) => {
      sessionStorage.removeItem(key);
      sessionStorage.setItem('deepflare:sol-mode:v1:' + JSON.stringify([...JSON.parse(scope).slice(0,2),'other']), 'objects');
    },{key,scope});
    let release;
    waitForHistory = new Promise(resolve => { release = resolve; });
    try {
      await page.goto(origin + '/studio-editor');
      await page.getByText(/暂未开放画布任务/).waitFor();
      await mode('画布设计').click();
      await page.getByRole('button',{name:/^仅讨论/}).click();
    } finally { release(); }
    await page.locator('[data-conversation-ready=true]').waitFor({state:'attached'});
    assert.equal(await mode('仅讨论').isVisible(),true);
    check('late-thread-cannot-interrupt-selected-mode');
    const journal = 'sol.canvas.sent.v1:' + JSON.stringify([userId,workspaceId,projectId]);
    await page.evaluate(({journal,mutationId}) => sessionStorage.setItem(journal,mutationId), {journal,mutationId});
    await open(); await page.getByText(/提交结果待核对/).waitFor();
    assert.equal(await mode('画布设计').isVisible(),true);
    check('pending-canvas-receipt-precedes-remembered-mode');
    await page.evaluate(keys => keys.forEach(k => sessionStorage.removeItem(k)), [journal,key]);
    messages = [row(null)];
    const images = page.locator('[data-testid=owned-canvas] [data-kind=image]');
    for (let i = 0; i < 3; i++) {
      await open(); await mode('对话改图').waitFor();
      await images.first().waitFor();
      await page.locator('[data-testid=owned-editor][data-save-state=saved]').waitFor();
      assert.equal(await images.count(),1);
    }
    check('archived-image-resumes-once-after-two-reloads-with-another-users-preference');
    await input.fill('只改背景，保留主体');
    await page.getByRole('button',{name:'继续改这张', exact:true}).click();
    await page.getByTestId('conversation-target').waitFor();
    await page.locator('[data-testid=conversation-draft-status][data-saved=true]').waitFor({state:'attached'});
    assert.equal(await input.inputValue(),'只改背景，保留主体');
    check('continue-edit-binds-the-archived-image-and-keeps-text-without-posting');
    await images.first().click(); await page.keyboard.press('Delete');
    await images.first().waitFor({state:'detached'});
    await page.locator('[data-testid=owned-editor][data-save-state=saved]').waitFor();
    await open(); await mode('对话改图').waitFor();
    await page.getByText('图片已生成并保存',{exact:true}).first().waitFor();
    assert.equal(await images.count(),0);
    check('manual-removal-is-not-undone-by-reopening-the-thread');
    messages = [{...row(reason), generation:null}];
    await open();
    await page.getByRole('button',{name:'重新编辑',exact:true}).click();
    assert.equal(await input.inputValue(),text);
    check('failed-intake-before-generation-also-restores-the-brief');
    assert.deepEqual(errors,[]);
  } finally { await page.close(); }
};
