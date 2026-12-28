/* Digimon evolution pet settings card. */
window.AieyesDigimonSettings = (() => {
  const esc = (value) => (window.AieyesUI ? window.AieyesUI.escapeHTML(value ?? '') : String(value ?? ''));
  let browsingLibrary = false, status = null, busy = false, error = '', root = null;

  function compactTokens(value) {
    const abs = Math.max(0, Number(value) || 0);
    const format = (n, digits) => n.toLocaleString(AieyesI18n.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
    if (abs >= 1e9) return format(abs / 1e9, abs >= 1e10 ? 1 : 2) + 'B';
    if (abs >= 1e6) return format(abs / 1e6, abs >= 1e8 ? 0 : 1) + 'M';
    if (abs >= 1e3) return format(abs / 1e3, 1) + 'K';
    return format(abs, 0);
  }

  function localized(enVal, zhVal) {
    return AieyesI18n.language === 'en' ? (enVal || zhVal || '') : (zhVal || enVal || '');
  }

  function html() {
    return `<section class="digimon-settings" id="digimon-settings" data-settings-section="digimon">
      <div class="segmented pet-modes" role="group" aria-label="${AieyesI18n.t("桌宠配置")}">
        <button type="button" id="digimon-enabled">${AieyesI18n.t("数码兽桌宠")}</button>
        <button type="button" id="pet-general">${AieyesI18n.t("通用桌宠")}</button>
      </div>
      <div id="digimon-details"></div>
      <p id="digimon-error" class="error" role="alert" hidden></p>
    </section>`;
  }

  function render() {
    if (!root?.isConnected) return;
    const showDigimon = !!status?.enabled && !browsingLibrary;
    const library = document.querySelector('#pet-library');
    if (library) library.hidden = showDigimon;
    root.querySelector('#digimon-details').hidden = !showDigimon;
    for (const button of root.querySelectorAll('.pet-modes button')) {
      button.setAttribute('aria-pressed', String((button.id === 'digimon-enabled') === showDigimon));
      button.disabled = busy || !!window.AieyesPetLibrary?.busy;
    }
    const errEl = root.querySelector('#digimon-error');
    if (errEl) {
      errEl.hidden = !error;
      errEl.textContent = error ? AieyesI18n.message(error) : '';
    }
    const details = root.querySelector('#digimon-details');
    if (!details) return;
    if (!status) {
      details.innerHTML = `<p class="muted tiny">${AieyesI18n.t("正在读取数码兽进化数据…")}</p>`;
      return;
    }
    const accent = status.accentHex || '#f58a2a';
    root.style.setProperty('--digimon-accent', accent);
    const pct = status.isMaxStage ? 'MAX' : Math.round(Math.max(0, Math.min(1, Number(status.progress) || 0)) * 100) + '%';
    const stageName = localized(status.stageNameEn, status.stageName);
    const stageLevel = localized(status.stageLevelEn, status.stageLevel);
    const canEvolve = !!(status.enabled && status.canEvolve);
    const targetName = localized(status.evolveTargetStageNameEn, status.evolveTargetStageName);
    const overflow = Number(status.overflowTokens) || 0;
    const remLine = canEvolve
      ? (targetName ? AieyesI18n.t("已可进化为 {0}", targetName) : AieyesI18n.t("可进化"))
      : status.isMaxStage
        ? AieyesI18n.t("已达究极形态")
        : status.nextThreshold != null
          ? AieyesI18n.t("距下一阶段还差 {0}", compactTokens(status.tokensToNext))
          : '';
    const skills = status.skills || {};
    const workingAll = AieyesI18n.language === 'en'
      ? (Array.isArray(skills.workingAllEn) && skills.workingAllEn.length ? skills.workingAllEn : skills.workingAll)
      : (Array.isArray(skills.workingAll) && skills.workingAll.length ? skills.workingAll : skills.workingAllEn);
    const workingBase = localized(skills.workingEn, skills.working);
    const workingAlt = localized(skills.workingAltEn, skills.workingAlt);
    const workingSkill = (Array.isArray(workingAll) && workingAll.length)
      ? workingAll.filter(Boolean).join(' / ')
      : (workingBase && workingAlt ? `${workingBase} / ${workingAlt}` : workingBase);
    const toolSkill = localized(skills.toolEn, skills.tool);
    const thinkingSkill = localized(skills.thinkingEn, skills.thinking);
    const stages = Array.isArray(status.stages) ? status.stages : [];
    const lines = Array.isArray(status.availableLines) ? status.availableLines : [];
    const devMode = !!status.devMode;
    const unlockedStages = stages.filter((stage) => stage && stage.unlocked);
    const previewStage = status.previewStage ?? null;
    const lineHeading = AieyesI18n.t("数码兽选择");
    const lineStateLabels = {
      inProgress: AieyesI18n.t("培养中"),
      completed: AieyesI18n.t("已完成"),
      available: AieyesI18n.t("可开启"),
      locked: AieyesI18n.t("未解锁"),
    };
    const target = status.trainingLineId || status.lineId;
    const candidates = lines.filter(line => line.state === 'inProgress' || line.state === 'available' || line.id === target);
    const targetLine = lines.find(line => line.id === target);
    const picker = candidates.length > 1
      ? `            <select id="digimon-training" ${busy ? 'disabled' : ''}>${candidates.map(line => {
              const name = localized(line.nameEn, line.name);
              const label = line.state === 'available' ? AieyesI18n.t("开启并培养 {0}", name) : name;
              return `<option value="${esc(line.id)}" ${line.id === target ? 'selected' : ''} ${line.state === 'completed' ? 'disabled' : ''}>${esc(label)}</option>`;
            }).join('')}</select>`
      : esc(localized(targetLine?.nameEn,targetLine?.name) || '—');
    const trainingHTML = `<div class="training-row" title="${AieyesI18n.t("新增 Token 只计入所选数码兽，切换外观不影响培养对象。")}">
      <label ${candidates.length > 1 ? 'for="digimon-training"' : ''}>${AieyesI18n.t("Token 培养对象")}</label>${picker}
      <strong>${compactTokens(status.trainingTokens ?? status.lifetimeTokens)} Token</strong>
      <span>${status.trainingCanEvolve ? AieyesI18n.t("可进化") : Number.isFinite(status.trainingTokensToNext) ? AieyesI18n.t("距下一阶段还差 {0}",compactTokens(status.trainingTokensToNext)) : ''}</span>
    </div>`;
    const fusion = lines.find(line => line.id === 'omegamon');
    const requirement = (met, text) => `<span class="digimon-requirement" data-met="${!!met}">${met ? '✓' : '○'} ${esc(text)}</span>`;
    const fusionRequirements = [
      requirement(lines.find(line => line.id === 'agumon')?.reachedMega, AieyesI18n.t("亚古兽究极体")),
      requirement(lines.find(line => line.id === 'gabumon')?.reachedMega, AieyesI18n.t("加布兽究极体")),
    ].join('');
    // Unlocking another regular line requires every started non-fusion line, not the displayed skin.
    const regularRequirements = lines.filter(line => line.id !== 'omegamon' && ['inProgress', 'completed'].includes(line.state)).map(line => {
      const name = localized(line.nameEn, line.name);
      const mega = line.megaStage || 5;
      const stage = line.evolvedStage ?? (line.id === status.lineId ? status.evolvedStageIndex : null);
      const reached = line.reachedMega ?? (stage != null && stage >= mega);
      const progress = reached ? mega : stage;
      return requirement(reached, progress == null ? AieyesI18n.t("{0}达究极体", name) : AieyesI18n.t("{0}达究极体 ({1}/{2})", name, progress, mega));
    }).join('');
    const lineSwitchHTML = status.enabled && lines.length > 1
      ? `<div class="setting-item">
          <div class="pet-line-selection">
            <span id="digimon-line-heading">${lineHeading}</span>
            <div class="digimon-line-pills" role="group" aria-labelledby="digimon-line-heading">${lines.map((line) => {
              const active = line.id === status.lineId;
              const label = (active || line.id === target) && line.state === 'inProgress' ? '' : lineStateLabels[line.state];
              const displayBadge = active ? `<span class="digimon-line-badge">${esc(AieyesI18n.t("👁 展示中"))}</span>` : '';
              const trainingBadge = line.id === target ? `<span class="digimon-line-badge">${esc(AieyesI18n.t("⚡ 吸收 Token"))}</span>` : '';
              const requirements = line.state !== 'locked' ? '' : line.id === 'omegamon' ? fusionRequirements : regularRequirements;
              return `<button type="button" class="digimon-auto-btn" data-digimon-line="${esc(line.id)}" data-line-state="${esc(line.state)}" data-active="${active}" ${line.state === 'available' ? '' : `aria-pressed="${active}"`} ${busy || line.state === 'locked' ? 'disabled' : ''}><img width="60" height="60" src="rookie-${esc(line.id)}.png" alt=""><span>${esc(AieyesI18n.t("{0}进化路线", localized(line.nameEn, line.name)))}</span>${label ? `<span class="muted tiny">${esc(label)}</span>` : ''}${displayBadge}${trainingBadge}${requirements}</button>`;
            }).join('')}</div>
            ${fusion ? `<div class="muted tiny">${esc(localized(fusion.descriptionEn, fusion.description))}</div>` : ''}
          </div>
        </div>`
      : '';

    const evolveBannerHTML = canEvolve
      ? `<div class="digimon-evolve-banner">
          <div>
            <strong>${targetName ? AieyesI18n.t("已达到进化条件：可进化为 {0}", targetName) : AieyesI18n.t("已达到进化条件")}</strong>
            ${overflow > 0 ? `<div class="muted tiny">${AieyesI18n.t("进化前多消耗的 {0} Token 将自动计入下一阶段进度", compactTokens(overflow))}</div>` : ''}
          </div>
          <button type="button" class="primary" id="digimon-evolve-now" ${busy ? 'disabled' : ''}>${AieyesI18n.t("立即进化")}</button>
        </div>`
      : '';

    const devControlsHTML = devMode && status.enabled
      ? `<div class="digimon-dev-bar">
          <div class="digimon-dev-head">
            <span class="digimon-level-chip">DEV</span>
            <strong>${AieyesI18n.t("开发调试 · 进化与弹窗")}</strong>
          </div>
          <div class="digimon-dev-actions">
            <button type="button" id="digimon-dev-prompt" class="digimon-auto-btn" ${busy ? 'disabled' : ''}>${status.devEvolvePrompt ? AieyesI18n.t("取消可进化提示") : AieyesI18n.t("模拟可进化提示")}</button>
            <button type="button" id="digimon-dev-evolve" class="digimon-auto-btn" ${busy ? 'disabled' : ''}>${AieyesI18n.t("测试进化动画")}</button>
            <button type="button" id="digimon-dev-intro" class="digimon-auto-btn" ${busy ? 'disabled' : ''}>${AieyesI18n.t("预览更新介绍弹窗")}</button>
          </div>
        </div>`
      : '';

    const ladderHTML = stages.map((stage) => {
      const locked = !stage.unlocked && !devMode;
      const name = locked ? '???' : localized(stage.nameEn, stage.name);
      const level = localized(stage.levelEn, stage.level);
      const threshold = Number(stage.threshold) === 0 ? '0' : compactTokens(stage.threshold);
      const isPreview = previewStage === stage.index;
      return `<button type="button" class="digimon-stage-pill" data-digimon-stage="${stage.index}" data-unlocked="${!!stage.unlocked}" data-active="${!!stage.active}" data-preview="${isPreview}" aria-pressed="${!!stage.active}" ${locked || busy || !status.enabled ? 'disabled' : ''}>
        <span class="digimon-stage-level">${locked ? '🔒 ' : ''}${esc(level)}${!stage.unlocked && devMode ? ' · DEV' : ''}</span>
        <strong>${esc(name)}</strong>
        <small>${esc(threshold)}</small>
      </button>`;
    }).join('');

    details.innerHTML = `
      ${lineSwitchHTML ? `<div class="digimon-pair"><div><strong>${AieyesI18n.t("桌面外观")} · ${esc(stageName)}</strong>${lineSwitchHTML}</div>
        ${trainingHTML}</div>` : candidates.length > 1 ? trainingHTML : ''}
      ${status.enabled ? `<div class="setting-item"><div class="setting-row"><label class="quota-confirm"><input type="checkbox" role="switch" id="digimon-always-progress" ${status.alwaysShowProgress ? 'checked' : ''} ${busy ? 'disabled' : ''}>${AieyesI18n.t("常态显示进化进度")}</label></div></div>` : ''}
      ${evolveBannerHTML}
      <div class="digimon-progress-card">
        <div class="between">
          <div>
            <span class="digimon-level-chip">${esc(stageLevel)}</span>
            <strong>${esc(stageName)}</strong>
            ${previewStage != null ? `<span class="digimon-preview-chip">${AieyesI18n.t("预览中")}</span>` : ''}
          </div>
          <strong class="digimon-pct">${esc(pct)}</strong>
        </div>
        <div class="digimon-bar"><span style="width:${Math.round(Math.max(0, Math.min(1, Number(status.progress) || 0)) * 100)}%"></span></div>
        <div class="between muted tiny">
          <span>${AieyesI18n.t("累计 Token：{0}", compactTokens(status.lifetimeTokens))}</span>
          <span>${esc(remLine)}</span>
        </div>
        <div class="digimon-skills-row tiny">
          <span>${AieyesI18n.t("工作中")}：<strong>${esc(workingSkill)}</strong></span>
          <span>${AieyesI18n.t("执行工具")}：<strong>${esc(toolSkill)}</strong></span>
          ${thinkingSkill ? `<span>${AieyesI18n.t("思考中")}：<strong>${esc(thinkingSkill)}</strong></span>` : ''}
        </div>
      </div>
      <div class="digimon-ladder-head between">
        <span class="muted tiny">${devMode ? AieyesI18n.t("全部阶段（开发调试，点击可预览任意数码兽）") : AieyesI18n.t("进化里程碑（已解锁 {0}/{1}，点击已解锁项切换外观）", unlockedStages.length.toLocaleString(AieyesI18n.locale), stages.length.toLocaleString(AieyesI18n.locale))}</span>
        ${previewStage != null ? `<button type="button" id="digimon-clear-preview" class="digimon-auto-btn" ${busy ? 'disabled' : ''}>${AieyesI18n.t("恢复自动进化")}</button>` : ''}
      </div>
      <div class="digimon-stage-grid">${ladderHTML}</div>
      ${devControlsHTML}
    `;

    const training = details.querySelector('#digimon-training');
    if (training) training.onchange = () => void configure({ trainingLineId: training.value });
    const alwaysToggle = details.querySelector('#digimon-always-progress');
    if (alwaysToggle) {
      alwaysToggle.onchange = () => void configure({ alwaysShowProgress: alwaysToggle.checked });
    }
    const evolveNowBtn = details.querySelector('#digimon-evolve-now');
    if (evolveNowBtn) {
      evolveNowBtn.onclick = () => void evolve(false);
    }
    const devPromptBtn = details.querySelector('#digimon-dev-prompt');
    if (devPromptBtn) {
      devPromptBtn.onclick = () => void configure({ devEvolvePrompt: !status?.devEvolvePrompt });
    }
    const devEvolveBtn = details.querySelector('#digimon-dev-evolve');
    if (devEvolveBtn) {
      devEvolveBtn.onclick = () => void evolve(true);
    }
    const devIntroBtn = details.querySelector('#digimon-dev-intro');
    if (devIntroBtn) {
      devIntroBtn.onclick = () => {
        window.__TAURI__?.core?.invoke('desktop_action', { action: 'digimon-intro-preview' }).catch(() => {});
      };
    }
    const clearBtn = details.querySelector('#digimon-clear-preview');
    if (clearBtn) {
      clearBtn.onclick = () => void configure({ previewStage: null });
    }
    for (const btn of details.querySelectorAll('[data-digimon-line]')) {
      btn.onclick = () => {
        const nextLine = btn.dataset.digimonLine;
        if (!nextLine || nextLine === status?.lineId) return;
        void configure(btn.dataset.lineState === 'available' ? { startLineId: nextLine } : { lineId: nextLine });
      };
    }
    for (const btn of details.querySelectorAll('[data-digimon-stage]')) {
      btn.onclick = () => {
        if (btn.disabled || (!devMode && btn.dataset.unlocked !== 'true')) return;
        const index = Number(btn.dataset.digimonStage);
        if (!Number.isInteger(index)) return;
        const naturalIndex = Number(status?.naturalStageIndex ?? 0);
        const nextPreview = (previewStage === index || index === naturalIndex) ? null : index;
        void configure({ previewStage: nextPreview });
      };
    }
  }

  async function refresh() {
    if (typeof api !== 'function') return;
    try {
      const next = await api('pets.digimon.status');
      if (next && typeof next === 'object') {
        status = next;
        error = '';
      }
    } catch (err) {
      error = String(err?.message ?? err);
    }
    render();
  }

  async function configure(params) {
    if (busy || typeof api !== 'function') return;
    busy = true; error = ''; render();
    try {
      const result = await api('pets.digimon.configure', params);
      if (result?.digimon) status = result.digimon;
      if (window.__TAURI__?.core?.invoke) {
        const info = await window.__TAURI__.core.invoke('desktop_info').catch(() => null);
        if (info?.digimon) status = info.digimon;
      }
      if ('enabled' in params) void window.AieyesPetLibrary?.refresh?.(true);
    } catch (err) {
      error = String(err?.message ?? err);
    } finally {
      busy = false;
      render();
    }
  }

  async function evolve(devSimulate = false) {
    if (busy || typeof api !== 'function') return;
    busy = true; error = ''; render();
    try {
      const result = await api('pets.digimon.evolve', devSimulate ? { devSimulate: true } : {});
      if (result?.digimon) status = result.digimon;
      if (window.__TAURI__?.core?.invoke) {
        const info = await window.__TAURI__.core.invoke('desktop_info').catch(() => null);
        if (info?.digimon) status = info.digimon;
      }
    } catch (err) {
      error = String(err?.message ?? err);
    } finally {
      busy = false;
      render();
    }
  }

  function update(next) {
    if (next && typeof next === 'object' && 'enabled' in next) {
      status = next;
      render();
    }
  }

  function bind() {
    root = document.querySelector('#digimon-settings');
    if (!root) return;
    browsingLibrary = false;
    for (const button of root.querySelectorAll('.pet-modes button')) {
      button.onclick = () => {
        const enabled = button.id === 'digimon-enabled';
        browsingLibrary = false;
        if (enabled === status?.enabled) render();
        else void configure({ enabled });
      };
    }
    render();
    void refresh();
  }

  function browseLibrary(browse) {
    browsingLibrary = browse;
    render();
  }
  return { html, bind, update, refresh, browseLibrary, get busy() { return busy; } };
})();
