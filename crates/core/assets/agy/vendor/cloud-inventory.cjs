'use strict';

// Diagnostic record of Cloud Code traffic. It keeps paths, counts, statuses and the
// structure of selected payloads. Only known protocol fields can retain values.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { newShape, addShape, serializeShape } = require('./inventory-shape.cjs');
const { cacheSample } = require('./provider-usage.cjs');
const { subscriptionHistory } = require('./subscription-diagnostics.cjs');

const SAMPLED = {
  '/v1internal:streamGenerateContent': { request: true, response: true },
  '/v1internal:fetchAvailableModels': { request: true, response: true, catalogue: true },
  '/v1internal:writeTrajectoryAcls': { request: true },
  // Experiment flags decide which models may take Orchestrator roles and whether the CLI routes
  // around the proxy; only those flags are kept.
  '/v1internal:listExperiments': { response: true, orchestratorFlags: true },
};
const MAX_SAMPLE = 8 * 1024 * 1024;

function modelOf(document) {
  const model = document?.model ?? document?.request?.model;
  return typeof model === 'string' ? model : undefined;
}

function decodeBody(buffer, encoding, maxOutputLength = MAX_SAMPLE) {
  switch ((encoding || 'identity').toLowerCase()) {
    case 'identity': return buffer;
    case 'gzip': return zlib.gunzipSync(buffer, { maxOutputLength });
    case 'deflate': return zlib.inflateSync(buffer, { maxOutputLength });
    case 'br': return zlib.brotliDecompressSync(buffer, { maxOutputLength });
    default: throw new Error(`Unsupported content encoding: ${encoding}`);
  }
}

// Returns the JSON documents in a body: one for plain JSON, one per `data:` event for SSE.
const MAX_FLAG_TEXT = 16 * 1024;

function planExecuteFlag(name, stringValue) {
  if (typeof stringValue !== 'string') return { name };
  try {
    const executionModel = JSON.parse(stringValue)?.executionModel;
    if (typeof executionModel === 'string' && /^MODEL_[A-Z0-9_]{1,96}$/.test(executionModel)) {
      return { name, stringValue: JSON.stringify({ executionModel }) };
    }
  } catch {
    // The flag name is still useful when its value cannot be decoded.
  }
  return { name };
}

// Captures Orchestrator and routing flags; new diagnostics retain only known protocol fields.
function orchestratorFlags(document, found = []) {
  if (Array.isArray(document)) {
    for (const item of document) orchestratorFlags(item, found);
  } else if (document && typeof document === 'object') {
    const name = ['name', 'flag', 'flagName', 'key', 'id'].map(key => document[key]).find(value => typeof value === 'string');
    if (name && /orchestrator|aicode/i.test(name)) {
      found.push(JSON.stringify(document).slice(0, MAX_FLAG_TEXT));
    } else if (name === 'enable-inference-traffic-migration') {
      const { boolValue } = document;
      found.push(JSON.stringify(typeof boolValue === 'boolean' ? { name, boolValue } : { name }));
    } else if (name === 'plan-execute-config') {
      found.push(JSON.stringify(planExecuteFlag(name, document.stringValue)));
    } else {
      for (const value of Object.values(document)) orchestratorFlags(value, found);
    }
  }
  return found;
}

function payloads(text, contentType) {
  if (!/event-stream/i.test(contentType || '')) return [JSON.parse(text)];
  return text.split(/\r?\n/).filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trim()).filter(data => data && data !== '[DONE]')
    .map(data => JSON.parse(data));
}

const MAX_VARIANTS = 10;
const MAX_CALLS = 200;

// Keeps the most recently seen variants, so the ones that recent calls name stay described.
function withVariant(variants = {}, hash, description) {
  const { [hash]: _, ...others } = variants;
  return Object.fromEntries([...Object.entries(others), [hash, description]].slice(-MAX_VARIANTS));
}

class Inventory {
  constructor(file) {
    // CLI runs supply a factory so a terminal with no requests creates no history.
    this.file = file;
    this.externalCallsBytes = typeof file === 'function' ? 0 : undefined;
    this.externalCallsIncomplete = false;
    this.hasRecordedRequest = false;
    this.entries = new Map();
    this.timer = undefined;
    // Every external call of this run, one JSON line each, so long tasks are not cut to the
    // summary's recent window. Each prefix variant is described once, when first seen.
    this.loggedVariants = new Set();
    // Desktop resets its detailed per-run trace at startup. CLI already retains separate runs.
    if (typeof file === 'string') {
      this.subscriptionHistory = subscriptionHistory(path.dirname(file));
      this.appendCalls(calls => fs.writeFileSync(calls, '', { mode: 0o600 }));
    }
  }

  resolveFile() {
    if (typeof this.file === 'function') this.file = this.file();
    return this.file;
  }

