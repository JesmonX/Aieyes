'use strict';

const http = require('node:http');
const https = require('node:https');
const { pipeline, Readable } = require('node:stream');
const { URL } = require('node:url');
const zlib = require('node:zlib');
const { DIRECT, isLoopbackHost, parseProxyUrl, resolveEnvProxy } = require('./proxy-config.cjs');
const { createTunnelAgent, isProxyConnectFailure } = require('./proxy-tunnel.cjs');

const MAX_AGENTS = 4;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NO_BODY = new Set([204, 205, 304]);
const defaultResolver = (url, options) => resolveEnvProxy(url, process.env, options);
let activeResolver = defaultResolver;

function setProxyResolver(resolve) { activeResolver = resolve ?? defaultResolver; }
function getProxyResolver() { return activeResolver; }

function awaitResolution(result, signal) {
  if (!signal) return result;
  return new Promise((resolve, reject) => {
    function abort() {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
    const finish = settle => value => {
      signal.removeEventListener('abort', abort);
      settle(value);
    };
    // Always observe rejection, even if cancellation wins before the resolver finishes.
    Promise.resolve(result).then(finish(resolve), finish(reject));
    if (signal.aborted) abort();
  });
}

function validateProxyRoute(route) {
  if (!['http', 'https', 'socks5'].includes(route?.type)) throw new Error('无法确定代理线路。');
  const parsed = parseProxyUrl(route.url);
  if (parsed.type !== route.type) throw new Error('代理线路与协议不一致。');
  return parsed;
}

async function resolveProxyRoutes(url, { resolver = activeResolver, allowLoopback = false, signal } = {}) {
  signal?.throwIfAborted();
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('仅支持 HTTP 或 HTTPS 网络请求。');
  if (!allowLoopback && isLoopbackHost(url.hostname)) return [DIRECT];
  const result = await awaitResolution(resolver(url, { allowLoopback, signal }), signal);
  signal?.throwIfAborted();
  const routes = Array.isArray(result) ? result : [result];
  if (routes[0]?.type === 'direct') return [DIRECT];
  if (!routes.length) throw new Error('无法确定代理线路。');
  // A failed proxy must not disclose the request by falling back to DIRECT.
  return routes.filter(route => route?.type !== 'direct').map(validateProxyRoute);
}

async function resolveProxyForUrl(target, options) {
  const [route] = await resolveProxyRoutes(new URL(target), options);
  return route;
}

function guardRequest(request) {
  let failed;
  const onError = error => { failed ??= error; };
  request.on('error', onError);
  return {
    get error() { return failed; },
    release() { request.off('error', onError); },
  };
}

function waitForAssignedSocket(request, guard) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      request.off('socket', onSocket);
      request.off('error', onError);
      request.off('close', onClose);
      if (error) reject(error);
      else resolve();
    }
    function onSocket() { finish(); }
    function onError(error) { finish(error); }
    function onClose() {
      finish(guard.error || Object.assign(new Error('Request closed before socket assignment'), { code: 'ECONNRESET' }));
    }
    request.once('socket', onSocket);
    request.once('error', onError);
    request.once('close', onClose);
    if (guard.error) onError(guard.error);
    else if (request.socket) onSocket();
    else if (request.destroyed) onClose();
  });
}

function handoffRequest(request, guard) {
  if (guard.error) {
    request.destroy();
    throw guard.error;
  }
  function onListener(event) {
    if (event !== 'error') return;
    request.off('newListener', onListener);
    guard.release();
    // newListener fires before the handler is registered; deliver any buffered error afterward.
    if (guard.error) process.nextTick(() => {
      if (request.listenerCount('error')) request.emit('error', guard.error);
    });
  }
  request.on('newListener', onListener);
  return request;
}

async function openRoutedRequest(open, target, routes, options, callback) {
  for (const [index, route] of routes.entries()) {
    const request = open(target, route, options, callback);
    const guard = guardRequest(request);
    if (index === routes.length - 1) return handoffRequest(request, guard);
    try {
      // A tunnel is assigned only after its handshake; the caller cannot send anything yet.
      await waitForAssignedSocket(request, guard);
    } catch (error) {
      request.destroy();
      options.signal?.throwIfAborted();
      if (!isProxyConnectFailure(error)) throw error;
      continue;
    }
    return handoffRequest(request, guard);
  }
}

