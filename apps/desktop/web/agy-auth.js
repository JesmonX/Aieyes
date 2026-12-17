/* Antigravity multi-account vault & seamless switching; credentials remain on the login machine. */
(() => {
  const e = (value) => escapeHTML(value ?? '');
  const storage = (mode) => ({
    keychain: AieyesI18n.t("系统钥匙串"),
    'secret-service': AieyesI18n.t("系统凭据库"),
    'credential-manager': AieyesI18n.t("系统凭据管理器"),
    file: AieyesI18n.t("文件"),
  })[mode] ?? mode;

  let intent = 'login', needsRefresh = false, targetAccountId = '', sourceId = '', info = null, busy = false, error = '', notice = '', prepared = null, operation = null, timer;
  let switchReview = null, switchError = '', switchedReview = null, prepareOnOpen = false;
  let resumeSessions = [], loginCode = '', codeSubmitted = false;
  let flow = 0, onComplete = null, completion = null, loginReview = null, returnFocus = '', pendingConnection = null, pendingAdoptNotice = null, legacyBusy = false;

  function adoptNotice(result) {
    if (result?.accountArchived) return AieyesI18n.t("已读取当前登录账户，该账户已归档，可在账户页恢复。");
    if (result?.created === false) return AieyesI18n.t("已同步当前登录账户的状态。");
    return AieyesI18n.t("已读取当前登录账户并添加到账户列表。");
  }

  async function completeAdopt(message, revision = flow) {
    pendingAdoptNotice = { message, revision };
    await settingsChanged();
    await refresh();
    const updated = await window.AieyesAgentSettings.refreshAgySource(sourceId);
    if (revision !== flow) return;
    if (!updated) { error = AieyesI18n.t("当前登录账户已读取，设备状态刷新失败，请重试读取。"); return; }
    notice = message; pendingAdoptNotice = null;
  }

  function finish(kind, revision = flow) {
    if (revision !== flow || error) return;
    const source = selected(), machine = source?.hostId ? state.settings.hosts.find((h) => h.id === source.hostId)?.name || source.hostId : AieyesI18n.t("本机");
    completion = { context: [targetAccount()?.name, machine].filter(Boolean).join(' · '), kind, sourceId, accountId: targetAccountId, message: notice || AieyesI18n.t("账户已添加"), revision };
  }

  async function completeConnection(kind, message = AieyesI18n.t("账户已添加"), revision = flow) {
    pendingConnection = { kind, message, revision };
    await settingsChanged();
    await refresh();
    const updated = await window.AieyesAgentSettings.refreshAgySource(sourceId);
    if (revision !== flow) return;
    if (!updated) { error = AieyesI18n.t("账户已保存，设备状态刷新失败，请重试读取。"); return; }
    notice = message; pendingConnection = null; finish(kind, revision);
  }

  function deliver() {
    if (!completion || busy || operation) return;
    const result = completion; completion = null;
    if (result.revision !== flow) return;
    // Keep view open briefly when there are resume commands to copy.
    if (result.kind === 'switch' && resumeSessions.length) return;
    const callback = onComplete; onComplete = null; switchedReview = null;
    clearTimeout(timer);
    if (callback) callback(result); else window.AieyesAgentSettings?.completeAuth(result);
    if (!callback && returnFocus) document.querySelector(returnFocus)?.focus({ preventScroll: true });
    notify([result.context, result.message].filter(Boolean).join(' · '), 'info', 'account-flow');
  }

  const savedSources = () => (state.settings?.sources ?? [])
    .filter((s) => s.provider === 'antigravity' && AieyesUI.sourceEnabled(state.settings, s))
    .sort((a, b) => Number(Boolean(b.agyHomeId)) - Number(Boolean(a.agyHomeId)));
  const selected = () => savedSources().find((s) => s.id === sourceId);
  const targetAccount = () => state.settings.accounts.find((a) => a.provider === 'antigravity' && a.id === targetAccountId);
  const paint = () => { if (window.AieyesAccountTargets?.paintAuth()) return; if (state.page === 'settings' && state.settingsTab === 'integrations') renderSettings(false); };
  async function call(method, params = {}) { return api('agyAuth.' + method, { sourceId, accountId: targetAccountId, ...params }); }
  async function settingsChanged() {
    window.AieyesAgentSettings.accept(await api('settings.get'));
    void loadDashboard();
  }
  async function refresh() {
    const requestedSource = sourceId, requestedAccount = targetAccountId;
    const loaded = await call('profiles.inspect');
    if (sourceId !== requestedSource || targetAccountId !== requestedAccount) { needsRefresh = true; return; }
    info = loaded;
  }

  async function prepareSwitch(profileId) {
    const profile = info?.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    const review = {
      revision: flow, sourceId, accountId: targetAccountId, profileId, name: profile.name,
      currentName: info.profiles.find((p) => p.current)?.name || AieyesI18n.t("当前登录"),
      sourceName: AieyesUI.sourceDisplayName(selected()), path: selected()?.path || '',
    };
    switchReview = review; switchedReview = null; pendingConnection = null; pendingAdoptNotice = null; prepared = null; switchError = ''; resumeSessions = []; paint();
    try {
      await ensureManaged();
      const result = await call('switch.prepare', { profileId });
      if (switchReview === review && sourceId === review.sourceId) prepared = result;
    } catch (err) { if (switchReview === review) switchError = err.message ?? String(err); }
  }

  async function refreshAfterSwitch(review) {
    switchedReview = review;
    try {
      if (review.settingsPending) { await settingsChanged(); review.settingsPending = false; }
      else void loadDashboard();
      await refresh();
      const current = info?.profiles.find((p) => p.id === review.profileId)?.current === true;
      const updated = await window.AieyesAgentSettings.refreshAgySource(review.sourceId);
      if (review.revision !== flow) return;
      if (current) {
        notice = resumeSessions.length
          ? AieyesI18n.t("Antigravity 账户已切换，可直接复制下方命令恢复先前会话")
          : AieyesI18n.t("Antigravity 账户已切换");
        if (!updated) error = AieyesI18n.t("账户已切换，设备状态刷新失败，请重试读取。");
        else if (review.warning) error = review.warning;
        if (updated && !review.warning) finish('switch', review.revision);
      } else {
        notice = ''; error = AieyesI18n.t("当前登录与目标账户不一致，请重新检查。");
      }
    } catch (err) {
      notice = AieyesI18n.t("切换已提交，当前账户待确认。");
      error = AieyesI18n.t("状态读取失败：") + (err.message ?? String(err));
    }
  }

  async function commitSwitch() {
    const review = switchReview, checked = prepared;
    if (!review || !checked || review.sourceId !== sourceId || review.accountId !== targetAccountId) return;
    try {
      const result = await call('switch.commit', { operationId: checked.operationId, closeProcesses: true });
      if (result.status !== 'succeeded') throw new Error(result.error || AieyesI18n.t("切换尚未完成，请重新检查"));
      prepared = null; switchReview = null;
      resumeSessions = result.resumeSessions ?? [];
      review.settingsPending = Boolean(result.accountId); review.warning = result.statusWarning;
      await refreshAfterSwitch(review);
    } catch (err) { prepared = null; switchError = err.message ?? String(err); }
  }

  function switchDialog() {
    if (!switchReview) return '';
    const processes = prepared?.processes ?? [], blocked = processes.some((p) => !p.canClose), fast = prepared && processes.length === 0;
    const activeTurns = processes.filter((p) => p.activeTurn);
    return `<dialog id="agy-switch" aria-labelledby="agy-switch-title" aria-describedby="agy-switch-summary">
      <div class="dialog-head"><h2 id="agy-switch-title">${AieyesI18n.t("确认切换账户")}</h2></div>
      <div class="codex-switch-body">
        <p id="agy-switch-summary"><strong>${e(switchReview.currentName)} → ${e(switchReview.name)}</strong></p>
        <p class="muted">${e(switchReview.sourceName)} · ${e(switchReview.path)}</p>
        ${fast ? '' : `<div class="warning">${AieyesI18n.t("请先保存工作。切换将更新系统登录凭据并关闭运行中的 Antigravity OAuth 进程，防止旧会话刷新覆盖新账号；使用 API Key 或 ADC 的进程会保留。")}</div>`}
        ${activeTurns.length ? `<div class="error" role="alert">${AieyesI18n.t("检测到 {0} 个正在执行任务的 agy 会话，建议等待本轮完成后再切换。", activeTurns.length)}</div>` : ''}
        ${switchError ? `<div class="error" role="alert">${e(switchError)}</div>` : ''}
        ${busy ? `<p role="status">${prepared ? AieyesI18n.t("正在切换…") : AieyesI18n.t("正在检查…")}</p>` : ''}
        ${prepared?.preservedProcesses?.length ? `<p class="muted">${AieyesI18n.t("将保留 {0} 个使用 API Key 或 ADC 的进程。", prepared.preservedProcesses.length)}</p>` : ''}
        ${prepared ? `<div ${blocked ? 'class="error" role="alert"' : ''}>${blocked ? AieyesI18n.t("暂时无法切换，请先处理以下进程，再重新检查。") : processes.length ? AieyesI18n.t("确认后将优雅关闭以下进程，并在切换后提供会话恢复命令。") : AieyesI18n.t("没有需要关闭的 Antigravity 进程，可立即原地切换。")}</div>
        <ul class="codex-switch-processes">${processes.map((p) => `<li>${e(p.name)} · PID ${p.pid}${p.activeTurn ? ` <small class="error">${AieyesI18n.t("执行中")}</small>` : ''}${p.cwd ? `<small>${e(AieyesUI.shortPath(p.cwd))}</small>` : ''}${p.canClose ? '' : `<small class="error">${e(p.blockingReason || AieyesI18n.t("无法确认归属，请手动关闭后重新检查"))}</small>`}</li>`).join('')}</ul>` : ''}
      </div>
      <div class="dialog-foot"><button data-agy-auth="retrySwitch" ${busy ? 'disabled' : ''}>${AieyesI18n.t("重新检查")}</button><button data-agy-auth="cancelSwitch" ${busy ? 'disabled' : ''} autofocus>${AieyesI18n.t("取消")}</button><button class="primary" data-agy-auth="commit" ${busy || !prepared || blocked ? 'disabled' : ''}>${fast ? AieyesI18n.t("立即切换") : AieyesI18n.t("关闭并切换")}</button></div>
    </dialog>`;
  }

  async function run(body) {
    if (busy) return;
    busy = true; error = ''; notice = ''; paint();
    try { await body(); } catch (err) { error = err.message ?? String(err); } finally { busy = false; paint(); deliver(); }
  }

  async function poll() {
    clearTimeout(timer);
    if (!operation) return;
    const revision = flow, prev = operation;
    try {
      const result = await call('login.status', { operationId: operation.operationId, accountId: targetAccountId });
      if (revision !== flow) return;
      const hadError = Boolean(error);
      operation = result; error = '';
      if (['succeeded', 'failed', 'cancelled'].includes(operation.status)) {
        if (operation.status === 'succeeded') {
          notice = operation.accountArchived ? AieyesI18n.t("登录已保存，该账户已归档，可在账户页恢复。")
            : operation.quotaEnabled === false ? AieyesI18n.t("登录成功，该账户的额度查询已暂停。")
            : AieyesI18n.t("登录成功，已启用此账户的额度查询。");
          if (!operation.accountArchived && operation.quotaEnabled !== false && !operation.statusWarning) {
            await completeConnection('login', notice, revision);
          } else {
            await settingsChanged(); await refresh();
            if (operation.statusWarning) error = operation.statusWarning;
          }
        } else {
          error = operation.error || AieyesI18n.t("登录已结束");
        }
        operation = null; loginCode = ''; codeSubmitted = false;
      } else {
        const unchanged = prev && prev.status === result.status && prev.authUrl === result.authUrl && prev.workspaceConfirmationRequired === result.workspaceConfirmationRequired && prev.message === result.message && !hadError;
        if (unchanged) {
          if (operation) timer = setTimeout(poll, 1200);
          return;
        }
      }
    } catch (err) { error = err.message ?? String(err); }
    paint(); deliver();
    if (operation) timer = setTimeout(poll, 1200);
  }

  function visibleProfiles() {
    const a = state.settings.accounts.find((a) => a.provider === 'antigravity' && a.id === targetAccountId);
    if (!a) return info?.profiles ?? [];
    return (info?.profiles ?? []).filter((p) => {
      const ref = selected()?.agyHomeId + ':' + p.id;
      return a.identityKey ? a.identityKey === p.identity.key : window.AieyesAgentSettings.profiles(a).includes(ref) || !state.settings.accounts.some((other) => window.AieyesAgentSettings.profiles(other).includes(ref));
    });
  }

  function html() {
    const sources = savedSources();
    if (!sourceId || !sources.some((s) => s.id === sourceId)) { sourceId = AieyesUI.loginSourceId(sources, !targetAccountId && intent === 'login'); info = null; }
    const source = selected(), account = targetAccount();
    return `<div class="card"><h2>${intent === 'switch' ? AieyesI18n.t("切换账户") : AieyesI18n.t("Antigravity 多账户管理")}</h2><p class="muted">${AieyesI18n.t("{0}凭据保存在登录机器，新增账号不会中断当前登录。", intent === 'switch' ? AieyesI18n.t("选择目标账户后，检查并确认切换。") : account ? AieyesI18n.t("在所选机器登录「{0}」，请使用同一个 Google 账户。", e(account.name)) : AieyesI18n.t("读取当前登录或在独立目录授权新账号，成功后自动按邮箱命名；已有账户自动识别。"))}</p>${sources.length ? `<label class="auth-location" data-remote="${!!source?.hostId}"><strong>${e(AieyesUI.loginLocation(state.settings, source))}</strong><select id="agy-auth-source" ${busy || operation ? 'disabled' : ''}>${sources.map((s) => `<option value="${e(s.id)}" ${s.id === sourceId ? 'selected' : ''}>${e(s.hostId ? state.settings.hosts.find((h) => h.id === s.hostId)?.name ?? s.hostId : AieyesI18n.t("本机"))} · ${e(s.path)}</option>`).join('')}</select></label>` : `<p>${AieyesI18n.t("没有可用的 Antigravity 目录。请启用 Agent、选择机器并恢复采集。")}</p><button type="button" data-agy-auth-settings>${AieyesI18n.t("打开机器设置")}</button>`}${error ? `<div class="error" role="alert">${e(AieyesI18n.message(error))} <button data-agy-auth="refresh" ${busy ? 'disabled' : ''}>${AieyesI18n.t("重试读取")}</button></div>` : ''}${notice ? `<p role="status">${e(AieyesI18n.message(notice))}</p>` : ''}${busy ? `<p role="status">${AieyesI18n.t("正在处理…")}</p>` : ''}
    ${resumeSessions.length ? `<div class="card" role="status"><h3>${AieyesI18n.t("恢复先前会话")}</h3>${resumeSessions.map((s, idx) => `<div class="list-row"><div class="row-body"><code>${e(s.command)}</code></div><button data-agy-auth="copyResume" data-index="${idx}">${AieyesI18n.t("复制恢复命令")}</button></div>`).join('')}</div>` : ''}
    ${operation ? `<div class="card agy-oauth-card" role="status"><h3>${AieyesI18n.t("等待授权")}</h3><p>${e(AieyesI18n.message(operation.message || AieyesI18n.t("正在准备独立登录…")))}</p>${operation.workspaceConfirmationRequired ? `<div class="actions"><button type="button" class="primary" data-agy-auth="confirmWorkspace">${AieyesI18n.t("确认临时目录")}</button></div>` : ''}${operation.authUrl ? `<div class="auth-step"><p class="auth-step-title"><strong>${AieyesI18n.t("第 1 步：打开浏览器完成 Google 授权")}</strong></p><div class="actions"><button type="button" class="primary" data-agy-auth="open">${AieyesI18n.t("打开登录页面")}</button><button type="button" data-agy-auth="copyUrl">${AieyesI18n.t("复制登录链接")}</button></div></div><div class="auth-step"><p class="auth-step-title"><strong>${AieyesI18n.t("第 2 步：若浏览器显示授权码，粘贴并提交以完成登录")}</strong></p><label for="agy-managed-code" class="tiny muted">${AieyesI18n.t("粘贴浏览器返回的授权码，然后点击「提交授权码」或按回车；若浏览器自动跳转完成可跳过此步。")}</label><div class="auth-code-row"><input id="agy-managed-code" type="password" autocomplete="off" placeholder="${AieyesI18n.t("粘贴浏览器返回的授权码")}" value="${e(loginCode)}"><button type="button" data-agy-auth="submitCode" ${loginCode.trim() ? 'class="primary"' : 'disabled'}>${AieyesI18n.t("提交授权码")}</button></div><p id="agy-managed-code-hint" class="warning tiny" role="status" ${loginCode.trim() ? '' : 'hidden'}>${AieyesI18n.t("已粘贴授权码，请点击「提交授权码」或按回车提交，直接点「完成」不会登录。")}</p>${codeSubmitted ? `<p class="tiny muted" role="status">${AieyesI18n.t("授权码已提交，正在验证并完成登录…")}</p>` : ''}</div>` : ''}<div class="actions"><button type="button" data-agy-auth="cancelLogin">${AieyesI18n.t("取消登录")}</button></div><p class="tiny muted">${AieyesI18n.t("本机浏览器完成授权后将自动保存并识别，不会覆盖当前账号。")}</p></div>` : ''}
    <fieldset ${busy || !source || operation ? 'disabled' : ''} style="border:0;padding:0"><div class="actions">${source && intent === 'login' ? `<button ${info?.cliAvailable === false && info?.desktopAvailable ? 'class="primary" ' : ''}data-agy-auth="adopt">${AieyesI18n.t("读取当前登录账户")}</button>${source.hostId ? `<button type="button" data-agy-login="${e(source.id)}">${AieyesI18n.t("远端浏览器授权")}</button>` : `<button data-agy-auth="login">${account ? AieyesI18n.t("登录此账户") : AieyesI18n.t("登录新账户")}</button>`}` : ''}</div>
    ${source && intent === 'login' ? `<p class="tiny muted">${source.hostId ? AieyesI18n.t("「读取当前登录账户」会识别所选机器当前已登录的账号；如需登录其他账号，请使用「远端浏览器授权」。") : AieyesI18n.t("「读取当前登录账户」会直接导入所选机器当前已登录的账号（支持桌面客户端与 CLI）；「登录新账户」会在独立目录授权，不影响当前登录。")}</p>` : ''}
    ${info ? `<p class="tiny muted">${AieyesI18n.t("{0} · 认证存储 {1} · 检测到 {2} 个相关进程", e(info.version || (info.desktopAvailable ? AieyesI18n.t("桌面客户端") : AieyesI18n.t("CLI 版本未知"))), e(storage(info.storageMode)), info.processes?.length ?? 0)}</p>` : ''}
    ${info?.activeError ? `<div class="error" role="alert">${e(AieyesI18n.message(info.activeError))}</div>` : ''}
    ${info?.cliAvailable === false ? (info?.desktopAvailable ? `<div class="cli-diagnostic" data-desktop-ready role="status"><p class="tiny muted">${AieyesI18n.t("已检测到 Antigravity 桌面客户端。可直接读取当前登录账户、查询额度并切换已保存账户；如需独立授权新账户，可安装 agy CLI，或在桌面客户端切换登录后点击「读取当前登录账户」。")}</p></div>` : `<div class="error cli-diagnostic" role="status"><p>${e(info.cliError || AieyesI18n.t("agy CLI 暂不可用"))}</p><p class="tiny muted">${AieyesI18n.t("检查的程序：{0}。", e(info.resolvedBinary || 'agy'))}</p><button type="button" data-agy-auth-settings>${AieyesI18n.t("机器与 CLI 设置")}</button></div>`) : ''}
    ${visibleProfiles().map((p) => `<div class="list-row"><div class="row-body"><strong>${e(p.name)}</strong>${p.current ? AieyesI18n.t(" · 当前日常账户") : ''}<small>${e(p.identity.email)}${p.identity.plan ? ' · ' + e(p.identity.plan) : ''}</small></div>${intent !== 'login' || state.settings.accounts.some((a) => window.AieyesAgentSettings.profiles(a).includes(source.agyHomeId + ':' + p.id)) ? '' : `<button data-profile="${e(p.id)}" data-agy-auth="bind">${AieyesI18n.t("添加此账户")}</button>`}${intent === 'login' && !source.hostId ? `<button data-profile="${e(p.id)}" data-agy-auth="reauth">${AieyesI18n.t("重新登录")}</button>` : ''}${p.current ? '' : intent === 'switch' || !!targetAccountId ? `<button data-profile="${e(p.id)}" data-agy-auth="switch">${AieyesI18n.t("切换账户")}</button>` : `<button class="danger" data-profile="${e(p.id)}" data-agy-auth="remove">${AieyesI18n.t("移除")}</button>`}</div>`).join('')}
    </fieldset>${switchDialog()}</div>`;
  }

  async function ensureManaged() { if (!selected()?.agyHomeId) { await call('enable'); await settingsChanged(); } }

  function login(profileId) {
    if (loginReview || busy || operation) return;
    const revision = flow, p = info?.profiles.find((p) => p.id === profileId), dialog = document.createElement('dialog');
    loginReview = dialog;
    dialog.className = 'editor-dialog'; dialog.id = 'agy-login-confirm';
    dialog.innerHTML = `<div class="dialog-head"><h2>${p ? AieyesI18n.t("重新登录") : AieyesI18n.t("添加 Antigravity 账户")}</h2></div><div class="codex-login-body"><div class="auth-location" data-remote="${!!selected()?.hostId}"><strong>${e(AieyesUI.loginLocation(state.settings, selected()))}</strong>${e(selected()?.path || selected()?.name)}</div><p>${AieyesI18n.t("将在独立目录中启动 agy 浏览器授权，不会影响当前日常登录。")}</p><p>${p ? AieyesI18n.t("请使用原 Google 账户完成授权。") : AieyesI18n.t("默认以邮箱命名，可在账户设置中修改。")}</p><p class="muted">${AieyesI18n.t("如果浏览器返回授权码，请在「等待授权」中粘贴并点击「提交授权码」完成登录。")}</p><p class="error" role="alert"></p></div><div class="dialog-foot"><button data-login-cancel>${AieyesI18n.t("取消")}</button><button data-login-start class="primary">${AieyesI18n.t("开始登录")}</button></div>`;
    let sending = false;
    const close = () => { dialog.close(); dialog.remove(); if (loginReview === dialog) loginReview = null; paint(); };
    dialog.oncancel = (event) => { event.preventDefault(); if (!sending) close(); };
    dialog.querySelector('[data-login-cancel]').onclick = () => { if (!sending) close(); };
    dialog.querySelector('[data-login-start]').onclick = async () => {
      if (sending || revision !== flow) return;
      sending = true; dialog.querySelectorAll('button').forEach((b) => b.disabled = true);
      try {
        await ensureManaged();
        const result = await call('login.start', { profileId: profileId ?? null });
        if (revision !== flow) return;
        prepared = null; operation = result; loginCode = ''; codeSubmitted = false; error = ''; notice = ''; close(); poll();
      } catch (err) { dialog.querySelector('.error').textContent = AieyesI18n.message(err.message ?? String(err)); }
      finally { sending = false; dialog.querySelectorAll('button').forEach((b) => b.disabled = false); }
    };
    document.body.append(dialog); dialog.showModal();
  }

  function bind() {
    const root = document.querySelector('#account-targets[open]') || document;
    if (needsRefresh && !busy && !operation && sourceId) {
      needsRefresh = false;
      queueMicrotask(() => run(async () => {
        await refresh();
        if (prepareOnOpen) {
          prepareOnOpen = false;
          const account = targetAccount(), profile = account && visibleProfiles().find((p) => !p.current && window.AieyesAgentSettings.profiles(account).includes(selected()?.agyHomeId + ':' + p.id));
          if (profile) await prepareSwitch(profile.id);
        }
      }));
    }
    const dialog = root.querySelector('#agy-switch');
    if (dialog) {
      if (!dialog.open) dialog.showModal();
      dialog.oncancel = (event) => { event.preventDefault(); if (!busy) { switchReview = null; prepared = null; paint(); } };
    }
    root.querySelector('[data-agy-auth-settings]')?.addEventListener('click', () => openSettings({ provider: 'antigravity', section: 'machines' }));
    const selector = root.querySelector('#agy-auth-source');
    if (selector) selector.onchange = () => { pendingConnection = null; pendingAdoptNotice = null; sourceId = selector.value; info = null; prepared = null; switchReview = null; switchedReview = null; resumeSessions = []; run(refresh); };
    const codeInput = root.querySelector('#agy-managed-code');
    if (codeInput) {
      const submitBtn = root.querySelector('[data-agy-auth="submitCode"]');
      const codeHint = root.querySelector('#agy-managed-code-hint');
      codeInput.oninput = () => {
        loginCode = codeInput.value;
        const hasCode = Boolean(loginCode.trim());
        if (hasCode) codeSubmitted = false;
        if (submitBtn) { submitBtn.disabled = !hasCode; submitBtn.classList.toggle('primary', hasCode); }
        if (codeHint) codeHint.hidden = !hasCode;
      };
      codeInput.onkeydown = (event) => {
        if (event.key === 'Enter' && loginCode.trim() && submitBtn && !submitBtn.disabled) {
          event.preventDefault();
          submitBtn.click();
        }
      };
    }
    root.querySelectorAll('[data-agy-auth]').forEach((button) => button.onclick = () => {
      const action = button.dataset.agyAuth, profileId = button.dataset.profile;
      if (action === 'login' || action === 'reauth') return login(profileId);
      if (action === 'bind') return run(async () => { await ensureManaged(); await call('profiles.bind', { profileId, accountId: targetAccountId }); await completeConnection('bind'); });
      if (action === 'remove') return confirmDestructive(AieyesI18n.t("移除账户档案"), `<p>${AieyesI18n.t("删除此位置保存的登录凭据，历史记录保留。")}</p>`, async () => { await ensureManaged(); await call('profiles.remove', { profileId }); await settingsChanged(); await refresh(); paint(); }, AieyesI18n.t("确认移除"));
      run(async () => {
        if (action === 'refresh') { if (switchedReview) await refreshAfterSwitch(switchedReview); else if (pendingConnection) await completeConnection(pendingConnection.kind, pendingConnection.message, pendingConnection.revision); else if (pendingAdoptNotice) await completeAdopt(pendingAdoptNotice.message, pendingAdoptNotice.revision); else await refresh(); }
        if (action === 'adopt') { await ensureManaged(); const result = await call('adopt', { accountId: targetAccountId }); await completeAdopt(adoptNotice(result), flow); }
        if (action === 'switch') await prepareSwitch(profileId);
        if (action === 'retrySwitch' && switchReview) await prepareSwitch(switchReview.profileId);
        if (action === 'cancelSwitch') { prepared = null; switchReview = null; switchError = ''; }
        if (action === 'commit') await commitSwitch();
        if (action === 'cancelLogin') await call('login.cancel', { operationId: operation.operationId });
        if (action === 'confirmWorkspace') await call('login.confirmWorkspace', { operationId: operation.operationId });
        if (action === 'submitCode') { const code = loginCode.trim(); if (!code) throw new Error(AieyesI18n.t("请输入授权码")); loginCode = ''; await call('login.submitCode', { operationId: operation.operationId, code }); codeSubmitted = true; }
        if (action === 'copyUrl') { await navigator.clipboard.writeText(operation.authUrl); notice = AieyesI18n.t("已复制"); }
        if (action === 'copyResume') { const item = resumeSessions[Number(button.dataset.index)]; if (item?.command) { await navigator.clipboard.writeText(item.command); notice = AieyesI18n.t("已复制恢复命令"); } }
        if (action === 'open') await api('agyAuth.login.openUrl', { url: operation.authUrl });
      });
    });
  }

  window.AieyesAgyAuth = {
    get busy() { return legacyBusy || busy || Boolean(operation) || Boolean(switchReview) || Boolean(loginReview); },
    setLegacyBusy(value) { legacyBusy = Boolean(value); },
    html,
    bind,
    leave() { flow++; completion = null; pendingConnection = null; pendingAdoptNotice = null; codeSubmitted = false; loginCode = ''; onComplete = null; resumeSessions = []; clearTimeout(timer); },
    open(accountId = '', selectedSource = '', action = 'login', completed = null) {
      if (!operation && !busy && !loginReview) {
        flow++; completion = null; pendingConnection = null; pendingAdoptNotice = null; codeSubmitted = false; loginCode = ''; onComplete = completed; resumeSessions = [];
        returnFocus = [...(document.activeElement?.attributes ?? [])].filter((a) => ['data-account-login', 'data-device-manage', 'data-account-connect', 'data-account-add', 'data-source', 'data-intent'].includes(a.name)).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
        if (document.querySelector('#message')?.dataset.source === 'account-flow' && document.querySelector('#message')?.dataset.kind === 'info') notify('');
        intent = action; needsRefresh = true; targetAccountId = accountId; if (selectedSource || (!accountId && action === 'login')) sourceId = selectedSource;
        info = null; prepared = null; switchReview = null; switchedReview = null; prepareOnOpen = action === 'switch' && !!accountId; error = ''; notice = '';
        return true;
      }
      return false;
    },
  };
})();
