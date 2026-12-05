/* Experimental Digimon evolution pet settings card (token-driven 6-stage Agumon line). */
window.AieyesDigimonSettings = (() => {
  const esc = (value) => (window.AieyesUI ? window.AieyesUI.escapeHTML(value ?? '') : String(value ?? ''));
  let status = null, busy = false, error = '', root = null;

  function compactTokens(value) {
    const abs = Math.max(0, Number(value) || 0);
    if (abs >= 1e9) { const s = abs / 1e9; return (s >= 10 ? s.toFixed(1) : s.toFixed(2)) + 'B'; }
    if (abs >= 1e6) { const s = abs / 1e6; return (s >= 100 ? s.toFixed(0) : s.toFixed(1)) + 'M'; }
    if (abs >= 1e3) return (abs / 1e3).toFixed(1) + 'K';
    return String(Math.round(abs));
  }

  function localized(enVal, zhVal) {
    return AieyesI18n.locale === 'en' ? (enVal || zhVal || '') : (zhVal || enVal || '');
  }

  function html() {
    return `<section class="digimon-settings" id="digimon-settings" data-settings-section="digimon">
      <div class="between">
        <div class="digimon-settings-heading">
          <h3>${AieyesI18n.t("数码兽桌宠")}</h3>
          <span class="digimon-beta-badge">${AieyesI18n.t("实验性")}</span>
        </div>
      </div>
      <p class="muted tiny">${AieyesI18n.t("从启用时起累计 Token 驱动进化（0 → 10B），工作中与执行工具时释放数码兽招牌技能。")}</p>
      <div class="setting-item">
        <div class="setting-row"><label class="quota-confirm"><input type="checkbox" role="switch" id="digimon-enabled">${AieyesI18n.t("启用数码兽桌宠（亚古兽进化系）")}</label></div>
      </div>
      <div id="digimon-details"></div>
      <p id="digimon-error" class="error" role="alert" hidden></p>
    </section>`;
  }

  function render() {
    if (!root?.isConnected) return;
    const toggle = root.querySelector('#digimon-enabled');
    if (toggle) {
      toggle.checked = !!status?.enabled;
      toggle.disabled = busy;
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
    const remLine = status.isMaxStage
      ? AieyesI18n.t("已达究极形态")
      : status.nextThreshold != null
        ? AieyesI18n.t("距下一阶段还差 {0}", compactTokens(status.tokensToNext))
        : '';
    const skills = status.skills || {};
    const workingBase = localized(skills.workingEn, skills.working);
    const workingAlt = localized(skills.workingAltEn, skills.workingAlt);
    const workingSkill = workingBase && workingAlt ? `${workingBase} / ${workingAlt}` : workingBase;
    const toolSkill = localized(skills.toolEn, skills.tool);
    const thinkingSkill = localized(skills.thinkingEn, skills.thinking);
    const stages = Array.isArray(status.stages) ? status.stages : [];
    const lines = Array.isArray(status.availableLines) ? status.availableLines : [];
    const devMode = !!status.devMode;
    const unlockedStages = stages.filter((stage) => stage && stage.unlocked);
    const visibleStages = devMode ? stages : unlockedStages;
    const previewStage = status.previewStage ?? null;
    const activeLine = lines.find((line) => line && line.id === status.lineId) || null;
    const lineDesc = activeLine ? localized(activeLine.descriptionEn, activeLine.description) : '';
    const lineSwitchHTML = status.enabled && lines.length > 1
      ? `<div class="setting-item"><div class="setting-row between"><span>${AieyesI18n.t("数码兽版本")}</span><div class="digimon-line-pills" role="group" aria-label="${AieyesI18n.t("数码兽版本")}">${lines.map((line) => `<button type="button" class="digimon-auto-btn" data-digimon-line="${esc(line.id)}" data-active="${line.id === status.lineId}" aria-pressed="${line.id === status.lineId}" ${busy ? 'disabled' : ''}>${esc(localized(line.nameEn, line.name))}</button>`).join('')}</div></div>${lineDesc ? `<p class="muted tiny">${esc(lineDesc)}</p>` : ''}</div>`
      : '';

    const ladderHTML = visibleStages.map((stage) => {
      const name = localized(stage.nameEn, stage.name);
      const level = localized(stage.levelEn, stage.level);
      const threshold = Number(stage.threshold) === 0 ? '0' : compactTokens(stage.threshold);
      const isPreview = previewStage === stage.index;
      return `<button type="button" class="digimon-stage-pill" data-digimon-stage="${stage.index}" data-unlocked="${!!stage.unlocked}" data-active="${!!stage.active}" data-preview="${isPreview}" aria-pressed="${!!stage.active}" ${busy || !status.enabled ? 'disabled' : ''}>
        <span class="digimon-stage-level">${esc(level)}${!stage.unlocked && devMode ? ' · DEV' : ''}</span>
        <strong>${esc(name)}</strong>
        <small>${esc(threshold)}</small>
      </button>`;
    }).join('');

    details.innerHTML = `
      ${lineSwitchHTML}
      ${status.enabled ? `<div class="setting-item"><div class="setting-row"><label class="quota-confirm"><input type="checkbox" role="switch" id="digimon-always-progress" ${status.alwaysShowProgress ? 'checked' : ''} ${busy ? 'disabled' : ''}>${AieyesI18n.t("右侧常态显示微弱进化进度条")}</label></div><p class="muted tiny">${AieyesI18n.t("常态保持极简弱化显示；鼠标悬停在桌宠上时展示完整进化进度与技能详情。")}</p></div>` : ''}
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
        <span class="muted tiny">${devMode ? AieyesI18n.t("全部阶段（开发调试，点击可预览任意数码兽）") : AieyesI18n.t("已解锁阶段（{0}/{1}，点击可切换外观）", unlockedStages.length, stages.length)}</span>
        ${previewStage != null ? `<button type="button" id="digimon-clear-preview" class="digimon-auto-btn" ${busy ? 'disabled' : ''}>${AieyesI18n.t("恢复自动进化")}</button>` : ''}
      </div>
      <div class="digimon-stage-grid">${ladderHTML}</div>
    `;

    const alwaysToggle = details.querySelector('#digimon-always-progress');
    if (alwaysToggle) {
      alwaysToggle.onchange = () => void configure({ alwaysShowProgress: alwaysToggle.checked });
    }
    const clearBtn = details.querySelector('#digimon-clear-preview');
    if (clearBtn) {
      clearBtn.onclick = () => void configure({ previewStage: null });
    }
    for (const btn of details.querySelectorAll('[data-digimon-line]')) {
      btn.onclick = () => {
        const nextLine = btn.dataset.digimonLine;
        if (!nextLine || nextLine === status?.lineId) return;
        void configure({ lineId: nextLine });
      };
    }
    for (const btn of details.querySelectorAll('[data-digimon-stage]')) {
      btn.onclick = () => {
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
    const toggle = root.querySelector('#digimon-enabled');
    if (toggle) {
      toggle.onchange = () => void configure({ enabled: toggle.checked });
    }
    render();
    void refresh();
  }

  return { html, bind, update, refresh };
})();
