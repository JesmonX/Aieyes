const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('../apps/desktop/node_modules/playwright');
function fixture(){
  window.setInterval=()=>0;
  const settings={version:7,agents:[{provider:'codex',enabled:true,machineIds:['local','local','server','offline','paused']}],accounts:[{id:'a',provider:'codex',name:'个人',quotaEnabled:true},{id:'b',provider:'codex',name:'工作',quotaEnabled:true},{id:'old',provider:'codex',name:'归档',archived:true,quotaEnabled:true}],sources:[{id:'local',name:'本机目录',provider:'codex',path:'/local',codexHomeId:'h1',accountId:'',enabled:true},{id:'remote',name:'服务器目录',provider:'codex',path:'/remote',codexHomeId:'h2',accountId:'',hostId:'server',enabled:true},{id:'offline',name:'离线目录',provider:'codex',path:'/offline',codexHomeId:'h3',accountId:'',hostId:'offline',enabled:true}],hosts:[{id:'server',name:'144 服务器',enabled:true},{id:'offline',name:'离线服务器',enabled:true},{id:'paused',name:'已停用',enabled:false}],modelMappings:{},proxy:{mode:'direct'},refreshSeconds:300,serverRefreshSeconds:10};
  const summary={tokens:{input:0,output:0,cacheRead:0,cacheWrite:0},total:0,cost:0,pricedTokens:0,events:0};
  window.targetsTest={calls:[],linked:false,holdOffline:true,settings};
  const t=targetsTest;
  t.usingWork=false;t.holdStatus=false;
  function statusRows(){return settings.accounts.flatMap(a=>['local','local-copy','remote','offline'].map(sourceId=>({accountKey:'codex:'+a.id,sourceId,machineId:sourceId.startsWith('local')?'local':sourceId==='remote'?'server':'offline',current:sourceId==='offline'?null:sourceId==='remote'&&(t.usingWork?a.id==='b':a.id==='a'),credential:sourceId==='offline'?null:sourceId==='remote',error:sourceId==='offline'?'离线':null})));}
  function rows(){return settings.accounts.filter(a=>!a.archived).flatMap(a=>settings.sources.map(s=>({accountKey:'codex:'+a.id,accountName:a.name,provider:'codex',sourceId:s.id,sourceName:s.name,path:s.path,machineId:s.hostId||'local',machineName:s.hostId?settings.hosts.find(h=>h.id===s.hostId).name:'本机',bound:s.id!=='offline'&&(s.id!=='remote'||t.linked),canDraft:s.id!=='offline'&&(s.id!=='remote'||t.linked),draftReason:s.id==='remote'&&!t.linked?'请先将账户档案关联到账户':null,profileId:s.id==='offline'||s.id==='remote'&&!t.linked?null:s.codexHomeId+':'+a.id,current:s.id==='remote'&&a.id==='a',credential:s.id==='offline'?null:s.id==='remote'?true:false,canWake:s.id!=='offline'&&(s.id!=='remote'||t.linked),canSwitch:s.id==='remote'&&a.id==='b'&&t.linked})));}
  window.__TAURI__={event:{async listen(){return()=>{};}},window:{getCurrentWindow:()=>({async isMaximized(){return false;},async onResized(){return()=>{};}})},core:{async invoke(command,args){
    if(command==='desktop_info')return {page:'agent',platform:'windows',mode:'floating',effectiveMode:'floating',sessions:[],summary:'Idle',panelOpen:true};
    if(command!=='engine_call')return {};
    const {method,params}=args;t.calls.push({method,params});
    if(method==='hello')return {version:'fixture'};
    if(method==='settings.get')return structuredClone(settings);
    if(method==='accounts.status.get')return statusRows();
    if(method==='accounts.status.refresh'){const row=statusRows().find(r=>r.accountKey===params.accountKey&&r.sourceId===params.sourceId);if(t.holdStatus)await new Promise(resolve=>t.releaseStatus=resolve);return row;}
    if(method==='accounts.targets')return (t.onlyRemote?rows().filter(r=>r.sourceId==='remote'):rows()).filter(r=>!params.accountKey||r.accountKey===params.accountKey);
    if(method==='codexAuth.inspect'){
      if(params.sourceId==='offline')throw new Error('离线，可重试');
      if(params.sourceId==='remote'&&t.linked)return {storageMode:'file',processes:[],profiles:[{id:'a',name:'个人',current:true,identity:{key:'k-a',email:'a@example.test',plan:'plus',workspace:'w'}},{id:'b',name:'工作',current:false,identity:{key:'k-b',email:'b@example.test',plan:'pro',workspace:'w'}}]};
      return {storageMode:'file',processes:[],profiles:[]};
    }
    if(method==='codexAuth.switch.prepare')return {operationId:'prep-'+params.profileId,profileId:params.profileId,status:'prepared',processes:[]};
    if(method==='codexAuth.reconcile'){
      if(params.sourceId==='offline'){
        if(t.holdOffline)await new Promise(resolve=>t.releaseOffline=()=>{t.holdOffline=false;resolve();});
        throw new Error('离线，可重试');
      }
      if(params.sourceId==='remote'){if(t.failRemote)throw new Error('Codex CLI 不可用');t.linked=true;}
      return {settings,issues:t.reconcileIssue&&params.sourceId==='local'?[{sourceId:'local',message:'未找到 Codex CLI <fixture>'}]:[]};
    }
    if(method==='wakeups.probe')return new Promise(resolve=>t.releaseProbe=()=>resolve({models:[{id:'STALE',efforts:['high']}],recommendedModel:'STALE',efforts:['high'],timezone:'UTC',message:'OLD'}));
    if(method==='wakeups.save')return {task:params.task};
    if(method==='dashboard')return {summary,quotas:settings.accounts.filter(a=>!a.archived).map(a=>({provider:'codex',accountId:a.id,name:a.name,windows:[],updatedAt:Date.now()/1000,origin:'live'})),sources:[],models:[],dayModels:[],modelOptions:[],trendDays:[],heatmap:[],pricingGaps:[]};
    return [];
  }}};
}
(async()=>{
  const root=path.resolve(__dirname,'../apps/desktop/web');
  const server=http.createServer(require('./ui-test-helpers.cjs').serveWebRoot(root));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({locale:'zh-CN',reducedMotion:'reduce'}),errors=[];page.on('pageerror',e=>errors.push(String(e)));await page.addInitScript(fixture);await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>typeof state!=='undefined'&&state.dashboard&&!state.busy);
    assert.equal(await page.locator('[data-switch-account="codex:old"]').count(),0);
    for(const key of ['codex:a','codex:b'])await page.locator('[data-quota="'+key+'"] > details > summary').click();
    await page.locator('[data-device-counts="codex:a"] .device-chip[title*="144 服务器 · 正在使用"]').waitFor();
    assert.equal(await page.locator('[data-device-counts="codex:b"] .device-chip[title*="正在使用"]').count(),0);
    assert.match(await page.locator('[data-device-counts="codex:b"] .device-chip[title*="待确认"]').evaluate(el=>el.title),/离线服务器 · 状态待确认/);
    // Font swaps and viewport reflow can otherwise be measured on different frames.
    await page.evaluate(()=>document.fonts.ready);
    await page.setViewportSize({width:450,height:720});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    fs.mkdirSync(path.resolve(__dirname,'../.local/ui-previews'),{recursive:true});await page.screenshot({path:path.resolve(__dirname,'../.local/ui-previews/device-counts.png')});
    const switchBox=await page.locator('[data-switch-account="codex:b"]').boundingBox(),countsBox=await page.locator('[data-device-counts="codex:b"]').boundingBox();
    assert(countsBox.y>=switchBox.y+switchBox.height||countsBox.x>=switchBox.x+switchBox.width,'the complete device tag row wraps beneath the switch button when needed');
    assert(await page.locator('[data-device-counts="codex:b"] .device-chip').evaluateAll(chips=>chips.every(el=>el.scrollHeight<=el.clientHeight+1)),'device tags stay on one line each');
    assert(countsBox.x+countsBox.width<=450,'counts fit the narrow panel');
    await page.waitForFunction(()=>targetsTest.calls.filter(c=>c.method==='accounts.status.refresh').length>=6);
    await page.waitForFunction(()=>!AieyesAgentSettings.statusBusy);
    // A source refresh supersedes an older global observation without changing the page.
    await page.evaluate(()=>{targetsTest.holdStatus=true;void AieyesAgentSettings.refreshStatuses(true);});
    await page.waitForFunction(()=>targetsTest.releaseStatus);
    await page.evaluate(async()=>{targetsTest.holdStatus=false;targetsTest.usingWork=true;await AieyesAgentSettings.refreshCodexSource('remote');targetsTest.releaseStatus();});
    await page.locator('[data-device-counts="codex:b"] .device-chip[title*="144 服务器 · 正在使用"]').waitFor();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('[data-device-counts="codex:a"] .device-chip[title*="正在使用"]').count(),0,'late status cannot restore the previous account');

    await page.evaluate(()=>{AieyesCodexAuth.open=(a,b,c,done)=>{targetsTest.opened=[a,b,c];targetsTest.completed=done;};AieyesCodexAuth.html=()=>'<p>登录或切换确认</p>';AieyesCodexAuth.bind=()=>{};});
    await page.locator('[data-switch-account="codex:b"]').click();
    const remoteTile=page.locator('#account-targets [data-switch-source="remote"]');
    const workTile=page.locator('#account-targets [data-switch-account-item="codex:b"]');
    await remoteTile.waitFor({state:'visible'});
    await workTile.waitFor({state:'visible'});
    await page.waitForFunction(()=>document.querySelector('#account-targets [data-switch-source="remote"]')?.getAttribute('aria-pressed')==='true');
    assert.equal(await workTile.getAttribute('aria-pressed'),'true','clicked account card is preselected');
    await page.locator('#account-targets [data-switch-action="commit"]:not([disabled])').waitFor();
    assert.equal(await page.locator('#account-targets [data-switch-action="commit"]').isEnabled(),true,'offline machine does not block a ready machine');
    // Exercise both scroll panes with more entries than fit at natural height.
    for(const width of [1100,450]){
      await page.setViewportSize({width,height:720});
      const panes=await page.locator('#account-targets .switch-tile-list').evaluateAll(lists=>lists.map(list=>{
        const copies=Array.from(list.children,tile=>tile.cloneNode(true));
        list.append(...copies);
        const fits=[...list.children].every(tile=>{
          const box=tile.getBoundingClientRect();
          return [...tile.children].every(child=>{
            const rect=child.getBoundingClientRect();
            return rect.top>=box.top && rect.bottom<=box.bottom;
          });
        });
        list.scrollTop=list.scrollHeight;
        const reachable=list.scrollTop>0 && list.lastElementChild.getBoundingClientRect().bottom<=list.getBoundingClientRect().bottom+1;
        list.scrollTop=0;
        copies.forEach(tile=>tile.remove());
        return {fits,reachable};
      }));
      assert.deepEqual(panes,[{fits:true,reachable:true},{fits:true,reachable:true}],'machine and account cards contain their content and scroll to the last entry');
    }
    await page.evaluate(()=>targetsTest.releaseOffline());
    await page.locator('#target-refresh:not([disabled])').waitFor();
    await page.evaluate(()=>targetsTest.reconcileIssue=true);
    await page.locator('#target-refresh').click();
    await page.locator('#target-refresh:not([disabled])').waitFor();
    assert.match(await page.locator('#account-targets .error').allTextContents().then(v=>v.join('\n')),/本机：未找到 Codex CLI <fixture>/);
    assert.match(await page.locator('#account-targets .error').allTextContents().then(v=>v.join('\n')),/离线服务器：离线，可重试/);
    await page.locator('#account-targets [data-switch-source="local"]').click();
    await page.locator('#account-targets [data-switch-action="login"]').click();
    assert.deepEqual(await page.evaluate(()=>targetsTest.opened),['b','local','login']);
    await page.locator('#target-back').click();
    await page.locator('#target-close').click();
    await page.evaluate(()=>{state.page='settings';state.settingsTab='accounts';renderSettings();});
    // Settings account rows show one tag per machine instead of the a/b counts.
    await page.locator('[data-account-summary="codex:b"] .device-chip').nth(2).waitFor();
    const chips=await page.locator('[data-account-summary="codex:b"] .device-chip').evaluateAll(rows=>rows.map(row=>row.dataset.state));
    assert.equal(chips.length,3,'one tag per enabled machine');assert.equal(chips.filter(state=>state==='using').length,1,'the machine using the account says so');assert(chips.includes('pending'),'an unconfirmed machine is marked as such');
    await page.evaluate(()=>{targetsTest.settings.hosts.find(h=>h.id==='offline').enabled=false;AieyesAgentSettings.accept(structuredClone(targetsTest.settings));state.page='agent';render();});
    await page.locator('[data-device-counts="codex:b"] .device-chip[data-state="using"][title="144 服务器 · 正在使用"]').waitFor();
    assert.equal(await page.locator('[data-device-counts="codex:b"] .device-chip').count(),2,'disabling offline machine removes overflow tag');
    await page.evaluate(()=>{targetsTest.settings.hosts.find(h=>h.id==='offline').enabled=true;AieyesAgentSettings.accept(structuredClone(targetsTest.settings));render();});
    await page.evaluate(()=>{state.page='settings';state.settingsTab='wakeups';renderSettings();});await page.locator('#wake-add:not([disabled])').click();
    await page.locator('#wake-account').selectOption('codex:a');await page.locator('#wake-source').selectOption('remote');
    assert.equal(await page.locator('[name=codexProfileId]').inputValue(),'h2:a','server login is selectable after reconciliation');
    await page.locator('#wake-probe').click();await page.waitForFunction(()=>targetsTest.releaseProbe);
    await page.locator('#wake-account').selectOption('codex:b');await page.evaluate(()=>targetsTest.releaseProbe());
    await page.waitForFunction(()=>!document.querySelector('#wake-probe').disabled);
    assert.equal(await page.locator('#wake-model').inputValue(),'','old model response cannot cross accounts');
    assert.equal(await page.locator('#wake-models option').count(),0);
    await page.locator('#wake-source').selectOption('remote');await page.locator('#wake-model').fill('chosen');await page.locator('#editor-form button[type=submit]').click();
    await page.waitForFunction(()=>!document.querySelector('#editor').open);
    const saved=await page.evaluate(()=>targetsTest.calls.find(c=>c.method==='wakeups.save').params.task);
    assert.equal(saved.sourceId,'remote');assert.equal(saved.codexProfileId,'h2:b');
    await page.evaluate(()=>{targetsTest.linked=false;targetsTest.failRemote=true;AieyesAccountTargets.open('codex:a');});
    await page.locator('#account-targets [data-switch-source="remote"]').click();
    await page.locator('#account-targets [data-switch-action="login"]').getByText('完成关联',{exact:true}).waitFor();
    await page.locator('#target-refresh:not([disabled])').waitFor();
    assert.match(await page.locator('#account-targets .switch-preflight').innerText(),/正在使用/);
    assert.match(await page.locator('#account-targets .switch-preflight').innerText(),/请先将账户档案关联到账户/);
    await page.screenshot({path:path.resolve(__dirname,'../.local/ui-previews/codex-target-unbound.png')});
    await page.locator('#account-targets [data-switch-action="login"]').click();
    assert.deepEqual(await page.evaluate(()=>targetsTest.opened),['a','remote','login']);
    await page.locator('#target-close').click();
    // Stale completion callback from an earlier embedded login must not close a new switcher.
    await page.evaluate(()=>{targetsTest.onlyRemote=false;targetsTest.linked=false;targetsTest.failRemote=false;targetsTest.reconcileIssue=false;targetsTest.opened=null;AieyesAccountTargets.open('codex:b');});
    await page.locator('#account-targets [data-switch-source="local"]').click();
    await page.locator('#account-targets [data-switch-action="login"]').click();
    assert.equal(await page.locator('#target-back').count(),1);
    await page.evaluate(()=>{targetsTest.oldCompletion=targetsTest.completed;return true;});
    await page.locator('#target-close').click();
    await page.evaluate(()=>AieyesAccountTargets.open('codex:a'));
    await page.evaluate(()=>targetsTest.oldCompletion({kind:'switch'}));
    assert(await page.locator('#account-targets').evaluate(el=>el.open),'stale completion must not close a new chooser');
    await page.locator('#target-close').click();
    // Returning from association preserves the entire wakeup editor, including unsaved text.
    await page.evaluate(()=>{targetsTest.onlyRemote=false;targetsTest.linked=false;state.page='settings';state.settingsTab='wakeups';renderSettings();});
    await page.locator('#wake-add:not([disabled])').click();
    await page.locator('#wake-account').selectOption('codex:b');
    await page.locator('#wake-source').selectOption('remote');
    await page.locator('#wake-model').fill('keep-model');
    await page.locator('[name=prompt]').fill('keep unsaved prompt');
    await page.locator('#wake-manage-account').click();
    await page.locator('#account-targets [data-switch-source="local"]').click();
    await page.locator('#account-targets [data-switch-action="login"]').click();
    await page.evaluate(()=>targetsTest.completed({kind:'bind'}));
    await page.waitForFunction(()=>!document.querySelector('#account-targets').open);
    assert(await page.locator('#editor').evaluate(el=>el.open));
    assert.equal(await page.locator('#wake-model').inputValue(),'keep-model');
    assert.equal(await page.locator('[name=prompt]').inputValue(),'keep unsaved prompt');
    assert.deepEqual(errors,[]);
    console.log('Account targets: deduplicated device counts, settings parity, offline/paused devices, late status rejection, independent machines, archived eligibility, login/switch routing, reconciled wakeup selection and stale capabilities passed');
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
