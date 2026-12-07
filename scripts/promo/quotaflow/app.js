// Promo 02: Menu Bar Quota Rings, Multi-Account Switching, Auto-Valuation & Scheduled Wakeups (Light macOS, 66s)
const { clamp, E, ramp, io, mix, step, keyed, esc, C, createToolkit } = window.AieyesPromo;
const SHOT = '/.local/promo/native/suite/';
const DURATION = 66, OUTRO = 58.5;
const stage = document.getElementById('stage');
const T = createToolkit(stage, 'light');
const { desk, menubar, appName, menus, clock, statusHL, ICON_X, el, img, put, text, reveal, hl, glow, pops, windowFrame, nativeWindowFrame, notification, callout, createDigimonPet, renderPointer, applyCamera, buildClosingCard } = T;

// ---------- Menu Bar Aieyes Quota Rings (changes across morning red -> switched blue -> afternoon!) ----------
const MENU_ICON = { idle: 'circle-dotted', working: 'waveform', thinking: 'sparkles', tool: 'gearshape-2', needsInput: 'hand-raised-fill', complete: 'checkmark' };
const menuSets = Object.fromEntries(['morning', 'switched', 'afternoon'].map(state => [
  state,
  Object.fromEntries(Object.entries(MENU_ICON).map(([phase, name]) =>
    [phase, img(menubar, `${SHOT}${state}/menu-${name}.png`, { position: 'absolute', left: ICON_X - 110 + 'px', top: '3px', width: '220px', height: '28px', opacity: 0 })])),
]));
const MENUS = { 终端: ['Shell', '编辑', '显示', '窗口', '帮助'], Aieyes: ['编辑', '窗口', '帮助'] };

// ---------- Terminal: Codex CLI ----------
const TERM = { x: 64, y: 60, w: 1120, h: 770 };
const term = windowFrame(TERM.x, TERM.y, TERM.w, TERM.h - 36, 'aieyes — codex — 132×38', 12);
const termBody = el('div', 'term light abs', term.content, { inset: 0, padding: 0 });
const hist = el('div', 'abs', termBody, { left: '22px', right: '22px', top: '14px' });
const composer = el('div', 'composer', termBody);
const statusLine = el('div', 'line', composer, { marginBottom: '6px', paddingLeft: '2px' });
const composerBox = el('div', 'box', composer);
const hint = el('div', 'hint', composer);
const span = (cls, s) => `<span class="${cls}">${s}</span>`;
const PROMPT = `${span('acc', '~/dev/aieyes')} ${span('vio', '❯')} `;
const user = s => `<span class="user">${span('dim', '›')} ${esc(s)}</span>`;
const did = (verb, rest) => `• ${span('b', verb)} ${rest}`;
const sub = s => `  ${span('dim', '└')} ${s}`;
const diff = (path, add, del) => `${esc(path)} ${span('ok', '(+' + add)}${del ? ' ' + span('red', '-' + del + ')') : span('ok', ')')}`;
function banner() {
  const rows = ['>_ OpenAI Codex (v0.62.0)', '', 'model:     gpt-5.3-codex high   /model to change', 'directory: ~/dev/aieyes'];
  const width = 52;
  return [span('dim', '╭' + '─'.repeat(width + 2) + '╮'),
    ...rows.map(r => span('dim', '│ ') + esc(r.padEnd(width)).replace('>_ OpenAI Codex', span('b', '&gt;_ OpenAI Codex')).replace('(v0.62.0)', span('dim', '(v0.62.0)')).replace('/model to change', span('dim', '/model to change')) + span('dim', ' │')),
    span('dim', '╰' + '─'.repeat(width + 2) + '╯')];
}
const LOG = [];
const log = (t, ...lines) => lines.forEach(l => LOG.push([t, l]));
log(-1, ...banner(), '', user('重构多账户额度圆环组件，并把 5h/7d 估值放进可折叠计算依据'), '', '• 已完成 QuotaRingCore 与双弧渲染重构，正在运行 macOS 构建验证。', '', did('Edited', diff('apps/macos/Sources/Aieyes/QuotaRings.swift', 46, 12)), '', did('Ran', 'swift build'), sub('Build complete! (24.1s)'));
log(1.6, '', '• 构建通过，接下来补充 QuotaRingTests。');
log(2.3, '', span('warn', "⚠︎ Heads up, you've used over 90% of your 5h limit. Run /status for a breakdown."));
log(16.8, ''); // Switched account!
log(19.5, PROMPT + 'codex resume --last');
log(19.7, ...banner(), '', user('重构多账户额度圆环组件，并把 5h/7d 估值放进可折叠计算依据'), '', '• 构建通过，接下来补充 QuotaRingTests。');
log(20.8, '', user('继续'));
log(21.4, '', '• 好的，已切换到团队工作区，接着补齐 QuotaRingTests 并运行全量测试。');
log(22.6, '', did('Edited', diff('apps/macos/Tests/AieyesTests/QuotaRingTests.swift', 68)));
log(24.0, '', did('Ran', 'swift test --filter QuotaRingTests'));
log(25.8, sub('Executed 18 tests, with 0 failures (0.51s)'));
log(26.8, '', '• 全部测试通过！');
log(38.0, PROMPT + 'git commit -am "完善额度圆环与自动估值展示"', '[main 7e4b2a9] 完善额度圆环与自动估值展示', ' 4 files changed, 114 insertions(+), 12 deletions(-)');
const MODE = [[-1, 'codex'], [16.8, 'shell'], [19.5, 'busy'], [19.7, 'codex'], [38.0, 'shell']];
const TYPES = [
  { start: 18.2, end: 19.35, text: 'codex resume --last', sent: 19.5 },
  { start: 20.1, end: 20.65, text: '继续', sent: 20.8, ime: true },
];
function typed(t) {
  for (const k of TYPES) {
    if (t < k.start || t >= k.sent) continue;
    const n = Math.floor(clamp((t - k.start) / (k.end - k.start)) * k.text.length + .001);
    return { text: [...k.text].slice(0, n).join(''), into: k.ime ? 'composer' : 'shell' };
  }
  return null;
}

