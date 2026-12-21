'use strict';

// Local pass-through in front of the Cloud Code endpoint used by the main language server.
// Generation traffic to Google is forwarded unchanged. The inventory samples structure
// and usage. It never receives header values or the cache observer's private fingerprints.
const { randomUUID } = require('node:crypto');
const { createNativeCacheObserver } = require('./native-cache-observer.cjs');
const http = require('node:http');
const { createProxyRequestPool } = require('./proxy-transport.cjs');
const { describeUpstreamError } = require('./cloud-error.cjs');
const { Inventory, MAX_SAMPLE, decodeBody, modelOf } = require('./cloud-inventory.cjs');
const { readBody, MAX_BODY, MAX_REQUEST_BODY, WSL_GENERATION_CONNECTION } = require('./http-body.cjs');
const { DEFAULT_SPOOL_THRESHOLD, readGenerationBody, reportSpoolCleanupError } = require('./generation-body.cjs');
const { MAX_COMPRESSED_GENERATION_BODY, readCompressedGeneration } = require('./compressed-generation.cjs');

const GENERATE_PATH = '/v1internal:streamGenerateContent';
const CATALOGUE_PATH = '/v1internal:fetchAvailableModels';
const EXPERIMENTS_PATH = '/v1internal:listExperiments';
const CATALOGUE_TIMEOUT_MS = 5000;
const UNCLASSIFIED_GENERATION = 'Could not identify the generation model';

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host',
]);

function forwardedHeaders(rawHeaders, dropped = []) {
  const headers = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase();
    if (!HOP_BY_HOP.has(name) && !dropped.includes(name)) headers.push(rawHeaders[i], rawHeaders[i + 1]);
  }
  return headers;
}

function isJson(contentType) {
  return /json/i.test(contentType || '');
}

function jsonBody(body, contentType) {
  if (!body.length || !isJson(contentType)) return undefined;
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

function isWslUpload(request) {
  return request.method === 'POST' && request.url.split('?', 1)[0] === GENERATE_PATH &&
    request.headers.connection === WSL_GENERATION_CONNECTION;
}

function collectResponse(incoming, inventory, request, observation) {
  const chunks = [];
  let size = 0;
  incoming.on('data', chunk => {
    size += chunk.length;
    if (size <= MAX_SAMPLE) chunks.push(chunk);
  });
  incoming.on('end', () => {
    if (size > MAX_SAMPLE) return;
    inventory.sampleResponse(request.method, request.url, Buffer.concat(chunks), incoming.headers, observation);
  });
}

async function fetchExperimentCatalogue({ upstream, transport, inventory }, request, response, value) {
  const project = value?.project || value?.metadata?.duetProject;
  if (typeof project !== 'string' || !project) {
    throw Object.assign(new Error('Missing Cloud Code project'), { code: 'CLOUD_CATALOGUE_PROJECT_MISSING' });
  }

  const target = new URL(CATALOGUE_PATH, upstream);
  const body = JSON.stringify({ project });
  const headers = [
    'Host', target.host,
    ...forwardedHeaders(request.rawHeaders, ['content-type', 'content-encoding', 'content-length', 'x-goog-request-params']),
    'Content-Type', 'application/json', 'Content-Length', String(Buffer.byteLength(body)),
  ];
  const controller = new AbortController();
  const abort = () => controller.abort();
  response.once('close', abort);
  const deadline = AbortSignal.timeout(CATALOGUE_TIMEOUT_MS);
  const signal = AbortSignal.any([controller.signal, deadline]);
  let status = 'upstream-error';
  try {
    const incoming = await new Promise((resolve, reject) => {
      transport.request(target, { method: 'POST', headers, signal }, resolve).then(outgoing => {
        outgoing.on('error', reject);
        outgoing.end(body);
      }, reject);
    });
    status = incoming.statusCode;
    if (status !== 200) {
      incoming.destroy();
      throw Object.assign(new Error('Unexpected Cloud Code catalogue status'), { statusCode: status });
    }
    const original = await readBody(incoming);
    return JSON.parse(decodeBody(original, incoming.headers['content-encoding'], MAX_BODY).toString('utf8'));
  } catch (error) {
    if (deadline.aborted) throw deadline.reason;
    throw error;
  } finally {
    response.off('close', abort);
    inventory.record({ method: 'POST', url: CATALOGUE_PATH, status });
  }
}

// Sends a rewritten copy of a successful JSON response; the original bytes are still sampled.
function rewriteResponse(incoming, response, inventory, request, rewrite, record) {
  const chunks = [];
  let size = 0;
  function rejectOversizedResponse() {
    record(502);
    response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: { code: 502, message: 'Cloud response exceeds the proxy limit' } }));
  }
  incoming.on('data', chunk => {
    if (response.writableEnded || response.destroyed) return;
    size += chunk.length;
    if (size > MAX_BODY) {
      chunks.length = 0;
      rejectOversizedResponse();
      incoming.destroy();
      return;
    }
    chunks.push(chunk);
  });
  incoming.on('end', async () => {
    if (response.writableEnded || response.destroyed) return;
    const original = Buffer.concat(chunks);
    inventory.sampleResponse(request.method, request.url, original, incoming.headers);
    const headers = forwardedHeaders(incoming.rawHeaders, ['content-encoding', 'content-length']);
    let body;
    try {
      const decoded = decodeBody(original, incoming.headers['content-encoding'], MAX_BODY);
      body = Buffer.from(JSON.stringify(await rewrite(JSON.parse(decoded.toString('utf8')))));
    } catch (error) {
      if (response.writableEnded || response.destroyed) return;
      if (error.code === 'ERR_BUFFER_TOO_LARGE') {
        rejectOversizedResponse();
        return;
      }
      console.error('无法在云端响应中加入外部模型：', error.message);
      record(incoming.statusCode);
      response.writeHead(incoming.statusCode, incoming.statusMessage, forwardedHeaders(incoming.rawHeaders));
      response.end(original);
      return;
    }
    if (response.writableEnded || response.destroyed) return;
    record(incoming.statusCode);
    response.writeHead(incoming.statusCode, incoming.statusMessage, [...headers, 'Content-Length', String(body.length)]);
    response.end(body);
  });
}

