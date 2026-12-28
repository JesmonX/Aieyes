// Windows interface styles (style-*.css, styles.js): runtime switching from the header menu and the
// settings page, per-style motion, reduced motion, layout invariance and the Linux fallback.
const assert = require('node:assert/strict');
const { chromium } = require('../apps/desktop/node_modules/playwright');
const { createPreviewServer } = require('./desktop-preview/server.cjs');
const STYLES = ['glass', 'hud', 'console', 'vitals'];
// Blocks whose boxes must not move when the style changes (appearance only).
const BLOCKS = ['aside', 'main', 'main > header', '#live-sessions', '#content > *', '.card', '.stat', '.quota-card', '.quota-window', '.resource-bar', 'aside nav button', '.agent-selector', '.agent-selector button'];

async function open(browser, origin, { platform = 'windows', reducedMotion = 'no-preference' } = {}) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 }, reducedMotion });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {if (message.type() === 'error') errors.push(message.text());});
  await page.goto(`${origin}/?platform=${platform}`);
  await page.waitForFunction(() => document.querySelector('#app')?.dataset.ready === 'true', null, { timeout: 20000 });
  const frame = page.frame({ url: /\/app\/index\.html/ });
  await frame.evaluate(() => AieyesApp.ready);
  // Count view transitions.
  await frame.evaluate(() => {window.__transitions = 0;const real = document.startViewTransition?.bind(document);if (real) document.startViewTransition = (callback) => {window.__transitions++;return real(callback);};});
  return { page, frame, errors };
}
const pick = async (frame, id) => {
  await frame.locator('[data-theme-menu] > summary').first().click();
  await frame.locator(`[data-style-choice=${id}]`).first().click();
  await frame.waitForFunction((id) => document.documentElement.dataset.style === id && !state.themeSaving, id);
};
const boxes = (frame) => frame.evaluate(async (selectors) => {
  await document.fonts.ready;
  const out = {};
  for (const selector of selectors) document.querySelectorAll(selector).forEach((el, i) => {const r = el.getBoundingClientRect();if (r.width || r.height) out[selector + '#' + i] = [r.x, r.y, r.width, r.height].map(Math.round);});
  return out;
}, BLOCKS);
// The first page-cascade animation after a page change: its keyframes and timing.
const cascade = (frame) => frame.evaluate(async () => {
  await AieyesApp.navigatePage('analysis');
  const animate = Element.prototype.animate;
  let motion = null;
  Element.prototype.animate = function (frames, timing) {
    const animation = animate.call(this, frames, timing);
    if (!motion && animation.id === 'page' && this.parentElement?.id === 'content') {
      motion = { frames: animation.effect.getKeyframes(), duration: animation.effect.getTiming().duration };
    }
    return animation;
  };
  try { await AieyesApp.navigatePage('agent'); } finally { Element.prototype.animate = animate; }
  return motion;
});