// ---------- Digimon Desktop Pet (Koromon!) ----------
const PET_AT = { x: 1690, y: 792 };
const digimon = createDigimonPet({ x: PET_AT.x, y: PET_AT.y, bodyW: 146, flipLeft: true, stages: ['1-koromon'] });

// ---------- Real Native macOS Menu Bar Panel Popover ----------
const PANEL = { header: 51, footer: 663 };
const POP = { x: ICON_X - 225, y: 44 };
const pop = el('div', 'pop light', desk, { left: POP.x + 'px', top: POP.y + 'px', opacity: 0, zIndex: 40 });
el('div', 'arrow', pop);
const popFrame = el('div', 'frame', pop);
function panelPage(base, tall, tallHeight) {
  const layer = el('div', 'abs', popFrame, { inset: 0, opacity: 0 });
  img(layer, SHOT + base, { top: 0, height: '720px' });
  const page = { layer, scroller: null };
  if (tall) {
    const clip = el('div', 'abs', layer, { left: 0, top: PANEL.header + 'px', width: '450px', height: PANEL.footer - PANEL.header + 'px', overflow: 'hidden', background: '#f6f6f8' });
    page.scroller = el('div', 'abs', clip, { left: 0, top: -PANEL.header + 'px', width: '450px', height: tallHeight + 'px' });
    img(page.scroller, SHOT + tall, { height: tallHeight + 'px' });
  }
  return page;
}
const P = {
  dials: panelPage('morning/panel-dials.png'),
  morning: panelPage('morning/panel.png', 'morning/panel-tall.png', 1600),
  afternoon: panelPage('afternoon/panel.png', 'afternoon/panel-tall.png', 1600),
  night: panelPage('night/panel.png'),
};
const PH = {
  dialsRed: hl(P.dials.layer, [16, 360, 108, 128], C.red),
  dialsTeam: hl(P.dials.layer, [126, 360, 108, 128], C.blue),
  styleBtn: hl(P.dials.layer, [224, 326, 34, 30], C.violet),
  switchBtn: hl(P.morning.scroller, [22, 826, 150, 36], C.violet),
  valRow: hl(P.afternoon.scroller, [14, 734, 422, 54], C.cyan),
  mainBtn: hl(P.night.layer, [343, 686, 28, 28], C.orange),
};
const POPS = [
  { open: 4.4, close: 12.6, pages: [[0, 'dials'], [8.1, 'morning']], scroll: [[8.8, 0], [10.4, 378]] },
  { open: 29.8, close: 33.4, pages: [[0, 'afternoon']], scroll: [[30.5, 0], [31.9, 300]] },
  { open: 40.4, close: 41.8, pages: [[0, 'night']] },
];

