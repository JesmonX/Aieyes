/* Sprite rendering only; the core owns agent-state priority and animation choice. */
(() => {
  const sprite = document.querySelector('#pet-sprite'),ball = document.querySelector('#ball');
  const ambientBar = document.querySelector('#digimon-ambient'),ambientFill = document.querySelector('#digimon-ambient-fill');
  const hoverCard = document.querySelector('#digimon-hover-card');
  const evolveBubble = document.querySelector('#digimon-evolve-bubble');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const EVOLUTION_DURATION_MS = 2400;
  let state = null,digimon = null,hovered = false,start = 0,timer = null,enabled = false,frames = [],assetMeta = null,assetKey = null,loading = null,scale = 1,painted = null,animationSignature = '';
  let evolving = null,evolveBusy = false;
  const context = sprite?.getContext('2d', { alpha: true });
  const frame = window.AieyesPetAnimation.frame;
  function compactTokens(value) {
    const abs = Math.max(0, Number(value) || 0);
    if (abs >= 1e9) { const s = abs / 1e9; return (s >= 10 ? s.toFixed(1) : s.toFixed(2)) + 'B'; }
    if (abs >= 1e6) { const s = abs / 1e6; return (s >= 100 ? s.toFixed(0) : s.toFixed(1)) + 'M'; }
    if (abs >= 1e3) return (abs / 1e3).toFixed(1) + 'K';
    return String(Math.round(abs));
  }
  function digimonSkill(d, behavior) {
    if (!d?.skills) return '';
    const en = AieyesI18n.language === 'en';
    if (behavior === 'running') {
      const all = en
        ? (Array.isArray(d.skills.workingAllEn) && d.skills.workingAllEn.length ? d.skills.workingAllEn : d.skills.workingAll)
        : (Array.isArray(d.skills.workingAll) && d.skills.workingAll.length ? d.skills.workingAll : d.skills.workingAllEn);
      if (Array.isArray(all) && all.length) return all.filter(Boolean).join(' / ');
      const primary = en ? (d.skills.workingEn || d.skills.working || '') : (d.skills.working || '');
      const alt = en ? (d.skills.workingAltEn || d.skills.workingAlt || '') : (d.skills.workingAlt || '');
      return primary && alt ? `${primary} / ${alt}` : primary;
    }
    if (behavior === 'working') return en ? (d.skills.toolEn || d.skills.tool || '') : (d.skills.tool || '');
    if (behavior === 'thinking') return en ? (d.skills.thinkingEn || d.skills.thinking || '') : (d.skills.thinking || '');
    return '';
  }
  async function triggerEvolveClick() {
    if (evolveBusy || evolving) return;
    evolveBusy = true;
    renderDigimonHud();
    try {
      if (window.__TAURI__?.core?.invoke) {
        await window.__TAURI__.core.invoke('desktop_action', { action: 'digimon-evolve' });
      } else if (typeof api === 'function') {
        const res = await api('pets.digimon.evolve', {});
        if (res) void playEvolution(res);
      }
    } catch (_) {
    } finally {
      evolveBusy = false;
      renderDigimonHud();
    }
  }
  function renderDigimonHud() {
    if (!ambientBar || !hoverCard) return;
    if (!digimon?.enabled || evolving) {
      ambientBar.hidden = true;
      hoverCard.hidden = true;
      if (evolveBubble) evolveBubble.hidden = true;
      delete document.body.dataset.digimon;
      delete document.body.dataset.digimonEvolveReady;
      return;
    }
    const esc = (v) => window.AieyesUI ? window.AieyesUI.escapeHTML(v) : String(v ?? '');
    const en = AieyesI18n.language === 'en';
    const progress = Math.max(0, Math.min(1, Number(digimon.progress) || 0));
    const accent = digimon.accentHex || '#f58a2a';
    const canEvolve = !!digimon.canEvolve;
    ball.style.setProperty('--digimon-accent', accent);
    document.documentElement.style.setProperty('--digimon-accent', accent);
    document.body.dataset.digimon = String(digimon.stageId || 'active');
    if (canEvolve) document.body.dataset.digimonEvolveReady = 'true';
    else delete document.body.dataset.digimonEvolveReady;
    if (ambientFill) ambientFill.style.height = Math.round(progress * 100) + '%';
    ambientBar.hidden = hovered || canEvolve || !digimon.alwaysShowProgress;
    hoverCard.hidden = !hovered;
    if (evolveBubble) {
      const showBubble = canEvolve && enabled && document.body.dataset.view === 'ball';
      evolveBubble.hidden = !showBubble;
      if (showBubble) {
        const targetName = en
          ? (digimon.evolveTargetStageNameEn || digimon.evolveTargetStageName || '')
          : (digimon.evolveTargetStageName || digimon.evolveTargetStageNameEn || '');
        const pending = Number(digimon.pendingEvolutions) || 0;
        evolveBubble.style.setProperty('--pet-scale', String(scale));
        evolveBubble.style.setProperty('--digimon-accent', accent);
        evolveBubble.innerHTML = `<div class="digimon-evolve-head"><span class="digimon-evolve-spark" aria-hidden="true">✦</span><span>${esc(AieyesI18n.t("可进化"))}</span>${pending > 1 ? `<span class="digimon-evolve-count">×${pending}</span>` : ''}</div>${targetName ? `<div class="digimon-evolve-target">→ ${esc(targetName)}</div>` : ''}<button type="button" id="digimon-evolve-btn" ${evolveBusy ? 'disabled' : ''}>${esc(evolveBusy ? AieyesI18n.t("进化中…") : AieyesI18n.t("进化"))}</button>`;
        const btn = evolveBubble.querySelector('#digimon-evolve-btn');
        if (btn) btn.onclick = (event) => { event.stopPropagation(); void triggerEvolveClick(); };
      }
    }
    if (hovered) {
      const name = en ? (digimon.stageNameEn || digimon.stageName || '') : (digimon.stageName || '');
      const level = en ? (digimon.stageLevelEn || digimon.stageLevel || '') : (digimon.stageLevel || '');
      const pct = digimon.isMaxStage ? 'MAX' : Math.round(progress * 100) + '%';
      const nextName = en ? (digimon.nextStageNameEn || digimon.nextStageName || '') : (digimon.nextStageName || '');
      const targetName = en ? (digimon.evolveTargetStageNameEn || digimon.evolveTargetStageName || '') : (digimon.evolveTargetStageName || '');
      const overflow = Number(digimon.overflowTokens) || 0;
      const rem = canEvolve
        ? (overflow > 0
          ? AieyesI18n.t("超出 {0} 已计入下阶段", compactTokens(overflow))
          : (targetName ? AieyesI18n.t("已可进化为 {0}", targetName) : AieyesI18n.t("可进化")))
        : digimon.isMaxStage
          ? AieyesI18n.t("已达究极形态")
          : nextName
            ? AieyesI18n.t("距 {0} 还差 {1}", nextName, compactTokens(digimon.tokensToNext))
            : '';
      const total = compactTokens(digimon.lifetimeTokens);
      const count = Array.isArray(digimon.stages) ? digimon.stages.length : 7;
      const activeIdx = Number(digimon.activeStageIndex) || 0;
      const pips = Array.from({ length: count }, (_, i) => `<span class="digimon-hud-pip" data-done="${i <= activeIdx}" data-active="${i === activeIdx}"></span>`).join('');
      const skill = digimonSkill(digimon, state?.behavior);
      hoverCard.innerHTML = `<div class="digimon-hud-head"><strong>${esc(level)} · ${esc(name)}</strong><span class="digimon-hud-pct">${esc(pct)}</span></div><div class="digimon-hud-track"><span class="digimon-hud-fill" style="width:${Math.round(progress * 100)}%"></span></div><div class="digimon-hud-pips">${pips}</div><div class="digimon-hud-meta">${esc(total)}${rem ? ' · ' + esc(rem) : ''}</div>${skill ? `<div class="digimon-hud-skill">${esc(AieyesI18n.t("技能"))} · ${esc(skill)}</div>` : ''}`;
    }
  }
  ball?.addEventListener('pointerenter', () => { hovered = true; renderDigimonHud(); });
  ball?.addEventListener('pointerleave', () => { hovered = false; renderDigimonHud(); });
  function cropBodyCanvas(sheet, pet) {
    const cw = Number(pet?.cellWidth) || sheet.width;
    const ch = Number(pet?.cellHeight) || sheet.height;
    const aw = (Number(pet?.anchorWidth) > 0 && Number(pet?.anchorWidth) <= cw) ? Number(pet.anchorWidth) : cw;
    const ah = (Number(pet?.anchorHeight) > 0 && Number(pet?.anchorHeight) <= ch) ? Number(pet.anchorHeight) : ch;
    const ax = Math.max(0, Math.min(cw - aw, Number(pet?.anchorX) || 0));
    const ay = Math.max(0, Math.min(ch - ah, Number(pet?.anchorY) || 0));
    const c = document.createElement('canvas');
    c.width = aw; c.height = ah;
    c.getContext('2d').drawImage(sheet, ax, ay, aw, ah, 0, 0, aw, ah);
    return c;
  }
  function makeWhiteSilhouette(sourceCanvas) {
    const c = document.createElement('canvas');
    c.width = sourceCanvas.width; c.height = sourceCanvas.height;
    const g = c.getContext('2d');
    g.drawImage(sourceCanvas, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
    return c;
  }
  async function loadStageCanvas(lineId, stageId) {
    if (typeof api !== 'function' || !stageId) return null;
    try {
      const res = await api('pets.digimon.asset', { lineId: lineId || 'agumon', stageId });
      if (!res?.imageDataUrl) return null;
      const img = new Image();
      img.src = res.imageDataUrl;
      await img.decode();
      return cropBodyCanvas(img, res.pet);
    } catch (_) {
      return null;
    }
  }
  const easeInOut = (x) => { const t = Math.max(0, Math.min(1, x)); return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; };
  const easeOut = (x) => { const t = Math.max(0, Math.min(1, x)); return 1 - Math.pow(1 - t, 3); };
  function paintEvolution(now) {
    if (!evolving || !sprite || !context) return false;
    const t = Math.min(1, Math.max(0, (now - evolving.startMs) / EVOLUTION_DURATION_MS));
    const density = (window.devicePixelRatio || 1) * scale, width = Math.round(132 * density), height = Math.round(143 * density);
    if (sprite.width !== width || sprite.height !== height) { sprite.width = width; sprite.height = height; }
    context.clearRect(0, 0, width, height);
    const cx = width / 2, cy = height / 2, anchorY = height * 0.88;
    const drawLayer = (img, sx, sy, opacity) => {
      if (!img || opacity <= 0.005) return;
      const w = width * sx, h = height * sy;
      context.save();
      context.globalAlpha = Math.max(0, Math.min(1, opacity));
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(img, cx - w / 2, anchorY - h * 0.88, w, h);
      context.restore();
    };
    const auraAlpha = t < 0.35 ? 0.55 * easeInOut(t / 0.35)
      : t < 0.72 ? 0.55 + 0.35 * Math.sin(((t - 0.35) / 0.37) * Math.PI)
        : 0.55 * (1 - easeOut((t - 0.72) / 0.28));
    if (auraAlpha > 0.01) {
      const r = Math.max(width, height) * 0.54;
      const grad = context.createRadialGradient(cx, cy, 2, cx, cy, r);
      grad.addColorStop(0, `rgba(255,255,255,${auraAlpha.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(255,255,255,${(auraAlpha * 0.45).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      context.fillStyle = grad;
      context.beginPath(); context.arc(cx, cy, r, 0, Math.PI * 2); context.fill();
    }
    if (t < 0.35) {
      const p = easeInOut(t / 0.35), s = 1 + 0.05 * p;
      drawLayer(evolving.fromColor, s, s, 1);
      drawLayer(evolving.fromWhite, s, s, p);
    } else if (t < 0.72) {
      const p = (t - 0.35) / 0.37;
      const oldFade = Math.max(0, 1 - easeInOut(Math.min(1, p / 0.62)));
      const newP = Math.max(0, (p - 0.28) / 0.72);
      const newReveal = easeInOut(newP);
      drawLayer(evolving.fromWhite, 1.05 - 0.3 * Math.min(1, p / 0.62), 1.05 + 0.14 * Math.sin(Math.min(1, p / 0.62) * Math.PI), oldFade);
      drawLayer(evolving.toWhite, 0.74 + 0.26 * easeOut(newP) + 0.06 * Math.sin(newReveal * Math.PI), 1.15 - 0.15 * easeOut(newP), newReveal);
    } else {
      const p = easeOut((t - 0.72) / 0.28), s = 1 + 0.03 * Math.sin(p * Math.PI);
      drawLayer(evolving.toColor, s, s, 1);
      drawLayer(evolving.toWhite, s, s, 1 - p);
    }
    if (t >= 1) {
      evolving = null;
      painted = null;
      renderDigimonHud();
      paint(true);
      celebrate();
      return false;
    }
    return true;
  }
  async function playEvolution(payload) {
    if (!payload) return;
    if (payload.digimon) digimon = payload.digimon.enabled ? payload.digimon : null;
    if (reduced.matches) {
      renderDigimonHud();
      celebrate();
      return;
    }
    const lineId = payload.digimon?.lineId || digimon?.lineId || 'agumon';
    const stages = Array.isArray(payload.digimon?.stages) ? payload.digimon.stages : [];
    const fromId = stages.find((s) => s.index === payload.evolvedFromStageIndex)?.stageId;
    const toId = stages.find((s) => s.index === payload.evolvedToStageIndex)?.stageId || payload.digimon?.stageId;
    let fromColor = null;
    if (frames[0]) {
      fromColor = cropBodyCanvas(frames[0], assetMeta ? { ...assetMeta, cellWidth: frames[0].width, cellHeight: frames[0].height } : null);
    } else if (fromId) {
      fromColor = await loadStageCanvas(lineId, fromId);
    }
    const toColor = (toId ? await loadStageCanvas(lineId, toId) : null) || fromColor;
    if (!fromColor || !toColor) {
      renderDigimonHud();
      celebrate();
      return;
    }
    evolving = {
      fromColor,
      fromWhite: makeWhiteSilhouette(fromColor),
      toColor,
      toWhite: makeWhiteSilhouette(toColor),
      startMs: performance.now(),
    };
    renderDigimonHud();
    schedule();
  }
  let dragStart = null, alternateDrag = false, transition = null;
  let skill = null;
  function workFrame(now) {
    if (!skill || now >= skill.end) {
      const clips = [{row:state.row, durations:AieyesPetAnimation.durations(state)}, ...AieyesPetAnimation.extraSegments(state)];
      const {row, durations} = clips[Math.floor(Math.random() * clips.length)];
      skill = {row, columns:state.columns, frames:durations.length, frameDurationsMs:durations,
        since:now, end:now + durations.reduce((sum, ms) => sum + ms, 0)};
    }
    return frame(skill, now - skill.since);
  }
  function startAnimation(previous, next, asset) {
    skill = null;
    const now = performance.now();
    start = now;
    transition = null;
    if (!enabled || reduced.matches || dragStart !== null || asset?.spritePath !== assetKey) return;
    const clip = previous === 'idle' && next === 'running' ? asset?.workEntryAnimation :
      previous === 'running' && next === 'idle' ? asset?.workExitAnimation : null;
    if (!clip) return;
    transition = { clip, since: now };
    start += AieyesPetAnimation.durations(clip).reduce((sum, ms) => sum + ms, 0);
  }
  function setDragging(active) {
    if (active === (dragStart !== null)) return;
    alternateDrag = active && Math.random() < 0.5;
    dragStart = active ? performance.now() : null;
    if (active && transition) { transition = null; start = Math.min(start, dragStart); }
    schedule();
  }
  function paint(force = true) {
    if (evolving) { paintEvolution(performance.now()); return; }
    if (!state || !sprite) return;
    const drag = dragStart !== null && ((alternateDrag && assetMeta?.alternateDragAnimation) || assetMeta?.dragAnimation);
    const now = performance.now();
    if (now >= start || reduced.matches) transition = null;
    const randomWork = !drag && !transition && !reduced.matches && state.behavior === 'running' &&
      (state.extraRows?.length || state.altRow != null);
    const index = randomWork ? workFrame(now) : frame(drag || transition?.clip || state, Math.max(0, now - (drag ? dragStart : transition?.since ?? start)), reduced.matches);
    const density = (window.devicePixelRatio || 1) * scale,width = Math.round(132 * density),height = Math.round(143 * density);
    const signature = [assetKey, index, width, height, frames.length].join(':');
    if (!force && signature === painted) return;
    painted = signature;
    if (sprite.width !== width || sprite.height !== height) {sprite.width = width;sprite.height = height;}
    context.clearRect(0, 0, width, height);
    if (frames[index]) {
      context.imageSmoothingEnabled = true;context.imageSmoothingQuality = 'high';
      if (assetMeta?.isWide) {
        context.drawImage(frames[index], assetMeta.anchorX, assetMeta.anchorY, assetMeta.anchorWidth, assetMeta.anchorHeight, 0, 0, width, height);
      } else {
        context.drawImage(frames[index], 0, 0, width, height);
      }
    }
    sprite.dataset.frame = String(index);
  }
  function tick() {
    timer = null;
    paint(false);
    window.AieyesPetVfx?.tick(performance.now());
    if ((enabled || evolving) && !document.hidden && !reduced.matches) timer = requestAnimationFrame(tick);
  }
  function schedule() {
    paint(false);
    if ((enabled || evolving) && !document.hidden && !reduced.matches) {
      if (dragStart !== null && assetMeta?.dragAnimation) window.AieyesPetVfx?.reset();
      else window.AieyesPetVfx?.update({ enabled, digimon, state, scale, reduced: reduced.matches, spriteEl: sprite, startMs: start });
      window.AieyesPetVfx?.tick(performance.now());
      if (timer === null) timer = requestAnimationFrame(tick);
    } else {
      window.AieyesPetVfx?.reset();
      if (timer !== null) {cancelAnimationFrame(timer);timer = null;}
    }
  }
  async function loadAsset(asset) {
    const key = asset?.spritePath;
    if (!key) {loading = null;assetKey = null;frames = [];paint();return;}
    if (key === assetKey || key === loading) return;
    loading = key;
    try {
      const result = await api('pets.current', { includeImage: true });
      if (loading !== key) return;
      if (result.error) throw new Error(result.error);
      if (result.vfxImageDataUrl) void window.AieyesPetVfx?.loadAtlas(result.vfxImageDataUrl);
      const sheet = new Image();sheet.src = result.imageDataUrl;await sheet.decode();
      if (loading !== key) return;
      const { cellWidth, cellHeight, rows } = result.pet;
      const anchorWidth = (Number(result.pet.anchorWidth) > 0 && Number(result.pet.anchorWidth) <= cellWidth) ? Number(result.pet.anchorWidth) : cellWidth;
      const anchorHeight = (Number(result.pet.anchorHeight) > 0 && Number(result.pet.anchorHeight) <= cellHeight) ? Number(result.pet.anchorHeight) : cellHeight;
      const anchorX = Math.max(0, Math.min(cellWidth - anchorWidth, Number(result.pet.anchorX) || 0));
      const anchorY = Math.max(0, Math.min(cellHeight - anchorHeight, Number(result.pet.anchorY) || 0));
      assetMeta = { alternateDragAnimation: asset.alternateDragAnimation ?? result.pet.alternateDragAnimation, dragAnimation: asset.dragAnimation ?? result.pet.dragAnimation, cellWidth, cellHeight, anchorWidth, anchorHeight, anchorX, anchorY, isWide: anchorWidth < cellWidth || anchorHeight < cellHeight };
      const cols = Math.max(1, Math.trunc(Number(result.pet.columns)) || 8);
      // Crop at native resolution before interpolation. Adjacent atlas frames and
      // invisible RGB pixels must not bleed into a scaled frame's transparent edge.
      frames = Array.from({ length: rows * cols }, (_, index) => {
        const frame = document.createElement('canvas');frame.width = cellWidth;frame.height = cellHeight;
        frame.getContext('2d').drawImage(sheet, index % cols * cellWidth, Math.floor(index / cols) * cellHeight, cellWidth, cellHeight, 0, 0, cellWidth, cellHeight);
        return frame;
      });
      assetKey = result.pet.spritePath;skill = null;transition = null;start = performance.now();sprite.dataset.asset = assetKey;sprite.dataset.rows = String(rows);
      paint();
    } catch (error) {frames = [];delete sprite.dataset.asset;paint();} finally
    {if (loading === key) loading = null;}
  }
  function celebrate() {
    if (!enabled || document.hidden || reduced.matches || !sprite) return;
    sprite.animate([{filter:'brightness(1)'},{filter:'brightness(1.5)'},{filter:'brightness(1)'}], {duration:520, easing:'ease-out'});
  }
  window.__TAURI__?.event?.listen('desktop:celebrate', celebrate).catch(() => {});
  window.__TAURI__?.event?.listen('desktop:digimon-evolve', (event) => { void playEvolution(event?.payload); }).catch(() => {});
  const orbitLayer = document.querySelector('#pet-orbit-layer');
  const orbitAngles = { 1: [-90], 2: [-132, -48], 3: [-155, -90, -25], 4: [-168, -116, -64, -12], 5: [-176, -133, -90, -47, -4], 6: [-180, -144, -108, -72, -36, 0], 7: [-184, -153, -121, -90, -59, -27, 4] };
  function renderOrbitNodes(agents) {
    if (!orbitLayer || !window.AieyesOrbit) return;
    const { orbitRingSVG, orbitProviderName, orbitQuotaSummary } = window.AieyesOrbit;
    const angles = orbitAngles[Math.min(7, agents.length)] || [];
    const icons = window.AieyesContract?.providerIcons || {};
    orbitLayer.style.setProperty('--pet-scale', String(scale));
    // Keep each button alive across status ticks so a pending hover or keyboard focus survives.
    const previous = new Map(Array.from(orbitLayer.children, node => [node.dataset.orbitProvider, node]));
    angles.forEach((angle, i) => {
      const agent = agents[i], provider = agent.displayProvider || agent.provider;
      let node = previous.get(agent.provider);
      if (!node) {
        node = document.createElement('button');
        node.type = 'button';
        node.className = 'pet-orbit-node';
        node.dataset.orbitProvider = agent.provider;
        node.addEventListener('click', () => {
          window.__TAURI__?.core?.invoke('desktop_action', { action: 'orbit-agent:' + node.dataset.orbitProvider }).catch(() => {});
        });
      }
      previous.delete(agent.provider);
      const rad = angle * Math.PI / 180;
      node.style.left = `${((116 + 84 * Math.cos(rad)) * scale).toFixed(1)}px`;
      node.style.top = `${((122 + 76 * Math.sin(rad)) * scale).toFixed(1)}px`;
      node.style.setProperty('--orbit-delay', `${(i * -0.35).toFixed(2)}s`);
      node.dataset.phase = agent.phase;
      const count = Number(agent.activeCount) || 0;
      const label = [orbitProviderName(provider), AieyesI18n.t("{0} 个进行中", count), orbitQuotaSummary(agent, ' · '), AieyesI18n.t("单击查看会话")].filter(Boolean).join(' · ');
      if (node.getAttribute('aria-label') !== label) {
        node.title = label;
        node.setAttribute('aria-label', label);
      }
      const overflow = agent.provider === '__overflow__', key = icons[provider];
      const inner = overflow ? `<span>+${(agent.overflowProviders || []).length}</span>` : (key ? `<img src="provider-${key}.png" alt="">` : '');
      const badge = !overflow && count > 1 ? `<span class="pet-orbit-badge">${count > 9 ? '9+' : count}</span>` : '';
      const html = orbitRingSVG(agent.quota?.ring, provider) + inner + badge;
      if (node._orbitHTML !== html) { node.innerHTML = html; node._orbitHTML = html; }
      if (orbitLayer.children[i] !== node) orbitLayer.insertBefore(node, orbitLayer.children[i] || null);
    });
    for (const node of previous.values()) node.remove();
  }
  function update(info) {
    const previousBehavior = state?.behavior;
    digimon = info.digimon?.enabled ? info.digimon : null;
    if (!info.nativePet) void loadAsset(info.petAsset);
    enabled = !!info.petEnabled && !info.nativePet && !info.panelOpen;
    scale = Number.isFinite(info.petScale) ? Math.min(2, Math.max(0.5, info.petScale)) : 1;
    ball.style.setProperty('--pet-scale', String(scale));
    document.body.dataset.pet = String(!!info.petEnabled);
    if (info.pet) {
      const signature = AieyesPetAnimation.signature(info.pet);
      if (!state || previousBehavior !== info.pet.behavior || animationSignature !== signature) startAnimation(previousBehavior, info.pet.behavior, info.petAsset);
      animationSignature = signature;state = info.pet;
    }
    if (orbitLayer) orbitLayer.hidden = !enabled || !state || !info.petOrbit?.length;
    if (state && info.petEnabled) {
      document.body.dataset.petBehavior = state.behavior;
      const phase = { attention: 'needsInput', blocked: 'failed', success: 'complete', rest: 'interrupted', running: 'working', working: 'tool', thinking: 'thinking', unknown: 'unknown', idle: 'idle' }[state.behavior] || 'unknown';
      const label = info.petError ? AieyesI18n.t("请导入桌宠") : info.recovery === 'failed' ? AieyesI18n.t("恢复失败") : info.recovery === 'refreshing' ? AieyesI18n.t("恢复中") : AieyesI18n.message(state.label);
      document.body.style.setProperty('--phase-color', `var(--phase-${info.recovery === 'failed' ? 'failed' : phase})`);
      document.querySelector('#phase').textContent = label;
      const orbitAgents = Array.isArray(info.petOrbit) ? info.petOrbit : [];
      const padX = orbitAgents.length ? 44 : 0, padTop = orbitAgents.length ? 44 : 0;
      const digimonPad = digimon?.canEvolve ? 132 : (digimon?.alwaysShowProgress && !orbitAgents.length ? 14 : 0);
      ball.style.width = (144 + padX * 2 + digimonPad) * scale + 'px';
      ball.style.height = (padTop + 168 + 18 * (label.split('\n').length - 1)) * scale + 'px';
      if (sprite) sprite.style.marginTop = padTop * scale + 'px';
      renderDigimonHud();
      if (enabled) renderOrbitNodes(orbitAgents);
      ball.title = AieyesI18n.t("Aieyes · {0}\n单击打开面板 · 拖动移动 · 右键菜单", label);
      ball.setAttribute('aria-label', ball.title);
    }
    schedule();
    if (previousBehavior && previousBehavior !== 'success' && state?.behavior === 'success') celebrate();
  }
  reduced.addEventListener('change', schedule);document.addEventListener('visibilitychange', schedule);
  window.addEventListener('resize', paint);
  window.addEventListener('pagehide', () => {cancelAnimationFrame(timer);timer = null;window.AieyesPetVfx?.reset();});
  window.AieyesPet = { update, frame, celebrate, playEvolution, setDragging };
})();
