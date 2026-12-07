// Promo 01: Daily Coding with Digimon Pet (Koromon), Pet Orbit Approvals & Click-to-Evolve (Light macOS, 58s)
const { clamp, E, ramp, io, mix, step, keyed, esc, C, createToolkit } = window.AieyesPromo;
const SHOT = '/.local/promo/native/suite/suite_light/';
const DURATION = 58, OUTRO = 50.5;
const stage = document.getElementById('stage');
const T = createToolkit(stage, 'light');
const { desk, menubar, appName, menus, clock, ICON_X, dockBadge, el, img, put, text, reveal, hl, glow, pops, windowFrame, callout, createDigimonPet, renderPointer, applyCamera, buildClosingCard } = T;

// ---------- Menu Bar Aieyes Quota Ring + Live Phase ----------
const MENU_ICON = { idle: 'circle-dotted', working: 'waveform', thinking: 'sparkles', tool: 'gearshape-2', needsInput: 'hand-raised-fill', complete: 'checkmark' };
const statusIcons = Object.fromEntries(Object.entries(MENU_ICON).map(([phase, name]) =>
  [phase, img(menubar, `${SHOT}menu-${name}.png`, { position: 'absolute', left: ICON_X - 110 + 'px', top: '3px', width: '220px', height: '28px', opacity: 0 })]));
const MENUS = {
  Code: ['文件', '编辑', '选择', '查看', '转到', '运行', '终端', '窗口'],
  终端: ['Shell', '编辑', '显示', '窗口', '帮助'],
  Safari: ['文件', '编辑', '显示', '历史记录', '书签', '开发', '窗口'],
};

// ---------- Code Editor (Left macOS window) ----------
const ED = { x: 46, y: 56, w: 800, h: 770 };
const edWin = windowFrame(ED.x, ED.y, ED.w, ED.h - 36, 'QuotaRingCore.swift — Aieyes', 10);
const edBody = el('div', 'editor light', edWin.content);
const edSide = el('div', 'ed-side', edBody);
edSide.innerHTML = `<div class="ed-sec">AIEYES / MACOS</div>
  <div class="ed-file">AieyesApp.swift</div>
  <div class="ed-file">MainWindowView.swift</div>
  <div class="ed-file active">QuotaRingCore.swift</div>
  <div class="ed-file">DigimonViews.swift</div>
  <div class="ed-file">PetOrbit.swift</div>
  <div class="ed-file">SessionsPage.swift</div>
  <div class="ed-sec" style="margin-top:12px">TESTS</div>
  <div class="ed-file">QuotaRingTests.swift</div>
  <div class="ed-file">DigimonTests.swift</div>`;
const edMain = el('div', 'ed-main', edBody);
edMain.innerHTML = `<div class="ed-tabs"><div class="ed-tab active">QuotaRingCore.swift</div><div class="ed-tab">DigimonViews.swift</div></div>`;
const edCode = el('div', 'ed-code', edMain);
const CODE_LINES = [
  `<span class="kw">import</span> SwiftUI`,
  ``,
  `<span class="cm">/// Dual-arc quota ring for menu bar and desktop panels.</span>`,
  `<span class="kw">struct</span> <span class="ty">MenuRingSnapshot</span>: <span class="ty">Equatable</span> {`,
  `    <span class="kw">var</span> provider: <span class="ty">String</span>`,
  `    <span class="kw">var</span> kind: <span class="ty">QuotaRingKind</span>`,
  `    <span class="kw">var</span> label: <span class="ty">String</span>`,
  ``,
  `    <span class="kw">static func</span> <span class="fn">make</span>(settings: <span class="ty">Settings</span>, quotas: [<span class="ty">Quota</span>]) -> <span class="ty">Self</span>? {`,
  `        <span class="kw">let</span> pref = settings.menuQuotaRing ?? <span class="ty">MenuQuotaRing</span>()`,
  `        <span class="kw">guard</span> pref.enabled,`,
  `              <span class="kw">let</span> quota = quotas.compactMap(settings.visibleQuota).first,`,
  `              <span class="kw">let</span> item = <span class="ty">QuotaRingModel</span>.<span class="fn">items</span>(quota, accessory: <span class="kw">true</span>).first`,
  `        <span class="kw">else</span> { <span class="kw">return nil</span> }`,
  `        <span class="kw">let</span> text = <span class="ty">QuotaRingModel</span>.<span class="fn">label</span>(item.kind, values: pref.values)`,
  `        <span class="kw">return</span> <span class="ty">Self</span>(provider: quota.provider, kind: item.kind, label: text)`,
  `    }`,
  `}`,
  ``,
  `<span class="kw">extension</span> <span class="ty">DigimonStatus</span> {`,
  `    <span class="kw">var</span> isEvolveReady: <span class="ty">Bool</span> { enabled && canEvolve == <span class="kw">true</span> }`,
  `    <span class="kw">var</span> remainingToNext: <span class="ty">String</span> {`,
  `        <span class="ty">DigimonVisual</span>.<span class="fn">compactTokens</span>(tokensToNext)`,
  `    }`,
  `}`,
];
edCode.innerHTML = CODE_LINES.map((line, i) => `<div class="ed-line"><span class="ed-ln">${i + 1}</span><span>${line || ' '}</span></div>`).join('');

