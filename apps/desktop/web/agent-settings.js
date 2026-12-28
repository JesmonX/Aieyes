/* Agent setup and account connections. Credentials never enter rendered markup. */
(() => {
  const e = (value) => escapeHTML(value ?? '');
  let directorySelection = null,saveQueue = Promise.resolve(),pendingSaves = 0;
  const accountDrafts = new Map(),accountErrors = new Map();
  let showCodex = false,showAgy = false,detailKey = '',statusRows = [],statusLoading = false,statusLoaded = false,statusFullLoaded = false,statusError = '',cleanupRows = [],syncMessage = '',syncRunning = false,refreshTimer;
  let statusRevision = 0,statusRefreshAgain = false;
  const sourceStatusRequests = new Map(),sourceStatusTasks = new Map();
  const antigravityRefreshTasks = new Map();
  let copilotDeviceFlow = null,copilotCapabilityLoading = false;
  async function loadCopilotCapability() {
    if (copilotCapabilityLoading) return;
    copilotCapabilityLoading = true;
    try {copilotDeviceFlow = (await api('copilotAuth.status'))?.deviceFlow === true;} catch {copilotDeviceFlow = false;}
    finally {copilotCapabilityLoading = false;}
    if (state.page === 'settings' && state.settingsAgent === 'copilot') renderSettings(false);
  }
  const accountKey = (a) => a.provider + ':' + a.id;
  // A subscription without modes has nothing to paste: only its official usage page (Trae).
  const linkOnly = (provider) => {const spec = window.AieyesContract.subscriptions[provider];return !!spec && !Object.keys(spec.modes ?? {}).length;};
  const usagePages = (provider) => Object.keys(window.AieyesContract.subscriptions).filter((p) => linkOnly(p) && AieyesUI.sameAgent(p, provider));
  const machineId = (s) => s.hostId || 'local';
  const deviceName = (id) => id === 'local' ? AieyesI18n.t("本机") : state.settings.hosts.find((h) => h.id === id)?.name || state.settings.hosts.find((h) => h.id === id)?.target || AieyesI18n.t("已移除设备");
  function machines(provider, paused = false) {
    const config = rawConfigurations().find((a) => a.provider === provider);
    const active = (config?.enabled ? config.machineIds : []).filter((id) => id === 'local' ? state.settings.localDeviceEnabled !== false : state.settings.hosts.some((h) => h.id === id && h.enabled));
    return [...new Set(paused ? [...active, ...state.settings.sources.filter((s) => s.provider === provider).map(machineId)] : active)].sort((a, b) => a === 'local' ? -1 : b === 'local' ? 1 : a.localeCompare(b));
  }
  const statuses = (a, machine) => statusRows.filter((r) => r.accountKey === accountKey(a) && r.machineId === machine);
  const loggedIn = (row) => row.current === true || row.credential === true;
  const identityName = (identity) => identity.email?.trim() || (/^qoder(?:-cn)?:/.test(identity.key ?? '') ? (identity.key.startsWith('qoder-cn:') ? 'Qoder CN · ' : 'Qoder · ') + identity.key.split(':')[1].slice(0, 12) : identity.key) || AieyesI18n.t("身份已确认");
  const identityText = (row, machine = false) => row?.identity ? (machine || row.current == null ? AieyesI18n.t("当前登录 ") : row.current === false ? AieyesI18n.t("身份不一致 · 当前登录 ") : AieyesI18n.t("正在使用 ")) + identityName(row.identity) + ' · ' + (row.identity.subscription || AieyesI18n.t("订阅未知")) + (row.identity.stale ? AieyesI18n.t(" · 订阅待更新") : '') + (row.error ? AieyesI18n.t(" · 上次检查") : '') : '';
  const statusText = (rows) => {
    const identified = rows.find((r) => r.current === true && r.identity) || rows.find((r) => r.identity);if (identified) return identityText(identified);
    if (rows.some((r) => r.authenticated === true)) return AieyesI18n.t("登录有效 · 账户身份待确认");
    const login = rows.some(loggedIn) ? AieyesI18n.t("已登录") : rows.length && rows.every((r) => r.current === false && r.credential === false) ? AieyesI18n.t("未登录") : AieyesI18n.t("登录待确认");
    const current = rows.some((r) => r.current === true) ? AieyesI18n.t("正在使用") : rows.length && rows.every((r) => r.current === false) ? AieyesI18n.t("未使用") : AieyesI18n.t("使用状态待确认");
    return login + ' · ' + current + (rows.some((r) => r.error) ? AieyesI18n.t(" · 待确认") : '');
  };
  function deviceCounts(a) {
    const ids = machines(a.provider),rows = (id) => statuses(a, id);
    return { total: ids.length, logged: ids.filter((id) => rows(id).some(loggedIn)).length, using: ids.filter((id) => rows(id).some((r) => r.current === true)).length, pending: ids.some((id) => !rows(id).length || rows(id).some((r) => r.current == null || r.credential == null || r.error)) };
  }
  // One chip per machine: where the account is signed in and where it is the one in use.
  function deviceState(a, id) {
    const rows = statuses(a, id);
    if (rows.some((r) => r.current === true)) return ['using', AieyesI18n.t("正在使用")];
    if (rows.some(loggedIn)) return ['signed', AieyesI18n.t("已登录 · 未使用")];
    if (!rows.length || rows.some((r) => r.current == null || r.credential == null || r.error)) return ['pending', AieyesI18n.t("状态待确认")];
    return ['out', AieyesI18n.t("未登录")];
  }
  function devicePillsHTML(key) {
    const account = state.settings.accounts.find(a => accountKey(a) === key);
    return account ? deviceChipsHTML(account, PANEL ? 1 : 2) : '';
  }
  function deviceChipsHTML(a, limit = Infinity) {
    const ids = machines(a.provider);
    if (!ids.length) return `<span class="device-chip" data-state="none">${AieyesI18n.t("暂无可用机器")}</span>`;
    const more = ids.slice(limit).map(id => deviceName(id) + ' · ' + deviceState(a,id)[1]);
    return ids.slice(0,limit).map((id) => {const [code, label] = deviceState(a, id);return `<span class="device-chip" data-state="${code}" title="${e(deviceName(id) + ' · ' + label)}"><span class="device-chip-name">${e(deviceName(id))}</span> · ${e(label)}</span>`;}).join('') + (more.length ? `<span class="device-chip" tabindex="0" title="${e(more.join('\n'))}">+${more.length}</span>` : '');
  }
  // "本机 · 训练服务器 · 3 个目录"; the count stays when there are more than two machines.
  function machinesSummary(agent) {
    const ids = machines(agent.provider),names = ids.map(deviceName),dirs = state.settings.sources.filter((src) => AieyesUI.sameAgent(src.provider, agent.provider) && ids.includes(machineId(src))).length;
    const where = !ids.length ? AieyesI18n.t("{0} 台机器", 0) : names.length > 2 ? AieyesI18n.t("{0} 台机器", names.length) : names.join(' · ');
    return dirs ? [where, AieyesI18n.t("{0} 个目录", dirs)].join(' · ') : where;
  }
  function valuationSummary(provider) {
    const rows = state.settings.sources.filter((src) => AieyesUI.sameAgent(src.provider, provider) && AieyesUI.supports(src.provider, 'valuation', state.settings));
    return rows.some((src) => src.autoValuation?.enabled) ? AieyesI18n.t("自动估值 已开启") : AieyesI18n.t("自动估值 已关闭");
  }
  function counts(a) {const c = deviceCounts(a);return AieyesI18n.t("已登录 {0}/{1} · 使用中 {2}/{3}", c.logged, c.total, c.using, c.total) + (c.pending ? AieyesI18n.t(" · 有设备待确认") : '');}
  function countsHTML(key) {const a = state.settings.accounts.find((a) => accountKey(a) === key);if (!a) return '';const c = deviceCounts(a);return `<span class="device-count-line" title="${c.pending ? AieyesI18n.t("部分机器状态待确认；离线时显示上次检查结果") : AieyesI18n.t("已登录：已保存凭据；使用中：机器当前选用的账户")}">${AieyesI18n.t("已登录 {0}/{1} · 使用中 {2}/{3}", c.logged, c.total, c.using, c.total)}</span>`;}
  let repaintPending = false;
  const updateText = (el, text) => {if (el.textContent !== text) el.textContent = text;};
  // Compare with the markup last written, not innerHTML: serialization rarely equals the template, so a
  // direct comparison rebuilt these buttons on every repaint. First sight compares normalized markup.
  const written = new WeakMap(),scratch = document.createElement('template');
  const updateHTML = (el, html) => {
    if (written.get(el) === html) return;
    scratch.innerHTML = html;
    if (el.innerHTML !== scratch.innerHTML) el.innerHTML = html;
    written.set(el, html);
  };
  const repaint = () => {
    if (repaintPending) return;repaintPending = true;
    requestAnimationFrame(() => {
      repaintPending = false;
      document.querySelectorAll('[data-device-counts]').forEach((el) => updateHTML(el, devicePillsHTML(el.dataset.deviceCounts)));
      document.querySelectorAll('[data-account-summary]').forEach((el) => {const a = state.settings.accounts.find((a) => accountKey(a) === el.dataset.accountSummary);if (a) updateHTML(el, deviceChipsHTML(a));});
      document.querySelectorAll('[data-account-identity]').forEach((el) => {const row = statusRows.find((r) => r.accountKey === el.dataset.accountIdentity && r.current === true && r.identity);updateText(el, row ? identityText(row) : '');el.hidden = !row;});
      document.querySelectorAll('[data-machine-current]').forEach((el) => {updateText(el, machineState(el.dataset.provider, el.dataset.machineCurrent).text);el.title = el.textContent;});
      document.querySelectorAll('[data-device-summary]').forEach((el) => {const a = state.settings.accounts.find((a) => accountKey(a) === el.dataset.account);if (a) updateText(el, statusText(statuses(a, el.dataset.deviceSummary)));});
      document.querySelectorAll('[data-source-status]').forEach((el) => {const row = statusRows.find((r) => r.sourceId === el.dataset.sourceStatus && r.accountKey === el.dataset.account);updateHTML(el, sourceStatusHTML(row));});
      document.querySelectorAll('[data-source-actions]').forEach((el) => {const source = state.settings.sources.find((s) => s.id === el.dataset.sourceActions),account = state.settings.accounts.find((a) => accountKey(a) === el.dataset.account);if (source && account) {const row = statusRows.find((r) => r.sourceId === source.id && r.accountKey === el.dataset.account),html = sourceActionsHTML(account, source, row);updateHTML(el, html);}});
      const refresh = document.querySelector('#account-status-refresh');if (refresh) {refresh.disabled = statusLoading;refresh.textContent = statusLoading ? AieyesI18n.t("检查中…") : AieyesI18n.t("刷新设备状态");}
      document.querySelectorAll('[data-machine-account-refresh]').forEach((button) => {button.disabled = statusLoading || !rawConfigurations().find((a) => a.provider === button.dataset.machineAccountRefresh)?.enabled;button.textContent = statusLoading ? AieyesI18n.t("检查中…") : AieyesI18n.t("刷新账户状态");});
      bindStatusActions();
      document.querySelectorAll('[data-account-sync]').forEach((el) => updateHTML(el, syncContent()));
      document.querySelectorAll('[data-account-retry-status]').forEach((el) => el.onclick = () => refreshStatuses(true));
      document.querySelectorAll('[data-deployment-sync]').forEach((el) => el.onclick = syncDeployments);
      document.querySelectorAll('[data-account-save-errors]').forEach((el) => updateHTML(el, [...accountErrors].filter(([key]) => key.startsWith(el.dataset.accountSaveErrors + ':')).map(([key, message]) => `<div class="error">${AieyesUI.errorHTML(message, AieyesI18n.t("保存失败，输入已保留"))} <button data-account-retry="${e(key)}">${AieyesI18n.t("重试保存")}</button></div>`).join('')));
      document.querySelectorAll('[data-account-retry]').forEach((b) => b.onclick = () => {const key = b.dataset.accountRetry,a = state.settings.accounts.find((a) => key.startsWith(accountKey(a) + ':'));if (a) void queueAccountField(a, key.slice(accountKey(a).length + 1), accountDrafts.get(key));});
      paintHooks();
    });
  };
  function ensureStatuses(provider = null) {
    if (statusLoading || statusError || (provider ? statusLoaded : statusFullLoaded)) return;
    return refreshStatuses(false, provider);
  }
  async function refreshStatuses(refresh = true, provider = null, dueOnly = false) {
    if (provider && !state.settings.accounts.some((a) => a.provider === provider)) {statusLoaded = true;return;}
    if (statusLoading) return;
    const previousError = statusError;statusLoading = true;statusError = '';
    const revision = statusRevision;
    try {
      const loaded = await api('accounts.status.get');if (revision === statusRevision) statusRows = Array.isArray(loaded) ? loaded : [];
      cleanupRows = await api('accounts.cleanup.list');if (!Array.isArray(cleanupRows)) cleanupRows = [];
      statusLoaded = true;repaint();
      if (refresh) {
        try {
          if (!state.revisionEvents) throw new Error('Unexpected call: accounts.status.refreshBatch');
          const keys = state.settings.accounts.filter((a) => !a.archived && (!provider || a.provider === provider)).map(accountKey);
          const rows = await api('accounts.status.refreshBatch', { accountKeys: keys, dueOnly });
          if (revision === statusRevision) for (const row of rows) {statusRows = statusRows.filter((r) => !(r.accountKey === row.accountKey && r.sourceId === row.sourceId));statusRows.push(row);}
          repaint();
        } catch (error) {
          if (!/Unexpected call|未知.*方法|不存在.*方法/i.test(String(error))) throw error;
          for (const a of state.settings.accounts.filter((a) => !a.archived && (!provider || a.provider === provider))) for (const s of state.settings.sources.filter((s) => s.provider === a.provider && AieyesUI.sourceEnabled(state.settings, s) && machines(a.provider).includes(machineId(s))).sort((a, b) => Number(Boolean(a.hostId)) - Number(Boolean(b.hostId)))) {
            if (revision !== statusRevision) return;
            try {const row = await api('accounts.status.refresh', { accountKey: accountKey(a), sourceId: s.id });if (revision === statusRevision) {statusRows = statusRows.filter((r) => !(r.accountKey === row.accountKey && r.sourceId === row.sourceId));statusRows.push(row);repaint();}} catch {/* Settings changed while this device was being checked. */}
          }
        }
      }
      if (refresh && !provider && revision === statusRevision) statusFullLoaded = true;
      if (previousError && document.querySelector('#message')?.dataset.source === 'account-status') notify('');
    } catch (error) {statusError = AieyesI18n.t("设备状态读取失败：") + String(error);notify(statusError, 'error', 'account-status');} finally
    {await syncIdentitySettings();statusLoading = false;repaint();if (statusRefreshAgain) {statusRefreshAgain = false;void refreshStatuses(true, null, true);}}
  }
  async function syncIdentitySettings(reportFailure = false) {
    if (!state.settings.accounts.length || pendingSaves || state.settingsSaving) return;
    const before = configKey(state.settings),saved = await api('settings.get').catch((error) => {if (reportFailure) notify(AieyesI18n.t("登录已确认，账户设置刷新失败：") + String(error), 'error');return null;});
    if (!saved) return;
    if (before === configKey(state.settings) && !pendingSaves && !state.settingsSaving) {
      acceptSettings(saved);
    }
  }
  async function refreshAntigravitySource(sourceId, status = null) {
    const source = state.settings.sources.find((s) => s.id === sourceId && s.provider === 'antigravity');
    if (!source) throw new Error(AieyesI18n.t("账户连接已变化，请重新检查"));
    const account = state.settings.accounts.find((a) => a.provider === 'antigravity' && a.id === source.accountId);
    if (!account) throw new Error(AieyesI18n.t("账户连接已变化，请重新检查"));
    const revision = ++statusRevision;
    const row = status ?? (await api('accounts.status.refresh', { accountKey: accountKey(account), sourceId }));
    if (!status && row.error) throw new Error(AieyesI18n.t("设备状态更新失败：") + row.error);
    if (revision !== statusRevision || row.sourceId !== sourceId || row.accountKey !== accountKey(account) || row.machineId !== machineId(source) || !state.settings.sources.some((s) => s.id === sourceId && s.accountId === account.id && s.enabled)) throw new Error(AieyesI18n.t("账户连接已变化，请重新检查"));
    statusRows = statusRows.filter((r) => !(r.accountKey === row.accountKey && r.sourceId === row.sourceId));statusRows.push(row);repaint();
    if (!antigravityRefreshTasks.has(sourceId)) {
      const work = (async () => {await syncIdentitySettings(true);repaint();await quotas(account.id);await loadDashboard();})().
      catch((error) => notify(AieyesI18n.t("登录已确认，后续刷新失败：") + String(error), 'error')).
      finally(() => antigravityRefreshTasks.delete(sourceId));
      antigravityRefreshTasks.set(sourceId, work);
    }
  }
  async function refreshCodexSource(sourceId) {
    sourceStatusRequests.set(sourceId, ++statusRevision);
    if (sourceStatusTasks.has(sourceId)) return sourceStatusTasks.get(sourceId);
    const work = (async () => {
      while (true) {
        const requested = sourceStatusRequests.get(sourceId),rows = [];
        let succeeded = true;
        if (!state.settings.sources.some((s) => s.id === sourceId && s.provider === 'codex' && s.enabled)) return false;
        if (state.revisionEvents) {
          try {rows.push(...(await api('accounts.status.refreshBatch', { sourceIds: [sourceId], accountKeys: state.settings.accounts.filter((a) => a.provider === 'codex').map(accountKey) })));if (rows.some((r) => r.error)) succeeded = false;} catch {succeeded = false;}
        } else for (const a of state.settings.accounts.filter((a) => a.provider === 'codex')) {
          try {const row = await api('accounts.status.refresh', { accountKey: accountKey(a), sourceId });rows.push(row);if (row.error) succeeded = false;} catch {succeeded = false;}
        }
        if (requested !== sourceStatusRequests.get(sourceId)) continue;
        for (const row of rows) {
          if (!state.settings.accounts.some((a) => accountKey(a) === row.accountKey)) continue;
          statusRows = statusRows.filter((r) => !(r.accountKey === row.accountKey && r.sourceId === row.sourceId));statusRows.push(row);
        }
        repaint();return succeeded;
      }
    })().finally(() => sourceStatusTasks.delete(sourceId));
    sourceStatusTasks.set(sourceId, work);return work;
  }
  async function refreshAgySource(sourceId) {
    sourceStatusRequests.set(sourceId, ++statusRevision);
    if (sourceStatusTasks.has(sourceId)) return sourceStatusTasks.get(sourceId);
    const work = (async () => {
      while (true) {
        const requested = sourceStatusRequests.get(sourceId),rows = [];
        let succeeded = true;
        if (!state.settings.sources.some((s) => s.id === sourceId && s.provider === 'antigravity' && s.enabled)) return false;
        if (state.revisionEvents) {
          try {rows.push(...(await api('accounts.status.refreshBatch', { sourceIds: [sourceId], accountKeys: state.settings.accounts.filter((a) => a.provider === 'antigravity').map(accountKey) })));if (rows.some((r) => r.error)) succeeded = false;} catch {succeeded = false;}
        } else for (const a of state.settings.accounts.filter((a) => a.provider === 'antigravity')) {
          try {const row = await api('accounts.status.refresh', { accountKey: accountKey(a), sourceId });rows.push(row);if (row.error) succeeded = false;} catch {succeeded = false;}
        }
        if (requested !== sourceStatusRequests.get(sourceId)) continue;
        for (const row of rows) {
          if (!state.settings.accounts.some((a) => accountKey(a) === row.accountKey)) continue;
          statusRows = statusRows.filter((r) => !(r.accountKey === row.accountKey && r.sourceId === row.sourceId));statusRows.push(row);
        }
        repaint();return succeeded;
      }
    })().finally(() => sourceStatusTasks.delete(sourceId));
    sourceStatusTasks.set(sourceId, work);return work;
  }
  async function syncDeployments() {if (syncRunning) return;syncRunning = true;try {const r = await api('accounts.deployments.sync');syncMessage = r.failedTasks?.length ? AieyesI18n.t("配置已保存，部分唤醒部署待同步，可重试。") : '';} catch (error) {syncMessage = AieyesI18n.t("配置已保存，唤醒部署待同步：") + String(error);} finally {syncRunning = false;repaint();}}
  function backgroundRefresh() {clearTimeout(refreshTimer);refreshTimer = setTimeout(() => {void loadDashboard().catch((error) => notify(AieyesI18n.t("配置已保存，刷新失败：") + String(error), 'error'));}, 300);void syncDeployments();}

  const rawConfigurations = () => {
    const order = Object.keys(providers).filter((p) => p !== 'custom');
    const rows = state.settings.agents ?? Object.keys(providers).map((provider) => ({ provider, enabled: state.settings.sources.some((s) => s.provider === provider && s.enabled), machineIds: [...new Set(state.settings.sources.filter((s) => s.provider === provider && s.enabled).map(machineId))] }));
    const rank = (p) => p === 'custom' ? order.length + 1 : order.includes(p) ? order.indexOf(p) : order.length;
    return [...rows].sort((a, b) => rank(a.provider) - rank(b.provider));
  };
  const configurations = () => AieyesUI.agentConfigurations(rawConfigurations());
  const machineName = (s) => s.hostId ? state.settings.hosts.find((h) => h.id === s.hostId)?.name || s.hostId : AieyesI18n.t("本机");
  const profiles = (a) => [...new Set([a.quotaProfileId, ...(a.connections ?? []).map((c) => c.profileId)].filter(Boolean))];
  const managedHomeId = (s) => s.codexHomeId || s.agyHomeId || '';
  const linked = (a, s) => s.provider === a.provider && (s.accountId === a.id || managedHomeId(s) && profiles(a).some((r) => r.startsWith(managedHomeId(s) + ':')));
  function deviceConfig(settings) {
    const pick = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key]]));
    return configKey({ accounts: settings.accounts.map((a) => pick(a, ['provider', 'id', 'identityKey', 'quotaProfileId', 'connections', 'deviceSettings'])), sources: settings.sources.map((s) => pick(s, ['id', 'provider', 'accountId', 'path', 'hostId', 'enabled', 'machineBinding', 'codexHomeId', 'agyHomeId', 'codexBinary', 'agyBinary', 'quotaPreCommand', 'subscription', 'proxy'])), hosts: settings.hosts.map((h) => pick(h, ['id', 'target', 'port', 'username', 'identityFile', 'authMode', 'passwordRef', 'shell', 'preCommand', 'enabled'])), agents: settings.agents, localDeviceEnabled: settings.localDeviceEnabled, nativeConnections: (settings.nativeConnections ?? []).map((r) => pick(r, ['id', 'provider', 'machineId', 'machineFingerprint', 'sourceId', 'sourcePath', 'root', 'configPath', 'selector', 'kind', 'accountKey', 'identityKey', 'status', 'hasCredential'])), proxy: settings.sources.some((s) => s.provider !== 'codex') ? settings.proxy : null });
  }
  function accept(saved, submittedForms = null) {
    // A shared refresh can deliver settings before boot assigns the first copy; there is nothing to compare yet.
    if (!state.settings) {acceptSettings(saved, submittedForms);window.AieyesTheme?.apply(saved.appearance);return;}
    const quotaKey = (value) => configKey([value.accounts, value.sources, value.hosts, value.proxy, value.refreshSeconds, value.agents, value.localDeviceEnabled, value.localQuotaMonitoringEnabled]);
    if (quotaKey(state.settings) !== quotaKey(saved)) state.lastQuota = 0;
    const changed = deviceConfig(state.settings) !== deviceConfig(saved);
    if (!changed) {acceptSettings(saved, submittedForms);window.AieyesTheme?.apply(saved.appearance);return;}
    statusRevision++;if (statusLoading) statusRefreshAgain = true;for (const id of sourceStatusRequests.keys()) sourceStatusRequests.set(id, statusRevision);statusLoaded = false;statusFullLoaded = false;statusError = '';acceptSettings(saved, submittedForms);state.lastQuota = 0;
    if (state.revisionEvents) void refreshStatuses(true, null, true);
    window.AieyesTheme?.apply(saved.appearance);
  }
  async function commit(next, base = state.settings, refresh = true) {
    if (state.settingsSaving) throw new Error(AieyesI18n.t("正在保存，请稍后重试"));
    state.settingsSaving = true;
    try {accept(await api('settings.patch', { base, settings: next }));markSaved();} finally
    {state.settingsSaving = false;scheduleRefreshes();}
    if (refresh) backgroundRefresh();
  }
  let cachedQuotaTypes = [];
  function quotaDisplayChoices(provider) {
    const types = new Map();
    for (const type of cachedQuotaTypes) if (type.provider === provider) types.set(type.id, type);
    for (const q of state.dashboard?.quotas ?? []) if (AieyesUI.agentProvider(q.provider) === provider) {
      for (const type of AieyesQuotaRings.quotaTypes(q)) types.set(type.id, { ...type, provider });
    }
    for (const type of state.settings.hiddenQuotaTypes ?? []) if (type.provider === provider && !types.has(type.id)) types.set(type.id, type);
    return [...types.values()];
  }
  function syncQuotaTypes(quotas) {
    if (!Array.isArray(quotas) || !quotas.length) return;
    const before = configKey(quotaDisplayChoices(state.settingsAgent));
    const merged = new Map(cachedQuotaTypes.map((type) => [type.provider + ':' + type.id, type]));
    for (const q of quotas) {
      const provider = AieyesUI.agentProvider(q.provider);
      for (const type of AieyesQuotaRings.quotaTypes(q)) merged.set(provider + ':' + type.id, { ...type, provider });
    }
    cachedQuotaTypes = [...merged.values()];
    if (state.page === 'settings' && state.settingsTab === 'integrations' && !showCodex && !showAgy && !directorySelection && !detailKey && !document.querySelector('dialog[open]') && before !== configKey(quotaDisplayChoices(state.settingsAgent))) {
      renderSettings(false);
    }
  }
  async function refreshQuotaTypes() {
    const snapshot = await api('dashboard.status').catch(() => null);
    if (!Array.isArray(snapshot?.quotas)) return;
    const before = configKey(quotaDisplayChoices(state.settingsAgent));
    cachedQuotaTypes = snapshot.quotas.flatMap(q => AieyesQuotaRings.quotaTypes(q).map(type => ({ ...type, provider: AieyesUI.agentProvider(q.provider) })));
    if (state.page === 'settings' && state.settingsTab === 'integrations' && !showCodex && !showAgy && !directorySelection && !detailKey && !document.querySelector('dialog[open]') && before !== configKey(quotaDisplayChoices(state.settingsAgent))) renderSettings(false);
  }
  async function setQuotaTypeVisible(type, visible) {
    const next = structuredClone(state.settings);
    next.hiddenQuotaTypes = (next.hiddenQuotaTypes ?? []).filter(row => row.provider !== type.provider || row.id !== type.id);
    if (!visible) next.hiddenQuotaTypes.push(type);
    await commit(next, state.settings, false);
    render();
  }
  async function run(action) {
    if (state.settingsSaving) return;
    try {await action();} catch (error) {notify(error.message ?? String(error), 'error');} finally
    {if (state.page === 'settings') renderSettings(false);}
  }
  const machineSources = (provider, machine) => state.settings.sources.filter((s) => s.provider === provider && machineId(s) === machine);
  const directorySources = (provider, machine) => machineSources(provider, machine).filter((s) => !s.subscription && s.path?.trim());
  const hookSources = directorySources;
  function automaticMachineHTML(provider, machine) {
    if (!AieyesUI.supports(provider, 'valuation', state.settings)) return '';
    return `<span class="tiny muted" data-auto-machine-status="${e(machine)}" data-auto-provider="${e(provider)}">${AieyesI18n.t("估值 {0}", e(window.AieyesAutomatic.summary(machineSources(provider, machine))))}</span>`;
  }
  let sessionSnapshot = { sources: [] };const hookOverrides = new Map();
  let hookLabels = { installed: AieyesI18n.t("已安装"), missing: AieyesI18n.t("等待监测安装"), disabled: AieyesI18n.t("已停用"), error: AieyesI18n.t("安装失败") };window.addEventListener("aieyes:language", () => {hookLabels = { installed: AieyesI18n.t("已安装"), missing: AieyesI18n.t("等待监测安装"), disabled: AieyesI18n.t("已停用"), error: AieyesI18n.t("安装失败") };});
  function hookState(source) {const override = hookOverrides.get(source.id);if (override && override.until > Date.now()) return override.state;return sessionSnapshot.sources?.find((row) => row.sourceId === source.id)?.hooks ?? 'missing';}
  function hookLabel(provider, machine) {
    const sources = hookSources(provider, machine);if (!sources.length) return AieyesI18n.t("会话监测未启用");
    const active = sources.filter((s) => AieyesUI.sourceEnabled(state.settings, s));if (!active.length) return AieyesI18n.t("采集已暂停");
    if (AieyesUI.collectionMode(state.settings, machine) === 'records') return AieyesI18n.t("仅采集记录");
    if (['codex', 'kimi', 'deepseek-harness', 'grok', 'qoder', 'qoder-cn', 'opencode', 'pi', 'omp', 'workbuddy'].includes(provider)) return active.every((s) => sessionSnapshot.sources?.some((row) => row.sourceId === s.id && row.state === 'healthy')) ? AieyesI18n.t("日志接入") : AieyesI18n.t("日志待确认");
    const values = active.map(hookState);return values.includes('error') ? AieyesI18n.t("接入失败") : values.includes('disabled') ? AieyesI18n.t("实时监测已停用") : values.every((v) => v === 'installed') ? AieyesI18n.t("会话监测已启用") : AieyesI18n.t("等待监测安装");
  }
  function hooksHTML(provider, machine) {return ['codex', 'claude', 'antigravity', 'cursor', 'kimi', 'codebuddy', 'deepseek-harness', 'grok', 'zcode', 'qoder', 'qoder-cn', 'opencode', 'pi', 'omp', 'workbuddy'].includes(provider) ? `<button type="button" class="tiny" data-machine-hooks="${e(provider)}" data-machine="${e(machine)}" ${hookSources(provider, machine).length && AieyesUI.collectionMode(state.settings, machine) !== 'records' ? '' : 'disabled'}>${e(hookLabel(provider, machine))}</button>` : '';}
  function paintHooks() {document.querySelectorAll('[data-machine-hooks]').forEach((el) => updateText(el, hookLabel(el.dataset.machineHooks, el.dataset.machine)));}
  function updateSession(value) {sessionSnapshot = value ?? { sources: [] };paintHooks();}
  function openHooks(provider, machine) {
    const sources = hookSources(provider, machine).filter((s, i, a) => s.machineBinding !== 'unbound' && a.findIndex((v) => v.path === s.path) === i),dialog = document.createElement('dialog');
    dialog.id = 'session-hooks';dialog.setAttribute('aria-label', AieyesI18n.t("会话监测"));
    dialog.innerHTML = `<div class="between"><h2>${AieyesI18n.t("会话监测 · {0}", e(deviceName(machine)))}</h2><button data-close>${AieyesI18n.t("完成")}</button></div><p class="muted">${['codex', 'kimi', 'deepseek-harness', 'grok', 'qoder', 'qoder-cn', 'opencode', 'pi', 'omp', 'workbuddy'].includes(provider) ? AieyesI18n.t("从 {0} 原生记录读取会话状态。", e(providers[provider])) : provider === 'zcode' ? AieyesI18n.t("实时状态由 ZCode 原生监测提供；停用后仅显示已结算的状态。SSH 监测需要远端 Python 3。") : provider === 'cursor' ? AieyesI18n.t("从用户或项目的 .cursor/hooks.json 接收状态；停用后不再接收新状态。原生会话库的 Token 暂未接入，SSH 监测需要远端 Python 3。") : machine === 'local' ? AieyesI18n.t("采集时自动监测会话；停用实时监测后仍读取日志。") : AieyesI18n.t("通过 SSH 监测会话，需要远端 Python 3。停用实时监测后仍读取日志。")}</p>` + sources.map((source) => `<section class="sampling-row" data-hook-row="${e(source.id)}"><code>${e(source.path)}</code>${['codex', 'kimi', 'deepseek-harness', 'grok', 'qoder', 'qoder-cn', 'opencode', 'pi', 'omp', 'workbuddy'].includes(provider) ? '' : `<div class="between"><label><input type="checkbox" role="switch" data-hook-toggle ${hookState(source) === 'disabled' ? '' : 'checked'}>${AieyesI18n.t("实时监测")}</label><span data-hook-label>${e(hookLabels[hookState(source)] ?? AieyesI18n.t("等待监测安装"))}</span><button data-hook-repair>${AieyesI18n.t("修复监测")}</button></div>`}<div class="error" hidden></div></section>`).join('');
    document.body.append(dialog);dialog.showModal();dialog.querySelector('[data-close]').onclick = () => dialog.close();dialog.onclose = () => window.AieyesMotion ? AieyesMotion.removeAfterExit(dialog) : dialog.remove();
    let busy = false;dialog.oncancel = (event) => {if (busy) event.preventDefault();};
    async function act(row, action) {
      if (busy) return;busy = true;const source = sources.find((s) => s.id === row.dataset.hookRow),input = row.querySelector('[data-hook-toggle]');input.checked = hookState(source) !== 'disabled';dialog.querySelectorAll('button,input').forEach((el) => el.disabled = true);
      try {const rows = await api('sessions.hooks.' + action, { sourceId: source.id });const result = rows.find((r) => r.sourceId === source.id);if (result) {hookOverrides.set(source.id, { state: result.state, until: Date.now() + 35000 });row.querySelector('[data-hook-label]').textContent = hookLabels[result.state] ?? result.state;if (result.error) throw new Error(result.error);}row.querySelector('.error').hidden = true;}
      catch (error) {AieyesUI.showError(row.querySelector('.error'), String(error), AieyesI18n.t("会话监测设置失败"));row.querySelector('.error').hidden = false;} finally
      {busy = false;input.checked = hookState(source) !== 'disabled';dialog.querySelectorAll('button,input').forEach((el) => el.disabled = false);paintHooks();}
    }
    dialog.querySelectorAll('[data-hook-row]').forEach((row) => {const toggle = row.querySelector('[data-hook-toggle]');if (toggle) toggle.onchange = () => act(row, toggle.checked ? 'repair' : 'remove');const repair = row.querySelector('[data-hook-repair]');if (repair) repair.onclick = () => act(row, 'repair');});
  }
  function machineState(provider, id) {
    const sources = machineSources(provider, id).filter((s) => AieyesUI.sourceEnabled(state.settings, s)),rows = statusRows.filter((r) => r.machineId === id && r.accountKey.startsWith(provider + ':') && sources.some((s) => s.id === r.sourceId));
    const names = state.settings.accounts.filter((a) => a.provider === provider && rows.some((r) => r.accountKey === accountKey(a) && r.current === true)).map((a) => a.name);
    const identities = [...new Map(rows.filter((r) => r.identity).sort((a, b) => Number(Boolean(b.error)) - Number(Boolean(a.error)) || (a.checkedAt ?? 0) - (b.checkedAt ?? 0)).map((r) => [r.identity.key, r])).values()];
    return { sources, rows, text: identities.length ? ['qoder', 'qoder-cn'].includes(provider) ? identities.map((r) => identityText(r, true)).join('；') : identityText(identities[0]) : rows.some((r) => r.authenticated === true) ? AieyesI18n.t("登录有效 · 账户身份待确认") : names.length ? AieyesI18n.t("正在使用 ") + names.join('、') : rows.some(loggedIn) ? AieyesI18n.t("已登录，尚未选用") : !rows.length || rows.some((r) => r.current == null || r.credential == null || r.error) ? AieyesI18n.t("登录状态待确认") : AieyesI18n.t("未登录") };
  }
  async function setDeviceEnabled(id, enabled) {const next = structuredClone(state.settings);AieyesUI.setCollection(next, id, enabled);await commit(next);renderSettings(false);}
  function navigate(target = {}) {
    const account = state.settings.accounts.find((a) => accountKey(a) === target.accountKey);
    state.settingsAgent = AieyesUI.agentProvider(account?.provider ?? target.provider ?? state.settingsAgent);
    if (!configurations().some((a) => a.provider === state.settingsAgent)) state.settingsAgent = 'codex';
    detailKey = account ? accountKey(account) : '';showCodex = false;showAgy = false;directorySelection = null;
    try {localStorage.setItem('aieyes.settings.agent', state.settingsAgent);} catch (_) {}
  }
  function entryIds() {
    return state.settings.appearance?.settingsAgentIds ?? configurations().filter(a => a.enabled || a.machineIds.length || state.settings.sources.some(s => AieyesUI.sameAgent(s.provider,a.provider)) || state.settings.accounts.some(row => AieyesUI.sameAgent(row.provider,a.provider))).map(a => a.provider);
  }
  function selectorHTML(agent) {
    const entries = entryIds(), rows = entries.map(id => configurations().find(a => a.provider === id)).filter(Boolean);
    const button = a => `<button type="button" data-settings-agent="${e(a.provider)}" tabindex="${a.provider === (rows.find(row => row.provider === agent?.provider) ?? rows[0])?.provider ? 0 : -1}" ${a.provider === agent?.provider ? 'class="active" aria-current="page"' : ''}>${providerMark(a.provider)}<span>${e(providers[a.provider] ?? a.provider)}</span></button>`;
    return `<nav class="settings-agent-selector" aria-label="${AieyesI18n.t("选择 Agent")}"><div class="agent-common agent-selector">${rows.map(button).join('')}</div><details class="agent-more"><summary aria-haspopup="dialog"><span class="agent-wide-label">${AieyesI18n.t("更多 Agent")}</span><span class="agent-narrow-label">${e(providers[agent?.provider] || AieyesI18n.t("选择 Agent"))}</span>${uiIcon('chevron')}</summary><div class="agent-picker-menu" role="dialog" aria-label="${AieyesI18n.t("选择 Agent")}"><input type="search" data-agent-search aria-label="${AieyesI18n.t("搜索 Agent")}" placeholder="${AieyesI18n.t("搜索 Agent")}"><div class="agent-picker-results">${[true,false].map(joined => `<section data-agent-picker-group><h4>${AieyesI18n.t(joined ? "已加入" : "未加入")}</h4>${(joined ? rows : configurations().filter(a=>!entries.includes(a.provider))).map(a => button(a).replace('data-settings-agent=', 'data-agent-choice=').replace(/ tabindex="-?\d+"/, '').replace('</span></button>', `</span><small>${AieyesI18n.t(joined ? "已加入" : "添加")}</small></button>`)).join('')}</section>`).join('')}<p data-agent-no-results hidden>${AieyesI18n.t("没有匹配项")}</p></div></div></details><button type="button" data-manage-agents>${AieyesI18n.t("管理 Agent")}</button></nav>`;
  }
  function manageEntries() {
    const dialog = quotaDialog(AieyesI18n.t("管理 Agent"), `<p class="muted">${AieyesI18n.t("移出会暂停采集，保留目录、账户和历史。定时唤醒由任务开关独立控制。")}</p><input type="search" id="agent-management-search" aria-label="${AieyesI18n.t("搜索 Agent")}" placeholder="${AieyesI18n.t("搜索 Agent")}"><div id="agent-management-list"></div>`);
    const search = dialog.querySelector('#agent-management-search'), list = dialog.querySelector('#agent-management-list');
    const draw = () => {
      list.innerHTML = [...entryIds().map(id=>configurations().find(a=>a.provider===id)).filter(Boolean),...configurations().filter(a=>!entryIds().includes(a.provider))].filter(a => ((providers[a.provider] || a.provider) + ' ' + a.provider).toLowerCase().includes(search.value.trim().toLowerCase())).map((a,index,all) => `${index === 0 || entryIds().includes(a.provider) !== entryIds().includes(all[index-1].provider) ? `${index ? '</div>' : ''}<h4>${AieyesI18n.t(entryIds().includes(a.provider) ? "已加入" : "未加入")}</h4><div class="account-list-box agent-manage-group">` : ''}<div class="list-row agent-order-row" data-order-agent="${e(a.provider)}" draggable="${entryIds().includes(a.provider) && !search.value}">${entryIds().includes(a.provider) && !search.value ? `<span class="agent-drag-handle" aria-hidden="true">${uiIcon('grip')}</span>` : ''}${providerMark(a.provider)}<span class="row-body">${e(providers[a.provider] || a.provider)}</span>${entryIds().includes(a.provider) && !search.value ? `<button data-agent-move="${e(a.provider)}" data-direction="-1" aria-label="${AieyesI18n.t("上移 Agent")}" ${entryIds().indexOf(a.provider) === 0 ? 'disabled' : ''}>${uiIcon('up')}</button><button data-agent-move="${e(a.provider)}" data-direction="1" aria-label="${AieyesI18n.t("下移 Agent")}" ${entryIds().indexOf(a.provider) === entryIds().length-1 ? 'disabled' : ''}>${uiIcon('down')}</button>` : ''}<button type="button" data-agent-manage="${e(a.provider)}" data-visible="${!entryIds().includes(a.provider)}">${AieyesI18n.t(entryIds().includes(a.provider) ? "移出并暂停采集" : "添加")}</button></div>${index === all.length - 1 ? '</div>' : ''}`).join('');
      const saveOrder = async (order, focus) => { if(state.settingsSaving)return; state.settingsSaving=true; try {accept(await api('agents.manage',{order})); markSaved();} catch(error){notify(String(error.message||error),'error');} finally {state.settingsSaving=false;renderSettings(false);draw();list.querySelector(`[data-agent-move="${CSS.escape(focus)}"]`)?.focus();} };
      list.querySelectorAll('[data-agent-move]').forEach(button=>button.onclick=()=>{const order=[...entryIds()],index=order.indexOf(button.dataset.agentMove),target=index+Number(button.dataset.direction); if(target<0||target>=order.length)return; [order[index],order[target]]=[order[target],order[index]];void saveOrder(order,button.dataset.agentMove);});
      let dragged='';list.querySelectorAll('[draggable=true]').forEach(row=>{row.ondragstart=event=>{dragged=row.dataset.orderAgent;event.dataTransfer.setData('text/plain',dragged);};row.ondragover=event=>event.preventDefault();row.ondrop=event=>{event.preventDefault();const order=[...entryIds()],from=order.indexOf(dragged),to=order.indexOf(row.dataset.orderAgent);if(from<0||to<0)return;order.splice(from,1);order.splice(to,0,dragged);void saveOrder(order,dragged);};});
      list.querySelectorAll('[data-agent-manage]').forEach(button => button.onclick = async () => {
        if (state.settingsSaving) return;
        state.settingsSaving = true;list.querySelectorAll('button').forEach(el => el.disabled = true);
        try {
          const provider = button.dataset.agentManage, visible = button.dataset.visible === 'true';
          accept(await api('agents.manage', {provider, visible}));markSaved();
          if (visible) navigate({provider});else if (state.settingsAgent === provider) state.settingsAgent = entryIds()[0] || '';
          renderSettings(false);draw();list.querySelector(`[data-agent-manage="${CSS.escape(provider)}"]`)?.focus();backgroundRefresh();
        } catch (error) {notify(AieyesI18n.message(error.message || String(error)), 'error');draw();}
        finally {state.settingsSaving = false;renderSettings(false);}
      });
    };
    search.oninput = draw;draw();search.focus();
  }
  document.addEventListener('pointerdown', event => {document.querySelectorAll('.agent-more[open]').forEach(menu => {if (!menu.contains(event.target)) menu.open = false;});});
  function bindSelector() {
    document.querySelectorAll('[data-manage-agents]').forEach(button => button.onclick = manageEntries);
    const more = document.querySelector('.agent-more');if (!more) return;
    document.querySelectorAll('[data-agent-empty-pick]').forEach((button) => button.onclick = () => {more.open = true;more.scrollIntoView({ block: 'nearest' });});
    const search = more.querySelector('[data-agent-search]');
    function positionPicker() {
      if (!more.open) return;
      const box = more.getBoundingClientRect();
      const top = document.querySelector('#titlebar:not([hidden])')?.getBoundingClientRect().bottom ?? 0;
      const above = box.top - top, below = innerHeight - box.bottom;
      more.toggleAttribute('data-above', below < 335 && above > below);
      more.style.setProperty('--picker-space', Math.max(72, Math.max(above, below) - 72) + 'px');
    }
    more.addEventListener('toggle', () => {
      if (more.open) {positionPicker();search.focus({ preventScroll: true });}
    });
    more.addEventListener('keydown', event => {
      const choices = [...more.querySelectorAll('[data-agent-choice]:not([hidden])')].filter(b => b.getClientRects().length);
      if (!choices.length || !more.open) return;
      const index = choices.indexOf(event.target);
      if (event.key === 'Enter' && event.target === search && !event.isComposing) {
        event.preventDefault();
        if (entryIds().includes(choices[0].dataset.agentChoice)) choices[0].click();
        else choices[0].focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();event.stopPropagation();
        const next = index + (event.key === 'ArrowDown' ? 1 : -1);
        (next < 0 ? search : choices[Math.min(next, choices.length - 1)]).focus();
      }
    });
    more.querySelectorAll('[data-agent-choice]').forEach(button => button.onclick = () => run(async () => { const provider=button.dataset.agentChoice; if(!entryIds().includes(provider)) accept(await api('agents.manage',{provider,visible:true})); navigate({provider});renderSettings();}));
    search.oninput = () => { more.querySelectorAll('[data-agent-choice]').forEach(button => button.hidden = !(button.textContent + ' ' + button.dataset.agentChoice).toLowerCase().includes(search.value.trim().toLowerCase())); more.querySelectorAll('[data-agent-picker-group]').forEach(group=>group.hidden=![...group.querySelectorAll('button')].some(b=>!b.hidden)); more.querySelector('[data-agent-no-results]').hidden=[...more.querySelectorAll('[data-agent-choice]')].some(b=>!b.hidden); };
    more.addEventListener('keydown', event => {if (event.key === 'Escape') {event.preventDefault();event.stopPropagation();more.open = false;more.querySelector('summary').focus();}});
    more.addEventListener('focusout', () => setTimeout(() => {if (!more.contains(document.activeElement)) more.open = false;},0));
  }
  // Collapsed by default; the disclosure remembers the user's later choice.
  let joinedOnly = false;
  function capabilityMatrixHTML() {
    const t = AieyesI18n.t,columns = AieyesUI.capabilityColumns;
    const names = { history: t("历史用量"), quota: t("账户额度"), api: t("API 配置"), sessions: t("会话状态"), wakeup: t("定时唤醒") };
    const labels = { ready: t("已启用"), setup: t("支持"), unsupported: t("不支持"), unneeded: t("无需") };
    const cell = (provider, capability) => {
      const value = AieyesUI.capabilityState(state.settings, provider, capability, state.dashboard?.quotas),name = (providers[provider] ?? provider) + ' · ' + names[capability] + ' · ' + labels[value];
      return `<td>${['unsupported','unneeded'].includes(value) ? `<span class="capability-cell" data-capability-state="${value}" title="${e(name)}">${value === 'unsupported' ? '—' : labels[value]}</span>` : `<button type="button" class="capability-cell" data-capability-state="${value}" data-capability="${capability}" data-capability-provider="${e(provider)}" aria-label="${e(name)}">${labels[value]}</button>`}</td>`;
    };
    const joined = entryIds(), total = window.AieyesContract.agentProviders.length;
    const enabled = configurations().filter(a => a.enabled).length;
    const rows = window.AieyesContract.agentProviders.map((provider) => `<tr ${joinedOnly && !joined.includes(provider) ? 'hidden' : ''} data-capability-row="${e(provider)}"><th scope="row"><span class="capability-agent">${providerMark(provider)}<span>${e(providers[provider] ?? provider)}</span></span></th>${columns.map((c) => cell(provider, c)).join('')}</tr>`).join('');
    return `<details class="settings-disclosure capability-matrix" id="capability-matrix" data-persist-disclosure="settings:capability-matrix" ${disclosureOpen('settings:capability-matrix', false) ? 'open' : ''}><summary><strong>${t("接入能力一览")}</strong><span class="count">${t("已启用 {0} / {1} 个 Agent",enabled,total)}</span></summary><div class="settings-section-body">
      <div class="between capability-filters"><div class="segmented"><button type="button" data-matrix-filter="joined" aria-pressed="${joinedOnly}">${t("已加入")} (${joined.length})</button><button type="button" data-matrix-filter="all" aria-pressed="${!joinedOnly}">${t("全部")} (${total})</button></div><small class="muted">${t("已启用 · 支持：点击配置 · — 不支持 · 无需配置")}</small></div><div class="table-scroll" role="region" aria-label="${t("接入能力一览")}" tabindex="0"><table><thead><tr><th scope="col">Agent</th>${columns.map((c) => `<th scope="col">${names[c]}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></div></details>`;
  }
  function bindCapabilityMatrix() {
    const filters = document.querySelectorAll('[data-matrix-filter]');
    filters.forEach(button => button.onclick = () => {
      joinedOnly = button.dataset.matrixFilter === 'joined';
      filters.forEach(b => b.setAttribute('aria-pressed',String(b === button)));
      const joined = entryIds();
      document.querySelectorAll('[data-capability-row]').forEach(row => row.hidden = joinedOnly && !joined.includes(row.dataset.capabilityRow));
    });
    document.querySelectorAll('[data-capability]').forEach((button) => button.onclick = () => {
      const capability = button.dataset.capability,provider = button.dataset.capabilityProvider;
      if (capability === 'wakeup') {void openSettings({ category: 'wakeups' });return;}
      void openSettings({ category: 'integrations', provider, section: { history: 'machines', sessions: 'machines', quota: 'accounts', api: 'api' }[capability] });
    });
  }
  function integrationsHTML() {
    state.settingsAgent = AieyesUI.agentProvider(state.settingsAgent);
    const agent = configurations().find((a) => a.provider === state.settingsAgent) ?? configurations()[0];
    if (!agent || (!entryIds().length && !detailKey)) return capabilityMatrixHTML() + selectorHTML(null) + `<div class="card agent-empty">${AieyesUI.emptyStateHTML({ icon: 'sources', title: AieyesI18n.t("还没有接入 Agent"), message: AieyesI18n.t("接入后，Aieyes 读取它在本机或服务器上的日志统计用量；登录账户后还能显示额度和重置时间。"), action: `<button type="button" class="primary" data-agent-empty-pick>${AieyesI18n.t("选择要接入的 Agent…")}</button>` })}</div>`;
    state.settingsAgent = agent.provider;
    let body;
    if (directorySelection) body = agentsHTML();else
    if (showCodex || showAgy || state.settings.accounts.some((a) => accountKey(a) === detailKey)) body = accountsHTML();else
    {
      const section = (key, title, detail, content, opened = false) => `<details class="settings-disclosure" id="agent-section-${key}" data-agent-detail="settings:${agent.provider}:${key}" data-persist-disclosure="settings:${agent.provider}:${key}" ${disclosureOpen('settings:' + agent.provider + ':' + key, opened) ? 'open' : ''}><summary><strong>${title}</strong><small>${e(detail)}</small></summary><div class="settings-section-body">${content}</div></details>`;
      body = `<section class="card agent-integration-header" data-provider="${e(agent.provider)}"><div class="between"><h2>${providerMark(agent.provider)} ${e(providers[agent.provider])}</h2><label><input type="checkbox" role="switch" data-agent-enable="${e(agent.provider)}" ${state.settingsSaving ? 'disabled' : ''} ${agent.enabled ? 'checked' : ''}>${AieyesI18n.t("启用")}</label></div>${agent.provider === 'codex' && state.chatgptWorkInstalled ? `<p class="muted tiny" data-work-installed>${AieyesI18n.t("本机已安装 ChatGPT Work，会话与用量单独显示，账户和额度与 Codex 共用。")}</p>` : ''}</section>`;
      if (['pi', 'omp'].includes(agent.provider)) body += helpHTML(AieyesI18n.t("额度"), AieyesI18n.t("额度由当前模型服务商提供。"));
      if (agent.provider === 'trae') body += helpHTML(AieyesI18n.t("Trae 会话"), AieyesI18n.t("Trae IDE 的对话保存在加密数据库中，不会读取。trae-cli 的会话和 Token 用量来自所添加目录中的 trajectories 文件夹。"));
      // One card holds every section on Windows and Linux alike; each section is a disclosure row inside it.
      body += '<section class="card agent-settings-group">';
      body += section('accounts', AieyesI18n.t("账户"), AieyesI18n.t("{0} 个账户", state.settings.accounts.filter(a => AieyesUI.sameAgent(a.provider, agent.provider) && !a.archived).length), accountsHTML(false), true);
      const quotaTypes = quotaDisplayChoices(agent.provider), hidden = state.settings.hiddenQuotaTypes ?? [];
      if (quotaTypes.length > 1 || quotaTypes.some(type => hidden.some(row => row.provider === type.provider && row.id === type.id))) {
        // Collapsed sections still say how they are set up.
        const shownTypes = quotaTypes.filter(type => !hidden.some(row => row.provider === type.provider && row.id === type.id)).map(type => AieyesI18n.message(type.label));
        body += section('quota-display', AieyesI18n.t("额度显示"), shownTypes.length ? AieyesI18n.t("显示 {0}", shownTypes.join(AieyesI18n.t("、"))) : AieyesI18n.t("全部隐藏"), `<p class="muted tiny">${AieyesI18n.t("应用于此 Agent 的所有账户。隐藏后仍会查询额度。")}</p><div class="quota-display-options">${quotaTypes.map(type => `<label><input type="checkbox" role="switch" data-quota-display="${e(type.id)}" ${hidden.some(row => row.provider === type.provider && row.id === type.id) ? '' : 'checked'} ${state.settingsSaving ? 'disabled' : ''}>${e(AieyesI18n.message(type.label))}</label>`).join('')}</div>`);
      }
      if (agent.provider === 'antigravity') body += section('orchestrator', 'Orchestrator', AieyesI18n.t("第三方模型"), '<div data-agy-orchestrator></div>');
      const apiProvider = AieyesUI.featureProvider(agent.provider, 'api');
      if (apiProvider) {
        const nativeApiSources = state.settings.sources.filter((s) => s.provider === apiProvider && !s.hostId && !s.subscription && s.machineBinding !== 'unbound');
        const protocol = apiProvider === 'claude' ? 'Anthropic Messages' : 'Chat Completions';
        body += section('api', AieyesI18n.t("API 连接"), apiProvider === 'codex' ? ((state.settings.codexApis ?? []).length ? AieyesI18n.t("{0} 个连接", (state.settings.codexApis ?? []).length) : AieyesI18n.t("未添加")) : AieyesI18n.t("自定义模型"), apiProvider === 'codex' ? window.AieyesCodexAPI?.html() ?? '' : `<div class="actions native-api-actions">${nativeApiSources.map((s) => `<button type="button" data-native-api="${e(s.id)}">${AieyesI18n.t("{0} · 配置 API", e(AieyesUI.sourceDisplayName(s)))}</button>`).join('')}${!nativeApiSources.length ? `<p class="muted">${AieyesI18n.t("先在机器与目录中添加本机数据目录。")}</p>` : ''}${helpHTML(AieyesI18n.t("API 连接"), AieyesI18n.t("验证 {0} 端点后，保存到本机 {1} 配置并设为默认模型。已有配置会备份，Key 保存在原生配置文件中。", protocol, providers[apiProvider]))}</div>`);
      }
      const nativeApis = window.AieyesAccountScan?.list(agent.provider, 'api') ?? '';
      if (nativeApis) body += nativeApis;
      if (AieyesUI.agentSupports(agent.provider, 'machines', state.settings)) body += section('machines', AieyesI18n.t("机器与目录"), machinesSummary(agent), agentsHTML(true));
      if (AieyesUI.agentSupports(agent.provider, 'valuation', state.settings)) body += section('valuation', AieyesI18n.t("估值与采样"), valuationSummary(agent.provider), `<button type="button" data-agent-estimates="${e(agent.provider)}">${AieyesI18n.t("管理估值与采样")}</button>`);
      body += '</section>';
    }
    return `<div class="settings-layout agent-settings-layout">${capabilityMatrixHTML()}${selectorHTML(agent)}<div class="settings-subpage" data-agent-section="${e(agent.provider)}">${body}</div></div>`;
  }
  function directoryLinks(provider, machine) {
    if (machine === 'local' || !state.settings.hosts.some((h) => h.id === machine)) return '';
    const sources = machineSources(provider, machine),accounts = state.settings.accounts.filter((a) => !a.archived && a.provider === provider && sources.some((s) => linked(a, s)));
    const buttons = accounts.map((a) => `<button type="button" data-directory-account="${e(accountKey(a))}" data-machine="${e(machine)}">${e(accounts.length === 1 ? AieyesI18n.t("账户前置命令") : a.name)}</button>`).join('');
    return `<div class="actions directory-shortcuts"><button type="button" data-directory-shell="${e(machine)}">${AieyesI18n.t("远程 Shell 设置")}</button>${accounts.length > 1 ? `<details class="directory-command-details"><summary>${AieyesI18n.t("账户前置命令")}</summary><div class="actions">${buttons}</div></details>` : buttons || `<button type="button" data-directory-add-account="${e(provider)}">${AieyesI18n.t("添加账户")}</button>`}</div>`;
  }
  function agentsHTML(embedded = false) {
    if (directorySelection) {const { provider, machine } = directorySelection,unbound = machine !== 'local' && !state.settings.hosts.some((h) => h.id === machine),sources = directorySources(provider, machine);return `<section class="card directory-settings-group"><div class="between account-detail-bar"><button type="button" id="directories-back" class="back-link">${uiIcon('back')}${AieyesI18n.t("返回 Agent 接入")}</button></div><div class="directory-head"><h2>${providerMark(provider)} <span>${e(providers[provider])} · ${e(deviceName(machine))}</span></h2></div><div class="account-list-box">${sources.map((s) => `<div class="list-row"><code class="row-body">${e(s.path)}</code>${s.machineBinding === 'unbound' ? `<span class="muted">${AieyesI18n.t("机器未绑定")}</span><button data-source-rebind="${e(s.id)}">${AieyesI18n.t("重新绑定机器")}</button>` : `<button data-source-advanced="${e(s.id)}">${AieyesI18n.t("编辑目录")}</button>`}<button class="danger" data-source-remove="${e(s.id)}">${AieyesI18n.t("移除目录配置")}</button></div>`).join('')}${sources.length ? (unbound ? '' : `<div class="account-list-foot"><button data-source-add="${e(provider)}" class="tinted">${AieyesI18n.t("添加目录")}</button></div>`) : `<div class="account-list-empty"><p class="muted">${AieyesI18n.t("配置采集位置，原文件保留。")}</p>${unbound ? '' : `<button data-source-add="${e(provider)}" class="tinted">${AieyesI18n.t("添加目录")}</button>`}</div>`}</div>${sources.length ? `<p class="muted tiny directory-note">${AieyesI18n.t("配置采集位置，原文件保留。")}</p>` : ''}${directoryLinks(provider, machine)}</section>`;}
    return rawConfigurations().filter((a) => a.provider === AieyesUI.featureProvider(state.settingsAgent, 'machines')).map((raw) => {
      const a = { ...raw, enabled: configurations().find((group) => AieyesUI.sameAgent(group.provider, raw.provider))?.enabled ?? raw.enabled };
      const unbound = [...new Set(state.settings.sources.filter((s) => s.provider === a.provider && s.machineBinding === 'unbound').map((s) => s.hostId))].filter((id) => !state.settings.hosts.some((h) => h.id === id)).map((id) => ({ id, name: state.settings.sources.find((s) => s.hostId === id)?.lastMachineName ?? id, unbound: true, enabled: false }));
      const hosts = [{ id: 'local', name: AieyesI18n.t("本机"), enabled: state.settings.localDeviceEnabled !== false }, ...state.settings.hosts, ...unbound];
      return `<section class="card agent-setup" id="agent-machines">${embedded ? '' : `<h2>${AieyesI18n.t("机器与目录")}</h2>`}<fieldset class="agent-machines"><legend>${AieyesI18n.t("所在机器 · 可多选")}</legend><div class="agent-machines-box">${hosts.map((h) => {
        const sources = directorySources(a.provider, h.id),current = machineState(a.provider, h.id);
        const managementSource = current.sources.find(s => a.provider === 'antigravity' && s.agyHomeId) ?? current.sources.find(s => current.rows.some(r => r.sourceId === s.id && (r.current === true || r.credential === true))) ?? current.sources[0];
        const actions = (managementSource ? [managementSource] : []).map((source) => (a.provider === 'antigravity' ? `<button data-device-manage="${e(source.id)}" data-provider="antigravity" data-intent="login" title="${e(source.path)}">${AieyesI18n.t("登录")}</button><button data-device-manage="${e(source.id)}" data-provider="antigravity" data-intent="switch" title="${e(source.path)}">${AieyesI18n.t("切换账户")}</button><button data-agy-login="${e(source.id)}" title="${e(source.path)}">${AieyesI18n.t("检查现有登录")}</button>` : '') + (a.provider === 'codex' ? `<button data-device-manage="${e(source.id)}" data-provider="codex" data-intent="login" title="${e(source.path)}">${AieyesI18n.t("登录")}</button><button data-device-manage="${e(source.id)}" data-provider="codex" data-intent="switch" title="${e(source.path)}">${AieyesI18n.t("切换账户")}</button>` : '')).join('');
        return `<div class="agent-machine list-row"><label><input type="checkbox" data-agent-machine="${e(a.provider)}" ${state.settingsSaving || !a.enabled || h.unbound ? 'disabled' : ''} value="${e(h.id)}" ${!h.unbound && a.machineIds.includes(h.id) ? 'checked' : ''}>${e(h.name || h.target)}${h.unbound ? AieyesI18n.t(" · 机器未绑定") : h.enabled ? '' : AieyesI18n.t(" · 采集已暂停")}</label><span class="row-body tiny muted machine-current" data-machine-current="${e(h.id)}" data-provider="${e(a.provider)}" title="${e(current.text)}">${h.unbound ? '' : e(current.text)}</span><button data-machine-directories="${e(a.provider)}" data-machine="${e(h.id)}">${AieyesI18n.t("目录 {0}", sources.length)}</button>${h.unbound ? '' : hooksHTML(a.provider, h.id)}${automaticMachineHTML(a.provider, h.id)}${h.unbound ? '' : `<details class="machine-menu"><summary aria-label="${AieyesI18n.t("{0}操作", e(h.name || h.target))}">⋯</summary><div class="machine-menu-body">${actions || `<p class="tiny muted">${AieyesI18n.t("请启用此机器的采集并配置日志目录。")}</p>`}<button data-device-enabled="${e(h.id)}" data-enabled="${!h.enabled}">${h.enabled ? AieyesI18n.t("暂停 Agent 采集") : AieyesI18n.t("恢复 Agent 采集")}</button></div></details>`}</div>`;
      }).join('')}<div class="account-list-foot">${['qoder', 'qoder-cn'].includes(a.provider) ? `<button data-machine-account-refresh="${e(a.provider)}" ${statusLoading || !a.enabled ? 'disabled' : ''}>${statusLoading ? AieyesI18n.t("检查中…") : AieyesI18n.t("刷新账户状态")}</button>` : ''}<button data-agent-host>${AieyesI18n.t("添加 SSH 主机")}</button></div></div></fieldset>${!hosts.some((h) => !h.unbound && h.enabled) ? `<p class="muted tiny agent-machines-note">${AieyesI18n.t("暂无可采集机器，请在服务器设置开启 Agent 采集。")}</p>` : a.machineIds.some((id) => hosts.some((h) => !h.unbound && h.id === id)) ? '' : `<p class="muted tiny agent-machines-note">${AieyesI18n.t("未选择机器，暂不采集。")}</p>`}</section>`;
    }).join('');
  }
  function accountsHTML(includeAPI = true) {
    if (showCodex) return `<button type="button" id="accounts-back" class="back-link">${uiIcon('back')}${AieyesI18n.t("返回账户")}</button>` + window.AieyesCodexAuth.html();
    if (showAgy) return `<button type="button" id="accounts-back" class="back-link">${uiIcon('back')}${AieyesI18n.t("返回账户")}</button>` + window.AieyesAgyAuth.html();
    const detail = state.settings.accounts.find((a) => accountKey(a) === detailKey);
    if (detail) return detailsHTML(detail);
    const row = (a) => {
      const identity = identityText(statusRows.find((r) => r.accountKey === accountKey(a) && r.current === true && r.identity));
      return `<div class="list-row account-location"><div class="row-body"><strong>${e(a.name)}</strong><span class="device-chips" data-account-summary="${e(accountKey(a))}">${deviceChipsHTML(a)}</span><small data-account-identity="${e(accountKey(a))}" class="account-identity"${identity ? '' : ' hidden'}>${e(identity)}</small></div><button data-account-edit="${e(accountKey(a))}" aria-label="${e(AieyesI18n.t("设置 {0}", a.name))}">${AieyesI18n.t("设置")}</button></div>`;
    };
    const groups = configurations().filter((config) => config.provider === state.settingsAgent);
    const archived = state.settings.accounts.filter((a) => a.archived && AieyesUI.sameAgent(a.provider, state.settingsAgent));
    return syncHTML() + groups.map((config) => {
      const active = state.settings.accounts.filter((a) => AieyesUI.sameAgent(a.provider, config.provider) && !a.archived);
      const addButton = linkOnly(config.provider) ? '' : `<button data-account-add="${e(config.provider)}" class="tinted" ${config.enabled ? '' : 'disabled'}>${AieyesI18n.t("添加账户")}</button>`;
      const disabledAddHint = !config.enabled && !linkOnly(config.provider) ? `<p class="tiny muted">${AieyesI18n.t("请先在上方开启此 Agent 后再添加账户。")}</p>` : '';
      const extras = (config.provider === 'claude' ? claudeKeychainHTML() : '') + (config.provider === 'copilot' ? copilotAuthHTML(config.enabled) : '') + (['qoder', 'qoder-cn'].includes(config.provider) ? qoderCliHTML(config.enabled, config.provider) : '') + usagePagesHTML(config.provider);
      const listHTML = active.length
        ? active.map(row).join('') + extras + (addButton ? `<div class="account-list-foot">${addButton}${disabledAddHint}</div>` : '')
        : `<div class="account-list-empty">${AieyesUI.emptyStateHTML({ compact: true, icon: 'account', title: AieyesI18n.t("尚未添加账户"), message: linkOnly(config.provider) ? '' : AieyesI18n.t("登录账户后，总览显示它的额度和重置时间。"), action: addButton + disabledAddHint })}</div>` + extras;
      return `<section class="card account-agent-group" id="agent-accounts"><div class="account-list-box">${listHTML}</div>${['workbuddy', 'codebuddy'].includes(config.provider) ? `<details class="account-secondary-disclosure"><summary><span>${AieyesI18n.t("登录查看余额（可选）")}</span></summary><div class="account-secondary-body"><p class="muted">${AieyesI18n.t("可选登录，使用非公开接口；可随时退出登录。仅用于查看余额。")}</p><button data-buddy-login="${e(config.provider)}" ${config.enabled ? '' : 'disabled'}>${AieyesI18n.t("登录查看余额")}</button></div></details>` : ''}${window.AieyesAccountScan?.list(config.provider, 'login') ?? ''}</section>`;
    }).join('') + (
    includeAPI && state.settingsAgent === 'codex' ? window.AieyesCodexAPI?.html() ?? '' : '') + (
    archived.length ? `<details class="card account-secondary-disclosure" data-agent-detail="archived-accounts"><summary><span>${AieyesI18n.t("已归档账户")}</span><span class="count">${archived.length}</span></summary><div class="account-secondary-list">${archived.map((a) => `<div class="list-row"><span class="row-body">${e(providers[a.provider])} · ${e(a.name)}</span><button data-account-restore="${e(accountKey(a))}">${AieyesI18n.t("恢复")}</button><button class="danger" data-account-delete="${e(accountKey(a))}">${AieyesI18n.t("删除账户")}</button></div>`).join('')}</div></details>` : '') + (
    cleanupRows.length ? `<details class="card account-secondary-disclosure" data-agent-detail="abandoned-tasks"><summary><span>${AieyesI18n.t("已解除管理的远端任务（可能仍在运行）")}</span><span class="count">${cleanupRows.length}</span></summary><div class="account-secondary-list">${cleanupRows.map((r) => `<div class="list-row"><div class="row-body"><h3>${e(r.name)}</h3>${r.tasks.map((t) => `<p>${e(t.name)} · ${e(AieyesUI.machineLabel(t))} · <code>${e(t.root)}</code></p>`).join('')}</div></div>`).join('')}</div></details>` : '');
  }
  // Copilot: offered until a GitHub token from a file, the environment or a grant is attributed to an account.
  function copilotAuthHTML(enabled) {
    if ((state.settings.nativeConnections ?? []).some((r) => r.provider === 'copilot' && r.machineId === 'local' && r.hasCredential && r.status === 'observed' && r.accountKey)) return '';
    if (copilotDeviceFlow === null) {void loadCopilotCapability();return '';}
    return `<div class="list-row" data-copilot-auth-row><div class="row-body"><small>${AieyesI18n.t(copilotDeviceFlow ? "未找到 GitHub 登录，授权后显示 Copilot 额度" : "在 Copilot 中登录后自动显示额度")}</small></div><button type="button" data-copilot-auth ${enabled ? '' : 'disabled'}>${copilotDeviceFlow ? AieyesI18n.t("GitHub 授权") : AieyesI18n.t("GitHub 登录说明")}</button></div>`;
  }
  // Trae keeps its login encrypted in the IDE: one button per edition opens the official usage page.
  function usagePagesHTML(provider) {
    const pages = usagePages(provider);
    if (!pages.length) return '';
    return `<div class="list-row" data-usage-pages><div class="row-body"><small>${e(window.AieyesContract.subscriptions[pages[0]].hint)}</small></div>${pages.map((p) => `<button type="button" data-usage-page="${e(p)}">${AieyesI18n.t("{0} 官方用量页", e(providers[p]))}</button>`).join('')}</div>`;
  }
  // macOS only: core records the one-time Keychain answer; the token itself stays in core memory.
  function claudeKeychainHTML() {
    const k = state.settings.claudeKeychain;
    if (!k?.askedAt) return '';
    const text = k.granted ? AieyesI18n.t("钥匙串已获授权，显示官方额度") : k.result === 'missing' ? AieyesI18n.t("未登录或使用 API key，仍可查看本地用量") : AieyesI18n.t("已拒绝钥匙串授权，仍可查看本地用量");
    return `<div class="list-row" data-claude-keychain-status="${e(k.result || (k.granted ? 'granted' : 'denied'))}"><div class="row-body"><small>${text}</small></div>${k.granted ? '' : `<button type="button" data-claude-keychain>${AieyesI18n.t("重新授权")}</button>`}</div><p class="error" data-claude-keychain-error role="alert" hidden></p>`;
  }
  function syncContent() {return (statusError ? `<div class="error" id="account-status-error" role="alert">${e(statusError)} <button data-account-retry-status>${AieyesI18n.t("重试读取")}</button></div>` : '') + (syncMessage ? `<div class="error">${e(syncMessage)} <button data-deployment-sync>${AieyesI18n.t("重试同步")}</button></div>` : '');}
  function syncHTML() {return `<div data-account-sync>${syncContent()}</div>`;}
  function legacyCommand(s) {return s.quotaPreCommand || state.settings.hosts.find((h) => h.id === s.hostId)?.preCommand || '';}
  function deviceCommand(a, id) {const configured = a.deviceSettings?.find((d) => d.machineId === id);if (configured) return configured.preCommand;const values = [...new Set(state.settings.sources.filter((s) => s.provider === a.provider && machineId(s) === id).map(legacyCommand))];return values.length === 1 ? values[0] : '';}
  const draftValue = (a, field, fallback) => accountDrafts.get(accountKey(a) + ':' + field) ?? fallback;
  function queueAccountField(a, field, value) {
    const key = accountKey(a),draftKey = key + ':' + field;
    accountDrafts.set(draftKey, value);pendingSaves++;
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      try {
        if (field === 'name' && !String(value).trim()) throw new Error(AieyesI18n.t("请输入账户名称"));
        if (field === 'quotaRefreshSeconds' && value !== '' && (!/^\d+$/.test(String(value)) || Number(value) < 5 || Number(value) > 86400)) throw new Error(AieyesI18n.t("查询间隔范围为 5–86400 秒"));
        const next = structuredClone(state.settings),row = next.accounts.find((a) => accountKey(a) === key);if (!row) throw new Error(AieyesI18n.t("账户已移除"));
        if (field.startsWith('command:')) {const machine = field.slice(8);row.deviceSettings = (row.deviceSettings ?? []).filter((d) => d.machineId !== machine);row.deviceSettings.push({ machineId: machine, preCommand: value });} else
        if (field.startsWith('quotaResetNotifications.')) {const kind = field.split('.')[1];row.quotaResetNotifications = { ...row.quotaResetNotifications, [kind]: value === 'inherit' ? null : value === 'on' };} else
        row[field] = field === 'quotaRefreshSeconds' ? value === '' ? null : Number(value) : field === 'name' ? value.trim() : value;
        await commit(next);accountErrors.delete(draftKey);
        if (accountDrafts.get(draftKey) === value) accountDrafts.delete(draftKey);
      } catch (error) {accountErrors.set(draftKey, error.message ?? String(error));} finally
      {pendingSaves--;repaint();}
    });return saveQueue;
  }
  function resetPreferencesHTML(a) {
    if (!AieyesUI.supports(a.provider, 'quotaReset', state.settings)) return '';
    if (state.settings.sources.some((s) => linked(a, s) && s.subscription?.mode === 'api') && a.provider === 'grok') return '';
    return [['unexpected', AieyesI18n.t("提前重置提醒"), true], ['natural', AieyesI18n.t("到期重置提醒"), false]].map(([kind, label, fallback]) => {
      const current = a.quotaResetNotifications?.[kind],selected = draftValue(a, 'quotaResetNotifications.' + kind, current == null ? 'inherit' : current ? 'on' : 'off');
      const inherited = state.settings.quotaResetNotifications?.[kind] ?? fallback;
      return `<label>${label}<select data-account-reset="${kind}" data-account="${e(accountKey(a))}">${option('inherit', AieyesI18n.t("沿用全局 · ") + (inherited ? AieyesI18n.t("开启") : AieyesI18n.t("关闭")), selected)}${option('on', AieyesI18n.t("开启"), selected)}${option('off', AieyesI18n.t("关闭"), selected)}</select></label>`;
    }).join('');
  }
  function sourceStatusHTML(row) {
    return (row?.checkedAt ? `<small>${AieyesI18n.t("检查于 {0}", e(new Date(row.checkedAt * 1000).toLocaleString(AieyesI18n.locale)))}</small>` : '') + (row?.error || row?.note ? `<small>${e(AieyesI18n.message(row.error || row.note))}</small>` : '');
  }
  function sourceActionsHTML(a, s, row) {
    const active = AieyesUI.sourceEnabled(state.settings, s);
    if (a.provider === 'antigravity') {
      if (s.agyHomeId) {
        if (row?.current === true) return `<span class="account-active-pill">${AieyesI18n.t("正在使用")}</span>`;
        return `<button data-account-login="${e(accountKey(a))}" data-source="${e(s.id)}" data-intent="${row?.credential ? 'switch' : 'login'}" ${active ? '' : 'disabled'}>${row?.credential ? AieyesI18n.t("切换账户") : AieyesI18n.t("登录")}</button>`;
      }
      if (s.accountId === a.id) return `<button data-agy-login="${e(s.id)}" ${active ? '' : 'disabled'}>${AieyesI18n.t("登录 / 检查")}</button><button data-account-login="${e(accountKey(a))}" data-source="${e(s.id)}" data-intent="switch" ${active ? '' : 'disabled'}>${AieyesI18n.t("切换账户")}</button>`;
      return `<button data-account-login="${e(accountKey(a))}" data-source="${e(s.id)}" data-intent="login" ${active ? '' : 'disabled'}>${AieyesI18n.t("登录")}</button>`;
    }
    if (a.provider !== 'codex') return '';
    if (row?.current === true) return `<span class="account-active-pill">${AieyesI18n.t("正在使用")}</span>`;
    return `<button data-account-login="${e(accountKey(a))}" data-source="${e(s.id)}" data-intent="${row?.credential ? 'switch' : 'login'}" ${active ? '' : 'disabled'}>${row?.credential ? AieyesI18n.t("切换账户") : AieyesI18n.t("登录")}</button>`;
  }
  function openManagedAuth(provider, accountId = '', sourceId = '', intent = 'login') {
    if (provider === 'antigravity') {
      showCodex = false;showAgy = true;
      window.AieyesAgyAuth.open(accountId, sourceId, intent);
    } else {
      showAgy = false;showCodex = true;
      window.AieyesCodexAuth.open(accountId, sourceId, intent);
    }
    renderSettings(false);
  }
  function bindStatusActions() {
    document.querySelectorAll('[data-account-retry-status]').forEach((button) => button.onclick = () => refreshStatuses(true));
    document.querySelectorAll('[data-account-login]').forEach((b) => b.onclick = async () => {if (!(await flush())) return;const a = state.settings.accounts.find((a) => accountKey(a) === b.dataset.accountLogin);if (!a) return;if (b.dataset.intent === 'switch') {window.AieyesAccountTargets.open({ provider: a.provider, accountKey: accountKey(a), sourceId: b.dataset.source });return;}openManagedAuth(a.provider, a.id, b.dataset.source, b.dataset.intent);});
  }
  function detailsHTML(a) {
    const selected = AieyesUI.panelAccounts(shownQuotaSettings(), state.dashboard?.quotaOrder ?? []),isSelected = selected[a.provider]?.includes(accountKey(a));
    const hasQuota = AieyesUI.supports(a.provider, 'quota', state.settings);
    const priority = `<label>${AieyesI18n.t("优先查询位置")}<select data-account-priority="${e(accountKey(a))}">${option('', AieyesI18n.t("自动 · 优先本机"), draftValue(a, 'quotaSourceId', a.quotaSourceId) || '')}${state.settings.sources.filter((s) => linked(a, s)).map((s) => option(s.id, deviceName(machineId(s)) + ' · ' + AieyesUI.sourceDisplayName(s) + (AieyesUI.sourceEnabled(state.settings, s, true) ? '' : AieyesI18n.t(" · 已暂停")), draftValue(a, 'quotaSourceId', a.quotaSourceId) || '')).join('')}</select></label>`;
    const interval = `<label>${AieyesI18n.t("查询间隔（秒）")}<input id="account-interval" data-account-field="quotaRefreshSeconds" data-account="${e(accountKey(a))}" type="number" min="5" max="86400" value="${e(draftValue(a, 'quotaRefreshSeconds', a.quotaRefreshSeconds ?? ''))}" placeholder="${AieyesI18n.t("沿用全局 · {0} 秒", state.settings.refreshSeconds)}"></label>${['qoder', 'qoder-cn'].includes(a.provider) ? `<p class="muted tiny" data-quota-floor>${AieyesI18n.t("Qoder 系列额度查询会启动对应 CLI，最少每 10 分钟一次")}</p>` : ''}`;
    const quota = state.dashboard?.quotas?.find((q) => q.provider === a.provider && q.accountId === a.id);
    const connectAction = linkOnly(a.provider) ? `<button type="button" data-usage-page="${e(a.provider)}">${AieyesI18n.t("打开官方用量页")}</button>` : !['codex', 'antigravity'].includes(a.provider) ? `<button data-account-connect="${e(accountKey(a))}">${a.provider === 'deepseek' ? AieyesI18n.t("更新 API Key") : window.AieyesContract.subscriptions[a.provider] ? AieyesI18n.t("更新额度凭据") : AieyesI18n.t("连接机器")}</button>` : '';
    const content = `<div class="between account-detail-bar"><button type="button" id="account-detail-back" class="back-link">${uiIcon('back')}${AieyesI18n.t("返回账户")}</button><button id="account-status-refresh" ${statusLoading ? 'disabled' : ''}>${statusLoading ? AieyesI18n.t("检查中…") : AieyesI18n.t("刷新设备状态")}</button></div>
      <section class="card account-config"><div class="account-config-head"><h2>${providerMark(a.provider)} <span class="account-config-title">${e(a.name)}</span></h2><p class="device-chips" data-account-summary="${e(accountKey(a))}">${deviceChipsHTML(a)}</p></div>
      <label>${AieyesI18n.t("账户名称")}<input id="account-name" data-account-field="name" data-account="${e(accountKey(a))}" value="${e(draftValue(a, 'name', a.name))}"></label>
      ${hasQuota && quota?.error ? `<div class="error">${AieyesUI.errorHTML(quota.error, AieyesI18n.t("额度查询失败"))}</div>` : ''}
      ${hasQuota ? `<div class="account-setting-rows"><div class="setting-row"><label><input type="checkbox" role="switch" data-account-quota="${e(accountKey(a))}" ${draftValue(a, 'quotaEnabled', a.quotaEnabled) ? 'checked' : ''}>${AieyesI18n.t("显示并查询额度")}</label>${connectAction}</div><div class="setting-row"><div class="account-panel-toggle"><label><input type="checkbox" role="switch" data-account-panel="${e(accountKey(a))}" ${isSelected ? 'checked' : ''} ${!a.quotaEnabled ? 'disabled' : ''}>${AieyesI18n.t("在面板显示")}</label><span class="tiny muted account-panel-count" role="status">${AieyesI18n.t("已选 {0} 个账户", selected[a.provider]?.length ?? 0)}</span>${helpHTML(AieyesI18n.t("面板账户"), AieyesI18n.t("自动模式显示每类前 5 个账户。手动模式可留空；新增账户默认加入面板，可随时取消。"))}</div><button data-account-panel-manage>${AieyesI18n.t("调整面板选择")}</button></div></div>` : connectAction ? `<div class="actions">${connectAction}</div>` : ''}
      ${hasQuota && AieyesUI.hidesFreeQuota(state.settings, state.dashboard?.quotas, a) ? `<p class="muted tiny" data-free-quota-hint>${AieyesI18n.t("免费账户的额度卡片已按“高级”设置隐藏，仍会查询额度")}</p>` : ''}
      ${hasQuota ? `<details class="settings-details account-query-details" data-agent-detail="query:${e(accountKey(a))}" data-persist-disclosure="query:${e(accountKey(a))}" ${disclosureOpen('query:' + accountKey(a), false) ? 'open' : ''}><summary>${AieyesI18n.t("查询与提醒")}</summary><div class="account-query-fields">${priority}${interval}${resetPreferencesHTML(a)}</div></details>` : ''}
      <div class="account-archive-row"><label><input type="checkbox" role="switch" data-account-archive="${e(accountKey(a))}" ${draftValue(a, 'archived', a.archived) ? 'checked' : ''}>${AieyesI18n.t("归档账户")}</label><small class="muted">${AieyesI18n.t("归档后从总览隐藏并暂停额度查询，保留历史记录与机器登录，可随时恢复。")}</small><p class="muted tiny">${pendingSaves ? AieyesI18n.t("正在保存…") : ''}</p></div>
      <div data-account-save-errors="${e(accountKey(a))}">${[...accountErrors].filter(([key]) => key.startsWith(accountKey(a) + ':')).map(([key, message]) => `<div class="error">${AieyesUI.errorHTML(message, AieyesI18n.t("保存失败，输入已保留"))} <button data-account-retry="${e(key)}">${AieyesI18n.t("重试保存")}</button></div>`).join('')}</div>${syncHTML()}</section>` +
    machines(a.provider, true).map((id) => {
      const sources = state.settings.sources.filter((s) => s.provider === a.provider && machineId(s) === id),active = machines(a.provider).includes(id),rows = statuses(a, id);
      const resetRequired = a.deviceSettings?.some((d) => d.machineId === id && d.preCommandResetRequired);
      return `<section class="card account-device-section"><div class="account-device-head"><h3>${e(deviceName(id))}${active ? '' : AieyesI18n.t(" · 已暂停")}</h3><p class="muted tiny" data-device-summary="${e(id)}" data-account="${e(accountKey(a))}">${e(AieyesI18n.message(statusText(rows)))}</p></div>${sources.length ? `<div class="account-source-list">${sources.map((s) => {const r = rows.find((r) => r.sourceId === s.id);const sub = s.path || (s.subscription?.mode === 'cli' ? AieyesI18n.t("CLI 额度连接") : s.subscription ? AieyesI18n.t("订阅额度连接") : '');return `<div class="list-row"><div class="row-body"><strong>${e(AieyesUI.sourceDisplayName(s))}</strong>${sub ? `<small${s.path ? ' class="source-path"' : ''}>${e(sub)}</small>` : ''}<span class="source-status-meta" data-source-status="${e(s.id)}" data-account="${e(accountKey(a))}">${sourceStatusHTML(r)}</span></div><span class="source-row-actions" data-source-actions="${e(s.id)}" data-account="${e(accountKey(a))}">${sourceActionsHTML(a, s, r)}</span></div>`;}).join('')}</div>` : ''}${id !== 'local' ? `<details class="account-command-details" data-agent-detail="command:${e(accountKey(a))}:${e(id)}"><summary>${AieyesI18n.t("前置命令")}</summary>${helpHTML(AieyesI18n.t("前置命令"), AieyesI18n.t("用于此账户的授权、切换、额度查询和定时唤醒；历史同步、监控不执行。清空后不执行。"))}${resetRequired ? `<div class="error">${AieyesI18n.t("此机器的旧目录前置命令不一致，已清空，请重新设置。留空保存表示不执行前置命令。")}</div><button type="button" data-command-confirm="` + e(id) + '" data-account="' + e(accountKey(a)) + `">${AieyesI18n.t("确认当前命令")}</button>` : ''}<label class="command-field"><textarea aria-label="${AieyesI18n.t("前置命令")}" id="account-command-${e(id)}" data-command-field="${e(id)}" data-account="${e(accountKey(a))}">${e(draftValue(a, 'command:' + id, deviceCommand(a, id)))}</textarea></label></details>` : ''}</section>`;
    }).join('');
    return `<section class="card account-settings-group">${content}</section>`;
  }
  async function deleteAccount(a) {
    let preview;try {preview = await api('accounts.deletion.preview', { accountKey: accountKey(a) });} catch (error) {notify(String(error), 'error');return;}
    const tasks = preview.tasks ?? [];
    confirmDestructive(AieyesI18n.t("删除归档账户「") + a.name + '」', `<p>${AieyesI18n.t("会移除：Aieyes 账户配置与关联唤醒任务。")}</p><p>${AieyesI18n.t("会保留：历史用量与本机或服务器凭据，不退出 Agent。")}</p><ul>` + tasks.map((t) => `<li>${e(t.name)} · ${e(AieyesUI.machineLabel(t))}</li>`).join('') + '</ul>' + (tasks.length ? `<label><input type="checkbox" name="force">${AieyesI18n.t("强制删除（设备已弃用或无法连接）")}</label><div class="error">${AieyesI18n.t("强制删除无法保证远端任务停止。将解除本地管理，不再自动重试；未清理位置保留供查看。")}</div>` : '') + '<div id="account-delete-failures"></div>', async (f) => {
      const result = await api('accounts.delete', { accountKey: accountKey(a), archiveFirst: true, force: f.has('force') });
      if (!result.deleted) {if (result.settings) accept(result.settings);$('#account-delete-failures').innerHTML = (result.failedTasks ?? []).map((t) => `<div class="error">${e(t.name)} · ${e(AieyesI18n.message(t.error))}</div>`).join('');throw new Error(AieyesI18n.t("部分任务清理失败，账户仍保留；可重试或勾选强制删除。"));}
      accept(result.settings);cleanupRows = await api('accounts.cleanup.list');if (!Array.isArray(cleanupRows)) cleanupRows = [];repaint();backgroundRefresh();
    }, AieyesI18n.t("确认删除"));
  }
  async function advanced(existing, provider) {
    const base = structuredClone(state.settings),item = structuredClone(existing ?? { id: crypto.randomUUID(), provider, name: providers[provider], accountId: '', path: window.AieyesContract.defaultPaths[provider] || '', hostId: directorySelection?.machine === 'local' ? null : directorySelection?.machine ?? null, enabled: true, codexBinary: window.AieyesContract.binaries.codex, agyBinary: window.AieyesContract.binaries.antigravity, quotaCommand: '', quotaPreCommand: '', proxy: null });
    let defaultError = '';
    if (!existing) {
      try {item.path = (await api('sources.defaultPath', { provider: item.provider, hostId: item.hostId })).path;}
      catch (error) {item.path = '';defaultError = error.message ?? String(error);}
    }
    showEditor(AieyesI18n.t("{0} · 目录设置", providers[item.provider]), readonlyRow(AieyesI18n.t("机器"), item.hostId ? [base.hosts.find((h) => h.id === item.hostId)].map((h) => h?.name || h?.target || item.hostId)[0] : AieyesI18n.t("本机")) + (item.subscription ? `<input type="hidden" name="path" value=""><p class="muted">${AieyesI18n.t("此来源只查询订阅；历史请在机器与采集中添加独立目录。")}</p>` : field('path', item.provider === 'deepseek' ? AieyesI18n.t("API Key 文件") : AieyesI18n.t("数据目录"), item.path)) + (item.codexHomeId || item.agyHomeId ? `<p class="muted">${AieyesI18n.t("更换目录会解除旧账户连接，保留原文件和凭据。之后请读取新目录的登录。")}</p>` : '') + (item.provider === 'codex' ? field('codexBinary', AieyesI18n.t("Codex 程序"), item.codexBinary) : '') + (item.provider === 'antigravity' ? field('agyBinary', AieyesI18n.t("agy 程序"), item.agyBinary) : '') + (['custom', 'kimi', 'deepseek-harness', 'codebuddy'].includes(item.provider) || window.AieyesContract.subscriptions[item.provider] ? textarea('quotaCommand', AieyesI18n.t("额度查询命令"), item.quotaCommand || '') : '') + (item.hostId ? `<p class="muted tiny">${AieyesI18n.t("远程账户的前置命令在账户设置中配置，同机目录共享。")}</p>` : proxyFields('source', item.proxy, true)), async (f) => {
      if (defaultError && !item.subscription && !f.get('path').trim()) throw new Error(AieyesI18n.t("请选择实际的原生数据目录后保存"));
      item.path = f.get('path').trim();if (!['antigravity', 'deepseek'].includes(item.provider) && !window.AieyesContract.subscriptions[item.provider] && !item.path) throw new Error(AieyesI18n.t("请输入数据目录"));
      for (const key of ['codexBinary', 'agyBinary', 'quotaCommand']) if (f.has(key)) item[key] = f.get(key);
      item.proxy = item.hostId ? null : proxyValue(f, 'source');
      accept(await api('sources.configure', { source: item, ...(existing ? { baseSource: existing } : {}) }));markSaved();backgroundRefresh();renderSettings(false);
    });
    if (defaultError) {$('#editor-error').textContent = AieyesI18n.message(defaultError);$('#editor-error').hidden = false;}
    if (!item.hostId) bindProxy('source');bindPathSelection(true);
  }
  function removeDirectory(source) {confirmDestructive(AieyesI18n.t("移除目录配置"), `<p>${AieyesI18n.t("仅解除此目录的采集和账户连接；文件、登录凭证和历史记录保留。")}</p><code>` + e(source.path) + '</code>', async () => {accept(await api('sources.remove', { sourceId: source.id, baseSource: source }));markSaved();backgroundRefresh();renderSettings(false);}, AieyesI18n.t("移除配置"));}
  function editAccount(account) {state.settingsAgent = AieyesUI.agentProvider(account.provider);detailKey = accountKey(account);showCodex = false;showAgy = false;renderSettings(false);}
  function subscriptionAccount(account, provider) {
    const spec = window.AieyesContract.subscriptions[provider];
    const existing = state.settings.sources.find((s) => s.provider === provider && s.accountId === account?.id && s.subscription);
    const config = existing?.subscription || {};
    showEditor(AieyesI18n.t("{0} · 连接订阅", providers[provider]),
    '<p class="muted">' + e(spec.hint) + `</p><button type="button" id="subscription-login">${AieyesI18n.t("打开官方登录 / 用量页")}</button>` +
    field('name', AieyesI18n.t("账户名称"), account?.name || AieyesI18n.t("{0} 账户", providers[provider])) +
    select('mode', AieyesI18n.t("服务 / 地区"), Object.entries(spec.modes), config.mode || Object.keys(spec.modes)[0]) +
    field('workspaceId', AieyesI18n.t("Workspace / Team ID（仅 Console 或 xAI API）"), config.workspaceId || '') + (
    ['qoder', 'qoder-cn'].includes(provider) ? field('nativeConfigDir', AieyesI18n.t("CLI 配置目录"), config.nativeConfigDir || '', AieyesI18n.t("留空跟随 CLI 默认目录")) : '') +
    field('secret', AieyesI18n.t("API Key / 登录令牌 / Cookie"), '', '', 'password') + (
    ['grok', 'opencode'].includes(provider) ? `<label><input type="checkbox" name="useLocalLogin">${AieyesI18n.t("读取本机已登录凭据（仅 Grok 订阅 / OpenCode Go）")}</label>` : '') +
    '<p class="muted tiny" id="subscription-storage-note"></p>', async (f) => {
      const result = await api('subscriptions.connect', { provider, accountId: account?.id || '', name: f.get('name'), secret: f.get('secret'), useLocalLogin: f.has('useLocalLogin'), subscription: { mode: f.get('mode'), workspaceId: (f.get('workspaceId') || '').trim(), nativeConfigDir: (f.get('nativeConfigDir') || '').trim() } });
      accept(result.settings);markSaved();backgroundRefresh();renderSettings(false);
    });
    $('#editor').dataset.kind = 'account';
    const modeChanged = () => {
      const mode = $('#field-mode').value,native = ['qoder', 'qoder-cn'].includes(provider) && mode === 'cli';
      const localLogin = provider === 'grok' && mode === 'subscription' || provider === 'opencode' && mode === 'go';
      const localToggle = $('#editor-form [name=useLocalLogin]');
      if (localToggle) {localToggle.disabled = !localLogin;localToggle.closest('label').hidden = !localLogin;}
      const visibility = { secret: !native && !(localLogin && localToggle?.checked), workspaceId: provider === 'grok' && mode === 'api' || provider === 'opencode' && mode === 'console', nativeConfigDir: native, mode: Object.keys(spec.modes).length > 1 };
      for (const [id, visible] of Object.entries(visibility)) {
        const input = $('#field-' + id);if (!input) continue;
        input.closest('.form-row').hidden = !visible;
        if (id !== 'mode') input.disabled = !visible;
      }
      $('#subscription-login').hidden = native;
      $('#subscription-storage-note').textContent = native ? AieyesI18n.t("读取 CLI 当前登录并绑定账户身份，无需填写密钥。CLI 切换账号后请切回原账户或另建账户；查询失败不创建账户。") : AieyesI18n.t("验证成功后保存到系统凭据库。不会切换客户端账户；登录失败不创建账户。");
    };
    $('#field-mode').onchange = modeChanged;
    const localToggle = $('#editor-form [name=useLocalLogin]');if (localToggle) localToggle.onchange = modeChanged;
    modeChanged();
    $('#subscription-login').onclick = () => run(() => api('subscriptions.openLogin', { provider, mode: $('#field-mode').value }));
  }
  function addAccount(account, selectedProvider) {
    const enabled = configurations().filter((a) => a.enabled),initial = account?.provider || selectedProvider || state.settingsAgent || enabled[0]?.provider;
    if (!initial) return;
    const legacyBalance = account && initial === 'deepseek' && state.settings.sources.some((s) => linked(account, s) && !s.subscription);
    // Nothing to paste for a link-only agent: its accounts come from detection.
    if (linkOnly(initial)) {void run(() => api('subscriptions.openLogin', { provider: initial, mode: '' }));return;}
    if (window.AieyesContract.subscriptions[initial] && !legacyBalance) {subscriptionAccount(account, initial);return;}
    if (initial === 'codex' || initial === 'antigravity') {detailKey = account ? accountKey(account) : '';openManagedAuth(initial, account?.id || '');return;}
    let secret = null,secretSourceId = crypto.randomUUID();
    showEditor(providers[initial] + ' · ' + (account ? initial === 'deepseek' ? AieyesI18n.t("更新 API Key") : AieyesI18n.t("连接机器") : AieyesI18n.t("添加账户")), `<input id="field-provider" type="hidden" name="provider" value="${e(initial)}">` + '<div id="account-connection-fields"></div>', async (f) => {
      const provider = f.get('provider') || account?.provider,accountId = account?.id || '';
      const name = account?.name || AieyesI18n.t("{0} 账户", providers[provider]),base = structuredClone(state.settings);
      if (provider === 'deepseek') {
        const key = f.get('apiKey')?.trim();if (!key) throw new Error(AieyesI18n.t("请输入 API Key"));
        const next = structuredClone(base),id = accountId || crypto.randomUUID();
        if (!accountId) next.accounts.push({ id, provider, name, quotaEnabled: true, archived: false, connections: [] });
        let source = next.sources.find((s) => s.provider === provider && s.accountId === id);
        if (!source) {source = { id: secretSourceId, provider, name: name || 'DeepSeek', accountId: id, hostId: null, enabled: true, path: '', quotaCommand: '', quotaPreCommand: '', codexBinary: window.AieyesContract.binaries.codex, agyBinary: window.AieyesContract.binaries.antigravity, proxy: null };next.sources.push(source);}
        if (!secret || secret.key !== key) {const result = await api('credentials.save', { sourceId: secretSourceId + '-' + crypto.randomUUID(), apiKey: key });secret = { key, path: result.path };}
        source.path = secret.path;await commit(next, base);
      } else {const result = await api('accounts.connect', { provider, accountId, name, sourceIds: f.getAll('sourceIds') });accept(result.settings);markSaved();backgroundRefresh();}
      renderSettings(false);
    });
    $('#editor').dataset.kind = 'account';
    const draw = () => {
      const provider = $('#field-provider').value;
      $('#account-connection-fields').innerHTML = '<p class="muted">' + (provider === 'deepseek' ? AieyesI18n.t("添加账户的 API Key，之后可修改显示名称。") : AieyesI18n.t("读取所选机器上已有账户的登录。")) + '</p>' + (provider === 'deepseek' ? field('apiKey', 'API Key', '', '', 'password') : `<fieldset id="account-source-options"><legend>${AieyesI18n.t("已有登录的机器 · 可多选")}</legend></fieldset>`);
      const drawSources = () => {
        const id = account?.id || '';
        if ($('#account-source-options')) $('#account-source-options').innerHTML = state.settings.sources.filter((s) => AieyesUI.sourceEnabled(state.settings, s) && s.provider === provider && (!s.accountId || s.accountId === id)).map((s) => `<label><input type="checkbox" name="sourceIds" value="${e(s.id)}">${e(AieyesUI.sourceDisplayName(s))} · ${e(machineName(s))}<small class="source-path" title="${e(s.path)}">${e(AieyesUI.shortPath(s.path))}</small></label>${provider === 'antigravity' ? `<button type="button" data-agy-login="${e(s.id)}">${AieyesI18n.t("登录 / 检查")}</button>` : ''}`).join('') || `<p>${AieyesI18n.t("请在“接入与账户”选择机器和采集目录。每个目录连接一个当前登录账户。")}</p>`;
      };drawSources();
      $('#editor-form button[type=submit]').textContent = account ? provider === 'deepseek' ? AieyesI18n.t("更新 API Key") : AieyesI18n.t("保存连接") : AieyesI18n.t("添加账户");
    };draw();
  }
  async function nativeApiEditor(sourceId) {
    try {
      const provider = state.settings.sources.find((s) => s.id === sourceId)?.provider,name = providers[provider] ?? 'Agent';
      let loaded,initialError = '';
      try {loaded = await api('agentApi.inspect', { sourceId });}
      catch (error) {initialError = error.message ?? String(error);loaded = await api('agentApi.inspect', { sourceId, locationOnly: true });}
      const capacity = ['kimi', 'deepseek-harness', 'zcode', 'grok', 'qoder', 'qoder-cn', 'pi', 'omp'].includes(provider),output = ['deepseek-harness', 'zcode', 'grok', 'qoder', 'qoder-cn', 'pi', 'omp'].includes(provider),reasoning = ['claude', 'zcode', 'codebuddy', 'pi', 'omp'].includes(provider);
      showEditor(AieyesI18n.t("{0} · API 连接", name), (['qoder', 'qoder-cn'].includes(provider) ? `<p class="muted">${AieyesI18n.t("此配置目录需先完成 {0} login；保存通过原生 CLI 的自定义模型管理接口。", provider === "qoder-cn" ? "qoderclicn" : "qodercli")}</p>` : '') + field('configPath', AieyesI18n.t("{0} 配置文件", name), loaded.configPath) + `<button type="button" id="native-api-read">${AieyesI18n.t("读取此配置")}</button><p id="native-path-warning" class="agent-config-warning" hidden>${AieyesI18n.t("路径已变更，请先读取此配置后再保存")}</p><p id="native-api-read-status" role="status"></p>` + field('baseUrl', provider === 'claude' ? AieyesI18n.t("API 根地址（不含 /v1）") : AieyesI18n.t("Base URL（含 /v1）"), loaded.baseUrl) + field('model', AieyesI18n.t("模型 ID"), loaded.model) + (capacity ? field('contextWindow', AieyesI18n.t("模型上下文窗口（Token）"), loaded.contextWindow ?? '', AieyesI18n.t("例如 128000"), 'number', true) : '') + (output ? field('maxOutputTokens', AieyesI18n.t("最大输出 Token"), loaded.maxOutputTokens ?? '', AieyesI18n.t("例如 8192"), 'number', true) : '') + (provider === 'claude' ? select('authMode', AieyesI18n.t("认证方式"), [['api-key', 'API Key · X-Api-Key'], ['auth-token', 'Bearer Token']], loaded.authMode || 'api-key') : '') + `<details class="settings-details" ${reasoning ? '' : 'hidden'}><summary>${AieyesI18n.t("模型选项")}</summary>` + (reasoning ? select('effort', AieyesI18n.t("推理强度"), [['codebuddy', 'pi', 'omp'].includes(provider) ? ['disabled', AieyesI18n.t("不发送推理强度")] : ['', provider === 'zcode' ? AieyesI18n.t("服务端默认") : AieyesI18n.t("客户端默认")], ...(provider === 'codebuddy' ? [['minimal', 'minimal']] : []), ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']], loaded.effort || (['codebuddy', 'pi', 'omp'].includes(provider) ? 'low' : '')) : '') + (provider === 'codebuddy' ? `<p class="muted">${AieyesI18n.t("新连接默认使用 low；模型不支持推理参数时，选择“不发送推理强度”。")}</p>` : '') + '</details>' + field('apiKey', provider === 'claude' ? AieyesI18n.t("API Key / Token（留空保留）") : AieyesI18n.t("API Key（留空保留已保存 Key）"), '', '', 'password') + `<div class="inline-help-row"><label><input type="checkbox" name="noKey" ${loaded.noKey ? 'checked' : ''}>${AieyesI18n.t("服务无需 Key")}</label>${helpHTML(AieyesI18n.t("API 连接"), AieyesI18n.t("验证成功后保存并设为 {0} 默认模型。配置路径应与客户端实际使用的文件一致；客户端启动参数或环境变量可能覆盖文件设置。", name))}</div>`, async (f) => {
        if (f.get('configPath') !== loaded.configPath) throw new Error(AieyesI18n.t("配置路径已改变，请先读取此配置"));
        if (!loaded.revision) throw new Error(AieyesI18n.t("请先读取有效配置后保存"));
        await api('agentApi.save', { sourceId, configPath: loaded.configPath, revision: loaded.revision, nativeRevision: loaded.nativeRevision, baseUrl: f.get('baseUrl'), model: f.get('model'), apiKey: f.get('apiKey'), noKey: f.get('noKey') === 'on', ...(capacity ? { contextWindow: Number(f.get('contextWindow')) } : {}), ...(output ? { maxOutputTokens: Number(f.get('maxOutputTokens')) } : {}), ...(reasoning ? { effort: f.get('effort') } : {}), ...(provider === 'claude' ? { authMode: f.get('authMode') } : {}) });
        notify(AieyesI18n.t("API 已验证并保存，可重新打开 {0} 使用。", name));
      }, 'api', f => Boolean(loaded.revision) && f.get('configPath') === loaded.configPath && !$('#native-api-read').disabled);
      const path = $('#field-configPath');
      path.oninput = () => {
        const changed = path.value !== loaded.configPath;
        $('#native-path-warning').hidden = !changed;
        $('#native-api-read').classList.toggle('tinted',changed || !loaded.revision);
      };
      $('#native-api-read-status').textContent = initialError;
      $('#editor-form button[type=submit]').textContent = AieyesI18n.t("验证并设为默认");
      $('#native-api-read').onclick = async () => {
        const button = $('#native-api-read');button.disabled = true;path.readOnly = true;$('#editor-form').oninput();
        try {
          loaded = await api('agentApi.inspect', { sourceId, configPath: $('#field-configPath').value });
          for (const key of ['configPath', 'baseUrl', 'model']) $('#field-' + key).value = loaded[key] ?? '';
          if ($('#field-contextWindow')) $('#field-contextWindow').value = loaded.contextWindow ?? '';
          if ($('#field-maxOutputTokens')) $('#field-maxOutputTokens').value = loaded.maxOutputTokens ?? '';
          if ($('#field-effort')) $('#field-effort').value = loaded.effort || (['codebuddy', 'pi', 'omp'].includes(provider) ? 'low' : '');
          if ($('#field-authMode')) $('#field-authMode').value = loaded.authMode ?? 'api-key';
          $('#field-apiKey').value = '';$('#editor-form [name=noKey]').checked = loaded.noKey;
          $('#native-api-read-status').textContent = loaded.hasApiKey ? AieyesI18n.t("已读取，Key 已保存") : AieyesI18n.t("已读取");
        } catch (error) {$('#native-api-read-status').textContent = AieyesI18n.message(error.message ?? String(error));} finally
        {button.disabled = false;path.readOnly = false;if (button.isConnected) path.dispatchEvent(new Event('input',{bubbles:true}));}
      };
    } catch (error) {run(() => Promise.reject(error));}
  }
  function bind() {
    bindSelector();bindCapabilityMatrix();
    void window.AgyOrchestrator?.bind();
    document.querySelectorAll('[data-native-api]').forEach((button) => button.onclick = () => nativeApiEditor(button.dataset.nativeApi));
    bindMachineMenus();
    bindStatusActions();
    paintHooks();
    document.querySelectorAll('[data-machine-hooks]').forEach((button) => button.onclick = () => openHooks(button.dataset.machineHooks, button.dataset.machine));
    document.querySelectorAll('[data-device-enabled]').forEach((button) => button.onclick = () => run(() => setDeviceEnabled(button.dataset.deviceEnabled, button.dataset.enabled === 'true')));
    document.querySelectorAll('[data-source-rebind]').forEach((button) => button.onclick = () => {
      const source = state.settings.sources.find((s) => s.id === button.dataset.sourceRebind);
      showEditor(AieyesI18n.t("重新绑定机器"), `<p>${AieyesI18n.t("保留原目录、账户关联和历史；重新绑定后从目标机器采集。")}</p><code>${e(source.path)}</code>` + select('machineId', AieyesI18n.t("目标机器"), [['', AieyesI18n.t("请选择机器")], ['local', AieyesI18n.t("本机")], ...state.settings.hosts.map((h) => [h.id, h.name || h.target])], ''), async (form) => {const machineId = form.get('machineId');if (!machineId) throw new Error(AieyesI18n.t("请选择目标机器"));accept(await api('sources.rebind', { sourceId: source.id, machineId, baseSource: source }));directorySelection = { provider: source.provider, machine: machineId };markSaved();backgroundRefresh();renderSettings(false);});
    });
    bindSettingsSidebar('data-settings-agent', (provider) => {navigate({ provider });renderSettings();void refreshQuotaTypes();});
    document.querySelectorAll('[data-quota-display]').forEach(input => input.onchange = async () => {
      const type = quotaDisplayChoices(state.settingsAgent).find(type => type.id === input.dataset.quotaDisplay);
      if (!type) return;
      document.querySelectorAll('[data-quota-display]').forEach(control => control.disabled = true);
      try {await setQuotaTypeVisible(type, input.checked);}
      catch (error) {notify(error.message ?? String(error), 'error');if (state.page === 'settings') renderSettings(false);}
    });
    document.querySelectorAll('[data-agent-estimates]').forEach((button) => button.onclick = () => openProviderEstimates(button.dataset.agentEstimates));
    document.querySelectorAll('[data-agent-enable],[data-agent-machine]').forEach((input) => input.onchange = () => run(async () => {
      const provider = input.dataset.agentEnable || input.dataset.agentMachine,a = (input.dataset.agentEnable ? configurations() : rawConfigurations()).find((a) => a.provider === provider);
      const params = input.dataset.agentEnable ? { provider, group: true, enabled: input.checked, ...(input.checked && !a.machineIds.length ? { machineIds: ['local'] } : {}) } : { provider, enabled: true, machineIds: input.checked ? [...new Set([...a.machineIds, input.value])] : a.machineIds.filter((id) => id !== input.value) };
      state.settingsSaving = true;document.querySelectorAll('[data-agent-enable],[data-agent-machine]').forEach((i) => i.disabled = true);
      try {accept(await api('agents.set', params));markSaved();backgroundRefresh();} finally {state.settingsSaving = false;scheduleRefreshes();}
    }));
    document.querySelectorAll('[data-directory-shell]').forEach((b) => b.onclick = () => openSettings({ category: 'hosts', hostId: b.dataset.directoryShell, section: 'shell' }));
    document.querySelectorAll('[data-directory-account]').forEach((b) => b.onclick = () => openSettings({ accountKey: b.dataset.directoryAccount, machineId: b.dataset.machine, section: 'command' }));
    document.querySelectorAll('[data-directory-add-account]').forEach((b) => b.onclick = () => openSettings({ provider: b.dataset.directoryAddAccount, section: 'accounts' }));
    if ($('#directories-back')) $('#directories-back').onclick = () => {directorySelection = null;renderSettings(false);};
    document.querySelectorAll('[data-machine-directories]').forEach((b) => b.onclick = () => {directorySelection = { provider: b.dataset.machineDirectories, machine: b.dataset.machine };renderSettings(false);});
    document.querySelectorAll('[data-machine-account-refresh]').forEach((b) => b.onclick = () => refreshStatuses(true, b.dataset.machineAccountRefresh));
    document.querySelectorAll('[data-machine-estimates]').forEach((b) => b.onclick = () => window.AieyesAutomatic.open(machineSources(b.dataset.machineEstimates, b.dataset.machine).map((s) => s.id)));
    document.querySelectorAll('[data-source-remove]').forEach((b) => b.onclick = () => removeDirectory(state.settings.sources.find((s) => s.id === b.dataset.sourceRemove)));
    document.querySelectorAll('[data-source-advanced]').forEach((b) => b.onclick = () => advanced(state.settings.sources.find((s) => s.id === b.dataset.sourceAdvanced)));
    document.querySelectorAll('[data-source-add]').forEach((b) => b.onclick = () => advanced(null, b.dataset.sourceAdd));
    document.querySelectorAll('[data-agent-host]').forEach((b) => b.onclick = () => {state.settingsTab = 'hosts';renderSettings(false);editItem();});
    if ($('#accounts-back')) $('#accounts-back').disabled = showAgy ? Boolean(window.AieyesAgyAuth?.busy) : Boolean(window.AieyesCodexAuth?.busy);
    if ($('#accounts-back')) $('#accounts-back').onclick = () => {if (showAgy) window.AieyesAgyAuth?.leave?.(); else window.AieyesCodexAuth?.leave?.();showCodex = false;showAgy = false;statusLoaded = false;statusFullLoaded = false;statusError = '';renderSettings(false);};
    if ($('#account-detail-back')) $('#account-detail-back').onclick = () => {detailKey = '';renderSettings(false);};
    if ($('#account-status-refresh')) $('#account-status-refresh').onclick = () => refreshStatuses(true);
    document.querySelectorAll('[data-deployment-sync]').forEach((b) => b.onclick = syncDeployments);
    if (state.settingsTab === 'integrations' && !showCodex && !showAgy) void ensureStatuses();
    document.querySelectorAll('[data-account-add]').forEach((b) => b.onclick = () => addAccount(null, b.dataset.accountAdd));
    document.querySelectorAll('[data-usage-page]').forEach((b) => b.onclick = () => run(() => api('subscriptions.openLogin', { provider: b.dataset.usagePage, mode: '' })));
    document.querySelectorAll('[data-claude-keychain]').forEach((b) => b.onclick = async () => {b.disabled = true;const error = document.querySelector('[data-claude-keychain-error]');try {const status = await api('claudeAuth.keychain', {});accept(await api('settings.get'));renderSettings(false);if (status?.available) void quotas();} catch (err) {if (error) {error.textContent = AieyesI18n.message(String(err));error.hidden = false;}} finally {b.disabled = false;}});
    const account = (key) => state.settings.accounts.find((a) => a.provider + ':' + a.id === key);
    document.querySelectorAll('[data-account-edit]').forEach((b) => b.onclick = () => {detailKey = b.dataset.accountEdit;renderSettings(false);});
    document.querySelectorAll('[data-account-options]').forEach((b) => b.onclick = () => editAccount(account(b.dataset.accountOptions)));
    document.querySelectorAll('[data-account-delete]').forEach((b) => b.onclick = () => deleteAccount(account(b.dataset.accountDelete)));
    document.querySelectorAll('[data-account-field],[data-command-field]').forEach((input) => {
      const a = account(input.dataset.account),field = input.dataset.accountField || 'command:' + input.dataset.commandField,key = accountKey(a) + ':' + field;
      input.oninput = () => accountDrafts.set(key, input.value);
      input.onchange = () => queueAccountField(a, field, input.value);
    });
    document.querySelectorAll('[data-command-confirm]').forEach((b) => b.onclick = () => queueAccountField(account(b.dataset.account), 'command:' + b.dataset.commandConfirm, document.getElementById('account-command-' + b.dataset.commandConfirm).value));
    document.querySelectorAll('[data-account-retry]').forEach((b) => b.onclick = () => {const key = b.dataset.accountRetry,a = account(detailKey),field = key.slice(detailKey.length + 1);void queueAccountField(a, field, accountDrafts.get(key));});
    document.querySelectorAll('[data-account-archive]').forEach((b) => b.onchange = () => queueAccountField(account(b.dataset.accountArchive), 'archived', b.checked));
    document.querySelectorAll('[data-account-reset]').forEach((b) => b.onchange = () => queueAccountField(account(b.dataset.account), 'quotaResetNotifications.' + b.dataset.accountReset, b.value));
    document.querySelectorAll('[data-account-priority]').forEach((b) => b.onchange = () => queueAccountField(account(b.dataset.accountPriority), 'quotaSourceId', b.value || null));
    document.querySelectorAll('[data-account-quota]').forEach((b) => b.onchange = () => queueAccountField(account(b.dataset.accountQuota), 'quotaEnabled', b.checked));
    document.querySelectorAll('[data-account-login]').forEach((b) => b.onclick = async () => {if (!(await flush())) return;const a = account(b.dataset.accountLogin);if (!a) return;if (b.dataset.intent === 'switch') {window.AieyesAccountTargets.open({ provider: a.provider, accountKey: accountKey(a), sourceId: b.dataset.source });return;}openManagedAuth(a.provider, a.id, b.dataset.source, b.dataset.intent);});
    document.querySelectorAll('[data-device-manage]').forEach((b) => b.onclick = () => {const src = state.settings.sources.find((s) => s.id === b.dataset.deviceManage);const prov = b.dataset.provider || src?.provider || 'codex';if (b.dataset.intent === 'switch') {window.AieyesAccountTargets.open({ provider: prov, sourceId: b.dataset.deviceManage });return;}detailKey = '';openManagedAuth(prov, '', b.dataset.deviceManage, b.dataset.intent);});
    document.querySelectorAll('[data-account-connect]').forEach((b) => b.onclick = () => {const a = account(b.dataset.accountConnect);if (a.provider === 'codex' || a.provider === 'antigravity') {openManagedAuth(a.provider, a.id);} else addAccount(a);});
    document.querySelectorAll('[data-account-restore]').forEach((b) => b.onclick = () => run(async () => {const next = structuredClone(state.settings),a = next.accounts.find((a) => a.provider + ':' + a.id === b.dataset.accountRestore);a.archived = false;await commit(next);}));
    document.querySelectorAll('[data-account-panel]').forEach((i) => i.onchange = () => {const a = account(i.dataset.accountPanel),pref = AieyesUI.panelPreference(),choice = pref.providers[a.provider],keys = (choice?.mode === 'custom' ? choice.keys : AieyesUI.panelAccounts(state.settings, state.dashboard?.quotaOrder ?? [], pref)[a.provider] ?? []).filter((k) => k !== i.dataset.accountPanel);if (i.checked) keys.push(i.dataset.accountPanel);pref.providers[a.provider] = { mode: 'custom', keys };try {localStorage.setItem('aieyes.panel.accounts.v2', JSON.stringify(pref));renderSettings(false);} catch (error) {i.checked = !i.checked;notify(AieyesI18n.t("无法保存面板选择：") + error, 'error');}});
    document.querySelectorAll('[data-account-panel-manage]').forEach((b) => b.onclick = openPanelAccounts);
    if (showCodex) window.AieyesCodexAuth.bind();
    if (showAgy) window.AieyesAgyAuth.bind();
  }
  async function flush() {
    document.activeElement?.blur();await saveQueue;
    for (const [key, value] of [...accountDrafts]) {const a = state.settings.accounts.find((a) => key.startsWith(accountKey(a) + ':'));if (a) await queueAccountField(a, key.slice(accountKey(a).length + 1), value);}
    if (accountErrors.size) {notify(AieyesI18n.t("账户设置尚未保存，请修正输入或重试。"), 'error');return false;}return true;
  }
  function closeMachineMenus(except = null, restore = false) {
    document.querySelectorAll('.machine-menu[open]').forEach((menu) => {
      if (menu === except) return;menu.open = false;menu.querySelector('summary')?.setAttribute('aria-expanded', 'false');
      if (restore) menu.querySelector('summary')?.focus({ preventScroll: true });
    });
  }
  function bindMachineMenus() {
    document.querySelectorAll('.machine-menu').forEach((menu) => {
      const trigger = menu.querySelector('summary'),body = menu.querySelector('.machine-menu-body');
      const position = () => {
        const rect = trigger.getBoundingClientRect(),above = rect.top - 12,below = innerHeight - rect.bottom - 12;
        const upward = below < Math.min(body.scrollHeight, 240) && above > below;
        body.style.top = upward ? 'auto' : '100%';body.style.bottom = upward ? '100%' : 'auto';
        body.style.maxHeight = Math.max(80, Math.min(420, upward ? above : below)) + 'px';
      };
      trigger.setAttribute('aria-haspopup', 'menu');trigger.setAttribute('aria-expanded', String(menu.open));body.setAttribute('role', 'menu');
      body.querySelectorAll('button').forEach((button) => {button.setAttribute('role', 'menuitem');button.tabIndex = -1;});
      trigger.onclick = (event) => {event.preventDefault();const open = !menu.open;closeMachineMenus();menu.open = open;trigger.setAttribute('aria-expanded', String(open));if (open) position();};
      menu.onkeydown = (event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();closeMachineMenus(menu);menu.open = true;trigger.setAttribute('aria-expanded', 'true');position();
        const buttons = [...body.querySelectorAll('button:not(:disabled)')],index = buttons.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index < 0 ? event.key === 'ArrowUp' ? buttons.length - 1 : 0 : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus({ preventScroll: true });
      };
    });
  }
  document.addEventListener('pointerdown', (event) => {closeMachineMenus(event.target.closest?.('.machine-menu'));}, true);
  document.addEventListener('click', (event) => {if (event.target.closest?.('.machine-menu-body button')) closeMachineMenus();}, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.querySelector('.machine-menu[open]')) {event.preventDefault();event.stopImmediatePropagation();closeMachineMenus(null, true);} else
    if (event.key === 'Tab') closeMachineMenus();
  }, true);
  window.AieyesAgentSettings = { completeAuth() {if (showCodex || showAgy) {showCodex = false;showAgy = false;renderSettings(false);}}, deleteAccount, flush, navigate, refreshQuotaTypes, syncQuotaTypes, setQuotaTypeVisible, integrationsHTML, agentsHTML, accountsHTML, bind, commit, accept, advanced, editAccount, addAccount, profiles, linked, deviceCounts, countsHTML, devicePillsHTML, ensureStatuses, refreshStatuses, refreshCodexSource, refreshAgySource, refreshAntigravitySource, syncIdentitySettings, syncDeployments, updateSession, get statusLoaded() {return statusLoaded;}, get statusBusy() {return statusLoading;}, get antigravityRefreshing() {return antigravityRefreshTasks.size > 0;}, openDetails(a) {return openSettings({ provider: a.provider, accountKey: accountKey(a) });} };
  void window.AieyesApp.ready.then(() => ensureStatuses('codex'));
})();

// Copilot sign-in. With Aieyes' own GitHub OAuth App this is the device flow; without
// one the dialog guides `copilot login` / `gh auth login` and re-detects. No token reaches the page.
document.addEventListener('click', (event) => {if (event.target.closest('[data-copilot-auth]')) openCopilotAuth();});
async function openCopilotAuth() {
  if (document.querySelector('#copilot-auth')) return;
  const dialog = document.createElement('dialog');dialog.id = 'copilot-auth';dialog.setAttribute('aria-label', AieyesI18n.t("GitHub 授权"));
  dialog.innerHTML = `<h2>${AieyesI18n.t("GitHub 授权")}</h2><p id="copilot-auth-status" role="status"></p><div id="copilot-auth-code" hidden><p>${AieyesI18n.t("在 GitHub 页面输入授权码")}</p><code id="copilot-user-code" class="auth-code"></code><p class="muted"><code id="copilot-verify-url"></code></p><div class="actions"><button type="button" id="copilot-copy-code">${AieyesI18n.t("复制授权码")}</button><span id="copilot-copy-status" class="tiny muted" role="status"></span></div></div><div id="copilot-auth-commands" hidden><p class="muted">${AieyesI18n.t("请在终端运行以下命令完成登录后，点击「重新检测」：")}</p><div class="list-row"><pre class="row-body"><code>copilot login</code></pre><button type="button" data-copilot-copy-cmd="copilot login">${AieyesI18n.t("复制命令")}</button></div><div class="list-row"><pre class="row-body"><code>gh auth login</code></pre><button type="button" data-copilot-copy-cmd="gh auth login">${AieyesI18n.t("复制命令")}</button></div><p id="copilot-cmd-copied" class="tiny muted" role="status"></p></div><div id="copilot-auth-error" class="error" role="alert"></div><div class="actions"><button type="button" id="copilot-auth-detect" hidden>${AieyesI18n.t("重新检测")}</button><button type="button" id="copilot-auth-close">${AieyesI18n.t("完成")}</button></div>`;
  document.body.append(dialog);dialog.showModal();
  let session = null,sending = false,closed = false,authorizing = false;
  const waiting = () => ['waiting', 'authorized'].includes(session?.phase);
  function draw() {
    dialog.querySelector('#copilot-auth-status').textContent = AieyesI18n.message(session?.message || AieyesI18n.t("正在检查 GitHub 登录…"));
    dialog.querySelector('#copilot-auth-code').hidden = session?.phase !== 'waiting';
    dialog.querySelector('#copilot-user-code').textContent = session?.userCode ?? '';
    dialog.querySelector('#copilot-verify-url').textContent = session?.verificationUri ?? '';
    dialog.querySelector('#copilot-auth-commands').hidden = session?.phase !== 'external';
    dialog.querySelector('#copilot-auth-detect').hidden = session?.phase !== 'external';
    dialog.querySelector('#copilot-auth-detect').disabled = sending;
    dialog.querySelector('#copilot-auth-close').textContent = waiting() ? AieyesI18n.t("取消授权") : AieyesI18n.t("完成");
  }
  async function call(method) {
    if (sending) return;if (method === 'cancel') authorizing = false;sending = true;draw();
    try {session = await api('copilotAuth.' + method, {});if (session?.phase === 'waiting' || method === 'status' && ['authorized', 'detected'].includes(session?.phase)) authorizing = true;dialog.querySelector('#copilot-auth-error').textContent = '';if (['detected', 'authorized'].includes(session?.phase)) {state.settings = await api('settings.get');}} catch (error) {dialog.querySelector('#copilot-auth-error').textContent = AieyesI18n.message(String(error));} finally {sending = false;draw();}
    if (!closed && authorizing && ['detected', 'authorized'].includes(session?.phase) && !dialog.querySelector('#copilot-auth-error').textContent) {notify(AieyesI18n.message(session.message || AieyesI18n.t("账户已添加")));await close();}
  }
  async function close() {if (sending) return;if (waiting() && session?.phase === 'waiting') await call('cancel');closed = true;dialog.close();if (window.AieyesMotion) AieyesMotion.removeAfterExit(dialog);else dialog.remove();if (['detected', 'authorized'].includes(session?.phase)) renderSettings(false);}
  dialog.oncancel = (e) => {e.preventDefault();close();};dialog.querySelector('#copilot-auth-close').onclick = close;
  dialog.querySelector('#copilot-auth-detect').onclick = () => call('status');
  dialog.querySelector('#copilot-copy-code').onclick = async () => {const status = dialog.querySelector('#copilot-copy-status');try {await navigator.clipboard.writeText(session.userCode);status.textContent = AieyesI18n.t("已复制");} catch (error) {dialog.querySelector('#copilot-auth-error').textContent = AieyesI18n.t("复制失败：") + String(error);}};
  dialog.querySelectorAll('[data-copilot-copy-cmd]').forEach((btn) => btn.onclick = async () => {const status = dialog.querySelector('#copilot-cmd-copied');try {await navigator.clipboard.writeText(btn.dataset.copilotCopyCmd);status.textContent = AieyesI18n.t("已复制");} catch (error) {dialog.querySelector('#copilot-auth-error').textContent = AieyesI18n.t("复制失败：") + String(error);}});
  draw();await call('start');
  while (!closed && waiting()) {await new Promise((resolve) => setTimeout(resolve, 2000));if (!closed && !sending) await call('status');}
}

// Qoder desktop, IDE and QoderWork keep their logins encrypted and are never read; quota borrows
// qodercli. Users with only a desktop app get one prompt to install it, then re-detect the login.
const qoderCliStates = {};
const qoderState = (provider) => qoderCliStates[provider] ??= { status: null, loading: false };
function qoderSignedIn(provider) {return state.settings.accounts.some((a) => a.provider === provider && !a.archived) || (state.settings.nativeConnections ?? []).some((r) => r.provider === provider && r.identityKey);}
function qoderCliHTML(enabled, provider) {
  const qoderCliState = qoderState(provider);
  const status = qoderCliState.status;
  if (!status) {void loadQoderCli(provider);return '';}
  if (!status.apps?.length || qoderSignedIn(provider)) return '';
  const html = `<div class="list-row" data-qoder-cli-row><div class="row-body"><small>${AieyesI18n.t("已安装 {0}；额度通过 qodercli 查询，安装并登录后显示", escapeHTML(status.apps.join(' / ')))}</small></div><button type="button" data-qoder-cli="${escapeHTML(provider)}" ${enabled ? '' : 'disabled'}>${status.cli ? AieyesI18n.t("登录 qodercli") : AieyesI18n.t("安装 qodercli 并登录")}</button></div>`;
  return provider === 'qoder-cn' ? html.replaceAll('qodercli', 'qoderclicn') : html;
}
async function loadQoderCli(provider) {
  const qoderCliState = qoderState(provider);
  if (qoderCliState.loading) return;qoderCliState.loading = true;
  try {qoderCliState.status = await api('qoderCli.status', { provider });} catch {qoderCliState.status = { apps: [] };} finally {qoderCliState.loading = false;}
  if (state.page === 'settings' && state.settingsAgent === provider && !document.querySelector('#qoder-cli')) renderSettings(false);
}
document.addEventListener('click', (event) => {const button = event.target.closest('[data-qoder-cli]');if (button) openQoderCli(button.dataset.qoderCli);});
async function openQoderCli(provider) {
  const qoderCliState = qoderState(provider);
  const previous = document.querySelector('#qoder-cli');
  if (previous?.open) return;
  previous?.remove(); // A closed dialog may still be waiting for its exit animation.
  const dialog = document.createElement('dialog');dialog.id = 'qoder-cli';dialog.setAttribute('aria-label', AieyesI18n.t("安装 qodercli 并登录"));
  dialog.innerHTML = `<h2>${AieyesI18n.t("安装 qodercli 并登录")}</h2><p id="qoder-cli-status" role="status"></p><p>${AieyesI18n.t("在终端运行：")}</p><pre class="setup-command"><code id="qoder-cli-command"></code></pre><div class="actions"><button type="button" id="qoder-cli-copy">${AieyesI18n.t("复制命令")}</button><span id="qoder-cli-copied" class="muted tiny" role="status"></span></div><p class="muted">${AieyesI18n.t("登录时也可选择 Personal Access Token，在 {0} 生成后粘贴。", '<code>' + (provider === 'qoder-cn' ? 'https://qoder.cn' : 'https://qoder.com') + '/account/integrations</code>')}</p><div id="qoder-cli-error" class="error" role="alert"></div><div class="dialog-actions"><button type="button" id="qoder-cli-detect">${AieyesI18n.t("重新检测")}</button><button type="button" id="qoder-cli-close">${AieyesI18n.t("完成")}</button></div>`;
  if (provider === 'qoder-cn') { dialog.innerHTML = dialog.innerHTML.replaceAll('qodercli', 'qoderclicn'); dialog.setAttribute('aria-label', dialog.getAttribute('aria-label').replaceAll('qodercli', 'qoderclicn')); }
  document.body.append(dialog);dialog.showModal();
  let sending = false;
  const draw = () => {
    const status = qoderCliState.status;
    dialog.querySelector('#qoder-cli-status').textContent = qoderSignedIn(provider) ? AieyesI18n.t("已识别 {0} 登录", providers[provider]) : AieyesI18n.message(status?.message || "正在检查 qodercli…");
    dialog.querySelector('#qoder-cli-command').textContent = status?.command ?? '';
    dialog.querySelector('#qoder-cli-copy').disabled = !status?.command;
    const detect = dialog.querySelector('#qoder-cli-detect');detect.disabled = sending;detect.textContent = sending ? AieyesI18n.t("检查中…") : AieyesI18n.t("重新检测");
    dialog.querySelector('#qoder-cli-close').disabled = sending;
  };
  async function run(work) {
    if (sending) return;sending = true;draw();
    try {await work();dialog.querySelector('#qoder-cli-error').textContent = '';} catch (error) {dialog.querySelector('#qoder-cli-error').textContent = AieyesI18n.message(String(error));} finally {sending = false;draw();}
  }
  const close = () => {if (sending) return;dialog.close();if (window.AieyesMotion) AieyesMotion.removeAfterExit(dialog);else dialog.remove();renderSettings(false);};
  dialog.oncancel = (e) => {e.preventDefault();close();};dialog.querySelector('#qoder-cli-close').onclick = close;
  dialog.querySelector('#qoder-cli-copy').onclick = async () => {const copied = dialog.querySelector('#qoder-cli-copied');try {await navigator.clipboard.writeText(qoderCliState.status.command);copied.textContent = AieyesI18n.t("已复制");} catch (error) {copied.textContent = AieyesI18n.t("复制失败：") + String(error);}};
  // After `qodercli login` in a terminal: read the new local CLI login, then the prompt's state.
  dialog.querySelector('#qoder-cli-detect').onclick = () => run(async () => {await api('accounts.autoScan', { targets: [[provider, 'local']] });state.settings = await api('settings.get');qoderCliState.status = await api('qoderCli.status', { provider });});
  draw();await run(async () => {qoderCliState.status = await api('qoderCli.status', { provider });});
}

// A separate modal keeps the connection form intact during the CLI's authorization flow.
if (!window.AieyesAgyAuth) window.AieyesAgyAuth = { busy: false };
const setAgyLegacyBusy = (value) => {if (window.AieyesAgyAuth?.setLegacyBusy) window.AieyesAgyAuth.setLegacyBusy(value); else if (window.AieyesAgyAuth) window.AieyesAgyAuth.busy = Boolean(value);};
document.addEventListener('click', (event) => {const button = event.target.closest('[data-agy-login]');if (button) openAntigravityLogin(button.dataset.agyLogin);});
async function openAntigravityLogin(sourceId) {
  if (document.querySelector('#agy-login')) return;
  const dialog = document.createElement('dialog');dialog.id = 'agy-login';dialog.setAttribute('aria-label', AieyesI18n.t("Antigravity 登录"));
  dialog.innerHTML = `<h2>${AieyesI18n.t("Antigravity 登录")}</h2><p>${AieyesI18n.t("读取机器现有登录，或通过浏览器授权。凭据保存在登录机器。")}</p><p id="agy-login-status" role="status"></p><p id="agy-login-identity"></p><p id="agy-login-metadata" class="muted"></p><div id="agy-auth-url" hidden><div class="auth-step"><p class="auth-step-title"><strong>${AieyesI18n.t("第 1 步：打开浏览器完成 Google 授权")}</strong></p><div class="actions"><button type="button" id="agy-open-url" class="primary">${AieyesI18n.t("打开授权网页")}</button><button type="button" id="agy-copy-url">${AieyesI18n.t("复制授权网址")}</button><span id="agy-copy-status" class="tiny muted" role="status"></span></div></div><div class="auth-step"><p class="auth-step-title"><strong>${AieyesI18n.t("第 2 步：若浏览器显示授权码，粘贴并提交以完成登录")}</strong></p><label for="agy-code" class="tiny muted">${AieyesI18n.t("粘贴浏览器返回的授权码，然后点击「提交授权码」或按回车；若浏览器自动跳转完成可跳过此步。")}</label><div class="auth-code-row"><input id="agy-code" type="password" autocomplete="off" placeholder="${AieyesI18n.t("粘贴浏览器返回的授权码")}"><button type="button" id="agy-submit-code" disabled>${AieyesI18n.t("提交授权码")}</button></div><p id="agy-code-hint" class="warning tiny" role="status" hidden>${AieyesI18n.t("已粘贴授权码，请点击「提交授权码」或按回车提交，直接点「完成」不会登录。")}</p><p id="agy-code-submitted" class="tiny muted" role="status" hidden>${AieyesI18n.t("授权码已提交，正在验证并完成登录…")}</p></div></div><div id="agy-login-error" class="error"></div><div class="actions"><button id="agy-trust" hidden>${AieyesI18n.t("确认临时目录")}</button><button id="agy-verify">${AieyesI18n.t("验证登录")}</button><button id="agy-retry" hidden>${AieyesI18n.t("重新登录 / 检查")}</button><button id="agy-close">${AieyesI18n.t("完成")}</button></div>`;
  document.body.append(dialog);dialog.showModal();
  let session = null,sending = false,closed = false,refreshedSession = null,authorizing = false,codeSubmitted = false;
  const active = () => !session || ['checking', 'starting', 'authorizing', 'verifying'].includes(session.phase);
  function syncCodeControls() {
    const input = dialog.querySelector('#agy-code'), submit = dialog.querySelector('#agy-submit-code'), hint = dialog.querySelector('#agy-code-hint'), submitted = dialog.querySelector('#agy-code-submitted');
    const hasCode = Boolean(input?.value.trim());
    if (submit) { submit.disabled = sending || !hasCode; submit.classList.toggle('primary', hasCode && !sending); }
    if (hint) hint.hidden = !hasCode;
    if (submitted) submitted.hidden = !codeSubmitted || hasCode;
  }
  function draw() {setAgyLegacyBusy(active() || sending);dialog.querySelector('#agy-login-status').textContent = AieyesI18n.message(session?.message || AieyesI18n.t("正在检查现有登录…"));dialog.querySelector('#agy-login-identity').textContent = session?.identity ? [session.identity.email, session.identity.subscription || AieyesI18n.t("订阅未知")].join(' · ') : '';dialog.querySelector('#agy-login-metadata').textContent = AieyesI18n.message(session?.metadataError);dialog.querySelector('#agy-auth-url').hidden = !session?.authUrl;dialog.querySelector('#agy-trust').hidden = session?.workspaceConfirmationRequired !== true;dialog.querySelector('#agy-trust').disabled = sending;dialog.querySelector('#agy-retry').disabled = sending;dialog.querySelector('#agy-retry').hidden = active();dialog.querySelector('#agy-verify').disabled = sending || !session || ['checking', 'verifying'].includes(session.phase);dialog.querySelector('#agy-close').disabled = sending;dialog.querySelector('#agy-close').textContent = active() ? AieyesI18n.t("取消授权") : AieyesI18n.t("完成");if (!active()) codeSubmitted = false;syncCodeControls();}
  async function call(method, extra = {}) {if (sending) return;sending = true;if (['verify', 'submitCode', 'confirmWorkspace'].includes(method) || method === 'start' && session) authorizing = true;if (method === 'cancel') authorizing = false;if (['start', 'verify'].includes(method)) {refreshedSession = null;codeSubmitted = false;}draw();try {session = await api('agyAuth.' + method, { sourceId, id: session?.id, ...extra });if (method === 'submitCode') codeSubmitted = true;dialog.querySelector('#agy-login-error').textContent = '';if (session?.phase === 'authorizing') authorizing = true;draw();if (session?.authenticated && refreshedSession !== session.id) {await window.AieyesAgentSettings.refreshAntigravitySource(sourceId, session.accountStatus);refreshedSession = session.id;}} catch (error) {dialog.querySelector('#agy-login-error').textContent = AieyesI18n.message(String(error));} finally {sending = false;draw();}if (!closed && authorizing && !active() && session?.authenticated && refreshedSession === session.id && !session.metadataError && session.identityConfirmed === true && session.current === true && !dialog.querySelector('#agy-login-error').textContent) {notify(AieyesI18n.message(session.message || AieyesI18n.t("账户已添加")));await close();}}
  async function close() {if (sending) return;if (active() && session) await call('cancel');closed = true;setAgyLegacyBusy(false);dialog.close();if (window.AieyesMotion) AieyesMotion.removeAfterExit(dialog);else dialog.remove();}
  dialog.oncancel = (e) => {e.preventDefault();close();};dialog.querySelector('#agy-close').onclick = close;
  dialog.querySelector('#agy-verify').onclick = () => call('verify');dialog.querySelector('#agy-retry').onclick = () => call('start');dialog.querySelector('#agy-trust').onclick = () => call('confirmWorkspace');
  const submitCode = () => {const input = dialog.querySelector('#agy-code'),code = input.value.trim();if (!code) return;input.value = '';syncCodeControls();call('submitCode', { code });};
  dialog.querySelector('#agy-submit-code').onclick = submitCode;
  dialog.querySelector('#agy-code').oninput = () => {if (dialog.querySelector('#agy-code').value.trim()) codeSubmitted = false;syncCodeControls();};
  dialog.querySelector('#agy-code').onkeydown = (event) => {if (event.key === 'Enter' && dialog.querySelector('#agy-code').value.trim() && !sending) {event.preventDefault();submitCode();}};
  dialog.querySelector('#agy-open-url').onclick = () => call('openUrl');
  dialog.querySelector('#agy-copy-url').onclick = async () => {const status = dialog.querySelector('#agy-copy-status');try {await navigator.clipboard.writeText(session.authUrl);status.textContent = AieyesI18n.t("已复制");} catch (error) {dialog.querySelector('#agy-login-error').textContent = AieyesI18n.t("复制失败：") + String(error);}};
  draw();await call('start');
  while (!closed) {await new Promise((resolve) => setTimeout(resolve, 1000));if (!closed && !sending && session && (active() || session.authenticated && refreshedSession !== session.id)) await call('status');}
}


// No automatic authorization: the user opts in from the account's optional section.
document.addEventListener('click', (event) => {const button = event.target.closest('[data-buddy-login]');if (button) openBuddyLogin(button.dataset.buddyLogin);});
async function openBuddyLogin(provider) {
  if (document.querySelector('#buddy-login')) return;
  const dialog = document.createElement('dialog');dialog.id = 'buddy-login';dialog.setAttribute('aria-label', AieyesI18n.t("登录查看余额"));
  dialog.innerHTML = `<h2>${AieyesI18n.t("登录查看余额")}</h2><p>${AieyesI18n.t("可选登录，使用非公开接口；可随时退出登录。仅用于查看余额。")}</p><label>${AieyesI18n.t("登录地区")}<select id="buddy-region"><option value="cn">${AieyesI18n.t("中国大陆")}</option><option value="global">${AieyesI18n.t("国际版")}</option></select></label><p id="buddy-status" role="status"></p><div class="actions"><a id="buddy-url" target="_blank" rel="noopener noreferrer" hidden>${AieyesI18n.t("打开授权网页")}</a><button type="button" id="buddy-copy-url" hidden>${AieyesI18n.t("复制授权网址")}</button><span id="buddy-copy-status" class="tiny muted" role="status"></span></div><p id="buddy-error" class="error"></p><div class="actions"><button id="buddy-start">${AieyesI18n.t("登录查看余额")}</button><button id="buddy-logout" hidden>${AieyesI18n.t("退出所有余额登录")}</button><button id="buddy-close">${AieyesI18n.t("完成")}</button></div>`;
  document.body.append(dialog);dialog.showModal();
  let session = null,sending = false,closed = false,authorizing = false;
  const waiting = () => ['waiting', 'authorized'].includes(session?.phase);
  function draw() {
    dialog.querySelector('#buddy-status').textContent = AieyesI18n.message(session?.message || '');
    const link = dialog.querySelector('#buddy-url');link.hidden = !session?.authUrl;
    const copyBtn = dialog.querySelector('#buddy-copy-url');copyBtn.hidden = !session?.authUrl;
    if (session?.authUrl) link.href = session.authUrl;else link.removeAttribute('href');
    dialog.querySelector('#buddy-start').disabled = sending || waiting();
    dialog.querySelector('#buddy-region').disabled = sending || waiting();
    dialog.querySelector('#buddy-logout').hidden = !session?.connected;
    dialog.querySelector('#buddy-logout').disabled = sending;
    dialog.querySelector('#buddy-close').disabled = sending;
    dialog.querySelector('#buddy-close').textContent = waiting() ? AieyesI18n.t("取消授权") : AieyesI18n.t("完成");
  }
  async function call(method) {
    if (sending) return;if (method === 'start') authorizing = true;if (['cancel', 'logout'].includes(method)) authorizing = false;sending = true;draw();
    try {session = await api('buddyAuth.' + method, {provider, region: dialog.querySelector('#buddy-region').value, id: session?.id});dialog.querySelector('#buddy-error').textContent = '';if (session?.connected || method === 'logout') state.settings = await api('settings.get');}
    catch (error) {dialog.querySelector('#buddy-error').textContent = AieyesI18n.message(String(error));}
    finally {sending = false;draw();}
    if (!closed && authorizing && session?.connected && !dialog.querySelector('#buddy-error').textContent) {notify(AieyesI18n.message(session.message || AieyesI18n.t("账户已添加")));await close();}
  }
  async function close() {if (sending) return;if (waiting() && !session?.connected) await call('cancel');closed = true;dialog.close();dialog.remove();renderSettings(false);}
  dialog.oncancel = (event) => {event.preventDefault();close();};dialog.querySelector('#buddy-close').onclick = close;
  dialog.querySelector('#buddy-start').onclick = () => call('start');dialog.querySelector('#buddy-logout').onclick = () => call('logout');
  dialog.querySelector('#buddy-copy-url').onclick = async () => {const status = dialog.querySelector('#buddy-copy-status');try {await navigator.clipboard.writeText(session.authUrl);status.textContent = AieyesI18n.t("已复制");} catch (error) {dialog.querySelector('#buddy-error').textContent = AieyesI18n.t("复制失败：") + String(error);}};
  await call('status');
  while (!closed) {await new Promise((resolve) => setTimeout(resolve, 2000));if (!closed && !sending && waiting()) await call('status');}
}
