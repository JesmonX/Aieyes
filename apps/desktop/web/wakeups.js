(() => {
  let records = null,loading = false,error = '',statuses = {},statusErrors = {},polls = new Map(),editorGeneration = 0,listRevision = 0;
  const busyTasks = new Set(),taskErrors = new Map(),statusRequests = new Map(),statusRevisions = new Map(),autoSyncAttempted = new Set();
  let statusLabels = { success: AieyesI18n.t("已完成"), running: AieyesI18n.t("运行中"), failed: AieyesI18n.t("调用失败，请检查登录、模型及网络"), timeout: AieyesI18n.t("调用超时"), interrupted: AieyesI18n.t("执行中断"), 'skipped-overlap': AieyesI18n.t("同账户任务运行中，已跳过") };window.addEventListener("aieyes:language", () => {statusLabels = { success: AieyesI18n.t("已完成"), running: AieyesI18n.t("运行中"), failed: AieyesI18n.t("调用失败，请检查登录、模型及网络"), timeout: AieyesI18n.t("调用超时"), interrupted: AieyesI18n.t("执行中断"), 'skipped-overlap': AieyesI18n.t("同账户任务运行中，已跳过") };});
  const visible = () => state.page === 'settings' && state.settingsTab === 'wakeups';
  const draw = () => {if (visible()) renderSettings();};
  function drawTask(id) {
    if (!visible()) return;
    const node = document.querySelector('[data-wake-row="' + CSS.escape(id) + '"]'),record = records?.find((r) => r.task.id === id);
    const day=$('#wake-day');
    if (day?.open) refreshDay(day);
    if (!node || !record) return;
    const more = node.querySelector('.wake-more')?.open,focus = node.contains(document.activeElement) ? document.activeElement?.dataset.wakeAction : null;
    const expanded=node.querySelector('.wake-pairs')?.open;
    node.outerHTML = taskHTML(record);const fresh = document.querySelector('[data-wake-row="' + CSS.escape(id) + '"]');
    if (expanded && fresh.querySelector('.wake-pairs')) fresh.querySelector('.wake-pairs').open=true;
    if (more) fresh.querySelector('.wake-more').open = true;
    // An action chosen from the closed "more" menu hands focus back to that menu's button.
    bindActions(fresh);if (focus) {const target = fresh.querySelector('[data-wake-action="' + CSS.escape(focus) + '"]');(target?.closest('details:not([open])')?.querySelector('summary') ?? target)?.focus({ preventScroll: true });}
  }
  async function refresh({ withStatuses = true } = {}) {
    const revision = ++listRevision;loading = true;
    const button = $('#wake-refresh');if (button) button.disabled = true;
    try {
      const next = await api('wakeups.list');if (revision !== listRevision) return;
      records = next;error = '';draw();
      if (withStatuses) for (const r of records.filter((r) => r.deployment)) void readStatus(r.task.id);
      for (const r of records.filter((r) => r.deployment?.state === 'settings-pending' && !autoSyncAttempted.has(r.task.id))) {autoSyncAttempted.add(r.task.id);void action(r.task.id, 'sync');}
    } catch (e) {if (revision === listRevision) {error = e.message ?? String(e);draw();}} finally
    {if (revision === listRevision) {loading = false;const button = $('#wake-refresh');if (button) button.disabled = false;}}
  }
  function readStatus(id) {
    const revision = statusRevisions.get(id) ?? 0,previous = statusRequests.get(id);
    if (previous?.revision === revision) return previous.promise;
    const request = (async () => {
      try {const value = await api('wakeups.status', { id });if ((statusRevisions.get(id) ?? 0) === revision) {const previous = statuses[id],last = value.history?.[0];if (previous && last?.status === 'success' && !previous.history?.some((run) => run.startedAt === last.startedAt && run.status === 'success')) {void window.__TAURI__?.event?.emit?.('desktop:celebrate').catch(() => {});requestAnimationFrame(() => AieyesMotion.highlight('[data-wake-row="' + CSS.escape(id) + '"]'));}statuses[id] = value;delete statusErrors[id];taskErrors.get(id)?.delete('status');}}
      catch (e) {if ((statusRevisions.get(id) ?? 0) === revision) statusErrors[id] = e.message ?? String(e);} finally
      {if (statusRequests.get(id)?.revision === revision) statusRequests.delete(id);drawTask(id);}
    })();statusRequests.set(id, { revision, promise: request });drawTask(id);return request;
  }
  function followRun(id, started, remaining = 6) {clearTimeout(polls.get(id));if (!remaining) return;polls.set(id, setTimeout(async () => {await readStatus(id);const last = statuses[id]?.history?.[0];if (!last || last.startedAt < started - 1 || last.status === 'running') followRun(id, started, remaining - 1);else polls.delete(id);}, 2500));}
  let quick = null;
  const t = (...args) => AieyesI18n.t(...args);
  function unavailableReason(target) {
    const connection = target.nativeConnectionId && state.settings.nativeConnections?.find(c => c.id === target.nativeConnectionId);
    if (connection?.kind === 'api' || target.kind === 'api' || target.provider === 'deepseek') return t("API 连接无需唤醒");
    if (target.bound === false || !target.sourceId) return t("未关联目录");
    if (target.reason || target.draftReason) return AieyesI18n.message(target.reason || target.draftReason);
    if (target.available === false) return t("目标机器或 Agent 已暂停或未选择，请在设置中恢复");
    if (target.credential === false) return t("请先登录账户");
    return t("此账户暂不支持唤醒");
  }
  async function toggleQuick() {
    if (quick?.running) return;
    if (quick) {quick = null;draw();return;}
    const panel = quick = {rows: [], unavailable: [], loading: true, running: false};
    draw();
    try {
      const groups = new Map();
      for (const target of await api('accounts.targets', {includeUnavailable: true})) {
        if (!target.accountKey) continue;
        if (!groups.has(target.accountKey)) groups.set(target.accountKey, []);
        groups.get(target.accountKey).push(target);
      }
      // The projection has no row at all when a provider has no configured directory.
      for (const account of state.settings.accounts ?? []) {
        const accountKey = account.provider + ':' + account.id;
        if (!account.archived && !groups.has(accountKey)) groups.set(accountKey, [{accountKey, provider: account.provider, accountName: account.name || account.id}]);
      }
      for (const candidates of groups.values()) {
        const targets = candidates.filter(r => r.sourceId && r.canWake && r.available !== false && r.bound !== false && r.credential !== false && r.canDraft !== false && !r.nativeConnectionId && r.kind !== 'api');
        if (targets.length) {
          panel.rows.push({targets, location: Math.max(0, targets.findIndex(r => r.machineId === 'local')), selected: false});
        } else {
          // Unbound cross-product rows must not hide the reason for an actual association.
          panel.unavailable.push(candidates.find(r => r.bound !== false && !r.nativeConnectionId) ?? candidates.find(r => r.nativeConnectionId) ?? candidates[0]);
        }
      }
    } catch (e) {panel.error = AieyesI18n.message(e.message ?? String(e));}
    panel.loading = false;
    if (quick === panel) draw();
  }
  function quickStatus(row) {
    if (!row.status) return '';
    const [text, tone] = {queued: [t("⏳ 排队中"), 'neutral'], running: [t("⟳ 运行中"), 'warn'], success: [t("✓ 已完成"), 'ok'], failed: [t("✗ 失败"), 'danger']}[row.status];
    return `<span class="wake-badge wake-quick-state" data-tone="${tone}">${text}</span> ${escapeHTML(row.result || '')}`;
  }
  function quickHTML() {
    if (!quick) return '';
    const disabled = quick.running ? 'disabled' : '';
    const identity = r => `${providerMark(r.provider)} ${escapeHTML(providers[r.provider] ?? r.provider)} · ${escapeHTML(r.accountName)}`;
    const rows = quick.rows.map((row, i) => {
      const target = row.targets[row.location];
      const label = r => AieyesUI.machineLabel(r) + ' · ' + AieyesUI.shortPath(r.path);
      return `<div class="wake-quick-row">
        <label class="wake-task-identity"><input type="checkbox" data-wake-check="${i}" ${row.selected ? 'checked' : ''} ${disabled}>${identity(target)}</label>
        ${row.targets.length > 1 ? `<select aria-label="${t("运行位置")}" data-wake-location="${i}" ${disabled}>${row.targets.map((r, j) => option(String(j), label(r), row.location)).join('')}</select>` : `<span class="tiny muted">${escapeHTML(label(target))}</span>`}
        <div role="status" class="tiny" data-wake-result="${i}">${quickStatus(row)}</div></div>`;
    }).join('');
    const unavailable = quick.unavailable.map((r, i) => `<div class="wake-unavailable-row"><div><span class="wake-task-identity">${identity(r)}</span><div class="tiny muted">${escapeHTML(unavailableReason(r))}</div></div><button type="button" data-wake-config="${i}" ${disabled}>${t("去配置 ›")}</button></div>`).join('');
    return `<div class="card wake-section" id="wake-quick">
      <p class="muted">${t("可跨 Agent 多选。每个账户自动选用模型发送一次短请求，可能消耗额度，不会创建定时任务。")}</p>
      ${rows ? `<label class="quota-confirm"><input id="wake-select-all" type="checkbox" ${disabled}>${t("全选（{0}）", quick.rows.length)}</label>${rows}` : escapeHTML(quick.error || (quick.loading ? t("正在读取…") : t("暂无可唤醒账户，请检查登录和目录关联。")))}
      ${unavailable ? `<details class="wake-unavailable"><summary>${t("暂不可唤醒（{0}）", quick.unavailable.length)}</summary>${unavailable}</details>` : ''}
      <div role="status" id="wake-batch-summary" hidden></div>
      <div class="actions"><button id="wake-confirm" class="tinted" disabled></button><button id="wake-close" ${disabled}>${t("关闭")}</button></div></div>`;
  }
  function syncQuick() {
    const root = $('#wake-quick');
    if (!quick || !root) return;
    const selected = quick.rows.filter(row => row.selected), all = $('#wake-select-all');
    if (all) {
      all.checked = selected.length === quick.rows.length;
      all.indeterminate = selected.length > 0 && !all.checked;
    }
    const confirm = $('#wake-confirm'), summary = $('#wake-batch-summary');
    const retry = selected.length && selected.every(row => row.status === 'failed');
    confirm.textContent = retry ? t("重试失败项（{0}）", selected.length) : t("确认唤醒（{0}）", selected.length);
    confirm.disabled = quick.running || !selected.length;
    summary.hidden = !quick.summary;
    summary.textContent = quick.summary ? t("已完成 {0} · 失败 {1}（已保留失败项勾选）", quick.summary.done, quick.summary.failed) : '';
    $('#wake-now').disabled = $('#wake-close').disabled = quick.running;
    root.querySelectorAll('input, select, [data-wake-config]').forEach(el => {el.disabled = quick.running;});
    root.querySelectorAll('[data-wake-check]').forEach(el => {el.checked = quick.rows[el.dataset.wakeCheck].selected;});
  }
  function bindQuick() {
    $('#wake-now').onclick = toggleQuick;
    if (!quick) return;
    const panel = quick;
    const changed = () => {panel.summary = null;syncQuick();};
    $('#wake-close').onclick = toggleQuick;
    const all = $('#wake-select-all');
    if (all) all.onchange = () => {for (const row of panel.rows) row.selected = all.checked;changed();};
    document.querySelectorAll('[data-wake-config]').forEach(button => button.onclick = () => {
      if (quick !== panel || panel.running) return;
      const {provider, accountKey} = panel.unavailable[button.dataset.wakeConfig];
      quick = null;void openSettings({category: 'integrations', section: 'accounts', provider, accountKey});
    });
    document.querySelectorAll('[data-wake-check]').forEach(box => box.onchange = () => {
      panel.rows[box.dataset.wakeCheck].selected = box.checked;changed();
    });
    document.querySelectorAll('[data-wake-location]').forEach(menu => menu.onchange = () => {
      const row = panel.rows[menu.dataset.wakeLocation];
      row.location = Number(menu.value);row.status = '';row.result = '';
      menu.closest('.wake-quick-row').querySelector('[role=status]').textContent = '';changed();
    });
    $('#wake-confirm').onclick = async () => {
      if (quick !== panel || panel.running) return;
      const batch = panel.rows.filter(row => row.selected);
      if (!batch.length) return;
      panel.running = true;panel.summary = null;
      const update = (row, status, result = '') => {
        Object.assign(row, {status, result});
        const output = $(`[data-wake-result="${panel.rows.indexOf(row)}"]`);
        if (output) output.innerHTML = quickStatus(row);
      };
      for (const row of batch) update(row, 'queued');
      syncQuick();
      try {
        for (const row of batch) {
          const {accountKey, sourceId, profileId} = row.targets[row.location];
          update(row, 'running');
          try {
            const result = await api('wakeups.runNow', {accountKey, sourceId, profileId});
            row.selected = false;update(row, 'success', result.model);
          } catch (e) {update(row, 'failed', AieyesI18n.message(e.message ?? String(e)));}
          syncQuick();
        }
        const failed = batch.filter(row => row.status === 'failed').length;
        if (failed) panel.summary = {done: batch.length - failed, failed};
      } finally {panel.running = false;syncQuick();}
    };
    syncQuick();
  }
  // Resolve wall-clock slots from both possible offsets at a DST boundary.
  // A skipped minute has no matching instant. A repeated minute has one occurrence key.
  function slots(times,zone,base=Date.now()) {
    const day=targetClock(zone,base).date;
    if (!day) return [];
    const midnight=Date.parse(day+'T00:00Z');
    const offsets=new Set();
    for (const hour of [-24,0,12,24,48]) {
      const stamp=midnight+hour*3600000, local=targetClock(zone,stamp);
      offsets.add(Date.parse(local.date+'T00:00Z')+local.minutes*60000-stamp);
    }
    const found=[];
    for (const delta of [-3,-2,-1,0,1,2]) for (const time of new Set(times)) {
      const date=new Date(midnight+delta*86400000).toISOString().slice(0,10);
      const minute=Number(time.slice(0,2))*60+Number(time.slice(3));
      const stamps=[...offsets].map(o=>midnight+(delta*DAY+minute)*60000-o).filter(stamp=>{
        const p=targetClock(zone,stamp);
        return p.date===date && p.minutes===minute;
      });
      if (stamps.length) found.push({stamp:Math.min(...stamps),key:date+':'+time,time});
    }
    return found.sort((a,b)=>a.stamp-b.stamp);
  }
  function wakePlan(r, includeAdjacent=false) {
    const d=r.deployment,s=statuses[r.task.id],zone=s?.timezone || d?.timezone;
    if (!zone || !d?.enabled || s?.installed===false || s?.enabled===false) return [];
    return slots(d.task?.times ?? r.task.times,zone).filter(p=>includeAdjacent || targetClock(undefined,p.stamp).date===targetClock().date).map(p=>({
      ...p,local:targetClock(undefined,p.stamp).minutes,run:s?.history?.find(h=>!h.manual && h.scheduledSlot===p.key)
    }));
  }
  function refreshDay(day) {
    const scroll = day.querySelector('.wake-scroll')?.scrollLeft || 0;
    const expanded = day.querySelector('details')?.open;
    day.querySelector('div').innerHTML=daySchedule();
    const chart = day.querySelector('.wake-scroll'), inactive = day.querySelector('details');
    if (chart) chart.scrollLeft=scroll;
    if (inactive && expanded) inactive.open=true;
  }
  function daySchedule() {
    const now = Date.now(), midnight = new Date(now);
    midnight.setHours(0,0,0,0);
    const start = midnight.getTime(), end = midnight.setDate(midnight.getDate()+1), span = end-start;
    const windowMs = FIVE_HOURS*60000;
    const plans = records.map(r=>({item:wakeItem(r),points:wakePlan(r,true)}));
    const groups = new Map(), previous = new Map();
    const events = plans.flatMap(({item,points})=>points.map(p=>({...p,item})))
      .filter(p=>p.stamp<end).sort((a,b)=>a.stamp-b.stamp || a.item.task.id.localeCompare(b.item.task.id));
    for (const p of events) {
      const {account,machine} = p.item;
      if (!previous.has(account)) previous.set(account,new Map());
      const machines = previous.get(account);
      const prior = machines.get(machine);
      machines.set(machine,p.stamp);
      if (p.stamp<start) continue;
      if (!groups.has(account)) groups.set(account,new Map());
      const rows = groups.get(account);
      if (!rows.has(machine)) rows.set(machine,{item:p.item,events:[],lanes:[],counts:new Map(),carry:0});
      const row = rows.get(machine);
      row.counts.set(p.stamp,(row.counts.get(p.stamp)||0)+1);
      p.gap = prior == null ? null : (p.stamp-prior-windowMs)/60000;
      p.start = (p.stamp-start)/span;
      p.end = Math.min(1,p.start+windowMs/span);
      p.left = Math.min(.83,p.start);
      const lane = row.lanes.findIndex(right=>right<=p.left);
      p.lane = lane<0 ? row.lanes.length : lane;
      row.lanes[p.lane] = p.left+.17;
      row.events.push(p);
    }
    for (const p of events) {
      if (p.stamp>=start) break;
      const row = groups.get(p.item.account)?.get(p.item.machine);
      if (row) row.carry = Math.max(row.carry,(p.stamp+windowMs-start)/span);
    }
    const ticks = [];
    for (let t=start;t<end;t+=3600000) {
      const hour = new Date(t).getHours();
      if (hour%3===0) ticks.push([(t-start)/span,String(hour).padStart(2,'0')+':00']);
    }
    ticks.push([1,'24:00']);
    const axis = ticks.map(([x,time])=>`<span style="left:${100*x}%">${time}</span>`).join('');
    const lines = ticks.map(([x])=>`<i style="left:${100*x}%"></i>`).join('')+
      `<i class="current" style="left:${100*(now-start)/span}%" title="${AieyesI18n.t("现在")}"></i>`;
    function cell(p,counts) {
      const status=p.run?.status, future=!status && p.stamp>now;
      const label=status==='success'?AieyesI18n.t("已完成"):status==='failed'?AieyesI18n.t("运行失败"):
        status?statusLabels[status]||status:future?AieyesI18n.t("计划"):AieyesI18n.t("暂无记录");
      const gap=p.gap==null?'':p.gap<0?AieyesI18n.t("重叠 {0} 分钟",-p.gap):p.gap===0?AieyesI18n.t("压线 · 0 分钟"):AieyesI18n.t("空档 {0} 分钟",p.gap);
      const tone=p.gap==null?'muted':p.gap<=0?'danger':p.gap<=5?'ok':'warn';
      const count=counts.get(p.stamp);
      const time=String(Math.floor(p.local/60)).padStart(2,'0')+':'+String(p.local%60).padStart(2,'0');
      const title=[p.item.labels.machine,time,label,gap,AieyesI18n.t("目标时刻")+' '+p.key,
        count>1?AieyesI18n.t("{0} 项同时执行",count):''].filter(Boolean).join(' · ');
      const boundary = Math.max(0,Math.min(1,p.start-p.gap*60000/span));
      return `<div class="wake-event" data-gap="${p.gap}" style="top:${p.lane*58}px;--gap-color:var(--${tone})" title="${escapeHTML(title)}">
        <i style="left:${100*p.start}%;width:${100*(p.end-p.start)}%"></i>
        ${p.gap ? `<span class="wake-boundary" style="left:${100*Math.min(p.start,boundary)}%;width:${100*Math.abs(p.start-boundary)}%;height:${p.gap<0?6:2}px"></span>` : ''}
        <div style="left:${100*p.left}%;text-align:${p.start>.83?'right':'left'}">
          <b>${time}</b> <span class="run-state" data-status="${escapeHTML(status||(future?'plan':'missing'))}">${escapeHTML(label)}</span>
          <strong>${gap}</strong>
        </div></div>`;
    }
    const body = [...groups.values()].map(rows=>`<div class="wake-account">${[...rows.values()].map((row,i)=>
      `<div class="wake-plan"><div>${i===0?wakeOwner(row.item):''}${wakeMachine(row.item)}</div>
      <div class="wake-track-day" style="height:${58*row.lanes.length}px">${lines}
        ${row.carry>0?`<div class="wake-carry" style="width:${100*row.carry}%"></div>`:''}
        ${row.events.map(p=>cell(p,row.counts)).join('')}
      </div></div>`).join('')}</div>`).join('');
    let html = body ? `<div class="wake-key">${AieyesI18n.t("约 5 小时参考窗口 · 与上次唤醒比较（含跨日）")}
      <span>${AieyesI18n.t("重叠或压线")}</span><span>${AieyesI18n.t("窄空档 1–5 分钟")}</span><span>${AieyesI18n.t("空档超过 5 分钟")}</span></div>
      <div class="wake-scroll"><div class="wake-chart"><div class="wake-plan"><b>${AieyesI18n.t("账户")}</b><div class="wake-axis">${axis}</div></div>${body}</div></div>` : '';
    const inactive=plans.filter(({points})=>!points.some(p=>p.stamp>=start && p.stamp<end));
    if (inactive.length) html+=`<details><summary>${AieyesI18n.t("无可确认日程 · {0} 项",inactive.length)}</summary>`+
      inactive.map(({item})=>`<div class="between"><div class="wake-tags">${wakeOwner(item)}${wakeMachine(item)}</div>${badge(item.r.deployment,statuses[item.task.id],statuses[item.task.id]?.history?.[0])}</div>`).join('')+'</details>';
    return html;
  }
  function matchedRuns(r,s) {
    if (!s) return '';
    const plan=wakePlan(r),history=s.history || [];
    const row=(slot,h,missing) => {
      const result=h ? statusLabels[h.status] || h.status : missing;
      const label=slot.replace(/^(\d{4}-\d{2}-\d{2}):/, '$1  ');
      return '<tr><td>'+escapeHTML(label)+'</td><td>'+(h?escapeHTML(date(h.startedAt)):'—')+
        '</td><td><span class="run-state" data-status="'+escapeHTML(h?.status || 'unknown')+'">'+escapeHTML(result)+'</span></td></tr>';
    };
    return `<details class="wake-pairs"><summary>${AieyesI18n.t("计划与实际运行")}</summary>${runLineHTML(r.deployment,s,history[0])}<table><thead><tr><th>${AieyesI18n.t("目标时刻")}</th><th>${AieyesI18n.t("实际启动")}</th><th>${AieyesI18n.t("结果")}</th></tr></thead><tbody>`+
      plan.map(p=>row(p.key,p.run,p.stamp>Date.now()?AieyesI18n.t("尚未到时"):AieyesI18n.t("暂无记录"))).join('')+
      history.filter(h=>!plan.some(p=>p.run===h)).map(h=>row(h.manual?AieyesI18n.t("手动"):h.scheduledSlot||AieyesI18n.t("未匹配"),h)).join('')+'</tbody></table></details>';
  }
  function overlapHTML(times,zone) {
    if (times.length<2) return '';
    const list=slots(times,zone),today=targetClock(zone).date;
    const active=list.filter(p=>p.key.startsWith(today+':'));
    if (!active.length) return '';
    const duration=300*60000, first=active[0].stamp, span=active.at(-1).stamp+duration-first;
    const intervals=active.map(p=>{
      const end=targetClock(zone,p.stamp+duration).minutes;
      const hhmm=[Math.floor(end/60),end%60].map(n=>String(n).padStart(2,'0')).join(':');
      return '<div class="wake-interval"><b>'+p.time+' → '+hhmm+'</b><div><i style="left:'+100*(p.stamp-first)/span+'%;width:'+100*duration/span+'%"></i></div></div>';
    });
    const overlap=list.flatMap((p,i)=>{
      const next=list[i+1];
      if (!next || !p.key.startsWith(today+':')) return [];
      const minutes=300-(next.stamp-p.stamp)/60000;
      return minutes>0 ? [`<strong>${AieyesI18n.t("{0} → {1} · 重叠 {2} 分钟",p.time,next.time,minutes)}</strong>`] : [];
    });
    return `<div class="between"><b>${AieyesI18n.t("约 5 小时参考窗口")}</b><span>`+(zone?escapeHTML(zone):AieyesI18n.t("暂按本机时间估算"))+'</span></div>'+intervals.join('')+overlap.join('');
  }
  function html() {return `<div class="wake-toolbar"><div class="actions"><button id="wake-add" class="tinted">${AieyesI18n.t("{0} 新建任务", uiIcon('plus'))}</button><button id="wake-now" aria-expanded="${Boolean(quick)}" ${quick?.running ? 'disabled' : ''}>${AieyesI18n.t("立即唤醒")}</button><button id="wake-refresh" ${loading ? 'disabled' : ''}>${AieyesI18n.t("刷新列表")}</button>${helpHTML(AieyesI18n.t("执行规则"), AieyesI18n.t("保存草稿后需部署，修改后需更新部署。退出 Aieyes 后任务继续运行；本机 macOS / Windows 需保持用户登录。休眠、离线或错过时刻不补发。模型请求可能消耗额度。"))}</div>${error ? `<div class="error" role="alert">${escapeHTML(AieyesI18n.message(error))}</div>` : ''}</div>${quickHTML()}${records === null ? `<p>${AieyesI18n.t("正在读取…")}</p>` : !records.length ? emptyHTML() : (`<details class="card" id="wake-day"><summary>${AieyesI18n.t("今日唤醒日程 · 本机时间")}</summary><div></div></details>`+taskList())}`;}
  function emptyHTML() {
    return `<div class="card wake-empty">${AieyesUI.emptyStateHTML({ icon: 'wakeups', title: AieyesI18n.t("让 5 小时额度窗口提前开始计时"), message: AieyesI18n.t("在你开始工作前，按设定时刻向所选账户发一条很短的请求。窗口提前开始，也就提前重置。"), action: `<button type="button" class="primary" data-wake-empty-add>${AieyesI18n.t("新建任务")}</button>` })}</div>`;
  }
  // Wake times are wall-clock times on the target machine, so "now" on the timeline uses its time zone.
  function targetClock(zone, stamp = Date.now()) {
    // Runners report offsets such as "CST +0800" or "+08:00 +08:00". Also accept IANA zones.
    const offset = /([+-])(\d{2}):?(\d{2})$/.exec(zone ?? '');
    if (offset) {
      const delta = (Number(offset[2]) * 60 + Number(offset[3])) * (offset[1] === '-' ? -1 : 1);
      stamp += delta * 60000;
      zone = 'UTC';
    }
    try {
      const format = new Intl.DateTimeFormat('en-US', { timeZone: zone || undefined, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const parts = Object.fromEntries(format.formatToParts(stamp).map(p => [p.type, p.value]));
      return { date: [parts.year, parts.month, parts.day].join('-'), minutes: Number(parts.hour) * 60 + Number(parts.minute) };
    } catch {const now = new Date();return { date: null, minutes: now.getHours() * 60 + now.getMinutes() };}
  }
  const FIVE_HOURS = 300,DAY = 1440;
  function timelineHTML(t, s, deployment) {
    const points = (t.times ?? []).map((text) => {const m = /^(\d{1,2}):(\d{2})$/.exec(text);return m ? { text, minutes: Number(m[1]) * 60 + Number(m[2]) } : null;}).filter((p) => p && p.minutes < DAY).sort((a, b) => a.minutes - b.minutes);
    if (!points.length) return '';
    const zone = s?.timezone || deployment?.timezone, stamp = Date.now();
    const {date, minutes: now} = targetClock(zone, stamp), local = targetClock(undefined, stamp);
    const zoneBadge = zone && date && (date !== local.date || now !== local.minutes)
      ? `<span class="wake-zone-badge">${escapeHTML(AieyesI18n.t("目标时区：{0}", zone))}</span>` : '';
    const pct = m => (m / DAY * 100).toFixed(3) + '%';
    // The occurrence identifies the scheduled minute even when the job starts late.
    // Manual runs and older runners without this evidence cannot confirm a scheduled run.
    const completed = new Set((s?.history ?? []).filter(run => run.status === 'success' && run.scheduledSlot).map(run => run.scheduledSlot));
    const windows = points.flatMap((p) => {const end = p.minutes + FIVE_HOURS;return end <= DAY ? [[p.minutes, FIVE_HOURS]] : [[p.minutes, DAY - p.minutes], [0, end - DAY]];}).map(([start, width]) => `<span class="wake-window" style="left:${pct(start)};width:${pct(width)}"></span>`).join('');
    const dots = points.map((p) => `<span class="wake-point${p.minutes <= now ? ' past' : ''}${p.minutes <= now && completed.has(date + ':' + p.text.padStart(5, '0')) ? ' done' : ''}" style="left:${pct(p.minutes)}" title="${escapeHTML(p.text)}"></span>`).join('');
    // Use the clamped label position, not the dot: times near midnight share the same gutter.
    const lanes = [];
    const labels = points.map(p => {
      const x = Math.min(97, Math.max(3, p.minutes / DAY * 100));
      let lane = lanes.findIndex(last => x - last >= 7);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = x;
      return `<span class="wake-point-label" style="left:${x.toFixed(3)}%;--wake-lane:${lane}">${escapeHTML(p.text)}</span>`;
    }).join('');
    const ticks = ['0:00', '6:00', '12:00', '18:00', '24:00'].map((text, i) => `<span class="wake-tick" style="left:${i * 25}%">${text}</span>`).join('');
    return `<div class="wake-timeline" style="--wake-extra-lanes:${lanes.length - 1}" role="img" title="${AieyesI18n.t("浅色段为唤醒后约 5 小时的额度窗口，竖线为现在")}" aria-label="${escapeHTML(AieyesI18n.t("24 小时时间轴：唤醒 {0}", points.map((p) => p.text).join('、')))}"><div class="wake-track"></div>${windows}${dots}<span class="wake-now" style="left:${pct(now)}" title="${AieyesI18n.t("现在")}"></span>${labels}${ticks}</div>${zoneBadge}`;
  }
  function clock(seconds) {
    const at = new Date(seconds * 1000);
    return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString(AieyesI18n.locale, { hour: '2-digit', minute: '2-digit', ...AieyesI18n.clock }) : date(seconds);
  }
  const FAILED = ['failed', 'timeout', 'interrupted'];
  function badge(d, s, last) {
    const [text, tone] = !d ? [AieyesI18n.t("未部署"), 'neutral'] : d.state === 'settings-pending' ? [AieyesI18n.t("部署待同步"), 'warn'] : d.state === 'pending-removal' ? [AieyesI18n.t("待移除"), 'warn'] : d.state === 'deployment-unconfirmed' ? [AieyesI18n.t("部署待确认"), 'warn'] : !d.enabled ? [AieyesI18n.t("已停用"), 'neutral'] : s?.installed === false ? [AieyesI18n.t("系统任务缺失"), 'danger'] : FAILED.includes(last?.status) ? [AieyesI18n.t("运行失败"), 'danger'] : [AieyesI18n.t("已部署"), 'ok'];
    return `<span class="wake-badge" data-tone="${tone}">${text}</span>`;
  }
  function runLineHTML(d, s, last) {
    if (!s && !last) return '';
    const parts = [];
    if (last) {
      const result = last.status === 'success' ? `<b class="wake-result" data-tone="ok">${AieyesI18n.t("✓ 成功")}</b>` : last.status === 'running' ? `<b class="wake-result">${AieyesI18n.t("运行中")}</b>` : `<b class="wake-result" data-tone="${FAILED.includes(last.status) ? 'danger' : 'warn'}">${escapeHTML(AieyesI18n.t("✗ {0}", AieyesI18n.message(last.message || statusLabels[last.status] || last.status)))}</b>`;
      parts.push(`${AieyesI18n.t("上次运行 {0}", clock(last.startedAt))} ${result}`);
    }
    if (s) {
      const remaining = s.nextRunAt ? s.nextRunAt - Date.now() / 1000 : 0;
      parts.unshift(!d?.enabled ? AieyesI18n.t("已暂停") : s.nextRunAt ? remaining > 0 ? AieyesI18n.t("下次 {0}（{1}后）", AieyesI18n.t("{0} · 本机时间", clock(s.nextRunAt)), uptimeText(Math.max(60, remaining))) : AieyesI18n.t("下次 ") + clock(s.nextRunAt) : AieyesI18n.t("下次执行待确认"));
    }
    return `<p class="tiny wake-run">${parts.join(' · ')}</p>`;
  }
  function accountProfiles(a) {
    return window.AieyesAgentSettings?.profiles
      ? window.AieyesAgentSettings.profiles(a)
      : [...new Set([a.quotaProfileId, ...(a.connections ?? []).map((c) => c.profileId)].filter(Boolean))];
  }
  function taskIdentity(t) {
    const sources = state.settings?.sources ?? [], accounts = state.settings?.accounts ?? [];
    const source = sources.find((s) => s.id === t.sourceId);
    const profile = (t.codexProfileId || '').trim();
    let account = null;
    if (profile) {
      account = accounts.find((a) => (!source || AieyesUI.sameAgent(a.provider, source.provider)) && accountProfiles(a).includes(profile));
    } else if (source?.accountId) {
      account = accounts.find((a) => a.id === source.accountId && AieyesUI.sameAgent(a.provider, source.provider));
    } else if (source) {
      account = accounts.find((a) => AieyesUI.sameAgent(a.provider, source.provider) && (a.connections ?? []).some((c) => c.sourceId === source.id));
    }
    const provider = source?.provider || account?.provider || '';
    const agentName = provider ? (providers[provider] ?? provider) : '';
    const accountName = account ? ((account.name || '').trim() || account.id) : '';
    return { provider, agentName, accountName, accountId: account?.id, source };
  }
  function wakeItem(r) {
    const task = r.deployment?.task ?? r.task;
    const {provider,agentName,accountName,accountId,source} = taskIdentity(task);
    const d = r.deployment;
    const machine = d?.machineId || d?.target || (source && source.machineBinding !== 'unbound' ? source.hostId || 'local' : task.sourceId);
    const host = state.settings?.hosts?.find(h=>h.id===machine);
    const labels = {
      agent: agentName || AieyesI18n.t("未知"),
      account: accountName || task.codexProfileId || task.sourceId,
      machine: machine==='local' ? AieyesI18n.t("本机") : host?.name || host?.target || d?.target || source?.lastMachineName || machine,
      model: task.model || AieyesI18n.t("未选择模型"),
      deployment: d ? AieyesI18n.t("已部署") : AieyesI18n.t("未部署")
    };
    return {r,task,labels,agent:provider || '?',account:provider+':'+(accountId || task.codexProfileId || task.sourceId),
      machine,model:task.model || '?',deployment:d?'deployed':'draft'};
  }
  function wakeOwner({agent,labels}) {
    return `<div class="wake-task-identity"><span class="wake-tag agent">${agent==='?'?'':providerMark(agent)}${escapeHTML(labels.agent)}</span><span class="wake-tag account">${escapeHTML(labels.account)}</span></div>`;
  }
  function wakeMachine({r,machine,labels}) {
    return `<span class="wake-tag machine" title="${escapeHTML(r.deployment?.target || labels.machine)}">${uiIcon(machine==='local'?'computer':'hosts')}${escapeHTML(labels.machine)}</span>`;
  }
  function wakeTarget(item) {
    const {task,labels} = item;
    return `<div class="wake-target">${wakeMachine(item)}<span class="wake-tag model" title="${escapeHTML(task.effort || AieyesI18n.t("默认推理强度"))}">${escapeHTML(labels.model)}</span></div>`;
  }
  function wakeTags(item) { return `<div class="wake-tags">${wakeOwner(item)}${wakeTarget(item)}</div>`; }
  function wakeDescription(r) {
    const {agent,account,model} = wakeItem(r).labels;
    return [agent,account,model].join(' · ');
  }
  const filters = new Map();
  function taskList() {
    const items = records.map(r=>wakeItem(r));
    const titles = {agent:AieyesI18n.t("全部 Agent"),account:AieyesI18n.t("全部账户"),machine:AieyesI18n.t("全部 {0}",AieyesI18n.t("机器")),
      model:AieyesI18n.t("全部模型"),deployment:AieyesI18n.t("全部 {0}",AieyesI18n.t("定时唤醒任务"))};
    const fields = Object.entries(titles).map(([key,title])=>{
      const choices = new Map(items.map(item=>[item[key],item.labels[key]]));
      if (!choices.has(filters.get(key))) filters.delete(key);
      const selected = filters.get(key) || '';
      return `<select data-wake-filter="${key}" aria-label="${escapeHTML(title)}">${option('',title,selected)}${[...choices].sort((a,b)=>a[1].localeCompare(b[1])).map(([k,v])=>option(k,v,selected)).join('')}</select>`;
    });
    const matches = items.filter(item=>[...filters].every(([k,v])=>item[k]===v));
    return `<div class="wake-filters">${fields.join('')}<span>${matches.length} / ${items.length}</span>
      ${filters.size ? `<button id="wake-clear">${AieyesI18n.t("清除筛选")}</button>` : ''}</div>
      ${matches.length ? matches.map(item=>taskHTML(item.r)).join('') : AieyesI18n.t("没有匹配项")}`;
  }
  function taskHTML(r) {
    const t = r.task,d = r.deployment,s = statuses[t.id],last = s?.history?.[0],errors = taskErrors.get(t.id) ?? new Map();
    return `<div class="card wake-task" data-wake-row="${escapeHTML(t.id)}"><div class="between">${wakeTags(wakeItem(r))}${badge(d, s, last)}</div>${d?.changed ? `<p class="tiny">${AieyesI18n.t("更新部署以应用草稿修改")}</p>` : ''}${timelineHTML(d?.task ?? t, s, d)}${matchedRuns(r,s)}${statusRequests.has(t.id) ? `<p class="tiny muted" role="status">${AieyesI18n.t("正在读取运行状态…")}</p>` : ''}${statusErrors[t.id] ? `<div class="error">${AieyesI18n.t("状态读取失败：{0} ", escapeHTML(statusErrors[t.id]))}<button data-wake-status-retry="${escapeHTML(t.id)}">${AieyesI18n.t("重试读取")}</button></div>` : ''}${[...errors].map(([kind, message]) => `<div class="error" role="alert">${escapeHTML(AieyesI18n.message(message))} <button data-wake-action="${escapeHTML(kind)}" data-wake-id="${escapeHTML(t.id)}" ${busyTasks.has(t.id) ? 'disabled' : ''}>${AieyesI18n.t("重试")}</button></div>`).join('')}<div class="actions">${taskActions(r)}</div></div>`;
  }
  function needsDeploy(r) {return !r.deployment || ['deployment-unconfirmed', 'settings-pending'].includes(r.deployment.state) || statuses[r.task.id]?.installed === false;}
  function taskActions(r) {const id = escapeHTML(r.task.id),d = r.deployment;const button = (kind, label, level = '') => `<button ${level ? `class="${level}"` : ''} ${kind === 'run' ? AieyesI18n.t("title=\"立即调用模型，可能消耗订阅额度\"") : ''} data-wake-action="${kind}" data-wake-id="${id}" ${busyTasks.has(r.task.id) ? 'disabled' : ''}>${label}</button>`;return button('edit', AieyesI18n.t("编辑")) + button(d?.state === 'settings-pending' ? 'sync' : needsDeploy(r) || d?.changed ? 'deploy' : 'status', !d ? AieyesI18n.t("部署") : d.state === 'settings-pending' ? AieyesI18n.t("同步部署") : needsDeploy(r) ? AieyesI18n.t("重新部署") : d.changed ? AieyesI18n.t("更新部署") : AieyesI18n.t("查看运行结果"), 'tinted') + `<details class="wake-more" data-menu><summary>${AieyesI18n.t("更多操作")}</summary><div class="wake-more-menu">` + (d ? (!needsDeploy(r) ? button(d.enabled ? 'disable' : 'enable', d.enabled ? AieyesI18n.t("停用") : AieyesI18n.t("启用")) + button('run', AieyesI18n.t("立即运行")) : '') + button('remove', AieyesI18n.t("移除自动任务"), 'danger') : button('delete', AieyesI18n.t("删除草稿"), 'danger')) + '</div></details>';}
  async function action(id, kind) {
    if (busyTasks.has(id)) return false;busyTasks.add(id);statusRevisions.set(id, (statusRevisions.get(id) ?? 0) + 1);drawTask(id);
    try {
      const result = await api(kind === 'sync' ? 'accounts.deployments.sync' : 'wakeups.' + kind, kind === 'sync' ? { taskId: id } : { id });
      if (kind === 'sync' && result.failedTasks?.length) throw new Error(result.failedTasks.map((t) => t.error).join('；'));
      taskErrors.get(id)?.delete(kind);
      if (kind === 'status') {statuses[id] = result;delete statusErrors[id];historyDialog(id, result);}
      if (!['status', 'run', 'history'].includes(kind)) delete statuses[id];
      if (kind === 'run') {notify(AieyesI18n.t("已启动一次唤醒，正在跟进运行结果"));followRun(id, Date.now() / 1000);}
      if (!['status', 'run', 'history'].includes(kind)) await refresh({ withStatuses: false });
      if (kind !== 'status' && !['delete', 'remove'].includes(kind) && records?.some((r) => r.task.id === id && r.deployment)) void readStatus(id);
      return true;
    } catch (e) {if (!taskErrors.has(id)) taskErrors.set(id, new Map());taskErrors.get(id).set(kind, e.message ?? String(e));await refresh({ withStatuses: false });return false;} finally
    {busyTasks.delete(id);drawTask(id);}
  }
  function historyDialog(id, s) {if (state.estimateBusy) {notify(AieyesI18n.t("后台采样操作进行中，运行状态已在任务列表更新"));return;}quotaDialog(AieyesI18n.t("运行记录"), `<p>${AieyesI18n.t("{0} · 下次 {1}", escapeHTML(s.timezone), date(s.nextRunAt))}</p>${(s.history ?? []).map((h) => `<div class="list-row"><span>${date(h.startedAt)}</span><span>${escapeHTML(AieyesI18n.message(h.message || statusLabels[h.status] || h.status))}</span><span>${escapeHTML(h.model)} / ${escapeHTML(h.effort || AieyesI18n.t("默认"))}</span></div>`).join('') || `<p>${AieyesI18n.t("还没有运行记录。")}</p>`}`);}
  async function edit(existing) {
    const editorRevision = ++editorGeneration;
    let targets;try {targets = await api('accounts.targets', { includeUnavailable: true });} catch (error) {notify(String(error.message ?? error), 'error');return;}
    if (editorRevision !== editorGeneration) return;
    const task = structuredClone(existing ?? { id: '', name: AieyesI18n.t("订阅唤醒"), sourceId: '', times: ['08:00'], model: '', effort: 'low', prompt: 'Hi. Reply only OK. Do not use any tools.', binary: '' });
    const sources = state.settings.sources.filter((s) => targets.some((t) => t.sourceId === s.id && window.AieyesContract.wakeupProviders.includes(t.provider)) || existing?.sourceId === s.id);
    if (!sources.length) {notify(AieyesI18n.t("请先连接订阅账户与运行机器"), 'error');return;}
    if (!task.sourceId) task.sourceId = sources[0].id;
    const deployed = records?.find((r) => r.task.id === task.id)?.deployment;
    const values = (f) => ({ ...task, sourceId: deployed ? task.sourceId : f.get('sourceId'), codexProfileId: deployed ? task.codexProfileId : f.get('codexProfileId') || null, times: f.get('times').split(/[,，、\s]+/).filter(Boolean), model: f.get('model').trim(), effort: f.get('effort'), prompt: f.get('prompt'), binary: f.get('binary').trim() });
    function draftReason(f) {
      const value = values(f), bytes = text => new TextEncoder().encode(text).length;
      if (!deployed) {
        const target = targets.find(r => r.accountKey === $('#wake-account').value && r.sourceId === value.sourceId && !r.nativeConnectionId && (r.profileId ?? null) === value.codexProfileId);
        // A paused machine can still accept a draft. Only a live run requires canWake.
        if (!(target?.canDraft ?? target?.canWake)) return target?.draftReason ? AieyesI18n.message(target.draftReason) : t("此账户与所选目录尚未关联，请检查账户和执行档案");
      }
      if (!value.times.length || value.times.length > 24) return t("每天需要 1–24 个固定时刻");
      if (!value.model || bytes(value.model) > 200 || /^-|\s/.test(value.model)) return t("请选择或填写模型 ID");
      if (!value.prompt.trim() || bytes(value.prompt) > 4000) return t("请输入简短提示词（最多 4000 字节）");
      return '';
    }
    showEditor(existing ? AieyesI18n.t("编辑唤醒任务") : AieyesI18n.t("新建唤醒任务"), `<div class="wake-section"><div class="wake-section${deployed ? ' wake-locked-target' : ''}">${existing ? '' : `<h3>${AieyesI18n.t("1 · 执行对象")}</h3>`}<div class="form-row"><label for="wake-agent">Agent</label><select id="wake-agent"></select></div><div class="form-row"><label for="wake-account">${AieyesI18n.t("账户")}</label><select id="wake-account"></select></div><div class="form-row"><label for="wake-source">${AieyesI18n.t("运行位置")}</label><select name="sourceId" id="wake-source">${sources.map((s) => option(s.id, `${AieyesUI.sourceDisplayName(s)} · ${s.hostId ? state.settings.hosts.find((h) => h.id === s.hostId)?.name ?? s.hostId : AieyesI18n.t("本机")}`, task.sourceId)).join('')}</select></div><p id="wake-deployed-note" class="tiny muted wake-field-note" hidden></p><div id="wake-profile"></div></div><div class="wake-target-meta"><p id="wake-target-reason" class="tiny muted" role="status"></p><div class="actions" id="wake-codex-actions" hidden><button type="button" id="wake-reconcile">${AieyesI18n.t("检查并关联")}</button><button type="button" id="wake-manage-account">${AieyesI18n.t("完成账户关联 / 登录")}</button></div></div></div>${existing ? '' : `<h3>${AieyesI18n.t("2 · 时刻与模型")}</h3>`}<fieldset class="wake-times"><legend class="sr-only">${AieyesI18n.t("每天固定时刻 · 目标机器时区")}</legend><div class="wake-times-head"><span class="wake-times-title">${AieyesI18n.t("每天固定时刻 · 目标机器时区")}</span><button type="button" id="wake-add-time">${AieyesI18n.t("添加时刻")}</button></div><input type="hidden" id="field-times" name="times" value="${escapeHTML(task.times.join(','))}"><div id="wake-time-rows"></div><div class="wake-suggestion" role="status"><span id="wake-suggestion" class="tiny muted"></span><button type="button" id="wake-apply-suggestion" hidden>${AieyesI18n.t("采用")}</button></div><p id="wake-time-zone" class="muted tiny">${AieyesI18n.t("读取模型后显示目标时区及本机时间")}</p></fieldset><div class="wake-section"><div class="form-row wake-model-row"><label for="wake-model">${AieyesI18n.t("模型")}</label><div class="wake-model-field"><input name="model" id="wake-model" list="wake-models" placeholder="${AieyesI18n.t("点击「读取可用模型」或手动输入")}" value="${escapeHTML(task.model)}" required><datalist id="wake-models"></datalist><button id="wake-probe" type="button">${AieyesI18n.t("读取可用模型")}</button></div></div><div class="wake-model-chips wake-field-note" id="wake-model-chips"></div><p class="tiny muted wake-field-note" id="wake-capability">${task.model ? '' : AieyesI18n.t("请先点击「读取可用模型」或填写模型 ID")}</p><div class="form-row"><label for="wake-effort">${AieyesI18n.t("推理强度")}</label><select name="effort" id="wake-effort">${['', ...(task.effort === 'none' ? ['none'] : []), 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((e) => option(e, e || AieyesI18n.t("模型默认"), task.effort)).join('')}</select></div><div class="form-row wake-prompt-row"><label for="wake-prompt">${AieyesI18n.t("提示词")}</label><textarea id="wake-prompt" name="prompt" rows="3" maxlength="4000">${escapeHTML(task.prompt)}</textarea></div><p class="tiny muted wake-field-note">${AieyesI18n.t("模型请求可能消耗订阅额度，实际消耗取决于模型和提示词。")}</p></div><details class="settings-details wake-advanced"><summary>${AieyesI18n.t("执行选项")}</summary>${field('binary', AieyesI18n.t("CLI 路径（留空使用数据源配置）"), task.binary)}</details>`, async f => {
      await api('wakeups.save', {task: values(f)});await refresh();
    }, 'wakeup', f => !draftReason(f));
    const formElement = $('#editor-form'), modelInput = $('#wake-model');
    if (!modelInput) return;
    const updateRequired = formElement.oninput;
    // Keep the shared editor's validation and saving guard, also after programmatic changes.
    function updateDraft() {
      if (!modelInput.isConnected || modelInput.disabled) return;
      updateRequired();
      const reason = $('#editor-submit-reason');
      if (reason && reason.hidden && formElement.querySelector('button[type=submit]').disabled) {
        reason.textContent = draftReason(new FormData(formElement));reason.hidden = !reason.textContent;
      }
    }
    formElement.oninput = updateDraft;
    $('#editor-form button[type=submit]').textContent = AieyesI18n.t("保存草稿");
    if (deployed) {$('#wake-source').disabled = true;const note = $('#wake-deployed-note');note.textContent = AieyesI18n.t("🔒 已部署任务不可修改目标，更换前请先移除旧部署");note.hidden = false;}
    let targetZone = deployed?.timezone;const updateLocalTimes = () => {
      const preview=$('#wake-overlap');
      if (preview) preview.innerHTML=overlapHTML(times,targetZone);
      document.querySelectorAll('[data-local-time]').forEach((el) => el.textContent = targetZone ? AieyesUI.targetTimeLocal(times[Number(el.dataset.localTime)], targetZone) : '');};
    let times = [...task.times];
    // Only an untouched default of a new task is replaced by a suggestion; otherwise it is added.
    let timesEdited = Boolean(existing),suggestion = null,suggestionRevision = 0;
    // Adding or removing a time keeps keyboard focus in the list instead of dropping it to <body>.
    function drawTimes(focus) {
      const root = $('#wake-time-rows');
      root.innerHTML = times.map((time, i) => {
        const [hour, minute] = time.split(':');
        const choices = (count, selected) => Array.from({ length: count }, (_, value) => {const text = String(value).padStart(2, '0');return option(text, text, selected);}).join('');
        return `<div class="wake-time-row"><div class="wake-time-picker" role="group" aria-label="${escapeHTML(AieyesI18n.t("目标时间 {0}", i + 1))}"><select data-wake-time="${i}" data-time-part="hour" aria-label="${escapeHTML(AieyesI18n.t("目标时间 {0}：小时", i + 1))}">${choices(24, hour)}</select><span aria-hidden="true">:</span><select data-wake-time="${i}" data-time-part="minute" aria-label="${escapeHTML(AieyesI18n.t("目标时间 {0}：分钟", i + 1))}">${choices(60, minute)}</select></div><span data-local-time="${i}" class="muted tiny"></span><button type="button" data-remove-time="${i}" aria-label="${escapeHTML(AieyesI18n.t("移除时刻 {0}", time))}">${AieyesI18n.t("移除")}</button></div>`;
      }).join('');
      root.insertAdjacentHTML('beforeend','<div id="wake-overlap" aria-live="polite"></div>');
      root.querySelectorAll('[data-wake-time]').forEach((input) => input.onchange = () => {
        const index = Number(input.dataset.wakeTime),row = input.closest('.wake-time-row');
        times[index] = row.querySelector('[data-time-part="hour"]').value + ':' + row.querySelector('[data-time-part="minute"]').value;timesEdited = true;
        $('#field-times').value = times.join(',');
        row.querySelector('[data-remove-time]').setAttribute('aria-label', AieyesI18n.t("移除时刻 {0}", times[index]));
        updateLocalTimes();
      });
      root.querySelectorAll('[data-remove-time]').forEach((b) => b.onclick = () => {const i = Number(b.dataset.removeTime);times.splice(i, 1);timesEdited = true;$('#field-times').value = times.join(',');drawTimes(times.length ? `[data-remove-time="${Math.min(i, times.length - 1)}"]` : '#wake-add-time');});
      updateLocalTimes();
      updateDraft();
      window.AieyesSingleSelect?.mountAll(root);
      if (focus) {const field = $(focus);(window.AieyesSingleSelect?.visible(field) ?? field)?.focus();}
    }
    const reasons = { wakeupIdentity: "唤醒记录缺少会话身份，无法排除自动用量，暂不推荐", days: "数据不足：最近 30 个完整自然日只有 {0} 个活跃日", timezone: "无法确定目标机器时区，暂不推荐", wakeupRuns: "无法读取目标机器的唤醒记录，暂不推荐" };
    async function loadSuggestion() {
      const revision = ++suggestionRevision,label = $('#wake-suggestion'),apply = $('#wake-apply-suggestion');suggestion = null;apply.hidden = true;
      const sourceId = $('#wake-source')?.value || task.sourceId,profile = $('#wake-profile select')?.value || task.codexProfileId || null;
      if (!sourceId) {label.textContent = '';return;}
      label.textContent = AieyesI18n.t("正在根据最近 30 天用量计算推荐时间…");
      try {
        const value = await api('wakeups.suggest', { sourceId, codexProfileId: profile });
        if (revision !== suggestionRevision || !modelInput.isConnected || !$('#editor').open) return;
        const source = state.settings.sources.find((s) => s.id === sourceId);
        const shared = source?.codexHomeId ? AieyesI18n.t("；共享 Codex 来源不按账户档案拆分") : source?.agyHomeId ? AieyesI18n.t("；共享 Antigravity 来源不按账户档案拆分") : '';
        if (value.insufficient) {label.textContent = AieyesI18n.t(reasons[value.reason] ?? "暂无推荐", value.days ?? 0);return;}
        suggestion = value.suggested;apply.hidden = false;
        label.textContent = AieyesI18n.t("你通常 {0} 开始使用，建议 {1} 唤醒，5h 窗口约 {2} 重置（{3} 时区，{4} 个活跃日，按所选来源整体统计{5}）", value.typicalStart, value.suggested, value.resetAt, value.timezone, value.days, shared);
      } catch (error) {if (revision === suggestionRevision) label.textContent = AieyesI18n.message(error.message ?? String(error));}
    }
    $('#wake-apply-suggestion').onclick = () => {
      if (!suggestion || times.includes(suggestion)) return;
      if (!timesEdited && times.length === 1 && times[0] === '08:00') times[0] = suggestion;else times.push(suggestion);
      timesEdited = true;$('#field-times').value = times.join(',');drawTimes();
    };
    drawTimes();$('#wake-add-time').onclick = () => {timesEdited = true;times.push('08:00');$('#field-times').value = times.join(',');drawTimes(`[data-wake-time="${times.length - 1}"][data-time-part="hour"]`);};
    let models = [],capabilityRevision = 0;
    const updateEffort = () => {const m = models.find((m) => m.id === $('#wake-model').value);if (!m) return;const value = $('#wake-effort').value,efforts = m.efforts ?? [];$('#wake-effort').innerHTML = ['', ...efforts].map((e) => option(e, e || AieyesI18n.t("模型默认"), efforts.includes(value) ? value : efforts.includes('low') ? 'low' : '')).join('');};
    const chips = $('#wake-model-chips');
    function highlightModel() {
      for (const button of chips.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.wakeModel === modelInput.value.trim()));
    }
    modelInput.oninput = highlightModel;
    modelInput.onchange = updateEffort;
    chips.onclick = event => {
      const button = event.target.closest('[data-wake-model]');
      if (!button || button.disabled) return;
      modelInput.value = button.dataset.wakeModel;
      modelInput.dispatchEvent(new Event('input', {bubbles: true}));updateEffort();
    };
    let accountSelection = targets.find((t) => t.sourceId === task.sourceId && (t.profileId ?? null) === (task.codexProfileId ?? null))?.accountKey ?? targets[0]?.accountKey ?? '';
    let providerSelection = AieyesUI.agentProvider(state.settings.sources.find(s => s.id === task.sourceId)?.provider ?? targets.find(t => t.accountKey === accountSelection)?.provider ?? window.AieyesContract.wakeupProviders[0]);
    const clearCapabilities = () => {capabilityRevision++;models = [];chips.replaceChildren();targetZone = null;$('#wake-models').innerHTML = '';$('#wake-model').value = '';$('#wake-capability').textContent = AieyesI18n.t("选择已更改，请重新读取执行能力。");$('#wake-time-zone').textContent = AieyesI18n.t("目标时区待读取");updateLocalTimes();updateDraft();};
    const profilePicker = () => {
      const chosen = $('#wake-profile select')?.value ?? task.codexProfileId ?? '';
      const rows = targets.filter((t) => t.accountKey === accountSelection && t.sourceId === $('#wake-source').value && t.profileId);
      const source = state.settings.sources.find((s) => s.id === $('#wake-source').value);
      const home = source?.codexHomeId || source?.agyHomeId;
      $('#wake-profile').innerHTML = home ? `<div class="form-row"><label for="wake-profile-select">${AieyesI18n.t("执行档案")}</label><select id="wake-profile-select" name="codexProfileId" ${deployed ? 'disabled' : ''}><option value="">${AieyesI18n.t("请选择已关联的账户档案")}</option>${rows.map((t) => option(t.profileId, t.accountName, rows.some((t) => t.profileId === chosen) ? chosen : rows.length === 1 ? rows[0].profileId : '')).join('')}</select></div>` : '';
      window.AieyesSingleSelect?.mountAll($('#wake-profile'));
      $('#wake-profile select')?.addEventListener('change', () => {task.codexProfileId = $('#wake-profile select').value || null;clearCapabilities();});
      const target = targets.find((t) => t.accountKey === accountSelection && t.sourceId === $('#wake-source').value);
      $('#wake-target-reason').textContent = AieyesI18n.message(target?.draftReason || target?.reason || (target?.current ? AieyesI18n.t("当前已登录；执行时检查 CLI 与账户凭据。") : AieyesI18n.t("执行时检查 CLI 与账户凭据。")));
      const isManaged = ['codex', 'antigravity'].includes(target?.provider);
      $('#wake-codex-actions').hidden = !isManaged;
      $('#wake-reconcile').hidden = !isManaged;
      $('#wake-manage-account').hidden = !isManaged;
      updateDraft();
    };
    const populate = () => {
      if (editorRevision !== editorGeneration || formElement !== $('#editor-form') || !$('#editor').open) return;
      $('#wake-agent').innerHTML = window.AieyesContract.wakeupProviders.map(p => option(p, providers[p] ?? p, providerSelection)).join('');$('#wake-agent').disabled = Boolean(deployed);
      const accounts = [...new Map(targets.filter((t) => AieyesUI.sameAgent(t.provider,providerSelection) && window.AieyesContract.wakeupProviders.includes(t.provider)).map((t) => [t.accountKey, t])).values()];
      if (!accounts.some((t) => t.accountKey === accountSelection) && !deployed) accountSelection = accounts[0]?.accountKey ?? '';
      $('#wake-account').innerHTML = accounts.length ? accounts.map((t) => option(t.accountKey, t.accountName, accountSelection)).join('') : option('',AieyesI18n.t("请选择账户"),'');$('#wake-account').disabled = Boolean(deployed) || !accounts.length;
      const current = $('#wake-source').value || task.sourceId,rows = [...new Map(targets.filter((t) => t.accountKey === accountSelection).map((t) => [t.sourceId, t])).values()];
      $('#wake-source').innerHTML = rows.map((t) => option(t.sourceId, AieyesUI.machineLabel(t) + ' · ' + AieyesUI.shortPath(t.path), current)).join('');
      if (deployed && !rows.some((t) => t.sourceId === task.sourceId)) $('#wake-source').innerHTML = option(task.sourceId, state.settings.sources.find((s) => s.id === task.sourceId)?.name ?? task.sourceId, task.sourceId);
      if (current !== $('#wake-source').value && !deployed) {task.codexProfileId = null;$('#wake-profile').innerHTML = '';clearCapabilities();}
      profilePicker();$('#wake-probe').disabled = !$('#wake-source').value;
    };
    $('#wake-agent').onchange = () => {providerSelection = $('#wake-agent').value;accountSelection = '';task.sourceId = '';task.codexProfileId = null;$('#wake-source').value = '';$('#wake-profile').innerHTML = '';$('#field-binary').value = '';$('#wake-effort').value = '';clearCapabilities();populate();void loadSuggestion();};
    $('#wake-account').onchange = () => {accountSelection = $('#wake-account').value;task.sourceId = '';$('#wake-source').value = '';$('#wake-effort').value = '';task.codexProfileId = null;$('#wake-profile').innerHTML = '';clearCapabilities();populate();void loadSuggestion();};
    $('#wake-source').onchange = () => {task.codexProfileId = null;$('#wake-profile').innerHTML = '';clearCapabilities();profilePicker();void loadSuggestion();};
    $('#field-binary').addEventListener('input', clearCapabilities);
    populate();void loadSuggestion();
    $('#wake-profile').addEventListener('change', () => void loadSuggestion());
    $('#wake-manage-account').onclick = () => window.AieyesAccountTargets.open(accountSelection, async () => {try {const next = await api('accounts.targets', { includeUnavailable: true });if (editorRevision !== editorGeneration || formElement !== $('#editor-form') || !$('#editor').open) return;targets = next;populate();} catch (error) {if (formElement === $('#editor-form')) $('#wake-target-reason').textContent = AieyesI18n.message(error.message ?? String(error));}});
    $('#wake-reconcile').onclick = async () => {
      const button = $('#wake-reconcile'),sourceId = $('#wake-source').value,account = accountSelection;button.disabled = true;
      try {
        const match = targets.find((t) => t.sourceId === sourceId && t.accountKey === account && ['codex', 'antigravity'].includes(t.provider));
        if (!match) return;
        const method = match.provider === 'antigravity' ? 'agyAuth.reconcile' : 'codexAuth.reconcile';
        const result = await api(method, { sourceId, accountId: account.slice(match.provider.length + 1) });
        if (editorRevision !== editorGeneration || formElement !== $('#editor-form')) return;
        window.AieyesAgentSettings.accept(await api('settings.get'));
        targets = await api('accounts.targets', { includeUnavailable: true });populate();
        if (accountSelection === account && $('#wake-source').value === sourceId && result.issues?.length) $('#wake-target-reason').textContent = result.issues.map((i) => AieyesI18n.message(i.message)).join('; ');
      } catch (error) {if (editorRevision === editorGeneration && formElement === $('#editor-form')) $('#wake-target-reason').textContent = AieyesI18n.message(error.message ?? String(error));} finally
      {button.disabled = false;}
    };
    $('#wake-probe').onclick = async () => {
      const button = $('#wake-probe'), revision = ++capabilityRevision, account = accountSelection;
      const current = () => editorRevision === editorGeneration && revision === capabilityRevision && account === accountSelection
        && modelInput.isConnected && !modelInput.disabled && $('#editor').open && formElement === $('#editor-form');
      button.disabled = true;
      try {
        const request = values(new FormData(formElement));
        const info = await api('wakeups.probe', {task: {...request, model: '', effort: ''}});
        if (!current()) return;
        const latest = values(new FormData(formElement));
        if (latest.sourceId !== request.sourceId || latest.codexProfileId !== request.codexProfileId || latest.binary !== request.binary) return;
        models = info.models ?? [];
        const price = m => Number.isFinite(m.referenceCost) ? t("参考成本 ${0}", m.referenceCost) : t("价格未知");
        $('#wake-models').innerHTML = models.map(m => `<option value="${escapeHTML(m.id)}">${escapeHTML(price(m))}</option>`).join('');
        chips.innerHTML = models.map(m => `<button type="button" data-wake-model="${escapeHTML(m.id)}">${m.id === info.recommendedModel ? `<strong>${t("推荐")}</strong> ` : ''}${escapeHTML(m.id)} · ${escapeHTML(price(m))}</button>`).join('');
        if (!modelInput.value && info.recommendedModel && !request.model) modelInput.value = info.recommendedModel;
        const efforts = info.efforts ?? [];
        $('#wake-effort').innerHTML = ['', ...efforts].map(e => option(e, e || t("模型默认"), efforts.includes(latest.effort) ? latest.effort : efforts.includes('low') ? 'low' : '')).join('');
        updateEffort();highlightModel();updateDraft();
        targetZone = info.timezone;updateLocalTimes();
        $('#wake-capability').textContent = [targetZone, info.message && AieyesI18n.message(info.message)].filter(Boolean).join(' · ');
        $('#wake-time-zone').textContent = targetZone ? t("目标时区 {0} · 本机时区 {1}；下次具体执行时间以部署状态为准", targetZone, Intl.DateTimeFormat().resolvedOptions().timeZone) : t("目标时区待读取");
      } catch (e) {
        if (current()) $('#wake-capability').textContent = AieyesI18n.message(e.message ?? String(e));
      } finally {if (button.isConnected && !modelInput.disabled) button.disabled = !$('#wake-source')?.value;}
    };
  }
  function bind() {
    bindQuick();
    const day=$('#wake-day');
    const refilter = () => {
      const open = day?.open;
      draw();
      if (open && $('#wake-day')) $('#wake-day').open=true;
    };
    document.querySelectorAll('[data-wake-filter]').forEach(el=>el.onchange=()=>{
      if (el.value) filters.set(el.dataset.wakeFilter,el.value);
      else filters.delete(el.dataset.wakeFilter);
      refilter();
    });
    if ($('#wake-clear')) $('#wake-clear').onclick=()=>{filters.clear();refilter();};
    if (day) {
      let timer;
      day.ontoggle=()=>{
        clearInterval(timer);
        if (!day.open) return;
        refreshDay(day);
        timer=setInterval(()=>{
          if (!day.isConnected || !day.open) return clearInterval(timer);
          if (!document.hidden) refreshDay(day);
        },60000);
      };
    }
    if (records === null && !loading) void refresh();
    $('#wake-add').onclick = () => edit();$('#wake-refresh').onclick = () => refresh();
    document.querySelectorAll('[data-wake-empty-add]').forEach((b) => b.onclick = () => edit());
    bindActions(document);
  }
  function bindActions(root) {
    root.querySelectorAll('[data-wake-status-retry]').forEach((b) => b.onclick = () => {void readStatus(b.dataset.wakeStatusRetry);});
    root.querySelectorAll('[data-wake-action]').forEach((b) => b.onclick = () => {
      const id = b.dataset.wakeId,kind = b.dataset.wakeAction,r = records.find((r) => r.task.id === id);
      if (kind === 'edit') {edit(r.task);return;}
      if (['remove', 'delete'].includes(kind)) {
        confirmDestructive(kind === 'remove' ? AieyesI18n.t("移除自动任务") : AieyesI18n.t("删除任务草稿"), `<p>${AieyesI18n.t(kind === 'remove' ? "确认移除「{0}」？" : "确认删除「{0}」？", escapeHTML(wakeDescription(r)))}</p><p>${AieyesI18n.t("目标：{0}", escapeHTML(wakeItem(r).labels.machine))}</p><p>${kind === 'remove' ? AieyesI18n.t("后续自动唤醒停止，运行历史保留。") : AieyesI18n.t("仅删除尚未部署的草稿，运行历史保留。")}</p>`, async () => {if (!(await action(id, kind))) throw new Error(taskErrors.get(id)?.get(kind) || AieyesI18n.t("移除失败"));}, kind === 'remove' ? AieyesI18n.t("确认移除") : AieyesI18n.t("删除草稿"));
      } else if (kind === 'run') {
        confirmDestructive(AieyesI18n.t("立即运行任务？"), `<p>${AieyesI18n.t("将立即调用「{0}」的模型，可能消耗订阅额度。", escapeHTML(wakeDescription(r)))}</p><p>${AieyesI18n.t("目标：{0}", escapeHTML(wakeItem(r).labels.machine))}</p>`, async () => {await action(id, kind);}, AieyesI18n.t("确认运行"), { danger: false });
      } else action(id, kind);
    });
  }

  window.AieyesWakeups = { html, bind, get busy() {return busyTasks.size > 0;} };
})();
