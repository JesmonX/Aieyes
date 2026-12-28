(() => {
  let current = null;
  let scalePending = null,scaleSaving = false,scaleTimer = null;
  const invoke = (name, args) => window.__TAURI__.core.invoke(name, args);
  const escape = (value) => window.AieyesUI.escapeHTML(value);
  let trayWarningDismissed = false;
  try {trayWarningDismissed = localStorage.getItem('aieyes.trayWarningDismissed') === '1';} catch {}
  function updateTrayWarning(info) {
    const existing = document.getElementById('tray-warning');
    if (trayWarningDismissed || info.trayAvailable !== false || info.effectiveMode !== 'pet') {existing?.remove();return;}
    if (existing) return;
    const banner = document.createElement('div');banner.id = 'tray-warning';banner.className = 'card between';
    banner.append(AieyesI18n.t("未检测到系统托盘，已使用桌宠作为入口。GNOME 用户可启用 AppIndicator 扩展。"));
    const close = document.createElement('button');close.type = 'button';close.textContent = AieyesI18n.t("知道了");
    close.onclick = () => {trayWarningDismissed = true;banner.remove();try {localStorage.setItem('aieyes.trayWarningDismissed','1');} catch {}};
    banner.append(close);document.querySelector('#content')?.before(banner);
  }
  function update(info) {
    current = info;
    if (info.platform === 'linux') updateTrayWarning(info);
    window.AieyesPetAnimation?.setUniform(info.petUniformTiming);
    if (info.digimon) window.AieyesDigimonSettings?.update(info.digimon);
    const timing = document.querySelector("#pet-uniform"); if(timing) timing.checked = !!info.petUniformTiming;
    const fullscreen = document.querySelector('#pet-hide-fullscreen');if (fullscreen) fullscreen.checked = info.petHideInFullscreen !== false;
    window.AieyesI18n?.setHourCycle(info.hourCycle);
    window.AieyesAgentSettings?.updateSession(info);
    document.body.dataset.platform = info.platform;
    document.documentElement.dataset.platform = info.platform;
    const titlebar = document.querySelector('#titlebar');
    if (titlebar) titlebar.hidden = info.platform !== 'windows';
    document.documentElement.dataset.material = info.materials?.main || info.material || 'opaque';
    document.documentElement.dataset.corners = info.windowCorners || 'round';
    window.AieyesTheme?.loadFonts?.();
    renderLiveSessions(info);
    const mode = document.querySelector('#desktop-mode');
    if (mode && document.activeElement !== mode) mode.value = info.mode;
    const scale = document.querySelector('#pet-scale');
    if (scale && document.activeElement !== scale && !scaleSaving && scalePending === null) showScale(info.petScale ?? 1);
    for (const surface of ['main', 'floating']) {
      const select = document.querySelector('#material-' + surface);
      if (select && document.activeElement !== select) select.value = info.materialPreferences?.[surface] || 'default';
      const actual = document.querySelector('#material-actual-' + surface);
      if (actual) actual.textContent = AieyesI18n.t("当前生效：{0}", ({mica:'Mica', acrylic:'Acrylic', blur:AieyesI18n.t("模糊"), opaque:AieyesI18n.t("不透明")})[info.materials?.[surface]] || AieyesI18n.t("未知"));
    }
    const effective = document.querySelector('#desktop-effective');
    if (effective) effective.textContent = effectiveText(info);
    const count = document.querySelector('#desktop-count');if (count) count.checked = !!info.showCount;
    showPanelWidth(info.panelWidth);
    showPetSpeed(info);
  }
  let speedSaving = false;
  function showPetSpeed(info) {
    const speed = info?.petPlaybackSpeed ?? (info?.digimon?.enabled ? 'twoThirds' : 'normal');
    for (const radio of document.querySelectorAll('[name=petPlaybackSpeed]')) {
      if (!speedSaving) radio.checked = radio.value === speed;
      radio.disabled = speedSaving || !!info?.petUniformTiming;
    }
  }
  function showPanelWidth(width = 'standard') {
    for (const button of document.querySelectorAll('[data-panel-width]')) {const on = button.dataset.panelWidth === width;button.setAttribute('aria-pressed', String(on));button.tabIndex = on ? 0 : -1;}
  }
  function effectiveText(info) {
    return AieyesI18n.message(info.reason) || AieyesI18n.t("当前使用{0}。", info.effectiveMode === 'pet' ? AieyesI18n.t("桌面宠物") : AieyesI18n.t("系统状态栏"));
  }
  function showScale(value) {
    const slider = document.querySelector('#pet-scale'),output = document.querySelector('#pet-scale-value'),reset = document.querySelector('#reset-pet-scale');
    if (slider) slider.value = String(value);
    if (output) output.textContent = Math.round(value * 100) + '%';
    if (reset) reset.disabled = value === 1;
  }
  async function saveScale() {
    if (scaleSaving || scalePending === null) return;
    scaleSaving = true;
    try {
      while (scalePending !== null) {
        const value = scalePending;scalePending = null;
        const info = await invoke('desktop_pet_scale', { scale: value });
        update(info);
      }
    } catch (error) {scalePending = null;showScale(current?.petScale ?? 1);notify(String(error), 'error');} finally
    {scaleSaving = false;}
  }
  function changeScale(value) {
    showScale(value);scalePending = value;clearTimeout(scaleTimer);scaleTimer = setTimeout(saveScale, 75);
  }
  async function navigate(page) {
    if (page === 'sampling') {await window.AieyesApp.ready;await loadDashboard();openSampling();return;}
    if (page.startsWith('settings-target:')) {try {await window.AieyesApp.openSettings(JSON.parse(page.slice(16)));} catch (error) {notify(String(error), 'error');}return;}
    if (page.startsWith("edit-account:")) {await window.AieyesApp.ready;await window.AieyesApp.openSettings({ accountKey: page.slice(13) });return;}
    if (page === 'add-source' || page === 'add-host' || page === 'add-quota') {
      await window.AieyesApp.openSetupInMain(page === 'add-host' ? 'hosts' : page === 'add-quota' ? 'quota' : 'sources');
      return;
    }
    if (page === 'settings' || page === 'prices') {await window.AieyesApp.openSettings(page === 'prices' ? { category: 'prices' } : { category: 'general' });return;}
    await window.AieyesApp.navigatePage(['analysis', 'servers', 'sessions'].includes(page) ? page : 'agent');
  }
  async function bindTitlebar(info) {
    if (info.platform !== 'windows') return;
    const titlebar = document.querySelector('#titlebar');
    titlebar.hidden = false;
    const native = window.__TAURI__.window.getCurrentWindow();
    const maximize = document.querySelector('#window-maximize');
    // Caption buttons are not Tab stops (Alt+Space, Win+arrows and Alt+F4 remain); the icon changes only with the state.
    async function updateMaximized() {
      const maximized = await native.isMaximized();
      if (document.documentElement.dataset.maximized === String(maximized)) return;
      document.documentElement.dataset.maximized = String(maximized);
      const label = maximized ? AieyesI18n.t("还原") : AieyesI18n.t("最大化");
      maximize.setAttribute('aria-label', label);maximize.title = label;
      maximize.innerHTML = maximized ? '<svg viewBox="0 0 16 16"><path d="M6 3h7v7M3 6h7v7H3Z"/></svg>' : '<svg viewBox="0 0 16 16"><rect x="3.5" y="3.5" width="9" height="9"/></svg>';
    }
    document.querySelector('#window-minimize').onclick = () => native.minimize().catch((e) => notify(String(e), 'error'));
    // Tauri's drag-region handler owns double-click maximize; onResized updates the icon.
    maximize.onclick = () => native.toggleMaximize().then(updateMaximized).catch((e) => notify(String(e), 'error'));
    document.querySelector('#window-close').onclick = async () => {if (window.AieyesAgentSettings && !(await window.AieyesAgentSettings.flush())) return;await native.close().catch((e) => notify(String(e), 'error'));};
    // On Windows 11 an invisible native target over this button answers the system's hit test, so Snap Layouts
    // open on hover (caption_hit.rs); the page no longer sees the mouse there and mirrors its hover and press.
    await window.__TAURI__.event.listen('desktop:caption', (event) => {maximize.classList.toggle('hover', !!event.payload?.hover);maximize.classList.toggle('pressed', !!event.payload?.pressed);});
    let resizeFrame = 0;
    await native.onResized(() => {if (!resizeFrame) resizeFrame = requestAnimationFrame(() => {resizeFrame = 0;updateMaximized().catch((e) => notify(String(e), 'error'));});});
    const active = () => {document.documentElement.dataset.windowActive = String(document.hasFocus());};
    window.addEventListener('focus', active);window.addEventListener('blur', active);active();
    await updateMaximized();
  }
  window.AieyesDesktop = {
    // Settings › Panel: the panel window width, a native preference applied on the next open.
    panelWidthHTML() {
      const width = current?.panelWidth ?? 'standard';
      return `<section class="card panel-width" data-settings-section="width"><h2>${AieyesI18n.t("面板宽度")}</h2><div class="segmented" role="group" aria-label="${AieyesI18n.t("面板宽度")}">${[['standard', AieyesI18n.t("标准")], ['compact', AieyesI18n.t("紧凑")]].map(([value, label]) => `<button type="button" data-panel-width="${value}" aria-pressed="${value === width}" tabindex="${value === width ? 0 : -1}">${label}</button>`).join('')}</div><p class="muted tiny">${AieyesI18n.t("紧凑宽度为 360，标准宽度为 450；屏幕放不下时面板自动收窄。")}</p></section>`;
    },
    bindPanelWidth() {
      const buttons = [...document.querySelectorAll('[data-panel-width]')];
      for (const button of buttons) button.onclick = async () => {
        if (button.getAttribute('aria-pressed') === 'true') return;
        buttons.forEach((el) => el.disabled = true);showPanelWidth(button.dataset.panelWidth);
        try {update(await invoke('desktop_panel_width', { width: button.dataset.panelWidth }));}
        catch (error) {showPanelWidth(current?.panelWidth);notify(String(error), 'error');}
        finally {buttons.forEach((el) => el.disabled = false);document.querySelector('[data-panel-width][aria-pressed=true]')?.focus({ preventScroll: true });}
      };
    },
    appearanceHTML() {
      return current?.platform === 'windows' ? ['main', 'floating'].map(surface => `<div class="form-row" data-field-size="choice"><label for="material-${surface}">${AieyesI18n.t(surface === 'main' ? "主窗口材质" : "悬浮面板材质")}</label><select id="material-${surface}">${[['default',AieyesI18n.t("默认")],['mica','Mica'],['acrylic','Acrylic'],['opaque',AieyesI18n.t("不透明")]].map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select><small class="material-actual" role="status" id="material-actual-${surface}"></small></div>`).join('') : '';
    },
    settingsHTML() {
      const countSetting = document.documentElement.dataset.platform === 'windows' ? '' : `<div class="setting-row"><label class="quota-confirm"><input type="checkbox" role="switch" id="desktop-count">${AieyesI18n.t("显示活跃会话数")}</label></div>`;
      return (countSetting ? `<div class="card">${countSetting}</div>` : '') + (window.AieyesOrbitInteraction?.settingsHTML() ?? '');
    },
    petSettingsHTML() {
      return `<div class="card"><div class="between"><h2>${AieyesI18n.t("桌面显示")}</h2>${helpHTML(AieyesI18n.t("桌面显示"), AieyesI18n.t("单击打开面板，悬停查看状态，拖动松手后贴边。隐藏后可从托盘菜单恢复。"))}</div><div class="form-row" data-field-size="choice"><label for="desktop-mode">${AieyesI18n.t("显示方式")}</label><select id="desktop-mode"><option value="pet">${AieyesI18n.t("桌面宠物")}</option><option value="tray">${AieyesI18n.t("系统状态栏 / 托盘")}</option></select></div><div class="form-row pet-scale-control" data-settings-section="pet-scale"><label for="pet-scale">${AieyesI18n.t("桌宠缩放")}</label><div class="pet-scale-fields"><input id="pet-scale" type="range" min="0.5" max="2" step="0.05" value="1"><output id="pet-scale-value" for="pet-scale">100%</output><button type="button" id="reset-pet-scale">${AieyesI18n.t("恢复 100%")}</button></div></div>
        ${current?.platform === 'windows' ? `<div class="setting-row"><label class="quota-confirm"><input type="checkbox" role="switch" id="pet-hide-fullscreen">${AieyesI18n.t("全屏时隐藏")}</label></div>` : ''}
        <div class="form-row" data-field-size="visual" data-settings-section="pet-speed">
          <span class="form-row-label" id="pet-speed-label">${AieyesI18n.t("桌宠动画速度")}</span>
          <div class="choice-segmented" role="radiogroup" aria-labelledby="pet-speed-label">
            <label><input type="radio" name="petPlaybackSpeed" value="normal">1×</label>
            <label><input type="radio" name="petPlaybackSpeed" value="twoThirds">2/3×</label>
            <label><input type="radio" name="petPlaybackSpeed" value="half">0.5×</label>
          </div>
        </div>
        <div class="setting-item"><p class="muted tiny" id="desktop-effective">${escape(current ? effectiveText(current) : AieyesI18n.t("正在检测桌面…"))}</p></div><details class="settings-details"><summary>${AieyesI18n.t("调试")}</summary><label><input type="checkbox" id="pet-uniform">${AieyesI18n.t("匀速动画（调试）")}</label><p class="muted tiny">${AieyesI18n.t("所有动作每帧 100ms，用于检查停顿")}</p></details></div>`;
    },
    bindSettings() {
      window.AieyesDigimonSettings?.bind();
      window.AieyesPetLibrary?.bind();
      window.AieyesOrbitInteraction?.bindSettings();
      for (const surface of ['main', 'floating']) {
        const control = document.querySelector('#material-' + surface);
        if (!control) continue;
        control.value = current?.materialPreferences?.[surface] || 'default';
        control.onchange = async () => {
          const controls = ['main','floating'].map(key => document.querySelector('#material-' + key));
          controls.forEach(el => el.disabled = true);
          try {update(await invoke('desktop_materials', {main:controls[0].value, floating:controls[1].value}));}
          catch (error) {control.value = current?.materialPreferences?.[surface] || 'default';notify(String(error),'error');}
          finally {controls.forEach(el => el.disabled = false);}
        };
      }
      if (current) update(current);
      const timing = document.querySelector('#pet-uniform');
      const fullscreen = document.querySelector('#pet-hide-fullscreen');
      if (fullscreen) fullscreen.onchange = async () => {
        fullscreen.disabled = true;
        try {update(await invoke('desktop_pet_hide_in_fullscreen', {enabled: fullscreen.checked}));}
        catch (error) {fullscreen.checked = current?.petHideInFullscreen !== false;notify(String(error), 'error');}
        finally {fullscreen.disabled = false;}
      };
      if(timing) timing.onchange = async () => { timing.disabled=true; try { update(await invoke('desktop_pet_uniform_timing',{enabled:timing.checked})); } catch(error) { timing.checked=!!current?.petUniformTiming; notify(String(error),'error'); } finally { timing.disabled=false; } };
      const count = document.querySelector('#desktop-count');if (count) {count.checked = !!current?.showCount;count.onchange = async () => {count.disabled = true;try {await invoke('desktop_action', { action: 'toggle-count' });update(await invoke('desktop_info'));} catch (error) {count.checked = !!current?.showCount;notify(String(error), 'error');} finally {count.disabled = false;}};}
      const select = document.querySelector('#desktop-mode');
      if (!select) return;
      select.value = current?.mode || 'pet';
      const scale = document.querySelector('#pet-scale');showScale(current?.petScale ?? 1);
      scale.oninput = () => changeScale(Number(scale.value));
      scale.onchange = () => {clearTimeout(scaleTimer);void saveScale();};
      document.querySelector('#reset-pet-scale').onclick = () => {changeScale(1);clearTimeout(scaleTimer);void saveScale();};
      select.onchange = async () => {
        select.disabled = true;
        try {update(await invoke('desktop_mode', { mode: select.value }));}
        catch (error) {select.value = current?.mode || 'pet';notify(String(error), 'error');} finally
        {select.disabled = false;}
      };
      for (const radio of document.querySelectorAll('[name=petPlaybackSpeed]')) {
        radio.onchange = async () => {
          speedSaving = true;
          showPetSpeed(current);
          try {update(await invoke('desktop_pet_playback_speed', {speed: radio.value}));}
          catch (error) {notify(String(error), 'error');}
          finally {speedSaving = false;showPetSpeed(current);}
        };
      }
    }
  };
  async function boot() {
    if (!window.__TAURI__) return;
    // Windows: show the titlebar now and reveal the window once this laid-out shell has painted, not as an
    // empty backdrop before the IPC round trips below. The first call shows the window cloaked (a frame painted
    // while hidden is not reused); the second, after a frame painted in the shown window, puts it on screen.
    // The native side reveals it after timeouts otherwise.
    const titlebar = document.querySelector('#titlebar');
    if (titlebar && document.documentElement.dataset.platform === 'windows') {
      titlebar.hidden = false;
      const ready = (painted) => invoke('desktop_main_ready', { painted }).catch(() => {});
      // A hidden page gets animation frames slowly, so only one is awaited before showing the window.
      requestAnimationFrame(() => setTimeout(async () => {await ready(false);requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => ready(true))));}));
    }
    try {
      await window.__TAURI__.event.listen('desktop:quit-requested', async () => {
        if (document.querySelector('#editor')?.open) {await invoke('desktop_action', { action: 'settings' });notify(AieyesI18n.t("请先完成或放弃当前编辑，再退出应用"), 'error');return;}
        if (window.AieyesAgentSettings && !(await window.AieyesAgentSettings.flush())) return;
        if (settingsFormsDirty()) {await invoke('desktop_action', { action: 'settings' });confirmDestructive(AieyesI18n.t("退出前有未保存更改"), `<p>${AieyesI18n.t("通用配置或模型映射仍有草稿。可取消返回保存，或明确放弃后退出。")}</p>`, async () => {await invoke('desktop_action', { action: 'quit-confirmed' });}, AieyesI18n.t("放弃更改并退出"));} else await invoke('desktop_action', { action: 'quit-confirmed' });
      });
      await window.__TAURI__.event.listen('desktop:status', (event) => update(event.payload));
      await window.__TAURI__.event.listen('desktop:error', (event) => notify(String(event.payload), 'error'));
      await window.__TAURI__.event.listen('desktop:navigate', (event) => {
        navigate(event.payload).catch((e) => notify(String(e), 'error'));
      });
      await window.__TAURI__.event.listen('desktop:detail-view', async (event) => {
        await window.AieyesApp?.ready;
        const view = event.payload;
        const hasFilters = ['provider', 'sourceId', 'accountKey', 'model', 'days', 'dateRange', 'cost'].some((key) => Object.hasOwn(view, key));
        if (typeof view.focusAccount === 'string') {await window.AieyesApp.showAccount(view.focusAccount);return;}
        await window.AieyesApp.navigatePage(['analysis', 'servers', 'sessions'].includes(view.page) ? view.page : 'agent', hasFilters ? view : undefined);
      });
      const info = await invoke('desktop_info');
      update(info);
      await bindTitlebar(info);
      if (info.page !== 'agent') await navigate(info.page);
    } catch (error) {notify(String(error), 'error');}
  }
  boot();
})();
