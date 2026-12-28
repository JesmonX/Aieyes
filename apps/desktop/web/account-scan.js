/* Native credentials stay in their original configuration, including over SSH.
   Core detects them at launch and when their files change; there is no scan UI. */
(() => {
  let busy = false;
  const e = (value) => escapeHTML(value ?? '');
  const accountKeyForScan = (a) => a.provider + ":" + a.id;
  const same = (a, b) => AieyesUI.sameAgent(a, b);
  const machine = (id) => id === 'local' ? AieyesI18n.t("本机") : state.settings.hosts.find((h) => h.id === id)?.name || id;
  // Legacy "pending"/"unavailable" rows read as identified/past accounts; detection is automatic now.
  const clientLabel = (r) => r.clientKind === "desktop" ? AieyesI18n.t("桌面客户端") : r.clientKind === "cli" ? r.authMethod === "pat" ? AieyesI18n.t("CLI · 凭据登录（PAT）") : r.authMethod === "browser" ? AieyesI18n.t("CLI · 浏览器认证登录") : "CLI" : "";
  function status(r) {return r.status === 'stale' ? AieyesI18n.t("打开 {0} 一次即可刷新", providers[r.provider] ?? r.provider) : ['remembered', 'unavailable'].includes(r.status) ? AieyesI18n.t("历史账号") : r.status === 'expired' ? AieyesI18n.t("已过期") : r.clientKind === "desktop" && !r.identityKey ? AieyesI18n.t("已登录，账户身份待确认") : AieyesI18n.t("已识别账户");}
  function list(provider, kind) {
    const rows = (state.settings.nativeConnections ?? []).filter((r) => same(r.provider, provider) && r.kind === kind && !state.settings.accounts.some((a) => accountKeyForScan(a) === r.accountKey && a.archived));
    if (!rows.length) return '';
    return `<div class="native-connections"><details ${kind === 'api' ? 'id="agent-section-native-api"' : ''} data-agent-detail="native-connections-${e(provider)}-${e(kind)}"><summary><span class="native-connections-heading">${kind === 'api' ? AieyesI18n.t("自动发现的原生 API") : AieyesI18n.t("已发现的原生登录凭据")}</span><span class="count">${rows.length}</span></summary><div class="native-connections-list">${rows.map((r) => `<div class="list-row"><div class="row-body"><strong>${e(r.email || r.providerAccountId || (r.kind === 'api' ? r.baseUrl || AieyesI18n.t("原生 API") : r.identityKey ? ['qoder', 'qoder-cn'].includes(r.provider) ? providers[r.provider] + ' · ' + r.identityKey.split(':')[1].slice(0, 12) : AieyesI18n.t("{0} 账户", providers[r.provider] ?? r.provider) : AieyesI18n.t("账户身份待确认")))}</strong><small>${e(machine(r.machineId))} · ${e(status(r))}${r.accountKey ? AieyesI18n.t(" · 已关联账户") : ''}</small>${clientLabel(r) ? `<small>${e(clientLabel(r))}</small>` : ''}${r.models?.length ? `<small>${e(r.models.join('、'))}</small>` : ''}${r.configPath ? `<small class="source-path" title="${e(r.configPath)}">${e(r.configPath)}</small>` : ''}${r.note ? `<small>${e(AieyesI18n.message(r.note))}</small>` : ''}</div><button type="button" data-native-remove="${e(r.id)}" ${busy ? 'disabled' : ''}>${AieyesI18n.t("从列表隐藏")}</button></div>`).join('')}<p class="muted tiny native-connections-note">${AieyesI18n.t("仅让 Aieyes 不再跟踪，不删除原配置文件。")}</p></div><button type="button" class="danger subtle native-remove-all" data-native-remove-all="${e(provider)}" data-native-kind="${e(kind)}" ${busy ? 'disabled' : ''}>${AieyesI18n.t("全部隐藏")}</button></details></div>`;
  }
  document.addEventListener('click', async (event) => {
    const remove = event.target.closest('[data-native-remove]'),removeAll = event.target.closest('[data-native-remove-all]');
    const button = remove || removeAll;
    if (button && !button.disabled && !busy) {
      if (!(await window.AieyesAgentSettings.flush())) return;
      if (busy) return;
      const connectionIds = remove ? [remove.dataset.nativeRemove] : (state.settings.nativeConnections ?? []).filter((r) => same(r.provider, removeAll.dataset.nativeRemoveAll) && r.kind === removeAll.dataset.nativeKind).map((r) => r.id);
      if (!connectionIds.length) return;
      const unlink = async () => {
        busy = true;button.disabled = true;
        try {const r = await api('accounts.native.remove', { connectionIds });window.AieyesAgentSettings.accept(r.settings);notify(AieyesI18n.t("已隐藏 {0} 项", r.removed));}
        catch (error) {notify(String(error), 'error');} finally
        {busy = false;renderSettings(false);}
      };
      // Unlinking everything at once is confirmed first; it only forgets references, never files.
      if (removeAll) confirmDestructive(AieyesI18n.t("全部隐藏？"), `<p>${AieyesI18n.t("将隐藏 {0} 项。凭据文件不会被删除；之后在 Agent 中重新登录会自动识别。", connectionIds.length)}</p>`, unlink, AieyesI18n.t("全部隐藏"));
      else await unlink();
    }
  });
  window.AieyesAccountScan = { list, status, get busy() {return busy;} };
})();
