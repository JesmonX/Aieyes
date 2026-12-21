'use strict';

// Short-lived helper spawned by aieyes-core for ChatGPT SIWC authorization,
// model discovery and logout. Receives the AES-GCM master key via stdin only.
const readline = require('node:readline');
const { createSiwcStore } = require('./siwc-store.cjs');

function emit(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

async function run(command) {
  const store = createSiwcStore({
    directory: command.directory,
    masterKey: command.masterKey,
    ...(command.resourceUrl ? { resourceUrl: command.resourceUrl } : {}),
    ...(command.issuer ? { issuer: command.issuer } : {}),
  });
  switch (command.action) {
    case 'login': {
      const controller = new AbortController();
      const abort = () => controller.abort(new Error('已取消 ChatGPT 授权。'));
      process.once('SIGTERM', abort);
      process.once('SIGINT', abort);
      const status = await store.signIn(command.subscriptionId, {
        reset: Boolean(command.reset),
        reconsent: Boolean(command.reconsent),
        signal: controller.signal,
        // Never auto-open the system browser; surface the URL so the user can open it
        // in whichever browser holds their target ChatGPT account.
        openBrowser: url => { emit({ event: 'auth_url', url }); },
      });
      emit({ event: 'succeeded', status });
      return;
    }
    case 'models': {
      const { models, status } = await store.discoverModels(command.subscriptionId, AbortSignal.timeout(30000));
      emit({ ok: true, models, status });
      return;
    }
    case 'status': {
      const statuses = {};
      for (const id of command.subscriptionIds || []) {
        statuses[id] = store.getStatus(id);
      }
      emit({ ok: true, statuses });
      return;
    }
    case 'logout': {
      const status = await store.signOut(command.subscriptionId);
      emit({ ok: true, status });
      return;
    }
    default:
      throw new Error(`Unsupported SIWC action: ${command.action}`);
  }
}

if (require.main === module) {
  if (Number(process.versions.node.split('.')[0]) < 22) {
    emit({ event: 'failed', error: 'Node.js 22+ required' });
    process.exit(1);
  }
  process.umask(0o077);
  const input = readline.createInterface({ input: process.stdin });
  input.once('line', async line => {
    input.close();
    try {
      await run(JSON.parse(line));
    } catch (error) {
      emit({ event: 'failed', error: error?.message || 'ChatGPT 订阅操作失败。', code: error?.code || '' });
      process.exit(1);
    }
  });
}

module.exports = { run };
