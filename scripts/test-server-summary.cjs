// Shared desktop/panel server rendering with synthetic IPC and no personal data.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('../apps/desktop/node_modules/playwright');
function fixture(){
  window.setInterval=()=>0;
  const GiB=1024**3;
  const host={id:'summary-host',name:'多卡训练服务器',target:'fixture.invalid',enabled:true,metrics:['cpu','memory','gpu','network','filesystems'],devices:[],details:['uptime','cpuTimes','memoryCache','swap','gpuMemory','gpuThermals','networkTotals','networkErrors','fsAvailable','fsType','inodes']};
  const sample={timestamp:Date.now()/1000,uptime:90061,load:[1,2,3],errors:{},cpu:[{id:'cpu',utilization:0},{id:'cpu0',utilization:75}],memory:{total:32*GiB,available:24*GiB,cached:GiB,buffers:0,swapTotal:0,swapFree:0},gpu:[
    {id:'0',name:'NVIDIA RTX 4090',utilization:0,memoryUsedMiB:0,memoryTotalMiB:24576,temperature:35,powerWatts:20},
    {id:'1',name:'NVIDIA A100 80GB PCIe',utilization:87,memoryUsedMiB:61440,memoryTotalMiB:81920,temperature:68,powerWatts:270},
    {id:'2',name:'缺失读数的显卡',utilization:null,memoryUsedMiB:null,memoryTotalMiB:0},
    {id:'3',name:'NVIDIA RTX 4090',utilization:30,memoryUsedMiB:4096,memoryTotalMiB:24576},
  ],filesystems:[{id:'/',used:25*GiB,total:100*GiB,available:75*GiB,type:'ext4'},{id:'/data',used:0,total:GiB,available:GiB},{id:'/missing',used:null,total:0}],network:[{id:'eth0',rxBytes:3*GiB,txBytes:GiB,rxBytesPerSecond:1024,txBytesPerSecond:2048},{id:'ib0',rxBytes:9*GiB,txBytes:0}]};
  window.serverFixture={host,sample,settings:{accounts:[],sources:[],hosts:[host],proxy:{mode:'system',url:''},modelMappings:{},refreshSeconds:300,serverRefreshSeconds:10}};
  const summary={tokens:{input:0,output:0,cacheRead:0,cacheWrite:0},total:0,cost:0,pricedTokens:0,events:0};
  window.__TAURI__={event:{async listen(){return ()=>{};}},window:{getCurrentWindow:()=>({async isMaximized(){return false;},async onResized(){return ()=>{};}})},core:{async invoke(command,args){
    if(command==='desktop_info')return {platform:'windows',mode:'floating',effectiveMode:'floating',panelOpen:true,page:'agent',sessions:[]};
    if(command!=='engine_call')return {};
    switch(args.method){
      case 'hello':return {version:'test'};
      case 'settings.get':return structuredClone(serverFixture.settings);
      case 'settings.patch':serverFixture.settings=structuredClone(args.params.settings);return structuredClone(serverFixture.settings);
      case 'settings.save':serverFixture.settings=structuredClone(args.params);return {};
      case 'hosts.sample':return [{id:host.id,sample:structuredClone(sample)}];
      case 'hosts.history':return {hosts:[{id:host.id,minutes:Array.from({length:60},(_,i)=>({t:Math.floor(sample.timestamp/60)*60-(59-i)*60,cpu:i%2?95:35,memory:25+i/2}))}]};
      case 'dashboard':return {summary,quotas:[],sources:[],models:[],trendDays:[],heatmap:[],dayModels:[],pricingGaps:[],modelOptions:[]};
      default:return [];
    }
  }}};
}
(async()=>{
 const root=path.resolve(__dirname,'../apps/desktop/web'),out=path.resolve(__dirname,'../.local/server-reset/web');fs.mkdirSync(out,{recursive:true});
 const server=http.createServer(require('./ui-test-helpers.cjs').serveWebRoot(root));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({headless:true});
  for(const surface of ['index.html','floating.html']){
   const panel=surface==='floating.html',page=await browser.newPage({locale:'zh-CN',viewport:{width:panel?420:1120,height:800}}),errors=[];
   page.on('pageerror',e=>errors.push(String(e)));await page.addInitScript(fixture);await page.goto(`http://127.0.0.1:${server.address().port}/${surface}`);await page.evaluate(()=>AieyesApp.ready);
   await page.locator('[data-page=servers]').click();await page.waitForFunction(()=>!state.serverBusy);
   await page.evaluate(()=>AieyesHostTrend.refresh(true));
   const card=page.locator('.server-card'),summary=card.locator(':scope > .server-summary');
   assert.equal(await card.locator('.server-more').evaluate(el=>el.open),false);
   assert.equal(await card.locator('summary button').count(),0,'no control is nested inside a summary');
   assert.deepEqual(await summary.locator('.resource-block > strong').allTextContents(),['0%','25%']);
   assert.equal(await summary.locator('.resource-block:visible').count(),2);
   assert.match(await summary.locator('[data-gpu="0"]').textContent(),/NVIDIA RTX 4090.*0\/24 GiB/);
   assert.match(await summary.locator('[data-gpu="1"]').textContent(),/NVIDIA A100 80GB PCIe.*60\/80 GiB/);
   assert.equal(await summary.locator('[data-gpu] .server-resource-strip').count(),8);
   assert.equal(await summary.locator('[data-filesystem] .resource-bar').count(),3);
   assert.match(await summary.locator('[data-filesystem="/"]').textContent(),/25\/100 GiB.*25%/);
   assert.match(await summary.locator('[data-host-uptime]').textContent(),/1 天 1 小时 1 分/);
   assert.equal(await summary.locator('.server-network-rates > div').count(),1);
   assert.match(await summary.locator('.server-network-rates').textContent(),/eth0/);
   assert.equal(await summary.locator('[data-network-total]').count(),0);
   // A viewport can shrink before the observer updates its column preference.
   await page.setViewportSize({width:panel?360:640,height:800});
   const staleOverflow=await summary.evaluate(el=>{
     const grids=[...el.querySelectorAll('.balanced-grid')];
     const previous=grids.map(grid=>grid.style.getPropertyValue('--balanced-columns'));
     grids.forEach(grid=>grid.style.setProperty('--balanced-columns',4));
     const overflow=[...el.querySelectorAll('.server-gpu,.server-resource-strip')].some(child=>child.scrollWidth>child.clientWidth+1);
     grids.forEach((grid,index)=>previous[index]?grid.style.setProperty('--balanced-columns',previous[index]):grid.style.removeProperty('--balanced-columns'));
     return overflow;
   });
   assert.equal(staleOverflow,false,'CSS keeps resources readable before the resize observer catches up');
   for(const theme of ['light','dark']){
    await page.emulateMedia({colorScheme:theme});
    for(const width of panel?[450,420,360]:[1380,1120,640]){
     await page.setViewportSize({width,height:800});
     const resourceHeights=await summary.locator('.server-system-metrics > .resource-block').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().height));
     // Animated transforms can add floating-point roundoff to otherwise equal bounds.
     assert(Math.abs(resourceHeights[0]-resourceHeights[1])<0.01,`${surface} ${width} ${theme}: CPU and memory cards have equal heights (${resourceHeights.join(' vs ')})`);
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
     const overflow=await summary.evaluate(el=>[...el.querySelectorAll('.server-gpu,.resource-gauge,.server-network-total,.server-resource-strip')].filter(child=>child.scrollWidth>child.clientWidth+1).map(child=>child.className));
     assert.deepEqual(overflow,[],`${surface} ${width} ${theme} has overflowing resources`);
     for(const language of ['en','zh-CN']){
      await page.evaluate(language=>setLanguage(language),language);
      for(const highLoad of [false,true]){
       await page.evaluate(high=>{state.hosts[0].sample.memory.available=high?0:serverFixture.sample.memory.available;renderServers();},highLoad);
       const headings=await summary.locator('.server-system-metrics .resource-block > .between').evaluateAll(es=>es.map(e=>{
        const label=e.firstElementChild,range=document.createRange();range.selectNodeContents(label);
        const lines=[...range.getClientRects()].filter(r=>r.width&&r.height),trend=e.querySelector('.host-trend');
        return {text:label.textContent,lines:lines.length,trend:!!trend,overflow:label.scrollWidth>label.clientWidth+1||e.scrollWidth>e.clientWidth+1};
       }));
       assert.equal(headings.length,2);
       for(const h of headings){assert(h.trend,'fixture includes a real trend');assert.equal(h.lines,1,`${surface} ${width} ${theme} ${language} ${highLoad}: ${h.text} stays on one line`);assert.equal(h.overflow,false,`${h.text}: label, load mark and trend fit`);}
      }
      await page.evaluate(()=>{state.hosts[0].sample.memory.available=serverFixture.sample.memory.available;renderServers();});
      const clipped=await summary.locator('.server-gpu-metrics .resource-strip-heading > span').evaluateAll(es=>es.filter(e=>e.scrollWidth>e.clientWidth+1||e.getBoundingClientRect().right>e.closest('.server-gpu').getBoundingClientRect().right+1).map(e=>e.textContent));
      assert.deepEqual(clipped,[],`${surface} ${width} ${theme} ${language}: GPU labels are complete`);
     }
     await page.waitForFunction(()=>{
       const grid=document.querySelector('.server-gpu-list');
       return grid&&grid.style.getPropertyValue('--balanced-columns');
     });
     if(await summary.locator('.server-gpu-list').evaluate(e=>e.clientWidth>=600)){
       await page.waitForFunction(()=>getComputedStyle(document.querySelector('.server-gpu-list')).gridTemplateColumns.split(' ').length===2);
       const bounds=await summary.locator('[data-gpu]').evaluateAll(rows=>rows.map(e=>({x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y})));
       assert.equal(bounds[0].y,bounds[1].y);assert.equal(bounds[2].y,bounds[3].y);assert(bounds[2].y>bounds[0].y,'Four GPUs use 2x2');
     }

     await page.screenshot({path:path.join(out,`${surface}-${width}-${theme}.png`),fullPage:true});
    }
   }
   await card.locator('.server-more > summary').click();assert.equal(await card.locator('.server-more').evaluate(el=>el.open),true);
   assert.equal(await card.locator('.resource-block').count(),2,'Opening keeps exactly one resource overview');
   assert.equal(await card.locator('[data-metric="summary-host:gpu"] .resource-bar').count(),0);
   assert.equal(await card.locator('[data-metric="summary-host:cpu"] .resource-bar[aria-label="cpu"]').count(),0);
   assert.equal(await card.locator('[data-metric="summary-host:cpu"] .resource-bar[aria-label="cpu0"]').count(),0,'Collapsed groups allocate no device rows');
   assert.equal(await card.locator('[data-metric="summary-host:network"]').textContent().then(t=>t.includes('累计')),false);
   await card.locator('[data-metric="summary-host:cpu"] > summary').click();
   await card.locator('[data-metric="summary-host:cpu"] .resource-bar[aria-label="cpu0"]').waitFor();
   await card.locator('[data-metric="summary-host:network"] > summary').click();
   await card.locator('[data-metric="summary-host:network"] .metric-device').first().waitFor();
   assert.match(await card.locator('[data-network-total="eth0"]').textContent(),/3.0 GiB.*1.0 GiB/);
   assert.match(await card.locator('[data-metric="summary-host:network"] .metric-detail').textContent(),/错误 \/ 丢包— \/ —/,'Missing network counters are not zero');
   assert.match(await page.evaluate(()=>serverGroupContent('network',[{id:'zero',rxErrors:0,txErrors:0,rxDrops:0,txDrops:0}],serverFixture.host)),/0 \/ 0/,'Known zero counters remain zero');
   await page.evaluate(()=>sample());assert(await card.locator('.server-more').evaluate(el=>el.open));assert(await card.locator('[data-metric="summary-host:cpu"]').evaluate(el=>el.open));
   await card.locator('.server-more > summary').click();
   // The disclosure closes before its toggle handler removes the rendered device rows.
   await card.locator('[data-server-details] > .metric-section').first().waitFor({state:'detached'});
   await page.evaluate(()=>sample());assert.equal(await card.locator('.server-more').evaluate(el=>el.open),false);
   await page.evaluate(()=>{state.settings.hosts[0].devices=['gpu:1','network:ib0','cpu:__none__','filesystems:/data'];renderServers();});
   assert.deepEqual(await card.locator('[data-gpu]').evaluateAll(es=>es.map(e=>e.dataset.gpu)),['1']);
   assert.deepEqual(await card.locator('[data-filesystem]').evaluateAll(es=>es.map(e=>e.dataset.filesystem)),['/data']);
   assert.match(await summary.locator('.server-network-rates').textContent(),/ib0/);
   assert.equal(await card.locator('[data-network-total]').count(),0);
   assert.equal(await summary.locator('.server-system-metrics .resource-block').count(),2,'CPU total survives core filtering');
   await page.evaluate(()=>{state.settings.hosts[0].details=[];renderServers();});
   assert.equal(await summary.locator('[data-host-uptime],[data-network-total]').count(),0);
   assert.equal(await summary.locator('[data-gpu] .server-resource-strip').count(),1);
   await page.evaluate(()=>{state.settings.hosts[0].details=['uptime'];state.settings.hosts[0].metrics=[];renderServers();});
   assert.equal(await summary.locator('.resource-block').count(),0);assert.equal(await summary.locator('[data-host-uptime]').count(),1);
   await page.evaluate(()=>{state.settings.hosts[0]={...structuredClone(serverFixture.host),details:null,devices:[]};state.hosts[0].sample={...structuredClone(serverFixture.sample),gpu:[],memory:{total:0,available:0}};renderServers();});
   assert.equal(await summary.locator('[data-gpu]').count(),0);assert.match(await summary.textContent(),/GPU 无已选设备/);
   assert.deepEqual(await summary.locator('.server-system-metrics .resource-block > strong').allTextContents(),['0%','—']);
   await page.evaluate(()=>{state.hosts[0].sample={timestamp:Date.now()/1000,load:[],errors:{gpu:'unavailable'},memory:{total:1024}};renderServers();});
   assert.match(await summary.textContent(),/GPU —/);assert.match(await summary.locator('[data-host-uptime]').textContent(),/—/);
   assert.match(await summary.locator('.server-system-metrics').textContent(),/—\/1 KiB/);
   assert.doesNotMatch(await card.textContent(),/NaN|Infinity/);
   // The new independent setting remains editable with no collection groups.
   if(!panel){
    await page.evaluate(()=>{state.page='settings';state.settingsTab='hosts';state.settings.hosts[0].metrics=[];state.settings.hosts[0].details=[];render();});
    await page.locator('[data-edit="summary-host"]').click();await page.locator('#detail-select .multi-trigger').click();
    assert.equal(await page.locator('.multi-panel:visible .multi-option').count(),1);
    await page.locator('.multi-panel:visible input[value=uptime]').check();assert.equal(await page.locator('.multi-panel:visible input[value=uptime]').isChecked(),true);if(await page.locator('.multi-panel:visible').count())await page.keyboard.press('Escape');
    await page.locator('#editor-form button[type=submit]').click();await page.waitForFunction(()=>!document.querySelector('#editor').open);
    assert.deepEqual(await page.evaluate(()=>draftSettings().hosts[0].details),['uptime']);
   }
   const views=await page.evaluate(()=>[
     AieyesUI.migrateServerView({selection:'summary-host',filter:'errors'},['summary-host']),
     AieyesUI.migrateServerView({selection:'gone',filter:'paused'},['summary-host']),
     AieyesUI.migrateServerView({selection:'gone',filter:'all'},['summary-host']),
     AieyesUI.migrateServerView({},[]),AieyesUI.serverView('gone',['summary-host']),
     AieyesUI.serverViewMatches('errors',{enabled:true},'waiting'),AieyesUI.serverViewMatches('errors',{enabled:false},'failed'),AieyesUI.serverViewMatches('errors',{enabled:true},'stale')]);
   assert.deepEqual(views,['summary-host','paused','all','all','all',false,false,true]);
   // Former storage migrates once per window: a surviving host wins, otherwise the status filter.
   const scope=panel?'panel':'detail',other=panel?'detail':'panel';
   await page.evaluate(({scope,other,panel})=>{localStorage.removeItem('aieyes.server.view.v2.'+scope);localStorage.setItem('aieyes.server.view.v2.'+other,'all');localStorage.setItem('aieyes.server.selection.'+scope,panel?'gone':'summary-host');if(panel)localStorage.setItem('aieyes.panel.view',JSON.stringify({page:'servers',serverFilter:'paused'}));},{scope,other,panel});
   await page.reload();await page.evaluate(()=>AieyesApp.ready);await page.evaluate(()=>{state.page='servers';render();});
   const expected=panel?'paused':'summary-host';
   assert.equal(await page.locator(`[data-server-view="${expected}"]`).getAttribute('aria-pressed'),'true',`${surface} migrates the former filter`);
   assert.deepEqual(await page.evaluate(({scope,other})=>[localStorage.getItem('aieyes.server.view.v2.'+scope),localStorage.getItem('aieyes.server.view.v2.'+other)],{scope,other}),[expected,'all']);
   assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Server summary: per-GPU memory/utilization, device filters, uptime, counters, missing data, disclosure persistence and narrow light/dark layouts passed on both surfaces');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
