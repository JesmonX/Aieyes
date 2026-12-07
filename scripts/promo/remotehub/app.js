// Promo 03: Multi-Agent Sessions, SSH GPU Monitoring & Feishu Remote Control (Dark macOS, 58s)
const { clamp, E, ramp, io, mix, step, keyed, esc, C, createToolkit } = window.AieyesPromo;
const SHOT = '/.local/promo/native/suite/suite_dark/';
const DURATION = 58, OUTRO = 50.5;
const stage = document.getElementById('stage');
const T = createToolkit(stage, 'dark');
const { desk, menubar, appName, menus, clock, statusHL, ICON_X, dockBadge, el, img, put, text, reveal, hl, glow, pops, windowFrame, nativeWindowFrame, callout, createDigimonPet, renderPointer, applyCamera, buildClosingCard } = T;

// ---------- Dark macOS Menu Bar Icons ----------
const MENU_ICON = { idle: 'circle-dotted', working: 'waveform', thinking: 'sparkles', tool: 'gearshape-2', needsInput: 'hand-raised-fill', complete: 'checkmark' };
const statusIcons = Object.fromEntries(Object.entries(MENU_ICON).map(([phase, name]) =>
  [phase, img(menubar, `${SHOT}menu-${name}.png`, { position: 'absolute', left: ICON_X - 110 + 'px', top: '3px', width: '220px', height: '28px', opacity: 0 })]));
const MENUS = { 终端: ['Shell', '编辑', '显示', '窗口', '帮助'], Aieyes: ['编辑', '窗口', '帮助'], Code: ['文件', '编辑', '查看', '终端', '窗口'] };