function trackForward(inventory, request, streaming, { model, jsonParsingSkipped }) {
  const { method, url } = request;
  const contentType = request.headers['content-type'];
  let recorded = false;
  let done = !streaming;
  let pendingStatus;
  let chunks = streaming ? [] : undefined;
  let size = 0;

  function flush(status) {
    if (recorded) return;
    recorded = true;
    inventory.record({ method, url, model, status, jsonParsingSkipped });
  }
  function sample(chunk) {
    if (!chunks) return;
    size += chunk.length;
    if (size > MAX_SAMPLE) chunks = undefined;
    else chunks.push(chunk);
  }
  function finish(status) {
    if (!done) {
      done = true;
      request.off('data', sample);
      if (status === undefined && size) {
        if (chunks) {
          const value = jsonBody(Buffer.concat(chunks, size), contentType);
          model = modelOf(value);
          inventory.sampleRequest(method, url, value);
        } else {
          jsonParsingSkipped = isJson(contentType);
        }
      }
      chunks = undefined;
    }
    const finalStatus = pendingStatus ?? status;
    if (finalStatus !== undefined) flush(finalStatus);
  }
  function record(status) {
    // An upstream may respond before we finish sampling a small upload.
    if (done) flush(status);
    else pendingStatus ??= status;
  }
  return { sample, finish, record };
}

