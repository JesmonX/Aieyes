/* Reveal thumbs without changing scrollbar width or content geometry. */
(() => {
  const timers=new WeakMap();
  document.addEventListener('scroll',event=>{
    const target=event.target===document?document.documentElement:event.target;
    if(!(target instanceof Element))return;
    target.dataset.scrolling='true';clearTimeout(timers.get(target));
    timers.set(target,setTimeout(()=>{delete target.dataset.scrolling;timers.delete(target);},800));
  },{capture:true,passive:true});
})();
/* Keep a translucent sticky table header readable without another blur layer. Clip only the
   portion of each body behind the header, so data, column sizing and keyboard navigation stay native.
   Read all rectangles before writing; unbounded tables at scrollTop=0 do no geometry work. */
(() => {
  const SCROLLER='.table-scroll',mounted=new Map(),owners=new WeakMap(),clipped=new WeakSet();
  const update=(el,measure=false)=>{
    if(!el.isConnected)return;
    const table=mounted.get(el),head=table?.tHead;if(!head)return;
    const header=measure||el.scrollTop>0?head.getBoundingClientRect():null;
    if(measure&&header.height>0)el.style.setProperty('--table-header-height',header.height+'px');
    if(!el.scrollTop&&!clipped.has(el))return;
    const edge=el.scrollTop>0?header.bottom:-Infinity;
    const rows=[...table.tBodies].map(body=>{const rect=body.getBoundingClientRect();return {body,overlap:Math.min(rect.height,Math.max(0,Math.ceil(edge-rect.top-.01)))};});
    let hasClip=false;
    for(const {body,overlap} of rows){
      if(overlap>0){hasClip=true;body.dataset.headerClipped='';body.style.setProperty('--table-header-overlap',overlap+'px');}
      else if(body.hasAttribute('data-header-clipped')){delete body.dataset.headerClipped;body.style.removeProperty('--table-header-overlap');}
    }
    if(hasClip)clipped.add(el);else clipped.delete(el);
  };
  const pending=new Set();let frame=0;
  const schedule=el=>{pending.add(el);if(!frame)frame=requestAnimationFrame(()=>{frame=0;for(const host of pending)if(host.isConnected)update(host,true);pending.clear();});};
  const sizes=new ResizeObserver(rows=>{for(const {target} of rows){const host=owners.get(target);if(host?.isConnected)schedule(host);}});
  const mount=node=>{
    if(!(node instanceof Element))return;
    const hosts=new Set([...(node.matches(SCROLLER)?[node]:[]),...node.querySelectorAll(SCROLLER)]),owner=node.closest(SCROLLER);if(owner)hosts.add(owner);
    for(const el of hosts){
      const table=el.querySelector(':scope > table');if(!table)continue;
      const old=mounted.get(el);
      if(old!==table){if(old)sizes.unobserve(old);else{owners.set(el,el);sizes.observe(el);}mounted.set(el,table);owners.set(table,el);sizes.observe(table);}
      update(el,true);
    }
  };
  new MutationObserver(rows=>{
    for(const row of rows){
      for(const node of row.removedNodes)if(node instanceof Element)for(const [el,table] of mounted)if(node===el||node.contains(el)){sizes.unobserve(el);sizes.unobserve(table);mounted.delete(el);clipped.delete(el);}
      row.addedNodes.forEach(mount);
    }
  }).observe(document.documentElement,{childList:true,subtree:true});
  document.addEventListener('scroll',event=>{if(event.target instanceof Element&&event.target.matches(SCROLLER))update(event.target);},{capture:true,passive:true});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>mount(document.documentElement));
  else mount(document.documentElement);
})();
/* Single-line tab strips (.tab-scroller): edges fade only on the side that hides tabs, a vertical
   wheel scrolls sideways, and the selected tab is kept in view after every render. */
