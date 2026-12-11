const {openGeneralPage} = require('./ui-test-helpers.cjs');
const {commitSettings}=require('./ui-test-helpers.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('../apps/desktop/node_modules/playwright');
const root = path.resolve(__dirname, '../apps/desktop/web');
const notesFixture = require('./fixtures/update-notes.json');
function fixture(notes) {
  const usage={tokens:{input:0,output:0,cacheRead:0,cacheWrite:0},total:0,cost:0,pricedTokens:0,events:0};
  const settings={accounts:[],sources:[],hosts:[],proxy:{mode:'system',url:''},modelMappings:{},refreshSeconds:300,serverRefreshSeconds:10};
  window.updateTest={calls:[],openedLinks:[],next:'current',listeners:{},status:{currentVersion:'1.2.3',latestVersion:null,notes:'',phase:'idle',message:'',automatic:true,prompt:false}};
  window.updateTest.emit=next=>{Object.assign(window.updateTest.status,next);for(const fn of window.updateTest.listeners['updates:status']??[])fn({payload:structuredClone(window.updateTest.status)});};
  window.setInterval=()=>0;
  window.__TAURI__={event:{async listen(name,fn){(window.updateTest.listeners[name]??=[]).push(fn);}},core:{async invoke(command,args){
    const t=window.updateTest;t.calls.push(command);
    if(command==='updates_info')return structuredClone(t.status);
    if(command==='updates_open_link'){t.openedLinks.push(args.url);return;}
    if(command==='updates_preferences'){t.status.automatic=args.automatic;return structuredClone(t.status);}
    if(command==='updates_later'){t.status.prompt=false;return structuredClone(t.status);}
    if(command==='updates_check'){
      t.emit({phase:'checking',message:'正在检查更新…',prompt:false});await new Promise(resolve=>setTimeout(resolve,60));
      t.emit(t.next==='current'?{phase:'current',message:'已是最新版本 v1.2.3',latestVersion:'1.2.3'}:t.next==='newer'?{phase:'current',message:'当前版本 v1.2.3 高于最新稳定版 v1.0.0',latestVersion:'1.0.0'}:t.next==='error'?{phase:'error',message:'更新连接失败'}:{phase:'available',message:'发现新版本 v1.2.4',latestVersion:'1.2.4',notes,prompt:true});
      return structuredClone(t.status);
    }
    if(command==='updates_download'){t.emit({phase:'available',message:'更新包已就绪'});return structuredClone(t.status);}
    if(command==='updates_install'){
      t.emit({phase:'downloading',message:'正在下载更新…',downloaded:1024,total:4096,prompt:false});
      await new Promise(resolve=>setTimeout(resolve,150));
      t.emit({phase:'error',message:'更新未完成：签名校验失败'});return structuredClone(t.status);
    }
    if(command==='desktop_info')return {platform:'linux',mode:'tray',effectiveMode:'tray',sessions:[],summary:'无活跃会话'};
    if(command!=='engine_call')return {};
    t.calls.push(args.method);
    switch(args.method){
      case 'operations.prepareUpdate':case 'operations.status':return {preparing:true,protected:t.protected??[],active:0};
      case 'operations.resume':return {preparing:false,protected:[],active:0};
      case 'hello':return {version:'1.2.3'};
      case 'settings.get':return structuredClone(settings);
      case 'settings.patch':if(t.saveFails)throw new Error('模拟自动保存失败');Object.assign(settings,structuredClone(args.params.settings));return structuredClone(settings);
      case 'dashboard':return {summary:usage,quotas:[],sources:[],models:[],dayModels:[],modelOptions:[],trendDays:[],heatmap:[],pricingGaps:[]};
      case 'sources.scan':case 'prices.list':return [];
      default:return {};
    }
  }}};
}
(async()=>{
  const server=http.createServer((req,res)=>{if(require('./ui-test-helpers.cjs').serveFont(req,res))return;const name=path.basename(new URL(req.url,'http://localhost').pathname)||'index.html';const file=path.join(root,name);if(!fs.existsSync(file)){res.writeHead(404);res.end();return;}res.setHeader('content-type',({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[path.extname(file)]||'text/plain');res.end(fs.readFileSync(file));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({headless:true});const page=await browser.newPage({locale:'zh-CN'});const errors=[],externalRequests=[];page.on('pageerror',e=>errors.push(String(e)));page.on('request',r=>{if(new URL(r.url()).hostname==='example.invalid')externalRequests.push(r.url());});await page.addInitScript(fixture,notesFixture.markdown);
    await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>window.AieyesUpdates&&state.settings&&!state.busy);
    await page.evaluate(()=>{state.page='settings';state.settingsTab='general';state.generalTab='updates';renderSettings();});
    assert.match(await page.locator('#update-current').textContent(),/1\.2\.3/);
    await page.locator('#updates').click();await page.waitForFunction(()=>document.querySelector('#update-result').textContent.includes('已是最新'));
    assert.equal(await page.locator('#update-dialog[open]').count(),0);
    await page.evaluate(()=>updateTest.next='newer');await page.locator('#updates').click();await page.waitForFunction(()=>document.querySelector('#update-result').textContent.includes('高于'));
    await page.evaluate(()=>updateTest.next='available');await page.locator('#updates').click();await page.waitForSelector('#update-dialog[open]');
    assert.match(await page.locator('#update-versions').textContent(),/1\.2\.3.*1\.2\.4/);
    const notes=page.locator('#update-notes');
    assert.equal(await notes.locator('h1').innerText(),'Aieyes 更新');
    assert.equal(await notes.locator('h2').innerText(),'改进与修复');
    assert.equal(await notes.locator('p > strong').first().innerText(),'粗体');
    assert.equal(await notes.locator('em').innerText(),'强调');
    assert.equal(await notes.locator('s').innerText(),'删除线');
    assert.equal(await notes.locator('ul ul > li').innerText(),'嵌套项目');
    assert.equal(await notes.locator('ol').getAttribute('start'),'3');
    assert.match(await notes.locator('blockquote').innerText(),/已有配置/);
    assert.equal(await notes.locator('pre code').innerText(),"echo '**literal** <script>code()</script>'\n");
    assert.equal(await notes.locator('pre strong').count(),0,'Fenced code stays literal');
    assert.deepEqual(await notes.locator('th').allTextContents(),['平台','状态']);
    assert.equal(await notes.locator('tbody strong').innerText(),'已修复');
    assert.equal(await notes.locator('hr').count(),1);
    assert.equal(await notes.locator('script,img,iframe,style').count(),0);
    assert.equal(await notes.locator('a').count(),1,'Only safe web links are interactive');
    assert.equal(await page.evaluate(()=>globalThis.updateNotesExecuted),undefined);
    assert.deepEqual(externalRequests,[],'Release notes do not fetch remote images');
    const beforeLink=page.url();await notes.locator('a').click();
    assert.deepEqual(await page.evaluate(()=>updateTest.openedLinks),[notesFixture.link]);
    assert.equal(page.url(),beforeLink,'Links open through the native browser command');
    assert(await page.evaluate(()=>{const notes=document.querySelector('#update-notes'),heading=notes.querySelector('h1');notes.scrollTop=40;const top=notes.scrollTop;updateTest.emit({message:'更新包已就绪'});return heading===notes.querySelector('h1')&&notes.scrollTop===top;}),'Status updates preserve the rendered notes and scroll position');
    const previews=path.resolve(__dirname,'../.local/ui-previews');fs.mkdirSync(previews,{recursive:true});
    for(const platform of ['windows','linux'])for(const theme of ['light','dark'])for(const width of [360,1120]){
      await page.setViewportSize({width,height:800});
      await page.evaluate(({platform,theme})=>{document.documentElement.dataset.platform=platform;document.documentElement.dataset.theme=theme;document.querySelector('#update-notes').scrollTop=0;},{platform,theme});
      const layout=await notes.evaluate(el=>({overflow:el.scrollWidth>el.clientWidth+1,height:el.clientHeight,scroll:el.scrollHeight,dialog:el.closest('dialog').getBoundingClientRect().toJSON()}));
      assert(!layout.overflow&&layout.scroll>layout.height&&layout.dialog.x>=0&&layout.dialog.right<=width,`${platform} ${theme} ${width}: update notes fit and scroll`);
      await page.locator('#update-dialog').screenshot({path:path.join(previews,`updates-markdown-${platform}-${theme}-${width}.png`),animations:'disabled'});
    }
    await page.setViewportSize({width:1280,height:800});
    await page.evaluate(()=>{document.documentElement.dataset.theme='light';document.documentElement.dataset.platform='linux';});
    const published=fs.readFileSync(path.resolve(__dirname,'../docs/release-notes/v0.2.19.md'),'utf8');
    await page.evaluate(notes=>updateTest.emit({notes}),published);
    assert.deepEqual(await notes.locator('h2').allTextContents(),['中文','English']);
    assert.equal(await notes.locator('li').count(),12);
    assert.equal(await notes.locator('li > strong').count(),12);
    await page.locator('#update-dialog').screenshot({path:path.join(previews,'updates-markdown-published.png'),animations:'disabled'});
    await page.evaluate(()=>updateTest.emit({notes:''}));
    assert.equal(await notes.locator('p').innerText(),'此版本包含改进与修复。');
    await page.evaluate(notes=>updateTest.emit({notes}),notesFixture.markdown);
    await page.locator('#update-later').click();assert.equal(await page.locator('#update-dialog[open]').count(),0);
    await openGeneralPage(page, 'refresh');
    await page.evaluate(()=>updateTest.saveFails=true);await page.locator('#field-refreshSeconds').fill('123');await commitSettings(page);assert.equal(await page.evaluate(()=>state.settings.refreshSeconds),300);
    await openGeneralPage(page, 'updates');await page.locator('#update-view').click();await page.locator('#update-install').click();
    assert.match(await page.locator('#update-message').textContent(),/保存应用设置/);
    await page.locator('#update-preparation-actions button').filter({hasText:'保存并更新'}).click();
    await page.waitForFunction(()=>!document.querySelector('#update-dialog').open);
    assert.equal(await page.evaluate(()=>AieyesUpdates.busy),false);
    await openGeneralPage(page, 'refresh');
    assert.equal(await page.locator('#field-refreshSeconds').inputValue(),'123');
    assert.equal(await page.evaluate(()=>updateTest.calls.filter(x=>x==='updates_install').length),0);
    await page.evaluate(()=>updateTest.saveFails=false);await page.locator('#field-refreshSeconds').fill('124');await commitSettings(page);await page.waitForFunction(()=>state.settings.refreshSeconds===124);
    await openGeneralPage(page, 'updates');
    await page.evaluate(()=>{state.serverBusy=true;state.busy=true;updateTest.protected=['settings.save'];});await page.locator('#update-view').click();await page.locator('#update-install').click();
    await page.waitForFunction(()=>document.querySelector('#update-message').textContent.includes('settings.save'));
    assert(await page.evaluate(()=>updateTest.calls.includes('updates_download')),'Download starts while background work is running');
    assert.equal(await page.evaluate(()=>updateTest.calls.filter(x=>x==='updates_install').length),0);
    await page.locator('#update-later').click();await page.waitForFunction(()=>!AieyesUpdates.busy);
    assert(await page.evaluate(()=>updateTest.calls.includes('operations.resume')),'Cancelling preparation restores scheduling');
    await page.evaluate(()=>updateTest.protected=[]);
    await page.locator('#update-install').click();
    await page.waitForFunction(()=>document.querySelector('#update-message').textContent.includes('签名校验失败'));
    assert.equal(await page.evaluate(()=>AieyesUpdates.busy),false);
    assert.equal(await page.evaluate(()=>updateTest.calls.filter(x=>x==='updates_install').length),1,'Background tasks do not block installation');
    await page.evaluate(()=>{state.busy=false;state.serverBusy=false;});
    assert.equal(await page.locator('#update-install').textContent(),'重新检查');
    await page.locator('#update-later').click();await page.locator('#updates-automatic').uncheck();assert.equal(await page.evaluate(()=>updateTest.status.automatic),false);
    await page.evaluate(()=>updateTest.next='error');await page.locator('#updates').click();await page.waitForFunction(()=>document.querySelector('#update-result').textContent.includes('连接失败'));
    assert.deepEqual(errors,[]);
    await page.screenshot({path:path.join(previews,'updates-settings.png')});
    console.log('Update UI: Markdown, safe browser links, light/dark narrow layouts, preserved scrolling, current/newer/new versions, deferral, unsaved settings, progress, signature failure, errors and automatic preference passed');
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
