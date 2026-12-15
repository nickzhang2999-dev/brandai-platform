/* Product workspace shell. The owned editor stays in persistent same-origin frames. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const clone = value => JSON.parse(JSON.stringify(value));
  const textLength = value => Array.from(value).length;
  const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const icon = name => { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', '#ns-icon-' + name); svg.setAttribute('aria-hidden', 'true'); svg.append(use); return svg; };
  const button = (text, cls, fn) => { const b = node('button', cls, text); b.type = 'button'; if (fn) b.addEventListener('click', fn); return b; };
  const storage = {get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }, set(key, value) { try { localStorage.setItem(key, value); return true; } catch (_) { return false; } }, remove(key) { try { localStorage.removeItem(key); } catch (_) {} }};
  const defaults = {revision: 0, profile: {nickname: '', density: 'comfortable', motion: 'system'}, brand: {name: '', colors: ['#8B77B5', '#171717', '#F5F3FA'], font: 'system', notes: ''}, favorites: []};
  const draftKey = 'novart-m24-state-draft', briefKey = 'novart-m24-home-brief';
  let savedState = clone(defaults), profileDraft = clone(defaults.profile), brandDraft = clone(defaults.brand), favoriteDraft = [];
  let metaLoaded = false, metaBusy = false, metaConflict = false, profileDirty = false, brandDirty = false, favoritesDirty = false, stateLoading = false;
  let metaUncertain = false, draftStorageFailed = false, savingGroup = '';
  const groupErrors = {profile: '', brand: '', favorites: ''};
  let projects = [], projectsLoaded = false, projectsBusy = false, projectsError = '', projectsRequest = null;
  let createBusy = false, homeComposing = false, recoveryRecord = null, recoveryWarning = '', activeId = '', lastWorkspaceId = '', route = {page: 'home'}, previousRoute = '/home', settingsOrigin = '/home', brandOrigin = '/resources';
  let favoriteFilter = false, resourceTab = 'images', resourceProject = '', resourceGeneration = 0, resourcesBusy = false, resourcesError = '', previewSource = '', toastTimer = 0;
  let brandResourceCursor = null, brandResourceItems = [], brandSearchTimer = 0, brandUploadOperation = null, brandUploadBusy = false, brandUploadPoll = 0, brandUploadWatch = 0;
  const frames = new Map(), assetCache = new Map(), pageScroll = new Map();
  const resourceRows = new Map(), workspaceOrigins = new Map();
  let previewFocus = null, libraryReturnFocus = null, pendingResourceScroll = null;
  const resourceViewKey = () => '/resources/' + resourceTab + '/' + resourceProject;
  const pageViewKey = () => route.page === 'resources' ? resourceViewKey() : routePath();
  // Returning is a one-shot convenience. A newer gesture always wins over an
  // outstanding list response, including keyboard navigation and scrollbar use.
  function cancelResourceReturn() { pendingResourceScroll = null; libraryReturnFocus = null; }
  const resourcePage = document.querySelector('section[data-page="resources"]');
  ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(type => {
    resourcePage.addEventListener(type, cancelResourceReturn, {capture: true, passive: true});
  });
  function cardFocus(element = document.activeElement) {
    const card = element?.closest('.ns-project-card,.ns-asset-card');
    if (!card) return null;
    return {container: card.parentElement.id, project: card.dataset.projectId, sha: card.dataset.assetSha256 || '', shape: card.dataset.shapeId || '', action: element.dataset.action, index: [...card.parentElement.children].indexOf(card)};
  }
  function restoreCardFocus(key, fallback = false) {
    if (!key) return;
    const container = $(key.container); if (!container || container.closest('[hidden]')) return;
    const cards = [...container.children];
    const card = cards.find(c => c.dataset.projectId === key.project && (c.dataset.assetSha256 || '') === key.sha && (c.dataset.shapeId || '') === key.shape);
    const target = card?.querySelector('[data-action="' + key.action + '"]') || (fallback && (cards[Math.min(key.index, cards.length - 1)]?.querySelector('[data-action="' + key.action + '"]') || $('ns-project-favorites')));
    target?.focus({preventScroll: true});
  }
  function restoreResourceScroll(scope) {
    if (route.page !== 'resources' || resourceTab !== 'images' || resourceProject !== scope) return;
    if (pendingResourceScroll?.key === resourceViewKey()) {
      document.querySelector('section[data-page="resources"]').scrollTop = pendingResourceScroll.top;
      pendingResourceScroll = null;
    }
    if (libraryReturnFocus) { restoreCardFocus(libraryReturnFocus); libraryReturnFocus = null; }
  }
  function updateWorkspaceReturn(entry) {
    const back = frameDocument(entry)?.doc.querySelector('#novart-bar .nv-back'); if (!back) return;
    const path = workspaceOrigins.get(entry.id)?.path || '/projects';
    const label = path === '/resources' ? '返回素材库' : path === '/home' ? '返回首页' : '返回项目库';
    back.href = '/studio#' + path; back.title = label + '，保留当前画布会话'; back.setAttribute('aria-label', label);
  }
  let resourceViewScope = null, previewRequest = 0;
  const recoveryKey = 'novart-m24-create-recovery';
  const uncertainCreateKey = 'novart-m24-create-uncertain';
  let createUncertain = false, uncertainListChecked = false;
  let focusReturnIntent = null, routeVersion = 0, recoveryCheck = null, recoveryDecisionBusy = false;
  const starters = [
    {number: '01 / POSTER', name: '一张清楚的海报', description: '把主体、标题和行动信息放到合适的位置。', prompt: '为一次活动设计一张海报。主题是【填写活动主题】，面向【填写目标人群】。请突出主视觉，建立清晰的标题和信息层级，预留时间、地点和报名方式的位置。'},
    {number: '02 / SOCIAL', name: '有系列感的封面', description: '一套能继续生长的视觉，而不是孤立的一张图。', prompt: '设计一组社交媒体封面，主题是【填写主题】。使用统一的版式、字体和配色，让每一期的标题容易替换；在统一中保留少量变化，适合手机浏览。'},
    {number: '03 / PRODUCT', name: '让产品成为主角', description: '突出真实产品，把背景和氛围控制得刚刚好。', prompt: '为【填写产品名称】设计一张产品展示图。保留真实产品的主体与比例，以【填写场景】为背景。让光线和配色服务于产品，预留简洁的卖点文字区域。'},
    {number: '04 / IDENTITY', name: '品牌的第一印象', description: '先梳理气质、受众和场景，再进入视觉。', prompt: '为【填写品牌名称】梳理视觉方向。品牌面向【填写受众】，希望传达【填写三种气质】。请规划适合的配色、字体和版式方向，并考虑封面、海报和社交媒体中的一致性。'},
    {number: '05 / PRESENTATION', name: '把内容讲明白', description: '给复杂信息留出呼吸，建立明确的阅读顺序。', prompt: '设计一页用于展示【填写内容】的视觉版式。主结论是【填写结论】。请使用明确的阅读顺序，减少无关装饰，给标题、核心数据和解释文字留出足够空间。'},
    {number: '06 / FREEFORM', name: '先抓住一种感觉', description: '用具体的场景、颜色和材质描述脑中的画面。', prompt: '我想探索一种视觉氛围：场景是【填写场景】，主要颜色是【填写颜色】，材质偏向【填写材质】，想传达【填写情绪】。请围绕这几个关键词组织主体与留白。'}
  ];

  async function api(url, payload) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, {signal: controller.signal, cache: 'no-store', ...(payload === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)})});
      let value; try { value = await response.json(); } catch (_) { throw new Error('工作台服务返回了无法读取的内容。'); }
      if (!response.ok) { const error = new Error(value.error || value.msg || '工作台服务暂不可读。'); error.status = response.status; error.result = value; throw error; }
      return value;
    } catch (error) {
      if (error.name === 'AbortError') { const timed = new Error(payload === undefined ? '读取超时，请稍后重试。' : '保存结果未确认，请先核对已保存内容。'); timed.uncertain = payload !== undefined; throw timed; }
      // A lost connection or unreadable response may arrive after a write landed.
      if (payload !== undefined && !Number.isInteger(error.status)) error.uncertain = true;
      if (error instanceof TypeError) error.message = payload === undefined ? '暂时无法连接工作台服务，请检查网络后重试。' : '连接中断，保存结果尚未确认。';
      throw error;
    }
    finally { clearTimeout(timer); }
  }
  function notify(message) { clearTimeout(toastTimer); $('ns-toast').textContent = message; $('ns-toast').hidden = false; toastTimer = setTimeout(() => { $('ns-toast').hidden = true; }, 4800); }
  function feedback(id, message, state = 'idle') { const target = $(id); target.textContent = message; target.dataset.state = state; }
  function empty(target, message, action, actionLabel, actionId) { const box = node('div', 'ns-empty'); box.append(icon('canvas'), node('p', '', message)); if (action) { const b = button(actionLabel || '重试', 'ns-secondary', action); if (actionId) b.id = actionId; box.append(b); } target.replaceChildren(box); }
  function dateText(value) { const d = new Date(value); if (!Number.isFinite(d.getTime())) return '更新时间未提供'; return d.toLocaleDateString('zh-CN', {month: '2-digit', day: '2-digit'}) + ' ' + d.toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false}); }
  const updated = p => new Date(p.updatedAt).getTime() || 0;
  const project = id => projects.find(p => p.projectId === id);
  const routePath = () => route.page === 'workspace' ? '/workspace/' + encodeURIComponent(route.projectId) : '/' + route.page;
  const studioURL = (id, panel) => '/studio?workspaceId=' + encodeURIComponent(window.__NOVART_PRODUCT__.workspaceId)
    + (panel === 'canvas' ? '&canvasProjectId=' + encodeURIComponent(id) : panel ? '&panel=' + encodeURIComponent(panel) : '') + '#/workspace/' + encodeURIComponent(id);
  function parseRoute() { const text = location.hash.slice(1) || '/home'; if (/^\/(home|projects|resources|brand|settings)$/.test(text)) return {page: text.slice(1)}; const match = text.match(/^\/workspace\/([^/]+)$/); if (match) { try { const id = decodeURIComponent(match[1]); if (/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return {page: 'workspace', projectId: id}; } catch (_) {} } return {page: 'home'}; }
  const navigationKey = 'novart-m24-navigation', navigationStateKey = 'novartM24Navigation';
  let navigationSession = '', navigationIndex = 0, navigationMax = 0, lastActivatedPath = '';
  const currentPath = () => location.hash.slice(1) || '/home';
  function navigationButtons() { $('ns-back').disabled = navigationIndex <= 0; $('ns-forward').disabled = navigationIndex >= navigationMax; }
  function rememberNavigation() { try { sessionStorage.setItem(navigationKey, JSON.stringify({session: navigationSession, maximum: navigationMax})); } catch (_) {} navigationButtons(); }
  function markNavigation(replace = true) {
    const previous = history.state && typeof history.state === 'object' ? history.state : {};
    const state = {...previous, [navigationStateKey]: {session: navigationSession, index: navigationIndex, route: currentPath()}};
    if (replace) history.replaceState(state, '', location.href);
    rememberNavigation();
  }
  function initializeNavigation() {
    let record = null; try { record = JSON.parse(sessionStorage.getItem(navigationKey) || 'null'); } catch (_) {}
    const marker = history.state?.[navigationStateKey];
    if (record && marker && typeof record.session === 'string' && marker.session === record.session && marker.route === currentPath() && Number.isInteger(marker.index) && marker.index >= 0 && Number.isInteger(record.maximum) && record.maximum >= marker.index) {
      navigationSession = record.session; navigationIndex = marker.index; navigationMax = record.maximum;
    } else { navigationSession = crypto.randomUUID(); navigationIndex = 0; navigationMax = 0; markNavigation(); }
    navigationButtons();
  }
  function go(path, preserveFormOrigins = false, canvasProjectId = '') {
    if (currentPath() === path) { activateRoute(); lastActivatedPath = path; return; }
    navigationIndex += 1; navigationMax = navigationIndex;
    const previous = history.state && typeof history.state === 'object' ? history.state : {};
    const address = new URL(location.href);
    if (canvasProjectId) address.searchParams.set('canvasProjectId', canvasProjectId);
    else address.searchParams.delete('canvasProjectId');
    history.pushState({...previous, [navigationStateKey]: {session: navigationSession, index: navigationIndex, route: path, formOrigins: preserveFormOrigins ? {settings: settingsOrigin, brand: brandOrigin} : null}}, '', address.pathname + address.search + '#' + path);
    rememberNavigation(); activateRoute(); lastActivatedPath = path;
  }
  function onNavigation() {
    const marker = history.state?.[navigationStateKey];
    if (marker && marker.session === navigationSession && marker.route === currentPath() && Number.isInteger(marker.index) && marker.index >= 0 && marker.index <= navigationMax) navigationIndex = marker.index;
    else { navigationSession = crypto.randomUUID(); navigationIndex = 0; navigationMax = 0; markNavigation(); }
    navigationButtons(); if (lastActivatedPath !== currentPath()) { activateRoute(); lastActivatedPath = currentPath(); }
  }
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest('a') : null;
    if (!anchor || anchor.hasAttribute('download') || anchor.target && anchor.target !== '_self') return;
    const url = new URL(anchor.href, location.href), path = url.hash.slice(1);
    if (url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search || !/^\/(home|projects|resources|brand|settings)$/.test(path) && !/^\/workspace\/[a-zA-Z0-9_-]{1,128}$/.test(path)) return;
    event.preventDefault();
    if (anchor.id === 'ns-current-workspace' && routePath() !== path) returnToOrigin(path);
    else if (anchor.id === 'ns-current-workspace') focusReturnIntent = null;
    else go(path);
  });
  function rememberPageScroll() { const section = document.querySelector('section[data-page="' + route.page + '"]'); if (section) pageScroll.set(pageViewKey(), section.scrollTop); }
  function frameDocument(entry) {
    try {
      const win = entry.frame.contentWindow, doc = entry.frame.contentDocument;
      if (!doc || win.location.origin !== location.origin || new URL(win.location.href).searchParams.get('projectId') !== entry.id) return null;
      return {win, doc};
    } catch (_) { return null; }
  }
  function inputSnapshot(entry, field) {
    const context = frameDocument(entry); if (!context) return null;
    const {win, doc} = context;
    if (field instanceof win.Element) field = field.closest('[data-testid="agent-message-input"]') || field;
    if (field instanceof win.Element && field.matches('[data-testid="agent-message-input"][contenteditable="true"]')) {
      if (!field.isConnected || field.ownerDocument !== doc) return null;
      const selection = win.getSelection();
      const inside = selection?.rangeCount && field.contains(selection.anchorNode) && field.contains(selection.focusNode);
      return {kind:'chat',field,doc,anchor:inside ? selection.anchorNode : null,anchorOffset:inside ? selection.anchorOffset : 0,
        focus:inside ? selection.focusNode : null,focusOffset:inside ? selection.focusOffset : 0,scrollTop:field.scrollTop};
    }
    if (!(field instanceof win.HTMLTextAreaElement) && !(field instanceof win.HTMLInputElement)) return null;
    if (!field.isConnected || field.ownerDocument !== doc || field.disabled || field.readOnly || typeof field.selectionStart !== 'number' || typeof field.selectionEnd !== 'number') return null;
    return {kind:'field',field,doc,start:field.selectionStart,end:field.selectionEnd,direction:field.selectionDirection || 'none'};
  }
  function trackWorkspaceInput(entry) {
    const context = frameDocument(entry); if (!context || entry.focusDocument === context.doc) return;
    entry.focusCleanup?.(); const {win, doc} = context; entry.focusDocument = doc;
    const track = event => {
      if (activeId !== entry.id || entry.slot.inert) return;
      if (event.type === 'pointerdown' && event.isTrusted && focusReturnIntent?.entry === entry) focusReturnIntent = null;
      if (event.type === 'pointerdown' && !inputSnapshot(entry, event.target)) { entry.liveInput = null; return; }
      const record = inputSnapshot(entry, doc.activeElement);
      if (record) entry.liveInput = record;
      else if (event.type === 'focusin') entry.liveInput = null;
    };
    const cleanup = () => {
      ['focusin', 'focusout', 'pointerdown', 'select', 'input', 'selectionchange'].forEach(type => doc.removeEventListener(type, track, true));
      win.removeEventListener('pagehide', cleanup); entry.focusDocument = null; entry.liveInput = null;
    };
    ['focusin', 'focusout', 'pointerdown', 'select', 'input', 'selectionchange'].forEach(type => doc.addEventListener(type, track, true));
    win.addEventListener('pagehide', cleanup, {once: true}); entry.focusCleanup = cleanup;
    track({type: 'initial'});
  }
  function rememberWorkspaceInput(entry) {
    if (!entry || !entry.ready || entry.slot.inert) return;
    const context = frameDocument(entry); if (!context) return;
    const current = inputSnapshot(entry, context.doc.activeElement);
    entry.returnInput = current || entry.liveInput || null;
  }
  function restoreWorkspaceInput(entry) {
    const intent = focusReturnIntent;
    if (!intent || intent.entry !== entry || !entry.ready) return;
    if (entry.pendingPanel || pendingPanels.has(entry.id)) { focusReturnIntent = null; return; }
    requestAnimationFrame(() => {
      if (focusReturnIntent !== intent) return; focusReturnIntent = null;
      if (frames.get(entry.id) !== entry || activeId !== entry.id || route.page !== 'workspace' || route.projectId !== entry.id || entry.slot.inert || entry.slot.dataset.active !== 'true' || entry.pendingPanel || pendingPanels.has(entry.id)) return;
      const context = frameDocument(entry), record = intent.record;
      if (!context || record.doc !== context.doc || !inputSnapshot(entry, record.field) || record.field.closest('[hidden],[inert]')) return;
      const rect = record.field.getBoundingClientRect(), style = context.win.getComputedStyle(record.field), frameStyle = getComputedStyle(entry.frame);
      if (rect.width < 1 || rect.height < 1 || style.display === 'none' || style.visibility !== 'visible' || frameStyle.display === 'none' || frameStyle.visibility !== 'visible') return;
      record.field.focus({preventScroll:true});
      if (record.kind === 'chat') {
        const selection = context.win.getSelection();
        if (record.anchor?.isConnected && record.focus?.isConnected && record.field.contains(record.anchor) && record.field.contains(record.focus)
          && record.anchorOffset <= (record.anchor.nodeType === 3 ? record.anchor.length : record.anchor.childNodes.length)
          && record.focusOffset <= (record.focus.nodeType === 3 ? record.focus.length : record.focus.childNodes.length)) {
          selection.setBaseAndExtent(record.anchor,record.anchorOffset,record.focus,record.focusOffset);
        }
        record.field.scrollTop = record.scrollTop;
      } else record.field.setSelectionRange(record.start,record.end,record.direction);
    });
  }
  function returnToOrigin(path) {
    focusReturnIntent = null;
    const match = path.match(/^\/workspace\/([^/]+)$/);
    if (match) {
      const entry = frames.get(decodeURIComponent(match[1]));
      if (entry?.returnInput) focusReturnIntent = {entry, record: entry.returnInput};
    }
    go(path, true);
  }
  function prefsToFrame(entry) { if (entry.ready) entry.frame.contentWindow.postMessage({type: 'nv-studio', action: 'preferences', projectId: entry.id, motion: profileDraft.motion}, location.origin); }
  function applyProfile() {
    document.body.dataset.density = profileDraft.density;
    document.body.dataset.motion = profileDraft.motion;
    const name = profileDraft.nickname.trim(), initial = Array.from(name)[0]?.toUpperCase() || '我';
    $('ns-settings-avatar').textContent = initial; $('ns-profile-label').textContent = name || '我的账号';
    $('ns-avatar').textContent = initial; $('ns-greeting').textContent = name ? '你好，' + name : '你好';
    frames.forEach(prefsToFrame);
  }
  function cacheFull(id, panel) {
    const url = studioURL(id, panel);
    const status = $('ns-workspace-status'); status.replaceChildren(node('div', '', '这个窗口已保留 3 张画布。为保留每份未保存的编辑，请在新标签继续这个项目。'));
    const link = node('a', 'ns-primary', '在新标签打开此项目'); link.href = url; link.target = '_blank'; link.rel = 'noopener'; link.dataset.testid = 'studio-cache-open-tab'; status.append(link, button('返回项目库', 'ns-secondary', () => go('/projects')));
  }
  function openProject(id, panel) {
    if (!id) return;
    focusReturnIntent = null;
    if (!frames.has(id) && frames.size >= 3) {
      if (panel) pendingPanels.set(id, panel);
      go('/workspace/' + encodeURIComponent(id));
      notify('已保留 3 张画布会话。点击页面中的新标签入口，继续第 4 个项目。');
      return;
    }
    if (panel) { const cached = frames.get(id); if (cached) cached.pendingPanel = panel; else pendingPanels.set(id, panel); }
    go('/workspace/' + encodeURIComponent(id), false, panel === 'canvas' ? id : '');
  }
  let libraryScope = 'active', archiveBusy = false, archiveTarget = null, renameBusy = false, renameTarget = null, renameComposing = false, renameReturn = null;
  const readOnlyBrand = () => window.__NOVART_PRODUCT__?.readOnly === true || window.__NOVART_PRODUCT__?.workspaces?.find(value => value.id === window.__NOVART_PRODUCT__?.workspaceId)?.role === 'VIEWER';
  const projectEvent = typeof BroadcastChannel === 'function' ? new BroadcastChannel('novart-project-library') : null;
  function addProjectActions(card, p, sidebar = false) {
    const details = node('details', 'pl-more'), summary = node('summary', '', '···');
    summary.dataset.action = 'more-project'; summary.setAttribute('aria-label', '更多操作：' + (p.projectName || '未命名项目'));
    details.addEventListener('toggle', () => { if (details.open) document.querySelectorAll('.pl-more[open]').forEach(other => { if (other !== details) other.open = false; }); });
    const menu = node('div', 'pl-more-menu'), action = button(p.archivedAt ? '恢复项目' : sidebar ? '删除项目' : '归档项目', '', () => { details.open = false; p.archivedAt ? changeArchive(p, false) : confirmArchive(p, sidebar); });
    action.dataset.action = p.archivedAt ? 'restore-project' : 'archive-project'; action.disabled = archiveBusy;
    if (!p.archivedAt) {
      const rename = button('修改名称', '', () => { details.open = false; openRename(p, summary); });
      rename.dataset.action = 'rename-project'; rename.disabled = renameBusy || archiveBusy || readOnlyBrand(); menu.append(rename);
    }
    action.disabled ||= readOnlyBrand() || renameBusy;
    menu.append(action); details.append(summary, menu); card.append(details);
  }
  function openRename(p, source) {
    if (renameBusy || archiveBusy || p.archivedAt || readOnlyBrand()) return;
    renameTarget = p.projectId; renameReturn = source; $('ns-rename-name').value = p.projectName || ''; $('ns-rename-status').textContent = '';
    $('ns-rename-dialog').showModal(); requestAnimationFrame(() => { $('ns-rename-name').focus(); $('ns-rename-name').select(); });
  }
  function renamedProject(p) {
    if (lastWorkspaceId === p.projectId) updateWorkspaceNav(p.projectId);
    const entry = frames.get(p.projectId);
    if (entry?.ready) entry.frame.contentWindow.postMessage({type:'nv-studio',action:'project-renamed',projectId:p.projectId,projectName:p.projectName},location.origin);
    if (route.page === 'workspace' && route.projectId === p.projectId) document.title = p.projectName + ' · DeepFlare';
  }
  $('ns-rename-name').addEventListener('compositionstart', () => { renameComposing = true; });
  $('ns-rename-name').addEventListener('compositionend', () => { renameComposing = false; });
  $('ns-rename-name').addEventListener('keydown', event => { if (event.key === 'Enter' && (event.isComposing || renameComposing || event.keyCode === 229)) event.preventDefault(); });
  $('ns-rename-form').addEventListener('submit', async event => {
    event.preventDefault(); if (renameBusy || renameComposing || !renameTarget || readOnlyBrand()) return;
    const name = $('ns-rename-name').value.trim(), current = project(renameTarget);
    if (!name || name.length > 200) { $('ns-rename-status').textContent = '请填写 1–200 字的项目名称。'; $('ns-rename-name').focus(); return; }
    if (!current || current.archivedAt) { $('ns-rename-status').textContent = '项目不存在或已归档，未修改名称。'; return; }
    if (name === current.projectName) { $('ns-rename-dialog').close(); return; }
    renameBusy = true; $('ns-rename-status').textContent = '正在保存名称…';
    ['ns-rename-name','ns-rename-close','ns-rename-cancel','ns-rename-submit'].forEach(id => { $(id).disabled = true; });
    try {
      const result = await api('/api/canva/project/updateProjectName', {projectId:current.projectId,projectName:name});
      if (result.code !== 0 || result.data?.projectId !== current.projectId || result.data?.projectName !== name) throw new Error(result.msg || '名称修改结果还没确认，请到项目库检查。');
      current.projectName = result.data.projectName; renamedProject(current); $('ns-rename-dialog').close(); renderProjects();
      projectEvent?.postMessage({projectId:current.projectId}); notify('项目名称已保存。');
    } catch (error) { $('ns-rename-status').textContent = error.message + (error.uncertain ? ' 当前输入仍保留，请先刷新项目库核对名称。' : ''); }
    finally { renameBusy = false; ['ns-rename-name','ns-rename-close','ns-rename-cancel','ns-rename-submit'].forEach(id => { $(id).disabled = false; }); if (lastWorkspaceId) updateWorkspaceNav(lastWorkspaceId); }
  });
  ['ns-rename-close','ns-rename-cancel'].forEach(id => $(id).addEventListener('click', () => { if (!renameBusy) $('ns-rename-dialog').close(); }));
  $('ns-rename-dialog').addEventListener('cancel', event => { if (renameBusy || renameComposing) event.preventDefault(); });
  $('ns-rename-dialog').addEventListener('close', () => { renameTarget = null; renameComposing = false; if (renameReturn?.isConnected) renameReturn.focus({preventScroll:true}); else $('ns-current-project-actions').querySelector('summary')?.focus({preventScroll:true}); });
  function showArchivedProject(id) {
    const p = project(id); if (!p) return;
    frames.forEach(entry => showFrame(entry, false));
    activeId = ''; $('ns-current-workspace').hidden = lastWorkspaceId === id;
    const panel = node('div', 'pl-archive-view'); panel.dataset.testid = 'archived-project-view';
    panel.append(node('span', 'pl-archive-label', '已归档'), node('h2', '', p.projectName || '未命名项目'), node('p', '', '画布、需求和素材仍在。恢复项目后，就能从这里继续创作。'));
    const actions = node('div', 'pl-archive-actions'), restore = button('恢复并继续创作', 'ns-primary', () => changeArchive(p, false, true)); restore.disabled = archiveBusy; restore.dataset.testid = 'restore-and-open';
    actions.append(restore, button('查看项目素材', 'ns-secondary', () => { resourceProject = id; resourceTab = 'images'; go('/resources'); }));
    panel.append(actions, button('返回项目库', 'ns-text-button pl-back', () => { libraryScope = 'archived'; go('/projects'); }));
    $('ns-workspace-status').replaceChildren(panel);
  }
  async function prepareArchive(p) {
    const entry = frames.get(p.projectId);
    let savedRevision;
    if (entry) {
      const ctx = frameDocument(entry);
      if (!entry.ready || !ctx?.win || !ctx.doc.querySelector('[data-testid="owned-editor"]')) throw new Error('画布还在加载，请稍后再归档。');
      const requestId = crypto.randomUUID();
      savedRevision = await new Promise((resolve, reject) => {
        let timer;
        const finish = (error, value) => { clearTimeout(timer); window.removeEventListener('message', receipt); error ? reject(error) : resolve(value); };
        const receipt = event => {
          const data = event.data;
          if (event.origin !== location.origin || event.source !== ctx.win || data?.type !== 'nv-studio' || data.action !== 'confirm-save-result' || data.projectId !== p.projectId || data.requestId !== requestId) return;
          if (data.status === 'saved' && Number.isInteger(data.revision) && data.revision >= 0) finish(null, data.revision);
          else finish(new Error(data.error || '画布尚未确认保存，请稍后重试。'));
        };
        window.addEventListener('message', receipt);
        timer = setTimeout(() => finish(new Error('画布保存确认超时，尚未归档。')), 25000);
        ctx.win.postMessage({type:'nv-studio',action:'confirm-save',projectId:p.projectId,requestId}, location.origin);
      });
    }
    const stored = await api('/api/canva/project/queryProject', {projectId:p.projectId});
    if (stored.code !== 0 || stored.data?.projectId !== p.projectId) throw new Error('项目暂不可读，请刷新后重试。');
    if (savedRevision !== undefined && stored.data.version !== 'novart-' + savedRevision) throw new Error('项目刚刚发生更新，尚未归档。请刷新后重试。');
    return stored.data.version;
  }
  function confirmArchive(p, sidebar = false) {
    if (archiveBusy) return;
    $('pl-confirm-title').textContent = sidebar ? '删除项目' : '归档项目';
    $('pl-confirm-submit').textContent = sidebar ? '确认删除' : '归档项目';
    $('pl-confirm-back').textContent = sidebar ? '取消' : '先不归档';
    $('pl-confirm-close').setAttribute('aria-label', sidebar ? '关闭删除确认' : '关闭归档确认');
    $('pl-confirm-description').textContent = sidebar ? '将从侧栏和使用中的项目列表移除。画布、需求和素材保留，可在项目库的“已归档”中恢复。' : '归档后从日常列表收起，画布、需求和素材都会保留。恢复后可以继续编辑。';
    archiveTarget = p; $('pl-confirm-name').textContent = p.projectName || '未命名项目'; $('pl-confirm-status').textContent = '';
    $('pl-confirm').showModal(); $('pl-confirm-back').focus();
  }
  async function changeArchive(p, archived, openAfter = false) {
    if (archiveBusy) return;
    archiveBusy = true; $('pl-confirm-submit').disabled = true; $('pl-confirm-back').disabled = true; $('pl-confirm-close').disabled = true;
    $('pl-confirm-status').textContent = archived ? '正在确认内容已保存…' : ''; renderProjects();
    try {
      const version = archived ? await prepareArchive(p) : p.version;
      const result = await api('/studio/project-archive', {projectId:p.projectId, archived, revision:p.archiveRevision || 0, projectVersion:version});
      const current = project(p.projectId); if (current) Object.assign(current, result);
      if ($('pl-confirm').open) $('pl-confirm').close();
      projectEvent?.postMessage({projectId:p.projectId});
      await loadProjects(true);
      notify(archived ? '项目已归档，内容完整保留。' : '项目已恢复，可以继续创作。');
      if (archived) { const undo = button('撤回', 'pl-undo', () => changeArchive(project(p.projectId), false)); undo.dataset.testid = 'undo-archive'; $('ns-toast').append(undo); clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('ns-toast').hidden = true; }, 8000); }
      if (route.page === 'workspace' && route.projectId === p.projectId) await ensureWorkspace(p.projectId);
      if (openAfter) openProject(p.projectId);
    } catch (error) {
      if (error.status === 409 || error.uncertain) await loadProjects(true);
      const message = error.uncertain ? '操作结果尚未确认，请刷新项目列表核对后再试。' : error.message;
      $('pl-confirm-status').textContent = message; if (!$('pl-confirm').open) notify(message);
    } finally {
      archiveBusy = false; $('pl-confirm-submit').disabled = false; $('pl-confirm-back').disabled = false; $('pl-confirm-close').disabled = false; renderProjects();
      if (route.page === 'workspace' && project(route.projectId)?.archivedAt) showArchivedProject(route.projectId);
    }
  }
  $('pl-confirm-submit').addEventListener('click', () => { if (archiveTarget) changeArchive(archiveTarget, true); });
  ['pl-confirm-back','pl-confirm-close'].forEach(id => $(id).addEventListener('click', () => { if (!archiveBusy) $('pl-confirm').close(); }));
  $('pl-confirm').addEventListener('cancel', event => { if (archiveBusy) event.preventDefault(); });
  ['active','archived'].forEach(scope => {
    const tab = $('pl-' + scope);
    tab.addEventListener('click', () => { libraryScope = scope; renderProjects(); tab.focus(); });
    tab.addEventListener('keydown', event => { if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) { event.preventDefault(); $('pl-' + (event.key === 'Home' ? 'active' : event.key === 'End' ? 'archived' : scope === 'active' ? 'archived' : 'active')).click(); } });
  });
  document.addEventListener('click', event => { document.querySelectorAll('.pl-more[open]').forEach(menu => { if (!menu.contains(event.target)) menu.open = false; }); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') document.querySelectorAll('.pl-more[open]').forEach(menu => { menu.open = false; menu.querySelector('summary').focus(); }); });
  async function refreshProjectLifecycle() {
    if (archiveBusy || renameBusy) return;
    await loadProjects(true);
    projects.forEach(renamedProject);
    if (route.page === 'workspace' && project(route.projectId)?.archivedAt) showArchivedProject(route.projectId);
  }
  projectEvent?.addEventListener('message', refreshProjectLifecycle);
  window.addEventListener('focus', refreshProjectLifecycle);
  const pendingPanels = new Map();
  function panelCommand(entry) {
    if (entry.pendingPanel && focusReturnIntent?.entry === entry) focusReturnIntent = null;
    if (!entry.ready || !entry.pendingPanel || activeId !== entry.id || route.page !== 'workspace' || route.projectId !== entry.id) return;
    // File pickers require a real user gesture. A project navigation can only
    // open the owned materials panel; the user selects a file with its button.
    const upload = entry.pendingPanel === 'upload';
    const panel = upload ? 'materials' : entry.pendingPanel;
    entry.frame.contentWindow.postMessage({type: 'nv-studio', action: 'open-panel', projectId: entry.id, panel}, location.origin);
    entry.pendingPanel = '';
    if (upload) notify('请在品牌素材面板点击「上传」，保存后可选择加入画布。');
  }
  function updateWorkspaceNav(id) {
    if (!id) return;
    lastWorkspaceId = id;
    const p = project(id), link = $('ns-current-workspace'), row = $('ns-current-project-row'), actions = $('ns-current-project-actions');
    row.hidden = !p || Boolean(p.archivedAt); link.hidden = row.hidden;
    link.href = '#/workspace/' + encodeURIComponent(id);
    $('ns-workspace-label').textContent = p?.projectName || '当前工作台';
    link.title = '返回 ' + (p?.projectName || '当前工作台') + '，保留编辑会话';
    const signature = JSON.stringify([id,p?.projectName,row.hidden,archiveBusy,renameBusy,readOnlyBrand()]);
    if (actions.dataset.signature !== signature) {
      const focused = actions.contains(document.activeElement);
      actions.dataset.signature = signature; actions.replaceChildren();
      if (!row.hidden) addProjectActions(actions, p, true);
      if (focused) actions.querySelector('summary')?.focus({preventScroll:true});
    }
  }
  function showFrame(entry, active) {
    entry.slot.dataset.active = String(active);
    entry.slot.style.visibility = active ? 'visible' : 'hidden';
    entry.slot.inert = !active;
    entry.frame.setAttribute('aria-hidden', String(!active));
    // A cached editor keeps unsent drafts but must release single-use consent while hidden.
    if (entry.ready && entry.reportedActive !== active) {
      entry.frame.contentWindow.postMessage({type: 'nv-studio', action: 'frame-active', projectId: entry.id, active}, location.origin);
      entry.reportedActive = active;
    }
  }
  function workspaceStartupFailed(entry, reason = 'timeout') {
    if (frames.get(entry.id) !== entry || (entry.ready && reason !== 'native-error')) return;
    if (entry.ready) entry.failedAfterReady = true;
    entry.ready = false; entry.frame.dataset.ready = 'false';
    entry.startupError = reason === 'native-error' ? reason : 'timeout';
    clearTimeout(entry.timer);
    if (activeId !== entry.id || route.page !== 'workspace') return;
    window.dispatchEvent(new Event('novart-startup-check'));
    const detail = entry.failedAfterReady
      ? '画布运行出错。已保存的内容仍保留，最近的改动可能尚未保存。'
      : entry.startupError === 'native-error'
      ? '画布启动失败，图片和工具尚未恢复。已保存的内容仍保留。'
      : '画布尚未启动，图片和工具还没有加载完成。已保存的内容仍保留。';
    $('ns-workspace-status').replaceChildren(node('div', '', detail),
      button('重新打开画布', 'ns-secondary', () => {
        if (frames.get(entry.id) !== entry || entry.ready || activeId !== entry.id || route.page !== 'workspace') return;
        clearTimeout(entry.timer); entry.focusCleanup?.(); entry.slot.remove(); frames.delete(entry.id);
        ensureWorkspace(entry.id);
      }), button('返回项目库', 'ns-secondary', () => go('/projects')));
  }
  async function ensureWorkspace(id) {
    if (route.page !== 'workspace' || route.projectId !== id) return;
    activeId = id;
    if (!projectsLoaded) {
      $('ns-workspace-status').textContent = projectsError || '正在确认项目…';
      await loadProjects();
      if (route.page !== 'workspace' || route.projectId !== id) return;
      if (!projectsLoaded) { const status = $('ns-workspace-status'); status.replaceChildren(node('div', '', '项目暂不可读：' + projectsError), button('重新读取项目', 'ns-secondary', () => ensureWorkspace(id)), button('返回项目库', 'ns-secondary', () => go('/projects'))); return; }
    }
    if (!project(id)) { const status = $('ns-workspace-status'); status.replaceChildren(node('div', '', '找不到这个项目，请返回项目库重新选择。'), button('返回项目库', 'ns-secondary', () => go('/projects'))); activeId = ''; return; }
    if (project(id).archivedAt) { showArchivedProject(id); return; }
    let entry = frames.get(id);
    // An archived landing page never contained an editor or unsaved changes.
    // After a cross-window restore it needs a fresh editor navigation.
    if (entry && !entry.ready && frameDocument(entry)?.doc.querySelector('[data-project-archived]')) {
      clearTimeout(entry.timer); entry.focusCleanup?.(); entry.slot.remove(); frames.delete(id); entry = null;
    }
    if (!entry) {
      if (frames.size >= 3) { activeId = ''; cacheFull(id, pendingPanels.get(id)); return; }
      const slot = node('div', 'ns-frame-slot'), frame = node('iframe'); frame.dataset.testid = 'studio-canvas-frame'; frame.dataset.projectId = id; slot.dataset.projectId = id; slot.dataset.active = 'false'; slot.inert = true; frame.title = (project(id).projectName || '未命名项目') + ' — 画布编辑器'; frame.allow = 'clipboard-read; clipboard-write';
      const surfaceQuery = new URLSearchParams(location.search);
      const editorQuery = new URLSearchParams({projectId: id, workspaceId: window.__NOVART_PRODUCT__.workspaceId});
      if (route.canvasPage) editorQuery.set('surface', 'canvas');
      else if (surfaceQuery.get('surfaceProjectId') === id && ['canvas', 'writing'].includes(surfaceQuery.get('surface'))) {
        editorQuery.set('surface', surfaceQuery.get('surface'));
      }
      frame.src = '/studio-editor?' + editorQuery;
      slot.append(frame); $('ns-frames').append(slot);
      entry = {id, frame, slot, ready: false, pendingPanel: pendingPanels.get(id) || (route.canvasPage ? 'canvas' : ''), timer: 0}; frames.set(id, entry); pendingPanels.delete(id);
      const params = new URLSearchParams(location.search); if (!entry.pendingPanel && ['requirements', 'materials', 'upload'].includes(params.get('panel'))) { entry.pendingPanel = params.get('panel'); params.delete('panel'); const query = params.toString(); history.replaceState(history.state, '', '/studio' + (query ? '?' + query : '') + location.hash); }
      entry.timer = setTimeout(() => workspaceStartupFailed(entry), 22000);
    }
    frames.forEach(item => showFrame(item, item.id === id));
    updateWorkspaceNav(id);
    $('ns-workspace-status').textContent = entry.ready ? '' : '正在打开画布…';
    if (entry.startupError) workspaceStartupFailed(entry, entry.startupError);
    panelCommand(entry);
    restoreWorkspaceInput(entry);
    completeBlankRecovery(entry);
    homeStart.resume(entry);
  }
  function activateRoute() {
    homeStart.routeChanged();
    rememberPageScroll(); if (activeId) assetCache.delete(activeId); const next = parseRoute(), old = routePath();
    if (next.page !== route.page || next.projectId !== route.projectId) routeVersion += 1;
    if (route.page === 'workspace' && (next.page !== 'workspace' || next.projectId !== route.projectId)) rememberWorkspaceInput(frames.get(route.projectId));
    if (focusReturnIntent && (next.page !== 'workspace' || next.projectId !== focusReturnIntent.entry.id)) focusReturnIntent = null;
    const marker = history.state?.[navigationStateKey], origins = marker?.formOrigins;
    const validOrigin = path => typeof path === 'string' && (/^\/(home|projects|resources|brand|settings)$/.test(path) || /^\/workspace\/[a-zA-Z0-9_-]{1,128}$/.test(path));
    if (marker?.session === navigationSession && marker.route === currentPath() && validOrigin(origins?.settings) && validOrigin(origins?.brand) && origins.settings !== '/settings' && origins.brand !== '/brand' && !(origins.settings === '/brand' && origins.brand === '/settings')) {
      // A history entry owns its return destinations. Back/forward and explicit
      // return must restore them instead of treating a return as a new visit.
      settingsOrigin = origins.settings; brandOrigin = origins.brand;
    } else {
      if (next.page === 'settings' && route.page !== 'settings' && !(route.page === 'brand' && brandOrigin === '/settings')) settingsOrigin = old;
      if (next.page === 'brand' && route.page !== 'brand' && !(route.page === 'settings' && settingsOrigin === '/brand')) brandOrigin = old;
    }
    if (marker?.session === navigationSession && marker.route === currentPath()) {
      history.replaceState({...history.state, [navigationStateKey]: {...marker, formOrigins: {settings: settingsOrigin, brand: brandOrigin}}}, '', location.href);
    }
    if (next.page === 'workspace' && ['home', 'projects', 'resources'].includes(route.page)) {
      workspaceOrigins.set(next.projectId, {path: old, focus: cardFocus() || (route.page === 'resources' ? previewFocus : null)});
    }
    if (route.page === 'resources' && next.page !== 'resources') cancelResourceReturn();
    if (next.page !== route.page || next.projectId !== route.projectId) previousRoute = old;
    route = next; document.body.dataset.page = route.page;
    route.canvasPage = route.page === 'workspace' && new URLSearchParams(location.search).get('canvasProjectId') === route.projectId;
    document.body.dataset.canvasPage = String(route.canvasPage);
    document.querySelectorAll('section[data-page]').forEach(section => { section.hidden = section.dataset.page !== route.page; });
    document.querySelectorAll('[data-route]').forEach(link => { if (link.dataset.route === route.page) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
    const labels = {home: '首页', projects: '项目库', resources: '素材库', brand: '品牌规范', settings: '个人偏好', workspace: '工作台'}; $('ns-page-label').textContent = labels[route.page]; document.title = (route.page === 'workspace' ? project(route.projectId)?.projectName || '工作台' : labels[route.page]) + ' · DeepFlare';
    $('ns-settings-return').querySelector('span').textContent = settingsOrigin.startsWith('/workspace/') ? '返回来源工作台' : '返回来源页面';
    $('ns-brand-return').textContent = brandOrigin.startsWith('/workspace/') ? '‹ 返回来源工作台' : brandOrigin === '/resources' ? '‹ 返回素材库' : '‹ 返回来源页面';
    frames.forEach(entry => { if (entry.id !== route.projectId) showFrame(entry, false); });
    activeId = '';
    if (route.page === 'workspace') { ensureWorkspace(route.projectId); const entry = frames.get(route.projectId); if (entry?.ready) updateWorkspaceReturn(entry); }
    if (route.page === 'home' || route.page === 'projects') { renderProjects(); loadProjects(); }
    if (route.page === 'home' && recoveryRecord && !recoveryRecord.blank) checkRecoverySaved(recoveryRecord);
    if (route.page === 'resources') { updateResourceOptions(); pendingResourceScroll = {key: resourceViewKey(), top: pageScroll.get(resourceViewKey()) || 0}; if (resourceTab === 'images') loadResources(); }
    // Keep rapid navigation from applying an old page's scroll callback to a new route.
    const section = document.querySelector('section[data-page="' + route.page + '"]'), scrollPath = pageViewKey(), scrollVersion = routeVersion;
    requestAnimationFrame(() => { if (section && !section.hidden && routeVersion === scrollVersion && pageViewKey() === scrollPath && !(route.page === 'resources' && resourcesBusy)) section.scrollTop = pageScroll.get(scrollPath) || 0; });
  }
  window.addEventListener('popstate', onNavigation);
  window.addEventListener('hashchange', onNavigation);
  window.addEventListener('message', event => {
    if (event.origin !== location.origin) return; const data = event.data; if (!data || data.type !== 'nv-studio' || typeof data.projectId !== 'string') return;
    const entry = frames.get(data.projectId); if (!entry || event.source !== entry.frame.contentWindow) return;
    if (data.action === 'startup-error') workspaceStartupFailed(entry, 'native-error');
    else if (data.action === 'surface-changed' && ['canvas', 'writing'].includes(data.surface)) {
      entry.surface = data.surface;
      if (activeId === entry.id) { const query = new URLSearchParams(location.search); query.set('surface', data.surface); query.set('surfaceProjectId', entry.id); history.replaceState(history.state, '', location.pathname + '?' + query + location.hash); }
      entry.frame.title = (project(entry.id)?.projectName || '未命名项目') + (data.surface === 'writing' ? ' — 文案工作台' : ' — 画布编辑器');
    }
    else if (data.action === 'ready') { entry.ready = true; delete entry.startupError; delete entry.failedAfterReady; entry.frame.dataset.ready = 'true'; clearTimeout(entry.timer); showFrame(entry, activeId === entry.id && route.page === 'workspace'); trackWorkspaceInput(entry); prefsToFrame(entry); if (activeId === entry.id && route.page === 'workspace') $('ns-workspace-status').textContent = ''; panelCommand(entry); restoreWorkspaceInput(entry); updateWorkspaceReturn(entry); completeBlankRecovery(entry); homeStart.resume(entry); }
    else if (entry.ready && activeId === entry.id && data.action === 'navigate' && ['home', 'projects', 'resources', 'brand', 'settings'].includes(data.route)) {
      const previous = data.route === 'projects' ? workspaceOrigins.get(entry.id) : null;
      // A direct canvas link has no previous card. Its return action always points at the project library.
      const origin = route.canvasPage && previous?.path !== '/projects' ? null : previous;
      libraryReturnFocus = origin?.focus || null; go(origin?.path || '/' + data.route);
      if (route.page !== 'resources' && libraryReturnFocus) { restoreCardFocus(libraryReturnFocus); libraryReturnFocus = null; }
    }
    else if (entry.ready && activeId === entry.id && data.action === 'open-project' && typeof data.targetProjectId === 'string' && project(data.targetProjectId)) openProject(data.targetProjectId);
    else if (entry.ready && activeId === entry.id && data.action === 'panel-result' && data.status === 'unavailable') notify('画布中的这个工具还没有准备好，请稍后在画布里打开。');
  });

  function validState(value) {
    return value && Number.isInteger(value.revision) && value.revision >= 0 && typeof value.profile?.nickname === 'string' && textLength(value.profile.nickname) <= 40 && ['comfortable', 'compact'].includes(value.profile.density) && ['system', 'reduce'].includes(value.profile.motion) && typeof value.brand?.name === 'string' && textLength(value.brand.name) <= 60 && Array.isArray(value.brand.colors) && value.brand.colors.length === 3 && value.brand.colors.every(c => /^#[0-9a-fA-F]{6}$/.test(c)) && ['system', 'sans', 'serif', 'mono'].includes(value.brand.font) && typeof value.brand.notes === 'string' && textLength(value.brand.notes) <= 2000 && Array.isArray(value.favorites) && value.favorites.length <= 100 && value.favorites.every(id => typeof id === 'string');
  }
  function validDraft(value) { return value && typeof value.profile?.nickname === 'string' && textLength(value.profile.nickname) <= 80 && typeof value.brand?.name === 'string' && textLength(value.brand.name) <= 120 && typeof value.brand.notes === 'string' && textLength(value.brand.notes) <= 4000 && Array.isArray(value.brand.colors) && value.brand.colors.length === 3 && value.brand.colors.every(color => typeof color === 'string' && color.length <= 7) && validState({...value, profile: {...value.profile, nickname: ''}, brand: {...value.brand, name: '', notes: '', colors: defaults.brand.colors}}); }
  const textRules = {
    'ns-home-brief': {limit: 4000, label: '创作需求', status: 'ns-create-status', codeUnits:true},
    'ns-settings-nickname': {limit: 40, label: '昵称', status: 'ns-settings-status'},
    'ns-brand-name': {limit: 60, label: '品牌名称', status: 'ns-brand-status'},
    'ns-brand-notes': {limit: 2000, label: '使用说明', status: 'ns-brand-status'}
  };
  function validateText(id) {
    const field = $(id), rule = id === 'ns-home-brief' && $('ns-mode-copywriting')?.getAttribute('aria-pressed') === 'true' ? {...textRules[id],limit:2000,label:'文案需求'} : textRules[id], length = rule.codeUnits ? field.value.length : textLength(field.value), error = length > rule.limit ? rule.label + '最多 ' + rule.limit + ' 个字符（当前 ' + length + ' 个），请调整后再保存。' : '';
    const counter = $(id + '-count'); if (counter) { counter.textContent = length + ' / ' + rule.limit; counter.dataset.invalid = String(Boolean(error)); }
    field.setCustomValidity(error); field.setAttribute('aria-invalid', String(Boolean(error))); if (error) $(rule.status).textContent = error; return !error;
  }
  function validateTextGroup(group) {
    const textValid = (group === 'profile' ? ['ns-settings-nickname'] : group === 'brand' ? ['ns-brand-name', 'ns-brand-notes'] : []).map(validateText).every(Boolean);
    const colorsValid = group !== 'brand' || validateBrandColors(); return textValid && colorsValid;
  }
  function validateBrandColors() {
    const labels = ['点缀色', '文字色', '背景色'], invalid = [];
    labels.forEach((label, i) => {
      const field = $('ns-brand-color-' + i), valid = /^#[0-9a-fA-F]{6}$/.test(field.value);
      field.setAttribute('aria-invalid', String(!valid)); field.setCustomValidity(valid ? '' : label + '请填写 # 加 6 位色值。');
      if (!valid) invalid.push(label);
    });
    const hint = $('ns-brand-color-error'); hint.hidden = !invalid.length;
    hint.textContent = invalid.length ? invalid.join('、') + '请填写 # 加 6 位色值。预览暂沿用上次有效颜色。' : '';
    return !invalid.length;
  }
  function writeDraft() {
    const value = {revision: savedState.revision, profile: profileDraft, brand: brandDraft, favorites: favoriteDraft, dirty: {profile: profileDirty, brand: brandDirty, favorites: favoritesDirty}};
    if (!profileDirty && !brandDirty && !favoritesDirty) { storage.remove(draftKey); draftStorageFailed = false; return true; }
    draftStorageFailed = !storage.set(draftKey, JSON.stringify(value));
    if (draftStorageFailed) showMeta('浏览器无法暂存草稿。当前输入还在，请保留本页并保存后再关闭。');
    return !draftStorageFailed;
  }
  function showMeta(message) { $('ns-meta-message').textContent = message; $('ns-meta-alert').hidden = false; $('ns-favorites-retry').hidden = !favoritesDirty; }
  function clearMetaNotice() { if (!metaConflict && !metaUncertain && !draftStorageFailed) $('ns-meta-alert').hidden = true; }
  function metaControls() {
    const blocked = !metaLoaded || metaBusy || stateLoading || metaConflict || metaUncertain;
    for (const [id, group, label] of [['ns-settings-save', 'profile', '保存偏好'], ['ns-brand-save', 'brand', '保存规范'], ['ns-favorites-retry', 'favorites', '保存收藏']]) {
      $(id).disabled = blocked;
      $(id).textContent = savingGroup === group ? '正在保存…' : groupErrors[group] ? '重试保存' : label;
      $(id).setAttribute('aria-busy', String(savingGroup === group));
    }
    $('ns-meta-retry').disabled = stateLoading || metaBusy;
    $('ns-meta-retry').textContent = stateLoading ? '正在核对…' : '重新读取，保留草稿';
    ['ns-settings-latest', 'ns-brand-latest'].forEach(id => { $(id).hidden = !metaConflict && !metaUncertain; $(id).disabled = stateLoading || metaBusy; });
    ['ns-settings-form', 'ns-brand-form'].forEach(id => $(id).setAttribute('aria-busy', String(stateLoading || metaBusy)));
  }
  function fillMetaForms() {
    $('ns-settings-nickname').value = profileDraft.nickname; $('ns-settings-density').value = profileDraft.density; $('ns-settings-motion').value = profileDraft.motion;
    $('ns-brand-name').value = brandDraft.name; brandDraft.colors.forEach((color, index) => { $('ns-brand-color-' + index).value = color; }); $('ns-brand-font').value = brandDraft.font; $('ns-brand-notes').value = brandDraft.notes;
    applyProfile(); brandPreview(); Object.keys(textRules).forEach(validateText); validateBrandColors();
  }
  async function loadState(preserve = false) {
    if (stateLoading || metaBusy) return;
    const firstRead = !metaLoaded;
    stateLoading = true; metaControls();
    feedback('ns-settings-status', '正在读取已保存的偏好，当前输入保留…', 'loading');
    feedback('ns-brand-status', '正在读取已保存的规范，当前输入保留…', 'loading');
    try {
      const value = await api('/studio/state'); if (!validState(value)) throw new Error('账号设置格式无法读取，当前输入仍保留。');
      // Inputs stay editable while reading. Never replace an in-memory dirty group
      // with an older browser draft (or with the server when storage is unavailable).
      let restoredConflict = false;
      if (firstRead) {
        let draft = null; try { draft = JSON.parse(storage.get(draftKey) || 'null'); } catch (_) {}
        if (validDraft(draft) && draft.dirty) {
          if (!profileDirty && draft.dirty.profile) { profileDraft = clone(draft.profile); profileDirty = true; restoredConflict ||= draft.revision !== value.revision; }
          if (!brandDirty && draft.dirty.brand) { brandDraft = clone(draft.brand); brandDirty = true; restoredConflict ||= draft.revision !== value.revision; }
          if (!favoritesDirty && draft.dirty.favorites) { favoriteDraft = [...draft.favorites]; favoritesDirty = true; restoredConflict ||= draft.revision !== value.revision; }
        }
      }
      savedState = clone(value); metaLoaded = true; metaUncertain = false; metaConflict = restoredConflict;
      if (!profileDirty) profileDraft = clone(value.profile); if (!brandDirty) brandDraft = clone(value.brand); if (!favoritesDirty) favoriteDraft = [...value.favorites];
      Object.keys(groupErrors).forEach(group => { groupErrors[group] = ''; });
      const message = preserve ? '已读取最新设置，请检查草稿后再保存。' : '账号设置已读取';
      feedback('ns-settings-status', profileDirty ? '有未保存的偏好，当前输入已保留' : message, profileDirty ? 'dirty' : 'saved');
      feedback('ns-brand-status', brandDirty ? '有未保存的规范，当前输入已保留' : message, brandDirty ? 'dirty' : 'saved');
      writeDraft();
      if (metaConflict) showMeta('已恢复旧草稿，账号设置已有更新。重新读取后检查，再保存。');
      clearMetaNotice(); fillMetaForms(); renderProjects(); if (preserve) notify(message);
    } catch (error) {
      showMeta(error.message + ' 当前输入仍保留，可重新读取。');
      feedback('ns-settings-status', error.message, 'error'); feedback('ns-brand-status', error.message, 'error');
    } finally { stateLoading = false; metaControls(); }
  }
  async function saveGroup(group) {
    if (!metaLoaded || metaBusy || stateLoading || metaConflict || metaUncertain) return;
    if (!validateTextGroup(group)) return;
    const payload = clone(savedState); payload.group = group; if (group === 'profile') payload.profile = clone(profileDraft); if (group === 'brand') payload.brand = clone(brandDraft); if (group === 'favorites') payload.favorites = [...favoriteDraft];
    if (group === 'brand' && !payload.brand.colors.every(color => /^#[0-9a-fA-F]{6}$/.test(color))) { feedback('ns-brand-status', '品牌色需要使用 # 加 6 位十六进制数字，例如 #8B77B5。', 'error'); return; }
    clearTimeout(toastTimer); $('ns-toast').hidden = true; $('ns-toast').textContent = '';
    metaBusy = true; savingGroup = group; groupErrors[group] = ''; metaControls(); renderProjects();
    const statusId = group === 'profile' ? 'ns-settings-status' : group === 'brand' ? 'ns-brand-status' : null;
    if (statusId) feedback(statusId, '正在保存提交的内容…', 'saving');
    try {
      const value = await api('/studio/state', payload);
      if (!validState(value)) { const error = new Error('保存回包无法确认，请先核对已保存内容。'); error.uncertain = true; throw error; }
      savedState = clone(value); metaConflict = false; metaUncertain = false;
      if (group === 'profile' && JSON.stringify(profileDraft) === JSON.stringify(payload.profile)) { profileDraft = clone(value.profile); profileDirty = false; }
      if (group === 'brand' && JSON.stringify(brandDraft) === JSON.stringify(payload.brand)) { brandDraft = clone(value.brand); brandDirty = false; }
      if (group === 'favorites') { favoriteDraft = [...value.favorites]; favoritesDirty = false; }
      const stillDirty = group === 'profile' ? profileDirty : group === 'brand' ? brandDirty : favoritesDirty;
      const message = stillDirty ? '已保存提交的内容；新的修改尚未保存' : group === 'profile' ? '偏好已随账号与品牌保存' : group === 'brand' ? '品牌草稿已随品牌保存' : '收藏已随账号与品牌保存';
      writeDraft(); clearMetaNotice(); if (statusId) feedback(statusId, message, stillDirty ? 'dirty' : 'saved');
      applyProfile(); notify(message);
    } catch (error) {
      metaConflict = error.status === 409; metaUncertain = Boolean(error.uncertain); groupErrors[group] = error.message;
      const message = error.message + (metaConflict || metaUncertain ? ' 当前输入保留，请先重新读取，再检查并保存。' : ' 当前输入保留，可重试保存。');
      if (statusId) feedback(statusId, message, 'error'); showMeta(message); writeDraft();
    } finally { metaBusy = false; savingGroup = ''; metaControls(); renderProjects(); }
  }
  function changeProfile() {
    profileDraft = {nickname: $('ns-settings-nickname').value, density: $('ns-settings-density').value, motion: $('ns-settings-motion').value}; profileDirty = true;
    feedback('ns-settings-status', savingGroup === 'profile' ? '正在保存提交的内容；新的输入尚未保存' : '有未保存的偏好', savingGroup === 'profile' ? 'saving' : 'dirty');
    writeDraft(); validateTextGroup('profile'); applyProfile();
  }
  function changeBrand() {
    brandDraft = {name: $('ns-brand-name').value, colors: [0, 1, 2].map(i => $('ns-brand-color-' + i).value), font: $('ns-brand-font').value, notes: $('ns-brand-notes').value}; brandDirty = true;
    feedback('ns-brand-status', savingGroup === 'brand' ? '正在保存提交的内容；新的输入尚未保存' : '有未保存的规范', savingGroup === 'brand' ? 'saving' : 'dirty');
    writeDraft(); validateTextGroup('brand'); brandPreview();
  }
  function brandPreview() {
    const preview = $('ns-brand-preview');
    brandDraft.colors.forEach((color, i) => { if (/^#[0-9a-fA-F]{6}$/.test(color)) { preview.style.setProperty('--brand-' + i, color); $('ns-brand-swatch-' + i).style.backgroundColor = color; $('ns-brand-picker-' + i).value = color; } });
    const luminance = hex => {
      const channels = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
    };
    const background = preview.style.getPropertyValue('--brand-2') || defaults.brand.colors[2], candidate = preview.style.getPropertyValue('--brand-1') || defaults.brand.colors[1];
    const backgroundLuminance = luminance(background), contrast = color => { const textLuminance = luminance(color); return (Math.max(backgroundLuminance, textLuminance) + .05) / (Math.min(backgroundLuminance, textLuminance) + .05); };
    // Preview is a faithful view of the draft, including low-contrast choices.
    // Accessibility suggestions are optional changes, never silent rewrites.
    preview.style.setProperty('--brand-text', candidate);
    const ratio = contrast(candidate), suggestion = contrast('#171717') >= contrast('#FFFFFF') ? '#171717' : '#FFFFFF';
    $('ns-brand-contrast').hidden = ratio >= 4.5;
    $('ns-brand-contrast-message').textContent = '当前文字与背景对比度 ' + ratio.toFixed(2) + ':1，可能不易阅读。原始颜色保留；建议文字色 ' + suggestion + '。';
    $('ns-brand-contrast-apply').dataset.color = suggestion;
    $('ns-brand-preview-name').textContent = brandDraft.name || '你的品牌'; $('ns-brand-preview-notes').textContent = brandDraft.notes || '一些颜色，一点留白，和你自己的表达。';
    const fonts = {system: '', sans: 'Arial, "Microsoft YaHei", sans-serif', serif: 'Georgia, "Songti SC", "SimSun", serif', mono: 'Consolas, "Courier New", monospace'}; preview.style.fontFamily = fonts[brandDraft.font] || '';
  }
  $('ns-brand-contrast-apply').addEventListener('click', () => { const suggestion = $('ns-brand-contrast-apply').dataset.color; if (!/^#[0-9a-fA-F]{6}$/.test(suggestion || '')) return; $('ns-brand-color-1').value = suggestion; changeBrand(); });
  [0, 1, 2].forEach(i => $('ns-brand-picker-' + i).addEventListener('input', event => {
    $('ns-brand-color-' + i).value = event.target.value.toUpperCase(); changeBrand();
  }));
  ['ns-settings-nickname', 'ns-settings-density', 'ns-settings-motion'].forEach(id => $(id).addEventListener('input', changeProfile));
  ['ns-brand-name', 'ns-brand-color-0', 'ns-brand-color-1', 'ns-brand-color-2', 'ns-brand-font', 'ns-brand-notes'].forEach(id => $(id).addEventListener('input', changeBrand));
  $('ns-settings-form').addEventListener('submit', event => { event.preventDefault(); saveGroup('profile'); }); $('ns-brand-form').addEventListener('submit', event => { event.preventDefault(); saveGroup('brand'); });
  ['ns-meta-retry', 'ns-settings-latest', 'ns-brand-latest'].forEach(id => $(id).addEventListener('click', () => loadState(true))); $('ns-favorites-retry').addEventListener('click', () => saveGroup('favorites'));
  let knowledgeFrame = null;
  function selectBrandPanel(knowledge) {
    const tabs = [$('ns-brand-draft-tab'), $('ns-brand-knowledge-tab')];
    tabs.forEach((tab, index) => { const selected = index === Number(knowledge); tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1; });
    $('ns-brand-draft-panel').hidden = knowledge; $('ns-brand-knowledge-panel').hidden = !knowledge;
    if (!knowledge || knowledgeFrame) return;
    const workspaceId = window.__NOVART_PRODUCT__?.workspaceId;
    if (typeof workspaceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(workspaceId)) {
      $('ns-brand-knowledge-status').textContent = '请先选择品牌，再打开品牌知识。'; return;
    }
    // The workspace comes from the authenticated shell, never another tab's cookie.
    const frame = node('iframe', 'ns-knowledge-frame'); frame.title = '当前品牌知识管理';
    frame.src = '/studio-brand-knowledge?' + new URLSearchParams({workspaceId, embedded: '1'});
    frame.addEventListener('load', () => { $('ns-brand-knowledge-status').textContent = brandDirty ? '品牌草稿尚未保存。导入时只会读取服务器已经保存的草稿。' : ''; });
    knowledgeFrame = frame; $('ns-brand-knowledge-status').textContent = brandDirty ? '正在打开知识库。品牌草稿尚未保存，当前输入仍保留。' : '正在读取品牌知识…';
    $('ns-brand-knowledge-host').append(frame);
  }
  [$('ns-brand-draft-tab'), $('ns-brand-knowledge-tab')].forEach((tab, index) => {
    tab.addEventListener('click', () => selectBrandPanel(index === 1));
    tab.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
      selectBrandPanel(next === 1); $(next ? 'ns-brand-knowledge-tab' : 'ns-brand-draft-tab').focus();
    });
  });
  $('ns-settings-return').addEventListener('click', () => returnToOrigin(settingsOrigin)); $('ns-brand-return').addEventListener('click', () => returnToOrigin(brandOrigin));
  window.addEventListener('storage', event => { if (event.key === draftKey && event.newValue) { showMeta('另一个页面修改了本机草稿；这里的输入仍保留。请重新读取已保存设置后检查。'); } });

  async function loadProjects(force = false) {
    if (projectsRequest) {
      if (!force) return projectsRequest;
      await projectsRequest;
      return loadProjects(false);
    }
    projectsBusy = true; projectsError = ''; renderProjects();
    projectsRequest = (async () => {
      try { const value = await api('/studio/project-library'); if (!Array.isArray(value.projects)) throw new Error('项目列表格式无法读取。'); projects = value.projects.filter(p => typeof p.projectId === 'string'); projectsLoaded = true; updateResourceOptions(); if (lastWorkspaceId) updateWorkspaceNav(lastWorkspaceId); }
      catch (error) { projectsError = error.message; }
      finally { projectsBusy = false; projectsRequest = null; renderProjects(); }
    })(); return projectsRequest;
  }
  function projectFeedback() {
    $('ns-project-refresh').disabled = projectsBusy;
    $('ns-project-refresh').textContent = projectsBusy ? '正在刷新…' : '刷新';
    ['ns-recent-projects', 'ns-project-library'].forEach((id, i) => {
      $(id).setAttribute('aria-busy', String(projectsBusy));
      const noteId = i ? 'ns-project-feedback' : 'ns-recent-feedback';
      let note = $(noteId);
      if (!note) { note = node('div', 'ns-feedback'); note.id = noteId; $(id).before(note); }
      note.hidden = !projectsLoaded || !projectsBusy && !projectsError;
      if (note.hidden) { note.replaceChildren(); return; }
      note.dataset.state = projectsError ? 'error' : 'loading';
      const message = node('span', '', projectsError ? '刷新失败，显示上次读取结果。' + projectsError : '正在刷新项目，当前列表仍可使用…'); message.setAttribute('role', 'status');
      note.replaceChildren(message);
      if (projectsError) { const retry = button('重试读取', 'ns-text-button', () => loadProjects(true)); retry.id = i ? 'ns-project-retry' : 'ns-home-retry'; note.append(retry); }
    });
  }
  function toggleFavorite(id) { if (!metaLoaded || metaBusy || stateLoading || metaConflict || metaUncertain) return; if (favoriteDraft.includes(id)) favoriteDraft = favoriteDraft.filter(value => value !== id); else { if (favoriteDraft.length >= 100) { notify('最多收藏 100 个项目。'); return; } favoriteDraft.push(id); } favoritesDirty = true; writeDraft(); renderProjects(); saveGroup('favorites'); }
  // The inbox only invalidates the snapshot. Read the current project list
  // instead of letting an older notification replace a newer task or edit.
  window.addEventListener('novart:generation-results', async event => {
    if (projectsRequest) await projectsRequest;
    if (!['home', 'projects'].includes(route.page) || !projectsLoaded || projectsBusy || !Array.isArray(event.detail)) return;
    if (event.detail.some(({ projectId, at }) => {
      const p = project(projectId);
      return p && !p.archivedAt && at > updated(p);
    })) void loadProjects();
  });
  const generationLabels = {
    PENDING: '排队中', RUNNING: '处理中', SAVING: '图片保存中', FAILED: '生成未完成',
    ARCHIVE_FAILED: '图片保存未完成', CHECK: '请核对任务', CLARIFICATION: '待补充需求'
  };
  function projectCard(p) {
    const card = node('article', 'ns-project-card'); card.dataset.projectId = p.projectId;
    const open = button('', 'ns-project-open', () => openProject(p.projectId)); open.dataset.action = 'open-project'; open.setAttribute('aria-label', '打开项目：' + (p.projectName || '未命名项目'));
    const state = !p.archivedAt && p.generation?.state;
    const ready = state === 'READY' && !p.hasCanvas;
    const status = ready ? '已生成，待入画布' : Object.hasOwn(generationLabels, state) ? generationLabels[state] : '';
    const summary = status || (p.hasCanvas ? '已保存画布' : '空白项目');
    const preview = node('div', 'ns-project-preview'), placeholder = node('span', 'ns-preview-placeholder');
    placeholder.append(icon('canvas'), node('span', '', p.hasCanvas ? '已保存画布' : status || '一张空白画布')); preview.append(placeholder);
    const info = node('div', 'ns-project-info'); info.title = p.projectName || '未命名项目';
    info.append(node('strong', '', info.title), node('small', '', summary + ' · ' + dateText(p.updatedAt))); open.append(preview, info);
    const favorite = button('', 'ns-favorite', () => toggleFavorite(p.projectId)); favorite.dataset.action = 'favorite'; favorite.setAttribute('aria-label', (favoriteDraft.includes(p.projectId) ? '取消收藏：' : '收藏项目：') + (p.projectName || '未命名项目')); favorite.setAttribute('aria-pressed', String(favoriteDraft.includes(p.projectId))); favorite.setAttribute('aria-disabled', String(!metaLoaded || metaBusy || stateLoading || metaConflict || metaUncertain)); favorite.append(icon('star')); card.append(open, favorite);
    if (!p.archivedAt) {
      const canvas = node('a', 'ns-project-canvas', '进入画布');
      canvas.dataset.action = 'open-canvas';
      canvas.setAttribute('aria-label', '进入画布：' + (p.projectName || '未命名项目'));
      canvas.href = studioURL(p.projectId, 'canvas');
      canvas.addEventListener('click', event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openProject(p.projectId, 'canvas');
      });
      card.append(canvas);
    }
    addProjectActions(card, p);
    if (p.archivedAt) { card.dataset.archived = 'true'; info.querySelector('small').textContent = '已归档 · ' + dateText(p.archivedAt); }
    if (p.hasCanvas) previewProject(p.projectId, preview, placeholder);
    else if (ready && /^[a-f0-9]{64}$/.test(p.generation.previewSha256)) previewProject(p.projectId, preview, placeholder, p.generation.previewSha256);
    return card;
  }
  function renderProjects() {
    const focusedCard = cardFocus();
    try { renderProjectLists(); }
    finally { if (focusedCard?.container !== 'ns-assets') restoreCardFocus(focusedCard, true); }
  }
  function clearProjectFilters() { $('ns-project-search').value = ''; favoriteFilter = false; $('ns-project-favorites').setAttribute('aria-pressed', 'false'); renderProjects(); $('ns-project-search').focus({preventScroll: true}); }
  $('ns-project-clear').addEventListener('click', clearProjectFilters);
  function renderProjectLists() {
    if (lastWorkspaceId) updateWorkspaceNav(lastWorkspaceId);
    projectFeedback();
    ['active','archived'].forEach(scope => { const tab = $('pl-' + scope); tab.setAttribute('aria-selected', String(scope === libraryScope)); tab.tabIndex = scope === libraryScope ? 0 : -1; });
    const recent = $('ns-recent-projects'), library = $('ns-project-library'), targets = [recent, library];
    if (!projectsLoaded) { targets.forEach(target => empty(target, projectsError ? '读取项目失败：' + projectsError : '正在读取项目…', projectsError ? () => loadProjects(true) : null, '重新读取项目', target === library ? 'ns-project-retry' : 'ns-home-retry')); $('ns-project-count').textContent = projectsError ? '项目暂不可读' : '正在读取项目…'; return; }
    if (!projects.length) { targets.forEach(target => empty(target, '还没有项目。从一句需求或一张空白画布开始。', () => { go('/home'); requestAnimationFrame(() => $('ns-home-brief').focus()); }, '创建第一个项目')); $('ns-project-count').textContent = '0 个项目'; return; }
    const activeProjects = projects.filter(p => !p.archivedAt);
    if (!activeProjects.length) empty(recent, '使用中的项目会出现在这里。你可以开始创作，或到项目库找回已归档项目。');
    else recent.replaceChildren(...[...activeProjects].sort((a, b) => updated(b) - updated(a)).slice(0, 4).map(projectCard));
    const query = $('ns-project-search').value.trim().toLocaleLowerCase(), sort = $('ns-project-sort').value;
    $('ns-project-clear').hidden = !query && !favoriteFilter;
    let list = projects.filter(p => Boolean(p.archivedAt) === (libraryScope === 'archived') && (!query || (p.projectName || '未命名项目').toLocaleLowerCase().includes(query)) && (!favoriteFilter || favoriteDraft.includes(p.projectId)));
    list.sort(sort === 'name' ? (a, b) => (a.projectName || '').localeCompare(b.projectName || '', 'zh-CN') : sort === 'oldest' ? (a, b) => updated(a) - updated(b) : (a, b) => updated(b) - updated(a));
    if (!list.length && !query && !favoriteFilter) empty(library, libraryScope === 'archived' ? '暂时没有归档项目。收起的工作会保留在这里。' : '暂时没有使用中的项目。新建一个，或从已归档中恢复。');
    else if (!list.length) empty(library, favoriteFilter ? '这里还没有符合条件的收藏。点击项目卡片上的星星，留住常用画布。' : '没有找到这个项目。试试其他关键词。', clearProjectFilters, '查看全部项目'); else library.replaceChildren(...list.map(projectCard));
    $('ns-project-count').textContent = list.length + ' 个项目' + (projectsError ? ' · 刷新失败，显示上次读取结果' : '');
  }
  const assetPending = new Map();
  async function getAssets(id, force = false) { if (!force && assetCache.has(id)) return assetCache.get(id); if (assetPending.has(id)) return assetPending.get(id); const task = api('/workflow/assets?projectId=' + encodeURIComponent(id)).then(value => { if (!Array.isArray(value.assets)) throw new Error('素材列表格式无法读取。'); assetCache.set(id, value); return value; }).finally(() => assetPending.delete(id)); assetPending.set(id, task); return task; }
  function assetURL(id, digest) {
    const query = new URLSearchParams({ projectId: id, workspaceId: window.__NOVART_PRODUCT__.workspaceId });
    return '/workflow/image/' + encodeURIComponent(digest) + '?' + query;
  }
  function previewProject(id, preview, placeholder, generatedSha) {
    // Before the first editor save there is no canvas asset list. The existing
    // image route checks workspace + project membership and asset availability.
    const source = generatedSha ? Promise.resolve(generatedSha) : getAssets(id).then(value =>
      value.assets.find(item => item.valid !== false && /^[a-f0-9]{64}$/.test(item.assetSha256))?.assetSha256);
    source.then(digest => {
      if (!preview.isConnected || !digest) return;
      const img = node('img');
      img.alt = generatedSha ? '已生成的图片预览' : '项目中的完整画布图片'; img.loading = 'lazy'; img.decoding = 'async';
      const originalURL = assetURL(id, digest);
      let originalFallback = false;
      preview.dataset.previewState = 'loading';
      placeholder.querySelector('span').textContent = '正在加载完整预览';
      // Keep layout/lazy-loading intact, but do not paint progressive image
      // chunks over the placeholder while the original asset is downloading.
      let settled = false;
      let retry = null;
      function offerRetry() {
        if (retry || !preview.isConnected) return;
        // A sibling control avoids nesting a button inside the open-project
        // button. Retrying a thumbnail must never navigate or start AI work.
        retry = button('重试预览', 'ns-preview-retry', () => {
          settled = true; clearTimeout(slow); img.remove(); retry.remove();
          placeholder.hidden = false; previewProject(id, preview, placeholder, generatedSha);
        });
        preview.closest('.ns-project-card')?.append(retry);
      }
      const slow = setTimeout(() => {
        if (!settled && preview.isConnected) {
          preview.dataset.previewState = 'slow';
          placeholder.querySelector('span').textContent = '预览加载较慢 · 可直接打开项目';
          offerRetry();
        }
      }, 20000);
      function failed() {
        if (settled) return;
        settled = true; clearTimeout(slow); img.remove();
        preview.dataset.previewState = 'error'; placeholder.hidden = false;
        placeholder.querySelector('span').textContent = '预览暂不可读 · 可直接打开项目';
        offerRetry();
      }
      img.addEventListener('load', async () => {
        try {
          await img.decode();
          if (settled) return;
          settled = true; clearTimeout(slow);
          if (!preview.isConnected) return;
          retry?.remove(); preview.dataset.previewState = 'ready'; placeholder.hidden = true;
        } catch (_) { failed(); }
      });
      img.addEventListener('error', () => {
        // The preview endpoint may return 202 while its worker prepares the
        // first thumbnail. Show the original this time; later visits use the
        // cached compact preview. No repeated polling or model invocation.
        if (!originalFallback && !settled) {
          originalFallback = true; img.src = originalURL; return;
        }
        failed();
      });
      img.src = originalURL + '&preview=1'; preview.prepend(img);
    }).catch(() => { if (preview.isConnected) placeholder.querySelector('span').textContent = '已保存画布 · 预览暂不可读'; });
  }
  $('ns-project-search').addEventListener('input', renderProjects); $('ns-project-sort').addEventListener('change', renderProjects); $('ns-project-favorites').addEventListener('click', () => { favoriteFilter = !favoriteFilter; $('ns-project-favorites').setAttribute('aria-pressed', String(favoriteFilter)); renderProjects(); }); $('ns-project-refresh').addEventListener('click', () => { assetCache.clear(); loadProjects(true); }); $('ns-project-new').addEventListener('click', () => { go('/home'); requestAnimationFrame(() => $('ns-home-brief').focus()); });

  function validRecovery(value) {
    return value && typeof value.projectId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value.projectId) && typeof value.submittedBrief === 'string' && textLength(value.submittedBrief) <= 6000 && typeof value.blank === 'boolean' && (value.blank ? value.submittedBrief === '' : Boolean(value.submittedBrief.trim()));
  }
  function recoveryDraft(record) {
    const key = 'novart-compare-draft:' + record.projectId;
    // A later edit in the existing requirement panel has priority over its initial brief.
    if (storage.get(key) !== null) return true;
    return storage.set(key, JSON.stringify({brief: record.submittedBrief, notes: '', revision: 0}));
  }
  function renderRecovery() {
    const box = $('ns-create-recovery'); box.replaceChildren(); box.hidden = !recoveryRecord && !recoveryWarning;
    if (recoveryRecord) {
      const record = recoveryRecord;
      box.append(node('span', '', record.blank ? '上次创建的空白项目已经存在。' : '上次创建的项目已经存在。'));
      const link = node('a', '', record.blank ? '继续已创建空白项目' : '继续已创建项目');
      link.id = 'ns-create-recover'; link.dataset.testid = 'studio-create-recover-link'; link.dataset.projectId = record.projectId; link.href = '#/workspace/' + encodeURIComponent(record.projectId);
      link.addEventListener('click', event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); recoverProject(record);
      });
      box.append(link);
    }
    if (recoveryWarning) box.append(node('span', '', ' ' + recoveryWarning));
  }
  function rememberRecovery(value, saveDraft = true) {
    recoveryRecord = Object.freeze({projectId: value.projectId, submittedBrief: value.submittedBrief, blank: value.blank}); recoveryWarning = '';
    try { sessionStorage.setItem(recoveryKey, JSON.stringify(recoveryRecord)); }
    catch (_) { recoveryWarning = '无法暂存恢复入口，请保留当前标签页。'; }
    if (saveDraft && !recoveryDraft(recoveryRecord)) recoveryWarning += (recoveryWarning ? ' ' : '') + '原需求无法暂存，请保留本页并重试恢复。';
    renderRecovery();
  }
  function clearRecovery(record) {
    if (recoveryRecord !== record) return;
    if (recoveryWarning && $('ns-toast').textContent === recoveryWarning) {
      clearTimeout(toastTimer); $('ns-toast').hidden = true; $('ns-toast').textContent = '';
    }
    recoveryRecord = null; recoveryWarning = '';
    try { sessionStorage.removeItem(recoveryKey); }
    catch (_) { recoveryWarning = '恢复入口无法从浏览器清除；本页已结束恢复，可继续创建。'; notify(recoveryWarning); }
    renderRecovery();
  }
  async function checkRecoverySaved(record) {
    if (recoveryRecord !== record) return 'stale';
    if (record.blank || !project(record.projectId)) return 'pending';
    const version = routeVersion;
    if (recoveryCheck?.record === record && recoveryCheck.version === version) return recoveryCheck.task;
    const check = {record, version};
    check.task = (async () => {
      try {
        const value = await api('/compare/api/context?projectId=' + encodeURIComponent(record.projectId));
        if (recoveryRecord !== record || routeVersion !== version) return 'stale';
        if (value.projectId !== record.projectId || !Number.isInteger(value.revision) || value.revision < 0) throw new Error('恢复项目读取结果不匹配。');
        if (!project(record.projectId)) return 'pending';
        if (Number.isInteger(value.revision) && value.revision > 0) { clearRecovery(record); return 'saved'; }
        return 'pending';
      } catch (_) {
        if (recoveryRecord !== record || routeVersion !== version) return 'stale';
        if (!recoveryWarning) recoveryWarning = '无法确认上次项目是否已保存，恢复入口仍保留。';
        renderRecovery(); return 'pending';
      } finally { if (recoveryCheck === check) recoveryCheck = null; }
    })();
    recoveryCheck = check; return check.task;
  }
  function completeBlankRecovery(entry) {
    const record = recoveryRecord;
    if (record?.blank && record.projectId === entry.id && entry.ready && activeId === entry.id && route.page === 'workspace' && route.projectId === entry.id && frames.get(entry.id) === entry && !entry.slot.inert && entry.slot.dataset.active === 'true') clearRecovery(record);
  }
  async function recoverProject(record, checked = false, expectedBrief = null) {
    if (homeComposing || recoveryRecord !== record) return;
    const version = routeVersion;
    const current = () => routeVersion === version && !homeComposing && (expectedBrief === null || $('ns-home-brief').value === expectedBrief);
    if (!project(record.projectId)) {
      await loadProjects(true);
      if (recoveryRecord !== record || !current()) return;
      if (!project(record.projectId)) {
        recoveryWarning = '暂时无法确认已创建项目：' + (projectsError || '项目列表中尚未找到这个项目。') + ' 恢复入口仍保留，请重试。';
        renderRecovery(); notify(recoveryWarning); return;
      }
      checked = false;
    }
    if (!record.blank && !checked) {
      const status = await checkRecoverySaved(record);
      if (status === 'stale' || !current()) return;
      if (status === 'saved') { if (!recoveryRecord) openProject(record.projectId, 'requirements'); return; }
    }
    if (recoveryRecord !== record || !current()) return;
    if (!record.blank && !recoveryDraft(record)) { recoveryWarning = '原需求无法暂存，请保留本页并重试恢复。'; renderRecovery(); notify(recoveryWarning); return; }
    openProject(record.projectId, record.blank ? '' : 'requirements');
  }
  function restoreRecovery() {
    try {
      const raw = sessionStorage.getItem(recoveryKey);
      if (raw) {
        let value = null; try { value = JSON.parse(raw); } catch (_) {}
        if (validRecovery(value)) recoveryRecord = Object.freeze({projectId: value.projectId, submittedBrief: value.submittedBrief, blank: value.blank});
        else sessionStorage.removeItem(recoveryKey);
      }
    } catch (_) { recoveryWarning = '无法读取或暂存恢复入口，请保留当前标签页。'; }
    renderRecovery();
  }
  $('ns-home-brief').value = storage.get(briefKey) ?? '';
  $('ns-home-brief').addEventListener('compositionstart', () => { homeComposing = true; });
  $('ns-home-brief').addEventListener('compositionend', () => { homeComposing = false; });
  $('ns-home-brief').addEventListener('blur', () => { homeComposing = false; });
  $('ns-home-brief').addEventListener('input', () => { if (!storage.set(briefKey, $('ns-home-brief').value)) $('ns-create-status').textContent = '无法暂存需求，请保留当前页面。'; else if (validateText('ns-home-brief')) $('ns-create-status').textContent = createBusy ? '当前项目正在创建，新的需求草稿已保留。' : ''; });
  function renderUncertainCreate() {
    let box = $('ns-create-uncertain');
    if (!box) { box = node('div', 'ns-feedback ns-create-uncertain'); box.id = 'ns-create-uncertain'; $('ns-create-status').after(box); }
    box.hidden = !createUncertain;
    if (!createUncertain) { box.replaceChildren(); return; }
    const text = node('span', '', uncertainListChecked ? '已重新读取项目库。若项目已经出现，直接打开即可。' : '项目可能已创建，当前需求仍保留。先读取项目库确认结果。'); text.setAttribute('role', 'status');
    const check = button('先检查项目库', 'ns-secondary', async () => {
      check.disabled = true;
      await loadProjects(true);
      if (projectsError) { check.disabled = false; text.textContent = '项目库还未读到，暂不重复创建。' + projectsError; return; }
      uncertainListChecked = true; renderUncertainCreate(); go('/projects');
    });
    box.replaceChildren(text, check);
    if (uncertainListChecked) box.append(button('已检查，允许重新创建', 'ns-text-button', () => {
      try { sessionStorage.removeItem(uncertainCreateKey); } catch (_) { text.textContent = '无法清除恢复标记，请保留当前页面；已有项目可从项目库打开。'; return; }
      createUncertain = false; uncertainListChecked = false; renderUncertainCreate();
      $('ns-create').disabled = createBusy; $('ns-create-blank').disabled = createBusy;
      feedback('ns-create-status', '已允许重新创建，需求仍在上方。', 'idle');
    }));
  }
  try { createUncertain = sessionStorage.getItem(uncertainCreateKey) === '1'; } catch (_) {}
  renderUncertainCreate();
  if (createUncertain) { $('ns-create').disabled = true; $('ns-create-blank').disabled = true; }
  async function createProject(blank = false, panel = '') {
    if (!homeStart.snapshot().loaded || homeStart.busy()) return;
    if (!blank && homeStart.hasDraft()) { await homeStart.create(); return; }
    if (createBusy || homeComposing || recoveryDecisionBusy || createUncertain) return;
    const candidate = recoveryRecord, decisionVersion = routeVersion;
    if (candidate && !candidate.blank && !blank && candidate.submittedBrief === $('ns-home-brief').value) {
      recoveryDecisionBusy = true; $('ns-create').disabled = true; $('ns-create-blank').disabled = true;
      try { if (await checkRecoverySaved(candidate) === 'stale' || routeVersion !== decisionVersion || homeComposing) return; }
      finally { recoveryDecisionBusy = false; $('ns-create').disabled = false; $('ns-create-blank').disabled = false; }
    }
    const brief = blank ? '' : $('ns-home-brief').value;
    if (recoveryRecord && recoveryRecord.blank === blank && recoveryRecord.submittedBrief === brief) { recoverProject(recoveryRecord, true, blank ? null : brief); return; }
    if (!blank && !validateText('ns-home-brief')) { $('ns-home-brief').focus(); return; } if (!blank && !brief.trim()) { $('ns-create-status').textContent = '先写一句需求，或打开空白画布。'; $('ns-home-brief').focus(); return; }
    // New explicit creation uses one durable identity through the owned editor.
    // Keep the legacy recovery decision above: old records never gain AI work.
    if (!blank) { await homeStart.create(); return; }
    const creationVersion = routeVersion;
    createBusy = true; $('ns-create').disabled = true; $('ns-create-blank').disabled = true; $('ns-create-status').textContent = '正在创建项目…';
    try {
      const name = brief.trim() ? Array.from(brief.trim().split('\n')[0]).slice(0, 26).join('') : '未命名项目';
      const value = await api('/compare/api/create', {projectName: name, brief, requestId: crypto.randomUUID()}); if (typeof value.projectId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.projectId)) { const error = new Error('创建结果缺少有效项目标识，请先检查项目库。'); error.uncertain = true; throw error; }
      await loadProjects(true);
      if (!project(value.projectId)) await loadProjects(true);
      if (!project(value.projectId)) { const error = new Error('项目已创建，但项目列表尚未确认，请重试恢复或检查项目。'); error.result = {projectId: value.projectId}; error.listUnconfirmed = true; throw error; }
      if (!blank && !homeComposing && $('ns-home-brief').value === brief) { $('ns-home-brief').value = ''; storage.remove(briefKey); } $('ns-create-status').textContent = '项目已创建';
      if (routeVersion === creationVersion) openProject(value.projectId, panel || (brief ? 'requirements' : ''));
      else notify('项目已创建，已放入项目库，可稍后继续编辑。');
    } catch (error) {
      $('ns-create-status').textContent = error.message + ' 需求草稿仍保留。';
      if (validRecovery({projectId: error.result?.projectId, submittedBrief: brief, blank})) { rememberRecovery({projectId: error.result.projectId, submittedBrief: brief, blank}, !error.listUnconfirmed); if (!error.listUnconfirmed) loadProjects(true); }
      else if (error.uncertain) {
        createUncertain = true; uncertainListChecked = false;
        try { sessionStorage.setItem(uncertainCreateKey, '1'); } catch (_) {}
        feedback('ns-create-status', '创建结果未确认。请先检查项目库，避免重复创建。', 'error');
        renderUncertainCreate();
      }
    } finally { createBusy = false; $('ns-create').disabled = createUncertain; $('ns-create-blank').disabled = createUncertain; }
  }
  $('ns-composer').addEventListener('submit', event => { event.preventDefault(); createProject(); }); $('ns-home-brief').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); createProject(); } }); $('ns-create-blank').addEventListener('click', () => createProject(true));
  function setPrompt(prompt) {
    if (homeStart.busy() || homeStart.snapshot().submittedRequestId) { notify('这份需求已提交，请先继续已创建的项目。'); return; }
    const current = $('ns-home-brief').value, combined = current.trim() ? current + '\n\n' + prompt : prompt;
    go('/home'); requestAnimationFrame(() => { $('ns-home-brief').focus(); $('ns-home-brief').selectionStart = $('ns-home-brief').selectionEnd = $('ns-home-brief').value.length; });
    const limit = homeStart.snapshot().creationMode === 'copywriting' ? 2000 : 4000;
    if (combined.length > limit) { const message = '加入这个需求起点会超过 ' + limit + ' 个字符，当前草稿保持完整。请先缩短内容，再加入模板。'; $('ns-create-status').textContent = message; notify(message); return; }
    $('ns-home-brief').value = combined; const stored = storage.set(briefKey, combined);
    if (!stored) $('ns-create-status').textContent = '无法暂存需求，请保留当前页面。'; else if (validateText('ns-home-brief')) $('ns-create-status').textContent = createBusy ? '当前项目正在创建，新的需求草稿已保留。' : '';
    notify(current.trim() ? '需求起点已追加到现有草稿，可继续编辑。' : '需求起点已带回首页，可继续编辑。');
  }
  document.querySelectorAll('[data-prompt]').forEach(chip => chip.addEventListener('click', () => setPrompt(chip.dataset.prompt)));
  starters.forEach(starter => { const card = node('article', 'ns-starter-card'); card.append(node('h3', '', starter.name), node('p', '', starter.description), button('使用这个需求起点 ↗', '', () => setPrompt(starter.prompt))); $('ns-starters').append(card); });

  function updateUploadLabel() { const target = resourceTab === 'images' && resourceProject ? project(resourceProject) : null; const label = target ? '上传到 ' + (target.projectName || '未命名项目') : '上传品牌素材'; const control = $('ns-resource-upload'); control.replaceChildren(icon('upload'), node('span', 'ns-upload-label', label)); control.title = label; control.setAttribute('aria-label', label); }
  function updateResourceOptions() { const select = $('ns-resource-project'); const value = resourceProject; select.replaceChildren(new Option('整个品牌', '')); projects.forEach(p => select.append(new Option(p.projectName || '未命名项目', p.projectId))); if (projects.some(p => p.projectId === value)) select.value = value; else { select.value = ''; resourceProject = ''; } updateUploadLabel(); }
  function selectResourceTab(tab) { cancelResourceReturn(); rememberPageScroll(); resourceTab = tab; pendingResourceScroll = {key: resourceViewKey(), top: pageScroll.get(resourceViewKey()) || 0}; const images = tab === 'images'; $('ns-tab-images').setAttribute('aria-selected', String(images)); $('ns-tab-starters').setAttribute('aria-selected', String(!images)); $('ns-tab-images').tabIndex = images ? 0 : -1; $('ns-tab-starters').tabIndex = images ? -1 : 0; $('ns-resource-images').hidden = !images; $('ns-resource-starters').hidden = images; $('ns-resource-scope').hidden = !images; updateUploadLabel(); if (images) loadResources(); else document.querySelector('section[data-page="resources"]').scrollTop = pageScroll.get(resourceViewKey()) || 0; }
  $('ns-tab-images').addEventListener('click', () => selectResourceTab('images')); $('ns-tab-starters').addEventListener('click', () => selectResourceTab('starters'));
  [$('ns-tab-images'), $('ns-tab-starters')].forEach(tab => tab.addEventListener('keydown', event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); selectResourceTab(event.key === 'Home' ? 'images' : event.key === 'End' ? 'starters' : resourceTab === 'images' ? 'starters' : 'images'); $(resourceTab === 'images' ? 'ns-tab-images' : 'ns-tab-starters').focus(); } }));
  $('ns-resource-project').addEventListener('change', () => { cancelResourceReturn(); rememberPageScroll(); resourceProject = $('ns-resource-project').value; pendingResourceScroll = {key: resourceViewKey(), top: pageScroll.get(resourceViewKey()) || 0}; updateUploadLabel(); loadResources(true); });
  $('ns-brand-resource-search').addEventListener('input', () => { clearTimeout(brandSearchTimer); brandSearchTimer = setTimeout(() => loadResources(true), 250); });
  $('ns-brand-resource-more').addEventListener('click', () => { if (brandResourceCursor && !resourcesBusy) loadResources(true, brandResourceCursor); });
  const brandLibraryScope = () => {
    const context = window.__NOVART_PRODUCT__;
    if (!context?.workspaceId || !/^[a-zA-Z0-9_-]{1,128}$/.test(context.workspaceId)) throw new Error('请先创建或选择品牌。');
    return {workspaceId: context.workspaceId, userId: context.user?.id, path: '/api/workspaces/' + encodeURIComponent(context.workspaceId) + '/studio-brand-materials'};
  };
  async function brandLibraryRequest(path, init = {}) {
    const context = brandLibraryScope(), controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000), writing = init.method === 'POST';
    try {
      const response = await fetch(path, {...init, signal: controller.signal, credentials: 'same-origin', cache: 'no-store', headers: {...init.headers, ...(context.userId ? {'X-Novart-User': context.userId} : {})}});
      const value = await response.json();
      if (!response.ok) { const error = new Error(value.error || '品牌素材暂不可读。'); error.status = response.status; error.uncertain = writing && response.status >= 500; throw error; }
      return value;
    } catch (error) { if (writing && !Number.isInteger(error.status)) error.uncertain = true; throw error; }
    finally { clearTimeout(timer); }
  }
  function validBrandMaterial(material) {
    const context = brandLibraryScope();
    return material && /^[a-zA-Z0-9_-]{1,128}$/.test(material.assetId) && /^[a-f0-9]{64}$/.test(material.assetSha256)
      && material.url === '/api/workspaces/' + encodeURIComponent(context.workspaceId) + '/assets/' + encodeURIComponent(material.assetId) + '/raw'
      && Number.isInteger(material.width) && material.width > 0 && material.width <= 16384 && Number.isInteger(material.height) && material.height > 0 && material.height <= 16384;
  }
  function brandAssetCard(asset) {
    const context = brandLibraryScope(), expected = '/api/workspaces/' + encodeURIComponent(context.workspaceId) + '/assets/' + encodeURIComponent(asset.assetId) + '/raw';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(asset.assetId) || asset.url !== expected || asset.material && !validBrandMaterial(asset.material)) throw new Error('素材不属于当前品牌。');
    const card = node('article', 'ns-asset-card'); card.dataset.projectId = ''; card.dataset.assetSha256 = asset.material?.assetSha256 || ''; card.dataset.shapeId = 'brand:' + asset.assetId; card.dataset.assetId = asset.assetId;
    const preview = button('', 'ns-asset-image', () => {
      previewFocus = {container: 'ns-assets', project: '', sha: card.dataset.assetSha256, shape: card.dataset.shapeId, action: 'preview'};
      previewSource = ''; $('ns-preview-title').textContent = asset.fileName; $('ns-preview-origin').textContent = '当前品牌素材 · 可在项目工作台中选择复用'; $('ns-preview-image').alt = asset.fileName;
      $('ns-preview-source').hidden = true; $('ns-preview-dialog').dataset.source = asset.url; $('ns-preview-dialog').showModal(); loadPreview(asset.url);
    }); preview.dataset.action = 'preview'; preview.setAttribute('aria-label', '预览 ' + asset.fileName);
    const image = node('img'); image.alt = asset.fileName; image.loading = 'lazy'; image.src = asset.url; image.addEventListener('error', () => preview.replaceChildren(node('span', 'ns-panel-note', '图片暂不可读'))); preview.append(image);
    const info = node('div', 'ns-asset-info'); info.append(node('strong', '', asset.fileName), node('small', '', asset.material ? asset.material.width + ' × ' + asset.material.height + ' · 原图' : '使用前由服务器校验原图'), node('small', '', '品牌共享素材')); card.append(preview, info); return card;
  }
  async function loadBrandResources(generation, nextCursor) {
    try {
      const scope = brandLibraryScope(), search = $('ns-brand-resource-search').value.trim(), query = new URLSearchParams({limit: '24', ...(search ? {search} : {}), ...(nextCursor ? {cursor: nextCursor} : {})});
      const value = await brandLibraryRequest(scope.path + '?' + query);
      if (generation !== resourceGeneration || resourceProject) return;
      if (!Array.isArray(value.items) || value.items.length > 60 || value.nextCursor !== null && (typeof value.nextCursor !== 'string' || value.nextCursor.length > 512)) throw new Error('品牌素材列表读取不完整，请刷新重试。');
      value.items.forEach(brandAssetCard);
      brandResourceItems = nextCursor ? [...brandResourceItems, ...value.items.filter(asset => !brandResourceItems.some(item => item.assetId === asset.assetId))] : value.items;
      brandResourceCursor = value.nextCursor; $('ns-assets').replaceChildren(...brandResourceItems.map(brandAssetCard));
      if (!brandResourceItems.length) empty($('ns-assets'), search ? '没有匹配的品牌素材。' : '上传第一张品牌素材，不需要先创建项目。', search ? undefined : openUploadDialog, '上传品牌素材');
      $('ns-brand-resource-more').hidden = !brandResourceCursor; $('ns-brand-resource-more').disabled = false;
      feedback('ns-resource-status', brandResourceItems.length + ' 张品牌素材' + (brandResourceCursor ? ' · 可继续加载' : ''));
      resourcesBusy = false; resourcesError = ''; $('ns-assets').setAttribute('aria-busy', 'false'); restoreResourceScroll('');
      void recoverBrandUploads().catch(error => feedback('ns-brand-upload-status', error.message || '上传状态暂不可读，请稍后刷新确认。', 'error'));
    } catch (error) {
      if (generation !== resourceGeneration) return;
      resourcesBusy = false; resourcesError = error.message || '品牌素材暂不可读。'; $('ns-assets').setAttribute('aria-busy', 'false'); $('ns-brand-resource-more').disabled = false;
      feedback('ns-resource-status', resourcesError + ' 原素材仍保留。', 'error');
      if (!brandResourceItems.length) empty($('ns-assets'), '品牌素材暂不可读，原图片未删除。', () => loadResources(true), '重新读取素材');
    }
  }
  function brandUploadReceipt(value) {
    const scope = brandLibraryScope();
    if (value?.context !== 'brand-library' || value.workspaceId !== scope.workspaceId || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.taskId)
      || !['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED'].includes(value.status) || (value.status === 'SUCCEEDED') !== !!value.material
      || value.material && !validBrandMaterial(value.material) || value.status === 'FAILED' && !value.error) throw new Error('品牌上传结果不完整，请刷新确认；原文件仍保留。');
    return value;
  }
  async function recoverBrandUploads() {
    if (route.page !== 'resources' || resourceTab !== 'images') return;
    const scope = brandLibraryScope(), value = await brandLibraryRequest(scope.path + '/upload');
    if (!Array.isArray(value.tasks) || value.tasks.length > 50) throw new Error('品牌上传任务信息不完整，请刷新确认。');
    const tasks = value.tasks.map(brandUploadReceipt), active = tasks.filter(task => ['PENDING', 'RUNNING'].includes(task.status));
    clearTimeout(brandUploadPoll);
    if (brandUploadOperation && tasks.some(task => task.mutationId === brandUploadOperation.mutationId)) { brandUploadOperation = null; $('ns-brand-upload-retry').hidden = true; }
    if (active.length) {
      brandUploadWatch ||= Date.now(); feedback('ns-brand-upload-status', active.length + ' 张图片正在保存到品牌素材库…');
      if (Date.now() - brandUploadWatch < 6 * 60000) brandUploadPoll = setTimeout(() => { void recoverBrandUploads().then(() => { if (!resourceProject) loadResources(true); }).catch(error => feedback('ns-brand-upload-status', error.message, 'error')); }, 3000);
      else feedback('ns-brand-upload-status', '图片保存仍待确认，请刷新任务；原文件不会因关闭页面而删除。', 'error');
    } else brandUploadWatch = 0;
  }
  async function uploadBrandFile(file) {
    if (brandUploadBusy) return;
    if (!file || !file.size || file.size > 10 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { feedback('ns-brand-upload-status', '请选择 10 MiB 以内的 PNG、JPEG 或 WebP 图片。', 'error'); return; }
    if (brandUploadOperation && brandUploadOperation.file !== file) { feedback('ns-brand-upload-status', '请先确认上一张图片的上传结果，避免重复上传。', 'error'); return; }
    brandUploadOperation ||= {file, mutationId: crypto.randomUUID()}; brandUploadBusy = true; $('ns-resource-upload').disabled = true;
    feedback('ns-brand-upload-status', '正在保存到品牌素材库…', 'loading');
    try {
      const scope = brandLibraryScope(), form = new FormData(); form.set('file', brandUploadOperation.file); form.set('mutationId', brandUploadOperation.mutationId);
      const task = brandUploadReceipt(await brandLibraryRequest(scope.path + '/upload', {method: 'POST', body: form}));
      if (task.mutationId !== brandUploadOperation.mutationId) { const error = new Error('上传任务标识不一致，请刷新确认原任务。'); error.uncertain = true; throw error; }
      brandUploadOperation = null; $('ns-brand-upload-retry').hidden = true;
      feedback('ns-brand-upload-status', task.status === 'SUCCEEDED' ? '图片已保存到品牌素材库，可在任意项目中选择复用。' : task.error || '图片上传已提交，关闭页面后仍会继续保存。', task.status === 'FAILED' ? 'error' : 'idle');
      brandUploadWatch = Date.now(); if (!resourceProject) await loadResources(true); await recoverBrandUploads();
    } catch (error) {
      if (!error.uncertain) brandUploadOperation = null; $('ns-brand-upload-retry').hidden = !brandUploadOperation;
      feedback('ns-brand-upload-status', (error.message || '上传结果待确认。') + ' 原文件保留，请刷新任务确认。', 'error');
    } finally { brandUploadBusy = false; $('ns-resource-upload').disabled = false; }
  }
  $('ns-brand-upload-file').addEventListener('change', event => { const file = event.target.files[0]; event.target.value = ''; if (file) uploadBrandFile(file); });
  $('ns-brand-upload-retry').addEventListener('click', () => { if (brandUploadOperation) uploadBrandFile(brandUploadOperation.file); });
  resourcePage.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files') && !resourceProject) event.preventDefault(); });
  resourcePage.addEventListener('drop', event => { if (!resourceProject && event.dataTransfer?.files.length) { event.preventDefault(); uploadBrandFile(event.dataTransfer.files[0]); } });
  resourcePage.addEventListener('paste', event => { if (!resourceProject && event.clipboardData?.files.length) { event.preventDefault(); uploadBrandFile(event.clipboardData.files[0]); } });
  function assetCard(p, asset) {
    const card = node('article', 'ns-asset-card'); card.dataset.projectId = p.projectId; card.dataset.assetSha256 = asset.assetSha256; card.dataset.shapeId = asset.shapeId || '';
    const preview = button('', 'ns-asset-image', () => showPreview(p, asset)); preview.dataset.action = 'preview'; preview.setAttribute('aria-label', '预览 ' + (asset.name || '画布图片'));
    const img = node('img'); img.alt = asset.name || '画布图片'; img.loading = 'lazy'; img.src = assetURL(p.projectId, asset.assetSha256); img.addEventListener('error', () => { preview.replaceChildren(node('span', 'ns-panel-note', '图片暂不可读')); }); preview.append(img);
    const info = node('div', 'ns-asset-info'); info.title = asset.name || '画布图片'; info.append(node('strong', '', asset.name || '画布图片'), node('small', '', typeof asset.width === 'number' && typeof asset.height === 'number' ? Math.round(asset.width) + ' × ' + Math.round(asset.height) + ' · 画布尺寸' : '本地画布图片'));
    const source = button('来自 ' + (p.projectName || '未命名项目') + ' ↗', 'ns-source-link', () => openProject(p.projectId, 'materials')); source.dataset.action = 'source'; source.title = '返回来源项目：' + (p.projectName || '未命名项目'); info.append(source); card.append(preview, info); return card;
  }
  async function loadResources(force = true, nextCursor) {
    const generation = ++resourceGeneration, scope = resourceProject;
    resourcesBusy = true; resourcesError = '';
    $('ns-brand-resource-more').hidden = true;
    $('ns-assets').setAttribute('aria-busy', 'true');
    feedback('ns-resource-status', scope ? '正在读取项目画布图片…' : '正在读取品牌素材…', 'loading');
    if (resourceViewScope !== scope) { resourceViewScope = scope; empty($('ns-assets'), '正在读取这个范围的图片…'); }
    if (!scope) { if (!projectsLoaded || projectsError) void loadProjects(true); return loadBrandResources(generation, nextCursor); }
    if (!projectsLoaded || projectsError) await loadProjects(true); if (generation !== resourceGeneration) return;
    if (!projectsLoaded) {
      resourcesBusy = false; resourcesError = projectsError; $('ns-assets').setAttribute('aria-busy', 'false');
      empty($('ns-assets'), '素材来源项目暂不可读：' + projectsError, () => loadResources(true), '重新读取素材', 'ns-resource-retry'); feedback('ns-resource-status', '读取失败，原素材仍保留。', 'error'); restoreResourceScroll(scope); return;
    }
    const selected = projects.filter(p => !scope || p.projectId === scope), cards = [], errors = [], issues = []; let cursor = 0;
    async function worker() {
      while (cursor < selected.length) {
        const p = selected[cursor++];
        try {
          const value = await getAssets(p.projectId, force); if (generation !== resourceGeneration) return;
          const search = $('ns-brand-resource-search').value.trim().toLocaleLowerCase();
          const rows = value.assets.filter(asset => asset.valid !== false && /^[a-f0-9]{64}$/.test(asset.assetSha256) && (!search || (asset.name || '').toLocaleLowerCase().includes(search))).map(asset => ({p, asset}));
          resourceRows.set(p.projectId, rows); cards.push(...rows); if (value.issues?.length) issues.push(p.projectName || '未命名项目');
        } catch (error) {
          if (generation !== resourceGeneration) return;
          errors.push((p.projectName || '未命名项目') + '：' + error.message);
          // Preserve only previously successful rows for this exact project.
          cards.push(...(resourceRows.get(p.projectId) || []).map(row => ({...row, p, stale: true})));
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(4, selected.length)}, worker)); if (generation !== resourceGeneration) return;
    resourcesBusy = false; resourcesError = errors.join(' '); $('ns-assets').setAttribute('aria-busy', 'false');
    cards.sort((a, b) => updated(b.p) - updated(a.p));
    const resourceSection = document.querySelector('section[data-page="resources"]'), scrollBeforeRender = resourceSection.scrollTop, focusedAsset = cardFocus();
    if (cards.length) $('ns-assets').replaceChildren(...cards.map(row => {
      const card = assetCard(row.p, row.asset);
      if (row.stale) { card.dataset.stale = 'true'; card.querySelector('.ns-asset-info').append(node('span', 'ns-stale-label', '上次读取 · 待刷新')); }
      return card;
    }));
    else empty($('ns-assets'), errors.length ? '图片列表读取失败，原素材未被删除。请重试。' : selected.length ? '这些项目还没有可读取的本地画布图片。上传并保存后，会出现在这里。' : '还没有项目。先创建一张画布，再把素材放进去。', errors.length ? () => loadResources(true) : openUploadDialog, errors.length ? '重新读取素材' : '上传到项目', errors.length ? 'ns-resource-retry' : undefined);
    resourceSection.scrollTop = scrollBeforeRender;
    if (!$('ns-preview-dialog').open && focusedAsset?.container === 'ns-assets') restoreCardFocus(focusedAsset);
    restoreResourceScroll(scope);
    const staleCount = cards.filter(row => row.stale).length;
    const detail = cards.length + ' 张画布图片' + (staleCount ? ' · ' + staleCount + ' 张为上次读取结果' : '') + (issues.length ? ' · ' + issues.length + ' 个项目有不可读素材' : '') + (errors.length ? ' · ' + errors.length + ' 个项目读取失败' : '') + (projectsError ? ' · 项目列表尚未更新' : '');
    feedback('ns-resource-status', detail, errors.length || projectsError ? 'error' : 'idle');
    if (errors.length && cards.length || projectsError && !errors.length) {
      const retry = button('重新读取素材', 'ns-text-button', () => loadResources(true)); retry.id = 'ns-resource-retry'; $('ns-resource-status').append(retry);
    }
  }
  function loadPreview(url) {
    const request = ++previewRequest, previous = $('ns-preview-image'), image = node('img'), status = $('ns-preview-status');
    image.id = 'ns-preview-image'; image.alt = previous.alt; image.hidden = true; previous.replaceWith(image); $('ns-preview-retry').hidden = true;
    $('ns-preview-meta').textContent = '';
    status.dataset.state = 'loading'; status.textContent = '正在读取原图…'; $('ns-preview-dialog').setAttribute('aria-busy', 'true');
    image.onload = () => { if (request !== previewRequest) return; image.hidden = false; $('ns-preview-meta').textContent = image.naturalWidth + ' × ' + image.naturalHeight + ' px · 原图'; status.textContent = ''; status.dataset.state = 'idle'; $('ns-preview-dialog').setAttribute('aria-busy', 'false'); };
    image.onerror = () => { if (request !== previewRequest) return; image.hidden = true; status.dataset.state = 'error'; status.textContent = '原图暂时无法读取，可以重试或返回来源项目。'; $('ns-preview-retry').hidden = false; $('ns-preview-dialog').setAttribute('aria-busy', 'false'); };
    image.src = url;
  }
  function showPreview(p, asset) {
    $('ns-preview-source').hidden = false;
    previewFocus = {container: 'ns-assets', project: p.projectId, sha: asset.assetSha256, shape: asset.shapeId || '', action: 'preview'};
    previewSource = p.projectId; $('ns-preview-title').textContent = asset.name || '画布图片'; $('ns-preview-origin').textContent = '来源项目：' + (p.projectName || '未命名项目'); $('ns-preview-image').alt = asset.name || '画布图片预览';
    $('ns-preview-dialog').dataset.source = assetURL(p.projectId, asset.assetSha256); $('ns-preview-dialog').showModal(); loadPreview($('ns-preview-dialog').dataset.source);
  }
  $('ns-preview-retry').addEventListener('click', () => loadPreview($('ns-preview-dialog').dataset.source));
  $('ns-preview-dialog').addEventListener('close', () => { previewRequest += 1; $('ns-preview-image').onload = null; $('ns-preview-image').onerror = null; if (route.page === 'resources') restoreCardFocus(previewFocus); });
  $('ns-preview-close').addEventListener('click', () => $('ns-preview-dialog').close()); $('ns-preview-source').addEventListener('click', () => { $('ns-preview-dialog').close(); openProject(previewSource, 'materials'); });
  function openUploadDialog() { const target = resourceTab === 'images' ? resourceProject : ''; if (target && project(target) && !project(target).archivedAt) { openProject(target, 'upload'); return; } if (resourceTab !== 'images') selectResourceTab('images'); $('ns-brand-upload-file').click(); }
  $('ns-resource-upload').addEventListener('click', openUploadDialog); $('ns-upload-close').addEventListener('click', () => $('ns-upload-dialog').close()); $('ns-upload-form').addEventListener('submit', event => { event.preventDefault(); const id = $('ns-upload-target').value; if (!project(id)) return; $('ns-upload-dialog').close(); openProject(id, 'upload'); }); $('ns-upload-new').addEventListener('click', () => { $('ns-upload-dialog').close(); createProject(true, 'upload'); });
  document.querySelector('.ns-skip').addEventListener('click', event => { event.preventDefault(); $('ns-main').focus({preventScroll: true}); });
  $('ns-back').addEventListener('click', () => { if (navigationIndex > 0) history.back(); }); $('ns-forward').addEventListener('click', () => { if (navigationIndex < navigationMax) history.forward(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && route.page === 'resources' && resourceTab === 'images') loadResources(true); });
  document.documentElement.dataset.nvStudioReady = 'true';
  const homeStart = window.createHomeStart({api,node,button,notify,frameDocument,
    legacyBlocked:() => createBusy || createUncertain || recoveryDecisionBusy,
    composing:() => homeComposing, reloadProjects:() => loadProjects(true),project,openProject,
    current:entry => frames.get(entry.id) === entry && route.page === 'workspace' && route.projectId === entry.id && activeId === entry.id && !entry.slot.inert,
    goHome:() => go('/home'),goProjects:() => go('/projects'),invalidateAssets:id => assetCache.delete(id),
    refreshImportedFrame:entry => {
      if (frames.get(entry.id) !== entry || activeId !== entry.id || route.page !== 'workspace') return;
      clearTimeout(entry.timer); entry.focusCleanup?.(); entry.slot.remove(); frames.delete(entry.id); ensureWorkspace(entry.id);
    },
    showRequirements:entry => { entry.pendingPanel = 'requirements'; panelCommand(entry); }
  });
  const debug = Object.freeze({projectName: id => project(id)?.projectName, async confirmBrandLeave() {
    if (homeComposing) throw new Error('请先完成首页的中文输入，再切换品牌。');
    const brief = $('ns-home-brief').value;
    if ((brief || storage.get(briefKey)) && (!storage.set(briefKey, brief) || storage.get(briefKey) !== brief)) throw new Error('首页需求暂存未确认，请保留当前页面，恢复存储空间后再切换品牌。');
    if (typeof homeStart.confirmLeave !== 'function') throw new Error('首页图片保存组件尚未准备完成，请重新打开当前页面后再切换品牌。');
    await homeStart.confirmLeave();
    if (homeComposing || $('ns-home-brief').value !== brief) throw new Error('首页需求有新的修改，请确认输入完成后再切换品牌。');
  }, snapshot() { return {homeStart:homeStart.snapshot(), route: routePath(), activeProjectId: activeId, lastProjectId: lastWorkspaceId, stateLoaded: metaLoaded, stateRevision: savedState.revision, profileDirty, brandDirty, favoritesDirty, metadataConflict: metaConflict || metaUncertain, metadataBusy: metaBusy || stateLoading, createBusy, projectCount: projects.length, archivedCount: projects.filter(p => p.archivedAt).length, libraryScope, archiveBusy, renameBusy, resourcesBusy, resourcesError, frames: [...frames.values()].map(entry => { const r = entry.frame.getBoundingClientRect(); return {projectId: entry.id, ready: entry.ready, active: entry.slot.dataset.active === 'true', inert: entry.slot.inert, visibility: getComputedStyle(entry.slot).visibility, geometry: {x: r.x, y: r.y, width: r.width, height: r.height}}; })}; }});
  Object.defineProperty(window, 'NovartStudio', {value: debug, writable: false, configurable: false});
  window.addEventListener('pagehide', () => { focusReturnIntent = null; frames.forEach(entry => entry.focusCleanup?.()); }, {once: true});
  restoreRecovery(); initializeNavigation(); metaControls(); fillMetaForms(); activateRoute(); lastActivatedPath = currentPath(); loadState();
})();