(async () => {
  const host = createPreviewServer();await new Promise((r) => host.server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${host.server.address().port}`;
  const browser = await chromium.launch();
  try {
    const { page, frame, errors } = await open(browser, origin);
    assert.equal(await frame.evaluate(() => document.documentElement.dataset.style), 'default');
    const defaultMotion = await cascade(frame);
    assert(defaultMotion, 'default: page cascade runs');
    assert.equal(defaultMotion.duration, 300);assert.equal(defaultMotion.frames[0].transform, 'translateY(10px)');
    await frame.evaluate(() => new Promise((r) => setTimeout(r, 900)));
    const before = await boxes(frame);
    const seen = new Set();
    for (const id of STYLES) {
      await pick(frame, id);
      assert.equal(await frame.evaluate(() => state.settings.appearance.style), id);
      assert.equal(await page.evaluate(() => PreviewHost.model.data.settings.appearance.style), id);
      assert.equal(await frame.locator(`[data-style-choice=${id}]`).first().getAttribute('aria-checked'), 'true');
      await frame.evaluate(() => document.fonts.ready);
      assert.deepEqual(await frame.evaluate(() => [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family)), [], `${id}: fonts load`);
      assert(await frame.evaluate(() => document.querySelectorAll('.quota-window[data-style-level]').length > 0) || id === 'glass' || id === 'console', `${id}: quota windows are tagged`);
      const motion = await cascade(frame);
      assert(motion, `${id}: page cascade runs`);
      seen.add(JSON.stringify([motion.duration, motion.frames[0].transform, motion.frames[0].clipPath ?? null, motion.frames.length]));
      await frame.evaluate(() => new Promise((r) => setTimeout(r, 1200)));
      const after = await boxes(frame);
      assert.equal(after['.agent-selector#0'][2], before['.agent-selector#0'][2], `${id}: the Agent filter keeps its width`);
      const moved = Object.keys(before).filter((key) => after[key] && Math.max(...before[key].map((v, i) => Math.abs(v - after[key][i]))) > 4);
      assert.deepEqual(moved, [], `${id}: blocks keep their place`);
      assert.deepEqual(Object.keys(before).filter((key) => !after[key]), [], `${id}: no block disappears`);
    }
    assert.equal(seen.size, STYLES.length, 'every style has its own page motion');
    assert.equal(await frame.evaluate(() => window.__transitions), STYLES.length, 'one view transition per switch');
    // Settings page: the select reflects and changes the saved style.
    await frame.evaluate(() => AieyesApp.openSettings({ category: 'general' }));
    await frame.waitForSelector('[name=appearanceStyle]');
    assert.equal(await frame.locator('[name=appearanceStyle]').inputValue(), 'vitals');
    assert.equal(await frame.locator('[data-sample]').count(), 5);
    await frame.locator('[data-sample=hud]').click();
    assert.equal(await frame.evaluate(() => document.documentElement.dataset.style), 'vitals');
    await frame.locator('#style-samples > button').last().click();
    assert.equal(await frame.locator('[data-sample=vitals]').getAttribute('aria-pressed'), 'true');
    await frame.locator('[data-sample=glass]').click();
    await frame.locator('#style-samples > button').first().click();
    await frame.evaluate(() => document.activeElement?.blur());
    await frame.waitForFunction(() => document.documentElement.dataset.style === 'glass' && state.settings.appearance.style === 'glass', null, { timeout: 8000 });
    // Back to default: styles.js removes its attributes.
    await frame.evaluate(() => AieyesApp.navigatePage('agent'));
    await page.close();
    {
      const fresh = await open(browser, origin);
      await pick(fresh.frame, 'hud');await pick(fresh.frame, 'default');
      assert.equal(await fresh.frame.evaluate(() => document.querySelectorAll('[data-style-level],[data-style-urgent],[data-style-seg]').length), 0);
      assert.deepEqual(fresh.errors, []);await fresh.page.close();
    }
    assert.deepEqual(errors, []);
    // Reduced motion: the switch is immediate.
    {
      const still = await open(browser, origin, { reducedMotion: 'reduce' });
      await pick(still.frame, 'glass');
      assert.equal(await still.frame.evaluate(() => window.__transitions), 0);
      await still.page.close();
    }
    // Linux draws the default style and offers no style controls, whatever is saved.
    {
      const linux = await open(browser, origin, { platform: 'linux' });
      await linux.page.evaluate(() => {PreviewHost.model.data.settings.appearance.style = 'glass';});
      await linux.page.click('#reload');
      await linux.page.waitForFunction(() => document.querySelector('#app')?.dataset.ready === 'true');
      const frame = linux.page.frame({ url: /\/app\/index\.html/ });await frame.evaluate(() => AieyesApp.ready);
      assert.equal(await frame.evaluate(() => document.documentElement.dataset.style), 'default');
      await frame.locator('[data-theme-menu] > summary').first().click();
      assert.equal(await frame.locator('.theme-menu-styles').first().isVisible(), false);
      await frame.evaluate(() => AieyesApp.openSettings({ category: 'general' }));await frame.waitForSelector('[role=radiogroup][aria-labelledby=label-appearanceTheme]');
      assert.equal(await frame.locator('[name=appearanceTheme]').count(), 3);
      assert.equal(await frame.locator('[name=appearanceStyle]').count(), 0);
      await linux.page.close();
    }
    console.log(`Interface styles: ${STYLES.length} styles switch from the menu and settings, keep the layout, load their fonts and bring their own motion; reduced motion and Linux fall back`);
  } finally {await browser.close();await host.close();}
})().catch((error) => {console.error(error);process.exit(1);});
