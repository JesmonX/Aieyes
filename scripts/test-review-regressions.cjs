// Regression cases with delayed RPCs, partial data and a minimum-size settings window.
const assert = require('node:assert/strict');
const http = require('node:http'), path = require('node:path');
const {chromium, webkit} = require('../apps/desktop/node_modules/playwright');
const {fixture} = require('./workspace-ui-fixture.cjs');
const {serveWebRoot} = require('./ui-test-helpers.cjs');

async function verify(page, url) {
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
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
  await click('[data-session-provider=codex]');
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
  const search = page.locator('#settings-search');
  await search.fill('刷新');
  await search.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '');
  assert(await search.evaluate(el => el === document.activeElement));
  await search.fill('刷新');
  await click('[data-settings-tab=hosts]');
  assert.equal(await search.inputValue(), '');
  assert(await page.locator('#settings-panel').isVisible());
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

(async () => {
  const server = http.createServer(serveWebRoot(path.resolve(__dirname, '../apps/desktop/web')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({locale:'zh-CN', viewport:{width:1120,height:800}});
        await verify(page, 'http://127.0.0.1:' + server.address().port);
        console.log(engine.name(), 'review regressions passed');
      } finally {await browser.close();}
    }
  } finally {server.close();}
})().catch(error => {console.error(error);process.exitCode = 1;});
