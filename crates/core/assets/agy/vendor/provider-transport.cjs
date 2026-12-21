'use strict';
const { proxyFetch } = require('./proxy-transport.cjs');
const { isTunnelSetupFailure } = require('./proxy-tunnel.cjs');

const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');

const CONNECT_RETRIES = 5;
const STREAM_RETRIES = 2;
const EMPTY_OUTPUT_RETRIES = 1;
const RETRY_DELAY_MS = 1000;
const MODEL_IDLE_MINUTES = 15;
const MODEL_IDLE_MS = MODEL_IDLE_MINUTES * 60_000;
const TRANSIENT_STREAM_CODES = new Set([
  'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
]);
const TLS_HANDSHAKE_CLOSED = 'Client network socket disconnected before secure TLS connection was established';
const NETWORK_CODES = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE',
  'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'EPROTO', 'ENOTCONN',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
  'ERR_STREAM_PREMATURE_CLOSE', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'MODEL_HEADERS_TIMEOUT', 'MODEL_STREAM_IDLE_TIMEOUT',
]);
const NETWORK_SYSCALLS = new Set(['getaddrinfo', 'connect', 'read', 'write']);
const TRANSIENT_TUNNEL_CODES = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE',
  'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL',
]);

function networkCause(error) {
  const cause = error.cause;
  return [...new Set([cause.code, cause.message].filter(Boolean))].join(': ');
}

function failedBeforeSending(cause) {
  return cause.syscall === 'getaddrinfo' || cause.syscall === 'connect' || cause.code === 'UND_ERR_CONNECT_TIMEOUT'
    || cause.message === TLS_HANDSHAKE_CLOSED || isTunnelSetupFailure(cause);
}

function isRetryableTunnelFailure(cause) {
  return !isTunnelSetupFailure(cause) || TRANSIENT_TUNNEL_CODES.has(cause.code);
}

function isReadReset(cause) {
  return cause.code === 'ECONNRESET' && (cause.syscall === 'read' || (!cause.syscall && cause.message === 'read ECONNRESET'));
}

function isTransientStreamError(error) {
  if (!error || error.downstreamFailure === true || Number.isInteger(error.httpStatus)) return false;
  return error.transientStream === true || [error.code, error.cause?.code].some(code => TRANSIENT_STREAM_CODES.has(code));
}

function retryFor({ error, beforeSending, avoidReplay, bounded, budget, limit, attempt, connectRetries }) {
  if (!(error instanceof TypeError) || typeof error.cause?.code !== 'string') return undefined;
  if (!isRetryableTunnelFailure(error.cause)) return undefined;
  if (beforeSending) return connectRetries < CONNECT_RETRIES ? 'connect' : undefined;
  if (!bounded) return attempt <= CONNECT_RETRIES ? 'before_response' : undefined;
  if (budget.postSend >= limit || !TRANSIENT_STREAM_CODES.has(error.cause.code)) return undefined;
  return avoidReplay && isReadReset(error.cause) ? 'read_reset' : 'before_response';
}

function reportTransportFailure(report, { stage, started, error, retry, httpStatus }) {
  if (!report) return;
  const code = [error?.cause?.code, error?.code].find(value => NETWORK_CODES.has(value));
  const syscall = error?.cause?.syscall ?? error?.syscall;
  report({
    stage, elapsedMs: Math.round(performance.now() - started),
    ...(code && { code }),
    ...(NETWORK_SYSCALLS.has(syscall) && { syscall }),
    ...(Number.isInteger(httpStatus) && { httpStatus }),
    ...(retry && { retry }),
  });
}

function transportError(error, { avoidReplay, beforeSending, postSend, attempt }) {
  if (!(error instanceof TypeError) || typeof error.cause?.code !== 'string') return error;
  const cause = networkCause(error);
  const message = cause ? `${error.message} (${cause})` : error.message;
  if (!beforeSending && postSend) return new Error(`${message}。断连后已自动补试 ${postSend} 次，仍未收到响应。`, { cause: error });
  if (avoidReplay && !beforeSending) return new Error(`${message}。服务端可能已收到请求，本次未自动重发。`, { cause: error });
  if (attempt === 1) return new Error(message, { cause: error });
  return new Error(`${message}，已自动重试 ${attempt - 1} 次`, { cause: error });
}

// Start at each POST, not at HTTP 200. Changing the system clock must not
// shorten a quiet generation or let a stalled one run indefinitely.
function createIdleDeadline(timeoutMs = MODEL_IDLE_MS) {
  let since = performance.now();
  return {
    progress() { since = performance.now(); },
    remaining(limit = timeoutMs) { return Math.ceil(limit - (performance.now() - since)); },
  };
}

async function awaitHeaders(send, url, init, timeoutMs = MODEL_IDLE_MS) {
  const deadline = new AbortController();
  const signal = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => {
    const message = timeoutMs === MODEL_IDLE_MS
      ? `等待模型服务响应超时，${MODEL_IDLE_MINUTES} 分钟内未收到响应头。`
      : '等待模型服务响应头超时。';
    deadline.abort(Object.assign(new Error(message), {
      code: 'MODEL_HEADERS_TIMEOUT',
    }));
  }, timeoutMs);
  try {
    const response = await send(url, { ...init, signal });
    signal.throwIfAborted();
    return response;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function postStream(url, init, {
  fetch: send = proxyFetch, delay = RETRY_DELAY_MS, avoidReplay = false,
  retryBudget, postSendRetriesLimit, onPost, onTransportFailure, headersTimeoutMs, canRetryStream,
} = {}) {
  const bounded = avoidReplay || Boolean(retryBudget);
  const budget = retryBudget ?? { postSend: 0 };
  const limit = postSendRetriesLimit ?? (bounded ? STREAM_RETRIES : CONNECT_RETRIES);
  let connectRetries = 0;
  for (let attempt = 1; ; attempt += 1) {
    init.signal?.throwIfAborted();
    const started = performance.now();
    onPost?.();
    try {
      return await awaitHeaders(send, url, init, headersTimeoutMs);
    } catch (error) {
      init.signal?.throwIfAborted();
      const httpStatus = error?.httpStatus;
      if (Number.isInteger(httpStatus)) {
        reportTransportFailure(onTransportFailure, { stage: 'http_response', started, error, httpStatus });
        throw error;
      }
      const beforeSending = Boolean(error?.cause && failedBeforeSending(error.cause));
      // A host blocked even on an empty heartbeat cannot safely receive a
      // replay. Preserve retries for failures known to precede any upload.
      const retry = !beforeSending && canRetryStream?.() === false ? undefined
        : retryFor({ error, beforeSending, avoidReplay, bounded, budget, limit, attempt, connectRetries });
      reportTransportFailure(onTransportFailure, {
        stage: beforeSending ? 'connect' : 'awaiting_headers', started, error, retry,
      });
      if (!retry) throw transportError(error, { avoidReplay, beforeSending, postSend: budget.postSend, attempt });
      let retryCount;
      if (beforeSending) retryCount = ++connectRetries;
      else retryCount = bounded ? ++budget.postSend : attempt;
      console.error(`[agy-lab] Model request failed before an HTTP response; retry=${retry} attempt=${attempt}.`);
      await sleep(delay * 2 ** (retryCount - 1), undefined, { signal: init.signal });
    }
  }
}

module.exports = {
  postStream, reportTransportFailure, isTransientStreamError, STREAM_RETRIES, EMPTY_OUTPUT_RETRIES, RETRY_DELAY_MS,
  createIdleDeadline, MODEL_IDLE_MINUTES, MODEL_IDLE_MS,
};