function proxyRequestOptions(target, route, options) {
  const headers = options.headers || {};
  const withHost = Array.isArray(headers)
    ? (headers.some((part, i) => i % 2 === 0 && part.toLowerCase() === 'host') ? headers : ['Host', target.host, ...headers])
    : Object.keys(headers).some(key => key.toLowerCase() === 'host') ? headers : { ...headers, Host: target.host };
  return { ...options, hostname: route.host, port: route.port,
    path: target.origin + target.pathname + target.search, headers: withHost };
}

function destroyFreeSockets(agent) {
  for (const sockets of Object.values(agent.freeSockets || {})) {
    for (const socket of [...sockets]) socket.destroy();
  }
}

function createProxyRequestPool({ resolveProxy, allowLoopback = false, tlsOptions } = {}) {
  const direct = {
    'http:': new http.Agent({ keepAlive: true }),
    'https:': new https.Agent({ keepAlive: true, ca: tlsOptions?.ca }),
  };
  const tunnels = new Map();
  const retired = new Set();
  let closed = false;

  function proxyAgentFor(route, protocol, forward) {
    const key = `${route.url}|${protocol}|${forward}`;
    let entry = tunnels.get(key);
    if (!entry) {
      entry = { agent: createTunnelAgent(route, protocol, { forward, tlsOptions }), active: 0 };
      if (tunnels.size === MAX_AGENTS) {
        const [oldKey, old] = tunnels.entries().next().value;
        tunnels.delete(oldKey);
        if (old.active) retired.add(old);
        else old.agent.destroy();
      }
    }
    tunnels.delete(key);
    tunnels.set(key, entry);
    return entry;
  }

  function open(target, route, options, callback) {
    options.signal?.throwIfAborted();
    if (closed) throw new Error('网络连接池已关闭。');
    const protocol = target.protocol;
    const client = protocol === 'https:' ? https : http;
    if (route.type === 'direct') return client.request(target, { ...options, agent: direct[protocol] }, callback);
    const forward = protocol === 'http:' && route.type !== 'socks5';
    const agentProtocol = forward ? `${route.type}:` : protocol;
    const entry = proxyAgentFor(route, agentProtocol, forward);
    // The Agent needs the same signal before Node has assigned a socket to this request.
    const agentOptions = { agent: entry.agent, tunnelSignal: options.signal };
    const request = forward
      ? (route.type === 'https' ? https : http).request({ ...proxyRequestOptions(target, route, options), ...agentOptions }, callback)
      : client.request(target, { ...options, ...agentOptions }, callback);
    entry.active++;
    request.once('close', () => {
      if (!--entry.active && retired.delete(entry)) entry.agent.destroy();
    });
    return request;
  }

  return {
    open,
    async request(url, options, callback) {
      const target = new URL(url);
      const routes = await resolveProxyRoutes(target, { resolver: resolveProxy, allowLoopback, signal: options.signal });
      return openRoutedRequest(open, target, routes, options, callback);
    },
    resetIdleSockets() {
      for (const agent of Object.values(direct)) destroyFreeSockets(agent);
      for (const { agent } of [...tunnels.values(), ...retired]) destroyFreeSockets(agent);
    },
    destroy() {
      closed = true;
      for (const agent of Object.values(direct)) agent.destroy();
      for (const { agent } of [...tunnels.values(), ...retired]) agent.destroy();
      tunnels.clear();
      retired.clear();
    },
  };
}

const sharedPool = createProxyRequestPool();

function fetchBody(body, headers) {
  if (body == null) return undefined;
  if (typeof body === 'string') {
    if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
  } else if (body instanceof URLSearchParams) {
    body = body.toString();
    if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
  } else if (!(body instanceof Uint8Array)) {
    throw new TypeError('不支持通过代理发送此类型的请求正文。');
  }
  const data = Buffer.from(body);
  headers.set('content-length', String(data.length));
  return data;
}

const DECODERS = new Map([['gzip', zlib.createGunzip], ['x-gzip', zlib.createGunzip],
  ['deflate', zlib.createUnzip], ['br', zlib.createBrotliDecompress]]);