// ---------- Native macOS Account Switch Windows ----------
const targets = windowFrame(640, 240, 640, 470, '切换账户', 30);
const tBefore = img(targets.content, SHOT + 'morning/targets.png', { width: '640px', height: '470px' });
const tAfter = img(targets.content, SHOT + 'switched/targets.png', { width: '640px', height: '470px', opacity: 0 });
const tRow = hl(targets.content, [18, 58, 604, 88], C.violet);
const tUsing = hl(targets.content, [18, 58, 604, 88], C.green);
const tDim = el('div', 'abs', targets.content, { inset: 0, background: 'rgba(30,32,40,.07)', opacity: 0 });
const sheet = el('div', 'abs', desk, { left: '695px', top: '276px', width: '530px', height: '400px', borderRadius: '0 0 12px 12px', overflow: 'hidden', background: '#fff', boxShadow: '0 22px 60px rgba(40,44,70,.24),0 0 0 1px rgba(0,0,0,.09)', zIndex: 31, opacity: 0 });
img(sheet, SHOT + 'morning/confirm.png', { width: '530px', height: '400px', position: 'absolute' });
const sArrow = hl(sheet, [16, 60, 208, 32], C.violet);

// ---------- Native macOS Rolling Auto-Valuation Window ----------
const EST = { header: 128, footer: 576 };
const estimate = windowFrame(680, 145, 530, 600, '团队工作区 · 额度估值', 30);
img(estimate.content, SHOT + 'afternoon/estimate.png', { width: '530px', height: '600px' });
const estClip = el('div', 'abs', estimate.content, { left: 0, top: EST.header + 'px', width: '530px', height: EST.footer - EST.header + 'px', overflow: 'hidden', background: '#fff' });
const estScroller = el('div', 'abs', estClip, { left: 0, top: -EST.header + 'px', width: '530px', height: '2520px' });
img(estScroller, SHOT + 'afternoon/estimate-tall.png', { width: '530px', height: '2520px' });
const EST_SCROLL = [[35.0, 0], [36.2, 820], [37.4, 1080]];

// ---------- Native macOS Main Window (Overview Dials -> Analytics -> Wakeups + Editor) ----------
const MAIN = { x: 350, y: 58, s: .87 };
const main = nativeWindowFrame(MAIN.x, MAIN.y, 1360, 900, 30);
main.box.style.transform = `scale(${MAIN.s})`;
const mainPages = Object.fromEntries(['overview', 'analytics', 'wakeups', 'wakeups-draft', 'wakeups-deployed'].map(n =>
  [n, img(main.content, `${SHOT}night/${n}.png`, { width: '1360px', height: '900px', opacity: 0 })]));
const MH = {
  analyticsNav: hl(main.content, [12, 214, 192, 36], C.cyan),
  wakeNav: hl(main.content, [12, 492, 192, 36], C.orange),
  createBtn: hl(main.content, [252, 122, 84, 30], C.orange),
  deployBtn: hl(main.content, [306, 554, 56, 30], C.orange),
  statusLine: hl(main.content, [246, 584, 250, 30], C.green),
};
const mainDim = el('div', 'abs', main.content, { left: 0, top: '52px', width: '1360px', height: '848px', borderRadius: '0 0 18px 18px', background: 'rgba(30,32,40,.08)', opacity: 0 });
const editor = el('div', 'abs', main.content, { left: '405px', top: '52px', width: '550px', height: '660px', borderRadius: '0 0 12px 12px', overflow: 'hidden', background: '#fff', boxShadow: '0 22px 60px rgba(40,44,70,.24),0 0 0 1px rgba(0,0,0,.09)', opacity: 0 });
img(editor, SHOT + 'night/wake-editor.png', { width: '550px', height: '660px', position: 'absolute' });
const edTimes = hl(editor, [20, 286, 512, 134], C.orange);

