// Local launcher only. Secret fields never come back from the engine.
window.AgyOrchestrator = (() => {
  const t = AieyesI18n.t;
  const describe = c => [c.accountName || (c.subscriptionId ? t("订阅不可用") : ""), c.model, c.effort, c.baseUrl, c.wireApi, c.wireApi === "antigravity" ? null : c.contextTokens, c.id.slice(0, 8)].filter(Boolean).join(' · ');
  const call = (action, params) => api('agyOrchestrator.' + action, params);
  let snapshot, native = [];
  function render(view) {
    if (!Array.isArray(view?.connections)) throw new Error('Invalid AGY configuration');
    if (view.nativeModels?.length) native = view.nativeModels;
    snapshot = view;
    const panel = document.querySelector('[data-agy-orchestrator]');
    if (!panel) return;
    const { connections, command, linkedAccounts = [] } = view;
    const googleAccounts = linkedAccounts.filter(a => a.provider === 'antigravity');
    const linked = new Set(linkedAccounts.map(a => a.id));
    const current = role => {
      const c = connections.find(item => 'external:' + item.id === view[role]);
      return escapeHTML(c ? describe(c) : view[role] || t("跟随 AGY"));
    };
    panel.innerHTML = `
      <p class="muted">${t("仅用于本机 Google 登录。第三方服务会收到对话、代码和工具结果。密钥保存在系统凭据库。")}</p>
      ${linkedAccounts.map(a => `<div class="between"><span style="overflow-wrap:anywhere">${escapeHTML(a.name || t("订阅不可用"))}</span>
        <div class="actions"><button type="button" data-preset="${escapeHTML(a.id)}" ${a.name?'':'disabled'}>${t("添加编排模型")}</button>
        <button type="button" data-unlink="${escapeHTML(a.id)}">${t("移除")}</button></div></div>`).join('')}
      ${googleAccounts.length ? select('googleSubscriptionId',t("AGY 登录账号"),[['',t("跟随 AGY")],...googleAccounts.map(a=>[a.id,a.name || t("订阅不可用")])],view.googleSubscriptionId) : ''}
      ${connections.map(c => `<div class="between"><span style="overflow-wrap:anywhere">${c.subscriptionId ? t("编排模型") + " · " : ""}${escapeHTML(describe(c))}</span>
        <button type="button" data-remove-model="${escapeHTML(c.id)}">${t("移除")}</button></div>`).join('')}
      <div class="actions"><button type="button" data-add-model>${t("添加第三方模型")}</button><button type="button" data-add-subscription>${t("添加本机订阅")}</button></div>
      ${connections.length || linkedAccounts.length ? `<p style="overflow-wrap:anywhere">Planner · ${current('planner')}<br>Executor · ${current('executor')}</p>
        <p class="muted">${t("在项目终端运行复制的命令。需要 Node.js 22+，配置在下次启动时生效。原版入口使用 command agy。")}</p>
        <div class="actions"><button type="button" data-discover>${t("读取官方模型")}</button><button type="button" data-roles>${t("配置编排角色")}</button>
        <button type="button" data-launch>${t("复制编排命令")}</button></div>
        <p class="muted">${t("每个已添加的 Codex 账号都会提供全部可用模型。在 Antigravity 的模型菜单或 CLI 的 /model 中选择模型和推理强度。")}</p>
        <button type="button" data-picker>${t("复制 CLI 命令")}</button>` : ''}`;
    panel.querySelector('[data-add-subscription]').onclick = () => {
      const accounts = (view.subscriptions ?? []).filter(a => !linked.has(a.id));
      if (!accounts.length) return notify(linked.size ? t("没有可添加的本机订阅。") : t("请先在本机添加并关联 Codex 或 AGY 订阅账户。"), 'error');
      showEditor(t("添加本机订阅"),
        '<p class="muted">' + t("使用本机已保存的 Codex 或 AGY 订阅，消耗所选账户的额度。不会切换日常登录。") + '</p>'
        + select('subscriptionId', t("订阅账户"), [['',t("请选择账户")], ...accounts.map(a => [a.id, a.name])], ''),
        async form => {
          const subscriptionId = form.get('subscriptionId');
          if (!subscriptionId) throw new Error(t("请选择账户"));
          render(await call('add',{subscriptionId}));
        });
    };
    const google = panel.querySelector('#field-googleSubscriptionId');
    if (google) google.onchange = async () => {
      google.disabled = true;
      try { render(await call('roles',{googleSubscriptionId:google.value})); }
      catch (e) { render(view); notify(String(e),'error'); }
    };
    panel.querySelectorAll('[data-unlink]').forEach(button => {
      button.onclick = () => showEditor(t("移除订阅"),
        escapeHTML(linkedAccounts.find(a=>a.id===button.dataset.unlink).name) + '<p>' + t("同时清除该订阅的编排模型和角色选择。Aieyes 中的账号会保留。") + '</p>',
        async () => render(await call('remove',{subscriptionId:button.dataset.unlink})));
    });
    panel.querySelectorAll('[data-preset]').forEach(button => {
      button.onclick = () => editPreset(linkedAccounts.find(a => a.id === button.dataset.preset));
    });
    panel.querySelector('[data-add-model]').onclick = () => showEditor(t("添加第三方模型"),
      select('wireApi', t("协议"), [['chat','Chat Completions'],['responses','Responses'],['anthropic','Anthropic Messages']], 'chat')
      + field('baseUrl', 'Base URL', '', 'https://api.example.com/v1', 'url', true)
      + field('model', t("模型 ID"), '', '', 'text', true)
      + field('apiKey', 'API Key', '', t("本机回环地址可留空"), 'password')
      + select('effort', t("推理强度"), [['',t("默认")], ...['low','medium','high','xhigh','max'].map(x => [x,x])], '')
      + field('contextTokens', t("上下文上限"), '128000', '8000–10000000', 'number', true),
      async form => render(await call('add', {...Object.fromEntries(form), contextTokens: Number(form.get('contextTokens'))})));
    panel.querySelectorAll('[data-remove-model]').forEach(button => {
      button.onclick = () => showEditor(t("移除"), escapeHTML(describe(connections.find(c => c.id === button.dataset.removeModel))),
        async () => render(await call('remove', {id: button.dataset.removeModel})));
    });
    if (!connections.length && !linkedAccounts.length) return;
    for (const [button, suffix] of [['[data-launch]',''],['[data-picker]',' --aieyes-picker']]) {
      panel.querySelector(button).onclick = async () => {
        try { await navigator.clipboard.writeText(command + suffix); notify(t("已复制")); }
        catch { notify(t("复制失败，请重试"), 'error'); }
      };
    }
    panel.querySelector('[data-discover]').onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const updated = await call('inspect', {discover:true});
        if (!panel.isConnected) return;
        render(updated);
        panel.querySelector('[data-roles]')?.click();
      } catch (error) { notify(String(error), 'error'); }
      finally { button.disabled = false; }
    };
    panel.querySelector('[data-roles]').onclick = () => {
      const official = [...new Set([...native, view.planner, view.executor])].filter(x => x && !x.startsWith('external:'));
      const choices = [['',t("跟随 AGY")], ...official.map(x => [x,x]), ...connections.map(c => ['external:' + c.id,describe(c)])];
      showEditor(t("配置编排角色"), select('planner','Planner',choices,view.planner) + select('executor','Executor',choices,view.executor),
        async form => render(await call('roles',Object.fromEntries(form))));
    };
  }
  function editPreset(account) {
    const codex = account.provider === 'codex';
    showEditor(t("添加编排模型"), '<p>' + escapeHTML(account.name) + '</p>'
      + field('model', t("模型 ID"), '', '', 'text', true)
      + '<button type="button" id="agy-sub-models">' + t("读取模型") + '</button><datalist id="agy-sub-list"></datalist>'
      + (codex ? select('effort',t("推理强度"),[['',t("默认")], ...['low','medium','high','xhigh','max'].map(x => [x,x])], '')
        + field('contextTokens',t("上下文上限"),'256000','8000–10000000','number',true) : ''),
      async form => render(await call('add',{subscriptionId:account.id,model:form.get('model'),
        effort:form.get('effort') || '',contextTokens:codex ? Number(form.get('contextTokens')) : 128000})));
    const model = document.querySelector('#field-model'), load = document.querySelector('#agy-sub-models');
    const list = document.querySelector('#agy-sub-list'), context = document.querySelector('#field-contextTokens');
    model.setAttribute('list',list.id);
    if (codex) model.addEventListener('input', () => {
      context.value = /(^|[^a-z0-9])sol([^a-z0-9]|$)/i.test(model.value) ? '470000' : '256000';
    });
    load.onclick = async () => {
      load.disabled = true;
      try {
        const result = await call('inspect',{subscriptionId:account.id});
        if (!model.isConnected) return;
        list.replaceChildren(...result.subscriptionModels.map(name => new Option(name,name)));
        model.focus();
        try { model.showPicker?.(); } catch {}
      } catch (error) { notify(String(error), 'error'); }
      finally { load.disabled = false; }
    };
    load.click();
  }
  async function bind() {
    const panel = document.querySelector('[data-agy-orchestrator]');
    if (!panel) return;
    if (snapshot) render(snapshot);
    const previous = snapshot;
    try {
      const view = await call('inspect');
      if (panel.isConnected && previous === snapshot) render(view);
    } catch (error) { if (panel.isConnected) panel.textContent = String(error); }
  }
  return { bind };
})();
