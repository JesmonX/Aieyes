// Local launcher only. Secret fields never come back from the engine.
window.AgyOrchestrator = (() => {
  const t = AieyesI18n.t;
  const describe = c => [c.accountName || (c.subscriptionId ? t("订阅不可用") : ""), c.model, c.effort, c.baseUrl, c.wireApi, c.wireApi === "antigravity" ? null : c.contextTokens, c.id.slice(0, 8)].filter(Boolean).join(' · ');
  const call = (action, params) => api('agyOrchestrator.' + action, params);
  const isSiwcReady = a => a?.siwcStatus === 'connected' && a?.siwcSharing !== false;
  let snapshot;
  let siwcCleanup = null;

  function render(view) {
    if (!Array.isArray(view?.connections)) throw new Error('Invalid AGY configuration');
    snapshot = view;
    const panel = document.querySelector('[data-agy-orchestrator]');
    if (!panel) return;
    const { connections, command, linkedAccounts = [], apiProviders = [] } = view;
    const googleAccounts = linkedAccounts.filter(a => a.provider === 'antigravity');
    const linked = new Set(linkedAccounts.map(a => a.id));
    const legacyStandalone = connections.filter(c => !c.subscriptionId && !c.providerId);

    const accountRows = linkedAccounts.map(a => {
      const name = escapeHTML(a.name || t("订阅不可用"));
      const codex = a.provider === 'codex';
      const ready = codex && isSiwcReady(a);
      const statusText = codex
        ? (ready
          ? (a.siwcEmail ? t("ChatGPT 订阅已授权 · {0}", a.siwcEmail) : t("ChatGPT 订阅已授权"))
          : (a.siwcStatus === 'reauth_required' ? t("ChatGPT 授权已失效，请重新授权") : t("尚未完成 ChatGPT 订阅授权")))
        : (a.provider === 'antigravity' ? t("AGY 登录账号") : '');
      const subModels = codex
        ? (!ready
          ? `<p class="muted" style="padding-left:14px">${t("需完成一次额外的 ChatGPT 浏览器授权后才能读取模型并在 AGY 中使用。")}</p>`
          : (Array.isArray(a.models)
            ? (a.models.length
              ? a.models.map(m => `<div class="between" style="padding-left:14px"><span style="overflow-wrap:anywhere">${escapeHTML(m)}</span><button type="button" data-remove-sub-model="${escapeHTML(a.id)}" data-model="${escapeHTML(m)}">${t("移除")}</button></div>`).join('')
              : `<p class="muted" style="padding-left:14px">${t("尚未添加显示在 AGY 中的模型，点击“管理模型”读取并添加。")}</p>`)
            : `<p class="muted" style="padding-left:14px">${t("当前显示全部可用模型，点击“管理模型”可筛选显示在 AGY 中的模型。")}</p>`))
        : '';
      return `<div>
        <div class="between">
          <div>
            <span style="overflow-wrap:anywhere">${name}</span>
            ${statusText ? `<div class="muted" style="overflow-wrap:anywhere">${escapeHTML(statusText)}</div>` : ''}
          </div>
          <div class="actions">
            ${codex && ready ? `<button type="button" data-manage-sub="${escapeHTML(a.id)}" ${a.name ? '' : 'disabled'}>${t("管理模型")}</button>` : ''}
            ${codex ? `<button type="button" data-siwc-auth="${escapeHTML(a.id)}" ${ready ? 'data-siwc-reset="1"' : ''}>${ready ? t("重新授权") : t("授权 ChatGPT")}</button>` : ''}
            <button type="button" data-unlink="${escapeHTML(a.id)}">${t("移除")}</button>
          </div>
        </div>
        ${subModels}
      </div>`;
    }).join('');

    const providerRows = apiProviders.map(p => {
      const items = connections.filter(c => c.providerId === p.id);
      const label = escapeHTML(p.displayName || p.name || p.baseUrl);
      const meta = escapeHTML([p.baseUrl, p.wireApi].filter(Boolean).join(' · '));
      const modelRows = items.length
        ? items.map(c => `<div class="between" style="padding-left:14px"><span style="overflow-wrap:anywhere">${escapeHTML(c.model)} · ${escapeHTML(String(c.contextTokens))}</span><button type="button" data-remove-model="${escapeHTML(c.id)}">${t("移除")}</button></div>`).join('')
        : `<p class="muted" style="padding-left:14px">${t("尚未添加显示在 AGY 中的模型，点击“管理模型”读取并添加。")}</p>`;
      return `<div>
        <div class="between">
          <div>
            <div style="overflow-wrap:anywhere">${label}</div>
            <div class="muted" style="overflow-wrap:anywhere">${meta}</div>
          </div>
          <div class="actions">
            <button type="button" data-manage-provider="${escapeHTML(p.id)}">${t("管理模型")}</button>
            <button type="button" data-remove-provider="${escapeHTML(p.id)}">${t("移除")}</button>
          </div>
        </div>
        ${modelRows}
      </div>`;
    }).join('');

    const standaloneRows = legacyStandalone.map(c => `<div class="between"><span style="overflow-wrap:anywhere">${escapeHTML(describe(c))}</span>
      <button type="button" data-remove-model="${escapeHTML(c.id)}">${t("移除")}</button></div>`).join('');

    const hasAny = connections.length || linkedAccounts.length || apiProviders.length;
    panel.innerHTML = `
      <p class="muted">${t("仅用于本机 Google 登录。第三方服务会收到对话、代码和工具结果。密钥保存在系统凭据库。")}</p>
      ${accountRows}
      ${googleAccounts.length ? select('googleSubscriptionId', t("AGY 登录账号"), [['', t("跟随 AGY")], ...googleAccounts.map(a => [a.id, a.name || t("订阅不可用")])], view.googleSubscriptionId) : ''}
      ${providerRows}
      ${standaloneRows}
      <div class="actions">
        <button type="button" data-add-provider>${t("添加第三方")}</button>
        <button type="button" data-add-subscription>${t("添加本机订阅")}</button>
      </div>
      ${hasAny ? `<p class="muted">${t("在 Antigravity 的模型菜单或 CLI 的 /model 中选择已添加的模型和推理强度。")}</p>
        <button type="button" data-picker>${t("复制 CLI 命令")}</button>` : ''}`;

    panel.querySelector('[data-add-subscription]').onclick = () => {
      const accounts = (view.subscriptions ?? []).filter(a => !linked.has(a.id));
      if (!accounts.length) return notify(linked.size ? t("没有可添加的本机订阅。") : t("请先在本机添加并关联 Codex 或 AGY 订阅账户。"), 'error');
      showEditor(t("添加本机订阅"),
        `<p class="muted">${t("使用本机已保存的 Codex 或 AGY 订阅，不会切换日常登录。添加 Codex 订阅后需额外完成一次 ChatGPT 浏览器授权。")}</p>`
        + select('subscriptionId', t("订阅账户"), [['', t("请选择账户")], ...accounts.map(a => [a.id, a.name])], ''),
        async form => {
          const subscriptionId = form.get('subscriptionId');
          if (!subscriptionId) throw new Error(t("请选择账户"));
          const updated = await call('add', { subscriptionId });
          render(updated);
          const added = (updated.linkedAccounts ?? []).find(a => a.id === subscriptionId);
          if (added?.provider === 'codex') {
            setTimeout(() => {
              if (!panel.isConnected) return;
              if (isSiwcReady(added)) manageModels('subscription', added);
              else startSiwcAuth(added, { reset: false });
            }, 0);
          }
        });
    };

    panel.querySelector('[data-add-provider]').onclick = () => {
      const existing = new Set(apiProviders.map(p => p.id));
      showEditor(t("添加第三方"),
        field('name', t("名称"), '', t("可选，默认使用域名"), 'text', false)
        + select('wireApi', t("协议"), [['chat', 'Chat Completions'], ['responses', 'Responses'], ['anthropic', 'Anthropic Messages']], 'chat')
        + field('baseUrl', 'Base URL', '', 'https://api.example.com/v1', 'url', true)
        + field('apiKey', 'API Key', '', t("本机回环地址可留空"), 'password'),
        async form => {
          const updated = await call('add', Object.fromEntries(form));
          render(updated);
          const created = (updated.apiProviders ?? []).find(p => !existing.has(p.id));
          if (created) {
            setTimeout(() => { if (panel.isConnected) manageModels('provider', created); }, 0);
          }
        });
    };

    const google = panel.querySelector('#field-googleSubscriptionId');
    if (google) google.onchange = async () => {
      google.disabled = true;
      try { render(await call('roles', { googleSubscriptionId: google.value })); }
      catch (e) { render(view); notify(String(e), 'error'); }
    };

    panel.querySelectorAll('[data-siwc-auth]').forEach(button => {
      button.onclick = () => {
        const account = linkedAccounts.find(a => a.id === button.dataset.siwcAuth);
        if (account) startSiwcAuth(account, { reset: button.dataset.siwcReset === '1' });
      };
    });

    panel.querySelectorAll('[data-unlink]').forEach(button => {
      button.onclick = () => {
        const account = linkedAccounts.find(a => a.id === button.dataset.unlink);
        const prompt = account.provider === 'codex'
          ? t("同时清除该订阅在 AGY 中显示的模型和 ChatGPT 授权。Aieyes 中的账号会保留。")
          : t("同时清除该订阅在 AGY 中显示的模型。Aieyes 中的账号会保留。");
        showEditor(t("移除订阅"),
          `${escapeHTML(account.name)}<p>${prompt}</p>`,
          async () => render(await call('remove', { subscriptionId: button.dataset.unlink })));
      };
    });

    panel.querySelectorAll('[data-remove-provider]').forEach(button => {
      button.onclick = () => {
        const provider = apiProviders.find(p => p.id === button.dataset.removeProvider);
        showEditor(t("移除第三方"),
          `${escapeHTML(provider.displayName || provider.baseUrl)}<p>${t("同时移除该第三方接口下的所有已添加模型和凭据。")}</p>`,
          async () => render(await call('remove', { providerId: button.dataset.removeProvider })));
      };
    });

    panel.querySelectorAll('[data-manage-sub]').forEach(button => {
      button.onclick = () => {
        const account = linkedAccounts.find(a => a.id === button.dataset.manageSub);
        if (account) manageModels('subscription', account);
      };
    });

    panel.querySelectorAll('[data-manage-provider]').forEach(button => {
      button.onclick = () => {
        const provider = apiProviders.find(p => p.id === button.dataset.manageProvider);
        if (provider) manageModels('provider', provider);
      };
    });

    panel.querySelectorAll('[data-remove-sub-model]').forEach(button => {
      button.onclick = async () => {
        button.disabled = true;
        try { render(await call('remove', { subscriptionId: button.dataset.removeSubModel, model: button.dataset.model })); }
        catch (e) { notify(String(e), 'error'); button.disabled = false; }
      };
    });

    panel.querySelectorAll('[data-remove-model]').forEach(button => {
      button.onclick = async () => {
        const item = connections.find(c => c.id === button.dataset.removeModel);
        if (item?.providerId) {
          button.disabled = true;
          try { render(await call('remove', { id: item.id })); }
          catch (e) { notify(String(e), 'error'); button.disabled = false; }
          return;
        }
        showEditor(t("移除"), escapeHTML(describe(item)),
          async () => render(await call('remove', { id: button.dataset.removeModel })));
      };
    });

    if (!hasAny) return;
    panel.querySelector('[data-picker]').onclick = async () => {
      try { await navigator.clipboard.writeText(command + ' --aieyes-picker'); notify(t("已复制")); }
      catch { notify(t("复制失败，请重试"), 'error'); }
    };
  }

  function startSiwcAuth(account, { reset = false } = {}) {
    siwcCleanup?.(true);
    let closed = false;
    let operationId = '';
    let authUrl = '';
    let pollTimer = null;

    const dialog = document.createElement('dialog');
    dialog.id = 'agy-siwc-dialog';
    dialog.innerHTML = `
      <div class="dialog-head"><h2>${t("ChatGPT 订阅授权")}</h2></div>
      <div style="display:grid;gap:10px;padding:12px 0">
        <div class="muted" style="overflow-wrap:anywhere">${escapeHTML(account.name || t("订阅不可用"))}</div>
        <p class="muted">${t("请复制下方授权链接，在登录了目标 ChatGPT 账号的浏览器中手动打开并允许订阅共享。授权完成后本窗口会自动继续。")}</p>
        <p id="agy-siwc-status" role="status">${t("正在生成授权链接…")}</p>
        <textarea id="agy-siwc-url" readonly rows="3" style="width:100%;font-family:monospace;font-size:12px;resize:none" hidden></textarea>
        <div id="agy-siwc-error" class="error" role="alert" hidden></div>
      </div>
      <div class="dialog-foot">
        <button type="button" id="agy-siwc-retry" hidden>${t("重试")}</button>
        <button type="button" id="agy-siwc-cancel">${t("取消")}</button>
        <button type="button" class="primary" id="agy-siwc-copy" disabled>${t("复制授权链接")}</button>
      </div>`;
    document.body.appendChild(dialog);

    const statusEl = dialog.querySelector('#agy-siwc-status');
    const urlEl = dialog.querySelector('#agy-siwc-url');
    const errorEl = dialog.querySelector('#agy-siwc-error');
    const copyBtn = dialog.querySelector('#agy-siwc-copy');
    const retryBtn = dialog.querySelector('#agy-siwc-retry');
    const cancelBtn = dialog.querySelector('#agy-siwc-cancel');

    const cleanup = (cancelRemote) => {
      if (closed) return;
      closed = true;
      clearTimeout(pollTimer);
      if (siwcCleanup === cleanup) siwcCleanup = null;
      if (cancelRemote && operationId) {
        void call('siwc.cancel', { operationId }).catch(() => {});
      }
      if (dialog.open) dialog.close();
      dialog.remove();
    };
    siwcCleanup = cleanup;

    dialog.addEventListener('cancel', e => {
      e.preventDefault();
      cleanup(true);
    });
    cancelBtn.onclick = () => cleanup(true);
    copyBtn.onclick = async () => {
      if (!authUrl) return;
      try {
        await navigator.clipboard.writeText(authUrl);
        copyBtn.textContent = t("已复制");
        notify(t("已复制"));
      } catch {
        urlEl.focus();
        urlEl.select();
        notify(t("复制失败，请重试"), 'error');
      }
    };

    async function poll() {
      if (closed || !operationId) return;
      try {
        const res = await call('siwc.status', { operationId });
        if (closed) return;
        if (res.status === 'succeeded') {
          cleanup(false);
          const refreshed = await call('inspect');
          render(refreshed);
          notify(t("ChatGPT 订阅授权成功"));
          const updated = (refreshed.linkedAccounts ?? []).find(a => a.id === account.id);
          if (updated && document.querySelector('[data-agy-orchestrator]')) {
            manageModels('subscription', updated);
          }
          return;
        }
        if (res.status === 'failed' || res.status === 'cancelled') {
          statusEl.textContent = '';
          errorEl.textContent = res.error || t("ChatGPT 授权未完成，请重试。");
          errorEl.hidden = false;
          retryBtn.hidden = false;
          copyBtn.disabled = true;
          return;
        }
        pollTimer = setTimeout(poll, 1200);
      } catch (error) {
        if (closed) return;
        errorEl.textContent = String(error?.message || error);
        errorEl.hidden = false;
        retryBtn.hidden = false;
      }
    }

    async function begin() {
      clearTimeout(pollTimer);
      operationId = '';
      authUrl = '';
      statusEl.textContent = t("正在生成授权链接…");
      urlEl.value = '';
      urlEl.hidden = true;
      errorEl.textContent = '';
      errorEl.hidden = true;
      retryBtn.hidden = true;
      copyBtn.disabled = true;
      copyBtn.textContent = t("复制授权链接");
      try {
        const started = await call('siwc.start', { subscriptionId: account.id, reset });
        if (closed) {
          if (started?.operationId) void call('siwc.cancel', { operationId: started.operationId }).catch(() => {});
          return;
        }
        operationId = started.operationId || '';
        authUrl = started.authUrl || '';
        if (started.status === 'succeeded') {
          await poll();
          return;
        }
        if (authUrl) {
          urlEl.value = authUrl;
          urlEl.hidden = false;
          copyBtn.disabled = false;
          statusEl.textContent = t("等待浏览器完成授权…");
        }
        pollTimer = setTimeout(poll, 1200);
      } catch (error) {
        if (closed) return;
        statusEl.textContent = '';
        errorEl.textContent = String(error?.message || error);
        errorEl.hidden = false;
        retryBtn.hidden = false;
      }
    }

    retryBtn.onclick = begin;
    dialog.showModal();
    void begin();
  }

  function manageModels(kind, target) {
    const isSub = kind === 'subscription';
    const currentView = snapshot ?? { linkedAccounts: [], connections: [] };
    const latestAccount = isSub ? (currentView.linkedAccounts ?? []).find(a => a.id === target.id) ?? target : null;
    let legacyAll = isSub && !Array.isArray(latestAccount?.models);
    const selected = new Set(isSub
      ? (Array.isArray(latestAccount?.models) ? latestAccount.models : [])
      : (currentView.connections ?? []).filter(c => c.providerId === target.id).map(c => c.model));
    let fetched = [];
    const manual = [];
    const subtitle = isSub ? (target.name || t("订阅不可用")) : [target.displayName || target.name, target.baseUrl].filter(Boolean).join(' · ');

    showEditor(t("管理模型"),
      `<p class="muted" style="overflow-wrap:anywhere">${escapeHTML(subtitle)}</p>
      <div class="actions">
        <button type="button" id="agy-fetch-models">${t("读取模型列表")}</button>
        <button type="button" id="agy-clear-models">${t("清空")}</button>
      </div>
      ${isSub ? '' : `<div class="actions" style="align-items:center">
        <input type="text" id="agy-manual-model" placeholder="${escapeHTML(t("手动输入模型 ID"))}" style="flex:1">
        <input type="number" id="agy-manual-context" value="128000" min="8000" max="10000000" title="${escapeHTML(t("上下文上限"))}" style="width:110px">
        <button type="button" id="agy-manual-add">${t("添加")}</button>
      </div>`}
      <input type="search" id="agy-model-search" placeholder="${escapeHTML(t("搜索模型"))}">
      <p class="muted" id="agy-model-summary"></p>
      <div id="agy-model-list" style="max-height:260px;overflow:auto;display:grid;gap:6px"></div>`,
      async () => {
        if (isSub) {
          render(await call('add', { subscriptionId: target.id, models: [...selected] }));
        } else {
          const contextTokens = Number(document.querySelector('#agy-manual-context')?.value || 128000);
          render(await call('add', { providerId: target.id, models: [...selected], contextTokens }));
        }
      });

    const fetchButton = document.querySelector('#agy-fetch-models');
    const clearButton = document.querySelector('#agy-clear-models');
    const searchInput = document.querySelector('#agy-model-search');
    const summaryEl = document.querySelector('#agy-model-summary');
    const listEl = document.querySelector('#agy-model-list');
    const manualInput = document.querySelector('#agy-manual-model');
    const manualAdd = document.querySelector('#agy-manual-add');

    function renderList() {
      if (!listEl?.isConnected) return;
      const query = (searchInput?.value || '').trim().toLowerCase();
      const all = [...new Set([...fetched, ...manual, ...selected])];
      const filtered = query ? all.filter(name => name.toLowerCase().includes(query)) : all;
      summaryEl.textContent = legacyAll && !fetched.length
        ? t("当前显示全部可用模型")
        : t("已添加 {0} 个模型", selected.size);
      if (!filtered.length) {
        listEl.innerHTML = `<p class="muted">${t("暂无可选模型，可点击“读取模型列表”或手动输入。")}</p>`;
        return;
      }
      listEl.innerHTML = filtered.map(name => `<label class="between" style="gap:8px;cursor:pointer">
        <span style="overflow-wrap:anywhere">${escapeHTML(name)}</span>
        <input type="checkbox" data-agy-model-toggle value="${escapeHTML(name)}" ${selected.has(name) ? 'checked' : ''}>
      </label>`).join('');
      listEl.querySelectorAll('[data-agy-model-toggle]').forEach(box => {
        box.onchange = () => {
          legacyAll = false;
          if (box.checked) selected.add(box.value);
          else selected.delete(box.value);
          summaryEl.textContent = t("已添加 {0} 个模型", selected.size);
        };
      });
    }

    searchInput.oninput = renderList;
    clearButton.onclick = () => {
      legacyAll = false;
      selected.clear();
      renderList();
    };
    if (manualAdd && manualInput) {
      manualAdd.onclick = () => {
        const name = manualInput.value.trim();
        if (!name) return;
        if (!manual.includes(name)) manual.push(name);
        selected.add(name);
        manualInput.value = '';
        renderList();
      };
    }
    fetchButton.onclick = async () => {
      fetchButton.disabled = true;
      summaryEl.textContent = t("正在读取…");
      try {
        const result = await call('inspect', isSub ? { subscriptionId: target.id } : { providerId: target.id });
        if (!listEl.isConnected) return;
        fetched = isSub ? (result.subscriptionModels ?? []) : (result.providerModels ?? []);
        if (legacyAll) {
          fetched.forEach(name => selected.add(name));
          legacyAll = false;
        }
        renderList();
      } catch (error) {
        if (!listEl.isConnected) return;
        notify(String(error), 'error');
        renderList();
      } finally {
        if (fetchButton.isConnected) fetchButton.disabled = false;
      }
    };
    renderList();
    fetchButton.click();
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
