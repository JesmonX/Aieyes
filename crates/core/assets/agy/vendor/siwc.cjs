'use strict';
const { proxyFetch } = require('./proxy-transport.cjs');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { upstreamProblem, withProviderDetails } = require('./model-provider-error.cjs');
const { subscriptionSpeed } = require('./subscription-speed.cjs');
const SIWC_ISSUER = 'https://auth.openai.com';
const SIWC_RESOURCE_URL = 'https://api.openai.com/v1';
const sharing = 'chatgpt.tokens.use.direct';
const POLICY_DENIED = '3p_delegated_access_policy_denied';
const grantErrors = new Set('invalid_grant invalid_refresh_token token_expired refresh_token_expired refresh_token_invalidated refresh_token_reused'.split(' '));
const messages = {
  [POLICY_DENIED]: '当前组织的访问策略禁止向此应用授权。请联系工作区管理员检查第三方应用的访问权限。',
  subscription_sharing_usage_limit_exceeded: 'ChatGPT 订阅共享额度已达上限，不会自动切换为 API 计费。',
  subscription_sharing_user_not_eligible: '当前 ChatGPT 账号或工作区不支持订阅额度共享。',
  subscription_sharing_unsupported_capability: '当前请求包含订阅共享不支持的能力。',
  subscription_sharing_route_not_supported: '当前接口不支持订阅共享。',
  subscription_sharing_invalid_user: '无法验证 ChatGPT 订阅，请检查账号与授权。',
  subscription_sharing_usage_unavailable: 'ChatGPT 订阅服务暂不可用，请稍后重试。',
  subscription_sharing_user_unavailable: 'ChatGPT 账号暂不可用，请稍后重试。',
  chatpass_v2_scope_not_authorized: '请重新授权并允许订阅共享。',
  chatpass_v2_invalid_authorization_context: '请重新授权并允许订阅共享。',
  access_denied: '未完成 ChatGPT 授权。',
  model_not_found: '此模型不可用，请重新获取订阅模型。',
};
// Allowed difference between the local clock and the issuer's when checking token times.
const CLOCK_SKEW_SECONDS = 300;
const UNREADABLE_LOGIN = 'siwc_unreadable_login';
const fail = (code, message) => Object.assign(new Error(message), { code });

function siwcRequestTier(selection) {
  return subscriptionSpeed(selection)?.requestTier;
}

