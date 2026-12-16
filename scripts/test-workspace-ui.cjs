const {openGuide} = require('./ui-test-helpers.cjs');
const {openGeneralPage} = require('./ui-test-helpers.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('../apps/desktop/node_modules/playwright');
const {fixture}=require('./workspace-ui-fixture.cjs');
const {serveFont}=require('./ui-test-helpers.cjs');

async function checkScopedViews(page) {
  await page.setViewportSize({width: 1200, height: 800});
  for (const [language, all] of [['en', 'All'], ['zh-CN', '全部']]) {
    await page.evaluate(language => setLanguage(language), language);
    assert.equal(await page.locator('[data-overview-agent=""]').textContent(), all);
    const labels = page.locator('.quota-style-label:visible');
    await labels.first().waitFor();
    assert.equal(await labels.count(), 3);
    // Exercise the heading's actual available width independently of the screen.
    await page.locator('.quota-heading').evaluate(el => { el.style.width = '265px'; });
    await page.waitForFunction(() => !document.querySelector('.quota-heading').hasAttribute('data-show-labels'));
    assert.equal(await labels.count(), 0);
    await page.locator('.quota-heading').evaluate(el => el.style.removeProperty('width'));
    await labels.first().waitFor();
  }

  await page.evaluate(() => {
    state.page = 'servers';
    state.serverView = 'all';
    state.hostSelection = true;
    state.settings.localMonitor = null;
    state.settings.hosts = ['ok', 'failed', 'stale', 'off1', 'off2'].map(id => ({
      id, name: id, target: id, metrics: [], monitoringEnabled: !id.startsWith('off')
    }));
    state.hosts = [
      {id: 'ok', sample: {timestamp: Date.now()/1000}},
      {id: 'failed', error: 'offline'},
      {id: 'stale', sample: {timestamp: Date.now()/1000 - 30}}
    ];
    render();
  });
  for (const [view, count, ids] of [
    ['paused', 2, []], ['errors', 2, ['failed', 'stale']], ['ok', 1, ['ok']], ['all', 5, ['ok', 'failed', 'stale']]
  ]) {
    await page.locator(`[data-server-view="${view}"]`).click();
    assert.equal(await page.locator('.server-card').count(), count);
    assert.match(await page.locator('[data-server-count]').textContent(), new RegExp(view === 'all' ? '共 5 台主机' : `显示 ${count} 台，共 5 台`));
    assert.equal(await page.locator('#sample').isDisabled(), !ids.length);
    if (ids.length) {
      await page.locator('#sample').click();
      assert.deepEqual(await page.evaluate(() => navigationFixture.calls.filter(c => c.args?.method === 'hosts.sample').at(-1).args.params.hostIds), ids);
    }
  }
  assert.equal(await page.evaluate(() => {
    const observer = new MutationObserver(() => {});
    for (const pill of document.querySelectorAll('[data-host-status]')) observer.observe(pill, {attributes: true, childList: true, subtree: true});
    updateHostStatuses();
    const mutations = observer.takeRecords().length;
    observer.disconnect();
    return mutations;
  }), 0, 'Unchanged host status pills receive no DOM writes');
  await page.evaluate(() => {
    state.hosts.find(h => h.id === 'ok').sample.timestamp -= 12;
    updateHostStatuses();
  });
  await page.waitForFunction(() => document.querySelector('[data-host-status="ok"]').dataset.status === 'stale');

  await page.evaluate(() => navigatePage('analysis'));
  await page.evaluate(() => {
    const days = Array.from({length: 365}, (_, i) => ({
      ...state.dashboard.summary, key: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)
    }));
    state.dashboard.trendDays = days;
    state.dashboard.dayModels = days.flatMap(day => [
      {day: day.key, model: 'A', usage: {...day, total: 80000, cost: 4}},
      {day: day.key, model: 'B', usage: {...day, total: 20000, cost: 1, tokens: {input: 100, cacheRead: 300, cacheWrite: 0}}}
    ]);
    const prepare = prepareTrend;
    window.prepareCalls = 0;
    prepareTrend = (...args) => { window.prepareCalls++; return prepare(...args); };
    state.trendDayIndex = 0;
    render();
  });
  await page.locator('[data-trend-model="A"]').click();
  const builds = await page.evaluate(() => window.prepareCalls);
  await page.evaluate(() => { trendGrowth = performance.now(); drawTrend(); });
  await page.waitForFunction(() => trendGrowth === null);
  await page.locator('#trend').focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  assert.match(await page.locator('#trend-reading').textContent(), /2025-01-11.*20.0K Token · 1.00 USD.*75/);
  await page.waitForFunction(() => document.querySelector('#announcer')?.textContent === document.querySelector('#trend-reading')?.textContent);
  assert.equal(await page.evaluate(() => window.prepareCalls), builds);
  await page.locator('[data-trend-model="B"]').click();
  assert.equal(await page.locator('#trend-reading').textContent(), '未选择模型');

  await page.evaluate(() => {
    state.provider = 'codex'; state.model = 'fixture'; state.days = 365; state.dateRange = null;
    Object.assign(state.dashboard, {summary: {...state.dashboard.summary, total: 0}, dayModels: [], trendDays: [], heatmap: []});
    render();
  });
  await page.locator('#empty-range').click();
  await page.waitForFunction(() => !state.dashboardPending && state.dateRange?.kind === 'all');
  assert.deepEqual(await page.evaluate(() => [state.provider, state.model]), ['codex', 'fixture']);
  await page.evaluate(() => {
    Object.assign(state.dashboard, {summary: {...state.dashboard.summary, total: 0}, dayModels: [], trendDays: [], heatmap: []});
    render();
  });
  assert.equal(await page.locator('#empty-range').count(), 0);
  await page.evaluate(() => {
    renderLiveSessions({sessions: ['working', 'needsInput'].map((phase, i) => ({id: String(i), provider: 'codex', phase, updatedAt: Date.now()/1000}))});
    return navigatePage('sessions');
  });
  assert.match(await page.locator('[data-session-list="running"] h2').textContent(), /当前会话2/);
  for (const id of ['running', 'waiting']) assert.equal(await page.locator(`[data-session-phase="${id}"] b`).textContent(), '1');
}

