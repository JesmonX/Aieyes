const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {start, picker} = require('../crates/core/assets/agy/bridge.cjs');
const {createEncryption, createSiwcStore, discoverSiwcModels, SIWC_RESOURCE_URL} = require('../crates/core/assets/agy/siwc-store.cjs');
const {variantsFor, resolveVariant} = require('../crates/core/assets/agy/vendor/native-models.cjs');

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
    const directory = fs.mkdtempSync(path.join(os.tmpdir(),'agy-fixture-'));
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

test('SIWC encryption round-trips and rejects tampered ciphertext', () => {
  const key = crypto.randomBytes(32).toString('hex');
  const enc = createEncryption(key);
  assert.equal(enc.isAvailable(), true);
  const cipher = enc.encrypt(JSON.stringify({ secret: 'token-123' }));
  assert.equal(enc.decrypt(cipher), '{"secret":"token-123"}');
  const tampered = Buffer.from(cipher);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => enc.decrypt(tampered));
  assert.equal(createEncryption('bad').isAvailable(), false);
});

test('SIWC model discovery parses listed models, reasoning efforts, context and vision', async t => {
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/v1/models');
    assert.equal(req.headers.authorization, 'Bearer siwc-token');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      models: [
        { slug: 'gpt-6.3-astra', visibility: 'list', supported_reasoning_efforts: [{ effort: 'medium' }, { effort: 'max' }], context_window: 256000, supports_vision: true },
        { slug: 'gpt-6.2-sol', visibility: 'list', context_window: 470000, input_modalities: ['text', 'image'] },
        { slug: 'hidden-model', visibility: 'hide' },
        { slug: 'agy-ext-bad', visibility: 'list' },
      ],
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const models = await discoverSiwcModels('siwc-token', undefined, {
    resourceUrl: `http://127.0.0.1:${server.address().port}/v1`,
    fetch,
  });
  assert.deepEqual(models.map(m => m.model), ['gpt-6.2-sol', 'gpt-6.3-astra']);
  assert.deepEqual(models[1].efforts, ['medium', 'max']);
  assert.equal(models[1].contextTokens, 256000);
  assert.equal(models[1].supportsImages, true);
  assert.deepEqual(models[0].efforts, []);
  assert.equal(models[0].contextTokens, 470000);
  assert.equal(models[0].supportsImages, true);
});

test('SIWC store completes copy-link OAuth login, encrypts credentials, refreshes metadata and logs out', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-siwc-'));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', use: 'sig', alg: 'RS256' };
  let lastNonce = '';
  let revoked = false;
  const server = http.createServer(async (req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        jwks_uri: `${base}/oauth/jwks`,
        revocation_endpoint: `${base}/oauth/revoke`,
      }));
      return;
    }
    if (req.url === '/oauth/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (req.url === '/oauth/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = new URLSearchParams(body);
      assert.equal(params.get('grant_type'), 'authorization_code');
      assert.equal(params.get('client_id'), 'registered-client');
      const nowSec = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({
        iss: base, aud: 'registered-client', sub: 'user-sub-1', nonce: lastNonce,
        iat: nowSec, exp: nowSec + 3600, email: 'tester@example.test', name: 'Tester',
      })).toString('base64url');
      const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        access_token: 'siwc-access-token',
        refresh_token: 'siwc-refresh-token',
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
        id_token: `${header}.${payload}.${sig}`,
      }));
      return;
    }
    if (req.url === '/oauth/revoke') {
      revoked = true;
      res.writeHead(200).end();
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const store = createSiwcStore({
    directory,
    masterKey: crypto.randomBytes(32).toString('hex'),
    issuer: base,
    resourceUrl: `${base}/v1`,
    fetch,
  });
  const subId = 'a'.repeat(64);
  let capturedUrl = '';
  const status = await store.signIn(subId, {
    openBrowser: async url => {
      capturedUrl = url;
      const parsed = new URL(url);
      lastNonce = parsed.searchParams.get('nonce');
      assert.equal(parsed.searchParams.get('agent_name_hint'), 'Aieyes');
      assert.equal(parsed.searchParams.get('scope').includes('chatgpt.tokens.use.direct'), true);
      const callback = new URL(parsed.searchParams.get('redirect_uri'));
      callback.searchParams.set('code', 'auth-code-1');
      callback.searchParams.set('state', parsed.searchParams.get('state'));
      callback.searchParams.set('client_id', 'registered-client');
      const cbRes = await fetch(callback.href);
      assert.equal(cbRes.status, 200);
      const cbHtml = await cbRes.text();
      assert.match(cbHtml, /Aieyes/);
      assert.doesNotMatch(cbHtml, /AGY Lab/);
    },
  });
  assert.ok(capturedUrl.startsWith(`${base}/oauth/authorize?`));
  assert.equal(status.status, 'connected');
  assert.equal(status.sharing, true);
  assert.equal(status.account.email, 'tester@example.test');
  const rawDisk = fs.readFileSync(store.storageFile(subId), 'utf8');
  assert.equal(rawDisk.includes('siwc-access-token'), false);
  const meta = JSON.parse(fs.readFileSync(store.metaFile(subId), 'utf8'));
  assert.equal(meta.status, 'connected');
  assert.equal(meta.email, 'tester@example.test');
  assert.equal(await store.getAccessToken(subId), 'siwc-access-token');
  await store.signOut(subId);
  assert.equal(revoked, true);
  assert.equal(fs.existsSync(store.storageFile(subId)), false);
  assert.equal(fs.existsSync(store.metaFile(subId)), false);
});

