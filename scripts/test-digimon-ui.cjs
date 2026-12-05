const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('../apps/desktop/node_modules/playwright');
const { revealControl, serveWebRoot } = require('./ui-test-helpers.cjs');

function digimonFixture(data) {
  const listeners = new Map();
  const stages = [
    { index: 0, stageId: 'botamon', name: '黑球兽', nameEn: 'Botamon', level: '幼年期Ⅰ', levelEn: 'Baby I', threshold: 0, accentHex: '#6366f1', unlocked: true, active: false, skills: { working: '酸性泡泡', workingEn: 'Acid Bubbles', tool: '酸性泡泡连吐', toolEn: 'Bubble Barrage', thinking: '蓄泡思考', thinkingEn: 'Bubble Puff' } },
    { index: 1, stageId: 'koromon', name: '滚球兽', nameEn: 'Koromon', level: '幼年期Ⅱ', levelEn: 'Baby II', threshold: 20_000_000, accentHex: '#f472b6', unlocked: true, active: false, skills: { working: '泡泡', workingEn: 'Bubble Blow', tool: '滚球撞击', toolEn: 'Koromon Tackle', thinking: '泡泡思索', thinkingEn: 'Bubble Focus' } },
    { index: 2, stageId: 'agumon', name: '亚古兽', nameEn: 'Agumon', level: '成长期', levelEn: 'Rookie', threshold: 150_000_000, accentHex: '#f59e0b', unlocked: true, active: true, skills: { working: '小型火焰', workingEn: 'Baby Flame', tool: '利爪斩击', toolEn: 'Sharp Claw', thinking: '火息蓄力', thinkingEn: 'Flame Charge' } },
    { index: 3, stageId: 'greymon', name: '暴龙兽', nameEn: 'Greymon', level: '成熟期', levelEn: 'Champion', threshold: 800_000_000, accentHex: '#ea580c', unlocked: false, active: false, skills: { working: '超级火焰', workingEn: 'Mega Flame', tool: '巨角冲撞', toolEn: 'Great Antler', thinking: '烈焰蓄能', thinkingEn: 'Flame Gathering' } },
    { index: 4, stageId: 'metalgreymon', name: '机械暴龙兽', nameEn: 'MetalGreymon', level: '完全体', levelEn: 'Ultimate', threshold: 3_000_000_000, accentHex: '#dc2626', unlocked: false, active: false, skills: { working: '千兆破坏炮', workingEn: 'Giga Destroyer', tool: '三叉戟臂', toolEn: 'Trident Arm', thinking: '千兆风暴', thinkingEn: 'Giga Storm' } },
    { index: 5, stageId: 'wargreymon', name: '战斗暴龙兽', nameEn: 'WarGreymon', level: '究极体', levelEn: 'Mega', threshold: 10_000_000_000, accentHex: '#d97706', unlocked: false, active: false, skills: { working: '盖亚能量炮', workingEn: 'Gaia Force', tool: '战斗龙卷风', toolEn: 'Brave Tornado', thinking: '勇气之盾', thinkingEn: 'Brave Shield' } },
  ];
  const makeStatus = (enabled, alwaysShowProgress, previewStage = null, stageIdx = 2) => {
    const active = previewStage ?? stageIdx;
    const st = stages[active];
    const next = stages[stageIdx + 1] || null;
    const isMax = stageIdx === 5;
    return {
      enabled,
      lineId: 'agumon',
      lineName: '亚古兽进化系',
      lineNameEn: 'Agumon Line',
      alwaysShowProgress,
      previewStage,
      lifetimeTokens: isMax ? 10_500_000_000 : 475_000_000,
      naturalStageIndex: stageIdx,
      activeStageIndex: active,
      stageId: st.stageId,
      stageName: st.name,
      stageNameEn: st.nameEn,
      stageLevel: st.level,
      stageLevelEn: st.levelEn,
      accentHex: st.accentHex,
      currentThreshold: st.threshold,
      nextThreshold: next ? next.threshold : null,
      nextStageName: next ? next.name : null,
      nextStageNameEn: next ? next.nameEn : null,
      nextStageLevel: next ? next.level : null,
      nextStageLevelEn: next ? next.levelEn : null,
      tokensInStage: isMax ? 0 : 325_000_000,
      tokensToNext: isMax ? 0 : 325_000_000,
      progress: isMax ? 1 : 0.5,
      isMaxStage: isMax,
      skills: st.skills,
      stages: stages.map((s) => ({ ...s, unlocked: s.index <= stageIdx, active: s.index === active })),
    };
  };
  let digimon = makeStatus(false, true, null, 2);
  const info = {
    platform: 'linux',
    page: 'agent',
    mode: 'pet',
    effectiveMode: 'pet',
    nativePet: false,
    petEnabled: true,
    petScale: 1,
    petUniformTiming: false,
    panelOpen: false,
    panelPinned: false,
    sessions: [],
    summary: '空闲',
    activeCount: 0,
    petAsset: data.pet.pet,
    pet: { key: 'idle', behavior: 'idle', label: '空闲', row: 0, frames: 6, frameMs: 100, frameDurationsMs: [260, 140, 120, 120, 150, 260] },
    digimon,
  };
  const calls = [];
  window.digimonTest = {
    info,
    calls,
    setDigimon(next) {
      digimon = next;
      info.digimon = digimon;
      for (const fn of listeners.get('desktop:status') || []) fn({ payload: { ...info } });
    },
    setBehavior(behavior, label, row) {
      info.pet = { ...info.pet, behavior, label, row };
      for (const fn of listeners.get('desktop:status') || []) fn({ payload: { ...info } });
    },
    makeStatus,
  };
  window.__TAURI__ = {
    event: {
      async listen(name, fn) {
        listeners.set(name, [...(listeners.get(name) || []), fn]);
        return () => {};
      },
    },
    window: {
      getCurrentWindow: () => ({
        async startDragging() {},
        async isMaximized() { return false; },
        async onResized() { return () => {}; },
      }),
    },
    core: {
      async invoke(name, args = {}) {
        calls.push({ name, args });
        if (name === 'desktop_info') return { ...info };
        if (name !== 'engine_call') return {};
        if (args.method === 'pets.current') return data.pet;
        if (args.method === 'pets.list') return { pets: [data.pet.pet], selectedLibraryId: data.pet.pet.libraryId, warnings: [] };
        if (args.method === 'pets.asset') return data.pet;
        if (args.method === 'pets.digimon.status') return digimon;
        if (args.method === 'pets.digimon.configure') {
          const enabled = args.params.enabled ?? digimon.enabled;
          const always = args.params.alwaysShowProgress ?? digimon.alwaysShowProgress;
          const preview = Object.hasOwn(args.params, 'previewStage') ? args.params.previewStage : digimon.previewStage;
          digimon = makeStatus(enabled, always, preview, 2);
          info.digimon = digimon;
          return { digimon, selection: data.pet };
        }
        return structuredClone({
          hello: { version: 'fixture' },
          'settings.get': data.settings,
          dashboard: data.dashboard,
          'prices.list': data.prices,
          'hosts.sample': data.hosts,
          'sessions.list': { sessions: [], unavailable: false },
          'wakeups.list': [],
          'quotas.refresh': [],
          'sources.scan': [],
        }[args.method] ?? []);
      },
    },
  };
}