// ---------- Terminal (Right-center macOS window: Codex CLI) ----------
const TERM = { x: 740, y: 88, w: 940, h: 740 };
const term = windowFrame(TERM.x, TERM.y, TERM.w, TERM.h - 36, 'aieyes — codex — 118×34', 12);
const termBody = el('div', 'term light abs', term.content, { inset: 0, padding: 0 });
const hist = el('div', 'abs', termBody, { left: '22px', right: '22px', top: '14px' });
const composer = el('div', 'composer', termBody);
const statusLine = el('div', 'line', composer, { marginBottom: '6px', paddingLeft: '2px' });
const composerBox = el('div', 'box', composer);
const hint = el('div', 'hint', composer);
const span = (cls, s) => `<span class="${cls}">${s}</span>`;
const user = s => `<span class="user">${span('dim', '›')} ${esc(s)}</span>`;
const did = (verb, rest) => `• ${span('b', verb)} ${rest}`;
const sub = s => `  ${span('dim', '└')} ${s}`;
const diff = (path, add, del) => `${esc(path)} ${span('ok', '(+' + add)}${del ? ' ' + span('red', '-' + del + ')') : span('ok', ')')}`;
function banner() {
  const rows = ['>_ OpenAI Codex (v0.62.0)', '', 'model:     gpt-5.3-codex high   /model to change', 'directory: ~/dev/aieyes'];
  const width = 50;
  return [span('dim', '╭' + '─'.repeat(width + 2) + '╮'),
    ...rows.map(r => span('dim', '│ ') + esc(r.padEnd(width)).replace('>_ OpenAI Codex', span('b', '&gt;_ OpenAI Codex')).replace('(v0.62.0)', span('dim', '(v0.62.0)')).replace('/model to change', span('dim', '/model to change')) + span('dim', ' │')),
    span('dim', '╰' + '─'.repeat(width + 2) + '╯')];
}
const LOG = [];
const log = (t, ...lines) => lines.forEach(l => LOG.push([t, l]));
log(-1, ...banner(), '', user('给菜单栏额度圆环补齐重置倒计时显示，并完善单元测试'), '', '• 先检查 QuotaRingCore.swift 和 MenuRingSnapshot 的实现。', '', did('Explored', ''), sub('Read QuotaRingCore.swift, SessionActivity.swift'));
log(1.4, '', did('Edited', diff('apps/macos/Sources/Aieyes/QuotaRingCore.swift', 28, 6)));
log(4.5, '', did('Ran', 'swift build --target Aieyes'));
log(6.4, sub('Build complete! (18.2s)'));
log(7.5, '', '• 构建通过，继续补充 QuotaRingTests 并执行回归测试。');
log(8.8, '', did('Edited', diff('apps/macos/Tests/AieyesTests/QuotaRingTests.swift', 54)));
log(10.6, '', did('Ran', 'swift test --filter QuotaRingTests'));
log(13.2, sub('Executed 42 tests, with 0 failures (0.68s)'));
log(34.5, '', '• 菜单栏圆环与倒计时全部验证通过，累计 Token 已突破 1.00B！');
log(45.0, '', user('再把新增加的亚古兽技能接入桌面回归测试'));
log(46.0, '', '• 好的，马上为亚古兽「小型火焰」补充断言并运行验证。');
log(47.2, '', did('Edited', diff('scripts/test-digimon-ui.cjs', 18, 2)));