test('bridge routes Codex subscription models through SIWC Responses with dynamic token and prompt stability', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-siwc-route-'));
  const upstream = http.createServer((req, res) => res.writeHead(404).end());
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => { upstream.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const subId = 'b'.repeat(64);
  const seen = [];
  const gateway = await start({
    directory,
    connections: [],
    catalogues: {
      [subId]: {
        name: 'Codex · Work',
        email: 'work@example.test',
        models: [{ model: 'gpt-6.3-astra', efforts: ['medium', 'high'], contextTokens: 256000, supportsImages: true }],
        selectedModels: ['gpt-6.3-astra'],
      },
    },
    siwcStore: {
      async getAccessToken(id) {
        assert.equal(id, subId);
        return 'live-siwc-access-token';
      },
    },
    async generate(options) {
      seen.push({
        authType: options.connection.authType,
        wireApi: options.connection.wireApi,
        baseUrl: options.connection.baseUrl,
        apiKey: options.connection.apiKey,
        effort: options.reasoningEffort,
        hasCacheKey: Boolean(options.cache?.key),
        siwcAccountEmail: options.connection.siwcAccountEmail,
      });
      await options.onChunk({
        candidates: [{
          index: 0,
          content: {
            role: 'model',
            parts: [{ functionCall: { id: 'call_1', name: 'run_command', args: { command: 'echo "quoted" && printf "ok"' } } }],
          },
          finishReason: 'STOP',
        }],
      });
    },
  }, `http://127.0.0.1:${upstream.address().port}`);
  try {
    const { connections } = picker([], {
      [subId]: {
        name: 'Codex · Work',
        email: 'work@example.test',
        models: [{ model: 'gpt-6.3-astra', efforts: ['medium', 'high'], contextTokens: 256000, supportsImages: true }],
        selectedModels: ['gpt-6.3-astra'],
      },
    });
    const variant = variantsFor(connections[0]).find(v => v.effort === 'high');
    const response = await fetch(gateway.url + '/v1internal:streamGenerateContent?alt=sse', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: variant.id,
        request: {
          contents: [{ role: 'user', parts: [{ text: 'run test' }] }],
          tools: [{ functionDeclarations: [{ name: 'run_command', parameters: { type: 'OBJECT', properties: { command: { type: 'STRING' } } } }] }],
        },
      }),
    });
    const body = await response.text();
    assert.equal(response.status, 200, body);
    assert.match(body, /echo \\"quoted\\"/);
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], {
      authType: 'siwc',
      wireApi: 'responses',
      baseUrl: SIWC_RESOURCE_URL,
      apiKey: 'live-siwc-access-token',
      effort: 'high',
      hasCacheKey: true,
      siwcAccountEmail: 'work@example.test',
    });
  } finally {
    await gateway.close();
  }
});

test('picker keeps account boundaries, SIWC Responses transport, reported efforts, context and independent role defaults', () => {
  const original = {id:'first',wireApi:'codex',subscriptionId:'one',model:'sol',effort:'high',contextTokens:420000};
  const saved = [original,{...original,id:'second',effort:'low'},{...original,id:'third',subscriptionId:'two'}];
  const models = [{model:'sol',efforts:['low','high'],contextTokens:470000,supportsImages:true},
    {model:'astra',efforts:['medium','max'],contextTokens:256000}];
  const catalogues = {one:{name:'A',email:'a@example.test',models},two:{name:'B',models}};
  const {connections,roles} = picker(saved,catalogues);
  assert.equal(connections.length,4);
  assert.equal(connections[0].authType,'siwc');
  assert.equal(connections[0].wireApi,'responses');
  assert.equal(connections[0].baseUrl,SIWC_RESOURCE_URL);
  assert.equal(connections[0].siwcAccountEmail,'a@example.test');
  assert.equal(connections[0].supportsImages,true);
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
  const subset = picker(saved, {one:{name:'A',models,selectedModels:['astra']}, two:{name:'B',models,selectedModels:[]}});
  assert.deepEqual(subset.connections.map(c=>[c.subscriptionId,c.model]), [['one','astra']]);
  assert.equal(subset.connections[0].contextTokens, 256000);
  assert.deepEqual(variantsFor(subset.connections[0]).map(v=>v.effort), ['medium','max']);
  const fallback = picker([], {one:{name:'A',models:[],selectedModels:['gpt-6.2-sol']}});
  assert.equal(fallback.connections.length, 1);
  assert.equal(fallback.connections[0].contextTokens, 470000);
  assert(variantsFor(fallback.connections[0]).some(v=>v.effort==='high'));
  // Empty reported efforts falls back to knownEfforts rather than locking out reasoning levels.
  const emptyEfforts = picker([], {one:{name:'A',models:[{model:'gpt-6.3-astra',efforts:[],contextTokens:256000}],selectedModels:['gpt-6.3-astra']}});
  assert(variantsFor(emptyEfforts.connections[0]).some(v=>v.effort==='high'));
});

