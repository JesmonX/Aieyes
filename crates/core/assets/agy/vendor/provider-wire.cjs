'use strict';

const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: sleep } = require('node:timers/promises');
const {
  postStream, createIdleDeadline, reportTransportFailure, isTransientStreamError,
  STREAM_RETRIES, EMPTY_OUTPUT_RETRIES, RETRY_DELAY_MS,
} = require('./provider-transport.cjs');
const { withProviderDetails } = require('./model-provider-error.cjs');
const { sseData, responseFrames } = require('./provider-stream.cjs');
const { orderedJsonValue, orderedJsonObject } = require('./canonical-json.cjs');
const { matchToolResults } = require('./tool-history.cjs');
const { isLoopbackHost } = require('./proxy-config.cjs');

// Plain HTTP is accepted only for hosts that cannot be reached over the public internet: this
// machine, private and link-local addresses, and names that only a local resolver answers.
// URL parsing has already rewritten every IPv4 spelling as dotted decimal.
function isPrivateHost(hostname) {
  if (isLoopbackHost(hostname)) return true;
  if (hostname.startsWith('[')) return /^\[(f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(hostname);
  const address = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(hostname);
  if (!address) return !hostname.includes('.') || /\.(local|internal|home\.arpa)$/.test(hostname);
  const first = Number(address[1]);
  const second = Number(address[2]);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) || (first === 169 && second === 254);
}

function normalizeBaseUrl(baseUrl) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isPrivateHost(url.hostname))) {
    throw new Error('接口地址需使用 HTTPS；未加密的 HTTP 仅限本机和内网地址。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('The model endpoint must not contain credentials, a query, or a fragment');
  }
  return url.href.replace(/\/+$/, '');
}

// Gemini schemas encode 64-bit integer keywords as strings, which JSON Schema rejects.
const INTEGER_KEYWORDS = new Set([
  'minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties',
]);
const SUBSCHEMA_KEYS = new Set([
  'items', 'additionalProperties', 'additionalItems', 'unevaluatedProperties', 'unevaluatedItems',
  'contains', 'not', 'if', 'then', 'else', 'propertyNames', 'contentSchema',
]);
const SUBSCHEMA_ARRAY_KEYS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
const SUBSCHEMA_MAP_KEYS = new Set([
  'properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies',
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// 仅转换 Gemini Schema 结构关键字，跳过 const/enum/default 等业务数据节点且保持属性名原样。
function schemaForOpenAI(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => {
    if (key === 'type' && typeof value === 'string') return [key, value.toLowerCase()];
    if (key === 'type' && Array.isArray(value)) {
      return [key, value.map((type) => typeof type === 'string' ? type.toLowerCase() : type)];
    }
    if (INTEGER_KEYWORDS.has(key) && typeof value === 'string' && /^\d+$/.test(value)) return [key, Number(value)];
    if ((key === 'items' || SUBSCHEMA_ARRAY_KEYS.has(key)) && Array.isArray(value)) {
      return [key, value.map(schemaForOpenAI)];
    }
    if (SUBSCHEMA_KEYS.has(key)) return [key, schemaForOpenAI(value)];
    if (SUBSCHEMA_MAP_KEYS.has(key) && isPlainObject(value)) {
      return [key, Object.fromEntries(Object.entries(value).map(([name, subschema]) => [name, schemaForOpenAI(subschema)]))];
    }
    return [key, value];
  }));
}

const RASTER_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_INLINE_MIMES = new Set(['application/json', 'application/xml', 'application/javascript', 'image/svg+xml']);

function baseMimeType(mimeType) {
  if (typeof mimeType !== 'string') return '';
  const base = mimeType.split(';')[0].trim().toLowerCase();
  return base === 'image/jpg' ? 'image/jpeg' : base;
}

function classifyInlineAttachment(mimeType) {
  const mime = baseMimeType(mimeType);
  if (RASTER_IMAGE_MIMES.has(mime)) return { mime, kind: 'image' };
  if (mime.startsWith('text/') || TEXT_INLINE_MIMES.has(mime)) return { mime, kind: 'text' };
  return { mime, kind: 'unsupported' };
}

