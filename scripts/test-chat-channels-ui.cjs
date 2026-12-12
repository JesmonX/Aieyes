/* Offline Feishu settings QA against the real Web UI and an isolated IPC fixture. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const {chromium,webkit} = require('../apps/desktop/node_modules/playwright');
const {fixture} = require('./workspace-ui-fixture.cjs');
const {serveWebRoot} = require('./ui-test-helpers.cjs');

function channels(language) {
  const f = window.channelFixture = {
    calls: [], failSave: false, intervals: new Map(),
    status: {enabled:false,appId:'',hasSecret:false,revision:0,paired:false,allowTerminal:false,connection:{state:'disabled'},pending:0,undelivered:0},
    commands: [
      {id:'c-blocked',sessionId:'one',body:'<img src=x onerror=alert(1)>\nKeep original input 用户',status:'blocked',reason:'原终端状态已改变'},
      {id:'c-submitted',sessionId:'one',body:'Already sent',status:'submitted',reason:'已输入原 tmux 分屏，等待会话确认'},
      {id:'c-uncertain',sessionId:'two',body:'Check before resending',status:'uncertain',reason:'请核对原会话'},
    ],
    sessions: [{id:'one',key:'s-one',title:'s-one · Codex · 用户项目',phase:'needsInput',control:'原生会话接口'}],
  };
  // Exercise the actual polling callbacks; the shared fixture disables real intervals.
  let nextInterval = 1;
  window.setInterval = (callback, delay) => {const id = nextInterval++;f.intervals.set(id, {callback, delay});return id;};
  window.clearInterval = id => f.intervals.delete(id);
  navigationFixture.settings.appearance.language = language;
  localStorage.setItem('aieyes.language', language);
  localStorage.setItem('aieyes.appearance', JSON.stringify(navigationFixture.settings.appearance));
  const original = window.__TAURI__.core.invoke;
  window.__TAURI__.core.invoke = async (command, args) => {
    if (command !== 'engine_call' || !args.method.startsWith('channels.')) return original(command, args);
    const {method, params = {}} = args;f.calls.push({method,params:structuredClone(params)});
    if (method === 'channels.status') return structuredClone(f.status);
    if (method === 'channels.commands') return {commands:structuredClone(f.commands)};
    if (method === 'channels.sessions' && f.failSessions) throw Error('sessions unavailable');
    if (method === 'channels.pair' && f.failPair) throw Error('pairing failed');
    if (method === 'channels.sessions') return {sessions:structuredClone(f.sessions)};
    if (method === 'channels.configure') {
      if (f.failSave || params.revision !== f.status.revision) throw Error('聊天渠道配置已变更，请刷新后重试');
      f.status = {...f.status,revision:f.status.revision+1,enabled:params.enabled,appId:params.appId,hasSecret:true,allowTerminal:params.allowTerminal,connection:{state:'connected'}};
      return structuredClone(f.status);
    }
    if (method === 'channels.pair') return {code:'aieyes-fixture',message:'/pair aieyes-fixture',expiresAt:Date.now()/1000+600};
    if (method === 'channels.unpair') {f.status.paired=false;f.status.revision++;return structuredClone(f.status);}
    if (method === 'channels.retry' || method === 'channels.cancel') {
      if (f.holdCommand) {f.holdCommand=false;await new Promise(resolve=>f.releaseCommand=resolve);}
      const row=f.commands.find(c=>c.id===params.id);
      row.status=method.endsWith('retry')?'queued':'cancelled';return {saved:true};
    }
    throw Error('Unexpected fixture method '+method);
  };
}

async function pollChannels(page, expected = true) {
  const calls = await page.evaluate(async () => {
    const before = channelFixture.calls.filter(c=>c.method==='channels.status').length;
    for (const {callback, delay} of [...channelFixture.intervals.values()]) if (delay === 5000) callback();
    await new Promise(requestAnimationFrame);
    return {before, after:channelFixture.calls.filter(c=>c.method==='channels.status').length};
  });
  assert.equal(calls.after, calls.before + Number(expected), 'The real channel poll runs only while its page is visible');
}

(async () => {
  const web = path.resolve(__dirname,'../apps/desktop/web'), output = path.resolve(__dirname,'../.local/channel-implementation/ui');
  fs.mkdirSync(output,{recursive:true});
  const server = http.createServer(serveWebRoot(web,'index.html','application/octet-stream'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser = await chromium.launch();
  let linuxBrowser;
  try {
    linuxBrowser = await webkit.launch();
    for (const [engine,platform,language] of [[browser,'windows','zh-CN'],[linuxBrowser,'linux','en']]) {
      const page = await engine.newPage({viewport:{width:1000,height:850},reducedMotion:'reduce'}),errors=[];
      page.on('pageerror',error=>errors.push(String(error)));
      await page.addInitScript(fixture,{platform});await page.addInitScript(channels,language);
      await page.goto(`http://127.0.0.1:${server.address().port}`);await page.evaluate(()=>AieyesApp.ready);
      await page.evaluate(()=>AieyesApp.openSettings({category:'general',section:'channels'}));
      await page.locator('[data-channel-configure]').waitFor();
      await page.waitForFunction(()=>channelFixture.calls.some(c=>c.method==='channels.status'));
      assert(await page.locator('[data-channel-pair]').isDisabled());
      assert.equal(await page.locator('[data-channel-command=c-submitted] button').count(),0);
      assert.equal(await page.locator('[data-channel-command=c-uncertain] button').count(),0);
      assert.equal(await page.locator('[data-channel-command=c-blocked] img').count(),0);
      assert.match(await page.locator('[data-channel-command=c-blocked] .channel-message').innerText(),/<img src=x/);
      assert.equal(await page.locator('[data-channel-command=c-blocked] [data-channel-retry]').count(),1);
      await page.locator('[data-channel-retry]').click();
      await page.waitForFunction(()=>channelFixture.commands[0].status==='queued');
      assert.equal(await page.locator('[data-channel-command=c-blocked] [data-channel-retry]').count(),0);
      await page.locator('[data-channel-command=c-blocked] [data-channel-cancel]').click();
      await page.waitForFunction(()=>channelFixture.commands[0].status==='cancelled');
      await page.locator('[data-channel-configure]').click();
      await page.locator('#editor[open]').waitFor();
      assert.equal(await page.locator('[name=channelAppSecret]').getAttribute('type'),'password');
      await page.locator('[name=channelEnabled]').check();
      await page.locator('[name=channelTerminal]').check();
      await page.locator('[name=channelAppId]').fill('cli_fixture');
      await page.locator('[name=channelAppSecret]').fill('fixture-secret-only');
      await page.evaluate(()=>channelFixture.failSave=true);
      await page.locator('#editor button[type=submit]').click();
      await page.locator('#editor-error:not([hidden])').waitFor();
      assert.equal(await page.locator('[name=channelAppSecret]').inputValue(),'fixture-secret-only');
      assert(await page.locator('#editor').evaluate(el=>el.open));
      await page.evaluate(()=>channelFixture.failSave=false);
      await page.locator('#editor button[type=submit]').click();
      await page.locator('#editor').waitFor({state:'hidden'});
      await page.locator('[data-channel-pair]').click();
      await page.locator('[data-channel-copy]').waitFor();
      assert.match(await page.locator('[data-channel-pairing]').innerText(),/\/pair aieyes-fixture/);
      assert(!(await page.locator('#content').innerText()).includes('fixture-secret-only'));

      await page.locator('[data-channel-configure]').focus();
      await page.evaluate(()=>{channelFixture.status.connection.state='reconnecting';channelFixture.status.paired=true;});
      await pollChannels(page);
      assert.match(await page.locator('[data-channel-status]').innerText(),language==='en'?/Reconnecting/:/正在重连/);
      assert.match(await page.locator('[data-channel-status]').innerText(),language==='en'?/Paired/:/已配对/);
      assert.equal(await page.locator('[data-channel-pairing]').innerText(),'');
      assert(await page.locator('[data-channel-pair]').isDisabled());
      assert(await page.locator('[data-channel-configure]').evaluate(el=>el===document.activeElement),'Live status updates preserve the focused action');
      await page.locator('[data-channel-unpair]').click();
      assert(await page.locator('#editor[open] button.danger').isVisible());
      await page.locator('#cancel-editor').click();
      assert(!await page.evaluate(()=>channelFixture.calls.some(c=>c.method==='channels.unpair')));
      await page.evaluate(()=>{channelFixture.failSessions=true;channelFixture.status.paired=false;});
      await pollChannels(page);
      assert.match(await page.locator('[data-channel-error]').innerText(),/sessions unavailable/);
      assert.equal(await page.locator('[data-channel-unpair]').count(),0);
      await page.evaluate(()=>{channelFixture.failSessions=false;channelFixture.failPair=true;});
      await page.locator('[data-channel-pair]').click();
      await pollChannels(page);
      assert.match(await page.locator('[data-channel-error]').innerText(),/pairing failed/);
      await page.locator('[data-channel-dismiss]').click();
      assert.equal(await page.locator('[data-channel-error]').innerText(),'');
      await page.evaluate(()=>{channelFixture.failPair=false;channelFixture.status.paired=true;});
      await pollChannels(page);
      await page.locator('[data-channel-unpair]').focus();
      await page.evaluate(()=>{channelFixture.status.connection.state='connected';channelFixture.status.paired=false;});
      await pollChannels(page);
      assert.equal(await page.locator('[data-channel-unpair]').count(),0,'Obsolete actions disappear while focused');
      assert(await page.locator('#channel-settings').evaluate(el=>el===document.activeElement),'A removed action leaves keyboard focus in its section');
      await page.locator('[data-channel-pair]').click();
      await page.locator('[data-channel-copy]').focus();
      await page.evaluate(()=>channelFixture.status.paired=true);
      await pollChannels(page);
      assert.equal(await page.locator('[data-channel-copy]').count(),0,'Pairing completion clears a focused pairing code');
      assert(await page.locator('#channel-settings').evaluate(el=>el===document.activeElement));

      // Focus follows the command ID and action, even when the list is reordered.
      await page.evaluate(()=>{
        channelFixture.commands=[...['first','second'].map(id=>({id,body:id,status:'blocked',reason:'before'})),...channelFixture.commands];
      });
      await pollChannels(page);
      await page.locator('[data-channel-command=second] [data-channel-cancel]').focus();
      await page.evaluate(()=>{
        channelFixture.commands.reverse();channelFixture.commands.find(c=>c.id==='second').reason='after';
      });
      await pollChannels(page);
      assert.match(await page.locator('[data-channel-command=second]').innerText(),/after/);
      assert(await page.locator('[data-channel-command=second] [data-channel-cancel]').evaluate(el=>el===document.activeElement));
      await page.evaluate(()=>channelFixture.commands.find(c=>c.id==='second').status='submitted');
      await pollChannels(page);
      assert.equal(await page.locator('[data-channel-command=second] button').count(),0);
      assert(await page.locator('[data-channel-command=second]').evaluate(el=>el===document.activeElement));
      await pollChannels(page);
      assert(await page.locator('[data-channel-command=second]').evaluate(el=>el===document.activeElement),'Later polls retain focus in the completed command');

      await page.evaluate(()=>channelFixture.holdCommand=true);
      await page.locator('[data-channel-command=first] [data-channel-retry]').click();
      await page.waitForFunction(()=>channelFixture.releaseCommand);
      await page.evaluate(()=>channelFixture.commands.find(c=>c.id==='first').reason='while sending');
      await pollChannels(page);
      assert(await page.locator('[data-channel-command=first] [data-channel-retry]').isDisabled(),'Polling must not re-enable an in-flight action');
      await page.evaluate(()=>channelFixture.releaseCommand());
      await page.waitForFunction(()=>!document.querySelector('[data-channel-command=first] [data-channel-retry]'));

      await page.locator('[data-channel-configure]').click();
      await page.locator('#editor[open]').waitFor();
      assert.equal(await page.locator('[name=channelAppSecret]').inputValue(),'');
      assert(await page.locator('#editor-form button[type=submit]').isDisabled(),'Do not rotate a channel without changes');
      await page.locator('[name=channelAppId]').fill('cli_unsaved');
      await page.evaluate(()=>channelFixture.status.connection.state='reconnecting');
      await pollChannels(page);
      assert.equal(await page.locator('[name=channelAppId]').inputValue(),'cli_unsaved','Background refresh preserves the editor draft');
      assert(await page.locator('[name=channelAppId]').evaluate(el=>el===document.activeElement),'Background updates do not steal editor focus');
      await page.screenshot({path:path.join(output,`editor-${platform}-${language}.png`)});
      // The shared editor owns dirty-draft confirmation; close using its explicit cancel action.
      await page.locator('[name=channelAppId]').fill('cli_fixture');
      await page.locator('#cancel-editor').click();
      await page.locator('#editor').waitFor({state:'hidden'});
      await page.screenshot({path:path.join(output,`settings-${platform}-${language}.png`),fullPage:true});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
      if(language==='en') {
        const copy=await page.locator('#channel-settings').innerText();assert.match(copy,/Feishu session control/);assert(!/[\u3400-\u9fff]/.test(copy));
      }
      await page.evaluate(() => {
        channelFixture.commands = Array.from({length:100}, (_,i) => ({id:'done'+i,body:'ok',status:'confirmed'}));
        channelFixture.commands.push({id:'old',body:'review',status:'blocked'});
        channelFixture.sessions = Array.from({length:31}, (_,i) => ({id:String(i),title:'Session '+i,control:'ok'}));
      });
      await pollChannels(page);
      assert.equal(await page.locator('[data-channel-command]').first().getAttribute('data-channel-command'), 'old');
      assert.equal(await page.locator('[data-channel-command=old] button').count(), 2);
      await page.locator('[data-channel-more=commands]').click();
      assert.equal(await page.locator('[data-channel-command]').count(), 41);
      await page.locator('[data-channel-more=sessions]').click();
      assert.equal(await page.locator('.channel-session-title').count(), 31);
      await page.evaluate(()=>AieyesApp.openSettings({category:'general',section:'appearance'}));
      await pollChannels(page, false);
      const calls=await page.evaluate(()=>channelFixture.calls.length);
      await pollChannels(page, false);
      assert.equal(await page.evaluate(()=>channelFixture.calls.length),calls,'Leaving the page stops channel polling');
      assert.deepEqual(errors.filter((error) => !/ResizeObserver loop/.test(error)),[]);
      await page.close();
    }
    console.log('Chat channel UI: configuration, pairing, live status with retained focus, reordered/removed actions, pending requests, editor drafts, literal text and real polling callbacks passed in Chromium/Chinese and WebKit/English.');
  } finally {await browser.close();await linuxBrowser?.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