const TYPES = [{ start: 43.2, end: 44.8, text: '再把新增加的亚古兽技能接入桌面回归测试', sent: 45.0 }];
function typed(t) {
  for (const k of TYPES) {
    if (t < k.start || t >= k.sent) continue;
    const n = Math.floor(clamp((t - k.start) / (k.end - k.start)) * k.text.length + .001);
    return [...k.text].slice(0, n).join('');
  }
  return '';
}

// ---------- Safari / Docs Browser (pops to front during Scene 2) ----------
const BROWSER = { x: 180, y: 74, w: 1120, h: 780 };
const browser = el('div', 'window light', desk, { left: BROWSER.x + 'px', top: BROWSER.y + 'px', width: BROWSER.w + 'px', height: BROWSER.h + 'px', zIndex: 9, opacity: 0 });
const tabs = el('div', 'tabs', browser), blights = el('div', 'lights', tabs, { top: '16px' });
['#ff5f57', '#febc2e', '#28c840'].forEach(c => el('i', '', blights, { background: c }));
el('div', 'tab', tabs, {}, 'PostgreSQL 在线 Schema 迁移最佳实践 · 工程文档');
el('div', 'urlbar', browser, {}, '<div>docs.internal.dev/database/zero-downtime-migrations</div>');
const pageClip = el('div', 'abs', browser, { left: 0, right: 0, top: '86px', bottom: 0, overflow: 'hidden' });
const article = el('div', 'article', pageClip, { top: 0 }, `
  <h1>零停机 Schema 迁移检查清单</h1>
  <div class="meta">架构规范 · api-gateway · 预计阅读 6 分钟</div>
  <p>在生产环境执行数据库迁移时，先以向后兼容的方式新增列，再通过双写逐步回填历史记录，最后再切换读取路径。</p>
  <h2>一、验证迁移脚本幂等性</h2>
  <p>每次提交迁移前，在隔离环境中连续运行两次 <code>db:migrate</code> 并校验索引锁持有时间，确保不会阻塞在线请求。</p>
  <pre>npm run db:migrate --workspace=api-gateway
npm run test:schema --workspace=api-gateway</pre>
  <h2>二、自动化回归与回滚点</h2>
  <p>结合 Agent 自动执行测试时，建议保留人工审批确认步骤，在桌面直接核对命令与目标工作区后再放行。</p>`);

// ---------- Digimon Desktop Pet (Koromon -> evolves to Agumon!) ----------
// Placed cleanly on the bottom-right desktop, facing LEFT (inward!) so Bubble Blow & Baby Flame shoot across desktop!
const PET_AT = { x: 1690, y: 790 };
const digimon = createDigimonPet({ x: PET_AT.x, y: PET_AT.y, bodyW: 148, flipLeft: true, stages: ['1-koromon', '2-agumon'] });

// Real native macOS Pet Orbit Badges around Koromon!
const ORBIT_SLOTS = [
  { key: 'codex', src: `${SHOT}orbit-codex.png`, dx: -76, dy: -22 },
  { key: 'claude', src: `${SHOT}orbit-claude.png`, dx: -92, dy: 52, warn: true },
  { key: 'agy', src: `${SHOT}orbit-antigravity.png`, dx: -52, dy: 120 },
];
const orbitNodes = ORBIT_SLOTS.map(slot => {
  const wrap = el('div', 'orbit-node', desk, { left: (PET_AT.x + slot.dx) + 'px', top: (PET_AT.y + slot.dy) + 'px', opacity: 0 });
  const pulse = slot.warn ? el('div', 'orbit-pulse', wrap) : null;
  img(wrap, slot.src, { width: '68px', height: '68px' });
  return { ...slot, wrap, pulse };
});

