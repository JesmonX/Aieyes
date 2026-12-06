/* Click-through 60fps cel-shaded VFX overlay for experimental Digimon ranged skills. */
window.AieyesPetVfx = (() => {
  const canvas = () => document.querySelector('#digimon-vfx');
  let cells = [];
  let atlasUrl = '';
  let loadingUrl = '';
  let bursts = [];
  let activeCfg = null;
  let lastAnimSig = '';
  let lastFiredKey = '';
  let seed = 1;

  async function loadAtlas(dataUrl) {
    if (!dataUrl || dataUrl === atlasUrl || dataUrl === loadingUrl) return;
    loadingUrl = dataUrl;
    try {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      if (loadingUrl !== dataUrl) return;
      const cw = Math.floor(img.naturalWidth / 4);
      const ch = Math.floor(img.naturalHeight / 4);
      if (cw < 16 || ch < 16) return;
      cells = Array.from({ length: 16 }, (_, idx) => {
        const c = document.createElement('canvas');
        c.width = cw;
        c.height = ch;
        c.getContext('2d').drawImage(img, (idx % 4) * cw, Math.floor(idx / 4) * ch, cw, ch, 0, 0, cw, ch);
        return c;
      });
      atlasUrl = dataUrl;
    } catch (_) {
      cells = [];
      atlasUrl = '';
    } finally {
      if (loadingUrl === dataUrl) loadingUrl = '';
    }
  }

  function cursorFor(state, elapsedMs) {
    if (!state || !window.AieyesPetAnimation) return { cycle: 0, isAlt: false, frameInRow: 0 };
    const primary = window.AieyesPetAnimation.durations(state);
    const extras = window.AieyesPetAnimation.extraSegments ? window.AieyesPetAnimation.extraSegments(state) : [];
    const cycleMs = primary.reduce((a, b) => a + b, 0) + extras.reduce((sum, seg) => sum + seg.durations.reduce((a, b) => a + b, 0), 0);
    if (cycleMs <= 0) return { cycle: 0, isAlt: false, frameInRow: 0 };
    const total = Math.max(0, Number(elapsedMs) || 0);
    const cycle = Math.floor(total / cycleMs);
    let rem = total % cycleMs;
    for (let i = 0; i < primary.length; i++) {
      if (rem < primary[i]) return { cycle, isAlt: false, frameInRow: i };
      rem -= primary[i];
    }
    for (const seg of extras) {
      for (let i = 0; i < seg.durations.length; i++) {
        if (rem < seg.durations[i]) return { cycle, isAlt: true, frameInRow: i };
        rem -= seg.durations[i];
      }
    }
    return { cycle, isAlt: false, frameInRow: 0 };
  }

  function anchorFor(spec, spriteEl) {
    const rect = spriteEl?.getBoundingClientRect?.() || { left: 6, top: 0, width: 132, height: 143 };
    return {
      x: rect.left + rect.width * (Number(spec.originX) || 0.7),
      y: rect.top + rect.height * (Number(spec.originY) || 0.55),
    };
  }

  function reset() {
    bursts = [];
    lastFiredKey = '';
    const el = canvas();
    if (el) {
      el.hidden = true;
      el.dataset.active = 'false';
      delete el.dataset.kind;
      const ctx = el.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, el.width, el.height);
    }
  }

  function update(cfg) {
    activeCfg = cfg;
    const state = cfg?.state;
    const hasSpec = !!(state?.vfx || state?.altVfx);
    if (!cfg?.enabled || !cfg?.digimon?.enabled || cfg?.reduced || (!hasSpec && !bursts.length)) {
      reset();
      return;
    }
    const extraSig = Array.isArray(state?.extraRows) ? state.extraRows.map((r) => `${r.row}:${r.frames}`).join(',') : '';
    const sig = [
      state?.row,
      state?.frames,
      state?.altRow ?? '',
      extraSig,
      state?.vfx?.kind ?? '',
      state?.altVfx?.kind ?? '',
    ].join(':');
    if (sig !== lastAnimSig) {
      lastAnimSig = sig;
      lastFiredKey = '';
    }
  }

  function drawSprite(ctx, cellIdx, x, y, w, h, alpha, rotation = 0, flipX = false) {
    const img = cells[cellIdx];
    if (!img || alpha <= 0.01 || w < 1 || h < 1) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.translate(x, y);
    if (rotation) ctx.rotate(rotation);
    if (flipX) ctx.scale(-1, 1);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    ctx.restore();
  }

  function drawGlow(ctx, x, y, radius, rgb, alpha) {
    if (radius < 1 || alpha <= 0.01) return;
    ctx.save();
    const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
    g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`);
    g.addColorStop(0.5, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha * 0.32})`);
    g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawTether(ctx, x0, y0, cx, cy, x1, y1, thickness, alpha) {
    if (alpha <= 0.01 || Math.hypot(x1 - x0, y1 - y0) < 2) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1c1917';
    ctx.lineWidth = thickness * 1.9;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(cx, cy, x1, y1); ctx.stroke();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = thickness * 0.95;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(cx, cy, x1, y1); ctx.stroke();
    ctx.setLineDash([Math.max(3, thickness * 1.1), Math.max(4, thickness * 1.4)]);
    ctx.strokeStyle = 'rgba(71,85,105,0.85)';
    ctx.lineWidth = thickness * 0.9;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(cx, cy, x1, y1); ctx.stroke();
    ctx.restore();
  }

  function drawBurst(ctx, burst, nowMs) {
    const dur = Math.max(200, Number(burst.spec.durationMs) || 1600);
    const elapsed = Math.max(0, nowMs - burst.startedAt);
    const elapsedSec = elapsed / 1000;
    const p = Math.min(1, elapsed / dur);
    const s = burst.scale;
    const sc = s * (Number(burst.spec.scale) || 1);
    const reach = (Number(burst.spec.reach) || 240) * s;
    const live = (burst.spec.kind === 'tether_claw' || burst.spec.kind === 'flame_stream')
      ? anchorFor(burst.spec, activeCfg?.spriteEl)
      : burst.anchor;
    const ox = live.x, oy = live.y;

    switch (burst.spec.kind) {
      case 'missile_salvo': {
        const launches = [[0.00, -10 * s, -18 * s, 1.0], [0.11, 12 * s, 15 * s, 0.9]];
        for (let idx = 0; idx < launches.length; idx++) {
          const [delay, dy, arc, mul] = launches[idx];
          const lt = (p - delay) / (1 - delay);
          if (lt <= 0) continue;
          const mr = reach * mul;
          if (lt < 0.14) {
            const f = 1 - lt / 0.14;
            drawSprite(ctx, 8, ox + 10 * s, oy + dy, 46 * sc * (0.7 + 0.5 * f), 46 * sc * (0.7 + 0.5 * f), f * 0.9);
          }
          if (lt < 0.62) {
            const u = lt / 0.62;
            const accel = 0.18 * u + 0.82 * u * u;
            const mx = ox + mr * accel;
            const my = oy + dy + arc * Math.sin(u * Math.PI);
            const pitch = Math.atan2(arc * Math.PI * Math.cos(u * Math.PI), Math.max(1, mr * (0.18 + 1.64 * u)));
            for (let k = 1; k <= 4; k++) {
              const tu = u - k * 0.095;
              if (tu <= 0) continue;
              const ta = 0.18 * tu + 0.82 * tu * tu;
              drawSprite(ctx, 12, ox + mr * ta - 20 * sc, oy + dy + arc * Math.sin(tu * Math.PI) - k * 1.8 * s, (18 + k * 6) * sc, (18 + k * 6) * sc, Math.max(0, (1 - k * 0.2) * 0.74), k * 0.4);
            }
            drawSprite(ctx, 14, mx - 28 * sc, my, 30 * sc, 26 * sc, 0.88);
            drawSprite(ctx, 0, mx, my, 82 * sc, 82 * sc, 1, pitch);
          } else {
            const e = (lt - 0.62) / 0.38;
            const ex = ox + mr, ey = oy + dy;
            drawGlow(ctx, ex, ey, (42 + 28 * e) * sc, [255, 115, 25], (1 - e) * 0.38);
            if (e < 0.70) drawSprite(ctx, 15, ex, ey, (36 + 76 * e) * sc, (36 + 76 * e) * sc, (1 - e / 0.70) * 0.88, idx * 0.7);
            const cell = e < 0.18 ? 8 : e < 0.44 ? 9 : e < 0.74 ? 10 : 11;
            const sz = (82 + 28 * Math.sin(Math.min(1, e * 1.2) * Math.PI * 0.5)) * sc;
            drawSprite(ctx, cell, ex, ey, sz, sz, e < 0.78 ? 1 : 1 - (e - 0.78) / 0.22);
          }
        }
        break;
      }
      case 'flame_stream': {
        const extend = Math.min(1, p / 0.16);
        const tailCut = p > 0.76 ? (p - 0.76) / 0.24 : 0;
        const fade = p > 0.80 ? 1 - (p - 0.80) / 0.20 : 1;
        const activeLen = reach * extend;
        if (tailCut < 0.7) {
          drawGlow(ctx, ox + 22 * sc, oy, 52 * sc, [255, 132, 24], (1 - tailCut) * 0.48);
          const m = 54 * sc * (0.85 + 0.2 * Math.sin(elapsedSec * 28));
          drawSprite(ctx, 8, ox + 16 * sc, oy, m, m, (1 - tailCut) * 0.9, elapsedSec * 4);
        }
        for (let i = 0; i < 6; i++) {
          const ph = (elapsedSec * 3.4 + i / 6) % 1;
          if (ph > extend || ph < tailCut * 0.85) continue;
          const fx = ox + activeLen * (0.10 + 0.90 * ph);
          const fy = oy + Math.sin(elapsedSec * 18 + i * 1.7) * (4 + 8 * ph) * s - ph * 6 * s;
          const cell = (Math.floor(elapsedSec * 14) + i) % 2 === 0 ? 4 : 5;
          const a = Math.min(1, ph / 0.15) * (1 - Math.max(0, (ph - 0.75) / 0.25) * 0.45) * fade;
          drawSprite(ctx, cell, fx, fy, (100 + 66 * ph) * sc, (84 + 60 * ph) * sc, a);
        }
        const tipX = ox + activeLen * 0.95;
        if (extend > 0.35 && fade > 0.05) {
          const tp = 0.88 + 0.16 * Math.sin(elapsedSec * 20);
          drawGlow(ctx, tipX, oy - 4 * s, 64 * sc * tp, [255, 108, 20], fade * 0.38);
          drawSprite(ctx, 9, tipX, oy - 4 * s, 74 * sc * tp, 74 * sc * tp, fade * 0.78, elapsedSec * 1.5);
        }
        for (let i = 0; i < 4; i++) {
          const ep = (elapsedSec * 2.1 + i * 0.25) % 1;
          drawSprite(ctx, 14, ox + activeLen * (0.2 + 0.85 * ep), oy + Math.sin(i * 2.3 + ep * 8) * 26 * s - ep * 18 * s, 36 * sc, 32 * sc, (1 - ep) * fade * 0.92, ep * 2);
        }
        break;
      }
      case 'fireball': {
        if (p < 0.64) {
          const u = p / 0.64;
          const dist = reach * (1 - Math.pow(1 - u, 1.75));
          const fx = ox + dist, fy = oy - 14 * s * Math.sin(u * Math.PI);
          drawGlow(ctx, fx, fy, 40 * sc, [255, 132, 24], 0.36);
          drawSprite(ctx, 14, fx - 24 * sc, fy, 32 * sc, 28 * sc, 0.88);
          const pulse = 0.94 + 0.1 * Math.sin(elapsedSec * 30);
          drawSprite(ctx, 2, fx, fy, 78 * sc * pulse, 78 * sc * pulse, 1);
        } else {
          const e = (p - 0.64) / 0.36;
          if ((spec.scale || 1) >= 1.25) {
            drawGlow(ctx, ox + reach, oy, (64 + 42 * e) * sc, [255, 112, 20], (1 - e) * 0.45);
            if (e < 0.72) drawSprite(ctx, 15, ox + reach, oy, (52 + 122 * e) * sc, (52 + 122 * e) * sc, (1 - e / 0.72) * 0.92, 0.3);
          }
          const cell = e < 0.20 ? 8 : e < 0.48 ? 9 : e < 0.76 ? 10 : 11;
          drawSprite(ctx, cell, ox + reach, oy, 92 * sc * (0.85 + 0.35 * e), 92 * sc * (0.85 + 0.35 * e), e < 0.76 ? 1 : 1 - (e - 0.76) / 0.24);
        }
        break;
      }
      case 'tether_claw': {
        let ext = 1;
        if (p < 0.25) ext = 1 - Math.pow(1 - p / 0.25, 3);
        else if (p >= 0.65) {
          const u = (p - 0.65) / 0.35;
          ext = 1 - (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2);
        }
        const jy = p >= 0.25 && p < 0.65 ? Math.sin(elapsedSec * 64) * 2.2 * s : 0;
        const dist = Math.max(14 * s, reach * ext);
        const downSlope = 0.45, angle = Math.atan(downSlope);
        const cx = ox + dist, cy = oy + dist * downSlope + jy;
        const endX = cx - 22 * sc * Math.cos(angle), endY = cy - 22 * sc * Math.sin(angle);
        const ctrlX = (ox + endX) * 0.5 - 6 * s * ext, ctrlY = (oy + endY) * 0.5 + (18 + 6 * Math.sin(elapsedSec * 18)) * s * ext;
        drawTether(ctx, ox, oy, ctrlX, ctrlY, endX, endY, 3.0 * s, Math.min(1, ext * 4.5));
        if (p < 0.18) {
          const f = 1 - p / 0.18;
          drawSprite(ctx, 8, ox + 6 * s, oy + 3 * s, 32 * sc * (0.7 + 0.4 * f), 32 * sc * (0.7 + 0.4 * f), f * 0.85);
        }
        drawSprite(ctx, 1, cx, cy, 86 * sc, 86 * sc, Math.min(1, ext * 5), angle);
        if (p >= 0.23 && p < 0.68) {
          const sa = Math.sin(((p - 0.23) / 0.45) * Math.PI);
          const rot = Math.floor(elapsedSec * 16) * 0.55;
          const tipX = cx + 22 * sc * Math.cos(angle), tipY = cy + 22 * sc * Math.sin(angle);
          drawGlow(ctx, tipX, tipY, 44 * sc, [56, 199, 255], sa * 0.40);
          drawSprite(ctx, 13, tipX, tipY, 66 * sc, 66 * sc, Math.min(1, sa * 1.2), rot);
        }
        break;
      }
      case 'solar_orb': {
        const throwOffX = 44 * s, throwOffY = 82 * s;
        if (p < 0.39) {
          const u = p / 0.39;
          const sz = (38 + 90 * Math.pow(u, 0.85)) * sc;
          drawGlow(ctx, ox, oy, sz * 0.74, [255, 184, 30], 0.22 + 0.34 * u);
          drawSprite(ctx, 15, ox, oy, sz * (1.55 - 0.45 * u), sz * (1.55 - 0.45 * u), 0.58 * Math.sin(u * Math.PI), -elapsedSec * 3);
          drawSprite(ctx, 3, ox, oy, sz, sz, Math.min(1, u * 3.4), elapsedSec * 2.4);
        } else if (p < 0.47) {
          const u = (p - 0.39) / 0.08;
          const ease = u * u * (3 - 2 * u);
          const sx = ox + throwOffX * ease, sy = oy + throwOffY * ease - 12 * s * Math.sin(u * Math.PI);
          drawGlow(ctx, sx, sy, 128 * sc * 0.74, [255, 174, 30], 0.52);
          drawSprite(ctx, 3, sx, sy, 128 * sc, 128 * sc, 1, elapsedSec * 4.2);
        } else if (p < 0.78) {
          const u = (p - 0.47) / 0.31;
          const travel = Math.max(40 * s, reach - 42 * s);
          const sx = ox + throwOffX + travel * (0.28 * u + 0.72 * u * u);
          const sy = oy + throwOffY - 10 * s * Math.sin(u * Math.PI);
          const sz = 132 * sc * (1 + 0.06 * Math.sin(elapsedSec * 24));
          drawGlow(ctx, sx, sy, sz * 0.74, [255, 166, 25], 0.48);
          drawSprite(ctx, 3, sx, sy, sz, sz, 1, elapsedSec * 5.6);
        } else {
          const e = (p - 0.78) / 0.22;
          const ex = ox + reach, ey = oy + throwOffY;
          drawGlow(ctx, ex, ey, (100 + 60 * e) * sc, [255, 174, 30], (1 - e) * 0.58);
          drawSprite(ctx, 15, ex, ey, (96 + 150 * e) * sc, (96 + 150 * e) * sc, (1 - e) * 0.96, e * 1.4);
          const cell = e < 0.20 ? 8 : e < 0.46 ? 9 : e < 0.74 ? 10 : 11;
          drawSprite(ctx, cell, ex, ey, (146 + 48 * e) * sc, (146 + 48 * e) * sc, e < 0.76 ? 1 : 1 - (e - 0.76) / 0.24);
        }
        break;
      }
      case 'bubbles': {
        const count = (Number(burst.spec.reach) || 170) >= 200 ? 7 : 5;
        for (let i = 0; i < count; i++) {
          const delay = i * 0.085;
          const lt = (p - delay) / (1 - delay);
          if (lt <= 0 || lt >= 1) continue;
          const h = ((burst.seed + i * 37) % 100) / 100;
          const bx = ox + reach * (0.58 + 0.44 * h) * (1 - Math.pow(1 - lt, 1.5));
          const by = oy - (16 + 24 * h) * s * lt + Math.sin(lt * 7 + i * 1.4) * 10 * s;
          const sz = (20 + 16 * h) * sc;
          if (lt < 0.78) {
            const ap = Math.min(1, lt / 0.12);
            drawSprite(ctx, 6, bx, by, sz * ap, sz * ap, 0.95);
          } else {
            const pe = (lt - 0.78) / 0.22;
            drawSprite(ctx, 7, bx, by, sz * (1.1 + 0.45 * pe), sz * (1.1 + 0.45 * pe), 1 - pe, i * 0.5);
          }
        }
        break;
      }
    }
  }

  function tick(nowMs) {
    const el = canvas();
    if (!el || !activeCfg?.enabled || !activeCfg?.digimon?.enabled || activeCfg?.reduced) {
      reset();
      return false;
    }
    const state = activeCfg.state;
    if (state && (state.vfx || state.altVfx)) {
      const cur = cursorFor(state, Math.max(0, nowMs - (activeCfg.startMs || 0)));
      const spec = cur.isAlt ? state.altVfx : state.vfx;
      if (spec && cur.frameInRow >= (Number(spec.triggerFrame) || 0)) {
        const key = `${lastAnimSig}#${cur.cycle}#${cur.isAlt ? 1 : 0}`;
        if (key !== lastFiredKey) {
          lastFiredKey = key;
          seed += 1;
          bursts.push({
            spec,
            startedAt: nowMs,
            anchor: anchorFor(spec, activeCfg.spriteEl),
            scale: activeCfg.scale || 1,
            seed,
          });
          if (bursts.length > 4) bursts = bursts.slice(-4);
        }
      }
    }
    bursts = bursts.filter((b) => nowMs - b.startedAt < Math.max(200, Number(b.spec.durationMs) || 1600));
    if (!bursts.length) {
      el.hidden = true;
      el.dataset.active = 'false';
      delete el.dataset.kind;
      return false;
    }
    const dpr = window.devicePixelRatio || 1;
    const vw = Math.max(1, window.innerWidth || 144);
    const vh = Math.max(1, window.innerHeight || 168);
    const pw = Math.round(vw * dpr), ph = Math.round(vh * dpr);
    if (el.width !== pw || el.height !== ph) {
      el.width = pw;
      el.height = ph;
    }
    el.hidden = false;
    el.dataset.active = 'true';
    el.dataset.kind = bursts[bursts.length - 1].spec.kind;
    const ctx = el.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, vw, vh);
      for (const burst of bursts) drawBurst(ctx, burst, nowMs);
    }
    return true;
  }

  return { loadAtlas, update, tick, reset };
})();
