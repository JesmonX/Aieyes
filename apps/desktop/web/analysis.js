/* Accessible equivalents and interaction for the usage charts. */
const hiddenTrendModels = new Set();
function modelName(key) {return state.dashboard?.modelDisplayNames?.[key] ?? key;}
function exactUsage(day) {return AieyesI18n.t("{0} Token · {1} USD · 读取命中率 {2}", day.total.toLocaleString(AieyesI18n.locale), day.cost.toFixed(6), pct(cacheRate(day.tokens)));}
function trendUsage(day) {return AieyesI18n.t("{0} Token · {1} USD · 读取命中率 {2}", compact(day.total), day.cost.toFixed(2), pct(cacheRate(day.tokens)));}
// "其他" folds several models, so it takes a neutral instead of a model slot and never repeats a model's color.
const otherModelsColor = 'var(--faint)';
// Annular sectors keep the native chart's gap and small corner radius at every DPI.
function modelRingSVG(slices, total) {
  const style = getComputedStyle(document.documentElement),metric = (name) => Number.parseFloat(style.getPropertyValue('--' + name));
  const size = metric('model-chart-size'),outer = size / 2,inner = outer * metric('model-chart-inner-ratio');
  const gap = metric('model-chart-angular-inset') * Math.PI / 180,rounding = metric('model-chart-corner');
  const point = (radius, angle) => [outer + radius * Math.cos(angle), outer + radius * Math.sin(angle)].map((n) => Number(n.toFixed(4))).join(' ');
  let angle = -Math.PI / 2;
  const paths = slices.flatMap((slice) => {
    const value = state.cost ? slice.cost : slice.total;
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(total) || total <= 0) return [];
    const span = value / total * Math.PI * 2,from = angle,to = angle + span;angle = to;
    let d;
    if (span >= Math.PI * 2 - 1e-6) {
      d = `M ${point(outer, 0)} A ${outer} ${outer} 0 1 1 ${point(outer, Math.PI)} A ${outer} ${outer} 0 1 1 ${point(outer, 0)} Z M ${point(inner, 0)} A ${inner} ${inner} 0 1 0 ${point(inner, Math.PI)} A ${inner} ${inner} 0 1 0 ${point(inner, 0)} Z`;
    } else {
      const inset = Math.min(gap, span / 2) / 2,start = from + inset,end = to - inset;
      const corner = Math.min(rounding, (outer - inner) / 2, (end - start) * inner / 3),oa = corner / outer,ia = corner / inner;
      d = `M ${point(outer, start + oa)} A ${outer} ${outer} 0 ${end - start - 2 * oa > Math.PI ? 1 : 0} 1 ${point(outer, end - oa)} Q ${point(outer, end)} ${point(outer - corner, end)} L ${point(inner + corner, end)} Q ${point(inner, end)} ${point(inner, end - ia)} A ${inner} ${inner} 0 ${end - start - 2 * ia > Math.PI ? 1 : 0} 0 ${point(inner, start + ia)} Q ${point(inner, start)} ${point(inner + corner, start)} L ${point(outer - corner, start)} Q ${point(outer, start)} ${point(outer, start + oa)} Z`;
    }
    return [`<path d="${d}" fill="${slice.fill ?? color(slice.key)}" fill-rule="evenodd"/>`];
  });
  const empty = `<circle cx="${outer}" cy="${outer}" r="${(outer + inner) / 2}" fill="none" stroke="var(--progress-track)" stroke-width="${outer - inner}"/>`;
  return `<svg viewBox="0 0 ${size} ${size}" aria-hidden="true">${paths.join('') || empty}</svg>`;
}
function modelDistribution(models) {
  const ranked = [...models].sort((a, b) => (state.cost ? b.cost - a.cost : b.total - a.total) || a.key.localeCompare(b.key));
  const sum = ranked.reduce((n, m) => n + (state.cost ? m.cost : m.total), 0),top = ranked.slice(0, 5),other = ranked.slice(5);
  const slices = [...top, ...(other.length ? [{ key: AieyesI18n.t("其他"), total: other.reduce((n, m) => n + m.total, 0), cost: other.reduce((n, m) => n + m.cost, 0), fill: otherModelsColor }] : [])];
  // Models past the top five appear in the ring as its "其他" slice.
  const peak = state.cost ? top[0]?.cost : top[0]?.total;
  const row = (m, swatch) => `<div><span class="rank-bar" aria-hidden="true" style="width:${peak ? (state.cost ? m.cost : m.total) / peak * 100 : 0}%;background:${swatch}"></span><span class="model" title="${escapeHTML(modelName(m.key))}"><i class="color" style="background:${swatch}"></i>${escapeHTML(modelName(m.key))}</span><strong title="${state.cost ? m.cost.toFixed(6) + ' USD' : m.total.toLocaleString(AieyesI18n.locale) + ' Token'}">${state.cost ? money(m.cost) + ' USD' : compact(m.total) + ' Token'} · ${pct(sum ? (state.cost ? m.cost : m.total) / sum * 100 : 0)}</strong></div>`;
  return `<div class="pie-wrap${state.modelRank ? ' ranked' : ''}"><div class="donut" role="img" aria-label="${AieyesI18n.t("前五模型与其他，精确数据见右侧列表")}">${modelRingSVG(slices, sum)}<div class="donut-inner">${models.length}<small>${AieyesI18n.t("模型")}</small></div></div><div class="legend">${top.map((m) => row(m, color(m.key))).join('')}${other.length ? `<details data-persist-disclosure="analysis:other-models" ${disclosureOpen('analysis:other-models', false) ? 'open' : ''}><summary>${AieyesI18n.t("其他 {0} 个模型 · {1} · {2}", other.length, state.cost ? money(other.reduce((n, m) => n + m.cost, 0)) : compact(other.reduce((n, m) => n + m.total, 0)), pct(sum ? other.reduce((n, m) => n + (state.cost ? m.cost : m.total), 0) / sum * 100 : 0))}</summary>${other.map((m) => row(m, otherModelsColor)).join('')}</details>` : ''}</div></div>`;
}
const HEAT_STOPS = [0, 26, 48, 72, 95];
function heatLevel(value, max) {
  if (!(value > 0) || !(max > 0)) return 0;
  const ratio = Math.sqrt(value / max);
  return ratio < 0.25 ? 1 : ratio < 0.5 ? 2 : ratio < 0.75 ? 3 : 4;
}
function heatSwatch(level) {
  return level ? `color-mix(in srgb,var(--accent) ${HEAT_STOPS[level]}%,transparent)` : 'color-mix(in srgb,var(--ink) calc(var(--heat-empty-opacity) * 100%),transparent)';
}
function heatLocalTodayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function heatWeekdayShort(key) {
  return new Intl.DateTimeFormat(AieyesI18n.locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(key + 'T12:00:00Z'));
}
function heatDayModels(dayKey, costMetric = state.cost) {
  const source = state.dashboard?.heatmapDayModels?.length ? state.dashboard.heatmapDayModels : (state.dashboard?.dayModels ?? []);
  return source
    .filter((r) => r.day === dayKey && r.usage?.total > 0)
    .sort((a, b) => (costMetric ? b.usage.cost - a.usage.cost : b.usage.total - a.usage.total) || a.model.localeCompare(b.model));
}
function heatSummaryHTML(days, offset, max) {
  let active = 0, streak = 0, longest = 0, peak = null, peakIndex = -1;
  for (let i = 0; i < days.length; i++) {
    const d = days[i], val = state.cost ? d.cost : d.total;
    if (d.total > 0) {
      active++; streak++; if (streak > longest) longest = streak;
    } else {
      streak = 0;
    }
    if (val > 0 && (!peak || val > (state.cost ? peak.cost : peak.total))) {
      peak = d; peakIndex = i + offset;
    }
  }
  const peakText = peak ? (state.cost ? (equivalentCostAvailable(peak) ? money(peak.cost) : '—') : compact(peak.total) + ' Token') : '';
  return `<div class="heat-summary"><span class="heat-stat">${AieyesI18n.t("活跃天数")} <strong>${active}</strong><small>/${days.length}</small></span>${longest > 1 ? `<span class="heat-stat">${AieyesI18n.t("最长连续")} <strong>${AieyesI18n.t("{0} 天", longest)}</strong></span>` : ''}${peak ? `<button type="button" class="heat-peak-pill" data-heat-jump="${peakIndex}" aria-label="${escapeHTML(AieyesI18n.t("查看单日峰值 {0} · {1}", peak.key, peakText))}"><span class="heat-peak-dot" style="background:${heatSwatch(heatLevel(state.cost ? peak.cost : peak.total, max))}"></span><span>${AieyesI18n.t("单日峰值")} <strong>${escapeHTML(peakText)}</strong> <small>${escapeHTML(peak.key.slice(5))}</small></span></button>` : ''}</div>`;
}
function heatmapHTML(days, offset = 0) {
  const lead = days.length ? (new Date(days[0].key + 'T12:00:00').getDay() + 6) % 7 : 0,columns = Math.ceil((days.length + lead) / 7),max = Math.max(1, ...days.map((d) => state.cost ? d.cost : d.total));
  const todayKey = heatLocalTodayKey();
  // Rows run Monday to Sunday; 2024-01-01 was a Monday.
  const weekday = new Intl.DateTimeFormat(AieyesI18n.locale, { weekday: 'narrow', timeZone: 'UTC' });
  const starts = days.flatMap((d, i) => i === 0 || d.key.slice(8) === '01' ? [{day:d, column:Math.floor((i + lead) / 7)}] : []);
  // A partial starting month can share a week with the next month. Keep room for the label.
  const months = starts.filter((entry, i) => !starts[i + 1] || starts[i + 1].column - entry.column >= 3).map(({day, column}) => `<span style="grid-column:${column + 1}">${new Intl.DateTimeFormat(AieyesI18n.locale,{month:'short'}).format(new Date(day.key+'T12:00:00'))}</span>`).join('');
  return `${heatSummaryHTML(days, offset, max)}<div class="heat-scroll" style="--weeks:${Math.max(1, columns)}"><div class="heat-months">${months}</div><div class="heat-layout"><div class="heat-weekdays">${[0, 1, 2, 3, 4, 5, 6].map((row) => `<span>${row % 2 ? '' : weekday.format(Date.UTC(2024, 0, 1 + row))}</span>`).join('')}</div><div class="heatmap" role="group" aria-label="${AieyesI18n.t("年度用量，方向键选择日期，回车查看当天详情")}">${'<span></span>'.repeat(lead)}${days.map((d, i) => {const value = state.cost ? d.cost : d.total,level = heatLevel(value, max),label = d.key + ' · ' + (state.cost ? d.cost.toFixed(6) + ' USD' : d.total.toLocaleString(AieyesI18n.locale) + ' Token');return `<button type="button" data-heat-day="${i + offset}" data-heat-level="${level}"${d.key === todayKey ? ' data-heat-today="true"' : ''} tabindex="${i === 0 ? 0 : -1}" aria-label="${escapeHTML(label)}" style="background:${heatSwatch(level)}"></button>`;}).join('')}</div></div></div><div class="heat-foot"><p id="${offset ? 'heat-reading-' + offset : 'heat-reading'}" class="muted tiny heat-reading">${AieyesI18n.t("拖选查看区间明细，点击查看单日")}</p><div class="heat-legend" aria-label="${AieyesI18n.t("用量由少到多")}">${AieyesI18n.t("零{0}多", [0, 1, 2, 3, 4].map((n) => `<i data-heat-level="${n}" style="background:${heatSwatch(n)}"></i>`).join(''))}</div></div>`;
}

