'use strict';

// Shared ChatGPT subscription quota state and per-account local usage tracking (pure Node).
// Combines forward-compatible SIWC rate-limit headers, optional email-matched local Codex
// bridge snapshots, and local 5h/7d token counters without storing any credentials.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';
const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAY_MS = 7 * 24 * 60 * 60 * 1000;
const BUCKET_MS = 15 * 60 * 1000;
const CODEX_QUOTA_TTL_MS = 10 * 60 * 1000;
const HEADER_QUOTA_TTL_MS = 15 * 60 * 1000;
const LIMIT_HIT_TTL_MS = FIVE_HOUR_MS;
const LIMIT_EXCEEDED_CODES = new Set([
  'subscription_sharing_usage_limit_exceeded',
  'subscription_sharing_v2_usage_limit_exceeded',
]);
const LIVE_SOURCES = new Set(['wham-oauth', 'codex-bridge']);
const PLAN_TYPE_RE = /^[a-z0-9_-]{1,32}$/i;

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const clean = value.trim().toLowerCase();
  return clean.includes('@') && clean.length <= 254 ? clean : '';
}

function normalizePlanType(value) {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  return PLAN_TYPE_RE.test(clean) ? clean : null;
}

function normalizeTimestampSeconds(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num > 1e11 ? num / 1000 : num);
}

function normalizeWindow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let remainingFraction;
  if (Number.isFinite(raw.remainingFraction)) {
    remainingFraction = Math.max(0, Math.min(1, Number(raw.remainingFraction)));
  } else if (Number.isFinite(raw.usedPercent)) {
    remainingFraction = Math.max(0, Math.min(1, 1 - Number(raw.usedPercent) / 100));
  } else {
    return null;
  }
  const resetsAt = normalizeTimestampSeconds(raw.resetsAt);
  const windowMinutes = Number.isFinite(raw.windowMinutes) && raw.windowMinutes > 0
    ? Math.round(Number(raw.windowMinutes)) : null;
  return { remainingFraction, resetsAt, ...(windowMinutes ? { windowMinutes } : {}) };
}

function normalizeCachedQuota(entry, fallbackAt) {
  if (!entry || typeof entry !== 'object' || !LIVE_SOURCES.has(entry.source)) return null;
  const fiveHour = normalizeWindow(entry.fiveHour);
  const weekly = normalizeWindow(entry.weekly);
  if (!fiveHour && !weekly) return null;
  const observedAt = Number.isFinite(entry.observedAt) && entry.observedAt > 0
    ? Math.floor(entry.observedAt) : fallbackAt;
  const email = normalizeEmail(entry.email);
  const planType = normalizePlanType(entry.planType);
  return {
    source: entry.source,
    ...(email ? { email } : {}),
    ...(planType ? { planType } : {}),
    ...(fiveHour ? { fiveHour } : {}),
    ...(weekly ? { weekly } : {}),
    ...(entry.limitReached ? { limitReached: true } : {}),
    observedAt,
  };
}

function cachedQuota(rec, source) {
  return rec.cachedQuotas?.[source] ?? (rec.cachedQuota?.source === source ? rec.cachedQuota : null);
}

function updateCachedQuota(rec, source, value) {
  const previous = cachedQuota(rec, source);
  if (JSON.stringify(previous) === JSON.stringify(value)) return false;
  const caches = rec.cachedQuotas ??= {};
  if (LIVE_SOURCES.has(rec.cachedQuota?.source)) caches[rec.cachedQuota.source] ??= rec.cachedQuota;
  delete rec.cachedQuota;
  if (value) caches[source] = value;
  else delete caches[source];
  return true;
}

