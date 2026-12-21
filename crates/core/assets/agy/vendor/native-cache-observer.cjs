'use strict';

// Diagnostics only. Never construct, send, retry or rewrite a provider request.
const { createHmac, randomBytes } = require('node:crypto');
const { extractConversationId } = require('./external-activity.cjs');

const MAX_BASELINES = 32;
const MAX_CONTENTS = 4096;

function compare(previous, current) {
  const a = previous.history;
  const b = current.history;
  let matched = 0;
  while (matched < a.length && matched < b.length && a[matched].value === b[matched].value) matched++;
  return {
    previousCall: previous.call,
    gapMs: current.started - previous.ended,
    externalRequests: current.external - previous.external,
    checkpointObserved: current.checkpoints !== previous.checkpoints,
    sessionChanged: current.session !== previous.session,
    systemChanged: current.system !== previous.system,
    toolsChanged: current.tools !== previous.tools,
    generationConfigChanged: current.config !== previous.config,
    previousContents: a.length,
    matchedContents: matched,
    historyShortened: b.length < a.length,
    ...(matched < a.length && { firstChangedContent: matched + 1 }),
    ...(matched < a.length && matched < b.length && {
      toolIdsChangedAtDifference: a[matched].ids !== b[matched].ids,
      signaturesChangedAtDifference: a[matched].signatures !== b[matched].signatures,
    }),
  };
}

function finished(candidate) {
  const reason = candidate?.finishReason;
  return typeof reason === 'string' && reason.length > 0 && reason !== 'FINISH_REASON_UNSPECIFIED';
}

function readUsage(documents) {
  let prompt, cached, terminal = false;
  for (const event of documents) {
    if (event?.error) return { cacheStatus: 'incomplete' };
    const response = event?.response;
    if (!response) continue;
    if (Array.isArray(response.candidates) && response.candidates.some(finished)) terminal = true;
    const usage = response.usageMetadata;
    if (!usage) continue;
    if (Object.hasOwn(usage, 'promptTokenCount')) prompt = usage.promptTokenCount;
    if (Object.hasOwn(usage, 'cachedContentTokenCount')) cached = usage.cachedContentTokenCount;
  }
  if (!terminal) return { cacheStatus: 'incomplete' };
  if (prompt === undefined) return { cacheStatus: 'no_usage' };
  if (!Number.isSafeInteger(prompt) || prompt < 0) return { cacheStatus: 'invalid' };
  if (cached === undefined) return { cacheStatus: 'unreported', promptTokens: prompt };
  if (!Number.isSafeInteger(cached) || cached < 0 || cached > prompt) return { cacheStatus: 'invalid' };
  return { cacheStatus: cached === 0 ? 'zero' : 'hit', promptTokens: prompt, cachedTokens: cached };
}

function finishCall(stream, current, row) {
  // Capture only the small digest snapshot, never the request, headers or documents.
  return documents => {
    const usage = readUsage(documents);
    const newest = stream.previous;
    if (usage.promptTokens !== undefined && (!newest || current.call > newest.call)) {
      current.ended = Date.now();
      stream.previous = current;
    }
    return { ...row, ...usage };
  };
}

function createNativeCacheObserver() {
  const secret = randomBytes(32);
  const streams = new Map();
  let sequence = 0;
  const fingerprint = value => createHmac('sha256', secret)
    .update(JSON.stringify(value ?? null)).digest('hex').slice(0, 32);

  function historyItem(content) {
    const value = fingerprint(content);
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const tools = parts.filter(part => part?.functionCall || part?.functionResponse);
    if (!tools.length) return { value };
    return {
      value,
      ids: fingerprint(tools.map(part => (part.functionCall ?? part.functionResponse).id)),
      signatures: fingerprint(tools.map(part => part.thoughtSignature)),
    };
  }

  // An auth change (including token rotation) starts a separate comparison scope.
  // The proxy alone sees credentials. No scope, digest, token or ID goes to disk.
  function observe(envelope, model, authorization, external) {
    const { request, requestType, project } = envelope;
    const conversation = extractConversationId(envelope);
    const trajectory = request?.labels?.trajectory_id;
    if (!conversation || !authorization || typeof project !== 'string' || !project ||
        typeof trajectory !== 'string' || !trajectory) return;
    const branch = fingerprint([authorization, project, conversation, trajectory]);
    if (external || requestType === 'checkpoint') {
      for (const stream of streams.values()) {
        if (stream.branch !== branch) continue;
        if (requestType === 'checkpoint') stream.checkpoints++;
        else if (requestType === 'agent') stream.external++;
      }
      return;
    }
    if (requestType !== 'agent' || !Array.isArray(request.contents) ||
        request.contents.length > MAX_CONTENTS || !request.sessionId) return;
    const started = Date.now();
    const scope = fingerprint([branch, model, request.labels.model_enum]);
    const stream = streams.get(scope) ?? { branch, external: 0, checkpoints: 0 };
    streams.delete(scope);
    streams.set(scope, stream);
    if (streams.size > MAX_BASELINES) streams.delete(streams.keys().next().value);
    const current = {
      started, call: ++sequence, external: stream.external, checkpoints: stream.checkpoints,
      session: fingerprint(request.sessionId),
      system: fingerprint(request.systemInstruction),
      tools: fingerprint([request.tools, request.toolConfig]),
      config: fingerprint(request.generationConfig),
      history: request.contents.map(historyItem),
    };
    const row = { call: current.call, at: new Date(started).toISOString(), model, contents: current.history.length };
    if (stream.previous) Object.assign(row, compare(stream.previous, current));
    return finishCall(stream, current, row);
  }

  return (...args) => {
    try { return observe(...args); }
    catch (error) {
      console.warn('[agy-lab] 原生缓存对比跳过本次采样', error.name);
      return undefined;
    }
  };
}

module.exports = { createNativeCacheObserver };