// ---------- Early Reset macOS Notification Banner ----------
const noteTeam = notification('订阅额度提前重置', ['Codex · 团队工作区', '5h：剩余 100%（原预计 15:45）；7d：剩余 100%']);

// ---------- Floating 5h Auto-Valuation History Card ----------
const compare = el('div', 'card light', stage, { left: '1340px', top: '236px', width: '520px', height: '420px', opacity: 0, zIndex: 75 });
el('div', 'abs', compare, { left: '34px', top: '28px', font: '600 25px var(--font)' }, '团队工作区 · 5h 额度自动估值');
el('div', 'abs', compare, { left: '34px', top: '66px', font: '17px var(--font)', color: 'var(--muted)' }, '最近 4 个窗口 API 等价价值 · 自动滚动采样');
const VALUES = [['10/17', 35.8], ['10/19', 34.7], ['10/20', 36.1], ['今天', 35.2]];
const columns = VALUES.map(([day, v], i) => {
  const x = 46 + i * 116, h = v / 36.1 * 188;
  const bar = el('div', 'bar', compare, { left: x + 'px', width: '74px', top: 325 - h + 'px', height: h + 'px', transformOrigin: '50% 100%',
    background: i === 3 ? `linear-gradient(180deg,${C.cyan},#1bb3b8)` : 'linear-gradient(180deg,#c9cfe0,#dfe3ee)' });
  const num = el('div', 'abs', compare, { left: x - 20 + 'px', width: '114px', textAlign: 'center', top: 325 - h - 34 + 'px', font: '600 20px var(--font)', color: i === 3 ? C.cyan : '#4a4e5c' }, '$' + v.toFixed(2));
  el('div', 'abs', compare, { left: x - 20 + 'px', width: '114px', textAlign: 'center', top: '338px', font: '17px var(--font)', color: 'var(--muted)' }, day);
  return { bar, num };
});
el('div', 'abs', compare, { left: '34px', top: '378px', font: '15px var(--ui)', color: 'var(--faint)' }, '自动估值默认开启 · 演示数据');

// ---------- Schedule & Phases ----------
const PHASES = [[0, 'working'], [2.5, 'thinking'], [16.8, 'idle'], [20.8, 'working'], [24.0, 'tool'], [26.8, 'complete'], [38.0, 'idle']];
const ROW_MAP = { idle: [0, '滚球兽 · 待命'], working: [1, '滚球兽 · 技能 泡泡'], tool: [7, '滚球兽 · 滚球撞击'], thinking: [8, '滚球兽 · 思考中'], complete: [4, '测试通过！'] };
const FRONT = [[0, '终端'], [12.7, 'Aieyes'], [17.9, '终端'], [33.4, 'Aieyes'], [38.6, '终端'], [41.8, 'Aieyes']];
const CLOCK = [[0, 640], [26.8, 646], [26.9, 845], [39.5, 850], [39.6, 1350], [OUTRO, 1354]];
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const POINTER = [
  // Open menu bar panel -> view Dials -> switch to Cards -> click Switch Account -> confirm
  { keys: [[3.4, 860, 560], [4.3, ICON_X, 17], [5.2, ICON_X, 17], [7.5, POP.x + 240, POP.y + 340], [8.2, POP.x + 240, POP.y + 340],
      [11.4, POP.x + 96, POP.y + 492], [12.6, POP.x + 96, POP.y + 492],
      [13.6, 1220, 380], [14.3, 1220, 380], [15.8, 1152, 640], [16.9, 1152, 640], [17.8, 720, 740]],
    clicks: [4.35, 8.05, 12.5, 14.2, 16.6] },
  // Open panel -> open Rolling Valuation
  { keys: [[29.0, 1080, 560], [29.7, ICON_X, 17], [30.4, POP.x + 360, POP.y + 320], [32.6, POP.x + 220, POP.y + 496], [33.4, POP.x + 220, POP.y + 496], [34.4, 960, 520]],
    clicks: [29.75, 33.3] },
  // Open panel -> Main Window -> Analytics -> Wakeups -> New -> Save -> Deploy
  { keys: [[39.7, 1020, 560], [40.3, ICON_X, 17], [41.4, POP.x + 357, POP.y + 700], [41.9, POP.x + 357, POP.y + 700],
      [44.6, 444, 240], [45.2, 444, 240],
      [48.2, 444, 402], [48.8, 444, 402],
      [49.8, 608, 152], [50.4, 608, 152],
      [53.4, 1130, 590], [54.1, 1130, 590],
      [54.9, 648, 442], [55.6, 648, 442]],
    clicks: [40.35, 41.7, 44.9, 48.5, 50.1, 53.8, 55.2] },
];

