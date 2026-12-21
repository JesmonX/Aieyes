const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const {once} = require('node:events');
const {start} = require('../crates/core/assets/agy/bridge.cjs');

const streams = {
  chat: [{choices:[{index:0, delta:{role:'assistant', content:'success'}, finish_reason:'stop'}]}],
  responses: [
    {type:'response.output_text.delta', output_index:0, content_index:0, delta:'success'},
    {type:'response.completed', response:{status:'completed',output:[{type:'message',role:'assistant',
      content:[{type:'output_text',text:'success'}]}]}},
  ],
  anthropic: [
    {type:'message_start',message:{id:'id',role:'assistant',content:[]}},
    {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'success'}},
    {type:'content_block_stop',index:0},
    {type:'message_delta',delta:{stop_reason:'end_turn'}},
    {type:'message_stop'},
  ],
};
for (const [wireApi, frames] of Object.entries(streams)) {
  test(wireApi + ' uses only the selected endpoint and key', async t => {
    const directory = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'agy-fixture-'));
    const calls = [];
    const server = http.createServer(async (req,res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      calls.push({headers:req.headers, url:req.url, body});
      res.writeHead(200,{'content-type':'text/event-stream'});
      for (const frame of frames) res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.end(wireApi === 'chat' ? 'data: [DONE]\n\n' : '');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(() => {server.close(); fs.rmSync(directory,{recursive:true,force:true});});
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    const connections = [{id:'fixture',label:'Test',model:'local-model',wireApi,baseUrl:baseUrl+'/v1',apiKey:'model-secret'}];
    const gateway = await start({directory, connections, planner:'Native', executor:'external:fixture'},baseUrl);
    try {
      assert.deepEqual(gateway.settings.orchestrator,{planner:'Native',executor:'Test'});
      const endpoint = gateway.url + '/v1internal:streamGenerateContent?alt=sse';
      const init = {method:'POST',headers:{authorization:'Bearer google-secret','content-type':'application/json'},
        body:JSON.stringify({model:'agy-ext-fixture',project:'google-project',request:{contents:[{role:'user',parts:[{text:'hello'}]}]}})};
      assert.equal((await fetch(endpoint.replace(gateway.url,new URL(endpoint).origin),init)).status,403);
      assert.equal((await fetch(endpoint,{...init,headers:{...init.headers,origin:'https://example.org'}})).status,403);
      const response = await fetch(endpoint,init);
      const body = await response.text();
      assert.equal(response.status,200,body);
      assert.match(body,/success/);
      assert.equal(calls.length,1);
      const call = calls[0];
      assert.equal(call.url,'/v1/'+({chat:'chat/completions',responses:'responses',anthropic:'messages'})[wireApi]);
      assert.doesNotMatch(JSON.stringify(call),/google-secret|google-project/);
      assert.equal(JSON.parse(call.body).model,'local-model');
      if (wireApi === 'anthropic') assert.equal(call.headers['x-api-key'],'model-secret');
      else assert.equal(call.headers.authorization,'Bearer model-secret');
    } finally {await gateway.close();}
  });
}

test('subscription tools stay under the control of AGY', () => {
  const {codexChunk} = require('../crates/core/assets/agy/bridge.cjs');
  const prompt = {tools:[{function:{name:'exit_plan_mode'}}]};
  const output = {text:'',calls:[{name:'exit_plan_mode',arguments:'{"plan":"verify"}'}]};
  const candidate = codexChunk(output,prompt).candidates[0];
  assert.equal(candidate.content.parts[0].functionCall.args.plan,'verify');
  assert.equal(candidate.finishReason,'STOP');
  assert.throws(() => codexChunk(output,{...prompt,tool_choice:'none'}));
  assert.throws(() => codexChunk(output,{}));
  assert.throws(() => codexChunk({text:'',calls:[]},prompt));
});

test('picker keeps account boundaries, reported efforts, context and independent role defaults', () => {
  const {picker} = require('../crates/core/assets/agy/bridge.cjs');
  const {variantsFor,resolveVariant} = require('../crates/core/assets/agy/vendor/native-models.cjs');
  const original = {id:'first',wireApi:'codex',subscriptionId:'one',model:'sol',effort:'high',contextTokens:420000,baseUrl:'https://codex.invalid'};
  const saved = [original,{...original,id:'second',effort:'low'},{...original,id:'third',subscriptionId:'two'}];
  const models = [{model:'sol',efforts:['low','high'],contextTokens:470000},
    {model:'astra',efforts:['medium','max'],contextTokens:256000}];
  const catalogues = {one:{name:'A',models},two:{name:'B',models}};
  const {connections,roles} = picker(saved,catalogues);
  assert.equal(connections.length,4);
  assert.equal(roles.get('first').effort,'high');
  assert.equal(roles.get('second').effort,'low');
  assert.equal(roles.get('first').row.contextTokens,420000);
  const other = connections.filter(c=>c.model==='astra');
  assert.deepEqual(other.map(c=>c.subscriptionId),['one','two']);
  const accountOnly = picker([],catalogues);
  assert.equal(accountOnly.connections.length,4);
  assert.equal(accountOnly.roles.size,0);
  assert.equal(accountOnly.connections[0].contextTokens,470000);
  assert.equal(accountOnly.connections[1].contextTokens,256000);
  assert.equal(accountOnly.connections[2].subscriptionId,'two');
  assert.deepEqual(accountOnly.connections.map(c=>c.model),['sol','astra','sol','astra']);
  assert.notEqual(other[0].id,other[1].id);
  const variants = variantsFor(other[1]);
  assert.deepEqual(variants.map(v=>v.effort),['medium','max']);
  assert.equal(variants[0].contextTokens,256000);
  assert.equal(resolveVariant(variants[1].id,connections).connectionId, other[1].id);
  assert.equal(resolveVariant(variants[1].id.replace('-max','-low'),connections),undefined);
  assert.equal(picker(saved,{}).connections.length,2);
  const api = picker([{wireApi:'chat',model:'gpt-6.2-sol',id:'api',label:'API',baseUrl:'https://example.test'}]);
  assert(variantsFor(api.connections[0]).some(v=>v.effort==='high'));
});