test('bridge attaches inline usageMetadata on terminal chunk and logs normalized usage to usage.jsonl', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-usage-'));
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (req.url === '/v1/responses') {
      const frames = [
        { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'ok-resp' },
        {
          type: 'response.completed',
          response: {
            id: 'resp_1',
            model: 'gpt-6.3-astra',
            status: 'completed',
            output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok-resp' }] }],
            usage: {
              input_tokens: 1000,
              input_tokens_details: { cached_tokens: 600 },
              output_tokens: 250,
              output_tokens_details: { reasoning_tokens: 100 },
              total_tokens: 1250,
            },
          },
        },
      ];
      for (const frame of frames) res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.end();
      return;
    }
    if (req.url === '/v1/messages') {
      const frames = [
        {
          type: 'message_start',
          message: {
            id: 'msg_1',
            model: 'claude-sonnet-4-6',
            role: 'assistant',
            content: [],
            usage: { input_tokens: 200, cache_read_input_tokens: 500, cache_creation_input_tokens: 300 },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok-anth' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 120 } },
        { type: 'message_stop' },
      ];
      for (const frame of frames) res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const subId = 'c'.repeat(64);
  const connections = [
    { id: 'anth1111111111111111111111111111', label: 'Claude API', model: 'claude-sonnet-4-6', wireApi: 'anthropic', baseUrl: baseUrl + '/v1', apiKey: 'anth-secret', providerId: 'prov1111111111111111111111111111' },
  ];
  const catalogues = {
    [subId]: {
      name: 'Codex · Pro',
      accountId: 'codex-acc-1',
      sourceId: 'codex-src-1',
      identityKey: 'ident-1',
      models: [{ model: 'gpt-6.3-astra', efforts: ['high'], contextTokens: 256000 }],
      selectedModels: ['gpt-6.3-astra'],
    },
  };
  const gateway = await start({
    directory,
    connections,
    catalogues,
    siwcStore: { async getAccessToken() { return 'siwc-secret'; } },
    generate: async options => {
      if (options.connection.authType === 'siwc') {
        return require('../crates/core/assets/agy/vendor/provider.cjs').generate({
          ...options,
          connection: { ...options.connection, authType: undefined, baseUrl: baseUrl + '/v1' },
        });
      }
      return require('../crates/core/assets/agy/vendor/provider.cjs').generate(options);
    },
  }, baseUrl);
  try {
    const picked = picker(connections, catalogues).connections;
    const anthVariant = variantsFor(picked.find(c => c.model === 'claude-sonnet-4-6'))[0];
    const siwcVariant = variantsFor(picked.find(c => c.model === 'gpt-6.3-astra'))[0];
    for (const [variant, conv] of [[anthVariant, 'conv-anth-1'], [siwcVariant, 'conv-siwc-1']]) {
      const response = await fetch(gateway.url + '/v1internal:streamGenerateContent?alt=sse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: variant.id,
          request: {
            labels: { cascade_id: conv },
            contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          },
        }),
      });
      const body = await response.text();
      assert.equal(response.status, 200, body);
      const events = body.split(/\r?\n\r?\n/).filter(Boolean).map(block => JSON.parse(block.replace(/^data:\s*/, '')));
      const terminal = events.find(ev => ev.response?.candidates?.[0]?.finishReason === 'STOP');
      assert.ok(terminal?.response?.usageMetadata, 'terminal chunk must include inline usageMetadata');
    }
    const raw = fs.readFileSync(path.join(directory, 'usage.jsonl'), 'utf8');
    assert.equal(raw.includes('anth-secret'), false);
    assert.equal(raw.includes('siwc-secret'), false);
    assert.equal(raw.includes('hello'), false);
    const records = raw.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(records.length, 2);
    const anth = records.find(r => r.kind === 'api');
    assert.equal(anth.model, 'claude-sonnet-4-6');
    assert.equal(anth.sessionId, 'conv-anth-1');
    assert.deepEqual(anth.tokens, { input: 200, output: 120, cacheRead: 500, cacheWrite: 300, reasoning: 0 });
    const siwc = records.find(r => r.kind === 'codex-siwc');
    assert.equal(siwc.model, 'gpt-6.3-astra');
    assert.equal(siwc.sessionId, 'conv-siwc-1');
    assert.equal(siwc.codexAccountId, 'codex-acc-1');
    assert.equal(siwc.codexSourceId, 'codex-src-1');
    assert.equal(siwc.codexIdentityKey, 'ident-1');
    assert.deepEqual(siwc.tokens, { input: 400, output: 250, cacheRead: 600, cacheWrite: 0, reasoning: 100 });
  } finally {
    await gateway.close();
  }
});
