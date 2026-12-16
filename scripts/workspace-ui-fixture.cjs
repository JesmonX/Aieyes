// Synthetic RPCs shared by workspace navigation regressions.
function fixture({platform, failStatus = false, initialSettings = {}}) {
  window.setInterval = () => 0;
  const stamp = Math.floor(Date.now() / 1000);
  const accounts = Array.from({length: 6}, (_, i) => ({id: 'a' + i, name: 'Codex 账户 ' + i, provider: 'codex', quotaEnabled: true}));
  accounts.push({id: 'claude', name: 'Claude 账户', provider: 'claude', quotaEnabled: true}, {id: 'deepseek', name: 'DeepSeek 账户', provider: 'deepseek', quotaEnabled: true});
  const sources = accounts.map(a => ({id: 's-' + a.id, provider: a.provider, accountId: a.id, name: a.name + '来源', path: '/fixture/' + a.id, enabled: true, hostId: null}));
  const settings = {version: 6, accounts, sources, agents: ['codex','claude','antigravity','deepseek','custom'].map(provider => ({provider, enabled: sources.some(s => s.provider === provider), machineIds: ['local']})), hosts: [{id: 'host', name: '测试服务器', target: 'fixture.invalid', enabled: true, metrics: ['cpu'], details: [], devices: [], shell: '/bin/bash', identityFile: ''}], modelMappings: {}, refreshSeconds: 300, historyRefreshSeconds: 400, serverForegroundRefreshSeconds: 3, serverRefreshSeconds: 12, historyShowDeletedAccounts: true, proxy: {mode: 'custom', url: 'http://proxy.invalid:8080'}, proxyTestUrls: ['https://fixture.invalid'], appearance: {theme: 'system', accent: 'indigo', chartPalette: 'classic', chartContrast: 'high'}, codexApis: [{id: 'api', sourceId: 's-a0', name: '已有 API', model: 'fixture', baseUrl: 'https://fixture.invalid/v1'}]};
  Object.assign(settings, initialSettings);
  const usage = {total: 70000, cost: 1, pricedTokens: 70000, events: 1, tokens: {input: 30000, output: 10000, cacheRead: 28000, cacheWrite: 2000}};
  const record = {id: 'running', accountKey: 'codex:a0', kind: 'quota', status: 'active', samplingMode: 'manual', valuationMode: 'fiveHour', fiveHourValue: 20, weeklyValue: 100, weeklyDirectValue: 100, weeklyRatioValue: 110, startedAt: stamp - 100, checkpointAt: stamp, sourceIds: ['s-a0'], sourceNames: ['Codex 账户 0来源'], windowName: '5h', windowId: 'five', calculationNote: '测试样本', reason: '', consumedPercent: 10, totalTokens: 70000, pricedTokens: 70000, cost: 1, prices: []};
  const quotas = accounts.map(a => ({provider: a.provider, accountId: a.id, name: a.name, sourceId: 's-' + a.id, updatedAt: stamp, origin: 'live', windows: a.provider === 'deepseek' ? [] : [{id: 'five', name: '5h', windowMinutes: 300, usedPercent: 20, resetsAt: stamp + 1000}, {id: 'week', name: '7d', windowMinutes: 10080, usedPercent: 10, resetsAt: stamp + 100000}], credits: a.provider === 'codex' ? {balance: '100', unlimited: false} : null}));
  const nav = window.navigationFixture = {settings, quotas, records: [record, {...record, id: 'history', status: 'completed', checkpointAt: stamp - 20}], calls: [], listeners: {}, failSave: false, holdSave: false, failStatus};
  const materialPreferences = {main:'default', floating:'default'};
  let panelWidth = 'standard';
  const desktopInfo = () => ({platform, page:'agent', mode:'floating', effectiveMode:'floating', sessions:[], panelOpen:true, panelWidth, materialPreferences:{...materialPreferences}, materials:platform === 'windows' ? {main:materialPreferences.main === 'default' ? 'mica' : materialPreferences.main, floating:materialPreferences.floating === 'default' ? 'acrylic' : materialPreferences.floating} : {main:'opaque',floating:'opaque'}});
  const copy = v => structuredClone(v);
  nav.emit = (name, payload) => Promise.all((nav.listeners[name] || []).map(fn => fn({payload})));
  function merge(base, next, current) {
    const out = copy(current);
    for (const key of Object.keys(next)) if (JSON.stringify(base[key]) !== JSON.stringify(next[key])) out[key] = copy(next[key]);
    return out;
  }
  function dashboard(params = {}) {
    const day = new Date().toISOString().slice(0, 10);
    const quotaProvider = params.provider === 'chatgpt-work' ? 'codex' : params.provider;
    return {generatedAt: Date.now() / 1000, summary: usage, quotas: quotas.filter(q => (!quotaProvider || q.provider === quotaProvider) && (!params.accountId || q.accountId === params.accountId)), quotaOrder: accounts.map(a => a.provider + ':' + a.id), quotaEstimates: copy(nav.records), creditEstimates: [], models: [{...usage, key: 'fixture'}], modelOptions: ['fixture'], trendDays: [{...usage, key: day}], heatmap: [{...usage, key: day}], dayModels: [{day, model: 'fixture', usage}], pricingGaps: [], sources: sources.map(s => ({...s, status: {updatedAt: stamp}}))};
  }
  window.__TAURI__ = {
    event: {async listen(name, fn) {(nav.listeners[name] ||= []).push(fn); return () => {}; }},
    window: {getCurrentWindow: () => ({async isMaximized() {return false;}, async onResized() {return () => {};}})},
    core: {async invoke(command, args) {
      nav.calls.push({command, args: copy(args)});
      if (command === 'desktop_info' || command === 'desktop_panel') return desktopInfo();
      if (command === 'whats_new_info') return copy(nav.whatsNew ?? {version: '0.2.5', previousVersion: '0.2.5', updated: false, notes: null, changelog: null});
      if (command === 'system_info' || command === 'system_autostart') {if (command === 'system_autostart') {if (nav.failAutostart) throw Error('登录时启动设置未保存：拒绝访问');nav.autostart = args.enabled;}return {autostart: {available: true, enabled: Boolean(nav.autostart), error: null}, links: ['aieyes://panel', 'aieyes://overview', 'aieyes://analysis', 'aieyes://servers', 'aieyes://sessions', 'aieyes://settings']};}
      if (command === 'desktop_panel_width') {if (nav.failPanelWidth) throw Error('显示偏好保存失败：模拟写入失败');panelWidth = args.width;return desktopInfo();}
      if (command === 'desktop_materials') {Object.assign(materialPreferences,args);return desktopInfo();}
      if (command !== 'engine_call') return {};
      const {method, params} = args;
      if (method === 'hello') return {version: 'fixture'};
      if (method === 'storage.preview') return {groups:{runtime:5242880}, token:'preview', bytes:5242880, candidates:1, authorized:[], automatic:true};
      if (method === 'storage.cleanup') return {removed:5242880, skipped:0};
      if (method === 'settings.get') return copy(nav.settings);
      if (method === 'dashboard' && nav.holdDashboard) {nav.holdDashboard = false; await new Promise(resolve => nav.releaseDashboard = resolve);}
      if (method === 'dashboard' || method === 'dashboard.summary') return dashboard(method === 'dashboard.summary' ? {} : params);
      if (method === 'settings.patch') {
        if (nav.holdSave) {nav.holdSave = false; await new Promise(resolve => nav.releaseSave = resolve);}
        if (nav.failSave) throw Error('模拟保存失败');
        nav.settings = merge(params.base, params.settings, nav.settings); return copy(nav.settings);
      }
      if (method === 'credentials.save') return {path: '/fixture/updated-key'};
      if (method === 'quotas.refresh') {
        if (nav.holdQuotaRefresh) {nav.holdQuotaRefresh = false; await new Promise(resolve => nav.releaseQuotaRefresh = resolve);}
        return copy(params?.accountId ? quotas.filter(q => q.accountId === params.accountId) : quotas);
      }
      if (method === 'quotaEstimates.stop') {nav.records.find(r => r.id === params.id).status = 'completed'; return {};}
      if (method === 'hosts.history') return {hosts: copy(nav.hostHistory ?? [])};
      if (method === 'hostAlerts.take') return [];
      if (method === 'hosts.sample') return [{id: 'host', sample: {timestamp: Date.now()/1000, cpu: [{id: 'cpu', utilization: 12}], errors: {}}}];
      if (method === 'accounts.status.refresh') return {accountKey: params.accountKey, sourceId: params.sourceId, machineId: 'local', current: params.accountKey.endsWith(':a0'), credential: true, checkedAt: stamp};
      if (method === 'accounts.status.get' && nav.failStatus) throw Error('模拟设备状态读取失败');
      if (['accounts.status.get','accounts.cleanup.list','sources.scan','prices.list','wakeups.list'].includes(method)) return [];
      if (method === 'accounts.deployments.sync') return {failedTasks: []};
      if (method === 'codexAuth.inspect') return {profiles: [], processes: [], storageMode: 'file'};
      if (method === 'sessions.list') return {sessions: [], warnings: []};
      if (method === 'quotas.schedule') return {nextDueAt: stamp + 86400};
      if (method === 'webhooks.test') {(nav.webhookTests ||= []).push(copy(params.target));if (nav.failWebhook) throw Error('Webhook 返回 HTTP 500');return {delivered: true};}
      if (method === 'channels.status') return {enabled:false,appId:'',hasSecret:false,revision:0,paired:false,allowTerminal:false,connection:{state:'disabled'},pending:0,undelivered:0};
      if (method === 'channels.commands') return {commands:[]};
      if (method === 'channels.sessions') return {sessions:[]};
      return {};
    }}
  };
}

module.exports={fixture};