const CAM = [
  [0, 960, 540, 1], [3.6, 960, 540, 1], [4.5, 1520, 390, 1.38], [12.5, 1520, 390, 1.38],
  [13.4, 960, 440, 1.28], [17.4, 960, 440, 1.28], [18.2, 960, 540, 1],
  [27.0, 960, 540, 1], [27.7, 1680, 160, 1.48], [29.5, 1680, 160, 1.48], [30.3, 1520, 390, 1.35], [33.2, 1520, 390, 1.35],
  [34.0, 960, 480, 1.28], [38.2, 960, 480, 1.28], [39.0, 960, 540, 1],
  [50.2, 960, 540, 1], [51.0, 960, 370, 1.38], [53.8, 960, 370, 1.38], [54.6, 860, 430, 1.28], [57.2, 860, 430, 1.28], [58.0, 960, 540, 1], [DURATION, 960, 540, 1],
];

const SCENES = [
  { at: 0, time: '10:40', title: '菜单栏圆环预警 · 一键换号续聊', sub: '点开菜单栏额度圆环，切到满额工作区接着跑' },
  { at: 26.8, time: '14:05', title: '提前重置提醒 · 自动滚动估值', sub: '每一段 5h / 7d 额度的真实价值，自动采样留档' },
  { at: 39.5, time: '22:30', title: '复盘今日用量 · 部署定时唤醒', sub: '总览圆环、模型分析、按作息自动预热窗口' },
];
const CUTS = [26.8, 39.5];
const chips = SCENES.map(s => {
  const big = el('div', 'chip', stage, { opacity: 0 });
  el('div', 'time', big, {}, s.time);
  const title = text(big, s.title, 'title'), subline = text(big, s.sub, 'sub');
  const pill = el('div', 'pill light', stage, { opacity: 0 }, `<em></em>${esc(s.title)}`);
  return { ...s, big, title, subline, pill, now: pill.firstChild };
});
const CALLOUTS = [
  [5.0, 7.8, '全新表盘圆环视图：所有账户 5h / 7d 剩余与倒计时一目了然', C.violet, 620],
  [14.0, 17.0, '安全切换已保存账号，进程与配置自动衔接', C.violet, 960],
  [19.8, 23.0, '换号后 codex resume --last，原对话丝滑继续', C.green, 960],
  [27.4, 29.6, '订阅额度提前重置，macOS 通知即时送达', C.blue, 640],
  [34.6, 38.0, '自动滚动估值：近 4 段 5h 额度等价价值一目了然', C.cyan, 660],
  [45.4, 48.0, '用量分析：今日 2.84M Token、$48.76 价值与模型分布', C.cyan, 960],
  [51.0, 56.6, '部署 07:00 · 12:00 · 17:00 定时唤醒，让额度重置贴合工作节奏', C.orange, 960],
].map(([a, b, label, color, x = 960]) => ({ a, b, x, e: callout(label, color) }));