function responseBody(incoming, headers) {
  const decoders = (headers.get('content-encoding') ?? '').toLowerCase().split(',').reverse()
    .map(name => name.trim()).filter(name => name && name !== 'identity').map(name => DECODERS.get(name));
  // If an encoding is unknown, the original bytes are more useful than a partially decoded body.
  const stream = decoders.length && decoders.every(Boolean)
    ? pipeline(incoming, ...decoders.map(decode => decode()), () => { /* The web reader observes stream errors. */ })
    : incoming;
  return Readable.toWeb(stream, {
    strategy: { highWaterMark: stream.readableHighWaterMark, size: chunk => chunk.byteLength },
  });
}

function httpResponseError(error, status) {
  return Object.assign(new TypeError(`${error.message} (HTTP ${status})`, { cause: error }), { httpStatus: status });
}

function sendRequest(target, routes, pool, init) {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  const body = fetchBody(init.body, headers);
  if (body && ['GET', 'HEAD'].includes(method)) throw new TypeError('此请求方法不支持正文。');
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
  if (routes[0].type === 'direct') {
    // Preserve the defaults sent by Node's Fetch before DIRECT used its own agent.
    if (!headers.has('accept')) headers.set('accept', '*/*');
    if (!headers.has('user-agent')) headers.set('user-agent', 'node');
  }
  const options = { method, headers: Object.fromEntries(headers), signal: init.signal };
  return new Promise((resolve, reject) => {
    openRoutedRequest(pool.open, target, routes, options, incoming => {
      try {
        const responseHeaders = new Headers();
        for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
          responseHeaders.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
        }
        const skipBody = method === 'HEAD' || NO_BODY.has(incoming.statusCode);
        const response = new Response(skipBody ? null : responseBody(incoming, responseHeaders), {
          status: incoming.statusCode, statusText: incoming.statusMessage, headers: responseHeaders,
        });
        if (skipBody) incoming.resume();
        resolve(response);
      } catch (error) {
        incoming.destroy();
        reject(httpResponseError(error, incoming.statusCode));
      }
    }).then(req => {
      req.on('error', reject);
      req.end(body);
    }).catch(reject);
  });
}

function afterRedirect(init, status, from, to) {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  let next = { ...init, headers };
  if ((status === 303 && !['HEAD', 'GET'].includes(method)) || ([301, 302].includes(status) && method === 'POST')) {
    next = { ...next, method: 'GET', body: undefined };
    for (const label of ['content-length', 'content-type', 'content-encoding', 'content-language', 'content-location']) headers.delete(label);
  }
  if (from.origin !== to.origin) {
    for (const label of ['authorization', 'cookie', 'proxy-authorization', 'host']) headers.delete(label);
  }
  return next;
}

function displayResponse(response, url, redirected) {
  if (response.url === url.href && response.redirected === redirected) return response;
  Object.defineProperties(response, { url: { value: url.href }, redirected: { value: redirected } });
  return response;
}

async function proxyFetch(url, init = {}, { pool = sharedPool, ...resolution } = {}) {
  try {
    let target = new URL(url);
    const redirect = init.redirect || 'follow';
    for (let count = 0; ; count++) {
      if (target.username || target.password) throw new Error('网络请求地址不能包含账号或密码。');
      const routes = await resolveProxyRoutes(target, { ...resolution, signal: init.signal });
      // Both direct and proxy connections use private agents; do not reapply system proxy settings.
      const upstream = await sendRequest(target, routes, pool, init);
      const isRedirect = REDIRECTS.has(upstream.status);
      const location = isRedirect && upstream.headers.get('location');
      const rejectRedirect = isRedirect && (redirect === 'error' || (location && count === 10));
      if (!rejectRedirect && (!location || redirect === 'manual')) return displayResponse(upstream, target, count > 0);
      await upstream.body?.cancel().catch(() => {});
      if (rejectRedirect) {
        const error = Object.assign(new Error('请求遇到意外重定向。'), { code: 'ERR_UNEXPECTED_REDIRECT' });
        throw httpResponseError(error, upstream.status);
      }
      // Handle redirects per hop so the next host is subject to the same proxy policy.
      const next = new URL(location, target);
      init = afterRedirect(init, upstream.status, target, next);
      target = next;
    }
  } catch (error) {
    if (init.signal?.aborted) throw init.signal.reason;
    if (error instanceof TypeError && error.cause) throw error;
    throw new TypeError('fetch failed', { cause: error });
  }
}

module.exports = {
  setProxyResolver, getProxyResolver, resolveProxyForUrl, createProxyRequestPool,
  resetIdleProxySockets: () => sharedPool.resetIdleSockets(), proxyFetch,
};
