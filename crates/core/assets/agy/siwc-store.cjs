'use strict';

// Per-subscription ChatGPT SIWC storage and model discovery.
// Credentials are encrypted with an AES-256-GCM master key kept only in the OS keychain
// and delivered over stdin; non-secret status metadata is mirrored for fast UI inspection.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createSiwcAuth, SIWC_RESOURCE_URL, UNREADABLE_LOGIN, formatSiwcError } = require('./vendor/siwc.cjs');
const { withCliLock } = require('./vendor/cli-lock.cjs');
const { proxyFetch } = require('./vendor/proxy-transport.cjs');
const { clientHeaders } = require('./vendor/provider-wire.cjs');

const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const SAFE_SUBSCRIPTION_ID = /^[a-f0-9]{1,64}$/i;
const CIPHER_VERSION = 1;

function createEncryption(masterKeyHex) {
  const valid = typeof masterKeyHex === 'string' && /^[a-f0-9]{64}$/i.test(masterKeyHex);
  const key = valid ? Buffer.from(masterKeyHex, 'hex') : null;
  return {
    isAvailable: () => key !== null,
    encrypt(plaintext) {
      if (!key) throw new Error('系统密钥存储不可用。');
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([Buffer.from([CIPHER_VERSION]), iv, tag, encrypted]);
    },
    decrypt(buffer) {
      if (!key) throw new Error('系统密钥存储不可用。');
      if (!Buffer.isBuffer(buffer) || buffer.length < 29 || buffer[0] !== CIPHER_VERSION) {
        throw new Error('Invalid encrypted SIWC payload');
      }
      const iv = buffer.subarray(1, 13);
      const tag = buffer.subarray(13, 29);
      const encrypted = buffer.subarray(29);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    },
  };
}

function normalizeReasoningEfforts(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value
    .map(item => (typeof item === 'string'
      ? item
      : (item && typeof item === 'object' && typeof item.effort === 'string' ? item.effort : '')))
    .map(item => item.trim().toLowerCase())
    .filter(effort => REASONING_EFFORTS.includes(effort)))];
}

function reportedReasoningEfforts(model) {
  for (const value of [
    model.supported_reasoning_efforts,
    model.reasoning_efforts,
    model.supported_reasoning_levels,
    model.thinking?.levels,
  ]) {
    const efforts = normalizeReasoningEfforts(value);
    if (efforts.length) return efforts;
  }
  return [];
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function reportedContext(model) {
  const { context_window, context_length, max_context_window, max_context_length } = model;
  const contextTokens = [context_window, context_length, max_context_length].find(positiveInt);
  const providerContextTokens = [max_context_window, max_context_length, contextTokens].find(positiveInt);
  return {
    ...(contextTokens !== undefined && { contextTokens }),
    ...(providerContextTokens !== undefined && { providerContextTokens }),
  };
}

function reportedImageSupport(model) {
  if (typeof model.supports_vision === 'boolean') return { supportsImages: model.supports_vision };
  const modalities = model.input_modalities ?? model.architecture?.input_modalities;
  return Array.isArray(modalities) ? { supportsImages: modalities.includes('image') } : {};
}

function validModelName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 180
    && !/[\x00-\x1f\x7f]/.test(name) && !name.startsWith('agy-ext-') && !name.includes('orchestrator');
}

function contextPreset(name) {
  return /(^|[^a-z0-9])sol([^a-z0-9]|$)/i.test(name) ? 470000 : 256000;
}

async function discoverSiwcModels(accessToken, signal, { resourceUrl = SIWC_RESOURCE_URL, fetch: remote = proxyFetch } = {}) {
  const url = `${resourceUrl.replace(/\/+$/, '')}/models`;
  const headers = {
    accept: 'application/json',
    ...clientHeaders({ authType: 'siwc' }),
    authorization: `Bearer ${accessToken}`,
  };
  const response = await remote(url, { headers, signal, redirect: 'error' });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw formatSiwcError(body, response.status);
  if (!Array.isArray(body?.models)) throw new Error('ChatGPT 订阅返回的模型列表格式不受支持。');
  const entries = new Map();
  for (const model of body.models) {
    if (model?.visibility !== 'list' || typeof model.slug !== 'string') continue;
    const slug = model.slug.trim();
    if (!validModelName(slug) || entries.has(slug)) continue;
    const displayName = typeof model.display_name === 'string' && model.display_name.length <= 200 ? model.display_name.trim() : '';
    const efforts = reportedReasoningEfforts(model);
    const context = reportedContext(model);
    entries.set(slug, {
      model: slug,
      ...(displayName ? { displayName } : {}),
      efforts,
      contextTokens: context.contextTokens ?? contextPreset(slug),
      ...(context.providerContextTokens !== undefined ? { providerContextTokens: context.providerContextTokens } : {}),
      ...reportedImageSupport(model),
    });
  }
  return [...entries.values()].sort((a, b) => a.model.localeCompare(b.model, undefined, { numeric: true }));
}

