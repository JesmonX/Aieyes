/* Shared account/machine projection; credential handling stays in the core. */
(() => {
  const e = (v) => AieyesUI.escapeHTML(v ?? '');
  const SWITCHABLE = ['codex', 'antigravity'];
  let pendingSources = new Set();
  let dialog,accountKey = '',rows = [],errors = [],checking = false,embedded = false,generation = 0;
  let onComplete = null, autoEnter = false, opener = null;
  const providerOf = (key = accountKey) => key.split(':')[0] || 'codex';
  const authModule = (provider = providerOf()) => provider === 'antigravity' ? window.AieyesAgyAuth : window.AieyesCodexAuth;
  function close() {generation++;autoEnter = false;embedded = false;dialog.close();authModule()?.leave?.();opener?.focus({ preventScroll: true });}
  function enter(t) {
    const revision = generation, provider = providerOf(), mod = authModule(provider);
    if (!mod) return;
    const opened = mod.open(accountKey.slice(provider.length + 1), t.sourceId, t.canSwitch ? 'switch' : 'login', (result) => {
      if (revision !== generation || !dialog?.open) return;
      const completed = onComplete;close();completed?.(result);
    });
    if (opened === false) return;
    embedded = true;paint();
  }
  const eligible = (key) => {
    const a = state.settings?.accounts.find((a) => a.provider + ':' + a.id === key && !a.archived);
    return SWITCHABLE.includes(a?.provider) && state.settings.sources.some((s) => s.provider === a.provider && AieyesUI.sourceEnabled(state.settings, s));
  };
  async function refresh(key, changed) {
    let targets = await api('accounts.targets', key ? { accountKey: key } : {});
    const reconcileTargets = targets.filter((t) => SWITCHABLE.includes(t.provider) && !t.nativeConnectionId);
    const checkingSources = new Set(reconcileTargets.map((t) => t.sourceId));
    changed?.(targets, [], checkingSources);
    const sourcePairs = [...new Map(reconcileTargets.map((t) => [t.sourceId, t.provider])).entries()];
    const issues = [];
    const machineName = (sourceId) => AieyesUI.machineLabel(targets.find((t) => t.sourceId === sourceId), sourceId);
    await Promise.all(sourcePairs.map(async ([sourceId, provider]) => {
      try {
        const method = provider === 'antigravity' ? 'agyAuth.reconcile' : 'codexAuth.reconcile';
        const accountId = key?.startsWith(provider + ':') ? key.slice(provider.length + 1) : '';
        const result = await api(method, { sourceId, accountId });
        window.AieyesAgentSettings.accept(await api('settings.get'));
        issues.push(...result.issues.map((i) => machineName(i.sourceId || sourceId) + '：' + i.message));
      } catch (error) {issues.push(machineName(sourceId) + '：' + String(error.message ?? error));}
      targets = await api('accounts.targets', key ? { accountKey: key } : {});
      checkingSources.delete(sourceId);
      changed?.(targets, [...issues], new Set(checkingSources));
    }));
    await window.AieyesAgentSettings.refreshStatuses(false);
    return targets;
  }
  function paint() {
    if (!dialog?.open) return;
    const provider = providerOf(), mod = authModule(provider);
    const title = state.settings.accounts.find((a) => a.provider + ':' + a.id === accountKey)?.name ?? AieyesI18n.t("账户");
    const busyLocked = embedded && Boolean(mod?.busy);
    dialog.innerHTML = `<div class="dialog-head"><h2>${AieyesI18n.t("切换账户 · {0}", e(title))}</h2></div><div class="account-target-body">${embedded ? mod.html() : `${checking ? `<p role="status">${AieyesI18n.t("正在检查各机器的登录…")}</p>` : ''}${errors.map((v) => `<div class="error">${e(v)}</div>`).join('')}${!checking && !rows.length ? `<button id="target-settings">${AieyesI18n.t("打开机器设置")}</button>` : ''}${rows.map((t, i) => `<div class="list-row"><div class="row-body"><strong>${e(AieyesUI.machineLabel(t))}</strong><small class="source-path" title="${e(t.path)}">${e(AieyesUI.shortPath(t.path))}</small><small>${e(AieyesI18n.message(t.reason || (t.current === true ? AieyesI18n.t("正在使用") : t.credential === true ? AieyesI18n.t("已登录，尚未选用") : t.credential === false ? AieyesI18n.t("未登录") : AieyesI18n.t("登录状态待确认"))))}</small>${t.draftReason ? `<small class="error">${e(AieyesI18n.message(t.draftReason))}</small>` : ''}</div>${t.nativeConnectionId ? `<button data-native-scan-agent="${e(t.provider)}">${AieyesI18n.t("重新扫描")}</button>` : t.current === true && t.bound !== false && t.canDraft !== false ? '' : `<button data-account-target="${i}" ${pendingSources.has(t.sourceId) && !t.canSwitch ? 'disabled' : ''}>${t.bound === false ? AieyesI18n.t("完成关联") : t.canSwitch ? AieyesI18n.t("切换") : t.credential === false ? AieyesI18n.t("登录") : AieyesI18n.t("检查 / 登录")}</button>`}</div>`).join('')}`}</div><div class="dialog-foot">${busyLocked ? `<span class="tiny muted dialog-foot-hint" role="status">${AieyesI18n.t("授权或账户操作进行中，请先完成当前步骤或点击「取消登录」")}</span>` : ''}${embedded ? `<button id="target-back">${AieyesI18n.t("返回机器列表")}</button>` : `<button id="target-refresh">${AieyesI18n.t("重新检查")}</button>`}<button id="target-close">${AieyesI18n.t("完成")}</button></div>`;
    dialog.querySelector('#target-close').disabled = busyLocked;
    dialog.querySelector('#target-close').onclick = close;
    dialog.querySelector('#target-settings')?.addEventListener('click', () => {close();openSettings({ provider, section: 'machines' });});
    if (embedded) {
      dialog.querySelector('#target-back').disabled = Boolean(mod?.busy);
      dialog.querySelector('#target-back').onclick = () => {mod?.leave?.();embedded = false;autoEnter = false;reload();};
      mod?.bind();
    } else {
      dialog.querySelector('#target-refresh').disabled = checking;
      dialog.querySelector('#target-refresh').onclick = reload;
      dialog.querySelectorAll('[data-account-target]').forEach((button) => button.onclick = () => {
        const t = rows[Number(button.dataset.accountTarget)];
        autoEnter = false;enter(t);
      });
    }
  }
  async function reload() {
    const revision = ++generation;checking = true;errors = [];paint();
    try {await refresh(accountKey, (next, issues, pending) => {if (revision === generation) {rows = next;errors = issues;pendingSources = pending;paint();}});}
    catch (error) {if (revision === generation) errors = [String(error.message ?? error)];} finally
    {if (revision === generation) {checking = false;paint();if (autoEnter && !embedded) {autoEnter = false;if (!errors.length && rows.length === 1 && rows[0].canSwitch && rows[0].bound !== false && rows[0].available !== false) enter(rows[0]);}}}
  }
  function open(key, completed = null) {
    if (!eligible(key)) return;
    if (dialog?.open) return;
    opener = document.activeElement;onComplete = completed;autoEnter = true;accountKey = key;embedded = false;rows = [];
    if (!dialog) {dialog = document.createElement('dialog');dialog.id = 'account-targets';dialog.className = 'editor-dialog';document.body.append(dialog);dialog.oncancel = (event) => {if (embedded && authModule()?.busy) event.preventDefault();else {generation++;embedded = false;authModule()?.leave?.();}};}
    dialog.showModal();reload();
  }
  window.AieyesAccountTargets = { eligible, open, refresh, paintAuth() {if (dialog?.open && embedded) {paint();return true;}return false;} };
})();
