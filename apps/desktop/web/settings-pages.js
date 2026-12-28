/* Settings pages beyond the built-in ones register their content here (panel, system,
   webhooks, …), and the search box above every settings page opens any of them. */
(() => {
  const pages = new Map();
  const escape = (value) => AieyesUI.escapeHTML(value);
  // The setting to point at once the next settings render has finished.
  let pendingTitle = null,pendingSection = null;
  const part = (key, name, settings) => pages.get(key)?.[name]?.(settings) ?? '';
  const panel = () => document.querySelector('#settings-panel');
  function mark(element) {
    if (!element) return;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (parent.matches('details:not([open])')) parent.open = true;
    }
    const control = [...element.querySelectorAll('input,button,summary,select,textarea')].find(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    control?.focus({ preventScroll: true });
    element.scrollIntoView({ block: element.offsetHeight > innerHeight / 2 ? 'start' : 'center', behavior: 'instant' });
    window.AieyesMotion?.highlight?.(element);
  }
  // Split headings and localized labels do not always contain the full search title.
  const targets = new Map([
    ["我的桌宠", '#pet-library'],
    ["导入桌宠", '#pet-import-form'],
    ["数码兽桌宠", '#digimon-settings'],
    ["服务器前台", '#field-serverForegroundRefreshSeconds'],
    ["服务器后台", '#field-serverRefreshSeconds'],
    ["网络代理", '#field-appMode'],
    ["会话提示音", '[name=needsInputSound]'],
    ["订阅额度重置提醒", '[name=unexpectedResetNotification]'],
    ["服务器告警", '[name=serverAlertsEnabled]'],
    ["本次更新", '[data-settings-section=release-notes]']
  ]);
  // A search hit lands on the row or card that carries the setting's label.
  function reveal() {
    const root = panel();if (!root) return;
    if (pendingSection) mark(root.querySelector(`[data-settings-section="${CSS.escape(pendingSection)}"]`));
    else if (pendingTitle) {
      const text = AieyesI18n.t(pendingTitle);
      const target = targets.get(pendingTitle);
      if (target === '#pet-library' || target === '#pet-import-form' || target === '#digimon-settings') {
        window.AieyesDigimonSettings?.browseLibrary(target !== '#digimon-settings');
      }
      const label = (target && root.querySelector(target)) || [...root.querySelectorAll('label,h2,h3,legend,button,summary')].find((el) => el.textContent.trim().startsWith(text));
      mark(label?.matches('form') ? label : label?.closest('.form-row,.setting-row,section,fieldset,.card') ?? label);
    }
    pendingTitle = pendingSection = null;
  }
  function results() {
    const input = document.querySelector('#settings-search'),list = document.querySelector('#settings-search-results');if (!input || !list) return [];
    const query = input.value.trim(),rows = AieyesSettingsIndex.search(query);
    list.hidden = !query;input.setAttribute('aria-expanded', String(Boolean(query)));
    document.querySelector('#content')?.toggleAttribute('data-settings-searching', Boolean(query));
    list.innerHTML = !query ? '' : rows.length ? rows.map((row, i) => `<button type="button" data-settings-result="${i}"><strong>${escape(AieyesI18n.t(row.title))}</strong><small>${escape(AieyesSettingsIndex.resultDetail(row))}</small></button>`).join('') : `<p class="muted" role="status">${AieyesI18n.t("没有匹配项")}</p>`;
    list.querySelectorAll('[data-settings-result]').forEach((button) => button.onclick = () => open(rows[Number(button.dataset.settingsResult)]));
    return rows;
  }
  function open(row) {
    if (!row) return;
    state.settingsSearch = '';pendingTitle = ['general', 'pets'].includes(row.category) ? row.title : null;
    void openSettings({ category: row.category, provider: row.provider, section: row.page ?? undefined }).then(reveal);
  }
  window.AieyesSettingsPages = {
    openResult: open,
    register(key, page) {pages.set(key, page);},
    has: (key) => !['panel', 'system', 'webhooks', 'channels'].includes(key) || pages.has(key),
    fields: (key, settings) => part(key, 'fields', settings),
    body: (key, settings) => part(key, 'body', settings),
    searchHTML: () => `<div class="settings-search" role="search"><input type="search" id="settings-search" autocomplete="off" spellcheck="false" aria-controls="settings-search-results" aria-expanded="false" aria-label="${AieyesI18n.t("搜索设置")}" placeholder="${AieyesI18n.t("搜索设置")}" value="${escape(state.settingsSearch ?? '')}"><div id="settings-search-results" class="settings-search-results" hidden></div></div>`,
    // Opens a settings section by its data-settings-section key after the page has rendered.
    focusSection(section) {pendingSection = section;reveal();},
    bind(category, page) {
      const input = document.querySelector('#settings-search');
      if (input) {
        const list = document.querySelector('#settings-search-results');
        list.onkeydown = event => {
          const button = event.target.closest('[data-settings-result]');
          if (!button) return;
          if (event.key === 'Escape') {
            event.preventDefault();event.stopPropagation();input.value = '';state.settingsSearch = '';results();input.focus();
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            (event.key === 'ArrowUp' ? button.previousElementSibling ?? input : button.nextElementSibling ?? button).focus();
          }
        };
        input.oninput = () => {state.settingsSearch = input.value;results();};
        input.onkeydown = (event) => {
          if (event.isComposing) return;
          if (event.key === 'Enter') {event.preventDefault();open(results()[0]);}
          else if (event.key === 'Escape' && input.value) {event.preventDefault();event.stopPropagation();input.value = '';state.settingsSearch = '';results();}
          else if (event.key === 'ArrowDown') {const first = document.querySelector('[data-settings-result]');if (first) {event.preventDefault();first.focus();}}
        };
        results();
      }
      if (category === 'general') pages.get(page)?.bind?.();
    }
  };
})();
