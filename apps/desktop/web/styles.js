/* Interface styles (Windows). theme.js sets data-style on <html>; style-<id>.css paints the style.
   This module only writes the presentational data-style-* attributes those files read. It never adds,
   removes or rewrites content, and it does nothing under the default style. */
(() => {
  const root = document.documentElement;
  // Quota health by already-used share. Each style shows a different number of states.
  const levels = {
    glass: (used) => used > 80 ? 'danger' : null,
    hud: (used) => used > 80 ? 'danger' : used >= 70 ? 'warn' : 'ok',
    console: (used) => used > 80 ? 'danger' : null,
    vitals: (used) => used > 75 ? 'danger' : used > 50 ? 'warn' : 'ok',
  };
  const rank = { ok: 0, warn: 1, danger: 2 };
  const ATTRIBUTES = ['data-style-level', 'data-style-urgent', 'data-style-seg'];
  const set = (el, name, value) => {
    if (value == null) {if (el.hasAttribute(name)) el.removeAttribute(name);}
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  };
  const usedOf = (win) => {
    const reset = win.querySelector('[data-used-percent]'),used = reset ? parseFloat(reset.dataset.usedPercent) : NaN;
    if (Number.isFinite(used)) return used;
    const left = parseFloat(win.querySelector('.resource-bar[aria-valuenow]')?.getAttribute('aria-valuenow'));
    return Number.isFinite(left) ? 100 - left : NaN;
  };
  function clear() {
    for (const el of document.querySelectorAll(ATTRIBUTES.map((name) => `[${name}]`).join(','))) for (const name of ATTRIBUTES) el.removeAttribute(name);
  }
  function tag() {
    const style = root.dataset.style,level = levels[style];
    if (!level) return;
    const used = new Map();
    for (const win of document.querySelectorAll('.quota-window')) {
      const value = usedOf(win);used.set(win, value);
      set(win, 'data-style-level', Number.isFinite(value) ? level(value) : null);
    }
    // The glass style warms only the single most-used card.
    let urgent = null,most = 80;
    for (const card of document.querySelectorAll('.quota-card')) {
      let worst = null,cardUsed = -1;
      for (const win of card.querySelectorAll('.quota-window')) {
        const value = win.getAttribute('data-style-level');
        if (value && (worst === null || rank[value] > rank[worst])) worst = value;
        if (used.get(win) > cardUsed) cardUsed = used.get(win);
      }
      set(card, 'data-style-level', worst);set(card, 'data-style-urgent', null);
      if (style === 'glass' && cardUsed > most) {most = cardUsed;urgent = card;}
    }
    if (urgent) set(urgent, 'data-style-urgent', 'true');
    // HUD meters: bars narrower than 120px use 10 segments instead of 20.
    if (style === 'hud') for (const bar of document.querySelectorAll('.resource-bar,.track')) {
      const width = bar.getBoundingClientRect().width;
      if (width > 0) set(bar, 'data-style-seg', width < 120 ? 'fine' : null);
    }
  }
  let queued = false,observer = null;
  const schedule = () => {if (queued) return;queued = true;requestAnimationFrame(() => {queued = false;tag();});};
  function start() {
    const active = Boolean(levels[root.dataset.style]);
    clear();
    if (!active) {observer?.disconnect();observer = null;return;}
    tag();
    if (observer || !document.body) return;
    // Only attributes this module never writes are watched, so tagging cannot loop.
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-used-percent', 'aria-valuenow', 'open'] });
  }
  // Glass: the card under the pointer catches a glint that follows it (--g-mx/--g-my in style-glass.css).
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let pointer = null,pointerFrame = 0;
  document.addEventListener('pointermove', (event) => {
    if (root.dataset.style !== 'glass' || still.matches || event.pointerType === 'touch') return;
    pointer = event;
    if (pointerFrame) return;
    pointerFrame = requestAnimationFrame(() => {
      pointerFrame = 0;
      const card = pointer.target instanceof Element && pointer.target.closest(':is(.card,.stat,#live-sessions):not(.card .card)');
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--g-mx', Math.round(pointer.clientX - rect.left) + 'px');
      card.style.setProperty('--g-my', Math.round(pointer.clientY - rect.top) + 'px');
    });
  }, { passive: true });
  new MutationObserver(start).observe(root, { attributes: true, attributeFilter: ['data-style'] });
  window.addEventListener('resize', () => {if (root.dataset.style === 'hud') schedule();});
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);else start();
  window.AieyesStyles = { ids: ['default', ...Object.keys(levels)], refresh: schedule };
})();