function formatSiwcError(body, status, selection) {
  const value = upstreamProblem(body);
  const raw = typeof value === 'string' ? value : value?.code;
  const denied = body?.error_code === POLICY_DENIED || value?.error_code === POLICY_DENIED;
  const normalized = typeof raw === 'string' ? raw.replace(/^subscription_sharing_v2_/, 'subscription_sharing_') : '';
  const code = denied ? POLICY_DENIED : normalized;
  if (grantErrors.has(code)) return fail(code, 'ChatGPT 登录已失效，请重新登录。');
  if (Object.hasOwn(messages, code)) return fail(code, `${messages[code]} (${code})`);
  const fallback = { 401: 'ChatGPT 未接受授权，请重新登录。', 403: 'ChatGPT 拒绝了请求。', 429: 'ChatGPT 请求过多，请稍后重试。', 400: 'ChatGPT 拒绝了请求格式。', 422: 'ChatGPT 不支持此请求格式。' };
  const identifiers = [value?.code, value?.param, Array.isArray(value?.[0]?.loc) ? value[0].loc.join('.') : undefined]
    .filter(item => typeof item === 'string' && /^[a-zA-Z0-9_.:[\]-]{1,100}$/.test(item));
  const diagnostics = [Number.isInteger(status) && status >= 100 && status <= 599 ? `HTTP ${status}` : '', ...identifiers].filter(Boolean);
  const speed = subscriptionSpeed(selection);
  if (speed && (identifiers.includes('service_tier') || identifiers.includes('body.service_tier'))) {
    return fail('siwc_request_failed', `ChatGPT 未接受 ${speed.label} 档位，可改选普通版重试。 (${diagnostics.join(', ')})`);
  }
  const message = fallback[status] || (status >= 500 ? 'ChatGPT 服务暂不可用。' : 'ChatGPT 请求失败。');
  return fail('siwc_request_failed', diagnostics.length ? `${message} (${diagnostics.join(', ')})` : message);
}
function wait(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
function createSiwcAuth({ storageFile, encryption, issuer = SIWC_ISSUER, providerMetadata, resourceUrl = SIWC_RESOURCE_URL,
  redirectPort = 0, openBrowser, fetch: remote = proxyFetch, now = Date.now, sendHostId = false }) {
  let epoch = 0, login, rotation, metadata, keys;
  const empty = { status: 'disconnected', scopes: [] };
  function storageReady() {
    if (!encryption.isAvailable()) throw new Error('系统密钥存储不可用。');
  }
  function read() {
    storageReady();
    try {
      const value = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
      if (value.version !== 1 || typeof value.encrypted !== 'string') throw new Error();
      const data = JSON.parse(encryption.decrypt(Buffer.from(value.encrypted, 'base64')));
      if (!['connected', 'disconnected', 'reauth_required'].includes(data.status) || !Array.isArray(data.scopes)) throw new Error();
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return { ...empty };
      throw fail(UNREADABLE_LOGIN, '无法读取已保存的 ChatGPT 登录，原文件未更改。');
    }
  }
  function write(value) {
    storageReady();
    fs.mkdirSync(path.dirname(storageFile), { recursive: true, mode: 0o700 });
    const temp = `${storageFile}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: 1, encrypted: Buffer.from(encryption.encrypt(JSON.stringify(value))).toString('base64') }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, storageFile);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  function getStatus() {
    const value = read();
    return { status: value.status, sharing: value.status === 'connected' && Boolean(value.credentials) && value.scopes.includes(sharing),
      ...(value.identity ? { account: value.identity } : {}) };
  }
  async function json(url, operation, init = {}, timeout = 15000) {
    const deadline = AbortSignal.timeout(timeout);
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    const response = await remote(url, { ...init, signal, redirect: 'error' });
    const result = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok) {
      const error = withProviderDetails(formatSiwcError(result, response.status), response);
      error.message = `${operation}失败：${error.message}`;
      throw error;
    }
    return result;
  }
  function getProviderMetadata() {
    metadata ??= Promise.resolve(providerMetadata ?? json(`${issuer}/.well-known/openid-configuration`, '读取登录配置')).then(data => {
      if (data?.issuer !== issuer) throw new Error('无法验证 ChatGPT 登录配置。');
      for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'revocation_endpoint']) {
        if (key === 'revocation_endpoint' && data[key] === undefined) continue;
        const url = new URL(data[key]);
        if (url.origin !== issuer || url.username || url.password || url.hash) throw new Error('无法验证 ChatGPT 登录配置。');
      }
      return data;
    }).catch(error => { metadata = undefined; throw error; });
    return metadata;
  }
  // Returns why the claims are unacceptable, or null. Time is checked last and reported apart:
  // a local clock that is off makes valid tokens look issued in the future or already expired.
  function claimsProblem(claims, clientId, nonce, at) {
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer) return 'issuer';
    if (!aud.includes(clientId) || aud.some(a => typeof a !== 'string')) return 'audience';
    if ((aud.length > 1 || claims.azp !== undefined) && claims.azp !== clientId) return 'azp';
    if (typeof claims.sub !== 'string' || !claims.sub) return 'subject';
    if (nonce !== undefined && claims.nonce !== nonce) return 'nonce';
    const times = [claims.iat, claims.exp, ...(claims.nbf === undefined ? [] : [claims.nbf])];
    if (!times.every(Number.isFinite)) return 'time_claims';
    const seconds = at / 1000;
    if (claims.exp <= seconds - CLOCK_SKEW_SECONDS || claims.iat > seconds + CLOCK_SKEW_SECONDS ||
        (claims.nbf !== undefined && claims.nbf > seconds + CLOCK_SKEW_SECONDS)) return 'clock';
    return null;
  }
  async function verify(token, clientId, nonce, at = now()) {
    const invalid = reason => fail('invalid_id_token', `无法验证 ChatGPT 身份，请重新登录。(${reason})`);
    if (typeof token !== 'string' || token.length > 65536) throw invalid('format');
    const pieces = token.split('.');
    if (pieces.length !== 3 || pieces.some(p => !/^[\w-]+$/.test(p))) throw invalid('format');
    let header, claims;
    try {
      [header, claims] = pieces.slice(0, 2).map(p => JSON.parse(Buffer.from(p, 'base64url')));
    } catch { throw invalid('format'); }
    if (header?.alg !== 'RS256' || (header.kid !== undefined && typeof header.kid !== 'string') || header.crit !== undefined || !claims) throw invalid('header');
    let key;
    try {
      const { jwks_uri } = await getProviderMetadata();
      const find = set => {
        const eligible = set?.keys?.filter(k => k?.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig') && (!k.key_ops || k.key_ops.includes('verify'))) || [];
        return header.kid === undefined ? (eligible.length === 1 ? eligible[0] : undefined) : eligible.find(k => k.kid === header.kid);
      };
      key = find(keys);
      if (!key) key = find(keys = await json(jwks_uri, '读取签名密钥'));
      key = crypto.createPublicKey({ key, format: 'jwk' });
      if (key.asymmetricKeyDetails.modulusLength < 2048) throw new Error();
    } catch { throw fail('identity_verification_unavailable', '暂时无法获取 ChatGPT 签名密钥，请稍后重试。'); }
    if (!crypto.verify('RSA-SHA256', Buffer.from(pieces.slice(0, 2).join('.')), key, Buffer.from(pieces[2], 'base64url'))) throw invalid('signature');
    const problem = claimsProblem(claims, clientId, nonce, at);
    if (problem === 'clock') throw fail('clock_skew', '本机时间与 ChatGPT 服务器相差超过 5 分钟，请同步系统时间后重试。');
    if (problem) throw invalid(problem);
    return { subject: claims.sub, identity: Object.fromEntries(['name', 'email'].filter(k => typeof claims[k] === 'string').map(k => [k, claims[k]])) };
  }
  function fields(data, priorScopes, refresh = false) {
    const bad = () => fail('invalid_token_response', 'ChatGPT 返回的授权不完整，请重新登录。');
    const scope = data?.scope ?? priorScopes?.join(' ');
    if (typeof scope !== 'string') throw bad();
    const scopes = scope.split(/\s+/).filter(Boolean);
    if (!data.access_token && !refresh && !scopes.includes(sharing) && !scopes.includes('offline_access')) return { scopes };
    if (typeof data.access_token !== 'string' || !data.access_token || !/^bearer$/i.test(data.token_type) ||
        !Number.isFinite(data.expires_in) || data.expires_in <= 0 || !Number.isFinite(now() + data.expires_in * 1000) ||
        ((refresh || scopes.includes('offline_access')) && (typeof data.refresh_token !== 'string' || !data.refresh_token))) throw bad();
    return { scopes, credentials: { accessToken: data.access_token, refreshToken: data.refresh_token,
      expiresAt: now() + data.expires_in * 1000, earliestRefreshAt: data.earliest_refresh_at } };
  }
  async function tokens(params, signal) {
    const config = await wait(getProviderMetadata(), signal);
    const operation = params.grant_type === 'refresh_token' ? '续期登录凭据' : '用授权码换取登录凭据';
    return json(config.token_endpoint, operation, {
      method: 'POST', body: new URLSearchParams({ ...params, resource: resourceUrl }), signal,
    }, 30000);
  }
  const random = () => crypto.randomBytes(32).toString('base64url');
  const hash = (value, encoding) => crypto.createHash('sha256').update(value).digest(encoding);
  const mismatch = () => fail('account_mismatch', 'ChatGPT 返回的账号与已保存账号不一致。');
  function current(id, signal) {
    signal?.throwIfAborted();
    if (epoch !== id) throw new Error('ChatGPT 登录状态已更改，请重试。');
  }
  async function signIn(options = {}) {
    if (login || rotation) throw new Error('ChatGPT 正在更新授权，请稍后重试。');
    const saved = read();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000), ...(options.signal ? [options.signal] : [])]);
    const id = ++epoch;
    login = controller;
    let server;
    try {
      const state = random(), nonce = random(), verifier = random();
      const previous = saved.clientId;
      const config = await wait(getProviderMetadata(), signal);
      current(id, signal);
      let resolve, reject, settled = false;
      const callback = new Promise((ok, bad) => { resolve = ok; reject = bad; });
      callback.catch(() => {});
      const script = 'history.replaceState(null,"","/auth/complete")';
      server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'sha256-${hash(script, 'base64')}'; frame-ancestors 'none'; base-uri 'none'`);
        const host = `127.0.0.1:${server.address()?.port}`;
        let url;
        try { url = new URL(req.url, `http://${host}`); } catch { return res.writeHead(400).end(); }
        if (settled || req.method !== 'GET' || req.headers.host !== host || url.origin !== `http://${host}` || url.pathname !== '/auth/callback') return res.writeHead(404).end();
        const query = url.searchParams;
        const states = query.getAll('state');
        const received = Buffer.from(states[0] || '');
        if (states.length !== 1 || received.length !== state.length || !crypto.timingSafeEqual(received, Buffer.from(state))) return res.writeHead(400).end('Invalid state');
        settled = true;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(`<!doctype html><meta charset="utf-8"><title>AGY Lab</title><p>请返回 AGY Lab 查看授权结果。</p><script>${script}</script>`);
        if (query.get('error_code') === POLICY_DENIED) return reject(formatSiwcError({ error: POLICY_DENIED }));
        if (query.has('error')) return reject(formatSiwcError({ error: query.get('error') }));
        const code = query.get('code'), clientId = query.get('client_id') ?? previous;
        if (!code || query.getAll('code').length !== 1 || query.getAll('client_id').length > 1 ||
            !/^[\w-]{1,200}$/.test(clientId || '') || clientId === 'dynamic_agent_client' || (previous && previous !== clientId)) {
          return reject(new Error('ChatGPT 未完成应用注册，请重试。'));
        }
        resolve({ code, clientId });
      });
      server.listen(redirectPort, '127.0.0.1');
      await once(server, 'listening');
      server.on('error', () => reject(new Error('本机授权回调不可用。')));
      current(id, signal);
      const redirect_uri = `http://127.0.0.1:${server.address().port}/auth/callback`;
      const url = new URL(config.authorization_endpoint);
      const hostId = saved.hostId ?? `urn:uuid:${crypto.randomUUID()}`;
      if (sendHostId && !saved.hostId) write({ ...saved, hostId });
      url.search = new URLSearchParams({ client_id: previous || 'dynamic_agent_client', response_type: 'code', redirect_uri,
        scope: `openid profile email offline_access resource.invoke ${sharing}`, resource: resourceUrl, state, nonce,
        code_challenge_method: 'S256', code_challenge: hash(verifier, 'base64url'),
        ...(!previous ? { agent_name_hint: 'AGY Lab' } : {}),
        ...(saved.identity?.email ? { login_hint: saved.identity.email } : {}),
        ...(options.reconsent ? { prompt: 'consent' } : {}), ...(sendHostId ? { ext_agent_host_id: hostId } : {}) });
      await wait(Promise.resolve((options.openBrowser || openBrowser)(url.href)), signal);
      const { code, clientId } = await wait(callback, signal);
      current(id, signal);
      write({ ...saved, clientId, hostId });
      const data = await tokens({ grant_type: 'authorization_code', code, client_id: clientId, code_verifier: verifier, redirect_uri }, signal);
      const identity = await wait(verify(data?.id_token, clientId, nonce), signal);
      if (saved.subject && saved.subject !== identity.subject) throw mismatch();
      current(id, signal);
      write({ status: 'connected', clientId, hostId, ...identity, ...fields(data) });
      return getStatus();
    } finally {
      server?.close();
      server?.closeAllConnections();
      if (login === controller) login = undefined;
    }
  }
  async function refresh(saved, id) {
    try {
      let pending = saved.pendingRefresh;
      let next;
      if (pending) next = pending.fields;
      else {
        if (!saved.credentials.refreshToken) throw formatSiwcError({ error: 'invalid_grant' });
        const data = await tokens({ grant_type: 'refresh_token', client_id: saved.clientId, refresh_token: saved.credentials.refreshToken }, AbortSignal.timeout(60000));
        current(id);
        next = fields(data, saved.scopes, true);
        if (data.id_token !== undefined) {
          pending = { fields: next, token: data.id_token, receivedAt: now() };
          write({ ...saved, pendingRefresh: pending });
        }
      }
      let identity;
      if (pending) {
        identity = await verify(pending.token, saved.clientId, undefined, pending.receivedAt);
        if (saved.subject !== identity.subject) throw mismatch();
      }
      current(id);
      const result = { ...saved, ...next, ...identity };
      delete result.pendingRefresh;
      write(result);
      return result;
    } catch (error) {
      current(id);
      if (grantErrors.has(error.code) || ['invalid_id_token', 'invalid_token_response', 'account_mismatch'].includes(error.code)) {
        const { credentials, pendingRefresh, ...rest } = saved;
        write({ ...rest, status: 'reauth_required', scopes: [] });
      }
      throw error;
    }
  }
  async function getAccessToken(signal) {
    if (login) throw new Error('请先完成 ChatGPT 登录。');
    const id = epoch;
    current(id, signal);
    let saved = read();
    if (saved.status !== 'connected') throw new Error('请登录 ChatGPT。');
    if (!saved.scopes.includes(sharing) || !saved.credentials) throw new Error('请重新授权并允许 ChatGPT 订阅共享。');
    const earliest = saved.credentials.earliestRefreshAt;
    const after = typeof earliest === 'number' ? earliest * 1000 : Date.parse(earliest);
    if (saved.pendingRefresh || (saved.credentials.expiresAt <= now() + 60000 && !(after > now()))) {
      if (rotation?.id !== id) {
        const task = { id };
        rotation = task;
        task.promise = refresh(saved, id).finally(() => { if (rotation === task) rotation = undefined; });
      }
      saved = await wait(rotation.promise, signal);
    }
    current(id, signal);
    if (!saved.scopes.includes(sharing)) throw new Error('请重新授权并允许 ChatGPT 订阅共享。');
    if (saved.credentials.expiresAt <= now()) throw new Error('ChatGPT 授权暂无法刷新，请稍后重试。');
    return saved.credentials.accessToken;
  }
  async function signOut() {
    ++epoch;
    login?.abort();
    const saved = read();
    const token = saved.pendingRefresh?.fields.credentials.refreshToken ?? saved.credentials?.refreshToken;
    write({ ...empty, hostId: saved.hostId });
    let remoteRevoked = false;
    if (token) {
      const config = await getProviderMetadata().catch(() => ({}));
      if (config.revocation_endpoint) for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await remote(config.revocation_endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
            body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: saved.clientId }) });
          await response.body?.cancel();
          if (response.status === 200) remoteRevoked = true;
          if (response.status < 500) break;
        } catch { /* Retry once without exposing the credential. */ }
      }
    }
    const warning = !remoteRevoked && (token || saved.credentials) ? '本机已退出；无法确认远端撤销，请在 ChatGPT 设置中断开连接。' : undefined;
    return { ...getStatus(), remoteRevoked, warning };
  }
  return { signIn, signOut, getStatus, getSubject: () => read().subject, getAccessToken };
}
module.exports = { UNREADABLE_LOGIN, createSiwcAuth, SIWC_RESOURCE_URL, SIWC_ISSUER, siwcRequestTier, formatSiwcError, waitForSiwcOperation: wait };
