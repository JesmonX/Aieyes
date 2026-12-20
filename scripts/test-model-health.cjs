// Exercise the analysis switch and both charts against a synthetic month.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const {chromium} = require('../apps/desktop/node_modules/playwright');
const {serveFont} = require('./ui-test-helpers.cjs');
const {fixture} = require('./workspace-ui-fixture.cjs');

(async () => {
  const root = path.resolve(__dirname, '../apps/desktop/web');
  const server = http.createServer((req, res) => {
    if (serveFont(req, res)) return;
    const file = path.join(root, path.basename(new URL(req.url, 'http://local').pathname) || 'index.html');
    if (!fs.existsSync(file)) {res.writeHead(404).end(); return;}
    res.setHeader('content-type', ({'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png'})[path.extname(file)] || 'text/plain'); res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({headless: true}), url = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await browser.newPage({viewport:{width:1050,height:900}});
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(fixture,{platform:'windows'});
    await page.goto(url);
    await page.evaluate(() => AieyesApp.ready);
    await page.click('nav [data-page="analysis"]');
    await page.waitForSelector('[data-health="on"]');
    await page.evaluate(() => {
      const days = Array.from({length:30},(_,i) => new Date(Date.UTC(2026,10,i+1)).toISOString().slice(0,10));
      const rows = [];
      for (const [agent, model] of [['codex','alpha'],['codex','beta'],['copilot','gamma']]) {
        for (const i of [0,1,2,6,7,8,9,10,13,14,15,16,17,18,19,20,21,24,25,26,27,28,29]) {
          const v = (model === 'alpha' ? 20 : model === 'beta' ? 50 : 80) + Math.round(9*Math.sin(i));
          const speed = {n:12,min:v-10,p10:v-8,p25:v-4,p50:v-2,mean:v,p75:v+2,p90:v+7,p95:v+9,p99:v+11,max:v+12};
          for (const key of [agent,'']) rows.push({agent:key,model,day:days[i],speed,throughput:agent==='codex'?speed:null,ttft:model==='gamma'?null:{...speed,min:80,p10:250,p25:400,p50:800,mean:1000,p75:1100,p90:1550,p95:1900,p99:2000,max:3500}});
        }
      }
      state.dashboard.modelHealth = {days,rows,defaultModels:{'':'beta',codex:'alpha',copilot:'gamma'}};
    });
    await page.click('[data-health="on"]');
    assert.equal(await page.inputValue('#health-model'),'beta');
    assert.equal(await page.locator('.model-key span').count(),1);
    await page.selectOption('#health-model','');
    await page.evaluate(() => renderAnalysis());
    assert.equal(await page.inputValue('#health-model'),'');
    assert.equal(await page.locator('.health-grid svg').count(),3);
    assert.deepEqual(await page.locator('.health-legend span').allTextContents(),
      ['P50','平均值','P25–P75（纵轴范围）','P10–P90','▲▼越界均值','无样本日期']);
    assert.doesNotMatch(await page.innerText('#content'), /TTFT 优先使用原生记录|粗线为 P50/);
    assert.ok(await page.locator('#health-speed polygon').count()>0);
    assert.ok(await page.locator('#health-speed [stroke-dasharray]').count()>0);
    const plot = page.locator('#health-speed svg');
    const box = await plot.boundingBox();
    await page.mouse.move(box.x+box.width*4/29,box.y+80);
    const tip = page.locator('#heat-tooltip');
    assert.match(await tip.innerText(),/2026-11-05[\s\S]*暂无/);
    await page.mouse.move(box.x+box.width*6/29,box.y+80);
    assert.match(await tip.innerText(),/P99/);
    assert.match(await tip.innerText(),/平均值 47\.0/);
    assert.equal(await page.locator('.health-detail').count(),0);
    const waitPlot = page.locator('#health-ttft svg');
    await waitPlot.hover({position:{x:1,y:100}});
    assert.match(await tip.innerText(),/TTFT \(s\)/);
    assert.match(await tip.innerText(),/平均值 1\.0\b/);
    assert.match(await tip.innerText(),/P50 0\.80/);
    assert.match(await tip.innerText(),/0\.08/);
    assert.match(await tip.innerText(),/3\.5/);
    const scale = page.locator('#health-speed .health-scale');
    const baseline = await scale.innerText();
    const ticks = async selector => (await page.locator(selector + ' .health-scale span').allTextContents()).map(Number);
    assert.deepEqual(await ticks('#health-ttft'), [1.1,.93,.75,.58,.4]);
    assert.deepEqual(await ticks('#health-speed'), [91,70,49,28,7]);
    assert.deepEqual(await ticks('#health-throughput'), [61,47.5,34,20.5,7]);
    await page.evaluate(() => {
      const row = state.dashboard.modelHealth.rows.find(r => !r.agent && r.model === 'alpha');
      row.speed = {...row.speed, p90:500, mean:900, max:10000};
      const low = state.dashboard.modelHealth.rows.find(r => !r.agent && r.model === 'alpha' && r.day.endsWith('-02'));
      low.speed = {...low.speed, min:0, p10:1, mean:5};
      renderAnalysis();
    });
    assert.equal(await scale.innerText(),baseline);
    assert.equal(await plot.locator('[data-overflow="1"]').count(),1);
    assert.equal(await plot.locator('[data-overflow="-1"]').count(),1);
    await plot.hover({position:{x:box.width/29,y:192}});
    assert.match(await tip.innerText(),/▼ 平均值 5\.0/);
    assert.equal(await plot.locator('[data-stat=p50]').first().getAttribute('stroke-width'),'2.6');
    assert.equal(await plot.locator('[data-stat=mean]').first().getAttribute('stroke-width'),'1');
    await plot.hover({position:{x:1,y:8}});
    assert.match(await tip.innerText(),/P50 18\.0[\s\S]*▲ 平均值 900\.0/);
    await page.mouse.move(10,10);
    assert.equal(await tip.isVisible(),false);
    if (process.env.HEALTH_SCREENSHOT) await page.screenshot({path:process.env.HEALTH_SCREENSHOT, animations:'disabled'});
    await page.selectOption('#health-agent','codex');
    assert.equal(await page.inputValue('#health-model'),'alpha');
    assert.equal(await page.locator('#health-model option').count(),3);
    await page.selectOption('#health-model','beta');
    await plot.hover({position:{x:1,y:80}});
    assert.doesNotMatch(await tip.innerText(),/alpha/);
    assert.match(await tip.innerText(),/beta/);
    await page.evaluate(() => {
      for (const r of state.dashboard.modelHealth.rows) {
        if (r.model === 'beta') r.speed = {...r.speed,p25:25,p50:25,p75:25,mean:25};
      }
      renderAnalysis();
    });
    const flat = await ticks('#health-speed');
    assert.ok(flat[0] > 25 && flat[4] < 25 && flat.every(Number.isFinite));
    assert.equal(await plot.locator('[data-overflow]').count(),0);
    await page.selectOption('#health-agent','copilot');
    assert.equal(await page.inputValue('#health-model'),'gamma');
    assert.equal(await page.locator('#health-throughput').count(),0);
    assert.match(await page.innerText('#health-ttft'),/暂无/);
    await page.evaluate(() => {state.refreshState.scan = {busy:true};updateHeadingIndicators();});
    assert.equal(await page.isVisible('#health-calculating'),true);
    assert.equal(await page.isVisible('[data-health-empty]'),false);
    await page.evaluate(() => {state.refreshState.scan.busy=false;updateHeadingIndicators();});
    assert.equal(await page.isVisible('#health-calculating'),false);
    assert.equal(await page.isVisible('[data-health-empty]'),true);
    await page.click('[data-health="off"]');
    await page.waitForSelector('#trend');
    assert.deepEqual(errors,[]);
    console.log('Model health charts, gaps, hover and filters passed');
  } finally {await browser.close(); server.close();}
})().catch(e => {console.error(e); process.exit(1);});