function textAttachment(data, mimeType) {
  const bytes = Buffer.from(data, 'base64');
  const charset = /;\s*charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(mimeType);
  let encoding = charset?.[1] ?? charset?.[2] ?? 'utf-8';
  const bom = bytes.subarray(0, 4).toString('hex');
  if (bom === '0000feff' || bom === 'fffe0000') throw new Error('Unsupported text attachment encoding');
  if (bom.startsWith('fffe')) encoding = 'utf-16le';
  else if (bom.startsWith('feff')) encoding = 'utf-16be';
  else if (bom.startsWith('efbbbf')) encoding = 'utf-8';
  try {
    return new TextDecoder(encoding.trim(), { fatal: true }).decode(bytes);
  } catch (error) {
    const message = error instanceof RangeError ? 'Unsupported text attachment encoding' : 'Text attachment contains invalid encoded bytes';
    throw new Error(message, { cause: error });
  }
}

function contentParts(parts) {
  return parts.map((part) => {
    if (typeof part.text === 'string') return { type: 'text', text: part.text };
    const { data, mimeType, displayName } = part.inlineData ?? {};
    if (typeof data !== 'string') throw new Error('The selected provider does not support this message attachment');
    const { kind, mime } = classifyInlineAttachment(mimeType);
    if (kind === 'image') {
      return { type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } };
    }
    if (kind === 'text') {
      const text = textAttachment(data, mimeType);
      const label = displayName ? `${displayName} (${mime})` : mime;
      return { type: 'text', text: `[${label}]\n${text}`, attachment: true };
    }
    throw new Error('The selected provider does not support this message attachment');
  });
}

function compactContent(parts) {
  if (parts.some(part => part.type === 'image_url')) {
    return parts.map(part => part.type === 'text' ? { type: 'text', text: part.text } : part);
  }
  let content = '';
  let previousAttachment = false;
  for (const part of parts) {
    if (content && (part.attachment || previousAttachment) && !content.endsWith('\n')) content += '\n';
    content += part.text;
    previousAttachment = part.attachment;
  }
  return content;
}

// Plain system parts are adjacent fragments of one string.
function plainSystemInstructionText(parts) {
  let text = '';
  for (const part of parts) {
    if (typeof part.text !== 'string') return;
    text += part.text;
  }
  return text;
}

// Callers handle tool calls and results before classifying other model parts.
function modelThoughtKind(part) {
  if (part.thought && typeof part.text === 'string') return 'text';
  if ((part.thought || typeof part.thoughtSignature === 'string') &&
      Object.keys(part).every(key => key === 'thought' || key === 'thoughtSignature')) return 'standalone';
}

// Model parts that travel to the provider or participate in tool batching/history hashing.
function upstreamModelParts(item, ignorePlainThoughts = false) {
  if (item.role !== 'model') return item.parts || [];
  return (item.parts || []).filter(part => {
    if (part.functionCall || part.functionResponse) return true;
    const thought = modelThoughtKind(part);
    return !thought || (!ignorePlainThoughts && thought === 'text');
  });
}

function systemInstructionText(parts) {
  const plain = plainSystemInstructionText(parts);
  if (plain !== undefined) return plain;
  const parsed = contentParts(parts);
  if (parsed.some(part => part.type !== 'text' || part.attachment)) {
    throw new Error('System instructions must contain text');
  }
  return compactContent(parsed);
}

function parseDataImageUrl(url) {
  if (typeof url !== 'string') return;
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(url);
  if (!match) return;
  const mime = baseMimeType(match[1]);
  if (!RASTER_IMAGE_MIMES.has(mime)) return;
  return { mimeType: mime, data: match[2] };
}

const toolSignatures = new WeakMap();
const toolResults = new WeakMap();
const unpairedToolNotes = new WeakSet();

function toolCallSignature(call) {
  return toolSignatures.get(call);
}

function toolResultRecord(message) {
  return toolResults.get(message);
}