function resolveQuota(candidate, source, at) {
  const observedAt = candidate?.observedAt;
  if (!Number.isFinite(observedAt) || observedAt <= 0) return null;
  let maxAge = SEVEN_DAY_MS;
  if (source === 'codex-bridge') maxAge = CODEX_QUOTA_TTL_MS;
  if (source === 'siwc-header') maxAge = HEADER_QUOTA_TTL_MS;
  const liveWindow = window => {
    if (!Number.isFinite(window?.remainingFraction)) return null;
    const resetsAt = window.resetsAt ? window.resetsAt * 1000 : observedAt + FIVE_HOUR_MS;
    const expiresAt = Math.min(observedAt + maxAge, resetsAt);
    return expiresAt > at ? { ...window, expiresAt } : null;
  };
  const fiveHour = liveWindow(candidate.fiveHour);
  const weekly = liveWindow(candidate.weekly);
  return fiveHour || weekly ? { ...candidate, source, fiveHour, weekly } : null;
}

function freshestQuota(live, saved) {
  if (!saved || live && live.observedAt >= saved.observedAt) return live || null;
  return saved;
}

function resolveRemoteQuotas(account, rec, codexSnapshot, oauthData, { bridgeStatus = 'idle', codexEnabled, at }) {
  const email = normalizeEmail(account.account?.email);
  const whamAuth = oauthData?.authStates?.[account.id];
  const whamSnap = oauthData?.snapshots?.[account.id];
  const whamCache = cachedQuota(rec, 'wham-oauth');
  const matchesWham = candidate => !email || !candidate?.email || normalizeEmail(candidate.email) === email;
  const wham = whamAuth?.status === 'connected' && matchesWham(whamAuth) ? freshestQuota(
    matchesWham(whamSnap) && resolveQuota(whamSnap, 'wham-oauth', at),
    matchesWham(whamCache) && resolveQuota(whamCache, 'wham-oauth', at),
  ) : null;
  const canUseCodex = codexEnabled && (bridgeStatus === 'idle' || bridgeStatus === 'ready');
  const liveCodex = canUseCodex ? resolveQuota(codexSnapshot, 'codex-bridge', at) : null;
  const codexEmail = normalizeEmail(liveCodex?.email);
  const codexMismatch = Boolean(email && codexEmail && email !== codexEmail);
  const codexCache = cachedQuota(rec, 'codex-bridge');
  const codex = canUseCodex && email && !codexMismatch ? freshestQuota(
    email === codexEmail && liveCodex,
    email === normalizeEmail(codexCache?.email) && resolveQuota(codexCache, 'codex-bridge', at),
  ) : null;
  return { wham, codex, codexMismatch, whamAuth };
}

function updateQuotaCaches(state, { save, clearAccountWham, clearAllCodex }, at) {
  let changed = false;
  if (clearAllCodex) {
    for (const rec of Object.values(state.accounts)) {
      if (rec && updateCachedQuota(rec, 'codex-bridge', null)) changed = true;
    }
  }
  const clearWham = new Set(clearAccountWham);
  for (const id of clearWham) {
    const rec = state.accounts[id];
    if (rec && updateCachedQuota(rec, 'wham-oauth', null)) changed = true;
  }
  for (const item of save) {
    if (!item?.accountId) continue;
    if (item.source === 'codex-bridge' && (clearAllCodex || !state.codexBridgeEnabled)) continue;
    if (item.source === 'wham-oauth' && clearWham.has(item.accountId)) continue;
    const normalized = normalizeCachedQuota(item, at);
    if (!normalized) continue;
    const rec = state.accounts[item.accountId] ??= { buckets: {} };
    const previous = cachedQuota(rec, normalized.source);
    if (previous && previous.observedAt > normalized.observedAt) continue;
    if (updateCachedQuota(rec, normalized.source, normalized)) changed = true;
  }
  return changed;
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return Array.isArray(value) ? value[0] : value;
  }
  return null;
}

function parseRetryAfterSeconds(raw, nowMs) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Math.ceil(Number(trimmed));
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  const delta = Math.ceil((parsed - nowMs) / 1000);
  return delta > 0 ? delta : null;
}

