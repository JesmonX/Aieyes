'use strict';

const { performance } = require('node:perf_hooks');
const { MODEL_IDLE_MS } = require('./provider-transport.cjs');

const KEEPALIVE_INTERVAL_MS = 60_000;

function writeError(response, status, message, geminiRest = false) {
  const body = JSON.stringify({
    error: { code: status, message, status: status === 503 ? 'UNAVAILABLE' : 'FAILED_PRECONDITION' },
  });
  if (!response.headersSent) {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(body);
    return;
  }
  // Cloud Code reads an independent JSON error block. Gemini REST expects an SSE data field.
  response.end((geminiRest ? 'data: ' : '') + body + '\r\n\r\n');
}

// A paused host suspends the provider's read loop while a chunk is being
// forwarded. Bound this wait separately so it cannot pin an upstream request.
function waitForDrain(response, controller) {
  const { signal } = controller;
  const started = performance.now();
  return new Promise(resolve => {
    const timer = setTimeout(() => fail('HOST_WRITE_TIMEOUT'), MODEL_IDLE_MS);
    timer.unref();
    function finish() {
      clearTimeout(timer);
      response.off('drain', finish);
      response.off('error', onError);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    function fail(code, cause) {
      const elapsedMs = Math.round(performance.now() - started);
      controller.abort(Object.assign(new Error(code, { cause }), { code, elapsedMs }));
      response.destroy();
    }
    function onError(error) { fail('HOST_WRITE_ERROR', error); }
    response.once('drain', finish);
    response.once('error', onError);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

// Only Lab's external-model route owns this stream. The host times out both the
// wait for HTTP headers and individual body reads, even while a provider is busy.
function createNativeStream(response, { geminiRest, signatureContext, controller }) {
  const { signal } = controller;
  let draining;
  let sentChunk = false;
  let sentFinish = false;
  let wroteSinceCheck = false;
  let keepalives = 0;

  function write(block) {
    if (!response.headersSent) {
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    }
    if (!response.write(block)) {
      draining = waitForDrain(response, controller).finally(() => { draining = undefined; });
    }
  }

  function keepAlive() {
    if (wroteSinceCheck) {
      wroteSinceCheck = false;
      return;
    }
    if (draining || response.destroyed || response.writableEnded || response.writableNeedDrain) return;
    try {
      // Both native readers skip empty SSE blocks. Never fabricate a model event
      // or forward upstream comments, credentials or hidden reasoning.
      write('\r\n\r\n');
      keepalives++;
    } catch (error) {
      response.destroy(error);
    }
  }

  const timer = setInterval(keepAlive, KEEPALIVE_INTERVAL_MS);
  timer.unref();
  const stop = () => clearInterval(timer);
  signal.addEventListener('abort', stop, { once: true });

  async function forward(chunk) {
    for (const candidate of chunk.candidates || []) {
      const parts = candidate.content?.parts || [];
      await signatureContext.conceal(parts);
      if (geminiRest) {
        for (const part of parts) {
          if (part.thoughtSignature) part.thoughtSignature = Buffer.from(part.thoughtSignature).toString('base64');
        }
      }
    }
    if (draining) await draining;
    signal.throwIfAborted();
    const payload = geminiRest ? chunk : { response: chunk };
    write(`data: ${JSON.stringify(payload)}\r\n\r\n`);
    wroteSinceCheck = true;
    sentChunk = true;
    sentFinish ||= Boolean(chunk.candidates?.some(candidate => candidate.finishReason));
    if (draining) {
      await draining;
      signal.throwIfAborted();
    }
  }

  return {
    forward,
    get draining() { return draining; },
    // A heartbeat alone doesn't commit model output. Don't replay into a blocked host.
    canRetryStream: () => !sentChunk && !draining,
    canSuggestHostRetry: () => sentChunk && !sentFinish,
    close() {
      stop();
      signal.removeEventListener('abort', stop);
      return keepalives;
    },
  };
}

module.exports = { createNativeStream, writeError };