(async()=>{
  const root=path.resolve(__dirname,'../apps/desktop/web'),out=path.resolve(__dirname,'../.local/ui-redesign-20261015/web');
  fs.mkdirSync(out,{recursive:true});
  const server=http.createServer((req,res)=>{
    if(serveFont(req,res))return;
    const file=path.join(root,path.basename(new URL(req.url,'http://local').pathname)||'index.html');
    if(!fs.existsSync(file)){res.writeHead(404).end();return;}
    res.setHeader('content-type',({'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png'})[path.extname(file)]||'text/plain');res.end(fs.readFileSync(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true}),url=`http://127.0.0.1:${server.address().port}`;
  const context=await browser.newContext({viewport:{width:1120,height:800},reducedMotion:'reduce'}),errors=[];
  await context.addInitScript(fixture,{platform:'windows'});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(String(e)));
  const snapshot=async(surface,name)=>{await surface.mouse.move(1,1);await surface.waitForTimeout(80);await surface.screenshot({animations:'disabled',path:path.join(out,name)});};
  try{
    await page.goto(url);await page.evaluate(()=>AieyesApp.ready);
    assert.equal(await page.evaluate(()=>state.chatgptWorkInstalled),false,'Older core responses without installation metadata remain compatible');
    const migration=await page.evaluate(()=>{
      const values=new Map([['aieyes.panel.view',JSON.stringify({provider:'agy',accountKey:'agy:old',days:7})],['aieyes.dashboard.filters.v2',JSON.stringify({provider:'codex',days:30,model:'old-model'})]]);
      const store={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)},preferences=AieyesViewState.create(store);
      const panel=preferences.read('panel');preferences.save('panel',{...panel,days:1});preferences.save('analysis',{...preferences.read('analysis'),days:90});
      return {panel,overview:preferences.read('overview'),analysis:preferences.read('analysis'),legacy:JSON.parse(values.get('aieyes.panel.view'))};
    });
    assert.equal(migration.panel.accountKey,'','Legacy account filters are cleared so shared Agent usage stays visible');
    assert.equal(migration.overview.days,1);assert.equal(migration.overview.model,'');assert.equal(migration.panel.days,1);assert.equal(migration.analysis.days,90);assert.equal(migration.legacy.days,7,'Migration preserves the old record');
    assert.equal(await page.locator('.brand > #sidebar-toggle').count(),1,'A separate icon button beside the brand toggles navigation');assert.equal(await page.locator('.brand .eye').evaluate(el=>el.closest('button')),null,'The logo is not a control');
    assert.equal(await page.locator('aside > #sidebar-toggle').count(),0,'No independent toggle row remains');
    await page.locator('#sidebar-toggle').focus();await page.keyboard.press('Space');
    assert.equal(await page.locator('#sidebar-toggle').getAttribute('aria-expanded'),'false');
    assert.equal(await page.locator('#sidebar-toggle').isVisible(),true,'The toggle remains available when collapsed');
    await page.reload();await page.evaluate(()=>AieyesApp.ready);
    assert.equal(await page.locator('#sidebar-toggle').getAttribute('aria-expanded'),'false','Collapse preference survives reload');
    await page.locator('#sidebar-toggle').click();
    await page.evaluate(()=>changeFilters({days:30,dateRange:{kind:'custom',start:'2026-09-01',end:'2026-09-30'},sourceId:'s-a0',model:'old-model'}));
    const todayQuery=await page.evaluate(()=>navigationFixture.calls.filter(c=>c.args?.method==='dashboard').at(-1).args.params);
    assert.equal(todayQuery.days,1);assert.equal(todayQuery.dateRange,null);assert.equal(todayQuery.sourceId,null);assert.equal(todayQuery.model,null);
    assert.match(await page.locator('.overview-usage').textContent(),/今日用量/);
    await page.evaluate(()=>{state.dashboard.summary.pricedTokens=1;render();});
    assert.equal(await page.locator('.overview-usage #repair-pricing').textContent(),'!');
    // Hints follow keyboard focus (:focus-visible), not focus moved after a pointer click.
    await page.keyboard.press('Shift');await page.locator('#repair-pricing').focus();
    await page.locator('#aieyes-tooltip').waitFor({state:'visible'});
    assert.match(await page.locator('#aieyes-tooltip').textContent(),/计价未完成/);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>loadDashboard());
    assert.equal(await page.locator('.overview-usage #repair-pricing').count(),0,'Complete pricing removes the warning');
    const fallbackSize=await page.evaluate(()=>{
      const el=document.createElement('div');el.innerHTML=providerMark('custom');document.body.append(el);
      const mark=el.querySelector('.provider-mark').getBoundingClientRect(),icon=el.querySelector('svg').getBoundingClientRect();el.remove();return [mark.width,icon.width];
    });
    assert(Math.abs(fallbackSize[1]/fallbackSize[0]-2/3)<.01,'Custom marks have the same optical size as the bundled logos');
    assert.equal(await page.locator('.quota-group').count(),3);
    assert.equal(await page.locator('.quota-group[data-provider=codex] .quota-group-heading strong').textContent(),'Codex · ChatGPT Work');
    await page.locator('[data-overview-agent="chatgpt-work"]').click();await page.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await page.evaluate(()=>navigationFixture.calls.filter(c=>c.args?.method==='dashboard').at(-1).args.params.provider),'chatgpt-work','Work requests its own usage filter');
    assert.equal(await page.locator('.quota-group').count(),1,'Work reuses a single Codex quota group');
    const workQuotaKeys=await page.locator('[data-quota]').evaluateAll(nodes=>nodes.map(node=>node.dataset.quota));
    assert.deepEqual(workQuotaKeys,Array.from({length:6},(_,i)=>'codex:a'+i));
    assert.equal(new Set(workQuotaKeys).size,workQuotaKeys.length,'Shared accounts are displayed only once');
    assert.equal(await page.evaluate(()=>navigationFixture.calls.some(c=>c.args?.method==='quotas.refresh'&&c.args.params?.provider==='chatgpt-work')),false,'Work has no separate quota request');
    await page.reload();await page.evaluate(()=>AieyesApp.ready);
    assert.equal(await page.evaluate(()=>state.provider),'chatgpt-work','Work selection survives preference migration and reload');
    await page.locator('[data-page=analysis]').click();await page.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await page.locator('#provider option[value="chatgpt-work"]').count(),1,'Analysis exposes Work separately');
    await page.locator('#provider').selectOption('chatgpt-work');await page.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await page.evaluate(()=>navigationFixture.calls.filter(c=>c.args?.method==='dashboard').at(-1).args.params.provider),'chatgpt-work');
    await page.locator('[data-page=agent]').click();await page.waitForFunction(()=>!state.dashboardPending);
    await page.locator('[data-overview-agent=""]').click();await page.waitForFunction(()=>!state.dashboardPending);
    await page.setViewportSize({width:1280,height:800});
    const groupBoxes=await page.locator('.quota-group').evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width};}));
    assert(Math.abs(groupBoxes[1].y-groupBoxes[2].y)<1,'Single-account providers share the second row at 1280px');
    assert(groupBoxes[1].x<groupBoxes[2].x,'Provider order is retained left to right');
    assert(Math.abs(groupBoxes[0].width-2*groupBoxes[1].width)<32,'Each single-account provider takes half the row');
    for(const width of [760,1120,1280,1390,1800]){
      await page.setViewportSize({width,height:800});
      const cards=await page.locator('.quota-group[data-single-account=true]').evaluateAll(groups=>groups.map(group=>({group:group.getBoundingClientRect().width,card:group.querySelector('.quota-card,.quota-placeholder').getBoundingClientRect().width})));
      for(const card of cards)assert(Math.abs(card.group-card.card)<1,`${width}px: a single-account card fills its provider group (${card.card}/${card.group})`);
    }
    await page.setViewportSize({width:760,height:800});
    const narrowBoxes=await page.locator('.quota-group').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().y));
    assert(narrowBoxes[2]>narrowBoxes[1],'Narrow windows stack groups');
    await page.setViewportSize({width:1120,height:800});
    assert.equal(await page.locator('.quota-disclosure[open]').count(),0,'new accounts start collapsed');
    assert.equal(await page.locator('[data-quota="codex:a0"] .quota-reset').first().isVisible(),true,'reset remains in summary');
    assert.equal(await page.locator('#trend').count(),0,'analysis is an independent page');
    assert.equal(await page.locator('#live-sessions').isVisible(),false,'completely idle sessions are hidden');
    await page.locator('[data-quota="codex:a0"] summary').first().click();
    assert.equal(await page.locator('[data-quota="codex:a0"] .quota-analysis').isVisible(),true);
    await page.locator('[data-quota="codex:a0"] .quota-analysis').click();
    assert.equal(await page.evaluate(()=>state.page),'analysis');
    assert.equal(await page.evaluate(()=>state.accountKey),'','Quota analysis opens without account filtering');
    assert.equal(await page.locator('#trend').count(),1);
    assert.equal(await page.locator('.donut').count(),1,'model distribution keeps its donut');
    const readings=await page.evaluate(()=>[0,1234,1234567,1234567890].map(total=>trendUsage({total,cost:1.234567,tokens:{input:0,output:0,cacheRead:0,cacheWrite:0}})));
    assert.match(readings[0],/^0 Token · 1\.23 USD/);assert.match(readings[1],/^1\.2K Token/);assert.match(readings[2],/^1\.23M Token/);assert.match(readings[3],/^1\.23B Token/);
    await page.locator('#trend').focus();
    assert.match(await page.locator('#trend-reading').textContent(),/70\.0K Token · 1\.00 USD/);
    // One spoken reading per move: the caption is not a live region, the canvas is an image tied to the table.
    assert.deepEqual(await page.evaluate(()=>({live:document.querySelector('#trend-reading').getAttribute('aria-live'),role:document.querySelector('#trend').getAttribute('role'),
      details:document.querySelector('#trend').getAttribute('aria-details'),table:!!document.getElementById('daily-usage'),heatTitle:document.querySelector('[data-heat-day]')?.hasAttribute('title')??false,
      heatLive:document.querySelector('.heat-reading')?.getAttribute('aria-live')??null})),{live:null,role:'img',details:'daily-usage',table:true,heatTitle:false,heatLive:null});
    assert(await page.locator('.model-legend > .model-key button').count()>0,'Leading models are visible by default');
    assert.equal(await page.locator('.legend .model .color').count()>0,true,'Model ring rows carry colour swatches');
    await page.evaluate(()=>{
      const first=state.dashboard.dayModels[0];
      state.dashboard.dayModels=[first,...Array.from({length:6},(_,i)=>({...first,model:'legend-'+i,usage:{...first.usage,total:(i+1)*9e5,cost:6-i}}))];
      render();
    });
    const topModels=()=>page.locator('.model-legend > .model-key button').evaluateAll(es=>es.map(el=>el.dataset.trendModel));
    assert.equal((await topModels())[0],'legend-5');
    const more=page.locator('.model-legend > details');
    assert.equal(await more.evaluate(el=>el.open),false);
    await more.locator('summary').click();
    const yearTable=await page.locator('.heat-table').count();if(yearTable)await page.locator('.heat-table > summary').first().click();
    await page.evaluate(()=>{render();state.cost=true;render();});
    assert.equal((await topModels())[0],'legend-0');
    assert.equal(await more.evaluate(el=>el.open),true,'The remaining legend stays open across renders and metric changes');
    if(yearTable)assert.equal(await page.locator('.heat-table').first().evaluate(el=>el.open),true,'Year table stays open');
    await page.evaluate(()=>{state.cost=!state.cost;render();});
    assert.match(await page.evaluate(()=>exactUsage({total:1234567,cost:1.234567,tokens:{}})),/1\.234567 USD/,'Exact details retain their precision');
    await page.evaluate(()=>changeFilters({model:'fixture',days:30}));
    await page.locator('[data-page=agent]').click();await page.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await page.evaluate(()=>state.accountKey),'');
    await page.locator('[data-overview-agent=claude]').click();await page.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await page.locator('.quota-group').count(),1);
    assert.equal(await page.locator('.active-filters,.panel-filter-summary').count(),0,'Overview selection needs no redundant filter row');
    await page.locator('[data-page=analysis]').click();await page.waitForFunction(()=>!state.dashboardPending);
    assert.deepEqual(await page.evaluate(()=>[state.provider,state.accountKey,state.model,state.days]),['codex','','fixture',30]);
    const panel=await context.newPage();panel.on('pageerror',e=>errors.push(String(e)));await panel.setViewportSize({width:450,height:720});
    await panel.goto(url+'/floating.html');await panel.evaluate(()=>AieyesApp.ready);
    await panel.locator('[data-overview-agent=deepseek]').click();await panel.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await panel.locator('.panel-filter-summary,.active-filters').count(),0);
    assert.match(await panel.locator('.overview-usage').textContent(),/今日用量/);
    await page.reload();await page.evaluate(()=>AieyesApp.ready);
    assert.equal(await page.evaluate(()=>state.provider),'claude','panel never writes overview preferences');
    await page.locator('[data-page=analysis]').click();await page.waitForFunction(()=>!state.dashboardPending);
    assert.deepEqual(await page.evaluate(()=>[state.accountKey,state.model,state.days]),['','fixture',30],'analysis survives reload independently');
    await panel.locator('#open-detail').click();
    const jump=await panel.evaluate(()=>navigationFixture.calls.filter(c=>c.command==='desktop_detail').at(-1).args.view);
    assert.equal(jump.page,'analysis');assert.equal(jump.provider,'deepseek');
    await page.evaluate(view=>navigationFixture.emit('desktop:detail-view',view),jump);
    assert.deepEqual(await page.evaluate(()=>[state.provider,state.accountKey,state.days]),['deepseek','',30],'context jump retains analysis date range');
    await page.evaluate(()=>navigationFixture.emit('desktop:detail-view',{page:'analysis',days:7}));
    assert.deepEqual(await page.evaluate(()=>[state.provider,state.days]),['deepseek',7],'A bridge context can change only its explicit fields');
    await page.locator('[data-settings-tab=integrations]').click();
    assert.equal(await page.locator('.settings-tabs').count(),0,'one sidebar owns navigation');
    assert.equal(await page.locator('.settings-subpage .settings-disclosure').count(),4);assert.equal(await page.locator('#capability-matrix:not([open])').count(),1,'The capability matrix starts collapsed');
    assert.equal(await page.locator('.settings-disclosure[open]').count(),1);
    await page.locator('#agent-section-machines > summary').click();
    await openGeneralPage(page, 'notifications');
    assert.equal(await page.locator('[data-general-section=notifications]').count(),1);
    await page.evaluate(()=>AieyesApp.openSettings({provider:'codex',section:'machines'}));
    assert.equal(await page.locator('#agent-section-machines').evaluate(e=>e.open),true,'deep links open the target disclosure');
    await openGuide(page);
    await page.locator('aside [data-settings-tab=wakeups]').click();
    assert.equal(await page.locator('#setup-return').textContent(),'配置向导');
    assert.equal(await page.locator('.wakeup-benefit').count(),0,'task controls replace the introductory paragraph');assert.equal(await page.locator('.help-note[data-help-title="执行规则"]').count(),1,'the rules live behind a help button beside the task actions');
    await page.locator('[data-page=agent]').click();await page.waitForFunction(()=>!state.dashboardPending);
    await page.locator('[data-overview-agent=""]').click();await page.waitForFunction(()=>!state.dashboardPending);
    await page.locator('[data-quota="codex:a0"] summary').first().click();
    const before=await page.locator('[data-quota="codex:a0"] details').first().evaluate(e=>e.open);
    await page.evaluate(()=>{const q={...navigationFixture.quotas[0],updatedAt:Date.now()/1000+10};applyQuotaSamples([q]);});
    assert.equal(await page.locator('[data-quota="codex:a0"] details').first().evaluate(e=>e.open),before,'background updates preserve disclosure');
    await page.locator('[data-persist-disclosure="quota-group:codex"] > summary').focus();
    await page.evaluate(()=>{const q=structuredClone(navigationFixture.quotas[0]);q.updatedAt=Date.now()/1000+20;q.windows[0].usedPercent=85;applyQuotaSamples([q]);});
    const failureBadge=page.locator('[data-quota-failures=codex]'),failurePopover=page.locator('#quota-failures-popover');
    assert.equal(await failureBadge.isVisible(),false,'High quota usage is not a query failure');
    await page.evaluate(()=>{const q=structuredClone(navigationFixture.quotas[0]);q.updatedAt=Date.now()/1000+30;q.windows[0].usedPercent=100;q.isAvailable=false;q.error=' \n ';applyQuotaSamples([q]);});
    assert.equal(await failureBadge.isVisible(),false,'Exhausted quota, insufficient balance and blank errors do not create a failure badge');
    await page.evaluate(()=>{const q=navigationFixture.quotas[0];q.updatedAt=Date.now()/1000+40;q.error='连接超时\n请重试 <script>window.failureInjected=true</script>\naccess_token=fixture-secret';applyQuotaSamples([q]);});
    assert.equal(await failureBadge.isVisible(),true,'Streamed query failures update the group warning');
    assert.match(await failureBadge.textContent(),/1 个账户查询失败/);
    assert.equal(await page.locator('[data-persist-disclosure="quota-group:codex"] > summary').evaluate(el=>el===document.activeElement),true,'Updating warning counts preserves group focus');
    const groupOpen=await page.locator('.quota-group[data-provider=codex]').evaluate(el=>el.open);
    await failureBadge.click();
    assert.equal(await failurePopover.isVisible(),true);
    assert.equal(await page.locator('.quota-group[data-provider=codex]').evaluate(el=>el.open),groupOpen,'Opening the failure list does not toggle the account group');
    assert.match(await failurePopover.textContent(),/Codex 账户 0/);
    assert.match(await failurePopover.textContent(),/连接超时\n请重试 <script>/);
    assert.equal(await page.evaluate(()=>window.failureInjected),undefined,'Failure text is escaped');
    assert.equal((await failurePopover.innerHTML()).includes('fixture-secret'),false,'Failure presentation keeps existing credential redaction');
    await page.keyboard.press('Escape');
    assert.equal(await failurePopover.isVisible(),false);
    assert.equal(await failureBadge.evaluate(el=>el===document.activeElement),true,'Escape returns focus to the opener');
    await page.locator('[data-persist-disclosure="quota-group:codex"] > summary strong').click();
    assert.equal(await page.locator('.quota-group[data-provider=codex]').evaluate(el=>el.open),false,'The group can collapse without opening its failure list');
    await failureBadge.focus();await page.keyboard.press('Enter');
    assert.equal(await page.locator('.quota-group[data-provider=codex]').evaluate(el=>el.open),false,'Keyboard activation also opens failures from a collapsed group');
    await page.keyboard.press('Escape');
    await page.locator('[data-persist-disclosure="quota-group:codex"] > summary strong').click();await failureBadge.focus();
    await page.keyboard.press('Enter');
    await page.evaluate(()=>{navigationFixture.holdQuotaRefresh=true;navigationFixture.quotas[0].error='仍然连接失败';});
    await failurePopover.locator('[data-quota-failure-retry]').click();
    await page.waitForFunction(()=>typeof navigationFixture.releaseQuotaRefresh==='function');
    assert.equal(await failurePopover.locator('[data-quota-failure-retry]').isDisabled(),true,'An in-flight retry cannot be submitted twice');
    assert.match(await failurePopover.locator('[data-quota-failure-retry]').textContent(),/查询中/);
    assert.equal(await page.evaluate(()=>navigationFixture.calls.filter(c=>c.args?.method==='quotas.refresh').at(-1).args.params.accountId),'a0','Retry targets the failed account');
    await page.evaluate(()=>navigationFixture.releaseQuotaRefresh());await page.waitForFunction(()=>!state.quotaBusy);
    assert.match(await failurePopover.textContent(),/仍然连接失败/,'A failed retry updates the displayed reason');
    await page.evaluate(()=>{delete navigationFixture.quotas[0].error;navigationFixture.quotas[0].updatedAt=Date.now()/1000+50;});
    await failurePopover.locator('[data-quota-failure-retry]').click();await page.waitForFunction(()=>!state.quotaBusy);
    assert.match(await failurePopover.textContent(),/当前没有查询失败的账户/);
    assert.equal(await failureBadge.isVisible(),false,'A successful retry clears the warning immediately');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-persist-disclosure="quota-group:codex"] > summary').evaluate(el=>el===document.activeElement),true,'A recovered opener returns focus to the group');
    await page.evaluate(()=>{for(const q of navigationFixture.quotas.slice(0,2)){q.updatedAt=Date.now()/1000+60;q.error='网络不可用 '+q.accountId;}applyQuotaSamples(navigationFixture.quotas.slice(0,2));});
    assert.match(await failureBadge.textContent(),/2 个账户查询失败/);
    await page.evaluate(()=>changeFilters({accountKey:'codex:a1'}));await page.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await page.evaluate(()=>state.accountKey),'','Account filters cannot hide shared usage');
    assert.match(await failureBadge.textContent(),/2 个账户查询失败/,'All account failures stay visible');
    await failureBadge.click();assert.equal(await failurePopover.locator('[data-quota-failure-row]').count(),2);
    assert.match(await failurePopover.textContent(),/Codex 账户 1/);
    await page.keyboard.press('Escape');
    await failureBadge.click();
    await failurePopover.locator('[data-quota-failure-settings="codex:a1"]').focus();
    await page.evaluate(()=>{window.preservedFailureRow=document.querySelector('[data-quota-failure-row="codex:a1"]');const q=navigationFixture.quotas[0];delete q.error;q.updatedAt=Date.now()/1000+70;applyQuotaSamples([q]);});
    assert.match(await failureBadge.textContent(),/1 个账户查询失败/);
    assert.equal(await page.evaluate(()=>document.querySelector('[data-quota-failure-row="codex:a1"]')===window.preservedFailureRow),true,'Background changes retain existing failure rows');
    assert.equal(await failurePopover.locator('[data-quota-failure-settings="codex:a1"]').evaluate(el=>el===document.activeElement),true,'Background changes preserve list focus');
    await failurePopover.locator('[data-quota-failure-settings="codex:a1"]').click();
    assert.equal(await page.evaluate(()=>state.page),'settings');
    assert.match(await page.locator('.account-config h2').textContent(),/Codex 账户 1/,'Account settings opens the exact failed account');
    await page.evaluate(()=>{delete navigationFixture.quotas[1].error;navigationFixture.quotas[1].updatedAt=Date.now()/1000+80;});
    await page.locator('[data-page=agent]').click();await page.waitForFunction(()=>!state.dashboardPending);
    await page.locator('[data-persist-disclosure="quota-group:codex"] > summary').focus();
    await page.evaluate(()=>loadDashboard());
    assert.equal(await page.locator('[data-persist-disclosure="quota-group:codex"] > summary').evaluate(el=>el===document.activeElement),true,'Background refresh preserves group focus');
    await page.evaluate(()=>renderLiveSessions({sessions:[{id:'wait',provider:'codex',machine:'本机',phase:'needsInput',updatedAt:Date.now()/1000}],sources:[]}));
    assert.equal(await page.locator('#live-sessions').isVisible(),true);assert.match(await page.locator('#live-sessions summary').textContent(),/Codex 正在等你回复.*Codex · 本机 · 已等待 \d+ 秒/,'the folded strip names who is waiting and for how long');
    // Project and turn time: running turns tick, finished turns freeze, unknown turns fall back to the update time.
    await page.evaluate(()=>{document.querySelector('#live-sessions').open=true;const now=Date.now();renderLiveSessions({sessions:[
      {id:'run',provider:'codex',machine:'本机',phase:'working',updatedAt:now/1000,workspace:'/work/aieyes',turnStartedAt:now-75000},
      {id:'done',provider:'claude',machine:'本机',phase:'complete',updatedAt:now/1000,workspace:'/work/site/',turnStartedAt:now-200000,turnEndedAt:now-188000},
      {id:'lost',provider:'codex',machine:'本机',phase:'unknown',updatedAt:now/1000,turnStartedAt:now-9000}],sources:[]});});
    const detail=id=>page.locator(`.live-row:has([data-turn-ticking="${id}"]) .session-detail, .live-row .session-detail`).filter({hasText:id==='run'?'aieyes':id==='done'?'site':'最后更新'}).first().textContent();
    assert.match(await detail('run'),/^aieyes · 本轮 1m1[5-6]s$/);assert.match(await detail('done'),/^site · 本轮 0m12s$/);assert.match(await detail('lost'),/^最后更新 /);
    await page.waitForTimeout(2100);await page.evaluate(()=>AieyesSessions.tick());
    assert.match(await page.locator('[data-turn-ticking="run"]').textContent(),/1m1[7-9]s/,'A running turn keeps counting');
    assert.match(await page.locator('.session-detail',{hasText:'site'}).textContent(),/0m12s/,'A finished turn stays frozen');
    assert.equal(await page.locator('[data-turn-ticking]').count(),1,'Only the running turn ticks');
    assert.equal(await page.evaluate(()=>AieyesSessions.elapsedText(3725)),'1h02m');
    // Joined tokens: missing turn tokens and missing output speed are omitted, not shown as zero.
    assert.equal(await page.evaluate(()=>AieyesSessions.usageText({usage:{sessionTokens:1234567,turnTokens:8400,outputTokensPerSecond:41.6}})),'会话 1.23M · 本轮 8.4K Token · 42 tok/s');
    assert.equal(await page.evaluate(()=>AieyesSessions.usageText({usage:{sessionTokens:900}})),'会话 900');
    assert.match(await page.evaluate(()=>AieyesSessions.usageText({usage:{sessionTokens:1,outputTokensPerSecond:0.4}})),/<1 tok\/s$/);
    assert.doesNotMatch(await page.evaluate(()=>AieyesSessions.usageText({usage:{sessionTokens:1,outputTokensPerSecond:0}})),/tok\/s/);
    assert.equal(await page.evaluate(()=>AieyesSessions.usageText({usage:{sessionTokens:1000,turnTokens:300,measuredOutputTokensPerSecond:12.4}})),'会话 1.0K · 本轮 300 Token · 部分 12 tok/s');
    const usageDetail = await page.evaluate(()=>AieyesSessions.usageHelp({subagentCount:2,usage:{sessionTokens:1000,turnTokens:300,turnOutputTokens:100,timedOutputTokens:40,untimedRequests:1,measuredOutputTokensPerSecond:40,session:{input:200,output:100,cacheRead:600,cacheWrite:100},turn:{input:100,output:100,cacheRead:100,cacheWrite:0}}}));
    assert.match(usageDetail,/缓存读取 600/);assert.match(usageDetail,/40%/);assert.match(usageDetail,/2 个子 Agent/);
    await page.evaluate(()=>{const now=Date.now();renderLiveSessions({sessions:[{id:'u',provider:'codex',machine:'本机',phase:'working',updatedAt:now/1000,turnStartedAt:now-1000,usage:{sessionTokens:2000,turnTokens:300}}],sources:[]});});
    assert.equal(await page.locator('.session-usage').textContent(),'会话 2.0K · 本轮 300 Token');
    assert.match(await page.locator('.session-usage').getAttribute('title'),/含首字等待/);
    // Local rows with a process focus their window; SSH rows are information only.
    await page.evaluate(()=>{window.focusCalls=[];const invoke=__TAURI__.core.invoke;__TAURI__.core.invoke=async(command,args)=>command==='focus_session'?(focusCalls.push(args),{outcome:'application',name:'Terminal'}):invoke(command,args);
      const now=Date.now();renderLiveSessions({sessions:[{id:'local',provider:'codex',machine:'本机',machineId:'local',phase:'working',updatedAt:now/1000,pid:4321,processStart:99},{id:'ssh',provider:'codex',machine:'GPU',machineId:'h1',phase:'working',updatedAt:now/1000,pid:77}],sources:[]});});
    assert.equal(await page.locator('[data-focus-session]').count(),1,'SSH sessions are not clickable');
    await page.locator('[data-focus-session="local"]').focus();await page.keyboard.press('Enter');
    await page.waitForFunction(()=>focusCalls.length===1);
    assert.deepEqual(await page.evaluate(()=>focusCalls[0]),{pid:4321,processStart:99,provider:'codex',nativeSession:'',client:'',workspace:'',machineId:'local'});
    await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('已激活 Terminal，未定位到具体窗口'));
    await page.evaluate(()=>AieyesSessions.focusSession('ssh'));
    assert.equal(await page.evaluate(()=>focusCalls.length),1,'Even direct invocation cannot focus a remote PID');
    await page.evaluate(()=>{const now=Date.now();renderLiveSessions({sessions:[{id:'desktop-thread',nativeSession:'01234567-89ab-4cde-8f01-23456789abcd',provider:'chatgpt-work',machineId:'local',phase:'complete',updatedAt:now/1000,workspace:'/work/aieyes'}],sources:[]});});
    assert.equal(await page.locator('[data-focus-session="desktop-thread"]').count(),1,'A known desktop thread can open without a live process');
    assert.match(await page.locator('.session-detail').textContent(),/#6789abcd/);
    await page.locator('[data-focus-session="desktop-thread"]').click();
    await page.waitForFunction(()=>focusCalls.length===2);
    assert.equal(await page.evaluate(()=>focusCalls[1].nativeSession),'01234567-89ab-4cde-8f01-23456789abcd');
    assert.equal(await page.evaluate(()=>AieyesSessions.canFocus({machineId:'local',pid:0})),false);
    assert.equal(await page.evaluate(()=>AieyesSessions.threadLink({machineId:'local',provider:'chatgpt-work',nativeSession:'01234567-89ab-4cde-8f01-23456789abcd?prompt=bad'})),null);
    await page.evaluate(()=>renderLiveSessions({sessions:[],sources:[{sourceId:'trae-ide',provider:'trae',machineId:'local',state:'healthy',processRunning:true},{sourceId:'cn-ide',provider:'trae-cn',machineId:'local',state:'healthy',processRunning:false}]}));
    assert.equal(await page.locator('#live-sessions').isVisible(),true);
    assert.equal(await page.locator('#session-summary').textContent(),'IDE 运行状态');
    assert.equal(await page.locator('#session-list [data-process-provider]').count(),2);
    assert.match(await page.locator('[data-process-provider="trae"]').textContent(),/IDE 正在运行/);
    assert.match(await page.locator('[data-process-provider="trae-cn"]').textContent(),/IDE 未运行/);
    assert.match(await page.locator('#session-list').textContent(),/会话数量未知/);
    assert.equal(await page.locator('#session-warning').isVisible(),false);
    assert.equal(await page.locator('#session-attention').count(),0,'Encrypted IDE status is not a retriable session error');
    assert.equal(await page.locator('.session-counts').textContent(),'','An app process does not create a conversation count');
    await page.evaluate(()=>renderLiveSessions({sessions:[],sources:[{provider:'codex',machineId:'local',state:'failed',error:'fixture'}]}));
    assert.equal(await page.locator('#session-attention').isVisible(),true,'source failures remain visible while idle');
    await page.locator('[data-page=analysis]').click();await page.waitForFunction(()=>!state.dashboardPending);
    assert.equal(await page.locator('#session-attention').isVisible(),false);
    await snapshot(page,'analysis-light.png');
    const overviewGeometry=[];
    for(const dark of [false,true]){
      await page.evaluate(dark=>{state.settings.appearance.theme=dark?'dark':'light';render();},dark);
      await page.locator('[data-page=agent]').click();await page.waitForFunction(()=>!state.dashboardPending);
      await page.evaluate(()=>(window.pageScroller?.()??document.scrollingElement).scrollTo(0,0));await snapshot(page,`overview-${dark?'dark':'light'}.png`);
      overviewGeometry.push(await page.locator('aside,.brand,main,.overview-usage,.quota-card').evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})));
      await panel.locator('[data-overview-agent=""]').click();await panel.waitForFunction(()=>!state.dashboardPending);
      await panel.evaluate(dark=>{state.settings.appearance.theme=dark?'dark':'light';render();},dark);
      await snapshot(panel,`panel-${dark?'dark':'light'}.png`);
    }
    assert.deepEqual(overviewGeometry[0],overviewGeometry[1],'Switching light/dark changes colors without changing layout');
    const iconTransparency=await page.evaluate(async()=>{
      return Promise.all(['cursor','grok','zcode'].map(async name=>{
        const img=new Image();img.src='provider-'+name+'.png';await img.decode();
        const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
        const data=ctx.getImageData(0,0,img.width,img.height).data;
        return {name,cornerAlpha:data[3],hasInk:data.some((n,i)=>i%4===3&&n>0)};
      }));
    });
    assert(iconTransparency.every(icon=>icon.cornerAlpha===0&&icon.hasInk),'New official marks retain transparency');
    const position=await panel.evaluate(()=>{const body=document.querySelector('.panel-body');body.scrollTop=180;return body.scrollTop;});
    assert(position>0,'Fixture exercises a scrollable panel');
    await panel.evaluate(()=>loadDashboard());
    assert.equal(await panel.locator('.panel-body').evaluate(el=>el.scrollTop),position,'Refresh preserves reading position');
    await panel.reload();await panel.evaluate(()=>AieyesApp.ready);
    await panel.waitForFunction(position=>Math.abs(document.querySelector('.panel-body').scrollTop-position)<=1,position).catch(async error=>{
      console.error('Panel restore diagnostics',await panel.evaluate(position=>({expected:position,actual:document.querySelector('.panel-body').scrollTop,height:document.querySelector('.panel-body').scrollHeight,viewport:document.querySelector('.panel-body').clientHeight,key:viewKey(),saved:viewPreferences.position(viewKey()),ready:state.dashboardPending,fonts:document.fonts.status}),position));
      throw error;
    });
    await panel.locator('#token-summary').click();
    const tokenBounds=await panel.evaluate(()=>{const body=document.querySelector('.panel-body').getBoundingClientRect(),pop=document.querySelector('#token-popover').getBoundingClientRect();return {inside:pop.top>=body.top&&pop.bottom<=body.bottom&&pop.left>=0&&pop.right<=innerWidth};});
    assert(tokenBounds.inside,'Token details fit above the footer, including from the bottom of the quota list');
    await snapshot(panel,'panel-token-details.png');await panel.locator('#token-summary').click();
    await panel.evaluate(()=>document.querySelector('.panel-body').scrollTop=0);
    await page.setViewportSize({width:640,height:440});
    await openGeneralPage(page, 'appearance');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'minimum width does not overflow');
    await openGeneralPage(page, 'updates');assert.equal(await page.locator('[data-general-section=updates]').count(),1,'sidebar scroll reaches its last category');
    await snapshot(page,'settings-small.png');
    await panel.setViewportSize({width:450,height:440});
    assert.equal(await panel.locator('#panel-settings').isVisible(),true,'short panel keeps its footer visible');
    await snapshot(panel,'panel-short.png');
    await panel.evaluate(()=>{for(const q of navigationFixture.quotas.filter(q=>q.provider==='codex')){q.updatedAt=Date.now()/1000+100;q.error='连接超时。'+('服务器返回的详细原因需要完整展示。'.repeat(30));}applyQuotaSamples(navigationFixture.quotas);});
    assert.match(await panel.locator('[data-quota-failures=codex]').textContent(),/5 个账户查询失败/,'Panel failures only count selected accounts');
    await panel.locator('[data-quota-failures=codex]').click();
    const popupBounds=await panel.locator('#quota-failures-popover').evaluate(el=>{const r=el.getBoundingClientRect(),body=document.querySelector('.panel-body').getBoundingClientRect();return {inside:r.top>=body.top&&r.bottom<=body.bottom&&r.left>=0&&r.right<=innerWidth,scrolls:el.scrollHeight>el.clientHeight};});
    assert(popupBounds.inside&&popupBounds.scrolls,'Long failure lists scroll within a short panel');
    await panel.locator('#quota-failures-popover [data-quota-failure-settings]').first().focus();
    const popupScroll=await panel.locator('#quota-failures-popover').evaluate(el=>{el.scrollTop=140;return el.scrollTop;});
    await panel.evaluate(()=>loadDashboard());
    assert.equal(await panel.locator('#quota-failures-popover').evaluate(el=>el.scrollTop),popupScroll,'Background refresh preserves failure-list scroll');
    await snapshot(panel,'panel-query-failures.png');
    await panel.locator('#quota-failures-popover [data-quota-failure-settings]').first().click();
    const settingsJump=await panel.evaluate(()=>navigationFixture.calls.filter(c=>c.command==='desktop_action').at(-1).args.action);
    assert.equal(JSON.parse(settingsJump.slice('settings-target:'.length)).accountKey,'codex:a0','Panel account settings carries the failed account to the main window');
    await panel.emulateMedia({forcedColors:'active'});await snapshot(panel,'panel-high-contrast.png');
    const scopedPage = await context.newPage();
    scopedPage.on('pageerror', e => errors.push(String(e)));
    await scopedPage.goto(url);await scopedPage.evaluate(() => AieyesApp.ready);
    await scopedPage.locator('[data-page=agent]').click();
    await scopedPage.waitForFunction(() => !state.dashboardPending);
    await checkScopedViews(scopedPage);
    await scopedPage.close();
    assert.deepEqual(errors,[]);
    console.log('Workspace UI: independent filters/context jumps, grouped quota summaries, disclosures, sessions, unified settings, persistence and minimum sizes passed');
  }finally{await browser.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