// Forward-compatible parser for rate-limit/quota headers on SIWC responses.
function parseSiwcQuotaHeaders(headers, nowMs = Date.now()) {
  if (!headers) return null;
  const planType = normalizePlanType(
    readHeader(headers, 'x-codex-plan-type') ?? readHeader(headers, 'x-chatgpt-plan-type'),
  );
  const retryAfterSec = parseRetryAfterSeconds(readHeader(headers, 'retry-after'), nowMs);
  const result = {};
  for (const slot of ['primary', 'secondary']) {
    const usedRaw = readHeader(headers, `x-codex-${slot}-used-percent`);
    const used = usedRaw === null ? NaN : Number(usedRaw);
    if (!Number.isFinite(used)) continue;
    const windowRaw = readHeader(headers, `x-codex-${slot}-window-minutes`);
    const windowMinutes = windowRaw === null ? NaN : Number(windowRaw);
    const resetAtRaw = readHeader(headers, `x-codex-${slot}-reset-at`);
    const resetAfterRaw = readHeader(headers, `x-codex-${slot}-reset-after-seconds`);
    let resetsAt = normalizeTimestampSeconds(resetAtRaw);
    if (!resetsAt && resetAfterRaw !== null) {
      const after = Number(resetAfterRaw);
      if (Number.isFinite(after) && after > 0) resetsAt = Math.floor(nowMs / 1000 + after);
    }
    const key = windowMinutes === 300 ? 'fiveHour'
      : windowMinutes === 10080 ? 'weekly'
        : (slot === 'primary' && !result.fiveHour ? 'fiveHour' : !result.weekly ? 'weekly' : '');
    if (!key || result[key]) continue;
    result[key] = normalizeWindow({
      usedPercent: used,
      resetsAt,
      windowMinutes: Number.isFinite(windowMinutes) && windowMinutes > 0 ? windowMinutes : undefined,
    });
  }
  if (planType) result.planType = planType;
  if (retryAfterSec) result.retryAfterSec = retryAfterSec;
  return Object.keys(result).length ? result : null;
}

function emptyUsageWindow() {
  return { requests: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, fastRequests: 0 };
}

function summarizeBuckets(buckets, nowMs) {
  const window5h = emptyUsageWindow();
  const window7d = emptyUsageWindow();
  if (!buckets || typeof buckets !== 'object') return { window5h, window7d };
  const cutoff5h = nowMs - FIVE_HOUR_MS;
  const cutoff7d = nowMs - SEVEN_DAY_MS;
  for (const [key, entry] of Object.entries(buckets)) {
    const start = Number(key);
    if (!Number.isFinite(start) || !entry || typeof entry !== 'object') continue;
    const end = start + BUCKET_MS;
    if (end <= cutoff7d) continue;
    const add = target => {
      target.requests += Number(entry.r) || 0;
      target.inputTokens += Number(entry.in) || 0;
      target.cachedTokens += Number(entry.c) || 0;
      target.outputTokens += Number(entry.out) || 0;
      target.fastRequests += Number(entry.fast) || 0;
    };
    add(window7d);
    if (end > cutoff5h) add(window5h);
  }
  return { window5h, window7d };
}

function pruneBuckets(buckets, nowMs) {
  const cutoff = nowMs - SEVEN_DAY_MS - BUCKET_MS;
  const kept = {};
  for (const [key, entry] of Object.entries(buckets || {})) {
    const start = Number(key);
    if (Number.isFinite(start) && start >= cutoff && entry && typeof entry === 'object') kept[key] = entry;
  }
  return kept;
}

function isFastTier(serviceTier) {
  return ['fast', 'priority', 'ultrafast', 'ultra-fast'].includes(String(serviceTier || '').toLowerCase());
}

function formatPlanLabel(planType) {
  const clean = normalizePlanType(planType);
  if (!clean) return '';
  if (clean === 'prolite') return 'Pro Lite';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function formatTokensCompact(tokens) {
  const n = Number(tokens) || 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(n));
}