// ---------- Dark Code Editor (Background Left) ----------
const edWin = windowFrame(42, 56, 760, 720, 'train_vit.py — vision-lab [SSH: gpu-lab]', 10);
const edBody = el('div', 'editor dark', edWin.content);
edBody.innerHTML = `<div class="ed-side"><div class="ed-sec">VISION-LAB (SSH)</div>
  <div class="ed-file active">train_vit.py</div><div class="ed-file">dataset.py</div><div class="ed-file">eval_metrics.py</div><div class="ed-file">deepspeed.json</div></div>
  <div class="ed-main"><div class="ed-tabs"><div class="ed-tab active">train_vit.py</div><div class="ed-tab">deepspeed.json</div></div>
  <div class="ed-code">${[
    `<span class="kw">import</span> torch, torch.distributed <span class="kw">as</span> dist`,
    `<span class="kw">from</span> models.vit <span class="kw">import</span> <span class="ty">VisionTransformer</span>`,
    ``,
    `<span class="kw">def</span> <span class="fn">launch_training</span>(cfg):`,
    `    model = <span class="ty">VisionTransformer</span>(patch=<span class="num">14</span>, dim=<span class="num">1024</span>).cuda()`,
    `    <span class="cm"># Distributed 4x H100 80GB bf16 run</span>`,
    `    scaler = torch.amp.<span class="ty">GradScaler</span>(<span class="str">"cuda"</span>)`,
    `    <span class="kw">for</span> step, batch <span class="kw">in</span> <span class="fn">enumerate</span>(cfg.loader):`,
    `        loss = <span class="fn">forward_step</span>(model, batch)`,
    `        scaler.scale(loss).backward()`,
    `        <span class="kw">if</span> step % <span class="num">50</span> == <span class="num">0</span>:`,
    `            <span class="fn">log_metrics</span>(step, loss.item())`,
  ].map((l, i) => `<div class="ed-line"><span class="ed-ln">${i + 1}</span><span>${l || ' '}</span></div>`).join('')}</div></div>`;

// ---------- Dark Terminal (Center-Left) ----------
const TERM = { x: 420, y: 112, w: 940, h: 680 };
const term = windowFrame(TERM.x, TERM.y, TERM.w, TERM.h - 36, 'vision-lab — zsh — 118×32', 12);
const termBody = el('div', 'term dark abs', term.content, { inset: 0, padding: '18px 24px' });
const span = (cls, s) => `<span class="${cls}">${s}</span>`;
const PROMPT = `${span('acc', '~/dev/vision-lab')} ${span('vio', '❯')} `;
const termLinesEl = el('div', '', termBody);

// ---------- Digimon Desktop Pet (Koromon in Dark Mode + Orbit Badges!) ----------
const PET_AT = { x: 1690, y: 790 };
const digimon = createDigimonPet({ x: PET_AT.x, y: PET_AT.y, bodyW: 146, flipLeft: true, stages: ['1-koromon'] });
const ORBIT_SLOTS = [
  { key: 'codex', src: `${SHOT}orbit-codex.png`, dx: -74, dy: -20 },
  { key: 'claude', src: `${SHOT}orbit-claude.png`, dx: -92, dy: 52, warn: true },
  { key: 'agy', src: `${SHOT}orbit-antigravity.png`, dx: -52, dy: 120 },
];
const orbitNodes = ORBIT_SLOTS.map(slot => {
  const wrap = el('div', 'orbit-node', desk, { left: (PET_AT.x + slot.dx) + 'px', top: (PET_AT.y + slot.dy) + 'px', opacity: 0 });
  const pulse = slot.warn ? el('div', 'orbit-pulse', wrap) : null;
  img(wrap, slot.src, { width: '68px', height: '68px' });
  return { ...slot, wrap, pulse };
});

// ---------- Dark Menu Bar Panel Popover ----------
const POP = { x: ICON_X - 225, y: 44 };
const pop = el('div', 'pop dark', desk, { left: POP.x + 'px', top: POP.y + 'px', opacity: 0, zIndex: 40 });
el('div', 'arrow', pop);
const popFrame = el('div', 'frame', pop);
const popDials = img(popFrame, `${SHOT}panel-dials.png`, { top: 0, height: '720px', opacity: 0 });
const popServers = img(popFrame, `${SHOT}panel-servers-gpu.png`, { top: 0, height: '720px', opacity: 0 });
const popTabHL = hl(popFrame, [224, 10, 68, 32], C.green);
const popGpuHL = hl(popFrame, [16, 464, 418, 198], C.red);
const popMainHL = hl(popFrame, [343, 686, 28, 28], C.violet);

// ---------- Dark Main Window (Sessions -> Servers -> Feishu Channels -> Webhooks) ----------
const MAIN = { x: 112, y: 62, s: .88 };
const main = nativeWindowFrame(MAIN.x, MAIN.y, 1360, 900, 30);
main.box.style.transform = `scale(${MAIN.s})`;
const mainPages = Object.fromEntries(['sessions', 'servers', 'channels', 'webhooks'].map(n =>
  [n, img(main.content, `${SHOT}${n}.png`, { width: '1360px', height: '900px', opacity: 0 })]));
const MH = {
  sessCard: hl(main.content, [238, 250, 1094, 290], C.violet),
  srvNav: hl(main.content, [12, 268, 192, 36], C.green),
  gpuGrid: hl(main.content, [238, 496, 1094, 340], C.red),
  setNav: hl(main.content, [12, 526, 192, 36], C.blue),
  feishuStatus: hl(main.content, [238, 180, 1094, 152], C.cyan),
  whNav: hl(main.content, [816, 64, 92, 34], C.orange),
};

// ---------- Floating Feishu Mobile Card (Scene 3 Remote Control!) ----------
const phone = el('div', 'feishu-phone', stage);
phone.innerHTML = `
  <div class="fp-notch"></div>
  <div class="fp-head">
    <div class="fp-av"><img src="/apps/website/public/brand.png" alt=""></div>
    <div><div class="fp-title">Aieyes 助手 · 飞书私聊</div><div class="fp-sub">● 长连接已配对 · Mac Studio</div></div>
  </div>
  <div class="fp-card">
    <div class="fp-card-top"><span>✋ Claude Code · 等待审批</span><span>20:14</span></div>
    <div class="fp-card-body">
      <div>项目 <b>api-gateway</b> 请求执行命令：</div>
      <div class="fp-code">$ npm run test:integration</div>
      <div class="fp-btns"><div class="fp-btn primary" id="fp-allow">允许本次</div><div class="fp-btn ghost">拒绝</div></div>
    </div>
  </div>
  <div class="fp-reply" id="fp-reply">已点击「允许本次」· 跑完直接帮我提交 PR</div>
  <div class="fp-ack" id="fp-ack">✓ 指令已投递至本机 Claude Code，会话恢复执行</div>`;
const fpAllow = phone.querySelector('#fp-allow');
const fpReply = phone.querySelector('#fp-reply');
const fpAck = phone.querySelector('#fp-ack');

// ---------- Timeline ----------
const PHASES = [[0, 'needsInput'], [6.0, 'tool'], [16.0, 'needsInput'], [42.6, 'working'], [46.4, 'tool'], [48.8, 'complete']];
const ROW_MAP = { idle: [0, '滚球兽 · 空闲'], working: [1, '滚球兽 · 技能 泡泡'], tool: [7, '滚球兽 · 滚球撞击'], needsInput: [3, 'Claude 等待审批'], complete: [4, '远程指令已完成！'] };
const FRONT = [[0, '终端'], [16.8, 'Aieyes']];
const CLOCK = [[0, 1210], [16.8, 1212], [35.0, 1214], [OUTRO, 1216]];
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const POINTER = [
  // Click Menu Bar -> see 4 live sessions + Dials -> click Servers tab -> inspect GPU Lab -> open Main Window
  { keys: [[3.2, 880, 520], [4.1, ICON_X, 17], [5.4, ICON_X, 17],
      [7.8, POP.x + 258, POP.y + 24], [8.5, POP.x + 258, POP.y + 24],
      [13.4, POP.x + 357, POP.y + 700], [16.7, POP.x + 357, POP.y + 700]],
    clicks: [4.2, 8.2, 16.6] },
  // Inside Main Window: Sessions -> Servers -> Settings (Feishu Channels) -> Webhooks
  { keys: [[21.4, 720, 420], [22.6, 204, 246], [23.3, 204, 246],
      [32.4, 204, 412], [33.1, 204, 412],
      [45.6, 862, 102], [46.4, 862, 102]],
    clicks: [23.0, 32.8, 46.0] },
];

const CAM = [
  [0, 960, 540, 1], [3.8, 960, 540, 1], [4.8, 1520, 390, 1.38], [8.2, 1520, 390, 1.38],
  [9.2, 1540, 480, 1.56], [13.8, 1540, 480, 1.56], [14.8, 960, 540, 1],
  [24.2, 960, 540, 1], [25.2, 860, 560, 1.24], [30.6, 860, 560, 1.24], [31.6, 960, 540, 1],
  [DURATION, 960, 540, 1],
];

const SCENES = [
  { at: 0, time: '20:10', title: '菜单栏秒查多会话与 GPU 算力', sub: '不用 SSH 登录，4 张 H100 利用率与显存一眼看清' },
  { at: 16.8, time: '20:12', title: '独立会话工作台 · 全机房监控', sub: '本机与 SSH 多机 Agent 状态、tok/s 速度与服务器趋势同屏掌握' },
  { at: 32.8, time: '20:14', title: '离开工位也不失联 · 飞书远程控制', sub: '飞书私聊直达审批与续聊，叠加 Webhook 实时推送' },
];
const CUTS = [16.8, 32.8];
const chips = SCENES.map(s => {
  const big = el('div', 'chip', stage, { opacity: 0 });
  el('div', 'time', big, {}, s.time);
  const title = text(big, s.title, 'title'), subline = text(big, s.sub, 'sub');
  const pill = el('div', 'pill dark', stage, { opacity: 0 }, `<em></em>${esc(s.title)}`);
  return { ...s, big, title, subline, pill, now: pill.firstChild };
});
const CALLOUTS = [
  [4.8, 7.8, '菜单栏面板：4 个本机与 SSH 会话 + 实时 tok/s 与额度圆环', C.violet, 620],
  [9.2, 13.6, '切到服务器标签：GPU 训练机 4× H100 满载，省去白跑一次 SSH', C.red, 640],
  [18.0, 22.2, '独立「会话」页：集中管理进行中、等待审批与远程 SSH 会话', C.violet, 960],
  [25.0, 30.8, '多主机 SSH 监控：本机、GPU 训练机、VPS、NAS 统一视图', C.green, 960],
  [37.2, 44.6, '飞书私聊直接点击「允许」并回复，本机桌宠与 Agent 即刻继续执行', C.cyan, 640],
  [46.6, 49.6, '同时支持飞书、企业微信、Slack、Bark 等 Webhook 告警推送', C.orange, 660],
].map(([a, b, label, color, x = 960]) => ({ a, b, x, e: callout(label, color) }));

const veil = el('div', 'abs', stage, { inset: 0, background: '#0b0d16', opacity: 0, zIndex: 65 });
const demo = el('div', 'demo', stage, {}, '界面为 macOS 原生深色渲染 · 合成演示数据');
const renderClosing = buildClosingCard({
  outroAt: OUTRO,
  tagline1: '本机与远端，',
  tagline2: '一手掌控。',
  recapText: '多机实时会话 · SSH GPU 监控 · 飞书私聊远程控制 · Webhook 告警 · 数码兽桌宠',
  footText: 'macOS 原生深色 SwiftUI 界面 · 合成演示数据 · 内置数码兽滚球兽',
  pets: [{ src: '/.local/promo/digimon/1-koromon/spritesheet.png', x: 908, y: 642, size: 104, row: 1, col: 0 }],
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

  // Terminal typing `ssh ubuntu@gpu-lab` then erasing after checking panel!
  let cmd = '';
  if (t >= 1.2 && t < 15.2) {
    const str = 'ssh ubuntu@gpu-lab';
    const n = t < 14.2 ? Math.floor(clamp((t - 1.2) / 1.4) * str.length + .001) : Math.round(str.length * (1 - clamp((t - 14.2) / .6)));
    cmd = str.slice(0, n);
  }
  const blink = Math.floor(t * 2) % 2 === 0;
  const tKey = cmd + '|' + blink + '|' + (t >= 43.0);
  if (tKey !== termKey) {
    termKey = tKey;
    const rows = [
      PROMPT + 'git status -sb',
      span('ok', '## main...origin/main'),
      span('dim', ' M train_vit.py'),
      '',
      PROMPT + esc(cmd) + (blink ? '<span class="cursor"></span>' : ''),
    ];
    if (t >= 43.0) rows.push('', span('ok', '✓ [Feishu] Received approval for api-gateway · resuming Claude Code…'));
    termLinesEl.innerHTML = rows.map(l => `<div class="line">${l || ' '}</div>`).join('');
  }

  // Menu bar & Dock
  const phase = step(t, PHASES);
  Object.entries(statusIcons).forEach(([p, e]) => { e.style.opacity = p === phase ? 1 : 0; });
  dockBadge.style.opacity = t < 42.6 ? 1 : 0;

  // Koromon + Dark Orbit Badges!
  let since = 0;
  for (const [k, p] of PHASES) if (k <= t && p !== step(k - .001, PHASES)) since = k;
  const [row, caption] = ROW_MAP[phase] || [0, '滚球兽'];
  digimon.render({ stage: '1-koromon', row, elapsedMs: (t - since) * 1000, progress: 0.54, accent: '#F472B6', showGauge: true, caption });
  const orbitOn = io(t, .4, .5, 32.5, .4);
  orbitNodes.forEach((n, i) => {
    const k = clamp((orbitOn - i * .08) / .75);
    put(n.wrap, { s: mix(.5, 1, E.back(k)), o: k });
    if (n.pulse) {
      const p = (t * 0.9) % 1;
      put(n.pulse, { s: mix(1, 1.38, E.out(p)), o: phase === 'needsInput' ? (1 - p) * .85 : 0 });
    }
  });

  // Dark Menu Bar Panel
  const po = Math.min(ramp(t, 4.25, .26), 1 - ramp(t, 16.65, .22, E.lin));
  put(pop, { s: mix(.96, 1, po), o: po });
  pop.style.display = po > .001 ? 'block' : 'none';
  statusHL.style.opacity = po;
  popDials.style.opacity = t < 8.2 ? 1 : 0;
  popServers.style.opacity = ramp(t, 8.2, .22, E.lin);
  glow(popTabHL, io(t, 7.6, .22, 8.3, .2));
  glow(popGpuHL, io(t, 9.4, .28, 13.6, .25));
  glow(popMainHL, io(t, 15.6, .22, 16.6, .18));

  // Dark Main Window (Sessions -> Servers -> Channels -> Webhooks)
  const mo = pops(main.box, t, 16.75, OUTRO + .3);
  const shiftX = t >= 34.0 ? mix(0, -68, ramp(t, 34.0, .55, E.inOut)) : 0;
  put(main.box, { x: shiftX, s: MAIN.s * mix(.96, 1, ramp(t, 16.75, .32, E.out)), o: mo }); main.box.style.transformOrigin = '0 0';
  const mp = t < 23.0 ? 'sessions' : t < 32.8 ? 'servers' : t < 46.0 ? 'channels' : 'webhooks';
  Object.entries(mainPages).forEach(([n, e]) => { e.style.opacity = n === mp ? 1 : 0; });
  glow(MH.sessCard, io(t, 18.0, .28, 22.0, .25));
  glow(MH.srvNav, io(t, 22.4, .22, 23.1, .18));
  glow(MH.gpuGrid, io(t, 25.0, .28, 30.8, .25));
  glow(MH.setNav, io(t, 32.2, .22, 32.9, .18));
  glow(MH.feishuStatus, io(t, 33.8, .28, 37.0, .25));
  glow(MH.whNav, io(t, 45.4, .22, 46.1, .18));

  // Floating Feishu Phone Mockup (Scene 3: t=35.0..45.5)
  const phoneO = io(t, 35.0, .45, 45.2, .4);
  put(phone, { x: (1 - ramp(t, 35.0, .5)) * 70, s: mix(.94, 1, ramp(t, 35.0, .45)), o: phoneO });
  const tapped = t >= 39.8;
  fpAllow.style.transform = t >= 39.6 && t < 40.0 ? 'scale(0.94)' : 'scale(1)';
  fpAllow.textContent = tapped ? '✓ 已允许' : '允许本次';
  fpAllow.style.background = tapped ? 'linear-gradient(135deg,#16a34a,#23905f)' : 'linear-gradient(135deg,#3b82f6,#6366f1)';
  put(fpReply, { y: (1 - ramp(t, 40.4, .35)) * 12, o: ramp(t, 40.4, .35) });
  put(fpAck, { y: (1 - ramp(t, 42.2, .35)) * 12, o: ramp(t, 42.2, .35) });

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
  sounds: [[36.0, 'needs-input.wav', .65], [48.8, 'complete.wav', .6]],
  clicks: [...POINTER.flatMap(p => p.clicks), 39.8],
  keys: Array.from({ length: 18 }, (_, i) => +(1.2 + i * 0.075).toFixed(3)),
  pops: [35.4, 42.2],
};
window.ready = T.waitAll().then(() => {
  window.renderAt(Number(new URLSearchParams(location.search).get('t') || 0));
  return true;
});
