// Date controls, persisted filters and lazy multi-year rendering using synthetic history.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('../apps/desktop/node_modules/playwright');
const fixture=require('./fixtures/browser-ui.cjs');
function historyFixture(){
  const invoke=window.__TAURI__.core.invoke,days=[];
  for(let t=Date.UTC(2023,0,1);t<=Date.UTC(2026,0,2);t+=86400000)days.push({key:new Date(t).toISOString().slice(0,10),tokens:{input:1,output:0,cacheRead:0,cacheWrite:0},total:1,cost:0.01,pricedTokens:1,events:1});
  window.rangeQueries=[];
  window.__TAURI__.core.invoke=async(command,args)=>{
    if(command!=='engine_call'||!['dashboard','dashboard.summary'].includes(args.method))return invoke(command,args);
    const p=args.params??{},r=p.dateRange;rangeQueries.push(structuredClone(p));
    const selected=r?.kind==='all'?days:r?.kind==='custom'?days.filter(d=>d.key>=r.start&&d.key<=r.end):days.slice(-(p.days??1));
    const summary={tokens:{input:selected.length,output:0,cacheRead:0,cacheWrite:0},total:selected.length,cost:selected.length*0.01,pricedTokens:selected.length,events:selected.length};
    const side=(rows,start,end)=>({start,end,total:rows.length,cost:rows.length*0.01,pricedTokens:rows.length,recordCount:rows.length,pricingComplete:true});
    const first=days.indexOf(selected[0]),previous=days.slice(Math.max(0,first-selected.length),first);
    const comparison=r?.kind==='all'||!selected.length?undefined:{current:side(selected,selected[0].key,selected.at(-1).key),previous:side(previous,previous[0]?.key??'2022-12-25',previous.at(-1)?.key??'2022-12-31'),currentOpen:false};
    return {generatedAt:Date.now()/1000,summary,quotas:[],sources:[],pricingGaps:[],models:[{...summary,key:'fixture/model'}],modelOptions:['fixture/model'],trendDays:selected,dayModels:selected.map(d=>({day:d.key,model:'fixture/model',usage:d})),heatmapDayModels:selected.map(d=>({day:d.key,model:'fixture/model',usage:d})),heatmap:selected,comparison};
  };
}
(async()=>{
  const root=path.resolve(__dirname,'../apps/desktop/web');
  const server=http.createServer((req,res)=>{if(require('./ui-test-helpers.cjs').serveFont(req,res))return;const file=path.join(root,path.basename(new URL(req.url,'http://local').pathname)||'index.html');try{res.setHeader('content-type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));}catch{res.writeHead(404).end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1120,height:800}}),errors=[];page.on('pageerror',e=>errors.push(String(e)));
    await page.addInitScript(fixture);await page.addInitScript(historyFixture);await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.evaluate(()=>AieyesApp.ready);await page.evaluate(()=>AieyesApp.navigatePage("analysis"));
    await page.evaluate(()=>{refreshStopped=true;clearTimeout(refreshTimer);});
    assert.deepEqual(await page.locator('#days option').allTextContents(),['今日','最近 7 天','最近 30 天','最近 90 天','最近一年','所有','自定义日期']);
    await page.locator('#days').selectOption('all');await page.waitForFunction(()=>state.appliedFilters.dateRange?.kind==='all'&&!state.dashboardPending);
    assert.equal(await page.locator('[data-heat-year]').count(),4);
    assert.equal(await page.locator('[data-heat-day]').count(),2,'Only the latest year is mounted initially');
    assert.equal(await page.locator('.daily').count(),0,'Daily details above heatmap is removed');
    await page.locator('[data-heat-year="2024"] > summary').click();await page.waitForFunction(()=>document.querySelectorAll('[data-heat-year="2024"] [data-heat-day]').length===366);
    await page.locator('[data-heat-year="2024"] > summary').click();await page.waitForFunction(()=>!document.querySelector('[data-heat-year="2024"] [data-heat-day]'));
    await page.locator('#days').selectOption('custom');await page.locator('#range-apply').waitFor();
    await page.waitForFunction(()=>!state.dashboardPending);
    await page.locator('#range-start').fill('2024-03-01');await page.locator('#range-end').fill('2024-02-28');
    const before=await page.evaluate(()=>rangeQueries.length);await page.locator('#range-apply').click();
    assert.equal(await page.evaluate(()=>rangeQueries.length),before,'Reversed dates never query the core');
    await page.locator('#range-start').fill('2024-02-28');await page.locator('#range-end').fill('2024-03-01');await page.locator('#range-apply').click();
    await page.waitForFunction(()=>state.appliedFilters.dateRange?.start==='2024-02-28'&&!state.dashboardPending);
    assert.deepEqual(await page.evaluate(()=>rangeQueries.at(-1).dateRange),{kind:'custom',start:'2024-02-28',end:'2024-03-01'});
    if(!await page.locator('[data-heat-year="2024"]').evaluate(el=>el.open))await page.locator('[data-heat-year="2024"] > summary').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-heat-day]').length===3);
    assert.equal(await page.locator('[data-heat-day]').count(),3);
    await page.locator('[data-heat-day]').first().click();
    assert.match(await page.locator('#quota-dialog').textContent(),/2024-02-28.*fixture\/model/s);
    await page.locator('#quota-close').click();
    await page.reload();await page.evaluate(()=>AieyesApp.ready);await page.evaluate(()=>AieyesApp.navigatePage("analysis"));
    assert.equal(await page.locator('#days').inputValue(),'custom');assert.equal(await page.locator('#range-start').inputValue(),'2024-02-28');
    await page.locator('#days').selectOption('7');await page.waitForFunction(()=>state.appliedFilters.days===7&&!state.appliedFilters.dateRange&&!state.dashboardPending);
    assert.equal(await page.locator('#range-start').count(),0);assert.equal(await page.evaluate(()=>rangeQueries.at(-1).dateRange),null);
    // Previous-period comparison: the same number of natural days just before the selection.
    assert.match(await page.locator('[data-period-change=tokens]').textContent(),/较前 7 天 持平/);
    assert.equal(await page.locator('.stat .sparkline polyline').first().evaluate(el=>el.getAttribute('points').split(' ').length),7,'The sparkline uses only the selected days');
    const kpi=async(metric,comparison)=>{await page.evaluate(([metric,comparison])=>{Object.assign(state.dashboard.comparison,comparison);renderAnalysis();},[metric,comparison]);return page.locator(`[data-period-change=${metric}]`).textContent();};
    const base=await page.evaluate(()=>structuredClone(state.dashboard.comparison));
    assert.match(await kpi('tokens',{previous:{...base.previous,total:3}}),/较前 7 天 ↑133%/);
    assert.equal(await page.locator('[data-period-change=tokens]').getAttribute('data-direction'),'up');
    assert.match(await kpi('tokens',{previous:{...base.previous,total:0,recordCount:2}}),/^上一周期为 0$/,'Zero recorded usage is not a missing period');
    assert.match(await kpi('tokens',{previous:{...base.previous,total:0,recordCount:0}}),/上一周期无记录/);
    for (const [currentComplete,previousComplete] of [[false,true],[true,false],[false,false]]) {
      assert.match(await kpi('cost',{current:{...base.current,pricingComplete:currentComplete},previous:{...base.previous,cost:base.current.cost*2,pricingComplete:previousComplete}}),/^较前 7 天 ↓50%$/,'Compare available costs even when either period has unmapped models');
    }
    assert.match(await page.locator('.stat .stat-value').nth(1).textContent(),/\$/,'Incomplete pricing still shows the priced cost');
    assert.match(await kpi('tokens',{current:{...base.current,start:base.current.end},previous:{...base.previous,start:base.previous.end,total:7},currentOpen:true}),/^较昨日全天 持平$/);
    assert.equal(await page.locator('.stat .sparkline').count(),0,'One selected day draws no sparkline');
    await page.locator('#days').selectOption('all');await page.waitForFunction(()=>state.appliedFilters.dateRange?.kind==='all'&&!state.dashboardPending);
    assert.equal(await page.locator('[data-period-change]').count(),0,'All has no previous period');
    assert.deepEqual(errors,[]);console.log('Date ranges: all/custom/shortcuts, inclusive leap-day controls, invalid input, persistence, lazy years, daily pagination and previous-period KPIs passed');
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exit(1);});
