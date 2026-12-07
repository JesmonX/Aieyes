/* Standalone post-update popup window introducing the evolving Digimon desktop pet. */
(() => {
  const root = document.querySelector('#digimon-intro-root');
  if (!root) return;
  const params = new URLSearchParams(location.search);
  const isPreview = params.get('preview') === '1';
  const esc = (v) => (window.AieyesUI ? window.AieyesUI.escapeHTML(v ?? '') : String(v ?? ''));
  const SHOWCASE = [
    { id: 'botamon', name: '黑球兽', nameEn: 'Botamon', level: '幼年期Ⅰ', levelEn: 'Baby I', accent: '#F5B82E' },
    { id: 'koromon', name: '滚球兽', nameEn: 'Koromon', level: '幼年期Ⅱ', levelEn: 'Baby II', accent: '#F472B6' },
    { id: 'agumon', name: '亚古兽', nameEn: 'Agumon', level: '成长期', levelEn: 'Rookie', accent: '#F59E0B' },
    { id: 'greymon', name: '暴龙兽', nameEn: 'Greymon', level: '成熟期', levelEn: 'Champion', accent: '#EA580C' },
    { id: 'metalgreymon', name: '机械暴龙兽', nameEn: 'MetalGreymon', level: '完全体', levelEn: 'Ultimate', accent: '#8B5CF6' },
    { id: 'wargreymon', name: '战斗暴龙兽', nameEn: 'WarGreymon', level: '究极体', levelEn: 'Mega', accent: '#EAB308' },
    { id: 'wargreymon-x', name: '战斗暴龙兽X', nameEn: 'WarGreymon X', level: '究极体·X', levelEn: 'Mega X', accent: '#0EA5E9' },
  ];

  let status = null;
  let busy = false;
  let error = '';
  let dismissed = false;

  async function callCore(method, callParams = {}) {
    if (window.__TAURI__?.core?.invoke) {
      return window.__TAURI__.core.invoke('engine_call', { method, params: callParams });
    }
    if (typeof window.api === 'function') return window.api(method, callParams);
    throw new Error('Core unavailable');
  }

  async function markSeen() {
    if (isPreview || dismissed) return;
    dismissed = true;
    try { await callCore('pets.digimon.configure', { introSeen: true }); } catch (_) {}
  }

  function closeWindow() {
    if (window.__TAURI__?.window?.getCurrentWindow) {
      window.__TAURI__.window.getCurrentWindow().close().catch(() => window.close());
    } else {
      window.close();
    }
  }

  function render() {
    const en = AieyesI18n.locale === 'en';
    const enabled = !!status?.enabled;
    document.title = AieyesI18n.t("数码兽桌宠");
    const strip = SHOWCASE.map((s, idx) => {
      const name = en ? s.nameEn : s.name;
      const level = en ? s.levelEn : s.level;
      return `<div class="digimon-intro-stage" style="--stage-accent:${s.accent}">
        <div class="digimon-intro-thumb"><canvas width="56" height="60" data-intro-stage="${s.id}" aria-label="${esc(name)}"></canvas></div>
        <strong>${esc(name)}</strong>
        <small>${esc(level)}</small>
      </div>${idx < SHOWCASE.length - 1 ? '<span class="digimon-intro-arrow" aria-hidden="true">›</span>' : ''}`;
    }).join('');

    const actions = enabled
      ? `<button type="button" id="intro-settings" ${busy ? 'disabled' : ''}>${AieyesI18n.t("前往桌宠设置")}</button>
         <button type="button" class="primary" id="intro-done" ${busy ? 'disabled' : ''}>${AieyesI18n.t("开始使用")}</button>`
      : `<button type="button" id="intro-skip" ${busy ? 'disabled' : ''}>${AieyesI18n.t("暂不切换")}</button>
         <button type="button" class="primary" id="intro-enable" ${busy ? 'disabled' : ''}>${busy ? AieyesI18n.t("切换中…") : AieyesI18n.t("立即切换为数码兽")}</button>`;

    root.innerHTML = `
      <header class="digimon-intro-head">
        <div class="digimon-intro-badges">
          <span class="digimon-level-chip">${AieyesI18n.t("全新桌宠")}</span>
          ${isPreview ? '<span class="digimon-preview-chip">DEV</span>' : ''}
        </div>
        <h1>${AieyesI18n.t("数码兽进化桌宠登场")}</h1>
        <p class="muted">${AieyesI18n.t("伴随你的 AI 编程 Token 消耗一路成长，从幼年期Ⅰ黑球兽逐步进化至究极体·X 战斗暴龙兽X。")}</p>
      </header>
      <section class="digimon-intro-strip" aria-label="${AieyesI18n.t("进化路线")}">${strip}</section>
      <ul class="digimon-intro-points">
        <li>
          <strong>${AieyesI18n.t("达到进化 Token 闪耀白光提示")}</strong>
          <p class="muted tiny">${AieyesI18n.t("累计消耗达到进化条件时，桌宠边缘将闪烁白光并在身旁提示可进化；点击进化即可观看变白塑形动画。")}</p>
        </li>
        <li>
          <strong>${AieyesI18n.t("未进化前的 Token 完整计入下阶段")}</strong>
          <p class="muted tiny">${AieyesI18n.t("即使暂缓进化，期间继续消耗的 Token 也会自动顺延计入下一进化阶段，不会浪费任何进度。")}</p>
        </li>
        <li>
          <strong>${AieyesI18n.t("工作状态联动招牌技能动作")}</strong>
          <p class="muted tiny">${AieyesI18n.t("AI 进行中、执行工具、思考中时自动释放小型火焰、超级火焰、千兆破坏炮、盖亚能量炮等招牌技能。")}</p>
        </li>
      </ul>
      ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
      <footer class="digimon-intro-foot">
        <span class="muted tiny">${enabled ? AieyesI18n.t("你已启用数码兽桌宠，可在设置中查看进化进度与已解锁形态。") : AieyesI18n.t("开启后随时可在「设置 › 通用 › 桌面显示」切回原桌宠。")}</span>
        <div class="digimon-intro-actions">${actions}</div>
      </footer>
    `;

    const enableBtn = root.querySelector('#intro-enable');
    if (enableBtn) {
      enableBtn.onclick = async () => {
        if (busy) return;
        busy = true; error = ''; render(); void paintThumbs();
        try {
          const payload = isPreview ? { enabled: true } : { enabled: true, introSeen: true };
          await callCore('pets.digimon.configure', payload);
          dismissed = true;
          closeWindow();
        } catch (err) {
          error = String(err?.message ?? err);
          busy = false;
          render();
          void paintThumbs();
        }
      };
    }
    const skipBtn = root.querySelector('#intro-skip');
    if (skipBtn) {
      skipBtn.onclick = async () => {
        await markSeen();
        closeWindow();
      };
    }
    const doneBtn = root.querySelector('#intro-done');
    if (doneBtn) {
      doneBtn.onclick = async () => {
        await markSeen();
        closeWindow();
      };
    }
    const settingsBtn = root.querySelector('#intro-settings');
    if (settingsBtn) {
      settingsBtn.onclick = async () => {
        await markSeen();
        try {
          await window.__TAURI__?.core?.invoke('desktop_action', {
            action: 'settings-target:' + JSON.stringify({ category: 'general', section: 'desktop' }),
          });
        } catch (_) {}
        closeWindow();
      };
    }
  }

  const loadedThumbs = new Map();
  async function paintThumbs() {
    for (const stage of SHOWCASE) {
      const canvas = root.querySelector(`canvas[data-intro-stage="${stage.id}"]`);
      if (!canvas) continue;
      let frame = loadedThumbs.get(stage.id);
      if (!frame) {
        try {
          const asset = await callCore('pets.digimon.asset', { lineId: 'agumon', stageId: stage.id });
          if (asset?.imageDataUrl) {
            const img = new Image();
            img.src = asset.imageDataUrl;
            await img.decode();
            const pet = asset.pet || {};
            const cw = Number(pet.cellWidth) || img.width;
            const ch = Number(pet.cellHeight) || img.height;
            const aw = (Number(pet.anchorWidth) > 0 && Number(pet.anchorWidth) <= cw) ? Number(pet.anchorWidth) : cw;
            const ah = (Number(pet.anchorHeight) > 0 && Number(pet.anchorHeight) <= ch) ? Number(pet.anchorHeight) : ch;
            const ax = Math.max(0, Math.min(cw - aw, Number(pet.anchorX) || 0));
            const ay = Math.max(0, Math.min(ch - ah, Number(pet.anchorY) || 0));
            frame = { img, ax, ay, aw, ah };
            loadedThumbs.set(stage.id, frame);
          }
        } catch (_) {}
      }
      if (frame) {
        const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
        const cssW = canvas.clientWidth || 56;
        const cssH = canvas.clientHeight || 60;
        const bw = Math.max(1, Math.round(cssW * dpr));
        const bh = Math.max(1, Math.round(cssH * dpr));
        if (canvas.width !== bw || canvas.height !== bh) {
          canvas.width = bw;
          canvas.height = bh;
        }
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, bw, bh);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        const pad = 4 * dpr;
        const scale = Math.min((bw - pad * 2) / frame.aw, (bh - pad * 2) / frame.ah);
        const dw = frame.aw * scale, dh = frame.ah * scale;
        ctx.drawImage(frame.img, frame.ax, frame.ay, frame.aw, frame.ah, (bw - dw) / 2, (bh - dh) / 2, dw, dh);
      }
    }
  }

  async function init() {
    try {
      const settings = await callCore('settings.get');
      if (settings?.appearance) {
        window.AieyesI18n?.apply?.(settings.appearance.language);
        window.AieyesTheme?.apply?.(settings.appearance);
      }
    } catch (_) {}
    try {
      status = await callCore('pets.digimon.status');
    } catch (_) {}
    render();
    void paintThumbs();
  }

  window.addEventListener('beforeunload', () => { void markSeen(); });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      void markSeen().then(closeWindow);
    }
  });
  void init();
})();