// Real native macOS Pet Interaction Card (pops to the left of Claude orbit badge!)
const CARD_POS = { x: PET_AT.x - 462, y: PET_AT.y - 170 };
const interactCard = el('div', 'interact-card', desk, { left: CARD_POS.x + 'px', top: CARD_POS.y + 'px', opacity: 0 });
img(interactCard, `${SHOT}pet-interaction.png`, { width: '364px', height: '414px' });
const allowHL = hl(interactCard, [30, 250, 304, 30], C.green);

// Real native macOS Digimon Hover HUD & Ready-to-Evolve Bubble!
const hoverHud = el('div', 'hover-hud', desk, { left: (PET_AT.x - 196) + 'px', top: (PET_AT.y + 18) + 'px', opacity: 0 });
img(hoverHud, `${SHOT}digimon-hover.png`, { width: '192px', height: '132px' });
const evolveBubble = el('div', 'evolve-bubble', desk, { left: (PET_AT.x - 152) + 'px', top: (PET_AT.y + 24) + 'px', opacity: 0 });
img(evolveBubble, `${SHOT}digimon-evolve.png`, { width: '148px', height: '114px' });
const evolveBtnHL = hl(evolveBubble, [18, 63, 102, 26], C.pink);

const evoBanner = el('div', 'evo-banner', stage, {}, '✨ 进化成功 · 滚球兽 → 亚古兽（成长期）');

// ---------- Timeline States ----------
// Phases: working (Row 1 Bubble Blow / Baby Flame!), tool (Row 7 Tackle / Sharp Claw), thinking (Row 8), needsInput (Row 3), complete (Row 4), idle (Row 0)
const PHASES = [
  [0, 'working'], [4.5, 'tool'], [7.4, 'thinking'], [8.8, 'working'], [10.6, 'tool'], [13.2, 'complete'],
  [16.0, 'working'], [18.8, 'needsInput'], [28.6, 'complete'], [30.2, 'working'], [34.2, 'complete'], [36.0, 'idle'],
  [45.0, 'working'], [48.2, 'tool'],
];
const ROW_MAP = { idle: [0, '滚球兽 · 空闲'], working: [1, '滚球兽 · 技能 泡泡'], tool: [7, '滚球兽 · 滚球撞击'], thinking: [8, '滚球兽 · 思考中'], needsInput: [3, 'Claude 等待审批'], complete: [4, '已完成'] };
const ROW_MAP_AGU = { idle: [0, '亚古兽 · 成长期'], working: [1, '亚古兽 · 技能 小型火焰'], tool: [7, '亚古兽 · 利爪斩击'], complete: [4, '进化完成！'] };
const FRONT = [[0, '终端'], [14.8, 'Safari'], [31.8, '终端']];
const CLOCK = [[0, 1185], [14.8, 1188], [31.8, 1196], [50.5, 1201]];
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// Pointer choreography (exact pixel alignment to orbit badge, Allow button, Koromon hover, Evolve button!)
const POINTER = [
  // Click Safari, read docs, then click Claude orbit badge & click "允许本次"
  { keys: [[14.0, 960, 520], [14.7, 420, 320], [16.5, 420, 380], [19.4, 420, 380],
      [21.6, PET_AT.x - 58, PET_AT.y + 86], [22.2, PET_AT.x - 58, PET_AT.y + 86],
      [24.2, CARD_POS.x + 150, CARD_POS.y + 266], [28.0, CARD_POS.x + 150, CARD_POS.y + 266],
      [28.5, CARD_POS.x + 150, CARD_POS.y + 266], [30.0, 560, 420]],
    clicks: [14.8, 22.0, 28.4] },
  // Hover Koromon -> inspect evolution HUD -> click "进化" button!
  { keys: [[35.5, 1180, 580], [37.0, PET_AT.x + 70, PET_AT.y + 80], [40.2, PET_AT.x + 70, PET_AT.y + 80],
      [40.9, PET_AT.x - 82, PET_AT.y + 100], [41.7, PET_AT.x - 82, PET_AT.y + 100],
      [42.8, 1100, 740]],
    clicks: [41.2] },
];

