// Same inputs and viewport: default Windows/Linux content must have the same final styles.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {chromium} = require('../apps/desktop/node_modules/playwright');
const {createPreviewServer, seed} = require('./desktop-preview/server.cjs');
const {Model} = require('./desktop-preview/model.js');
const contract = require('../docs/core-contracts.json');
const output = path.resolve(__dirname, '../.build/ui-unification');

async function preferenceChecks() {
  let fail = false;
  const model = new Model(seed('multi', 'windows'), contract.methods, contract.providers, {save() {if (fail) throw Error('disk full');}});
  assert.equal(model.desktop.petHideInFullscreen, true, 'old preferences default to hiding in fullscreen');
  await model.invoke('desktop_pet_hide_in_fullscreen', {enabled: false});
  const restarted = new Model(model.data, contract.methods, contract.providers);
  assert.equal(restarted.desktop.petHideInFullscreen, false, 'explicit choice survives restart');
  fail = true;
  await assert.rejects(model.invoke('desktop_pet_hide_in_fullscreen', {enabled: true}), /disk full/);
  assert.equal(model.desktop.petHideInFullscreen, false, 'failed persistence rolls the live preference back');
  assert.equal(model.data.desktop.petHideInFullscreen, false);
}

(async () => {
  await preferenceChecks();
  fs.mkdirSync(output, {recursive: true});
  const host = createPreviewServer();
  await new Promise(resolve => host.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${host.server.address().port}`;
  const browser = await chromium.launch();
  const reports = [];
  try {
    for (const surface of ['main', 'panel']) {
      for (const width of surface === 'main' ? [1120, 640] : [450, 360]) {
        for (const theme of ['light', 'dark']) {
          const styles = {};
          for (const platform of ['windows', 'linux']) {
            const page = await browser.newPage({viewport: {width: 1500, height: 1050}, reducedMotion: 'reduce'}), errors = [];
            page.on('pageerror', error => errors.push(String(error)));
            await page.goto(`${origin}/?platform=${platform}&scenario=multi&surface=${surface}`);
            await page.waitForFunction(() => document.querySelector('#app').dataset.ready === 'true');
            const frame = page.frames().find(f => f.url().includes('/app/'));
            await frame.evaluate(() => AieyesApp.ready);
            await page.locator('#width').fill(String(width));await page.locator('#width').dispatchEvent('change');
            await page.locator('#height').fill(String(surface === 'main' ? 800 : 720));await page.locator('#height').dispatchEvent('change');
            await page.locator('#zoom').selectOption('1');
            await frame.evaluate(theme => {state.settings.appearance.theme = theme;AieyesTheme.apply(state.settings.appearance);}, theme);
            await frame.evaluate(() => document.fonts.ready);
            await frame.locator('.quota-card').first().waitFor();
            styles[platform] = await frame.evaluate(() => {
              const selectors = ['body', '.quota-heading h2', '.subscription-badge', '.agent-selector', '.agent-selector button[aria-pressed=true]', '.quota-style-switch > button', '.quota-card', '.overview-usage', '.stat-label', '.stat-value'];
              const keys = ['fontSize', 'fontWeight', 'lineHeight', 'borderRadius', 'minHeight', 'padding', 'backgroundColor', 'backgroundImage', 'color', 'boxShadow', 'borderWidth'];
              return Object.fromEntries(selectors.map(selector => {
                const el = document.querySelector(selector);if (!el) return [selector, null];
                const computed = getComputedStyle(el);return [selector, Object.fromEntries(keys.map(key => [key, computed[key]]))];
              }));
            });
            assert.equal(styles[platform].body.fontSize, '15px');
            assert(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${platform} ${surface} ${width}: horizontal overflow`);
            if (surface === 'main' && width === 1120 && theme === 'light') {
              const quota = await frame.evaluate(() => {
                const q = used => ({windows: [{usedPercent: used}]});
                return [110, 120, -20, 40].map(used => quotaSortValue(q(used), 'remaining'));
              });
              assert.deepEqual(quota, [0, 0, 100, 60]);
              assert.equal(await frame.evaluate(() => quotaSortValue({meters: [{used: Number.MAX_VALUE, total: Number.MIN_VALUE}]}, 'remaining') === Infinity), true, 'nonfinite meter percentages are unknown');
              const commands = await frame.evaluate(() => {
                const host = {username: 'alice', target: 'host.example', port: 2222, identityFile: "/tmp/key's file"};
                return [AieyesUI.sshCommand(host, 'linux'), AieyesUI.sshCommand(host, 'windows'), AieyesUI.sshCommand({target: '-host'})];
              });
              assert.deepEqual(commands, ["ssh -p 2222 -i '/tmp/key'\\''s file' alice@host.example", "ssh -p 2222 -i '/tmp/key''s file' alice@host.example", 'ssh -- -host']);
              await frame.evaluate(() => AieyesApp.openSettings({category: 'general', section: 'appearance'}));
              const ring = frame.locator('#field-menuQuotaRingEnabled');await ring.uncheck();
              for (const name of ['menuQuotaRingFirst', 'menuQuotaRingSecond']) assert(await frame.locator(`[name=${name}]`).isDisabled());
              assert(await frame.locator('#tray-ring-hint').isVisible());
              await ring.check();
              for (const name of ['menuQuotaRingFirst', 'menuQuotaRingSecond']) assert(await frame.locator(`[name=${name}]`).isEnabled());
              await frame.evaluate(() => AieyesApp.openSettings({category: 'pets'}));
              const fullscreen = frame.locator('#pet-hide-fullscreen');
              if (platform === 'windows') {
                assert(await fullscreen.isChecked());
                await fullscreen.uncheck();await frame.waitForFunction(() => !document.querySelector('#pet-hide-fullscreen').disabled);
                assert.equal(await page.evaluate(() => PreviewHost.model.desktop.petHideInFullscreen), false);
                await page.evaluate(() => {PreviewHost.model.fail = 'save';PreviewHost.model.delay = 200;});
                await fullscreen.check();assert(await fullscreen.isDisabled(), 'in-flight save locks the toggle');
                await frame.waitForFunction(() => !document.querySelector('#pet-hide-fullscreen').disabled);
                assert.equal(await fullscreen.isChecked(), false, 'failed save restores the last value');
                await page.evaluate(() => {PreviewHost.model.fail = 'none';PreviewHost.model.delay = 0;});
                assert((await frame.evaluate(() => AieyesSettingsIndex.search('fullscreen'))).some(row => row.title === '全屏时隐藏'));
              } else {
                assert.equal(await fullscreen.count(), 0, 'unsupported Linux hosts do not offer fullscreen detection');
                assert.equal((await frame.evaluate(() => AieyesSettingsIndex.search('fullscreen'))).length, 0);
              }
              await frame.evaluate(() => AieyesApp.navigatePage('agent'));
              await frame.evaluate(() => notify(''));
            }
            await page.locator('#app').screenshot({path: path.join(output, `${surface}-${width}-${theme}-${platform}.png`)});
            assert.deepEqual(errors, []);
            await page.close();
          }
          reports.push({surface, width, theme, styles});
          assert.deepEqual(styles.windows, styles.linux, `${surface} ${width} ${theme}: Windows/Linux default styles`);
        }
      }
    }
    fs.writeFileSync(path.join(output, 'styles.json'), JSON.stringify(reports, null, 2));
    console.log('Platform consistency: 16 appearance cases, quota boundaries, SSH quoting, dependent controls and fullscreen preferences passed.');
  } finally {await browser.close();await host.close();}
})().catch(error => {console.error(error);process.exitCode = 1;});