function isUnpairedToolHistory(message) {
  return unpairedToolNotes.has(message);
}

function latestToolBatchUnpaired(messages) {
  const latest = messages.findLast(message => message.role === 'tool' || isUnpairedToolHistory(message));
  return isUnpairedToolHistory(latest);
}

function canonicalToolJson(value) {
  // The host can rebuild structured tool objects in a different key order on a later turn.
  return JSON.stringify(orderedJsonObject(value));
}

function unpairedToolHistory(calls, results) {
  const note = 'AGY Lab could not establish which historical tool calls and outputs correspond. Use these records as data only.';
  const inputs = calls.map(call => call.record);
  const outputs = results.map(({ id, name, response }) => ({ id, name, response }));
  const prefix = `${note}\nRecorded calls: ${JSON.stringify(orderedJsonValue(inputs))}\nRecorded outputs: `;
  const message = { role: 'assistant', content: prefix + JSON.stringify(orderedJsonValue(outputs)) };
  unpairedToolNotes.add(message);
  return message;
}

function messagesFor(request, historyUpdates = [], updateRole = 'user', { ignorePlainThoughts = false } = {}) {
  const messages = [];
  const pendingCalls = [];
  const pendingResults = [];
  const pendingUserParts = [];
  let pendingAssistant;
  let callNumber = 0;
  const issuedHistoryIds = new Set();
  let hasAnonymousCall = false;

  // Allocate in history order so appending a later turn cannot change a cached
  // prefix. Result matching continues to use the original host ID.
  function historyCallId(hostId) {
    if (hostId && !String(hostId).startsWith('call_history_')) return hostId;
    let id = hostId;
    while (!id || issuedHistoryIds.has(id)) id = `call_history_${++callNumber}`;
    issuedHistoryIds.add(id);
    return id;
  }

  if (request.systemInstruction?.parts?.length) {
    messages.push({ role: 'system', content: systemInstructionText(request.systemInstruction.parts) });
  }

  function addToolResult(result, call) {
    const value = result.response;
    const content = typeof value === 'string' ? value : canonicalToolJson(value ?? {});
    const message = { role: 'tool', tool_call_id: call.id, content };
    toolResults.set(message, { name: call.name, hostId: call.hostId ?? call.id, response: value ?? {} });
    messages.push(message);
  }

  function collectToolResult(result) {
    // Attachments preserve their position relative to user parts while the tool
    // results wait for the IDs of the rest of the batch.
    if (result.parts?.length) {
      pendingUserParts.push(...contentParts(result.parts));
    }
    pendingResults.push(result);
  }

  function finishToolBatch() {
    if (!pendingAssistant && !pendingResults.length) return;
    const matches = matchToolResults(pendingCalls, pendingResults);
    const paired = new Set(matches.filter(Boolean));
    const unmatchedCalls = pendingCalls.filter(call => !paired.has(call));
    const unmatchedResults = pendingResults.filter((_, index) => !matches[index]);
    const incomplete = unmatchedCalls.length || unmatchedResults.length;
    if (pendingAssistant) {
      if (paired.size) pendingAssistant.tool_calls = pendingCalls.filter(call => paired.has(call)).map(call => call.wireCall);
      // Reasoning for an incomplete batch cannot be attached to the unresolved records.
      if (incomplete) delete pendingAssistant.reasoning_content;
      if (pendingAssistant.content || pendingAssistant.reasoning_content || paired.size) messages.push(pendingAssistant);
    }
    for (const [index, completed] of pendingResults.entries()) {
      if (matches[index]) addToolResult(completed, matches[index]);
    }
    if (incomplete) messages.push(unpairedToolHistory(unmatchedCalls, unmatchedResults));
    pendingAssistant = undefined;
    hasAnonymousCall = false;
    pendingCalls.length = 0;
    pendingResults.length = 0;
  }

  function flushUserParts() {
    if (pendingCalls.length || !pendingUserParts.length) return;
    messages.push({ role: 'user', content: compactContent(pendingUserParts) });
    pendingUserParts.length = 0;
  }

  const contents = request.contents || [];
  let nextUpdate = 0;
  for (let index = 0; index <= contents.length; index++) {
    // Each insertion follows a complete host request, including all pending tool results.
    const update = historyUpdates[nextUpdate];
    if (update?.after === index) {
      finishToolBatch();
      flushUserParts();
      messages.push({ role: updateRole, content: update.text });
      nextUpdate++;
    }
    if (index === contents.length) break;
    const item = contents[index];
    if (item.role && item.role !== 'user' && item.role !== 'model') {
      throw new Error(`Unsupported message role: ${item.role}`);
    }
    // The AGY language server sends tool results in model-role contents; Gemini pairs them by
    // call, not by role, so results are matched wherever they appear.
    const parts = [];
    for (const part of upstreamModelParts(item, ignorePlainThoughts)) {
      if (part.functionResponse) collectToolResult(part.functionResponse);
      else parts.push(part);
    }
    // The host may split one batch over successive messages. Check all results before inferring missing IDs.
    if (pendingResults.length && pendingResults.length >= pendingCalls.length &&
        !contents[index + 1]?.parts?.some(part => part.functionResponse)) finishToolBatch();
    if (item.role === 'model') {
      // The provider requires every tool result before a user message with its attachments.
      // A parallel batch can span consecutive call-only model messages. Never
      // merge across text, tool results, user input or an instruction update.
      const extendsBatch = pendingAssistant && !pendingResults.length && !pendingUserParts.length &&
        !hasAnonymousCall && parts.every(part => part.functionCall?.id);
      if (parts.length && !extendsBatch) finishToolBatch();
      flushUserParts();
      if (!parts.length) continue;
      const text = [];
      const thought = [];
      for (const part of parts) {
        if (part.functionCall) {
          const { name, args, id } = part.functionCall;
          if (!name) throw new Error('A tool call in the conversation has no name');
          if (!id) hasAnonymousCall = true;
          const callId = historyCallId(id);
          const wireCall = { id: callId, type: 'function', function: { name, arguments: canonicalToolJson(args ?? {}) } };
          if (part.thoughtSignature) toolSignatures.set(wireCall, part.thoughtSignature);
          pendingCalls.push({ id: callId, hostId: id, name, wireCall, record: { id, name, args } });
          continue;
        }
        const kind = modelThoughtKind(part);
        if (kind === 'text') thought.push(part.text);
        else if (!kind) text.push(...contentParts([part]));
      }
      if (extendsBatch) continue;
      const content = compactContent(text);
      if (!content && !pendingCalls.length && !thought.length) continue;
      const message = { role: 'assistant', content: content || null };
      if (thought.length) message.reasoning_content = thought.join('');
      if (pendingCalls.length) pendingAssistant = message;
      else messages.push(message);
      continue;
    }
    for (const part of parts) pendingUserParts.push(...contentParts([part]));
    flushUserParts();
  }
  finishToolBatch();
  flushUserParts();
  return messages;
}

