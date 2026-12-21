'use strict';

// Only the child AGY process gets this endpoint. Google and third-party transports are
// separate. No request inventory or subscription credentials are persisted.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { effortsFor } = require('./vendor/reasoning.cjs');
const { startCloudProxy } = require('./vendor/cloud-proxy.cjs');
const { createNativeRoute } = require('./vendor/native-route.cjs');
const { SlotTable, variantsFor } = require('./vendor/native-models.cjs');
const { allowLabRoles } = require('./vendor/orchestrator-roles.cjs');
const { SignatureStore } = require('./vendor/native-signatures.cjs');
const { CliSignatures } = require('./vendor/cli-signatures.cjs');
const { PromptStability } = require('./vendor/prompt-stability.cjs');
const { generate } = require('./vendor/provider.cjs');
const { withCliLock } = require('./vendor/cli-lock.cjs');
const { createSiwcStore, SIWC_RESOURCE_URL } = require('./siwc-store.cjs');

function picker(saved, catalogues = {}) {
  const connections = [], roles = new Map();
  for (const item of saved) {
    if (item.wireApi === 'codex') continue;
    const levels = effortsFor(item);
    const effortOverride = [...new Set([...levels, ...[item.effort].filter(Boolean)])];
    const row = { ...item, effortOverride };
    connections.push(row);
    roles.set(item.id, { row, effort: item.effort || 'medium', explicit: !!item.effort });
  }
  const keys = new Set([...Object.keys(catalogues), ...saved.filter(c => c.wireApi === 'codex').map(c => c.subscriptionId)]);
  for (const key of keys) {
    const account = catalogues[key];
    const defaults = saved.filter(c => c.subscriptionId === key);
    const selected = Array.isArray(account?.selectedModels) ? new Set(account.selectedModels) : null;
    const listed = new Map();
    for (const m of account?.models || []) {
      if (selected === null || selected.has(m.model)) listed.set(m.model, m);
    }
    if (selected !== null) {
      for (const name of selected) {
        if (!listed.has(name)) {
          listed.set(name, {
            model: name,
            efforts: effortsFor({ authType: 'siwc', wireApi: 'responses', model: name }),
            contextTokens: /(^|[^a-z0-9])sol([^a-z0-9]|$)/i.test(name) ? 470000 : 256000,
          });
        }
      }
    }
    for (const c of defaults) {
      if ((selected === null || selected.has(c.model)) && !listed.has(c.model)) {
        listed.set(c.model, { model: c.model, efforts: defaults.filter(d => d.model === c.model && d.effort).map(d => d.effort) });
      }
    }
    for (const option of listed.values()) {
      const matches = defaults.filter(c => c.model === option.model);
      const id = matches[0]?.id ?? createHash('sha256').update(JSON.stringify([key, option.model])).digest('hex').slice(0, 32);
      const label = [option.model, account?.name || 'Codex', key.slice(0, 6)].join(' · ');
      const efforts = [...new Set(option.efforts || [])];
      const row = {
        authType: 'siwc',
        wireApi: 'responses',
        baseUrl: SIWC_RESOURCE_URL,
        id,
        subscriptionId: key,
        siwcAccountId: key,
        ...(account?.accountId ? { codexAccountId: account.accountId } : {}),
        ...(account?.sourceId ? { codexSourceId: account.sourceId } : {}),
        ...(account?.identityKey ? { codexIdentityKey: account.identityKey } : {}),
        ...(account?.email ? { siwcAccountEmail: account.email } : {}),
        label,
        model: option.model,
        contextTokens: matches[0]?.contextTokens ?? option.contextTokens,
        ...(option.providerContextTokens ? { providerContextTokens: option.providerContextTokens } : {}),
        ...(option.supportsImages === true ? { supportsImages: true } : {}),
        ...(efforts.length ? { effortOverride: efforts } : {}),
      };
      connections.push(row);
      for (const c of matches) roles.set(c.id, { row, effort: c.effort || option.defaultEffort, explicit: !!c.effort });
    }
  }
  return { connections, roles };
}

async function start(
  { directory, connections: saved, catalogues, planner, executor, siwcMasterKey, siwcStore: injectedSiwcStore, generate: injectedGenerate, onUsageRecord },
  upstream = 'https://daily-cloudcode-pa.googleapis.com',
) {
  const { connections, roles } = picker(saved, catalogues);
  const siwcStore = injectedSiwcStore ?? (siwcMasterKey ? createSiwcStore({ directory, masterKey: siwcMasterKey }) : null);
  const slots = path.join(directory, 'slots.json');
  const signatures = path.join(directory, 'signatures.json');
  const usageLog = path.join(directory, 'usage.jsonl');
  const recordUsage = onUsageRecord ?? (record => {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.appendFileSync(usageLog, JSON.stringify(record) + '\n', { mode: 0o600 });
  });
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
    getConnection: async (id, signal) => {
      const connection = connections.find(c => c.id === id);
      if (!connection) return undefined;
      if (connection.authType === 'siwc') {
        if (!siwcStore) throw new Error('请先在 Aieyes 中完成该订阅的 ChatGPT 授权。');
        const apiKey = await siwcStore.getAccessToken(connection.subscriptionId, signal);
        return { ...connection, apiKey };
      }
      return connection;
    },
    generate: injectedGenerate ?? generate,
    onGenerationUsage: recordUsage,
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
module.exports = { start, picker };