const veil = el('div', 'abs', stage, { inset: 0, background: '#f6f7fb', opacity: 0, zIndex: 65 });
const demo = el('div', 'demo', stage, {}, '界面为 macOS 原生渲染 · 合成演示数据');
const renderClosing = buildClosingCard({
  outroAt: OUTRO,
  tagline1: '所有 AI Agent，',
  tagline2: '一眼看清。',
  recapText: '菜单栏圆环 · 多号安全切换 · 自动滚动估值 · 用量分析 · 定时唤醒',
  footText: 'macOS 原生 SwiftUI 界面 · 合成演示数据 · 内置数码兽滚球兽',
  pets: [{ src: '/.local/promo/digimon/1-koromon/spritesheet.png', x: 908, y: 642, size: 104, row: 4, col: 2 }],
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
  term.box.classList.toggle('inactive', front !== '终端');

  // Terminal
  const mode = step(t, MODE), phase = step(t, PHASES), input = typed(t);
  const lines = LOG.filter(([k]) => k <= t && (t < 38.0 || k >= 38.0)).map(([, l]) => l);
  const blink = Math.floor(t * 2) % 2 === 0;
  if (mode === 'shell') lines.push(PROMPT + esc(input && input.into === 'shell' ? input.text : '') + (blink ? '<span class="cursor"></span>' : ''));
  const codex = mode === 'codex';
  const draft = input && input.into === 'composer' ? input.text : '';
  const active = codex && ['working', 'thinking', 'tool'].includes(phase);
  const status = active ? `${span('vio', Math.floor(t * 2.5) % 2 ? '•' : '◦')} ${span('b', 'Working')} ${span('dim', `(${Math.floor(t) + 12}s • esc to interrupt)`)}` : '';
  const key = [lines.length, lines[lines.length - 1], mode, status, draft, blink && !draft].join('|');
  if (key !== termKey) {
    termKey = key;
    composer.style.display = codex ? 'block' : 'none';
    statusLine.innerHTML = status || '&nbsp;';
    composerBox.innerHTML = `${span('dim', '›')} ` + (draft ? esc(draft) + '<span class="cursor" style="width:2px"></span>' : span('dim', 'Ask Codex to do anything'));
    hint.innerHTML = `⏎ send   ⇧⏎ newline   ⌃T transcript<span style="float:right">82% context left</span>`;
    hist.innerHTML = lines.slice(codex ? -20 : -24).map(l => `<div class="line">${l || ' '}</div>`).join('');
  }

  // Menu bar icons (red morning -> blue switched -> afternoon!)
  const menuState = t < 16.8 ? 'morning' : t < 26.8 ? 'switched' : 'afternoon';
  for (const [st, group] of Object.entries(menuSets)) {
    for (const [p, e] of Object.entries(group)) {
      e.style.opacity = (st === menuState && p === phase) ? 1 : 0;
    }
  }

  // Koromon on bottom-right desktop
  let since = 0;
  for (const [k, p] of PHASES) if (k <= t && p !== step(k - .001, PHASES)) since = k;
  const [row, caption] = ROW_MAP[phase] || [0, '滚球兽'];
  digimon.render({ stage: '1-koromon', row, elapsedMs: (t - since) * 1000, progress: clamp(0.55 + t * 0.004), accent: '#F472B6', showGauge: true, caption });

  // Menu bar panel popover
  const shown = POPS.find(p => t >= p.open - .05 && t < p.close + .35);
  const po = shown ? Math.min(ramp(t, shown.open, .26), 1 - ramp(t, shown.close, .2, E.lin)) : 0;
  put(pop, { s: mix(.96, 1, po), o: po });
  pop.style.display = po > .001 ? 'block' : 'none';
  statusHL.style.opacity = po;
  if (shown) {
    const page = step(t, shown.pages), prev = shown.pages.filter(([k]) => k <= t).slice(-2)[0][1];
    const pSince = shown.pages.filter(([k]) => k <= t).pop()[0];
    Object.entries(P).forEach(([k, p]) => {
      p.layer.style.opacity = k === page ? ramp(t, pSince, .22, E.lin) : k === prev && page !== prev ? 1 : 0;
      p.layer.style.zIndex = k === page ? 2 : 1;
      if (p.scroller && shown.scroll) p.scroller.style.transform = `translateY(${-keyed(t, shown.scroll)}px)`;
    });
    glow(PH.dialsRed, io(t, 5.0, .25, 7.2, .25));
    glow(PH.dialsTeam, io(t, 6.0, .25, 7.6, .25));
    glow(PH.styleBtn, io(t, 7.6, .2, 8.1, .15));
    glow(PH.switchBtn, io(t, 11.2, .25, 12.6, .2));
    glow(PH.valRow, io(t, 32.0, .25, 33.4, .2));
    glow(PH.mainBtn, io(t, 41.1, .2, 41.8, .15));
  }

  // Account switch windows
  let wo = pops(targets.box, t, 12.7, 17.7);
  put(targets.box, { s: mix(.95, 1, ramp(t, 12.7, .32, E.back)), o: wo }); targets.box.style.transformOrigin = '50% 30%';
  tAfter.style.opacity = ramp(t, 16.9, .28, E.lin);
  glow(tRow, io(t, 13.4, .25, 14.3, .2)); glow(tUsing, io(t, 17.0, .25, 17.7, .2));
  const sheetOn = Math.min(ramp(t, 14.3, .28), 1 - ramp(t, 16.65, .25, E.inOut));
  sheet.style.display = sheetOn > .001 ? 'block' : 'none';
  put(sheet, { y: (1 - sheetOn) * -32, o: sheetOn }); tDim.style.opacity = sheetOn;
  glow(sArrow, io(t, 14.7, .25, 16.3, .25));

  // Early reset notification
  const nOut = ramp(t, 29.7, .35, E.in), nIn = ramp(t, 27.1, .42);
  put(noteTeam, { x: 1495 + (1 - nIn) * 440 + nOut * 440, y: 46, o: nIn * (1 - nOut) });

  // Auto-valuation window + comparison card
  wo = pops(estimate.box, t, 33.4, 38.5);
  put(estimate.box, { s: mix(.95, 1, ramp(t, 33.4, .32, E.back)), o: wo }); estimate.box.style.transformOrigin = '50% 30%';
  estScroller.style.transform = `translateY(${-keyed(t, EST_SCROLL)}px)`;
  const co = io(t, 34.4, .4, 38.4, .35);
  put(compare, { o: co, y: (1 - ramp(t, 34.4, .45)) * 18 });
  columns.forEach(({ bar, num }, i) => {
    const p = ramp(t, 34.6 + i * .1, .5, E.back);
    bar.style.transform = `scaleY(${p})`; num.style.opacity = ramp(t, 34.9 + i * .1, .28);
  });

  // Main window: Overview (Dials) -> Analytics -> Wakeups + Editor -> Deployed
  wo = pops(main.box, t, 41.8, OUTRO + .3);
  put(main.box, { s: MAIN.s * mix(.96, 1, ramp(t, 41.8, .32, E.out)), o: wo }); main.box.style.transformOrigin = '0 0';
  const mp = t < 44.9 ? 'overview' : t < 48.5 ? 'analytics' : t < 53.9 ? 'wakeups' : t < 55.2 ? 'wakeups-draft' : 'wakeups-deployed';
  Object.entries(mainPages).forEach(([n, e]) => { e.style.opacity = n === mp ? 1 : 0; });
  glow(MH.analyticsNav, io(t, 44.3, .22, 45.0, .18));
  glow(MH.wakeNav, io(t, 47.9, .22, 48.6, .18));
  glow(MH.createBtn, io(t, 49.5, .22, 50.2, .18));
  glow(MH.deployBtn, io(t, 54.6, .22, 55.3, .18));
  glow(MH.statusLine, io(t, 55.5, .28, 57.8, .28));
  const edO = Math.min(ramp(t, 50.2, .3), 1 - ramp(t, 53.85, .26, E.inOut));
  editor.style.display = edO > .001 ? 'block' : 'none';
  put(editor, { y: (1 - edO) * -36, o: edO }); mainDim.style.opacity = edO;
  glow(edTimes, io(t, 51.0, .28, 53.3, .25));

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
  sparse: [[0, OUTRO]], cuts: [...CUTS, OUTRO],
  sounds: [[26.8, 'complete.wav', .58]],
  clicks: POINTER.flatMap(p => p.clicks),
  keys: Array.from({ length: 22 }, (_, i) => +(18.2 + i * 0.06).toFixed(3)),
  pops: [27.1],
};
window.ready = T.waitAll().then(() => {
  window.renderAt(Number(new URLSearchParams(location.search).get('t') || 0));
  return true;
});
