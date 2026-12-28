/* Live session rows, shared by the details window and the floating panel so both
   surfaces stay identical. Fills the static #live-sessions markup of either page. */
(() => {
  // Labels are translated per render so a language switch also reaches the open rows.
  const phases = { idle: "空闲", needsInput: "等待输入", failed: "执行失败", working: "进行中", thinking: "思考中", tool: "执行工具", complete: "已完成", interrupted: "已中断", unknown: "状态待确认" };
  const phaseKey = (key) => Object.hasOwn(phases, key) ? key : 'unknown';
  const phaseLabel = (key) => AieyesI18n.t(phases[phaseKey(key)]);
  const escape = (value) => window.AieyesUI.escapeHTML(value);
  let latest = null, byId = new Map(), numberLocale, exactNumbers;
  function exact(value) {
    if (!exactNumbers || numberLocale !== AieyesI18n.locale) {
      numberLocale = AieyesI18n.locale;
      exactNumbers = new Intl.NumberFormat(numberLocale, { maximumFractionDigits: 0 });
    }
    return exactNumbers.format(value);
  }
  // Turn time includes tool and user waits and stops at the terminal event; unknown sessions show none.
  const activePhases = ['working', 'thinking', 'tool', 'needsInput'];
  const elapsed = (s, now = Date.now()) => {
    if (s.phase === 'unknown' || !(s.turnStartedAt > 0)) return null;
    const active = activePhases.includes(s.phase),end = s.turnEndedAt > 0 ? s.turnEndedAt : active ? now : null;
    return end != null && end >= s.turnStartedAt ? (end - s.turnStartedAt) / 1000 : null;
  };
  const elapsedText = (seconds) => {const total = Math.floor(seconds);return total < 3600 ? `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s` : `${exact(Math.floor(total / 3600))}h${String(Math.floor(total % 3600 / 60)).padStart(2, '0')}m`;};
  const project = (s) => {const name = String(s.workspace ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();return name || null;};
  const title = (s) => {const name = String(s.title ?? '').trim();return name || null;};
  const displayName = (s) => title(s) || project(s) || window.AieyesContract?.providers?.[s.provider] || s.source || s.provider || 'Agent';
  const displayHelp = (s) => [title(s), s.workspace].filter(Boolean).join('\n');
  const updatedTime = (s) => Number.isFinite(s.updatedAt) ? new Date(s.updatedAt * 1000).toLocaleTimeString(AieyesI18n.locale, { hour: '2-digit', minute: '2-digit', ...AieyesI18n.clock }) : '—';
  const updatedText = (s) => AieyesI18n.t("最后更新 {0}", updatedTime(s));
  const identity = (s) => typeof s.nativeSession === 'string' && s.nativeSession ? s.nativeSession.slice(-8) : null;
  const rateText = (n) => Number.isFinite(n) && n > 0 ? (n < 1 ? '<1' : exact(n)) + ' tok/s' : null;
  // Unknown parts are omitted, never shown as zero.
  const usageText = (s) => {
    const u = s.usage;if (!u) return '';
    const format = (n) => typeof compact === 'function' ? compact(n).replace(/^\d{4,}/, exact) : exact(n);
    const rate = rateText(u.outputTokensPerSecond),measured = rateText(u.measuredOutputTokensPerSecond);
    return [AieyesI18n.t("会话 {0}", format(u.sessionTokens)), u.turnTokens != null ? AieyesI18n.t("本轮 {0} Token", format(u.turnTokens)) : null, rate || (measured ? AieyesI18n.t("部分 {0}", measured) : null)].filter(Boolean).join(' · ');
  };
  const usageHelp = (s) => {
    const u = s.usage;if (!u) return AieyesI18n.t("尚未读取到此会话的 Token 记录；不同 Agent 的记录能力和写入时间可能不同");
    const components = (c) => AieyesI18n.t("输入 {0} · 输出 {1} · 缓存读取 {2} · 缓存写入 {3}", exact(c.input), exact(c.output), exact(c.cacheRead), exact(c.cacheWrite));
    const lines = [AieyesI18n.t("会话累计 {0} Token", exact(u.sessionTokens))];
    if (u.session) lines.push(components(u.session));
    if (u.turnTokens != null) {lines.push(AieyesI18n.t("本轮累计 {0} Token", exact(u.turnTokens)));if (u.turn) lines.push(components(u.turn));}
    if (s.subagentCount > 0) lines.push(AieyesI18n.t("含 {0} 个子 Agent；本轮包含子 Agent 在此轮期间的用量", exact(s.subagentCount)));
    lines.push(AieyesI18n.t("输出 Token ÷ 模型请求耗时（含首字等待，不含工具执行和用户等待）"));
    if (rateText(u.measuredOutputTokensPerSecond) && u.turnOutputTokens > 0 && Number.isFinite(u.timedOutputTokens)) lines.push(AieyesI18n.t("部分测速：覆盖本轮 {0}% 的输出 Token；其余输出缺少完整的请求计时", exact(Math.min(100, u.timedOutputTokens / u.turnOutputTokens * 100))));
    else if (!rateText(u.outputTokensPerSecond)) lines.push(AieyesI18n.t("此轮尚无完整的请求计时，暂不显示整轮速度"));
    if (Number.isFinite(u.updatedAtMs)) lines.push(AieyesI18n.t("用量记录时间：{0}", new Date(u.updatedAtMs).toLocaleString(AieyesI18n.locale, AieyesI18n.clock)));
    return lines.join('\n');
  };
  // Rows without a Token record show nothing rather than a placeholder line.
  const usageHTML = (s) => {
    const text = usageText(s);
    if (!text) return '';
    return `<small class="session-usage" title="${escape(usageHelp(s))}">${escape(text)}<button type="button" class="session-usage-info" data-usage-session="${escape(s.id)}" title="" aria-label="${escape(AieyesI18n.t("Token 明细与测速说明"))}" aria-expanded="false"></button></small>`;
  };
  const sshHTML = (s) => s.machineId && s.machineId !== 'local' && !canFocus(s)
    ? `<span class="session-ssh-badge" title="${escape(AieyesI18n.t("远程会话请在对应主机终端查看"))}">${escape(AieyesI18n.t("SSH · 仅监控"))}</span>` : '';

  // Keep the popover outside scrolling rows. Status snapshots can replace its trigger while open.
  let usagePopover = null;
  function closeUsage() {
    if (!usagePopover) return;
    const { button, panel, observer } = usagePopover;
    usagePopover = null;
    observer.disconnect();
    button.setAttribute('aria-expanded', 'false');
    button.removeAttribute('aria-describedby');
    panel.remove();
  }
  function positionUsage() {
    if (!usagePopover) return;
    const { panel, scope, observer } = usagePopover;
    let { button } = usagePopover;
    if (!button.isConnected) {
      const next = scope.querySelector(`[data-usage-session="${CSS.escape(button.dataset.usageSession)}"]`);
      if (!next) return closeUsage();
      observer.disconnect();
      usagePopover.button = button = next;
      observer.observe(button);
    }
    if (!button.getClientRects().length) return closeUsage();
    const usage = button.closest('.session-usage');
    const text = usage.title || usage.dataset.hint;
    if (panel.textContent !== text) panel.textContent = text;
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-describedby', panel.id);
    const rect = button.getBoundingClientRect(), gap = 8;
    const left = Math.min(rect.left, innerWidth - panel.offsetWidth - gap);
    const top = rect.bottom + gap + panel.offsetHeight <= innerHeight - gap ? rect.bottom + gap : rect.top - panel.offsetHeight - gap;
    panel.style.left = `${Math.max(gap, left)}px`;
    panel.style.top = `${Math.max(gap, top)}px`;
  }
  function toggleUsage(button) {
    const same = usagePopover?.button === button;
    closeUsage();
    if (same) return;
    window.AieyesHint?.hide();
    const panel = document.createElement('div');
    panel.id = 'session-usage-popover';
    panel.setAttribute('role', 'note');
    if (panel.showPopover) panel.popover = 'manual';
    document.body.append(panel);
    panel.showPopover?.();
    const scope = button.closest('.session-page, #session-list, #orbit-session-list') || document;
    const observer = new ResizeObserver(positionUsage);
    usagePopover = { button, panel, scope, observer };
    observer.observe(button);
    positionUsage();
  }
  function dismissOutside(event) {
    if (usagePopover && !usagePopover.panel.contains(event.target) && !usagePopover.button.contains(event.target)) closeUsage();
  }
  document.addEventListener('pointerdown', dismissOutside, true);
  document.addEventListener('focusin', dismissOutside);
  document.addEventListener('scroll', dismissOutside, true);
  window.addEventListener('resize', positionUsage);
  // A session waiting for input has waited since its last update.
  const waited = (s, now = Date.now()) => s.phase === 'needsInput' && Number.isFinite(s.updatedAt) && s.updatedAt > 0 ? Math.max(0, now / 1000 - s.updatedAt) : null;
  // Waiting time reads in whole units, as on macOS (Format.waited): seconds, then minutes, then hours.
  const waitedAmount = (seconds) => seconds < 60 ? AieyesI18n.t("{0} 秒", Math.floor(seconds)) : seconds < 3600 ? AieyesI18n.t("{0} 分钟", Math.floor(seconds / 60)) : AieyesI18n.t("{0} 小时", exact(Math.floor(seconds / 3600)));
  const waitedText = (s, now) => {const seconds = waited(s, now);return seconds == null ? '' : AieyesI18n.t("已等待 {0}", waitedAmount(Math.max(0, seconds)));};
  const detailText = (s, now) => {const time = elapsed(s, now);return [project(s), identity(s) ? '#' + identity(s) : null, time == null ? null : AieyesI18n.t("本轮 {0}", elapsedText(time))].filter(Boolean).concat(time == null ? [updatedText(s)] : []).join(' · ');};
  const stripDetailText = (s, now) => {
    if (!title(s)) return detailText(s, now);
    const provider = window.AieyesContract?.providers?.[s.provider] || s.source || 'Agent';
    const machine = AieyesUI.machineLabel(s, AieyesI18n.t("本机"));
    return [provider, machine, detailText(s, now)].filter(Boolean).join(' · ');
  };
  const threadLink = (s) => s.machineId === 'local' && (s.provider === 'chatgpt-work' || s.provider === 'codex' && ['codex_desktop', 'codex_work_desktop'].includes(s.client)) && typeof s.nativeSession === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(s.nativeSession) ? 'codex://threads/' + s.nativeSession : null;
  const canFocus = (s) => s.machineId === 'local' && (Number.isInteger(s.pid) && s.pid > 0 || !!threadLink(s));
  const focusHelp = (s) => threadLink(s) ? AieyesI18n.t("打开此会话") : AieyesI18n.t("切换到会话所在的终端或 IDE");
  const focusLabel = (s) => threadLink(s) ? AieyesI18n.t("打开此会话") : AieyesI18n.t("切换到终端");
  // Only running turns tick, and only while the list is visible.
  // A one-second timer runs only while a rendered turn is still counting.
  let tickTimer = 0;
  const tick = () => {
    tickTimer = 0;
    const list = document.querySelector('#session-list'),rows = list ? [...list.querySelectorAll('[data-turn-ticking]')] : [];
    if (!rows.length) return;
    if (!document.hidden && list.closest('details')?.open && !list.closest('[hidden]')) {
      for (const el of rows) {const s = byId.get(el.dataset.turnTicking);if (s) el.textContent = stripDetailText(s);}
    }
    scheduleTick();
  };
  const scheduleTick = () => {if (!tickTimer && document.querySelector('#session-list [data-turn-ticking]')) tickTimer = setTimeout(tick, 1000);};
  const focusMessages = { session: "已打开 {0} 中的会话", pane: "已定位到 {0} 的分屏", tab: "已定位到 {0} 的标签页", window: "已切换到 {0} 的窗口", application: "已激活 {0}，未定位到具体窗口", requested: "已请求切换到 {0}，尚未确认前台窗口", noWindow: "未找到所属窗口（可能运行在 tmux、screen 或后台服务中）", exited: "会话进程已退出", unsupported: "当前桌面不支持切换窗口", failed: "无法切换到 {0}" };
  let focusing = false;
  async function focusSession(id) {
    const s = byId.get(id);if (!s || !canFocus(s) || focusing) return;
    focusing = true;
    let result;
    try {result = await window.__TAURI__.core.invoke('focus_session', {pid: s.pid ?? null, processStart: s.processStart ?? 0, provider: s.provider ?? '', nativeSession: s.nativeSession ?? '', client: s.client ?? '', workspace: s.workspace ?? '', machineId: s.machineId});} catch (error) {result = { outcome: 'failed', name: '' };} finally {focusing = false;}
    const message = focusMessages[result?.outcome] ?? focusMessages.failed;
    if (typeof notify === 'function') notify(AieyesI18n.t(message, result?.name || AieyesI18n.t("会话所在应用")), ['session', 'pane', 'tab', 'window', 'application', 'requested'].includes(result?.outcome) ? 'info' : 'error');
  }
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const info = event.target.closest('[data-usage-session]');
    if (info) return toggleUsage(info);
    const row = event.target.closest('[data-focus-session]') || event.target.closest('#session-list .live-row[data-focusable]')?.querySelector('[data-focus-session]');
    if (row) void focusSession(row.dataset.focusSession);
  });
  document.addEventListener('keydown', (event) => {
    if (usagePopover && event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
      event.preventDefault();
      const { button } = usagePopover;
      closeUsage();
      button.focus({ preventScroll: true });
      return;
    }
    // Native buttons handle Enter/Space themselves, including the info button inside an orbit row.
    if (!(event.target instanceof Element) || event.target.closest('button')) return;
    const row = event.target.closest('[data-focus-session]');
    if (row && (event.key === 'Enter' || event.key === ' ')) {event.preventDefault();void focusSession(row.dataset.focusSession);}
  });
  globalThis.AieyesSessions = { visibility() {if (latest) renderLiveSessions(latest);}, tick, exact, elapsed, elapsedText, detailText, usageText, usageHelp, usageHTML, sshHTML, identity, canFocus, focusHelp, focusLabel, threadLink, focusSession, phaseLabel, phaseKey, updatedText, updatedTime, waited, waitedText, project, title, displayName, displayHelp, active: (phase) => activePhases.includes(phase), session: id => byId.get(id), snapshot: () => latest };
  globalThis.renderLiveSessions = (info) => {
    latest = info;
    byId = new Map((info.sessions ?? []).map(row => [row.id, row]));
    // The sessions page draws the same snapshot in full.
    window.AieyesSessionsPage?.update();
    const container = document.querySelector('#live-sessions');
    if (!container) return;
    if (state.page !== 'agent') {
      container.hidden = true;
      document.querySelector('#session-attention')?.remove();
      const list = container.querySelector('#session-list');
      if (list?.childElementCount) {list.replaceChildren();list._rows = null;}
      clearTimeout(tickTimer);tickTimer = 0;
      return;
    }
    const rank = { needsInput: 0, failed: 1, unknown: 2, working: 3, thinking: 4, tool: 5, complete: 6, interrupted: 7, idle: 8 };
    info = { ...info, sessions: (info.sessions ?? []).filter((s) => !state.provider || AieyesUI.sameAgent(s.provider, state.provider)).sort((a, b) => (rank[a.phase] ?? 2) - (rank[b.phase] ?? 2) || b.updatedAt - a.updatedAt) };

    const summary = document.querySelector('#session-summary');
    const list = document.querySelector('#session-list');
    const warning = document.querySelector('#session-warning');
    if (!summary || !list || !warning) return;
    const active = info.sessions.filter((s) => s.phase !== 'idle');
    const failures = (info.sources || []).filter((s) => s.state !== 'healthy' && (!state.provider || AieyesUI.sameAgent(s.provider, state.provider)));
    const processSources = [...new Map((info.sources || []).filter((s) => typeof s.processRunning === 'boolean' && (!state.provider || AieyesUI.sameAgent(s.provider, state.provider))).map((s) => [s.provider + ':' + s.machineId, s])).values()];
    // A waiting session is named in the collapsed strip, with how long it has waited and a way to answer it.
    const waiting = active.find((s) => s.phase === 'needsInput'),waitingCount = active.filter((s) => s.phase === 'needsInput').length;
    const baseText = active.length ? AieyesI18n.t("{0} 个会话", exact(active.length)) : info.unavailable ? AieyesI18n.t("会话状态待确认") : processSources.length ? AieyesI18n.t("IDE 运行状态") : AieyesI18n.t("暂无活跃会话");
    if (waiting) {
      const who = displayName(waiting);
      const where = [window.AieyesContract.providers[waiting.provider] || waiting.source, title(waiting) ? project(waiting) : null, AieyesUI.machineLabel(waiting, AieyesI18n.t("本机")), waitedText(waiting)].filter(Boolean).join(' · ');
      const html = `<b>${escape(AieyesI18n.t("{0} 正在等你回复", who))}</b><small>${escape(where)}</small>`;
      if (summary._html !== html) {summary._html = html;summary.innerHTML = html;}
      summary.dataset.waiting = 'true';
    } else {summary._html = null;summary.textContent = baseText;delete summary.dataset.waiting;}
    let counts = container.querySelector('.session-counts');if (!counts) {counts = document.createElement('span');counts.className = 'session-counts';container.querySelector('summary > .muted')?.remove();container.querySelector('summary').append(counts);}
    counts.innerHTML = Object.keys(phases).filter((key) => active.some((s) => s.phase === key) && !(waiting && key === 'needsInput' && waitingCount === 1)).map((key) => `<span data-phase="${key}" data-attention="${['needsInput', 'failed'].includes(key)}"><i class="phase-dot" aria-hidden="true"></i>${phaseLabel(key)} ${exact(active.filter((s) => s.phase === key).length)}</span>`).join('') + (waiting ? `<span class="session-total">${escape(baseText)}</span>` : '');
    // The answer button sits beside the strip, outside <summary>, so pressing it never toggles the list.
    let shell = container.parentElement?.classList.contains('live-sessions-shell') ? container.parentElement : null;
    if (!shell && waiting) {shell = document.createElement('div');shell.className = 'live-sessions-shell';container.before(shell);shell.append(container);}
    let answer = shell?.querySelector(':scope > .session-answer');
    if (waiting && canFocus(waiting)) {
      if (!answer) {answer = document.createElement('button');answer.type = 'button';answer.className = 'primary session-answer';shell.append(answer);}
      answer.dataset.focusSession = waiting.id;answer.title = focusHelp(waiting);answer.innerHTML = escape(focusLabel(waiting)) + uiIcon('expand');
      container.dataset.answer = 'true';
    } else {answer?.remove();delete container.dataset.answer;}
    if (!container.dataset.persisted) {container.dataset.persisted = 'true';const key = 'aieyes.sessions.' + (PANEL ? 'panel' : 'overview');try {container.open = localStorage.getItem(key) === 'true';} catch (_) {}container.addEventListener('toggle', () => {try {localStorage.setItem(key, String(container.open));} catch (_) {}});}

    const indicator = document.querySelector('#session-indicator');
    if (indicator) {const phase = info.unavailable || failures.length ? 'unknown' : active[0]?.phase ?? 'idle';indicator.dataset.phase = phase;indicator.innerHTML = uiIcon(phaseKey(phase));}

    const rows = active.map((s) => {
      const symbol = uiIcon(phaseKey(s.phase)),label = phaseLabel(s.phase);
      // Local sessions open the terminal or IDE that runs them; SSH sessions are information only.
      const focus = canFocus(s) ? ` data-focusable title="${escape(focusHelp(s))}"` : '';
      const jump = focus ? `<button type="button" class="session-jump-mark" data-focus-session="${escape(s.id)}" aria-label="${escape(focusHelp(s))}">${uiIcon('expand')}</button>` : sshHTML(s);
      const heading = title(s) || ((window.AieyesContract.providers[s.provider] || s.source || 'Agent') + ' · ' + (AieyesUI.machineLabel(s, AieyesI18n.t("本机"))));
      const headingTitle = title(s) ? ` title="${escape(displayHelp(s))}" data-user-text` : '';
      return `<div class="live-row" data-phase="${escape(s.phase)}"${focus}><span class="phase-mark" data-phase="${escape(s.phase)}" aria-hidden="true">${symbol}</span><div><strong${headingTitle}>${escape(heading)}</strong><small class="session-detail" title="${escape([title(s), s.workspace, s.nativeSession, updatedText(s)].filter(Boolean).join('\n'))}"${elapsed(s) != null && !(s.turnEndedAt > 0) ? ` data-turn-ticking="${escape(s.id)}"` : ''}>${escape(stripDetailText(s))}</small>${usageHTML(s)}</div><span>${label}${s.phase === 'needsInput' && waited(s) != null ? `<small class="session-waiting">${escape(waitedText(s))}</small>` : ''}</span>${jump}</div>`;
    }).join('') + processSources.map((s) => {
      const provider = window.AieyesContract.providers[s.provider] ?? s.provider;
      const machine = s.machineId === 'local' ? AieyesI18n.t("本机") : state.settings?.hosts?.find((h) => h.id === s.machineId)?.name || s.machineId;
      return `<div class="live-row" data-process-provider="${escape(s.provider)}" data-process-running="${s.processRunning}"><span class="phase-mark" aria-hidden="true">${uiIcon('idle')}</span><div><strong>${escape(provider + ' · ' + machine)}</strong><small>${AieyesI18n.t("此 IDE 对话存储已加密，仅监测运行状态（不代表连接异常）")}</small></div><span>${AieyesI18n.t(s.processRunning ? "IDE 正在运行" : "IDE 未运行")}</span></div>`;
    }).join('') || `<p class="muted">${AieyesI18n.t("暂无活跃会话")}</p>`;
    if (list._rows !== rows) {
      const focused = list.contains(document.activeElement) ? document.activeElement : null;
      list.innerHTML = rows;list._rows = rows;
      for (const key of ['data-usage-session', 'data-focus-session']) {
        const id = focused?.getAttribute(key);
        if (id) list.querySelector(`[${key}="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      }
    }
    scheduleTick();
    container.hidden = state.page !== 'agent' || !active.length && !processSources.length && !failures.length && !info.unavailable;
    if (failures.length) summary.textContent = AieyesI18n.t("{0} · {1} 个来源异常", summary.textContent, exact(failures.length));
    warning.hidden = !failures.length;
    warning.textContent = failures.map((s) => `${window.AieyesContract.providers[s.provider] ?? s.provider} · ${s.machineId === 'local' ? AieyesI18n.t("本机") : state.settings?.hosts?.find((h) => h.id === s.machineId)?.name || s.machineId}: ${AieyesI18n.message(s.error) || AieyesI18n.t("正在连接")}`).join('; ');
    let notice = document.querySelector('#session-attention');
    const uncertain = info.unavailable || failures.length || info.sessions.some((s) => s.phase === 'unknown');
    if (uncertain) {
      if (!notice) {notice = document.createElement('div');notice.id = 'session-attention';document.querySelector('#live-sessions').after(notice);}
      notice.className = 'attention';notice.innerHTML = uiIcon('attention') + `<span>${AieyesI18n.t("会话状态可能不完整，正在自动重试")}</span>`;
    } else notice?.remove();
  };
})();