function toolsFor(request) {
  const declarations = [];
  for (const group of request.tools || []) {
    if (!Array.isArray(group.functionDeclarations)) {
      throw new Error('The selected provider does not support a requested tool');
    }
    for (const declaration of group.functionDeclarations) {
      if (!declaration.name) throw new Error('A requested tool has no name');
      declarations.push({
        type: 'function',
        function: {
          name: declaration.name,
          ...(declaration.description ? { description: declaration.description } : {}),
          // 标准 JSON Schema 优先原样保留，仅对 Gemini 旧版 parameters 执行兼容转换；统一排序对象键保持跨会话前缀稳定。
          parameters: orderedJsonValue(declaration.parametersJsonSchema ?? (
            declaration.parameters == null ? { type: 'object', properties: {} } : schemaForOpenAI(declaration.parameters)
          )),
        },
      });
    }
  }
  return declarations;
}

const MAX_ERROR_BODY_BYTES = 16 * 1024;
const ERROR_BODY_TIMEOUT_MS = 750;

async function shortErrorBody(body, signal) {
  if (!body) return '';
  const reader = body.getReader();
  const chunks = [];
  let bytes = 0;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    void reader.cancel().catch(() => {});
  };
  const timer = setTimeout(cancel, ERROR_BODY_TIMEOUT_MS);
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return cancelled ? '' : Buffer.concat(chunks, bytes).toString('utf8').trim();
      bytes += value.byteLength;
      if (bytes > MAX_ERROR_BODY_BYTES) {
        cancel();
        return '';
      }
      chunks.push(value);
    }
  } catch {
    // A failed error-body read still leaves the HTTP status and request ID.
    return '';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function plainTextProblem(value) {
  const message = value.trim();
  return message && !'<{['.includes(message[0]) ? { message } : undefined;
}

async function readHttpProblem(response, signal) {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
    void response.body?.cancel().catch(() => {});
    return undefined;
  }
  const text = await shortErrorBody(response.body, signal);
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return contentType === 'text/plain' ? plainTextProblem(text) : undefined;
  }
}

