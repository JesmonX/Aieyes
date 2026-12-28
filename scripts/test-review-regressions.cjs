// Regression cases with delayed RPCs, partial data and a minimum-size settings window.
const assert = require('node:assert/strict');
const http = require('node:http'), path = require('node:path');
const {chromium, webkit} = require('../apps/desktop/node_modules/playwright');
const {fixture} = require('./workspace-ui-fixture.cjs');
const {serveWebRoot} = require('./ui-test-helpers.cjs');

function capturePageErrors(page) {
  const errors = [];
  page.on('pageerror', error => {
    // WebKit/Linux reports this native notification when nested observed grids
    // settle across frames. Keep reporting every other error, including script exceptions.
    if (error.message !== 'ResizeObserver loop completed with undelivered notifications.') errors.push(error.message);
  });
  return errors;
}

async function verify(page, url) {
  page.setDefaultTimeout(8000);
  const errors = capturePageErrors(page);
  await page.addInitScript(fixture, {
    platform: 'windows', initialSettings: {
      serverAlerts: {enabled: false, cpuPercent: 87.5, memoryPercent: 95.3, durationSeconds: 90},
      serverForegroundRefreshSeconds: 30, serverRefreshSeconds: 30
    }
  });
  await page.goto(url);
  await page.evaluate(() => AieyesApp.ready);
  const click = s => page.locator(s).click();
  const open = section => page.evaluate(section => openSettings({category: 'general', section}), section);
  const emit = failed => page.evaluate(async failed => {
    const sessions = ['codex', 'claude'].map(provider => ({provider, id: provider, machine: '本机',
      machineId: 'local', workspace: '/test/' + provider, phase: 'working', updatedAt: Date.now()/1000}));
    const info = await __TAURI__.core.invoke('desktop_info');
    await navigationFixture.emit('desktop:status', {...info, sessions: failed ? sessions.slice(0, 1) : sessions,
      unavailable: failed, sources: failed ? [{provider:'claude',machineId:'host',state:'degraded',error:'SSH 连接失败'},
        {provider:'cursor',machineId:'local',state:'healthy',processRunning:true}] : []});
  }, failed);
  await click('nav [data-page=sessions]');
  await emit(false);
  await click('.session-agent-menu > summary');await click('[data-session-provider=codex]');
  await emit(true);
  await page.locator('.session-failures').waitFor();
  assert(await page.locator('[data-session-list=processes]').isVisible());

  await click('nav [data-page=analysis]');
  await page.waitForFunction(() => !state.dashboardPending);
  await page.evaluate(() => {
    const original = __TAURI__.core.invoke;
    window.failQuery = true;
    __TAURI__.core.invoke = async (command, args) => {
      if (args?.method === 'dashboard' && window.failQuery) throw Error('模拟查询失败');
      if (args?.method === 'webhooks.test') await new Promise(resolve => window.finishTest = resolve);
      return original(command, args);
    };
  });
  const model = page.locator('#model + .win-select-trigger .win-select-label');
  await model.waitFor();
  assert(await model.evaluate(label => label.clientWidth >= label.scrollWidth));
  await page.locator('#days').selectOption('30');
  await page.locator('#analysis-query-error').waitFor();
  assert.match(await page.locator('#analysis-query-error').innerText(), /今日|今天/);
  await page.evaluate(() => window.failQuery = false);
  await click('[data-query-action=restore]');
  await page.waitForFunction(() => state.days === 1 && !state.dashboardPending && !state.dashboardError);
  assert(await page.locator('#analysis-query-error').isHidden());

  await click('nav [data-page=servers]');
  await page.waitForFunction(() => state.hosts[0]?.sample);
  assert.deepEqual(await page.evaluate(() => [15, 45].map(age => {
    state.hosts[0].sample.timestamp = Date.now()/1000 - age;
    return serverViewSnapshot().issues;
  })), [0, 1]);
  await open('notifications');
  await click('[name=serverAlertsEnabled]');
  await page.waitForFunction(() => navigationFixture.settings.serverAlerts.enabled && !state.settingsSaving);
  assert.deepEqual(await page.evaluate(() => navigationFixture.settings.serverAlerts),
    {enabled:true, cpuPercent:87.5, memoryPercent:95.3, durationSeconds:90});

  await open('webhooks');
  await click('#webhook-add');
  const submit = async address => {
    await page.fill('#field-webhookUrl', address);
    await click('#editor-form button[type=submit]');
    await page.locator('#editor[open]').waitFor({state: 'detached'});
  };
  await submit('https://first.invalid');
  await click('[data-webhook-test]');
  await page.waitForFunction(() => !!window.finishTest);
  await click('[data-webhook-edit]');
  await submit('https://second.invalid');
  await page.evaluate(() => window.finishTest());
  await page.waitForFunction(() => navigationFixture.webhookTests?.length);
  assert.equal(await page.locator('.webhook-test').count(), 0);
  await page.evaluate(() => navigationFixture.holdSave = true);
  await click('#webhooks-enabled');
  await page.waitForFunction(() => !!navigationFixture.releaseSave);
  assert(await page.locator('[data-webhook-event]').first().isDisabled());
  await page.evaluate(() => navigationFixture.releaseSave());
  await page.waitForFunction(() => !document.querySelector('[data-webhook-event]').disabled);

  await page.setViewportSize({width:640, height:440});
  await open('appearance');
  const search = page.locator('#settings-search-modal input, #settings-search');
  await search.fill('刷新');
  await search.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '');
  assert(await search.evaluate(el => el === document.activeElement));
  await search.fill('刷新');
  await click('[data-settings-tab=hosts]');
  assert.equal(await search.count(), 0, 'only the general settings page carries the search box');
  assert(await page.locator('#settings-panel').isVisible());
  await click('#sidebar-settings-search');
  assert.equal(await search.inputValue(), '');
  assert(await search.evaluate(el => el === document.activeElement), 'the sidebar entry opens and focuses the search box');
  for (const [term, selector] of [['服务器后台','#field-serverRefreshSeconds'], ['会话提示音','[name=needsInputSound]']]) {
    await search.fill(term);
    await search.press('Enter');
    await page.waitForFunction(selector => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect?.height && rect.top >= 32 && rect.bottom <= innerHeight;
    }, selector);
  }
  for (const term of ['Codex','Claude','密钥','导入','声音','GPU']) {
    assert(await page.evaluate(term => AieyesSettingsIndex.search(term).length, term), term);
  }
  assert.equal(await page.evaluate(() => AieyesSettingsIndex.search('飞书')[0].page), 'channels');
  await search.fill('Codex');
  await search.press('Enter');
  await page.locator('.agent-more summary').waitFor();
  assert.equal(await page.locator('[data-settings-agent]:visible').count(), 0);
  await click('.agent-more summary');
  await page.fill('[data-agent-search]', 'Claude');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => state.settingsAgent === 'claude');
  assert.deepEqual(errors, []);
}

