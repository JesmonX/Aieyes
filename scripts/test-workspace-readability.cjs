// Regressions found in the native Windows review: retained copy, identifiers, source labels and units.
const assert = require('node:assert/strict');
const http = require('node:http'), path = require('node:path');
const {chromium} = require('../apps/desktop/node_modules/playwright');
const {fixture} = require('./workspace-ui-fixture.cjs');
const {serveWebRoot, openGeneralPage} = require('./ui-test-helpers.cjs');

function reviewFixture() {
  const {settings, quotas} = navigationFixture;
  const host = settings.hosts[0];host.id = '56617f20-157f-4acb-9402-0123456789ab';host.name = '144';
  settings.sources[0].hostId = host.id;settings.sources[0].name = `Codex · ${host.id}`;
  settings.sources[1].hostId = host.id;settings.sources[1].name = 'Codex';
  settings.sources[2].hostId = host.id;settings.sources[2].name = 'Training <img src=x> & "Custom"';
  settings.sources[3].name = 'Codex · 本机';
  quotas[0].name = settings.accounts[0].name = 'very.long.account.identifier.for.readability@example.com';
  quotas[0].identity = {email: 'another.long.account.identifier.for.readability@example.com'};
  navigationFixture.whatsNew = {version: '0.2.18', updated: true, notes: '# 中文\n- 测试更新\n# English\n- Test update'};
  window.savedSourceNames = JSON.stringify(settings.sources);
}