function formatResetCountdown(resetsAtSec, nowMs = Date.now(), lang = 'zh') {
  if (!Number.isFinite(resetsAtSec) || resetsAtSec <= 0) return '';
  const diffMs = resetsAtSec * 1000 - nowMs;
  if (diffMs <= 0) return lang === 'en' ? '<1m' : '<1分钟';
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return mins > 0 ? `${mins}m` : '<1m';
}

const QUOTA_STORAGE_UNREADABLE = 'CHATGPT_QUOTA_STORAGE_UNREADABLE';

function createChatgptQuotaStore({ file, lock, now = Date.now } = {}) {
  const withLock = lock ? fn => lock(file, fn) : fn => fn();

  function emptyState() {
    return { version: 1, codexBridgeEnabled: true, accounts: {} };
  }

  function readState() {
    if (!file) return emptyState();
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed?.version !== 1 || !parsed.accounts || typeof parsed.accounts !== 'object' || Array.isArray(parsed.accounts) ||
          (parsed.codexBridgeEnabled !== undefined && typeof parsed.codexBridgeEnabled !== 'boolean')) {
        throw new Error('Invalid ChatGPT quota file format');
      }
      return {
        version: 1,
        codexBridgeEnabled: parsed.codexBridgeEnabled !== false,
        accounts: parsed.accounts,
      };
    } catch (cause) {
      if (cause.code === 'ENOENT') return emptyState();
      throw Object.assign(new Error('无法读取本机 ChatGPT 额度数据。已保留原文件，暂停 Codex 额度读取。', { cause }), {
        code: QUOTA_STORAGE_UNREADABLE,
      });
    }
  }

  function writeState(state) {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  function mutate(fn) {
    return withLock(() => {
      const state = readState();
      const result = fn(state);
      writeState(state);
      return result;
    });
  }

  function getSettings() {
    return { codexBridgeEnabled: readState().codexBridgeEnabled };
  }

  function setCodexBridgeEnabled(enabled) {
    const value = Boolean(enabled);
    return mutate(state => {
      state.codexBridgeEnabled = value;
      if (!value) updateQuotaCaches(state, { save: [], clearAccountWham: [], clearAllCodex: true }, now());
      return { codexBridgeEnabled: value };
    });
  }

  function recordGeneration({
    accountId, usage, serviceTier, headers, limitHit = false, at = now(),
  } = {}) {
    if (typeof accountId !== 'string' || !accountId) return null;
    const headerInfo = parseSiwcQuotaHeaders(headers, at);
    const inputTokens = Number(usage?.promptTokenCount) || 0;
    const cachedTokens = Number(usage?.cachedContentTokenCount) || 0;
    // The provider's total output already includes reasoning; use the known subset if no total was reported.
    const outputTokens = Number(usage?.outputTokenCount ?? usage?.thoughtsTokenCount) || 0;
    const hasUsage = inputTokens > 0 || outputTokens > 0 || cachedTokens > 0;
    return mutate(state => {
      const rec = state.accounts[accountId] ??= { buckets: {} };
      rec.buckets = pruneBuckets(rec.buckets, at);
      if (hasUsage || !limitHit) {
        const bucketKey = String(Math.floor(at / BUCKET_MS) * BUCKET_MS);
        const bucket = rec.buckets[bucketKey] ??= { r: 0, in: 0, c: 0, out: 0, fast: 0 };
        bucket.r += 1;
        bucket.in += inputTokens;
        bucket.c += cachedTokens;
        bucket.out += outputTokens;
        if (isFastTier(serviceTier)) bucket.fast += 1;
      }
      if (headerInfo?.planType) rec.planType = headerInfo.planType;
      if (headerInfo?.fiveHour || headerInfo?.weekly) {
        rec.headerQuota = {
          ...(headerInfo.fiveHour ? { fiveHour: headerInfo.fiveHour } : {}),
          ...(headerInfo.weekly ? { weekly: headerInfo.weekly } : {}),
          observedAt: at,
        };
      }
      if (limitHit) {
        rec.limitHitAt = at;
        if (headerInfo?.retryAfterSec) rec.limitRetryAt = at + headerInfo.retryAfterSec * 1000;
        else delete rec.limitRetryAt;
      } else if (hasUsage) {
        delete rec.limitHitAt;
        delete rec.limitRetryAt;
      }
      return rec;
    });
  }

  function removeAccount(accountId) {
    if (typeof accountId !== 'string' || !accountId) return;
    return mutate(state => {
      delete state.accounts[accountId];
    });
  }

  function syncCachedQuotas({ save = [], clearAccountWham = [], clearAllCodex = false } = {}) {
    if (!save.length && !clearAccountWham.length && !clearAllCodex) return false;
    return withLock(() => {
      const state = readState();
      const changed = updateQuotaCaches(state, { save, clearAccountWham, clearAllCodex }, now());
      if (changed) writeState(state);
      return changed;
    });
  }

  function summarizeAccount(account, codexSnapshot = null, at = now(), state = readState(), oauthData = null, options = {}) {
    const rec = state.accounts?.[account.id] || {};
    const localUsage = summarizeBuckets(rec.buckets, at);
    const header = resolveQuota(rec.headerQuota, 'siwc-header', at);
    const { wham, codex, codexMismatch, whamAuth } = resolveRemoteQuotas(account, rec, codexSnapshot, oauthData, {
      bridgeStatus: options.bridgeStatus, codexEnabled: state.codexBridgeEnabled !== false, at,
    });
    const quota = header || wham || codex;
    const source = quota?.source || 'local-only';
    const planType = normalizePlanType(wham?.planType || codex?.planType || rec.planType);
    const limitHitActive = Number.isFinite(rec.limitHitAt) && (at - rec.limitHitAt < LIMIT_HIT_TTL_MS)
      && (!Number.isFinite(rec.limitRetryAt) || rec.limitRetryAt > at);
    const remoteLimitHit = wham?.limitReached && at - wham.observedAt < LIMIT_HIT_TTL_MS ? wham.observedAt : null;

    return {
      accountId: account.id,
      active: Boolean(account.active),
      email: account.account?.email || null,
      status: account.status,
      sharing: Boolean(account.sharing),
      source,
      planType,
      planLabel: formatPlanLabel(planType),
      fiveHour: quota?.fiveHour ?? null,
      weekly: quota?.weekly ?? null,
      observedAt: quota?.observedAt ?? null,
      limitHitAt: limitHitActive ? rec.limitHitAt : remoteLimitHit,
      limitRetryAt: limitHitActive && Number.isFinite(rec.limitRetryAt) ? rec.limitRetryAt : null,
      codexAccountMismatch: source === 'local-only' && codexMismatch,
      quotaAuthStatus: whamAuth?.status || 'disconnected',
      quotaAuthError: whamAuth?.error || '',
      localUsage,
    };
  }

  function summarizeAll(accounts, codexSnapshot = null, at = now(), oauthData = null, options = {}) {
    const state = options.storageUnavailable ? { codexBridgeEnabled: false, accounts: {} } : readState();
    return accounts.map(account => summarizeAccount(account, codexSnapshot, at, state, oauthData, options));
  }

  return {
    getSettings,
    setCodexBridgeEnabled,
    recordGeneration,
    removeAccount,
    syncCachedQuotas,
    hasFreshWhamSnapshot: snapshot => Boolean(resolveQuota(snapshot, 'wham-oauth', now())),
    summarizeAccount,
    summarizeAll,
    readState,
  };
}

module.exports = {
  QUOTA_STORAGE_UNREADABLE,
  CHATGPT_USAGE_URL,
  CODEX_QUOTA_TTL_MS,
  FIVE_HOUR_MS,
  SEVEN_DAY_MS,
  BUCKET_MS,
  LIMIT_EXCEEDED_CODES,
  createChatgptQuotaStore,
  formatPlanLabel,
  formatResetCountdown,
  formatTokensCompact,
  normalizeEmail,
  normalizePlanType,
  normalizeWindow,
  parseSiwcQuotaHeaders,
};
