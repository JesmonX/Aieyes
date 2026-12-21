'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { domainToASCII } = require('node:url');

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_CONNECT_HEAD = 16 * 1024;
const proxyConnectFailures = new WeakSet();
const tunnelSetupFailures = new WeakSet();

function connectionError(message, code = 'EPROTO') {
  return Object.assign(new Error(message), { code });
}

function address(host, port) {
  if (typeof host !== 'string') throw new TypeError('Invalid proxy tunnel host');
  const bracketed = host.startsWith('[') && host.endsWith(']');
  if (bracketed) host = host.slice(1, -1);
  let family = net.isIP(host);
  if ((bracketed && family !== 6) || (family === 6 ? host.includes('%') : /[\x00-\x20\x7f[\]\\/:@?#%]/u.test(host))) {
    throw new TypeError('Invalid proxy tunnel host');
  }
  if (!family) {
    host = domainToASCII(host);
    const name = host.endsWith('.') ? host.slice(0, -1) : host;
    if (name.length > 253 || !name.split('.').every(label => /^[a-z0-9_-]{1,63}$/i.test(label))) {
      throw new TypeError('Invalid proxy tunnel host');
    }
    family = net.isIP(host);
  }
  port = Number(port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('Invalid proxy tunnel port');
  return { host, port, family };
}

function abortError(signal) {
  if (signal.reason?.name === 'TimeoutError') return connectionError('Proxy tunnel establishment timed out', 'ETIMEDOUT');
  if (signal.reason instanceof Error) return signal.reason;
  return connectionError('Proxy tunnel establishment aborted', 'ABORT_ERR');
}

function trackSocketError(socket) {
  let failed;
  const onError = error => { failed ??= error; };
  socket.on('error', onError);
  return {
    get error() { return failed; },
    release() { socket.off('error', onError); },
  };
}

function waitForSocket(socket, signal, event, guard, read = () => socket) {
  return new Promise((resolve, reject) => {
    function finish(error, value) {
      socket.off(event, onReady);
      socket.off('error', onError);
      socket.off('end', onClose);
      socket.off('close', onClose);
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(value);
    }
    function onReady() {
      try {
        const value = read();
        if (value !== null) finish(null, value);
      } catch (error) {
        onError(error);
      }
    }
    function onError(error) { finish(error); }
    function onClose() { onError(connectionError('Proxy tunnel closed during establishment', 'ECONNRESET')); }
    function onAbort() { onError(abortError(signal)); }

    socket.on(event, onReady);
    socket.once('error', onError);
    // Node emits its own TLS error after 'end' if the handshake is incomplete.
    const waitingForTls = event === 'secureConnect';
    if (!waitingForTls) socket.once('end', onClose);
    socket.once('close', onClose);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else if (guard.error) onError(guard.error);
    else if (socket.destroyed || (!waitingForTls && socket.readableEnded)) onClose();
    else if (event === 'readable') onReady();
  });
}

function readConnectHead(socket, signal, guard) {
  const head = Buffer.allocUnsafe(MAX_CONNECT_HEAD);
  let length = 0;
  return waitForSocket(socket, signal, 'readable', guard, () => {
    const size = Math.min(socket.readableLength, head.length - length);
    if (!size) return null;
    const chunk = socket.read(size);
    if (!chunk) return null;
    chunk.copy(head, length);
    const start = Math.max(0, length - 3);
    length += chunk.length;
    const boundary = head.subarray(0, length).indexOf('\r\n\r\n', start);
    if (boundary >= 0) {
      const end = boundary + 4;
      if (end < length) socket.unshift(head.subarray(end, length));
      return head.toString('latin1', 0, end);
    }
    if (length === head.length) throw connectionError('HTTP proxy response headers are too large');
    return null;
  });
}

async function openHttpConnectTunnel(socket, target, signal, guard) {
  const host = target.family === 6 ? `[${target.host}]` : target.host;
  const authority = `${host}:${target.port}`;
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  const head = await readConnectHead(socket, signal, guard);
  const status = /^HTTP\/1\.[01] (\d{3})(?: [^\r\n]*)?\r\n/.exec(head);
  if (!status) throw connectionError('Invalid HTTP proxy response');
  const statusCode = Number(status[1]);
  if (statusCode < 200 || statusCode >= 300) {
    throw Object.assign(connectionError(`HTTP proxy refused CONNECT (status ${statusCode})`), { statusCode });
  }
}

function ipv6Bytes(host) {
  // The URL parser gives dotted IPv4 tails the same hexadecimal form as other IPv6 addresses.
  const [head, tail] = new URL(`http://[${host}]/`).hostname.slice(1, -1).split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const bytes = Buffer.alloc(16);
  left.forEach((word, index) => bytes.writeUInt16BE(parseInt(word, 16), index * 2));
  right.forEach((word, index) => bytes.writeUInt16BE(parseInt(word, 16), (8 - right.length + index) * 2));
  return bytes;
}

function socksAddress({ host, family }) {
  if (family === 4) return Buffer.from([1, ...host.split('.').map(Number)]);
  if (family === 6) return Buffer.concat([Buffer.from([4]), ipv6Bytes(host)]);
  const name = Buffer.from(host, 'ascii');
  return Buffer.concat([Buffer.from([3, name.length]), name]);
}

async function openSocks5Tunnel(socket, target, signal, guard) {
  const read = size => waitForSocket(socket, signal, 'readable', guard, () => socket.read(size));
  socket.write(Buffer.from([5, 1, 0]));
  const [version, method] = await read(2);
  if (version !== 5 || method !== 0) throw connectionError('SOCKS5 proxy did not accept unauthenticated negotiation');

  const port = Buffer.alloc(2);
  port.writeUInt16BE(target.port);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0]), socksAddress(target), port]));
  const [replyVersion, status, reserved, type] = await read(4);
  if (replyVersion !== 5 || reserved !== 0) throw connectionError('Invalid SOCKS5 proxy response');
  let boundSize;
  if (type === 1) boundSize = 4;
  else if (type === 4) boundSize = 16;
  else if (type === 3) [boundSize] = await read(1);
  if (!boundSize) throw connectionError('Invalid SOCKS5 proxy bound address');
  await read(boundSize + 2);
  if (status !== 0) throw Object.assign(connectionError(`SOCKS5 proxy refused CONNECT (status ${status})`), { socksStatus: status });
}

