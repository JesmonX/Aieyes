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
    { index: 0, stageId: 'botamon', name: '黑球兽', nameEn: 'Botamon', level: '幼年期Ⅰ', levelEn: 'Baby I', threshold: 0, accentHex: '#6366f1', unlocked: true, active: false, skills: { working: '酸性泡泡', workingEn: 'Acid Bubbles', tool: '酸性泡泡连吐', toolEn: 'Bubble Barrage', thinking: '', thinkingEn: '' } },
    { index: 1, stageId: 'koromon', name: '滚球兽', nameEn: 'Koromon', level: '幼年期Ⅱ', levelEn: 'Baby II', threshold: 90_000_000, accentHex: '#f472b6', unlocked: true, active: false, skills: { working: '泡泡', workingEn: 'Bubble Blow', tool: '滚球撞击', toolEn: 'Koromon Tackle', thinking: '', thinkingEn: '' } },
    { index: 2, stageId: 'agumon', name: '亚古兽', nameEn: 'Agumon', level: '成长期', levelEn: 'Rookie', threshold: 300_000_000, accentHex: '#f59e0b', unlocked: true, active: true, skills: { working: '小型火焰', workingEn: 'Baby Flame', tool: '利爪斩击', toolEn: 'Sharp Claw', thinking: '', thinkingEn: '' } },
    { index: 3, stageId: 'greymon', name: '暴龙兽', nameEn: 'Greymon', level: '成熟期', levelEn: 'Champion', threshold: 750_000_000, accentHex: '#ea580c', unlocked: false, active: false, skills: { working: '超级火焰', workingEn: 'Mega Flame', tool: '巨角冲撞', toolEn: 'Great Antler', thinking: '', thinkingEn: '' } },
    { index: 4, stageId: 'metalgreymon', name: '机械暴龙兽', nameEn: 'MetalGreymon', level: '完全体', levelEn: 'Ultimate', threshold: 1_650_000_000, accentHex: '#8b5cf6', unlocked: false, active: false, skills: { working: '千兆破坏炮', workingEn: 'Giga Destroyer', workingAlt: '千兆风暴', workingAltEn: 'Giga Storm', workingAll: ['千兆破坏炮', '千兆风暴'], workingAllEn: ['Giga Destroyer', 'Giga Storm'], tool: '三叉戟臂', toolEn: 'Trident Arm', thinking: '', thinkingEn: '' } },
    { index: 5, stageId: 'wargreymon', name: '战斗暴龙兽', nameEn: 'WarGreymon', level: '究极体', levelEn: 'Mega', threshold: 3_000_000_000, accentHex: '#eab308', unlocked: false, active: false, skills: { working: '盖亚能量炮', workingEn: 'Gaia Force', workingAlt: '恐龙克星', workingAltEn: 'Dramon Killer', workingAll: ['盖亚能量炮', '恐龙克星'], workingAllEn: ['Gaia Force', 'Dramon Killer'], tool: '战斗龙卷风', toolEn: 'Brave Tornado', thinking: '', thinkingEn: '' } },
    { index: 6, stageId: 'wargreymon-x', name: '战斗暴龙兽X', nameEn: 'WarGreymon X', level: '究极体', levelEn: 'Mega', threshold: 4_500_000_000, accentHex: '#0ea5e9', unlocked: false, active: false, skills: { working: '盖亚能量炮 ZERO', workingEn: 'Gaia Force ZERO', workingAlt: '波塞冬能量炮', workingAltEn: 'Poseidon Force', workingAll: ['盖亚能量炮 ZERO', '波塞冬能量炮', '后爆发'], workingAllEn: ['Gaia Force ZERO', 'Poseidon Force', 'Afterburst'], tool: '战斗龙卷风', toolEn: 'Brave Tornado', thinking: '', thinkingEn: '' } },
  ];
  const makeStatus = (enabled, alwaysShowProgress, previewStage = null, stageIdx = 2, lineId = 'agumon', previousProgress = {}) => {
    const active = previewStage ?? stageIdx;
    const line = data.lines[lineId];
    const lineStages = line?.stages ?? stages;
    const st = lineStages[active];
    const next = lineStages[stageIdx + 1] || null;
    const isMax = !next;
    const lineProgress = { ...previousProgress, [lineId]: stageIdx };
    const canStartLine = Object.entries(lineProgress).every(([id, stage]) => id === 'omegamon' || stage >= 5);
    return {
      enabled,
      lineId,
      lineName: line?.lineName ?? '亚古兽进化系',
      lineNameEn: line?.lineNameEn ?? 'Agumon Line',
      trainingLineId: lineId,
      lineProgress,
      availableLines: data.lines.tailmon.availableLines.map((line) => ({
        ...line,
        state: Object.hasOwn(lineProgress, line.id)
          ? (lineProgress[line.id] === (line.id === 'omegamon' ? 2 : 6) ? 'completed' : 'inProgress')
          : ((line.id === 'omegamon' ? lineProgress.agumon >= 5 && lineProgress.gabumon >= 5 : canStartLine) ? 'available' : 'locked'),
      })),
      alwaysShowProgress,
      previewStage,
      lifetimeTokens: isMax ? 4_650_000_000 : stageIdx === 0 ? 0 : 525_000_000,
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
      tokensInStage: isMax || stageIdx === 0 ? 0 : 225_000_000,
      tokensToNext: isMax ? 0 : stageIdx === 0 ? next.threshold : 225_000_000,
      progress: isMax ? 1 : stageIdx === 0 ? 0 : 0.5,
      isMaxStage: isMax,
      skills: st.skills,
      stages: lineStages.map((s) => ({ ...s, unlocked: s.index <= stageIdx, active: s.index === active })),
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
    setBehavior(behavior, label, row, vfx = null, altVfx = null) {
      info.pet = { ...info.pet, behavior, label, row, vfx, altVfx };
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
        async startDragging() { await new Promise(resolve => { window.digimonTest.releaseDrag = resolve; }); },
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
        if (args.method === 'pets.digimon.asset') return data.pet;
        if (args.method === 'pets.digimon.evolve') {
          const fromIdx = digimon.activeStageIndex ?? 0;
          const toIdx = Math.min(6, fromIdx + 1);
          digimon = makeStatus(true, digimon.alwaysShowProgress, null, toIdx, digimon.lineId, digimon.lineProgress);
          info.digimon = digimon;
          return { digimon, selection: data.pet, evolvedFromStageIndex: fromIdx, evolvedToStageIndex: toIdx, simulated: !!args.params?.devSimulate };
        }
        if (args.method === 'pets.digimon.configure') {
          const enabled = args.params.enabled ?? digimon.enabled;
          const always = args.params.alwaysShowProgress ?? digimon.alwaysShowProgress;
          const lineId = args.params.startLineId ?? args.params.lineId ?? digimon.lineId;
          const state = digimon.availableLines.find((line) => line.id === lineId)?.state;
          if (args.params.startLineId && state !== 'available') throw new Error('Challenge is not available');
          if (args.params.lineId && !Object.hasOwn(digimon.lineProgress, lineId)) throw new Error('Line has not been started');
          const preview = Object.hasOwn(args.params, 'previewStage') ? args.params.previewStage : (lineId === digimon.lineId ? digimon.previewStage : null);
          const target = args.params.trainingLineId ?? args.params.startLineId ?? digimon.trainingLineId;
          const progress = { ...digimon.lineProgress, [target]: digimon.lineProgress[target] ?? 0 };
          digimon = makeStatus(enabled, always, preview, progress[lineId] ?? 0, lineId, progress);
          digimon.trainingLineId = target;
          if (typeof args.params.devEvolvePrompt === 'boolean') {
            digimon.devEvolvePrompt = args.params.devEvolvePrompt;
            digimon.canEvolve = args.params.devEvolvePrompt;
            if (args.params.devEvolvePrompt) {
              digimon.evolveTargetStageIndex = 3;
              digimon.evolveTargetStageName = '暴龙兽';
              digimon.evolveTargetStageNameEn = 'Greymon';
            }
          }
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
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const data = JSON.parse(execFileSync(python, [path.join(__dirname, 'preview-quota-core.py'), '--fixture'], { encoding: 'utf8' }));
  data.settings.appearance = { ...data.settings.appearance, language: 'zh-CN' };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aieyes-digimon-ui-'));
  const core = path.resolve(__dirname, '../target/debug/aieyes-core' + (process.platform === 'win32' ? '.exe' : ''));
  data.pet = JSON.parse(execFileSync(core, ['--data-dir', temp, '--call', 'pets.current', '{"includeImage":true}'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  try {
    const callCore = (method, params = {}) => JSON.parse(execFileSync(core, [
      '--data-dir', temp, '--call', method, JSON.stringify(params),
    ], { encoding: 'utf8' }));
    data.devStatus = callCore('pets.digimon.status');
    assert.equal(data.devStatus.devMode, true);
    assert.equal(data.devStatus.evolvedStageIndex, 0);
    data.lines = { tailmon: callCore('pets.digimon.configure', { startLineId: 'tailmon' }).digimon };
    data.lines.omegamon = callCore('pets.digimon.configure', { startLineId: 'omegamon' }).digimon;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  const server = http.createServer(serveWebRoot(root, 'floating.html'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  try {
    // 1. Floating pet HUD: ambient vs hover vs disabled vs Mega MAX
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 480, height: 480 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(digimonFixture, data);
    await page.goto(`http://127.0.0.1:${server.address().port}/floating.html`);
    await page.waitForFunction(() => window.AieyesPet && document.body.dataset.pet === 'true');

    // Disabled Digimon preserves exact 144x168 bounds and hides Digimon HUD & VFX canvas
    assert.equal(await page.locator('#digimon-ambient').isHidden(), true);
    assert.equal(await page.locator('#digimon-hover-card').isHidden(), true);
    assert.equal(await page.locator('#digimon-vfx').isHidden(), true);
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

    // A drag overrides only playback, including while the live session changes.
    await page.waitForSelector('#pet-sprite[data-asset]');
    const dragIndex = data.pet.pet.dragAnimation.row * data.pet.pet.columns;
    await page.evaluate(() => {
      const random = Math.random;
      try {
        Math.random = () => 0.1;
        AieyesPet.setDragging(true);
        Math.random = () => 0.9;
        AieyesPet.setDragging(true);
      } finally { Math.random = random; }
    });
    assert.equal(Math.floor(Number(await page.locator('#pet-sprite').getAttribute('data-frame')) / data.pet.pet.columns), data.pet.pet.alternateDragAnimation.row);
    await page.evaluate(() => {
      AieyesPet.setDragging(false);
      window.restorePetRandom = Math.random;
      Math.random = () => 0.9;
    });
    const ball = page.locator('#ball');
    await ball.dispatchEvent('pointerdown', { button: 0, buttons: 1, clientX: 5 });
    await ball.dispatchEvent('pointermove', { buttons: 1, clientX: 7 });
    assert.ok(Number(await page.locator('#pet-sprite').getAttribute('data-frame')) < dragIndex);
    await ball.dispatchEvent('pointermove', { buttons: 1, clientX: 20 });
    await page.evaluate(() => { Math.random = window.restorePetRandom; delete window.restorePetRandom; });
    await page.waitForFunction(i => Number(document.querySelector('#pet-sprite').dataset.frame) > i, dragIndex);
    await page.evaluate(() => {
      digimonTest.setBehavior('thinking', '思考中', 8);
      digimonTest.releaseDrag();
    });
    await page.waitForFunction(() => Math.floor(Number(document.querySelector('#pet-sprite').dataset.frame) / 8) === 8);
    await page.evaluate(() => digimonTest.setBehavior('running', '进行中', 1));

    // Hover swaps ambient bar for rich evolution HUD card with active skill
    await page.locator('#ball').hover();
    assert.equal(await page.locator('#digimon-ambient').isHidden(), true);
    assert.equal(await page.locator('#digimon-hover-card').isVisible(), true);
    const hoverText = await page.locator('#digimon-hover-card').textContent();
    assert.match(hoverText, /成长期 · 亚古兽/);
    assert.match(hoverText, /50%/);
    assert.match(hoverText, /525M/);
    assert.match(hoverText, /暴龙兽/);
    assert.match(hoverText, /小型火焰/);

    // Switch behavior to thinking -> pure non-skill thinking hides skill pill & VFX canvas
    await page.evaluate(() => digimonTest.setBehavior('thinking', '思考中', 8));
    assert.equal(await page.locator('#digimon-hover-card .digimon-hud-skill').count(), 0);
    assert.equal(await page.locator('#digimon-vfx').isHidden(), true);

    // Ranged Digimon skill activates click-through VFX canvas; disabling clears & hides it
    await page.evaluate(() => {
      digimonTest.setDigimon(digimonTest.makeStatus(true, true, 4, 4));
      digimonTest.setBehavior('running', '进行中', 1, {
        kind: 'missile_salvo',
        triggerFrame: 0,
        originX: 0.68,
        originY: 0.64,
        reach: 360,
        durationMs: 2150,
        scale: 1.12,
        accentHex: '#EF4444',
      });
    });
    await page.waitForFunction(() => document.querySelector('#digimon-vfx')?.dataset.active === 'true');
    assert.equal(await page.locator('#digimon-vfx').getAttribute('data-kind'), 'missile_salvo');
    const vfxPointerEvents = await page.locator('#digimon-vfx').evaluate((el) => getComputedStyle(el).pointerEvents);
    assert.equal(vfxPointerEvents, 'none');

    // Switch to WarGreymon X Working -> shows MAX + 已达究极形态 + 3 rotating Working skills
    await page.evaluate(() => {
      digimonTest.setDigimon(digimonTest.makeStatus(true, true, 6, 6));
      digimonTest.setBehavior('running', '进行中', 1);
    });
    const megaText = await page.locator('#digimon-hover-card').textContent();
    assert.match(megaText, /究极体 · 战斗暴龙兽X/);
    assert.match(megaText, /MAX/);
    assert.match(megaText, /已达究极形态/);
    assert.match(megaText, /盖亚能量炮 ZERO \/ 波塞冬能量炮 \/ 后爆发/);
    await page.evaluate(async () => {
      await window.AieyesApp.ready;
      state.settings.appearance.language = 'en';
      render();
      digimonTest.setBehavior('running', '进行中', 1);
    });
    assert.match(await page.locator('#digimon-hover-card').textContent(), /Mega · WarGreymon X/);
    await page.evaluate(() => {
      state.settings.appearance.language = 'zh-CN';
      render();
    });

    // Verify AieyesPetAnimation cycles Row 1 + Row 2 + Row 9 + Row 10 seamlessly when extraRows is set
    const multiFrames = await page.evaluate(() => {
      const st = {
        row: 1,
        frames: 2,
        frameDurationsMs: [100, 100],
        extraRows: [
          { row: 2, frames: 2, frameDurationsMs: [100, 100] },
          { row: 9, frames: 2, frameDurationsMs: [100, 100] },
          { row: 10, frames: 1, frameDurationsMs: [100] },
        ],
      };
      return [0, 150, 250, 350, 450, 550, 650, 750].map((t) => window.AieyesPetAnimation.frame(st, t, false));
    });
    assert.deepEqual(multiFrames, [8, 9, 16, 17, 72, 73, 80, 8]);

    // Leaving hover restores subtle ambient bar; turning off alwaysShowProgress hides ambient bar at rest
    await page.mouse.move(400, 400);
    assert.equal(await page.locator('#digimon-hover-card').isHidden(), true);
    assert.equal(await page.locator('#digimon-ambient').isVisible(), true);
    await page.evaluate(() => digimonTest.setDigimon(digimonTest.makeStatus(true, false, null, 2)));
    assert.equal(await page.locator('#digimon-ambient').isHidden(), true);

    // Evolution-ready state shows white-glow attribute and persistent clickable narration bubble
    await page.evaluate(() => {
      digimonTest.setDigimon({
        ...digimonTest.makeStatus(true, true, null, 2),
        canEvolve: true,
        pendingEvolutions: 2,
        overflowTokens: 200_000_000,
        evolveTargetStageIndex: 3,
        evolveTargetStageId: 'greymon',
        evolveTargetStageName: '暴龙兽',
        evolveTargetStageNameEn: 'Greymon',
      });
    });
    assert.equal(await page.evaluate(() => document.body.dataset.digimonEvolveReady), 'true');
    assert.equal(await page.locator('#digimon-evolve-bubble').isVisible(), true);
    const bubbleText = await page.locator('#digimon-evolve-bubble').textContent();
    assert.match(bubbleText, /可进化/);
    assert.match(bubbleText, /暴龙兽/);
    assert.match(bubbleText, /×2/);
    await page.locator('#digimon-evolve-btn').click();
    const evolveActionCalled = await page.evaluate(() => digimonTest.calls.some((c) => c.name === 'desktop_action' && c.args?.action === 'digimon-evolve'));
    assert.equal(evolveActionCalled, true);

    // 2. Settings UI in index.html — locked milestones hide their names
    const settingsPage = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1024, height: 820 } });
    settingsPage.on('pageerror', (e) => errors.push(String(e)));
    await settingsPage.addInitScript(digimonFixture, data);
    await settingsPage.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await settingsPage.waitForFunction(() => typeof state !== 'undefined' && state.settings);
    await settingsPage.locator('[data-settings-tab=pets]').click();
    await settingsPage.waitForSelector('#digimon-settings');
    const milestones = settingsPage.locator('#digimon-settings .digimon-stage-pill');
    assert.equal(await milestones.count(), 7);
    assert.equal(await settingsPage.locator('.digimon-stage-pill[data-unlocked=true]').count(), 3);
    assert.equal(await settingsPage.locator('.digimon-stage-pill[data-unlocked=false]:disabled').count(), 4);
    assert.match(await milestones.nth(5).innerText(), /🔒 究极体/);
    assert.doesNotMatch(await milestones.allTextContents().then(rows => rows.join(' ')), /暴龙兽/);

    assert(await settingsPage.locator('#pet-scale').isVisible());
    const enableBox = settingsPage.locator('#digimon-enabled');
    await revealControl(settingsPage, '#digimon-enabled');
    assert(await settingsPage.locator('#pet-library').isVisible());
    await enableBox.click();
    await settingsPage.waitForSelector('#digimon-always-progress');
    assert.equal(await settingsPage.locator('.digimon-stage-pill:visible').count(), 7);
    assert.equal(await settingsPage.locator('[data-digimon-line]').count(), 4);
    assert(await settingsPage.locator('#pet-library').isHidden());
    await settingsPage.waitForFunction(() => [...document.querySelectorAll('[data-digimon-line] img')].every(img => img.naturalWidth > 0));
    assert.equal(await settingsPage.locator('[data-line-state="locked"] img').first().evaluate(el => getComputedStyle(el).filter), 'brightness(0)');
    assert.equal(await settingsPage.locator('#digimon-line-heading').textContent(), '数码兽选择');
    assert.deepEqual(await settingsPage.locator('[data-digimon-line] > span:first-of-type').allTextContents(),
      ['亚古兽进化路线', '迪路兽进化路线', '加布兽进化路线', '奥米加兽进化路线']);
    assert(await settingsPage.locator('[data-digimon-line="omegamon"]').isDisabled());
    assert.match(await settingsPage.locator('#digimon-settings').textContent(), /600M 解锁 AS，1\.2B 解锁慈悲形态/);
    const agumon = settingsPage.locator('[data-digimon-line="agumon"]');
    const tailmon = settingsPage.locator('[data-digimon-line="tailmon"]');
    const gabumon = settingsPage.locator('[data-digimon-line="gabumon"]');
    assert.equal(await tailmon.isDisabled(), true);
    assert.equal(await gabumon.isDisabled(), true);
    const stage1 = settingsPage.locator('[data-digimon-stage="1"]');
    await stage1.click();
    await settingsPage.waitForSelector('#digimon-clear-preview');
    assert.match(await settingsPage.locator('#digimon-settings').textContent(), /滚球兽/);
    assert.match(await settingsPage.locator('#digimon-settings').textContent(), /滚球撞击/);

    // Reaching the threshold leaves the next line locked until Mega is confirmed.
    await settingsPage.evaluate(() => {
      const ready = { ...digimonTest.makeStatus(true, true, null, 4), canEvolve: true };
      digimonTest.setDigimon(ready);
      window.AieyesDigimonSettings.update(ready);
    });
    assert.equal(await tailmon.isDisabled(), true);
    assert.equal(await gabumon.isDisabled(), true);
    await settingsPage.locator('#digimon-evolve-now').click();
    await settingsPage.waitForSelector('[data-digimon-line="tailmon"][data-line-state="available"]:enabled');
    assert.equal(await tailmon.isEnabled(), true);
    assert.equal(await gabumon.isEnabled(), true);
    assert.equal(await settingsPage.locator('#digimon-settings .digimon-stage-pill[data-unlocked=true]').count(), 6);
    const training = settingsPage.locator('#digimon-training');
    await training.selectOption('tailmon');
    await settingsPage.waitForSelector('[data-digimon-line="tailmon"][data-line-state="inProgress"]');
    assert.equal(await agumon.getAttribute('data-active'), 'true');
    assert.equal(await gabumon.isDisabled(), true);
    assert.equal(await training.inputValue(), 'tailmon');
    await training.selectOption('agumon');
    assert.equal(await training.inputValue(), 'agumon');
    await settingsPage.evaluate(() => {
      const ready = { ...digimonTest.makeStatus(true, true, null, 5), canEvolve: true };
      digimonTest.setDigimon(ready);
      window.AieyesDigimonSettings.update(ready);
    });
    await settingsPage.locator('#digimon-evolve-now').click();
    await settingsPage.waitForSelector('[data-digimon-stage="6"][data-unlocked=true]');
    assert.equal(await settingsPage.locator('#digimon-settings .digimon-stage-pill').count(), 7);
    assert.equal(await settingsPage.locator('.digimon-stage-pill').evaluateAll(cards =>
      new Set(cards.map(card => card.offsetTop)).size), 1, 'all seven stages fit on one row at 1024px');
    assert.match(await settingsPage.locator('#digimon-settings').textContent(), /战斗暴龙兽X/);
    assert.deepEqual(
      await settingsPage.locator('[data-digimon-stage="5"] .digimon-stage-level, [data-digimon-stage="6"] .digimon-stage-level').allTextContents(),
      ['究极体', '究极体'],
    );
    await tailmon.click();
    await settingsPage.waitForSelector('[data-digimon-line="tailmon"][data-active="true"][data-line-state="inProgress"]');
    assert.equal(await gabumon.isDisabled(), true);
    assert.equal(await settingsPage.locator('#digimon-settings .digimon-stage-pill[data-unlocked=true]').count(), 1);
    assert.match(await settingsPage.locator('.digimon-progress-card').textContent(), /雪球兽/);
    assert.match(await settingsPage.locator('.digimon-progress-card').textContent(), /累计 Token：0/);
    await agumon.click();
    await settingsPage.waitForSelector('[data-digimon-line="agumon"][data-active="true"][data-line-state="completed"]');
    assert.match(await settingsPage.locator('.digimon-progress-card').textContent(), /战斗暴龙兽X/);
    assert.equal(await gabumon.isDisabled(), true);
    await tailmon.click();
    await settingsPage.waitForSelector('[data-digimon-line="tailmon"][data-active="true"][data-line-state="inProgress"]');
    assert.match(await settingsPage.locator('.digimon-progress-card').textContent(), /雪球兽/);

    const fusion = settingsPage.locator('[data-digimon-line="omegamon"]');
    assert(await fusion.isDisabled());
    await settingsPage.evaluate(() => {
      const both = digimonTest.makeStatus(true, true, null, 5, 'agumon', { gabumon: 5 });
      digimonTest.setDigimon(both);
      window.AieyesDigimonSettings.update(both);
    });
    await fusion.click();
    await settingsPage.waitForSelector('[data-digimon-line="omegamon"][data-active="true"]');
    assert.match(await settingsPage.locator('.digimon-progress-card').textContent(), /奥米加兽/);
    assert.equal(await settingsPage.locator('#digimon-settings .digimon-stage-pill[data-unlocked=true]').count(), 1);
    assert(await tailmon.isEnabled());

    // Use the real debug core response before the first evolution.
    await settingsPage.evaluate((status) => {
      const current = { ...status, lineProgress: { agumon: 0 } };
      digimonTest.setDigimon(current);
      window.AieyesDigimonSettings.update(current);
    }, data.devStatus);
    assert.equal(await tailmon.isEnabled(), true);
    assert.equal(await gabumon.isEnabled(), true);
    await tailmon.click();
    await settingsPage.waitForSelector('[data-digimon-line="tailmon"][data-active="true"]');
    await agumon.click();
    await settingsPage.waitForSelector('[data-digimon-line="agumon"][data-active="true"]');

    // In devMode, all 7 stages are selectable even when only stages 0..2 are unlocked,
    // and dev evolution / intro buttons plus ready banner render cleanly.
    await settingsPage.evaluate(() => {
      window.AieyesDigimonSettings.update({
        ...digimonTest.makeStatus(true, true, null, 2),
        devMode: true,
        canEvolve: true,
        overflowTokens: 200_000_000,
        evolveTargetStageIndex: 3,
        evolveTargetStageName: '暴龙兽',
        evolveTargetStageNameEn: 'Greymon',
      });
    });
    assert.equal(await settingsPage.locator('#digimon-settings .digimon-stage-pill').count(), 7);
    assert.equal(await settingsPage.locator('[data-digimon-stage="6"]').count(), 1);
    assert.equal(await settingsPage.locator('#digimon-evolve-now').isVisible(), true);
    assert.match(await settingsPage.locator('.digimon-evolve-banner').textContent(), /200M/);
    assert.equal(await settingsPage.locator('#digimon-dev-prompt').isVisible(), true);
    assert.equal(await settingsPage.locator('#digimon-dev-evolve').isVisible(), true);
    assert.equal(await settingsPage.locator('#digimon-dev-intro').isVisible(), true);

    // 3. Standalone post-update Digimon intro popup window
    const introPage = await browser.newPage({ locale: 'zh-CN', viewport: { width: 620, height: 610 } });
    introPage.on('pageerror', (e) => errors.push(String(e)));
    await introPage.addInitScript(digimonFixture, data);
    await introPage.goto(`http://127.0.0.1:${server.address().port}/digimon-intro.html`);
    await introPage.waitForSelector('#intro-enable');
    assert.equal(await introPage.locator('canvas[data-intro-stage]').count(), 7);
    assert.match(await introPage.locator('#digimon-intro-root').textContent(), /数码兽进化桌宠登场/);
    assert.match(await introPage.locator('.digimon-intro-head p').textContent(), /再解锁 X 抗体形态/);
    assert.deepEqual(
      (await introPage.locator('.digimon-intro-stage small').allTextContents()).slice(-2),
      ['究极体', '究极体'],
    );
    const introGeometry = await introPage.evaluate(() => {
      const stages = [...document.querySelectorAll('.digimon-intro-stage')].map((el) => {
        const thumb = el.querySelector('.digimon-intro-thumb').getBoundingClientRect();
        const canvas = el.querySelector('canvas').getBoundingClientRect();
        const title = el.querySelector('strong').getBoundingClientRect();
        return {
          thumbW: thumb.width,
          thumbH: thumb.height,
          canvasW: canvas.width,
          canvasH: canvas.height,
          canvasTop: canvas.top,
          canvasBottom: canvas.bottom,
          thumbTop: thumb.top,
          thumbBottom: thumb.bottom,
          titleTop: title.top,
        };
      });
      const headStyle = getComputedStyle(document.querySelector('.digimon-intro-head'));
      const foot = document.querySelector('.digimon-intro-foot').getBoundingClientRect();
      return {
        stages,
        headAlign: headStyle.alignItems,
        footBottom: foot.bottom,
        viewportH: window.innerHeight,
        scrollH: document.documentElement.scrollHeight,
      };
    });
    assert.equal(introGeometry.headAlign, 'flex-start', 'intro header must be left-aligned');
    for (const s of introGeometry.stages) {
      assert.ok(s.canvasW <= s.thumbW + 0.5 && s.canvasH <= s.thumbH + 0.5, `intro canvas must fit inside its thumb box: ${JSON.stringify(s)}`);
      assert.ok(s.canvasBottom <= s.thumbBottom + 0.5 && s.canvasBottom <= s.titleTop + 0.5, `intro canvas must not overflow onto stage labels: ${JSON.stringify(s)}`);
    }
    assert.ok(introGeometry.footBottom <= introGeometry.viewportH + 1 && introGeometry.scrollH <= introGeometry.viewportH + 1, `intro popup must fit without vertical clipping: ${JSON.stringify({ footBottom: introGeometry.footBottom, scrollH: introGeometry.scrollH, viewportH: introGeometry.viewportH })}`);
    await introPage.locator('#intro-enable').click();
    const introEnabled = await introPage.evaluate(() => digimonTest.calls.some((c) => c.name === 'engine_call' && c.args?.method === 'pets.digimon.configure' && c.args?.params?.enabled === true && c.args?.params?.introSeen === true));
    assert.equal(introEnabled, true);

    assert.deepEqual(errors, [], 'no runtime page errors in Digimon UI');
    console.log('Digimon UI: sequential challenge selection, evolution prompt, hover HUD, dev controls, and intro popup passed');
  } finally {
    await browser.close();
    server.close();
  }
})();
