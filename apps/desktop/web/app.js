const historicalAccounts = () => [...(state.settings?.accounts ?? []), ...(state.settings?.deletedAccounts ?? [])];
const filterAccounts = () => [...(state.settings?.accounts ?? []), ...(state.settings?.historyShowDeletedAccounts ? state.settings?.deletedAccounts ?? [] : [])];
const $ = (s) => document.querySelector(s);
document.querySelectorAll('[data-ui-icon]').forEach((element) => element.innerHTML = uiIcon(element.dataset.uiIcon));
/* The floating window expands into a compact panel that mirrors the macOS menu bar
   popover; the same renderers feed both surfaces. */
const PANEL = Boolean(document.querySelector('#panel'));
const escapeHTML = (value) => window.AieyesUI.escapeHTML(value);
const compact = (n) => n >= 999995000 ? (n / 1e9).toFixed(2) + 'B' : n >= 999950 ? (n / 1e6).toFixed(2) + 'M' : n >= 999.5 ? (n / 1e3).toFixed(1) + 'K' : Math.round(n || 0).toString();
const moneyFormats = new Map();
const money = (n) => {const locale = AieyesI18n.locale;if (!moneyFormats.has(locale)) moneyFormats.set(locale, new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }));return moneyFormats.get(locale).format(n || 0);};
function helpHTML(title, text) {
  return `<button type="button" class="help-note" data-help-title="${escapeHTML(title)}" data-help-text="${escapeHTML(text)}" aria-label="${escapeHTML(title)}" aria-expanded="false" aria-controls="context-help">${uiIcon('info')}</button>`;
}
let helpOpener = null;
function closeHelp(restore = false) {
  const pop = document.querySelector('#context-help');
  if (pop?.matches(':popover-open')) pop.hidePopover();
  helpOpener?.setAttribute('aria-expanded', 'false');
  if (restore && helpOpener?.isConnected) helpOpener.focus({ preventScroll: true });
  helpOpener = null;
}
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-help-text]');if (!button) return;
  if (helpOpener === button) {closeHelp();return;}
  closeHelp();helpOpener = button;
  let pop = document.querySelector('#context-help');
  if (!pop) {
    pop = document.createElement('div');pop.id = 'context-help';pop.setAttribute('popover', 'auto');pop.setAttribute('role', 'dialog');pop.setAttribute('aria-labelledby', 'context-help-title');
    pop.addEventListener('toggle', () => {if (!pop.matches(':popover-open')) {helpOpener?.setAttribute('aria-expanded', 'false');helpOpener = null;}});
    document.body.append(pop);
  }
  const host = button.closest('dialog') ?? document.body;if (pop.parentElement !== host) host.append(pop);
  pop.innerHTML = `<strong id="context-help-title">${escapeHTML(button.dataset.helpTitle)}</strong><p>${escapeHTML(button.dataset.helpText)}</p><button type="button" data-help-close>${AieyesI18n.t("关闭")}</button>`;
  pop.querySelector('[data-help-close]').onclick = () => closeHelp(true);
  button.setAttribute('aria-expanded', 'true');pop.showPopover();
  const box = button.getBoundingClientRect();pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, box.left)) + 'px';
  pop.style.top = Math.max(8, Math.min(innerHeight - pop.offsetHeight - 8, box.bottom + 6)) + 'px';
  pop.querySelector('button').focus({ preventScroll: true });
});
document.addEventListener('keydown', (event) => {if (event.key === 'Escape' && helpOpener) {event.preventDefault();event.stopImmediatePropagation();closeHelp(true);}}, true);
function creditAmount(value) {
  if (value == null || String(value).trim() === '') return '—';
  const match = String(value).trim().match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) return '—';
  const exponent = Number(match[4] || 0),fraction = match[3] || '';
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return '—';
  let digits = BigInt(match[2] + fraction),shift = 2 + exponent - fraction.length;
  if (shift >= 0) digits *= 10n ** BigInt(shift);else
  {const divisor = 10n ** BigInt(-shift);digits = (digits + divisor / 2n) / divisor;}
  const text = digits.toString().padStart(3, '0');
  return (match[1] === '-' && digits !== 0n ? '-' : '') + text.slice(0, -2) + '.' + text.slice(-2);
}
function creditValue(record) {
  if (!record) return '';
  if (record.status === 'pending') return AieyesI18n.t("待确认");
  return Number.isFinite(record.valuePer1000) ? '1000 credit ≈ ' + money(record.valuePer1000) + ' USD' : AieyesUI.estimateIssue(record);
}
const pct = (n) => n == null ? '—' : n.toFixed(1) + '%';
const bytes = (n) => {if (!Number.isFinite(n) || n < 0) return '—';let i = 0;while (n >= 1024 && i < 4) {n /= 1024;i++;}return n.toFixed(i ? 1 : 0) + [' B', ' KiB', ' MiB', ' GiB', ' TiB'][i];};
const speed = (n) => n == null ? '—' : bytes(n) + '/s';
const date = (n) => n ? new Date(n * 1000).toLocaleString(AieyesI18n.locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...AieyesI18n.clock }) : '—';
const providers = window.AieyesContract.providers;
function providerMark(provider) {
  const icon = window.AieyesContract.providerIcons[provider],name = escapeHTML(providers[provider] ?? provider);
  return `<span class="provider-mark${icon ? icon.monochrome ? ' provider-monochrome' : '' : ' provider-fallback'}" data-provider="${escapeHTML(provider)}"${icon?.monochrome ? ` style="--provider-mask:url(provider-${escapeHTML(icon.asset)}.png)"` : ''} title="${name}" aria-label="${name}">${icon ? `<img src="provider-${icon.asset}.png" class="${icon.darkAsset ? 'provider-light' : ''}" alt="" width="36" height="36">${icon.darkAsset ? `<img src="provider-${icon.darkAsset}.png" class="provider-dark" alt="" width="36" height="36">` : ''}` : uiIcon('terminal')}</span>`;
}
function providerIdentity(provider) {return `<span class="provider-identity">${providerMark(provider)}<span>${escapeHTML(providers[provider] ?? provider)}</span></span>`;}
function subscriptionRemaining(expiresAt) {const seconds = Number(expiresAt) - Date.now() / 1000;if (!(seconds > 0)) return '';return `<span class="subscription-remaining" title="${escapeHTML(AieyesI18n.t("订阅到期 {0}", date(expiresAt)))}">${Math.ceil(seconds / 86400)}d</span>`;}
function subscriptionBadge(plan) {const label = AieyesUI.subscription(plan);return label ? `<span class="subscription-badge" title="${escapeHTML(plan)}" aria-label="${AieyesI18n.t("订阅 {0}", escapeHTML(label))}">${escapeHTML(label)}</span>` : '';}
// Keep category slots across filtering and appearance changes. Probe collisions
// until a preset is full; larger category sets reuse colors with named legends.
const modelSlots = new Map(),modelUsedSlots = new Map();
function chartColors(preset = document.documentElement.dataset.chartPalette, contrast = document.documentElement.dataset.chartContrast, theme = document.documentElement.dataset.theme) {
  return (window.AieyesChartPalettes.find((p) => p.id === preset) ?? window.AieyesChartPalettes[0]).variants[(theme === 'dark' ? 'dark' : 'light') + '-' + (contrast === 'low' ? 'low' : 'high')].map((c) => '#' + c);
}
function categoryColor(name, preset, slotMap, usedMap) {
  const colors = chartColors(preset);
  if (!slotMap.has(preset)) {slotMap.set(preset, new Map());usedMap.set(preset, new Set());}
  const slots = slotMap.get(preset),used = usedMap.get(preset);
  if (!slots.has(name)) {
    let hash = 2166136261;for (const c of new TextEncoder().encode(name)) hash = Math.imul(hash ^ c, 16777619) >>> 0;
    let slot = hash % colors.length;
    for (let attempt = 0; attempt < colors.length && used.has(slot); attempt++) slot = (slot + 1) % colors.length;
    slots.set(name, slot);used.add(slot);
  }
  return colors[slots.get(name)];
}
const color = (name, preset = document.documentElement.dataset.chartPalette || 'classic') => categoryColor(name, preset, modelSlots, modelUsedSlots);
// Keep user assignments independent of the analysis charts.
const gpuUserSlots = new Map(),gpuUserUsedSlots = new Map();
function gpuUserColor(name, preset = document.documentElement.dataset.chartPalette || 'classic') {
  return categoryColor(name, preset, gpuUserSlots, gpuUserUsedSlots);
}
function registerGpuUsers(names) {
  for (const name of [...new Set(names)].sort()) gpuUserColor(name);
}
function chartPalettePreview() {
  const form = $('#general-form');if (!form) return '';
  const preset = form.elements.namedItem('appearanceChartPalette')?.value ?? 'classic',contrast = form.elements.namedItem('appearanceChartContrast')?.value ?? 'high';
  return ['light', 'dark'].map((theme) => `<div class="chart-palette-sample" data-preview-theme="${theme}" role="img" aria-label="${AieyesI18n.t("{0}背景柱形图配色预览", theme === 'dark' ? AieyesI18n.t("深色") : AieyesI18n.t("浅色"))}"><span>${theme === 'dark' ? AieyesI18n.t("深色") : AieyesI18n.t("浅色")}</span><div class="chart-palette-bars">${chartColors(preset, contrast, theme).map((c, i) => `<i style="background:${c};height:${[54, 82, 66, 94, 44, 74, 60, 88, 50, 70][i]}%"></i>`).join('')}</div></div>`).join('');
}
function updateChartPalettePreview() {const preview = $('#chart-palette-preview');if (preview) preview.innerHTML = chartPalettePreview();}


let groups = { cpu: 'CPU', memory: AieyesI18n.t("内存"), gpu: 'GPU', filesystems: AieyesI18n.t("文件系统"), disk: AieyesI18n.t("磁盘 I/O"), network: AieyesI18n.t("网络") };window.addEventListener("aieyes:language", () => {groups = { cpu: 'CPU', memory: AieyesI18n.t("内存"), gpu: 'GPU', filesystems: AieyesI18n.t("文件系统"), disk: AieyesI18n.t("磁盘 I/O"), network: AieyesI18n.t("网络") };});
let detailOptions = { uptime: AieyesI18n.t("连续运行时间"), cpuTimes: AieyesI18n.t("CPU 时间分布"), memoryCache: AieyesI18n.t("内存缓存 / Buffer"), swap: 'Swap', fsAvailable: AieyesI18n.t("文件系统可用空间"), fsType: AieyesI18n.t("文件系统类型 / 设备"), inodes: 'inode', diskIops: AieyesI18n.t("磁盘 IOPS"), diskBusy: AieyesI18n.t("磁盘忙碌率"), networkTotals: AieyesI18n.t("累计流量"), networkErrors: AieyesI18n.t("网络错误 / 丢包"), gpuMemory: AieyesI18n.t("GPU 显存"), gpuThermals: AieyesI18n.t("GPU 温度 / 功耗") };window.addEventListener("aieyes:language", () => {detailOptions = { uptime: AieyesI18n.t("连续运行时间"), cpuTimes: AieyesI18n.t("CPU 时间分布"), memoryCache: AieyesI18n.t("内存缓存 / Buffer"), swap: 'Swap', fsAvailable: AieyesI18n.t("文件系统可用空间"), fsType: AieyesI18n.t("文件系统类型 / 设备"), inodes: 'inode', diskIops: AieyesI18n.t("磁盘 IOPS"), diskBusy: AieyesI18n.t("磁盘忙碌率"), networkTotals: AieyesI18n.t("累计流量"), networkErrors: AieyesI18n.t("网络错误 / 丢包"), gpuMemory: AieyesI18n.t("GPU 显存"), gpuThermals: AieyesI18n.t("GPU 温度 / 功耗") };});
function configuredHosts(settings = state.settings) {return [...(settings?.localMonitor ? [{ id: 'local', name: AieyesI18n.t("本机"), target: AieyesI18n.t("本机"), ...settings.localMonitor }] : []), ...(settings?.hosts ?? [])];}
function monitoredHosts(settings = state.settings) {return configuredHosts(settings).map((host) => ({ ...host, enabled: host.id === 'local' ? host.enabled !== false : host.monitoringEnabled !== false }));}
function refreshIndicator(key) {return `<button type="button" class="heading-refresh" data-refresh-status="${key}" aria-haspopup="dialog" aria-expanded="false" aria-controls="refresh-status-popover" aria-label="${AieyesI18n.t("{0}状态", refreshLabels[key])}" title="${AieyesI18n.t("{0}状态", refreshLabels[key])}"><span class="heading-status-mark" aria-hidden="true"></span><span class="heading-status-text"></span></button>`;}
// Coarse relative time for status text; the activity timer refreshes it every 30 s.
function relativeTime(stamp, now = Date.now()) {
  const seconds = Math.max(0, (now - stamp) / 1000);
  if (seconds < 60) return AieyesI18n.t("刚刚");
  if (seconds < 3600) return AieyesI18n.t("{0} 分钟前", Math.floor(seconds / 60));
  if (seconds < 6 * 3600) return AieyesI18n.t("{0} 小时前", Math.floor(seconds / 3600));
  return timeLabel(stamp);
}
// Runs every monitoring cycle: only changed values are written, so idle cycles cause no DOM mutations.
// Which refresh kinds were busy at the last update, so a finished refresh is noticed once.
const refreshBusy = new Map();
// The age shown beside a heading is the data's own age. A window that has not run a refresh itself (the
// panel, or right after launch) reads it from the readings it shows instead of claiming "not refreshed".
function refreshStamp(key, r) {
  if (r.success) return r.success;
  const newest = (values) => Math.max(0, ...values.filter(Number.isFinite)) * 1000;
  if (key === 'scan') return (AieyesUI.freshness(state.settings, state.dashboard).timestamp || 0) * 1000;
  if (key === 'quotas') return newest((state.dashboard?.quotas ?? []).map((q) => q.updatedAt));
  if (key === 'hosts') return newest((state.hosts ?? []).map((h) => h.sample?.timestamp));
  return 0;
}
function updateHeadingIndicators() {
  updateHealthStatus();
  const set = (el, name, value) => {if (el.dataset[name] !== value) el.dataset[name] = value;};
  const finished = new Set();
  for (const el of document.querySelectorAll('[data-refresh-status]')) {
    const r = state.refreshState[el.dataset.refreshStatus] ?? {},stamp = refreshStamp(el.dataset.refreshStatus, r);
    set(el, 'busy', String(Boolean(r.busy || el.dataset.refreshStatus === 'scan' && state.dashboardPending)));
    set(el, 'error', String(Boolean(r.error || el.dataset.refreshStatus === 'scan' && state.dashboardError)));
    if (refreshBusy.get(el.dataset.refreshStatus) && el.dataset.busy !== 'true' && el.dataset.error !== 'true') finished.add(el);
    const label = AieyesI18n.t("{0}状态 · {1}；点击查看详情", refreshLabels[el.dataset.refreshStatus] ?? AieyesI18n.t("刷新"), el.dataset.busy === 'true' ? AieyesI18n.t("进行中") : el.dataset.error === 'true' ? AieyesI18n.t("部分失败") : stamp ? AieyesI18n.t("已更新 · {0}", timeLabel(stamp)) : AieyesI18n.t("尚未刷新"));
    if (el.getAttribute('aria-label') !== label) {el.title = label;el.setAttribute('aria-label', label);}
    // Status reads as text: a dot and a relative time, a spinning mark while busy, the warning triangle on problems.
    set(el, 'never', String(!stamp && el.dataset.busy !== 'true' && el.dataset.error !== 'true'));
    const icon = el.dataset.error === 'true' ? 'warning' : el.dataset.busy === 'true' ? 'refresh' : '';if (el.dataset.icon !== icon) {el.dataset.icon = icon;el.firstElementChild.innerHTML = icon ? uiIcon(icon) : '';}
    const text = el.dataset.busy === 'true' ? AieyesI18n.t("正在刷新…") : el.dataset.error === 'true' ? AieyesI18n.t("部分失败") : stamp ? relativeTime(stamp) : AieyesI18n.t("尚未刷新");
    const slot = el.lastElementChild;if (slot.textContent !== text) slot.textContent = text;
  }
  for (const el of document.querySelectorAll('[data-refresh-status]')) refreshBusy.set(el.dataset.refreshStatus, el.dataset.busy === 'true');
  // Only the status dot settles; turning the whole button would turn its text.
  for (const el of finished) window.AieyesMotion?.settle(el.querySelector('.heading-status-mark') ?? el);
}
function openRefreshStatus(key) {
  let pop = document.querySelector('#refresh-status-popover');if (!pop) {pop = document.createElement('div');pop.id = 'refresh-status-popover';pop.setAttribute('popover', 'auto');pop.setAttribute('role', 'dialog');pop.setAttribute('aria-labelledby', 'refresh-status-title');pop.tabIndex = -1;pop.addEventListener('toggle', () => {if (!pop.matches(':popover-open')) {pop.replaceChildren();document.querySelectorAll('[data-refresh-status][aria-expanded=true]').forEach((b) => b.setAttribute('aria-expanded', 'false'));}});document.body.append(pop);}
  // A re-render while open (new failures, a dismissed row) keeps focus on the same row's action.
  const wasOpen = pop.matches(':popover-open'),active = pop.contains(document.activeElement) ? document.activeElement : null;
  const restore = active?.dataset.statusRetry != null ? `[data-status-retry="${active.dataset.statusRetry}"]` : active?.dataset.statusDismiss != null ? `[data-status-dismiss="${active.dataset.statusDismiss}"]` : null;
  pop.dataset.key = key;
  const keys = key === 'scan' ? ['scan', 'prices'] : [key],rows = keys.flatMap((k) => (state.refreshState[k]?.failures ?? []).filter((r) => !r.dismissed).map((r) => ({ ...r, key: k, failure: r })));
  pop.innerHTML = '<strong id="refresh-status-title">' + escapeHTML(refreshLabels[key]) + '</strong>' + (rows.length ? rows.map((r, i) => '<div class="error-row"><p>' + escapeHTML(AieyesI18n.message((r.name || r.id || r.accountId || AieyesI18n.t("数据源")) + ' · ' + r.error)) + '</p><button data-status-retry="' + i + `">${AieyesI18n.t("重试")}</button><button data-status-dismiss="` + i + `">${AieyesI18n.t("关闭")}</button></div>`).join('') : '<p>' + escapeHTML(AieyesI18n.message(state.refreshState[key]?.busy ? AieyesI18n.t("正在刷新…") : keys.some((k) => state.refreshState[k]?.error) ? AieyesI18n.t("本次错误提示已关闭") : state.refreshState[key]?.success ? AieyesI18n.t("上次成功：{0}", timeLabel(state.refreshState[key].success)) : AieyesI18n.t("尚未刷新"))) + '</p>');
  pop.querySelectorAll('[data-status-dismiss]').forEach((b) => b.onclick = () => {rows[Number(b.dataset.statusDismiss)].failure.dismissed = true;updateActivity();openRefreshStatus(key);});
  pop.querySelectorAll('[data-status-retry]').forEach((b) => b.onclick = () => {const r = rows[Number(b.dataset.statusRetry)];pop.hidePopover();userRefresh(r.key, r.key === 'quotas' ? r.accountId : r.id);});pop.showPopover();if (key === 'scan') {renderQueryStatus();const query = $('#query-status');pop.append(query);query.hidden = !state.dashboardPending && !state.dashboardError;}
  if (!wasOpen || active) ((restore && pop.querySelector(restore)) ?? pop.querySelector('button') ?? pop).focus({ preventScroll: true });
}
document.addEventListener('click', (event) => {const button = event.target.closest('[data-refresh-status]');if (button) {openRefreshStatus(button.dataset.refreshStatus);button.setAttribute('aria-expanded', 'true');}});
document.addEventListener('keydown', (event) => {const pop = document.querySelector('#refresh-status-popover');if (event.key === 'Escape' && pop?.matches(':popover-open')) {event.preventDefault();event.stopImmediatePropagation();pop.hidePopover();document.querySelector('[data-refresh-status="' + pop.dataset.key + '"]')?.focus({ preventScroll: true });}}, true);
const state = { page: 'agent', settingsTab: 'integrations', settingsAgent: 'codex', generalTab: 'appearance', priceSearch: '', settingsSearch: '', settings: null, settingsDraft: null, settingsBaseline: null, settingsCommitting: false, dashboard: null, hosts: [], prices: [], provider: '', sourceId: '', accountKey: '', model: '', days: 1, dateRange: null, cost: false, busy: false, settingsSaving: false, serverBusy: false, lastScan: 0, lastMetrics: 0, lastQuota: 0, lastSuccessfulUpdate: 0, quotaBusy: false, estimateBusy: false, quotaError: '', refreshState: {}, savedAt: 0, savedSection: '', saveError: '', dashboardRequest: 0, panelOpen: false, panelPage: 'agent' };
try {const provider = localStorage.getItem('aieyes.settings.agent');if (providers[provider]) state.settingsAgent = provider;} catch (_) {}
const settingsCategory = (category) => ({ sources: 'integrations', accounts: 'integrations', codexAuth: 'integrations', servers: 'hosts', connection: 'general' })[category] ?? category;
async function openSettings(target = {}) {
  if (PANEL) {try {await window.__TAURI__.core.invoke('desktop_action', { action: 'settings-target:' + JSON.stringify(target) });} catch (error) {notify(String(error), 'error');}return;}
  if (!state.settings) await appReady;
  if (target.category === 'setup') {await window.AieyesSetup.open();return;}
  state.settingsSearch = '';
  rememberPage();viewPreferences.save(dashboardScope(), state);captureSettingsForms();state.page = 'settings';state.settingsTab = settingsCategory(target.category ?? 'integrations');
  if (state.settingsTab === 'integrations') window.AieyesAgentSettings.navigate(target);
  if (state.settingsTab === 'general' && target.section) state.generalTab = target.section;
  render();
  if (state.settingsTab === 'integrations') {
    const refresh = window.AieyesAgentSettings.refreshQuotaTypes();
    if (target.section === 'quota-display') await refresh;
  }
  if (state.settingsTab === 'general' && target.focus) window.AieyesSettingsPages.focusSection(target.focus);
  if (state.settingsTab === 'hosts' && (target.hostId || target.section === 'add-host')) {const host = target.hostId ? configuredHosts().find((h) => h.id === target.hostId) : undefined;if (target.hostId && !host) notify(AieyesI18n.t("此服务器已移除，请重新选择。"), 'error');else {editItem(host);if (target.section === 'shell') {const field = $('#field-shell');if (field) {field.closest('details').open = true;field.focus();}}}}
  if (state.settingsTab === 'integrations' && target.section) {const section = document.getElementById('agent-section-' + target.section);if (section) {section.open = true;section.scrollIntoView({ block: 'start' });}}
  if (state.settingsTab === 'integrations' && target.section === 'switch' && target.accountKey) window.AieyesAccountTargets.open(target.accountKey);
  if (state.settingsTab === 'integrations' && target.accountKey && target.machineId && target.section === 'command') {
    const field = [...document.querySelectorAll('[data-command-field]')].find((el) => el.dataset.commandField === target.machineId && el.dataset.account === target.accountKey);
    if (field) {field.closest('details').open = true;field.scrollIntoView({ block: 'center' });field.focus({ preventScroll: true });} else
    notify(AieyesI18n.t("此账户的目标机器已变化，请在账户设备列表重新选择。"), 'error');
  }
  if (state.settingsTab === 'prices') {try {await loadPriceList();if (state.page === 'settings' && state.settingsTab === 'prices') renderSettings();} catch (error) {notify(String(error), 'error');}}
}
function savePanelView() {
  if (!PANEL) return;
  try {localStorage.setItem('aieyes.panel.view', JSON.stringify(Object.fromEntries(['page', 'provider', 'sourceId', 'accountKey', 'model', 'days', 'dateRange', 'cost', 'serverFilter', 'serverSelection', 'serverView'].map((k) => [k, state[k]]))));} catch (_) {}
}
const viewPreferences = AieyesViewState.create(localStorage),dashboardCache = new Map(),appliedFilterCache = new Map();
let currentDashboardScope = PANEL ? 'panel' : 'overview';
const dashboardScope = () => currentDashboardScope;
const viewKey = () => PANEL ? 'panel:' + state.page : state.page === 'settings' ? 'settings:' + state.settingsTab + ':' + (state.settingsTab === 'general' ? state.generalTab : state.settingsAgent) : state.page;
Object.assign(state, viewPreferences.read(dashboardScope()));
if (PANEL) try {const saved = JSON.parse(localStorage.getItem('aieyes.panel.view') || '{}');if (saved.page === 'servers') state.page = 'servers';if (['all', 'errors', 'paused'].includes(saved.serverFilter)) state.serverFilter = saved.serverFilter;} catch (_) {}
try {state.serverSelection = localStorage.getItem('aieyes.server.selection.' + (PANEL ? 'panel' : 'detail')) || 'all';} catch (_) {}
// One server view per window; null until the first render migrates the former host + status pair against current hosts.
state.serverView = null;try {state.serverView = localStorage.getItem('aieyes.server.view.v2.' + (PANEL ? 'panel' : 'detail'));} catch (_) {}
let renderedViewKey = null;
function rememberPage() {if (renderedViewKey) viewPreferences.savePosition(renderedViewKey, rememberView());}
let selectedNavigation;
function syncNavigation() {
  for (const b of document.querySelectorAll('aside nav button')) {
    const active = b.hasAttribute('data-guide-open') ? state.page === 'setup' : b.dataset.generalPage ? state.page === 'settings' && state.settingsTab === 'general' && b.dataset.generalPage === state.generalTab : b.dataset.settingsTab ? state.page === 'settings' && b.dataset.settingsTab === state.settingsTab : b.dataset.page === state.page;
    b.classList.toggle('active', active);if (active) b.setAttribute('aria-current', 'page');else b.removeAttribute('aria-current');
  }
  // One Tab stop for the navigation: the current page, or the first entry on pages outside it.
  const entries = [...document.querySelectorAll('aside nav button')],current = entries.find((b) => b.classList.contains('active')) ?? entries[0];
  if (current && selectedNavigation !== current) {
    selectedNavigation = current;
    const nav = current.closest('nav'),bounds = nav.getBoundingClientRect(),item = current.getBoundingClientRect();
    const bottom = bounds.bottom - (nav.scrollHeight > nav.clientHeight ? 18 : 0);
    if (item.top < bounds.top) nav.scrollTop += item.top - bounds.top;
    else if (item.bottom > bottom) nav.scrollTop += item.bottom - bottom;
  }
  if (!entries.includes(document.activeElement)) entries.forEach((b) => b.tabIndex = b === current ? 0 : -1);
}
async function navigatePage(page, context) {
  if (!['agent', 'analysis', 'servers', 'sessions'].includes(page) || PANEL && ['analysis', 'sessions'].includes(page)) return;
  rememberPage();viewPreferences.save(dashboardScope(), state);
  captureSettingsForms();state.page = page;
  // The sessions page reads the live snapshot; it has no dashboard scope of its own.
  if (page === 'sessions') {state.restorePosition = viewKey();render();return;}
  if (page !== 'servers') {
    currentDashboardScope = PANEL ? 'panel' : page === 'analysis' ? 'analysis' : 'overview';
    Object.assign(state, viewPreferences.read(dashboardScope()), context ? AieyesViewState.normalize({ ...viewPreferences.read(dashboardScope()), ...context }) : {});
    viewPreferences.save(dashboardScope(), state);state.dashboard = dashboardCache.get(dashboardScope()) ?? null;state.appliedFilters = appliedFilterCache.get(dashboardScope()) ?? filterSnapshot();state.dashboardError = '';state.restorePosition = viewKey();
    render();try {await loadDashboard();} catch (_) {}
  } else {render();void sample();void window.AieyesHostTrend?.refresh(true);}
  if (PANEL) window.__TAURI__.core.invoke('desktop_panel_page', { page }).catch((error) => notify(String(error), 'error'));
}
function openAnalysis(accountKey = state.accountKey, provider = state.provider) {
  healthView.active = false;
  const view = { page: 'analysis', provider: provider || accountKey?.split(':')[0] || '', accountKey: '', sourceId: '', model: '' };
  if (PANEL) return window.__TAURI__.core.invoke('desktop_detail', { view }).catch((e) => notify(String(e), 'error'));
  return navigatePage('analysis', view);
}
function openDetail() {
  return window.__TAURI__.core.invoke('desktop_detail', { view: { page: state.page === 'servers' ? 'servers' : 'agent' } }).catch((e) => notify(String(e), 'error'));
}
// Panel → main window, straight to one account: the overview opens that account's card, scrolls
// to it and outlines it once. The request waits for the overview's dashboard and ends without a
// scroll when the overview has no card for the account.
let accountFocus = null;
async function showAccount(key) {
  if (!key) return;
  if (PANEL) return window.__TAURI__.core.invoke('desktop_detail', { view: { page: 'agent', focusAccount: key } }).catch((e) => notify(String(e), 'error'));
  accountFocus = { key, until: Date.now() + 10000 };
  await navigatePage('agent');
  revealAccount();
}
function revealAccount() {
  if (!accountFocus) return;
  if (Date.now() > accountFocus.until) {accountFocus = null;return;}
  if (state.page !== 'agent' || !state.dashboard) return;
  const { key } = accountFocus,account = quotaCardAccounts(state.dashboard.quotas).find((a) => a.provider + ':' + a.id === key);
  if (!account) {accountFocus = null;return;}
  // An agent or account filter that hides the card is cleared; the card arrives with the next render.
  if (state.provider && !AieyesUI.sameAgent(account.provider, state.provider) || state.accountKey && state.accountKey !== key) {void changeFilters({ provider: '', accountKey: '', sourceId: '', model: '' });return;}
  accountFocus = null;
  const group = $(`.quota-group[data-provider="${CSS.escape(AieyesUI.agentProvider(account.provider))}"]`);
  if (group && !group.open) {group.open = true;storeDisclosure(group);}
  // Ring styles show one tile per account; the card style shows the card or its placeholder.
  const name = CSS.escape(key),selector = [`#content .quota-rings > [data-quota-account="${name}"]`, `#content .quota-card[data-quota="${name}"]`, `#content [data-quota-placeholder="${name}"]`].find((candidate) => $(candidate));
  if (!selector) return;
  // The quota masonry places cards in the frame after a render; scrolling earlier lands on the pre-layout position.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const card = $(selector);
    if (!card || state.page !== 'agent') return;
    card.scrollIntoView({ block: 'center', behavior: 'instant' });
    window.AieyesMotion?.highlight(selector);
  }));
}
const ownedOperations = new Map(),runtimeVersions = {},querySnapshots = new Map(),snapshotStatusVersions = new Map();
let localDataEpoch = 0,localUsageEpoch = 0,lastDashboardVersion = '';
let resumeSharedRefresh = () => {};
const clearUsageSnapshots = () => {querySnapshots.clear();snapshotStatusVersions.clear();};
const usageVersion = () => JSON.stringify([localUsageEpoch, ...['settings', 'usage', 'prices'].map((key) => runtimeVersions[key] ?? 0), new Date().toDateString(), Intl.DateTimeFormat().resolvedOptions().timeZone]);
const dashboardVersion = () => JSON.stringify([localDataEpoch, ...['settings', 'usage', 'quotas', 'estimates', 'prices', 'sources'].map((key) => runtimeVersions[key] ?? 0), new Date().toDateString(), Intl.DateTimeFormat().resolvedOptions().timeZone]);
async function api(method, params = {}) {
  const mutation = window.AieyesContract.methods[method]?.invalidates.length || ['pets.select', 'pets.import', 'pets.digimon.configure', 'pets.digimon.evolve'].includes(method);
  const operationId = mutation ? params.operationId || crypto.randomUUID() : null;
  if (operationId) {ownedOperations.set(operationId, Date.now());if (ownedOperations.size > 256) ownedOperations.delete(ownedOperations.keys().next().value);}
  try {const result = await window.__TAURI__.core.invoke('engine_call', { method, params, ...(operationId ? { operationId } : {}) });return AieyesUI.canonicalPayload(result, result?.accountAliases ?? state.settings?.accountAliases ?? {});} finally
  {if (mutation) {localDataEpoch++;if (!state.revisionEvents || window.AieyesContract.methods[method]?.invalidates.includes('settings') || ['sources.scan', 'sources.rescan', 'prices.save', 'prices.sync', 'prices.recalculate'].includes(method)) {localUsageEpoch++;clearUsageSnapshots();}}if (method === 'quotas.refresh' || window.AieyesContract.methods[method]?.invalidates.includes('settings')) invalidateQuotaSchedule();}
}
let notificationTimer;
let pendingNotice = null;
function notify(message, kind = 'info', source = '') {
  const el = $('#message');
  // An unread error stays until it is closed; the latest information waits behind it.
  if (message && kind !== 'error' && !el.hidden && el.dataset.kind === 'error') {pendingNotice = [message, kind, source];return;}
  if (!message && pendingNotice) [message, kind, source] = pendingNotice;
  pendingNotice = null;
  clearTimeout(notificationTimer);el.hidden = !message;el.dataset.kind = kind;el.dataset.source = source;el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.innerHTML = message ? '<div class="message-text">' + (kind === 'error' ? AieyesUI.errorHTML(message) : escapeHTML(AieyesI18n.message(message))) + `</div><button type="button" class="message-close" aria-label="${AieyesI18n.t("关闭提示")}">` + uiIcon('x') + '</button>' : '';
  el.querySelector('.message-close')?.addEventListener('click', () => notify(''));
  if (message && kind === 'info' && !el.matches(':hover,:focus-within')) notificationTimer = setTimeout(() => notify(''), 5000);
}
// Information pauses while it is read (pointer or keyboard) and restarts its timer afterwards.
$('#message')?.addEventListener('pointerenter', () => clearTimeout(notificationTimer));
$('#message')?.addEventListener('focusin', () => clearTimeout(notificationTimer));
for (const type of ['pointerleave', 'focusout']) $('#message')?.addEventListener(type, () => {const el = $('#message');if (!el.hidden && el.dataset.kind === 'info' && !el.matches(':hover,:focus-within')) {clearTimeout(notificationTimer);notificationTimer = setTimeout(() => notify(''), 5000);}});
// Results of actions the user started; background work never speaks.
function announce(text) {
  let region = $('#announcer');
  if (!region) {region = document.createElement('div');region.id = 'announcer';region.className = 'sr-only';region.setAttribute('role', 'status');document.body.append(region);}
  // Clearing first lets a repeated result be announced again.
  region.textContent = '';setTimeout(() => {region.textContent = text;}, 50);
}
async function userRefresh(key, ...args) {
  if (key === 'hosts' && !args.length && state.page === 'servers') {
    const ids = serverViewSnapshot().targets;
    if (!ids.length) return;
    args = [ids];
  }
  const before = state.refreshState[key] ?? {},success = before.success,failures = before.failures;
  await ({ scan, rescan, quotas, prices: syncPrices, hosts: sample })[key](...args);
  const r = state.refreshState[key] ?? {};
  // Skipped (busy or blocked) requests leave both markers untouched and stay silent.
  if (r.busy || r.success === success && r.failures === failures) return;
  announce(AieyesI18n.t(r.error ? "{0} · 部分失败" : "{0} · 已完成", refreshLabels[key]));
}
// Help › Keyboard shortcuts (Ctrl+/): every main-window shortcut in one place.
function openShortcuts() {
  let dialog = $('#shortcuts-dialog');
  if (!dialog) {dialog = document.createElement('dialog');dialog.id = 'shortcuts-dialog';dialog.setAttribute('aria-labelledby', 'shortcuts-title');document.body.append(dialog);dialog.addEventListener('click', (e) => {if (e.target === dialog || e.target.closest('[data-close-shortcuts]')) dialog.close();});}
  const rows = [["总览", "Ctrl+1"], ["用量分析", "Ctrl+2"], ["服务器", "Ctrl+3"], ["会话", "Ctrl+4"], ["刷新本页", "F5 / Ctrl+R"], ["搜索设置", "Ctrl+K"], ["打开设置", "Ctrl+,"], ["保存设置", "Ctrl+S"], ["键盘快捷键", "Ctrl+/"], ["悬浮面板中打开主窗口", "Ctrl+Shift+D"]];
  dialog.innerHTML = `<div class="dialog-head"><h2 id="shortcuts-title">${AieyesI18n.t("键盘快捷键")}</h2><button type="button" data-close-shortcuts aria-label="${AieyesI18n.t("关闭")}" title="${AieyesI18n.t("关闭")}">${uiIcon('x')}</button></div><dl class="shortcut-list">${rows.map(([label, keys]) => `<div><dt>${AieyesI18n.t(label)}</dt><dd>${keys.split(' / ').map((k) => `<kbd>${escapeHTML(k)}</kbd>`).join(' / ')}</dd></div>`).join('')}</dl>`;
  if (!dialog.open) dialog.showModal();
}
// The header's main refresh: everything the current page shows (overview: history and quotas).
function refreshPage() {
  if (state.page === 'servers') return userRefresh('hosts');
  if (state.page === 'agent') return Promise.all([userRefresh('scan'), userRefresh('quotas')]);
  return userRefresh('scan');
}
let refreshLabels = { scan: AieyesI18n.t("同步记录"), rescan: AieyesI18n.t("全量重扫"), quotas: AieyesI18n.t("刷新额度"), prices: AieyesI18n.t("同步价格"), hosts: AieyesI18n.t("刷新服务器") };window.addEventListener("aieyes:language", () => {refreshLabels = { scan: AieyesI18n.t("同步记录"), rescan: AieyesI18n.t("全量重扫"), quotas: AieyesI18n.t("刷新额度"), prices: AieyesI18n.t("同步价格"), hosts: AieyesI18n.t("刷新服务器") };});
const refreshButtonHTML = new WeakMap();
const narrowPanelStatus = matchMedia('(max-width: 390px)');
const compactActivity = () => PANEL ? narrowPanelStatus.matches : document.body.classList.contains('sidebar-collapsed');
let activitySummary = '', activityShort = '', activitySource = '';
function activityNetwork() {return PANEL ? window.AieyesNetwork?.statusText() ?? '' : '';}
// Reconcile the most recent refresh with cached readings. An item can appear in both.
function systemIssues() {
  if (!state.settings) return [];
  const groups = [];
  const sources = new Map(AieyesUI.usageSources(state.settings).map(s => [s.id, s]));
  const hosts = new Map(monitoredHosts().filter(h => h.enabled).map(h => [h.id, h]));
  const accounts = new Map(quotaCardAccounts(undefined, false).map(a => [a.id, a]));
  function collect(key, allowed, readings, label) {
    const refresh = state.refreshState[key], errors = new Map();
    for (const row of readings) {
      const id = row.accountId ?? row.id;
      if (allowed && !allowed.has(id)) continue;
      const error = key === 'scan' ? AieyesUI.syncFailure(row.status) : row.error;
      if (error) errors.set(id, { ...row, error, id });
    }
    for (const row of refresh?.failures ?? []) {
      const id = row.accountId ?? row.id;
      if (id && allowed && !allowed.has(id)) continue;
      if (row.dismissed) errors.delete(id);
      else errors.set(id, { ...errors.get(id), ...row, id });
    }
    if (!errors.size && !refresh?.failures?.length && refresh?.error) errors.set(null, { error: refresh.error });
    if (!errors.size) return;
    const rows = [...errors.values()].map(row => {
      const item = allowed?.get(row.id);
      return { ...row, name: item?.name || row.name || row.id, provider: item?.provider ?? row.provider };
    });
    groups.push({ key, title: label(rows.length), rows });
  }
  collect('scan', sources, state.dashboard?.sources ?? [], n => AieyesI18n.t("{0} 个来源同步失败", n));
  collect('quotas', accounts, state.dashboard?.quotas ?? [], n => AieyesI18n.t("{0} 个账户查询失败", n));
  collect('hosts', hosts, state.hosts, n => AieyesI18n.t("{0} 台主机连接失败", n));
  for (const key of ['prices','rescan']) collect(key, null, [], () => refreshLabels[key]);
  if (state.saveError) groups.push({key:'save', title:AieyesI18n.t("保存失败"), rows:[{error:state.saveError}]});
  if (mappingFailure) groups.push({key:'mapping', title:AieyesI18n.t("模型价格"), rows:[{error:mappingFailure.message}]});
  return groups;
}
function drawActivityLine(issues = systemIssues()) {
  if (!Array.isArray(issues)) issues = systemIssues(); // resize event
  const el = $('#activity'), compact = compactActivity(), network = activityNetwork();
  const count = issues.reduce((sum,g) => sum + g.rows.length, 0);
  const status = compact ? (PANEL ? activitySummary : activityShort) : [activitySummary, network].filter(Boolean).join(' · ');
  if (!status) return;
  const text = count && PANEL ? `⚠ ${AieyesI18n.t("{0} 项异常 · 查看", count)}` : status;
  const title = issues.map(g => g.title).join(' · ');
  const label = [title, activitySummary, network, AieyesI18n.t("状态详情")].filter(Boolean).join(' · ');
  const hint = [label, activitySource, window.AieyesNetwork?.statusDetail()].filter(Boolean).join('\n');
  const block = !PANEL && !compact && count ? activityFailureHTML(title) : '';
  if (block) {if (el._block !== block) {el._block = block;el.innerHTML = block;}el.dataset.block = 'true';}
  else {if (el._block || el.textContent !== text) {el._block = null;el.textContent = text;}delete el.dataset.block;}
  if (el.title !== hint && el.dataset.hint !== hint) el.title = hint;
  if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
  const pop = $('#activity-details');
  if (pop?.matches(':popover-open')) updateActivityDetails(pop, issues);
}
function activityFailureHTML(title) {
  return `<b>${escapeHTML(title)}</b><span class="activity-action">${AieyesI18n.t("查看并重试 ›")}</span>`;
}
function updateActivityDetails(pop, issues = systemIssues()) {
  const description = [activitySummary, window.AieyesNetwork?.statusText()].filter(Boolean).join(' · ');
  const detail = [activitySource, window.AieyesNetwork?.statusDetail()].filter(Boolean).join('\n');
  pop.querySelector('p').textContent = description;
  pop.querySelector('small').textContent = detail;
  const list = pop.querySelector('.activity-issues');
  const html = issues.map(({key,title,rows}) => `<section><strong>${escapeHTML(title)}</strong>${rows.map(row => {
    const login = key === 'quotas' && row.provider && credentialFailure(row.error);
    const summary = AieyesUI.errorPresentation(row.error, AieyesI18n.t("读取失败")).summary;
    return `<div>${escapeHTML([row.name,summary].filter(Boolean).join(' · '))}<div class="actions">${login ? `<button type="button" data-quota-login="${escapeHTML(row.provider + ':' + row.id)}" data-provider="${escapeHTML(row.provider)}">${AieyesI18n.t("重新登录")}</button>` : ''}<button type="button" data-issue-retry="${key}" data-id="${escapeHTML(row.id ?? '')}" ${state.refreshState[key]?.busy ? 'disabled' : ''}>${AieyesI18n.t("重试")}</button></div></div>`;
  }).join('')}</section>`).join('');
  if (list._html !== html) {
    const focused = list.contains(document.activeElement);
    list.innerHTML = html;list._html = html;
    if (focused) pop.querySelector('[data-activity-page]').focus({preventScroll:true});
  }
}
function activateActivity() {
  const el = $('#activity');
  let pop = $('#activity-details');
  if (!pop) {
    pop = document.createElement('div');pop.id = 'activity-details';pop.popover = 'auto';pop.setAttribute('role', 'dialog');pop.setAttribute('aria-labelledby', 'activity-details-title');
    pop.innerHTML = `<strong id="activity-details-title"></strong><p></p><div class="activity-issues"></div><small></small><div class="actions"><button type="button" data-activity-page></button><button type="button" data-activity-network></button></div>`;
    pop.onclick = event => {
      const button = event.target.closest('button');if (!button) return;
      if (button.hasAttribute('data-activity-network')) {void window.AieyesNetwork?.refresh(true);return;}
      pop.hidePopover();el.focus({preventScroll:true});
      const key = button.dataset.issueRetry;
      if (key === 'save') scheduleGeneralSave();
      else if (key === 'mapping') void submitMapping(mappingFailure?.reprice);
      else if (key) void userRefresh(key, ...(button.dataset.id ? [button.dataset.id] : []));
      else if (button.hasAttribute('data-activity-page')) void refreshPage();
    };
    pop.addEventListener('toggle', () => el.setAttribute('aria-expanded', String(pop.matches(':popover-open'))));
    pop.onkeydown = e => {if (e.key === 'Escape') {e.preventDefault();pop.hidePopover();el.focus();}};
    document.body.append(pop);
  }
  if (pop.matches(':popover-open')) {pop.hidePopover();return;}
  pop.querySelector('strong').textContent = AieyesI18n.t("状态详情");
  pop.querySelector('[data-activity-page]').textContent = AieyesI18n.t("刷新本页");
  pop.querySelector('[data-activity-network]').textContent = AieyesI18n.t("立即测速");
  updateActivityDetails(pop);
  const rect = el.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(rect.left, innerWidth - 328)) + 'px';
  pop.style.bottom = Math.max(8, innerHeight - rect.top + 6) + 'px';
  pop.style.maxHeight = Math.max(88, rect.top - 14) + 'px';
  pop.showPopover();pop.querySelector('button:not(:disabled)').focus({preventScroll:true});
}
addEventListener('resize', drawActivityLine);
function updateActivity() {
  resumeSharedRefresh();
  scheduleRefreshes();
  const el = $('#activity'),fresh = AieyesUI.freshness(state.settings, state.dashboard),data = fresh.timestamp;
  const enabledHosts = monitoredHosts().filter((h) => h.enabled),updatedHosts = enabledHosts.filter((h) => hostStatus(h, state.hosts.find((r) => r.id === h.id)) === 'ok').length;
  // Background host monitoring samples every few seconds; only an explicit refresh counts as busy.
  const running = Object.entries(state.refreshState).filter(([k, v]) => v.busy && !(k === 'hosts' && state.hostMonitoring && !hostMonitorRequestBusy)).map(([k]) => refreshLabels[k]);
  const failed = systemIssues().length > 0;
  const engineBusy = ['scan', 'rescan', 'prices'].some((key) => state.refreshState[key]?.busy);
  const status = state.busy || running.length ? 'busy' : failed ? 'error' : fresh.delayed ? 'warning' : data ? 'success' : 'info';
  if (el.dataset.status !== status) el.dataset.status = status;
  // The normal state is the time alone; a second part appears only for work in progress or problems.
  const detail = running.length ? AieyesI18n.t("{0}中…", running.join("、")) : state.busy ? AieyesI18n.t("保存中…") : failed ? AieyesI18n.t("部分失败") : state.page === 'servers' ? updatedHosts < enabledHosts.length ? AieyesI18n.t("存在延迟或未采样") : '' : fresh.delayed ? AieyesI18n.t("{0} 个来源有延迟", fresh.delayed) : '';
  const text = [state.page === 'servers' ? AieyesI18n.t("{0}/{1} 台已更新", updatedHosts, enabledHosts.length) : data ? AieyesI18n.t("记录同步于 {0}", timeLabel(data * 1000)) : fresh.total ? AieyesI18n.t("记录尚未全部同步") : AieyesI18n.t("未接入用量来源"), detail].filter(Boolean).join(' · ');
  activitySummary = text;
  activitySource = state.page === 'servers' ? AieyesI18n.t("按每台已启用主机的状态统计") : AieyesI18n.t("各来源最后成功同步时间（取最早）；查询生成于 {0}", date(state.dashboard?.generatedAt));
  activityShort = status === 'busy' ? AieyesI18n.t("进行中") : status === 'error' ? AieyesI18n.t("异常") : status === 'warning' || detail ? AieyesI18n.t("延迟") : data || state.page === 'servers' && updatedHosts ? AieyesI18n.t("已同步") : AieyesI18n.t("待同步");
  // Not a live region: background refreshes rewrite it often and must stay silent.
  if (el.getAttribute('role') !== 'button') {el.tabIndex = 0;el.setAttribute('role', 'button');}
  if (window.AieyesNetwork) window.AieyesNetwork.draw();else drawActivityLine();
  updateHeadingIndicators();
  for (const button of document.querySelectorAll('[data-refresh]')) {
    const key = button.dataset.refresh,r = state.refreshState[key] ?? {};
    const disabled = Boolean((key === 'hosts' ? hostRefreshBusy() || (state.page === 'servers' && !serverViewSnapshot().targets.length) : r.busy) || state.settingsSaving || (key === 'quotas' ? state.quotaBusy : (key === 'scan' || key === 'prices') && (state.busy || engineBusy)));
    if (button.disabled !== disabled) button.disabled = disabled;
    const html = '<span>' + refreshLabels[key] + '</span><small>' + (r.busy ? AieyesI18n.t("进行中…") : r.error ? AieyesI18n.t("失败 · 可重试") : r.success ? timeLabel(r.success) : AieyesI18n.t("尚未刷新")) + '</small>';
    if (refreshButtonHTML.get(button) !== html) {refreshButtonHTML.set(button, html);button.innerHTML = html;}
  }
  updateRescanStatus();
}
function showFailures(error, key, itemId = null) {
  const ids = Array.isArray(itemId) ? itemId : [itemId];
  const failures = error?.failures ?? (error ? ids.map(id => ({ id, name: refreshLabels[key] ?? AieyesI18n.t("操作"), error: error.message ?? String(error) })) : []);
  const r = state.refreshState[key] ??= {};
  r.failures = [...(itemId ? (r.failures ?? []).filter((row) => !ids.includes(row.accountId ?? row.id)) : []), ...failures];
  r.error = r.failures.length ? AieyesI18n.t("读取失败") : null;
  renderFailures();
}
function renderFailures() {updateHeadingIndicators();const pop = document.querySelector('#refresh-status-popover');if (pop?.matches(':popover-open')) openRefreshStatus(pop.dataset.key);}
function beginRefresh(key) {state.refreshState[key] = { ...state.refreshState[key], busy: true };updateActivity();}
function endRefresh(key, error, itemId = null) {const r = state.refreshState[key];r.busy = false;if (!error) r.success = Date.now();showFailures(error, key, itemId);updateActivity();}
const timeLabel = (stamp) => new Date(stamp).toLocaleTimeString(AieyesI18n.locale, { hour: '2-digit', minute: '2-digit', ...AieyesI18n.clock });
let pendingRender = false;
function interactionOpen() {
  return Boolean($('#context-help')?.matches(':popover-open') || $('.workspace-help[open]') || $('#quota-failures-popover')?.matches(':popover-open') || window.AieyesSingleSelect?.isOpen() || window.AieyesSelect?.isOpen?.() || $('#token-popover') && !$('#token-popover').hidden || $('#editor')?.open || $('#quota-dialog')?.open || $('#panel-more')?.open || $('#panel-menu') && !$('#panel-menu').hidden || $('#refresh-menu') && !$('#refresh-menu').hidden || $('.machine-menu[open]'));
}
function flushRender() {
  if (pendingRender && !interactionOpen()) {pendingRender = false;render();}
}
document.addEventListener('click', () => setTimeout(flushRender, 0));
document.addEventListener('keydown', () => setTimeout(flushRender, 0));
window.addEventListener('storage', (event) => {
  if (event.key === 'aieyes.panel.accounts.v2') {if (state.dashboard) render();return;}
  // Each window keeps its own quota style; Settings in the main window edits both.
  if (event.key?.startsWith('aieyes.quota.style.')) {
    const rings = window.AieyesQuotaRings;
    syncQuotaStyleThumbs();
    if (event.key === rings?.keys[PANEL ? 'panel' : 'detail'] && state.dashboard && state.page === 'agent') render();
    return;
  }
  if (!event.key?.startsWith('quota.expanded.v2.' + (PANEL ? 'panel.' : 'detail.'))) return;
  const key = event.key.slice(('quota.expanded.v2.' + (PANEL ? 'panel.' : 'detail.')).length);
  const detail = document.querySelector('[data-quota="' + CSS.escape(key) + '"] .quota-disclosure');
  if (detail && detail.dataset.collapsible === 'true') detail.open = event.newValue !== 'false';
});
// Keep the user's place when live values replace their markup.
function focusSelector(element) {
  if (!element || element === document.body) return null;
  if (element.id) return '#' + CSS.escape(element.id);
  const attributes = ['data-quota-failures', 'data-quota-failure-retry', 'data-quota-failure-settings', 'data-overview-agent', 'data-view-analysis', 'data-switch-account', 'data-general-page', 'data-refresh-status', 'data-account-settings', 'data-heat-day', 'data-trend-model', 'data-day-toggle', 'data-credit-estimate', 'data-manage-sampling', 'data-estimate', 'data-page', 'data-settings-tab', 'data-edit', 'data-remove', 'data-price', 'data-account-edit', 'data-account-options', 'data-device-command', 'data-account-login', 'data-device-manage', 'data-account-delete', 'data-account-connect', 'data-account-restore', 'data-source-advanced', 'data-agent-advanced', 'data-enable', 'data-gap-map', 'data-gap-price', 'data-host-status'];
  for (const attribute of attributes) if (element.hasAttribute(attribute)) return `[${attribute}="${CSS.escape(element.getAttribute(attribute))}"]`;
  if (element.tagName === 'SUMMARY') for (const attribute of ['data-agent-detail', 'data-metric', 'data-persist-disclosure']) if (element.parentElement.hasAttribute(attribute)) return `[${attribute}="${CSS.escape(element.parentElement.getAttribute(attribute))}"] > summary`;
  // Otherwise any identifying data attribute (or field name) that matches only this element; state markers are skipped.
  for (const { name, value } of element.attributes) {
    if (!name.startsWith('data-') && name !== 'name' || ['data-status', 'data-busy', 'data-state', 'data-kind', 'data-open', 'data-active', 'data-bound'].includes(name)) continue;
    const selector = `${element.tagName.toLowerCase()}[${name}="${CSS.escape(value)}"]`;
    if (document.querySelectorAll(selector).length === 1) return selector;
  }
  return null;
}
// Windows scrolls .shell under its custom titlebar; elsewhere the document scrolls.
function pageScroller() {return document.body.dataset.platform === 'windows' && $('.shell') || document.scrollingElement;}
function rememberView() {
  document.querySelectorAll('[data-persist-disclosure]').forEach(storeDisclosure);
  const page = pageScroller();
  return { focus: focusSelector(document.activeElement), window: [page.scrollLeft, page.scrollTop], panel: $('.panel-body')?.scrollTop,
    closed: [...document.querySelectorAll('#content [data-agent-detail]:not(.quota-disclosure):not([open])')].map((el) => el.dataset.agentDetail),
    opened: [...document.querySelectorAll('#content [data-agent-detail]:not(.quota-disclosure)[open],#content [data-metric][open]')].map((el) => [el.hasAttribute('data-metric') ? 'data-metric' : 'data-agent-detail', el.dataset.metric ?? el.dataset.agentDetail]),
    scrollers: [...document.querySelectorAll('#content .daily-table,#content .prices-list,#content .tab-scroller')].map((el) => ({ className: el.className, top: el.scrollTop, left: el.scrollLeft })) };
}
function restoreView(view) {
  window.AieyesSingleSelect?.mountAll($('#content'));
  for (const key of view.closed ?? []) {const el = document.querySelector('[data-agent-detail="' + CSS.escape(key) + '"]');if (el && el.dataset.collapsible !== 'false') el.open = false;}
  for (const [attribute, value] of view.opened) {const el = document.querySelector(`[${attribute}="${CSS.escape(value)}"]`);if (el) {el.open = true;if (el.tagName === 'TBODY') {el.setAttribute('open', '');el.querySelector('[data-day-toggle]')?.setAttribute('aria-expanded', 'true');el.querySelectorAll('.day-model').forEach((row) => row.hidden = false);}}}
  // Scroll first: the virtual price list only holds the focused row once its window is restored.
  for (const item of view.scrollers) {const el = [...document.querySelectorAll('#content .daily-table,#content .prices-list,#content .tab-scroller')].find((el) => el.className === item.className);if (el) {el.scrollTop = item.top;el.scrollLeft = item.left;if (el.matches('.prices-list')) scrollPriceRows(el);}}
  if (view.focus) document.querySelector(view.focus)?.focus({ preventScroll: true });
  if (view.panel != null && $('.panel-body')) $('.panel-body').scrollTop = view.panel;
  if (view.window) {const page = pageScroller();page.scrollLeft = view.window[0];page.scrollTop = view.window[1];}
}
async function openSetup(kind = 'sources') {
  if (PANEL) {try {await window.__TAURI__.core.invoke('desktop_action', { action: kind === 'hosts' ? 'add-host' : kind === 'quota' ? 'add-quota' : 'add-source' });} catch (error) {notify(String(error), 'error');}return;}
  await openSettings(kind === 'hosts' ? { category: 'hosts', section: 'add-host' } : { category: 'integrations', section: kind === 'quota' ? 'accounts' : 'machines' });
}
function onboarding() {
  const manual = PANEL
    ? `<details><summary>${AieyesI18n.t("手动设置")}</summary><div class="actions"><button id="add-first-source">${AieyesI18n.t("添加日志来源")}</button><button id="add-first-quota" data-add-quota>${AieyesI18n.t("接入账户")}</button></div></details>`
    : `<button id="add-first-source">${AieyesI18n.t("手动设置")}</button>`;
  return `<div class="card onboarding"><h2>${AieyesI18n.t("启用你的第一个 Agent")}${PANEL ? refreshIndicator('scan') : ''}</h2><p class="muted">${AieyesI18n.t("添加日志目录查看用量，登录账户查看额度。")}</p><div class="actions"><button type="button" class="primary" data-guide-open>${AieyesI18n.t("配置向导")}</button>${manual}</div></div>`;
}
function bindSetup() {if ($('#add-first-source')) $('#add-first-source').onclick = () => openSetup();if ($('#add-first-host')) $('#add-first-host').onclick = () => openSetup('hosts');if ($('#add-first-quota')) $('#add-first-quota').onclick = () => openSetup('quota');}
function samplingBanner(d) {
  const records = [...(d.quotaEstimates ?? []), ...(d.creditEstimates ?? [])].filter((e) => e.status !== 'completed');
  if (!records.length) return '';if (records.some((e) => e.status === 'pending')) return attention(AieyesI18n.t("待确认：采样需要确认用量来源"), AieyesI18n.t("管理采样"), 'sampling-attention');
  // Title says what is sampling; the line under it says what (if anything) the user needs to do.
  return `<div class="sampling-banner"><span class="sampling-status"><i class="status-dot" aria-hidden="true"></i><span class="sampling-copy"><strong>${AieyesI18n.t("{0} 项额度估值还在采样", records.filter(e => e.status === 'active').length)}</strong><small>${AieyesI18n.t("估值把剩余额度折算成 API 等价金额。继续正常使用即可，额度出现变化后自动显示。")}</small></span></span><button type="button" class="sampling-manage" data-manage-sampling>${AieyesI18n.t("查看采样状态")} ${uiIcon('right')}</button></div>`;
}
function disclosureOpen(key, fallback = true) {try {const value = localStorage.getItem('aieyes.disclosure.v3.' + (PANEL ? 'panel.' : 'detail.') + key);return value == null ? fallback : value === 'true';} catch (_) {return fallback;}}
function storeDisclosure(el) {try {const key = 'aieyes.disclosure.v3.' + (PANEL ? 'panel.' : 'detail.') + el.dataset.persistDisclosure;if (localStorage.getItem(key) !== String(el.open)) localStorage.setItem(key, String(el.open));} catch (_) {}}
// Every [data-persist-disclosure] remembers its state, including disclosures mounted later (toggle does not
// bubble). Detached clones are ignored; rememberView() also stores toggles whose event a re-render overtook.
document.addEventListener('toggle', (event) => {
  const el = event.target;
  if (el instanceof HTMLDetailsElement && el.dataset.persistDisclosure && el.isConnected) storeDisclosure(el);
}, true);
function quotaNeedsAttention(q) {return typeof q?.error === 'string' && q.error.trim().length > 0;}
function quotaGroupFailures(provider) {
  const group = document.querySelector('.quota-group[data-provider="' + CSS.escape(provider) + '"]');
  const visible = provider === '*' ? new Set([...document.querySelectorAll('.quota-rings [data-quota-account]')].map(node => node.dataset.quotaAccount))
    : new Set([...(group?.querySelectorAll('[data-quota]') ?? [])].map((node) => node.dataset.quota));
  const accounts = new Set((state.settings?.accounts ?? []).filter((a) => a.quotaEnabled && !a.archived).map((a) => a.provider + ':' + a.id));
  const quotas = new Map((state.dashboard?.quotas ?? []).map((q) => [q.provider + ':' + q.accountId, q]));
  return [...visible].filter((key) => accounts.has(key)).map((key) => quotas.get(key)).filter(quotaNeedsAttention);
}
function quotaFailureFocus(provider) {
  const button = document.querySelector('[data-quota-failures="' + CSS.escape(provider) + '"]');
  (button && !button.hidden ? button : document.querySelector('[data-persist-disclosure="quota-group:' + CSS.escape(provider) + '"] > summary'))?.focus({ preventScroll: true });
}
function closeQuotaFailures() {
  const pop = $('#quota-failures-popover');if (!pop?.matches(':popover-open')) return;
  const provider = pop.dataset.provider;pop.hidePopover();flushRender();quotaFailureFocus(provider);
}
function positionQuotaFailures() {
  const pop = $('#quota-failures-popover');if (!pop?.matches(':popover-open')) return;
  const body = $('.panel-body')?.getBoundingClientRect(),top = body?.top ?? 0,bottom = body?.bottom ?? innerHeight;
  const anchor = document.querySelector('[data-quota-failures="' + CSS.escape(pop.dataset.provider) + '"]')?.getBoundingClientRect();
  pop.style.maxHeight = Math.max(80, bottom - top - 16) + 'px';
  pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, anchor?.left ?? 8)) + 'px';
  const below = (anchor?.bottom ?? top) + 6,above = (anchor?.top ?? bottom) - pop.offsetHeight - 6;
  pop.style.top = Math.max(top + 8, Math.min(bottom - pop.offsetHeight - 8, below + pop.offsetHeight <= bottom - 8 ? below : above)) + 'px';
}
function updateQuotaFailurePopover() {
  const pop = $('#quota-failures-popover');if (!pop?.matches(':popover-open')) return;
  const rows = quotaGroupFailures(pop.dataset.provider),list = pop.querySelector('[data-quota-failure-list]'),scroll = pop.scrollTop;
  const keys = new Set(rows.map((q) => q.provider + ':' + q.accountId));
  for (const row of list.querySelectorAll('[data-quota-failure-row]')) if (!keys.has(row.dataset.quotaFailureRow)) {
    if (row.contains(document.activeElement)) pop.querySelector('[data-quota-failure-close]').focus({ preventScroll: true });row.remove();
  }
  for (const q of rows) {
    const key = q.provider + ':' + q.accountId;
    let row = [...list.children].find((el) => el.dataset.quotaFailureRow === key);
    if (!row) {
      row = document.createElement('section');row.className = 'quota-failure-row';row.dataset.quotaFailureRow = key;
      row.innerHTML = '<strong></strong><div class="quota-failure-reason"></div><div class="actions"><button type="button" data-quota-failure-retry="' + escapeHTML(key) + `">${AieyesI18n.t("重试查询")}</button><button type="button" data-quota-failure-settings="` + escapeHTML(key) + `">${AieyesI18n.t("账户设置")}</button></div>`;
      row.querySelector('[data-quota-failure-retry]').onclick = () => {void quotas(q.accountId);};
      row.querySelector('[data-quota-failure-settings]').onclick = () => {closeQuotaFailures();void openSettings({ provider: q.provider, accountKey: key, section: 'accounts' });};
      list.append(row);
    }
    row.querySelector('strong').textContent = q.name;
    const reason = AieyesUI.errorPresentation(q.error, AieyesI18n.t("额度查询失败")),reasonNode = row.querySelector('.quota-failure-reason'),text = reason.details || reason.summary;
    if (reasonNode.textContent !== text) reasonNode.textContent = text;
    const retry = row.querySelector('[data-quota-failure-retry]');retry.disabled = quotaCollectionBlocked();retry.textContent = retry.disabled ? AieyesI18n.t("查询中…") : AieyesI18n.t("重试查询");
  }
  pop.querySelector('[data-quota-failure-empty]').hidden = rows.length > 0;
  pop.scrollTop = scroll;positionQuotaFailures();
}
function openQuotaFailures(provider) {
  let pop = $('#quota-failures-popover');
  if (pop?.matches(':popover-open') && pop.dataset.provider === provider) {closeQuotaFailures();return;}
  if (!pop) {
    pop = document.createElement('div');pop.id = 'quota-failures-popover';pop.setAttribute('popover', 'auto');pop.setAttribute('role', 'dialog');pop.setAttribute('aria-labelledby', 'quota-failures-title');
    pop.innerHTML = `<div class="dialog-head"><strong id="quota-failures-title"></strong><button type="button" data-quota-failure-close aria-label="${AieyesI18n.t("关闭查询失败列表")}">` + uiIcon('x') + `</button></div><div data-quota-failure-list></div><p data-quota-failure-empty role="status" hidden>${AieyesI18n.t("当前没有查询失败的账户")}</p>`;
    pop.querySelector('[data-quota-failure-close]').onclick = closeQuotaFailures;
    pop.addEventListener('toggle', () => {for (const button of document.querySelectorAll('[data-quota-failures]')) button.setAttribute('aria-expanded', String(pop.matches(':popover-open') && button.dataset.quotaFailures === pop.dataset.provider));if (!pop.matches(':popover-open')) flushRender();});
    document.body.append(pop);
  }
  pop.dataset.provider = provider;pop.querySelector('#quota-failures-title').textContent = provider === '*' ? AieyesI18n.t("额度查询失败") : AieyesI18n.t("{0} · 额度查询失败", providers[provider] ?? provider);
  pop.showPopover();updateQuotaFailurePopover();pop.querySelector('[data-quota-failure-close]').focus({ preventScroll: true });
}
document.addEventListener('click', (event) => {const button = event.target.closest('[data-quota-failures]');if (button) {event.preventDefault();openQuotaFailures(button.dataset.quotaFailures);}});
document.addEventListener('keydown', (event) => {
  const button = event.target.closest('[data-quota-failures]');
  if (button && (event.key === 'Enter' || event.key === ' ')) {event.preventDefault();event.stopImmediatePropagation();if (!event.repeat) openQuotaFailures(button.dataset.quotaFailures);return;}
  if (event.key === 'Escape' && $('#quota-failures-popover')?.matches(':popover-open')) {event.preventDefault();event.stopImmediatePropagation();closeQuotaFailures();}
}, true);
window.addEventListener('resize', positionQuotaFailures);
document.addEventListener('scroll', positionQuotaFailures, true);
function updateQuotaGroupAttention() {
  const all = document.querySelector('[data-quota-failures="*"]');
  if (all) {
    const count = quotaGroupFailures('*').length;
    all.hidden = !count;all.textContent = `⚠ ${AieyesI18n.t("{0} 个失败", count)}`;
  }
  for (const group of document.querySelectorAll('.quota-group')) {
    const count = quotaGroupFailures(group.dataset.provider).length;
    const badge = document.querySelector('[data-quota-failures="' + CSS.escape(group.dataset.provider) + '"]');if (!badge) continue;
    badge.hidden = !count;badge.querySelector('[data-quota-attention]').textContent = AieyesI18n.t("{0} 个账户查询失败", count);
    if (!count && document.activeElement === badge) quotaFailureFocus(group.dataset.provider);
  }
  updateQuotaFailurePopover();
}
// Settings → Advanced hides free accounts' quota cards; they are still queried.
function shownQuotaSettings(quotas = state.dashboard?.quotas) {
  return { ...state.settings, accounts: state.settings.accounts.filter((a) => !AieyesUI.hidesFreeQuota(state.settings, quotas, a)) };
}
function quotaCardAccounts(quotas = state.dashboard?.quotas, hideFree = true) {
  return (hideFree ? shownQuotaSettings(quotas) : state.settings).accounts.filter((a) => !a.archived && a.quotaEnabled && AieyesUI.supports(a.provider, 'quota', state.settings));
}
const visibleQuota = q => window.AieyesQuotaRings.visibleQuota(q, state.settings.hiddenQuotaTypes);
function quotaPlaceholderText() {return state.quotaBusy ? AieyesI18n.t("正在读取账户额度…") : state.quotaError ? AieyesI18n.t("额度读取失败") : AieyesI18n.t("尚未读取额度");}
window.AieyesQuotaRings?.configure({
  panel: PANEL,
  card: (q, item) => quotaSupplement(q, item),
  quota: (key) => visibleQuota(state.dashboard?.quotas?.find((q) => q.provider + ':' + q.accountId === key)),
  mark: (provider) => providerMark(provider),
  placeholder: quotaPlaceholderText,
  age: (stamp) => quotaAge(stamp),
  bind: () => bindQuotaTools(),
  render: () => {if (state.dashboard && state.page === 'agent') render();},
});
const compactQuotaControls = matchMedia('(max-height:560px)');
let quotaMenuFocus = null;
// A responsive display:none can blur a control before the media-query event runs.
document.addEventListener('focusin', event => {
  if (event.target === document.body && quotaMenuFocus?.isConnected && !quotaMenuFocus.getClientRects().length) return;
  quotaMenuFocus = event.target.closest?.('.quota-view-menu') ? event.target : null;
});
document.addEventListener('focusout', event => {if (event.target === quotaMenuFocus && event.target.getClientRects().length) quotaMenuFocus = null;});
function positionCompactQuotaMenu() {
  const menu = document.querySelector('.quota-view-menu');
  if (!compactQuotaControls.matches || !menu?.open) return;
  const anchor = menu.querySelector('summary').getBoundingClientRect(), frame = menu.closest('main').getBoundingClientRect();
  const height = menu.querySelector('.quota-view-options').getBoundingClientRect().height;
  const below = Math.min(innerHeight, frame.bottom) - anchor.bottom - 8, above = anchor.top - Math.max(0, frame.top) - 8;
  menu.dataset.placement = below < height && above > below ? 'above' : 'below';
}
document.addEventListener('toggle', event => {if (event.target.matches?.('.quota-view-menu')) positionCompactQuotaMenu();}, true);
document.addEventListener('scroll', () => requestAnimationFrame(positionCompactQuotaMenu), true);
window.addEventListener('resize', () => requestAnimationFrame(positionCompactQuotaMenu));
compactQuotaControls.addEventListener('change', () => {
  const menu = document.querySelector('.quota-view-menu');if (!menu) return;
  const focused = menu.contains(document.activeElement) || menu.contains(quotaMenuFocus);
  menu.open = !compactQuotaControls.matches;
  if (focused) menu.querySelector(compactQuotaControls.matches ? 'summary' : '[data-quota-style][aria-pressed=true]')?.focus({preventScroll:true});
});
document.addEventListener('click', event => {
  const menu = document.querySelector('.quota-view-menu');
  if (compactQuotaControls.matches && menu?.open && !menu.contains(event.target)) menu.open = false;
});
document.addEventListener('keydown', event => {
  const menu = document.querySelector('.quota-view-menu');
  if (event.key === 'Escape' && compactQuotaControls.matches && menu?.open && menu.contains(document.activeElement)) {
    event.preventDefault();menu.open = false;menu.querySelector('summary').focus({preventScroll:true});
  }
});
// Overview sort (custom | remaining | reset) is a device preference shared by the main window and the panel.
// The tray ring keeps using the first account of the custom order.
const QUOTA_SORT_KEY = 'aieyes.quota.sort.v1';
function quotaSortMode() {try {const mode = localStorage.getItem(QUOTA_SORT_KEY);return ['custom', 'remaining', 'reset'].includes(mode) ? mode : 'custom';} catch (_) {return 'custom';}}
function quotaSortValue(q, mode, now = Date.now() / 1000) {
  if (!q) return Infinity;
  const windows = (q.windows ?? []).filter((w) => Number.isFinite(w.usedPercent) || w.resetsAt > 0);
  const meters = window.AieyesQuotaRings?.visibleMeters?.(q) ?? q.meters ?? [];
  if (mode === 'remaining') {
    const remaining = (used) => Math.min(100, Math.max(0, 100 - used));
    const values = [...windows.map((w) => w.usedPercent), ...meters.filter((m) => m.usedKnown !== false && Number.isFinite(m.total) && m.total > 0).map((m) => m.used / m.total * 100)].filter(Number.isFinite).map(remaining);
    return values.length ? Math.min(...values) : Infinity;
  }
  const resets = [...windows, ...meters].map((w) => Number(w.resetsAt)).filter((t) => Number.isFinite(t) && t > now);
  return resets.length ? Math.min(...resets) : Infinity;
}
function quotaSortMenu(mode) {
  const labels = { custom: AieyesI18n.t("自定义"), remaining: AieyesI18n.t("剩余额度"), reset: AieyesI18n.t("重置时间") };
  const title = AieyesI18n.t("排序：{0}", labels[mode]);
  const item = (value, label) => `<button type="button" role="menuitemradio" data-quota-sort="${value}" aria-checked="${value === mode}">${label}</button>`;
  return `<details class="quota-sort-menu" data-menu><summary title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}">${uiIcon('sort')}<span class="quota-sort-label">${escapeHTML(title)}</span>${uiIcon('down')}</summary><div class="theme-menu-body quota-sort-body"><span class="theme-menu-label">${AieyesI18n.t("排序方式")}</span>${item('custom', AieyesI18n.t("自定义顺序"))}${item('remaining', AieyesI18n.t("剩余额度从低到高"))}${item('reset', AieyesI18n.t("最早重置在前"))}<div class="quota-sort-extra"><button type="button" id="order-quotas" class="quota-sort-edit">${AieyesI18n.t("编辑自定义顺序…")}</button></div></div></details>`;
}
document.addEventListener('click', (event) => {
  const choice = event.target instanceof Element ? event.target.closest('[data-quota-sort]') : null;
  if (!choice) return;
  try {localStorage.setItem(QUOTA_SORT_KEY, choice.dataset.quotaSort);} catch (_) {}
  choice.closest('details')?.removeAttribute('open');
  render();
});
window.addEventListener('storage', (event) => {if (event.key === QUOTA_SORT_KEY && state.dashboard && state.page === 'agent') render();});
function quotaSection(d) {
  const eligible = quotaCardAccounts(d.quotas);
  const selected = PANEL ? AieyesUI.panelAccounts(shownQuotaSettings(d.quotas), d.quotaOrder ?? []) : null;
  const filtered = (a) => (!state.provider || AieyesUI.sameAgent(a.provider, state.provider)) && (!state.accountKey || state.accountKey === a.provider + ':' + (a.accountId ?? a.id));
  const visible = (a) => filtered(a) && (!PANEL || selected[a.provider]?.includes(a.provider + ':' + (a.accountId ?? a.id)));
  const readings = new Map((d.quotas ?? []).map(q => [q.provider + ':' + q.accountId, q]));
  const quotaFor = a => readings.get(a.provider + ':' + a.id);
  const candidates = eligible.filter(visible);
  const accounts = candidates.filter(a => {
    const q = quotaFor(a);
    return !AieyesQuotaRings.isFullyHidden(q, visibleQuota(q));
  });
  const order = d.quotaOrder ?? [];accounts.sort((a, b) => (order.indexOf(a.provider + ':' + a.id) < 0 ? Infinity : order.indexOf(a.provider + ':' + a.id)) - (order.indexOf(b.provider + ':' + b.id) < 0 ? Infinity : order.indexOf(b.provider + ':' + b.id)));
  const sortMode = quotaSortMode();
  if (sortMode !== 'custom') {const keys = new Map(accounts.map(a => [a, quotaSortValue(visibleQuota(quotaFor(a)), sortMode)]));accounts.sort((a, b) => {const x = keys.get(a),y = keys.get(b);return x === y ? 0 : x - y;});}
  if (!accounts.length && candidates.length) return `<div class="card empty-quota">${AieyesUI.emptyStateHTML({ icon: 'eye', title: AieyesI18n.t("额度类型已全部隐藏"), message: AieyesI18n.t("选择需要显示的额度类型，即可在这里查看剩余额度。"), action: `<button type="button" data-open-quota-display="${escapeHTML(AieyesUI.agentProvider(candidates[0].provider))}">${AieyesI18n.t("额度显示")}</button>`, compact: PANEL })}</div>`;
  if (!accounts.length && !eligible.some(filtered) && quotaCardAccounts(d.quotas, false).some(filtered)) return `<div class="card empty-quota" data-free-quota-hidden>${AieyesUI.emptyStateHTML({ icon: 'eye', title: AieyesI18n.t("免费账户的额度卡片已隐藏"), message: AieyesI18n.t("可在高级设置中重新显示免费账户的额度。"), action: `<button type="button" data-open-advanced>${AieyesI18n.t("高级设置")}</button>`, compact: PANEL })}</div>`;
  if (!accounts.length) return `<div class="card empty-quota">${AieyesUI.emptyStateHTML({ icon: 'account', title: state.provider ? AieyesI18n.t("此 Agent 暂无显示账户") : AieyesI18n.t("尚未显示账户"), message: PANEL && eligible.length ? AieyesI18n.t("选择要在面板中查看的账户。") : AieyesI18n.t("接入账户后，可在这里查看订阅额度与重置时间。"), action: PANEL && eligible.length ? `<button type="button" data-empty-panel-accounts>${AieyesI18n.t("选择面板账户")}</button>` : `<button data-add-quota>${AieyesI18n.t("接入账户")}</button>`, compact: PANEL })}</div>`;
  const groups = [...new Set(accounts.map((a) => AieyesUI.agentProvider(a.provider)))],rings = window.AieyesQuotaRings,ringStyle = rings?.style() ?? 'card';
  const displayTools = (rings?.switchHTML(ringStyle) ?? '') + quotaSortMenu(sortMode);
  const styleName = {card:AieyesI18n.t("卡片"),dial:AieyesI18n.t("表盘"),tile:AieyesI18n.t("小卡")}[ringStyle];
  const sortName = {custom:AieyesI18n.t("自定义"),remaining:AieyesI18n.t("剩余额度"),reset:AieyesI18n.t("重置时间")}[sortMode];
  const failed = accounts.filter(a => quotaNeedsAttention(quotaFor(a))).length;
  const failureButton = ringStyle === 'card' ? '' : `<button type="button" class="quota-error-count" data-quota-failures="*" aria-haspopup="dialog" aria-expanded="false" ${failed ? '' : 'hidden'}>⚠ ${AieyesI18n.t("{0} 个失败", failed)}</button>`;
  const displayMenu = PANEL ? displayTools : `<details class="quota-view-menu" ${compactQuotaControls.matches ? '' : 'open'}><summary title="${AieyesI18n.t("更多操作")}"><span>${styleName} · ${sortName}</span>${uiIcon('down')}</summary><div class="quota-view-options">${displayTools}</div></details>`;
  const ringLegend = ringStyle !== 'card' && rings?.legendHTML ? rings.legendHTML() : '';
  const heading = `<div class="section-head quota-heading"><h2>${AieyesI18n.t("账户额度")} <span class="count">${AieyesI18n.t("{0} 个账户", accounts.length)}</span>${refreshIndicator('quotas')}${failureButton}${ringLegend}</h2><div class="section-actions">${displayMenu}<button id="read-quotas" ${state.quotaBusy || state.refreshState.quotas?.busy ? 'disabled' : ''}>${state.quotaBusy ? AieyesI18n.t("读取中…") : AieyesI18n.t("刷新额度")}</button></div></div>`;
  // Dial and tile styles list every account in one flat grid, in the same order and filters.
  if (ringStyle !== 'card') return heading + rings.gridHTML(accounts.map((account) => ({ account, quota: visibleQuota(quotaFor(account)) })), ringStyle);
  return heading + `<div class="quota-groups">` + groups.map((provider) => {
    const rows = accounts.filter((a) => AieyesUI.sameAgent(a.provider, provider)),quotas = rows.map(a => visibleQuota(quotaFor(a)));
    const attention = quotas.filter(quotaNeedsAttention).length;
    // The failure button shares the heading row but stays outside <summary>, so it is never nested in the toggle.
    return `<section class="quota-group-shell" style="--quota-account-count:${rows.length}" data-single-account="${rows.length === 1}"><button type="button" class="group-attention" data-quota-failures="${escapeHTML(provider)}" aria-haspopup="dialog" aria-expanded="false" aria-controls="quota-failures-popover" title="${AieyesI18n.t("查看失败原因与重试")}" ${attention ? '' : 'hidden'}>${uiIcon('warning')}<span data-quota-attention>${AieyesI18n.t("{0} 个账户查询失败", attention)}</span></button><details class="quota-group" data-single-account="${rows.length === 1}" data-provider="${escapeHTML(provider)}" data-persist-disclosure="quota-group:${provider}" ${disclosureOpen('quota-group:' + provider) ? 'open' : ''}><summary class="quota-group-heading"><span class="category-dot"></span><strong>${escapeHTML(AieyesUI.quotaProviderName(provider))}</strong><span class="muted">${AieyesI18n.t("{0} 个账户", rows.length)}</span></summary><div class="quotas">${rows.map((a, i) => quotas[i] ? quotaCard(quotas[i], accounts.length) : `<div class="card quota-placeholder" tabindex="0" data-provider="${escapeHTML(provider)}" data-quota-placeholder="${escapeHTML(a.provider + ':' + a.id)}"><h3>${providerMark(provider)} ${escapeHTML(a.name)}</h3><p class="muted" role="status">${quotaPlaceholderText()}</p></div>`).join('')}</div></details></section>`;
  }).join('') + '</div>';
}
async function job(label, fn, refreshKey = null, refreshItem = null) {
  const quotaJob = refreshKey === 'quotas';
  if (state.settingsSaving || (quotaJob ? state.refreshState.quotas?.busy : state.busy || ['scan', 'rescan', 'prices'].some((key) => state.refreshState[key]?.busy))) return false;
  const jobFocus = focusSelector(document.activeElement);
  if (!quotaJob) state.busy = true;if (refreshKey) beginRefresh(refreshKey);else updateActivity();
  const buttons = [...document.querySelectorAll('header [data-refresh]')].map((button) => [button, button.disabled]);
  buttons.forEach(([button]) => {if (quotaJob ? button.dataset.refresh === 'quotas' : button.dataset.refresh !== 'quotas') button.disabled = true;});
  let outcome = 'error',failure = null;const previousMessage = $('#message').textContent;
  try {const result = await fn();if (result === false) {outcome = 'noop';return true;}if (!refreshKey) state.saveError = '';outcome = 'success';state.lastSuccessfulUpdate = Date.now();if ($('#message').dataset.kind === 'error' && $('#message').textContent === previousMessage) notify('');return true;}
  catch (error) {failure = error;outcome = error.partial ? 'partial' : 'error';if (!refreshKey) {state.saveError = error.message ?? String(error);notify(state.saveError, 'error', 'save');document.querySelectorAll('.saved-feedback').forEach((el) => {AieyesUI.showError(el, state.saveError, AieyesI18n.t("保存失败，输入已保留"));el.dataset.status = 'error';});}return false;} finally
  {
    if (!quotaJob) state.busy = false;$('#activity').dataset.status = outcome;
    if (refreshKey && outcome === 'noop') {state.refreshState[refreshKey].busy = false;updateActivity();} else if (refreshKey) endRefresh(refreshKey, failure, refreshItem);else updateActivity();
    buttons.forEach(([button, disabled]) => {if (button.isConnected) button.disabled = disabled;});updateActivity();updateSettingsSaveBar();if (jobFocus && document.activeElement === document.body) {const target = document.querySelector(jobFocus);if (target && !target.disabled) target.focus({ preventScroll: true });else if (jobFocus === '#settings-save-all') $('#settings-save-bar .settings-draft-label')?.focus({ preventScroll: true });}
  }
}
const filterKeys = ['provider', 'accountKey', 'sourceId', 'model', 'days', 'dateRange'];
const filterSnapshot = () => structuredClone(Object.fromEntries(filterKeys.map((k) => [k, state[k]])));
// First paint: the last overview/panel result of this window type, shown while the first query
// runs (the query status reads "正在更新，仍显示上一结果"), so a launch or a reopened panel does not
// start from a blank page and then jump. Only the same filters are reused; at most 1 MB, every 30 s.
const firstPaint = {
  key: (scope) => 'aieyes.firstPaint.v1.' + scope,
  written: new Map(),
  read(scope, filters) {
    if (!['overview', 'panel'].includes(scope)) return null;
    try {const saved = JSON.parse(localStorage.getItem(this.key(scope)) || 'null');return saved?.filters === JSON.stringify(filters) && saved.dashboard && typeof saved.dashboard === 'object' ? saved.dashboard : null;} catch (_) {return null;}
  },
  write(scope, filters, dashboard) {
    if (!['overview', 'panel'].includes(scope) || Date.now() - (this.written.get(scope) ?? 0) < 30000) return;
    this.written.set(scope, Date.now());
    try {const { heatmapDayModels: _omit, ...lean } = dashboard ?? {};const text = JSON.stringify({ filters: JSON.stringify(filters), dashboard: lean });if (text.length <= 1024 * 1024) localStorage.setItem(this.key(scope), text);else localStorage.removeItem(this.key(scope));} catch (_) {}
  }
};
function appliedScope() {const f = state.appliedFilters ?? filterSnapshot();return [rangeLabel(f), providers[f.provider] ?? AieyesI18n.t("全部 Agent"), historicalAccounts().find((a) => a.provider + ':' + a.id === f.accountKey)?.name ?? (f.accountKey === 'none' ? AieyesI18n.t("未关联账户") : AieyesI18n.t("全部账户")), AieyesUI.sourceLabel(state.settings.sources.find((s) => s.id === f.sourceId), state.settings.hosts) || AieyesI18n.t("全部来源"), f.model || AieyesI18n.t("全部模型")].join(' · ');}
async function changeFilters(values = {}) {Object.assign(state, values);Object.assign(state, AieyesViewState.normalize(state, dashboardScope()));try {viewPreferences.save(dashboardScope(), state);savePanelView();await loadDashboard({ debounce: true });} catch (_) {}}
function renderQueryStatus() {
  let el = $('#query-status');if (!el) {el = document.createElement('div');el.id = 'query-status';el.setAttribute('role', 'status');document.body.append(el);}
  el.hidden = !state.dashboardPending && !state.dashboardError || !el.closest('#refresh-status-popover')?.matches(':popover-open');updateHeadingIndicators();
  el.innerHTML = !state.dashboardPending && !state.dashboardError ? '' : '<p>' + escapeHTML(state.dashboardPending ? AieyesI18n.t("正在更新，仍显示上一结果：") + appliedScope() : AieyesI18n.t("更新失败，仍显示上一结果：") + appliedScope() + '。' + state.dashboardError) + '</p>' + (state.dashboardError ? `<button id="query-retry">${AieyesI18n.t("重试")}</button><button id="query-restore">${AieyesI18n.t("恢复已应用筛选")}</button>` : '');
  const banner = $('#analysis-query-error');
  if (banner) {
    const pending = state.dashboardPending && dashboardWork && state.appliedFilters && configKey(state.appliedFilters) !== configKey(filterSnapshot());
    banner.hidden = !state.dashboardError && !pending;
    banner.setAttribute('role', pending ? 'status' : 'alert');
    banner.replaceChildren();
    if (!banner.hidden) {
      const message = document.createElement('span');
      message.textContent = (pending ? AieyesI18n.t("正在更新，仍显示上一结果：") : AieyesI18n.t("更新失败，仍显示上一结果：")) + appliedScope();
      banner.append(message);
      if (!pending) for (const [action, label] of [['retry', AieyesI18n.t("重试")], ['restore', AieyesI18n.t("恢复已应用筛选")]]) {
        const button = document.createElement('button');
        button.type = 'button';button.textContent = label;button.dataset.queryAction = action;
        button.onclick = () => changeFilters(action === 'restore' ? state.appliedFilters : {});
        banner.append(button);
      }
    }
  }
  if ($('#query-retry')) $('#query-retry').onclick = () => changeFilters();
  if ($('#query-restore')) $('#query-restore').onclick = () => changeFilters(state.appliedFilters);
}
let dashboardWork = false,dashboardQueued = false,dashboardReadyAt = 0,dashboardTimer,dashboardWaiters = [];
function loadDashboard({ debounce = false } = {}) {
  if (state.revisionEvents && (document.hidden || PANEL && !state.panelOpen)) {state.dashboardDirty = true;return Promise.resolve();}
  ++state.dashboardRequest;dashboardQueued = true;dashboardReadyAt = Date.now() + (debounce ? 120 : 0);
  state.dashboardPending = true;state.dashboardError = '';if (['agent', 'analysis'].includes(state.page)) renderQueryStatus();
  const result = new Promise((resolve, reject) => dashboardWaiters.push({ resolve, reject }));
  kickDashboard();return result;
}
function kickDashboard() {
  clearTimeout(dashboardTimer);if (dashboardWork) return;
  const delay = dashboardReadyAt - Date.now();
  if (delay > 0) {dashboardTimer = setTimeout(kickDashboard, delay);return;}
  if (!dashboardQueued) return;
  dashboardQueued = false;dashboardWork = true;const request = state.dashboardRequest;
  loadDashboardOnce(request).then(() => finishDashboard(null, request), (error) => finishDashboard(error, request));
}
function finishDashboard(error, request) {
  dashboardWork = false;
  if (dashboardQueued) {kickDashboard();return;}
  const waiters = dashboardWaiters;dashboardWaiters = [];
  for (const waiter of waiters) if (error && request === state.dashboardRequest) waiter.reject(error);else waiter.resolve();
}
async function loadDashboardOnce(request) {
  void window.AieyesAgentSettings?.ensureStatuses('codex');
  migrateProviderState();Object.assign(state, AieyesViewState.normalize(state, dashboardScope()));savePanelView();
  if (state.accountKey && state.accountKey !== 'none' && !filterAccounts().some((a) => a.provider + ':' + a.id === state.accountKey)) state.accountKey = '';
  if (state.sourceId && !state.settings.sources.some((s) => s.id === state.sourceId)) state.sourceId = '';
  const account = historicalAccounts().find((a) => a.provider + ':' + a.id === state.accountKey);
  const requested = filterSnapshot(),requestedScope = dashboardScope();state.dashboardPending = true;state.dashboardError = '';if (['agent', 'analysis'].includes(state.page)) renderQueryStatus();
  try {
    const params = { estimateHistory: 'display', provider: state.provider || null, sourceId: state.sourceId || null, model: state.model || null, days: state.days, dateRange: state.dateRange };
    const version = dashboardVersion(),usage = usageVersion(),key = JSON.stringify([usage, params]);
    const cacheable = state.revisionEvents && Object.keys(runtimeVersions).length > 0;
    let dashboard;
    if (cacheable && querySnapshots.has(key)) {
      dashboard = querySnapshots.get(key);
      if (snapshotStatusVersions.get(key) !== version) {
        const status = await api('dashboard.status', Object.fromEntries(['provider', 'accountId', 'sourceId'].map((k) => [k, params[k]])));
        dashboard = { ...dashboard, ...Object.fromEntries(['quotas', 'quotaOrder', 'quotaEstimates', 'creditEstimates', 'automaticEstimateSummaries', 'sources', 'priceUpdatedAt'].filter((k) => k in status).map((k) => [k, status[k]])) };
      }
    } else {
      const operationId = crypto.randomUUID();state.queryOperation = operationId;
      const unlisten = await window.__TAURI__.event.listen('operations:progress', ({payload}) => {
        if (payload.kind !== 'dashboard.progress' || payload.operationId !== state.queryOperation || request !== state.dashboardRequest) return;
        let bar = $('#query-progress');if (!bar) {bar = document.createElement('div');bar.id = 'query-progress';bar.className = 'query-progress';document.body.append(bar);}
        const percent = Math.max(0, Math.min(1, payload.done / Math.max(1, payload.total)));
        bar.innerHTML = `<span>${AieyesI18n.t("正在计算用量")}</span><progress max="1" value="${percent}"></progress><span>${Math.round(percent * 100)}%</span><button>${AieyesI18n.t("取消")}</button>`;
        bar.querySelector('button').onclick = () => {
          ++state.dashboardRequest;dashboardQueued = false;state.dashboardPending = false;state.dashboardError = AieyesI18n.t("查询已取消");lastDashboardVersion = dashboardVersion();state.queryOperation = null;bar.remove();renderQueryStatus();
          void api('dashboard.cancel', {operationId}).catch(() => {});
        };
      });
      try {dashboard = await api('dashboard', {...params, operationId});}
      finally {unlisten();if (state.queryOperation === operationId) state.queryOperation = null;$('#query-progress')?.remove();}
    }
    if (cacheable && usage === usageVersion() && version === dashboardVersion() && JSON.stringify(dashboard).length <= 2 * 1024 * 1024) {if (querySnapshots.size >= 4 && !querySnapshots.has(key)) clearUsageSnapshots();querySnapshots.set(key, dashboard);snapshotStatusVersions.set(key, version);}
    lastDashboardVersion = version;
    if (request !== state.dashboardRequest) return;
    for (const name of [...new Set([...(dashboard.modelOptions ?? []), ...(dashboard.models ?? []).map((m) => m.key), ...(dashboard.dayModels ?? []).map((r) => r.model), ...(dashboard.heatmapDayModels ?? []).map((r) => r.model)])].sort()) for (const preset of window.AieyesChartPalettes) color(name, preset.id);
    dashboardCache.set(requestedScope, dashboard);appliedFilterCache.set(requestedScope, requested);firstPaint.write(requestedScope, requested, dashboard);state.dashboard = dashboard;state.appliedFilters = requested;state.dashboardPending = false;state.dashboardError = '';updateActivity();
    if (['agent', 'analysis'].includes(state.page)) {
      if (interactionOpen()) pendingRender = true;else render();
    }
    if (state.page === 'settings' && state.settingsTab === 'prices') refreshPricingGaps();
    if (state.page === 'settings' && state.settingsTab === 'integrations') window.AieyesAgentSettings?.syncQuotaTypes?.(dashboard.quotas);
    updateQuotaGroupAttention();refreshQuotaDialog();
  } catch (error) {if (request === state.dashboardRequest) {state.dashboardPending = false;state.dashboardError = error.message ?? String(error);if (['agent', 'analysis'].includes(state.page)) renderQueryStatus();}throw error;}
}
function batchError(rows, label) {
  if (!Array.isArray(rows)) return null;
  const failures = rows.map((row) => ({ ...row, error: AieyesUI.syncFailure(row) })).filter((row) => row.error);if (!failures.length) return null;
  const partial = failures.length < rows.length;
  const error = new Error(`${label}${partial ? AieyesI18n.t("部分失败") : AieyesI18n.t("失败")}：${failures.map((row) => `${row.name || row.id || row.accountId || ''}${row.name || row.id || row.accountId ? ' · ' : ''}${row.error}`).join('；')}`);
  error.partial = partial;error.failures = failures;return error;
}
async function scan(sourceId) {
  if (state.estimateBusy || state.sharedEstimateOperations?.size) return;
  await job(AieyesI18n.t("同步记录"), async () => {try {const rows = await api('sources.scan', typeof sourceId === 'string' ? { sourceId } : {});await loadDashboard();const error = batchError(rows, AieyesI18n.t("同步记录"));if (error) throw error;} finally {state.lastScan = Date.now();}}, 'scan', typeof sourceId === 'string' ? sourceId : null);
}
function updateRescanStatus() {
  const button = $('#history-rescan'),status = $('#history-rescan-status');
  if (button) {button.disabled = collectionBlocked();button.textContent = state.rescanning ? AieyesI18n.t("全量重扫中…") : AieyesI18n.t("全量重扫");}
  if (status) {status.textContent = state.rescanning ? AieyesI18n.t("正在重新读取完整日志…") : state.rescanMessage ?? '';status.hidden = !status.textContent;status.classList.toggle('error', Boolean(state.rescanFailed));}
}
async function rescan(sourceId) {
  if (collectionBlocked()) return;
  state.rescanning = true;state.rescanMessage = '';state.rescanFailed = false;
  try {
    await job(AieyesI18n.t("全量重扫"), async () => {
      try {
        const rows = await api('sources.rescan', typeof sourceId === 'string' ? { sourceId } : {});
        await loadDashboard();
        const error = batchError(rows, AieyesI18n.t("全量重扫"));if (error) throw error;
        const unknown = rows.reduce((sum, row) => sum + (row.issues ?? []).filter((issue) => issue.code === 'unknownModel').length, 0);
        const warning = unknown ? AieyesI18n.t(" {0} 条调用的模型身份待确认，Token 已保留、暂不计价。", unknown) : '';
        state.rescanMessage = rows.length ? AieyesI18n.t("全量重扫完成，已更新历史统计（{0} 个数据源）。", rows.length) + warning : AieyesI18n.t("没有可重扫的已启用数据源。");
        return rows.length ? undefined : false;
      } catch (error) {state.rescanFailed = true;state.rescanMessage = error.message ?? String(error);throw error;} finally
      {state.lastScan = Date.now();}
    }, 'rescan', typeof sourceId === 'string' ? sourceId : null);
  } finally {state.rescanning = false;updateRescanStatus();}
}
function hasQuotaSources() {
  return state.settings.accounts.some((a) => !a.archived && a.quotaEnabled && state.settings.sources.some((s) => AieyesUI.sourceEnabled(state.settings, s, true) && s.provider === a.provider && (s.accountId === a.id || (s.codexHomeId || s.agyHomeId) && window.AieyesAgentSettings.profiles(a).some((r) => r.startsWith((s.codexHomeId || s.agyHomeId) + ':')))));
}
async function quotas(accountId, dueOnly = false) {
  if (quotaCollectionBlocked()) return;
  state.quotaBusy = true;if (!dueOnly) state.quotaError = '';if (!dueOnly && state.page === 'agent') {if (interactionOpen()) pendingRender = true;else render();}updateQuotaGroupAttention();
  try {await job(AieyesI18n.t("读取额度"), async () => {try {const rows = await api('quotas.refresh', { ...(typeof accountId === 'string' ? { accountId } : {}), dueOnly });applyQuotaSamples(rows);if (dueOnly && !rows.length) return false;if (rows.some((q) => q.identity && state.settings.accounts.some((a) => a.id === q.accountId && a.provider === q.provider && a.identityKey !== q.identity.key))) await window.AieyesAgentSettings?.syncIdentitySettings();await loadDashboard();const error = batchError(rows, AieyesI18n.t("读取额度"));if (error) throw error;} catch (error) {state.quotaError = error.failures ? AieyesI18n.t("部分账户读取失败，请逐项重试。") : error.message ?? String(error);throw error;} finally {state.lastQuota = Date.now();}}, 'quotas', typeof accountId === 'string' ? accountId : null);} finally
  {state.quotaBusy = false;scheduleRefreshes();if (!dueOnly && state.page === 'agent') {if (interactionOpen()) pendingRender = true;else render();}updateQuotaGroupAttention();}
}
async function referencePrices(model = null, name = '') {
  await job(AieyesI18n.t("自动匹配价格"), async () => {
    await saveAllSettings({ refresh: false, section: 'prices' });
    const result = await api('prices.reference', model ? { model, name } : {});
    window.AieyesAgentSettings.accept(result.settings);
    await loadDashboard();if (state.page === 'settings') renderSettings(false);
    if (result.matched) {repricePending = true;updatePriceDirtyBar();}
    notify(AieyesI18n.t("已自动匹配 {0} 个模型{1}{2}。", result.matched, result.unmatched.length ? AieyesI18n.t("；{0} 个未匹配", result.unmatched.length) : '', result.skipped ? AieyesI18n.t("；{0} 个已有价格或映射", result.skipped) : ''));
  });
}
let priceListRevision;
function priceListNeedsRefresh() {
  return state.page === 'settings' && state.settingsTab === 'prices' && priceListRevision !== runtimeVersions.prices;
}
async function loadPriceList() {
  const revision = runtimeVersions.prices;
  const prices = await api('prices.list');
  if ((revision ?? -1) >= (priceListRevision ?? -1)) {
    state.prices = prices;
    priceListRevision = revision;
  }
}
async function syncPrices() {await job(AieyesI18n.t("同步价格"), async () => {await api('prices.sync');repricePending = true;await loadPriceList();await loadDashboard();if (state.page === 'settings') renderSettings();notify(AieyesI18n.t("价格已更新"));}, 'prices');}
function applyQuotaSamples(rows) {
  if (!state.dashboard || !Array.isArray(rows)) return;
  const changed = [];let cardVisibilityChanged = false;
  for (let row of rows) {
    const key = row.provider + ':' + row.accountId;
    if (!state.settings?.accounts.some((a) => a.provider + ':' + a.id === key && !a.archived)) continue;
    const index = state.dashboard.quotas.findIndex((q) => q.provider + ':' + q.accountId === key),old = state.dashboard.quotas[index];
    if ((old?.observationRevision || row.observationRevision) ? (old?.observationRevision ?? 0) > (row.observationRevision ?? 0) : old?.updatedAt > row.updatedAt) continue;
    if (row.error && old && !row.observationRevision) row = { ...old, error: row.error };
    if (JSON.stringify(row) === JSON.stringify(old)) continue;
    if (old?.error && !row.error) void window.__TAURI__?.event?.emit?.('desktop:celebrate').catch(() => {});
    if (state.settings.hideFreeQuotaCards && Boolean(row.freePlan) !== Boolean(old?.freePlan)) cardVisibilityChanged = true;
    if (AieyesQuotaRings.isFullyHidden(row, visibleQuota(row)) !== AieyesQuotaRings.isFullyHidden(old, visibleQuota(old))) cardVisibilityChanged = true;
    if (index >= 0) state.dashboard.quotas[index] = row;else if ((!state.provider || AieyesUI.sameAgent(state.provider, row.provider)) && (!state.accountKey || state.accountKey === key)) state.dashboard.quotas.push(row);
    changed.push(row);
  }
  if (state.page === 'agent') {
    // A card that appears or disappears changes group counts and layout.
    if (cardVisibilityChanged) {render();return;}
    const view = rememberView();let replaced = false;
    // Ring styles replace the account's tiles and its open card instead of a standalone card.
    const rings = window.AieyesQuotaRings?.active() ? window.AieyesQuotaRings : null;
    for (const reading of changed) {
      const row = visibleQuota(reading);
      if (rings) {replaced = rings.replace(row) || replaced;continue;}
      const key = CSS.escape(row.provider + ':' + row.accountId),node = document.querySelector('[data-quota="' + key + '"],[data-quota-placeholder="' + key + '"]');if (node) {node.outerHTML = quotaCard(row, state.dashboard.quotas.length);replaced = true;}
    }
    if (replaced) {updateQuotaGroupAttention();bindQuotaTools();restoreView(view);}
  } else if (changed.length && state.page === 'settings' && state.settingsTab === 'integrations') {
    window.AieyesAgentSettings?.syncQuotaTypes?.(state.dashboard.quotas);
  }
}
let lastHostError = '';
const hostSampleVersions = new Map(),hostSampleValues = new Map();
let hostMonitorConfiguration = '',hostMonitorTask = null,hostMonitorRetryAt = 0,hostMonitorVersion = null,hostMonitorRequestBusy = false;
let hostMonitorBusy = new Set();
function hostRefreshBusy(id = null) {return state.hostMonitoring ? id ? hostMonitorBusy.has(id) : hostMonitorRequestBusy : Boolean(state.serverBusy || state.refreshState.hosts?.busy);}
function applyHostMonitor(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.rows)) return;
  void window.AieyesHostTrend?.refresh();
  if (hostMonitorVersion?.session === snapshot.sampleSession && hostMonitorVersion.version >= snapshot.version) return;
  hostMonitorVersion = { session: snapshot.sampleSession, version: snapshot.version };
  hostMonitorBusy = new Set([...(snapshot.inFlight ?? []), ...(snapshot.pending ?? [])]);
  state.serverBusy = hostMonitorBusy.size > 0;
  const feedback = state.refreshState.hosts ??= {};feedback.busy = state.serverBusy;
  applyHostSamples(snapshot.rows);
  if (!state.serverBusy) {
    if (snapshot.rows.some((row) => row.sampleVersion)) feedback.success = Date.now();
    showFailures(batchError(snapshot.rows, AieyesI18n.t("刷新服务器")), 'hosts');
  }
  updateActivity();updateHostStatuses();
}
function configureHostMonitor() {
  if (PANEL || !state.hostMonitoring || !state.settings || refreshStopped || hostMonitorTask || Date.now() < hostMonitorRetryAt) return hostMonitorTask;
  const intervalSeconds = foregroundMetrics() ? state.settings.serverForegroundRefreshSeconds ?? 2 : state.settings.serverRefreshSeconds;
  const paused = Boolean(window.AieyesUpdates?.busy);
  const configuration = JSON.stringify([monitoredHosts(), intervalSeconds, paused]);
  if (configuration === hostMonitorConfiguration) return;
  hostMonitorTask = api('hosts.monitor.configure', { intervalSeconds, paused }).then((snapshot) => {
    hostMonitorConfiguration = configuration;hostMonitorRetryAt = 0;applyHostMonitor(snapshot);
  }).catch((error) => {hostMonitorRetryAt = Date.now() + 5000;notify(String(error), 'error');}).finally(() => {hostMonitorTask = null;scheduleRefreshes();});
  return hostMonitorTask;
}
function applyHostSamples(payload) {
  void window.AieyesHostTrend?.refresh();
  const rows = Array.isArray(payload) ? payload : payload?.rows ?? [],attemptedAt = Date.now();
  const byID = new Map(state.hosts.map((row) => [row.id, row]));let changed = false;
  for (const row of rows) {
    const old = hostSampleVersions.get(row.id),version = row.sampleVersion,session = row.sampleSession;
    if (session && old?.session === session && version <= old.version) continue;
    if (session) hostSampleVersions.set(row.id, { session, version });else
    {const signature = JSON.stringify(row);if (hostSampleValues.get(row.id) === signature) continue;hostSampleValues.set(row.id, signature);}
    const previous = byID.get(row.id);
    byID.set(row.id, { ...row, lastAttemptAt: row.lastAttemptAt ?? attemptedAt, ...(row.error ? { sample: row.sample ?? previous?.sample } : {}) });changed = true;
  }
  if (!changed) return;
  const allowed = new Set(monitoredHosts().map((h) => h.id));
  state.hosts = [...byID.values()].filter((row) => allowed.has(row.id));
  for (const key of hostSampleVersions.keys()) if (!allowed.has(key)) hostSampleVersions.delete(key);
  for (const key of hostSampleValues.keys()) if (!allowed.has(key)) hostSampleValues.delete(key);
  if (!rows.some((row) => row.error) && lastHostError) {if ($('#message').textContent === lastHostError) notify('');lastHostError = '';}
  state.lastMetrics = attemptedAt;updateActivity();updateHostStatuses();if (state.settings && state.page === 'servers') window.AieyesServers.request();
}
function applyHostFailure(error, hostId = null) {
  const message = error.message ?? String(error),attemptedAt = Date.now();
  const rows = monitoredHosts().map((host) => {
    const previous = state.hosts.find((row) => row.id === host.id) ?? { id: host.id };
    if (!host.enabled || (Array.isArray(hostId) ? !hostId.includes(host.id) : hostId && host.id !== hostId)) return previous;
    const { sampleSession, sampleVersion, ...retained } = previous;
    return { ...retained, error: message, lastAttemptAt: attemptedAt };
  });
  applyHostSamples(rows);lastHostError = message;
}
async function sample(hostId) {
  if (Array.isArray(hostId) && !state.hostSelection) {
    for (const id of hostId) await sample(id);
    return;
  }
  const target = Array.isArray(hostId) ? { hostIds: hostId } : typeof hostId === 'string' ? { hostId } : {};
  if (target.hostIds?.length === 0) return;
  if (state.hostMonitoring) {
    if (window.AieyesUpdates?.busy || hostMonitorRequestBusy) return;
    hostMonitorRequestBusy = true;updateHostStatuses();
    try {hostMonitorRetryAt = 0;await configureHostMonitor();applyHostMonitor(await api('hosts.monitor.refresh', target));}
    catch (error) {applyHostFailure(error, hostId);showFailures(error, 'hosts', hostId);} finally
    {hostMonitorRequestBusy = false;updateActivity();updateHostStatuses();}
    return;
  }
  if (state.serverBusy || state.refreshState.hosts?.busy) return;state.serverBusy = true;beginRefresh('hosts');let failure = null;
  try {const payload = await api('hosts.sample', { stream: true, ...target }),rows = Array.isArray(payload) ? payload : payload.rows;applyHostSamples(rows);failure = batchError(rows, AieyesI18n.t("刷新服务器"));}
  catch (error) {failure = error;applyHostFailure(error, hostId);} finally
  {state.lastMetrics = Date.now();state.serverBusy = false;endRefresh('hosts', failure, hostId);updateHostStatuses();}
}
async function saveSettings(next, { refresh = true, section = state.settingsTab, submittedForms = null } = {}) {
  if (state.settingsSaving) throw new Error(AieyesI18n.t("设置正在保存，请稍后重试"));
  state.settingsSaving = true;
  const previous = state.settings;
  try {
    const saved = await api('settings.patch', { base: previous, settings: next });
    window.AieyesAgentSettings.accept(saved, submittedForms);
    if (JSON.stringify([previous.accounts, previous.sources, previous.hosts, previous.proxy]) !== JSON.stringify([next.accounts, next.sources, next.hosts, next.proxy])) state.lastQuota = 0;
  } finally {state.settingsSaving = false;scheduleRefreshes();}
  markSaved(section);
  if (refresh && JSON.stringify([previous.accounts, previous.sources, previous.hosts, previous.modelMappings]) !== JSON.stringify([next.accounts, next.sources, next.hosts, next.modelMappings])) void loadDashboard().catch((error) => notify(AieyesI18n.t("设置已保存，概览刷新失败：") + String(error), 'error'));
}
const configKey = (value) => JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);
// Rebase only edits made since the last saved configuration. Account/login
// updates can arrive while a different settings form still has a draft.
function mergeSettingsDraft(base, draft, saved) {
  if (configKey(draft) === configKey(base)) return structuredClone(saved);
  if (configKey(saved) === configKey(base)) return structuredClone(draft);
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
  if (object(base) && object(draft) && object(saved)) {
    const merged = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(draft), ...Object.keys(saved)])) {
      const value = mergeSettingsDraft(base[key], draft[key], saved[key]);
      if (value !== undefined) merged[key] = value;
    }
    return merged;
  }
  if ([base, draft, saved].every(Array.isArray)) {
    const rows = [...base, ...draft, ...saved],identity = (row) => row?.id != null ? (row.provider ?? '') + ':' + row.id : row?.machineId ?? row?.provider;
    if (rows.length && rows.every((row) => object(row) && identity(row) != null)) {
      const previous = new Map(base.map((row) => [identity(row), row])),edits = new Map(draft.map((row) => [identity(row), row])),latest = new Map(saved.map((row) => [identity(row), row]));
      return [...new Set([...saved.map(identity), ...draft.map(identity)])].flatMap((key) => {
        const value = mergeSettingsDraft(previous.get(key), edits.get(key), latest.get(key));
        return value === undefined ? [] : [value];
      });
    }
  }
  return structuredClone(draft);
}
function acceptSettings(saved, submittedForms = null) {
  AieyesUI.observePanelAccounts(saved, state.dashboard?.quotaOrder ?? [], state.settings);
  captureSettingsForms();
  state.settingsDraft = mergeSettingsDraft(state.settings, state.settingsDraft ?? state.settings, saved);
  state.settings = saved;state.settingsBaseline = configKey(saved);
  rebaseGeneralForms(saved, new Map(submittedForms ?? []));
  if (state.page === 'setup') window.AieyesSetup?.render();
}
function draftSettings() {
  if (!state.settingsDraft) {state.settingsDraft = structuredClone(state.settings);state.settingsBaseline = configKey(state.settings);}
  return state.settingsDraft;
}
function settingsChangeCount() {
  captureSettingsForms();if (!state.settings) return 0;
  const draft = state.settingsDraft ?? state.settings,changed = new Set();
  for (const [list, key] of [['sources', 'id'], ['hosts', 'id'], ['accounts', 'id']]) {
    const identity = (row) => list === 'accounts' ? row.provider + ':' + row.id : row[key];
    const old = new Map(state.settings[list].map((row) => [identity(row), row])),next = new Map(draft[list].map((row) => [identity(row), row]));
    for (const id of new Set([...old.keys(), ...next.keys()])) if (JSON.stringify(old.get(id)) !== JSON.stringify(next.get(id))) changed.add(list + ':' + id);
  }
  const rest = (value) => Object.fromEntries(Object.entries(value).filter(([key]) => !['sources', 'hosts', 'accounts', 'modelMappings'].includes(key)));
  const general = [...settingsForms].filter(([key]) => key.startsWith('general-form:')).some(([, form]) => configKey(form.values) !== configKey(form.baseline));if (JSON.stringify(rest(draft)) !== JSON.stringify(rest(state.settings)) || general) changed.add('general');
  const mapping = settingsForms.get('mapping-form')?.values;
  if (JSON.stringify(draft.modelMappings) !== JSON.stringify(state.settings.modelMappings) || mapping?.mappingModel?.trim() || mapping?.mappingId?.trim()) changed.add('mappings');
  return changed.size;
}
function mappingDirty() {
  const values = settingsForms.get('mapping-form')?.values;
  return Boolean(values?.mappingModel?.trim() || values?.mappingId?.trim());
}
function dirtyGeneralPage() {
  return [...settingsForms].find(([key, form]) => key.startsWith('general-form:') && configKey(form.values) !== configKey(form.baseline))?.[0].split(':')[1];
}
async function revealDraft(section) {
  if (section === 'prices') {
    await openSettings({ category: 'prices' });
    const details = $('#model-mapping-section');if (details) details.open = true;
    $('#field-mappingModel')?.focus();
  } else {
    await openSettings({ category: 'general', section });
    $('#general-form [aria-invalid=true],#general-form input:not([type=hidden])')?.focus();
  }
}
function updateSettingsSaveBar() {
  const count = settingsChangeCount(),bar = $('#settings-save-bar');if (!bar) return;
  const prices = state.settingsTab === 'prices',general = dirtyGeneralPage();
  const currentGeneral = state.settingsTab === 'general' && state.generalTab === general;
  const failure = prices ? mappingFailure?.message : currentGeneral || !general ? state.saveError : '';
  const mapping = mappingDirty() || mappingFailure;
  const destination = !prices && mapping && !currentGeneral ? 'prices' : !currentGeneral && !(prices && mapping) ? general : null;
  const label = bar.querySelector('.settings-draft-label');
  bar.dataset.dirty = String(count > 0);bar.dataset.status = failure ? 'error' : state.settingsCommitting ? 'saving' : 'saved';
  if (prices) updatePriceDirtyBar(false);
  label.textContent = state.settingsCommitting ? AieyesI18n.t("正在保存…") : destination === 'prices' ? AieyesI18n.t("模型价格有未保存的映射") : destination ? AieyesI18n.t("常规设置有未保存输入") : count ? AieyesI18n.t("当前表单有未保存输入") : state.savedAt ? AieyesI18n.t("已保存 · ") + timeLabel(state.savedAt) : '';
  if (failure) AieyesUI.showError(label, failure, AieyesI18n.t("保存失败，输入已保留"));
  bar.hidden = !label.textContent;
  const back = bar.querySelector('#settings-return-draft');
  back.hidden = !destination || !!failure;back.onclick = () => revealDraft(destination);
  const retry = bar.querySelector('#settings-retry-save');
  retry.hidden = !failure;retry.disabled = state.settingsCommitting || state.busy;
  retry.onclick = prices ? () => submitMapping(mappingFailure?.reprice) : scheduleGeneralSave;
}
function collectGeneralDraft(next, forms) {
  if (!forms) {captureSettingsForms();forms = [...settingsForms].filter(([key]) => key.startsWith('general-form:'));}
  for (const [formKey, { values, baseline }] of forms) {
    const changed = (key) => Object.hasOwn(values, key) && values[key] !== baseline[key];
    const data = new FormData();for (const [key, value] of Object.entries(values)) data.set(key, value);
    for (const [field, key] of [['needsInputSound', 'needsInput'], ['completeSound', 'complete']]) if (changed(field)) next.sessionSounds = { needsInput: true, complete: true, ...next.sessionSounds, [key]: data.get(field) === 'true' };
    for (const key of ['needsInputTone', 'completeTone']) if (changed(key)) next.sessionSounds = { ...next.sessionSounds, [key]: values[key] };
    if (changed('soundVolume')) next.sessionSounds = { ...next.sessionSounds, volume: Math.min(100, Math.max(0, Number(values.soundVolume))) / 100 };
    if (changed('quotaAutoResume')) next.quotaAutoResume = Boolean(values.quotaAutoResume);
    for (const [field, key] of [['unexpectedResetNotification', 'unexpected'], ['naturalResetNotification', 'natural']]) if (changed(field)) next.quotaResetNotifications = { unexpected: true, natural: false, ...next.quotaResetNotifications, [key]: data.get(field) === 'true' };
    if (['serverAlertsEnabled', 'serverAlertCpu', 'serverAlertMemory', 'serverAlertDuration'].some(changed)) {
      const current = { enabled: false, cpuPercent: 90, memoryPercent: 90, durationSeconds: 300, ...next.serverAlerts },number = (key, fallback) => changed(key) && Number.isFinite(Number(values[key])) ? Number(values[key]) : fallback;
      next.serverAlerts = { ...current, enabled: changed('serverAlertsEnabled') ? data.get('serverAlertsEnabled') === 'true' : current.enabled, cpuPercent: number('serverAlertCpu', current.cpuPercent), memoryPercent: number('serverAlertMemory', current.memoryPercent), durationSeconds: number('serverAlertDuration', current.durationSeconds) };
    }
    if (changed('historyShowDeletedAccounts')) next.historyShowDeletedAccounts = data.get('historyShowDeletedAccounts') === 'true';
    if (changed('preciseCounting')) next.preciseCounting = data.get('preciseCounting') === 'true';
    if (changed('hideFreeQuotaCards')) next.hideFreeQuotaCards = data.get('hideFreeQuotaCards') === 'true';
    if (['menuQuotaRingEnabled', 'menuQuotaRingFirst', 'menuQuotaRingSecond'].some(changed)) {
      const picked = [values.menuQuotaRingFirst, values.menuQuotaRingSecond].filter((value, index, all) => value && all.indexOf(value) === index);
      next.menuQuotaRing = { enabled: data.get('menuQuotaRingEnabled') === 'true', values: picked };
    }
    for (const [field, key] of [['appearanceLanguage', 'language'], ['appearanceTheme', 'theme'], ['appearanceAccent', 'accent'], ['appearanceStyle', 'style'], ['appearanceChartPalette', 'chartPalette'], ['appearanceChartContrast', 'chartContrast']]) if (changed(field)) next.appearance = { theme: 'system', accent: 'indigo', chartPalette: 'classic', chartContrast: 'high', style: 'default', ...next.appearance, [key]: values[field] };
    if (Object.hasOwn(values, 'appMode') && Object.keys(values).some((key) => key.startsWith('app') && changed(key))) next.proxy = proxyValue(data, 'app');
    if (changed('proxyTestUrls')) next.proxyTestUrls = values.proxyTestUrls.split(',').map((v) => v.trim()).filter(Boolean);
    for (const [key, min, label] of [['refreshSeconds', 5, AieyesI18n.t("额度查询")], ['historyRefreshSeconds', 10, AieyesI18n.t("Agent 记录")], ['serverForegroundRefreshSeconds', 2, AieyesI18n.t("服务器前台")], ['serverRefreshSeconds', 2, AieyesI18n.t("服务器后台")]]) {
      if (!changed(key)) continue;const value = Number(values[key]);
      if (!Number.isInteger(value) || value < min || value > 86400) {const input = $('#field-' + key);input?.setAttribute('aria-invalid', 'true');if (input && document.activeElement === document.body) input.focus();const error = new Error(AieyesI18n.t("{0} 刷新间隔范围为 {1}–86400 秒，草稿已保留", label, min));error.field = 'field-' + key;throw error;}
      $('#field-' + key)?.removeAttribute('aria-invalid');next[key] = value;
    }
  }
  return next;
}
async function saveAllSettings({ clearForms = true, refresh = true, section = state.settingsTab } = {}) {
  if (state.settingsCommitting) throw new Error(AieyesI18n.t("配置正在保存"));
  captureSettingsForms();
  const submittedMapping = configKey(settingsForms.get('mapping-form')?.values);
  const generalForms = structuredClone([...settingsForms].filter(([key]) => key.startsWith('general-form:')));
  const next = section === 'prices' ? mappingDraft(structuredClone(state.settings)) : section === 'general' ? collectGeneralDraft(structuredClone(state.settings), generalForms) : structuredClone(draftSettings());
  if (section === 'general' && configKey(next) === configKey(state.settings)) {state.saveError = '';settleGeneralForms(generalForms);updateSettingsSaveBar();return true;}
  state.settingsCommitting = true;updateSettingsSaveBar();
  try {
    await saveSettings(next, { refresh: false, section, submittedForms: section === 'general' ? generalForms : null });
    captureSettingsForms();
    if (section === 'general') settleGeneralForms(generalForms);else
    if (clearForms && section === 'prices') settleMapping(submittedMapping);
    if (refresh) void loadDashboard().catch((error) => notify(AieyesI18n.t("配置已保存，概览刷新失败：") + String(error), 'error'));
    if (state.page === 'settings' && state.settingsTab === section && section !== 'general' && clearForms) renderSettings(false);
    return true;
  } finally {state.settingsCommitting = false;scheduleRefreshes();updateSettingsSaveBar();updateRescanStatus();}
}
function settleGeneralForms(submittedForms) {
  captureSettingsForms();
  rebaseGeneralForms(state.settings, new Map(submittedForms));
  updateChartPalettePreview();
}
function rebaseGeneralForms(saved, submitted = new Map()) {
  for (const [key, draft] of settingsForms) {
    if (!key.startsWith('general-form:')) continue;
    const template = document.createElement('template');template.innerHTML = generalSettingsHTML(saved, key.slice('general-form:'.length));
    const fresh = template.content.querySelector('#general-form');if (!fresh) continue;
    const baseline = AieyesUI.formValues(fresh),values = { ...baseline },before = submitted.get(key)?.values ?? draft.baseline;
    for (const [field, value] of Object.entries(draft.values)) if (value !== before[field]) values[field] = value;
    const dirty = configKey(values) !== configKey(baseline);
    if (dirty) settingsForms.set(key, { values, baseline });else settingsForms.delete(key);
    const form = $('#general-form');if (!form || settingsFormKey(form) !== key) continue;
    AieyesUI.restoreForm(form, values);syncAccentName();applyStyleLock();updateTrayPreview();form.dataset.draftBaseline = JSON.stringify(baseline);form.dataset.dirty = String(dirty);
    const label = form.querySelector('.draft-state');if (label) label.textContent = dirty ? AieyesI18n.t("未保存 · 切页保留草稿") : '';
  }
}
function discardAllSettings() {
  state.settingsDraft = null;state.settingsBaseline = null;settingsForms.clear();mappingFailure = null;state.saveError = '';renderSettings(false);
}
function savedFeedback(section) {return `<span class="saved-feedback" data-save-section="${section}" role="status">${state.savedSection === section && state.savedAt ? AieyesI18n.t("已保存 · ") + timeLabel(state.savedAt) : ''}</span>`;}
function markSaved(section = state.settingsTab) {
  state.savedAt = Date.now();state.savedSection = section;if (section === 'general') state.saveError = '';
  // A later successful save makes an earlier save error stale.
  if ($('#message')?.dataset.source === 'save') notify('');
  const message = AieyesI18n.t("已保存 · ") + timeLabel(state.savedAt);
  document.querySelectorAll('.saved-feedback').forEach((el) => {if (el.dataset.saveSection === state.savedSection) {el.textContent = AieyesI18n.message(message);delete el.dataset.status;}});
  updateSettingsSaveBar();
}

function option(value, label, current) {return `<option value="${escapeHTML(value)}" ${String(value) === String(current) ? 'selected' : ''}>${escapeHTML(label)}</option>`;}
// Previous-period change and a sparkline of the selected days; both are omitted when not meaningful.
function sparkline(values, label) {
  const width = 120,height = 24,max = Math.max(...values),min = Math.min(0, ...values),span = max - min || 1;
  const points = values.map((v, i) => `${(i / (values.length - 1) * width).toFixed(1)},${(height - (v - min) / span * (height - 2) - 1).toFixed(1)}`).join(' ');
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${escapeHTML(label)}"><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
}
function periodDetail(d, metric) {
  const change = AieyesUI.periodChange(d.comparison, metric),series = AieyesUI.rangeSeries(d.trendDays, d.comparison, metric);
  if (!change && series.length < 2) return '';
  const text = change ? `<span class="period-change" data-period-change="${metric}" data-direction="${change.direction ?? ''}" title="${escapeHTML(change.title)}">${escapeHTML(change.text)}${change.note ? `<span class="period-open"> · ${escapeHTML(change.note)}</span>` : ''}</span>` : '<span></span>';
  return text + (series.length >= 2 ? sparkline(series, AieyesI18n.t("所选日期每日走势")) : '');
}
function stat(label, value, detail, icon) {
  icon = uiIcon({ '✧': 'sparkle', '▱': 'terminal', '↗': 'trend', '$': 'money' }[icon] ?? 'sparkle');
  return `<div class="stat"><div class="stat-label"><span>${label}</span><b>${icon}</b></div><div class="stat-value">${value}</div>${detail ? `<small>${detail}</small>` : ''}</div>`;}
function render() {
  if ($('#health-calculating')) hideHeatTooltip(true);
  window.AieyesMotion?.captureNavigation();
  captureSettingsForms();savePanelView();
  const nextKey = viewKey(),changing = renderedViewKey !== nextKey;
  document.querySelectorAll('[data-page]').forEach((b) => {const active = b.dataset.page === state.page;b.classList.toggle('active', active);if (active) b.setAttribute('aria-current', 'page');else b.removeAttribute('aria-current');});
  const title = $('#title');if (title) title.textContent = { agent: AieyesI18n.t("总览"), analysis: AieyesI18n.t("用量分析"), servers: AieyesI18n.t("服务器"), sessions: AieyesI18n.t("会话"), settings: AieyesI18n.t("设置"), setup: AieyesI18n.t("配置向导") }[state.page];
  for (const id of ['live-sessions']) {const el = $('#' + id);if (el) el.hidden = state.page !== 'agent';}
  $('#content')?.toggleAttribute('data-settings-general', state.page === 'settings' && state.settingsTab === 'general');
  updateActivity();if (!state.settings) return;
  window.AieyesTheme?.apply(state.settings.appearance);
  if (state.page === 'agent') renderOverview();else if (state.page === 'analysis') renderAnalysis();else if (state.page === 'servers') renderServers();else if (state.page === 'sessions') window.AieyesSessionsPage.render();else if (state.page === 'setup') window.AieyesSetup?.render();else renderSettings();
  window.AieyesSetup?.returnBar();syncNavigation();const refreshMenu = document.querySelector('header .refresh-wrap');if (refreshMenu) {
    refreshMenu.hidden = !['agent', 'analysis', 'servers'].includes(state.page);
    const servers = state.page === 'servers';
    refreshMenu.querySelector('#refresh-page').hidden = servers;
    const menu = refreshMenu.querySelector('#refresh');
    if (servers && !menu.querySelector('.refresh-options-label')) {
      const label = document.createElement('span');
      label.className = 'refresh-options-label';
      label.textContent = AieyesI18n.t("更多刷新选项");
      menu.prepend(label);
    } else if (!servers) menu.querySelector('.refresh-options-label')?.remove();
  }window.AieyesSessions?.visibility();
  renderedViewKey = nextKey;if (changing || state.restorePosition === nextKey) {restoreView(viewPreferences.position(nextKey));if (['settings', 'servers', 'sessions'].includes(state.page) || state.dashboard) state.restorePosition = null;}
  updateHeadingIndicators();revealAccount();window.AieyesWhatsNew?.sync();
}
function attention(reason, action, id) {return `<div class="attention" role="status">${uiIcon('attention')}<span>${escapeHTML(AieyesI18n.message(reason))}</span><button id="${id}" type="button">${action}</button></div>`;}
function bindAttention() {if ($('#pricing-attention')) $('#pricing-attention').onclick = openPricing;if ($('#sampling-attention')) $('#sampling-attention').onclick = openSampling;}

// Balances read as one amount with its currency sign (¥230.56); unknown currencies keep their code.
function balanceText(currency, amount) {const sign = { CNY: '¥', RMB: '¥', USD: '$', EUR: '€', GBP: '£', JPY: '¥' }[String(currency ?? '').toUpperCase()];return sign ? sign + amount : [currency, amount].filter((v) => v != null && v !== '').join(' ');}
function creditBalance(q, record, compact = false) {
  const balance = q.credits?.unlimited ? AieyesI18n.t("无限") : q.credits?.balance != null ? creditAmount(q.credits.balance) + ' credits' : q.credits?.hasCredits ? AieyesI18n.t("数量未知") : '—';
  const amount = Number(q.credits?.balance),value = record?.valuePer1000;
  const valid = !q.credits?.unlimited && q.credits?.balance != null && creditAmount(q.credits.balance) !== '—' && Number.isFinite(amount) && record?.status !== 'pending' && Number.isFinite(value) && Number.isFinite(amount * value / 1000);
  const full = balance + (valid ? ' ≈ ' + money(Math.round((amount * value / 1000 + Number.EPSILON * Math.abs(amount * value / 1000)) * 100) / 100) + ' USD' : '');
  const usd = valid ? `<span class="credit-usd">${AieyesI18n.t("≈ {0}", money(Math.round((amount * value / 1000 + Number.EPSILON * Math.abs(amount * value / 1000)) * 100) / 100))}</span>` : '';
  return `<span class="credit-balance" data-quota-type="credits" title="${escapeHTML(AieyesI18n.t("余额 ") + full + ' · ' + (q.creditsUpdatedAt ? AieyesI18n.t("更新于 ") + date(q.creditsUpdatedAt) : AieyesI18n.t("尚未取得 credits 信息")))}"><span class="credit-label">${uiIcon('credit')}${AieyesI18n.t("Credits 余额")}</span> <strong>${balance.replace(/ credits$/, '')}</strong>${usd ? ' ' + usd : ''}</span>`;
}
function creditRow(q, record, history = []) {
  const records = history.length ? history : record ? [record] : [],entry = AieyesUI.estimateEntries(records, true)[0];
  const title = entry ? `1000 credits ≈ ${money(entry.value)} USD · ${date(entry.record.checkpointAt)}` : AieyesI18n.t("开始采样以估算 credits 价值");
  return `<div class="credit-row">${creditBalance(q, record)}</div><button class="credit-estimate-entry estimate-entry" data-quota-type="credits" data-credit-estimate="${escapeHTML(q.provider + ':' + q.accountId)}" title="${escapeHTML(title)}">${uiIcon('trend')}<span>${escapeHTML(AieyesUI.creditEstimateLine(records))}</span>${uiIcon('right')}</button>${estimateNotice(AieyesUI.canonicalEstimates(records)[0], true)}`;
}
function tokenSummary(summary, inline = false) {
  return `<div class="token-summary"><button type="button" id="token-summary" title="${AieyesI18n.t("总 Token：{0}", summary.total.toLocaleString(AieyesI18n.locale))}" aria-expanded="false" aria-controls="token-popover" aria-label="${AieyesI18n.t("总 Token，点击查看详情")}">${inline ? 'Token <strong>' + compact(summary.total) + '</strong>' : stat(AieyesI18n.t("总 Token"), compact(summary.total) + ' <span class="token-rate">(' + pct(cacheRate(summary.tokens)) + ')</span>', '', '✧')}</button><div id="token-popover" popover="manual" role="region" aria-label="${AieyesI18n.t("Token 细分")}" hidden>${cacheCard(summary.tokens).replace('class="stat cache-card"', 'class="card cache-card"')}${helpHTML(AieyesI18n.t("缓存读取命中率"), AieyesI18n.t("缓存读取 ÷（普通输入＋缓存读取＋缓存写入），不包含输出 Token。"))}</div></div>`;
}
function closeTokenSummary() {
  const popover = $('#token-popover');if (popover) {if (popover.matches(':popover-open')) popover.hidePopover();popover.hidden = true;}
  $('#token-summary')?.setAttribute('aria-expanded', 'false');
}
function positionTokenSummary() {
  const popover = $('#token-popover'),button = $('#token-summary');if (!popover || popover.hidden || !button) return;
  const anchor = button.getBoundingClientRect(),area = $('.panel-body')?.getBoundingClientRect(),top = area?.top ?? 0,bottom = area?.bottom ?? innerHeight;
  popover.style.maxHeight = Math.max(120, bottom - top - 16) + 'px';
  popover.style.left = Math.max(8, Math.min(innerWidth - popover.offsetWidth - 8, anchor.left)) + 'px';
  popover.style.top = Math.max(top + 8, anchor.bottom + popover.offsetHeight + 6 <= bottom ? anchor.bottom + 6 : anchor.top - popover.offsetHeight - 6) + 'px';
}
function bindTokenSummary() {
  const button = $('#token-summary');if (!button) return;
  button.onmousedown = (event) => event.preventDefault();
  button.onclick = () => {const popover = $('#token-popover');if (!popover.hidden) {closeTokenSummary();return;}popover.hidden = false;popover.showPopover();positionTokenSummary();button.setAttribute('aria-expanded', 'true');};
}
document.addEventListener('scroll', positionTokenSummary, { capture: true, passive: true });
window.addEventListener('resize', positionTokenSummary);
document.addEventListener('pointerdown', (event) => {if (!event.target.closest('.token-summary')) closeTokenSummary();});
// One Escape closes only the token details, not the panel behind them, and returns focus to the trigger.
document.addEventListener('keydown', (event) => {if (event.key !== 'Escape' || $('#token-popover')?.hidden !== false) return;event.preventDefault();event.stopPropagation();closeTokenSummary();$('#token-summary')?.focus({ preventScroll: true });}, true);

// Today's usage: one bar shows how the total splits into input, output and cache, so no popover is needed to read it.
function tokenPartSpecs(t, includeEmptyCacheWrite = false) {
  const colors = chartColors();
  const defs = [
    { key: 'input', slot: 0, label: AieyesI18n.t("输入"), fullLabel: AieyesI18n.t("普通输入"), value: t?.input || 0 },
    { key: 'output', slot: 1, label: AieyesI18n.t("输出"), fullLabel: AieyesI18n.t("输出"), value: t?.output || 0 },
    { key: 'cacheRead', slot: 2, label: AieyesI18n.t("缓存读取"), fullLabel: AieyesI18n.t("缓存读取"), value: t?.cacheRead || 0 },
    { key: 'cacheWrite', slot: 3, label: AieyesI18n.t("缓存写入"), fullLabel: AieyesI18n.t("缓存写入"), value: t?.cacheWrite || 0 },
  ].map((p) => ({ ...p, color: colors[p.slot % colors.length] }));
  return includeEmptyCacheWrite ? defs : defs.filter((p) => p.key !== 'cacheWrite' || p.value > 0);
}
function stackedSegmentsHTML(items, total) {
  if (!(total > 0)) return '';
  return items
    .filter((item) => item.value > 0)
    .map((item) => {
      const share = (item.value / total * 100).toFixed(4);
      const part = item.part ? ` data-token-part="${escapeHTML(item.part)}"` : '';
      const title = item.title ? ` title="${escapeHTML(item.title)}"` : '';
      return `<i${part} style="flex:${share} 1 0;background:${item.color}"${title}></i>`;
    })
    .join('');
}
function tokenComposition(t) {
  const parts = tokenPartSpecs(t, false);
  const total = parts.reduce((sum, p) => sum + p.value, 0);
  if (!(total > 0)) return '';
  const legend = parts.map((p) => `<span data-token-part="${p.key}" style="--part:${p.color}" title="${escapeHTML(p.label)} · ${p.value.toLocaleString(AieyesI18n.locale)} Token">${escapeHTML(p.label)} <b>${compact(p.value)}</b></span>`).join('');
  const segments = stackedSegmentsHTML(parts.map((p) => ({ part: p.key, value: p.value, color: p.color, title: `${p.label} · ${p.value.toLocaleString(AieyesI18n.locale)} Token` })), total);
  return `<div class="token-composition"><span class="token-composition-bar" role="img" aria-label="${escapeHTML(parts.map((p) => p.label + ' ' + compact(p.value)).join('，'))}">${segments}</span><span class="token-composition-legend">${legend}<span class="token-composition-hit">${AieyesI18n.t("读取命中率")} <b>${pct(cacheRate(t))}</b></span></span></div>`;
}
function cacheCard(t) {return `<div class="stat cache-card"><div class="token-breakdown">${[[AieyesI18n.t("普通输入"), t.input], [AieyesI18n.t("输出"), t.output], [AieyesI18n.t("缓存读取"), t.cacheRead], [AieyesI18n.t("缓存写入"), t.cacheWrite]].map(([label, value]) => `<div><span>${label}</span><strong title="${value.toLocaleString(AieyesI18n.locale)} Token">${compact(value)}</strong></div>`).join('')}<div class="cache-hit"><span title="${AieyesI18n.t("缓存读取 ÷（普通输入＋缓存读取＋缓存写入）")}">${AieyesI18n.t("读取命中率")}</span><strong>${pct(cacheRate(t))}</strong></div></div></div>`;}

// Credit-only records keep cost unknown; subscription Credits stay in account cards.
const hasNativeCredits = (usage) => Object.values(usage?.nativeCredits ?? {}).some(row => row.requests > 0);
const equivalentCostAvailable = (usage) => usage.pricedTokens > 0 || !usage.total && !hasNativeCredits(usage);

const cacheRate = (t) => {const input = t.input + t.cacheRead + t.cacheWrite;return input ? t.cacheRead / input * 100 : null;};
const missingLabels = (gap) => [['input', AieyesI18n.t("输入")], ['output', AieyesI18n.t("输出")], ['cacheRead', AieyesI18n.t("缓存读取")], ['cacheWrite', AieyesI18n.t("缓存写入")]].filter(([k]) => gap.tokens[k] > 0).map(([, label]) => label).join('、');
function bindPricingGaps() {
  document.querySelectorAll('[data-gap-price]').forEach((b) => b.onclick = () => {const g = state.dashboard.pricingGaps[Number(b.dataset.gapPrice)];editPrice(state.prices.find((p) => p.id === (state.settings.modelMappings[g.model] ?? g.priceId ?? g.model)) ?? { id: state.settings.modelMappings[g.model] ?? g.priceId ?? g.model, name: g.model });});
  document.querySelectorAll('[data-gap-reference]').forEach((b) => b.onclick = () => {const g = state.dashboard.pricingGaps[Number(b.dataset.gapReference)];void referencePrices(g.model, modelName(g.model));});
  document.querySelectorAll('[data-gap-map]').forEach((b) => b.onclick = () => {const g = state.dashboard.pricingGaps[Number(b.dataset.gapMap)];$('#model-mapping-section').open = true;$('#field-mappingModel').value = g.model;$('#field-mappingId').value = state.settings.modelMappings[g.model] ?? g.priceId ?? '';$('#field-mappingId').focus();});
}
function refreshPricingGaps() {
  const previous = document.querySelector('.pricing-gaps');
  const html = gapList();
  if (previous) previous.outerHTML = html;
  else if (html) document.querySelector('.prices-list')?.insertAdjacentHTML('beforebegin', html);
  bindPricingGaps();
}
function gapList() {
  const gaps = (state.dashboard?.pricingGaps ?? []).filter((g) => !AieyesUI.pricingGapResolved(g, state.prices, state.settings.modelMappings));
  return gaps.length ? `<div class="card pricing-gaps"><h2>${AieyesI18n.t("待计价模型")}</h2>${gaps.map((g) => `<div class="list-row"><div class="row-body"><strong>${escapeHTML(modelName(g.model))}</strong><small>${AieyesI18n.t("缺少{0} · {1} Token", missingLabels(g), compact(g.unpricedTokens))}</small></div><button data-gap-reference="${state.dashboard.pricingGaps.indexOf(g)}" title="${AieyesI18n.t("为未计价的模型名自动匹配参考价格")}">${AieyesI18n.t("自动匹配价格")}</button><button data-gap-map="${state.dashboard.pricingGaps.indexOf(g)}" title="${AieyesI18n.t("将日志模型名对应到 OpenRouter 模型 ID")}">${AieyesI18n.t("映射")}</button><button data-gap-price="${state.dashboard.pricingGaps.indexOf(g)}" title="${AieyesI18n.t("为缺失计价的模型补充价格")}">${AieyesI18n.t("补充价格")}</button></div>`).join('')}</div>` : '';
}
async function openPricing() {
  if (PANEL) {window.__TAURI__.core.invoke('desktop_action', { action: 'prices' }).catch((e) => notify(String(e), 'error'));return;}
  await openSettings({ category: 'prices' });
}
function rangeLabel(value = state) {return value.dateRange?.kind === 'all' ? AieyesI18n.t("所有") : value.dateRange?.kind === 'custom' ? AieyesI18n.t("{0} 至 {1}", value.dateRange.start, value.dateRange.end) : value.days === 1 ? AieyesI18n.t("今日") : AieyesI18n.t("最近 {0} 天", value.days);}
function localISODate(date = new Date()) {return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');}
function rangeSelectHTML() {
  const selected = state.dateRange?.kind ?? state.days;
  return `<div class="range-controls"><select id="days" aria-label="${AieyesI18n.t("时间范围")}">${[1, 7, 30, 90, 365].map((n) => option(n, n === 1 ? AieyesI18n.t("今日") : n === 365 ? AieyesI18n.t("最近一年") : AieyesI18n.t("最近 {0} 天", n), selected)).join('')}${option('all', AieyesI18n.t("所有"), selected)}${option('custom', AieyesI18n.t("自定义日期"), selected)}</select>${state.dateRange?.kind === 'custom' ? `<div class="custom-date-controls"><label>${AieyesI18n.t("开始")}<input id="range-start" type="date" value="${escapeHTML(state.dateRange.start)}" aria-label="${AieyesI18n.t("开始日期")}"></label><label>${AieyesI18n.t("结束")}<input id="range-end" type="date" value="${escapeHTML(state.dateRange.end)}" aria-label="${AieyesI18n.t("结束日期")}"></label><button type="button" id="range-apply">${AieyesI18n.t("应用日期")}</button></div>` : ''}</div>`;
}
function bindRangeControl() {
  $('#days').onchange = async (event) => {
    const value = event.target.value;
    if (value === 'all') state.dateRange = { kind: 'all' };else
    if (value === 'custom') {const start = new Date();start.setDate(start.getDate() - 6);state.dateRange = { kind: 'custom', start: localISODate(start), end: localISODate() };} else
    {state.dateRange = null;state.days = Number(value);}
    await changeFilters();
  };
  if ($('#range-apply')) $('#range-apply').onclick = async () => {
    const start = $('#range-start'),end = $('#range-end');
    if (!start.value || !end.value || !start.checkValidity() || !end.checkValidity() || start.value > end.value) {notify(AieyesI18n.t("请输入有效日期，开始日期不能晚于结束日期。"), 'error');return;}
    await changeFilters({ dateRange: { kind: 'custom', start: start.value, end: end.value } });
  };
}
function analysisLegend(rows, models, cost) {
  const totals = new Map();
  for (const {model,usage} of rows ?? []) totals.set(model, (totals.get(model) ?? 0) + (cost ? usage.cost ?? 0 : usage.total ?? 0));
  const sorted = [...models].sort((a,b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
  const item = m => `<button data-trend-model="${escapeHTML(m)}" aria-label="${AieyesI18n.t("显示或隐藏模型 {0}", escapeHTML(modelName(m)))}"><i style="background:${color(m)}"></i>${escapeHTML(modelName(m))}</button>`;
  const more = sorted.slice(5);
  return `<div class="model-legend" role="group" aria-label="${AieyesI18n.t("模型图例")}"><div class="model-key">${sorted.slice(0,5).map(item).join('')}</div>${more.length ? `<details data-persist-disclosure="analysis:more-models" ${disclosureOpen('analysis:more-models', false) ? 'open' : ''}><summary>${AieyesI18n.t("其他模型（{0}）",more.length)}</summary><div class="model-key">${more.map(item).join('')}</div></details>` : ''}</div>`;
}
function renderAnalysis() {
  const d = state.dashboard;if (!d) {$('#content').innerHTML = `<p class="muted" role="status">${AieyesI18n.t("正在读取用量…")}</p>`;return;}
  window.AieyesMotion?.captureNavigation();
  if (PANEL) {renderAgentPanel(d);return;}
  const view = rememberView();
  if (healthView.active) return renderModelHealth(d.modelHealth);
  const applied = state.appliedFilters ?? state;
  const today = !applied.dateRange && applied.days === 1;
  const s = d.summary,t = s.tokens,models = d.models.filter(row => row.total > 0);
  const account = historicalAccounts().find((a) => a.provider + ':' + a.id === state.accountKey);
  const sources = state.settings.sources.filter((src) => {const ids = d.sources.find((s) => s.id === src.id)?.accountIds ?? [src.accountId];return (!state.provider || AieyesUI.sameAgent(src.provider, state.provider)) && (!state.accountKey || (state.accountKey === 'none' ? ids.includes('') : src.provider === account?.provider && ids.includes(account?.id)));});
  const trendModels = [...new Set(d.dayModels.filter(r => r.usage.total > 0).map((r) => r.model))].sort();
  $('#title').textContent = AieyesI18n.t("用量分析");
  $('#content').innerHTML = `${state.settings.sources.length ? '' : onboarding()}<div class="filters analysis-filters"><div class="analysis-primary">${analysisSwitch()}${rangeSelectHTML()}</div><select id="provider" aria-label="Agent">${option('', AieyesI18n.t("全部 Agent"), state.provider)}${AieyesUI.usageProviders().map((k) => option(k, providers[k], state.provider)).join('')}</select><select id="source" aria-label="${AieyesI18n.t("数据源")}">${option('', AieyesI18n.t("全部数据源"), state.sourceId)}${sources.map((s) => option(s.id, AieyesUI.sourceLabel(s, state.settings.hosts), state.sourceId)).join('')}</select><select id="model" aria-label="${AieyesI18n.t("模型")}">${option('', AieyesI18n.t("全部模型"), state.model)}${[...new Set([...(d.modelOptions ?? trendModels), ...(state.model ? [state.model] : [])])].map((m) => option(m, modelName(m), state.model)).join('')}</select></div><div class="card actions" role="alert" id="analysis-query-error" hidden></div>
  ${s.total > 0 && s.pricedTokens < s.total ? attention(AieyesI18n.t("计价未完成：部分 Token 缺少价格"), AieyesI18n.t("补充价格"), 'pricing-attention') : ''}
  <div class="section-head overview-heading"><h2>${!state.dateRange && state.days === 1 ? AieyesI18n.t("今日概览") : AieyesI18n.t("使用概览")} ${refreshIndicator('scan')}</h2></div>
  <div class="stats">${stat(AieyesI18n.t("总 Token"), compact(s.total), periodDetail(d, 'tokens'), '✧')}${stat(AieyesI18n.t("API 等价成本") + (s.total > 0 && s.pricedTokens < s.total ? ` <button id="repair-pricing" class="pricing-alert" aria-label="${AieyesI18n.t("计价未完成，设置模型价格")}" title="${AieyesI18n.t("部分 Token 尚未计价")}">!</button>` : ''), equivalentCostAvailable(s) ? money(s.cost) : '—', periodDetail(d, 'cost'), '$')}</div>${cacheCard(t)}
  <div class="section-head"><h2>${AieyesI18n.t("使用趋势")}</h2><div id="cost-mode" class="metric-picker" role="group" aria-label="${AieyesI18n.t("统计指标")}"><button type="button" data-cost-mode="false" aria-pressed="${!state.cost}">Token</button><button type="button" data-cost-mode="true" aria-pressed="${state.cost}">${AieyesI18n.t("API 等价成本")}</button></div></div>
  <div class="chart-row"><div class="card"><h2>${today ? AieyesI18n.t("近 7 天趋势") : AieyesI18n.t("每日用量")}</h2><div class="trend-plot"><canvas id="trend" role="img" aria-label="${AieyesI18n.t("按模型堆叠的每日用量，下方有逐日数据")} · ${AieyesI18n.t("方向键选择日期，回车查看当天详情")}"></canvas><span class="trend-cursor" hidden></span></div>${analysisLegend(d.dayModels, trendModels, state.cost)}</div><div class="card"><div class="between"><h2>${today ? AieyesI18n.t("今日模型分布") : AieyesI18n.t("模型分布")}</h2><button id="model-rank" aria-pressed="${Boolean(state.modelRank)}">${AieyesI18n.t("排名条")}</button></div>${modelDistribution(models)}</div></div>
  ${samplingBanner(d)}
  <div class="card"><h2>${state.dateRange ? AieyesI18n.t("所选日期用量") : AieyesI18n.t("过去 365 天")}</h2>${state.dateRange ? yearlyHeatmapHTML(d.heatmap) : heatmapHTML(d.heatmap)}</div>
  `;
  bindSetup();
  bindAnalysisSwitch();
  $('#model-rank').onclick = () => {
    state.modelRank = !state.modelRank;
    $('#model-rank').setAttribute('aria-pressed', String(state.modelRank));
    $('#model-rank').closest('.card').querySelector('.pie-wrap').classList.toggle('ranked', state.modelRank);
  };
  $('#provider').onchange = async (e) => {state.provider = e.target.value;state.accountKey = '';state.sourceId = '';state.model = '';await changeFilters();};
  $('#source').onchange = async (e) => {state.sourceId = e.target.value;await changeFilters();};
  $('#model').onchange = async (e) => {state.model = e.target.value;await changeFilters();};
  bindRangeControl();
  document.querySelectorAll('[data-cost-mode]').forEach((button) => button.onclick = () => {state.cost = button.dataset.costMode === 'true';viewPreferences.save(dashboardScope(), state);renderAnalysis();document.querySelector(`[data-cost-mode="${state.cost}"]`)?.focus({ preventScroll: true });});
  if ($('#read-quotas')) $('#read-quotas').onclick = () => userRefresh('quotas');
  bindQuotaTools();bindAttention();
  if ($('#repair-pricing')) $('#repair-pricing').onclick = openPricing;
  shortenEmptyUsage(d);restoreView(view);
  bindAnalysis();markTrendGrowth();requestAnimationFrame(drawTrend);
  window.AieyesMotion?.didRender('analysis');
}
function renderOverview() {
  // Until the first result: the page's own outline (usage card, quota cards) so nothing jumps when it arrives.
  const d = state.dashboard;if (!d) {$('#content').innerHTML = `<div class="overview-skeleton" role="status" aria-label="${AieyesI18n.t("正在读取账户…")}"><div class="card skeleton-usage"></div><div class="skeleton-quotas">${'<div class="card quota-placeholder"></div>'.repeat(PANEL ? 2 : 3)}</div><span class="sr-only">${AieyesI18n.t("正在读取账户…")}</span></div>`;return;}
  const view = rememberView(),s = d.summary;
  if (!state.settings.sources.length && !state.settings.accounts.length && !s.total && !d.quotas?.length && !state.provider && !state.accountKey && !state.model && !state.sourceId) {
    $('#content').innerHTML = onboarding();
    bindSetup();restoreView(view);window.AieyesSessions?.visibility();window.AieyesMotion?.didRender('agent');
    return;
  }
  const enabledProviders = AieyesUI.overviewAgentProviders(state.settings);
  if (state.provider && !enabledProviders.includes(state.provider)) {void changeFilters({ provider: '', accountKey: '' });return;}
  const visibleProviders = enabledProviders.map((key) => [key, providers[key]]);
  const stop = visibleProviders.some(([key]) => key === state.provider) ? state.provider : '';
  const agentTabs = `<div class="agent-selector" role="group" aria-label="${AieyesI18n.t("选择 Agent")}" data-tab-overflow><div class="tab-scroller"><button data-overview-agent="" aria-pressed="${!state.provider}" tabindex="${stop ? -1 : 0}">${AieyesI18n.t("全部")}</button>${visibleProviders.map(([key, label]) => `<button data-overview-agent="${key}" data-provider="${key}" aria-pressed="${key === state.provider}" tabindex="${key === stop ? 0 : -1}">${escapeHTML(label)}</button>`).join('')}</div><button type="button" data-scroll-tabs="-1" aria-label="${AieyesI18n.t("向左查看更多")}" title="${AieyesI18n.t("向左查看更多")}">${uiIcon('left')}</button><button type="button" data-scroll-tabs="1" aria-label="${AieyesI18n.t("向右查看更多")}" title="${AieyesI18n.t("向右查看更多")}">${uiIcon('right')}</button></div>`;
  $('#content').innerHTML = `${state.settings.sources.length || state.settings.accounts.length ? '' : onboarding()}${agentTabs}<div class="overview-usage card"><div class="between usage-heading"><span class="muted usage-title">${AieyesI18n.t("今日用量 {0}", refreshIndicator('scan'))}</span><button id="open-detail" class="analysis-link">${AieyesI18n.t("查看分析 {0}", uiIcon('right'))}</button><span class="usage-actions">${s.total > 0 && s.pricedTokens < s.total ? `<button type="button" id="repair-pricing" class="pricing-alert" aria-label="${AieyesI18n.t("计价未完成，设置模型价格")}" title="${AieyesI18n.t("计价未完成：部分模型缺少价格，点击设置模型价格")}">!</button>` : ''}</span></div><div class="usage-inline">${tokenSummary(s, true)}<span>${AieyesI18n.t("API 等价成本 ")}<strong>${equivalentCostAvailable(s) ? money(s.cost) : '—'}</strong></span></div>${tokenComposition(s.tokens)}</div>${quotaSection(d)}${samplingBanner(d)}`;
  document.querySelectorAll('[data-overview-agent]').forEach((button) => button.onclick = () => changeFilters({ provider: button.dataset.overviewAgent, accountKey: '', sourceId: '', model: '' }));
  $('#open-detail').onclick = () => openAnalysis();
  if ($('#read-quotas')) $('#read-quotas').onclick = () => userRefresh('quotas');
  document.querySelectorAll('[data-add-quota]').forEach((b) => b.onclick = () => openSetup('quota'));
  document.querySelectorAll('[data-open-advanced]').forEach((b) => b.onclick = () => openSettings({ category: 'general', section: 'advanced' }));
  if ($('#repair-pricing')) $('#repair-pricing').onclick = openPricing;
  bindQuotaTools();bindAttention();bindTokenSummary();bindSetup();restoreView(view);window.AieyesSessions?.visibility();
  window.AieyesMotion?.didRender('agent');
}
function renderAgentPanel() {renderOverview();}
function shortenEmptyUsage(d) {
  if (d.summary.total || hasNativeCredits(d.summary) || (d.trendDays ?? []).some((day) => day.total || hasNativeCredits(day)) || (d.heatmap ?? []).some((day) => day.total || hasNativeCredits(day))) return;
  $('#content .stats')?.remove();$('#content > .cache-card')?.remove();
  if (!state.settings.sources.length) {$('#content .chart-row')?.remove();$('#trend')?.closest('.card')?.remove();$('#content .daily')?.closest('.card')?.remove();$('#content .heatmap')?.closest('.card')?.remove();$('#cost-mode')?.closest('.section-head')?.remove();return;}
  const trend = $('#trend'),chart = trend?.closest('.chart-row') ?? trend?.closest('.card');
  if (chart) {
    const usage = AieyesUI.usageSources(state.settings),fresh = AieyesUI.freshness(state.settings, d),filtered = Boolean(state.provider || state.accountKey || state.sourceId || state.model),onlyQuota = state.settings.sources.every((s) => s.provider === 'deepseek');
    const title = onlyQuota ? AieyesI18n.t("此来源提供账户额度") : fresh.failed ? AieyesI18n.t("记录同步失败") : filtered ? AieyesI18n.t("没有匹配的用量记录") : !fresh.timestamp ? AieyesI18n.t("尚未同步用量记录") : AieyesI18n.t("此时间范围暂无用量");
    const description = onlyQuota ? AieyesI18n.t("连接账户查看额度与余额；添加日志目录后分析用量。") : fresh.failed ? AieyesI18n.t("请在对应来源查看错误并重试，已有记录仍保留。") : filtered ? (state.dateRange?.kind === 'all' ? AieyesI18n.t("尝试清除筛选。") : AieyesI18n.t("尝试清除筛选或扩大时间范围。")) : !fresh.timestamp ? AieyesI18n.t("来源已配置，首次同步后将显示统计。") : state.dateRange?.kind === 'all' ? AieyesI18n.t("可以同步最新日志。") : AieyesI18n.t("可以扩大日期范围查看历史，或同步最新日志。");
    const empty = document.createElement('div');empty.className = 'card empty-usage';empty.innerHTML = AieyesUI.emptyStateHTML({ icon: fresh.failed ? 'warning' : onlyQuota ? 'credit' : 'trend', tone: fresh.failed ? 'warn' : '', title, message: description, compact: PANEL, action: `<div class="actions">${onlyQuota ? `<button id="empty-add-source">${AieyesI18n.t("添加日志来源")}</button>` : `<button id="empty-sync">${AieyesI18n.t("同步记录")}</button>${state.dateRange?.kind === 'all' ? '' : `<button id="empty-range">${AieyesI18n.t("查看所有日期")}</button>`}${filtered ? `<button id="empty-clear">${AieyesI18n.t("清除筛选")}</button>` : ''}`}</div>` });chart.replaceWith(empty);
    if ($('#empty-sync')) $('#empty-sync').onclick = () => userRefresh('scan');if ($('#empty-add-source')) $('#empty-add-source').onclick = () => openSetup();if ($('#empty-range')) $('#empty-range').onclick = () => changeFilters({ dateRange: { kind: 'all' } });if ($('#empty-clear')) $('#empty-clear').onclick = () => changeFilters({ provider: '', accountKey: '', sourceId: '', model: '' });
  }
  $('#cost-mode')?.closest('.section-head')?.remove();
  $('#content .daily')?.closest('.card')?.remove();
  $('#content .heatmap')?.closest('.card')?.remove();
}
let dailyState = null;
function dailyRowsHTML(days, byDay) {
  return days.map((day) => `<tbody data-agent-detail="day:${escapeHTML(day.key)}"><tr class="day"><th scope="row"><button data-day-toggle="${day.key}" aria-expanded="false" aria-label="${AieyesI18n.t("展开 {0} 的模型明细", day.key)}">${uiIcon('chevron')}${day.key}</button></th><td title="${day.total} Token">${compact(day.total)}</td><td>${pct(cacheRate(day.tokens))}</td><td>${equivalentCostAvailable(day) ? day.cost.toFixed(6) : '—'}</td></tr>${(byDay.get(day.key) ?? []).map((r) => `<tr class="day-model" hidden><th scope="row"><span>${escapeHTML(modelName(r.model))}</span></th><td title="${r.usage.total} Token">${compact(r.usage.total)}</td><td>${pct(cacheRate(r.usage.tokens))}</td><td>${equivalentCostAvailable(r.usage) ? r.usage.cost.toFixed(6) : '—'}</td></tr>`).join('')}</tbody>`).join('');
}
function dailyTable(days, rows) {
  const sorted = [...days].reverse(),byDay = new Map();for (const row of rows) {if (!(row.usage.total > 0)) continue;if (!byDay.has(row.day)) byDay.set(row.day, []);byDay.get(row.day).push(row);}
  const count = state.dateRange ? Math.min(31, sorted.length) : sorted.length;dailyState = { days: sorted, byDay, count };
  return `<div class="daily-table table-scroll" role="region" aria-label="${AieyesI18n.t("每日明细")}" tabindex="0"><table id="daily-usage"><thead><tr><th scope="col">${AieyesI18n.t("日期 / 模型")}</th><th scope="col">Token</th><th scope="col">${AieyesI18n.t("读取命中率")}</th><th scope="col">${AieyesI18n.t("已计价成本 USD")}</th></tr></thead>${dailyRowsHTML(sorted.slice(0, count), byDay)}</table>${count < sorted.length ? `<button data-more-days>${AieyesI18n.t("加载更多日期")}</button>` : ''}</div>`;
}
function bindMoreDays() {
  const button = document.querySelector('[data-more-days]');if (!button || !dailyState) return;const data = dailyState;
  button.onclick = () => {const next = Math.min(data.count + 31, data.days.length);button.previousElementSibling.insertAdjacentHTML('beforeend', dailyRowsHTML(data.days.slice(data.count, next), data.byDay));data.count = next;if (next === data.days.length) button.remove();bindDailyToggles();};
}


function estimateNotice(latest, credits = false) {
  if (!latest) return '';
  const values = credits ? [latest.valuePer1000] : [latest.fiveHourValue, latest.weeklyValue, latest.weeklyRatioValue];
  const issue = latest.status === 'pending' ? AieyesI18n.t("待确认") : values.some(Number.isFinite) ? '' : AieyesUI.estimateIssue(latest, '');
  return issue ? `<div class="estimate-notice muted">${escapeHTML(issue)}</div>` : '';
}
function estimatePeriodsHTML(records, quota, group) {
  return AieyesUI.estimateParts(records, quota, group).map(part => `<span class="estimate-period">${escapeHTML(part)}</span>`).join(' ');
}
function estimateEntry(q, records, group = '') {
  const entries = AieyesUI.estimateEntries(records, false, q, group),latest = AieyesUI.canonicalEstimates(records)[0];
  const title = entries.map((e) => `${e.label} ≈ ${money(e.value)} USD · ${date(e.record.checkpointAt)}`).join('；') || AieyesI18n.t("开始采样以估算额度价值");
  const help = AieyesUI.estimateHelp(q, records, group);
  return `<button class="estimate-entry quota-estimate-entry${latest ? ' sampling-entry' : ''}" data-estimate="${escapeHTML(q.provider + ':' + q.accountId)}" data-estimate-group="${escapeHTML(group)}" title="${escapeHTML(title + '；' + help)}">${uiIcon('trend')}<span class="estimate-inline">${estimatePeriodsHTML(records, q, group)}</span>${uiIcon('right')}</button>${estimateNotice(latest)}`;
}
function extraUsageHTML(wallet) {
  if (!wallet) return '';
  const amount = (value) => value == null ? AieyesI18n.t("未提供") : wallet.currency + ' ' + value;
  const limit = wallet.monthlyLimitEnabled === true ? AieyesI18n.t("月度上限 ") + amount(wallet.monthlyLimit) : wallet.monthlyLimitEnabled === false ? AieyesI18n.t("月度上限未启用") : AieyesI18n.t("月度上限状态未提供");
  return `<div class="quota-window extra-usage-wallet" data-extra-usage data-quota-type="extraUsage"><div class="between"><span>${AieyesI18n.t("额外用量余额")}</span><strong>${escapeHTML(amount(wallet.balance))}</strong></div><div class="between tiny muted balance-detail"><span>${AieyesI18n.t("钱包总额")}</span><span>${escapeHTML(amount(wallet.total))}</span></div><div class="between tiny muted balance-detail"><span>${AieyesI18n.t("本月扣费")}</span><span>${escapeHTML(amount(wallet.monthlyUsed))}</span></div><div class="tiny muted balance-detail">${escapeHTML(limit)}</div>${helpHTML(AieyesI18n.t("额外用量"), AieyesI18n.t("钱包与订阅额度分别计算"))}</div>`;
}
// Any provider whose windows share a group name is grouped, like Antigravity models.
function quotaGroupsWindows(q) { return AieyesQuotaRings.groupsWindows(q); }
function quotaMeterAmount(m, value) {
  if (!Number.isFinite(value)) return '—';
  const text = Number.isInteger(value) ? String(value) : value.toFixed(2);
  return m.unit === 'usd' ? '$' + text : m.unit === 'cny' ? '¥' + text : text;
}
function quotaMeterSummary(m, remainingOnly = false) {
  if (remainingOnly) {
    const balance = Number.isFinite(m.remaining) ? m.remaining : Number.isFinite(m.total) && m.usedKnown !== false ? Math.max(0, m.total - m.used) : null;
    if (balance == null && !Number.isFinite(m.total) && m.usedKnown !== false) return quotaMeterSummary(m);
    return quotaMeterAmount(m, balance) + (Number.isFinite(m.total) ? ' / ' + quotaMeterAmount(m, m.total) : '') + ' Credits';
  }
  const unit = { requests: AieyesI18n.t("次"), points: AieyesI18n.t("点"), credits: AieyesI18n.t("积分") }[m.unit] ?? '';
  const suffix = unit ? ' ' + unit : '';
  const usedKnown = m.usedKnown !== false;
  let text;
  if (usedKnown) text = (Number.isFinite(m.total) ? quotaMeterAmount(m, m.used) + ' / ' + quotaMeterAmount(m, m.total) : quotaMeterAmount(m, m.used)) + suffix;
  else text = Number.isFinite(m.remaining) ? AieyesI18n.t("剩余 ") + quotaMeterAmount(m, m.remaining) + suffix : '—';
  if (usedKnown && Number.isFinite(m.remaining)) text += AieyesI18n.t(" · 剩余 ") + quotaMeterAmount(m, m.remaining);
  if (Number.isFinite(m.overage) && m.overage > 0) text += AieyesI18n.t(" · 超额 ") + quotaMeterAmount(m, m.overage);
  if (m.estimated) text += AieyesI18n.t(" · 估算");
  return text;
}
function quotaMetersHTML(q) {
  const meters = AieyesQuotaRings.visibleMeters(q);
  if (!meters.length) return '';
  return `<div class="quota-meters">${meters.map((m) => {
    const fraction = m.usedKnown !== false && Number.isFinite(m.total) && m.total > 0 ? Math.min(Math.max(m.used / m.total, 0), 1) : null, label = ["qoder","qoder-cn"].includes(q.provider) ? AieyesQuotaRings.meterLabel(m) : AieyesI18n.message(m.label);
    return `<div class="quota-window quota-meter" data-quota-type="${escapeHTML(AieyesQuotaRings.meterType(m).id)}" data-meter="${escapeHTML(m.id)}"><div class="between tiny"><span>${escapeHTML(label)}</span><strong>${escapeHTML(quotaMeterSummary(m, AieyesQuotaRings.isCreditMeter(q,m)))}</strong></div>${fraction == null ? '' : resourceBar(100 - fraction * 100, AieyesI18n.t("{0}剩余额度", label), true)}${m.resetsAt ? `<div class="tiny muted">${AieyesI18n.t("重置 {0}", date(m.resetsAt))}</div>` : ''}</div>`;
  }).join('')}</div>`;
}
function quotaNoticeHTML(q) {
  const notice = typeof q.notice === 'string' ? q.notice.trim() : '';
  return notice ? `<p class="tiny muted quota-notice" data-quota-notice>${escapeHTML(AieyesI18n.message(notice))}</p>` : '';
}
function quotaAge(stamp, now = Date.now() / 1000) {
  const seconds = Math.max(0, now - stamp), units = [['day', 86400], ['hour', 3600], ['minute', 60]];
  const [unit, size] = units.find(([, size]) => seconds >= size) ?? ['minute', 60];
  return new Intl.RelativeTimeFormat(AieyesI18n.locale, { numeric: 'auto', style: 'short' }).format(-Math.floor(seconds / size), unit);
}
// A failed refresh says why in the card and offers the fix that matches it; the readings below are the last good ones.
const credentialFailure = (message) => /凭据|登录|授权|过期|token|unauthori[sz]ed|forbidden|\b40[13]\b|expired|sign.?in|log.?in|credential/i.test(String(message ?? ''));
function quotaErrorHTML(q, key) {
  const { summary, details } = AieyesUI.errorPresentation(q.error, AieyesI18n.t("额度查询失败")),credential = credentialFailure(q.error);
  const stamp = q.snapshotAt > 0 ? q.snapshotAt : q.updatedAt;
  const hasReading = q.windows?.length || q.balances?.length || q.meters?.length || q.credits || q.extraUsage || q.bankReset;
  const age = hasReading && stamp > 0 ? `<small>${escapeHTML(AieyesI18n.t("下方保留 {0} 的上次读数", timeLabel(stamp * 1000)))}</small>` : '';
  return `<div class="error quota-error" data-kind="${credential ? 'credential' : 'other'}"><span class="quota-error-icon" aria-hidden="true">${uiIcon(credential ? 'account' : 'warning')}</span><span class="quota-error-text"><strong>${escapeHTML(summary)}</strong>${age}</span><span class="quota-error-actions">${credential ? `<button type="button" class="tinted" data-quota-login="${escapeHTML(key)}" data-provider="${escapeHTML(q.provider)}">${AieyesI18n.t("重新登录")}</button>` : ''}<button type="button" data-retry-quota="${escapeHTML(q.accountId)}">${AieyesI18n.t("重试")}</button></span>${details ? `<div class="error-detail"><details class="error-details"><summary>${AieyesI18n.t("错误详情")}</summary><pre tabindex="0">${escapeHTML(details)}</pre></details></div>` : ''}</div>`;
}
document.addEventListener('click', (event) => {const button = event.target instanceof Element ? event.target.closest('[data-quota-login]') : null;if (button) void openSettings({ provider: button.dataset.provider, accountKey: button.dataset.quotaLogin, section: 'accounts' });});
function quotaAgeHTML(q) {
  const stamp = q.snapshotAt > 0 ? q.snapshotAt : q.updatedAt;
  if (!(stamp > 0)) return '';
  return `<span class="quota-age${q.staleSince ? ' stale' : ''}" title="${escapeHTML(date(stamp))}">${escapeHTML(AieyesI18n.t("上次 {0}", quotaAge(stamp)))}</span>`;
}
// Compact styles reveal supplemental facts, without repeating the overview bars.
function quotaSupplement(q, item = AieyesQuotaRings.models(q)[0]) {
  const key = q.provider + ':' + q.accountId, group = item?.group || '';
  const windows = q.windows.filter(w => !group || (w.groupName || w.name.split(' · ').slice(0,-1).join(' · ')) === group);
  const groupId = windows[0]?.groupId || group;
  const records = [...(state.dashboard?.quotaEstimates ?? []), ...(state.dashboard?.automaticEstimateSummaries ?? []).filter(e => e.kind === 'quota')].filter(e => e.accountKey === key && (!group || e.groupId === groupId));
  const credits = [...(state.dashboard?.creditEstimates ?? []), ...(state.dashboard?.automaticEstimateSummaries ?? []).filter(e => e.kind === 'credits')].filter(e => e.accountKey === key);
  const creditRecord = AieyesUI.estimateEntries(credits, true)[0]?.record;
  const creditText = q.credits?.unlimited ? AieyesI18n.t("无限") : q.credits?.balance != null ? creditAmount(q.credits.balance) + ' credits' : q.credits?.hasCredits ? AieyesI18n.t("数量未知") : '—';
  const creditValue = !q.credits?.unlimited && q.credits?.balance != null && Number.isFinite(Number(q.credits.balance)) && creditRecord?.status !== 'pending' && Number.isFinite(creditRecord?.valuePer1000) ? Number(q.credits.balance) * creditRecord.valuePer1000 / 1000 : null;
  const creditSummary = creditText + (Number.isFinite(creditValue) ? ' ≈ ' + money(creditValue) + ' USD' : '');
  const estimates = (rows, credit = false) => {
    const entries = AieyesUI.estimateEntries(rows, credit, q, groupId);
    const attr = credit ? `data-credit-estimate="${escapeHTML(key)}"` : `data-estimate="${escapeHTML(key)}" data-estimate-group="${escapeHTML(groupId)}"`;
    const summary = !entries.length ? '—' : credit ? escapeHTML(entries.map(e => `${e.label} ≈ ${AieyesUI.compactMoney(e.value)}`).join(' · ')) : estimatePeriodsHTML(rows, q, groupId);
    const hint = entries.map(e => `${e.label} ≈ ${money(e.value)} USD · ${date(e.record.checkpointAt)}`).join('; ');
    return `<button class="supplement-row estimate-row" ${attr} title="${escapeHTML(hint)}">${uiIcon('trend')}<span>${AieyesI18n.t(credit ? "Credits 估值" : "额度估值")}</span><strong><span>${summary}</span></strong>${uiIcon('right')}</button>`;
  };
  const metric = (title, reset, resetHelp, remaining, summary = '', extraClass = '', typeId = '') => `<div class="supplement-period ${extraClass}"${typeId ? ` data-quota-type="${escapeHTML(typeId)}"` : ''}><div class="period-heading"><span>${escapeHTML(title)}</span>${reset ? `<time title="${escapeHTML(resetHelp)}">${escapeHTML(reset)}</time>` : ''}</div><strong aria-label="${escapeHTML(summary || AieyesI18n.t("剩余 {0}",pct(remaining)))}"${summary ? ' class="meter-summary"' : ''}>${escapeHTML(summary || pct(remaining))}</strong>${remaining == null ? '' : resourceBar(remaining,AieyesI18n.t("剩余 {0}",pct(remaining)),true)}</div>`;
  return `<section class="quota-supplement" data-ring-detail data-quota="${escapeHTML(key)}" data-quota-type="${escapeHTML(item?.typeId)}" data-provider="${escapeHTML(q.provider)}">
    <div class="orb-account">${providerMark(q.provider)}<span class="supplement-identity">${escapeHTML(q.identity?.email || q.identity?.providerAccountId || q.name)}</span>${q.plan && AieyesUI.subscription(q.plan).length <= 10 ? subscriptionBadge(q.plan) : ''}${window.AieyesAccountTargets?.eligible(key) ? `<button data-switch-account="${escapeHTML(key)}" title="${AieyesI18n.t("切换账户")}" aria-label="${AieyesI18n.t("切换账户")}">${uiIcon('switch')}</button>` : ''}${PANEL ? `<button data-show-account="${escapeHTML(key)}" title="${AieyesI18n.t("在主窗口中查看")}" aria-label="${AieyesI18n.t("在主窗口中查看")}">${uiIcon('expand')}</button>` : ''}<button type="button" data-close-ring-detail aria-label="${AieyesI18n.t("收起")}" title="${AieyesI18n.t("收起")}">${uiIcon('chevron')}</button></div>
    ${q.error ? quotaErrorHTML(q, key) : ''}
    ${group || q.plan && AieyesUI.subscription(q.plan).length > 10 ? `<div class="orb-context">${group ? `<span class="agy-group-head">${AieyesQuotaRings.groupIconHTML(group)}<strong>${escapeHTML(group)}</strong></span>` : ''}${q.plan && AieyesUI.subscription(q.plan).length > 10 ? subscriptionBadge(q.plan) : ''}</div>` : ''}
    <div class="supplement-content"><div class="supplement-primary">${windows.length ? `<div class="supplement-periods">${windows.map(w => {
      const remaining = Number.isFinite(w.usedPercent) ? resourcePercent(100 - w.usedPercent) : null;
      return metric(w.windowMinutes === 300 ? '5h' : w.windowMinutes === 10080 ? '7d' : w.name, w.resetsAt > 0 ? w.windowMinutes === 300 ? new Date(w.resetsAt * 1000).toLocaleTimeString(AieyesI18n.locale, {hour:'2-digit',minute:'2-digit',...AieyesI18n.clock}) : date(w.resetsAt) : AieyesUI.quotaReset(w),date(w.resetsAt),remaining);
    }).join('')}</div>` : ''}
    <div class="supplement-meters">${AieyesQuotaRings.visibleMeters(q).map(m => {
      const creditsMeter = AieyesQuotaRings.isCreditMeter(q,m);
      const remaining = m.usedKnown !== false && Number.isFinite(m.used) && m.total > 0 ? resourcePercent(100 - m.used / m.total * 100) : null;
      if (creditsMeter) return metric(["qoder","qoder-cn"].includes(q.provider) ? AieyesQuotaRings.meterLabel(m) : AieyesI18n.message(m.label),m.resetsAt ? date(m.resetsAt) : '',m.resetsAt ? date(m.resetsAt) : '',remaining,quotaMeterSummary(m,true),'meter-bar', AieyesQuotaRings.meterType(m).id);
      return `<div class="meter-orbit" data-quota-type="${escapeHTML(AieyesQuotaRings.meterType(m).id)}"><span class="detail-ring">${AieyesQuotaRings.ringSVG(AieyesQuotaRings.ring({...q,windows:[],meters:[m]}),28,3)}<span>${uiIcon('credit')}</span></span><div><b>${escapeHTML(m.label)}</b><strong>${escapeHTML(quotaMeterSummary(m))}</strong>${m.resetsAt ? `<small>↻ ${escapeHTML(date(m.resetsAt))}</small>` : ''}</div></div>`;
    }).join('')}</div></div><div class="supplement-facts">${windows.length ? estimates(records) : ''}
    ${(q.balances ?? []).map(b => balanceHTML(b, 'wallet-orbit')).join('')}${extraUsageHTML(q.extraUsage)}
    ${q.provider === 'codex' && !q.hiddenQuotaTypes?.has('credits') ? `<button class="supplement-row credit-value-row" data-quota-type="credits" data-credit-estimate="${escapeHTML(key)}">${uiIcon('credit')}<span>${AieyesI18n.t("Credits 余额")}</span><strong>${escapeHTML(creditSummary)}</strong>${uiIcon('right')}</button>` : ''}
    <button class="supplement-row analysis-row" data-view-analysis="${escapeHTML(key)}">${uiIcon('trend')}<span>${AieyesI18n.t("查看分析")}</span><strong></strong>${uiIcon('right')}</button>
    </div></div>
    ${q.bankReset ? `<details class="supplement-disclosure" data-agent-detail="ring-bank:${escapeHTML(key)}"><summary class="supplement-row">${uiIcon('stack')}${bankResetLabel()}<strong>${AieyesI18n.t("{0} 次可用",q.bankReset.availableCount)}</strong>${uiIcon('right')}</summary><div class="bank-items">${(q.bankReset.credits ?? []).map(c => `<div><b>${escapeHTML(c.title || AieyesI18n.t("重置卡"))}</b><small>${escapeHTML(AieyesI18n.message(({available:'可用',redeeming:'处理中',redeemed:'已使用'})[c.status] || '未知状态'))} · ${escapeHTML(c.expiresAt ? date(c.expiresAt) : AieyesI18n.t("无到期时间"))}</small></div>`).join('') || escapeHTML(AieyesI18n.t("未提供"))}</div></details>` : ''}
    ${q.metadataError ? `<small class="muted">${escapeHTML(AieyesI18n.message(q.metadataError))}</small>` : ''}
    <div class="orb-footer">${q.updatedAt > 0 ? `<time>${escapeHTML(date(q.updatedAt))}</time>` : ''}${quotaAgeHTML(q)}</div></section>`;
}
// `ring`: the full card opened from a ring tile, always expanded; its title collapses it back into the tile.
function balanceHTML(b, className) {
  const breakdown = b.granted != null || b.toppedUp != null ? AieyesI18n.t("其中赠送 {0} · 充值 {1}", balanceText(b.currency, b.granted ?? '0'), balanceText(b.currency, b.toppedUp ?? '0')) : '';
  return `<div class="${className}" data-quota-type="balance"><div class="balance-line"><span class="credit-label">${uiIcon('credit')}${AieyesI18n.t("余额")}</span> <strong>${escapeHTML(balanceText(b.currency, b.total))}</strong></div>${breakdown ? `<div class="tiny muted balance-detail">${escapeHTML(breakdown)}</div>` : ''}</div>`;
}
function bankResetLabel() {
  return `<span title="${AieyesI18n.t("可在服务商处使用重置卡，提前恢复符合条件的额度。")}">${AieyesI18n.t("重置卡（Bank Reset）")} ⓘ</span>`;
}
function quotaCard(q, visibleAccounts = 1, ring = false) {
  const cardIdentity = q.identity?.email || (!["qoder", "qoder-cn"].includes(q.provider) ? q.identity?.providerAccountId : '');
  const key = q.provider + ':' + q.accountId,records = [...(state.dashboard?.quotaEstimates ?? []), ...(state.dashboard?.automaticEstimateSummaries ?? []).filter((e) => e.kind === 'quota')].filter((e) => e.accountKey === key),credits = [...(state.dashboard?.creditEstimates ?? []), ...(state.dashboard?.automaticEstimateSummaries ?? []).filter((e) => e.kind === 'credits')].filter((e) => e.accountKey === key),latest = AieyesUI.canonicalEstimates(records)[0],credit = AieyesUI.estimateEntries(credits, true)[0]?.record ?? AieyesUI.canonicalEstimates(credits)[0];
  const windowHTML = (w) => `<div class="quota-window"${quotaGroupsWindows(q) ? '' : ` data-quota-type="${escapeHTML(AieyesQuotaRings.windowType(q, w).id)}"`}><div class="between tiny"><span>${escapeHTML(AieyesI18n.message(w.name))}</span><strong style="color:${quotaColor(Number.isFinite(w.usedPercent) ? resourcePercent(100 - w.usedPercent) : null, true)}">${AieyesI18n.t("剩余 {0}", pct(Number.isFinite(w.usedPercent) ? resourcePercent(100 - w.usedPercent) : null))}</strong></div>${resourceBar(Number.isFinite(w.usedPercent) ? 100 - w.usedPercent : null, AieyesI18n.t("{0}剩余额度", AieyesI18n.message(w.name)), true)}<div class="tiny muted quota-reset" data-reset-at="${w.resetsAt ?? 0}" data-window-minutes="${w.windowMinutes ?? ''}" data-used-percent="${Number.isFinite(w.usedPercent) ? w.usedPercent : ''}">${AieyesUI.quotaReset(w)}</div></div>`;
  const collapsible = !ring;
  let expanded = ring;try {const stored = localStorage.getItem('quota.expanded.v2.' + (PANEL ? 'panel.' : 'detail.') + key);if (collapsible && stored != null) expanded = stored === 'true';} catch (_) {}

  let windows = '<div class="quota-windows">' + q.windows.map(windowHTML).join('') + '</div>';
  if (quotaGroupsWindows(q) && q.windows.length) {
    const groups = AieyesQuotaRings.windowSets(q).map(({label, windows}) => [label, windows]);
    windows = `<div class="agy-groups">${[...groups].map(([group, rows]) => `<div class="agy-group" data-quota-type="${escapeHTML(AieyesQuotaRings.windowType(q, rows[0]).id)}"><div class="agy-group-head">${AieyesQuotaRings.groupIconHTML(group)}<strong title="${escapeHTML(group)}">${escapeHTML(group)}</strong></div><div class="agy-windows">${rows.sort((a, b) => (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0)).map((w) => windowHTML({ ...w, name: w.windowMinutes === window.AieyesContract.windows.week ? '7d' : w.windowMinutes === window.AieyesContract.windows.fiveHour ? '5h' : w.name })).join('')}</div>${estimateEntry(q, records.filter((e) => e.groupId === (rows[0]?.groupId || group)), rows[0]?.groupId || group)}</div>`).join('')}</div>`;
  }
  return `<div class="card quota-card" tabindex="0" data-provider="${escapeHTML(q.provider)}" data-quota="${escapeHTML(key)}"${ring ? ' data-ring-detail' : ''}${q.error ? ' data-quota-failed="true"' : ''}><details class="quota-disclosure" data-collapsible="${collapsible}" data-agent-detail="quota:${escapeHTML(key)}" ${expanded ? 'open' : ''}><summary class="quota-title"><h3>${providerMark(q.provider)}<span class="quota-heading-label"><span class="quota-name" title="${escapeHTML(q.name)}">${AieyesUI.splitName(q.name)}</span>${cardIdentity && cardIdentity !== q.name ? `<small class="quota-email" title="${escapeHTML(cardIdentity)}">${escapeHTML(cardIdentity)}</small>` : ''}</span>${q.plan ? `<span class="quota-subscription">${subscriptionBadge(q.plan)}${subscriptionRemaining(q.subscriptionExpiresAt)}</span>` : ''}</h3>${q.provider === 'codex' ? `<span class="quota-collapsed-summary">${q.hiddenQuotaTypes?.has('credits') ? '' : creditBalance(q, credit, true)}${q.bankReset ? `<span>${AieyesI18n.t("重置卡（Bank Reset） · {0} 次可用", `<strong>${escapeHTML(String(q.bankReset.availableCount))}</strong>`)}</span>` : ''}</span>` : ''}</summary></details><div class="quota-content">${window.AieyesAccountTargets?.eligible(key) ? `<div class="account-switch-row"><button class="account-switch-entry" data-switch-account="${escapeHTML(key)}">${AieyesI18n.t("{0}切换账户", uiIcon('switch'))}</button><span class="account-device-counts" data-device-counts="${escapeHTML(key)}">${window.AieyesAgentSettings?.devicePillsHTML?.(key) ?? ''}</span></div>` : ['codex', 'antigravity'].includes(q.provider) ? `<div class="account-switch-row"><span class="muted tiny">${AieyesI18n.t("暂无可用机器")}</span><button data-account-machine-settings>${AieyesI18n.t("机器设置")}</button></div>` : ''}${q.metadataError ? `<p class="tiny muted quota-identity-note">${escapeHTML(AieyesI18n.message(q.metadataError))}${q.identity?.stale && q.plan ? AieyesI18n.t(" · 显示上次订阅") : ''}</p>` : ''}${q.error ? quotaErrorHTML(q, key) : ''}${(q.balances ?? []).map(b => balanceHTML(b, 'quota-window balance-window')).join('')}${extraUsageHTML(q.extraUsage)}${q.isAvailable === false ? `<div class="error">${AieyesI18n.t("当前余额不足以调用 API")}</div>` : ''}${quotaMetersHTML(q)}${windows}${quotaNoticeHTML(q)}<div class="quota-value-details">${!quotaGroupsWindows(q) && !q.hiddenQuotaTypes?.has('windows') && (q.windows.some((w) => w.windowMinutes === window.AieyesContract.windows.fiveHour || w.windowMinutes === window.AieyesContract.windows.week) || latest) ? estimateEntry(q, records) : ''}${q.provider === 'codex' && !q.hiddenQuotaTypes?.has('credits') ? creditRow(q, credit, credits) : ''}${q.bankReset ? `<details class="bank" data-agent-detail="bank:${escapeHTML(key)}"><summary>${uiIcon("stack")}${bankResetLabel()}<span class="bank-count">${AieyesI18n.t("{0} 次可用", q.bankReset.availableCount)}</span></summary>${(q.bankReset.credits ?? []).map((c) => `<div class="between tiny muted"><span>${escapeHTML(c.title || AieyesI18n.t("重置卡"))}</span><span>${AieyesI18n.t("到期 {0}", date(c.expiresAt))}</span></div>`).join('')}</details>` : ''}</div><div class="quota-footer">${q.updatedAt > 0 ? `<div class="between tiny muted quota-meta"><span>${q.origin === 'log' ? AieyesI18n.t("记录") : AieyesI18n.t("更新")} ${date(q.updatedAt)}</span>${quotaAgeHTML(q)}</div>` : ''}<span class="quota-links"><button type="button" data-quota-menu aria-haspopup="menu" aria-label="${AieyesI18n.t("账户操作")}" title="${AieyesI18n.t("账户操作")}">${uiIcon('more')}</button>${PANEL ? `<button class="quota-analysis" data-show-account="${escapeHTML(key)}" title="${AieyesI18n.t("在主窗口中查看")}">${uiIcon('expand')}${AieyesI18n.t("主窗口")}</button>` : ''}<button class="quota-analysis" data-view-analysis="${escapeHTML(key)}">${AieyesI18n.t("查看分析 {0}", uiIcon('right'))}</button></span></div></div></div>`;
}

// Round axis steps (1, 2, 2.5 or 5 × 10ⁿ) give readable ticks; the plot scales to the rounded top.
function trendAxis(max, intervals, integer) {
  const step = (raw) => {const power = 10 ** Math.floor(Math.log10(raw));return [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= raw * (1 - 1e-9) && (!integer || Number.isInteger(n))) ?? 1;};
  return [3, 4].filter((n) => n <= Math.max(2, intervals)).concat(2).map((n) => {const size = Math.max(integer ? 1 : 0, step(max / n));return { step: size, top: Math.max(size, Math.ceil(max / size - 1e-9) * size) };}).sort((a, b) => a.top - b.top || b.step - a.step)[0];
}
const axisNumber = (n) => String(+n.toFixed(2));
const axisToken = (n) => n >= 1e9 ? axisNumber(n / 1e9) + 'B' : n >= 1e6 ? axisNumber(n / 1e6) + 'M' : n >= 1e3 ? axisNumber(n / 1e3) + 'K' : axisNumber(n);
function axisMoney(step) {const digits = Math.min(6, (String(+step.toPrecision(6)).split('.')[1] ?? '').length);return new Intl.NumberFormat(AieyesI18n.locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits }).format;}
// Columns grow in when the chart is first shown or its filters or metric change, never on a live refresh.
let trendGrowth = null,trendSignature = null,trendFrame = 0;
function markTrendGrowth() {
  const signature = JSON.stringify([state.appliedFilters ?? null, state.cost]),entering = renderedViewKey !== viewKey() || signature !== trendSignature;trendSignature = signature;
  if (entering && !matchMedia('(prefers-reduced-motion: reduce)').matches && !document.hidden) trendGrowth = performance.now();else if (entering) trendGrowth = null;
}
let trendData = null;
function prepareTrend(dashboard, cost) {
  const { trendDays: days, dayModels: rows } = dashboard;
  const byDay = new Map(), totals = new Map();
  let visible = false, filtered = false;
  for (const row of rows) {
    if (!(row.usage.total > 0)) continue;
    if (hiddenTrendModels.has(row.model)) { filtered = true; continue; }
    visible = true;
    if (!byDay.has(row.day)) {
      byDay.set(row.day, []);
      totals.set(row.day, { total: 0, cost: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0 } });
    }
    byDay.get(row.day).push(row);
    const sum = totals.get(row.day), usage = row.usage;
    sum.total += usage.total;
    sum.cost += usage.cost;
    for (const key of Object.keys(sum.tokens)) sum.tokens[key] += usage.tokens?.[key] ?? 0;
  }
  const empty = { total: 0, cost: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0 } };
  const readings = days.map(day => filtered ? totals.get(day.key) ?? empty : day);
  const values = days.map(day => totals.get(day.key)?.[cost ? 'cost' : 'total'] ?? 0);
  return { days, rows, cost, byDay, readings, values, maximum: Math.max(cost ? 0 : 1, ...values) || 1, filtered, noneSelected: filtered && !visible };
}
function drawTrend() {
  const canvas = $('#trend');if (!canvas || !state.dashboard) return;
  const width = canvas.clientWidth,height = canvas.clientHeight,dpr = window.devicePixelRatio || 1;const pixelWidth = Math.round(width * dpr), pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight; }
  const ctx = canvas.getContext('2d');ctx.setTransform(dpr, 0, 0, dpr, 0, 0);ctx.clearRect(0, 0, width, height);
  const dashboard = state.dashboard;
  if (!trendData || trendData.days !== dashboard.trendDays || trendData.rows !== dashboard.dayModels || trendData.cost !== state.cost) {
    trendData = prepareTrend(dashboard, state.cost);
  }
  const { days, byDay, values, readings, filtered, noneSelected } = trendData;
  const style = getComputedStyle(canvas),metric = (name) => Number.parseFloat(style.getPropertyValue('--' + name)),muted = style.getPropertyValue('--muted');
  const left = metric('chart-plot-left'),top = metric('chart-plot-top'),bottom = metric('chart-plot-bottom'),plot = height - top - bottom,space = (width - left) / Math.max(1, days.length);
  const axis = trendAxis(trendData.maximum, Math.floor(plot / 28), !state.cost),max = axis.top,ticks = Math.round(axis.top / axis.step),tickLabel = state.cost ? axisMoney(axis.step) : axisToken;
  if (trendGrowth != null && !canvas.getClientRects().length) trendGrowth = null;
  const elapsed = trendGrowth == null ? 1 : Math.min(1, (performance.now() - trendGrowth) / (metric('motion-slow') || 320)),growth = 1 - (1 - elapsed) ** 3;
  if (elapsed >= 1) trendGrowth = null;else if (!trendFrame) trendFrame = requestAnimationFrame(() => {trendFrame = 0;drawTrend();});
  ctx.font = `${style.getPropertyValue('--font-secondary').trim() || '14px'} ${style.fontFamily}`;ctx.fillStyle = muted;ctx.textAlign = 'right';
  for (let i = 0; i <= ticks; i++) {const y = top + plot * i / ticks;ctx.fillText(tickLabel(axis.step * (ticks - i)), left - metric('chart-label-gap'), y + 3);ctx.strokeStyle = style.color;ctx.beginPath();ctx.moveTo(left, y);ctx.lineTo(width, y);ctx.stroke();}
  // Each column is clipped to a rounded top; stacked segments leave a 1px transparent seam, so no background color is assumed.
  const barWidth = Math.max(1, space * .6),radius = Math.min(metric('radius-mark') || 3, barWidth / 2),seam = 1;
  let labelRight = -Infinity;
  days.forEach((d, i) => {
    let used = 0;const x = left + i * space + space * .2,base = top + plot,column = values[i] / max * plot * growth;
    if (column > 0) {
      const corner = Math.min(radius, column);ctx.save();ctx.beginPath();ctx.moveTo(x, base);ctx.lineTo(x, base - column + corner);ctx.arcTo(x, base - column, x + corner, base - column, corner);ctx.lineTo(x + barWidth - corner, base - column);ctx.arcTo(x + barWidth, base - column, x + barWidth, base - column + corner, corner);ctx.lineTo(x + barWidth, base);ctx.closePath();ctx.clip();
      (byDay.get(d.key) ?? []).forEach((r, index) => {const h = (state.cost ? r.usage.cost : r.usage.total) / max * plot * growth,gap = index && h > seam * 2 ? seam : 0;ctx.fillStyle = color(r.model);ctx.fillRect(x, base - used - h, barWidth, h - gap);used += h;});
      ctx.restore();
    }
    if (i % Math.max(1, Math.floor(days.length / 7)) === 0) {
      const label = d.key.slice(5),labelWidth = ctx.measureText(label).width;
      if (labelWidth + 2 > width) return;
      // Keep the complete date inside the canvas and leave room between nearby ticks.
      const labelX = Math.max(labelWidth / 2 + 1, Math.min(width - labelWidth / 2 - 1, x + space * .3));
      if (labelX - labelWidth / 2 >= labelRight + metric('chart-label-gap')) {
        ctx.fillStyle = muted;ctx.textAlign = 'center';ctx.fillText(label, labelX, height - 5);
        labelRight = labelX + labelWidth / 2;
      }
    }
  });
  canvas.tabIndex = 0;
  const plotElement = canvas.parentElement, cursor = plotElement.querySelector('.trend-cursor');
  let selected = Math.min(state.trendDayIndex ?? 0, Math.max(0, days.length - 1));
  const describe = (i, speak = false) => {
    const day = days[i];if (!day) return;
    selected = i;
    state.trendDayIndex = i;
    cursor.hidden = noneSelected;
    cursor.style.left = (left + (i + .5) * space) + 'px';
    const text = noneSelected ? AieyesI18n.t("未选择模型") : [day.key, filtered ? AieyesI18n.t("可见模型") : '', trendUsage(readings[i])].filter(Boolean).join(' · ');
    let reading = $('#trend-reading');
    if (!reading) {reading = document.createElement('p');reading.id = 'trend-reading';plotElement.after(reading);}
    if (reading.textContent !== text) reading.textContent = text;
    if (speak) announce(text);
  };
  const dayIndexAt = (e) => Math.floor((e.offsetX - left) / space);
  canvas.onmousemove = (e) => describe(dayIndexAt(e));
  canvas.onclick = (e) => {
    const i = dayIndexAt(e);
    if (!days[i] || e.offsetY < top || e.offsetY > height - bottom) return;
    describe(i);
    showUsageDay(days[i]);
  };
  canvas.onfocus = () => describe(selected, true);
  canvas.onkeydown = (e) => {if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {e.preventDefault();selected = e.key === 'Home' ? 0 : e.key === 'End' ? days.length - 1 : Math.max(0, Math.min(days.length - 1, (state.trendDayIndex ?? selected) + (e.key === 'ArrowLeft' ? -1 : 1)));describe(selected, true);} else if (e.key === 'Enter' && days[state.trendDayIndex ?? selected]) {e.preventDefault();showUsageDay(days[state.trendDayIndex ?? selected]);}};
  // A background redraw or metric switch keeps the user's selected date readable.
  if ((state.trendDayIndex != null || noneSelected) && days.length) describe(selected);

}
function resourcePercent(value) {return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;}
function capacityPercent(used, total) {return Number.isFinite(used) && Number.isFinite(total) && total > 0 ? used / total * 100 : null;}
// Healthy quota text uses the deeper accent so it stays readable on tinted cards; bars follow the provider palette.
function quotaColor(value, text = false) {return value == null ? 'var(--muted)' : value < 10 ? 'var(--resource-high)' : value <= 30 ? 'var(--resource-warn)' : text ? 'var(--accent-text)' : 'var(--category)';}
function phaseColor(phase) {return getComputedStyle(document.documentElement).getPropertyValue('--phase-' + phase).trim() || getComputedStyle(document.documentElement).getPropertyValue('--phase-idle').trim();}
function resourceBar(value, label, quota = false) {
  const n = resourcePercent(value);
  return `<div class="resource-bar${n == null ? ' unavailable' : ''}" role="${n == null ? 'img' : 'progressbar'}" aria-label="${escapeHTML(label)}" ${n == null ? '' : `aria-valuemin="0" aria-valuemax="100" aria-valuenow="${n}"`}><span style="width:${n ?? 0}%${quota ? ';background:' + quotaColor(n) : ''}"></span></div>`;
}
// Host states are codes: styles and counts compare codes, labels are translated per render.
const hostStatusLabels = { ok: "正常", paused: "已暂停", failed: "连接失败", waiting: "等待采样", stale: "数据已延迟", partial: "部分采集失败" };
function hostStatus(host, result) {
  if (!host.enabled) return 'paused';
  if (result?.error) return 'failed';
  if (!result?.sample) return 'waiting';
  const timestamp = Number(result.sample.timestamp);
  const interval = (foregroundMetrics() ? state.settings?.serverForegroundRefreshSeconds : state.settings?.serverRefreshSeconds) ?? 2;
  const staleAfter = Math.max(10, interval + Math.max(2, interval / 4));
  if (!Number.isFinite(timestamp) || timestamp <= 0 || Date.now() - timestamp * 1000 > staleAfter * 1000) return 'stale';
  return Object.keys(result.sample.errors ?? {}).length ? 'partial' : 'ok';
}
// The toolbar, cards and status timer share one classification of the current samples.
function serverViewSnapshot() {
  const hosts = monitoredHosts(), ids = hosts.map(host => host.id);
  const samples = new Map(state.hosts.map(row => [row.id, row]));
  const previous = state.serverView ?? AieyesUI.migrateServerView({ selection: state.serverSelection, filter: state.serverFilter }, ids);
  const view = AieyesUI.serverView(previous, ids);
  const statuses = new Map(), selected = [], targets = [];
  let issues = 0, paused = 0;
  for (const host of hosts) {
    const status = hostStatus(host, samples.get(host.id));
    statuses.set(host.id, status);
    if (AieyesUI.serverIssue(status)) issues++;
    if (!host.enabled) paused++;
    if (AieyesUI.serverViewMatches(view, host, status)) {
      selected.push(host);
      if (host.enabled) targets.push(host.id);
    }
  }
  return { hosts, samples, view, statuses, selected, targets, issues, paused };
}
document.addEventListener('click', event => {
  const button = event.target.closest('[data-host-refresh]');
  if (button && button.getAttribute('aria-disabled') !== 'true') void userRefresh('hosts', button.dataset.hostRefresh);
});
// "正常 · 12 秒前采样"; failures add the last good sample time and the first line of the error.
function hostStatusDetail(id, status, now = Date.now()) {
  const row = state.hosts?.find((h) => h.id === id),stamp = Number(row?.sample?.timestamp) * 1000;
  if (status === 'failed') {
    const reason = row?.error ? AieyesUI.errorPresentation(row.error, AieyesI18n.t("服务器连接失败")).summary : '';
    return [stamp > 0 ? AieyesI18n.t("上次成功 {0}", timeLabel(stamp)) : '', reason].filter(Boolean).join(' · ');
  }
  if (!(stamp > 0) || status === 'paused' || status === 'waiting') return '';
  const seconds = Math.max(0, (now - stamp) / 1000);
  return seconds < 60 ? AieyesI18n.t("{0} 秒前采样", Math.max(1, Math.round(seconds / 5) * 5)) : seconds < 3600 ? AieyesI18n.t("{0} 分钟前采样", Math.floor(seconds / 60)) : AieyesI18n.t("采样 {0}", timeLabel(stamp));
}
function updateHostStatuses(snapshot) {
  if (state.page !== 'servers' || !state.settings) return;
  const { statuses, targets, issues } = snapshot ?? serverViewSnapshot();
  const disabled = String(hostRefreshBusy());
  for (const element of document.querySelectorAll('[data-host-status]')) {
    const id = element.dataset.hostStatus, status = statuses.get(id);
    if (!status) continue;
    const name = AieyesI18n.t(hostStatusLabels[status]),detail = hostStatusDetail(id, status),label = detail ? name + ' · ' + detail : name;
    const busy = String(hostRefreshBusy(id));
    if (element.dataset.status !== status) element.dataset.status = status;
    const text = element.querySelector('[data-host-status-label]');
    if (text.textContent !== label) text.textContent = label;
    const actions = element.closest('.server-heading')?.querySelector('.server-card-actions');
    const refresh = actions?.querySelector('[data-host-refresh]');
    if (refresh) {
      const sameTarget = !PANEL && targets.length === 1 && targets[0] === id;
      if (refresh.hidden !== sameTarget) refresh.hidden = sameTarget;
      if (refresh.getAttribute('aria-busy') !== busy) refresh.setAttribute('aria-busy', busy);if (refresh.getAttribute('aria-disabled') !== disabled) refresh.setAttribute('aria-disabled', disabled);}
    const reason = actions?.querySelector('[data-host-reason]');
    if (reason && reason.hidden !== (status !== 'failed')) reason.hidden = status !== 'failed';
  }
  const refresh = $('#sample');
  if (refresh) {
    const unavailable = hostRefreshBusy() || !targets.length;
    const label = AieyesI18n.t("刷新所选 {0} 台", targets.length);
    if (refresh.textContent !== label) refresh.textContent = label;
    refresh.setAttribute('aria-label', label);
    if (refresh.disabled !== unavailable) refresh.disabled = unavailable;
  }
  // The clock alone can move hosts across the stale threshold between samples.
  const badge = document.querySelector('[data-server-view="errors"] .count');
  if (badge && Number(badge.textContent) !== issues) window.AieyesServers.request();
}
function hostShows(host, key) {return host.details == null || host.details.includes(key);}
function hostDevices(host, key, rows) {
  if (!(host.metrics ?? Object.keys(groups)).includes(key)) return [];
  const selected = (host.devices ?? []).filter((token) => token.startsWith(key + ':'));
  return (rows ?? []).filter((d) => !selected.length && (key !== 'filesystems' || AieyesSelect.recommendedFilesystem(d.id, d.type)) || selected.includes(key + ':__all__') || key === 'cpu' && d.id === 'cpu' || selected.includes(key + ':' + d.id));
}
function usedCapacity(total, available) {return Number.isFinite(total) && Number.isFinite(available) ? total - available : null;}
function uptimeText(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const minutes = Math.floor(seconds / 60);
  if (!Number.isSafeInteger(minutes)) return '—';
  return [minutes >= 1440 ? AieyesI18n.t("{0} 天", Math.floor(minutes / 1440)) : null, minutes >= 60 ? AieyesI18n.t("{0} 小时", Math.floor(minutes % 1440 / 60)) : null, AieyesI18n.t("{0} 分", minutes % 60)].filter((v) => v != null).join(' ');
}
function capacityPair(used, total) {
  const scale = Math.max(Number.isFinite(total) ? total : 0, Number.isFinite(used) ? used : 0),units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const power = scale > 0 ? Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(scale) / Math.log(1024)))) : 0;
  const number = (n) => Number.isFinite(n) ? (n / 1024 ** power).toFixed(1).replace(/\.0$/, '') : '—';
  return number(used) + '/' + number(total) + ' ' + units[power];
}
const HIGH_VRAM_BYTES = 48_000_000_000;
function isHighVramGpus(gpus) {
  return gpus.length >= 2 || gpus.reduce((sum, g) => sum + (g.memoryTotalMiB ?? 0), 0) * 1048576 >= HIGH_VRAM_BYTES;
}
function isHighVramHost(sample, reported) {
  return sample?.highVramHost === true || isHighVramGpus(reported);
}
const vramBreakdowns = new Map();
function gpuVramSummary(sample, reported, visible, showMemory) {
  if (!showMemory || !isHighVramHost(sample, reported)) return null;
  const byGPU = new Map(), byUser = new Map();
  for (const gpu of visible) {
    const used = gpu.memoryUsedMiB, total = gpu.memoryTotalMiB;
    if (!(used > 0 && total > 0)) continue;
    const users = (gpu.memoryUsers ?? []).filter(u => u.user && Number.isFinite(u.memoryUsedMiB) && u.memoryUsedMiB > 0);
    const sum = users.reduce((n, u) => n + u.memoryUsedMiB, 0);
    // Device and process counters are sampled separately. Never overfill the device reading.
    const scale = sum > used ? used / sum : 1;
    const segments = [];
    let start = 0;
    function append(user, size) {
      const key = user == null ? 'other' : 'user:' + user, name = user ?? AieyesI18n.t("其他");
      const fraction = size / total, percent = fraction * 100, amount = bytes(size * 1048576);
      const title = name + ' · ' + amount + ' · ' + pct(percent);
      segments.push({key, user, name, size, total, start, fraction, percent, amount, title});
      start += fraction;
      if (!byUser.has(key)) byUser.set(key, {key, user, name, totalMiB: 0, gpus: []});
      const entry = byUser.get(key);
      entry.totalMiB += size;
      entry.gpus.push({gpuId: String(gpu.id), gpuName: gpu.name, sizeMiB: size, totalMiB: total, amount, percent});
    }
    for (const row of users) append(row.user, row.memoryUsedMiB * scale);
    if (used > sum) append(null, used - sum);
    byGPU.set(gpu.id, segments);
  }
  const names = [...byUser.values()].map(entry => entry.user).filter(Boolean);
  if (!names.length) return null;
  registerGpuUsers(names);
  for (const entry of byUser.values()) {
    entry.color = entry.user == null ? 'var(--faint)' : gpuUserColor(entry.user);
    entry.amount = bytes(entry.totalMiB * 1048576);
  }
  for (const segments of byGPU.values()) for (const segment of segments) segment.color = byUser.get(segment.key).color;
  return {byGPU, byUser};
}
function segmentedResourceBar(value, label, segments, gpuId) {
  if (value == null || !segments?.length) return resourceBar(value, label);
  const attrs = (s, width) => `data-vram-user="${escapeHTML(s.key)}" data-vram-gpu="${escapeHTML(gpuId)}" style="left:${s.start * 100}%;width:${width * 100}%;--gpu-user-color:${s.color}"`;
  const fills = segments.map(s => `<i ${attrs(s, s.fraction)} tabindex="0" aria-label="${escapeHTML(s.title)}"></i>`).join('');
  const named = segments.filter(s => s.user != null);
  const labels = named.map(s => `<span class="vram-user-label" data-vram-user="${escapeHTML(s.key)}" data-vram-gpu="${escapeHTML(gpuId)}" style="--gpu-user-color:${s.color}"><i class="vram-user-dot" aria-hidden="true"></i><span class="vram-user-name" data-user-text>${escapeHTML(s.name)}</span></span>`).join('');
  return `<div class="resource-bar resource-bar-segmented" role="progressbar" aria-label="${escapeHTML(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}">${fills}</div>${labels ? `<div class="vram-user-labels">${labels}</div>` : ''}`;
}

let vramHover = null, vramTip = null;
function applyVramHover(list, userKey) {
  list.dataset.vramHighlighting = 'true';
  for (const el of list.querySelectorAll('[data-vram-user]')) {
    if (el.dataset.vramUser === userKey) el.dataset.vramMatch = 'true';
    else delete el.dataset.vramMatch;
  }
}
function clearVramHover() {
  if (!vramHover) return;
  for (const list of document.querySelectorAll('[data-vram-highlighting]')) {
    delete list.dataset.vramHighlighting;
    for (const el of list.querySelectorAll('[data-vram-match]')) delete el.dataset.vramMatch;
  }
  vramHover = null;
  if (vramTip) {
    vramTip.dataset.show = 'false';
    if (vramTip.hidePopover && vramTip.matches(':popover-open')) vramTip.hidePopover();
    vramTip.hidden = true;
  }
}
function showVramHover(hostId, gpuId, userKey, fallbackEl) {
  const entry = vramBreakdowns.get(hostId)?.byUser.get(userKey);
  const list = [...document.querySelectorAll('.server-gpu-list[data-vram-host]')].find(el => el.dataset.vramHost === hostId);
  const anchor = list && ([...list.querySelectorAll('i[data-vram-user]')].find(el => el.dataset.vramGpu === gpuId && el.dataset.vramUser === userKey) ?? fallbackEl);
  if (!entry || !anchor?.isConnected) return clearVramHover();
  if (vramHover && vramHover.hostId !== hostId) clearVramHover();
  window.AieyesHint?.hide();
  vramHover = {hostId, gpuId, userKey};
  applyVramHover(list, userKey);
  if (!vramTip?.isConnected) {
    vramTip = document.createElement('div');
    vramTip.id = 'vram-user-tooltip';
    vramTip.setAttribute('role', 'tooltip');
    if (vramTip.showPopover) vramTip.popover = 'manual';
    vramTip.hidden = true;
    document.body.appendChild(vramTip);
  }
  const tip = vramTip;
  tip.style.setProperty('--gpu-user-color', entry.color);
  const rows = entry.gpus.map(g => `<div class="vram-tip-row" data-current="${g.gpuId === gpuId}"><span>GPU ${escapeHTML(g.gpuId)}</span><span>${g.amount}</span><span class="vram-tip-pct">${pct(g.percent)}</span></div>`).join('');
  tip.innerHTML = `<div class="vram-tip-head"><i class="vram-tip-dot"></i><strong class="vram-tip-user" data-user-text>${escapeHTML(entry.name)}</strong><span class="vram-tip-total">${entry.amount}</span></div><div class="vram-tip-rows">${rows}</div>`;
  tip.hidden = false;
  if (tip.showPopover && !tip.matches(':popover-open')) tip.showPopover();
  const box = anchor.getBoundingClientRect(), edge = 10, gap = 10;
  const above = box.top - gap - tip.offsetHeight >= edge;
  const bottom = anchor.closest('.server-resource-strip').getBoundingClientRect().bottom;
  const top = above ? box.top - gap - tip.offsetHeight : Math.min(innerHeight - tip.offsetHeight - edge, bottom + gap);
  tip.style.left = Math.max(edge, Math.min(innerWidth - tip.offsetWidth - edge, box.left + (box.width - tip.offsetWidth) / 2)) + 'px';
  tip.style.top = Math.max(edge, top) + 'px';
  tip.dataset.side = above ? 'top' : 'bottom';
  tip.dataset.show = 'true';
}
function syncVramHover() {
  if (vramHover) showVramHover(vramHover.hostId, vramHover.gpuId, vramHover.userKey);
}
function enterVram(event) {
  const el = event.target.closest?.('[data-vram-user]'), list = el?.closest('[data-vram-host]');
  if (list && !el.contains(event.relatedTarget)) showVramHover(list.dataset.vramHost, el.dataset.vramGpu, el.dataset.vramUser, el);
}
function leaveVram(event) {
  const el = event.target.closest?.('[data-vram-user]');
  if (!el || !vramHover) return;
  const next = event.relatedTarget?.closest?.('[data-vram-user]');
  if (!next || next.closest('[data-vram-host]') !== el.closest('[data-vram-host]')) clearVramHover();
}
document.addEventListener('pointerover', enterVram);
document.addEventListener('pointerout', leaveVram);
document.addEventListener('focusin', enterVram);
document.addEventListener('focusout', leaveVram);
document.addEventListener('keydown', event => { if (event.key === 'Escape') clearVramHover(); });
document.addEventListener('scroll', clearVramHover, true);
window.addEventListener('resize', clearVramHover);
window.addEventListener('blur', clearVramHover);
window.AieyesVramHover = {sync: syncVramHover, clear: clearVramHover};
// The warning remains independent of the bar colors.
function highLoadMark() {return `<span class="high-load-mark" role="img" title="${AieyesI18n.t("高负载")}" aria-label="${AieyesI18n.t("高负载")}">${uiIcon('warning')}</span>`;}
function resourceStrip(title, percent, detail = '', warnHigh = true, segments = null, gpuId = '') {
  const value = resourcePercent(percent),label = value == null ? detail || '—' : (detail ? detail + ' · ' : '') + Math.round(value) + '%';
  const tooltip = [title + ' ' + label, segments?.map(s => s.title).join('\n')].filter(Boolean).join('\n');
  return `<div class="server-resource-strip"${segments?.length ? '' : ` title="${escapeHTML(tooltip)}"`}><div class="resource-strip-heading"><span>${escapeHTML(title)}</span><strong${warnHigh && value >= 90 ? ' class="high-load"' : ''}>${warnHigh && value >= 90 ? highLoadMark() : ''}${escapeHTML(label)}</strong></div>${segmentedResourceBar(value, tooltip, segments, gpuId)}</div>`;
}
// `trend` is the tile's last hour (host-trend.js), drawn between the title and the value.
function resourceBlock(label, percent, detail = '', kind = 'cpu', trend = '') {
  const value = resourcePercent(percent);
  return `<div class="resource-block" data-resource="${kind}"><div class="between"><span>${escapeHTML(label)}</span>${value >= 90 ? highLoadMark() : ''}${trend}</div><strong${value >= 90 ? ' class="high-load"' : ''}>${value == null ? '—' : Math.round(value) + '%'}</strong>${resourceBar(value, label)}${detail ? `<small>${escapeHTML(detail)}</small>` : ''}</div>`;
}
function primaryNetwork(rows) {
  return rows.find(row => !/^(?:vEthernet|Hyper-V|Loopback|Virtual|VMware|utun|awdl|llw|bridge|docker|veth|tun|tap)/i.test(row.id)) ?? rows[0];
}
function serverSummary(host, sample) {
  const enabled = (key) => (host.metrics ?? Object.keys(groups)).includes(key),memory = sample?.memory;
  const gpus = enabled('gpu') ? hostDevices(host, 'gpu', sample?.gpu) : [],networks = enabled('network') ? hostDevices(host, 'network', sample?.network) : [];
  const trend = (metric) => window.AieyesHostTrend?.tile(host.id, metric) ?? '';
  const system = (enabled('cpu') ? resourceBlock('CPU', sample?.cpu?.find((c) => c.id === 'cpu')?.utilization, '', 'cpu', trend('cpu')) : '') + (
  enabled('memory') ? resourceBlock(AieyesI18n.t("内存"), capacityPercent((memory?.used ?? usedCapacity(memory?.total, memory?.available)), memory?.total), capacityPair((memory?.used ?? usedCapacity(memory?.total, memory?.available)), memory?.total), 'memory', trend('memory')) : '');
  // History keeps the busiest GPU of each minute: one GPU shows it in its own header; several get
  // a row of their own above them that stays in place, with a dash until two minutes join.
  const reported = sample?.gpu ?? [],gpuTrend = enabled('gpu') ? trend('gpu') : '';
  const busiest = reported.length > 1 && gpus.length && reported.some((g) => g.utilization != null) ? `<div class="host-trend-row" data-resource="gpu"><span>${AieyesI18n.t("GPU 最高利用率 · 近 60 分钟")}</span>${gpuTrend || '<span class="host-trend-empty" aria-hidden="true">—</span>'}</div>` : '';
  const showMemory = hostShows(host, 'gpuMemory'),vram = gpuVramSummary(sample, reported, gpus, showMemory);
  if (vram) vramBreakdowns.set(host.id, vram); else vramBreakdowns.delete(host.id);
  const gpuCards = gpus.map((g) => {
    const segments = vram?.byGPU.get(g.id);
    const detail = g.memoryUsedMiB == null && !(g.memoryTotalMiB > 0) ? AieyesI18n.t("暂无读数") : capacityPair(g.memoryUsedMiB == null ? null : g.memoryUsedMiB * 1048576, g.memoryTotalMiB == null ? null : g.memoryTotalMiB * 1048576);
    const memoryStrip = showMemory ? resourceStrip(AieyesI18n.t("显存"), capacityPercent(g.memoryUsedMiB, g.memoryTotalMiB), detail, true, segments, g.id) : '';
    const thermals = hostShows(host, 'gpuThermals') ? [Number.isFinite(g.temperature) ? `${g.temperature}°C` : '', Number.isFinite(g.powerWatts) ? `${g.powerWatts} W` : ''].filter(Boolean).join(' · ') : '';
    return `<div class="server-gpu" data-resource="gpu" data-gpu="${escapeHTML(g.id)}"><div class="server-gpu-title"><strong>GPU ${escapeHTML(g.id)}</strong><span title="${escapeHTML(g.name ?? '—')}">${escapeHTML(g.name ?? '—')}</span>${thermals ? `<small class="gpu-thermals" data-hot="${g.temperature >= 85}">${thermals}</small>` : ''}${reported.length === 1 ? gpuTrend : ''}</div><div class="server-gpu-metrics" data-memory="${showMemory}">${resourceStrip(AieyesI18n.t("利用率"), g.utilization, '', false)}${memoryStrip}</div></div>`;
  }).join('');
  const gpuList = `<div class="server-gpu-list balanced-grid"${vram ? ` data-vram-host="${escapeHTML(host.id)}"` : ''}>${gpuCards}</div>`;
  const filesystems = hostDevices(host, 'filesystems', sample?.filesystems),fsSummary = enabled('filesystems') ? `<div class="server-filesystems" data-resource="storage"><span class="muted">${AieyesI18n.t("文件系统")}</span><div class="server-filesystem-list balanced-grid">${filesystems.length ? filesystems.map((fs) => `<div data-filesystem="${escapeHTML(fs.id)}">${resourceStrip(fs.id, capacityPercent(fs.used, fs.total), capacityPair(fs.used, fs.total))}</div>`).join('') : `<span class="muted">${sample?.filesystems ? AieyesI18n.t("无已选挂载点") : '—'}</span>`}</div></div>` : '';
  return `<div class="server-summary-metrics">${system ? `<div class="server-system-metrics">${system}</div>` : ''}${busiest}${gpuCards ? gpuList : enabled('gpu') ? `<span class="muted">GPU ${sample?.gpu ? AieyesI18n.t("无已选设备") : '—'}</span>` : ''}${fsSummary}${enabled('network') ? `<div class="server-network-rates balanced-grid" data-resource="network">${networks.length ? [primaryNetwork(networks)].map((n) => `<div><span>${escapeHTML(n.id)}</span><strong>↓ ${speed(n.rxBytesPerSecond)} · ↑ ${speed(n.txBytesPerSecond)}</strong></div>`).join('') : `<span>${AieyesI18n.t("网络 —")}</span>`}</div>` : ''}<div class="server-summary-facts">${hostShows(host, 'uptime') ? `<span data-host-uptime>${AieyesI18n.t("连续运行 ")}<strong>${uptimeText(sample?.uptime)}</strong></span>` : ''}${host.enabled === false ? `<span class="server-sample-time muted">${AieyesI18n.t("采样 {0}{1}", date(sample?.timestamp), AieyesI18n.t(" · 已暂停，保留旧读数"))}</span>` : ''}</div></div>`;
}
function renderServers() {window.AieyesMotion?.captureNavigation();window.AieyesServers.render();window.AieyesSingleSelect?.mountAll($('#content'));window.AieyesMotion?.didRender('servers');}
function serverGroupContent(key, value, host) {
  const show = (key) => hostShows(host, key);
  const counterTotal = (received, sent) => Number.isFinite(received) && Number.isFinite(sent) && received >= 0 && sent >= 0 && Number.isFinite(received + sent) ? compact(received + sent) : '—';
  const row = (name, value) => `<div class="metric-row"><span>${escapeHTML(name)}</span><strong>${value}</strong></div>`;
  const meter = (name, value, percent) => row(name, value) + resourceBar(percent, name);
  let content = '';
  if (key === 'memory') content = row(AieyesI18n.t("可用"), bytes(value.available)) + (show('memoryCache') ? row(AieyesI18n.t("缓存 / Buffer"), `${bytes(value.cached)} / ${bytes(value.buffers)}`) : '') + (show('swap') ? meter('Swap', `${bytes(usedCapacity(value.swapTotal, value.swapFree))} / ${bytes(value.swapTotal)}`, capacityPercent(usedCapacity(value.swapTotal, value.swapFree), value.swapTotal)) : '');else
  content = value.map((d) => {
    if (key === 'cpu') return (d.id === 'cpu' ? '' : meter(d.id, pct(resourcePercent(d.utilization)), d.utilization)) + (show('cpuTimes') ? row(d.id + ' user / system', `${pct(d.userPercent)} / ${pct(d.systemPercent)}`) + row('iowait / steal', `${pct(d.iowaitPercent)} / ${pct(d.stealPercent)}`) : '');
    if (key === 'gpu') return show('gpuThermals') ? row(AieyesI18n.t("GPU {0} 温度 / 功耗", d.id), `${d.temperature == null ? '—' : d.temperature + '°C'} / ${d.powerWatts == null ? '—' : d.powerWatts + ' W'}`) : '';
    if (key === 'filesystems') return (show('fsAvailable') || show('fsType') || show('inodes') ? row(d.id, '') : '') + (show('fsAvailable') ? row(AieyesI18n.t("可用"), bytes(d.available)) : '') + (show('fsType') ? row(d.device ?? '', escapeHTML(d.type ?? '')) : '') + (show('inodes') ? meter('inode', pct(capacityPercent(usedCapacity(d.inodes, d.inodesFree), d.inodes)), capacityPercent(usedCapacity(d.inodes, d.inodesFree), d.inodes)) : '');
    if (key === 'disk') return row(d.id, AieyesI18n.t("读 {0} · 写 {1}", speed(d.readBytesPerSecond), speed(d.writeBytesPerSecond))) + (show('diskIops') ? row(AieyesI18n.t("IOPS 读 / 写"), `${d.readIops == null ? '—' : compact(d.readIops)} / ${d.writeIops == null ? '—' : compact(d.writeIops)}`) : '') + (show('diskBusy') ? meter(AieyesI18n.t("忙碌率"), pct(resourcePercent(d.busyMsPerSecond == null ? null : d.busyMsPerSecond / 10)), d.busyMsPerSecond == null ? null : d.busyMsPerSecond / 10) : '');
    return row(d.id, `↓ ${speed(d.rxBytesPerSecond)} · ↑ ${speed(d.txBytesPerSecond)}`) + (show('networkTotals') ? `<div class="metric-row server-network-total" data-network-total="${escapeHTML(d.id)}"><span>${AieyesI18n.t("累计流量")}</span><strong>↓ ${bytes(d.rxBytes)} · ↑ ${bytes(d.txBytes)}</strong></div>` : '') + (show('networkErrors') ? row(AieyesI18n.t("错误 / 丢包"), `${counterTotal(d.rxErrors, d.txErrors)} / ${counterTotal(d.rxDrops, d.txDrops)}`) : '');
  }).join('');
  return content;
}
function field(name, label, value = '', placeholder = '', type = 'text', required = false) {const size = type === 'number' || /^(port|.*Port|.*Seconds|.*Interval|input|output|cacheRead|cacheWrite)$/.test(name) ? 'short' : /^(username|name)$/.test(name) ? 'medium' : 'long';return `<div class="form-row" data-field-size="${size}"> <label for="field-${name}">${label}${required ? `<span class="required-field" title="${AieyesI18n.t("必填")}" aria-hidden="true">*</span>` : ''}</label><input id="field-${name}" name="${name}" type="${type}" value="${escapeHTML(value)}" placeholder="${escapeHTML(placeholder)}"${required ? ' required' : ''}></div>`;}
// A value the editor shows but cannot change: a labelled row, never a permanently disabled control.
function readonlyRow(label, value) {return `<div class="form-row" data-field-size="readonly" data-readonly-row><span class="form-row-label">${label}</span><span class="form-row-value">${escapeHTML(value)}</span></div>`;}
function select(name, label, entries, current) {return `<div class="form-row" data-field-size="${/Protocol$/.test(name) ? 'protocol' : 'choice'}"> <label for="field-${name}">${label}</label><select id="field-${name}" name="${name}">${entries.map(([k, v]) => option(k, v, current)).join('')}</select></div>`;}
function textarea(name, label, value = '') {return `<div class="form-row"><label for="field-${name}">${label}</label><textarea id="field-${name}" name="${name}">${escapeHTML(value)}</textarea></div>`;}
const PRICE_ROW_HEIGHT = 64;
function priceRowHeight() {
  const bodySize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 15;
  return Math.max(PRICE_ROW_HEIGHT, Math.ceil((bodySize / 15) * PRICE_ROW_HEIGHT));
}
let priceCache = { source: null, query: '', rows: [] };
// Edits to saved prices stay local until "保存并重算": they change already-priced history, which only a full
// recalculation updates. repricePending marks saved changes (sync, auto-match, mappings) that still need one.
const priceEdits = new Map();
let repricePending = false;
const PRICE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
const samePrice = (a, b) => (a.name ?? '') === (b.name ?? '') && PRICE_FIELDS.every((k) => (a[k] ?? null) === (b[k] ?? null));
function matchingPrices() {
  const query = state.priceSearch.trim().toLocaleLowerCase();
  if (priceCache.source !== state.prices || priceCache.query !== query) priceCache = { source: state.prices, query, rows: state.prices.filter((p) => AieyesUI.modelSearch(p, query)) };
  return priceCache.rows;
}
function priceReferences(id) {return Object.values(state.settings?.modelMappings ?? {}).filter((to) => to === id).length;}
function priceWindow(top, rowHeight = priceRowHeight()) {
  const prices = matchingPrices(),first = Math.max(0, Math.floor(top / rowHeight) - 2);
  return { prices, first, last: Math.min(prices.length, first + 9), rowHeight };
}
function priceRowHTML(p, index, rowHeight = priceRowHeight()) {
  const edit = priceEdits.get(p.id),refs = priceReferences(p.id);
  const amount = (k) => {const value = (row) => row[k] == null ? '—' : money(row[k] * 1e6);return edit && (edit[k] ?? null) !== (p[k] ?? null) ? value(p) + ' → ' + value(edit) : value(edit ?? p);};
  const badges = (refs ? `<span class="price-refs">${AieyesI18n.t("{0} 个模型名引用", refs)}</span>` : '') + (edit ? `<span class="price-edited-tag">${AieyesI18n.t("已修改")}</span>` : '');
  return `<div class="list-row price-virtual-row${edit ? ' price-edited' : ''}" data-price-row="${escapeHTML(p.id)}" data-price-index="${index}" style="top:${index * rowHeight}px"><div class="row-body" title="${escapeHTML(p.id)}"><span class="price-id"><span>${escapeHTML(p.id)}</span>${badges}</span><small class="unit-prices"><span>${AieyesI18n.t("输入")}　${amount('input')}</span><span>${AieyesI18n.t("输出")}　${amount('output')}</span></small></div><button data-map-price="${escapeHTML(p.id)}" title="${AieyesI18n.t("把日志里的其他模型名指向这个价格")}">${AieyesI18n.t("映射模型名…")}</button><button data-price="${escapeHTML(p.id)}" aria-label="${AieyesI18n.t("编辑 {0} 的价格", escapeHTML(p.id))}">${AieyesI18n.t("编辑")}</button></div>`;
}
// Bar states: staged price edits, an unsaved mapping in the form, or saved changes awaiting recalculation.
function priceBarState() {return priceEdits.size ? 'edits' : mappingDirty() ? 'mapping' : repricePending ? 'pending' : '';}
let priceBarKey = '';
// Blurring a mapping input may fire change between pointerdown and click.
// Preserve the pressed button if its summary and mapping are already current.
function currentPriceBarKey() {
  return JSON.stringify([priceBarState(), priceEdits.size, Boolean(state.repricing), settingsForms.get('mapping-form')?.values]);
}
function priceChangesHTML() {
  const mapping = settingsForms.get('mapping-form')?.values;
  const from = mapping?.mappingModel?.trim(), to = mapping?.mappingId?.trim();
  if (!priceEdits.size && !from && !to) return '';
  const original = new Map(state.prices.map(p => [p.id, p]));
  const columns = {name:AieyesI18n.t("显示名称"), input:AieyesI18n.t("输入"), output:AieyesI18n.t("输出"),
    cacheRead:AieyesI18n.t("缓存读取"), cacheWrite:AieyesI18n.t("缓存写入")};
  const changes = Array.from(priceEdits, ([id, next]) => {
    const old = original.get(id) ?? {};
    const lines = Object.entries(columns).flatMap(([key,label]) => {
      const format = v => v == null || v === '' ? '—' : key === 'name' ? escapeHTML(v) : (v * 1e6).toLocaleString(AieyesI18n.locale, {maximumSignificantDigits:15});
      if ((old[key] ?? null) === (next[key] ?? null)) return [];
      return `<div>${label}　${format(old[key])} → <b>${format(next[key])}</b></div>`;
    });
    return `<section><strong>${escapeHTML(id)}</strong>${lines.join('')}</section>`;
  });
  if (from || to) changes.push(`<section><strong>${AieyesI18n.t("模型映射")}</strong><div>${escapeHTML(from || '—')} → ${escapeHTML(to || '—')}</div></section>`);
  return `<details class="price-diff"><summary>${AieyesI18n.t("修改明细")} · ${AieyesI18n.t("USD / 百万 Token")}</summary>${changes.join('')}</details>`;
}
function priceDirtyBarHTML() {
  const count = priceEdits.size,busy = state.repricing,kind = priceBarState();
  priceBarKey = currentPriceBarKey();
  if (!kind) return '<div class="price-dirty-bar" id="price-dirty-bar" hidden></div>';
  const title = kind === 'edits' ? AieyesI18n.t("{0} 项价格已修改", count) : kind === 'mapping' ? AieyesI18n.t("模型价格有未保存的映射") : AieyesI18n.t("价格或映射已更新");
  const detail = kind === 'pending' ? AieyesI18n.t("历史 API 等价成本仍按旧价格计算，重算后更新") : AieyesI18n.t("保存后按新价格重算历史 API 等价成本");
  const action = busy ? AieyesI18n.t("保存并重算中…") : kind === 'pending' ? AieyesI18n.t("重算历史成本") : AieyesI18n.t("保存并重算");
  return `<div class="price-dirty-bar" id="price-dirty-bar" role="region" aria-label="${AieyesI18n.t("未保存的价格修改")}"><div class="price-dirty-text"><strong role="status">${title}</strong><small>${detail}</small>${priceChangesHTML()}</div><span class="price-dirty-actions">${count ? `<button id="price-discard" type="button" ${busy ? 'disabled' : ''}>${AieyesI18n.t("放弃修改")}</button>` : ''}<button id="reprice" type="button" class="primary" ${busy ? 'disabled' : ''}>${action}</button></span></div>`;
}
function bindPriceDirtyBar() {
  if ($('#reprice')) $('#reprice').onclick = () => submitMapping(true);
  if ($('#price-discard')) $('#price-discard').onclick = () => {priceEdits.clear();refreshPriceList();};
}
function updatePriceDirtyBar(force = true) {
  const bar = $('#price-dirty-bar');if (!bar) return;
  if (!force && priceBarKey === currentPriceBarKey()) return;
  const focused = bar.contains(document.activeElement) ? document.activeElement.id : null;
  const expanded = bar.querySelector('.price-diff')?.open;
  bar.outerHTML = priceDirtyBarHTML();bindPriceDirtyBar();
  if (expanded && $('.price-diff')) $('.price-diff').open = true;
  if (focused) ($('#' + focused) ?? $('#price-search'))?.focus({ preventScroll: true });
}
function refreshPriceList() {
  const list = $('.prices-list');if (list) {const top = list.scrollTop;list.innerHTML = priceRows(top);list.scrollTop = top;bindPrices();}
  updatePriceDirtyBar();
}
function priceRows(top = 0) {
  const { prices, first, last, rowHeight } = priceWindow(top);
  return prices.length ? `<div class="price-list-spacer" style="--price-row-height:${rowHeight}px;height:${prices.length * rowHeight}px">` + prices.slice(first, last).map((p, offset) => priceRowHTML(p, first + offset, rowHeight)).join('') + '</div>' : `<div class="empty">${priceCache.query ? AieyesI18n.t("无匹配模型") : AieyesI18n.t("同步模型价格")}</div>`;
}
// Scrolling keeps the rows that stay in view untouched (moving a node would drop its focus) and never
// removes the row holding focus; new rows are inserted in index order so Tab follows the list.
function scrollPriceRows(viewport) {
  const spacer = viewport.querySelector('.price-list-spacer');if (!spacer) return;
  const rowHeight = parseFloat(spacer.style.getPropertyValue('--price-row-height')) || priceRowHeight();
  const { prices, first, last } = priceWindow(viewport.scrollTop, rowHeight),wanted = new Set(prices.slice(first, last).map((p) => p.id));
  for (const row of [...spacer.children]) if (!wanted.has(row.dataset.priceRow) && !row.contains(document.activeElement)) row.remove();
  const present = new Set([...spacer.children].map((row) => row.dataset.priceRow));
  for (let index = first; index < last; index++) {
    if (present.has(prices[index].id)) continue;
    const holder = document.createElement('template');holder.innerHTML = priceRowHTML(prices[index], index, rowHeight);
    spacer.insertBefore(holder.content.firstElementChild, [...spacer.children].find((row) => Number(row.dataset.priceIndex) > index) ?? null);
  }
  bindPrices();
}
function bindPriceViewport() {
  const viewport = document.querySelector('.prices-list');if (!viewport) return;let scheduled = false;
  viewport.onscroll = () => {if (scheduled) return;scheduled = true;requestAnimationFrame(() => {scheduled = false;if (viewport.isConnected) scrollPriceRows(viewport);});};
}
function existingMappingRows() {return Object.entries(draftSettings().modelMappings).map(([from, to]) => `<div class="list-row tiny"><span class="row-body">${escapeHTML(from)} → ${escapeHTML(to)}</span><button type="button" data-mapping-edit="${escapeHTML(from)}">${AieyesI18n.t("编辑")}</button><button type="button" data-unmap="${escapeHTML(from)}" aria-label="${AieyesI18n.t("移除 {0} 的模型映射", escapeHTML(from))}">${uiIcon('minus')}</button></div>`).join('');}
function bindExistingMappings() {
  const details = document.querySelector('#existing-mappings');if (!details) return;
  const mount = () => {
    const body = details.querySelector('[data-mapping-rows]');body.innerHTML = details.open ? existingMappingRows() : '';
    body.querySelectorAll('[data-mapping-edit]').forEach((button) => button.onclick = () => {
      const name = button.dataset.mappingEdit,baseline = structuredClone(state.settings);
      showEditor(AieyesI18n.t("编辑模型映射"), field('from', AieyesI18n.t("日志模型名称"), name) + field('to', AieyesI18n.t("OpenRouter 模型 ID"), baseline.modelMappings[name]), async (form) => {
        const from = form.get('from').trim(),to = form.get('to').trim();if (!from || !to) throw new Error(AieyesI18n.t("请补全映射两端"));if (from !== name && baseline.modelMappings[from] != null) throw new Error(AieyesI18n.t("日志模型名称已存在"));
        const next = structuredClone(baseline);delete next.modelMappings[name];next.modelMappings[from] = to;await window.AieyesAgentSettings.commit(next, baseline);repricePending = true;renderSettings(false);
      });
    });
    body.querySelectorAll('[data-unmap]').forEach((button) => button.onclick = () => job(AieyesI18n.t("移除模型映射"), async () => {const next = structuredClone(state.settings);delete next.modelMappings[button.dataset.unmap];await saveSettings(next);repricePending = true;renderSettings(false);}));
  };
  details.ontoggle = mount;mount();
}
function bindPrices() {
  // The price ID becomes the mapping target; focus the log model name when it is still empty.
  document.querySelectorAll('[data-map-price]').forEach((b) => b.onclick = () => {$('#model-mapping-section').open = true;const id = $('#field-mappingId'),model = $('#field-mappingModel');id.value = b.dataset.mapPrice;$('#mapping-form').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });(model.value.trim() ? id : model).focus({ preventScroll: true });});
  document.querySelectorAll('[data-price]').forEach((b) => b.onclick = () => editPrice(state.prices.find((p) => p.id === b.dataset.price)));}
const settingsForms = new Map();
let mappingFailure = null;
const settingsFormKey = (form) => form.dataset.draftKey || form.id;
let generalSaveTimer,generalSaveVersion = 0;
function scheduleGeneralSave() {
  const version = ++generalSaveVersion;
  clearTimeout(generalSaveTimer);state.generalSavePending = true;
  generalSaveTimer = setTimeout(async () => {
    if (state.settingsCommitting || state.settingsSaving) {scheduleGeneralSave();return;}
    try {await saveAllSettings({ section: 'general' });} catch (error) {state.saveError = error.message ?? String(error);updateSettingsSaveBar();} finally
    {if (version === generalSaveVersion) state.generalSavePending = false;}
  }, 250);
}
function captureSettingsForms() {
  for (const form of document.querySelectorAll('#general-form,#mapping-form')) {
    const key = settingsFormKey(form),values = AieyesUI.formValues(form),existing = settingsForms.get(key);
    settingsForms.set(key, { values, baseline: existing?.baseline ?? JSON.parse(form.dataset.draftBaseline || JSON.stringify(values)) });
  }
}
function settingsFormsDirty() {return priceEdits.size > 0 || settingsChangeCount() > 0;}
function bindSettingsDrafts() {
  for (const form of document.querySelectorAll('#general-form,#mapping-form')) {
    const key = settingsFormKey(form),draft = settingsForms.get(key);form.dataset.draftBaseline = JSON.stringify(draft?.baseline ?? AieyesUI.formValues(form));
    if (draft) AieyesUI.restoreForm(form, draft.values);
    const update = () => {captureSettingsForms();const d = settingsForms.get(key);if (key === 'mapping-form' && mappingFailure && mappingFailure.snapshot !== configKey(d.values)) mappingFailure = null;form.dataset.dirty = String(JSON.stringify(d.values) !== JSON.stringify(d.baseline));const label = form.querySelector('.draft-state');if (label) label.textContent = form.dataset.dirty === 'true' ? AieyesI18n.t("未保存 · 切页保留草稿") : '';updateSettingsSaveBar();};
    const label = document.createElement('p');label.className = 'draft-state';label.setAttribute('role', 'status');form.append(label);
    form.addEventListener('input', update);form.addEventListener('change', () => {
      // Replacing or restoring a focused form may emit a native change event.
      // Rendering a language/configuration update must not submit the user's draft.
      if (state.settingsRenderDepth || !form.isConnected) return;
      update();if (form.id === 'general-form') scheduleGeneralSave();
    });update();
  }
}
function resetSettingsForm(id) {const form = document.getElementById(id);if (form) {const values = AieyesUI.formValues(form);settingsForms.set(settingsFormKey(form), { values, baseline: values });form.dataset.draftBaseline = JSON.stringify(values);form.dataset.dirty = 'false';form.querySelector('.draft-state')?.replaceChildren();} else settingsForms.delete(id);}
function settleMapping(snapshot) {
  captureSettingsForms();
  if (configKey(settingsForms.get('mapping-form')?.values) !== snapshot) return;
  $('#mapping-form')?.reset();
  resetSettingsForm('mapping-form');
  mappingFailure = null;
}
function submitMapping(reprice = false) {
  return job(reprice ? AieyesI18n.t("保存并重算") : AieyesI18n.t("保存模型映射"), async () => {
    captureSettingsForms();
    const snapshot = configKey(settingsForms.get('mapping-form')?.values);
    mappingFailure = null;state.repricing = reprice;
    if (reprice) updatePriceDirtyBar();
    try {
      if (!reprice && !mappingDirty()) throw new Error(AieyesI18n.t("请输入日志模型名称和 OpenRouter 模型 ID"));
      const edits = reprice ? [...priceEdits.values()] : [];
      const hasMapping = mappingDirty();
      // Validate the mapping and wait for its commit before writing price history.
      await saveAllSettings({ section: 'prices', clearForms: false, refresh: false });
      if (hasMapping) repricePending = true;
      if (edits.length) {
        await api('prices.save', { prices: edits });
        repricePending = true;
        for (const edit of edits) if (samePrice(priceEdits.get(edit.id) ?? {}, edit)) priceEdits.delete(edit.id);
        await loadPriceList();
      }
      if (reprice) {await api('prices.recalculate');repricePending = false;}
    } catch (error) {
      captureSettingsForms();
      const message = error.message ?? String(error);
      if (snapshot === configKey(settingsForms.get('mapping-form')?.values)) mappingFailure = { snapshot, reprice, message };
      else notify(message, 'error');
      return false;
    } finally {
      state.repricing = false;
      if (reprice) updatePriceDirtyBar();
    }
    settleMapping(snapshot);
    if (state.page === 'settings' && state.settingsTab === 'prices') renderSettings(false);
    if (reprice) notify(AieyesI18n.t("已保存并按当前价格重算"));
    void loadDashboard().catch(error => notify(AieyesI18n.t("配置已保存，概览刷新失败：") + String(error), 'error'));
  });
}
function saveCurrentDraft() {
  if (!settingsFormsDirty()) return;
  const back = $('#settings-return-draft');
  if (back && !back.hidden) {back.click();return;}
  if (state.settingsTab === 'prices') {submitMapping(priceEdits.size > 0);return;}
  job(AieyesI18n.t("保存应用配置"), () => saveAllSettings());
}
function mappingDraft(next) {
  captureSettingsForms();const values = settingsForms.get('mapping-form')?.values ?? {};
  const from = (values.mappingModel ?? '').trim(),to = (values.mappingId ?? '').trim();
  if (Boolean(from) !== Boolean(to)) {if ($('#model-mapping-section')) $('#model-mapping-section').open = true;const field = document.getElementById(from ? 'field-mappingId' : 'field-mappingModel');field?.setCustomValidity(AieyesI18n.t("请补全映射两端"));field?.reportValidity();field?.addEventListener('input', () => field.setCustomValidity(''), { once: true });throw new Error(AieyesI18n.t("请补全日志模型名称和 OpenRouter 模型 ID，输入已保留"));}
  if (from && next.modelMappings?.[from] && next.modelMappings[from] !== to) throw new Error(AieyesI18n.t("该模型已有映射；请在已有映射中编辑"));
  next.modelMappings ??= {};if (from) next.modelMappings[from] = to;
  return next;
}
function bindSettingsSidebar(attribute, onSelect) {
  const buttons = [...document.querySelectorAll('#content [' + attribute + ']')];
  for (const button of buttons) {
    button.onclick = () => {captureSettingsForms();onSelect(button.getAttribute(attribute));};
    button.onkeydown = (event) => {const index = buttons.indexOf(button),next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : ['ArrowDown', 'ArrowRight'].includes(event.key) ? (index + 1) % buttons.length : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? (index + buttons.length - 1) % buttons.length : null;if (next == null) return;event.preventDefault();buttons[next].click();document.querySelector('[' + attribute + '="' + CSS.escape(buttons[next].getAttribute(attribute)) + '"]')?.focus();};
  }
}
// The page list, its titles and the search box share settings-index.js.
const generalPageList = () => (window.AieyesSettingsIndex?.generalPageKeys ?? []).filter((key) => window.AieyesSettingsIndex.available(key)).map((key) => [key, window.AieyesSettingsIndex.generalPageTitle(key)]);
// General settings pages as a grouped list beside the content; narrow windows fold it back into one row.
const settingsCategoryGroups = [["界面", ['appearance', 'panel', 'desktop']], ["提醒与推送", ['notifications', 'webhooks', 'channels']], ["系统", ['system', 'network', 'refresh', 'storage', 'advanced']], ["关于", ['updates']]];
function settingsCategoriesHTML() {
  const pages = new Map(generalPageList()),button = (key) => `<button type="button" data-general-page="${key}" ${key === state.generalTab ? 'class="active" aria-current="page"' : ''}>${pages.get(key)}</button>`;
  const grouped = new Set(settingsCategoryGroups.flatMap(([, keys]) => keys));
  const groups = settingsCategoryGroups.map(([label, keys]) => [label, keys.filter((key) => pages.has(key))]).filter(([, keys]) => keys.length);
  const rest = [...pages.keys()].filter((key) => !grouped.has(key));
  return `<nav class="settings-categories" aria-label="${AieyesI18n.t("设置")}">${groups.map(([label, keys]) => `<div class="settings-category-group" role="group" aria-label="${escapeHTML(AieyesI18n.t(label))}"><span class="settings-category-label" aria-hidden="true">${escapeHTML(AieyesI18n.t(label))}</span>${keys.map(button).join('')}</div>`).join('')}${rest.map(button).join('')}</nav>`;
}
function secondsField(name, label, value) {
  return `<div class="form-row" data-field-size="short"><label for="field-${name}">${label}</label><div class="field-with-unit"><input id="field-${name}" name="${name}" type="number" value="${value}" aria-label="${label}"><span>${AieyesI18n.t("秒")}</span></div></div>`;
}
// Per-window quota styles live in this browser profile, not in the saved settings: the selects have no
// name, so they never join the draft or mark the form dirty.
const QUOTA_STYLE_ART = {
  card: '<rect x="2" y="3" width="72" height="32" rx="5" class="thumb-frame"/><rect x="9" y="12" width="40" height="4" rx="2" class="thumb-fill"/><rect x="9" y="22" width="56" height="4" rx="2" class="thumb-fill soft"/>',
  dial: '<circle cx="20" cy="19" r="12" class="thumb-track"/><circle cx="20" cy="19" r="12" class="thumb-ring" stroke-dasharray="52 80"/><circle cx="54" cy="19" r="12" class="thumb-track"/><circle cx="54" cy="19" r="12" class="thumb-ring soft" stroke-dasharray="30 80"/>',
  tile: '<rect x="2" y="3" width="34" height="32" rx="5" class="thumb-frame"/><rect x="40" y="3" width="34" height="32" rx="5" class="thumb-frame"/><circle cx="13" cy="19" r="6" class="thumb-ring thin"/><rect x="22" y="17" width="9" height="4" rx="2" class="thumb-fill soft"/><circle cx="51" cy="19" r="6" class="thumb-ring thin"/><rect x="60" y="17" width="9" height="4" rx="2" class="thumb-fill soft"/>',
};
function quotaStyleSettingsHTML() {
  const rings = window.AieyesQuotaRings;if (!rings) return '';
  const options = [['card', AieyesI18n.t("卡片")], ['dial', AieyesI18n.t("表盘")], ['tile', AieyesI18n.t("小卡")]];
  return [['panel', AieyesI18n.t("面板额度样式")], ['detail', AieyesI18n.t("主窗口额度样式")]].map(([surface, label]) => `<div class="form-row" data-field-size="visual"><span class="form-row-label" id="quota-style-label-${surface}">${label}</span><div class="quota-style-thumbs" role="group" aria-labelledby="quota-style-label-${surface}" data-quota-style-setting="${surface}">${options.map(([value, text]) => `<button type="button" class="quota-style-thumb" data-quota-style-value="${value}" aria-pressed="${rings.style(surface) === value}"><svg viewBox="0 0 76 38" aria-hidden="true">${QUOTA_STYLE_ART[value]}</svg><span>${text}</span></button>`).join('')}</div></div>`).join('');
}
function syncQuotaStyleThumbs() {
  const rings = window.AieyesQuotaRings;if (!rings) return;
  document.querySelectorAll('[data-quota-style-setting]').forEach((group) => group.querySelectorAll('[data-quota-style-value]').forEach((button) => button.setAttribute('aria-pressed', String(rings.style(group.dataset.quotaStyleSetting) === button.dataset.quotaStyleValue))));
}
// Theme and accent are radios, so the saved form value stays the same while the choice shows its result.
function themeChoiceHTML(current) {
  const options = [['system', AieyesI18n.t("跟随系统"), 'themeSystem'], ['light', AieyesI18n.t("浅色"), 'sun'], ['dark', AieyesI18n.t("深色"), 'moon']];
  return `<div class="form-row" data-field-size="visual"><span class="form-row-label" id="label-appearanceTheme">${AieyesI18n.t("主题")}</span><div class="choice-segmented" role="radiogroup" aria-labelledby="label-appearanceTheme">${options.map(([value, text, icon]) => `<label><input type="radio" name="appearanceTheme" value="${value}" ${value === current ? 'checked' : ''}>${uiIcon(icon)}<span>${text}</span></label>`).join('')}</div></div>`;
}
function accentChoices() {return [['system', AieyesI18n.t("默认")], ['indigo', AieyesI18n.t("靛蓝")], ['blue', AieyesI18n.t("蓝")], ['teal', AieyesI18n.t("青绿")], ['purple', AieyesI18n.t("紫")]];}
function accentChoiceHTML(current) {
  const choices = accentChoices(),name = (choices.find(([value]) => value === current) ?? choices[0])[1];
  return `<div class="form-row" data-field-size="visual" data-style-lockable><span class="form-row-label" id="label-appearanceAccent">${AieyesI18n.t("强调色")}</span><div class="accent-swatches" role="radiogroup" aria-labelledby="label-appearanceAccent">${choices.map(([value, text]) => `<label class="accent-swatch" data-accent-swatch="${value}" title="${text}"><input type="radio" name="appearanceAccent" value="${value}" aria-label="${text}" ${value === current ? 'checked' : ''}><span></span></label>`).join('')}<small class="accent-name" aria-hidden="true">${name}</small></div></div>`;
}
function syncAccentName() {
  document.querySelectorAll('.accent-swatches').forEach((group) => {const choice = accentChoices().find(([value]) => value === group.querySelector('input:checked')?.value);if (choice) group.querySelector('.accent-name').textContent = choice[1];});
}
// Styles other than Default bring their own accent and window material; those rows dim and say why.
function applyStyleLock() {
  const style = document.querySelector('#general-form [name=appearanceStyle]'),locked = Boolean(style) && style.value !== 'default';
  const rows = [document.querySelector('[data-style-lockable]'), ...['#material-main', '#material-floating'].map((selector) => document.querySelector(selector)?.closest('.form-row'))].filter(Boolean);
  for (const row of rows) {
    const label = row.querySelector(':scope > label, :scope > .form-row-label');
    if (label && !label.querySelector('.style-locked-note')) label.insertAdjacentHTML('beforeend', `<small class="style-locked-note">${AieyesI18n.t("由界面风格决定")}</small>`);
    row.toggleAttribute('data-style-locked', locked);row.inert = locked;
  }
}
// The tray icon draws the first shown account's ring (core setting menuQuotaRing).
function trayRingSettingsHTML(s) {
  const ring = s.menuQuotaRing ?? { enabled: true, values: ['topReset'] },values = ring.values ?? [];
  const options = [['', AieyesI18n.t("不显示")], ['topRemaining', AieyesI18n.t("上半圈剩余额度")], ['topReset', AieyesI18n.t("上半圈重置时间")], ['bottomRemaining', AieyesI18n.t("下半圈剩余额度")], ['bottomReset', AieyesI18n.t("下半圈重置时间")]];
  return `<div class="setting-row"><label><input id="field-menuQuotaRingEnabled" type="checkbox" role="switch" name="menuQuotaRingEnabled" ${ring.enabled !== false ? 'checked' : ''}>${AieyesI18n.t("托盘图标显示额度圆环")}</label></div>${select('menuQuotaRingFirst', AieyesI18n.t("圆环旁第一个值"), options, values[0] ?? '')}${select('menuQuotaRingSecond', AieyesI18n.t("圆环旁第二个值"), options, values[1] ?? '')}<p class="setting-dependency-hint" id="tray-ring-hint" hidden>${AieyesI18n.t("开启上方开关后可使用以下选项")}</p><p class="muted tiny">${AieyesI18n.t("圆环取首个账户：上半圈 5h，下半圈 7d。悬停托盘图标可查看所选的值，可在总览「调整账户顺序」更改首个账户。")}</p><div class="tray-preview" id="tray-preview"></div>`;
}
// Live preview of the tray ring and its hover text for the values in the form. It follows
// quota_ring.rs: the first account in the custom order, free plans hidden when asked.
function trayPreviewSource() {
  const d = state.dashboard,rings = window.AieyesQuotaRings;if (!rings || !d?.quotas || !state.settings) return null;
  const readings = new Map(d.quotas.map((q) => [q.provider + ':' + q.accountId, q])),order = d.quotaOrder ?? [];
  const rank = (a) => {const index = order.indexOf(a.provider + ':' + a.id);return index < 0 ? Infinity : index;};
  for (const account of [...quotaCardAccounts(d.quotas)].sort((a, b) => rank(a) - rank(b))) {
    const q = readings.get(account.provider + ':' + account.id);if (!q) continue;
    const ring = rings.ring(visibleQuota(q));
    if (['duo', 'single', 'coin'].includes(ring?.kind)) return { name: rings.displayAccountName(q) || account.name || account.id, ring };
  }
  return null;
}
function trayPreviewLabel(ring, values) {
  const rings = window.AieyesQuotaRings,bottom = ring.kind === 'duo' ? ring.bottom : null;
  return values.map((value) => value === 'topRemaining' ? ring.kind === 'coin' ? ring.amount : ring.top && ring.top.remaining.toFixed(0) + '%' : value === 'topReset' ? ring.top && rings.resetText(ring.top) : value === 'bottomRemaining' ? bottom && bottom.remaining.toFixed(0) + '%' : value === 'bottomReset' ? bottom && rings.resetText(bottom) : null).filter(Boolean).join(' ');
}
function updateTrayPreview() {
  const box = $('#tray-preview'),form = $('#general-form'),rings = window.AieyesQuotaRings;if (!box || !form || !rings) return;
  const enabled = form.querySelector('[name=menuQuotaRingEnabled]')?.checked;
  for (const name of ['menuQuotaRingFirst', 'menuQuotaRingSecond']) {
    const control = form.querySelector('[name=' + name + ']');if (control) control.disabled = !enabled;
  }
  const hint = $('#tray-ring-hint');if (hint) hint.hidden = enabled;
  const values = ['menuQuotaRingFirst', 'menuQuotaRingSecond'].map((name) => form.querySelector(`[name=${name}]`)?.value).filter((value, index, all) => value && all.indexOf(value) === index);
  const now = Date.now() / 1000,source = trayPreviewSource();
  const sample = { kind: 'duo', top: { remaining: 65, resetsAt: now + 2 * 3600 + 13 * 60, windowMinutes: 300, unused: false }, bottom: { remaining: 58, resetsAt: now + 6 * 86400, windowMinutes: 10080, unused: false } };
  const ring = source?.ring ?? sample,label = enabled ? trayPreviewLabel(ring, values) : '';
  const icon = enabled ? `<span class="tray-preview-ring">${rings.ringSVG(ring, 60, 5)}</span>` : '';
  box.innerHTML = `<span class="tray-preview-caption">${AieyesI18n.t("实时预览")}</span><div class="tray-preview-stage"><span class="tray-preview-tip">Aieyes · <span class="tray-preview-placeholder">${AieyesI18n.t("会话状态")}</span>${label ? ` · <b>${escapeHTML(label)}</b>` : ''}</span><span class="tray-preview-bar" aria-hidden="true"><span class="tray-preview-icon">${icon}<img src="brand.png" alt=""></span></span></div><p class="muted tiny">${!enabled ? AieyesI18n.t("托盘图标不显示额度圆环") : source ? AieyesI18n.t("圆环取自「{0}」", escapeHTML(source.name)) : AieyesI18n.t("还没有额度读数，以示例数据预览")}</p>`;
  if (!enabled) return;
  const controls=['menuQuotaRingFirst','menuQuotaRingSecond'].map(name=>form.querySelector('[name='+name+']'));
  function choose(index) {
    const active=controls[index];
    const visible=window.AieyesSingleSelect?.visible(active) ?? active;
    box.querySelectorAll('button').forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));
    visible.focus();
    if (visible!==active) visible.click();
    else if(active.showPicker) {try{active.showPicker();} catch {}}
  }
  const halves=box.querySelector('.tray-preview-icon');
  halves.onclick=event=>choose(ring.bottom && event.clientY>halves.getBoundingClientRect().top+halves.clientHeight/2?1:0);
  halves.style.cursor='pointer';
  controls.forEach((control,i)=>{
    for (const option of control.options) {
      const unavailable = (option.value.startsWith('bottom') && !ring.bottom) || (option.value==='topReset' && ring.kind==='coin');
      option.disabled=option.hidden=unavailable;
    }
    if(i && !ring.bottom) return;
    const button=document.createElement('button');button.type='button';
    const arc=i?ring.bottom:ring.top;
    const reading=arc?Math.round(arc.remaining)+'%':ring.amount;
    button.textContent=(ring.kind==='coin'?AieyesI18n.t("余额"):i?AieyesI18n.t("下半圈"):AieyesI18n.t("上半圈"))+' · '+reading+'　'+(control.selectedOptions[0]?.hidden ? '—' : control.selectedOptions[0]?.text || '—');
    button.onclick=()=>choose(i);box.append(button);
  });
}
// Interface styles are drawn for the Windows shell only (style-*.css, styles.js).
function bindStyleSamples() {
  const root=$('#style-samples'), field=$('#field-appearanceStyle');
  if (!root || !field) return;
  const choices = document.createElement('div');
  choices.className='style-grid';
  const selectSample=value=>{
    for(const button of choices.children) button.setAttribute('aria-pressed',String(button.dataset.sample===value));
  };
  for(const option of field.options) {
    const button=document.createElement('button'),frame=document.createElement('iframe');
    button.type='button';button.dataset.sample=option.value;button.textContent=option.text;
    frame.tabIndex=-1;frame.setAttribute('aria-hidden','true');
    // Use isolated roots so choosing a sample never changes the live WebView material.
    const sheets=['tokens','style','controls','windows','workspace','quota-rings'];
    if (option.value!=='default') sheets.push('style-'+option.value);
    frame.srcdoc='<!doctype html><html data-platform="windows" data-theme="'+escapeHTML(document.documentElement.dataset.theme || 'light')+'" data-style="'+escapeHTML(option.value)+'"><head>'+sheets.map(s=>'<link rel="stylesheet" href="'+s+'.css">').join('')+'</head><body style="display:block;padding:5px"><div class="card quota-card" data-provider="codex" style="padding:10px"><strong>Codex · 65%</strong><div class="resource-bar"><i style="display:block;width:65%;height:100%;background:var(--accent)"></i></div><span>450K　$15.43</span><svg viewBox="0 0 180 30" style="display:block;width:100%;height:30px;color:var(--accent)" preserveAspectRatio="none"><path d="M0 26L15 20L34 23L53 10L76 19L92 17L103 21L124 8L140 12L161 3L180 9" fill="none" stroke="currentColor" stroke-width="2.4"/></svg></div></body></html>';
    button.append(frame);choices.append(button);button.onclick=()=>selectSample(option.value);
  }
  const apply=document.createElement('button'),cancel=document.createElement('button');
  apply.type=cancel.type='button';apply.textContent=AieyesI18n.t("应用所选风格");cancel.textContent=AieyesI18n.t("取消预览");
  apply.onclick=()=>{field.value=choices.querySelector('[aria-pressed=true]').dataset.sample;field.dispatchEvent(new Event('change',{bubbles:true}));};
  cancel.onclick=()=>selectSample(field.value);
  field.addEventListener('change',()=>selectSample(field.value));
  selectSample(field.value);root.append(choices,apply,cancel);
}
function interfaceStyleHTML(s) {
  if (document.documentElement.dataset.platform !== 'windows') return '';
  const options = [['default', AieyesI18n.t("默认")], ['glass', AieyesI18n.t("液态玻璃")], ['hud', AieyesI18n.t("指挥中心")], ['console', AieyesI18n.t("控制台")], ['vitals', AieyesI18n.t("生命体征")]];
  return '<div id="style-samples"></div>'+select('appearanceStyle', AieyesI18n.t("界面风格"), options, s.appearance?.style ?? 'default') + `<p class="muted tiny">${AieyesI18n.t("选「默认」以外的风格时，强调色和窗口材质由风格决定")}</p>`;
}
function generalSettingsHTML(s, tab = state.generalTab) {
  if (!generalPageList().some(([key]) => key === tab)) {tab = 'appearance';if (arguments.length < 2) state.generalTab = tab;}
  let fields = '',body = '';
  if (tab === 'appearance') {
    const group = (key, title, content) => `<section class="card settings-appearance-group" aria-labelledby="appearance-${key}"><h2 id="appearance-${key}">${title}</h2>${content}</section>`;
    fields = group('interface', AieyesI18n.t("界面"), `${select('appearanceLanguage', AieyesI18n.t('语言'), [['zh-CN','简体中文'], ['en','English']], s.appearance?.language ?? 'zh-CN')}${themeChoiceHTML(s.appearance?.theme ?? 'system')}${accentChoiceHTML(s.appearance?.accent ?? 'system')}${interfaceStyleHTML(s)}${window.AieyesDesktop?.appearanceHTML() ?? ''}`)
      + group('quotas', AieyesI18n.t("账户额度"), quotaStyleSettingsHTML())
      + group('charts', AieyesI18n.t("图表"), `${select('appearanceChartPalette', AieyesI18n.t("图表配色"), window.AieyesChartPalettes.map((p) => [p.id, p.name]), s.appearance?.chartPalette ?? 'classic')}${select('appearanceChartContrast', AieyesI18n.t("图表对比度"), [['high', AieyesI18n.t("高对比度")], ['low', AieyesI18n.t("柔和")]], s.appearance?.chartContrast ?? 'high')}<div id="chart-palette-preview" class="chart-palette-preview"></div>`)
      + group('tray', AieyesI18n.t("系统状态栏 / 托盘"), trayRingSettingsHTML(s));
  }
  if (tab === 'storage') {
    body = '<section id="storage-report" aria-live="polite"></section>';
    queueMicrotask(() => refreshStorage());
  }
  if (tab === 'advanced') fields = `<h2>${AieyesI18n.t("账户额度")}</h2><div class="setting-row"><label><input id="field-hideFreeQuotaCards" type="checkbox" role="switch" name="hideFreeQuotaCards" ${s.hideFreeQuotaCards ? 'checked' : ''}>${AieyesI18n.t("隐藏免费账户的额度卡片")}</label>${helpHTML(AieyesI18n.t("隐藏免费账户的额度卡片"), AieyesI18n.t("适用于所有有付费套餐的 Agent。服务商返回免费套餐时隐藏该账户的额度卡片；套餐未知或读取失败时照常显示。隐藏的账户仍会查询额度，升级后自动显示。"))}</div><p class="muted tiny">${AieyesI18n.t("主窗口与面板都不显示免费账户的额度卡片")}</p>`;
  if (tab === 'network') fields = `${proxyFields('app', s.proxy)}<details class="settings-details" data-persist-disclosure="settings:network:test" ${disclosureOpen('settings:network:test', false) ? 'open' : ''}><summary>${AieyesI18n.t("测试选项")}</summary>${field('proxyTestUrls', AieyesI18n.t("测试地址（逗号分隔）"), (s.proxyTestUrls ?? ['https://api.github.com/rate_limit', 'https://openrouter.ai']).join(', '))}</details>`;
  if (tab === 'refresh') {
    fields = `<h2>${AieyesI18n.t("刷新")}</h2>${secondsField('refreshSeconds', AieyesI18n.t("额度查询"), s.refreshSeconds)}${s.agents?.some((a) => ['qoder', 'qoder-cn'].includes(a.provider) && a.enabled) ? `<p class="muted tiny" data-quota-floor>${AieyesI18n.t("Qoder 系列额度查询会启动对应 CLI，最少每 10 分钟一次")}</p>` : ''}${secondsField('historyRefreshSeconds', AieyesI18n.t("日志同步"), s.historyRefreshSeconds ?? Math.max(10, s.refreshSeconds))}<h3>${AieyesI18n.t("服务器")}</h3>${secondsField('serverForegroundRefreshSeconds', AieyesI18n.t("前台"), s.serverForegroundRefreshSeconds ?? 2)}${secondsField('serverRefreshSeconds', AieyesI18n.t("后台"), s.serverRefreshSeconds)}<h3>${AieyesI18n.t("历史用量")}</h3><div class="setting-row"><label><input id="field-preciseCounting" type="checkbox" role="switch" name="preciseCounting" ${s.preciseCounting ? 'checked' : ''}>${AieyesI18n.t("精确计数")}</label>${helpHTML(AieyesI18n.t("精确计数"), AieyesI18n.t("为所有 Agent 去除可识别的 fork 和继承历史重复用量。关闭时按各会话计入；修改后在下次同步自动重算。"))}</div><p class="muted tiny">${AieyesI18n.t("去除可识别的继承重复用量")}</p>`;
    const diagnostics = state.settings.preciseCounting ? (state.dashboard?.sources ?? []).filter((source) => source.enabled && (source.status?.forkHistoryIssues ?? []).length).map((source) => '<details><summary>' + escapeHTML(AieyesUI.sourceDisplayName(state.settings.sources.find(s => s.id === source.id) ?? source)) + ` ${AieyesI18n.t("· 继承历史待确认")}</summary>` + source.status.forkHistoryIssues.map((issue) => '<p class="muted tiny">' + escapeHTML(AieyesI18n.message((issue.path ? issue.path + ' · ' : '') + issue.message)) + '</p>').join('') + `<p class="muted tiny">${AieyesI18n.t("首段不确定累计暂不计入，后续有效增量继续统计；继承历史恢复后自动补全。")}</p></details>`).join('') : '';
    body = `${diagnostics ? `<div class="card"><h2>${AieyesI18n.t("精确计数详情")}</h2>` + diagnostics + '</div>' : ''}<div class="card"><div class="between"><h2>${AieyesI18n.t("历史记录 {0}", refreshIndicator('rescan'))}</h2>${helpHTML(AieyesI18n.t("历史用量"), AieyesI18n.t("用量按 Agent 统计，已删除账户的历史用量仍计入总量。"))}</div><button type="button" id="history-rescan">${AieyesI18n.t("全量重扫")}</button><p id="history-rescan-status" role="status" aria-live="polite" hidden></p></div>`;
  }
  if (tab === 'notifications') {
    const sound = (name, kind, label, checked) => {
      const key = kind === 'needsInput' ? 'needsInputTone' : 'completeTone',tone = s.sessionSounds?.[key] ?? 'default';
      return `<div class="setting-row sound-row"><label><input type="checkbox" role="switch" name="${name}" ${checked ? 'checked' : ''}>${label}</label><div class="sound-options"><select name="${key}" aria-label="${kind === 'needsInput' ? AieyesI18n.t("等待输入音色") : AieyesI18n.t("任务完成音色")}">${window.AieyesContract.sessionSoundTones.map((row) => `<option value="${row.id}" ${row.id === tone ? 'selected' : ''}>${AieyesI18n.t(row.name)}</option>`).join('')}</select><button type="button" data-sound-preview="${kind}" aria-label="${kind === 'needsInput' ? AieyesI18n.t("试听等待输入") : AieyesI18n.t("试听任务完成")}">${AieyesI18n.t("试听")}</button></div></div>`;
    };
    const volume = Math.round(Math.min(1, Math.max(0, Number.isFinite(s.sessionSounds?.volume) ? s.sessionSounds.volume : 1)) * 100);
    fields = `<div class="between"><h2>${AieyesI18n.t("会话提示音")}</h2>${helpHTML(AieyesI18n.t("会话提示音"), AieyesI18n.t("仅在新状态发生时播放；关闭面板后仍有效。音量相对于系统输出，0% 为静音。"))}</div>${sound('needsInputSound','needsInput',AieyesI18n.t("等待输入提示音"),s.sessionSounds?.needsInput !== false)}${sound('completeSound','complete',AieyesI18n.t("任务完成提示音"),s.sessionSounds?.complete !== false)}<div class="setting-row"><label for="field-soundVolume">${AieyesI18n.t("提示音音量")}</label><div class="sound-volume"><input id="field-soundVolume" type="range" name="soundVolume" min="0" max="100" step="1" value="${volume}"><output for="field-soundVolume" data-sound-volume>${volume}%</output></div></div><p data-sound-result role="status"></p><h3>${AieyesI18n.t("订阅额度重置提醒")}</h3><div class="setting-row"><div class="setting-row-copy"><label><input type="checkbox" role="switch" aria-describedby="unexpected-reset-description" name="unexpectedResetNotification" ${s.quotaResetNotifications?.unexpected !== false ? 'checked' : ''}>${AieyesI18n.t("提前重置时提醒")}</label><small class="muted" id="unexpected-reset-description">${AieyesI18n.t("预计重置时间之前，检测到额度恢复时通知。")}</small></div></div><div class="setting-row"><div class="setting-row-copy"><label><input type="checkbox" role="switch" aria-describedby="natural-reset-description" name="naturalResetNotification" ${s.quotaResetNotifications?.natural ? 'checked' : ''}>${AieyesI18n.t("到期重置时提醒")}</label><small class="muted" id="natural-reset-description">${AieyesI18n.t("到达预计重置时间后，确认新周期开始时通知。")}</small></div></div><details class="settings-details"><summary>${AieyesI18n.t("检测条件")}</summary><p>${AieyesI18n.t("账户可单独设置提醒规则。退出应用或电脑休眠时暂停检测。")}</p><p>${AieyesI18n.t("以实时查询确认的额度重置为准，按上次预计重置时间区分提前与到期。持续满额时不提醒；关闭窗口后仍会检测。")}</p></details>`;
    body = window.AieyesNotifications?.settingsHTML() ?? '';
  }
  if (tab === 'desktop') {
    if (document.documentElement.dataset.platform !== 'windows') {
      fields += `<div class="setting-row"><label><input type="checkbox" role="switch" name="quotaAutoResume" ${s.quotaAutoResume ? 'checked' : ''}>${AieyesI18n.t("额度恢复后自动继续会话（Beta）")}</label>${helpHTML(AieyesI18n.t("额度恢复后自动继续会话（Beta）"), AieyesI18n.t('支持本机 Codex、Claude Code、Antigravity、Kimi Code 和 ZCode 的 CLI 会话。原订阅额度恢复后，仍开着的中断会话会收到一次「继续」。'))}</div>`;
    }
    body = window.AieyesDesktop?.settingsHTML() ?? '';
  }
  if (tab === 'updates') body = (window.AieyesUpdates?.settingsHTML() ?? `<div class="card"><p>${AieyesI18n.t("正在读取更新信息…")}</p></div>`) + `<section class="card"><h2>${AieyesI18n.t("关于")}</h2><p class="font-notice">${AieyesI18n.t("界面字体：HarmonyOS Sans SC（鸿蒙黑体）· © 2021 Huawei Device Co., Ltd. ")}<button type="button" id="font-license">${AieyesI18n.t("字体许可")}</button></p></section>`;
  fields += window.AieyesSettingsPages.fields(tab, s);body += window.AieyesSettingsPages.body(tab, s);
  if (fields) {const form = `<form id="general-form" data-draft-key="general-form:${tab}" class="${tab === 'appearance' ? 'settings-appearance-form' : 'card'}">${fields}</form>`;body = tab === 'desktop' ? body + form : form + body;}
  return `<div class="settings-layout"><div class="settings-subpage" data-general-section="${tab}">${body}</div></div>`;
}
function priceSettingsHTML(s) {
  return `<div class="price-settings"><div class="price-toolbar"><input id="price-search" type="search" aria-label="${AieyesI18n.t("搜索模型")}" placeholder="${AieyesI18n.t("搜索模型")}" value="${escapeHTML(state.priceSearch)}"><div class="price-toolbar-actions"><button id="reference-prices" type="button" title="${AieyesI18n.t("为未计价的模型名自动匹配参考价格")}">${AieyesI18n.t("自动匹配价格")}</button><button id="sync-prices">${AieyesI18n.t("同步 OpenRouter")}</button><button id="add-price">${AieyesI18n.t("添加价格")}</button></div>${savedFeedback('prices')}</div>
    <div class="between price-units"><span class="muted tiny">${AieyesI18n.t("USD / 百万 Token")}</span><div class="actions">${helpHTML(AieyesI18n.t("自动匹配价格与重算"), AieyesI18n.t("自动匹配价格按 ID、名称和版本匹配，未知供应商优先官方价格；无版本可匹配 latest，未标注 batch 不引用 batch。修改过的价格先标为“已修改”，在底部保存栏选“保存并重算”后才更新历史成本。"))}</div></div>
    ${gapList()}<div class="card prices-list">${priceRows()}</div>
    <details class="card settings-details" id="model-mapping-section" data-persist-disclosure="settings:price-mappings" ${disclosureOpen('settings:price-mappings', false) ? 'open' : ''}><summary>${AieyesI18n.t("模型映射")}</summary><form id="mapping-form"><details id="existing-mappings" data-agent-detail="existing-mappings"><summary>${AieyesI18n.t("已有映射（{0}）", Object.keys(s.modelMappings).length)}</summary><div data-mapping-rows></div></details>${field('mappingModel', AieyesI18n.t("日志模型名称"))}${field('mappingId', AieyesI18n.t("OpenRouter 模型 ID"))}<button>${AieyesI18n.t("添加映射")}</button></form></details>${priceDirtyBarHTML()}</div>`;
}
function renderSettings(capture = true) {
  state.settingsRenderDepth = (state.settingsRenderDepth ?? 0) + 1;
  try {
  window.AieyesMotion?.captureNavigation();
  if (capture) captureSettingsForms();const view = rememberView();
  if (state.settingsTab === 'connection') state.generalTab = 'network';
  state.settingsTab = settingsCategory(state.settingsTab);
  const tabs = { integrations: AieyesI18n.t("Agent 接入"), hosts: AieyesI18n.t("服务器"), prices: AieyesI18n.t("价格"), wakeups: AieyesI18n.t("定时唤醒"), pets: AieyesI18n.t("桌宠配置"), general: AieyesI18n.t("常规") };
  let body = '';const s = draftSettings();
  if (state.settingsTab === 'integrations') body = window.AieyesAgentSettings.integrationsHTML();else
  if (state.settingsTab === 'hosts') {
    const list = configuredHosts(s);
    const modes = [['history', AieyesI18n.t("仅保留历史")], ['records', AieyesI18n.t("仅采集记录")], ['live', AieyesI18n.t("采集记录并监控会话")]];
    const rows = list.map(item => {
      const mode = AieyesUI.collectionMode(s, item.id);
      const monitoring = item.id === 'local' ? item.enabled : item.monitoringEnabled !== false;
      return `<div class="list-row machine-row"><div class="row-body machine-info"><strong title="${escapeHTML(item.name || item.target)}">${escapeHTML(item.name || item.target)}</strong>${item.id !== 'local' && item.name && item.name !== item.target ? `<small title="${escapeHTML(item.target)}">${escapeHTML(item.target)}</small>` : ''}</div><div class="machine-switches"><label class="machine-monitor"><input type="checkbox" role="switch" data-enable="${escapeHTML(item.id)}" ${monitoring ? 'checked' : ''} aria-label="${AieyesI18n.t("资源监控 · {0}", escapeHTML(item.name || item.target))}"><span>${AieyesI18n.t("资源监控")}</span></label><label class="machine-quota"><input type="checkbox" role="switch" data-device-quota="${escapeHTML(item.id)}" ${AieyesUI.monitorsQuota(s, item.id) ? 'checked' : ''} aria-label="${AieyesI18n.t("额度监测 · {0}", escapeHTML(item.name || item.target))}"><span>${AieyesI18n.t("额度监测")}</span></label></div><div class="machine-collection"><span>${AieyesI18n.t("Agent 采集")}</span><fieldset class="collection-choices" data-device-collection="${escapeHTML(item.id)}" aria-label="${AieyesI18n.t("Agent 采集 · {0}", escapeHTML(item.name || item.target))}">${modes.map(([value,label]) => `<label><input type="radio" name="collection-${escapeHTML(item.id)}" value="${value}" ${mode === value ? 'checked' : ''}>${label}</label>`).join('')}</fieldset></div><div class="machine-actions"><button data-edit="${escapeHTML(item.id)}" aria-label="${AieyesI18n.t("编辑 {0}", escapeHTML(item.name || item.target))}">${AieyesI18n.t("编辑")}</button>${item.id === 'local' ? '<span class="machine-action-placeholder" aria-hidden="true"></span>' : `<details class="machine-menu host-row-menu" data-menu><summary aria-label="${AieyesI18n.t("{0} 的更多操作", escapeHTML(item.name || item.target))}" title="${AieyesI18n.t("更多操作")}">${uiIcon('more')}</summary><div class="machine-menu-body"><button type="button" data-copy-ssh="${escapeHTML(item.id)}">${AieyesI18n.t("复制 SSH 命令")}</button><button type="button" class="danger" data-remove="${escapeHTML(item.id)}" aria-label="${AieyesI18n.t("移除 {0}", escapeHTML(item.name || item.target))}">${AieyesI18n.t("移除主机…")}</button></div></details>`}</div></div>`;
    }).join('');
    body = `<div class="actions ssh-import-toolbar"><button id="add-item" class="tinted">${AieyesI18n.t("添加 SSH 主机")}</button><button type="button" data-ssh-import>${AieyesI18n.t("从 SSH 配置导入")}</button></div><p class="muted tiny">${AieyesI18n.t("仅采集记录时同步日志，不监控会话。额度监测、资源监控和定时唤醒独立运行。")}</p>
      <section class="card machine-list"><div class="machine-head muted tiny"><span>${AieyesI18n.t("机器")}</span><span>${AieyesI18n.t("资源监控")}</span><span>${AieyesI18n.t("额度监测")}</span><span>${AieyesI18n.t("Agent 采集")}</span></div>${rows}</section>
      ${savedFeedback(state.settingsTab)}`;
  } else if (state.settingsTab === 'prices') body = priceSettingsHTML(s);else
  if (state.settingsTab === 'pets') body = `<div class="card">${window.AieyesDigimonSettings?.html() ?? ''}${window.AieyesPetLibrary?.html() ?? ''}</div>${window.AieyesDesktop?.petSettingsHTML() ?? ''}`;else
  if (state.settingsTab === 'wakeups') body = window.AieyesWakeups?.html() ?? `<p>${AieyesI18n.t("正在加载…")}</p>`;else
  body = generalSettingsHTML(state.settings);
  $('#title').textContent = state.settingsTab === 'general' ? AieyesI18n.t("设置") : { integrations: AieyesI18n.t("接入与账户"), hosts: AieyesI18n.t("机器与采集"), prices: AieyesI18n.t("模型价格"), wakeups: AieyesI18n.t("定时唤醒"), pets: AieyesI18n.t("桌宠配置") }[state.settingsTab] ?? AieyesI18n.t("设置");
  $('#content').toggleAttribute('data-settings-general', state.settingsTab === 'general');
  $('#content').innerHTML = `${state.settingsTab === 'general' ? window.AieyesSettingsPages.searchHTML() + settingsCategoriesHTML() : ''}<div class="settings-save-bar" id="settings-save-bar"><div class="settings-draft-label" role="status"></div><button id="settings-return-draft" type="button" hidden>${AieyesI18n.t("返回草稿")}</button><button id="settings-retry-save" type="button" hidden>${AieyesI18n.t("重试保存")}</button></div><div id="settings-panel" class="settings-block" aria-label="${escapeHTML($('#title').textContent)}">${body}</div>`;
  // Only the general page has the search box; a query left from it must not hide another page.
  if (!$('#settings-search')?.value.trim()) $('#content').removeAttribute('data-settings-searching');
  syncNavigation();
  if (state.settings.configurationIssues?.length) $('#content').insertAdjacentHTML('afterbegin', state.settings.configurationIssues.map((v) => `<div class="error">${escapeHTML(v)}</div>`).join(''));
  const fontLicense = $('#font-license');
  if (fontLicense) fontLicense.onclick = async () => {
    try {const response = await fetch('fonts/LICENSE.txt');if (!response.ok) throw new Error(AieyesI18n.t("字体许可读取失败"));const license = await response.text();quotaDialog(AieyesI18n.t("HarmonyOS Sans 字体许可"), `<pre class="font-license-text">${escapeHTML(license)}</pre>`);}
    catch (error) {notify(String(error), 'error');}
  };
  bindSettingsDrafts();window.AieyesDesktop?.bindSettings();window.AieyesNotifications?.bind();updateSettingsSaveBar();
  window.AieyesSettingsPages.bind(state.settingsTab, state.generalTab);
  // Applied at once and kept out of the settings draft (the form's own listener never sees the change).
  document.querySelectorAll('[data-quota-style-value]').forEach((button) => button.onclick = () => {window.AieyesQuotaRings?.setStyle(button.closest('[data-quota-style-setting]').dataset.quotaStyleSetting, button.dataset.quotaStyleValue);syncQuotaStyleThumbs();});
  document.querySelectorAll('.accent-swatches').forEach((group) => group.onchange = syncAccentName);
  bindStyleSamples();syncAccentName();applyStyleLock();$('#general-form [name=appearanceStyle]')?.addEventListener('change', applyStyleLock);
  updateTrayPreview();
  for (const type of ['input', 'change']) $('#general-form')?.addEventListener(type, (event) => {if (/^menuQuotaRing/.test(event.target.name ?? '')) updateTrayPreview();});
  updateChartPalettePreview();
  $('#general-form')?.addEventListener('change', updateChartPalettePreview);
  if (state.settingsTab === 'wakeups') window.AieyesWakeups?.bind();
  if (state.settingsTab === 'integrations') window.AieyesAgentSettings.bind();
  if (state.settingsTab === 'integrations' && state.settingsAgent === 'codex') window.AieyesCodexAPI?.bind();
  bindSettingsSidebar('data-general-page', (page) => {state.generalTab = page;renderSettings();});
  document.querySelectorAll('#content [data-settings-tab]').forEach((button) => {
    button.onclick = async () => {
      state.settingsTab = button.dataset.settingsTab;renderSettings();
      if (state.settingsTab === 'integrations') void window.AieyesAgentSettings?.refreshQuotaTypes?.();
      try {if (state.settingsTab === 'prices') {await loadPriceList();if (state.page === 'settings' && state.settingsTab === 'prices') renderSettings();}await loadDashboard();}
      catch (error) {notify(String(error), 'error');}
    };
    button.onkeydown = (event) => {
      const buttons = [...document.querySelectorAll('[data-settings-tab]')],index = buttons.indexOf(button);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : event.key === 'ArrowRight' ? (index + 1) % buttons.length : event.key === 'ArrowLeft' ? (index + buttons.length - 1) % buttons.length : null;
      if (next == null) return;event.preventDefault();buttons[next].focus();buttons[next].click();
    };
  });
  bindPricingGaps();
  const items = state.settingsTab === 'sources' ? s.sources : configuredHosts(s);
  document.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => editItem(items.find((i) => i.id === b.dataset.edit)));
  document.querySelectorAll('[data-enable]').forEach((input) => input.onchange = async () => {
    const next = structuredClone(state.settings),id = input.dataset.enable;input.disabled = true;
    if (id === 'local') next.localMonitor = { ...next.localMonitor, enabled: input.checked };else next.hosts.find((h) => h.id === id).monitoringEnabled = input.checked;
    try {await window.AieyesAgentSettings.commit(next);} catch (error) {notify(String(error), 'error', 'save');} finally
    {const saved = state.settings;input.checked = id === 'local' ? saved.localMonitor?.enabled !== false : saved.hosts.find((h) => h.id === id)?.monitoringEnabled !== false;input.disabled = false;}
  });
  document.querySelectorAll('[data-device-quota]').forEach(input => input.onchange = async () => {
    const next = structuredClone(state.settings), id = input.dataset.deviceQuota;
    input.disabled = true;
    if (id === 'local') next.localQuotaMonitoringEnabled = input.checked;
    else next.hosts.find(h => h.id === id).quotaMonitoringEnabled = input.checked;
    try {await window.AieyesAgentSettings.commit(next);}
    catch (error) {notify(String(error), 'error', 'save');}
    finally {input.checked = AieyesUI.monitorsQuota(state.settings, id);input.disabled = false;}
  });
  document.querySelectorAll('[data-device-collection]').forEach(group => group.onchange = async event => {
    const next = structuredClone(state.settings), id = group.dataset.deviceCollection, mode = event.target.value;
    group.disabled = true;
    AieyesUI.setCollection(next, id, mode !== 'history', mode === 'history' ? undefined : mode === 'live');
    try {await window.AieyesAgentSettings.commit(next);renderSettings(false);}
    catch (error) {notify(String(error), 'error', 'save');}
    finally {
      const current = AieyesUI.collectionMode(state.settings, id);
      for (const input of group.elements) input.checked = input.value === current;
      group.disabled = false;
    }
  });
  document.querySelectorAll('[data-copy-ssh]').forEach((button) => button.onclick = async () => {
    button.closest('details')?.removeAttribute('open');
    const host = draftSettings().hosts.find((row) => row.id === button.dataset.copySsh);if (!host) return;
    const command = AieyesUI.sshCommand(host, document.documentElement.dataset.platform);
    try {await navigator.clipboard.writeText(command);notify(AieyesI18n.t("已复制 {0}", command));} catch (_) {notify(AieyesI18n.t("复制失败"), 'error');}
  });
  document.querySelectorAll('[data-remove]').forEach((button) => button.onclick = () => {
    button.closest('details')?.removeAttribute('open');
    const kind = state.settingsTab,id = button.dataset.remove,item = draftSettings()[kind].find((row) => row.id === id);
    const linked = kind === 'hosts' ? draftSettings().sources.filter((src) => src.hostId === id) : [];
    const impact = linked.length ? `<p>${AieyesI18n.t("保存后，以下 {0} 个数据源将暂停，并需要重新选择服务器：", linked.length)}</p><ul>${linked.map((src) => `<li>${escapeHTML(src.name)}</li>`).join('')}</ul>` : `<p>${AieyesI18n.t("已导入的用量历史会保留。重新连接时需要再次添加配置。")}</p>`;
    confirmDestructive(kind === 'hosts' ? AieyesI18n.t("移除服务器") : AieyesI18n.t("移除数据源"), `<p>${AieyesI18n.t("确认移除「{0}」？", escapeHTML(item.name || item.target))}</p>${impact}`, async () => {
      const next = structuredClone(state.settings);next[kind] = next[kind].filter((row) => row.id !== id);
      if (kind === 'hosts') {
        for (const agent of next.agents ?? []) agent.machineIds = agent.machineIds.filter((machine) => machine !== id);
      }
      if (kind === 'sources') for (const account of next.accounts) if (account.quotaSourceId === id) account.quotaSourceId = null;
      await window.AieyesAgentSettings.commit(next);renderSettings(false);notify(linked.length ? AieyesI18n.t("已移除服务器，{0} 个关联数据源将暂停", linked.length) : AieyesI18n.t("已移除配置，历史记录将保留"));
    }, AieyesI18n.t("确认移除"));
  });
  if ($('#add-item')) $('#add-item').onclick = () => editItem();

  if ($('#general-form')) $('#general-form').onsubmit = (e) => {e.preventDefault();scheduleGeneralSave();};
  if ($('#history-rescan')) {
    updateRescanStatus();
    $('#history-rescan').onclick = () => {
      if (collectionBlocked()) return;
      showEditor(AieyesI18n.t("全量重扫历史记录"), `<p>${AieyesI18n.t("将从头读取所有已启用本机及服务器数据源的完整日志，修复可确认的历史重复。")}</p><p>${AieyesI18n.t("已有历史和价格快照会保留；日志较多时可能需要较长时间。")}</p>`, () => {setTimeout(() => void rescan(), 0);});
      $('#editor').dataset.kind = 'confirmation';$('#editor-form button[type=submit]').textContent = AieyesI18n.t("开始重扫");
    };
  }
  window.AieyesUpdates?.bindSettings();
  if ($('#sync-prices')) $('#sync-prices').onclick = syncPrices;
  if ($('#reference-prices')) $('#reference-prices').onclick = () => referencePrices();
  if ($('#add-price')) $('#add-price').onclick = () => editPrice();
  bindPrices();bindPriceViewport();bindExistingMappings();
  if ($('#price-search')) $('#price-search').oninput = (e) => {state.priceSearch = e.target.value;$('.prices-list').scrollTop = 0;$('.prices-list').innerHTML = priceRows();bindPrices();};
  bindPriceDirtyBar();
  if ($('#field-appMode')) bindProxy('app');
  if ($('#mapping-form')) $('#mapping-form').onsubmit = (event) => {event.preventDefault();submitMapping();};
  document.querySelectorAll('[data-unmap]').forEach((b) => b.onclick = () => job(AieyesI18n.t("移除模型映射"), async () => {const next = structuredClone(state.settings);delete next.modelMappings[b.dataset.unmap];await saveSettings(next);repricePending = true;renderSettings(false);}));
  restoreView(view);
  window.AieyesMotion?.didRender('settings:' + state.settingsTab + ':' + (state.settingsTab === 'general' ? state.generalTab : state.settingsTab === 'integrations' ? state.settingsAgent : ''), $('#settings-panel'));
  } finally { state.settingsRenderDepth--; }
}
let editorSelectors = [],editorSaving = false,editorOpener = null,editorOpenerSelector = null,editorBaseline = '',editorExtraSnapshot = () => null;
const editorSnapshot = () => JSON.stringify([AieyesUI.formValues($('#editor-form')), editorExtraSnapshot()]);
function clearEditorSelectors() {editorSelectors.forEach((c) => c.destroy());editorSelectors = [];}
function finishEditor() {
  clearEditorSelectors();$('.shell').inert = false;$('#editor-backdrop').hidden = true;document.body.classList.remove('editor-open');
  if (editorOpener || editorOpenerSelector) {const target = editorOpener?.isConnected ? editorOpener : editorOpenerSelector ? document.querySelector(editorOpenerSelector) : null;(target ?? $('#add-item') ?? $('#add-price') ?? $('.settings-tabs .active'))?.focus({ preventScroll: true });}
  editorOpener = null;editorOpenerSelector = null;updateSettingsSaveBar();updateRescanStatus();
}
function closeEditor(force = false) {
  if (editorSaving) return;
  if (!force && editorSnapshot() !== editorBaseline) {
    let guard = $('#editor-discard');if (!guard) {guard = document.createElement('div');guard.id = 'editor-discard';guard.className = 'discard-guard';guard.setAttribute('role', 'alert');guard.innerHTML = `<p>${AieyesI18n.t("此编辑器有未保存内容。")}</p><button type="button" id="editor-continue">${AieyesI18n.t("继续编辑")}</button><button type="button" id="editor-confirm-discard" class="danger">${AieyesI18n.t("放弃更改")}</button>`;$('#editor-form').append(guard);$('#editor-continue').onclick = () => {guard.remove();$('#editor-fields input')?.focus();};$('#editor-confirm-discard').onclick = () => closeEditor(true);}$('#editor-continue').focus();return;
  }
  $('#editor').close();finishEditor();
}
// Destructive confirmations share one shell: a danger-styled confirm button and focus on Cancel.
function confirmDestructive(title, html, onConfirm, confirmLabel, { danger = true } = {}) {
  if (editorSaving) return;
  showEditor(title, html, onConfirm);
  const submit = $('#editor-form button[type=submit]');$('#editor').dataset.kind = 'confirmation';submit.textContent = confirmLabel;submit.classList.toggle('danger', danger);
  $('#cancel-editor').focus();
}
function showEditor(title, html, onSubmit, kind = 'source', canSubmit = null) {
  if (editorSaving) return;
  $('#editor-discard')?.remove();editorExtraSnapshot = () => null;editorBaseline = '';editorOpener = document.activeElement;editorOpenerSelector = focusSelector(editorOpener);clearEditorSelectors();
  $('#editor').dataset.kind = kind;$('#editor-title').textContent = title;$('#editor-fields').innerHTML = html;
  $('#editor-error').hidden = true;$('#editor-error').textContent = '';
  const saveButton = $('#editor-form button[type=submit]');
  saveButton.textContent = AieyesI18n.t("保存");saveButton.classList.remove('danger');
  const reason = $('#editor-submit-reason');
  const fieldLabel = (input) => {const label = input.labels?.[0];return label ? [...label.childNodes].filter((node) => !node.classList?.contains('required-field') && node.tagName !== 'SMALL').map((node) => node.textContent).join('').trim() : input.name;};
  const updateRequired = () => {
    if (editorSaving) return;
    const missing = [...$('#editor-fields').querySelectorAll('input[required]')].filter((input) => !input.value.trim() && !input.closest('[hidden]'));
    saveButton.disabled = (canSubmit && !canSubmit(new FormData($('#editor-form')))) || missing.length > 0;
    if (reason) {reason.textContent = missing.length ? AieyesI18n.t("填写「{0}」后即可保存", missing.map(fieldLabel).join('、')) : '';reason.hidden = !missing.length;}
  };
  $('#editor-form').oninput = updateRequired;updateRequired();
  $('#editor-form').onsubmit = async (e) => {
    e.preventDefault();updateRequired();if (editorSaving || saveButton.disabled) return;
    const data = new FormData(e.target),controls = [...e.target.querySelectorAll('button,input,select,textarea')].map((control) => [control, control.disabled]);
    const submit = $('#editor-form button[type=submit]'),label = submit.textContent;
    editorSaving = true;controls.forEach(([control]) => control.disabled = true);submit.textContent = AieyesI18n.t("保存中…");
    $('#editor-error').hidden = true;let saved = false;
    try {await onSubmit(data);saved = true;}
    catch (error) {AieyesUI.showError($('#editor-error'), error.message ?? String(error), AieyesI18n.t("保存失败，输入已保留"));$('#editor-error').hidden = false;} finally
    {editorSaving = false;controls.forEach(([control, disabled]) => control.disabled = disabled);submit.textContent = label;}
    if (saved) closeEditor(true);else
    {$('#editor-error').tabIndex = -1;$('#editor-error').focus({ preventScroll: true });}
  };
  queueMicrotask(() => {editorBaseline = editorSnapshot();});
  window.AieyesSingleSelect?.mountAll($('#editor'));
  // Keep native-window controls interactive; only the application page is inert.
  $('.shell').inert = true;$('#editor-backdrop').hidden = false;document.body.classList.add('editor-open');$('#editor').show();
  // Forms start at their first field so Enter cannot cancel by accident; confirmations without fields keep focus on Cancel.
  const firstField = [...$('#editor-fields').querySelectorAll('input,select,textarea,[role=combobox]')].find((c) => !c.disabled && !c.readOnly && c.type !== 'hidden' && c.tabIndex >= 0 && c.getClientRects().length);
  (firstField ?? $('#cancel-editor')).focus();
}
document.addEventListener('keydown', (event) => {
  if (!$('#editor') || !$('#editor').open || event.defaultPrevented) return;
  if (event.key === 'Escape') {event.preventDefault();closeEditor();return;}
  if (event.key !== 'Tab') return;
  const controls = [...document.querySelectorAll('#titlebar:not([hidden]) button,#editor button,#editor input,#editor select,#editor textarea,#editor summary,#editor a[href],#editor [tabindex]')].filter((element) => {
    if (element.disabled || element.tabIndex < 0 || element.closest('[hidden],[inert]')) return false;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS' && !parent.open && element !== parent.querySelector(':scope > summary')) return false;
    return element.checkVisibility ? element.checkVisibility({ checkVisibilityCSS: true }) : element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  });
  if (!controls.length) return;
  const index = controls.indexOf(document.activeElement),next = index < 0 ? event.shiftKey ? controls.length - 1 : 0 : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
  event.preventDefault();controls[next].focus();
});
function editAccount(index) {
  if (index == null) window.AieyesAgentSettings.addAccount();else
  window.AieyesAgentSettings.openDetails(state.settings.accounts[index]);
}
function proxyParts(url) {
  try {
    const u = new URL(url);
    if (['http:', 'https:', 'socks5:', 'socks5h:'].includes(u.protocol) && !u.username && !u.password && (!u.pathname || u.pathname === '/') && !u.search && !u.hash) {
      return { protocol: u.protocol.slice(0, -1), host: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || (u.protocol === 'http:' ? '80' : u.protocol === 'https:' ? '443' : '1080'), url };
    }
  } catch {}
  return { protocol: url ? 'url' : 'http', host: '127.0.0.1', port: '7890', url: url ?? '' };
}
function proxyFields(prefix, proxy, inherit = false) {
  const p = proxyParts(proxy?.url ?? '');
  return select(prefix + 'Mode', AieyesI18n.t("连接方式"), [...(inherit ? [['inherit', AieyesI18n.t("跟随应用")]] : []), ['system', AieyesI18n.t("系统代理")], ['direct', AieyesI18n.t("直连")], ['custom', AieyesI18n.t("指定代理")]], proxy?.mode ?? (inherit ? 'inherit' : 'system')) + `<div id="${prefix}-proxy-address">${select(prefix + 'Protocol', AieyesI18n.t("协议"), [['http', 'HTTP'], ['https', 'HTTPS'], ['socks5', 'SOCKS5'], ['socks5h', 'SOCKS5H'], ['url', AieyesI18n.t("自定义 URL")]], p.protocol)}<div id="${prefix}-proxy-basic">${field(prefix + 'Host', 'Host', p.host)}${field(prefix + 'Port', AieyesI18n.t("端口"), p.port, '', 'number')}</div><div id="${prefix}-proxy-url">${field(prefix + 'URL', AieyesI18n.t("代理 URL"), p.url)}</div></div><div class="actions"><button type="button" id="${prefix}-proxy-test">${AieyesI18n.t("测试连接")}</button><span id="${prefix}-proxy-result" role="status"></span></div>`;
}
function bindProxy(prefix) {
  const protocol = $('#field-' + prefix + 'Protocol');let previous = protocol.value;
  const sites=document.createElement('div');
  sites.className='proxy-sites';
  $('#'+prefix+'-proxy-result').parentNode.after(sites);
  let revision = 0;const clearResult = () => {revision++;const node=$('#' + prefix + '-proxy-result');
    if (node.dataset.measured) sites.dataset.stale=AieyesI18n.t("旧配置的测试结果");
    else node.textContent='';};
  for (const name of [prefix + 'Mode', prefix + 'Protocol', prefix + 'Host', prefix + 'Port', prefix + 'URL', ...(prefix === 'app' ? ['proxyTestUrls'] : [])]) $('#field-' + name)?.addEventListener('input', clearResult);
  const update = () => {
    const active = $('#field-' + prefix + 'Mode').value === 'custom',custom = protocol.value === 'url';
    $('#' + prefix + '-proxy-address').hidden = !active;$('#' + prefix + '-proxy-basic').hidden = custom;$('#' + prefix + '-proxy-url').hidden = !custom;
  };
  $('#field-' + prefix + 'Mode').onchange = update;
  protocol.onchange = () => {
    if (protocol.value === 'url' && previous !== 'url') {
      try {const form = protocol.closest('form'),f = new FormData(form);f.set(prefix + 'Mode', 'custom');f.set(prefix + 'Protocol', previous);$('#field-' + prefix + 'URL').value = proxyValue(f, prefix).url;} catch {}
    }
    previous = protocol.value;update();
  };update();
  $('#' + prefix + '-proxy-test').onclick = async () => {
    const button = $('#' + prefix + '-proxy-test'),result = $('#' + prefix + '-proxy-result');button.disabled = true;sites.replaceChildren();delete sites.dataset.stale;delete result.dataset.measured;result.removeAttribute('title');result.textContent = AieyesI18n.t("测试中…");
    const testedRevision = revision;
    try {const form = protocol.closest('form'),f = new FormData(form);const proxy = proxyValue(f, prefix) ?? state.settings.proxy;
      const urls = prefix === 'app' ? f.get('proxyTestUrls')?.split(',').map((s) => s.trim()).filter(Boolean) : state.settings.proxyTestUrls;
      const snapshot = await api('network.test', { proxy, ...(urls ? { urls } : {}), force: true });if (revision === testedRevision) {result.dataset.measured='1';
        result.textContent = AieyesNetwork.label(snapshot);
        sites.textContent = (snapshot.mode==='system'?AieyesI18n.t("系统代理"):snapshot.mode==='direct'?AieyesI18n.t("直连"):AieyesI18n.t("代理"))+' · '+new Date(snapshot.testedAt*1000).toLocaleString(AieyesI18n.locale);
        for(const site of snapshot.sites ?? []) {
          const row=document.createElement('div');row.textContent=AieyesNetwork.siteText(site);row.dataset.outcome = Number.isFinite(site.latencyMs) ? 'ok' : 'error';
          const [target,...reading]=row.textContent.split(' · ');
          const address=document.createElement('span'),value=document.createElement('b');
          address.textContent=target;value.textContent=reading.join(' · ');row.replaceChildren(address,value);
          sites.append(row);
        }}
    } catch (error) {if (revision === testedRevision) AieyesUI.showError(result, AieyesI18n.t('请检查连接方式和测试地址'), AieyesI18n.t("连接测试失败"));} finally {button.disabled = false;}
  };
}
function proxyValue(f, prefix) {
  const mode = f.get(prefix + 'Mode');if (mode === 'inherit') return null;
  let url = f.get(prefix + 'URL') ?? '';
  if (mode === 'custom' && f.get(prefix + 'Protocol') !== 'url') {
    let host = f.get(prefix + 'Host').trim(),port = Number(f.get(prefix + 'Port'));
    if (!host || /[\s/@?#]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error(AieyesI18n.t("请输入有效代理地址和端口"));
    host = host.replace(/^\[|\]$/g, '');if (host.includes(':')) host = `[${host}]`;
    url = `${f.get(prefix + 'Protocol')}://${host}:${port}`;
  }
  return { mode, url };
}
function editItem(existing) {
  if (state.settingsTab === 'integrations') return window.AieyesAgentSettings.advanced(existing, existing?.provider || state.settingsAgent);
  const base = structuredClone(state.settings),item = structuredClone(existing ?? { id: crypto.randomUUID(), name: '', target: '', authMode: 'ssh', username: '', passwordRef: '', port: null, identityFile: '', shell: '/bin/bash', preCommand: '', enabled: true, metrics: Object.keys(groups), devices: [], details: Object.keys(detailOptions) });
  const body = (!existing ? `<button type="button" data-ssh-import>${AieyesI18n.t("从 SSH 配置导入")}</button>` : '') + field('name', AieyesI18n.t("名称"), item.name, item.id === 'local' ? '' : AieyesI18n.t("可选 · 默认显示 SSH 地址")) + field('target', AieyesI18n.t("SSH 别名或地址"), item.target, AieyesI18n.t("my-server 或 user@host"), 'text', item.id !== 'local') + field('port', AieyesI18n.t("端口"), item.port ?? '', AieyesI18n.t("默认"), 'number') + select('authMode', AieyesI18n.t("登录方式"), [['ssh', AieyesI18n.t("SSH 配置 / 密钥")], ['password', AieyesI18n.t("用户名和密码")]], item.authMode ?? 'ssh') + field('username', AieyesI18n.t("用户名"), item.username ?? '', AieyesI18n.t("跟随地址或 SSH 配置")) + `<div id="host-password">${field('password', AieyesI18n.t("密码（留空保留）"), '', '', 'password')}</div><div id="host-key">${field('identityFile', AieyesI18n.t("密钥路径"), item.identityFile, AieyesI18n.t("跟随 SSH 配置"))}</div>` + `<section class="host-selectors"><div id="metric-select"></div><div class="section-head"><h3>${AieyesI18n.t("设备")}</h3><button type="button" id="discover-devices" title="${AieyesI18n.t("通过 SSH 读取远端设备列表")}">${AieyesI18n.t("读取设备")}</button></div><div id="discovery-status" class="error" role="status" hidden></div><div id="device-selects" class="device-selects"></div><div id="detail-select"></div></section><details class="advanced"><summary>${AieyesI18n.t("高级设置")}</summary>${field('shell', AieyesI18n.t("远程 Shell"), item.shell) + field('devices', AieyesI18n.t("设备表达式"), item.devices.join(', '), 'network:eth0, gpu:0, filesystems:/')}</details>`;
  showEditor(item.id === 'local' ? AieyesI18n.t("本机监测") : AieyesI18n.t("SSH 主机"), body, async (f) => {
    const next = structuredClone(base),host = structuredClone(item);
    for (const k of ['name', 'target', 'identityFile', 'shell', 'authMode', 'username']) host[k] = f.get(k);
    host.target = host.target.trim();
    host.port = f.get('port') ? Number(f.get('port')) : null;host.devices = f.get('devices').split(',').map((s) => s.trim()).filter(Boolean);if (!host.name) host.name = host.target;
    let created;
    try {
      if (host.id !== 'local' && host.authMode === 'password' && f.get('password')) {
        const saved = await api('hosts.credentials.save', { password: f.get('password') });
        if (!saved.passwordRef) throw new Error(AieyesI18n.t("未获得密码引用"));
        created = saved.passwordRef;host.passwordRef = created;
      }
      if (host.id === 'local') next.localMonitor = { enabled: host.enabled, metrics: host.metrics, devices: host.devices, details: host.details };else {const index = next.hosts.findIndex((h) => h.id === host.id);if (index < 0) next.hosts.push(host);else next.hosts[index] = host;}
      await window.AieyesAgentSettings.commit(next, base);
    } catch (error) {
      if (created) await api('hosts.credentials.delete', { passwordRef: created }).catch(() => {});
      throw error;
    }
    renderSettings(false);
  }, 'host');
  if (item.id === 'local') for (const key of ['name', 'target', 'port', 'authMode', 'username', 'password', 'identityFile', 'shell']) {const el = $('#field-' + key);if (el) el.closest('.form-row').hidden = true;}
  const selectors = $('.host-selectors'),advanced = document.createElement('details');advanced.className = 'monitor-options';advanced.open = Boolean(existing);advanced.innerHTML = `<summary>${AieyesI18n.t("监控指标与设备")}</summary>`;selectors.before(advanced);advanced.append(selectors);
  if (item.id !== 'local') {
    $('#field-name').closest('.form-row').insertAdjacentHTML('beforebegin', `<h3>${AieyesI18n.t("1 · SSH 连接")}</h3>`);
    advanced.querySelector('summary').textContent = AieyesI18n.t("2 · 监控指标与设备");
  }
  const connect = $('#discover-devices'),connection = document.createElement('div');connection.className = 'host-connection';advanced.before(connection);connection.append(connect, $('#discovery-status'));connect.textContent = AieyesI18n.t("连接并读取设备");
  bindPathSelection(false);bindHostSelectors(item);
  const auth = () => {$('#host-password').hidden = $('#field-authMode').value !== 'password';$('#host-key').hidden = !$('#host-password').hidden;};$('#field-authMode').onchange = auth;auth();
}
function bindPathSelection(source) {
  const input = source ? $('#field-path') : $('#field-identityFile');if (!input) return;
  const row = input.closest('.form-row'),controls = document.createElement('div');controls.className = 'path-actions';controls.innerHTML = `<button type="button" class="path-pick">${AieyesI18n.t("选择…")}</button><button type="button" class="path-check">${AieyesI18n.t("检测路径")}</button><span class="path-status" role="status"></span>`;const group = document.createElement('div');group.className = 'path-field';input.replaceWith(group);group.append(input, controls);
  const remote = () => source && Boolean($('#field-hostId')?.value);
  controls.querySelector('.path-pick').onclick = async () => {try {const result = await window.__TAURI__.core.invoke('select_local_path', { directory: source && $('#field-provider')?.value !== 'deepseek', initial: input.value });if (result) {input.value = result;input.dispatchEvent(new Event('input', { bubbles: true }));}} catch (e) {controls.querySelector('.path-status').textContent = AieyesI18n.message(String(e));}};
  controls.querySelector('.path-check').onclick = async () => {const status = controls.querySelector('.path-status');try {status.textContent = (await window.__TAURI__.core.invoke('check_local_path', { path: input.value })) ? AieyesI18n.t("路径存在") : AieyesI18n.t("路径不存在，请检查");} catch (e) {status.textContent = AieyesI18n.message(String(e));}};
  const update = () => {controls.querySelectorAll('button').forEach((b) => b.hidden = remote());controls.querySelector('.path-status').textContent = remote() ? AieyesI18n.t("远程路径 · ") + (draftSettings().hosts.find((h) => h.id === $('#field-hostId').value)?.name ?? AieyesI18n.t("SSH 主机")) : '';};$('#field-hostId')?.addEventListener('change', update);update();
}
function bindHostSelectors(item) {
  const selectors = AieyesSelect;editorExtraSnapshot = () => [item.metrics, item.details];
  let discovered = {},deviceControls = [],discoveryRevision = 0;
  const discoveryIdentity = () => JSON.stringify(['target', 'port', 'identityFile', 'shell', 'authMode', 'username', 'password'].map((k) => $('#field-' + k)?.value));
  for (const key of ['target', 'port', 'identityFile', 'shell', 'authMode', 'username', 'password']) $('#field-' + key)?.addEventListener('input', () => {discoveryRevision++;discovered = {};redrawDevices();$('#discovery-status').hidden = false;$('#discovery-status').textContent = AieyesI18n.t("连接配置已更改，请重新读取设备");});
  const tokens = () => selectors.parse($('#field-devices').value);
  const detailGroup = { cpuTimes: 'cpu', memoryCache: 'memory', swap: 'memory', fsAvailable: 'filesystems', fsType: 'filesystems', inodes: 'filesystems', diskIops: 'disk', diskBusy: 'disk', networkTotals: 'network', networkErrors: 'network', gpuMemory: 'gpu', gpuThermals: 'gpu' };
  item.details ??= Object.keys(detailOptions);
  function redrawDevices() {
    deviceControls.forEach((c) => {c.destroy();editorSelectors.splice(editorSelectors.indexOf(c), 1);});
    deviceControls = [];$('#device-selects').replaceChildren();
    for (const [group, title] of Object.entries(groups).filter(([g]) => g !== 'memory')) {
      const root = document.createElement('div');$('#device-selects').append(root);
      const options = () => {
        const rows = (discovered[group] ?? []).filter((d) => group !== 'cpu' || d.id !== 'cpu');
        const known = new Set(rows.map((d) => d.id));
        return [...rows.map((d) => ({ id: d.id, type: d.type, label: [d.id, d.type ?? d.name].filter(Boolean).join(' · ') })),
        ...selectors.deviceIds(tokens(), group).filter((id) => !known.has(id)).map((id) => ({ id, label: id, unavailable: true }))];
      };
      const control = selectors.mount(root, { title, options, selected: () => group === 'filesystems' && !tokens().some((s) => s.startsWith('filesystems:')) ? options().filter((o) => selectors.recommendedFilesystem(o.id, o.type)).map((o) => o.id) : selectors.deviceSelected(tokens(), group, options().map((o) => o.id)), all: () => tokens().includes(group + ':__all__') || group !== 'filesystems' && !tokens().some((s) => s.startsWith(group + ':')), disabled: () => !item.metrics.includes(group),
        onChange: (selected, { all }) => {$('#field-devices').value = selectors.writeDevices(tokens(), group, selected, all).join(', ');} });
      deviceControls.push(control);editorSelectors.push(control);
    }
  }
  const metrics = selectors.mount($('#metric-select'), { title: AieyesI18n.t("采集项目"), options: () => Object.entries(groups).map(([id, label]) => ({ id, label })), selected: () => item.metrics,
    onChange: (values) => {item.metrics = values;deviceControls.forEach((c) => c.refresh());details.refresh();} });
  // Disabled categories retain their saved detail values; only enabled categories are editable.
  const details = selectors.mount($('#detail-select'), { title: AieyesI18n.t("显示细分项"), options: () => Object.entries(detailOptions).filter(([id]) => id === 'uptime' || item.metrics.includes(detailGroup[id])).map(([id, label]) => ({ id, label })), selected: () => item.details,
    onChange: (values) => {item.details = values;} });
  editorSelectors.push(metrics, details);redrawDevices();
  $('#field-devices').onchange = redrawDevices;
  $('#discover-devices').onclick = async () => {
    const button = $('#discover-devices'),status = $('#discovery-status');
    button.disabled = true;button.textContent = AieyesI18n.t("读取中…");status.hidden = true;
    const form = $('#editor-form'),f = new FormData(form),host = { ...item },identity = discoveryIdentity(),revision = ++discoveryRevision;
    for (const key of ['target', 'identityFile', 'shell', 'authMode', 'username']) host[key] = f.get(key);
    host.target = host.target.trim();
    host.port = f.get('port') ? Number(f.get('port')) : null;
    let temporaryReference;
    try {
      if (host.authMode === 'password' && f.get('password')) {const saved = await api('hosts.credentials.save', { password: f.get('password') });temporaryReference = saved.passwordRef;host.passwordRef = temporaryReference;}
      const sample = await api('hosts.discover', { host });
      if (!$('#editor').open || !button.isConnected || revision !== discoveryRevision || identity !== discoveryIdentity()) return;
      for (const group of Object.keys(groups)) if (Array.isArray(sample[group])) discovered[group] = sample[group];
      redrawDevices();const options = $('.monitor-options');if (options) options.open = true;
      status.textContent = Object.keys(sample.errors ?? {}).map((k) => AieyesI18n.t("{0}读取失败", groups[k] ?? k)).join(' · ');if (!status.textContent) status.textContent = AieyesI18n.t("从 {0} 读取 · {1}", host.target, timeLabel(Date.now())) + (Array.isArray(sample.gpus) ? " · GPU × " + sample.gpus.length : "");status.hidden = false;
    } catch (error) {if (button.isConnected && revision === discoveryRevision && identity === discoveryIdentity()) {AieyesUI.showError(status, String(error), AieyesI18n.t("设备读取失败"));status.hidden = false;}} finally
    {if (temporaryReference) await api('hosts.credentials.delete', { passwordRef: temporaryReference }).catch(() => {});button.disabled = false;button.textContent = AieyesI18n.t("读取设备");}
  };
}
function editPrice(existing) {
  const original = existing && state.prices.find((p) => p.id === existing.id);
  const price = structuredClone((existing && priceEdits.get(existing.id)) ?? existing ?? { id: '', name: '', input: null, output: null, cacheRead: null, cacheWrite: null, fetchedAt: 0 });
  showEditor(AieyesI18n.t("模型价格 · USD / 百万 Token"), field('id', AieyesI18n.t("模型 ID"), price.id) + field('name', AieyesI18n.t("显示名称"), price.name) + [['input', AieyesI18n.t("输入")], ['output', AieyesI18n.t("输出")], ['cacheRead', AieyesI18n.t("缓存读取")], ['cacheWrite', AieyesI18n.t("缓存写入")]].map(([k, label]) => field(k, label, price[k] == null ? '' : price[k] * 1e6, AieyesI18n.t("待定价"))).join(''), async (f) => {price.id = original?.id ?? f.get('id').trim();if (!price.id) throw new Error(AieyesI18n.t("请输入模型 ID"));price.name = f.get('name');for (const k of ['input', 'output', 'cacheRead', 'cacheWrite']) {const v = f.get(k).trim();price[k] = v === '' ? null : Number(v) / 1e6;if (price[k] != null && (!Number.isFinite(price[k]) || price[k] < 0)) throw new Error(AieyesI18n.t("价格需要为非负数"));}
    const saved = state.prices.find((p) => p.id === price.id) ?? original;
    if (saved) {if (samePrice(saved, price)) priceEdits.delete(price.id);else priceEdits.set(price.id, price);if (state.page === 'settings' && state.settingsTab === 'prices') refreshPriceList();return;}
    await api('prices.save', { prices: [price] });await loadPriceList();await loadDashboard();renderSettings();markSaved();});
  $('#editor').dataset.kind = 'price';
  if (original) {
    $('#field-id').readOnly = true;
    $('#editor-form button[type=submit]').textContent = AieyesI18n.t("完成");
  }
}
if (!PANEL) {
  const toggle = $('#sidebar-toggle');
  // Do not navigate away from a monitor until the user chooses a search result.
  const openSettingsSearch = () => {
    if (document.querySelector('dialog[open]')) return;
    const modal = document.createElement('dialog'), opener = document.activeElement;
    modal.id = 'settings-search-modal';modal.setAttribute('aria-label', AieyesI18n.t("搜索设置"));
    modal.innerHTML = `<div class="dialog-head"><input type="search" autofocus autocomplete="off" spellcheck="false" role="combobox" aria-controls="quick-results" aria-expanded="false" aria-label="${AieyesI18n.t("搜索设置")}" placeholder="${AieyesI18n.t("搜索设置")}"><button type="button" aria-label="${AieyesI18n.t("关闭")}">${uiIcon('x')}</button></div><div id="quick-results" role="listbox"></div>`;
    const input = modal.querySelector('input'), list = modal.querySelector('[role=listbox]');
    let results = [], selected = 0;
    const highlight = i => {
      selected = i;
      for (const row of list.children) row.setAttribute('aria-selected', String(row === list.children[i]));
      const row = list.children[i];if (!row) return;
      input.setAttribute('aria-activedescendant', row.id);row.scrollIntoView({block:'nearest'});
    };
    const choose = i => {
      const row = results[i];if (!row) return;
      modal.close('selected');AieyesSettingsPages.openResult(row);
    };
    input.oninput = () => {
      results = input.value.trim() ? AieyesSettingsIndex.search(input.value) :
        AieyesSettingsIndex.entries.filter(row => ['网络代理','订阅额度重置提醒','面板显示账户','额度查询'].includes(row.title) && AieyesSettingsIndex.available(row.page));
      list.innerHTML = results.map((row,i) => `<button type="button" tabindex="-1" id="quick-hit-${i}" data-settings-result="${i}" role="option"><strong>${escapeHTML(AieyesI18n.t(row.title))}</strong><small>${escapeHTML(AieyesSettingsIndex.resultDetail(row))}</small></button>`).join('');
      input.setAttribute('aria-expanded', String(Boolean(results.length)));input.removeAttribute('aria-activedescendant');
      if (results.length) highlight(0);else if (input.value.trim()) list.textContent = AieyesI18n.t("没有匹配项");
    };
    list.onclick = e => {const hit = e.target.closest('[data-settings-result]');if (hit) choose(Number(hit.dataset.settingsResult));};
    modal.onkeydown = e => {
      e.stopPropagation();if (e.isComposing) return;
      if (e.key === 'Escape') {e.preventDefault();modal.close();return;}
      if (e.target !== input || !results.length) return;
      if (e.key === 'Enter') {e.preventDefault();choose(selected);}
      if (['ArrowUp','ArrowDown'].includes(e.key)) {e.preventDefault();highlight((selected + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);}
    };
    modal.querySelector('button').onclick = () => modal.close();
    modal.onclose = () => {modal.remove();if (!modal.returnValue) opener?.focus({preventScroll:true});};
    document.body.append(modal);modal.showModal();input.focus();input.oninput();
  };
  $('#sidebar-settings-search').onclick = openSettingsSearch;
  document.addEventListener('keydown', (e) => {
    if ($('#editor')?.open || $('#quota-dialog')?.open || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (e.key.toLowerCase() === 'k') {e.preventDefault();void openSettingsSearch();}
    else if (e.key === '/') {e.preventDefault();openShortcuts();}
  });
  document.addEventListener('click', (e) => {
    const item = e.target instanceof Element ? e.target.closest('[data-shortcuts-open],[data-whats-new-open],[data-help-link]') : null;if (!item) return;
    item.closest('.workspace-help')?.removeAttribute('open');
    if (item.hasAttribute('data-shortcuts-open')) openShortcuts();
    else if (item.hasAttribute('data-whats-new-open')) void openSettings({ category: 'general', section: 'updates' });
    else {
      const url = item.dataset.helpLink === 'issues' ? 'https://github.com/JesmonX/Aieyes/issues' : AieyesI18n.language === 'en' ? 'https://aieyes.2h3ngy4n.space/' : 'https://aieyes.2h3ngy4n.space/zh-CN/';
      void window.__TAURI__?.core.invoke('updates_open_link', { url }).catch((error) => notify(String(error), 'error'));
    }
  });
  const update = () => {const saved = localStorage.getItem('sidebar.collapsed'),collapsed = saved == null ? innerWidth < (document.documentElement.dataset.platform === 'windows' ? 974 : 1000) : saved === 'true';document.body.classList.toggle('sidebar-collapsed', collapsed);toggle.setAttribute('aria-expanded', String(!collapsed));toggle.title = collapsed ? AieyesI18n.t("展开导航") : AieyesI18n.t("收起导航");toggle.setAttribute('aria-label', toggle.title);drawActivityLine();};toggle.onclick = () => {localStorage.setItem('sidebar.collapsed', String(!document.body.classList.contains('sidebar-collapsed')));if (window.AieyesMotion) AieyesMotion.sidebar(update);else update();};addEventListener('resize', update);update();
}
document.querySelectorAll('[data-page]').forEach((button) => button.onclick = () => {
  if (button.dataset.page === 'settings') {void openSettings({ category: 'general' });return;}
  void navigatePage(button.dataset.page);
});
if (PANEL) document.addEventListener('click', (event) => {if (event.target.closest('[data-guide-open]')) void openSettings({ category: 'setup' });});
if (!PANEL) {
  document.querySelectorAll('aside [data-settings-tab]').forEach((button) => button.onclick = () => openSettings({ category: button.dataset.settingsTab }));
  document.querySelectorAll('aside [data-general-page]').forEach((button) => button.onclick = () => openSettings({ category: 'general', section: button.dataset.generalPage }));
  const buttons = [...document.querySelectorAll('aside nav button')];
  buttons.forEach((button, index) => button.onkeydown = (event) => {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : ['ArrowDown', 'ArrowRight'].includes(event.key) ? (index + 1) % buttons.length : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? (index + buttons.length - 1) % buttons.length : null;
    // Arrows only move focus (opening a page can start SSH sampling); Enter or Space activates.
    if (next == null) return;event.preventDefault();buttons.forEach((b, i) => b.tabIndex = i === next ? 0 : -1);buttons[next].focus();
  });
}
if ($('#editor')) {
  $('#editor').addEventListener('close', () => {if (!$('#editor').open) finishEditor();});
  $('#editor').addEventListener('cancel', (e) => {e.preventDefault();closeEditor();});
  $('#close-editor').onclick = $('#cancel-editor').onclick = () => closeEditor();
}
if (!PANEL) {bindRefreshMenu('refresh', 'refresh-menu');$('#refresh-page').onclick = () => void refreshPage();}
// Segmented selectors (§5.3) are a single tab stop: arrows, Home and End move focus between the
// options and Enter or Space selects, since selecting reloads data or starts SSH sampling.
document.addEventListener('keydown', (event) => {
  const button = event.target instanceof Element ? event.target.closest(':is(.agent-selector,.segmented,.tab-scroller) > button') : null;
  if (!button || button.hasAttribute('data-scroll-tabs')) return;
  const buttons = [...button.parentElement.children].filter((b) => b.matches('button:not([data-scroll-tabs])') && !b.disabled && b.getClientRects().length),index = buttons.indexOf(button);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : ['ArrowDown', 'ArrowRight'].includes(event.key) ? (index + 1) % buttons.length : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? (index + buttons.length - 1) % buttons.length : null;
  if (next == null || index < 0) return;
  event.preventDefault();buttons.forEach((b, i) => b.tabIndex = i === next ? 0 : -1);buttons[next].focus();buttons[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
});
$('#activity').setAttribute('aria-haspopup','dialog');$('#activity').setAttribute('aria-controls','activity-details');
$('#activity').setAttribute('role','button');$('#activity').tabIndex = 0;
$('#activity').onclick = activateActivity;$('#activity').onkeydown = (e) => {if (e.key === 'Enter' || e.key === ' ') {e.preventDefault();activateActivity();}};
document.addEventListener('keydown', (e) => {if ($('#editor')?.open || $('#quota-dialog')?.open) return;const refreshKey = e.key === 'F5' || ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'r');if (refreshKey) {e.preventDefault();if (!e.repeat) void refreshPage();return;}if (!(e.ctrlKey || e.metaKey)) return;const pageKey = { '1': 'agent', '2': 'analysis', '3': 'servers', '4': 'sessions' }[e.key];if (pageKey && !e.shiftKey && !e.altKey) {e.preventDefault();void navigatePage(pageKey);return;}if (e.key.toLowerCase() === 's' && state.page === 'settings' && !PANEL) {e.preventDefault();saveCurrentDraft();return;}if (e.key === ',') {e.preventDefault();void openSettings({ category: 'general' }).catch((error) => notify(String(error), 'error'));}if (e.shiftKey && e.key.toLowerCase() === 'd') {e.preventDefault();if (PANEL) openDetail();else {void navigatePage('agent');}}});
// Error text remains selectable; only the explicit close control dismisses it.
new ResizeObserver(() => {if (state.page === 'analysis') drawTrend();}).observe($('#content'));
function syncSharedAppearance(appearance) {
  if (!state.settings || !appearance) return;
  const previous = state.settings.appearance ?? { theme: 'system', accent: 'system' };
  state.settings.appearance = { ...appearance };
  if (state.settingsDraft) {
    const draft = state.settingsDraft.appearance ?? { ...previous };
    for (const key of ['theme', 'accent', 'chartPalette', 'chartContrast', 'language', 'style']) if (draft[key] === previous[key]) draft[key] = appearance[key];
    state.settingsDraft.appearance = draft;state.settingsBaseline = configKey(state.settings);
  }
  const form = $('#general-form');
  if (form) captureSettingsForms();
  const record = settingsForms.get('general-form:appearance');
  if (record) {
    for (const key of ['theme', 'accent', 'chartPalette', 'chartContrast', 'language', 'style']) {
      const name = 'appearance' + key[0].toUpperCase() + key.slice(1);
      if (record.values[name] === record.baseline[name]) record.values[name] = record.baseline[name] = appearance[key];
    }
    if (form && settingsFormKey(form) === 'general-form:appearance') {
      AieyesUI.restoreForm(form, record.values);form.dataset.draftBaseline = JSON.stringify(record.baseline);
    }
  }
}
window.addEventListener('aieyes:appearance', (event) => {
  // Adopt a sibling window's saved preference before rendering from local state.
  syncSharedAppearance(event.detail);
  updateChartPalettePreview();
  if (['agent', 'analysis'].includes(state.page) && state.dashboard) {if (interactionOpen()) pendingRender = true;else render();}
});
async function setThemePreference(theme) {
  if (!state.settings || state.themeSaving || state.settingsSaving || state.settingsCommitting) return;
  if (!['system', 'light', 'dark'].includes(theme) || (state.settings.appearance?.theme ?? 'system') === theme) return;
  state.themeSaving = true;window.AieyesTheme.setBusy(true);
  try {
    const base = structuredClone(state.settings),next = structuredClone(base);
    next.appearance = { ...(base.appearance ?? { accent: 'system' }), theme };
    const saved = await api('settings.patch', { base, settings: next });
    syncSharedAppearance(saved.appearance);window.AieyesTheme.apply(saved.appearance);
    if ($('#message')?.dataset.source === 'theme') notify('');
  } catch (error) {notify(AieyesI18n.t("主题保存失败：") + String(error), 'error', 'theme');} finally
  {state.themeSaving = false;window.AieyesTheme.setBusy(false);}
}
async function setStylePreference(style) {
  if (!state.settings || state.themeSaving || state.settingsSaving || state.settingsCommitting) return;
  if (!window.AieyesStyles?.ids.includes(style) || (state.settings.appearance?.style ?? 'default') === style) return;
  state.themeSaving = true;window.AieyesTheme.setBusy(true);
  try {
    const base = structuredClone(state.settings),next = structuredClone(base);
    next.appearance = { ...(base.appearance ?? { accent: 'system' }), style };
    const saved = await api('settings.patch', { base, settings: next });
    syncSharedAppearance(saved.appearance);window.AieyesTheme.apply(saved.appearance);
    if ($('#message')?.dataset.source === 'theme') notify('');
  } catch (error) {notify(AieyesI18n.t("界面风格保存失败：") + String(error), 'error', 'theme');} finally
  {state.themeSaving = false;window.AieyesTheme.setBusy(false);}
}
document.addEventListener('click', (event) => {const choice = event.target.closest('[data-theme-choice]');if (choice) void setThemePreference(choice.dataset.themeChoice);const style = event.target.closest('[data-style-choice]');if (style) void setStylePreference(style.dataset.styleChoice);});
let externalRefresh = null,externalPending = false,externalSettings = false,externalQuotaCheck = false,externalScanCheck = false;
function refreshExternalData(settings = false, method = '') {
  externalPending = true;externalSettings ||= settings;externalQuotaCheck ||= method === 'quotas.refresh';externalScanCheck ||= method === 'sources.scan' || method === 'sources.rescan';
  if (externalRefresh) return externalRefresh;
  externalRefresh = (async () => {
    while (externalPending) {
      externalPending = false;const readSettings = externalSettings,checkQuotas = externalQuotaCheck,checkScan = externalScanCheck;externalSettings = false;externalQuotaCheck = false;externalScanCheck = false;
      if (readSettings || !state.settings) {const saved = await api('settings.get');syncSharedAppearance(saved.appearance);if (window.AieyesAgentSettings) window.AieyesAgentSettings.accept(saved);else acceptSettings(saved);window.AieyesTheme?.apply(saved.appearance);}migrateProviderState();
      await loadDashboard();
      if (priceListNeedsRefresh()) {
        await loadPriceList();
        const list = state.page === 'settings' && state.settingsTab === 'prices' && $('.prices-list');
        if (list) {list.innerHTML = priceRows(list.scrollTop);bindPrices();refreshPricingGaps();}
      }
      if (readSettings && !PANEL && state.page === 'settings') renderSettings(false);else
      if (readSettings && PANEL && state.page !== 'agent') render();
      const scannedSources = (state.dashboard?.sources ?? []).filter((source) => state.settings.sources.some((row) => row.id === source.id && row.provider !== 'deepseek' && AieyesUI.sourceEnabled(state.settings, row))).map((source) => ({ id: source.id, error: source.status?.error, partial: source.status?.partial, issues: source.status?.issues }));
      // A filtered snapshot is not an action result. Shared feedback owns busy,
      // success time and targeted failures; invalidation must never replace it.
      for (const [key, check, rows] of [['quotas', checkQuotas, state.dashboard?.quotas], ['scan', checkScan, scannedSources]]) {
        if (check && !state.refreshState[key]) {const error = batchError(rows, refreshLabels[key]);if (error) showFailures(error, key);}
      }
      if (checkQuotas) state.quotaError = state.refreshState.quotas?.error ? AieyesI18n.t("部分账户读取失败，请逐项重试。") : '';
      renderFailures();updateActivity();
    }
  })().catch((error) => notify(String(error), 'error')).finally(() => {externalRefresh = null;resumeSharedRefresh();});
  return externalRefresh;
}
async function listenForSharedState() {
  const events = window.__TAURI__?.event;if (!events?.listen) return;
  state.sharedEstimateOperations = new Set();
  await events.listen('operations:busy', ({ payload }) => {
    if (payload.busy) state.sharedEstimateOperations.add(payload.operationId);else
    state.sharedEstimateOperations.delete(payload.operationId);scheduleRefreshes();
  });
  await events.listen('desktop:refresh-status', ({ payload }) => {
    if (!refreshLabels[payload.key]) return;
    const previous = state.refreshState[payload.key] ?? {};
    if (payload.noAttempt) {state.refreshState[payload.key] = { ...previous, busy: false };updateActivity();return;}
    if (payload.busy) state.refreshState[payload.key] = { ...previous, busy: true };else
    {if (payload.key === 'hosts') state.hostRefreshItem = payload.itemIds ?? payload.itemId ?? null;state.refreshState[payload.key] = { ...previous, busy: false, success: payload.success ?? previous.success };showFailures(payload.failures?.length ? { failures: payload.failures } : null, payload.key, payload.itemIds ?? payload.itemId ?? null);}
    updateActivity();
  });
  await events.listen('desktop:status', ({ payload }) => {
    state.sessionSnapshot = payload;window.AieyesAgentSettings?.updateSession(payload);
    const opened = !state.panelOpen && payload.panelOpen;state.panelOpen = Boolean(payload.panelOpen);state.panelPage = payload.panelPage ?? state.panelPage;scheduleRefreshes();if (opened && state.dashboardDirty) {state.dashboardDirty = false;void refreshExternalData(true);}
  });
  const revisions = runtimeVersions,seenOperations = new Set();
  let sharedRefreshTimer,sharedSettings = false,sharedPending = false,sharedReady = false,sharedMethod = '',sharedHistory = false;
  resumeSharedRefresh = () => {
    const committedDuringScan = sharedHistory && (state.refreshState.scan?.busy || state.refreshState.rescan?.busy) && !state.refreshState.prices?.busy;
    if (!sharedPending || !sharedReady || externalRefresh || state.busy && !committedDuringScan || state.quotaBusy || state.estimateBusy || state.settingsSaving || state.settingsCommitting || state.refreshState.quotas?.busy) return;
    const readSettings = sharedSettings,method = sharedMethod;
    sharedPending = false;sharedReady = false;sharedSettings = false;sharedMethod = '';sharedHistory = false;
    if (readSettings || lastDashboardVersion !== dashboardVersion() || priceListNeedsRefresh()) void refreshExternalData(readSettings, method).finally(resumeSharedRefresh);
  };
  const queueSharedRefresh = (settings, method = '', history = false) => {
    sharedSettings ||= settings;sharedMethod = method || sharedMethod;sharedHistory ||= history;sharedPending = true;sharedReady = false;
    clearTimeout(sharedRefreshTimer);sharedRefreshTimer = setTimeout(() => {sharedReady = true;resumeSharedRefresh();}, 120);
  };
  const rememberOperation = (id) => {if (id) {seenOperations.add(id);if (seenOperations.size > 256) seenOperations.delete(seenOperations.values().next().value);}};
  await events.listen('desktop:invalidate', ({ payload }) => {
    if (!state.revisionEvents || ownedOperations.has(payload.operationId) || seenOperations.has(payload.operationId)) return;
    rememberOperation(payload.operationId);
    if (document.hidden || PANEL && !state.panelOpen) {state.dashboardDirty = true;return;}
    queueSharedRefresh(window.AieyesContract.methods[payload.method]?.invalidates.includes('settings'), payload.method);
  });
  await events.listen('runtime:changed', ({ payload }) => {
    if (!state.revisionEvents || !payload.revisions) return;
    const historyCommitted = payload.historyCommitted === true;
    const changed = Object.keys(payload.revisions).filter((key) => payload.revisions[key] > (revisions[key] ?? -1));
    for (const key of changed) revisions[key] = payload.revisions[key];
    // The background revision observer may beat the operation's committed marker.
    // That marker must still release a pending history refresh during the scan.
    if (!changed.length && !historyCommitted) return;
    if (changed.some((key) => ['settings', 'usage', 'prices'].includes(key))) clearUsageSnapshots();
    if (!state.settings || !historyCommitted && (ownedOperations.has(payload.operationId) || seenOperations.has(payload.operationId))) return;
    if (!historyCommitted) rememberOperation(payload.operationId);
    if (changed.includes('accounts')) void window.AieyesAgentSettings?.refreshStatuses(false);
    if (document.hidden || PANEL && !state.panelOpen) {state.dashboardDirty = true;return;}
    if (historyCommitted || changed.some((key) => ['settings', 'usage', 'quotas', 'estimates', 'prices', 'sources'].includes(key))) queueSharedRefresh(changed.includes('settings'), '', historyCommitted);
  });
  await events.listen('desktop:settings', () => {if (state.revisionEvents) return;invalidateQuotaSchedule();window.AieyesNetwork?.invalidate();if (PANEL) return refreshExternalData(true);});
  await events.listen('desktop:quotas', ({ payload }) => applyQuotaSamples(payload));
  await events.listen('desktop:hosts', ({ payload }) => {applyHostSamples(payload);});
  await events.listen('hosts:changed', ({ payload }) => {applyHostMonitor(payload);});
  await events.listen('desktop:hosts-error', ({ payload }) => {applyHostFailure(payload?.error ?? payload, payload?.hostIds ?? state.hostRefreshItem);});
  await events.listen('desktop:data-changed', ({ payload }) => {if (state.revisionEvents) return;invalidateQuotaSchedule();
    if (PANEL && window.AieyesContract.methods[payload]?.invalidates.includes('settings')) return; // desktop:settings owns this invalidation.
    if (PANEL || !state.busy && !state.settingsSaving && !state.settingsCommitting && !editorSaving) return refreshExternalData(window.AieyesContract.methods[payload]?.invalidates.includes('settings'), payload);
  });
}
function migrateProviderState() {
  AieyesUI.migrateProviderPreferences(state.settings);
  state.provider = AieyesUI.usageProvider(state.provider);
  state.accountKey = AieyesUI.canonicalAccountKey(state.accountKey, state.settings.accountAliases);
}
async function boot() {
  try {
    if (!window.__TAURI__) throw new Error(AieyesI18n.t("通过 Aieyes 桌面应用打开"));
    await listenForSharedState();
    const info = await api('hello');state.revisionEvents = Boolean(info.runtimeInvalidations);state.hostMonitoring = Boolean(info.hostMonitoring);state.hostSelection = Boolean(info.hostSelection);state.chatgptWorkInstalled = info.chatgptWorkInstalled === true;const version = $('#app-version');if (version) version.textContent = info.version;
    if (info.contractHash && info.contractHash !== window.AieyesContract.contractHash) throw new Error(AieyesI18n.t("应用资源与核心版本不一致，请重新安装同一版本"));
    if (PANEL && state.revisionEvents) {const shell = await window.__TAURI__.core.invoke('desktop_info');state.panelOpen = Boolean(shell.panelOpen);state.panelPage = shell.panelPage ?? state.panelPage;}
    const settings = await api('settings.get');
    window.AieyesTheme?.apply(settings.appearance);
    state.settings = settings;migrateProviderState();AieyesUI.observePanelAccounts(state.settings);void window.AieyesAgentSettings?.refreshStatuses(true, null, true);
    if (!state.dashboard && state.page === 'agent') {const cached = firstPaint.read(dashboardScope(), filterSnapshot());if (cached) {state.dashboard = cached;state.appliedFilters = filterSnapshot();state.dashboardPending = true;}render();}
    await loadDashboard();
    if (!PANEL) window.AieyesSetup?.maybeStart();
    // Core asks the macOS Keychain for Claude's login at most once (settings.claudeKeychain.askedAt).
    // A new grant shows the official quota now; a silent re-read at launch serves the regular refresh.
    const claudeGranted = state.settings.claudeKeychain?.granted === true;
    if (!PANEL) void api('claudeAuth.keychain', { startup: true }).then((status) => {if (status?.available && !claudeGranted) void quotas();}).catch(() => {});
    if (PANEL) {
      // Restoring before bundled fonts settle lets scroll anchoring shift the saved position.
      await window.AieyesTheme?.loadFonts?.();
      if (document.fonts) await document.fonts.ready;
      render();updateActivity();
      await new Promise((resolve) => requestAnimationFrame(() => {restoreView(viewPreferences.position(viewKey()));resolve();}));
      return;
    }
    await scan();if (hasQuotaSources()) await quotas(undefined, true);
  } catch (error) {notify(String(error), 'error');$('#activity').textContent = AieyesI18n.t("连接已断开");$('#activity').dataset.status = 'error';}
}
window.AieyesApp = {
  openSettings,
  navigatePage,
  openAnalysis,
  flushRender,
  async openSetupInMain(kind) {if (!state.settings) await appReady;await openSetup(['hosts', 'quota'].includes(kind) ? kind : 'sources');},
  async refreshPanel() {await appReady;await refreshExternalData(true);if (state.page === 'servers' && !state.hosts.length) await sample();},
  applyHostSamples,
  openPanelAccounts,
  showAccount
};
// Quota polling belongs to the native host, including while all webviews are hidden.
let refreshTimer,refreshStopped = false;
function invalidateQuotaSchedule() {scheduleRefreshes();}
function foregroundMetrics() {return state.page === 'servers' && !document.hidden || state.panelOpen && state.panelPage === 'servers';}
function metricsDeadline() {return state.lastMetrics + (foregroundMetrics() ? state.settings.serverForegroundRefreshSeconds ?? 2 : state.settings.serverRefreshSeconds) * 1000;}
function collectionBlocked() {return state.settingsCommitting || window.AieyesUpdates?.busy || $('#editor')?.open || state.estimateBusy || state.sharedEstimateOperations?.size || $('#quota-dialog')?.dataset.busy || state.busy || state.settingsSaving || ['scan', 'rescan', 'prices'].some((key) => state.refreshState[key]?.busy);}
function quotaCollectionBlocked() {return state.settingsCommitting || window.AieyesUpdates?.busy || state.quotaBusy || state.settingsSaving || state.refreshState.quotas?.busy;}
function scheduleRefreshes() {
  resumeSharedRefresh();
  configureHostMonitor();
  clearTimeout(refreshTimer);
  if (PANEL || refreshStopped || !state.settings || window.AieyesUpdates?.busy) return;
  const now = Date.now();
  for (const key of ['lastScan', 'lastMetrics', 'lastQuota']) if (state[key] > now) state[key] = 0;
  const deadlines = [];
  if (!state.hostMonitoring && !state.serverBusy && !state.refreshState.hosts?.busy && monitoredHosts().some((h) => h.enabled)) deadlines.push(metricsDeadline());
  if (state.hostMonitoring && hostMonitorRetryAt > now) deadlines.push(hostMonitorRetryAt);
  if (!collectionBlocked()) {
    deadlines.push(state.lastScan + (state.settings.historyRefreshSeconds ?? Math.max(10, state.settings.refreshSeconds)) * 1000);
  }
  const next = Math.min(...deadlines.filter(Number.isFinite));
  if (Number.isFinite(next)) refreshTimer = setTimeout(runScheduledRefreshes, Math.max(1, next - Date.now()));
}
function runScheduledRefreshes() {
  if (PANEL || refreshStopped || !state.settings || window.AieyesUpdates?.busy) return;
  if (!state.hostMonitoring && !state.serverBusy && !state.refreshState.hosts?.busy && monitoredHosts().some((h) => h.enabled) && Date.now() >= metricsDeadline()) void sample();
  if (!collectionBlocked() && Date.now() >= state.lastScan + (state.settings.historyRefreshSeconds ?? Math.max(10, state.settings.refreshSeconds)) * 1000) void scan();
  scheduleRefreshes();
}
document.addEventListener('visibilitychange', () => {if (!document.hidden) {invalidateQuotaSchedule();if (state.dashboardDirty) {state.dashboardDirty = false;void refreshExternalData(true);}} else scheduleRefreshes();});
window.addEventListener('focus', invalidateQuotaSchedule);
document.addEventListener('close', scheduleRefreshes, true);
window.addEventListener('beforeunload', () => {rememberPage();viewPreferences.save(dashboardScope(), state);refreshStopped = true;clearTimeout(refreshTimer);clearTimeout(dashboardTimer);});
// Age visible samples even while an RPC is slow or the panel receives no new events.
setInterval(() => {if (!document.hidden) updateHostStatuses();}, 1000);
function updateResetDisplays(now = Date.now() / 1000) {for (const el of document.querySelectorAll('[data-reset-at]')) el.textContent = AieyesUI.quotaReset({ resetsAt: Number(el.dataset.resetAt), windowMinutes: Number(el.dataset.windowMinutes), usedPercent: el.dataset.usedPercent?.trim() ? Number(el.dataset.usedPercent) : undefined }, now);window.AieyesQuotaRings?.refreshTimes(now);}
setInterval(() => {if (!document.hidden) {updateResetDisplays();updateActivity();}}, 30000);
document.addEventListener('visibilitychange', () => {if (!document.hidden) {updateHostStatuses();updateResetDisplays();updateActivity();}});
function estimateValues(e, q) {
  const visible = AieyesUI.estimateVisibility(q, [e], e.groupId),rows = [
    ...(visible.five ? [[AieyesI18n.t("本段 5h API 等价值"), e.fiveHourValue]] : []),
    ...(visible.direct ? [[e.valuationMode === 'fiveHour' ? AieyesI18n.t("7d 推算 · 同期消耗比例") : AieyesI18n.t("7d 直接估值"), e.weeklyDirectValue ?? e.weeklyValue]] : []),
    ...(visible.ratio ? [[AieyesI18n.t("7d 推算 · 近期容量倍率"), e.weeklyRatioValue]] : [])];
  return rows.map(([label, value]) => `<div class="between"><span>${label}</span><strong>${value == null ? '—' : money(value) + ' USD'}</strong></div>`).join('');
}
function estimateCapacityDetails(e, q) {
  if (!AieyesUI.estimateVisibility(q, [e], e.groupId).ratio) return '';
  const capacity = e.capacity,old = capacity?.updatedAt && Date.now() / 1000 - capacity.updatedAt > 14 * 86400;
  return capacity?.ratio != null ? AieyesI18n.t("容量倍率 {0} · {1} · {2} 个样本 · {3}", capacity.ratio.toFixed(2), old ? AieyesI18n.t("历史倍率") : capacity.weeklyPercent < 5 ? AieyesI18n.t("倍率样本较少") : AieyesI18n.t("近期倍率"), capacity.samples, date(capacity.updatedAt)) : AieyesI18n.t("倍率学习中");
}
function estimateCalculation(e, q) {
  if (e.kind === 'credits') return AieyesI18n.t("1000 credit 的 API 等价价值 = 样本成本 × 1000 ÷ 消耗 credit");
  const visible = AieyesUI.estimateVisibility(q, [e], e.groupId);
  return [visible.five ? AieyesI18n.t("5h 价值 = 有效成本 × 100 ÷ 5h 消耗百分点") : '', visible.direct ? AieyesI18n.t("7d 直接估值 = 样本 API 等价成本 × 100 ÷ 周额度消耗百分点") : '', visible.ratio ? AieyesI18n.t("7d 倍率估算 = 5h 价值 × 近期容量倍率") : ''].filter(Boolean).join('；') || AieyesI18n.t("按采样时段的 API 等价成本与对应额度消耗比例计算");
}
function estimateStatus(e, dashboard = state.dashboard) {
  const live = AieyesUI.automaticEstimateState(e, state.settings, dashboard);
  if (live) return (e.samplingMode === 'rolling' ? AieyesI18n.t("滚动估值") + ' · ' : AieyesI18n.t("自动估值 · ")) + live.label;
  if (e.samplingMode === 'automatic') return AieyesI18n.t("自动估值 · 已封存");
  return e.status === 'active' ? e.fiveHourValue != null || e.weeklyValue != null || e.valuePer1000 != null ? AieyesI18n.t("可输出估值 · 采样继续") : AieyesI18n.t("正在积累样本") : {pending: AieyesI18n.t("需要确认"), completed: AieyesI18n.t("已结束")}[e.status] ?? e.status;
}
function quotaDialog(title, body, layout = 'estimate') {
  let dialog = $('#quota-dialog');if (!dialog) {dialog = document.createElement('dialog');dialog.id = 'quota-dialog';dialog.setAttribute('aria-labelledby', 'quota-dialog-title');document.body.append(dialog);}
  dialog.innerHTML = `<div class="dialog-head"><h2 id="quota-dialog-title">${escapeHTML(title)}</h2><button type="button" id="quota-close" aria-label="${AieyesI18n.t("关闭")}">${uiIcon('x')}</button></div><div class="quota-dialog-body">${body}<div id="quota-tool-error" class="error" role="alert" hidden></div></div>`;
  delete dialog.dataset.estimateKey;delete dialog.dataset.records;delete dialog.dataset.autoSources;delete dialog.dataset.loadingRequest;delete dialog.dataset.valuationProvider;
  delete dialog.dataset.kind;
  dialog.dataset.layout = layout;
  $('#quota-close').onclick = () => dialog.close();if (!dialog.open) {dialog.dataset.opener = focusSelector(document.activeElement) ?? '';dialog.onclose = () => {flushRender();if (dialog.dataset.opener) {const opener = document.querySelector(dialog.dataset.opener);(opener?.getClientRects().length ? opener : $('#panel-more > summary'))?.focus({ preventScroll: true });}};dialog.showModal();}return dialog;
}
async function quotaAction(action, params) {
  if (state.estimateBusy) return false;
  const dialog = $('#quota-dialog'),controls = [...dialog.querySelectorAll('button:not(#quota-close),input,select')].map((el) => [el, el.disabled]);
  dialog.dataset.busy = 'true';state.estimateBusy = true;controls.forEach(([el]) => el.disabled = true);dialog.oncancel = null;$('#quota-tool-error').hidden = true;
  const operationId = crypto.randomUUID(),started = Date.now();
  state.estimateOperation = { key: dialog.dataset.estimateKey, kind: dialog.dataset.estimateKind, group: dialog.dataset.estimateGroup, status: 'running' };
  let background = $('#background-task');if (!background) {background = document.createElement('button');background.id = 'background-task';document.body.append(background);}background.hidden = false;background.onclick = () => {if (state.estimateBusy || state.estimateOperation?.status === 'error') {if (!dialog.open) dialog.showModal();} else if (state.estimateOperation?.key) {openQuotaEstimate(state.estimateOperation.key, state.estimateOperation.kind, state.estimateOperation.group);background.hidden = true;} else {openSampling();background.hidden = true;}};
  let progress = dialog.querySelector('#quota-progress');if (!progress) {progress = document.createElement('p');progress.id = 'quota-progress';dialog.querySelector('.quota-dialog-body').append(progress);}
  let stage = AieyesI18n.t("等待当前刷新");const update = () => {progress.textContent = AieyesI18n.t("{0} · {1} 秒 · 可关闭窗口，后台继续", stage, Math.floor((Date.now() - started) / 1000));background.textContent = AieyesI18n.t("后台处理中 · {0} · 查看", stage);};update();const timer = setInterval(update, 1000);
  let unlisten = () => {};
  try {unlisten = await window.__TAURI__.event.listen('operations:progress', ({ payload }) => {if (payload.operationId === operationId) {const next = AieyesI18n.message(payload.stage);if (next !== stage) announce(next);stage = next;update();}});await api(action, { ...params, operationId });stage = AieyesI18n.t("读取计算结果");update();await loadDashboard();state.estimateOperation.status = 'success';background.textContent = AieyesI18n.t("后台操作已完成 · 查看结果");announce(background.textContent);return true;}
  catch (error) {state.estimateOperation.status = 'error';background.textContent = AieyesI18n.t("后台操作失败 · 查看并重试");announce(background.textContent);AieyesUI.showError($('#quota-tool-error'), error.message ?? String(error), AieyesI18n.t("采样操作失败"));$('#quota-tool-error').hidden = false;await loadDashboard().catch(() => {});return false;} finally
  {clearInterval(timer);unlisten();progress.remove();controls.forEach(([el, disabled]) => el.disabled = disabled);dialog.oncancel = null;delete dialog.dataset.busy;state.estimateBusy = false;scheduleRefreshes();}
}
function estimateLiveRevision(snapshot, key) {
  const separator = key.indexOf(':'),quota = {provider: key.slice(0, separator), accountId: key.slice(separator + 1)};
  return JSON.stringify([(snapshot.automaticEstimateSummaries ?? []).filter((e) => e.accountKey === key), AieyesUI.estimateSources(state.settings, quota).map((s) => [s.id, s.name, s.autoValuation, snapshot.sources?.find((row) => row.id === s.id)?.autoValuationStatus])]);
}
async function refreshQuotaDialog() {
  const dialog = $('#quota-dialog'),key = dialog?.dataset.estimateKey;
  window.AieyesAutomatic?.refresh();
  if (dialog?.dataset.autoSources) return;
  if (!dialog?.open || !key || dialog.dataset.busy) return;
  const kind = dialog.dataset.estimateKind ?? 'weekly',group = dialog.dataset.estimateGroup ?? '';
  const records = JSON.stringify((state.dashboard[kind === 'credits' ? 'creditEstimates' : 'quotaEstimates'] ?? []).filter((e) => e.accountKey === key));
  const q = state.dashboard.quotas?.find((q) => q.provider + ':' + q.accountId === key),visibility = JSON.stringify(AieyesUI.estimateVisibility(q, JSON.parse(records), group));
  if (records === dialog.dataset.records && visibility === dialog.dataset.estimateVisibility && estimateLiveRevision(state.dashboard, key) === dialog.dataset.estimateLiveRevision) return;
  const expanded = new Set([...dialog.querySelectorAll('[data-estimate-record][open]')].map((details) => details.dataset.estimateRecord));
  const focus = document.activeElement?.id;
  await openQuotaEstimate(key, kind, group);
  dialog.querySelectorAll('[data-estimate-record]').forEach((details) => { if (expanded.has(details.dataset.estimateRecord)) details.open = true; });
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
}
let quotaHeadingObserver;
function bindQuotaTools() {
  quotaHeadingObserver?.disconnect();
  const heading = document.querySelector('.quota-heading');
  if (!PANEL && heading?.querySelector('.quota-style-switch')) {
    const fit = () => {
      if (!heading.isConnected) return;
      heading.toggleAttribute('data-show-labels', true);
      const title = heading.querySelector('h2'), actions = heading.querySelector('.section-actions');
      if (!title || !actions) return;
      const gap = parseFloat(getComputedStyle(heading).columnGap) || 0;
      const titleRect = title.getBoundingClientRect(), actionsRect = actions.getBoundingClientRect();
      const sameRow = Math.abs(titleRect.top - actionsRect.top) < Math.max(titleRect.height, actionsRect.height, 1) * 0.6;
      // Wide windows can give the controls their own line when translations grow.
      const fits = (sameRow && title.scrollWidth + actions.scrollWidth + gap <= heading.clientWidth + 0.5) ||
        (!sameRow && heading.clientWidth >= 720 && actions.scrollWidth <= heading.clientWidth);
      heading.toggleAttribute('data-show-labels', fits);
    };
    fit();
    document.fonts?.ready?.then(fit);
    quotaHeadingObserver = new ResizeObserver(fit);
    quotaHeadingObserver.observe(heading);
    quotaHeadingObserver.observe(heading.querySelector('h2'));
  }
  document.querySelectorAll('[data-empty-panel-accounts]').forEach((button) => button.onclick = openPanelAccounts);
  document.querySelectorAll('[data-open-quota-display]').forEach((button) => button.onclick = () => openSettings({ provider: button.dataset.openQuotaDisplay, section: 'quota-display' }));
  document.querySelectorAll('[data-retry-quota]').forEach((button) => button.onclick = () => quotas(button.dataset.retryQuota));
  document.querySelectorAll('[data-view-analysis]').forEach((b) => b.onclick = () => openAnalysis(b.dataset.viewAnalysis, b.dataset.viewAnalysis.split(':')[0]));
  document.querySelectorAll('[data-show-account]').forEach((b) => b.onclick = () => showAccount(b.dataset.showAccount));
  document.querySelectorAll('[data-account-machine-settings]').forEach((b) => b.onclick = () => openSettings({ provider: 'codex', section: 'machines' }));
  // The panel does not load the credential flows; switching continues in the main window.
  document.querySelectorAll('[data-switch-account]').forEach((b) => b.onclick = () => PANEL ? openSettings({ category: 'integrations', accountKey: b.dataset.switchAccount, section: 'switch' }) : window.AieyesAccountTargets.open(b.dataset.switchAccount));
  renderQueryStatus();
  $('#content > .active-filters')?.remove();$('#content > .panel-filter-summary')?.remove();
  // The range menu already shows the selected dates, so only the other filters get chips.
  if (state.page === 'analysis' && (state.provider || state.accountKey || state.sourceId || state.model)) {
    const filters = document.createElement('div');filters.className = 'active-filters';
    for (const [key, label] of [['provider', providers[state.provider]], ['accountKey', state.accountKey === 'none' ? AieyesI18n.t("未关联账户") : historicalAccounts().find((a) => a.provider + ':' + a.id === state.accountKey)?.name ?? state.accountKey], ['sourceId', AieyesUI.sourceLabel(state.settings.sources.find((s) => s.id === state.sourceId), state.settings.hosts) || state.sourceId], ['model', state.model]]) {
      if (!state[key]) continue;
      const button = document.createElement('button');button.innerHTML = escapeHTML(label) + uiIcon('x');button.setAttribute('aria-label', AieyesI18n.t("清除筛选：") + label);
      button.onclick = () => {state[key] = '';if (key === 'provider') {state.accountKey = '';state.sourceId = '';state.model = '';}if (key === 'accountKey') state.sourceId = '';changeFilters();};filters.append(button);
    }
    const clear = document.createElement('button');clear.textContent = AieyesI18n.t("清除全部");clear.onclick = () => {state.provider = state.accountKey = state.sourceId = state.model = '';state.days = 1;state.dateRange = null;changeFilters();};filters.append(clear);
    if (PANEL) {const disclosure = document.createElement('details');disclosure.className = 'panel-filter-summary';disclosure.innerHTML = `<summary>${AieyesI18n.t("已筛选 {0} 项", filters.children.length - 1)}</summary>`;disclosure.append(filters);$('#content .filters')?.after(disclosure);} else $('#content .filters')?.after(filters);
  }
  document.querySelectorAll('.quota-disclosure').forEach((detail) => {
    detail.querySelector('summary').onclick = (event) => {
      event.preventDefault();if (detail.dataset.collapsible !== 'true') return;detail.open = !detail.open;
      try {localStorage.setItem('quota.expanded.v2.' + (PANEL ? 'panel.' : 'detail.') + detail.closest('[data-quota]').dataset.quota, String(detail.open));} catch (_) {}
    };
  });
  document.querySelectorAll('[data-manage-sampling]').forEach((button) => button.onclick = openSampling);
  if ($('#order-quotas')) $('#order-quotas').onclick = () => {const menu = document.querySelector('.quota-view-menu');if (compactQuotaControls.matches && menu) menu.open = false;openQuotaOrder();};
  document.querySelectorAll('[data-credit-estimate]').forEach((b) => b.onclick = () => openQuotaEstimate(b.dataset.creditEstimate, 'credits'));
  document.querySelectorAll('[data-estimate]').forEach((b) => b.onclick = () => openQuotaEstimate(b.dataset.estimate, "weekly", b.dataset.estimateGroup));
}
// Panel accounts, account order and background sampling are settings pages; the cards, the
// panel menu and the task button open them through these entry points.
function openPanelAccounts() {return openSettings({ category: 'general', section: 'panel', focus: 'accounts' });}
function openQuotaOrder() {return openSettings({ category: 'general', section: 'panel', focus: 'order' });}
function openSampling() {return openSettings({ category: 'general', section: 'advanced', focus: 'sampling' });}
// A failed operation stays on its settings section across the re-render that follows it.
const settingsSectionErrors = new Map();
const settingsSectionError = (key) => `<div class="error" data-settings-error role="alert" ${settingsSectionErrors.has(key) ? '' : 'hidden'}>${settingsSectionErrors.has(key) ? AieyesUI.errorHTML(settingsSectionErrors.get(key), AieyesI18n.t("保存失败，输入已保留")) : ''}</div>`;
// Runs one estimate or order operation from a settings section; collection pauses meanwhile.
async function settingsOperation(key, action, params) {
  if (state.estimateBusy) {notify(AieyesI18n.t("后台采样操作仍在进行，可从任务入口返回"));return false;}
  const section = $(`[data-settings-section="${key}"]`);
  state.estimateBusy = true;settingsSectionErrors.delete(key);section?.setAttribute('aria-busy', 'true');section?.querySelectorAll('button').forEach((button) => button.disabled = true);
  try {await api(action, { ...params, operationId: crypto.randomUUID() });return true;}
  catch (error) {settingsSectionErrors.set(key, error.message ?? String(error));return false;}
  finally {state.estimateBusy = false;await loadDashboard().catch(() => {});scheduleRefreshes();if (state.page === 'settings') renderSettings(false);}
}
function panelAccountGroups() {
  const accounts = quotaCardAccounts(),preference = AieyesUI.panelPreference();
  const raw = [...new Set([...accounts.map((a) => a.provider), ...Object.keys(preference.providers)])];
  return { accounts, preference, groups: [...new Set(raw.map((p) => AieyesUI.agentProvider(p)))], members: (provider) => raw.filter((p) => AieyesUI.sameAgent(p, provider)) };
}
function panelAccountsHTML() {
  const { accounts, preference, groups, members } = panelAccountGroups(),selected = AieyesUI.panelAccounts(shownQuotaSettings(), state.dashboard?.quotaOrder ?? [], preference);
  const group = (provider) => {
    const rows = accounts.filter((a) => AieyesUI.sameAgent(a.provider, provider)),shown = (a) => selected[a.provider]?.includes(a.provider + ':' + a.id),manual = members(provider).some((p) => preference.providers[p]?.mode === 'custom');
    return `<fieldset class="panel-account-group" data-account-provider="${escapeHTML(provider)}"><legend class="sr-only">${escapeHTML(providers[provider] ?? provider)}</legend><div class="panel-account-toolbar">${providerIdentity(provider)}<span class="selected-count">${AieyesI18n.t(manual ? "手动 · {0} 个" : "自动 · {0} 个", rows.filter(shown).length)} / ${rows.length}</span><button type="button" data-panel-default="${escapeHTML(provider)}" ${manual ? '' : 'disabled'}>${AieyesI18n.t("恢复自动显示")}</button></div>${rows.length ? `<div class="panel-account-rows">${rows.map((a) => `<label><input type="checkbox" data-panel-account="${escapeHTML(a.provider + ':' + a.id)}" ${shown(a) ? 'checked' : ''}><span data-user-text>${escapeHTML(a.name)}</span></label>`).join('')}</div>` : ''}</fieldset>`;
  };
  return `<section class="card panel-accounts" data-settings-section="accounts"><div class="between"><h2>${AieyesI18n.t("面板显示账户")}</h2><small>${AieyesI18n.t("仅本机面板 · 勾选后该组改为手动")}</small>${helpHTML(AieyesI18n.t("面板账户"), AieyesI18n.t("自动显示每类前 5 个账户；新增账户默认加入。手动选择可留空、不限数量，仅影响本机面板。"))}</div>${groups.map(group).join('')}${accounts.length ? '' : `<p class="muted">${AieyesI18n.t("尚无可显示额度的账户")}</p>`}${settingsSectionError('accounts')}</section>`;
}
// Each change applies at once: the panel window follows the stored choice through its storage event.
function bindPanelAccounts() {
  const root = $('[data-settings-section=accounts]');if (!root) return;
  const error = root.querySelector('[data-settings-error]');
  // The stored choice decides every checkbox, count and button, so the page cannot drift from it.
  const sync = () => {
    const { preference, members } = panelAccountGroups(),selected = AieyesUI.panelAccounts(shownQuotaSettings(), state.dashboard?.quotaOrder ?? [], preference);
    for (const group of root.querySelectorAll('[data-account-provider]')) {
      const manual = members(group.dataset.accountProvider).some((p) => preference.providers[p]?.mode === 'custom'),inputs = [...group.querySelectorAll('[data-panel-account]')];
      for (const input of inputs) input.checked = Object.values(selected).some((keys) => keys.includes(input.dataset.panelAccount));
      group.querySelector('.selected-count').textContent = AieyesI18n.t(manual ? "手动 · {0} 个" : "自动 · {0} 个", inputs.filter((input) => input.checked).length) + ' / ' + inputs.length;
      group.querySelector('[data-panel-default]').disabled = !manual;
    }
  };
  const store = (provider, choice) => {
    const { preference, members } = panelAccountGroups();
    for (const p of members(provider)) preference.providers[p] = choice(p);
    try {localStorage.setItem('aieyes.panel.accounts.v2', JSON.stringify(preference));error.hidden = true;}
    catch (failure) {AieyesUI.showError(error, AieyesI18n.t("无法保存本机选择：") + String(failure), AieyesI18n.t("保存失败，输入已保留"));error.hidden = false;}
    sync();
  };
  root.querySelectorAll('[data-panel-account]').forEach((input) => input.onchange = () => {
    const group = input.closest('[data-account-provider]'),checked = [...group.querySelectorAll('input:checked')].map((i) => i.dataset.panelAccount);
    store(group.dataset.accountProvider, (p) => ({ mode: 'custom', keys: checked.filter((key) => key.startsWith(p + ':')) }));
  });
  root.querySelectorAll('[data-panel-default]').forEach((button) => button.onclick = () => {store(button.dataset.panelDefault, () => ({ mode: 'auto', keys: [] }));root.querySelector(`[data-account-provider="${CSS.escape(button.dataset.panelDefault)}"] [data-panel-account]`)?.focus({ preventScroll: true });});
}
// An unsaved order survives the live re-renders of the page until it is saved.
let quotaOrderDraft = null;
const savedQuotaOrder = () => [...(state.dashboard?.quotaOrder ?? state.settings.accounts.map((a) => a.provider + ':' + a.id))];
function quotaOrderHTML() {
  return `<section class="card quota-order" data-settings-section="order"><h2>${AieyesI18n.t("账户顺序")}</h2><p class="muted">${AieyesI18n.t("拖动账户或使用上下按钮排序，应用于所有额度面板。")}</p><div id="quota-order-list"></div><div class="actions"><button type="button" class="primary" id="quota-order-save">${AieyesI18n.t("保存顺序")}</button></div>${settingsSectionError('order')}</section>`;
}
function bindQuotaOrder() {
  const list = $('#quota-order-list'),save = $('#quota-order-save');if (!list || !save) return;
  const saved = savedQuotaOrder();
  let keys = quotaOrderDraft ? [...quotaOrderDraft.filter((key) => saved.includes(key)), ...saved.filter((key) => !quotaOrderDraft.includes(key))] : [...saved],dragged = null;
  function draw(focus) {
    const positions = new Map([...list.querySelectorAll('[data-order]')].map((row) => [row.dataset.order, row.getBoundingClientRect().top]));
    const changed = JSON.stringify(keys) !== JSON.stringify(saved);quotaOrderDraft = changed ? [...keys] : null;save.disabled = !changed;save.hidden = !keys.length;
    list.innerHTML = keys.map((key, i) => `<div class="quota-order-row" draggable="true" data-order="${escapeHTML(key)}"><span aria-hidden="true">${uiIcon('grip')}</span><span class="order-account">${providerMark(key.split(':')[0])}<span data-user-text>${escapeHTML(historicalAccounts().find((a) => a.provider + ':' + a.id === key)?.name ?? key)}</span></span><button type="button" data-direction="-1" aria-label="${AieyesI18n.t("上移账户")}" ${i === 0 ? 'disabled' : ''}>${uiIcon('up')}</button><button type="button" data-direction="1" aria-label="${AieyesI18n.t("下移账户")}" ${i === keys.length - 1 ? 'disabled' : ''}>${uiIcon('down')}</button></div>`).join('') || `<p class="muted">${AieyesI18n.t("尚无可显示额度的账户")}</p>`;
    for (const row of list.querySelectorAll('[data-order]')) {
      row.ondragstart = (e) => {list.querySelectorAll('[data-order]').forEach((el) => el.getAnimations().forEach((animation) => animation.cancel()));dragged = row.dataset.order;e.dataTransfer.effectAllowed = 'move';e.dataTransfer.setData('text/plain', dragged);};row.ondragend = () => {dragged = null;list.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));};row.ondragover = (e) => {e.preventDefault();row.classList.add('drop-target');};row.ondragleave = () => row.classList.remove('drop-target');
      row.ondrop = (e) => {e.preventDefault();if (!dragged || dragged === row.dataset.order) return;const to = keys.indexOf(row.dataset.order);keys.splice(keys.indexOf(dragged), 1);keys.splice(to, 0, dragged);dragged = null;requestAnimationFrame(() => draw());};
      row.querySelectorAll('button').forEach((b) => b.onclick = () => {const i = keys.indexOf(row.dataset.order),j = i + Number(b.dataset.direction);[keys[i], keys[j]] = [keys[j], keys[i]];draw({ key: row.dataset.order, direction: b.dataset.direction });});
    }
    if (focus && !matchMedia('(prefers-reduced-motion: reduce)').matches) for (const row of list.querySelectorAll('[data-order]')) {const old = positions.get(row.dataset.order);if (old != null) row.animate([{ transform: `translateY(${old - row.getBoundingClientRect().top}px)` }, { transform: 'translateY(0)' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });}
    if (focus) {const row = [...list.querySelectorAll('[data-order]')].find((r) => r.dataset.order === focus.key);(row?.querySelector(`button[data-direction="${focus.direction}"]:not(:disabled)`) ?? row?.querySelector('button:not(:disabled)'))?.focus();}
  }
  draw();
  save.onclick = () => void settingsOperation('order', 'quotas.order.set', { keys });
}
const samplingRecords = () => [...(state.dashboard?.quotaEstimates ?? []), ...(state.dashboard?.creditEstimates ?? [])].filter((e) => e.status !== 'completed');
function samplingEvidence(e) {
  const checkpoint = e.checkpointAt>0 ? new Date(e.checkpointAt*1000).toLocaleString(AieyesI18n.locale) : '—';
  const facts = (e.checkpointWindows || []).map(w=>escapeHTML(w.name)+' · '+(Number.isFinite(w.usedPercent) ? Number(Math.max(0,100-w.usedPercent).toFixed(2))+'%' : '—'));
  if (Number.isFinite(e.consumedCredits)) facts.push(AieyesI18n.t("已消耗 {0} Credits",e.consumedCredits));
  const hasValue=[e.fiveHourValue,e.weeklyValue,e.valuePer1000].some(Number.isFinite);
  return `<details><summary>${AieyesI18n.t("采样依据")}</summary><div>${AieyesI18n.t("最近检查点")} · ${checkpoint}</div><div>${AieyesI18n.t("剩余")} · `+(facts.join(' / ')||'—')+'</div><div>'+(hasValue ? AieyesI18n.t("已有估值") : AieyesI18n.t("尚无估值"))+' · '+escapeHTML(AieyesI18n.message(e.rollingExcludedReason || e.reason || e.calculationNote || e.calculationStatus || '—'))+'</div></details>';
}
function samplingSettingsHTML() {
  const groups = new Map();
  samplingRecords().forEach((e, i) => {
    if (!groups.has(e.accountKey)) groups.set(e.accountKey, []);
    groups.get(e.accountKey).push(`<div class="sampling-row"><span>${e.kind === 'credits' ? AieyesI18n.t("credit 价值") : e.valuationMode === 'fiveHour' ? AieyesI18n.t("5h / 7d 额度价值") : AieyesI18n.t("7d 整周价值")} · ${estimateStatus(e)}</span>${samplingEvidence(e)}${e.reason ? `<div class="error">${escapeHTML(AieyesI18n.message(e.reason))}</div>` : ''}<div class="actions"><button type="button" data-sampling-open="${i}">${AieyesI18n.t("查看与管理")}</button><button type="button" data-sampling-stop="${i}">${e.kind === 'credits' ? AieyesI18n.t("结束 Credits 采样") : AieyesI18n.t("结束额度采样")}</button></div></div>`);
  });
  const names = new Map(historicalAccounts().map(a => [a.provider + ':' + a.id, a.name]));
  const rows = [...groups].map(([key, items]) => `<section><h3 data-user-text>${escapeHTML(names.get(key) ?? key)}</h3>${items.join('')}</section>`).join('');
  return `<section class="card sampling-settings" data-settings-section="sampling"><h2>${AieyesI18n.t("后台采样")}</h2><p class="muted">${AieyesI18n.t("采样在后台持续进行，点击“结束采样”停止。")}</p>${rows || `<p>${AieyesI18n.t("当前没有进行中的采样")}</p>`}${settingsSectionError('sampling')}</section>`;
}
function bindSamplingSettings() {
  const root = $('[data-settings-section=sampling]');if (!root) return;
  const records = samplingRecords();
  root.querySelectorAll('[data-sampling-open]').forEach((b) => b.onclick = () => {const e = records[Number(b.dataset.samplingOpen)];openQuotaEstimate(e.accountKey, e.kind === 'credits' ? 'credits' : 'weekly', e.groupId ?? '');});
  root.querySelectorAll('[data-sampling-stop]').forEach((b) => b.onclick = () => {const e = records[Number(b.dataset.samplingStop)];void settingsOperation('sampling', (e.kind === 'credits' ? 'creditEstimates.' : 'quotaEstimates.') + 'stop', { id: e.id });});
}
window.AieyesSettingsPages?.register('panel', { body: () => (window.AieyesDesktop?.panelWidthHTML() ?? '') + panelAccountsHTML() + quotaOrderHTML(), bind() {window.AieyesDesktop?.bindPanelWidth();bindPanelAccounts();bindQuotaOrder();} });
// Settings › 通知 › 服务器告警: the same thresholds and duration drive the system notification and
// the webhook server alert. Saved with the page's other drafted fields.
const SERVER_ALERT_DURATIONS = [60, 180, 300, 600, 900, 1800];
function alertRule(cpu, memory, duration) {
  return AieyesI18n.t("CPU ≥ {0}% 或内存 ≥ {1}%，持续 {2}", cpu, memory,
    duration % 60 ? AieyesI18n.t("{0} 秒", duration) : AieyesI18n.t("{0} 分钟", duration / 60));
}
document.addEventListener('change', event => {
  const group = event.target.closest('.alert-thresholds');
  if (!group) return;
  const value = key => Number(group.querySelector('[name=serverAlert' + key + ']').value);
  group.querySelector('output').textContent = alertRule(value('Cpu'), value('Memory'), value('Duration'));
});
function serverAlertFieldsHTML(s) {
  const alerts = { enabled: false, cpuPercent: 90, memoryPercent: 90, durationSeconds: 300, ...s.serverAlerts };
  const choices = (values, current) => [...new Set([...values, current])].filter(Number.isFinite).sort((a, b) => a - b);
  const percents = (current) => choices(Array.from({ length: 11 }, (_, i) => 50 + i * 5), current).map((v) => [String(v), `${v}%`]);
  const webhook = s.webhooks?.enabled && s.webhooks.serverAlert !== false && s.webhooks.targets?.some(target => target.enabled);
  return `<h3>${AieyesI18n.t("服务器告警")}</h3><div class="setting-row"><label><input type="checkbox" role="switch" name="serverAlertsEnabled" ${alerts.enabled ? 'checked' : ''}>${AieyesI18n.t("CPU 或内存持续偏高时发送系统通知")}</label></div><div class="alert-thresholds" data-webhook="${Boolean(webhook)}">${webhook ? `<p class="tiny webhook-threshold-note">${AieyesI18n.t("Webhook 服务器告警正在使用下方阈值")}</p>` : ''}${select('serverAlertCpu', AieyesI18n.t("CPU 阈值"), percents(alerts.cpuPercent), String(alerts.cpuPercent))}${select('serverAlertMemory', AieyesI18n.t("内存阈值"), percents(alerts.memoryPercent), String(alerts.memoryPercent))}${select('serverAlertDuration', AieyesI18n.t("持续时间"), choices(SERVER_ALERT_DURATIONS, alerts.durationSeconds).map((v) => [String(v), v % 60 ? AieyesI18n.t("{0} 秒", v) : AieyesI18n.t("{0} 分钟", v / 60)]), String(alerts.durationSeconds))}<output aria-live="polite">${alertRule(alerts.cpuPercent, alerts.memoryPercent, alerts.durationSeconds)}</output><p class="muted tiny">${AieyesI18n.t("使用率达到阈值并持续所选时间后通知一次；回落后再次升高会重新通知。Webhook 的服务器告警使用同样的阈值，检查按服务器刷新间隔进行。")}</p></div>`;
}
window.AieyesSettingsPages?.register('notifications', { fields: serverAlertFieldsHTML });
window.AieyesSettingsPages?.register('advanced', { body: samplingSettingsHTML, bind: bindSamplingSettings });
async function openQuotaEstimate(key, kind = "weekly", group = "", snapshot = state.dashboard) {
  if (state.estimateBusy) {const dialog = $('#quota-dialog');if (dialog && !dialog.open) dialog.showModal();return;}
  const returnProvider = $('#quota-dialog')?.dataset.valuationProvider;
  const credits = kind === 'credits';
  let q = snapshot.quotas?.find((q) => q.provider + ':' + q.accountId === key);
  if (!q) {
    const dialog = quotaDialog(AieyesI18n.t("估值与采样"), `<p role="status">${AieyesI18n.t("正在读取账户与采样记录…")}</p>`),request = crypto.randomUUID();dialog.dataset.loadingRequest = request;
    try {snapshot = await api('dashboard.summary');} catch (error) {if (dialog.open && dialog.dataset.loadingRequest === request) {AieyesUI.showError($('#quota-tool-error'), String(error), AieyesI18n.t("读取失败"));$('#quota-tool-error').hidden = false;const retry = document.createElement('button');retry.textContent = AieyesI18n.t("重试读取");retry.onclick = () => openQuotaEstimate(key, kind, group);dialog.querySelector('.quota-dialog-body').append(retry);}return;}
    if (!dialog.open || dialog.dataset.loadingRequest !== request) return;
    q = snapshot.quotas?.find((q) => q.provider + ':' + q.accountId === key);
  }
  const unavailable = !q;
  if (!q) {const account = historicalAccounts().find((a) => a.provider + ':' + a.id === key);q = { provider: account?.provider ?? key.split(':')[0], accountId: account?.id ?? key.slice(key.indexOf(':') + 1), name: account?.name ?? key, windows: [] };}
  if (state.revisionEvents) {try {const rows = await api(credits ? 'creditEstimates.list' : 'quotaEstimates.list', { accountKey: key });snapshot = { ...snapshot, [credits ? 'creditEstimates' : 'quotaEstimates']: rows };} catch (error) {notify(String(error), 'error');return;}}
  const records = (snapshot[credits ? 'creditEstimates' : 'quotaEstimates'] ?? []).filter((e) => e.accountKey === key),current = records.find((e) => e.status !== 'completed');
  const windows = AieyesUI.estimateWindows(q),eligible = credits ? q.provider === 'codex' && q.credits?.balance != null && !q.credits.unlimited : windows.some((w) => !group || (w.groupId || w.groupName) === group);
  const rolling = (snapshot.automaticEstimateSummaries ?? []).filter((e) => e.accountKey === key && e.kind === 'credits' === credits && (!group || e.groupId === group));
  const history = records.filter((e) => e.status === 'completed' && (!group || !e.groupId || e.groupId === group));
  const sources = AieyesUI.estimateSources(state.settings, q);
  const shared = sources.some((s) => s.codexHomeId || s.agyHomeId);
  const confirmation = '<label class="quota-confirm"><input type="checkbox" id="estimate-confirm">' + (credits ? AieyesI18n.t("我确认本段仅消耗 credits，所有设备的用量均已纳入；不混用包含额度、API 或中转。") : AieyesI18n.t("我确认采样期间只使用目标订阅，所有设备用量均已纳入所选来源；不混用 API / 中转。")) + '</label>' + (shared ? `<p class="tiny muted">${AieyesI18n.t("共享目录仅统计本次采样时段。切换账户前请结束采样，切换后重新开始。")}</p>` : '');
  const result = (e) => {
    const live = AieyesUI.automaticEstimateState(e, state.settings, snapshot);
    const diagnostics = [
      e.calculationNote && AieyesI18n.message(e.calculationNote),
      e.originalEstimateId && AieyesI18n.t("已修正 · 原采样记录保留"),
      !credits && estimateCapacityDetails(e, q),
      live?.note,
    ].filter(Boolean).map(note => `<p class="tiny muted">${escapeHTML(note)}</p>`).join('');
    return `<div class="estimate-result">${e.groupId ? `<strong>${escapeHTML(q.windows.find((w) => (w.groupId || w.groupName) === e.groupId)?.groupName || e.groupId)}</strong>` : q.provider === 'antigravity' ? `<strong>${AieyesI18n.t("账户总体 · 旧记录")}</strong>` : ''}<div class="between"><strong>${estimateStatus(e, snapshot)}</strong><strong>${credits ? creditValue(e) : AieyesUI.estimatePeriods(q, [e], e.groupId) || AieyesI18n.t("额度估值")}</strong></div>
      ${credits ? '' : estimateValues(e, q)}
      ${!e.originalEstimateId && e.samplingMode !== 'automatic' && e.status === 'completed' && !(credits ? [e.valuePer1000] : [e.fiveHourValue, e.weeklyValue, e.weeklyRatioValue]).some(Number.isFinite) ? `<div class="actions"><button type="button" data-estimate-repair="${escapeHTML(e.id)}">${AieyesI18n.t("按原记录修复估值")}</button></div>` : ''}
      <details class="estimate-details" data-estimate-record="${escapeHTML(e.id)}">
      <summary>${AieyesI18n.t("计算依据")}</summary>
      ${diagnostics}
      <p class="tiny muted">${date(e.startedAt)} → ${date(e.checkpointAt)}<br>${AieyesI18n.t("{0} · 消耗 {1} · 样本成本 {2} USD", escapeHTML(AieyesI18n.message(e.windowName)), credits ? creditAmount(e.consumedCredits) + ' credit' : pct(e.consumedPercent), money(e.cost))}<br>${AieyesI18n.t("计价 Token：{0} / {1}", compact(e.pricedTokens), compact(e.totalTokens))}<br>${live ? escapeHTML(AieyesI18n.t("当前参与来源：{0}", live.sourceNames.join(AieyesI18n.language === 'en' ? ', ' : '、') || '—')) + '<br>' : ''}${escapeHTML(AieyesI18n.t("历史样本来源：{0}", e.sourceNames.map((name, i) => AieyesUI.sourceDisplayName(state.settings.sources.find(s => s.id === e.sourceIds?.[i] && s.name === name)) || name).join(AieyesI18n.language === 'en' ? ', ' : '、')))}</p>
      <p class="tiny muted">${AieyesI18n.t("{0}；结束后价格与倍率固定。", estimateCalculation(credits ? { ...e, kind: 'credits' } : e, q))}</p>${(e.segments ?? []).length ? `<p class="tiny muted">${AieyesI18n.t("已保存 {0} 个有效片段", e.segments.length)}</p>` : ''}${e.reason ? `<div class="error">${escapeHTML(AieyesI18n.message(e.reason))}</div>` : ''}${(e.prices ?? []).length ? `<p class="tiny muted">${AieyesI18n.t("价格快照：{0}", e.prices.map((p) => escapeHTML(p.id) + ' · ' + date(p.fetchedAt)).join('；'))}</p>` : ''}
    </details></div>`;
  };
  const setup = eligible && sources.length ? `<section class="valuation-setup-box"><div class="between"><span class="tiny muted">${AieyesI18n.t("手动采样")}</span>${helpHTML(AieyesI18n.t("手动采样"), AieyesI18n.t("开始后请新建会话。有可确认的额度消耗且价格完整时显示估值；跨采样边界的累计用量不计入。"))}</div>${credits ? '' : `<label>${AieyesI18n.t("主要额度池")}<select id="estimate-window">${windows.map((w) => option(w.id || w.name, AieyesI18n.message(w.name), windows.find((x) => (x.groupId || x.groupName) === group)?.id ?? '')).join('')}</select></label>`}<div class="valuation-setup-sources"><span class="tiny muted">${AieyesI18n.t("纳入的用量来源")}</span>${sources.map((s) => `<label class="quota-confirm"><input type="checkbox" name="estimate-source" value="${escapeHTML(s.id)}" checked><span data-user-text>${escapeHTML(AieyesUI.sourceDisplayName(s))}</span></label>`).join('')}</div>${confirmation}<div class="actions dialog-actions"><button class="primary" id="estimate-start" disabled>${AieyesI18n.t("开始采样")}</button></div></section>` : `<p class="muted tiny">${AieyesI18n.t("需要可采集 Token 的关联数据源及可靠的额度池映射。请检查数据目录、账户关联和模型映射。")}</p>`;
  quotaDialog(q.name + ' · ' + (credits ? AieyesI18n.t("credit 价值") : AieyesI18n.t("{0} 额度价值", AieyesUI.estimatePeriods(q, records, group)).trim()), `${returnProvider ? `<button type="button" class="back-link" id="valuation-back">${AieyesI18n.t("返回估值与采样")}</button>` : ''}<p class="muted tiny">${AieyesI18n.t("按样本成本与额度消耗比例估算 API 等价价值，金额不可兑换。")}</p>${unavailable ? `<p class="muted tiny">${AieyesI18n.t("当前没有可用的额度快照；已有采样和历史仍可管理。")}</p>` : ''}${window.AieyesAutomatic?.html(sources) ?? ''}${current ? (current.groupId && group && current.groupId !== group ? `<p class="muted tiny">${AieyesI18n.t("此账户正在采样其他模型组，请先结束当前采样。")}</p>` : '') + result(current) + (current.status === 'pending' ? confirmation : '') + `<div class="actions dialog-actions">${current.status === 'pending' ? `<button id="estimate-restart" disabled>${AieyesI18n.t("确认并开始新一段")}</button>` : ''}<button class="primary" id="estimate-stop">${current.status === 'pending' ? AieyesI18n.t("结束并保留有效段") : AieyesI18n.t("结束并保存本段结果")}</button></div>` : setup}${rolling.map(result).join('')}${history.length ? `<h3>${AieyesI18n.t("采样历史")}</h3>` + history.map(result).join('') : ''}`);
  if (returnProvider) {$('#quota-dialog').dataset.valuationProvider = returnProvider;$('#valuation-back').onclick = () => openProviderEstimates(returnProvider);}
  const estimateDialog = $('#quota-dialog');
  const historySlot = document.createElement('section');
  historySlot.className = 'estimate-history';
  historySlot.innerHTML = `<div class="between"><h3>${AieyesI18n.t("滚动估值历史")}</h3><p class="muted tiny" data-history-state role="status"></p></div><div data-history-chart="rolling"></div>`;
  estimateDialog.querySelector('.quota-dialog-body > p').after(historySlot);
  void loadEstimateHistory(historySlot, key, credits, group);
  $('#quota-dialog').dataset.estimateGroup = group;$('#quota-dialog').dataset.estimateKind = kind;$('#quota-dialog').dataset.estimateKey = key;$('#quota-dialog').dataset.records = JSON.stringify(records);$('#quota-dialog').dataset.estimateVisibility = JSON.stringify(AieyesUI.estimateVisibility(q, records, group));
  $('#quota-dialog').dataset.estimateLiveRevision = estimateLiveRevision(snapshot, key);
  if ($('#estimate-window')) $('#estimate-window').onchange = () => {group = windows.find((w) => (w.id || w.name) === $('#estimate-window').value)?.groupId ?? '';$('#quota-dialog').dataset.estimateGroup = group;};
  const confirm = $('#estimate-confirm');
  const updateStart = () => {const b = $('#estimate-start') ?? $('#estimate-restart');const chosen = [...document.querySelectorAll('[name=estimate-source]:checked')].map((el) => el.value);const automatic = sources.some((s) => chosen.includes(s.id) && s.autoValuation?.enabled);if (b) {b.disabled = !confirm?.checked || Boolean($('#estimate-start') && (!chosen.length || automatic));if ($('#estimate-start')) b.textContent = automatic ? AieyesI18n.t("请先关闭所选来源的自动估值") : AieyesI18n.t("开始采样");}};
  if (confirm) confirm.onchange = updateStart;
  document.querySelectorAll('[name=estimate-source]').forEach((input) => input.onchange = updateStart);
  const act = async (action, params) => {if (await quotaAction((credits ? 'creditEstimates.' : 'quotaEstimates.') + action, params)) {if ($('#quota-dialog').open) openQuotaEstimate(key, kind, group);} else {const message = $('#quota-tool-error').textContent;refreshQuotaDialog();$('#quota-tool-error').textContent = AieyesI18n.message(message);$('#quota-tool-error').hidden = false;}};
  document.querySelectorAll('[data-estimate-repair]').forEach((button) => button.onclick = () => act('repair', { id: button.dataset.estimateRepair }));
  if ($('#estimate-start')) $('#estimate-start').onclick = () => act('start', { accountKey: key, windowId: credits ? 'credits' : $('#estimate-window').value, sourceIds: [...document.querySelectorAll('[name=estimate-source]:checked')].map((el) => el.value), confirmed: confirm.checked });
  if ($('#estimate-stop')) $('#estimate-stop').onclick = () => act('stop', { id: current.id });
  if ($('#estimate-restart')) $('#estimate-restart').onclick = () => act('restart', { id: current.id, confirmed: confirm.checked });
}

// Settings and authentication modules are loaded by later scripts in this document.
const appReady = new Promise((resolve) => {if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', resolve, { once: true });else resolve();}).then(boot);
window.AieyesApp.ready = appReady;

window.addEventListener('aieyes:fonts', () => requestAnimationFrame(() => drawTrend()));

// A locale update preserves the current page, filters and form drafts.
window.addEventListener('aieyes:language', () => {
  if (!state.settings) return;
  captureSettingsForms();
  render();
  window.AieyesTheme?.updateButtons();
  document.querySelectorAll('dialog[open]').forEach(AieyesI18n.refreshControls);
});
async function setLanguage(language) {
  if (!state.settings || state.languageSaving) return;
  state.languageSaving = true;
  try {
    const base = structuredClone(state.settings), next = structuredClone(base);
    next.appearance = {...(base.appearance ?? {}), language: AieyesI18n.normalize(language)};
    const saved = await api('settings.patch', {base, settings: next});
    syncSharedAppearance(saved.appearance);
    window.AieyesTheme.apply(saved.appearance);
  } catch (error) { notify(AieyesI18n.t('语言保存失败：') + AieyesI18n.message(String(error)), 'error'); }
  finally { state.languageSaving = false; }
}

window.addEventListener('aieyes:clock', () => { if (state.settings) { render(); } });

// Account actions are shared by overview and floating surfaces, including placeholders.
function openAccountContext(card, target, x, y) {
  document.getElementById('account-context')?.remove();
  const key = card.dataset.quota || card.dataset.quotaPlaceholder || card.dataset.quotaAccount;
  const account = state.settings.accounts.find((a) => a.provider + ':' + a.id === key);
  if (!account) return;
  const quota = visibleQuota(state.dashboard?.quotas?.find(q => q.provider + ':' + q.accountId === key));
  const selected = target.closest('[data-quota-type]')?.dataset.quotaType;
  const types = quota ? AieyesQuotaRings.quotaTypes(quota).filter(type => !selected || type.id === selected) : [];
  const menu = document.createElement('div');menu.id = 'account-context';menu.setAttribute('role', 'menu');
  const addAction = (label, action, title = label) => {
    const button = document.createElement('button');button.textContent = label;button.title = title;button.setAttribute('role','menuitem');
    button.onclick = () => {
      menu.remove();
      void action().catch(error => notify(String(error), 'error'));
    };
    menu.append(button);
  };
  for (const type of types) {
    const label = AieyesI18n.t("不再显示 · {0}", AieyesI18n.message(type.label));
    addAction(types.length === 1 ? AieyesI18n.t("不再显示") : label, () => window.AieyesAgentSettings.setQuotaTypeVisible({ ...type, provider: AieyesUI.agentProvider(account.provider) }, false), label);
  }
  addAction(AieyesI18n.t("账户设置"), () => openSettings({provider:account.provider, accountKey:key, section:'accounts'}));
  for (const [label, remove] of [[AieyesI18n.t("归档账户"),false],[AieyesI18n.t("删除账户"),true]]) {
    addAction(label, async () => {
        if (!(await window.AieyesAgentSettings.flush())) return;
        const current = state.settings.accounts.find((a) => a.provider + ':' + a.id === key);if (!current) return;
        if (remove) {await window.AieyesAgentSettings.deleteAccount(current);return;}
        const next = structuredClone(state.settings);next.accounts.find((a) => a.provider + ':' + a.id === key).archived = true;
        await window.AieyesAgentSettings.commit(next);await loadDashboard();render();
    });
  }
  menu.onkeydown = (event) => {const buttons = [...menu.querySelectorAll('button')],index = buttons.indexOf(document.activeElement);if (event.key === 'Escape') {menu.remove();card.focus();} else if (['ArrowDown','ArrowUp'].includes(event.key)) {event.preventDefault();buttons[(index+(event.key === 'ArrowDown'?1:buttons.length-1))%buttons.length].focus();}};
  document.body.append(menu);
  Object.assign(menu.style, {left:Math.max(0, Math.min(x, innerWidth-menu.offsetWidth))+'px',top:Math.max(0, Math.min(y, innerHeight-menu.offsetHeight))+'px'});
  menu.firstElementChild.focus();
}
document.addEventListener('click', event => {
  const button = event.target.closest?.('[data-quota-menu]');if (!button) return;
  const rect = button.getBoundingClientRect();openAccountContext(button.closest('[data-quota]'), button, rect.left, rect.bottom);
});
document.addEventListener('contextmenu', (event) => {const card = event.target.closest?.('[data-quota],[data-quota-placeholder],[data-quota-account]');if (card) {event.preventDefault();event.stopImmediatePropagation();openAccountContext(card,event.target,event.clientX,event.clientY);}},true);
document.addEventListener('keydown', (event) => {if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;const card = event.target.closest?.('[data-quota],[data-quota-placeholder],[data-quota-account]');if (card) {event.preventDefault();const r=event.target.getBoundingClientRect();openAccountContext(card,event.target,r.left,r.top);}});
document.addEventListener('pointerdown', (event) => {const menu=document.getElementById('account-context');if(menu && !menu.contains(event.target))menu.remove();},true);

async function refreshStorage(method = 'storage.preview', params = {}) {
  const panel = document.querySelector('#storage-report');
  if (!panel || panel.getAttribute('aria-busy') === 'true') return;
  panel.setAttribute('aria-busy', 'true');
  panel.textContent = AieyesI18n.t("分析存储空间") + '…';
  if (method === 'storage.preview' || method === 'storage.cleanup') {
    const stop = document.createElement('button');stop.type = 'button';stop.textContent = AieyesI18n.t("取消扫描或清理");
    stop.onclick = async () => {stop.disabled = true;try {await api('storage.cancel');} catch (error) {stop.textContent = String(error);}};
    panel.append(stop);
  }
  const size = bytes => {
    const units = ['B','KiB','MiB','GiB','TiB'];
    let unit = 0;
    while (bytes >= 1024 && unit < units.length - 1) {bytes /= 1024;unit++;}
    return bytes.toLocaleString(AieyesI18n.locale, {maximumFractionDigits:2}) + ' ' + units[unit];
  };
  try {
    const result = await api(method, params);
    const report = method === 'storage.preview' ? result : await api('storage.preview');
    const labels = {hooks:AieyesI18n.t("独立 Hook 程序"), plugins:AieyesI18n.t("隔离环境插件缓存"), logs:AieyesI18n.t("隔离环境诊断日志"), runtime:AieyesI18n.t("辅助程序"), database:AieyesI18n.t("数据库与历史"), accounts:AieyesI18n.t("账号运行环境"), backups:AieyesI18n.t("历史备份"), wakeups:AieyesI18n.t("定时唤醒"), pets:AieyesI18n.t("桌宠"), other:AieyesI18n.t("其他")};
    if (!panel.isConnected) return;
    panel.replaceChildren();
    const section = title => {
      const card = document.createElement('section');card.className = 'card';
      const heading = document.createElement('h3');heading.textContent = title;card.append(heading);panel.append(card);return card;
    };
    const row = (parent, name, text) => {
      const div = document.createElement('div');div.className = 'setting-row between';
      const value = document.createElement('strong');value.textContent = text;
      div.append(name, value);parent.append(div);return div;
    };
    const note = (parent,text) => {
      const p = document.createElement('p');p.className = 'muted tiny';p.textContent = text;parent.append(p);
    };
    const disclosure = (parent,title) => {
      const details = document.createElement('details'), summary = document.createElement('summary');
      summary.textContent = title;details.append(summary);parent.append(details);return details;
    };
    const overview = section(AieyesI18n.t("空间概览"));
    const groups = Object.entries(report.groups).sort((a,b) => b[1] - a[1]);
    const total = groups.reduce((sum, [,bytes]) => sum + bytes, 0);
    const kpi = row(overview, AieyesI18n.t("本机"), size(total));kpi.classList.add('storage-kpi');
    if (report.bytes > 0) {
      const pill = document.createElement('span');pill.textContent = AieyesI18n.t("预计可清理 {0}",size(report.bytes));kpi.append(pill);
    }
    const bar = document.createElement('div'),legend = document.createElement('div');
    bar.className = 'storage-bar';bar.setAttribute('aria-hidden','true');legend.className = 'storage-legend';
    const colors = chartColors(document.documentElement.dataset.chartPalette || 'classic');
    groups.forEach(([key,bytes],i) => {
      const segment = document.createElement('span'), item = document.createElement('span');
      const tint = colors[i % colors.length];segment.style.background = tint;segment.style.flexGrow = String(bytes);
      item.style.setProperty('--storage-tint', tint);item.textContent = `${labels[key] ?? key} · ${size(bytes)}`;
      if (bytes > 0) bar.append(segment);legend.append(item);
    });
    if (total) overview.append(bar);overview.append(legend);
    if (Number.isFinite(report.allocated)) row(overview,AieyesI18n.t("磁盘占用估计"),size(report.allocated));
    if (report.sites?.length) {
      const dirs = disclosure(overview,AieyesI18n.t("按客户端目录"));
      for (const site of report.sites) row(dirs,site.name,size(site.bytes));
    }
    if (typeof report.archived === 'boolean') row(overview,AieyesI18n.t("历史压缩"),report.archived ? AieyesI18n.t("已开启") : AieyesI18n.t("未开启"));
    if (report.archived) {
      const restore = document.createElement('button');restore.type = 'button';restore.textContent = AieyesI18n.t("恢复旧版数据库格式");
      restore.onclick = () => confirmDestructive(restore.textContent, `<p>${AieyesI18n.t("恢复后将停用历史压缩，数据库占用会增加。")}</p>`, () => refreshStorage('storage.restore'), AieyesI18n.t("确认恢复"));overview.append(restore);
    }
    const cleanup = section(AieyesI18n.t("安全清理"));
    const summary = AieyesI18n.t("{0} 个候选文件 · 预计释放 {1}", report.candidates, size(report.bytes));
    note(cleanup, summary);
    const clean = document.createElement('button');clean.type = 'button';clean.textContent = AieyesI18n.t("清理并释放 {0}…", size(report.bytes));
    clean.disabled = !report.candidates || !report.token;
    clean.onclick = () => confirmDestructive(AieyesI18n.t("清理已验证文件"), `<p>${escapeHTML(summary)}</p><p>${AieyesI18n.t("清理前会再次检查文件，跳过仍在使用或无法确认安全的项目。")}</p>`, () => {
      if (clean.isConnected) return refreshStorage('storage.cleanup', {token:report.token});
    }, AieyesI18n.t("确认清理"));
    cleanup.append(clean);
    const breakdown = disclosure(cleanup,AieyesI18n.t("清理与保护明细"));
    row(breakdown,AieyesI18n.t("将清理"),summary);
    const reasons = {
      current: AieyesI18n.t("当前共享程序"),
      rollback: AieyesI18n.t("保留用于回滚"),
      configured: AieyesI18n.t("当前配置仍在引用"),
      backup: AieyesI18n.t("备份命令无法安全迁移"),
      config: AieyesI18n.t("无法验证客户端配置"),
      running: AieyesI18n.t("正在运行或无法确认进程状态"),
      unknown: AieyesI18n.t("无法确认程序身份"),
      recent: AieyesI18n.t("候选中未满七天（仅手动清理）"),
      adapted: AieyesI18n.t("候选中需生成恢复副本"),
    };
    const showReason = key => {
      const values = report.reasons?.[key];
      if (values?.[0]) row(breakdown,reasons[key],values[0] + ' · ' + size(values[1]));
    };
    // Both are subsets of the candidate set, not extra files to be reclaimed.
    ['recent','adapted'].forEach(showReason);
    if (report.reasons?.adapted?.[0]) note(breakdown,AieyesI18n.t("保留原始 Hook 配置。恢复时请在 .aieyes/restore-ready 选择指向当前程序的副本。不同安装的副本可能带有路径标识前缀。"));
    const protectedKeys = ['current','rollback','configured','backup','config','running','unknown'];
    if (protectedKeys.some(key => report.reasons?.[key]?.[0])) {
      note(breakdown,AieyesI18n.t("已受保护并跳过"));protectedKeys.forEach(showReason);
    }
    if (result.reasons?.failed) note(cleanup,AieyesI18n.t("部分文件未通过清理复核，请检查文件身份、配置、恢复副本和写入权限。"));
    if (result.removed != null && method === 'storage.cleanup') {
      row(cleanup,AieyesI18n.t("已清理"),size(result.removed));row(cleanup,AieyesI18n.t("跳过项目"),String(result.skipped));
    }
    const policy = section(AieyesI18n.t("自动维护策略"));
    const toggle = (checked, host) => {
      const label = document.createElement('label');label.className = 'setting-row';
      const input = document.createElement('input');input.type = 'checkbox';input.setAttribute('role','switch');input.checked = checked;
      input.onchange = () => refreshStorage(host ? 'storage.remotePolicy' : 'storage.policy', {enabled:input.checked, hostId:host?.id});
      label.append(host ? host.name : AieyesI18n.t("本机自动维护"),input);policy.append(label);
    };
    toggle(report.automatic);
    note(policy,AieyesI18n.t("自动维护会迁移可识别的旧 Hook、清理隔离插件缓存和过期诊断日志，并在验证较新快照后回收超过 14 天的迁移备份。"));
    if (report.lastMaintenance > 0) row(policy,AieyesI18n.t("上次自动维护"),Date.now() - report.lastMaintenance * 1000 < 21600000 ? relativeTime(report.lastMaintenance * 1000) : date(report.lastMaintenance));
    if (state.settings.hosts?.length) {
      const ssh = document.createElement('h4');ssh.textContent = AieyesI18n.t("SSH 远端维护");policy.append(ssh);
      note(policy,AieyesI18n.t("仅维护以下主机已绑定 Codex 目录的隔离缓存与旧 Hook。"));
      for (const host of state.settings.hosts) toggle(report.authorized?.includes(host.id),host);
    }
  } catch (error) { panel.textContent = String(error); }
  finally {
    panel.setAttribute('aria-busy', 'false');
    const retry = document.createElement('button');retry.type = 'button';retry.textContent = AieyesI18n.t("分析存储空间");
    retry.onclick = () => refreshStorage();panel.append(retry);
  }
}
