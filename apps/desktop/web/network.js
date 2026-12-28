/* One application measurement shared by both webviews; drafts stay local. */
(() => {
  let snapshot = null,busy = false,attempted = 0,revision = 0;
  const label = (result) => !result ? AieyesI18n.t("连接未测试") : result.status === 'unstable' ? AieyesI18n.t("连接不稳定") : result.status === 'failed' ? AieyesI18n.t("连接失败") : AieyesI18n.t("{0} · 延迟 {1} ms", result.mode === 'direct' ? AieyesI18n.t("直连") : result.mode === 'system' ? AieyesI18n.t("系统代理") : AieyesI18n.t("代理"), result.averageMs);
  function siteText(site) {
    let host='—';
    try {host=new URL(site.url).host;} catch {}
    const reason=String(site.error ?? '');
    const failure=/timeout|timed out|超时/i.test(reason) ? AieyesI18n.t("连接超时") :
      /dns|resolve|解析/i.test(reason) ? AieyesI18n.t("域名解析失败") :
      /tls|certificate|证书/i.test(reason) ? AieyesI18n.t("证书或 TLS 错误") : AieyesI18n.t("连接失败");
    return host+' · '+(Number.isFinite(site.latencyMs) ? site.latencyMs+' ms' : failure);
  }
  const detail = result => result ? AieyesI18n.t("应用出站连接测试\n{0}\n测试于 {1}", result.sites.map(siteText).join('\n'), new Date(result.testedAt * 1000).toLocaleString(AieyesI18n.locale, AieyesI18n.clock)) : AieyesI18n.t("测试当前应用连接方式");
  function accept(next) {snapshot = Array.isArray(next?.sites) ? next : null;draw();}
  function draw() {
    const button = document.querySelector('#panel-latency');if (button) {button.textContent = busy ? AieyesI18n.t("出站测试中…") : AieyesI18n.t("测试出站连接");button.title = detail(snapshot);button.disabled = busy;}
    drawActivityLine();
  }
  async function refresh(force = false) {
    if (busy || !force && Date.now() - attempted < 300000) return;
    busy = true;attempted = Date.now();draw();
    const testedRevision = revision;
    try {const measured = await api('network.test', { force });if (revision === testedRevision) accept(measured);} catch (error) {if (revision === testedRevision && typeof notify === 'function') notify(String(error), 'error');} finally
    {busy = false;draw();}
  }
  window.AieyesNetwork = { label, detail, siteText, refresh, draw,
    statusText: () => AieyesI18n.t("网络：{0}", busy ? AieyesI18n.t("测试中…") : label(snapshot)),
    statusDetail: () => detail(snapshot), invalidate() {revision++;snapshot = null;attempted = 0;draw();} };
  Promise.resolve(appReady).then(async () => {
    await window.__TAURI__.event.listen('desktop:network', ({ payload }) => {attempted = Date.now();accept(payload);});
    try {accept(await api('network.status'));} catch {accept(null);}
    const button = document.querySelector('#panel-latency');if (button) button.onclick = () => refresh(true);
    if (PANEL && document.body.dataset.view === 'panel') refresh();
    // Only the main window owns the interval; opening a panel requests the same cached result.
    if (!PANEL) setInterval(() => {if (state.panelOpen) refresh();}, 1000);
  }).catch((error) => {if (typeof notify === 'function') notify(String(error), 'error');});
})();
