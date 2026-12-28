/* Retained host cards and viewport-sized device lists; shared by both windows. */
(() => {
  let root = null,frame = 0;
  const cards = new Map(),lists = new Set(),expansion = new Map();
  const template = document.createElement('template');
  function patch(target, html) {
    if (target._html === html) return;target._html = html;template.innerHTML = html;
    const sync = (a, b) => {
      if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) {a.replaceWith(b.cloneNode(true));return;}
      if (a.nodeType === Node.TEXT_NODE) {if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;return;}
      if (a.nodeType !== Node.ELEMENT_NODE) return;
      // The grid observer owns these attributes; a sample update may change text only and
      // therefore will not trigger its child-list or resize observers to restore them.
      if (a.matches('.balanced-grid') && b.matches('.balanced-grid')) {
        const columns = a.style.getPropertyValue('--balanced-columns');
        if (columns) b.style.setProperty('--balanced-columns', columns);
        if (a.hasAttribute('data-single-last')) b.dataset.singleLast = a.dataset.singleLast;
      }
      for (const attr of [...a.attributes]) if (!b.hasAttribute(attr.name)) a.removeAttribute(attr.name);
      for (const attr of b.attributes) if (a.getAttribute(attr.name) !== attr.value) a.setAttribute(attr.name, attr.value);
      children(a, b);
    };
    const children = (a, b) => {const old = [...a.childNodes],next = [...b.childNodes];for (let i = 0; i < Math.max(old.length, next.length); i++) {if (!next[i]) old[i].remove();else if (!old[i]) a.append(next[i].cloneNode(true));else sync(old[i], next[i]);}};
    children(target, template.content);
  }
  const visible = (el) => {const r = el.getBoundingClientRect();return r.bottom >= -200 && r.top <= innerHeight + 200;};
  function setView(value, paint = true) {
    state.serverView = value;try {localStorage.setItem('aieyes.server.view.v2.' + (PANEL ? 'panel' : 'detail'), value);} catch (_) {}
    if (paint) {savePanelView();render();document.querySelector(`[data-server-view="${CSS.escape(value)}"]`)?.focus({ preventScroll: true });}
  }
  function request() {if (!frame && !document.hidden) frame = requestAnimationFrame(() => {frame = 0;if (state.page === 'servers') render();else clear();});}
  function clear() {window.AieyesVramHover?.clear();vramBreakdowns.clear();for (const list of lists) list.dispose();cards.clear();root = null;}
  class DeviceList {
    constructor(element, key, host) {this.el = element;this.key = key;this.host = host;this.rows = [];this.heights = new Map();this.nodes = new Map();this.before = document.createElement('div');this.after = document.createElement('div');this.before.className = this.after.className = 'metric-spacer';element.replaceChildren(this.before, this.after);element.setAttribute('role', 'list');element.setAttribute('aria-label', AieyesI18n.t("{0}设备", groups[key]));this.observer = new ResizeObserver((entries) => {let changed = false;for (const entry of entries) {const id = entry.target.dataset.deviceID,h = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;if (h > 0 && Math.abs((this.heights.get(id) ?? this.estimate()) - h) > 1) {this.heights.set(id, h);changed = true;}}if (changed) request();});lists.add(this);}
    estimate() {return this.key === 'cpu' ? 60 : 72;}
    update(rows, host) {this.rows = rows;this.host = host;this.paint();}
    paint() {
      if (!this.el.isConnected) {this.dispose();return;}
      if (!this.el.closest('details')?.open) return;
      const top = this.el.getBoundingClientRect().top,low = -top - 200,high = innerHeight - top + 200,offsets = [0];
      for (const row of this.rows) offsets.push(offsets.at(-1) + (this.heights.get(row.id) ?? this.estimate()));
      let first = 0,last = this.rows.length;
      if (last > 80) {while (first < last && offsets[first + 1] < low) first++;last = first;while (last < this.rows.length && offsets[last] < high) last++;}
      const wanted = new Set(this.rows.slice(first, last).map((r) => r.id));
      for (const [id, node] of this.nodes) if (!wanted.has(id)) {this.observer.unobserve(node);node.remove();this.nodes.delete(id);}
      this.before.style.height = offsets[first] + 'px';this.after.style.height = offsets.at(-1) - offsets[last] + 'px';
      let anchor = this.before;
      for (let i = first; i < last; i++) {
        const row = this.rows[i];let node = this.nodes.get(row.id);
        if (!node) {node = document.createElement('div');node.className = 'metric-device';node.dataset.deviceID = row.id;node.setAttribute('role', 'listitem');this.nodes.set(row.id, node);this.observer.observe(node);}
        node.setAttribute('aria-posinset', String(i + 1));node.setAttribute('aria-setsize', String(this.rows.length));
        patch(node, serverGroupContent(this.key, [row], this.host));if (anchor.nextSibling !== node) anchor.after(node);anchor = node;
      }
      const ids = new Set(this.rows.map((r) => r.id));for (const id of this.heights.keys()) if (!ids.has(id)) this.heights.delete(id);
    }
    dispose() {this.observer.disconnect();lists.delete(this);this.nodes.clear();}
  }
  function foldedSummary(host, sample) {
    if (!sample) return '';
    const facts = [], alerts = [];
    const chip = (text, tone = 'warn') => alerts.push(`<span class="server-fold-alert" data-tone="${tone}">${escapeHTML(text)}</span>`);
    const devices = key => hostDevices(host, key, sample[key]);
    if (Number.isFinite(sample.load?.[0])) facts.push(AieyesI18n.t("负载 {0}", sample.load[0].toFixed(2)));
    if (hostShows(host, 'uptime') && Number.isFinite(sample.uptime) && sample.uptime >= 0) {
      const duration = sample.uptime >= 86400 ? AieyesI18n.t("{0} 天", Math.floor(sample.uptime / 86400)) : uptimeText(sample.uptime);
      facts.push(AieyesI18n.t("运行 {0}", duration));
    }
    // Match the same metrics and device filters as the expanded lists. Show one peak per group.
    if (hostShows(host, 'gpuThermals')) {
      const peak = devices('gpu').reduce((max, gpu) => Number.isFinite(gpu.temperature) ? Math.max(max, gpu.temperature) : max, 0);
      if (peak >= 85) chip(`GPU ${peak}°C`, 'danger');
    }
    if (hostShows(host, 'swap') && (host.metrics ?? Object.keys(groups)).includes('memory') && sample.memory) {
      const {swapTotal, swapFree} = sample.memory;
      const swap = capacityPercent(usedCapacity(swapTotal, swapFree), swapTotal);
      if (swap >= 80) chip(`Swap ${Math.round(swap)}%`);
    }
    if (hostShows(host, 'inodes')) {
      const peak = devices('filesystems').reduce((max, fs) => Math.max(max, capacityPercent(usedCapacity(fs.inodes, fs.inodesFree), fs.inodes) ?? 0), 0);
      if (peak >= 90) chip(`inode ${Math.round(peak)}%`, 'danger');
    }
    if (hostShows(host, 'networkErrors')) {
      const positive = n => Number.isFinite(n) && n > 0 ? n : 0;
      const drops = devices('network').reduce((sum, net) => sum + positive(net.rxDrops) + positive(net.txDrops), 0);
      if (drops) chip(AieyesI18n.t("丢包 {0}", compact(drops)));
    }
    return `<span class="server-fold-facts">${escapeHTML(facts.join(' · '))}${alerts.join('')}</span>`;
  }
  function paintCard(card, host, result) {
    const {theme, chartPalette, chartContrast} = document.documentElement.dataset;
    const signature = JSON.stringify([theme, chartPalette, chartContrast, window.AieyesI18n?.language, host, result?.sampleSession && result?.sampleVersion != null ? [result.sampleSession, result.sampleVersion] : result, window.AieyesHostTrend?.revision ?? 0]);if (card.signature === signature) return;
    card.signature = signature;
    const sample = result?.sample;
    // Status is text under the name (with the sample age or failure reason); refreshing is its own button.
    const addresses = (sample?.addresses ?? []).filter((a) => a && typeof a.address === 'string');
    const addressHTML = addresses.length ? `<div class="server-addresses" role="list" aria-label="${AieyesI18n.t("网络地址")}">${addresses.map((a) => `<button type="button" role="listitem" class="address-chip" data-copy-address="${escapeHTML(a.address)}" data-family="${a.family === 'ipv6' ? 'ipv6' : 'ipv4'}" title="${escapeHTML(AieyesI18n.t("{0} · {1} · 点击复制", a.interface || '—', a.family === 'ipv6' ? 'IPv6' : 'IPv4'))}"><span class="address-family" aria-hidden="true">${a.family === 'ipv6' ? 'v6' : 'v4'}</span>${escapeHTML(a.address)}${uiIcon('copy')}</button>`).join('')}</div>` : '';
    const name = escapeHTML(host.name || host.target);
    patch(card.heading, `<div class="server-identity"><h2 style="margin:0">${name}</h2><div class="sub"><span class="server-target">${escapeHTML(host.target)}</span><span class="host-status" data-host-status="${escapeHTML(host.id)}"><i aria-hidden="true"></i><span data-host-status-label></span></span></div>${addressHTML}</div><div class="server-card-actions"><button type="button" class="host-reason" data-host-reason="${escapeHTML(host.id)}" hidden>${AieyesI18n.t("查看原因")}</button><button type="button" data-host-settings="${escapeHTML(host.id)}" aria-label="${AieyesI18n.t("{0}的监控设置", name)}">${AieyesI18n.t("监控设置")}</button><button type="button" class="host-refresh" data-host-refresh="${escapeHTML(host.id)}" aria-label="${AieyesI18n.t("立即采样这台主机")}" title="${AieyesI18n.t("立即采样这台主机")}">${uiIcon('refresh')}${PANEL ? '' : `<span>${AieyesI18n.t("刷新此机")}</span>`}</button></div>`);
    // A host without any reading is one row: name, status/refresh and settings; errors stay expandable below.
    card.el.toggleAttribute('data-compact', !sample);
    if (!sample) vramBreakdowns.delete(host.id);
    patch(card.summary, sample ? serverSummary(host, sample) : '');
    patch(card.disclosure.querySelector('summary'), `<span>${AieyesI18n.t("设备明细")}</span>${foldedSummary(host, sample)}`);
    window.AieyesVramHover?.sync();
    patch(card.health, `${result?.error ? `<div class="server-feedback-summary">${AieyesUI.errorHTML(result.error, AieyesI18n.t("服务器连接失败"))}</div>` : ''}${Object.keys(sample?.errors ?? {}).filter((k) => (host.metrics ?? Object.keys(groups)).includes(k)).map((k) => `<p class="server-feedback-summary">${AieyesI18n.t("{0} · 采集失败", escapeHTML(groups[k] ?? k))}</p>`).join('')}`);
    if (!card.disclosure.open) return;
    const enabled = (host.metrics ?? Object.keys(groups)).filter((key) => sample?.[key]);
    for (const [key, group] of card.groups) if (!enabled.includes(key)) {group.list?.dispose();group.el.remove();card.groups.delete(key);}
    for (const key of enabled) {
      let group = card.groups.get(key);
      if (!group) {const el = document.createElement('details');el.className = 'metric-section';el.dataset.metric = host.id + ':' + key;el.innerHTML = `<summary>${AieyesI18n.t("{0}明细", groups[key])}</summary><div class="metric-detail"></div>`;card.details.append(el);group = { el, content: el.lastElementChild };card.groups.set(key, group);el.open = expansion.get('group:' + host.id + ':' + key) ?? false;el.addEventListener('toggle', () => {expansion.set('group:' + host.id + ':' + key, el.open);card.signature = null;if (!el.open) {group.list?.dispose();group.list = null;group.content.replaceChildren();}request();});}
      if (!group.el.open) continue;
      if (key === 'memory') patch(group.content, serverGroupContent(key, sample[key], host));else
      {group.list ??= new DeviceList(group.content, key, host);group.list.update(hostDevices(host, key, sample[key]).filter((row) => key !== 'cpu' || row.id !== 'cpu' || (host.details ?? []).includes('cpuTimes')), host);}
    }
    patch(card.feedback, `${sample ? `<div class="tiny muted">${AieyesI18n.t("负载 {0}", (sample.load ?? []).map((n) => n.toFixed(2)).join(' / '))}</div>` : ''}${Object.keys(sample?.errors ?? {}).filter((k) => (host.metrics ?? Object.keys(groups)).includes(k)).map((k) => `<div class="error">${AieyesI18n.t("{0} · 采集失败", groups[k] ?? escapeHTML(k))}</div>`).join('')}${result?.error ? `<div class="error">${escapeHTML(AieyesI18n.message(result.error))}</div>` : ''}`);
  }
  function render() {
    const content = document.querySelector('#content');if (!content) return;
    if (!root?.isConnected) {clear();root = document.createElement('div');root.className = 'server-list';content.replaceChildren(root);// Count and filter on the left, actions on the right; the panel keeps adding in its "more" menu and
      // refreshing in its header, so its toolbar only filters.
      const head = document.createElement('div');head.className = 'section-head server-toolbar';head.innerHTML = `<div class="server-toolbar-start"><span class="muted" data-server-count></span></div>${PANEL ? '' : `<div class="server-toolbar-end"><button type="button" id="add-server" class="tinted">${AieyesI18n.t("添加 SSH 主机")}</button><button id="sample" title="${AieyesI18n.t("刷新当前筛选中已启用的主机")}" aria-label="${AieyesI18n.t("刷新当前筛选中已启用的主机")}">${AieyesI18n.t("刷新当前主机")}</button></div>`}`;content.prepend(head);const tabs = document.createElement('div');tabs.className = 'agent-selector server-selector';tabs.setAttribute('role', 'group');tabs.setAttribute('aria-label', AieyesI18n.t("选择服务器"));tabs.dataset.serverSelector = '';content.prepend(tabs);tabs.setAttribute('aria-label', AieyesI18n.t("服务器筛选"));tabs.onclick = (event) => {const button = event.target.closest('[data-server-view]');if (button) setView(button.dataset.serverView);};if (!PANEL) {head.querySelector('#add-server').onclick = () => openSettings({ category: 'hosts', section: 'add-host' });head.querySelector('#sample').onclick = () => userRefresh('hosts');}}
    const snapshot = serverViewSnapshot(), { hosts, samples, view, issues, paused, selected } = snapshot;
    for (const key of expansion.keys()) if (!hosts.some((h) => key === 'host:' + h.id || key.startsWith('group:' + h.id + ':'))) expansion.delete(key);
    if (state.settings && view !== state.serverView) setView(view, false);
    const tabs = document.querySelector('[data-server-selector]');
    const choice = (id, label, count = null, title = label) => `<button type="button" data-server-view="${escapeHTML(id)}" aria-pressed="${view === id}" tabindex="${view === id ? 0 : -1}" title="${escapeHTML(title)}">${escapeHTML(label)}${count == null ? '' : `<span class="count" aria-label="${escapeHTML(AieyesI18n.t("{0} 台", count))}">${count}</span>`}</button>`;
    patch(tabs, `<div class="tab-scroller">${choice('all', AieyesI18n.t("全部"))}${choice('errors', AieyesI18n.t("异常"), issues)}${choice('paused', AieyesI18n.t("已暂停"), paused)}${hosts.length ? '<span class="server-view-divider" aria-hidden="true"></span>' : ''}${hosts.map((h) => choice(h.id, h.name || h.target)).join('')}</div>`);
    const ids = new Set(selected.map((h) => h.id));
    patch(document.querySelector('[data-server-count]'), (view === 'all' ? AieyesI18n.t("共 {0} 台主机", hosts.length) : AieyesI18n.t("显示 {0} 台，共 {1} 台", selected.length, hosts.length)) + ' ' + refreshIndicator('hosts'));
    for (const [id, card] of cards) if (!ids.has(id)) {for (const g of card.groups.values()) g.list?.dispose();card.el.remove();cards.delete(id);vramBreakdowns.delete(id);window.AieyesVramHover?.sync();}
    let previous = null;
    for (const host of selected) {
      let card = cards.get(host.id);
      // The heading, actions and overview stay visible; only the per-metric details collapse, so no
      // control is nested inside the summary, even when it contains alert chips.
      if (!card) {const el = document.createElement('section');el.className = 'card server-card';el.innerHTML = `<div class="server-summary"><div class="between server-heading"></div><div data-server-summary></div><div data-server-health></div></div><details class="server-more" data-agent-detail="host:${escapeHTML(host.id)}"><summary></summary><div data-server-details></div><div data-server-feedback></div></details>`;const disclosure = el.querySelector('.server-more');card = { el, disclosure, heading: el.querySelector('.server-heading'), summary: el.querySelector('[data-server-summary]'), health: el.querySelector('[data-server-health]'), details: el.querySelector('[data-server-details]'), feedback: el.querySelector('[data-server-feedback]'), groups: new Map() };cards.set(host.id, card);disclosure.open = expansion.get('host:' + host.id) ?? disclosureOpen('host:' + host.id, false);disclosure.addEventListener('toggle', () => {expansion.set('host:' + host.id, disclosure.open);try {localStorage.setItem('aieyes.disclosure.v3.' + (PANEL ? 'panel.' : 'detail.') + 'host:' + host.id, String(disclosure.open));} catch (_) {};card.signature = null;if (!disclosure.open) {for (const g of card.groups.values()) g.list?.dispose();card.groups.clear();card.details.replaceChildren();card.feedback.replaceChildren();}request();});}
      if (previous ? previous.nextSibling !== card.el : root.firstChild !== card.el) {if (previous) previous.after(card.el);else root.prepend(card.el);}previous = card.el;
      if (visible(card.el) || !card.signature) paintCard(card, host, samples.get(host.id));
    }
    let empty = root.querySelector('.empty');
    if (selected.length) empty?.remove();else
    {
      if (!empty) {empty = document.createElement('div');empty.className = 'card empty';root.append(empty);}
      const filtered = hosts.length > 0;
      patch(empty, AieyesUI.emptyStateHTML(filtered ? { icon: 'computer', title: AieyesI18n.t("当前筛选没有匹配的服务器"), action: `<button type="button" id="clear-server-filter">${AieyesI18n.t("清除筛选")}</button>`, compact: PANEL } : { icon: 'computer', title: AieyesI18n.t("尚未添加服务器"), action: `<button id="add-first-host" class="primary">${AieyesI18n.t("添加服务器")}</button>`, compact: PANEL }));
      if (filtered) empty.querySelector('#clear-server-filter').onclick = () => setView('all');else
      bindSetup();
    }
    for (const list of lists) list.paint();updateHostStatuses(snapshot);
  }
  document.addEventListener('click', (event) => {const button = event.target.closest('[data-host-settings]');if (button) {event.preventDefault();event.stopPropagation();void openSettings({ category: 'hosts', hostId: button.dataset.hostSettings });}});
  document.addEventListener('click', async (event) => {
    const chip = event.target.closest('[data-copy-address]');
    if (chip) {try {await navigator.clipboard.writeText(chip.dataset.copyAddress);notify(AieyesI18n.t("已复制 {0}", chip.dataset.copyAddress));} catch (_) {notify(AieyesI18n.t("复制失败"), 'error');}return;}
    // "See why" opens the card's error details in place.
    const reason = event.target.closest('[data-host-reason]');
    if (reason) {const card = reason.closest('.server-card'),details = card?.querySelector('[data-server-health] .error-details') ?? card?.querySelector('.server-more');if (details) {details.open = true;details.scrollIntoView({ block: 'nearest' });details.querySelector('summary')?.focus({ preventScroll: true });}}
  });
  window.addEventListener('aieyes:appearance', request);
  window.addEventListener('aieyes:language', request);
  document.addEventListener('scroll', request, { capture: true, passive: true });window.addEventListener('resize', request);
  document.addEventListener('visibilitychange', () => {if (!document.hidden) request();});
  new MutationObserver(() => {if (root && !root.isConnected) clear();}).observe(document.body, { childList: true, subtree: true });
  window.AieyesServers = { render, request };
})();