function connectTls({ host, port, family }, socket, { ca } = {}) {
  return tls.connect({
    host, port, socket, ca,
    servername: family ? undefined : host,
    rejectUnauthorized: true,
    ALPNProtocols: ['http/1.1'],
    keepAlive: true,
  });
}

async function connectProxy(proxy, target, tlsOptions, signal) {
  if (signal.aborted) throw abortError(signal);
  const secureProxy = proxy.type === 'https';
  const socket = secureProxy ? connectTls(proxy, undefined, tlsOptions)
    : net.connect({ host: proxy.host, port: proxy.port, keepAlive: true });
  const guard = trackSocketError(socket);
  try {
    await waitForSocket(socket, signal, secureProxy ? 'secureConnect' : 'connect', guard);
    if (target) {
      const handshake = proxy.type === 'socks5' ? openSocks5Tunnel : openHttpConnectTunnel;
      await handshake(socket, target, signal, guard);
    }
    return { socket, guard };
  } catch (error) {
    socket.destroy();
    // Nothing but proxy negotiation has been sent. Never classify origin TLS failures as proxy failures.
    proxyConnectFailures.add(error);
    throw error;
  }
}

async function connectOriginTls(target, { socket, guard: proxyGuard }, tlsOptions, signal) {
  let secureSocket;
  try {
    if (proxyGuard.error) throw proxyGuard.error;
    if (socket.destroyed || socket.readableEnded) {
      throw connectionError('Proxy tunnel closed during establishment', 'ECONNRESET');
    }
    secureSocket = connectTls(target, socket, tlsOptions);
    const guard = trackSocketError(secureSocket);
    await waitForSocket(secureSocket, signal, 'secureConnect', guard);
    proxyGuard.release();
    return { socket: secureSocket, guard };
  } catch (error) {
    secureSocket?.destroy();
    socket.destroy();
    throw error;
  }
}

function createTunnelAgent(proxy, targetProtocol, { forward = false, tlsOptions, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!['http', 'https', 'socks5'].includes(proxy?.type)) throw new TypeError('Unsupported proxy tunnel type');
  proxy = { ...address(proxy.host, proxy.port), type: proxy.type };
  if (!['http:', 'https:', 'http', 'https'].includes(targetProtocol)) throw new TypeError('Unsupported proxy target protocol');
  const secureTarget = targetProtocol === 'https:' || targetProtocol === 'https';
  const BaseAgent = secureTarget ? https.Agent : http.Agent;

  class TunnelAgent extends BaseAgent {
    #pending = new AbortController();

    createConnection(options, callback) {
      let signal;
      const connect = async () => {
        const target = forward ? undefined : address(options.hostname ?? options.host, options.port ?? this.defaultPort);
        // ClientRequest handles signal itself and strips it before calling this agent.
        const signals = [this.#pending.signal, AbortSignal.timeout(timeoutMs)];
        if (options.tunnelSignal) signals.push(options.tunnelSignal);
        signal = AbortSignal.any(signals);
        const established = await connectProxy(proxy, target, tlsOptions, signal);
        return !forward && secureTarget ? connectOriginTls(target, established, tlsOptions, signal) : established;
      };
      const fail = error => {
        if (error && typeof error === 'object') tunnelSetupFailures.add(error);
        callback(error);
      };
      connect().then(({ socket, guard }) => {
        let error;
        if (signal.aborted) error = abortError(signal);
        else if (guard.error) error = guard.error;
        else if (socket.destroyed) error = connectionError('Proxy tunnel closed during establishment', 'ECONNRESET');
        if (error) {
          socket.destroy();
          fail(error);
          return;
        }
        callback(null, socket);
        // ClientRequest attaches its socket error listener on the next tick.
        process.nextTick(() => {
          if (!socket.destroyed && socket.listenerCount('error') > 1) guard.release();
        });
      }, fail);
    }

    destroy() {
      this.#pending.abort(connectionError('Proxy tunnel agent destroyed', 'ECONNABORTED'));
      this.#pending = new AbortController();
      return super.destroy();
    }
  }

  return new TunnelAgent({ keepAlive: true });
}

module.exports = {
  createTunnelAgent,
  isProxyConnectFailure: error => proxyConnectFailures.has(error),
  isTunnelSetupFailure: error => tunnelSetupFailures.has(error),
};