(async () => {
  const root = path.resolve(__dirname, '../apps/desktop/web');
  const data = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', [path.join(__dirname, 'preview-quota-core.py'), '--fixture'], { encoding: 'utf8' }));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aieyes-digimon-ui-'));
  const core = path.resolve(__dirname, '../target/debug/aieyes-core' + (process.platform === 'win32' ? '.exe' : ''));
  data.pet = JSON.parse(execFileSync(core, ['--data-dir', temp, '--call', 'pets.current', '{"includeImage":true}'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  fs.rmSync(temp, { recursive: true, force: true });

  const server = http.createServer(serveWebRoot(root, 'floating.html'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  try {
    // 1. Floating pet HUD: ambient vs hover vs disabled vs Mega MAX
    const page = await browser.newPage({ viewport: { width: 480, height: 480 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(digimonFixture, data);
    await page.goto(`http://127.0.0.1:${server.address().port}/floating.html`);
    await page.waitForFunction(() => window.AieyesPet && document.body.dataset.pet === 'true');

    // Disabled Digimon preserves exact 144x168 bounds and hides Digimon HUD
    assert.equal(await page.locator('#digimon-ambient').isHidden(), true);
    assert.equal(await page.locator('#digimon-hover-card').isHidden(), true);
    const disabledBox = await page.locator('#ball').boundingBox();
    assert.equal(disabledBox.width, 144);
    assert.equal(disabledBox.height, 168);

    // Enable Digimon with alwaysShowProgress = true
    await page.evaluate(() => {
      digimonTest.setDigimon(digimonTest.makeStatus(true, true, null, 2));
      digimonTest.setBehavior('running', '进行中', 1);
    });
    assert.equal(await page.locator('#digimon-ambient').isVisible(), true);
    assert.equal(await page.locator('#digimon-hover-card').isHidden(), true);
    const fillStyle = await page.locator('#digimon-ambient-fill').getAttribute('style');
    assert.match(fillStyle, /height:\s*50%/);

    // Hover swaps ambient bar for rich evolution HUD card with active skill
    await page.locator('#ball').hover();
    assert.equal(await page.locator('#digimon-ambient').isHidden(), true);
    assert.equal(await page.locator('#digimon-hover-card').isVisible(), true);
    const hoverText = await page.locator('#digimon-hover-card').textContent();
    assert.match(hoverText, /成长期 · 亚古兽/);
    assert.match(hoverText, /50%/);
    assert.match(hoverText, /475M/);
    assert.match(hoverText, /暴龙兽/);
    assert.match(hoverText, /小型火焰/);

    // Switch behavior to thinking -> skill updates to Flame Charge (火息蓄力)
    await page.evaluate(() => digimonTest.setBehavior('thinking', '思考中', 8));
    assert.match(await page.locator('#digimon-hover-card').textContent(), /火息蓄力/);

    // Switch to Mega stage -> shows MAX + 已达究极形态
    await page.evaluate(() => digimonTest.setDigimon(digimonTest.makeStatus(true, true, 5, 5)));
    const megaText = await page.locator('#digimon-hover-card').textContent();
    assert.match(megaText, /战斗暴龙兽/);
    assert.match(megaText, /MAX/);
    assert.match(megaText, /已达究极形态/);
    assert.match(megaText, /勇气之盾/);

    // Leaving hover restores subtle ambient bar; turning off alwaysShowProgress hides ambient bar at rest
    await page.mouse.move(400, 400);
    assert.equal(await page.locator('#digimon-hover-card').isHidden(), true);
    assert.equal(await page.locator('#digimon-ambient').isVisible(), true);
    await page.evaluate(() => digimonTest.setDigimon(digimonTest.makeStatus(true, false, null, 2)));
    assert.equal(await page.locator('#digimon-ambient').isHidden(), true);

    // 2. Settings UI in index.html — only unlocked stages are shown
    const settingsPage = await browser.newPage({ viewport: { width: 1024, height: 820 } });
    settingsPage.on('pageerror', (e) => errors.push(String(e)));
    await settingsPage.addInitScript(digimonFixture, data);
    await settingsPage.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await settingsPage.waitForFunction(() => typeof state !== 'undefined' && state.settings);
    await settingsPage.evaluate(() => { state.page = 'settings'; state.settingsTab = 'general'; state.generalTab = 'desktop'; render(); });
    await settingsPage.waitForSelector('#digimon-settings');
    // At stageIdx = 2 (Agumon), only stages 0, 1, 2 are unlocked; locked stages 3..5 stay hidden
    assert.equal(await settingsPage.locator('#digimon-settings .digimon-stage-pill').count(), 3);
    assert.equal(await settingsPage.locator('[data-digimon-stage="3"]').count(), 0);
    assert.equal(await settingsPage.locator('[data-digimon-stage="4"]').count(), 0);
    assert.equal(await settingsPage.locator('[data-digimon-stage="5"]').count(), 0);
    const partialSettingsText = await settingsPage.locator('#digimon-settings').textContent();
    assert.doesNotMatch(partialSettingsText, /暴龙兽|机械暴龙兽|战斗暴龙兽/);

    const enableBox = settingsPage.locator('#digimon-enabled');
    await revealControl(settingsPage, '#digimon-enabled');
    await enableBox.check();
    await settingsPage.waitForSelector('#digimon-always-progress');
    const stage1 = settingsPage.locator('[data-digimon-stage="1"]');
    await stage1.click();
    await settingsPage.waitForSelector('#digimon-clear-preview');
    assert.match(await settingsPage.locator('#digimon-settings').textContent(), /滚球兽/);
    assert.match(await settingsPage.locator('#digimon-settings').textContent(), /滚球撞击/);

    // Once all 6 stages are unlocked (Mega), all 6 unlocked stages appear
    await settingsPage.evaluate(() => {
      window.AieyesDigimonSettings.update(digimonTest.makeStatus(true, true, null, 5));
    });
    assert.equal(await settingsPage.locator('#digimon-settings .digimon-stage-pill').count(), 6);
    assert.match(await settingsPage.locator('#digimon-settings').textContent(), /战斗暴龙兽/);

    assert.deepEqual(errors, [], 'no runtime page errors in Digimon UI');
    console.log('Digimon UI: ambient gauge, hover evolution HUD, active skills, Mega MAX state, and unlocked-only settings passed');
  } finally {
    await browser.close();
    server.close();
  }
})();