// Camera push-ins highlighting the real macOS interactions
const CAM = [
  [0, 960, 540, 1], [2.4, 960, 540, 1], [3.3, 1460, 820, 1.38], [6.2, 1460, 820, 1.38], [7.2, 960, 540, 1],
  [18.6, 960, 540, 1], [19.8, 1520, 780, 1.48], [21.9, 1520, 780, 1.48], [22.7, 1420, 730, 1.52], [29.4, 1420, 730, 1.52], [30.4, 960, 540, 1],
  [35.6, 960, 540, 1], [36.8, 1580, 820, 1.62], [44.2, 1580, 820, 1.62], [45.4, 1480, 800, 1.42], [49.4, 1480, 800, 1.42], [50.4, 960, 540, 1], [DURATION, 960, 540, 1],
];

// Scene chips & callouts
const SCENES = [
  { at: 0, time: '19:45', title: '日常写代码 · 滚球兽相伴', sub: '菜单栏额度圆环实时更新，滚球兽在桌边释放招牌技能' },
  { at: 15.0, time: '19:48', title: '切去查文档 · 桌宠轨道直达审批', sub: 'Agent 等待确认时主动提醒，在桌宠旁一点即批' },
  { at: 32.0, time: '19:56', title: '累计 Token 达标 · 点击触发进化', sub: '从滚球兽进化为亚古兽，一路随代码成长' },
];
const CUTS = [15.0, 32.0];
const chips = SCENES.map(s => {
  const big = el('div', 'chip', stage, { opacity: 0 });
  el('div', 'time', big, {}, s.time);
  const title = text(big, s.title, 'title'), subline = text(big, s.sub, 'sub');
  const pill = el('div', 'pill light', stage, { opacity: 0 }, `<em></em>${esc(s.title)}`);
  return { ...s, big, title, subline, pill, now: pill.firstChild };
});
const CALLOUTS = [
  [2.8, 6.4, '滚球兽宽画幅「泡泡」技能，实时反映编码与工具执行', C.pink, 620],
  [9.0, 13.0, '顶部菜单栏自带额度圆环与实时状态，抬眼即知', C.blue, 960],
  [19.4, 22.8, '桌宠轨道徽标：一眼看清多 Agent 额度与等待状态', C.orange, 660],
  [24.0, 28.2, '无需切回终端，直接在桌宠旁审核命令并一键允许', C.green, 660],
  [37.2, 40.6, '悬停查看进化 HUD：已达 1.00B Token，可进化为亚古兽', C.pink, 660],
  [45.6, 49.4, '进化为亚古兽（成长期），解锁全新「小型火焰」技能！', C.orange, 660],
].map(([a, b, label, color, x = 960]) => ({ a, b, x, e: callout(label, color) }));

const veil = el('div', 'abs', stage, { inset: 0, background: '#f6f7fb', opacity: 0, zIndex: 65 });
const demo = el('div', 'demo', stage, {}, '界面为 macOS 原生渲染 · 合成演示数据');
const renderClosing = buildClosingCard({
  outroAt: OUTRO,
  tagline1: '写代码时，',
  tagline2: '数码兽与你一同进化。',
  recapText: '滚球兽 → 亚古兽 → 战斗暴龙兽X · 轨道一键审批 · 菜单栏额度圆环',
  footText: 'macOS 原生 SwiftUI 界面 · 合成演示数据 · 内置数码兽亚古兽进化系',
  pets: [
    { src: '/.local/promo/digimon/1-koromon/spritesheet.png', x: 830, y: 642, size: 102, row: 4, col: 2 },
    { src: '/.local/promo/digimon/2-agumon/spritesheet.png', x: 988, y: 632, size: 112, row: 4, col: 2, flip: true },
  ],
});

