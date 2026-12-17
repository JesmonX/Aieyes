/* Single-window split-pane account switcher; credentials remain on each machine. */
(() => {
  const e = (v) => AieyesUI.escapeHTML(v ?? '');
  const SWITCHABLE = ['codex', 'antigravity'];
  const providerName = (p) => window.AieyesContract?.providers?.[p] || (p === 'antigravity' ? 'Antigravity' : 'Codex');
  const authModule = (p = provider) => p === 'antigravity' ? window.AieyesAgyAuth : window.AieyesCodexAuth;

  let dialog = null;
  let provider = 'codex';
  let initialAccountKey = '';
  let initialSourceId = '';
  let selectedSourceId = '';
  let selectedAccountKey = '';
  let userPickedSource = false;
  let userPickedAccount = false;
  let rows = [];
  let errors = [];
  let sourceErrors = new Map();
  let pendingSources = new Set();
  let checking = false;
  let inspections = new Map();
  let inspecting = false;
  let inspectError = '';
  let preparing = false;
  let prepared = null;
  let preparedFor = null;
  let committing = false;
  let switchError = '';
  let switchNotice = '';
  let switchedPending = null;
  let resumeSessions = [];
  let showProcessDetails = false;
  let embedded = false;
  let generation = 0;
  let selectionGen = 0;
  let onComplete = null;
  let opener = null;

  function sourcesForProvider(p = provider) {
    const list = (state.settings?.sources ?? []).filter((s) => s.provider === p && AieyesUI.sourceEnabled(state.settings, s));
    if (p === 'antigravity') {
      list.sort((a, b) => Number(Boolean(b.agyHomeId)) - Number(Boolean(a.agyHomeId)));
    }
    return list;
  }

  function selectedSource() {
    return sourcesForProvider().find((s) => s.id === selectedSourceId) ?? null;
  }

  function sourceMachineName(source) {
    if (!source) return '';
    if (!source.hostId) return AieyesI18n.t("本机");
    return state.settings?.hosts?.find((h) => h.id === source.hostId)?.name || source.hostId;
  }

  function homeIdOf(source) {
    return provider === 'antigravity' ? source?.agyHomeId : source?.codexHomeId;
  }

  function accountKeyOf(account) {
    return account.provider + ':' + account.id;
  }

  function profileForAccount(account, source, target, info) {
    const profiles = info?.profiles ?? [];
    if (!profiles.length) return null;
    const homeId = homeIdOf(source) || '';
    const refs = window.AieyesAgentSettings?.profiles?.(account) ?? [];
    if (account.identityKey) {
      const byIdentity = profiles.find((p) => p.identity?.key === account.identityKey);
      if (byIdentity) return byIdentity;
    }
    if (homeId) {
      const byRef = profiles.find((p) => refs.includes(homeId + ':' + p.id));
      if (byRef) return byRef;
    }
    if (target?.profileId) {
      const bare = target.profileId.includes(':') ? target.profileId.split(':').slice(1).join(':') : target.profileId;
      const byTarget = profiles.find((p) => p.id === bare);
      if (byTarget) return byTarget;
    }
    return null;
  }

  function accountItems(source = selectedSource()) {
    const info = source ? inspections.get(source.id) : null;
    const apiActive = provider === 'codex' && info?.selected?.kind === 'api';
    const accounts = (state.settings?.accounts ?? []).filter((a) => a.provider === provider && !a.archived);
    const matchedProfileIds = new Set();
    const items = accounts.map((a) => {
      const key = accountKeyOf(a);
      const target = source ? rows.find((r) => r.accountKey === key && r.sourceId === source.id) : null;
      const profile = source ? profileForAccount(a, source, target, info) : null;
      if (profile) matchedProfileIds.add(profile.id);
      const quota = (state.dashboard?.quotas ?? []).find((q) => q.provider === provider && q.accountId === a.id);
      const email = profile?.identity?.email || quota?.identity?.email || '';
      const plan = profile?.identity?.plan || quota?.plan || '';
      const credential = target?.credential === false ? false : (profile ? true : (target ? target.credential : null));
      const current = credential === false ? false : (profile ? Boolean(profile.current) && !apiActive : target?.current === true);
      const bound = target ? target.bound !== false : Boolean(profile);
      const profileId = profile?.id || (target?.profileId?.includes(':') ? target.profileId.split(':').slice(1).join(':') : '');
      const blockingReason = target?.reason || '';
      const draftReason = target?.draftReason || '';
      const canSwitch = Boolean(source) && credential === true && !current && bound && target?.available !== false && !blockingReason && (Boolean(profile) || target?.canSwitch === true) && Boolean(profileId || profile);
      return {
        key,
        accountId: a.id,
        name: a.name,
        email,
        plan,
        profile,
        profileId,
        target,
        current,
        credential,
        bound,
        canSwitch,
        canDraft: target?.canDraft !== false,
        reason: blockingReason,
        draftReason,
        unregistered: false,
      };
    });
    for (const p of info?.profiles ?? []) {
      if (matchedProfileIds.has(p.id)) continue;
      const current = Boolean(p.current) && !apiActive;
      items.push({
        key: 'profile:' + p.id,
        accountId: '',
        name: p.name || p.identity?.email || p.id,
        email: p.identity?.email || '',
        plan: p.identity?.plan || '',
        profile: p,
        profileId: p.id,
        target: null,
        current,
        credential: true,
        bound: true,
        canSwitch: Boolean(source) && !current,
        canDraft: true,
        reason: '',
        draftReason: '',
        unregistered: true,
      });
    }
    return items;
  }

  function selectedAccountItem(source = selectedSource()) {
    const items = accountItems(source);
    return items.find((i) => i.key === selectedAccountKey) ?? null;
  }

  function currentActiveName(source, info) {
    if (provider === 'codex' && info?.selected?.kind === 'api') {
      return info.selected.name || AieyesI18n.t("当前 API");
    }
    const currentProfile = info?.profiles?.find((p) => p.current);
    if (currentProfile) {
      const matched = (state.settings?.accounts ?? []).find((a) => a.provider === provider && !a.archived && (
        (a.identityKey && a.identityKey === currentProfile.identity?.key) ||
        (homeIdOf(source) && (window.AieyesAgentSettings?.profiles?.(a) ?? []).includes(homeIdOf(source) + ':' + currentProfile.id))
      ));
      return matched?.name || currentProfile.name;
    }
    const row = rows.find((r) => r.sourceId === source?.id && r.current === true);
    return row?.accountName || '';
  }

  function sourceLoggedCount(source) {
    const info = inspections.get(source.id);
    if (info?.profiles) return info.profiles.length;
    const seen = new Set();
    for (const r of rows) {
      if (r.sourceId === source.id && r.credential === true) seen.add(r.accountKey);
    }
    return seen.size;
  }

  function resolveInitialSelection() {
    const sources = sourcesForProvider();
    if (!sources.length) {
      selectedSourceId = '';
    } else if (!selectedSourceId || !sources.some((s) => s.id === selectedSourceId) || (!userPickedSource && !initialSourceId && rows.length)) {
      if (initialSourceId && sources.some((s) => s.id === initialSourceId)) {
        selectedSourceId = initialSourceId;
      } else if (initialAccountKey) {
        const ready = sources.find((s) => rows.some((r) => r.accountKey === initialAccountKey && r.sourceId === s.id && r.canSwitch));
        const signed = sources.find((s) => rows.some((r) => r.accountKey === initialAccountKey && r.sourceId === s.id && r.credential === true));
        const local = sources.find((s) => !s.hostId);
        selectedSourceId = (ready || signed || local || sources[0]).id;
      } else {
        selectedSourceId = (sources.find((s) => !s.hostId) || sources[0]).id;
      }
    }
    const items = accountItems(selectedSource());
    if (!items.length) {
      selectedAccountKey = initialAccountKey || '';
    } else if (!selectedAccountKey || !items.some((i) => i.key === selectedAccountKey) || (!userPickedAccount && !initialAccountKey && (rows.length || inspections.has(selectedSourceId)))) {
      if (initialAccountKey && items.some((i) => i.key === initialAccountKey)) {
        selectedAccountKey = initialAccountKey;
      } else {
        const switchable = items.find((i) => i.canSwitch);
        const nonCurrent = items.find((i) => !i.current);
        selectedAccountKey = (switchable || nonCurrent || items[0]).key;
      }
    }
  }

  function isLocked() {
    return committing || (embedded && Boolean(authModule()?.busy));
  }

  function resetSwitchState() {
    preparing = false;
    prepared = null;
    preparedFor = null;
    switchError = '';
    switchNotice = '';
    switchedPending = null;
    resumeSessions = [];
    showProcessDetails = false;
  }

  function close() {
    generation++;
    selectionGen++;
    embedded = false;
    committing = false;
    resetSwitchState();
    authModule()?.leave?.();
    if (dialog?.open) dialog.close();
    if (dialog) dialog.innerHTML = '';
    opener?.focus?.({ preventScroll: true });
  }

  function eligible(key) {
    const a = state.settings?.accounts.find((a) => a.provider + ':' + a.id === key && !a.archived);
    return SWITCHABLE.includes(a?.provider) && state.settings.sources.some((s) => s.provider === a.provider && AieyesUI.sourceEnabled(state.settings, s));
  }

  async function refresh(key, changed) {
    let targets = await api('accounts.targets', key ? { accountKey: key } : {});
    const targetProvider = key ? key.split(':')[0] : provider;
    const relevant = targets.filter((t) => (!key || t.accountKey === key) && (!targetProvider || t.provider === targetProvider) && !t.nativeConnectionId);
    const reconcileTargets = relevant.filter((t) => SWITCHABLE.includes(t.provider));
    const checkingSources = new Set(reconcileTargets.map((t) => t.sourceId));
    const errMap = new Map();
    changed?.(relevant, [], checkingSources, errMap);
    const sourcePairs = [...new Map(reconcileTargets.map((t) => [t.sourceId, t.provider])).entries()];
    const issues = [];
    const machineName = (sourceId) => AieyesUI.machineLabel(relevant.find((t) => t.sourceId === sourceId), sourceId);
    await Promise.all(sourcePairs.map(async ([sourceId, prov]) => {
      try {
        const method = prov === 'antigravity' ? 'agyAuth.reconcile' : 'codexAuth.reconcile';
        const accountId = key?.startsWith(prov + ':') ? key.slice(prov.length + 1) : '';
        const result = await api(method, { sourceId, accountId });
        window.AieyesAgentSettings?.accept?.(await api('settings.get'));
        if (result?.issues?.length) {
          const joined = result.issues.map((i) => i.message).join('；');
          errMap.set(sourceId, joined);
          issues.push(...result.issues.map((i) => machineName(i.sourceId || sourceId) + '：' + i.message));
        }
      } catch (error) {
        const msg = String(error.message ?? error);
        errMap.set(sourceId, msg);
        issues.push(machineName(sourceId) + '：' + msg);
      }
      targets = await api('accounts.targets', key ? { accountKey: key } : {});
      const nextRelevant = targets.filter((t) => (!key || t.accountKey === key) && (!targetProvider || t.provider === targetProvider) && !t.nativeConnectionId);
      checkingSources.delete(sourceId);
      changed?.(nextRelevant, [...issues], new Set(checkingSources), new Map(errMap));
    }));
    await window.AieyesAgentSettings?.refreshStatuses?.(false);
    return targets.filter((t) => (!key || t.accountKey === key) && (!targetProvider || t.provider === targetProvider) && !t.nativeConnectionId);
  }

  async function inspectSource(sourceId, revision, selRev, force = false) {
    if (!sourceId) return null;
    if (!force && inspections.has(sourceId)) return inspections.get(sourceId);
    inspecting = true;
    inspectError = '';
    paint();
    try {
      const method = provider === 'antigravity' ? 'agyAuth.profiles.inspect' : 'codexAuth.inspect';
      const loaded = await api(method, { sourceId, accountId: '' });
      if (revision !== generation) return null;
      if (loaded && Array.isArray(loaded.profiles)) inspections.set(sourceId, loaded);
      if (selRev === selectionGen) {
        inspecting = false;
        resolveInitialSelection();
        paint();
      }
      return loaded && Array.isArray(loaded.profiles) ? loaded : null;
    } catch (error) {
      if (revision === generation && selRev === selectionGen) {
        inspecting = false;
        inspectError = error.message ?? String(error);
        paint();
      }
      return null;
    }
  }

  async function ensureManaged(source) {
    if (!source) return;
    if (provider === 'antigravity' && !source.agyHomeId) {
      await api('agyAuth.enable', { sourceId: source.id, accountId: '' });
      window.AieyesAgentSettings?.accept?.(await api('settings.get'));
    } else if (provider === 'codex' && !source.codexHomeId) {
      await api('codexAuth.enable', { sourceId: source.id, accountId: '' });
      window.AieyesAgentSettings?.accept?.(await api('settings.get'));
    }
  }

  async function syncSelectionPreflight(forceInspect = false, forcePrepare = false) {
    if (embedded || committing || switchedPending || resumeSessions.length) return;
    const revision = generation;
    const selRev = ++selectionGen;
    const source = selectedSource();
    if (!source) {
      inspecting = false;
      preparing = false;
      prepared = null;
      preparedFor = null;
      paint();
      return;
    }
    const info = await inspectSource(source.id, revision, selRev, forceInspect);
    if (revision !== generation || selRev !== selectionGen || embedded || committing) return;
    const item = selectedAccountItem(source);
    if (!item || !item.canSwitch || !item.profileId) {
      preparing = false;
      prepared = null;
      preparedFor = null;
      switchError = '';
      paint();
      return;
    }
    if (!forcePrepare && prepared && preparedFor && preparedFor.sourceId === source.id && preparedFor.profileId === item.profileId) {
      paint();
      return;
    }
    preparing = true;
    prepared = null;
    preparedFor = null;
    switchError = '';
    switchNotice = '';
    paint();
    try {
      await ensureManaged(source);
      if (revision !== generation || selRev !== selectionGen) return;
      const method = provider === 'antigravity' ? 'agyAuth.switch.prepare' : 'codexAuth.switch.prepare';
      const result = await api(method, { sourceId: source.id, accountId: item.accountId, profileId: item.profileId });
      if (revision !== generation || selRev !== selectionGen) return;
      prepared = result;
      preparedFor = { sourceId: source.id, profileId: item.profileId, accountId: item.accountId, name: item.name };
      preparing = false;
      paint();
    } catch (error) {
      if (revision !== generation || selRev !== selectionGen) return;
      preparing = false;
      prepared = null;
      preparedFor = null;
      switchError = error.message ?? String(error);
      paint();
    }
  }

  async function refreshAfterSwitch(pending) {
    switchedPending = pending;
    committing = true;
    switchError = '';
    paint();
    try {
      if (pending.settingsPending) {
        window.AieyesAgentSettings?.accept?.(await api('settings.get'));
        if (state.page === 'settings' && typeof renderSettings === 'function') renderSettings(false);
        void loadDashboard();
        pending.settingsPending = false;
      } else {
        void loadDashboard();
      }
      const method = provider === 'antigravity' ? 'agyAuth.profiles.inspect' : 'codexAuth.inspect';
      const loaded = await api(method, { sourceId: pending.sourceId, accountId: '' });
      if (pending.revision !== generation) return;
      inspections.set(pending.sourceId, loaded);
      const current = loaded?.profiles?.find((p) => p.id === pending.profileId)?.current === true;
      const updated = provider === 'antigravity'
        ? await window.AieyesAgentSettings?.refreshAgySource?.(pending.sourceId)
        : await window.AieyesAgentSettings?.refreshCodexSource?.(pending.sourceId);
      if (pending.revision !== generation) return;
      if (current) {
        const msg = provider === 'antigravity'
          ? (resumeSessions.length
            ? AieyesI18n.t("Antigravity 账户已切换，可直接复制下方命令恢复先前会话")
            : AieyesI18n.t("Antigravity 账户已切换"))
          : AieyesI18n.t("账户已切换，请按需重新打开 Codex 或 ChatGPT 并恢复会话");
        switchNotice = msg;
        if (updated === false) {
          switchError = AieyesI18n.t("账户已切换，设备状态刷新失败，请重试读取。");
          committing = false;
          paint();
          return;
        }
        if (pending.warning) {
          switchedPending = null;
          switchError = pending.warning;
          committing = false;
          paint();
          return;
        }
        switchedPending = null;
        committing = false;
        if (provider === 'antigravity' && resumeSessions.length) {
          paint();
          return;
        }
        const source = sourcesForProvider().find((s) => s.id === pending.sourceId);
        const context = [pending.name, sourceMachineName(source)].filter(Boolean).join(' · ');
        const completed = onComplete;
        const result = { kind: 'switch', sourceId: pending.sourceId, accountId: pending.accountId, message: msg };
        close();
        completed?.(result);
        notify([context, msg].filter(Boolean).join(' · '), 'info', 'account-flow');
      } else {
        switchedPending = null;
        switchNotice = '';
        switchError = AieyesI18n.t("当前登录与目标账户不一致，请重新检查。");
        committing = false;
        paint();
      }
    } catch (error) {
      if (pending.revision !== generation) return;
      switchNotice = AieyesI18n.t("切换已提交，当前账户待确认。");
      switchError = AieyesI18n.t("状态读取失败：") + (error.message ?? String(error));
      committing = false;
      paint();
    }
  }

  async function commitSwitch() {
    if (committing || preparing || !prepared || !preparedFor) return;
    const source = selectedSource();
    if (!source || preparedFor.sourceId !== source.id) return;
    const processes = prepared.processes ?? [];
    if (processes.some((p) => !p.canClose)) return;
    const target = { ...preparedFor };
    const opId = prepared.operationId;
    const revision = generation;
    committing = true;
    switchError = '';
    switchNotice = '';
    paint();
    try {
      const method = provider === 'antigravity' ? 'agyAuth.switch.commit' : 'codexAuth.switch.commit';
      const result = await api(method, { sourceId: target.sourceId, accountId: target.accountId, operationId: opId, closeProcesses: true });
      if (revision !== generation) return;
      if (result.status !== 'succeeded') throw new Error(result.error || AieyesI18n.t("切换尚未完成，请重新检查"));
      prepared = null;
      preparedFor = null;
      resumeSessions = provider === 'antigravity' ? (result.resumeSessions ?? []) : [];
      await refreshAfterSwitch({
        sourceId: target.sourceId,
        profileId: target.profileId,
        accountId: target.accountId,
        name: target.name,
        settingsPending: Boolean(result.accountId),
        warning: result.statusWarning || '',
        revision,
      });
    } catch (error) {
      if (revision !== generation) return;
      prepared = null;
      preparedFor = null;
      committing = false;
      switchError = error.message ?? String(error);
      paint();
    }
  }

  function enterLogin(sourceId, accountId = '') {
    const revision = generation;
    const mod = authModule(provider);
    if (!mod) return;
    const opened = mod.open(accountId, sourceId, 'login', (result) => {
      if (revision !== generation || !dialog?.open) return;
      const completed = onComplete;
      close();
      completed?.(result);
    });
    if (opened === false) return;
    embedded = true;
    paint();
  }

  function machineCardHTML(s) {
    const selected = s.id === selectedSourceId;
    const isChecking = pendingSources.has(s.id);
    const err = sourceErrors.get(s.id);
    const info = inspections.get(s.id);
    const activeName = currentActiveName(s, info);
    const count = sourceLoggedCount(s);
    const name = sourceMachineName(s);
    const icon = uiIcon(s.hostId ? 'hosts' : 'computer');
    let pillKind = 'muted';
    let pillText = AieyesI18n.t("未登录");
    if (isChecking) {
      pillKind = 'neutral';
      pillText = AieyesI18n.t("检查中…");
    } else if (err) {
      pillKind = 'warn';
      pillText = AieyesI18n.t("异常 · 可重试");
    } else if (activeName) {
      pillKind = 'ok';
      pillText = AieyesI18n.t("当前：{0}", activeName);
    } else if (count > 0) {
      pillKind = 'neutral';
      pillText = AieyesI18n.t("已登录 · 未选用");
    }
    const meta = count > 0 ? AieyesI18n.t("已登录 {0} 个账户", count) : (isChecking ? AieyesI18n.t("等待检查") : '');
    return `<button type="button" class="switch-tile machine-tile${selected ? ' is-selected' : ''}${err ? ' is-error' : ''}" data-switch-source="${e(s.id)}" aria-pressed="${selected}">
      <span class="switch-tile-top">
        <span class="switch-tile-icon">${icon}</span>
        <span class="switch-tile-main">
          <span class="switch-tile-title-row">
            <strong class="switch-tile-name">${e(name)}</strong>
            ${selected ? `<span class="switch-check" aria-hidden="true">${uiIcon('complete')}</span>` : ''}
          </span>
          <small class="switch-tile-sub source-path" title="${e(s.path)}">${e(AieyesUI.shortPath(s.path))}</small>
        </span>
      </span>
      <span class="switch-tile-foot">
        <span class="switch-pill" data-tone="${pillKind}">${e(pillText)}</span>
        ${meta ? `<span class="switch-tile-meta">${e(meta)}</span>` : ''}
      </span>
    </button>`;
  }

  function accountCardHTML(item) {
    const selected = item.key === selectedAccountKey;
    const initial = (item.name || item.email || '?').trim().slice(0, 1).toUpperCase();
    let pillKind = 'muted';
    let pillText = AieyesI18n.t("状态待确认");
    let meta = AieyesI18n.t("点击选中");
    if (item.current && item.bound) {
      pillKind = 'ok';
      pillText = AieyesI18n.t("当前使用");
      meta = AieyesI18n.t("正在使用");
    } else if (!item.bound) {
      pillKind = 'warn';
      pillText = AieyesI18n.t("待完成关联");
      meta = AieyesI18n.t("需关联");
    } else if (item.canSwitch) {
      pillKind = selected ? 'accent' : 'neutral';
      pillText = AieyesI18n.t("已登录 · 可切换");
      meta = selected ? AieyesI18n.t("已选中") : AieyesI18n.t("点击选中");
    } else if (item.credential === false) {
      pillKind = 'muted';
      pillText = AieyesI18n.t("此机器未登录");
      meta = AieyesI18n.t("需先登录");
    }
    const planLabel = item.plan ? AieyesUI.subscription(item.plan) : '';
    return `<button type="button" class="switch-tile account-tile${selected ? ' is-selected' : ''}${item.current && item.bound ? ' is-current' : ''}${!item.canSwitch && !item.current ? ' is-dim' : ''}" data-switch-account-item="${e(item.key)}" aria-pressed="${selected}">
      <span class="switch-tile-top">
        <span class="switch-avatar" data-tone="${pillKind}">${e(initial)}</span>
        <span class="switch-tile-main">
          <span class="switch-tile-title-row">
            <strong class="switch-tile-name">${e(item.name)}</strong>
            ${planLabel ? `<span class="switch-plan-badge">${e(planLabel)}</span>` : ''}
            ${selected ? `<span class="switch-check" aria-hidden="true">${uiIcon('complete')}</span>` : ''}
          </span>
          ${item.email ? `<small class="switch-tile-sub" title="${e(item.email)}">${e(item.email)}</small>` : ''}
        </span>
      </span>
      <span class="switch-tile-foot">
        <span class="switch-pill" data-tone="${pillKind}">${e(pillText)}</span>
        <span class="switch-tile-meta">${e(meta)}</span>
      </span>
    </button>`;
  }

  function preflightHTML(source, item) {
    if (resumeSessions.length) {
      return `<div class="switch-preflight" data-tone="ok" role="status">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon('checked')}</span>
          <div class="switch-preflight-copy">
            <p class="switch-preflight-route"><strong>${e(switchNotice || AieyesI18n.t("Antigravity 账户已切换，可直接复制下方命令恢复先前会话"))}</strong></p>
            <div class="switch-resume-list">${resumeSessions.map((s, idx) => `<div class="switch-resume-row"><div class="row-body"><code>${e(s.command)}</code>${s.cwd ? `<small class="muted">${e(AieyesUI.shortPath(s.cwd))}</small>` : ''}</div><button type="button" data-switch-action="copyResume" data-index="${idx}">${AieyesI18n.t("复制恢复命令")}</button></div>`).join('')}</div>
          </div>
        </div>
      </div>`;
    }
    if (switchedPending) {
      return `<div class="switch-preflight" data-tone="warn" role="alert">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon('warning')}</span>
          <div class="switch-preflight-copy">
            ${switchNotice ? `<p class="switch-preflight-route"><strong>${e(switchNotice)}</strong></p>` : ''}
            ${switchError ? `<p class="switch-preflight-desc error-text">${e(AieyesI18n.message(switchError))}</p>` : ''}
          </div>
          <button type="button" data-switch-action="retryStatus" ${committing ? 'disabled' : ''}>${AieyesI18n.t("重试读取")}</button>
        </div>
      </div>`;
    }
    if (!source) {
      return `<div class="switch-preflight" data-tone="muted"><p class="switch-preflight-desc">${AieyesI18n.t("请先在左侧选择运行机器。")}</p></div>`;
    }
    if (!item) {
      return `<div class="switch-preflight" data-tone="muted"><p class="switch-preflight-desc">${AieyesI18n.t("请在右侧选择要切换的账户。")}</p></div>`;
    }
    const info = inspections.get(source.id);
    const machine = sourceMachineName(source);
    const fromName = currentActiveName(source, info) || AieyesI18n.t("当前登录");

    if (item.current && item.bound && item.canDraft) {
      return `<div class="switch-preflight" data-tone="ok" role="status">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon('checked')}</span>
          <div class="switch-preflight-copy">
            <p class="switch-preflight-route"><strong>${e(item.name)}</strong> · ${e(machine)}</p>
            <p class="switch-preflight-desc">${AieyesI18n.t("「{0}」正在「{1}」上使用中，请选择其他账户或切换其他机器。", e(item.name), e(machine))}</p>
          </div>
        </div>
      </div>`;
    }

    if (!item.canSwitch) {
      const reason = item.reason || item.draftReason || inspectError || sourceErrors.get(source.id) || '';
      const message = !item.bound
        ? AieyesI18n.t("「{0}」在「{1}」上尚未完成关联，点击下方按钮完成后即可切换。", e(item.name), e(machine))
        : item.credential === false
          ? AieyesI18n.t("「{0}」在「{1}」上尚未登录，点击下方按钮登录后即可切换。", e(item.name), e(machine))
          : AieyesI18n.t("「{0}」在「{1}」上的登录状态待确认，可点击重新检查或前往登录检查。", e(item.name), e(machine));
      return `<div class="switch-preflight" data-tone="${!item.bound || reason ? 'warn' : 'muted'}" role="status">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon(!item.bound || reason ? 'warning' : 'info')}</span>
          <div class="switch-preflight-copy">
            <p class="switch-preflight-route"><strong>${e(item.name)}</strong> · ${e(machine)}${item.current ? ` · ${AieyesI18n.t("正在使用")}` : ''}</p>
            <p class="switch-preflight-desc">${message}</p>
            ${reason ? `<p class="switch-preflight-desc error-text">${e(AieyesI18n.message(reason))}</p>` : ''}
          </div>
        </div>
      </div>`;
    }

    if (committing) {
      return `<div class="switch-preflight" data-tone="muted" role="status">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon('switch')}</span>
          <div class="switch-preflight-copy">
            <p class="switch-preflight-route"><strong>${e(fromName)}</strong> → <strong>${e(item.name)}</strong> · ${e(machine)}</p>
            <p class="switch-preflight-desc">${AieyesI18n.t("正在切换…")}</p>
          </div>
        </div>
      </div>`;
    }

    if (inspecting || preparing) {
      return `<div class="switch-preflight" data-tone="muted" role="status">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon('refresh')}</span>
          <div class="switch-preflight-copy">
            <p class="switch-preflight-route"><strong>${e(fromName)}</strong> → <strong>${e(item.name)}</strong> · ${e(machine)}</p>
            <p class="switch-preflight-desc">${AieyesI18n.t("正在检查运行中进程…")}</p>
          </div>
        </div>
      </div>`;
    }

    if (switchError) {
      return `<div class="switch-preflight" data-tone="warn" role="alert">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon('warning')}</span>
          <div class="switch-preflight-copy">
            <p class="switch-preflight-route"><strong>${e(fromName)}</strong> → <strong>${e(item.name)}</strong> · ${e(machine)}</p>
            <p class="switch-preflight-desc error-text">${e(AieyesI18n.message(switchError))}</p>
          </div>
          <button type="button" data-switch-action="retryPrepare">${AieyesI18n.t("重新检查")}</button>
        </div>
      </div>`;
    }

    if (!prepared) {
      return `<div class="switch-preflight" data-tone="muted">
        <div class="switch-preflight-head">
          <span class="switch-preflight-icon">${uiIcon('info')}</span>
          <div class="switch-preflight-copy">
            <p class="switch-preflight-route"><strong>${e(fromName)}</strong> → <strong>${e(item.name)}</strong> · ${e(machine)}</p>
            <p class="switch-preflight-desc">${AieyesI18n.t("正在检查运行中进程…")}</p>
          </div>
          <button type="button" data-switch-action="retryPrepare">${AieyesI18n.t("重新检查")}</button>
        </div>
      </div>`;
    }

    const processes = prepared.processes ?? [];
    const blocked = processes.some((p) => !p.canClose);
    const fast = processes.length === 0;
    const activeTurns = processes.filter((p) => p.activeTurn);
    const preservedCount = prepared.preservedProcesses?.length ?? 0;
    const tone = blocked || !fast ? 'warn' : 'ok';
    const summaryCopy = blocked
      ? AieyesI18n.t("暂时无法切换，请先处理受影响进程后再重新检查。")
      : fast
        ? (provider === 'antigravity'
          ? AieyesI18n.t("没有需要关闭的 Antigravity 进程，可立即原地切换。")
          : AieyesI18n.t("没有需要关闭的 Codex 或 ChatGPT 进程，可立即切换。"))
        : AieyesI18n.t("确认后将关闭 {0} 个进程及应用，已确认通过 API 启动的进程会保留，但仍存在误杀可能。切换后需手动重启应用。", processes.length);

    return `<div class="switch-preflight" data-tone="${tone}" ${blocked ? 'role="alert"' : 'role="status"'}>
      <div class="switch-preflight-head">
        <span class="switch-preflight-icon">${uiIcon(tone === 'ok' ? 'checked' : 'warning')}</span>
        <div class="switch-preflight-copy">
          <p class="switch-preflight-route"><strong>${e(fromName)}</strong> → <strong>${e(item.name)}</strong> · ${e(machine)}</p>
          <p class="switch-preflight-desc${blocked ? ' error-text' : ''}">${summaryCopy}</p>
          ${activeTurns.length ? `<p class="switch-preflight-note error-text">${AieyesI18n.t("检测到 {0} 个正在执行任务的 agy 会话，建议等待本轮完成后再切换。", activeTurns.length)}</p>` : ''}
          ${fast && preservedCount ? `<p class="switch-preflight-note">${AieyesI18n.t("将保留 {0} 个通过 API 启动的进程。", preservedCount)}</p>` : ''}
        </div>
      </div>
      ${processes.length ? `<div class="switch-proc-summary">
        <span class="switch-proc-count">${AieyesI18n.t("受影响进程：{0} 个", processes.length)}${preservedCount ? AieyesI18n.t(" · 保留 {0} 个 API 进程", preservedCount) : ''}</span>
        <button type="button" class="switch-proc-toggle" data-switch-action="toggleProcesses" aria-expanded="${showProcessDetails}">${showProcessDetails ? AieyesI18n.t("收起详情") : AieyesI18n.t("详情")}${uiIcon(showProcessDetails ? 'up' : 'down')}</button>
      </div>` : ''}
      ${processes.length && showProcessDetails ? `<ul class="switch-processes">${processes.map((p) => `<li><span class="switch-proc-main"><strong>${e(p.name)} · PID ${p.pid}</strong>${p.activeTurn ? ` <span class="switch-pill" data-tone="warn">${AieyesI18n.t("执行中")}</span>` : ''}</span>${p.cwd ? `<small class="source-path">${e(AieyesUI.shortPath(p.cwd))}</small>` : ''}${p.parentPid ? `<small class="muted">${AieyesI18n.t("父进程 PID {0}", p.parentPid)}</small>` : ''}${p.canClose ? '' : `<small class="error-text">${e(p.blockingReason || AieyesI18n.t("无法确认归属，请手动关闭后重新检查"))}</small>`}</li>`).join('')}</ul>` : ''}
    </div>`;
  }

  function primaryActionHTML(source, item) {
    if (resumeSessions.length) return '';
    if (!source || !item) return '';
    if (item.current && item.bound && item.canDraft) return '';
    if (!item.canSwitch) {
      const label = !item.bound
        ? AieyesI18n.t("完成关联")
        : item.credential === false
          ? AieyesI18n.t("登录此账户")
          : AieyesI18n.t("检查 / 登录");
      const disabled = pendingSources.has(source.id) && item.bound && item.credential !== false;
      return `<button type="button" class="primary" data-switch-action="login" ${disabled ? 'disabled' : ''}>${label}</button>`;
    }
    const processes = prepared?.processes ?? [];
    const blocked = processes.some((p) => !p.canClose);
    const fast = prepared && processes.length === 0;
    const disabled = committing || preparing || inspecting || !prepared || blocked || Boolean(switchedPending);
    const label = fast ? AieyesI18n.t("立即切换") : AieyesI18n.t("关闭并切换");
    return `<button type="button" class="primary" data-switch-action="commit" ${disabled ? 'disabled' : ''}>${uiIcon('switch')}${label}</button>`;
  }

  function paint() {
    if (!dialog?.open) return;
    const mod = authModule(provider);
    const locked = isLocked();
    if (embedded) {
      dialog.innerHTML = `<div class="dialog-head switch-dialog-head">
          <div class="switch-head-title">${typeof providerMark === 'function' ? providerMark(provider) : ''}<div><h2 id="account-targets-title">${AieyesI18n.t("{0} 切换账户", e(providerName(provider)))}</h2></div></div>
        </div>
        <div class="account-target-body">${mod.html()}</div>
        <div class="dialog-foot">
          ${locked ? `<span class="tiny muted dialog-foot-hint" role="status">${AieyesI18n.t("授权或账户操作进行中，请先完成当前步骤或点击「取消登录」")}</span>` : ''}
          <button type="button" id="target-back" ${locked ? 'disabled' : ''}>${AieyesI18n.t("返回切换")}</button>
          <button type="button" id="target-close" ${locked ? 'disabled' : ''}>${AieyesI18n.t("完成")}</button>
        </div>`;
      dialog.querySelector('#target-close').onclick = close;
      dialog.querySelector('#target-back').onclick = () => {
        mod?.leave?.();
        embedded = false;
        reload();
      };
      mod?.bind();
      return;
    }

    resolveInitialSelection();
    const sources = sourcesForProvider();
    const source = selectedSource();
    const items = accountItems(source);
    const item = selectedAccountItem(source);
    const machineTitle = source ? sourceMachineName(source) : '';
    const primaryBtn = primaryActionHTML(source, item);
    const closeLabel = resumeSessions.length ? AieyesI18n.t("完成") : AieyesI18n.t("取消");

    dialog.innerHTML = `<div class="dialog-head switch-dialog-head">
        <div class="switch-head-title">
          ${typeof providerMark === 'function' ? providerMark(provider) : ''}
          <div class="switch-head-copy">
            <h2 id="account-targets-title">${AieyesI18n.t("{0} 切换账户", e(providerName(provider)))}</h2>
            <p class="tiny muted switch-head-sub">${AieyesI18n.t("选择运行机器与目标账户，确认后直接切换")}</p>
          </div>
        </div>
        <button type="button" id="target-refresh" class="switch-refresh-btn" ${checking || committing || inspecting || preparing ? 'disabled' : ''}>${uiIcon('refresh')}${AieyesI18n.t("重新检查")}</button>
      </div>
      <div class="account-target-body switch-dialog-body">
        ${errors.length ? `<div class="switch-errors" role="alert">${errors.map((v) => `<div class="error">${e(v)}</div>`).join('')}</div>` : ''}
        ${!sources.length ? `<div class="switch-empty">
          <p class="muted">${AieyesI18n.t("暂无可登录或切换的机器。请启用 Agent、选择机器并开启目录采集。")}</p>
          <button type="button" id="target-settings">${AieyesI18n.t("打开机器与采集设置")}</button>
        </div>` : `<div class="switch-split">
          <section class="switch-pane switch-pane-machines" aria-label="${AieyesI18n.t("运行的机器")}">
            <div class="switch-pane-head">
              <span class="switch-pane-title">${AieyesI18n.t("运行的机器")}</span>
              <span class="switch-pane-meta">${AieyesI18n.t("{0} 台已启用", sources.length)}</span>
            </div>
            <div class="switch-tile-list">${sources.map(machineCardHTML).join('')}</div>
          </section>
          <section class="switch-pane switch-pane-accounts" aria-label="${AieyesI18n.t("切换的账户")}">
            <div class="switch-pane-head">
              <span class="switch-pane-title">${AieyesI18n.t("切换的账户")}</span>
              ${machineTitle ? `<span class="switch-pane-meta">${AieyesI18n.t("当前机器：{0}", e(machineTitle))}</span>` : ''}
            </div>
            ${items.length
              ? `<div class="switch-tile-list">${items.map(accountCardHTML).join('')}</div>`
              : `<div class="switch-empty"><p class="muted">${AieyesI18n.t("暂无可切换的账户")}</p><button type="button" data-switch-action="addAccount">${AieyesI18n.t("添加 / 登录账户")}</button></div>`}
          </section>
        </div>`}
        ${sources.length ? `<div class="switch-preflight-wrap">${preflightHTML(source, item)}</div>` : ''}
      </div>
      <div class="dialog-foot switch-dialog-foot">
        <span class="tiny muted switch-foot-hint" role="status">${AieyesI18n.t("凭据保留在运行机器本地")}</span>
        <button type="button" id="target-close" ${locked ? 'disabled' : ''}>${closeLabel}</button>
        ${primaryBtn}
      </div>`;

    dialog.querySelector('#target-close').onclick = close;
    dialog.querySelector('#target-refresh')?.addEventListener('click', () => reload(true));
    dialog.querySelector('#target-settings')?.addEventListener('click', () => {
      close();
      openSettings({ provider, section: 'machines' });
    });

    dialog.querySelectorAll('[data-switch-source]').forEach((btn) => btn.onclick = () => {
      if (committing) return;
      const nextId = btn.dataset.switchSource;
      if (nextId === selectedSourceId) return;
      userPickedSource = true;
      selectedSourceId = nextId;
      resetSwitchState();
      paint();
      void syncSelectionPreflight(false, false);
    });

    dialog.querySelectorAll('[data-switch-account-item]').forEach((btn) => btn.onclick = () => {
      if (committing) return;
      const nextKey = btn.dataset.switchAccountItem;
      if (nextKey === selectedAccountKey) return;
      userPickedAccount = true;
      selectedAccountKey = nextKey;
      resetSwitchState();
      paint();
      void syncSelectionPreflight(false, false);
    });

    dialog.querySelectorAll('[data-switch-action]').forEach((btn) => btn.onclick = async () => {
      const action = btn.dataset.switchAction;
      if (action === 'commit') return void commitSwitch();
      if (action === 'toggleProcesses') { showProcessDetails = !showProcessDetails; paint(); return; }
      if (action === 'retryPrepare') return void syncSelectionPreflight(true, true);
      if (action === 'retryStatus' && switchedPending) return void refreshAfterSwitch(switchedPending);
      if (action === 'login') {
        const src = selectedSource();
        const currentItem = selectedAccountItem(src);
        if (src) enterLogin(src.id, currentItem?.accountId || '');
        return;
      }
      if (action === 'addAccount') {
        const src = selectedSource();
        if (src) enterLogin(src.id, '');
        return;
      }
      if (action === 'copyResume') {
        const entry = resumeSessions[Number(btn.dataset.index)];
        if (entry?.command) {
          try {
            await navigator.clipboard.writeText(entry.command);
            switchNotice = AieyesI18n.t("已复制恢复命令");
            paint();
          } catch {}
        }
      }
    });
  }

  async function reload(forceInspect = false) {
    const revision = ++generation;
    checking = true;
    errors = [];
    sourceErrors = new Map();
    if (forceInspect) inspections.clear();
    resetSwitchState();
    paint();
    let prevPending = new Set();
    try {
      await refresh('', (next, issues, pending, errMap) => {
        if (revision !== generation) return;
        const prevSelected = selectedSourceId;
        rows = next;
        errors = issues;
        pendingSources = pending;
        sourceErrors = errMap ?? new Map();
        for (const id of prevPending) {
          if (!pending.has(id)) inspections.delete(id);
        }
        prevPending = new Set(pending);
        resolveInitialSelection();
        paint();
        if (!embedded && !committing && selectedSourceId && !pending.has(selectedSourceId)) {
          const item = selectedAccountItem(selectedSource());
          const alreadyReady = preparedFor && preparedFor.sourceId === selectedSourceId && preparedFor.profileId === item?.profileId;
          if (!alreadyReady && (!inspections.has(selectedSourceId) || prevSelected !== selectedSourceId || (item?.canSwitch && !preparing && !prepared))) {
            void syncSelectionPreflight(!inspections.has(selectedSourceId), false);
          }
        }
      });
    } catch (error) {
      if (revision === generation) errors = [String(error.message ?? error)];
    } finally {
      if (revision === generation) {
        checking = false;
        resolveInitialSelection();
        paint();
        if (!embedded && !committing && selectedSourceId) {
          const item = selectedAccountItem(selectedSource());
          const alreadyReady = preparedFor && preparedFor.sourceId === selectedSourceId && preparedFor.profileId === item?.profileId;
          if (!alreadyReady && !preparing) void syncSelectionPreflight(!inspections.has(selectedSourceId), false);
        }
      }
    }
  }

  function open(keyOrOptions, completed = null) {
    let nextProvider = '';
    let nextAccountKey = '';
    let nextSourceId = '';
    if (typeof keyOrOptions === 'string') {
      if (!eligible(keyOrOptions)) return;
      nextAccountKey = keyOrOptions;
      nextProvider = keyOrOptions.split(':')[0] || 'codex';
    } else if (keyOrOptions && typeof keyOrOptions === 'object') {
      nextAccountKey = keyOrOptions.accountKey || '';
      nextSourceId = keyOrOptions.sourceId || '';
      nextProvider = keyOrOptions.provider || (nextAccountKey ? nextAccountKey.split(':')[0] : 'codex');
      if (!SWITCHABLE.includes(nextProvider)) return;
      if (nextAccountKey && !state.settings?.accounts.some((a) => a.provider + ':' + a.id === nextAccountKey && !a.archived)) return;
    } else {
      return;
    }
    if (dialog?.open) return;

    opener = document.activeElement;
    if (document.querySelector('#message')?.dataset.source === 'account-flow' && document.querySelector('#message')?.dataset.kind === 'info') notify('');
    onComplete = completed;
    provider = nextProvider;
    initialAccountKey = nextAccountKey;
    initialSourceId = nextSourceId;
    selectedSourceId = nextSourceId;
    selectedAccountKey = nextAccountKey;
    userPickedSource = Boolean(nextSourceId);
    userPickedAccount = Boolean(nextAccountKey);
    embedded = false;
    rows = [];
    errors = [];
    sourceErrors = new Map();
    pendingSources = new Set();
    inspections = new Map();
    inspecting = false;
    inspectError = '';
    committing = false;
    resetSwitchState();

    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'account-targets';
      dialog.className = 'editor-dialog';
      dialog.setAttribute('aria-labelledby', 'account-targets-title');
      document.body.append(dialog);
      dialog.oncancel = (event) => {
        if (isLocked()) {
          event.preventDefault();
        } else {
          generation++;
          selectionGen++;
          embedded = false;
          authModule()?.leave?.();
          resetSwitchState();
        }
      };
      dialog.onclose = () => {
        if (!dialog.open) dialog.innerHTML = '';
      };
    }
    dialog.showModal();
    void reload(true);
  }

  window.AieyesAccountTargets = {
    eligible,
    open,
    refresh,
    paintAuth() {
      if (dialog?.open && embedded) {
        paint();
        return true;
      }
      return false;
    },
  };
})();