let heatTooltipEl = null, heatTooltipHideTimer = 0, heatPointerActive = false;
function heatTooltipNode() {
  if (heatTooltipEl && heatTooltipEl.isConnected) return heatTooltipEl;
  heatTooltipEl = document.createElement('div');
  heatTooltipEl.id = 'heat-tooltip';
  heatTooltipEl.setAttribute('role', 'tooltip');
  if (typeof heatTooltipEl.showPopover === 'function') heatTooltipEl.popover = 'manual';
  heatTooltipEl.hidden = true;
  document.body.appendChild(heatTooltipEl);
  return heatTooltipEl;
}
function hideHeatTooltip(immediate = false) {
  document.querySelectorAll('.health-grid [data-guide]').forEach(line => line.setAttribute('visibility','hidden'));
  clearTimeout(heatTooltipHideTimer);
  if (!heatTooltipEl || heatTooltipEl.hidden) return;
  if (immediate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    heatTooltipEl.dataset.show = 'false';
    heatTooltipEl.hidden = true;
    if (heatTooltipEl.matches?.(':popover-open')) heatTooltipEl.hidePopover();
    return;
  }
  heatTooltipEl.dataset.show = 'false';
  const el = heatTooltipEl;
  heatTooltipHideTimer = setTimeout(() => {
    if (el.dataset.show !== 'false') return;
    el.hidden = true;
    if (el.matches?.(':popover-open')) el.hidePopover();
  }, 130);
}
function heatTooltipContent(day, level) {
  const wd = heatWeekdayShort(day.key);
  const swatch = `<i class="heat-tip-swatch" data-heat-level="${level}" style="background:${heatSwatch(level)}"></i>`;
  if (!(day.total > 0)) {
    return `<div class="heat-tip-head"><strong>${escapeHTML(day.key)} <small>${escapeHTML(wd)}</small></strong>${swatch}</div><p class="heat-tip-empty">${AieyesI18n.t("当日暂无用量记录")}</p>`;
  }
  const models = heatDayModels(day.key, state.cost);
  const sum = models.reduce((acc, m) => acc + (state.cost ? m.usage.cost : m.usage.total), 0);
  const tokenParts = tokenPartSpecs(day.tokens, true);
  const tokenTotal = tokenParts.reduce((a, p) => a + p.value, 0);
  const bar = tokenTotal > 0 ? `<div class="heat-tip-bar">${stackedSegmentsHTML(tokenParts.map((p) => ({ part: p.key, value: p.value, color: p.color })), tokenTotal)}</div>` : '';
  const topModels = models.slice(0, 3).map((m) => {
    const share = sum > 0 ? (state.cost ? m.usage.cost : m.usage.total) / sum * 100 : 0;
    return `<div class="heat-tip-model"><i style="background:${color(m.model)}"></i><span>${escapeHTML(modelName(m.model))}</span><b>${pct(share)}</b></div>`;
  }).join('');
  const extra = models.length > 3 ? `<div class="heat-tip-more">${AieyesI18n.t("另有 {0} 个模型", models.length - 3)}</div>` : '';
  const costText = equivalentCostAvailable(day) ? money(day.cost) : '—';
  const tokenLine = (day.tokens?.cacheWrite || 0) > 0
    ? AieyesI18n.t("输入 {0} · 输出 {1} · 缓读 {2} · 缓写 {3}", compact(day.tokens?.input || 0), compact(day.tokens?.output || 0), compact(day.tokens?.cacheRead || 0), compact(day.tokens?.cacheWrite || 0))
    : AieyesI18n.t("输入 {0} · 输出 {1} · 缓读 {2}", compact(day.tokens?.input || 0), compact(day.tokens?.output || 0), compact(day.tokens?.cacheRead || 0));
  return `<div class="heat-tip-head"><strong>${escapeHTML(day.key)} <small>${escapeHTML(wd)}</small></strong>${swatch}</div>
    <div class="heat-tip-kpi"><div><span>Token</span><strong>${compact(day.total)}</strong></div><div><span>${AieyesI18n.t("API 等价成本")}</span><strong>${escapeHTML(costText)}</strong></div><div><span>${AieyesI18n.t("读取命中率")}</span><strong>${pct(cacheRate(day.tokens))}</strong></div></div>
    ${bar}
    <div class="heat-tip-tokens">${tokenLine}</div>
    ${topModels ? `<div class="heat-tip-models">${topModels}${extra}</div>` : ''}
    <div class="heat-tip-foot">${AieyesI18n.t("点击查看完整模型占比与明细")}</div>`;
}
function showHeatTooltip(cell, day) {
  if (!day || !cell?.isConnected) {hideHeatTooltip(true);return;}
  showAnalysisTooltip(cell.getBoundingClientRect(), heatTooltipContent(day, Number(cell.dataset.heatLevel || 0)));
}
function showAnalysisTooltip(box, html, health = false) {
  clearTimeout(heatTooltipHideTimer);
  const tip = heatTooltipNode();
  tip.classList.toggle('health-tip', health);
  tip.innerHTML = html;
  tip.hidden = false;
  if (typeof tip.showPopover === 'function' && !tip.matches(':popover-open')) tip.showPopover();
  const rect = tip.getBoundingClientRect(), edge = 10, gap = 10;
  const above = box.top - gap - rect.height >= edge;
  const top = above ? box.top - gap - rect.height : Math.min(window.innerHeight - rect.height - edge, box.bottom + gap);
  const anchor = health ? (box.left > window.innerWidth / 2 ? box.left - rect.width - gap : box.left + gap) : box.left + box.width / 2 - rect.width / 2;
  const left = Math.min(Math.max(edge, anchor), window.innerWidth - rect.width - edge);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(Math.max(edge, health ? Math.min(box.top - rect.height / 2, window.innerHeight - rect.height - edge) : top))}px`;
  tip.dataset.side = above ? 'top' : 'bottom';
  tip.dataset.show = 'true';
}
document.addEventListener('scroll', () => hideHeatTooltip(true), { capture: true, passive: true });
window.addEventListener('resize', () => hideHeatTooltip(true));
document.addEventListener('keydown', (event) => {if (event.key === 'Escape') hideHeatTooltip(true);}, true);

function bindAnalysis() {
  hideHeatTooltip(true);
  document.querySelectorAll('[data-trend-model]').forEach((b) => {b.setAttribute('aria-pressed', String(!hiddenTrendModels.has(b.dataset.trendModel)));b.onclick = () => {const name = b.dataset.trendModel;hiddenTrendModels.has(name) ? hiddenTrendModels.delete(name) : hiddenTrendModels.add(name);b.setAttribute('aria-pressed', String(!hiddenTrendModels.has(name)));trendData = null;drawTrend();};});
  bindHeatRange();bindHeatCells(document);bindYearlyHeatmaps();bindDailyToggles();bindMoreDays();
}
function bindHeatRange() {
  const days = state.dashboard?.heatmap || [];
  const card = document.querySelector('.heatmap, [data-heat-year]')?.closest('.card');
  if (!card || !days.length || card.querySelector('.heat-range')) return;
  const tools = document.createElement('div');
  tools.className = 'heat-range';
  tools.innerHTML = `<button type="button">${AieyesI18n.t("选择日期范围")}</button><div class="actions" hidden><input type="date" aria-label="${AieyesI18n.t("开始日期")}"> – <input type="date" aria-label="${AieyesI18n.t("结束日期")}"><output></output><button>${AieyesI18n.t("应用日期")}</button><button>${AieyesI18n.t("查看区间明细")}</button><button>${AieyesI18n.t("取消")}</button></div>`;
  card.append(tools);
  const [first,last]=tools.querySelectorAll('input'), [start,apply,detail,cancel]=tools.querySelectorAll('button'), panel=tools.querySelector('div');
  const sync=()=>{
    const a=first.value,b=last.value;
    const selected=days.filter(d=>d.key>=a && d.key<=b);
    const cells=card.querySelectorAll('[data-heat-day]');
    detail.disabled=apply.disabled=!selected.length || !first.validity.valid || !last.validity.valid;
    cells.forEach(c=>{const key=days[Number(c.dataset.heatDay)]?.key;c.classList.toggle('in-range',!panel.hidden && key>=a && key<=b);});
    tools.querySelector('output').textContent=apply.disabled ? '—' : AieyesI18n.t("{0} 天 · {1} 天无记录 · {2} 天零用量",selected.length,selected.filter(d=>d.events===0).length,selected.filter(d=>d.events>0 && d.total===0).length)+' · '+compact(selected.reduce((n,d)=>n+d.total,0))+' Token';
  };
  for (const input of [first,last]) {input.min=days[0].key;input.max=days.at(-1).key;input.onchange=sync;}
  start.onclick=()=>{first.value=days[Math.max(0,days.length-7)].key;last.value=days.at(-1).key;panel.hidden=false;start.hidden=true;sync();};
  cancel.onclick=()=>{panel.hidden=true;start.hidden=false;sync();};
  apply.onclick=()=>changeFilters({dateRange:{kind:'custom',start:first.value,end:last.value}});
  detail.onclick=()=>{
    if (detail.disabled) return;
    hideHeatTooltip(true);
    const a=first.value,b=last.value;
    const day=sumHeatUsage(days.filter(d=>d.key>=a && d.key<=b),a+' – '+b);
    const source=state.dashboard.heatmapDayModels?.length ? state.dashboard.heatmapDayModels : (state.dashboard.dayModels || []);
    const grouped=new Map();
    for (const row of source) {
      if (row.day<a || row.day>b || !(row.usage?.total>0)) continue;
      if (!grouped.has(row.model)) grouped.set(row.model,[]);
      grouped.get(row.model).push(row.usage);
    }
    const models=Array.from(grouped,([model,rows])=>({model,usage:sumHeatUsage(rows,model)}));
    showUsageDay(day,-1,state.cost,{models,apply:()=>changeFilters({dateRange:{kind:'custom',start:a,end:b}})});
  };
  let anchor=null, dragging=false;
  card.addEventListener('pointerdown',event=>{
    const cell=event.target.closest('[data-heat-day]');
    if (!cell || event.button!==0) return;
    dragging=false;anchor=Number(cell.dataset.heatDay);
    if (!panel.hidden) {first.value=last.value=days[anchor].key;sync();}
  });
  card.addEventListener('pointerover',event=>{
    const cell=event.target.closest('[data-heat-day]');
    if (anchor==null || !cell || !(event.buttons&1)) return;
    const end=Number(cell.dataset.heatDay);
    if (end===anchor && panel.hidden) return;
    dragging=true;hideHeatTooltip(true);
    panel.hidden=false;start.hidden=true;
    first.value=days[Math.min(anchor,end)].key;last.value=days[Math.max(anchor,end)].key;sync();
  });
  card.addEventListener('pointerup',()=>{
    heatPointerActive=false;
    anchor=null;
    if (dragging) {dragging=false;detail.click();}
  });
  card.addEventListener('pointercancel',()=>{heatPointerActive=false;anchor=null;dragging=false;});
  card.addEventListener('click',e=>{if (!panel.hidden && e.target.closest('[data-heat-day]')) e.stopPropagation();},true);
  card.addEventListener('toggle',()=>{if(!panel.hidden)queueMicrotask(sync);},true);
}
function bindHeatCells(root) {
  const cells = [...root.querySelectorAll('[data-heat-day]')];
  const focus = (index, viaKeyboard = false) => {
    index = Math.max(0, Math.min(cells.length - 1, index));
    cells.forEach((b, i) => {b.tabIndex = i === index ? 0 : -1;if (i !== index) delete b.dataset.heatKbd;});
    if (viaKeyboard && cells[index]) cells[index].dataset.heatKbd = 'true';
    cells[index]?.focus();
  };
  for (const map of root.querySelectorAll('.heatmap')) {
    map.onpointerleave = () => hideHeatTooltip();
  }
  for (const btn of root.querySelectorAll('[data-heat-jump]')) {
    btn.onclick = () => {
      const idx = Number(btn.dataset.heatJump), day = state.dashboard?.heatmap?.[idx];
      if (day) {hideHeatTooltip(true);showUsageDay(day, idx);}
    };
  }
  for (const [index, cell] of cells.entries()) {
    const dayOf = () => state.dashboard?.heatmap?.[Number(cell.dataset.heatDay)];
    const updateReading = () => {
      const reading = cell.closest('.heat-scroll')?.nextElementSibling?.querySelector('.heat-reading');
      if (reading) reading.textContent = cell.getAttribute('aria-label');
    };
    cell.onpointerdown = () => {heatPointerActive = true;delete cell.dataset.heatKbd;};
    cell.onpointerenter = () => {
      updateReading();
      const day = dayOf();
      if (day && !heatPointerActive) showHeatTooltip(cell, day);
    };
    cell.onfocus = () => {
      if (heatPointerActive) {heatPointerActive = false;delete cell.dataset.heatKbd;}
      else if (cell.matches(':focus-visible')) cell.dataset.heatKbd = 'true';
      updateReading();
    };
    cell.onblur = () => {delete cell.dataset.heatKbd;};
    cell.onkeydown = (e) => {
      const offset = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (offset != null) {e.preventDefault();focus(index + offset, true);const target = cells[Math.max(0, Math.min(cells.length - 1, index + offset))];const day = state.dashboard?.heatmap?.[Number(target?.dataset.heatDay)];if (target && day) showHeatTooltip(target, day);}
      else if (e.key === 'Home' || e.key === 'End') {e.preventDefault();const next = e.key === 'Home' ? 0 : cells.length - 1;focus(next, true);const target = cells[next];const day = state.dashboard?.heatmap?.[Number(target?.dataset.heatDay)];if (target && day) showHeatTooltip(target, day);}
    };
    cell.onclick = () => {
      hideHeatTooltip(true);
      const dayIndex = Number(cell.dataset.heatDay);
      showUsageDay(state.dashboard.heatmap[dayIndex], dayIndex);
    };
  }
}
function bindDailyToggles() {document.querySelectorAll('[data-day-toggle]').forEach((b) => b.onclick = () => {const body = b.closest('tbody'),open = b.getAttribute('aria-expanded') !== 'true';b.setAttribute('aria-expanded', String(open));body.toggleAttribute('open', open);body.querySelectorAll('.day-model').forEach((row) => row.hidden = !open);});}
function yearlyHeatmapHTML(days) {
  const years = [...new Set(days.map((day) => day.key.slice(0, 4)))].reverse();
  return years.map((year, index) => `<details class="heat-year" data-heat-year="${year}" data-agent-detail="heat-year:${year}" ${index === 0 ? 'open' : ''}><summary>${year}</summary><div class="heat-year-content"></div></details>`).join('');
}
function bindYearlyHeatmaps() {
  for (const details of document.querySelectorAll('[data-heat-year]')) {
    if (details.dataset.bound) continue;details.dataset.bound = 'true';
    const mount = () => {const body = details.querySelector('.heat-year-content');if (!details.open) {body.replaceChildren();return;}const days = state.dashboard.heatmap,first = days.findIndex((d) => d.key.startsWith(details.dataset.heatYear + '-')),selected = days.filter((d) => d.key.startsWith(details.dataset.heatYear + '-'));body.innerHTML = heatmapHTML(selected, first);bindHeatCells(body);};
    details.ontoggle = mount;mount();
  }
}

function dayDetailPlainText(day, models) {
  const lines = [`${day.key}\t${day.total} Token\t${equivalentCostAvailable(day) ? day.cost.toFixed(6) + ' USD' : '—'}\t${AieyesI18n.t("读取命中率")} ${pct(cacheRate(day.tokens))}`];
  for (const m of models) {
    lines.push(`${modelName(m.model)}\t${m.usage.total} Token\t${equivalentCostAvailable(m.usage) ? m.usage.cost.toFixed(6) + ' USD' : '—'}\t${AieyesI18n.t("读取命中率")} ${pct(cacheRate(m.usage.tokens))}`);
  }
  return lines.join('\n');
}
function sumHeatUsage(rows,key) {
  const result={key,events:0,total:0,pricedTokens:0,cost:0,tokens:{input:0,output:0,cacheRead:0,cacheWrite:0}};
  for (const row of rows) {
    for (const k of ['events','total','pricedTokens','cost']) result[k]+=row[k] || 0;
    for (const k of Object.keys(result.tokens)) result.tokens[k]+=row.tokens?.[k] || 0;
    if (hasNativeCredits(row)) result.nativeCredits=row.nativeCredits;
  }
  return result;
}
function showUsageDay(day, dayIndex = -1, metricCost = state.cost, range = null) {
  if (!day) return;
  if (state.estimateBusy) {notify(day.key + " · " + exactUsage(day));return;}
  const allDays = state.dashboard?.heatmap ?? [];
  const idx = dayIndex >= 0 ? dayIndex : allDays.findIndex((d) => d.key === day.key);
  const hasPrev = idx > 0, hasNext = idx >= 0 && idx < allDays.length - 1;
  const models = range ? [...range.models].sort((a,b) =>
    (metricCost ? b.usage.cost-a.usage.cost : b.usage.total-a.usage.total) || a.model.localeCompare(b.model)
  ) : heatDayModels(day.key, metricCost);
  const canToggleMetric = models.length > 1 && models.some((m) => equivalentCostAvailable(m.usage) && m.usage.cost > 0);
  const sumMetric = models.reduce((acc, m) => acc + (metricCost ? m.usage.cost : m.usage.total), 0);
  const tokenParts = tokenPartSpecs(day.tokens, true);
  const tokenTotal = tokenParts.reduce((a, p) => a + p.value, 0);
  const tokenBar = tokenTotal > 0 ? `<div class="day-detail-bar" role="img" aria-label="${escapeHTML(tokenParts.map((p) => p.fullLabel + ' ' + compact(p.value)).join('，'))}">${stackedSegmentsHTML(tokenParts.map((p) => ({ part: p.key, value: p.value, color: p.color, title: `${p.fullLabel} · ${pct(p.value / tokenTotal * 100)}` })), tokenTotal)}</div>` : '';
  const tokenGrid = `<div class="day-detail-tokens">${tokenParts.map((p) => `<div class="day-detail-token"><span class="day-detail-token-label"><i style="background:${p.color}"></i>${escapeHTML(p.fullLabel)}</span><strong title="${p.value.toLocaleString(AieyesI18n.locale)} Token">${compact(p.value)}</strong><small>${tokenTotal > 0 ? pct(p.value / tokenTotal * 100) : '0%'}</small></div>`).join('')}</div>`;

  const modelStackBar = models.length > 0 && sumMetric > 0 ? `<div class="day-detail-bar day-detail-model-bar">${stackedSegmentsHTML(models.map((m) => {const v = metricCost ? m.usage.cost : m.usage.total;return { value: v, color: color(m.model), title: `${modelName(m.model)} · ${pct(v / sumMetric * 100)}` };}), sumMetric)}</div>` : '';
  const modelList = models.length > 0 ? `<div class="day-detail-models">${models.map((m) => {
    const val = metricCost ? m.usage.cost : m.usage.total;
    const share = sumMetric > 0 ? val / sumMetric * 100 : 0;
    const swatch = color(m.model);
    const costLabel = equivalentCostAvailable(m.usage) ? money(m.usage.cost) : '—';
    const costTitle = equivalentCostAvailable(m.usage) ? m.usage.cost.toFixed(6) + ' USD' : AieyesI18n.t("API 等价成本 —");
    return `<div class="day-model-card">
      <div class="day-model-head"><span class="day-model-name" title="${escapeHTML(modelName(m.model))}"><i style="background:${swatch}"></i>${escapeHTML(modelName(m.model))}</span><span class="day-model-share">${pct(share)}</span></div>
      <div class="day-model-track"><i style="width:${Math.max(share > 0 ? 1.5 : 0, share).toFixed(2)}%;background:${swatch}"></i></div>
      <div class="day-model-metrics"><span title="${m.usage.total.toLocaleString(AieyesI18n.locale)} Token">${compact(m.usage.total)} Token</span><span title="${escapeHTML(costTitle)}">${escapeHTML(costLabel)}</span><span>${AieyesI18n.t("命中率 {0}", pct(cacheRate(m.usage.tokens)))}</span></div>
      <div class="day-model-sub">${AieyesI18n.t("普通输入 {0} · 输出 {1} · 缓存读取 {2} · 缓存写入 {3}", compact(m.usage.tokens?.input || 0), compact(m.usage.tokens?.output || 0), compact(m.usage.tokens?.cacheRead || 0), compact(m.usage.tokens?.cacheWrite || 0))}</div>
    </div>`;
  }).join('')}</div>` : `<p class="muted day-detail-empty">${range ? (day.total > 0 ? AieyesI18n.t("所选区间暂无按模型拆分的明细") : AieyesI18n.t("所选区间暂无用量记录")) : (day.total > 0 ? AieyesI18n.t("当日暂无按模型拆分的明细") : AieyesI18n.t("当日暂无用量记录"))}</p>`;

  const nav = range ? `<div class="day-detail-toolbar"><button type="button" id="day-detail-apply">${AieyesI18n.t("应用日期")}</button><button type="button" id="day-detail-copy">${AieyesI18n.t("复制明细")}</button></div>` : `<div class="day-detail-toolbar"><div class="day-detail-nav"><button type="button" id="day-detail-prev"${hasPrev ? '' : ' disabled'} aria-label="${AieyesI18n.t("前一天")}">${uiIcon('left')} ${AieyesI18n.t("前一天")}</button><button type="button" id="day-detail-next"${hasNext ? '' : ' disabled'} aria-label="${AieyesI18n.t("后一天")}">${AieyesI18n.t("后一天")} ${uiIcon('right')}</button></div><button type="button" id="day-detail-copy">${AieyesI18n.t("复制明细")}</button></div>`;
  const kpi = `<div class="day-detail-kpi">
    <div class="day-kpi-tile"><span>${AieyesI18n.t("总 Token")}</span><strong>${compact(day.total)}</strong><small>${day.total.toLocaleString(AieyesI18n.locale)} Token</small></div>
    <div class="day-kpi-tile"><span>${AieyesI18n.t("API 等价成本")}</span><strong>${equivalentCostAvailable(day) ? money(day.cost) : '—'}</strong><small>${equivalentCostAvailable(day) ? day.cost.toFixed(6) + ' USD' : AieyesI18n.t("暂无可用定价")}</small></div>
    <div class="day-kpi-tile"><span>${AieyesI18n.t("读取命中率")}</span><strong>${pct(cacheRate(day.tokens))}</strong><small>${day.events > 0 ? AieyesI18n.t("{0} 条记录", day.events.toLocaleString(AieyesI18n.locale)) : AieyesI18n.t("无用量记录")}</small></div>
  </div>`;
  const metricSwitch = canToggleMetric ? `<div class="metric-picker day-detail-metric" role="group" aria-label="${AieyesI18n.t("模型占比口径")}"><button type="button" data-day-metric="false" aria-pressed="${!metricCost}">Token</button><button type="button" data-day-metric="true" aria-pressed="${metricCost}">${AieyesI18n.t("成本")}</button></div>` : '';
  const body = `${nav}${kpi}
    <section class="day-detail-section"><h3>${AieyesI18n.t("Token 构成")}</h3>${tokenBar}${tokenGrid}</section>
    <section class="day-detail-section"><div class="day-detail-section-head"><h3>${AieyesI18n.t("模型占比")}${models.length ? ` <small>${AieyesI18n.t("共 {0} 个模型", models.length)}</small>` : ''}</h3>${metricSwitch}</div>${modelStackBar}${modelList}</section>
    <p class="muted tiny day-detail-note">${AieyesI18n.t("按当前已应用来源、账户和模型筛选。缺价时成本仅含已计价部分。")}</p>`;

  const dialog = quotaDialog(range ? day.key : `${day.key} · ${heatWeekdayShort(day.key)}`, body, 'day-detail');
  if (range) dialog.querySelector('#day-detail-apply').onclick=()=>{dialog.close();range.apply();};
  if (hasPrev) dialog.querySelector('#day-detail-prev').onclick = () => showUsageDay(allDays[idx - 1], idx - 1, metricCost);
  if (hasNext) dialog.querySelector('#day-detail-next').onclick = () => showUsageDay(allDays[idx + 1], idx + 1, metricCost);
  dialog.querySelector('#day-detail-copy').onclick = () => {
    const text = dayDetailPlainText(day, models);
    navigator.clipboard?.writeText(text).then(() => notify(range ? AieyesI18n.t("已复制区间明细") : AieyesI18n.t("已复制当日明细"))).catch(() => notify(AieyesI18n.t("复制失败"), 'error'));
  };
  dialog.querySelectorAll('[data-day-metric]').forEach((btn) => {
    btn.onclick = () => showUsageDay(day, idx, btn.dataset.dayMetric === 'true', range);
  });
}

// Independent of the usage date range. Empty agent rows pool the raw observations.
const healthView = { active: false, agent: '', model: null };
function analysisSwitch() {
  return `<div class="metric-picker" role="group" aria-label="${AieyesI18n.t("用量分析")}"><button data-health="off" aria-pressed="${!healthView.active}">${AieyesI18n.t("使用概览")}</button><button data-health="on" aria-pressed="${healthView.active}">${AieyesI18n.t("模型状况")}</button></div>`;
}
function bindAnalysisSwitch() {
  document.querySelectorAll('[data-health]').forEach(button => button.onclick = () => {
    healthView.active = button.dataset.health === 'on';
    renderAnalysis();
  });
}
function healthCalculating() {
  return Boolean(state.dashboardPending || state.refreshState.scan?.busy);
}
function updateHealthStatus() {
  const status = $('#health-calculating');
  if (!status) return;
  const busy = healthCalculating();
  status.hidden = !busy;
  document.querySelectorAll('[data-health-empty]').forEach(node => node.hidden = busy);
}
function renderModelHealth(report = {}) {
  hideHeatTooltip(true);
  const {days = [], rows = []} = report;
  const agents = [...new Set(rows.map(r => r.agent).filter(Boolean))];
  if (healthView.agent && !agents.includes(healthView.agent)) { healthView.agent = ''; healthView.model = null; }
  const data = rows.filter(r => r.agent === healthView.agent);
  const models = [...new Set(data.map(r => r.model))].sort();
  if (healthView.model && !models.includes(healthView.model)) healthView.model = null;
  const selectedModel = healthView.model ?? report.defaultModels?.[healthView.agent]
    ?? models.find(m => m.toLowerCase() !== 'codex-auto-review') ?? '';
  const visible = data.filter(r => !selectedModel || r.model === selectedModel);
  $('#content').innerHTML = `<div class="filters">${analysisSwitch()}
    <select id="health-agent" aria-label="Agent">${option('', AieyesI18n.t("全部 Agent"), healthView.agent)}${agents.map(a => option(a, providers[a] ?? a, healthView.agent)).join('')}</select>
    <select id="health-model" aria-label="${AieyesI18n.t("模型")}">${option('', AieyesI18n.t("全部模型"), selectedModel)}${models.map(m => option(m, modelName(m), selectedModel)).join('')}</select>
    <span class="muted">${AieyesI18n.t("最近 30 天")}</span>
    <span id="health-calculating" role="status" hidden>${AieyesI18n.t("计算中…")}</span></div>
    <div class="card actions" role="alert" id="analysis-query-error" hidden></div>
    <div class="model-key">${models.filter(m => !selectedModel || selectedModel === m).map(m => `<span><i style="background:${color(m)}"></i> ${escapeHTML(modelName(m))}</span>`).join('')}</div>
    <div class="health-legend muted tiny">
      <span><i class="median"></i>P50</span>
      <span><i class="mean"></i>${AieyesI18n.t("平均值")}</span>
      <span><i class="inner-band"></i>${AieyesI18n.t("P25–P75（纵轴范围）")}</span>
      <span><i class="outer-band"></i>P10–P90</span>
      <span><b aria-hidden="true">▲▼</b>${AieyesI18n.t("越界均值")}</span>
      <span><i class="gap"></i>${AieyesI18n.t("无样本日期")}</span>
    </div>
    <div class="card"><h2>${AieyesI18n.t("输出速度")} · tok/s</h2><div id="health-speed"></div></div>
    <div class="card"><h2>${AieyesI18n.t("首个 Token 等待时间")} · TTFT (s)</h2><div id="health-ttft"></div></div>
    ${visible.some(r => r.throughput) ? `<div class="card"><h2>${AieyesI18n.t("含等待速度")} · tok/s</h2><div id="health-throughput"></div></div>` : ''}`;
  if (!visible.some(r=>r.speed || r.ttft || r.throughput)) {
    const legend=document.querySelector('.health-legend');
    legend.textContent=AieyesI18n.t("需要有效的输出时长或首个 Token 时间记录，缺失计时不会按零计算。");
  }
  bindAnalysisSwitch();
  $('#health-agent').onchange = e => {healthView.agent = e.target.value; healthView.model = null; renderAnalysis();};
  $('#health-model').onchange = e => {healthView.model = e.target.value; renderAnalysis();};
  for (const metric of ['speed','ttft']) healthPlot($('#health-' + metric), days, visible, metric);
  if ($('#health-throughput')) healthPlot($('#health-throughput'), days, visible, 'throughput');
  updateHealthStatus();
  window.AieyesMotion?.didRender('analysis');
}
function healthPlot(root, days, rows, metric) {
  const series = new Map();
  let bottom = Infinity, top = 0, selected = 0;
  for (const row of rows) {
    const s = row[metric], index = days.indexOf(row.day);
    if (!s || index < 0) continue;
    if (!series.has(row.model)) series.set(row.model, []);
    series.get(row.model).push({index, s});
    selected = Math.max(selected, index);
    bottom = Math.min(bottom, s.p25);
    top = Math.max(top, s.p75);
  }
  const empty = AieyesI18n.t("暂无有效计时样本");
  if (!series.size) {root.innerHTML = `<p class="muted" data-health-empty>${empty}</p>`; return;}
  if (top === bottom) {
    const pad = Math.max(metric === 'ttft' ? 20 : .2, bottom * .05);
    bottom = Math.max(0, bottom - pad);
    top += pad;
  }
  const span = top - bottom;
  const tick = f => bottom + span * f;
  const tickDigits = Math.min(6, Math.max(metric === 'ttft' ? 2 : 1, Math.ceil(-Math.log10(span / 4 / (metric === 'ttft' ? 1000 : 1)))));
  const overflow = v => v > top ? 1 : v < bottom ? -1 : 0;
  const fmt = (raw, axis = false) => {
    const value = metric === 'ttft' ? raw / 1000 : raw;
    const digits = axis ? tickDigits : metric === 'ttft' && value < 1 ? 2 : 1;
    return value.toLocaleString(AieyesI18n.locale, {minimumFractionDigits: digits, maximumFractionDigits: digits});
  };
  const x = i => i * 1000 / Math.max(1,days.length - 1), y = v => 192 - 184 * ((Math.max(bottom, Math.min(v,top)) - bottom) / span);
  const line = (a,b,key) => `<line x1="${x(a.index)}" x2="${x(b.index)}" y1="${y(a.s[key])}" y2="${y(b.s[key])}" data-stat="${key}" stroke="currentColor" stroke-opacity="${key === 'mean' ? 0.64 : 1}" stroke-width="${key === 'p50' ? 2.6 : 1}" ${b.index-a.index>1 ? 'stroke-dasharray="4 4"' : ''}/>`;
  let svg = '';
  for (const [model, points] of series) {
    points.sort((a,b) => a.index-b.index);
    svg += `<g style="color:${color(model)}" fill="currentColor">`;
    for (const [i,b] of points.entries()) {
      const a = points[i-1];
      if (a) {
        if (b.index === a.index+1) {
          for (const [lo,hi,opacity] of [['p10','p90',.09],['p25','p75',.17]]) {
            svg += `<polygon opacity="${opacity}" points="${x(a.index)},${y(a.s[lo])} ${x(a.index)},${y(a.s[hi])} ${x(b.index)},${y(b.s[hi])} ${x(b.index)},${y(b.s[lo])}"/>`;
          }
        }
        if (overflow(a.s.mean) * overflow(b.s.mean) <= 0) svg += line(a,b,'mean');
        svg += line(a,b,'p50');
      }
      const direction = overflow(b.s.mean);
      svg += direction
        ? `<path data-overflow="${direction}" transform="translate(${x(b.index)} ${y(b.s.mean)}) scale(1 ${direction})" d="M-6,-1 L0,-8 L6,-1 Z"/>`
        : `<circle cx="${x(b.index)}" cy="${y(b.s.mean)}" r="2" opacity=".64"/>`;
      svg += `<circle cx="${x(b.index)}" cy="${y(b.s.p50)}" r="3"/>`;
    }
    svg += '</g>';
  }
  root.innerHTML = `<div class="health-grid"><div class="health-scale">${[1,.75,.5,.25,0].map(f => `<span>${fmt(tick(f),true)}</span>`).join('')}</div>
    <div><svg tabindex="0" aria-label="${metric === 'ttft' ? 'TTFT (s)' : 'tok/s'}" viewBox="0 0 1000 200" preserveAspectRatio="none">${[0,.25,.5,.75,1].map(f => `<line x2="1000" y1="${y(tick(f))}" y2="${y(tick(f))}" stroke="var(--border)"/>`).join('')}${svg}<line data-guide visibility="hidden" y2="200" stroke="var(--muted)"/></svg>
    <div class="health-axis">${[0,6,12,18,24,29].filter(i=>days[i]).map(i => `<span style="left:${x(i)/10}%">${days[i].slice(5)}</span>`).join('')}</div></div></div>`;
  const plot = root.querySelector('svg'), guide = root.querySelector('[data-guide]');
  const readout=document.createElement('div');
  readout.className='health-reading muted';
  root.prepend(readout);
  root.showHealthDay=i=>{
    selected=i;
    guide.setAttribute('visibility','visible');
    guide.setAttribute('x1',x(i));guide.setAttribute('x2',x(i));
    const values=rows.filter(r=>r.day===days[i] && r[metric]).map(r=>modelName(r.model)+' '+fmt(r[metric].p50)+(metric==='ttft'?' s':' tok/s'));
    readout.innerHTML='<span>'+escapeHTML(days[i])+'</span><b>P50</b><strong>'+escapeHTML(values.join(' · ') || '—')+'</strong>';
  };
  const latest=days.findLastIndex(day=>rows.some(r=>r.day===day && (r.speed || r.ttft || r.throughput)));
  if (latest>=0) {root.showHealthDay(latest);guide.setAttribute('visibility','hidden');}
  function show(i, pointerY) {
    selected = Math.min(days.length-1, Math.max(0, i));
    document.querySelectorAll('#health-speed,#health-ttft,#health-throughput').forEach(node=>node.showHealthDay?.(selected));
    const box = plot.getBoundingClientRect();
    const left = box.left + x(selected) * box.width / 1000;
    const topY = pointerY ?? box.top + box.height / 2;
    guide.setAttribute('visibility', 'visible');
    guide.setAttribute('x1', x(selected)); guide.setAttribute('x2', x(selected));
    const active = [];
    for (const [model, points] of series) {
      const s = points.find(p => p.index === selected)?.s;
      if (!s) continue;
      const distance = Math.min(...[s.mean,s.p50].map(v => Math.abs(box.top + y(v) * box.height / 200 - topY)));
      active.push({model,s,distance});
    }
    active.sort((a,b) => a.distance - b.distance);
    const details = active.slice(0,3).map(({model,s},index) => {
      const figures = ['min','p10','p25','p75','p90','p95','p99','max'].map(k =>
        `<div><span>${k.toUpperCase()}</span><strong>${fmt(s[k])}</strong></div>`).join('');
      return `<div class="heat-tip-models">
        <div class="heat-tip-model"><i style="background:${color(model)}"></i><span>${escapeHTML(modelName(model))}</span><b>n=${s.n}</b></div>
        <div class="health-means"><b>P50 ${fmt(s.p50)}</b><span class="muted">${s.mean > top ? '▲ ' : s.mean < bottom ? '▼ ' : ''}${AieyesI18n.t("平均值")} ${fmt(s.mean)}</span></div>
        ${index ? '' : `<div class="heat-tip-kpi">${figures}</div>`}</div>`;
    }).join('');
    const day = days[selected];
    const extra = active.length > 3 ? `<div class="heat-tip-more">${AieyesI18n.t("另有 {0} 个模型",active.length-3)}</div>` : '';
    const html = `<div class="heat-tip-head"><strong>${escapeHTML(day)} <small>${escapeHTML(heatWeekdayShort(day))}</small></strong>
      <span>${metric === 'ttft' ? 'TTFT (s)' : 'tok/s'}</span></div>${details || (healthCalculating() ? AieyesI18n.t("计算中…") : empty)}${extra}`;
    showAnalysisTooltip({left, top: topY, bottom: topY, width: 0}, html, true);
    plot.setAttribute('aria-describedby','heat-tooltip');
  }
  plot.onpointermove = plot.onclick = e => {
    const box = plot.getBoundingClientRect();
    show(Math.round((e.clientX-box.left)/box.width*(days.length-1)), e.clientY);
  };
  plot.onpointerleave = plot.onblur = () => {
    plot.removeAttribute('aria-describedby');
    hideHeatTooltip(true);
  };
  plot.onkeydown = e => {
    if (['ArrowLeft','ArrowRight'].includes(e.key)) {e.preventDefault(); show(selected + (e.key === 'ArrowLeft' ? -1 : 1));}
  };
}