(async () => {
  const server = http.createServer(serveWebRoot(path.resolve(__dirname, '../apps/desktop/web')));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch();
  try {
    for (const platform of ['windows', 'linux']) for (const panel of [false, true]) {
      const context = await browser.newContext({viewport: {width: panel ? 450 : 1294, height: 840}, reducedMotion: 'reduce'});
      const page = await context.newPage(),errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.addInitScript(fixture, {platform});await page.addInitScript(reviewFixture);
      await page.goto(`http://127.0.0.1:${server.address().port}/${panel ? 'floating.html' : 'index.html'}`);
      await page.evaluate(() => AieyesApp.ready);
      await page.evaluate(async () => {await AieyesTheme.loadFonts();await document.fonts.ready;});
      const banner = page.locator('#whats-new .whats-new-banner'),open = banner.locator('[data-whats-new-open]');
      await banner.waitFor();
      await open.focus();await open.evaluate(el => window.retainedBannerButton = el);
      await page.evaluate(() => setLanguage('en'));
      assert.equal(await open.textContent(), await page.evaluate(() => AieyesI18n.t('查看本次更新')));
      assert.match(await banner.textContent(), /Updated to v0\.2\.18/);
      assert.equal(await banner.locator('[data-whats-new-dismiss]').getAttribute('aria-label'), await page.evaluate(() => AieyesI18n.t('关闭提示')));
      assert(await page.evaluate(() => document.activeElement === window.retainedBannerButton), 'locale updates retain the focused button');
      await page.evaluate(() => {state.page = 'servers';render();});
      assert(await banner.isHidden());
      await page.evaluate(async () => {await setLanguage('zh-CN');state.page = 'agent';render();});
      assert.equal(await open.textContent(), '查看本次更新', 'a hidden banner receives the current language when shown again');
      assert(await open.evaluate(el => el === window.retainedBannerButton), 'navigation does not replace the retained banner');

      // The actual card layout, including its long secondary email, must fit one text line.
      for (const theme of ['light', 'dark']) for (const width of panel ? [450, 360] : [1294, 980, 640]) {
        await page.setViewportSize({width, height: 840});
        await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
        const labels = await page.locator('.quota-card').first().locator('.quota-name,.quota-email').evaluateAll(nodes => nodes.map(el => ({
          text: el.textContent, title: el.title, height: el.getBoundingClientRect().height,
          lineHeight: parseFloat(getComputedStyle(el).lineHeight), right: el.getBoundingClientRect().right, viewport: innerWidth,
        })));
        assert.equal(labels.length, 2, 'both account name and email are exercised');
        for (const label of labels) {
          assert.equal(label.title, label.text, 'the complete identifier remains in the tooltip');
          assert(label.height <= label.lineHeight + 1, `${platform}/${panel}/${width}/${theme}: ${label.text} has no orphan line`);
          assert(label.right <= label.viewport, 'identifier stays inside the viewport');
        }
      }

      if (!panel) {
        await page.evaluate(() => AieyesApp.navigatePage('analysis'));
        const labels = () => page.locator('#source option').allTextContents();
        assert.deepEqual((await labels()).slice(1, 5), ['Codex · 144', 'Codex · 144', 'Training <img src=x> & "Custom"', 'Codex · 本机']);
        assert.equal(await page.locator('#source img').count(), 0, 'custom labels are escaped');
        await page.locator('#source').selectOption('s-a0');
        await page.waitForFunction(() => state.appliedFilters?.sourceId === 's-a0');
        await page.evaluate(() => {state.settings.hosts[0].name = 'Renamed host';render();});
        assert.equal(await page.locator('#source').inputValue(), 's-a0', 'display names do not change source IDs or selections');
        assert.equal((await labels())[1], 'Codex · Renamed host');
        assert.match(await page.evaluate(() => appliedScope()), /Codex · Renamed host/);
        assert.equal(await page.locator('.active-filters button').first().textContent(), 'Codex · Renamed host', 'the selected filter chip uses the same readable name');
        await page.evaluate(() => setLanguage('en'));
        assert.equal((await labels())[4], `Codex · ${await page.evaluate(() => AieyesI18n.t('本机'))}`);
        const fallbacks = await page.evaluate(() => {
          const label = (source, hosts) => AieyesUI.sourceLabel({provider: 'codex', name: 'Codex', ...source}, hosts);
          return [label({hostId: 'gone', lastMachineName: 'Retired host', machineBinding: 'unbound'}, []), label({hostId: 'missing'}, []), label({hostId: 'host'}, [{id: 'host', name: '', target: 'dev.example'}]), label({name: 'Custom · host', hostId: 'host'}, [{id: 'host', name: 'Renamed'}])];
        });
        assert.deepEqual(fallbacks, ['Codex · Retired host', 'Codex · missing', 'Codex · dev.example', 'Custom · host']);
        assert(await page.evaluate(() => JSON.stringify(state.settings.sources) === window.savedSourceNames), 'saved names are unchanged');

        for (const language of ['zh-CN', 'en']) for (const width of [1294, 640]) {
          await page.setViewportSize({width, height: width === 640 ? 440 : 840});
          await page.evaluate(language => setLanguage(language), language);
          await openGeneralPage(page, 'refresh');
          const fields = await page.locator('.field-with-unit').evaluateAll(nodes => nodes.map(el => {
            const input = el.querySelector('input').getBoundingClientRect(),unit = el.querySelector('span').getBoundingClientRect();
            return {width: input.width, aligned: Math.abs(input.y + input.height / 2 - unit.y - unit.height / 2) <= 1, gap: unit.x - input.right};
          }));
          assert.equal(fields.length, 4);
          for (const field of fields) {assert(field.width <= 113 && field.width > 60);assert(field.aligned && field.gap >= 0, 'the unit stays alongside the short numeric field');}
        }
        await page.evaluate(() => AieyesApp.navigatePage('agent'));
      }
      await page.locator('[data-whats-new-dismiss]').click();
      await page.evaluate(() => setLanguage('zh-CN'));
      assert(await banner.isHidden(), 'changing language does not resurrect a dismissed update');
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('Workspace readability: retained bilingual banner, single-line account identifiers, source labels and numeric units passed');
  } finally {await browser.close();await new Promise(resolve => server.close(resolve));}
})().catch(error => {console.error(error);process.exitCode = 1;});
