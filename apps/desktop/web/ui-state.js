/* Shared UI semantics. Query timestamps deliberately never imply a successful sync. */
window.AieyesUI = {
  loginSourceId(sources, newAccount) {
    const local = newAccount && sources.find(s => !s.hostId);
    return (local || sources[0])?.id ?? '';
  },
  loginLocation(settings, source) {
    const host = source?.hostId;
    const machine = host ? settings.hosts.find(h => h.id === host)?.name || host : AieyesI18n.t("本机");
    return AieyesI18n.t("运行位置") + ' · ' + machine;
  },
  /* Previous-period line for an analysis KPI. metric: 'tokens' | 'cost'. Returns null when there is
     no comparison (the "all" range). `direction` is 'up', 'down', 'flat' or null when no percent is shown. */
  periodChange(comparison, metric) {
    if (!comparison?.current || !comparison?.previous) return null;
    const { current, previous } = comparison, t = AieyesI18n.t;
    const days = Math.round((Date.parse(current.end + 'T00:00:00Z') - Date.parse(current.start + 'T00:00:00Z')) / 86400000) + 1;
    const note = '';
    const title = t("上一周期：{0} – {1}", previous.start, previous.end);
    const result = (text, direction = null) => ({ text, direction, note, title });
    if (!previous.recordCount) return result(t("上一周期无记录"));
    const now = metric === 'cost' ? current.cost : current.total, before = metric === 'cost' ? previous.cost : previous.total;
    if (!(before > 0)) return result(now > 0 ? t("上一周期为 0") : t("与上一周期持平"), now > 0 ? null : 'flat');
    const percent = (now - before) / before * 100, rounded = Math.round(Math.abs(percent));
    const direction = rounded === 0 ? 'flat' : percent > 0 ? 'up' : 'down';
    const change = direction === 'flat' ? t("持平") : (direction === 'up' ? '↑' : '↓') + rounded + '%';
    return result(days === 1 && comparison.currentOpen ? t("较昨日全天 {0}", change) : t("较前 {0} 天 {1}", days, change), direction);
  },
  /* Values of the selected days only; trendDays may extend before the range. */
  rangeSeries(days, comparison, metric) {
    if (!comparison?.current) return [];
    return (days ?? []).filter((d) => d.key >= comparison.current.start && d.key <= comparison.current.end).map((d) => metric === 'cost' ? d.cost : d.total);
  },
  /* One server view value: 'all', 'errors', 'paused' or a host id. */
  serverIssue(status) { return ['failed', 'stale', 'partial'].includes(status); },
  serverViewMatches(view, host, status) {
    if (!view || view === 'all') return true;
    if (view === 'paused') return !host.enabled;
    if (view === 'errors') return host.enabled && this.serverIssue(status);
    return host.id === view;
  },
  /* The former host + status pair has no exact single value: a host that still exists wins,
     then a status filter, then everything. */
  migrateServerView(legacy, hostIds) {
    const selection = legacy?.selection, filter = legacy?.filter;
    if (selection && selection !== 'all' && hostIds.includes(selection)) return selection;
    if (['errors', 'paused'].includes(filter)) return filter;
    return 'all';
  },
  /* A stored view that no longer names a host falls back to everything. */
  serverView(value, hostIds) { return ['all', 'errors', 'paused'].includes(value) || hostIds.includes(value) ? value : 'all'; },
  syncFailure(status) {
    if (status?.error) return AieyesI18n.message(status.error);
    if (!status?.partial) return null;
    const issues = status.issues ?? [],visible = issues.filter((i) => !['unknownModel', 'missingHistoryBase'].includes(i.code));
    if (issues.length && !visible.length) return null;
    return visible.map((i) => (i.path ? i.path + ' · ' : '') + (i.step != null ? AieyesI18n.t("步骤 ") + i.step + ' · ' : '') + AieyesI18n.message(i.message)).join('；') || AieyesI18n.t("部分记录需要处理");
  },
  errorPresentation(message, context = AieyesI18n.t("操作未完成")) {
    const original = AieyesI18n.message(String(message ?? '')).trim();
    let text = original;
    for (const [pattern, replacement] of [
    [/(["']?cookie["']?\s*[:=]\s*["']?)[^\r\n]+/gi, AieyesI18n.t("$1[已隐藏]")],
    [/(bearer\s+)[a-z0-9._~+/=-]+/gi, AieyesI18n.t("$1[已隐藏]")],
    [/((?:["']?)(?:api[_ -]?key|access[_-]?token|refresh[_-]?token|token|authorization|password)(?:["']?)\s*[:=]\s*["']?)[^\s"';,}&]+/gi, AieyesI18n.t("$1[已隐藏]")],
    [/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, AieyesI18n.t("$1[已隐藏]@")],
    [/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{8,}/g, AieyesI18n.t("[已隐藏]")]])
    text = text.replace(pattern, replacement);
    const first = text.split(/\r?\n/)[0],sourceFirst = original.split(/\r?\n/)[0];
    const readable = (/\p{Script=Han}/u.test(String(message)) || original !== String(message).trim()) && !['{', '['].includes(sourceFirst[0]);
    const summary = Array.from(first).length <= 72 && readable ? first : context;
    return { summary, details: text && text !== summary ? text : '' };
  },
  errorHTML(message, context) {
    const { summary, details } = this.errorPresentation(message, context),e = this.escapeHTML;
    return `<div class="error-notice"><span>${e(summary)}</span>${details ? `<details class="error-details"><summary>${AieyesI18n.t("错误详情")}</summary><pre tabindex="0">${e(details)}</pre></details>` : ''}</div>`;
  },
  showError(element, message, context) {
    if (element) element.innerHTML = message ? this.errorHTML(message, context) : '';
  },
  shortPath(path, limit = 42) {
    const text = Array.from(String(path ?? ''));
    if (text.length <= limit) return text.join('');
    const head = Math.floor((limit - 1) / 3);
    return text.slice(0, head).join('') + '…' + text.slice(-(limit - head - 1)).join('');
  },
  canonicalProvider(provider) {return provider === 'agy' ? 'antigravity' : provider;},
  agentProvider(provider) {return window.AieyesContract.agentAliases?.[provider] ?? this.canonicalProvider(provider);},
  usageProvider(provider) {return provider === 'chatgpt-work' ? provider : this.agentProvider(provider);},
  usageProviders() {return window.AieyesContract.agentProviders.flatMap((provider) => provider === 'codex' ? [provider, 'chatgpt-work'] : [provider]);},
  quotaProviderName(provider) {return this.agentProvider(provider) === 'codex' ? 'Codex · ChatGPT Work' : window.AieyesContract.providers[provider] ?? provider;},
  machineLabel(row, fallback = '') {
    return row?.machineId === 'local' ? AieyesI18n.t("本机") : row?.machine || row?.machineName || row?.target || fallback;
  },
  sourceDisplayName(source) {
    const name = source?.name ?? '';
    if (!source || source.hostId || source.machineBinding === 'unbound') return name;
    const brand = window.AieyesContract?.providers?.[source.provider] ?? source.provider;
    return ['本机', 'Local', 'local'].some(value => name === brand + ' · ' + value) ? AieyesI18n.t("{0} · 本机", brand) : name;
  },
  // Recognize generated names only. A display label must never rename a saved source.
  sourceLabel(source, hosts = []) {
    if (!source) return '';
    const brand = window.AieyesContract.providers[source.provider] ?? source.provider;
    const host = hosts.find((h) => h.id === source.hostId);
    const machine = source.hostId ? host?.name || host?.target || source.lastMachineName || source.hostId : AieyesI18n.t("本机");
    const name = source.name ?? '';
    const defaults = [brand, ...[source.hostId, source.lastMachineName, host?.name, host?.target, ...(!source.hostId ? ['local', '本机', 'Local', AieyesI18n.t("本机")] : [])].filter(Boolean).map((value) => `${brand} · ${value}`)];
    return !name.trim() || defaults.includes(name) ? `${brand} · ${machine}` : name;
  },
  sameAgent(left, right) {return this.agentProvider(left) === this.agentProvider(right);},
  supports(provider, feature, settings) {
    if (window.AieyesContract.providerCapabilities?.[provider]?.includes(feature)) return true;
    return ['quota', 'quotaReset', 'valuation'].includes(feature) && (settings?.sources ?? []).some((source) => source.provider === provider && source.quotaCommand?.trim());
  },
  featureProvider(provider, feature) {
    return Object.keys(window.AieyesContract.providers).find((key) => this.sameAgent(key, provider) && this.supports(key, feature));
  },
  agentSupports(provider, feature, settings) {
    return Object.keys(window.AieyesContract.providers).some((key) => this.sameAgent(key, provider) && this.supports(key, feature, settings));
  },
  /* Integration matrix columns and enabled/configurable states. */
  capabilityColumns: ['history', 'quota', 'api', 'sessions', 'wakeup'],
  capabilityState(settings, provider, capability, quotas = []) {
    const contract = window.AieyesContract,same = (p) => this.sameAgent(p, provider);
    const supported = capability === 'wakeup' ? contract.wakeupProviders.some(same) : capability === 'api' ? this.agentSupports(provider, 'api', settings) : this.agentSupports(provider, capability, settings);
    if (!supported) {
      if (capability === 'wakeup') {
        const fiveHour = this.agentSupports(provider, 'fiveHourQuota', settings) || quotas.some(q => same(q.provider) && q.windows?.some(w => w.windowMinutes === contract.windows.fiveHour));
        return fiveHour ? 'unsupported' : 'unneeded';
      }
      return 'unsupported';
    }
    const agent = (settings?.agents ?? []).filter((a) => same(a.provider));
    if (agent.length && !agent.some((a) => a.enabled)) return 'setup';
    const sources = (settings?.sources ?? []).filter((s) => same(s.provider) && this.sourceEnabled(settings, s, capability === 'quota') &&
      (capability !== 'sessions' || this.collectionMode(settings, s.hostId ?? 'local') === 'live'));
    const directories = sources.filter((s) => !s.subscription && s.path?.trim() && this.supports(s.provider, capability === 'history' ? 'history' : capability === 'sessions' ? 'sessions' : 'machines', settings));
    const accounts = (settings?.accounts ?? []).filter((a) => same(a.provider) && !a.archived);
    const ready = capability === 'history' || capability === 'sessions' ? directories.length > 0
      : capability === 'quota' ? accounts.some((a) => a.quotaEnabled !== false) || sources.some((s) => s.quotaCommand?.trim())
      : capability === 'api' ? (provider === 'codex' && (settings?.codexApis ?? []).length > 0) || (settings?.nativeConnections ?? []).some((r) => same(r.provider) && r.kind === 'api')
      : sources.some((s) => contract.wakeupProviders.includes(s.provider) && (s.accountId || s.codexHomeId || s.agyHomeId));
    return ready ? 'ready' : 'setup';
  },
  agentConfigurations(rows) {
    const groups = new Map();
    for (const row of rows) {
      const provider = this.agentProvider(row.provider),group = groups.get(provider) ?? { provider, enabled: false, machineIds: [] };
      group.enabled ||= row.enabled;
      if (this.supports(row.provider, 'machines')) group.machineIds = [...new Set([...group.machineIds, ...row.machineIds])];
      groups.set(provider, group);
    }
    return [...groups.values()];
  },
  overviewAgentProviders(settings) {
    const rows = this.agentConfigurations(settings?.agents ?? []);
    return this.usageProviders().filter((provider) => rows.some((a) => this.sameAgent(a.provider, provider) && a.enabled) ||
    !settings?.agents && ((settings?.sources ?? []).some((s) => this.sameAgent(s.provider, provider) && s.enabled) || (settings?.accounts ?? []).some((a) => this.sameAgent(a.provider, provider) && !a.archived)));
  },
  balancedColumns(width, count, minimum = 290, gap = 10) {
    const fit = Math.max(1, Math.min(count, Math.floor((width + gap) / (minimum + gap))));
    return Math.max(1, Math.ceil(count / Math.ceil(Math.max(1, count) / fit)));
  },
  canonicalAccountKey(key, aliases = {}) {return aliases[key] ?? (key?.startsWith('agy:') ? 'antigravity:' + key.slice(4) : key);},
  canonicalPayload(value, aliases = value?.accountAliases ?? {}) {
    if (Array.isArray(value)) return value.map((row) => this.canonicalPayload(row, aliases));
    if (!value || typeof value !== 'object') return value;
    const next = Object.fromEntries(Object.entries(value).map(([key, row]) => [key, this.canonicalPayload(row, aliases)]));
    if (next.provider === 'agy') {
      const field = 'accountId' in next ? 'accountId' : 'quotaEnabled' in next ? 'id' : null;
      if (field) next[field] = this.canonicalAccountKey('agy:' + next[field], aliases).slice('antigravity:'.length);
      next.provider = 'antigravity';
    }
    if (next.accountKey) next.accountKey = this.canonicalAccountKey(next.accountKey, aliases);
    if (next.quotaOrder) next.quotaOrder = next.quotaOrder.map((key) => this.canonicalAccountKey(key, aliases));
    return next;
  },
  // Only the leading span can shrink. Keep the original text intact for assistive technology.
  splitName(value) {
    const name = String(value ?? '');
    if (name.length <= 10) return `<span>${this.escapeHTML(name)}</span>`;
    const chars = typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter().segment(name), part => part.segment)
      : Array.from(name);
    const tail = chars.splice(-5).join('');
    return `<span>${this.escapeHTML(chars.join(''))}</span><span>${this.escapeHTML(tail)}</span>`;
  },
  escapeHTML(value) {return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);},
  // One empty-state language for every page: a symbol on concentric rings (the quota-ring
  // motif), a title, one line of guidance and at most one action. `action` is button markup.
  emptyStateHTML({ icon, title, message = '', action = '', compact = false, tone = '' }) {
    const e = this.escapeHTML;
    return `<div class="empty-state"${compact ? ' data-compact' : ''}${tone ? ` data-tone="${e(tone)}"` : ''}><span class="empty-state-mark" aria-hidden="true"><svg viewBox="0 0 76 76"><circle class="empty-state-ring" cx="38" cy="38" r="37.5"/><circle class="empty-state-arc" cx="38" cy="38" r="37" pathLength="100" transform="rotate(-90 38 38)"/></svg><span class="empty-state-disc">${uiIcon(icon)}</span></span><div class="empty-state-text"><h2>${e(title)}</h2>${message ? `<p>${e(message)}</p>` : ''}</div>${action}</div>`;
  },
  normalizePanelPreference(value) {
    const next = { version: 2, providers: {} };
    const object = (row) => row && typeof row === 'object' && !Array.isArray(row);
    const keys = (row) => Array.isArray(row) && row.every((key) => typeof key === 'string');
    if (!object(value)) return next;
    if ('version' in value || 'providers' in value) {
      if (value.version !== 2 || !object(value.providers)) return next;
      for (const [provider, choice] of Object.entries(value.providers)) {
        next.providers[provider] = choice?.mode === 'custom' && keys(choice.keys) ?
        { mode: 'custom', keys: [...choice.keys] } : { mode: 'auto', keys: [] };
      }
    } else {
      for (const [provider, choice] of Object.entries(value)) if (keys(choice)) next.providers[provider] = { mode: 'custom', keys: [...choice] };
    }
    return next;
  },
  decodePanelPreference(raw) {
    try {return this.normalizePanelPreference(JSON.parse(raw));}
    catch (_) {return { version: 2, providers: {} };}
  },
  panelPreference() {
    try {
      const current = localStorage.getItem('aieyes.panel.accounts.v2');
      if (current !== null) return this.decodePanelPreference(current);
      const next = this.decodePanelPreference(localStorage.getItem('aieyes.panel.accounts.v1') || '{}');
      localStorage.setItem('aieyes.panel.accounts.v2', JSON.stringify(next));
      return next;
    } catch (_) {return { version: 2, providers: {} };}
  },
  // Settings → Advanced: an account's quota card is hidden only after its
  // provider reported a free plan (the core's `freePlan`); unknown plans stay.
  hidesFreeQuota(settings, quotas, account) {
    return settings?.hideFreeQuotaCards === true && (quotas ?? []).some((q) => q.freePlan === true && q.provider === account.provider && q.accountId === account.id);
  },
  panelAccounts(settings, order = [], preference = this.panelPreference()) {
    preference = this.normalizePanelPreference(preference);
    const selected = {},eligible = (settings?.accounts ?? []).filter((a) => !a.archived && a.quotaEnabled);
    const rank = (a) => {const i = order.indexOf(a.provider + ':' + a.id);return i < 0 ? Number.MAX_SAFE_INTEGER : i;};
    const sorted = [...eligible].sort((a, b) => rank(a) - rank(b));
    for (const provider of new Set([...eligible.map((a) => a.provider), ...Object.keys(preference.providers)])) {
      const keys = sorted.filter((a) => a.provider === provider).map((a) => a.provider + ':' + a.id),choice = preference.providers[provider];
      const saved = Array.isArray(choice?.keys) ? choice.keys : [];
      const automatic = sorted.filter((a) => this.sameAgent(a.provider, provider) && preference.providers[a.provider]?.mode !== 'custom').slice(0, 5).filter((a) => a.provider === provider).map((a) => a.provider + ':' + a.id);
      const values = choice?.mode === 'custom' ? saved.filter((k) => keys.includes(k)) : automatic;
      selected[provider] = [...new Set(values)];
    }
    return selected;
  },
  observePanelAccounts(settings, order = [], previous = null) {
    try {
      const accounts = settings?.accounts ?? [],key = (a) => a.provider + ':' + a.id;
      let seen;
      try {const value = JSON.parse(localStorage.getItem('aieyes.panel.accounts.known.v1'));if (Array.isArray(value) && value.every((k) => typeof k === 'string')) seen = value;} catch (_) {}
      const known = new Set((seen ?? (previous?.accounts ?? accounts).map(key)).map((k) => this.canonicalAccountKey(k, settings?.accountAliases)));
      const added = accounts.filter((a) => !known.has(key(a)) && !a.archived && a.quotaEnabled);
      if (added.length) {
        const pref = this.panelPreference(),selected = this.panelAccounts({ accounts: accounts.filter((a) => known.has(key(a))) }, order, pref);
        for (const a of added) {
          const choice = pref.providers[a.provider],keys = choice?.mode === 'custom' ? [...choice.keys] : [...(selected[a.provider] ?? [])];
          if (!keys.includes(key(a))) keys.push(key(a));
          pref.providers[a.provider] = { mode: 'custom', keys };
        }
        localStorage.setItem('aieyes.panel.accounts.v2', JSON.stringify(pref));
      }
      const next = [...new Set([...known, ...accounts.map(key)])].sort(),raw = JSON.stringify(next);
      if (localStorage.getItem('aieyes.panel.accounts.known.v1') !== raw) localStorage.setItem('aieyes.panel.accounts.known.v1', raw);
    } catch (_) {/* Local preferences must not block accepting saved accounts. */}
  },
  canonicalEstimates(records = []) {
    const replaced = new Set(records.map((e) => e.originalEstimateId).filter(Boolean));
    return records.filter((e) => !replaced.has(e.id) && !e.rollingExcludedReason).sort((a, b) => (b.samplingMode === 'rolling') - (a.samplingMode === 'rolling') || b.startedAt - a.startedAt || (b.repairedAt || 0) - (a.repairedAt || 0));
  },
  estimateIssue(record, fallback = record.calculationNote || AieyesI18n.t("尚无估值")) {
    if (record.rollingExcludedReason) return record.rollingExcludedReason;
    if (record.status === 'pending') return record.reason || AieyesI18n.t("待确认");
    return { boundary: AieyesI18n.t("用量边界待确认"), noUsage: AieyesI18n.t("暂无有效用量"), unpriced: AieyesI18n.t("模型价格不完整"), insufficientUsage: AieyesI18n.t("等待可确认的消耗"), invalidPrice: AieyesI18n.t("价格数据无效") }[record.calculationStatus] || fallback;
  },
  estimateVisibility(quota, records = [], group = '') {
    const latest = this.canonicalEstimates(records)[0],scope = group || latest?.groupId || '';
    const windows = quota?.windows?.length ? quota.windows : latest?.checkpointWindows ?? [];
    const rows = scope ? windows.filter((w) => (w.groupId || w.groupName) === scope) : windows;
    const five = windows.length ? rows.some((w) => w.windowMinutes === window.AieyesContract.windows.fiveHour) : latest?.valuationMode === 'fiveHour';
    const provider = quota?.provider ?? latest?.accountKey?.split(':')[0];
    const plan = String(quota?.plan || latest?.quotaPlan || '').trim().toLowerCase();
    return { five, direct: !(provider === 'codex' && plan === 'plus'), ratio: five };
  },
  estimatePeriods(quota, records = [], group = '') {
    const visible = this.estimateVisibility(quota, records, group);
    return [visible.five ? '5h' : '', visible.direct || visible.ratio ? '7d' : ''].filter(Boolean).join(' / ');
  },
  estimateHelp(quota, records = [], group = '') {
    const visible = this.estimateVisibility(quota, records, group);
    if (this.canonicalEstimates(records)[0]?.samplingMode === 'rolling') return [AieyesI18n.t("滚动估值：汇总最近 90 天的有效片段，权重每 7 天减半，按额度消耗量加权。"), visible.five ? AieyesI18n.t("5h 按对应额度片段计算。") : '', visible.direct ? AieyesI18n.t("7d 按对应周额度片段计算。") : '', visible.ratio ? AieyesI18n.t("7d 容量推算为滚动 5h 价值乘近期容量倍率。") : '', AieyesI18n.t("金额为 API 等价价值，不可兑换。")].filter(Boolean).join(' ');
    if (visible.ratio && visible.direct) return AieyesI18n.t("7d 左值：5h 等价值 × 近期容量倍率；右值：同一采样时段的 API 等价成本 ÷ 周额度消耗比例。旧记录显示整周估值；这些金额为 API 等价价值。");
    if (visible.ratio) return AieyesI18n.t("7d：5h 等价值 × 近期容量倍率；这些金额为 API 等价价值。");
    if (visible.direct) return AieyesI18n.t("7d：同一采样时段的 API 等价成本 ÷ 周额度消耗比例。旧记录显示整周估值；这些金额为 API 等价价值。");
    return AieyesI18n.t("按采样时段的 API 等价成本与对应额度消耗比例计算。");
  },
  estimateEntries(records = [], credits = false, quota = null, group = '') {
    const canonical = this.canonicalEstimates(records),rolling = canonical.filter((e) => e.samplingMode === 'rolling');
    const all = rolling.length ? rolling : canonical;
    const visible = this.estimateVisibility(quota, records, group);
    return (credits ? [['valuePer1000', '1000 credits']] : [
    ...(visible.five ? [['fiveHourValue', '5h']] : []),
    ...(visible.direct ? [['weeklyValue', AieyesI18n.t("7d 整周")]] : []),
    ...(visible.ratio ? [['weeklyRatioValue', AieyesI18n.t("7d 容量倍率")]] : [])]).
    flatMap(([field, label]) => {
      const record = all.find((e) => e.status !== 'pending' && Number.isFinite(e[field]));
      return record ? [{ field, label: field === 'weeklyValue' && record.valuationMode === 'fiveHour' ? AieyesI18n.t("7d 同期") : label, value: record[field], record, historical: record !== all[0] || record.status === 'completed' }] : [];
    });
  },
  collectionMode(settings, id) {
    const local = id === 'local', host = settings.hosts?.find(h => h.id === id);
    if (local ? settings.localDeviceEnabled === false : !host?.enabled) return 'history';
    return (local ? settings.localSessionMonitoringEnabled : host.sessionMonitoringEnabled) === false ? 'records' : 'live';
  },
  monitorsQuota(settings, id) {
    if (id === 'local') return settings.localQuotaMonitoringEnabled ?? settings.localDeviceEnabled ?? true;
    const host = settings.hosts?.find(h => h.id === id);
    return host?.quotaMonitoringEnabled ?? host?.enabled ?? false;
  },
  setCollection(settings, id, enabled, live) {
    const quota = this.monitorsQuota(settings, id);
    if (id === 'local') {
      settings.localQuotaMonitoringEnabled = quota;
      settings.localDeviceEnabled = enabled;
      if (live != null) settings.localSessionMonitoringEnabled = live;
    } else {
      const host = settings.hosts.find(h => h.id === id);
      host.quotaMonitoringEnabled = quota;
      host.enabled = enabled;
      if (live != null) host.sessionMonitoringEnabled = live;
    }
  },
  sourceEnabled(settings, source, forQuota = false) {
    const agents = (settings?.agents ?? []).filter((agent) => agent.provider === source.provider);
    const available = forQuota ? this.monitorsQuota(settings, source.hostId ?? 'local') : source.hostId == null ? settings?.localDeviceEnabled !== false : (settings?.hosts ?? []).some(host => host.id === source.hostId && host.enabled);
    return source.enabled && source.machineBinding !== 'unbound' && available && agents.length <= 1 && (
    !agents.length || agents[0].enabled && agents[0].machineIds.includes(source.hostId ?? 'local'));
  },
  usageSources(settings) {
    return (settings?.sources ?? []).filter((source) => source.provider !== 'deepseek' && this.sourceEnabled(settings, source));
  },
  estimateSources(settings, quota) {
    const account = (settings?.accounts ?? []).find((a) => a.provider === quota.provider && a.id === quota.accountId);
    if (!account) return [];
    const profiles = [account.quotaProfileId, ...(account.connections ?? []).map((c) => c.profileId)].filter(Boolean);
    return this.usageSources(settings).filter((s) => s.provider === account.provider && (
    s.accountId === account.id || (s.codexHomeId || s.agyHomeId) && profiles.some((r) => r.startsWith((s.codexHomeId || s.agyHomeId) + ':'))));
  },
  automaticEstimateState(record, settings, dashboard) {
    if (!['rolling', 'automatic'].includes(record.samplingMode) || record.samplingMode === 'automatic' && record.status === 'completed') return null;
    const separator = record.accountKey.indexOf(':'),quota = {provider: record.accountKey.slice(0, separator), accountId: record.accountKey.slice(separator + 1)};
    const enabled = this.estimateSources(settings, quota).filter((s) => s.autoValuation?.enabled);
    const rows = enabled.map((source) => ({source, status: dashboard?.sources?.find((s) => s.id === source.id)?.autoValuationStatus})).filter(({status}) => !status?.accountKey || status.accountKey === record.accountKey);
    const priority = ['waitingCoverage', 'waitingIdentity', 'waitingManual', 'waiting', 'collecting', 'sampling'];
    const selected = rows.find(({status}) => !priority.includes(status?.state)) ?? priority.flatMap((state) => rows.filter(({status}) => status?.state === state))[0];
    const labels = {sampling: AieyesI18n.t("自动采样中"), collecting: AieyesI18n.t("积累样本中"), waiting: AieyesI18n.t("等待有效样本"), waitingCoverage: AieyesI18n.t("等待完整目录用量"), waitingIdentity: AieyesI18n.t("等待订阅登录"), waitingManual: AieyesI18n.t("等待手动采样结束")};
    return {label: selected ? labels[selected.status?.state] ?? AieyesI18n.t("等待首个实时快照") : enabled.length ? AieyesI18n.t("当前账户未采样") : AieyesI18n.t("已暂停"), note: selected?.status?.note ? AieyesI18n.message(selected.status.note) : '', sourceNames: rows.map(({source}) => this.sourceDisplayName(source))};
  },
  freshness(settings, dashboard, now = Date.now() / 1000) {
    const sources = this.usageSources(settings);
    const statuses = sources.map((s) => dashboard?.sources?.find((row) => row.id === s.id)?.status);
    const stamps = statuses.map((s) => s?.updatedAt ?? 0);
    return {
      total: sources.length,
      // The oldest source is the only defensible timestamp for the entire record set.
      timestamp: stamps.length && stamps.every(Boolean) ? Math.min(...stamps) : 0,
      delayed: statuses.filter((s) => !s?.updatedAt || now - s.updatedAt > Math.max(60, (settings.historyRefreshSeconds ?? settings.refreshSeconds) * 2)).length,
      failed: statuses.filter((s) => this.syncFailure(s)).length
    };
  },
  resetDisplayTime(stamp, now = Date.now() / 1000) {
    // A zero usage percentage does not establish whether a window has started.
    // Only the source timestamp can establish its next reset.
    return Number.isFinite(stamp) && stamp > 0 && stamp > now ? stamp : null;
  },
  resetText(stamp, now = Date.now() / 1000) {
    const target = this.resetDisplayTime(stamp, now);
    if (target == null) return Number.isFinite(stamp) && stamp > 0 ? AieyesI18n.t("确认重置中") : AieyesI18n.t("重置时间未知");
    const minutes = Math.ceil((target - now) / 60),parts = [];
    if (!Number.isSafeInteger(minutes) || minutes <= 0) return AieyesI18n.t("重置时间未知");
    if (minutes >= 1440) parts.push(AieyesI18n.t("{0} 天", Math.floor(minutes / 1440)));
    if (minutes % 1440 >= 60) parts.push(AieyesI18n.t("{0} 小时", Math.floor(minutes % 1440 / 60)));
    if (minutes < 1440 && minutes % 60) parts.push(AieyesI18n.t("{0} 分", minutes % 60));
    return AieyesI18n.t("{0}后重置", parts.join(" "));
  },
  quotaReset(quotaWindow, now = Date.now() / 1000) {
    if (!(Number.isFinite(quotaWindow.resetsAt) && quotaWindow.resetsAt > 0) && quotaWindow.usedPercent === 0) {
      if (quotaWindow.windowMinutes === window.AieyesContract.windows.fiveHour) return '5h';
      if (quotaWindow.windowMinutes === window.AieyesContract.windows.week) return '7d';
    }
    const text = this.resetText(quotaWindow.resetsAt, now);
    const stamp = this.resetDisplayTime(quotaWindow.resetsAt, now),date = new Date(stamp * 1000);
    if (stamp == null || !Number.isFinite(date.getTime())) return text;
    const pad = (n) => String(n).padStart(2, '0');
    return text + ' · ' + pad(date.getMonth() + 1) + '/' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  },
  subscription(plan) {
    const name = String(plan ?? '').trim();
    const qoder = { personal_standard: 'Free', personal_professional: 'Pro', personal_professional_plus: 'Pro+', personal_ultra: 'Ultra' }[name.toLowerCase()];
    if (qoder) return qoder;
    return { plus: 'Plus', pro: 'Pro', free: 'Free', max: 'Max', team: 'Team', business: 'Business', enterprise: 'Enterprise', api: 'API' }[name.toLowerCase()] ?? (name ? name[0].toLocaleUpperCase() + name.slice(1) : '');
  },
  modelSearchText(value) {
    return String(value ?? '').normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/([a-z])([0-9])/g, '$1 $2').replace(/([0-9])([a-z])/g, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  },
  modelSearch(price, query) {
    const text = this.modelSearchText(price.id + ' ' + (price.name ?? ''));
    return this.modelSearchText(query).split(' ').filter(Boolean).every((term) => text.includes(term));
  },
  pricingGapResolved(gap, prices, mappings) {
    let price;
    if (Object.hasOwn(mappings, gap.model)) price = prices.find((p) => p.id === mappings[gap.model]);
    else {
      price = prices.find((p) => p.id === gap.model);
      if (!price) {const matches = prices.filter((p) => p.id.slice(p.id.indexOf('/') + 1) === gap.model);if (matches.length === 1) price = matches[0];}
    }
    return !!price && !gap.model.startsWith('antigravity-unknown-') && ['input', 'output', 'cacheRead', 'cacheWrite'].every((key) => !(gap.tokens?.[key] > 0) || Number.isFinite(price[key]) && price[key] >= 0);
  },
  compactMoney(value) {
    if (!Number.isFinite(value)) return '—';
    for (const [size, suffix] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (Math.abs(value) >= size * 0.999995) return '$' + (value / size).toFixed(2) + suffix;
    return '$' + value.toFixed(2);
  },
  estimateWindows(q) {
    const windows = q.windows ?? [];
    if (q.provider === 'antigravity') {
      const groups = [...new Set(windows.map((w) => w.groupId || w.groupName || ''))];
      return groups.filter((g) => ['gemini', 'gemini models', 'gemini-4-argon', 'gemini 4 argon', 'claude-gpt', 'claude and gpt models'].includes(g.toLowerCase())).flatMap((g) => {
        const rows = windows.filter((w) => (w.groupId || w.groupName) === g);
        const five = rows.filter((w) => w.windowMinutes === window.AieyesContract.windows.fiveHour),week = rows.filter((w) => w.windowMinutes === window.AieyesContract.windows.week);
        return five.length === 1 ? five : !five.length && week.length === 1 ? week : [];
      });
    }
    const five = windows.filter((w) => w.windowMinutes === window.AieyesContract.windows.fiveHour),week = windows.filter((w) => w.windowMinutes === window.AieyesContract.windows.week);
    return five.length === 1 ? five : q.provider === 'claude' && five.some((w) => w.id === 'five_hour') ? five.filter((w) => w.id === 'five_hour') : week.length === 1 ? week : week.filter((w) => q.provider === 'claude' && w.id === 'seven_day');
  },
  estimateLine(records = [], quota = null, group = '') {
    return this.estimateParts(records, quota, group).join('  ');
  },
  estimateParts(records = [], quota = null, group = '') {
    const entries = this.estimateEntries(records, false, quota, group),value = (field) => {const entry = entries.find((e) => e.field === field);return entry ? this.compactMoney(entry.value) : null;};
    const five = value('fiveHourValue'),week = [value('weeklyRatioValue'), value('weeklyValue')].filter((v) => v !== null);
    const parts = [five !== null ? '5h ≈ ' + five : '', week.length ? '7d ≈ ' + week.join('/') : ''].filter(Boolean);
    return parts.length ? parts : [AieyesI18n.t("额度估值")];
  },
  creditEstimateLine(records = []) {
    const entry = this.estimateEntries(records, true)[0];
    return entry ? AieyesI18n.t("credits 估值（1000 credits ≈ ") + this.compactMoney(entry.value) + '）' : AieyesI18n.t("credits 估值");
  },
  migrateProviderPreferences(settings) {
    const aliases = settings?.accountAliases ?? {},key = (s) => aliases[s] ?? (s.startsWith('agy:') ? 'antigravity:' + s.slice(4) : s);
    try {
      const marker = JSON.stringify(aliases);if (localStorage.getItem('aieyes.antigravity.preferences') === marker) return;
      const pref = this.panelPreference(),old = pref.providers.agy;
      if (old) {const current = pref.providers.antigravity;pref.providers.antigravity = current ? { mode: current.mode === 'custom' || old.mode === 'custom' ? 'custom' : 'auto', keys: [...new Set([...(current.keys ?? []), ...(old.keys ?? [])].map(key))] } : { ...old, keys: (old.keys ?? []).map(key) };delete pref.providers.agy;localStorage.setItem('aieyes.panel.accounts.v2', JSON.stringify(pref));}
      for (const name of Object.keys(localStorage)) {if (name.startsWith('quota.expanded.v2.') && name.includes('.agy:')) {const i = name.indexOf('.agy:') + 1,next = name.slice(0, i) + key(name.slice(i));if (localStorage.getItem(next) == null) localStorage.setItem(next, localStorage.getItem(name));}}
      const view = JSON.parse(localStorage.getItem('aieyes.panel.view') || '{}');if (view.provider === 'agy') view.provider = 'antigravity';if (view.accountKey) view.accountKey = key(view.accountKey);localStorage.setItem('aieyes.panel.view', JSON.stringify(view));
      localStorage.setItem('aieyes.antigravity.preferences', marker);
    } catch (_) {}
  },
  nextTargetTime(time, zone, now = new Date()) {
    zone = zone?.trim();
    if (!zone) return { status: 'pending', date: null, approximate: false };
    if (typeof time !== 'string' || time.length !== 5 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { status: 'invalidTime', date: null, approximate: false };
    try {
      let parts,approximate = false;
      if (zone.includes('/') || zone === 'UTC' || zone === 'GMT') {
        const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        parts = (date) => Object.fromEntries(formatter.formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
      } else {
        const offset = zone.match(/(?:^|\s)(?:UTC|GMT)?([+-])(\d{2}):?(\d{2})$/);
        if (!offset || Number(offset[3]) >= 60 || Number(offset[2]) * 60 + Number(offset[3]) > 18 * 60) return { status: 'invalidZone', date: null, approximate: false };
        const minutes = (Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === '-' ? -1 : 1);
        parts = (date) => {const local = new Date(date.getTime() + minutes * 60_000);return { hour: local.getUTCHours(), minute: local.getUTCMinutes() };};
        approximate = true;
      }
      const [hour, minute] = time.split(':').map(Number),start = Math.floor(now.getTime() / 60_000) * 60_000;
      if (!Number.isFinite(start)) return { status: 'unavailable', date: null, approximate: false };
      for (let i = 1; i <= 2880; i++) {
        const date = new Date(start + i * 60_000),actual = parts(date);
        if (actual.hour === hour && actual.minute === minute) return { status: 'ready', date, approximate };
      }
      return { status: 'unavailable', date: null, approximate: false };
    } catch (_) {return { status: 'invalidZone', date: null, approximate: false };}
  },
  targetTimeLocal(time, zone, now = new Date()) {
    const next = this.nextTargetTime(time, zone, now);
    if (next.date) return AieyesI18n.t("本地 ") + next.date.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) + (next.approximate ? AieyesI18n.t("（按当前偏移估算）") : '');
    return { pending: AieyesI18n.t("目标时区待读取"), invalidTime: AieyesI18n.t("请输入 HH:mm") }[next.status] ?? AieyesI18n.t("时区换算待确认，以部署状态为准");
  },
  sshCommand(host, platform = 'linux') {
    const quote = (value) => {
      const text = String(value);
      return /^[A-Za-z0-9_./:@=,+~-]+$/.test(text) ? text : "'" + text.replaceAll("'", platform === 'windows' ? "''" : "'\\''") + "'";
    };
    const args = ['ssh'];
    if (host.port) args.push('-p', String(host.port));
    if (host.identityFile) args.push('-i', quote(host.identityFile));
    const target = host.username && !String(host.target).includes('@') ? host.username + '@' + host.target : String(host.target);
    if (target.startsWith('-')) args.push('--');
    args.push(quote(target));return args.join(' ');
  },
  formValues(form) {
    // A radio group contributes only its checked value (restoreForm sets it through the RadioNodeList).
    return Object.fromEntries([...form.querySelectorAll('input[name],select[name],textarea[name]')].filter((el) => el.type !== 'radio' || el.checked).map((el) =>
    [el.name, el.type === 'checkbox' ? el.checked : el.value]));
  },
  restoreForm(form, values) {
    for (const [name, value] of Object.entries(values ?? {})) {
      const el = form.elements.namedItem(name);
      if (!el) continue;
      if (el.type === 'checkbox') el.checked = value;else if (el.value !== String(value)) el.value = value;
    }
  }
};