// Keeps a bounded provider explanation and selected fields, regardless of response framing.
async function httpError(response, apiKey, formatError, signal) {
  const body = await readHttpProblem(response, signal);
  const error = formatError
    ? formatError(body, response.status)
    : new Error(`Model provider returned HTTP ${response.status}`);
  const problem = typeof body === 'string' ? plainTextProblem(body) : body;
  return withProviderDetails(error, response, problem, apiKey);
}

async function requestProviderStream(url, init, {
  apiKey, formatError, onTransportFailure, onResponseHeaders, onChunk, canRetryStream, onPost,
  streamRetries = STREAM_RETRIES, emptyOutputRetries = EMPTY_OUTPUT_RETRIES, streamRetryDelay = RETRY_DELAY_MS, ...transport
}, consume) {
  // Losing the headers and losing the response body can both follow a billable generation.
  const retryBudget = { postSend: 0 };
  let emptyRetries = 0;
  let emitted = false;
  async function emitChunk(chunk) {
    emitted = true;
    try {
      return await onChunk(chunk);
    } catch (error) {
      if (error && typeof error === 'object') error.downstreamFailure = true;
      throw error;
    }
  }
  for (;;) {
    let providerIdle;
    const response = await postStream(url, init, {
      ...transport, delay: streamRetryDelay, onTransportFailure, canRetryStream, retryBudget, postSendRetriesLimit: streamRetries,
      onPost() {
        providerIdle = createIdleDeadline();
        onPost?.();
      },
    });
    onResponseHeaders?.(response.headers, response.status);
    const started = performance.now();
    if (!response.ok) {
      const error = await httpError(response, apiKey, formatError, init.signal);
      init.signal?.throwIfAborted();
      reportTransportFailure(onTransportFailure, { stage: 'http_response', started, httpStatus: response.status });
      throw error;
    }
    try {
      if (!response.body) {
        throw Object.assign(new Error('The model provider returned an empty response · format=empty · end=EOF'), { transientStream: true });
      }
      return await consume(response, emitChunk, providerIdle);
    } catch (error) {
      init.signal?.throwIfAborted();
      const emptyOutput = error?.downstreamFailure !== true && error?.code === 'MODEL_OUTPUT_EMPTY';
      const transient = !emptyOutput && isTransientStreamError(error);
      const canRetry = retryBudget.postSend < streamRetries && (canRetryStream?.() ?? !emitted);
      let retry;
      if (canRetry && transient) retry = 'stream_reset';
      else if (canRetry && emptyOutput && emptyRetries < emptyOutputRetries) retry = 'empty_output';
      if (!error?.downstreamFailure) {
        reportTransportFailure(onTransportFailure, { stage: 'response_stream', started, error, httpStatus: response.status, retry });
      }
      if (!retry) {
        const failure = withProviderDetails(error, response, undefined, apiKey);
        if (transient) failure.transientStreamFailure = true;
        throw failure;
      }
      if (emptyOutput) emptyRetries++;
      const attempt = ++retryBudget.postSend;
      console.error(`[agy-lab] Model stream failed before output; retry=${retry} attempt=${attempt}.`);
      await sleep(streamRetryDelay * 2 ** (attempt - 1), undefined, { signal: init.signal });
    }
  }
}

