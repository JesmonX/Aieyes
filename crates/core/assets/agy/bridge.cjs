'use strict';

// Only the child AGY process gets this endpoint. Google and third-party transports are
// separate. No request inventory or subscription credentials are persisted.
const path = require('node:path');
const { randomBytes, createHash, randomUUID } = require('node:crypto');
const { effortsFor } = require('./vendor/reasoning.cjs');
const { startCloudProxy } = require('./vendor/cloud-proxy.cjs');
const { createNativeRoute } = require('./vendor/native-route.cjs');
const { SlotTable, variantsFor } = require('./vendor/native-models.cjs');
const { allowLabRoles } = require('./vendor/orchestrator-roles.cjs');
const { SignatureStore } = require('./vendor/native-signatures.cjs');
const { CliSignatures } = require('./vendor/cli-signatures.cjs');
const { PromptStability } = require('./vendor/prompt-stability.cjs');
const { generate, requestFor } = require('./vendor/provider.cjs');
const { withCliLock } = require('./vendor/cli-lock.cjs');

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

function codexChunk(reply, prompt) {
  const allowed = new Set(prompt.tool_choice === 'none' ? [] : (prompt.tools || []).map(t => t.function.name));
  const parts = [];
  if (reply.text) parts.push({text:reply.text});
  for (const call of reply.calls) {
    if (!allowed.has(call.name)) throw new Error('Codex returned an unavailable AGY tool');
    const args = JSON.parse(call.arguments);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid AGY tool arguments');
    parts.push({functionCall:{id:'call_' + randomUUID(), name:call.name, args}});
  }
  if (!parts.length || (prompt.tool_choice === 'required' && !reply.calls.length)) throw new Error('Missing Codex output');
  return {candidates:[{index:0,content:{role:'model',parts},finishReason:'STOP'}]};
}

async function subscription(core, directory, options) {
  const {connection, request, signal, onChunk} = options;
  signal.throwIfAborted();
  if (connection.wireApi !== 'codex') throw new Error('Unsupported local subscription');
  const input = requestFor(connection, request, options.reasoningEffort, options.cache);
  const worker = spawn(core, ['--agy-subscription', path.dirname(directory), connection.subscriptionId],
    {stdio:['pipe','pipe','pipe'],windowsHide:true,signal,timeout:630000});
  let diagnostic = '', emitted = false;
  worker.stderr.on('data', data => { if (diagnostic.length < 1024) diagnostic += data; });
  worker.stdin.on('error', () => {}); // Early exit reports its status below.
  const closed = new Promise(resolve => {
    worker.once('error', () => resolve(-1));
    worker.once('close', resolve);
  });
  try {
    options.onPost?.();
    worker.stdin.end(JSON.stringify(input));
    for await (const line of createInterface({input:worker.stdout})) {
      const data = JSON.parse(line);
      await onChunk(codexChunk(data,input));
      emitted = true;
    }
    const code = await closed;
    signal.throwIfAborted();
    if (code !== 0 || !emitted) {
      const status = diagnostic.match(/^Aieyes: (.+)$/m);
      throw new Error(status?.[1] || 'Local subscription unavailable');
    }
  } finally {
    if (worker.exitCode === null && !worker.killed) worker.kill();
  }
}

function picker(saved, catalogues = {}) {
  const connections = [], roles = new Map();
  for (const item of saved) {
    if (item.wireApi === 'codex') continue;
    const levels = effortsFor(item);
    const effortOverride = [...new Set([...levels, ...[item.effort].filter(Boolean)])];
    const row = {...item, effortOverride};
    connections.push(row);
    roles.set(item.id, {row, effort:item.effort || 'medium', explicit:!!item.effort});
  }
  const keys = new Set([...Object.keys(catalogues), ...saved.filter(c => c.wireApi === 'codex').map(c => c.subscriptionId)]);
  for (const key of keys) {
    const account = catalogues[key];
    const defaults = saved.filter(c => c.subscriptionId === key);
    const listed = new Map(account?.models.map(m => [m.model, m]));
    for (const c of defaults) {
      if (!listed.has(c.model)) listed.set(c.model, {model:c.model,efforts:defaults.filter(d => d.model === c.model && d.effort).map(d => d.effort)});
    }
    for (const option of listed.values()) {
      const matches = defaults.filter(c => c.model === option.model);
      const id = matches[0]?.id ?? createHash('sha256').update(JSON.stringify([key,option.model])).digest('hex').slice(0,32);
      const label = [option.model, account?.name || 'Codex', key.slice(0,6)].join(' · ');
      const row = {wireApi:'codex', baseUrl:'https://codex.invalid', id, subscriptionId:key, label, model:option.model,
        contextTokens:matches[0]?.contextTokens ?? option.contextTokens,
        effortOverride:[...new Set(option.efforts)]};
      connections.push(row);
      for (const c of matches) roles.set(c.id, {row, effort:c.effort || option.defaultEffort, explicit:!!c.effort});
    }
  }
  return {connections,roles};
}

async function start({ core, directory, connections:saved, catalogues, planner, executor }, upstream = 'https://daily-cloudcode-pa.googleapis.com') {
  const {connections,roles} = picker(saved,catalogues);
  const slots = path.join(directory, 'slots.json');
  const signatures = path.join(directory, 'signatures.json');
  const sessionPath = '/' + randomBytes(32).toString('hex');
  const models = connections.map(({ apiKey, ...model }) => model);
  const orchestrator = {};
  for (const [role, choice] of Object.entries({ planner, executor })) {
    if (!choice) continue;
    if (!choice.startsWith('external:')) {
      orchestrator[role] = choice;
      continue;
    }
    const selection = roles.get(choice.slice('external:'.length));
    if (!selection) throw new Error('Unknown AGY role');
    const variants = variantsFor(selection.row);
    const selected = variants.find(v => v.effort === selection.effort);
    if (selection.explicit && !selected) throw new Error('Unavailable AGY role effort');
    orchestrator[role] = (selected ?? variants[0]).label;
  }
  const settings = Object.keys(orchestrator).length ? { orchestrator } : {};
  let catalogue;
  const route = createNativeRoute({
    listConnections: () => models,
    getConnection: async id => connections.find(c => c.id === id),
    generate: options => options.connection.subscriptionId
      ? subscription(core, directory, options) : generate(options),
    slotTable: new SlotTable(slots),
    signatures: new SignatureStore(signatures, { cliStore: new CliSignatures(signatures, withCliLock) }),
    stability: new PromptStability(),
  });
  const proxy = await startCloudProxy({
    upstream, sessionPath,
    external: {
      ...route,
      rewriteCatalogue: doc => {
        catalogue = doc;
        return withCliLock(slots, () => route.rewriteCatalogue(doc));
      },
      rewriteExperiments: (doc, fetchCatalogue) => allowLabRoles(doc, models, () => catalogue ?? fetchCatalogue()),
    },
  });
  return { url: proxy.url + sessionPath, close: proxy.close, settings };
}

if (require.main === module) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22+ required');
  process.umask(0o077);
  const input = require('node:readline').createInterface({ input: process.stdin });
  input.once('line', async line => {
    try {
      const gateway = await start(JSON.parse(line));
      if (input.closed) return gateway.close();
      input.once('close', () => gateway.close());
      console.log(JSON.stringify({ url: gateway.url, settings: gateway.settings }));
    } catch {
      console.error('Aieyes AGY bridge failed to start');
      process.exit(1);
    }
  });
}
module.exports = { start, codexChunk, picker };