(() => {
  const SCROLLER='.tab-scroller',FADE=24,mounted=new WeakSet();
  const update=el=>{
    const max=el.scrollWidth-el.clientWidth,value=[el.scrollLeft>1&&'start',el.scrollLeft<max-1&&'end'].filter(Boolean).join(' ');
    if((el.dataset.overflow??'')!==value){if(value)el.dataset.overflow=value;else delete el.dataset.overflow;}
    const wrapper=el.parentElement;
    if(!wrapper?.hasAttribute('data-tab-overflow'))return;
    for(const [name,direction] of [['start',-1],['end',1]]){
      const button=wrapper.querySelector(`[data-scroll-tabs="${direction}"]`);
      if(button)button.hidden=!value.includes(name);
    }
  };
  const reveal=el=>{
    const active=el.querySelector(':scope > :is([aria-pressed=true],[aria-current],.active)');if(!active||el.scrollWidth<=el.clientWidth)return;
    const start=active.offsetLeft,end=start+active.offsetWidth;
    if(start<el.scrollLeft+FADE)el.scrollLeft=start-FADE;else if(end>el.scrollLeft+el.clientWidth-FADE)el.scrollLeft=end-el.clientWidth+FADE;
  };
  const pending=new Set();let frame=0;
  const schedule=el=>{pending.add(el);if(!frame)frame=requestAnimationFrame(()=>{frame=0;for(const scroller of pending)if(scroller.isConnected)update(scroller);pending.clear();});};
  const sizes=new ResizeObserver(rows=>{for(const {target} of rows){if(target.isConnected)schedule(target);else{sizes.unobserve(target);mounted.delete(target);}}});
  const mount=node=>{
    if(node.nodeType!==1)return;
    for(const el of [...(node.matches(SCROLLER)?[node]:[]),...node.querySelectorAll(SCROLLER)]){if(!mounted.has(el)){mounted.add(el);sizes.observe(el);}reveal(el);update(el);}
  };
  new MutationObserver(rows=>{for(const row of rows)row.addedNodes.forEach(mount);}).observe(document.documentElement,{childList:true,subtree:true});
  document.addEventListener('scroll',event=>{if(event.target instanceof Element&&event.target.matches(SCROLLER))update(event.target);},{capture:true,passive:true});
  document.addEventListener('click',event=>{
    const button=event.target instanceof Element?event.target.closest('[data-scroll-tabs]'):null;
    if(!button)return;
    const scroller=button.parentElement.querySelector(SCROLLER);
    if(!scroller)return;
    const direction=Number(button.dataset.scrollTabs),max=scroller.scrollWidth-scroller.clientWidth;
    scroller.scrollLeft=Math.max(0,Math.min(max,scroller.scrollLeft+direction*Math.max(48,scroller.clientWidth-56)));
    update(scroller);
    if(button.hidden){
      const other=button.parentElement.querySelector('[data-scroll-tabs]:not([hidden])');
      other?.focus({preventScroll:true});
    }
  });
  document.addEventListener('wheel',event=>{
    const el=event.target instanceof Element?event.target.closest(SCROLLER):null;
    if(!el||event.ctrlKey||Math.abs(event.deltaX)>=Math.abs(event.deltaY))return;
    const max=el.scrollWidth-el.clientWidth,next=Math.max(0,Math.min(max,el.scrollLeft+event.deltaY*(event.deltaMode===1?16:1)));
    if(max<=0||next===el.scrollLeft)return;
    event.preventDefault();el.scrollLeft=next;
  },{passive:false});
  addEventListener('aieyes:language',()=>document.querySelectorAll(SCROLLER).forEach(update));
})();
/* Vertical sidebar navigation (aside > nav): fade edges only where items scroll out of view. */
(() => {
  const NAV='aside > nav',mounted=new WeakSet();
  const update=el=>{
    const max=el.scrollHeight-el.clientHeight,value=[el.scrollTop>1&&'start',el.scrollTop<max-1&&'end'].filter(Boolean).join(' ');
    if((el.dataset.voverflow??'')!==value){if(value)el.dataset.voverflow=value;else delete el.dataset.voverflow;}
  };
  const pending=new Set();let frame=0;
  const schedule=el=>{pending.add(el);if(!frame)frame=requestAnimationFrame(()=>{frame=0;for(const nav of pending)if(nav.isConnected)update(nav);pending.clear();});};
  const sizes=new ResizeObserver(rows=>{for(const {target} of rows){if(target.isConnected)schedule(target);else{sizes.unobserve(target);mounted.delete(target);}}});
  const mount=node=>{
    if(node.nodeType!==1)return;
    for(const el of [...(node.matches(NAV)?[node]:[]),...node.querySelectorAll(NAV)]){if(!mounted.has(el)){mounted.add(el);sizes.observe(el);}update(el);}
  };
  new MutationObserver(rows=>{for(const row of rows)row.addedNodes.forEach(mount);}).observe(document.documentElement,{childList:true,subtree:true});
  document.addEventListener('scroll',event=>{if(event.target instanceof Element&&event.target.matches(NAV))update(event.target);},{capture:true,passive:true});
  addEventListener('resize',()=>document.querySelectorAll(NAV).forEach(update));
  addEventListener('aieyes:language',()=>document.querySelectorAll(NAV).forEach(update));
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>mount(document.documentElement));
  else mount(document.documentElement);
})();
