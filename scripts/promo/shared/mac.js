// Shared deterministic timeline, macOS desktop chrome & wide-canvas Digimon pet runtime.
window.AieyesPromo = (() => {
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const E = {
    lin: x => x,
    out: x => 1 - Math.pow(1 - x, 3),
    in: x => x * x * x,
    inOut: x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2,
    back: x => { const c = 1.5; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); },
  };
  const ramp = (t, a, d, e = E.out) => e(clamp((t - a) / d));
  const io = (t, a, d, b, d2 = d) => Math.min(ramp(t, a, d), 1 - ramp(t, b, d2, E.inOut));
  const mix = (a, b, p) => a + (b - a) * p;
  const step = (t, keys) => keys.reduce((v, [k, x]) => t >= k ? x : v, keys[0][1]);
  function keyed(t, keys) {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 0; i < keys.length - 1; i++) {
      const [a, x] = keys[i], [b, y] = keys[i + 1];
      if (t < b) return mix(x, y, E.inOut(clamp((t - a) / (b - a))));
    }
    return keys[keys.length - 1][1];
  }
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

  const C = { violet: '#7a5af5', cyan: '#138f93', blue: '#3a6fdc', pink: '#e2549b', green: '#23905f', orange: '#d47728', red: '#d13f42' };

  function createToolkit(stage, theme = 'light') {
    const loads = [];
    const dark = theme === 'dark';
    document.body.classList.toggle('dark', dark);

    function el(tag, cls, parent, style = {}, html) {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      Object.assign(e.style, style);
      if (html !== undefined) e.innerHTML = html;
      if (parent) parent.appendChild(e);
      if (tag === 'img') loads.push(e);
      return e;
    }
    function img(parent, src, style = {}) { const e = el('img', '', parent, style); e.src = src; return e; }
    function put(e, { x = 0, y = 0, s = 1, o, blur } = {}) {
      e.style.transform = `translate(${x}px,${y}px) scale(${s})`;
      if (o !== undefined) e.style.opacity = o;
      if (blur !== undefined) e.style.filter = blur > .05 ? `blur(${blur}px)` : 'none';
    }
    function text(parent, str, cls, style = {}) {
      const e = el('div', cls, parent, style);
      e._u = [...str].map(u => u === '\n' ? (el('br', '', e), null) : el('span', 'char', e, {}, esc(u))).filter(Boolean);
      return e;
    }
    function reveal(e, p, spread = 6) {
      const n = e._u.length;
      e._u.forEach((u, i) => {
        const k = E.out(clamp((p * (n + spread) - i) / spread));
        u.style.opacity = k;
        u.style.transform = `translateY(${(1 - k) * 18}px)`;
      });
    }
    function hl(parent, [x, y, w, h], color) {
      const e = el('div', 'hl', parent, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px', border: `3px solid ${color}` });
      e._color = color;
      return e;
    }
    function glow(e, o) {
      e.style.opacity = o;
      e.style.boxShadow = `0 0 ${26 * o}px ${e._color}55, inset 0 0 ${16 * o}px ${e._color}1c`;
    }
    function pops(box, t, open, close) {
      const o = Math.min(ramp(t, open, .28), 1 - ramp(t, close, .24, E.lin));
      box.style.display = o > .001 ? 'block' : 'none';
      return o;
    }

    // Authentic macOS desktop + menu bar + subtle dock
    const desk = el('div', '', stage); desk.id = 'desk';
    el('div', dark ? 'wall-dark' : 'wall-light', desk);
    const menubar = el('div', `menubar ${theme}`, desk);
    el('span', '', menubar, { fontSize: '18px' }, '');
    const appName = el('span', 'app', menubar);
    const menus = el('span', '', menubar, { display: 'flex', gap: '22px' });
    const iconColor = dark ? '#f0f1f7' : '#1d1d1f';
    const ICON_X = 1524; // Center of Aieyes menu bar quota ring + label
    const statusHL = el('div', 'abs', menubar, {
      left: ICON_X - 76 + 'px', top: '4px', width: '152px', height: '26px', borderRadius: '7px',
      background: dark ? 'rgba(255,255,255,.15)' : 'rgba(0,0,0,.09)', opacity: 0,
    });
    el('div', 'abs', menubar, { left: 0, top: 0 },
      `<svg style="left:1634px" width="26" height="18" viewBox="0 0 26 18"><rect x="1" y="3" width="20" height="12" rx="3.5" fill="none" stroke="${iconColor}" stroke-opacity=".55" stroke-width="1.3"/><rect x="3" y="5" width="14" height="8" rx="1.8" fill="${iconColor}"/><rect x="22.5" y="7" width="2" height="4" rx="1" fill="${iconColor}" fill-opacity=".5"/></svg>`
      + `<svg style="left:1676px" width="20" height="18" viewBox="0 0 20 18"><path d="M10 15.5l2.4-2.9a3.6 3.6 0 0 0-4.8 0z M4.7 9.6a7.6 7.6 0 0 1 10.6 0l-1.5 1.8a5.3 5.3 0 0 0-7.6 0z M1.6 6.1a12.2 12.2 0 0 1 16.8 0l-1.5 1.8a9.8 9.8 0 0 0-13.8 0z" fill="${iconColor}"/></svg>`
      + `<svg style="left:1712px" width="20" height="18" viewBox="0 0 20 18"><rect x="1.5" y="2.5" width="17" height="5.5" rx="2.75" fill="none" stroke="${iconColor}" stroke-width="1.3"/><circle cx="15.7" cy="5.25" r="1.7" fill="${iconColor}"/><rect x="1.5" y="10" width="17" height="5.5" rx="2.75" fill="none" stroke="${iconColor}" stroke-width="1.3"/><circle cx="4.3" cy="12.75" r="1.7" fill="${iconColor}"/></svg>`);
    const clock = el('div', 'clock', menubar);

    // Subtle macOS Dock with Finder, Editor, Terminal, Safari, Aieyes (with live waiting badge!)
    const dock = el('div', `dock ${theme}`, desk);
    const dockItems = [
      { label: 'Fi', bg: 'linear-gradient(180deg,#64b5f6,#2563eb)', dot: true },
      { label: '{}', bg: 'linear-gradient(180deg,#3b82f6,#1d4ed8)', dot: true },
      { label: '>_', bg: 'linear-gradient(180deg,#333745,#181a24)', dot: true },
      { label: '🧭', bg: 'linear-gradient(180deg,#60a5fa,#0284c7)', dot: true },
      { sep: true },
      { brand: true, dot: true },
    ];
    let dockBadge = null;
    for (const item of dockItems) {
      if (item.sep) { el('div', 'dock-sep', dock); continue; }
      const box = el('div', 'dock-icon', dock, { background: item.brand ? (dark ? '#1f2336' : '#fff') : item.bg });
      if (item.brand) {
        img(box, '/apps/website/public/brand.png', { width: '32px', height: '32px', objectFit: 'contain' });
        dockBadge = el('div', 'dock-badge', box, { opacity: 0 }, '1');
      } else {
        box.textContent = item.label;
      }
      if (item.dot) el('div', 'dock-dot', box);
    }

    function windowFrame(x, y, w, h, title, z = 10) {
      const box = el('div', `window ${theme}`, desk, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 36 + 'px', zIndex: z });
      const bar = el('div', 'titlebar', box), lights = el('div', 'lights', bar);
      ['#ff5f57', '#febc2e', '#28c840'].forEach(c => el('i', '', lights, { background: c }));
      const label = el('span', '', bar, {}, esc(title));
      const content = el('div', 'content', box, { width: w + 'px', height: h + 'px' });
      return { box, content, label, x, y, w, h };
    }

    function nativeWindowFrame(x, y, w, h, z = 30) {
      const box = el('div', `window native ${theme}`, desk, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px', zIndex: z });
      const content = el('div', 'content', box, { width: w + 'px', height: h + 'px' });
      const label = { textContent: '' };
      return { box, content, label, x, y, w, h };
    }

    function notification(title, lines) {
      const n = el('div', `note ${theme}`, desk, { opacity: 0, zIndex: 48 });
      img(n, '/apps/website/public/brand.png');
      el('span', 'when', n, {}, '现在');
      n.innerHTML += `<b>${esc(title)}</b>${lines.map(esc).join('<br>')}`;
      n.querySelectorAll('img').forEach(e => loads.push(e));
      return n;
    }

    function callout(label, color) {
      return el('div', `callout ${theme}`, stage, {}, `<b style="background:${color};box-shadow:0 0 12px ${color}"></b>${esc(label)}`);
    }

    // Real wide-canvas Digimon Desktop Pet renderer (528x256 cells, anchor 192x208 at (0,48))
    // Supports automatic left-flip near the right desktop edge so ranged skills shoot inward!
    function createDigimonPet({ x, y, bodyW = 144, flipLeft = true, stages = ['1-koromon'] }) {
      const scale = bodyW / 192;
      const bodyH = Math.round(208 * scale);
      const cellW = Math.round(528 * scale);
      const cellH = Math.round(256 * scale);
      const anchorY = Math.round(48 * scale);

      const root = el('div', 'digimon-root', desk, { left: x + 'px', top: y + 'px', width: bodyW + 'px', height: bodyH + 'px' });
      const canvas = el('canvas', 'digimon-canvas abs', root, {
        width: cellW + 'px', height: cellH + 'px',
        left: (flipLeft ? -(cellW - bodyW) : 0) + 'px',
        top: (-anchorY) + 'px',
      });
      canvas.width = cellW * 2;
      canvas.height = cellH * 2;
      const ctx = canvas.getContext('2d');
      ctx.scale(2, 2);

      // Ambient vertical evolution progress bar beside the pet body
      const gauge = el('div', 'digimon-gauge', root, { left: (bodyW + 10) + 'px', top: Math.round((bodyH - 86) / 2) + 'px' });
      const gaugeFill = el('div', 'digimon-gauge-fill', gauge, { height: '65%', background: '#F472B6' });
      const label = el('div', `digimon-label ${theme}`, root, { top: (bodyH + 2) + 'px' });

      // Load all requested stage spritesheets + stage.json metadata
      const stageData = {};
      for (const id of stages) {
        const image = new Image();
        image.src = `/.local/promo/digimon/${id}/spritesheet.png`;
        loads.push(image);
        const metaPromise = fetch(`/.local/promo/digimon/${id}/stage.json`).then(r => r.json()).then(m => { stageData[id].meta = m; });
        loads.push({ decode: () => metaPromise });
        stageData[id] = { image, meta: null };
      }

      function frameIndex(meta, row, ms) {
        const durs = meta.rowDurationsMs[row] || [160, 160, 160, 160, 160, 160];
        const total = durs.reduce((a, b) => a + b, 0);
        let r = ((ms % total) + total) % total;
        for (let i = 0; i < durs.length; i++) {
          if (r < durs[i]) return i;
          r -= durs[i];
        }
        return 0;
      }

      function drawCell(stageId, row, col, { alpha = 1, whiteSil = 0, scaleMul = 1, glowColor = null, glowBlur = 0 } = {}) {
        const st = stageData[stageId];
        if (!st || !st.meta) return;
        const m = st.meta;
        ctx.save();
        ctx.globalAlpha = alpha;
        if (glowColor && glowBlur > 0) {
          ctx.shadowColor = glowColor;
          ctx.shadowBlur = glowBlur;
        }
        const cx = flipLeft ? (cellW - bodyW / 2) : (bodyW / 2);
        const cy = anchorY + bodyH * 0.56;
        ctx.translate(cx, cy);
        if (scaleMul !== 1) ctx.scale(scaleMul, scaleMul);
        if (flipLeft) ctx.scale(-1, 1);
        ctx.translate(-bodyW / 2, -(bodyH * 0.56 + anchorY));
        ctx.drawImage(st.image, col * m.cellWidth, row * m.cellHeight, m.cellWidth, m.cellHeight, 0, 0, cellW, cellH);
        if (whiteSil > 0.01) {
          // Pure-white alpha-preserving silhouette pass for authentic Digimon evolution flash!
          const off = document.createElement('canvas');
          off.width = cellW * 2; off.height = cellH * 2;
          const octx = off.getContext('2d');
          octx.drawImage(st.image, col * m.cellWidth, row * m.cellHeight, m.cellWidth, m.cellHeight, 0, 0, cellW * 2, cellH * 2);
          octx.globalCompositeOperation = 'source-in';
          octx.fillStyle = '#ffffff';
          octx.fillRect(0, 0, cellW * 2, cellH * 2);
          ctx.globalAlpha = alpha * whiteSil;
          ctx.drawImage(off, 0, 0, cellW, cellH);
        }
        ctx.restore();
      }

      function render({ stage = stages[0], row = 0, elapsedMs = 0, progress = 0.65, accent = '#F472B6', showGauge = true, caption = '', rimGlow = 0, evolve = null }) {
        ctx.clearRect(0, 0, cellW, cellH);
        gauge.style.opacity = showGauge ? 1 : 0;
        gaugeFill.style.height = Math.round(clamp(progress) * 100) + '%';
        gaugeFill.style.background = accent;
        label.textContent = caption;
        label.style.opacity = caption ? 1 : 0;

        if (evolve) {
          // Authentic white-out -> reshape -> burst -> reveal evolution animation (0..1)
          const p = clamp(evolve.progress);
          const cx = flipLeft ? (cellW - bodyW / 2) : (bodyW / 2);
          const cy = anchorY + bodyH * 0.54;
          if (p < 0.42) {
            const k = p / 0.42;
            const pulse = 1 + 0.08 * Math.sin(k * Math.PI * 5);
            drawCell(evolve.from, 0, 0, { alpha: 1, whiteSil: clamp(k * 1.4), scaleMul: pulse, glowColor: '#ffffff', glowBlur: 12 + k * 24 });
          } else if (p < 0.72) {
            const k = (p - 0.42) / 0.30;
            const morphFrom = 1 - E.inOut(k);
            const morphTo = E.inOut(k);
            drawCell(evolve.from, 0, 0, { alpha: morphFrom, whiteSil: 1, scaleMul: mix(1.06, 0.88, k), glowColor: '#ffffff', glowBlur: 32 });
            drawCell(evolve.to, 0, 0, { alpha: morphTo, whiteSil: 1, scaleMul: mix(0.82, 1.12, k), glowColor: '#fde68a', glowBlur: 34 });
          } else {
            const k = (p - 0.72) / 0.28;
            const white = 1 - E.out(k);
            drawCell(evolve.to, 4, frameIndex(stageData[evolve.to].meta, 4, k * 900), { alpha: 1, whiteSil: white, scaleMul: mix(1.12, 1.0, E.out(k)), glowColor: '#fbbf24', glowBlur: (1 - k) * 28 });
          }
          // Expanding golden-white evolution ring & light rays
          if (p > 0.36 && p < 0.96) {
            const rp = clamp((p - 0.36) / 0.56);
            ctx.save();
            const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, mix(20, 150, E.out(rp)));
            grad.addColorStop(0, `rgba(255,255,255,${(1 - rp) * 0.85})`);
            grad.addColorStop(0.55, `rgba(251,191,36,${(1 - rp) * 0.45})`);
            grad.addColorStop(1, 'rgba(251,191,36,0)');
            ctx.fillStyle = grad;
            ctx.beginPath(); ctx.arc(cx, cy, mix(20, 150, E.out(rp)), 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = `rgba(255,255,255,${(1 - rp) * 0.9})`;
            ctx.lineWidth = 3 * (1 - rp) + 1;
            ctx.beginPath(); ctx.arc(cx, cy, mix(28, 128, E.out(rp)), 0, Math.PI * 2); ctx.stroke();
            ctx.restore();
          }
          return;
        }

        const st = stageData[stage];
        if (!st || !st.meta) return;
        const col = frameIndex(st.meta, row, elapsedMs);
        drawCell(stage, row, col, {
          glowColor: rimGlow > 0.02 ? `rgba(255,255,255,${0.95 * rimGlow})` : (dark ? 'rgba(0,0,0,0.45)' : 'rgba(30,36,60,0.18)'),
          glowBlur: rimGlow > 0.02 ? 12 + rimGlow * 14 : 10,
        });
      }

      return { root, render, x, y, bodyW, bodyH };
    }

    // Authentic macOS Pointer + click ripple
    const CURSOR = '<svg width="30" height="36" viewBox="0 0 30 36"><path d="M2 2 L2 28 L8.5 22 L13 33 L17.5 31 L13 20.5 L22 20.5 Z" fill="#111" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
    const arrow = el('div', 'cursor-arrow', desk, { opacity: 0 }, CURSOR);
    const clickRing = el('div', 'abs', desk, {
      left: 0, top: 0, width: '40px', height: '40px', borderRadius: '50%',
      border: `2px solid ${dark ? 'rgba(240,242,255,.65)' : 'rgba(30,30,40,.55)'}`, zIndex: 61, opacity: 0, pointerEvents: 'none',
    });
    function renderPointer(t, paths) {
      const path = paths.find(p => t >= p.keys[0][0] - .3 && t <= p.keys[p.keys.length - 1][0] + .3);
      if (!path) { arrow.style.opacity = 0; clickRing.style.opacity = 0; return; }
      const keys = path.keys;
      const x = keyed(t, keys.map(([k, x]) => [k, x]));
      const y = keyed(t, keys.map(([k, , y]) => [k, y]));
      const press = Math.max(0, ...path.clicks.map(c => 1 - Math.abs(t - c) / .12));
      put(arrow, { x: x - 2, y: y - 2, s: 1 - press * .12, o: io(t, keys[0][0] - .3, .28, keys[keys.length - 1][0], .28) });
      const last = path.clicks.filter(c => t >= c).pop();
      const q = last === undefined ? 1 : clamp((t - last) / .45);
      put(clickRing, { x: x - 20, y: y - 20, s: .4 + q * 1.1, o: q < 1 ? (1 - q) * .9 : 0 });
    }

    function applyCamera(t, camKeys) {
      let a = camKeys[0], b = camKeys[camKeys.length - 1];
      for (let i = 0; i < camKeys.length - 1; i++) {
        if (t >= camKeys[i][0] && t <= camKeys[i + 1][0]) { a = camKeys[i]; b = camKeys[i + 1]; break; }
      }
      const p = a === b ? 0 : E.inOut(clamp((t - a[0]) / (b[0] - a[0])));
      const s = Math.exp(mix(Math.log(a[3]), Math.log(b[3]), p));
      const cx = mix(a[1], b[1], p), cy = mix(a[2], b[2], p);
      const x = clamp(960 - cx * s, 1920 - 1920 * s, 0);
      const y = clamp(540 - cy * s, 1080 - 1080 * s, 0);
      desk.style.transform = `translate(${x}px,${y}px) scale(${s})`;
    }

    function buildClosingCard({ outroAt, tagline1, tagline2, recapText, footText, pets = [] }) {
      const bg = dark
        ? 'radial-gradient(1200px 700px at 50% 0%,rgba(122,90,245,.28) 0%,transparent 60%),radial-gradient(900px 600px at 50% 110%,rgba(19,143,147,.25) 0%,transparent 60%),#0d0f18'
        : 'radial-gradient(1200px 700px at 50% 0%,#e9e3fd 0%,transparent 60%),radial-gradient(900px 600px at 50% 110%,#dceff6 0%,transparent 60%),#f6f7fb';
      const outro = el('div', 'abs', stage, { inset: 0, opacity: 0, zIndex: 95, background: bg });
      const logo = img(outro, '/apps/website/public/brand.png', { position: 'absolute', width: '112px', left: '904px', top: '165px' });
      const brandName = el('div', 'abs', outro, { left: 0, right: 0, top: '298px', textAlign: 'center', font: '600 38px var(--font)', letterSpacing: '4px', color: dark ? '#d2d5e6' : '#3b3e4c' }, 'Aieyes');
      const tag1 = text(outro, tagline1, '', { position: 'absolute', left: 0, right: 0, top: '372px', textAlign: 'center', font: '600 78px var(--font)', color: dark ? '#f3f4fa' : '#1c1d24' });
      const tag2 = text(outro, tagline2, '', { position: 'absolute', left: 0, right: 0, top: '472px', textAlign: 'center', font: '600 78px var(--font)', color: dark ? '#bdb0ff' : C.violet });
      const recap = el('div', 'abs', outro, { left: 0, right: 0, top: '610px', textAlign: 'center', font: '25px var(--font)', color: dark ? '#aeb4ca' : '#4a4e5c' }, recapText);
      const url = el('div', 'abs', outro, { left: 0, right: 0, top: '760px', textAlign: 'center', font: '600 31px var(--font)', color: dark ? '#f1f2f8' : '#1d1f29' }, 'aieyes.2h3ngy4n.space');
      const meta = el('div', 'abs', outro, { left: 0, right: 0, top: '814px', textAlign: 'center', font: '21px var(--font)', color: dark ? '#8a90a8' : '#686d7e' }, 'github.com/JesmonX/Aieyes  ·  macOS · Windows · Linux');
      el('div', 'abs', outro, { left: 0, right: 0, top: '1020px', textAlign: 'center', font: '15px var(--ui)', color: dark ? '#6c7288' : '#9a9eae' }, footText);

      // Optional Digimon showcase row in closing card
      const petEls = pets.map(({ src, x, y, size = 104, row = 0, col = 0, flip = false }) => {
        const c = el('canvas', 'abs', outro, { left: x + 'px', top: y + 'px', width: size + 'px', height: Math.round(size * 208 / 192) + 'px', opacity: 0 });
        c.width = size * 2; c.height = Math.round(size * 208 / 192) * 2;
        const im = new Image(); im.src = src;
        loads.push({
          decode: () => im.decode().then(() => {
            const g = c.getContext('2d');
            g.scale(2, 2);
            if (flip) { g.translate(size, 0); g.scale(-1, 1); }
            g.drawImage(im, col * 528, row * 256 + 48, 192, 208, 0, 0, size, Math.round(size * 208 / 192));
          }),
        });
        return c;
      });

      return function renderClosing(t) {
        outro.style.opacity = ramp(t, outroAt - .5, .7, E.lin);
        put(logo, { s: mix(.72, 1, ramp(t, outroAt, .75, E.back)), o: ramp(t, outroAt, .45) });
        brandName.style.opacity = ramp(t, outroAt + .25, .45);
        reveal(tag1, ramp(t, outroAt + .45, .65, E.lin));
        reveal(tag2, ramp(t, outroAt + .9, .65, E.lin));
        put(recap, { o: ramp(t, outroAt + 1.5, .55), y: (1 - ramp(t, outroAt + 1.5, .55)) * 12 });
        petEls.forEach((p, i) => put(p, { s: mix(.75, 1, ramp(t, outroAt + 1.7 + i * .15, .55, E.back)), o: ramp(t, outroAt + 1.7 + i * .15, .4) }));
        put(url, { o: ramp(t, outroAt + 2.1, .55), y: (1 - ramp(t, outroAt + 2.1, .55)) * 12 });
        meta.style.opacity = ramp(t, outroAt + 2.45, .55);
      };
    }

    async function waitAll() {
      await document.fonts.ready;
      await Promise.all(loads.map(e => e.decode ? e.decode().catch(err => { throw new Error('Asset failed: ' + (e.src || err)); }) : null));
    }

    return {
      desk, menubar, appName, menus, clock, statusHL, ICON_X, dock, dockBadge, loads,
      el, img, put, text, reveal, hl, glow, pops, windowFrame, nativeWindowFrame, notification, callout,
      createDigimonPet, renderPointer, applyCamera, buildClosingCard, waitAll,
    };
  }

  return { clamp, E, ramp, io, mix, step, keyed, esc, C, createToolkit };
})();