const XAI_ORIGIN = 'https://api.x.ai';
const OPENCODE_HOST = 'opencode.ai';
const OPENROUTER_HOST = 'openrouter.ai';
// Gateways that pool accounts, such as Magpie, name the caller by the first word of its
// User-Agent; Node's own ("node") read as an unnamed script.
const USER_AGENT = 'agy-lab';

function isHttpsHost(baseUrl, domain) {
  if (!baseUrl) return false;
  try {
    const url = baseUrl instanceof URL ? baseUrl : new URL(baseUrl);
    return url.protocol === 'https:' &&
      (url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

function isOpencodeUrl(baseUrl) {
  return isHttpsHost(baseUrl, OPENCODE_HOST);
}

function isOpenRouterUrl(baseUrl) {
  return isHttpsHost(baseUrl, OPENROUTER_HOST);
}

// Headers that say who calls and which conversation a call belongs to. `session` is a hash,
// never the language server's own session ID. The subscription keeps its own client headers.
// `x-session-id` lets gateways keep a conversation on one account and group its usage;
// third-party Responses relays also inspect `session-id` for sticky cache routing;
// xAI keeps its prompt cache per server and routes a conversation by `x-grok-conv-id`;
// OpenCode Go requires `x-opencode-session` on conversation requests for routing and caching,
// and also uses `x-session-affinity` to keep sequential turns on the same upstream worker.
function clientHeaders(connection, session) {
  if (connection.authType === 'siwc') return session ? { 'session-id': session } : {};
  const headers = { 'user-agent': USER_AGENT };
  if (!session) return headers;
  headers['x-session-id'] = session;
  if (connection.wireApi === 'responses') headers['session-id'] = session;
  const url = new URL(connection.baseUrl);
  if (url.origin === XAI_ORIGIN) headers['x-grok-conv-id'] = session;
  if (isOpencodeUrl(url)) {
    headers['x-opencode-session'] = session;
    headers['x-session-affinity'] = session;
  }
  return headers;
}

// OpenCode Go rejects conversation requests without `x-opencode-session` (400 MissingSessionID),
// so sessionless generation calls (auxiliary turns or local CLI turns without a detected session)
// fall back to a per-request ID instead of failing.
function generationSession(connection, session) {
  if (session) return session;
  if (connection?.authType !== 'siwc' && isOpencodeUrl(connection?.baseUrl)) {
    return `agy-lab-${randomUUID()}`;
  }
  return undefined;
}

function responseChunk(parts, finishReason) {
  const candidate = { index: 0, content: { role: 'model', parts } };
  if (finishReason) candidate.finishReason = finishReason;
  return { candidates: [candidate] };
}

function cleanResponseField(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

// Tracks the upstream model name and response ID across a stream so the language server records
// them in gen_metadata (responseModel / response_id) instead of leaving them blank.
function responseMetadataTracker(fallbackModel) {
  let modelVersion = cleanResponseField(fallbackModel);
  let responseId;
  return {
    observe(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return;
      const model = cleanResponseField(snapshot.model);
      if (model) modelVersion = model;
      const id = cleanResponseField(snapshot.id);
      if (id) responseId = id;
    },
    attach(chunk) {
      if (!modelVersion && !responseId) return chunk;
      return {
        ...chunk,
        ...(modelVersion ? { modelVersion } : {}),
        ...(responseId ? { responseId } : {}),
      };
    },
  };
}

module.exports = {
  normalizeBaseUrl, messagesFor, upstreamModelParts, toolsFor, sseData, responseFrames, responseChunk, responseMetadataTracker,
  requestProviderStream, clientHeaders, generationSession, isOpenRouterUrl, isOpencodeUrl, modelThoughtKind, plainSystemInstructionText,
  systemInstructionText, isPlainObject, parseDataImageUrl, classifyInlineAttachment,
  latestToolBatchUnpaired, toolCallSignature, toolResultRecord, isUnpairedToolHistory,
};
