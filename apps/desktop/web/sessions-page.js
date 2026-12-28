/* Sessions detail page: what is running now and what ended recently, drawn from the
   desktop:status snapshot that also fills the overview strip. Lifecycle metadata only —
   prompts, tool arguments and replies are never read or shown. */
(() => {
  const storeKey = 'aieyes.sessions.provider',phaseKey = 'aieyes.sessions.phase';
  let selection = 'all',phase = 'all',root = null,tickTimer = 0;
  try {selection = localStorage.getItem(storeKey) || 'all';phase = localStorage.getItem(phaseKey) || 'all';} catch (_) {}
  if (!['all', 'waiting', 'running', 'ended'].includes(phase)) phase = 'all';
  const escape = (value) => AieyesUI.escapeHTML(value);
  const providerName = (provider) => window.AieyesContract.providers[provider] ?? provider;
  const machineName = (id) => id === 'local' ? AieyesI18n.t("本机") : state.settings?.hosts?.find((h) => h.id === id)?.name || id;
  const project = (s) => {const name = String(s.workspace ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();return name || null;};
  const active = (phase) => AieyesSessions.active(phase);
  // Waiting sessions lead; the rest keep a stable order within a turn so rows do not jump every second.
  const rank = (phase) => phase === 'needsInput' ? 0 : phase === 'unknown' ? 2 : 1;
  const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  // "本轮 3m12s", or the last update time when no turn timing is known.
  const timing = (s, now) => {
    if (s.phase === 'needsInput' && AieyesSessions.waited(s, now) != null) return AieyesSessions.waitedText(s, now);
    const seconds = AieyesSessions.elapsed(s, now);
    if (seconds == null) return AieyesSessions.updatedText(s);
    const turn = AieyesI18n.t("本轮 {0}", AieyesSessions.elapsedText(seconds));
    return active(s.phase) ? turn : `${turn} · ${AieyesSessions.updatedTime(s)}`;
  };
  const patch = (element, html) => {if (element._html !== html) {element._html = html;element.innerHTML = html;}};
  function rowHTML(s, now) {
    // SSH sessions are information only: no local window owns them.
    const focusable = AieyesSessions.canFocus(s),focus = AieyesSessions.focusHelp(s),identity = AieyesSessions.identity(s);
    const sessionTitle = AieyesSessions.title(s),proj = project(s);
    const ticking = (AieyesSessions.elapsed(s, now) != null && !(s.turnEndedAt > 0) && active(s.phase)) || s.phase === 'needsInput';
    return `<div class="live-row session-row" data-phase="${escape(s.phase)}"${focusable ? ' data-focusable' : ''}><span class="phase-mark" data-phase="${escape(s.phase)}" aria-hidden="true">${uiIcon(AieyesSessions.phaseKey(s.phase))}</span><div class="session-info"><strong title="${escape(AieyesSessions.displayHelp(s))}" data-user-text>${escape(sessionTitle ?? proj ?? providerName(s.provider))}</strong><small>${escape(providerName(s.provider))} · <span data-user-text>${escape(AieyesUI.machineLabel(s, machineName(s.machineId)))}</span>${sessionTitle && proj ? ` · <span title="${escape(s.workspace ?? '')}" data-user-text>${escape(proj)}</span>` : ''}${identity ? ` · <span title="${escape(s.nativeSession)}" data-user-text>#${escape(identity)}</span>` : ''}</small>${AieyesSessions.usageHTML(s)}</div><div class="session-state"><span class="session-phase-label" data-phase="${escape(s.phase)}">${escape(AieyesSessions.phaseLabel(s.phase))}</span><small class="session-timing${s.phase === 'needsInput' ? ' session-waiting' : ''}" data-session-timing="${escape(s.id)}"${ticking ? ' data-ticking' : ''}></small></div>${focusable ? `<button type="button" class="session-focus" data-focus-session="${escape(s.id)}" title="${escape(focus)}" aria-label="${escape(focus)}"><span class="session-focus-label">${escape(AieyesSessions.focusLabel(s))}</span>${uiIcon('expand')}</button>` : AieyesSessions.sshHTML(s)}</div>`;
  }
  // The shell only changes when headings, counts or source messages change.
  // Keep row nodes and their keyboard focus across unrelated status updates.
  let rowCache = new Map();
  const listHTML = (key, title, rows, empty) => `<section class="card session-list" data-session-list="${key}"><h2 tabindex="-1">${escape(title)}${rows.length ? `<span class="count">${AieyesSessions.exact(rows.length)}</span>` : ''}</h2>${rows.length ? '' : `<p class="muted">${escape(empty)}</p>`}</section>`;
  function updateRows(body, running, ended, now) {
    const next = new Map(),locale = AieyesI18n.locale,clock = AieyesI18n.clock.hourCycle;
    for (const [key, rows] of [['running', running], ['ended', ended]]) {
      const list = body.querySelector(`[data-session-list="${key}"]`);
      if (!list || !rows.length) continue;
      let cursor = list.firstElementChild.nextElementSibling;
      for (const session of rows) {
        const signature = JSON.stringify([session, locale, clock, AieyesUI.machineLabel(session, machineName(session.machineId))]);
        let cached = rowCache.get(session.id);
        if (cached?.signature !== signature) {
          const template = document.createElement('template');
          template.innerHTML = rowHTML(session, now);
          const node = template.content.firstElementChild;
          node.querySelector('[data-session-timing]').textContent = timing(session, now);
          if (cached?.node === cursor) cursor = cursor.nextElementSibling;
          cached?.node.remove();
          cached = { node, signature };
        }
        next.set(session.id, cached);
        if (cached.node !== cursor) list.insertBefore(cached.node, cursor);
        else cursor = cursor.nextElementSibling;
      }
    }
    for (const [id, cached] of rowCache) if (!next.has(id)) cached.node.remove();
    rowCache = next;
  }
  function fillTimings(now = Date.now()) {
    for (const el of root?.querySelectorAll('[data-session-timing][data-ticking]') ?? []) {
      const s = AieyesSessions.session(el.dataset.sessionTiming),text = s ? timing(s, now) : '';
      if (el.textContent !== text) el.textContent = text;
    }
  }
  // A one-second timer runs only while a rendered turn is still counting.
  function tick() {
    tickTimer = 0;
    if (state.page !== 'sessions' || !root?.isConnected) return;
    if (!document.hidden) fillTimings();
    scheduleTick();
  }
  const scheduleTick = () => {if (!tickTimer && root?.querySelector('[data-ticking]')) tickTimer = setTimeout(tick, 1000);};
  function render() {
    const content = document.querySelector('#content');if (!content) return;
    if (!root?.isConnected) {
      root = document.createElement('div');root.className = 'session-page';
      root.innerHTML = '<div class="session-toolbar" data-session-filters hidden></div><div data-session-body></div>';
      content.replaceChildren(root);
      root.firstElementChild.onclick = (event) => {
        const provider = event.target.closest('[data-session-provider]'),phaseButton = event.target.closest('[data-session-phase]');
        if (provider) {selection = provider.dataset.sessionProvider;try {localStorage.setItem(storeKey, selection);} catch (_) {}provider.closest('details')?.removeAttribute('open');update();root.querySelector('.session-agent-menu > summary')?.focus({ preventScroll: true });}
        else if (phaseButton) {phase = phaseButton.dataset.sessionPhase;try {localStorage.setItem(phaseKey, phase);} catch (_) {}update();root.querySelector(`[data-session-phase="${CSS.escape(phase)}"]`)?.focus({ preventScroll: true });}
      };
      root.lastElementChild.onclick = (event) => {if (event.target.closest('[data-session-connect]')) void openSettings({ category: 'integrations' });};
    }
    update();
    window.AieyesMotion?.didRender('sessions');
  }
  function update() {
    if (state.page !== 'sessions' || !root?.isConnected) return;
    const info = AieyesSessions.snapshot() ?? {},now = Date.now();
    const sessions = (info.sessions ?? []).filter((s) => s.phase !== 'idle');
    const providers = [...new Set(sessions.map((s) => AieyesUI.agentProvider(s.provider)))].sort();
    // A remembered filter for an agent with no sessions right now falls back to everything.
    const chosen = providers.length > 1 && providers.includes(selection) ? selection : 'all';
    const matches = (provider) => chosen === 'all' || AieyesUI.sameAgent(provider, chosen);
    const visible = sessions.filter((s) => matches(s.provider));
    const running = visible.filter((s) => active(s.phase) || s.phase === 'unknown').sort((a, b) => rank(a.phase) - rank(b.phase) || (b.turnStartedAt ?? 0) - (a.turnStartedAt ?? 0) || byId(a, b));
    const ended = visible.filter((s) => !active(s.phase) && s.phase !== 'unknown').sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || byId(a, b));
    const sources = info.sources ?? [];
    const failures = sources.filter((s) => s.state !== 'healthy' && matches(s.provider));
    const processes = [...new Map(sources.filter((s) => typeof s.processRunning === 'boolean' && matches(s.provider)).map((s) => [s.provider + ':' + s.machineId, s])).values()];
    // Source issues already have their own messages, even if the provider filter hides them.
    const readFailed = info.unavailable && sources.every((s) => s.state === 'healthy');
    const waiting = running.filter((s) => s.phase === 'needsInput'),working = running.filter((s) => s.phase !== 'needsInput');
    const shown = { all: [running, ended], waiting: [waiting, []], running: [working, []], ended: [[], ended] }[phase];
    const filters = root.querySelector('[data-session-filters]');
    const segment = (key, label, count) => `<button type="button" data-session-phase="${key}" aria-pressed="${phase === key}" tabindex="${phase === key ? 0 : -1}">${escape(label)}<b${key === 'waiting' && count ? ' data-attention' : ''}>${AieyesSessions.exact(count)}</b></button>`;
    const agentLabel = chosen === 'all' ? AieyesI18n.t("全部 Agent") : providerName(chosen);
    const agentItem = (key, label) => `<button type="button" role="menuitemradio" data-session-provider="${escape(key)}" aria-checked="${chosen === key}">${escape(label)}</button>`;
    filters.hidden = !sessions.length;
    patch(filters, !sessions.length ? '' : `<div class="segmented session-phase-switch" role="group" aria-label="${escape(AieyesI18n.t("会话"))}">${segment('all', AieyesI18n.t("全部"), visible.length)}${segment('waiting', AieyesI18n.t("等待输入"), waiting.length)}${segment('running', AieyesI18n.t("进行中"), working.length)}${segment('ended', AieyesI18n.t("最近结束"), ended.length)}</div>${providers.length > 1 ? `<details class="quota-sort-menu session-agent-menu" data-menu><summary aria-label="${escape(AieyesI18n.t("选择 Agent"))}">${escape(agentLabel)}${uiIcon('down')}</summary><div class="theme-menu-body">${agentItem('all', AieyesI18n.t("全部 Agent"))}${providers.map((key) => agentItem(key, providerName(key))).join('')}</div></details>` : ''}`);
    let body = readFailed ? `<div class="card session-unavailable" role="status">${uiIcon('warning')}<span>${AieyesI18n.t("会话读取失败")}</span></div>` : '';
    if (visible.length) {
      if (phase !== 'ended') body += listHTML('running', AieyesI18n.t("当前会话"), shown[0], phase === 'waiting' ? AieyesI18n.t("没有等待输入的会话") : AieyesI18n.t("当前没有会话"), now);
      if (phase === 'all' || phase === 'ended') body += listHTML('ended', AieyesI18n.t("最近结束"), shown[1], AieyesI18n.t("暂无最近结束的会话"), now);
    } else if (!readFailed && !failures.length && !processes.length) {
      body = `<div class="card">${AieyesUI.emptyStateHTML({ icon: 'terminal', title: AieyesI18n.t("暂无会话动态"), message: AieyesI18n.t("在终端或 IDE 中启动 Agent 后，会话会显示在这里"), action: state.settings?.sources?.length ? '' : `<button type="button" class="primary" data-session-connect>${AieyesI18n.t("接入账户")}</button>` })}</div>`;
    }
    if (processes.length) body += `<section class="card session-list" data-session-list="processes"><h2>${AieyesI18n.t("IDE 运行状态")}</h2>${processes.map((s) => `<div class="live-row" data-process-provider="${escape(s.provider)}" data-process-running="${s.processRunning}"><span class="phase-mark" aria-hidden="true">${uiIcon('computer')}</span><div><strong>${escape(providerName(s.provider))} · <span data-user-text>${escape(machineName(s.machineId))}</span></strong><small>${AieyesI18n.t("此 IDE 对话存储已加密，仅监测运行状态（不代表连接异常）")}</small></div><span class="muted">${AieyesI18n.t(s.processRunning ? "IDE 正在运行" : "IDE 未运行")}</span></div>`).join('')}</section>`;
    if (failures.length) body += `<section class="card session-list session-failures" data-session-list="failures"><h2>${AieyesI18n.t("{0} 个来源异常", AieyesSessions.exact(failures.length))}</h2>${failures.map((s) => `<p class="session-failure">${uiIcon('warning')}<span>${escape(providerName(s.provider))} · <span data-user-text>${escape(machineName(s.machineId))}</span>: ${escape(AieyesI18n.message(s.error) || AieyesI18n.t("正在连接"))}</span></p>`).join('')}</section>`;
    const container = root.querySelector('[data-session-body]'),focused = document.activeElement;
    const attr = focused?.hasAttribute('data-usage-session') ? 'data-usage-session' : 'data-focus-session';
    const id = container.contains(focused) ? focused.getAttribute(attr) : null;
    const index = id ? [...container.querySelectorAll(`[${attr}]`)].indexOf(focused) : -1;
    patch(container, body);
    updateRows(container, shown?.[0] ?? running, shown?.[1] ?? ended, now);
    if (id && document.activeElement !== focused) {
      const buttons = container.querySelectorAll(`[${attr}]`);
      const target = rowCache.get(id)?.node.querySelector(`[${attr}]`) ?? buttons[Math.min(index, buttons.length - 1)] ?? container.querySelector('h2') ?? container;
      if (target === container || target.matches('h2')) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
    scheduleTick();
  }
  window.AieyesSessionsPage = { render, update };
})();
