// Local launcher only. Secret fields never come back from the engine.
window.AgyOrchestrator = (() => {
  const t = AieyesI18n.t;
  const contextLabel = tokens => t("{0} 上下文", tokens >= 1000 ? `${tokens / 1000}K` : tokens);
  const describe = c => [c.accountName || (c.subscriptionId ? t("订阅不可用") : ""), c.model, c.effort, c.baseUrl, c.wireApi, c.wireApi === "antigravity" ? null : contextLabel(c.contextTokens), c.id.slice(0, 8)].filter(Boolean).join(' · ');
  const call = (action, params) => api('agyOrchestrator.' + action, params);
  const isSiwcReady = a => a?.siwcStatus === 'connected' && a?.siwcSharing !== false;
  let snapshot;
  let siwcCleanup = null;

  function render(view) {
    if (!Array.isArray(view?.connections)) throw new Error('Invalid AGY configuration');
    // Mutation responses omit preflight; retain the most recent local inspection.
    const runtime = view.runtime ?? snapshot?.runtime;
    snapshot = { ...view, runtime };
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
        ? items.map(c => `<div class="between" style="padding-left:14px"><span style="overflow-wrap:anywhere">${escapeHTML(c.model)} · ${escapeHTML(contextLabel(c.contextTokens))}</span><button type="button" data-remove-model="${escapeHTML(c.id)}">${t("移除")}</button></div>`).join('')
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
    const launchCommand = command + ' --aieyes-picker';
    const windows = document.documentElement.dataset.platform === 'windows' || document.body.dataset.platform === 'windows';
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
      ${hasAny ? `<section class="agy-launcher">
        <strong>${t("启动方式")}</strong>
        <p>${t("需通过下方入口启动才会加载扩展模型（直接打开原版 Antigravity 不会生效；增删模型后请重启会话）")}</p>
        ${runtime ? `<div class="actions agy-runtime">
          <span data-ok="${runtime.agyOk}">${runtime.agyOk ? '✓ agy CLI' : t("✗ 未找到 agy")}</span>
          <span data-ok="${runtime.nodeOk}">${runtime.nodeOk ? '✓ Node.js 22+' : t("✗ 需 Node.js 22+")}</span>
        </div>` : ''}
        <div class="agy-command"><code tabindex="0">${escapeHTML(launchCommand)}</code><button type="button" data-picker aria-live="polite">${t("复制")}</button></div>
        ${windows ? `<p class="tiny muted">${t("请在 PowerShell 中运行此命令。")}</p>` : ''}
        <p class="tiny muted">${t("在 Antigravity 的模型菜单或 CLI 的 /model 中选择已添加的模型和推理强度。")}</p>
      </section>` : ''}`;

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
        confirmDestructive(t("移除订阅"),
          `${escapeHTML(account.name)}<p>${prompt}</p>`,
          async () => render(await call('remove', { subscriptionId: button.dataset.unlink })), t("确认移除"));
      };
    });

    panel.querySelectorAll('[data-remove-provider]').forEach(button => {
      button.onclick = () => {
        const provider = apiProviders.find(p => p.id === button.dataset.removeProvider);
        confirmDestructive(t("移除第三方"),
          `${escapeHTML(provider.displayName || provider.baseUrl)}<p>${t("同时移除该第三方接口下的所有已添加模型和凭据。")}</p>`,
          async () => render(await call('remove', { providerId: button.dataset.removeProvider })), t("确认移除"));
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
        confirmDestructive(t("移除"), escapeHTML(describe(item)),
          async () => render(await call('remove', { id: button.dataset.removeModel })), t("确认移除"));
      };
    });

    if (!hasAny) return;
    const copy = panel.querySelector('[data-picker]');
    let copiedTimer;
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(launchCommand);
        clearTimeout(copiedTimer);
        copy.textContent = t("✓ 已复制");
        copiedTimer = setTimeout(() => { copy.textContent = t("复制"); }, 2000);
      }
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
      <div class="agy-siwc-body">
        <p class="agy-info">${t("为何需要再次授权？此授权使用独立凭据（SIWC）直连官方接口，不会顶掉你在终端中的日常 Codex 登录。")}</p>
        <div class="muted" style="overflow-wrap:anywhere">${escapeHTML(account.name || t("订阅不可用"))}</div>
        <ol class="agy-siwc-steps">
          <li>${t("① 打开授权链接")}</li><li>${t("② 在浏览器确认共享")}</li><li>${t("③ 自动读取模型")}</li>
        </ol>
        <p id="agy-siwc-status" role="status">${t("正在生成授权链接…")}</p>
        <div class="agy-command" id="agy-siwc-link" hidden>
          <code id="agy-siwc-url" tabindex="0"></code>
          <button type="button" id="agy-siwc-expand" aria-expanded="false" aria-controls="agy-siwc-url">${t("展开")}</button>
        </div>
        <div class="actions">
          <button type="button" class="primary" id="agy-siwc-copy" disabled>${t("复制授权链接")}</button>
          <button type="button" id="agy-siwc-open" disabled>${t("用默认浏览器打开 ↗")}</button>
        </div>
        <p class="tiny muted">${t("如果使用多个浏览器配置，请复制链接，在已登录目标 ChatGPT 账号的窗口中打开。")}</p>
        <div id="agy-siwc-error" class="error" role="alert" hidden></div>
      </div>
      <div class="dialog-foot">
        <button type="button" id="agy-siwc-retry" hidden>${t("重试")}</button>
        <button type="button" id="agy-siwc-cancel">${t("取消")}</button>
      </div>`;
    document.body.appendChild(dialog);

    const statusEl = dialog.querySelector('#agy-siwc-status');
    const urlEl = dialog.querySelector('#agy-siwc-url');
    const linkEl = dialog.querySelector('#agy-siwc-link');
    const expandBtn = dialog.querySelector('#agy-siwc-expand');
    const openBtn = dialog.querySelector('#agy-siwc-open');
    function setStep(step) {
      dialog.querySelectorAll('.agy-siwc-steps li').forEach((item, i) => {
        if (i + 1 === step) item.setAttribute('aria-current', 'step');
        else item.removeAttribute('aria-current');
      });
    }
    function expand(value) {
      expandBtn.setAttribute('aria-expanded', String(value));
      expandBtn.textContent = value ? t("收起") : t("展开");
      urlEl.classList.toggle('expanded', value);
    }
    expandBtn.onclick = () => expand(expandBtn.getAttribute('aria-expanded') !== 'true');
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
    openBtn.onclick = async () => {
      const url = authUrl;
      if (!url) return;
      openBtn.disabled = true;
      try {
        // The core checks the HTTPS host against its OpenAI sign-in allowlist.
        await api('codexAuth.openUrl', { url });
        if (!closed && url === authUrl) setStep(2);
      } catch (error) {
        if (!closed && url === authUrl) notify(AieyesI18n.message(error.message ?? String(error)), 'error');
      } finally {
        if (!closed && url === authUrl) openBtn.disabled = copyBtn.disabled;
      }
    };
    copyBtn.onclick = async () => {
      if (!authUrl) return;
      try {
        await navigator.clipboard.writeText(authUrl);
        setStep(2);
        copyBtn.textContent = t("已复制");
        notify(t("已复制"));
      } catch {
        expand(true);
        urlEl.focus();
        window.getSelection()?.selectAllChildren(urlEl);
        notify(t("复制失败，请重试"), 'error');
      }
    };

    async function poll() {
      if (closed || !operationId) return;
      try {
        const res = await call('siwc.status', { operationId });
        if (closed) return;
        if (res.status === 'succeeded') {
          setStep(3);
          openBtn.disabled = copyBtn.disabled = true;
          statusEl.textContent = t("正在读取…");
          const refreshed = await call('inspect');
          if (closed) return;
          cleanup(false);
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
          openBtn.disabled = copyBtn.disabled = true;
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
      setStep(1);
      expand(false);
      urlEl.textContent = '';
      linkEl.hidden = true;
      openBtn.disabled = true;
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
          urlEl.textContent = authUrl;
          linkEl.hidden = false;
          openBtn.disabled = copyBtn.disabled = false;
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
    const autoSync = isSub && !Array.isArray(latestAccount?.models);
    let legacyAll = autoSync;
    const existing = new Map(currentView.connections.filter(c => c.providerId === target.id).map(c => [c.model, c.contextTokens]));
    const selected = new Set(isSub
      ? (Array.isArray(latestAccount?.models) ? latestAccount.models : [])
      : existing.keys());
    const initial = [...selected];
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
        <label for="agy-manual-context">${t("上下文上限 (Token)")}</label>
        <input type="number" id="agy-manual-context" name="contextTokens" value="128000" min="8000" max="10000000" required style="width:110px">
        <button type="button" id="agy-manual-add">${t("添加")}</button>
      </div><p class="tiny muted">${t("上下文上限仅应用于本次新增的模型。")}</p>`}
      <input type="search" id="agy-model-search" placeholder="${escapeHTML(t("搜索模型"))}">
      <p class="muted" id="agy-model-summary"></p>
      <p class="agent-config-warning" id="agy-model-warning" role="status" hidden></p>
      <div id="agy-model-list" style="max-height:260px;overflow:auto;display:grid;gap:6px"></div>`,
      async form => {
        // An absent subscription list means “all, including future models”. Never
        // turn inspection, searching, or a failed fetch into an explicit allowlist.
        if (legacyAll || (!autoSync && initial.length === selected.size && initial.every(name => selected.has(name)))) return;
        if (isSub) {
          render(await call('add', { subscriptionId: target.id, models: [...selected] }));
        } else {
          const contextTokens = Number(form.get('contextTokens'));
          render(await call('add', { providerId: target.id, models: [...selected], contextTokens }));
        }
      });

    editorExtraSnapshot = () => legacyAll ? null : [...selected].sort();
    const warning = document.querySelector('#agy-model-warning');
    const fetchButton = document.querySelector('#agy-fetch-models');
    const clearButton = document.querySelector('#agy-clear-models');
    const searchInput = document.querySelector('#agy-model-search');
    const summaryEl = document.querySelector('#agy-model-summary');
    const listEl = document.querySelector('#agy-model-list');
    const manualInput = document.querySelector('#agy-manual-model');
    const manualAdd = document.querySelector('#agy-manual-add');

    function updateSummary() {
      summaryEl.textContent = legacyAll ? t("当前显示全部可用模型") : t("已添加 {0} 个模型", selected.size);
      warning.hidden = !autoSync || legacyAll;
      if (!warning.hidden) warning.textContent = t("保存后将改为仅显示已勾选的 {0} 个模型，不再自动同步后续新增模型", selected.size);
    }
    function renderList() {
      if (!listEl?.isConnected) return;
      const query = (searchInput?.value || '').trim().toLowerCase();
      const all = [...new Set([...fetched, ...manual, ...initial, ...selected])];
      const filtered = query ? all.filter(name => name.toLowerCase().includes(query)) : all;
      updateSummary();
      if (!filtered.length) {
        listEl.innerHTML = `<p class="muted">${t("暂无可选模型，可点击“读取模型列表”或手动输入。")}</p>`;
        return;
      }
      listEl.innerHTML = filtered.map(name => `<label class="between" style="gap:8px;cursor:pointer">
        <span style="overflow-wrap:anywhere">${escapeHTML(name)}${existing.has(name) ? ` · ${escapeHTML(contextLabel(existing.get(name)))}` : ''}</span>
        <input type="checkbox" data-agy-model-toggle value="${escapeHTML(name)}" ${selected.has(name) ? 'checked' : ''}>
      </label>`).join('');
      listEl.querySelectorAll('[data-agy-model-toggle]').forEach(box => {
        box.onchange = () => {
          legacyAll = false;
          if (box.checked) selected.add(box.value);
          else selected.delete(box.value);
          updateSummary();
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
          selected.clear();
          fetched.forEach(name => selected.add(name));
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