async function forward({ upstream, transport, inventory }, request, response, { body, bodyFile, model, jsonParsingSkipped, rewrite, observation }) {
  // Only origin-form paths are accepted, so a request can never redirect the proxy to another host.
  const target = new URL(upstream.origin + request.url);
  const streaming = body === undefined && bodyFile === undefined;
  const { record, sample, finish } = trackForward(inventory, request, streaming, { model, jsonParsingSkipped });
  // The local HTTP server has already handled Expect: 100-continue.
  const headers = ['Host', target.host, ...forwardedHeaders(request.rawHeaders, ['expect'])];
  if (streaming && request.headers['transfer-encoding']) headers.push('Transfer-Encoding', 'chunked');
  const contentLength = body?.length ?? bodyFile?.size;
  if (contentLength && request.headers['content-length'] === undefined) headers.push('Content-Length', String(contentLength));
  const controller = new AbortController();
  let outgoing;
  let fileStream;
  let replied = false;
  let stoppedUploadEarly = false;

  function releaseBodyFile() {
    if (fileStream && outgoing) fileStream.unpipe(outgoing);
    if (!bodyFile) return;
    const handle = bodyFile;
    bodyFile = undefined;
    void handle.close();
  }
  function abortUpload() {
    if (streaming && outgoing) request.unpipe(outgoing);
    releaseBodyFile();
    finish('aborted');
    controller.abort();
    outgoing?.destroy();
  }
  response.once('close', () => {
    if (!response.writableFinished || stoppedUploadEarly || (streaming && !request.readableEnded)) abortUpload();
  });
  if (streaming) {
    request.once('aborted', abortUpload);
    request.once('error', abortUpload);
    request.once('close', () => finish(request.complete ? undefined : 'aborted'));
  }
  const onResponse = incoming => {
    replied = true;
    incoming.on('error', () => {
      releaseBodyFile();
      finish('upstream-error');
      if (!response.destroyed && !response.writableEnded) response.destroy();
    });
    const earlyReply = streaming && !request.readableEnded;
    // Preserve the WSL relay's local HTTP socket until it reads the complete response.
    // The relay closes the socket afterwards even if the original upload is incomplete.
    if (earlyReply && !isWslUpload(request)) response.setHeader('connection', 'close');
    if (earlyReply && incoming.statusCode >= 300) {
      stoppedUploadEarly = true;
      request.unpipe(outgoing);
      request.resume();
    }
    if (rewrite && incoming.statusCode === 200) {
      rewriteResponse(incoming, response, inventory, request, rewrite, record);
      return;
    }
    record(incoming.statusCode);
    response.writeHead(incoming.statusCode, incoming.statusMessage, forwardedHeaders(incoming.rawHeaders));
    if (earlyReply) response.flushHeaders();
    if (inventory.wantsResponse(request.url)) {
      collectResponse(incoming, inventory, request, incoming.statusCode === 200 ? observation : undefined);
    }
    incoming.pipe(response);
  };
  function onError(error) {
    if (streaming && outgoing) request.unpipe(outgoing);
    releaseBodyFile();
    // The upstream response stream owns errors after its headers arrive.
    if ((streaming || fileStream) && replied) return;
    finish(controller.signal.aborted ? 'aborted' : 'upstream-error');
    if (response.writableEnded || response.destroyed) return;
    if (response.headersSent) {
      response.destroy();
      return;
    }
    if (streaming && !request.complete) response.setHeader('connection', 'close');
    response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: { code: 502, message: describeUpstreamError(error) } }));
  }
  if (controller.signal.aborted || response.destroyed || request.aborted) {
    abortUpload();
    return;
  }
  try {
    outgoing = await transport.request(target, { method: request.method, headers, signal: controller.signal }, onResponse);
    outgoing.on('error', onError);
    if (controller.signal.aborted || response.destroyed || request.aborted) {
      abortUpload();
    } else if (bodyFile) {
      fileStream = bodyFile.createReadStream();
      fileStream.on('error', onError);
      fileStream.once('close', releaseBodyFile);
      outgoing.once('finish', releaseBodyFile);
      outgoing.once('close', releaseBodyFile);
      fileStream.pipe(outgoing);
    } else if (!streaming) {
      outgoing.end(body);
    } else if (request.readableEnded) {
      finish();
      outgoing.end();
    } else {
      request.on('data', sample);
      request.once('end', () => finish());
      request.pipe(outgoing);
    }
  } catch (error) {
    onError(error);
  }
}

const probes = new Map();

function expectProbe() {
  const probePath = '/agy-lab-wsl-probe/' + randomUUID();
  const state = { arrived: false };
  probes.set(probePath, state);
  return {
    path: probePath,
    seen() {
      return state.arrived;
    },
    cancel() {
      probes.delete(probePath);
    },
  };
}

