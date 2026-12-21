'use strict';

// Maps Node transport/proxy failures into messages that the upstream renderer's
// transient-network classifier (wBb/tBb) recognizes, while retaining the raw
// error code for diagnostics. Non-transient errors (TLS certificate failures,
// proxy 407/403 rejections, bad proxy config) pass through without injecting
// any transient phrase.
const { isProxyConnectFailure } = require('./proxy-tunnel.cjs');

const TRANSIENT_CODES = new Map([
  ['ENOTFOUND', code => `no such host (${code})`],
  ['EAI_AGAIN', code => `no such host (${code})`],
  ['EAI_FAIL', code => `no such host (${code})`],
  ['EAI_NODATA', code => `no such host (${code})`],
  ['EAI_NONAME', code => `no such host (${code})`],
  ['ECONNREFUSED', code => `connection refused (${code})`],
  ['ECONNRESET', code => `connection reset by peer (${code})`],
  ['ERR_SOCKET_CLOSED', code => `connection reset by peer (${code})`],
  ['ERR_STREAM_PREMATURE_CLOSE', code => `connection reset by peer (${code})`],
  ['ETIMEDOUT', code => `connection timed out (${code})`],
  ['UND_ERR_CONNECT_TIMEOUT', code => `connection timed out (${code})`],
  ['ERR_SOCKET_CONNECTION_TIMEOUT', code => `connection timed out (${code})`],
  ['ENETUNREACH', code => `network is unreachable (${code})`],
  ['EADDRNOTAVAIL', code => `network is unreachable (${code})`],
  ['ENOBUFS', code => `network is unreachable (${code})`],
  ['ENETDOWN', code => `network is down (${code})`],
  ['EHOSTUNREACH', code => `no route to host (${code})`],
  ['EHOSTDOWN', code => `no route to host (${code})`],
  ['EPIPE', code => `broken pipe (${code})`],
  ['ECONNABORTED', code => `software caused connection abort (${code})`],
  ['ERR_TLS_HANDSHAKE_TIMEOUT', code => `tls handshake timeout (${code})`],
]);

const SOCKS5_STATUS = new Map([
  [1, status => `dial tcp: SOCKS5 proxy refused CONNECT (status ${status})`],
  [3, status => `network is unreachable (SOCKS5 status ${status})`],
  [4, status => `no route to host (SOCKS5 status ${status})`],
  [5, status => `connection refused (SOCKS5 status ${status})`],
  [6, status => `i/o timeout (SOCKS5 status ${status})`],
]);

const HTTP_CONNECT_STATUS = new Map([
  [502, status => `dial tcp: HTTP proxy refused CONNECT (status ${status})`],
  [503, status => `dial tcp: HTTP proxy refused CONNECT (status ${status})`],
  [504, status => `i/o timeout (HTTP proxy CONNECT ${status})`],
]);

function findTransientPhrase(error, seen) {
  if (!error || typeof error !== 'object' || seen.has(error)) return undefined;
  seen.add(error);
  const code = typeof error.code === 'string' && error.code ? error.code : undefined;
  if (code && TRANSIENT_CODES.has(code)) return TRANSIENT_CODES.get(code)(code);
  if (error.name === 'TimeoutError') return 'connection timed out (TimeoutError)';
  if (typeof error.message === 'string' && /socket hang up/i.test(error.message)) {
    return 'connection reset by peer (socket hang up)';
  }
  if (isProxyConnectFailure(error)) {
    if (Number.isInteger(error.socksStatus) && SOCKS5_STATUS.has(error.socksStatus)) {
      return SOCKS5_STATUS.get(error.socksStatus)(error.socksStatus);
    }
    if (Number.isInteger(error.statusCode) && HTTP_CONNECT_STATUS.has(error.statusCode)) {
      return HTTP_CONNECT_STATUS.get(error.statusCode)(error.statusCode);
    }
  }
  if (Array.isArray(error.errors)) {
    for (const child of error.errors) {
      const found = findTransientPhrase(child, seen);
      if (found) return found;
    }
  }
  return findTransientPhrase(error.cause, seen);
}

function fallbackDetail(error, seen) {
  if (!error || seen.has(error)) return undefined;
  seen.add(error);
  if (typeof error === 'string') return error || undefined;
  if (typeof error !== 'object') return undefined;
  if (typeof error.code === 'string' && error.code) return error.code;
  if (typeof error.message === 'string' && error.message) return error.message;
  if (Array.isArray(error.errors)) {
    for (const child of error.errors) {
      const found = fallbackDetail(child, seen);
      if (found) return found;
    }
  }
  return fallbackDetail(error.cause, seen);
}

function describeUpstreamError(error) {
  const phrase = findTransientPhrase(error, new Set());
  if (phrase) return `Cloud endpoint unreachable: ${phrase}`;
  const detail = fallbackDetail(error, new Set()) || 'unknown error';
  return `Cloud endpoint unreachable: ${detail}`;
}

module.exports = { describeUpstreamError };
