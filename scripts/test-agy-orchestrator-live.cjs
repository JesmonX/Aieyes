// Opt-in smoke test. Uses the signed-in official CLI, never a remote third-party service.
// Run after cargo build -p aieyes-core. Google may meter background model calls.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');

test('official AGY transfers the tool result to the selected executor', {skip: process.env.AIEYES_TEST_AGY !== '1'}, async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(require('node:os').tmpdir()), 'aieyes-agy-'));
  const core = path.resolve(__dirname, '../target/debug/aieyes-core' + (process.platform === 'win32' ? '.exe' : ''));
  const rpc = (method, params) => JSON.parse(execFileSync(core, ['--data-dir', root, '--call', 'agyOrchestrator.' + method, JSON.stringify(params)]));
  const seen = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, messages, tools } = JSON.parse(body);
    seen.push([model, messages.at(-1).role, !!request.headers.authorization]);
    const plan = model === 'planner' && tools.some(t => t.function.name === 'exit_plan_mode') && seen.length === 1;
    const delta = plan ? {role:'assistant', tool_calls:[{index:0, id:'call_plan', type:'function',
      function:{name:'exit_plan_mode', arguments:JSON.stringify({plan:'Reply AIEYES_OK only.'})}}]}
      : {role:'assistant', content:'AIEYES_OK'};
    response.writeHead(200, {'Content-Type':'text/event-stream'});
    response.end('data: ' + JSON.stringify({choices:[{index:0, delta, finish_reason:plan ? 'tool_calls' : 'stop'}]}) + '\n\ndata: [DONE]\n\n');
  });
  t.after(() => { server.close(); fs.rmSync(root, {recursive:true, force:true}); });
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  const roles = {};
  for (const model of ['planner','executor']) {
    const view = rpc('add', {model, baseUrl:'http://127.0.0.1:' + server.address().port + '/v1',
      wireApi:'chat', contextTokens:128000, effort:model === 'planner' ? 'high' : ''});
    roles[model] = 'external:' + view.connections.at(-1).id;
  }
  const mixed = process.env.AIEYES_TEST_AGY === '1' && process.env.AIEYES_TEST_GEMINI === '1';
  if (mixed) roles.planner = '';
  rpc('roles', roles);
  const cwd = path.join(root, 'empty');
  fs.mkdirSync(cwd);
  const child = spawn(core, ['--agy-orchestrator', root, '--sandbox', '--print-timeout', '40s', '-p',
    'This is an Orchestrator integration test. Call exit_plan_mode now with plan "Reply only AIEYES_OK". You must hand off to the executor. Do not read any files or run any commands.'], {cwd,timeout:60000});
  let out = '';
  child.stdout.on('data', chunk => out += chunk);
  child.stderr.pipe(process.stderr);
  const [code] = await once(child, 'exit');
  assert.equal(code,0);
  assert.deepEqual(seen, mixed ? [['executor','tool',false]] : [['planner','user',false],['executor','tool',false]]);
  assert.equal(out.trim(),'AIEYES_OK');
});