  appendCalls(write) {
    if (!this.file || this.externalCallsIncomplete) return false;
    try {
      const calls = path.join(path.dirname(this.resolveFile()), 'external-calls.jsonl');
      write(calls);
      return true;
    } catch (error) {
      // Diagnostic only; a failed write must not interrupt model traffic.
      // Leave a possible partial write outside the CLI snapshot's last complete offset.
      if (this.externalCallsBytes !== undefined) this.externalCallsIncomplete = true;
      console.error('无法保存外部调用记录：', error.message);
      return false;
    }
  }

  logCall(url, call, shape) {
    if (!this.file || this.externalCallsIncomplete) return;
    const lines = [];
    for (const [kind, hash, description] of [
      ['system', shape.system, shape.systemSections], ['tools', shape.tools, shape.toolList],
    ]) {
      if (this.loggedVariants.has(kind + hash)) continue;
      this.loggedVariants.add(kind + hash);
      lines.push({ variant: kind, hash, description });
    }
    lines.push({ path: url, ...call });
    const text = lines.map(line => JSON.stringify(line) + '\n').join('');
    const written = this.appendCalls(calls => fs.appendFileSync(calls, text, { mode: 0o600 }));
    if (written && this.externalCallsBytes !== undefined) this.externalCallsBytes += Buffer.byteLength(text);
  }

  entry(method, url) {
    const parsed = new URL(url, 'http://localhost');
    const key = `${method} ${parsed.pathname}`;
    if (!this.entries.has(key)) {
      this.entries.set(key, { method, path: parsed.pathname, count: 0, queryKeys: [], models: {}, statuses: {} });
    }
    return { entry: this.entries.get(key), parsed };
  }

  record({ method, url, model, status, jsonParsingSkipped }) {
    const { entry, parsed } = this.entry(method, url);
    entry.count += 1;
    for (const name of parsed.searchParams.keys()) {
      if (!entry.queryKeys.includes(name)) entry.queryKeys.push(name);
    }
    if (model) entry.models[model] = (entry.models[model] || 0) + 1;
    if (jsonParsingSkipped) entry.unparsedJsonRequests = (entry.unparsedJsonRequests ?? 0) + 1;
    entry.statuses[status] = (entry.statuses[status] || 0) + 1;
    // The first completed request makes this run immediately discoverable from another terminal.
    if (this.externalCallsBytes !== undefined && !this.hasRecordedRequest) {
      this.hasRecordedRequest = true;
      this.flush();
      return;
    }
    this.scheduleWrite();
  }

  // Records the role and part kinds of an external history, with tool names and call-id
  // presence only, to diagnose how the language server orders tool calls and results.
  outline(url, contents) {
    const { entry } = this.entry('POST', url);
    const ids = new Map();
    const outline = (contents || []).map(content => `${content.role}: ` + (content.parts || []).map(part => {
      if (part.functionCall) {
        const { id, name } = part.functionCall;
        if (id) ids.set(id, `c${ids.size + 1}`);
        return `call(${name}${id ? `#${ids.get(id)}` : ''}${part.thoughtSignature ? ',sig' : ''})`;
      }
      if (part.functionResponse) {
        const { id, name } = part.functionResponse;
        return `result(${name}${id ? `#${ids.get(id) || 'unknown'}` : ''})`;
      }
      if (part.thought) return 'thought';
      if (typeof part.text === 'string') return 'text';
      return Object.keys(part).join('+');
    }).join(', '));
    entry.recentOutlines = [...(entry.recentOutlines || []), outline].slice(-3);
    this.scheduleWrite();
  }

