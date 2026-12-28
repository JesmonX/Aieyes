const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require('../apps/desktop/node_modules/playwright');
function fixture(){
  window.setInterval=()=>0;
  const at=Date.now()/1000,groups=['Gemini Models','Claude and GPT Models','Future Models','Gemini 4 Argon'];
  const q={provider:'antigravity',accountId:'legacy-shared',sourceId:'agy-source',name:'Antigravity',identity:{key:'google:fixture',email:'a.very.long.account.name.for.layout.verification@example.test',subscription:'Google AI Ultra',checkedAt:at,stale:false},plan:'Google AI Ultra',updatedAt:at,origin:'live',windows:[groups[1],groups[2],groups[0],groups[3]].flatMap(group=>(group==='Gemini 4 Argon'?[10080]:[300,10080]).map(minutes=>({id:group+':'+minutes,name:group+' · '+(minutes===300?'5h':'7d'),groupId:group,groupName:group,windowMinutes:minutes,usedPercent:20,resetsAt:at+minutes*60})))};
  const codex={...q,provider:'codex',accountId:'c',sourceId:'c',name:'Codex',plan:'pro',windows:[],credits:{hasCredits:true,unlimited:false,balance:'1000'}};
  const record=(group,value)=>({id:group,accountKey:'antigravity:legacy-shared',groupId:group,windowId:group+':300',windowName:group+' · 5h',valuationMode:'fiveHour',status:'completed',sourceIds:['agy-source'],sourceNames:['CLI'],startedAt:at-100,checkpointAt:at,consumedPercent:10,cost:1,totalTokens:100,pricedTokens:100,fiveHourValue:value,weeklyValue:value*6,weeklyDirectValue:value*6,weeklyRatioValue:value*5,calculationNote:'分组估值',prices:[]});
  const settings={version:2,accountAliases:{'agy:shared':'antigravity:legacy-shared'},accounts:[q,codex].map(q=>({id:q.accountId,name:q.name,provider:q.provider,quotaEnabled:true})),sources:[q,codex].map(q=>({id:q.sourceId,provider:q.provider,accountId:q.accountId,name:q.name,path:'/fixture',enabled:true})),hosts:[],modelMappings:{},proxy:{mode:'direct',url:''},refreshSeconds:300,serverRefreshSeconds:10};
  const empty={tokens:{input:0,output:0,cacheRead:0,cacheWrite:0},total:0,cost:0,pricedTokens:0,events:0};
  window.agyFixture={settings,q,records:[record(groups[0],10),record(groups[1],100),record(groups[3],777)],calls:[]};
  localStorage.setItem('aieyes.panel.accounts.v2',JSON.stringify({version:2,providers:{agy:{mode:'custom',keys:['agy:shared']}}}));
  localStorage.setItem('quota.expanded.v2.panel.agy:shared','false');
  localStorage.setItem('aieyes.panel.view',JSON.stringify({provider:'agy',accountKey:'agy:shared'}));
  window.__TAURI__={event:{async listen(){return ()=>{};}},window:{getCurrentWindow:()=>({async isMaximized(){return false;},async onResized(){return ()=>{};}})},core:{async invoke(command,args){
    if(command==='desktop_info')return {platform:'windows',mode:'floating',effectiveMode:'floating',panelOpen:true,sessions:[]};
    if(command!=='engine_call')return {};
    const f=agyFixture,{method,params}=args;f.calls.push({method,params});
    if(method.startsWith('agyOrchestrator.')){
      const config=f.orchestrator??={connections:[],linkedAccounts:[],apiProviders:[],googleSubscriptionId:'',planner:'',executor:'',command:'fixture --agy-orchestrator'};
      if(method==='agyOrchestrator.siwc.start'){
        f.siwcOp={operationId:'siwc-op-1',subscriptionId:params.subscriptionId,status:'waiting',authUrl:'https://auth.openai.com/oauth/authorize?client_id=dynamic_agent_client&state=fixture',polls:0};
        return structuredClone(f.siwcOp);
      }
      if(method==='agyOrchestrator.siwc.status'){
        if(f.siwcOp && f.siwcOp.operationId===params.operationId){
          f.siwcOp.polls++;
          if(f.siwcOp.polls>=1){
            f.siwcOp.status='succeeded';
            const acc=config.linkedAccounts.find(a=>a.id===f.siwcOp.subscriptionId);
            if(acc){acc.siwcStatus='connected';acc.siwcSharing=true;acc.siwcEmail='codex@example.test';}
          }
          return structuredClone(f.siwcOp);
        }
        return {operationId:params.operationId,status:'failed',error:'missing'};
      }
      if(method==='agyOrchestrator.siwc.cancel'){
        if(f.siwcOp) f.siwcOp.status='cancelled';
        return {ok:true,status:'cancelled'};
      }
      if(method==='agyOrchestrator.add'){
        const {apiKey,...row}=params;
        if(row.subscriptionId && Array.isArray(row.models)){
          const acc=config.linkedAccounts.find(a=>a.id===row.subscriptionId);
          if(acc) acc.models=[...row.models];
        }else if(row.subscriptionId && !row.model){
          config.linkedAccounts.push({id:row.subscriptionId,provider:'codex',name:'Codex B',models:[],siwcStatus:'disconnected',siwcSharing:false});
        }else if(row.providerId && Array.isArray(row.models)){
          const prov=config.apiProviders.find(p=>p.id===row.providerId);
          config.connections=config.connections.filter(c=>c.providerId!==row.providerId);
          for(const model of row.models){
            config.connections.push({id:'conn_'+model,model,providerId:row.providerId,baseUrl:prov.baseUrl,wireApi:prov.wireApi,contextTokens:row.contextTokens||128000,effort:''});
          }
        }else if(!row.subscriptionId && !row.providerId && !row.model && row.baseUrl){
          config.apiProviders.push({id:'prov1234',name:row.name||'',displayName:row.name||'api.example.com',baseUrl:row.baseUrl,wireApi:row.wireApi,hasKey:!!apiKey});
        }else{
          config.connections.push({...row,id:'test1234'});
        }
      }
      if(method==='agyOrchestrator.roles')Object.assign(config,params);
      if(method==='agyOrchestrator.remove'){
        if(params.subscriptionId && params.model){
          const acc=config.linkedAccounts.find(a=>a.id===params.subscriptionId);
          if(acc && Array.isArray(acc.models)) acc.models=acc.models.filter(m=>m!==params.model);
        }else if(params.subscriptionId){
          config.linkedAccounts=config.linkedAccounts.filter(a=>a.id!==params.subscriptionId);
        }else if(params.providerId && params.model){
          config.connections=config.connections.filter(c=>!(c.providerId===params.providerId && c.model===params.model));
        }else if(params.providerId){
          config.apiProviders=config.apiProviders.filter(p=>p.id!==params.providerId);
          config.connections=config.connections.filter(c=>c.providerId!==params.providerId);
        }else if(params.id){
          config.connections=config.connections.filter(c=>c.id!==params.id);
        }
      }
      return {...structuredClone(config),subscriptions:[{name:'Codex A',provider:'codex',id:'first'},{name:'Codex B',provider:'codex',id:'second'}],subscriptionModels:params.subscriptionId?['gpt-6.3-astra','gpt-6.2-sol']:[],providerModels:params.providerId?['provider-alpha','provider-beta']:[],nativeModels:[]};
    }
    if(method==='hello')return {version:'test'};if(method==='settings.get')return settings;
    if(method==='settings.patch'){Object.assign(settings,params.settings);return settings;}
    if(method==='dashboard'||method==='dashboard.status')return {generatedAt:at,summary:empty,quotas:[q,codex],quotaOrder:['antigravity:legacy-shared','codex:c'],quotaEstimates:f.records,automaticEstimateSummaries:f.summaries??[],creditEstimates:[{...record('',1),id:'credit',accountKey:'codex:c',valuePer1000:200}],modelOptions:[],models:[],dayModels:[],trendDays:[],heatmap:[],sources:[],pricingGaps:[]};
    if(method==='quotaEstimates.start'){const group=q.windows.find(w=>w.id===params.windowId).groupId;f.records.unshift({...record(group,15),id:'active',status:'active'});return f.records[0];}
    if(method==='quotaEstimates.stop'){f.records.find(r=>r.id===params.id).status='completed';return {};}
    return [];
  }}};
}
(async()=>{
 const root=path.resolve(__dirname,'../apps/desktop/web'),out=path.resolve(__dirname,'../.local/compact-antigravity/web');fs.mkdirSync(out,{recursive:true});
 const server=http.createServer(require('./ui-test-helpers.cjs').serveWebRoot(root));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({headless:true});
 try{for(const surface of ['index.html','floating.html']){
  const panel=surface==='floating.html',page=await browser.newPage({locale:'zh-CN',viewport:{width:panel?450:1120,height:850}}),errors=[];page.on('pageerror',e=>errors.push(String(e)));await page.addInitScript(fixture);await page.goto(`http://127.0.0.1:${server.address().port}/${surface}`);await page.evaluate(()=>AieyesApp.ready);
  const card=page.locator('[data-quota="antigravity:legacy-shared"]');await card.waitFor();
  assert.deepEqual(await card.locator('.agy-group-head strong').allTextContents(),['Gemini Models','Claude and GPT Models','Future Models','Gemini 4 Argon'],'Gemini is first even when cached windows start with Claude/GPT');
  assert.equal(await card.locator('.subscription-badge').textContent(),'Google AI Ultra');
  assert.equal(await card.locator('.quota-email').textContent(),'a.very.long.account.name.for.layout.verification@example.test');
  assert.equal(await card.locator('.quota-email').getAttribute('title'),'a.very.long.account.name.for.layout.verification@example.test');
  const pref=await page.evaluate(()=>JSON.parse(localStorage.getItem('aieyes.panel.accounts.v2')));assert.deepEqual(pref.providers.antigravity.keys,['antigravity:legacy-shared']);assert(!pref.providers.agy);
  assert.equal(await card.locator('.quota-disclosure').evaluate(el=>el.open),false);
  for(const group of ['Gemini Models','Claude and GPT Models','Future Models','Gemini 4 Argon'])assert.equal(await card.locator('.agy-group').filter({hasText:group}).isVisible(),true,`Folded card retains ${group}`);
  if(panel){assert.equal(await page.evaluate(()=>state.accountKey),'','Panel clears legacy account filters');assert.equal(await page.evaluate(()=>state.provider),'antigravity');assert.equal(await card.locator('details').evaluate(e=>e.open),false);await card.locator('.quota-title').click();}
  if(!await card.locator('.quota-disclosure').evaluate(el=>el.open))await card.locator('.quota-title').click();
  assert(await card.evaluate(el=>Math.abs(el.getBoundingClientRect().width-el.closest('.quota-group').getBoundingClientRect().width)<1),'Expanded AGY card fills its single-account provider group');
  const entries=card.locator('[data-estimate]');assert.equal(await entries.count(),4);
  assert.equal(await entries.nth(3).innerText(),'7d ≈ $4.66K');
  await entries.nth(3).click();assert.equal(await page.locator('#estimate-window').inputValue(),'Gemini 4 Argon:10080');await page.locator('#quota-close').click();
  assert.equal(await entries.nth(0).innerText(),'5h ≈ $10.00 7d ≈ $50.00/$60.00');assert.equal(await entries.nth(1).innerText(),'5h ≈ $100.00 7d ≈ $500.00/$600.00');
  const wrapping=await entries.first().locator('.estimate-inline').evaluate(line=>{
    const parts=[...line.querySelectorAll('.estimate-period')];
    const measure=width=>{
      line.style.flex='0 0 '+width+'px';
      const rects=parts.map(part=>part.getBoundingClientRect());
      return {sameLine:rects[0].top===rects[1].top, fits:line.scrollWidth<=line.clientWidth+1 && parts.every(part=>{
        const range=document.createRange();range.selectNodeContents(part);
        return range.getClientRects().length===1 && part.textContent.includes('≈');
      })};
    };
    const sizes=parts.map(part=>part.getBoundingClientRect().width);
    const result=[measure(Math.ceil(Math.max(...sizes))+3),measure(Math.ceil(sizes[0]+sizes[1])+20)];
    line.style.removeProperty('flex');return result;
  });
  assert.deepEqual(wrapping,[{sameLine:false,fits:true},{sameLine:true,fits:true}]);
  await page.evaluate(()=>{agyFixture.records.push({...agyFixture.records[0],id:'legacy',groupId:null,valuationMode:'weekly',fiveHourValue:null,weeklyRatioValue:null});state.dashboard.quotaEstimates=agyFixture.records;render();});
  await entries.nth(1).click();assert.equal(await page.locator('#estimate-window').inputValue(),'Claude and GPT Models:300');assert.equal(await page.locator('#quota-dialog .estimate-result').count(),2);
  await page.evaluate(async()=>{agyFixture.records[1].checkpointAt++;await loadDashboard();});assert.equal(await page.locator('#estimate-window').inputValue(),'Claude and GPT Models:300');
  await page.locator('#estimate-confirm').check();await page.locator('#estimate-start').click();await page.locator('#estimate-stop').waitFor();
  assert.equal(await page.evaluate(()=>agyFixture.calls.filter(c=>c.method==='quotaEstimates.start').at(-1).params.windowId),'Claude and GPT Models:300');
  await page.locator('#estimate-stop').click();await page.locator('#estimate-start').waitFor();await page.locator('#quota-close').click();
  await entries.nth(2).click();assert.equal(await page.locator('#estimate-start').count(),0);assert.match(await page.locator('#quota-dialog').innerText(),/映射/);await page.locator('#quota-close').click();
  await page.locator('[data-overview-agent=""]').click();await page.waitForFunction(()=>!state.dashboardPending);const credit=page.locator('[data-quota="codex:c"]');if(!await credit.locator('.quota-disclosure').evaluate(el=>el.open))await credit.locator('.quota-title').click();assert.equal(await credit.locator('[data-credit-estimate]').innerText(),'credits 估值（1000 credits ≈ $200.00）');
  assert.doesNotMatch(await credit.innerText(),/历史采样/);
  assert.match(await credit.locator('[data-credit-estimate]').getAttribute('title'),/1000 credits ≈ \$200\.00 USD/);
  await page.evaluate(()=>{
    agyFixture.summaries=[{...agyFixture.records.find(e=>e.groupId==='Gemini Models'),id:'rolling-fixture',kind:'quota',samplingMode:'rolling',status:'active',startedAt:1,sampleCount:12,fiveHourValue:25,weeklyValue:150,weeklyRatioValue:125,calculationNote:'滚动估值 · 最近 90 天 · 权重每 7 天减半 · 12 个有效额度片段'}];
    state.dashboard.automaticEstimateSummaries=agyFixture.summaries;render();
  });
  assert.equal(await entries.nth(0).innerText(),'5h ≈ $25.00 7d ≈ $125.00/$150.00');
  assert.doesNotMatch(await card.innerText(),/有效片段|历史采样/);
  assert.match(await entries.nth(0).getAttribute('title'),/权重每 7 天减半/);
  assert.doesNotMatch(await entries.nth(0).getAttribute('title'),/12 个/);
  assert.doesNotMatch(await entries.nth(1).getAttribute('title'),/历史采样/);
  await entries.nth(0).click();
  const rolling=page.locator('#quota-dialog .estimate-result').filter({hasText:'滚动估值 · 已暂停'});
  assert(await rolling.isVisible());assert.doesNotMatch(await rolling.innerText(),/12 个有效额度片段/);
  await rolling.getByText('计算依据',{exact:true}).click();
  assert.match(await rolling.innerText(),/12 个有效额度片段/);
  await page.locator('#quota-close').click();
  await page.evaluate(()=>{agyFixture.summaries=[];state.dashboard.automaticEstimateSummaries=[];render();});
  for(const theme of ['light','dark'])for(const width of panel?[360,420,450]:[640,1120]){
    await page.emulateMedia({colorScheme:theme});await page.setViewportSize({width,height:850});
    await page.evaluate(()=>{for(const e of agyFixture.records){e.fiveHourValue=987654;e.weeklyRatioValue=987654321;e.weeklyValue=987654321012;}state.dashboard.quotaEstimates=agyFixture.records;render();});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert(await card.evaluate(e=>e.getBoundingClientRect().right<=innerWidth),`${surface} ${width}: card extends beyond viewport`);
    if(panel)assert(await page.locator('.panel-body').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'Panel content must fit without clipping');
    for(const entry of await entries.all())assert(await entry.locator('.estimate-inline').evaluate(e=>e.scrollWidth<=e.clientWidth+1),`${surface} ${width}: ${await entry.innerText()}`);
    await page.evaluate(()=>{document.querySelector('.panel-body')?.scrollTo(0,0);(window.pageScroller?.()??document.scrollingElement).scrollTo(0,0);});
    await page.mouse.move(2,2);
    await page.screenshot({path:path.join(out,`${surface}-${width}-${theme}.png`),fullPage:true});
  }
  if (!panel) {
    const group = name => card.locator('.agy-group').filter({hasText:name});
    await group('Gemini Models').click({button:'right'});
    await page.locator('#account-context').getByRole('menuitem',{name:'不再显示',exact:true}).click();
    await group('Gemini Models').waitFor({state:'detached'});
    assert(await group('Claude and GPT Models').isVisible());
    assert(await group('Gemini 4 Argon').isVisible());
    assert(await page.evaluate(()=>state.settings.accounts.find(a=>a.provider==='antigravity').quotaEnabled));
    assert.equal(await page.evaluate(()=>state.dashboard.quotas.find(q=>q.provider==='antigravity').windows.length),7);
    await page.evaluate(()=>loadDashboard());
    assert.equal(await group('Gemini Models').count(),0);
    await page.evaluate(()=>openSettings({provider:'antigravity',section:'quota-display'}));
    const gemini = page.getByRole('switch',{name:'Gemini Models',exact:true});
    const claude = page.getByRole('switch',{name:'Claude and GPT Models',exact:true});
    assert.equal(await gemini.isChecked(),false);
    assert.equal(await claude.isChecked(),true);
    await claude.uncheck();
    await page.waitForFunction(()=>state.settings.hiddenQuotaTypes.length===2);
    await gemini.check();
    await page.waitForFunction(()=>state.settings.hiddenQuotaTypes.length===1);
    await claude.check();
    await page.waitForFunction(()=>!state.settings.hiddenQuotaTypes.length);
    await page.locator('#agent-section-orchestrator summary').click();
    const orch=page.locator('[data-agy-orchestrator]');
    assert.equal(await orch.locator('[data-discover],[data-roles],[data-launch]').count(),0);
    // Add third-party provider -> auto-opens model manager and loads models
    await page.locator('[data-add-provider]').click();
    await page.locator('#field-name').fill('Example API');
    await page.locator('#field-baseUrl').fill('https://api.example.com/v1');
    await page.locator('#field-apiKey').fill('mock-secret');
    const submit=page.locator('#editor-form button[type=submit]');
    await submit.click();
    await page.locator('#agy-model-list input[value="provider-alpha"]').waitFor();
    await page.locator('#agy-model-list input[value="provider-alpha"]').check();
    await page.locator('#agy-manual-model').fill('custom-model');
    await page.locator('#agy-manual-context').fill('192000');
    await page.locator('#agy-manual-add').click();
    await submit.click();
    await page.waitForFunction(()=>agyFixture.orchestrator.connections.length===2);
    assert.deepEqual(await page.evaluate(()=>agyFixture.orchestrator.connections.map(c=>c.model)),['provider-alpha','custom-model']);
    assert.equal(await page.evaluate(()=>agyFixture.orchestrator.connections[0].contextTokens),192000);
    assert(!(await orch.innerText()).includes('mock-secret'));
    assert(!(await orch.innerText()).includes('Planner'));
    assert(!(await orch.innerText()).includes('Executor'));
    assert(!(await orch.innerText()).includes('复制编排命令'));
    assert.equal(await orch.locator('[data-discover],[data-roles],[data-launch]').count(),0);
    await page.locator('[data-remove-model="conn_provider-alpha"]').click();
    await page.waitForFunction(()=>agyFixture.orchestrator.connections.length===1);
    await page.locator('[data-remove-provider="prov1234"]').click();
    await submit.click();
    await page.locator('[data-picker]').waitFor({state:'detached'});

    // Add Codex subscription -> opens copy-link ChatGPT SIWC authorization -> auto-opens model manager after auth succeeds
    await page.locator('[data-add-subscription]').click();
    await page.locator('#field-subscriptionId').evaluate(el=>{el.value='second';el.dispatchEvent(new Event('change',{bubbles:true}));});
    await submit.click();
    await page.locator('#agy-siwc-dialog').waitFor();
    assert.match(await page.locator('#agy-siwc-url').textContent(),/^https:\/\/auth\.openai\.com\//);
    assert.equal(await page.locator('#agy-siwc-copy').isDisabled(),false);
    await page.locator('#agy-model-list input[value="gpt-6.3-astra"]').waitFor();
    await page.locator('#agy-model-list input[value="gpt-6.3-astra"]').check();
    await submit.click();
    await page.waitForFunction(()=>agyFixture.orchestrator.linkedAccounts[0]?.models?.length===1);
    assert.deepEqual(await page.evaluate(()=>agyFixture.orchestrator.linkedAccounts[0].models),['gpt-6.3-astra']);
    assert.match(await orch.innerText(),/codex@example\.test/);
    assert.equal(await page.locator('[data-remove-sub-model="second"][data-model="gpt-6.3-astra"]').count(),1);
    await page.locator('[data-remove-sub-model="second"][data-model="gpt-6.3-astra"]').click();
    await page.waitForFunction(()=>agyFixture.orchestrator.linkedAccounts[0]?.models?.length===0);
    await page.locator('[data-unlink="second"]').click();
    await submit.click();
    await page.locator('[data-picker]').waitFor({state:'detached'});
    await page.evaluate(()=>navigatePage('agent'));
    await group('Gemini Models').waitFor();

    await page.evaluate(()=>{
      const invoke=window.__TAURI__.core.invoke;
      agyFixture.authWarning=null;agyFixture.identityConfirmed=false;agyFixture.current=null;
      window.__TAURI__.core.invoke=async(command,args)=>{
        if(command==='engine_call' && args.method.startsWith('agyAuth.'))return {id:'auth-fixture',phase:'authenticated',authenticated:true,identityConfirmed:agyFixture.identityConfirmed,current:agyFixture.current,message:'验证成功',metadataError:agyFixture.authWarning,accountStatus:{accountKey:'antigravity:legacy-shared',sourceId:'agy-source',machineId:'local',credential:true,current:true}};
        return invoke(command,args);
      };
      showEditor('Draft','<textarea name="prompt">keep draft</textarea>',async()=>{});
      void openAntigravityLogin('agy-source');
    });
    await page.locator('#agy-verify:not([disabled])').waitFor();
    assert(await page.locator('#agy-login').evaluate(el=>el.open),'existing login remains inspectable');
    await page.locator('#agy-verify').click();
    await page.locator('#agy-verify:not([disabled])').waitFor();
    assert(await page.locator('#agy-login').evaluate(el=>el.open),'authenticated alone does not confirm account identity');
    await page.evaluate(()=>{agyFixture.identityConfirmed=true;agyFixture.current=false;});
    await page.locator('#agy-verify').click();
    await page.locator('#agy-verify:not([disabled])').waitFor();
    assert(await page.locator('#agy-login').evaluate(el=>el.open),'a different confirmed account must remain visible');
    await page.evaluate(()=>{agyFixture.current=true;agyFixture.authWarning='metadata warning';});
    await page.locator('#agy-verify').click();
    await page.locator('#agy-login-metadata').filter({hasText:'metadata warning'}).waitFor();
    assert(await page.locator('#agy-login').evaluate(el=>el.open),'warnings retain the authorization dialog');
    await page.evaluate(()=>agyFixture.authWarning=null);
    await page.locator('#agy-verify').click();
    await page.waitForFunction(()=>!document.querySelector('#agy-login'));
    assert(await page.locator('#editor').evaluate(el=>el.open));
    assert.equal(await page.locator('#editor-form [name=prompt]').inputValue(),'keep draft');
  } else {
    await page.locator('[data-quota-style="tile"]').click();
    const agyTiles = page.locator('button[data-quota-account="antigravity:legacy-shared"]');
    const claude = page.locator('button[data-quota-account="antigravity:legacy-shared"][data-quota-type="window:claude-gpt"]');
    await claude.click({button:'right'});
    await page.locator('#account-context').getByRole('menuitem',{name:'不再显示',exact:true}).click();
    await claude.waitFor({state:'detached'});
    assert.equal(await agyTiles.count(),3);
    assert(await page.evaluate(()=>state.settings.accounts.find(a=>a.provider==='antigravity').quotaEnabled));
  }
  assert.deepEqual(errors,[]);await page.close();
 }console.log('Antigravity UI: quota type settings and context actions, provider migration, group values, sampling refresh, credits and layout passed');}
 finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