// Exercise draft identity across async saves, delayed queries and live snapshots.
async function verifyAuditFixes(page, url) {
  page.setDefaultTimeout(12000);
  const errors = capturePageErrors(page);
  await page.addInitScript(fixture, {platform: 'windows', initialSettings: {}});
  await page.goto(url);
  await page.evaluate(() => AieyesApp.ready);
  const click = s => page.locator(s).click();
  const open = (category, section) => page.evaluate(target => openSettings(target), {category, section});
  const ready = () => page.waitForFunction(() => !state.busy && !state.settingsCommitting);
  await page.evaluate(() => {
    const original = __TAURI__.core.invoke;
    window.imports = [];
    __TAURI__.core.invoke = async (command, args) => {
      if (args?.method === 'prices.recalculate') {
        await new Promise(resolve => window.releasePrice = resolve);
        return {};
      }
      if (args?.method === 'pets.import') {
        imports.push(args.params.input);
        throw Error('Test import failure');
      }
      return original(command, args);
    };
  });
  const mapping = async (model, id) => {
    await page.evaluate(() => document.querySelector('#model-mapping-section').open = true);
    await page.fill('#field-mappingModel', model);
    await page.fill('#field-mappingId', id);
  };
  const release = async () => {
    await page.evaluate(() => {window.releasePrice();window.releasePrice = null;});
    await ready();
  };
  await open('prices');
  await mapping('first', 'provider/one');
  await click('#reprice');
  await page.waitForFunction(() => window.releasePrice);
  await mapping('second', 'provider/two');
  await release();
  assert.equal(await page.inputValue('#field-mappingModel'), 'second');
  await open('hosts');
  assert.match(await page.innerText('#settings-save-bar'), /模型价格/);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => state.settingsTab === 'prices');
  assert.equal(await page.inputValue('#field-mappingId'), 'provider/two');
  await page.evaluate(() => navigationFixture.failSave = true);
  await click('#mapping-form > button');
  await page.locator('#settings-retry-save').waitFor();
  const patches = () => page.evaluate(() => navigationFixture.calls.filter(c => c.args?.method === 'settings.patch').length);
  const beforeRetry = await patches();
  await page.evaluate(() => navigationFixture.failSave = false);
  await click('#settings-retry-save');
  await ready();
  assert.equal(await patches(), beforeRetry + 1);
  assert.deepEqual(await page.evaluate(() => state.settings.modelMappings), {first:'provider/one', second:'provider/two'});
  assert.equal(await page.inputValue('#field-mappingModel'), '');
  await click('#reprice');
  await page.waitForFunction(() => window.releasePrice);
  await click('nav [data-page=analysis]');
  await release();
  await page.waitForFunction(() => !state.dashboardPending);
  assert.deepEqual(await page.evaluate(() => [state.page, state.saveError]), ['analysis', '']);
  await page.evaluate(() => navigationFixture.holdDashboard = true);
  await page.locator('#days').selectOption('30');
  await page.waitForFunction(() => navigationFixture.releaseDashboard);
  assert.match(await page.innerText('#analysis-query-error'), /正在更新.*今日/);
  await page.evaluate(() => navigationFixture.releaseDashboard());
  await page.waitForFunction(() => !state.dashboardPending);
  assert(await page.locator('#analysis-query-error').isHidden());

  await page.setViewportSize({width:640,height:440});
  await page.evaluate(() => notify('Test failure', 'error'));
  const hits = await page.locator('.filters .win-select-trigger').evaluateAll(buttons => buttons.map(button => {
    const r = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
  }));
  assert(hits.length >= 3 && hits.every(Boolean), JSON.stringify(hits));
  await click('.message-close');
  await page.keyboard.press('Control+4');
  await page.waitForFunction(() => state.page === 'sessions');
  assert(await page.locator('nav [data-page=sessions]').evaluate(button => {
    const area = button.closest('nav').getBoundingClientRect(), r = button.getBoundingClientRect();
    return r.top >= area.top-1 && r.bottom <= area.bottom+1;
  }));
  await page.evaluate(() => {
    window.snapshot = {sessions:Array.from({length:200}, (_,i) => ({
      id:'session'+i, machineId:'local', provider:'codex', pid:123+i, phase:'working',
      turnStartedAt:Date.now()-1000, usage:{sessionTokens:123,turnTokens:1}
    }))};
    renderLiveSessions(snapshot);
  });
  const jump = page.locator('[data-focus-session=session1]');
  await jump.focus();
  assert(await page.evaluate(() => {
    const original = document.activeElement;
    snapshot.sessions[0].phase = 'thinking';
    renderLiveSessions(snapshot);
    return original === document.activeElement && original.isConnected;
  }));
  assert.equal(await page.locator('#session-list .live-row').count(), 0);
  await page.evaluate(() => {snapshot.sessions.splice(1,1);renderLiveSessions(snapshot);});
  assert(await page.evaluate(() => document.activeElement.hasAttribute('data-focus-session')));
  await click('nav [data-page=agent]');
  assert.equal(await page.locator('#session-list .live-row').count(), 199);
  await click('nav [data-page=sessions]');
  assert.equal(await page.locator('#session-list .live-row').count(), 0);
  await page.locator('[data-focus-session=session2]').focus();
  await page.evaluate(() => {
    snapshot.sessions = [];
    snapshot.sources = [{provider:'cursor',machineId:'local',state:'healthy',processRunning:true}];
    renderLiveSessions(snapshot);
  });
  assert(await page.locator('[data-session-list=processes] h2').evaluate(heading => document.activeElement === heading),
    'When the last actionable session disappears, focus moves to the remaining list heading');
  await page.setViewportSize({width:1120,height:800});
  await open('general', 'appearance');
  for (const [word, selector] of [['我的桌宠','#pet-library'], ['数码兽','#digimon-settings'], ['导入桌宠','#pet-import-input'], ['导入并使用','#pet-import-input']]) {
    // Results can open pages without their own search box; the sidebar entry brings it back.
    if (!await page.locator('#settings-search').count()) await page.locator('#sidebar-settings-search').click();
    await page.fill('#settings-search-modal input, #settings-search', word);
    await page.locator('[data-settings-result]').first().click();
    await page.waitForFunction(selector => document.querySelector(selector)?.contains(document.activeElement), selector);
  }
  await page.fill('#pet-import-input','first-example');
  await click('#import-pet');
  await page.fill('#pet-import-input','second-example');
  await click('#pet-import-retry');
  assert.deepEqual(await page.evaluate(() => imports), ['first-example','second-example']);
  await open('prices');
  await click('#add-price');
  await page.fill('#field-id','   ');
  await click('#editor-form button[type=submit]');
  assert(await page.locator('#editor').isVisible());
  await page.fill('#field-id',' vendor/model ');
  await page.fill('#field-input','  ');
  await page.fill('#field-output','0');
  await click('#editor-form button[type=submit]');
  await page.locator('#editor').waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(() => navigationFixture.calls.filter(c => c.args?.method === 'prices.save')
    .map(c => {const p = c.args.params.prices[0];return [p.id,p.input,p.output];})), [['vendor/model',null,0]]);
  await open('general', 'refresh');
  await page.fill('#field-refreshSeconds','0');
  await click('nav [data-page=sessions]');
  await page.waitForFunction(() => !!state.saveError);
  assert.equal(await page.evaluate(() => state.page), 'sessions');
  assert.deepEqual(errors, []);
}

(async () => {
  const server = http.createServer(serveWebRoot(path.resolve(__dirname, '../apps/desktop/web')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({locale:'zh-CN', viewport:{width:1120,height:800}});
        await verify(page, 'http://127.0.0.1:' + server.address().port);
        await page.close();
        const auditPage = await browser.newPage({locale:'zh-CN', viewport:{width:1120,height:800}, reducedMotion:'reduce'});
        await verifyAuditFixes(auditPage, 'http://127.0.0.1:' + server.address().port);
        console.log(engine.name(), 'review regressions passed');
      } finally {await browser.close();}
    }
  } finally {server.close();}
})().catch(error => {console.error(error);process.exitCode = 1;});