// `external` optionally serves generations for external models and extends the catalogue:
// { matches(model), handle(envelope, response), rewriteCatalogue(catalogue),
//   rewriteExperiments?(document, fetchCatalogue), modelPrefix? }.
async function startCloudProxy({
  upstream, inventoryFile, external, resolveProxy, allowLoopback, sessionPath,
  observeNativeCache = false,
  maxRequestBody = MAX_REQUEST_BODY,
  maxInMemoryRequestBody = Math.min(DEFAULT_SPOOL_THRESHOLD, maxRequestBody),
  maxCompressedGenerationBody = MAX_COMPRESSED_GENERATION_BODY,
  spoolDir,
}) {
  const upstreamUrl = new URL(upstream);
  if (upstreamUrl.pathname !== '/' || upstreamUrl.search) throw new Error('Cloud endpoint must be an origin');
  const inventory = new Inventory(inventoryFile);
  const observe = observeNativeCache ? createNativeCacheObserver() : undefined;
  const transport = createProxyRequestPool({ resolveProxy, allowLoopback });
  const context = { upstream: upstreamUrl, transport, inventory };
  const externalGenerations = new Map();
  const geminiHandler = external?.gemini?.handler(inventory);
  const activeUploads = new Map();
  const activeSpools = new Set();
  let closing;

  function trackSpool(payload) {
    if (payload.kind !== 'file') return payload;
    let cleanup;
    const tracked = {
      ...payload,
      close() {
        cleanup ??= payload.close().catch(reportSpoolCleanupError).finally(() => activeSpools.delete(tracked));
        return cleanup;
      },
    };
    activeSpools.add(tracked);
    return tracked;
  }

  function rejectRequest(request, response, status, message) {
    inventory.record({ method: request.method, url: request.url, status: 'rejected' });
    if (response.destroyed || response.writableEnded) return;
    const headers = { 'content-type': 'application/json; charset=utf-8' };
    if (!isWslUpload(request)) headers.connection = 'close';
    response.writeHead(status, headers);
    response.end(JSON.stringify({ error: { code: status, message } }));
  }

  function generationAborted(request, response, error) {
    const disconnected = request.aborted || response.destroyed || response.writableEnded || response.socket?.destroyed;
    if (!closing && !disconnected && error?.code !== 'REQUEST_ABORTED') return false;
    inventory.record({ method: request.method, url: request.url, status: 'aborted' });
    if (!response.destroyed && !response.writableEnded) response.destroy();
    return true;
  }

  async function serveExternal(method, url, model, value, response) {
    inventory.outline(url, value.request?.contents);
    const result = await external.handle(value, response);
    if (result) inventory.externalCall(url, { ...result, model });
    const aborted = result?.cancelled || (response.destroyed && !response.writableFinished);
    inventory.record({ method, url, model, status: aborted ? 'aborted' : response.statusCode });
  }

  async function routeGeneration(request, response, pathname) {
    const contentType = request.headers['content-type'];
    if (!isJson(contentType)) {
      rejectRequest(request, response, 415, 'Generation requests must contain JSON');
      return;
    }
    const encoding = request.headers['content-encoding']?.trim().toLowerCase();
    const sampleLimit = Math.min(MAX_SAMPLE, maxInMemoryRequestBody);
    const options = { external, sampleLimit, externalLimit: maxRequestBody, memoryLimit: maxInMemoryRequestBody, spoolDir };
    let payload;
    const upload = encoding && encoding !== 'identity'
      ? readCompressedGeneration(request, encoding, { ...options, nativeLimit: maxCompressedGenerationBody })
      : readGenerationBody(request, options);
    activeUploads.set(request, upload);
    try {
      payload = trackSpool(await upload);
    } catch (error) {
      if (generationAborted(request, response, error)) return;
      if (error.code === 'BODY_TOO_LARGE') {
        rejectRequest(request, response, 413, error.message);
        return;
      }
      if (error.code === 'INVALID_COMPRESSED_GENERATION' || error.code === 'UNSUPPORTED_GENERATION_ENCODING') {
        rejectRequest(request, response, error.code === 'INVALID_COMPRESSED_GENERATION' ? 400 : 415, error.message);
        return;
      }
      throw error;
    } finally {
      activeUploads.delete(request);
    }
    if (generationAborted(request, response)) {
      await payload.close();
      return;
    }
    // A scanner limit or malformed/missing model cannot authorize forwarding to Google.
    const identified = payload.valid && !payload.overflowed && Boolean(payload.model);
    if (!identified && payload.size > maxRequestBody) {
      await payload.close();
      if (!generationAborted(request, response)) rejectRequest(request, response, 413, UNCLASSIFIED_GENERATION);
      return;
    }
    const needFullParse = !payload.compressed && (!identified || payload.size <= sampleLimit || external.matches(payload.model));
    if (!needFullParse) {
      if (payload.kind === 'file') {
        await forward(context, request, response, { bodyFile: payload, model: payload.model, jsonParsingSkipped: true });
      } else {
        await forward(context, request, response, { body: payload.body, model: payload.model, jsonParsingSkipped: true });
      }
      return;
    }
    let body;
    try {
      body = payload.kind === 'file' ? await payload.readBuffer() : payload.body;
    } catch (error) {
      if (generationAborted(request, response)) return;
      throw error;
    } finally {
      await payload.close();
    }
    if (generationAborted(request, response)) return;
    const value = jsonBody(body, contentType);
    const model = modelOf(value);
    if (!model) {
      rejectRequest(request, response, 400, UNCLASSIFIED_GENERATION);
      return;
    }
    const isExternal = external.matches(model);
    const observation = (isExternal || body.length <= sampleLimit)
      ? observe?.(value, model, request.headers.authorization, isExternal) : undefined;
    if (isExternal) {
      // External generations never reach Google and are listed apart from Google traffic.
      const envelope = value.model === model ? value : { ...value, model };
      const generation = serveExternal(request.method, '/agy-lab-external' + pathname, model, envelope, response);
      externalGenerations.set(response, generation);
      try {
        await generation;
      } finally {
        externalGenerations.delete(response);
      }
      return;
    }
    if (body.length && body.length <= MAX_SAMPLE) inventory.sampleRequest(request.method, request.url, value);
    await forward(context, request, response, { body, model, observation });
  }

  const handle = async (request, response) => {
    if (closing) {
      response.destroy();
      return;
    }
    if (probes.has(request.url)) {
      probes.get(request.url).arrived = true;
      probes.delete(request.url);
      response.writeHead(204);
      response.end();
      return;
    }
    if (!request.url.startsWith('/') || request.url.startsWith('//')) {
      inventory.record({ method: request.method, url: '/', status: 'rejected' });
      response.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: { code: 400, message: 'Only Cloud Code paths are forwarded' } }));
      return;
    }
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (external && pathname === GENERATE_PATH) {
      await routeGeneration(request, response, pathname);
      return;
    }
    const rewritesExperiments = pathname === EXPERIMENTS_PATH && external?.rewriteExperiments;
    if (!rewritesExperiments) {
      const rewrite = pathname === CATALOGUE_PATH ? external?.rewriteCatalogue : undefined;
      await forward(context, request, response, { rewrite });
      return;
    }
    let body;
    try {
      body = await readBody(request, maxRequestBody);
    } catch (error) {
      if (error.code === 'BODY_TOO_LARGE') {
        rejectRequest(request, response, 413, error.message);
        return;
      }
      if (request.aborted || response.destroyed || response.writableEnded) {
        inventory.record({ method: request.method, url: request.url, status: 'aborted' });
        return;
      }
      throw error;
    }
    const value = jsonBody(body, request.headers['content-type']);
    const model = modelOf(value);
    if (body.length && body.length <= MAX_SAMPLE) inventory.sampleRequest(request.method, request.url, value);
    const rewrite = document => external.rewriteExperiments(document, () => fetchExperimentCatalogue(context, request, response, value));
    await forward(context, request, response, { body, model, rewrite });
  };
  let host;
  const server = http.createServer((request, response) => {
    // Aieyes: require the launching CLI's random capability even for local clients.
    if (sessionPath) {
      if (!request.url.startsWith(sessionPath + '/')) {
        response.writeHead(403).end();
        return;
      }
      request.url = request.url.slice(sessionPath.length);
    }
    // Web pages can reach loopback ports, directly or through DNS rebinding. Language servers
    // send no Origin and address the proxy by its own URL. The WSL probe has no Host header.
    if (!probes.has(request.url) && (request.headers.origin !== undefined || request.headers.host !== host)) {
      inventory.record({ method: request.method, url: '/', status: 'rejected' });
      response.writeHead(403, { 'content-type': 'application/json; charset=utf-8', connection: 'close' });
      response.end(JSON.stringify({ error: { code: 403, message: 'Only local language servers may use this proxy' } }));
      return undefined;
    }
    // Never forward a local Gemini REST request to Cloud Code, including bad keys or paths.
    // The SSH gate calls handle() directly and has no access to this desktop-only entry.
    const isGemini = geminiHandler && external.gemini.owns(request);
    const handling = isGemini ? geminiHandler(request, response) : handle(request, response);
    if (isGemini) externalGenerations.set(response, handling);
    return handling.catch(error => {
      const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
        ? error.code : 'INTERNAL_ERROR';
      console.error(`[agy-lab] Local cloud proxy request failed (${code})`);
      if (response.writableEnded || response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: { code: 502, message: 'Local cloud proxy error' } }));
    }).finally(() => { if (isGemini) externalGenerations.delete(response); });
  });
  // Generation responses are long-lived streams.
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  host = `127.0.0.1:${server.address().port}`;
  function close() {
    closing ??= (async () => {
      const serverClosed = new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
      // Generations from the SSH gate may live on another HTTP server.
      for (const response of externalGenerations.keys()) response.destroy();
      for (const request of activeUploads.keys()) request.destroy();
      transport.destroy();
      const closingSpools = [...activeSpools].map(spool => spool.close());
      const settlingUploads = [...activeUploads.values()].map(upload =>
        upload.then(payload => payload.close().catch(reportSpoolCleanupError), () => {}));
      const results = await Promise.allSettled([serverClosed, ...externalGenerations.values(), ...closingSpools, ...settlingUploads]);
      inventory.close();
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    })();
    return closing;
  }
  return {
    url: `http://${host}`,
    inventory,
    // For other entry points (the SSH gate) that authenticate before handing over.
    handle,
    resetIdleSockets() {
      transport.resetIdleSockets();
    },
    close,
  };
}

module.exports = { startCloudProxy, expectProbe };
