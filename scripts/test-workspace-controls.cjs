// Check the controls against an isolated engine. No account, scheduled job or proxy is touched.
const assert = require('node:assert/strict');
const { chromium } = require('../apps/desktop/node_modules/playwright');
const { createPreviewServer } = require('./desktop-preview/server.cjs');

(async () => {
  const host = createPreviewServer();
  await new Promise(resolve => host.server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: {width:1700,height:1240}, timezoneId:'Asia/Shanghai', locale:'zh-CN' });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    let frame;
    async function open(scenario = 'workspace') {
      await page.goto('http://127.0.0.1:' + host.server.address().port + '/?platform=windows&scenario=' + scenario);
      await page.waitForFunction(() => document.querySelector('#app').dataset.ready === 'true');
      frame = page.frame({url:/\/app\/index\.html/});
      await frame.evaluate(() => AieyesApp.ready);
      await page.selectOption('#zoom','1');
    }
    const click = selector => frame.locator(selector).first().click();
    const settings = tab => frame.evaluate(category => AieyesApp.openSettings(
      ['wakeups','hosts','pets'].includes(category) ? {category} : {category:'general',section:category}), tab);

    await open();
    const order = () => frame.evaluate(() => state.dashboard.quotaOrder);
    const original = await order();
    const styles = frame.locator('.quota-style-switch button');
    assert.deepEqual(await styles.evaluateAll(items => items.map(b => b.dataset.quotaStyle)), ['card','dial','tile']);
    for (const mode of ['dial', 'tile', 'card']) {
      await click('[data-quota-style="' + mode + '"]');
      assert.equal(await frame.locator('.quota-style-switch [aria-pressed=true]').getAttribute('data-quota-style'),mode);
      assert.ok(await frame.locator(mode === 'card' ? '.quota-groups' : '.quota-rings[data-style="' + mode + '"]').first().isVisible());
    }
    assert.deepEqual(await order(), original);
    await frame.evaluate(() => AieyesApp.navigatePage('analysis'));
    const before = await frame.evaluate(() => state.dateRange);
    const cell = index => frame.locator('[data-heat-day]').nth(index);
    await cell(300).scrollIntoViewIfNeeded();
    await cell(300).hover();
    await page.mouse.down();
    await cell(278).hover();
    await page.mouse.up();
    assert.equal(await frame.locator('.in-range[data-heat-day]').count(), 23);
    await frame.locator('#quota-dialog[open] #day-detail-apply').waitFor();
    assert.equal(await frame.locator('#day-detail-prev').count(),0);
    assert.equal(await frame.locator('.day-kpi-tile').count(),3);
    await click('#quota-close');
    await click('.heat-range .actions button:last-child');
    assert.deepEqual(await frame.evaluate(() => state.dateRange), before);
    await click('.heat-range > button');
    const dates = await frame.locator('.heat-range input').evaluateAll(inputs => inputs.map(i => i.value));
    await click('.heat-range .actions button:nth-of-type(2)');
    await click('#day-detail-apply');
    assert.deepEqual(await frame.evaluate(() => state.dateRange), {kind:'custom',start:dates[0],end:dates[1]});

    await open();
    await frame.evaluate(() => AieyesApp.navigatePage('analysis'));
    await click('[data-health=on]');
    await frame.evaluate(() => {
      const days = Array.from({length:30},(_,i) => '2026-12-'+String(i+1).padStart(2,'0'));
      const stats = v => ({p10:v*.5,p25:v*.7,p50:v,p75:v*1.4,p90:v*1.6,p95:v*1.8,p99:v*2,min:1,max:v*3,n:12,mean:v*1.2});
      renderModelHealth({days,rows:days.map(day => ({day,model:'test-model',agent:'',speed:stats(35),ttft:stats(800)}))});
    });
    await frame.locator('#health-speed svg').hover();
    const readings = await frame.locator('.health-reading').allTextContents();
    assert.equal(readings[0].slice(0,10), readings[1].slice(0,10));
    assert.match(readings[0], /35.0 tok\/s/);
    assert.match(readings[1], /0.80 s/);
    await settings('hosts');
    assert.ok(await frame.locator('.machine-head').isVisible());
    await settings('desktop');
    await frame.evaluate(() => {
      const original = window.api;
      window.api = (method,params) => method === 'sessions.interaction.inspect'
        ? {sessionId:params.sessionId,canRespond:true,kind:'approval',adapter:'tmux'} : original(method,params);
    });
    await click('[data-check-cap]');
    await frame.locator('#interaction-capabilities tbody').waitFor();
    assert.doesNotMatch(await frame.innerText('#interaction-capabilities'), /tmux/);
    const references = await frame.locator('#interaction-capabilities td:first-child small').allTextContents();
    assert.ok(references.length >= 2 && references[0] !== references[1]);
    const jumps = await frame.locator('[data-jump-interaction]').allTextContents();
    assert.ok(jumps.length && jumps.every(label => label === '设置' || label === 'Settings'));
    await page.evaluate(() => {
      const model = PreviewHost.model, base = model.engine.bind(model);
      const key = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
      model.engine = (method,params) => method !== 'wakeups.status' ? base(method,params) : {
        ...base(method,params),history:[
          {status:'success',startedAt:Date.now()/1000,manual:true},
          {status:'success',startedAt:Date.now()/1000,scheduledSlot:key+':08:00'},
          {status:'failed',startedAt:Date.now()/1000}
        ]
      };
    });
    await settings('wakeups');
    await click('#wake-day summary');
    await click('.wake-pairs summary');
    assert.equal(await frame.locator('.wake-account .run-state').count(),2);
    assert.equal(await frame.locator('.wake-account .run-state[data-status=success]').count(),1);
    const history = await frame.locator('.wake-pairs tbody tr td:first-child').allTextContents();
    assert.deepEqual(history.slice(-2), ['手动','未匹配']);
    await click('[data-wake-action=edit]');
    const hour = i => frame.locator('select[data-wake-time="'+i+'"][data-time-part=hour]');
    await hour(1).selectOption('12');
    assert.match(await frame.innerText('#wake-overlap'), /重叠 30 分钟/);
    await hour(0).selectOption('23');
    await hour(1).selectOption('01');
    assert.match(await frame.innerText('#wake-overlap'), /重叠 150 分钟/);

    await open();
    // A four-hour wall-clock gap spans three or five hours at DST transitions.
    await page.evaluate(() => {PreviewHost.model.data.wakeups[0].deployment.timezone = 'America/New_York';});
    await settings('wakeups');
    await click('[data-wake-action=edit]');
    await frame.evaluate(() => {Date.now = () => Date.parse('2026-03-08T12:00Z');});
    await hour(0).selectOption('00');
    await hour(1).selectOption('04');
    assert.match(await frame.innerText('#wake-overlap'), /重叠 90 分钟/);
    await frame.evaluate(() => {Date.now = () => Date.parse('2026-11-01T12:00Z');});
    await hour(1).selectOption('03');
    assert.match(await frame.innerText('#wake-overlap'), /重叠 30 分钟/);
    await open();
    await settings('advanced');
    await click('.sampling-row summary');
    assert.match(await frame.locator('.sampling-row details').first().innerText(), /最近检查点/);
    await settings('appearance');
    const icon = frame.locator('.tray-preview-icon');
    const box = await icon.boundingBox();
    await icon.click({position:{x:box.width/2,y:box.height*0.8}});
    assert.equal(await frame.locator('#tray-preview button').last().getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await settings('network');
    await frame.evaluate(() => {
      const original = window.api;
      window.api = (method,params) => method !== 'network.test' ? original(method,params) : {
        status:'failed',mode:'system',testedAt:Date.now()/1000,
        sites:[{url:'https://name:secret@fixture.invalid/?token=secret',error:'timeout secret'}]
      };
    });
    await click('#app-proxy-test');
    await frame.locator('.proxy-sites div').first().waitFor();
    const result = await frame.locator('.proxy-sites').first().innerText();
    assert.equal(await frame.locator('.proxy-sites div span').first().innerText(), 'fixture.invalid');
    assert.equal(await frame.locator('.proxy-sites div b').first().innerText(), '连接超时');
    assert.doesNotMatch(result,/secret|0 ms/);
    await frame.locator('#field-proxyTestUrls').dispatchEvent('input');
    assert.equal(await frame.locator('.proxy-sites').first().getAttribute('data-stale'),'旧配置的测试结果');
    await settings('pets');
    await frame.locator('#digimon-always-progress').waitFor({state:'attached'});
    await frame.evaluate(() => AieyesDigimonSettings.update({
      ...parent.PreviewHost.model.data.digimon,trainingLineId:'gabumon',trainingTokens:90000000,trainingTokensToNext:60000000,
      availableLines:[{id:'agumon',name:'亚古兽系',state:'inProgress'},{id:'gabumon',name:'加布兽系',state:'inProgress'}]
    }));
    assert.match(await frame.innerText('.digimon-pair > div:first-child'), /桌面外观/);
    assert.match(await frame.innerText('.digimon-pair > div:last-child'), /加布兽系[\s\S]*60.0M/);
    assert.equal(await frame.locator('#digimon-training').inputValue(), 'gabumon');
    await open('empty');
    await click('[data-setup-goal=quota]');
    assert.match(await frame.innerText('.setup-sample'), /示例数据[\s\S]*65%/);
    await click('[data-setup-goal=usage]');
    assert.match(await frame.innerText('.setup-sample'), /450K/);
    assert.doesNotMatch(await frame.innerText('.setup-guide'), /添加账户并完成认证/);
    assert.deepEqual(errors, []);
    console.log('Workspace controls passed');
  } finally {await browser.close();await host.close();}
})().catch(error => {console.error(error);process.exitCode=1;});