let frontKey = '', termKey = '';
window.DURATION = DURATION;
window.renderAt = t => {
  applyCamera(t, CAM);
  const front = step(t, FRONT);
  if (front !== frontKey) {
    frontKey = front;
    appName.textContent = front;
    menus.innerHTML = MENUS[front].map(m => `<span>${m}</span>`).join('');
  }
  clock.textContent = `10月21日 周三  ${hhmm(Math.floor(keyed(t, CLOCK)))}`;
  const inBrowser = front === 'Safari';
  browser.style.opacity = io(t, 14.6, .35, 31.6, .35);
  browser.style.display = parseFloat(browser.style.opacity) > .01 ? 'block' : 'none';
  browser.style.zIndex = inBrowser ? 14 : 9;
  term.box.classList.toggle('inactive', front !== '终端');
  edWin.box.classList.toggle('inactive', front !== 'Code');
  article.style.transform = `translateY(${-keyed(t, [[15.2, 0], [19.0, 260]])}px)`;

  // Terminal content
  const phase = step(t, PHASES);
  const lines = LOG.filter(([k]) => k <= t).map(([, l]) => l);
  const draft = typed(t);
  const active = ['working', 'thinking', 'tool'].includes(phase);
  const secs = Math.max(0, Math.floor(t * 2 + 18));
  const status = active ? `${span('vio', Math.floor(t * 2.5) % 2 ? '•' : '◦')} ${span('b', 'Working')} ${span('dim', `(${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s • esc to interrupt)`)}` : '';
  const key = [lines.length, status, draft].join('|');
  if (key !== termKey) {
    termKey = key;
    statusLine.innerHTML = status || '&nbsp;';
    composerBox.innerHTML = `${span('dim', '›')} ` + (draft ? esc(draft) + '<span class="cursor" style="width:2px"></span>' : span('dim', 'Ask Codex to do anything'));
    hint.innerHTML = `⏎ send   ⇧⏎ newline   ⌃T transcript<span style="float:right">${Math.round(86 - t * .25)}% context left</span>`;
    hist.innerHTML = lines.slice(-19).map(l => `<div class="line">${l || ' '}</div>`).join('');
  }

  // Menu bar live status + Dock badge
  Object.entries(statusIcons).forEach(([p, e]) => { e.style.opacity = p === phase ? 1 : 0; });
  dockBadge.style.opacity = io(t, 18.8, .25, 28.4, .25);

  // Digimon Pet (Koromon -> evolves at t=41.2..43.6 -> Agumon!)
  const evolved = t >= 43.6;
  const evolving = t >= 41.2 && t < 43.6;
  const canEvolveReady = t >= 34.4 && t < 41.2;
  const hoveringPet = t >= 36.8 && t < 40.5;
  let since = 0;
  for (const [k, p] of PHASES) if (k <= t && p !== step(k - .001, PHASES)) since = k;
  const [row, caption] = (evolved ? ROW_MAP_AGU : ROW_MAP)[phase] || [0, '滚球兽'];
  const progress = evolved ? 0.04 : clamp(mix(0.92, 1.0, ramp(t, 0, 34.4, E.lin)));
  digimon.render({
    stage: evolved ? '2-agumon' : '1-koromon',
    row,
    elapsedMs: (t - since) * 1000,
    progress,
    accent: evolved ? '#F59E0B' : '#F472B6',
    showGauge: !hoveringPet && !canEvolveReady && !evolving,
    caption: evolving ? '进化中…' : caption,
    rimGlow: canEvolveReady ? (0.45 + 0.55 * (0.5 + 0.5 * Math.sin((t - 34.4) * 5.2))) : 0,
    evolve: evolving ? { from: '1-koromon', to: '2-agumon', progress: (t - 41.2) / 2.4 } : null,
  });

  // Pet Orbit Badges (visible during Scene 2 when multiple agents run & Claude waits!)
  const orbitOn = io(t, 18.2, .4, 30.8, .35);
  orbitNodes.forEach((n, i) => {
    const k = clamp((orbitOn - i * .08) / .75);
    put(n.wrap, { s: mix(.45, 1, E.back(k)), o: k });
    if (n.pulse) {
      const waiting = t >= 18.8 && t < 28.4;
      const p = ((t * 0.9) % 1);
      put(n.pulse, { s: mix(1, 1.38, E.out(p)), o: waiting ? (1 - p) * .85 : 0 });
    }
  });

  // Real native Pet Interaction Card (opens when user clicks Claude orbit badge at 22.0, closes at 28.5)
  const cardO = pops(interactCard, t, 22.05, 28.45);
  put(interactCard, { s: mix(.9, 1, ramp(t, 22.05, .32, E.back)), o: cardO });
  glow(allowHL, io(t, 24.4, .28, 28.3, .2));

  // Real native Digimon Hover Card & Evolve Bubble
  const hudO = pops(hoverHud, t, 36.9, 40.5);
  put(hoverHud, { x: (1 - hudO) * 14, s: mix(.94, 1, hudO), o: hudO });
  const bubO = pops(evolveBubble, t, 34.5, 41.25) * (1 - hudO);
  evolveBubble.style.display = bubO > .01 ? 'block' : 'none';
  put(evolveBubble, { x: (1 - bubO) * 10, s: mix(.92, 1, bubO), o: bubO });
  glow(evolveBtnHL, io(t, 40.6, .2, 41.25, .15));

  // Evolution celebration toast
  const evoO = io(t, 43.4, .35, 46.8, .4);
  evoBanner.style.opacity = evoO;
  evoBanner.style.transform = `translateX(-50%) translateY(${(1 - evoO) * -14}px)`;

  // Pointer & Overlays
  renderPointer(t, POINTER);
  const cut = Math.max(0, ...CUTS.map(c => io(t, c - .6, .4, c + .1, .4)));
  desk.style.filter = cut > .02 ? `blur(${cut * 6}px)` : 'none';
  veil.style.opacity = Math.max(cut * .55, ramp(t, OUTRO - .8, .7, E.lin)) * (1 - ramp(t, DURATION - .9, .9));
  stage.style.opacity = ramp(t, 0, .7, E.lin) * (1 - ramp(t, DURATION - .9, .9, E.inOut));
  chips.forEach((c, i) => {
    const end = i < CUTS.length ? CUTS[i] : OUTRO, start = c.at + (i ? .25 : .4);
    put(c.big, { y: (1 - ramp(t, start, .55)) * 20, o: io(t, start, .45, start + 2.6, .45) });
    reveal(c.title, ramp(t, start + .2, .55, E.lin));
    reveal(c.subline, ramp(t, start + .5, .8, E.lin));
    put(c.pill, { o: io(t, start + 2.9, .35, end - .7, .35), y: (1 - ramp(t, start + 2.9, .45)) * 8 });
    c.now.textContent = hhmm(Math.floor(keyed(t, CLOCK)));
  });
  CALLOUTS.forEach(({ a, b, x, e }) => {
    const o = io(t, a, .35, b, .3);
    put(e, { x: x - e.offsetWidth / 2, y: 944 - e.offsetHeight / 2 + (1 - o) * 12, o });
  });
  demo.style.opacity = io(t, .8, .5, OUTRO - .7, .4) * .85;
  renderClosing(t);
};

window.CUES = {
  duration: DURATION, arpeggio: [0.8, DURATION - 1.8], bright: [0.5, OUTRO - .4], rhythm: [0.4, DURATION - 1.4],
  sparse: [[0, OUTRO]], cuts: [...CUTS, 43.4, OUTRO],
  sounds: [[18.8, 'needs-input.wav', .72], [28.6, 'complete.wav', .55], [34.4, 'complete.wav', .65], [43.5, 'complete.wav', .75]],
  clicks: POINTER.flatMap(p => p.clicks),
  keys: Array.from({ length: 24 }, (_, i) => +(43.2 + i * 0.065).toFixed(3)),
  pops: [34.5, 41.2],
};
window.ready = T.waitAll().then(() => {
  window.renderAt(Number(new URLSearchParams(location.search).get('t') || 0));
  return true;
});
