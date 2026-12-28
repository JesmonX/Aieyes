/* A personal, bidirectional Feishu application bot. Secrets only exist in the editor;
   the core saves them in the OS credential store and returns non-secret status. */
(() => {
  let status = null, commands = [], sessions = [], pairing = null, error = '', loading = false, timer = null;
  let countdown = null, copyReset = null, copiedPair = null;
  const readErrors = ['', '', ''];
  let generation = 0;
  const pendingActions = new Set();
  const escape = (value) => AieyesUI.escapeHTML(String(value ?? ''));
  const t = (...args) => AieyesI18n.t(...args);
  const statuses = { queued: "等待提交", blocked: "待处理", automation: "等待桌面操作", dispatching: "正在提交", submitted: "已提交，待确认", confirmed: "已确认", uncertain: "结果待核对", cancelled: "已取消" };
  const connections = { disabled: "已停用", stopped: "未连接", connecting: "正在连接", connected: "已连接", reconnecting: "正在重连" };
  const visible = () => Boolean(document.querySelector('#channel-settings'));
  function statusHTML() {
    if (!status) return readErrors[0] ? '' : `<p class="muted" role="status">${t("正在读取聊天渠道…")}</p>`;
    const ready = Boolean(status.enabled && status.appId && status.hasSecret);
    const steps = [[t("① 凭据"), Boolean(status.appId && status.hasSecret)], [t("② 长连接"), status.connection?.state === 'connected'], [t("③ 私聊配对"), status.paired]];
    const current = !ready ? 0 : status.connection?.state !== 'connected' ? 1 : !status.paired ? 2 : -1;
    const action = [t("配置飞书"), t("检查连接"), t("创建配对码")];
    return `<ol class="channel-progress">${steps.map(([label, done], index) => `<li ${current === index ? 'aria-current="step"' : ''} data-done="${Boolean(done)}">${label}${current === index ? `<b> · ${action[index]}</b>` : ''}${done && index !== current ? ` <span aria-label="${t("已完成")}">✓</span>` : ''}</li>`).join('')}</ol>`
      + `<div class="setting-row"><span>${t("连接状态")}</span><span role="status">${t(connections[status.connection?.state] ?? "未连接")}</span></div>`
      + `<div class="setting-row"><span>${t("个人私聊")}</span><span>${status.paired ? t("已配对") : t("尚未配对")}</span></div>`
      + `<p class="tiny muted">${status.allowTerminal ? t("输入方式：优先原生接口 · 终端回退已开启") : t("输入方式：优先原生接口 · 终端回退未开启")}</p>`
      + (status.appId ? `<div class="setting-row"><span>App ID</span><code data-user-text>${escape(status.appId)}</code></div>` : '')
      + (status.connection?.error ? `<p class="error" role="alert">${escape(t(status.connection.error))}</p>` : '')
      + (status.deliveryError || status.workerError ? `<p class="error" role="alert">${escape(t((status.deliveryError ?? status.workerError).message))}</p>` : '')
      + (status.undelivered > 0 ? `<p class="muted tiny">${escape(AieyesI18n.t("{0} 条消息未送达", status.undelivered))}</p>` : '')
      + `<div class="actions"><button type="button" data-channel-configure class="${current === 0 ? 'tinted' : ''}">${t("配置飞书")}</button><button type="button" data-channel-pair class="${current === 2 ? 'tinted' : ''}" ${!ready || readErrors[0] || status.paired ? 'disabled' : ''}>${t("创建配对码")}</button>${status.paired ? `<button type="button" class="danger" data-channel-unpair>${t("解除配对")}</button>` : ''}</div>`
      + (!ready && !status.paired ? `<p class="tiny muted">${t("请先在「配置飞书」中启用并填写密钥")}</p>` : '');
  }
  function remaining() {
    const seconds = Math.ceil(pairing?.expiresAt - Date.now() / 1000);
    if (!(seconds > 0) || status?.paired) return '';
    return t("剩余 {0}", [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':'));
  }
  function syncCountdown() {
    const clock = document.querySelector('[data-channel-countdown]');
    if (!clock || !remaining()) {
      clearInterval(countdown);countdown = null;
      if (pairing && !remaining()) {pairing = null;if (clock) repaint();}
      return;
    }
    clock.textContent = remaining();
    if (!countdown) countdown = setInterval(syncCountdown, 1000);
  }
  function pairingHTML() {
    if (!remaining()) return '';
    return `<div class="channel-pairing"><p>${t("在飞书中私聊机器人，发送以下指令；配对码 10 分钟内有效。")}</p><code data-user-text>${escape(pairing.message)}</code><div class="actions"><button type="button" data-channel-copy>${copiedPair === pairing ? t("✓ 已复制") : t("复制配对指令")}</button><span class="tiny muted" role="timer" data-channel-countdown>${remaining()}</span></div></div>`;
  }
  let historyLimit = 20, sessionLimit = 30, commandTotal = 0;
  const actionable = (command) => ['blocked', 'queued', 'automation'].includes(command.status);
  function acceptCommands(result) {
    const rows = result?.commands ?? [];
    commands = [...rows.filter(actionable), ...rows.filter(row => !actionable(row))];
    commandTotal = result?.total ?? rows.length;
  }
  function more(kind, shown, total) {
    return `<div class="actions"><span class="muted">${shown} / ${total}</span>${shown < total ? `<button type="button" data-channel-more="${kind}">${t("显示更多")}</button>` : ''}</div>`;
  }
  function commandHeader(command) {
    const tone = ({confirmed: 'ok', blocked: 'warn', uncertain: 'danger', cancelled: 'neutral'})[command.status] ?? 'active';
    const stamp = Number.isFinite(command.at) && command.at > 0 ? new Date(command.at * 1000) : null;
    const time = stamp && Number.isFinite(stamp.getTime()) ? `<time class="muted tiny" datetime="${stamp.toISOString()}">${escape(stamp.toLocaleString(AieyesI18n.locale, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...AieyesI18n.clock}))}</time>` : '';
    return `<div class="between"><span class="channel-command-status" data-tone="${tone}">${t(statuses[command.status] ?? "未知状态")}</span>${time}</div>`;
  }
  function commandsHTML() {
    if (!commands.length) return `<p class="muted">${t("暂无渠道指令")}</p>`;
    const rows = commands.slice(0, commands.filter(actionable).length + historyLimit);
    return rows.map((command) => `<div class="channel-command" data-channel-command="${escape(command.id)}">${commandHeader(command)}<p class="channel-message" data-user-text>${escape(command.body)}</p>${command.reason ? `<p class="muted tiny">${escape(t(command.reason))}</p>` : ''}<div class="actions"><code class="tiny muted" data-user-text>${escape(command.id)}</code>${command.status === 'blocked' ? `<button type="button" data-channel-retry>${t("重试")}</button>` : ''}${actionable(command) ? `<button type="button" data-channel-cancel>${t("取消")}</button>` : ''}</div></div>`).join('') + more('commands', rows.length, commandTotal);
  }
  function sessionsHTML() {
    if (!sessions.length) return `<p class="muted">${t("启用渠道后，这里显示已监测的会话。")}</p>`;
    const rows = sessions.slice(0, sessionLimit);
    return rows.map((session) => `<div class="setting-row"><span class="channel-session-title" data-user-text>${escape(session.title)}</span><small class="muted">${escape(t(session.control))}</small></div>`).join('') + more('sessions', rows.length, sessions.length);
  }
  function feedback() {
    return [error, ...readErrors].filter(Boolean).join(' · ');
  }
  function body() {
    return `<section class="card" id="channel-settings" data-settings-section="channels"><h2>${t("飞书会话控制")}</h2><p class="muted">${t("在个人私聊中回复问题，或在中断、完成后继续原会话。支持本机与 SSH，按 Agent 和终端能力接入。")}</p><div data-channel-status>${statusHTML()}</div><div data-channel-pairing>${pairingHTML()}</div><div data-channel-error role="alert">${escape(feedback())}</div><button type="button" data-channel-dismiss ${error ? '' : 'hidden'}>${t("关闭提示")}</button><button type="button" data-channel-refresh ${readErrors.some(Boolean) ? '' : 'hidden'}>${t("重试")}</button></section>`
      + `<section class="card"><h2>${t("接入步骤")}</h2><ol class="channel-steps"><li>${t("在飞书开放平台创建企业自建应用并启用机器人。")}</li><li>${t("订阅 im.message.receive_v1，选择长连接，并开通接收单聊消息和以应用身份发送消息的权限。")}</li><li>${t("发布应用，在此保存 App ID 与 App Secret，再生成配对码完成私聊绑定。")}</li></ol><p class="muted tiny">${t("仅向已配对账号发送问题与最终回复。消息和指令在本机保留 24 小时；退出 Aieyes 或电脑休眠时暂停服务。")}</p></section>`
      + `<section class="card"><h2>${t("渠道指令")}</h2><p class="muted tiny">${t("已提交或结果不确定的指令不会自动重发。会话已改变时，请发送新指令。")}</p><div data-channel-commands>${commandsHTML()}</div></section>`
      + `<section class="card"><h2>${t("可关联会话")}</h2><div data-channel-sessions>${sessionsHTML()}</div></section>`;
  }
  function controlSelector(button) {
    const attribute = ['configure', 'pair', 'unpair', 'copy', 'retry', 'cancel'].map(name => `data-channel-${name}`).find(name => button?.hasAttribute(name));
    if (!attribute) return null;
    const command = button.closest('[data-channel-command]');
    return (command ? `[data-channel-command="${CSS.escape(command.dataset.channelCommand)}"] ` : '') + `[${attribute}]`;
  }
  function repaint() {
    if (!visible()) return;
    const root = document.querySelector('#channel-settings');
    const active = document.activeElement, focus = controlSelector(active), commandId = active?.closest('[data-channel-command]')?.dataset.channelCommand;
    // Refresh live values even while a control has focus; restore the same action by identity.
    const patch = (selector, html) => {const element = document.querySelector(selector);if (element && element.innerHTML !== html) element.innerHTML = html;};
    patch('[data-channel-status]', statusHTML());patch('[data-channel-pairing]', pairingHTML());
    patch('[data-channel-commands]', commandsHTML());patch('[data-channel-sessions]', sessionsHTML());
    root.querySelector('[data-channel-error]').textContent = feedback();
    root.querySelector('[data-channel-dismiss]').hidden = !error;
    root.querySelector('[data-channel-refresh]').hidden = !readErrors.some(Boolean);
    for (const button of root.querySelectorAll('[data-channel-configure],[data-channel-unpair]')) button.disabled = Boolean(readErrors[0]);
    const pair = root.querySelector('[data-channel-pair]');
    if (pair) pair.disabled = Boolean(readErrors[0]) || !status.enabled || !status.appId || !status.hasSecret || status.paired;
    syncCountdown();
    handlers();
    if ((focus || active?.hasAttribute('data-channel-command')) && !active.isConnected) {
      const button = focus && document.querySelector(focus);
      if (button && !button.disabled) button.focus({ preventScroll: true });
      else {
        const region = commandId == null ? root : document.querySelector(`[data-channel-command="${CSS.escape(commandId)}"]`) ?? document.querySelector('[data-channel-commands]');
        region.tabIndex = -1;region.focus({ preventScroll: true });
      }
    }
  }
  async function refresh() {
    if (loading || !visible() || document.hidden) return;
    loading = true;
    const version = generation;
    try {
      const results = await Promise.allSettled([api('channels.status'), api('channels.commands', { limit: historyLimit }), api('channels.sessions')]);
      if (version !== generation) return;
      const labels = [t("连接状态"), t("渠道指令"), t("可关联会话")];
      results.forEach((result, i) => {
        readErrors[i] = result.status === 'rejected' ? labels[i] + ' · ' + (result.reason?.message ?? String(result.reason)) : '';
      });
      if (results[0].status === 'fulfilled') status = results[0].value;
      if (results[1].status === 'fulfilled') acceptCommands(results[1].value);
      if (results[2].status === 'fulfilled') sessions = results[2].value?.sessions ?? [];
      if (status?.paired) pairing = null;
    } finally {
      loading = false;
      repaint();
      if (generation !== version) void refresh();
    }
  }
  function configure() {
    if (!status) return;
    const current = { ...status };
    const html = `<label class="quota-confirm"><input type="checkbox" name="channelEnabled" ${current.enabled ? 'checked' : ''}>${t("启用飞书会话控制")}</label>`
      + field('channelAppId', 'App ID', current.appId, 'cli_…')
      + field('channelAppSecret', 'App Secret', '', current.hasSecret ? t("已保存，留空保留") : t("输入应用密钥"), 'password')
      + `<label class="quota-confirm"><input type="checkbox" name="channelTerminal" ${current.allowTerminal ? 'checked' : ''}>${t("允许按终端适配输入")}</label><p class="muted tiny">${t("优先使用原生接口；终端输入需要准确定位原进程和分屏。桌面锁定、权限不足或定位不明确时保留指令。")}</p>`;
    const changed = form => {
      const id = String(form.get('channelAppId') ?? '').trim();
      const hasNewSecret = Boolean(form.get('channelAppSecret'));
      return Boolean(id) && (hasNewSecret || (current.hasSecret && id === current.appId))
        && (hasNewSecret || id !== current.appId || form.has('channelEnabled') !== Boolean(current.enabled) || form.has('channelTerminal') !== Boolean(current.allowTerminal));
    };
    const warning = current.hasSecret ? `<p class="muted">${escape(AieyesI18n.t("待处理指令 {0} 条。更改配置会取消未执行指令，清除待发消息。", current.pending ?? 0))}</p>` : '';
    showEditor(t("配置飞书"), html + warning, async (form) => {
      status = await api('channels.configure', { revision: current.revision, enabled: form.get('channelEnabled') === 'on', appId: String(form.get('channelAppId') ?? '').trim(), appSecret: String(form.get('channelAppSecret') ?? ''), allowTerminal: form.get('channelTerminal') === 'on' });
      generation++;pairing = null;error = '';repaint();void refresh();
    }, 'source', changed);
    const secret = document.querySelector('#field-channelAppSecret'), appId = document.querySelector('#field-channelAppId');
    secret.autocomplete = 'new-password';
    appId.addEventListener('input', () => {
      secret.placeholder = current.hasSecret && appId.value.trim() === current.appId ? t("已保存，留空保留") : t("输入应用密钥");
    });
  }
  async function action(button, operation) {
    const key = controlSelector(button);
    if (pendingActions.has(key)) return;
    pendingActions.add(key);
    button.disabled = true;
    try {await operation();generation++;error = '';}
    catch (e) {error = e.message ?? String(e);}
    finally {pendingActions.delete(key);button.disabled = false;repaint();}
  }
  function handlers() {
    document.querySelector('[data-channel-dismiss]').onclick = () => {error = '';repaint();};
    document.querySelector('[data-channel-refresh]').onclick = () => void refresh();
    const configureButton = document.querySelector('[data-channel-configure]');if (configureButton) configureButton.onclick = configure;
    const pair = document.querySelector('[data-channel-pair]');if (pair) pair.onclick = () => action(pair, async () => {pairing = await api('channels.pair');});
    const unpair = document.querySelector('[data-channel-unpair]');
    if (unpair) unpair.onclick = () => {
      const revision = status.revision;
      confirmDestructive(t("解除配对？"), `<p>${escape(AieyesI18n.t("待处理指令 {0} 条。解除后须重新配对，未执行指令会取消，待发消息将清除，已提交指令需核对。", status.pending ?? 0))}</p>`, async () => {
        status = await api('channels.unpair', { revision });
        generation++;pairing = null;error = '';repaint();void refresh();
      }, t("解除配对"));
    };
    document.querySelectorAll('[data-channel-more]').forEach(button => button.onclick = () => {
      if (button.dataset.channelMore === 'sessions') {sessionLimit += 30;repaint();return;}
      historyLimit += 20;generation++;repaint();void refresh();
    });
    const copy = document.querySelector('[data-channel-copy]');
    if (copy) copy.onclick = () => action(copy, async () => {
      const current = pairing;
      if (!remaining()) return;
      await navigator.clipboard.writeText(current.message);
      if (pairing !== current) return;
      copiedPair = current;clearTimeout(copyReset);
      copyReset = setTimeout(() => {copiedPair = null;repaint();}, 1500);
    });
    document.querySelectorAll('[data-channel-retry],[data-channel-cancel]').forEach((button) => button.onclick = () => action(button, async () => {
      const id = button.closest('[data-channel-command]').dataset.channelCommand;
      await api(button.hasAttribute('data-channel-retry') ? 'channels.retry' : 'channels.cancel', { id });
      const next = await api('channels.commands', { limit: historyLimit });acceptCommands(next);
    }));
    for (const selector of pendingActions) {const button = document.querySelector(selector);if (button) button.disabled = true;}
  }
  function bind() {
    repaint();void refresh();
    if (!timer) timer = setInterval(() => {if (visible()) void refresh();else {clearInterval(timer);timer = null;}}, 5000);
  }
  window.AieyesSettingsPages?.register('channels', { body, bind });
})();