function createSiwcStore({
  directory, masterKey, resourceUrl = SIWC_RESOURCE_URL, issuer, providerMetadata, fetch: remote = proxyFetch, now,
}) {
  const siwcDir = path.join(directory, 'siwc');
  const encryption = createEncryption(masterKey);

  function assertId(subscriptionId) {
    if (typeof subscriptionId !== 'string' || !SAFE_SUBSCRIPTION_ID.test(subscriptionId)) {
      throw new Error('Invalid subscription');
    }
    return subscriptionId;
  }

  function storageFile(subscriptionId) {
    return path.join(siwcDir, `${assertId(subscriptionId)}.json`);
  }

  function metaFile(subscriptionId) {
    return path.join(siwcDir, `${assertId(subscriptionId)}.meta.json`);
  }

  function writeMeta(subscriptionId, status) {
    fs.mkdirSync(siwcDir, { recursive: true, mode: 0o700 });
    const target = metaFile(subscriptionId);
    const temp = `${target}.${crypto.randomUUID()}.tmp`;
    const payload = {
      status: status?.status || 'disconnected',
      sharing: Boolean(status?.sharing),
      ...(status?.account?.email ? { email: status.account.email } : {}),
      ...(status?.account?.name ? { name: status.account.name } : {}),
    };
    try {
      fs.writeFileSync(temp, JSON.stringify(payload), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, target);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  function authFor(subscriptionId) {
    return createSiwcAuth({
      storageFile: storageFile(subscriptionId),
      encryption,
      resourceUrl,
      ...(issuer ? { issuer } : {}),
      ...(providerMetadata ? { providerMetadata } : {}),
      fetch: remote,
      ...(now ? { now } : {}),
    });
  }

  function getStatus(subscriptionId) {
    try {
      return authFor(subscriptionId).getStatus();
    } catch (error) {
      if (error?.code === UNREADABLE_LOGIN) return { status: 'unreadable', sharing: false };
      throw error;
    }
  }

  async function signIn(subscriptionId, options = {}) {
    const file = storageFile(subscriptionId);
    const current = getStatus(subscriptionId);
    // Allow authorizing a fresh or different ChatGPT account whenever resetting or starting cleanly.
    if (options.reset || current.status === 'unreadable' || current.status === 'disconnected') {
      fs.rmSync(file, { force: true });
    }
    const auth = authFor(subscriptionId);
    const status = await auth.signIn({
      openBrowser: options.openBrowser,
      reconsent: Boolean(options.reconsent),
      signal: options.signal,
    });
    writeMeta(subscriptionId, status);
    return status;
  }

  async function getAccessToken(subscriptionId, signal) {
    const file = storageFile(subscriptionId);
    return withCliLock(file, async () => {
      const auth = authFor(subscriptionId);
      try {
        const token = await auth.getAccessToken(signal);
        try { writeMeta(subscriptionId, auth.getStatus()); } catch { /* Non-fatal metadata refresh. */ }
        return token;
      } catch (error) {
        try { writeMeta(subscriptionId, getStatus(subscriptionId)); } catch { /* Non-fatal metadata refresh. */ }
        throw error;
      }
    }, signal);
  }

  async function discoverModels(subscriptionId, signal) {
    const token = await getAccessToken(subscriptionId, signal);
    const models = await discoverSiwcModels(token, signal, { resourceUrl, fetch: remote });
    return { models, status: getStatus(subscriptionId) };
  }

  async function signOut(subscriptionId) {
    const file = storageFile(subscriptionId);
    const meta = metaFile(subscriptionId);
    let result = { status: 'disconnected', sharing: false };
    try {
      const current = getStatus(subscriptionId);
      if (current.status !== 'disconnected' && current.status !== 'unreadable') {
        result = await authFor(subscriptionId).signOut();
      }
    } catch { /* Best-effort remote revocation before local cleanup. */ }
    fs.rmSync(file, { force: true });
    fs.rmSync(meta, { force: true });
    return result;
  }

  return { getStatus, signIn, getAccessToken, discoverModels, signOut, storageFile, metaFile };
}

module.exports = { createEncryption, createSiwcStore, discoverSiwcModels, SIWC_RESOURCE_URL };