  // Accumulates the provider's prompt-cache hits and keeps recent prefix hashes: a hash that
  // changes between turns of one conversation means the cacheable prefix is not stable. Each
  // distinct system prompt and tool set is described once, by paragraph and tool hashes.
  externalCall(url, {
    model, providerModel, reasoningEffort, usage, cacheUsage, session, requestType, userTurns,
    contentsCount, matchedPrefixCount, stabilityResetReason, shape, systemUpdate, cacheWriteTokens, unofferedCalls,
    generations, postAttempts, usageReports, requestedServiceTier, serviceTier, failed, cancelled,
    durationMs, hostKeepalives, transportFailures, subscription, systemUpdateBytes, sessionSingleTool,
    attemptUsage, recoveredTerminal, recoveredToolCalls, hostRetryHint, phaseTools,
  }) {
    const { entry } = this.entry('POST', url);
    const totals = entry.cache ??= { promptTokens: 0, cachedTokens: 0, hitRate: null };
    const sample = cacheUsage ?? cacheSample(usage);
    const input = usage?.promptTokenCount ?? 0;
    totals.promptTokens += input;
    totals.cachedTokens += sample?.cachedTokens ?? 0;
    const unreported = input - (sample?.promptTokens ?? 0);
    if (unreported) totals.unreportedPromptTokens = (totals.unreportedPromptTokens ?? 0) + unreported;
    const knownInput = totals.promptTokens - (totals.unreportedPromptTokens ?? 0);
    totals.hitRate = knownInput ? Number((totals.cachedTokens / knownInput).toFixed(3)) : null;
    entry.systemVariants = withVariant(entry.systemVariants, shape.system, shape.systemSections);
    entry.toolVariants = withVariant(entry.toolVariants, shape.tools, shape.toolList);
    const call = {
      at: new Date().toISOString(), model, providerModel, reasoningEffort, session, requestType, userTurns,
      ...(contentsCount !== undefined ? { contentsCount } : {}),
      ...(matchedPrefixCount !== undefined ? { matchedPrefixCount } : {}),
      ...(stabilityResetReason ? { stabilityResetReason } : {}),
      system: shape.system, tools: shape.tools, systemUpdate, generations, postAttempts, usageReports,
      ...(systemUpdateBytes !== undefined && { systemUpdateBytes }),
      ...(subscription && { subscription, sessionSingleTool }),
      ...(postAttempts > 1 && attemptUsage?.length && { attemptUsage }),
      ...(recoveredTerminal && { recoveredTerminal }),
      ...(recoveredToolCalls && { recoveredToolCalls }),
      ...(hostRetryHint && { hostRetryHint }),
      promptTokens: usage?.promptTokenCount, cachedTokens: usage?.cachedContentTokenCount, cacheWriteTokens,
      ...(unreported ? { unreportedPromptTokens: unreported } : {}),
      outputTokens: usage?.outputTokenCount, reasoningTokens: usage?.thoughtsTokenCount,
      requestedServiceTier, serviceTier, failed, cancelled,
      ...(unofferedCalls ? { unofferedCalls } : {}),
      ...(phaseTools && { phaseTools }),
      ...(durationMs !== undefined && { durationMs }),
      ...(hostKeepalives && { hostKeepalives }),
      ...(transportFailures?.length && { transportFailures }),
    };
    entry.recentCalls = [...(entry.recentCalls || []), call].slice(-MAX_CALLS);
    this.logCall(url, call, shape);
    if (subscription && this.file) this.subscriptionHistory?.append(call);
    this.scheduleWrite();
  }

  wantsResponse(url) {
    return Boolean(SAMPLED[new URL(url, 'http://localhost').pathname]?.response);
  }

  sampleRequest(method, url, document) {
    const { entry, parsed } = this.entry(method, url);
    entry.modelNamesInBody ??= {};
    const model = modelOf(document);
    if (model) entry.modelNamesInBody[model] = (entry.modelNamesInBody[model] || 0) + 1;
    if (parsed.pathname === '/v1internal:generateContent' && document?.requestType === 'web_search') {
      entry.nativeWebSearchCalls = (entry.nativeWebSearchCalls ?? 0) + 1;
    }
    const target = SAMPLED[parsed.pathname];
    if (!target?.request) return;
    if (document === undefined) {
      entry.sampleErrors = (entry.sampleErrors || 0) + 1;
      return;
    }
    this.addSample(entry, 'requestShape', [document], false);
  }

  sampleResponse(method, url, body, headers, observation) {
    const { entry, parsed } = this.entry(method, url);
    const target = SAMPLED[parsed.pathname];
    if (!target?.response || !body.length || body.length > MAX_SAMPLE) return;
    let documents;
    try {
      documents = payloads(decodeBody(body, headers['content-encoding']).toString('utf8'), headers['content-type']);
    } catch {
      entry.sampleErrors = (entry.sampleErrors || 0) + 1;
      return;
    }
    this.addSample(entry, 'responseShape', documents, Boolean(target.catalogue));
    if (observation) {
      const call = observation(documents);
      entry.nativeCacheCalls = [...(entry.nativeCacheCalls || []), call].slice(-MAX_CALLS);
    }
    if (target.orchestratorFlags) entry.orchestratorFlags = documents.flatMap(document => orchestratorFlags(document));
  }

  addSample(entry, field, documents, catalogue) {
    entry[field] ??= newShape();
    for (const document of documents) {
      addShape(entry[field], document, { path: '', depth: 0, sensitive: false, catalogue });
    }
    this.scheduleWrite();
  }

  snapshot() {
    return [...this.entries.values()].sort((a, b) => b.count - a.count).map(entry => ({
      ...entry,
      ...(entry.requestShape ? { requestShape: serializeShape(entry.requestShape) } : {}),
      ...(entry.responseShape ? { responseShape: serializeShape(entry.responseShape) } : {}),
    }));
  }

  scheduleWrite() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.write();
    }, 500);
    this.timer.unref();
  }

  write() {
    if (!this.file || (typeof this.file === 'function' && !this.entries.size)) return;
    const content = JSON.stringify({
      updatedAt: new Date().toISOString(), requests: this.snapshot(), externalCallsBytes: this.externalCallsBytes,
      ...(this.externalCallsIncomplete && { externalCallsIncomplete: true }),
    }, null, 2);
    try {
      const file = this.resolveFile();
      const temporary = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, content + '\n', { mode: 0o600 });
      fs.renameSync(temporary, file);
    } catch (error) {
      // The inventory is diagnostic; a failed write must not interrupt model traffic.
      console.error('无法保存云端请求清单：', error.message);
    }
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.write();
  }

  close() {
    this.flush();
    this.file = undefined;
  }
}

module.exports = { Inventory, MAX_SAMPLE, decodeBody, modelOf };
