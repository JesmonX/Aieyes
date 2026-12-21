'use strict';

const { randomUUID } = require('node:crypto');
const { usesResponses, usesAnthropic, usesGemini, isOfficialOpenAI, isClaudeModel } = require('./reasoning.cjs');
const { RESPONSE_SERVICE_TIERS, requestServiceTier } = require('./subscription-speed.cjs');

const {
  normalizeBaseUrl, messagesFor, toolsFor, sseData, responseChunk, responseMetadataTracker,
  requestProviderStream, clientHeaders, generationSession, isOpenRouterUrl, latestToolBatchUnpaired,
} = require('./provider-wire.cjs');
const { emptyModelOutputError, isTransientStreamProviderError, withProviderDetails } = require('./model-provider-error.cjs');
const { isTransientStreamError } = require('./provider-transport.cjs');
const { generateResponses } = require('./responses.cjs');
const { generateAnthropic } = require('./anthropic.cjs');
const { generateGemini } = require('./gemini.cjs');
const { usageTracker } = require('./provider-usage.cjs');

// `cache.historyUpdates` inserts prompt and tool availability updates at history boundaries.
function requestFor(connection, request, reasoningEffort, cache = {}, serviceTier) {
  if (!connection?.model || typeof connection.model !== 'string') throw new Error('A model name is required');
  const messages = messagesFor(request, cache.historyUpdates);
  // Without `include_usage` most providers stream no token counts at all.
  const payload = {
    model: connection.model, messages, stream: true, stream_options: { include_usage: true },
  };
  const tier = requestServiceTier(connection, serviceTier);
  if (tier) payload.service_tier = tier;
  // Compatible providers may reject parameters they do not know, so only OpenAI gets the key.
  if (cache.key && isOfficialOpenAI(connection)) payload.prompt_cache_key = cache.key;
  // OpenRouter disables Anthropic prompt caching unless `cache_control` is requested.
  if (connection.baseUrl && isOpenRouterUrl(connection.baseUrl) && isClaudeModel(connection.model)) {
    payload.cache_control = { type: 'ephemeral' };
  }
  const config = request.generationConfig || {};
  if (config.temperature != null) payload.temperature = config.temperature;
  if (config.topP != null) payload.top_p = config.topP;
  if (config.maxOutputTokens != null) {
    // OpenAI's reasoning models reject the older name, which other services still expect.
    payload[isOfficialOpenAI(connection) ? 'max_completion_tokens' : 'max_tokens'] = config.maxOutputTokens;
  }
  if (config.stopSequences?.length) payload.stop = config.stopSequences;
  if (config.responseMimeType && config.responseMimeType !== 'text/plain') {
    throw new Error('The selected provider does not support this response format');
  }

  let tools = toolsFor(request);
  const calling = request.toolConfig?.functionCallingConfig;
  if (calling?.allowedFunctionNames?.length) {
    tools = tools.filter((tool) => calling.allowedFunctionNames.includes(tool.function.name));
    if (!tools.length) throw new Error('No requested tool is available for this model');
  }
  if (reasoningEffort !== undefined) payload.reasoning_effort = reasoningEffort;
  if (tools.length) {
    payload.tools = tools;
    if (calling?.mode !== 'NONE' && connection.baseUrl && isOfficialOpenAI(connection) && latestToolBatchUnpaired(messages)) {
      payload.parallel_tool_calls = false;
    }
    // Luna's Chat Completions API accepts function tools only with reasoning disabled.
    if (connection.model === 'gpt-6-luna' && reasoningEffort === undefined) {
      payload.reasoning_effort = 'none';
    }
  }
  if (calling?.mode === 'ANY') payload.tool_choice = 'required';
  else if (calling?.mode === 'NONE') payload.tool_choice = 'none';
  else if (calling?.mode && calling.mode !== 'AUTO') {
    throw new Error(`Unsupported tool calling mode: ${calling.mode}`);
  }
  return payload;
}

function finishReasonFor(reason) {
  if (reason === 'stop' || reason === 'tool_calls') return 'STOP';
  if (reason === 'length') return 'MAX_TOKENS';
  if (reason === 'content_filter') return 'SAFETY';
  throw new Error(`Unsupported model finish reason: ${reason}`);
}

function toolParts(calls) {
  return [...calls.entries()].sort(([left], [right]) => left - right).map(([, call]) => {
    if (!call.name) throw new Error('The model returned a tool call without a name');
    let args;
    try {
      args = JSON.parse(call.arguments || '{}');
    } catch {
      throw new Error(`The model returned invalid arguments for tool ${call.name}`);
    }
    if (!args || Array.isArray(args) || typeof args !== 'object') {
      throw new Error(`The model returned non-object arguments for tool ${call.name}`);
    }
    return { functionCall: { id: call.id || `call_${randomUUID()}`, name: call.name, args } };
  });
}

async function generate(options) {
  const {
    connection, request, signal, onChunk, onPost, onTransportFailure, onUsage, onPhase, reasoningEffort, cache,
    canRetryStream, streamRetries, streamRetryDelay,
  } = options;
  if (usesAnthropic(connection)) {
    return generateAnthropic(options);
  }
  if (usesGemini(connection)) {
    return generateGemini(options);
  }
  if (usesResponses(connection, request, reasoningEffort)) {
    return generateResponses(options);
  }
  const url = normalizeBaseUrl(connection?.baseUrl) + '/chat/completions';
  const payload = requestFor(connection, request, reasoningEffort, cache, options.serviceTier);
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...clientHeaders(connection, generationSession(connection, cache?.session)),
  };
  if (connection.apiKey) headers.authorization = `Bearer ${connection.apiKey}`;
  return requestProviderStream(url, {
    method: 'POST', headers, body: JSON.stringify(payload), signal, redirect: 'error',
  }, { apiKey: connection.apiKey, onPost, onTransportFailure, onChunk, canRetryStream, streamRetries, streamRetryDelay },
  (response, emitChunk, providerIdle) => readCompletions(response, emitChunk, {
    onUsage, apiKey: connection.apiKey, onPhase, fallbackModel: connection.model, signal, providerIdle,
  }));
}

function completeTrailer({ data }) {
  if (data === '[DONE]') return true;
  try {
    const event = JSON.parse(data);
    return Boolean(event?.error || (event?.usage && !event.choices?.length));
  } catch {
    return false;
  }
}

async function readCompletions(response, onChunk, { onUsage, apiKey, onPhase, fallbackModel, signal, providerIdle }) {
  const calls = new Map();
  const observeUsage = usageTracker(onUsage);
  const meta = responseMetadataTracker(fallbackModel);
  const emit = chunk => onChunk(meta.attach(chunk));
  let finished = false;
  let sawDone = false;
  let hasText = false;
  let emptyStop = false;
  let serviceTier;
  // After delivery of a valid finish, only usage and the optional [DONE] remain.
  const awaitingTrailer = () => finished;
  const acceptReadFailure = error => finished && !emptyStop &&
    (isTransientStreamError(error) || error?.code === 'MODEL_STREAM_IDLE_TIMEOUT');
  const recoverTerminalFrame = (frame, error) => acceptReadFailure(error) && completeTrailer(frame);
  const frameOptions = { signal, providerIdle, acceptReadFailure, recoverTerminalFrame, awaitingTrailer };
  for await (const data of sseData(response.body, frameOptions)) {
    if (data === '[DONE]') {
      sawDone = true;
      break;
    }
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      throw new Error('The model provider returned invalid stream data');
    }
    meta.observe(event);
    if (RESPONSE_SERVICE_TIERS.has(event.service_tier)) serviceTier = event.service_tier;
    const usage = observeUsage(event.usage);
    if (event.error) {
      const error = new Error('The model provider reported a stream error');
      if (isTransientStreamProviderError(event)) error.transientStream = true;
      throw withProviderDetails(error, response, event, apiKey);
    }
    const choice = event.choices?.find((item) => item.index === 0 || item.index == null);
    const delta = choice?.delta || {};
    const reasoning = delta.reasoning_content ?? delta.reasoning;
    const hasReasoning = typeof reasoning === 'string' && reasoning.length > 0;
    const texts = [delta.content, delta.refusal].filter(text => typeof text === 'string' && text);
    if (usage?.advanced || choice?.finish_reason || texts.length || hasReasoning) providerIdle.progress();
    if (choice) {
      if (hasReasoning) {
        onPhase?.({ phase: 'thinking' });
        await emit(responseChunk([{ text: reasoning, thought: true }]));
      }
      if (texts.length) onPhase?.({ phase: 'streaming' });
      for (const text of texts) {
        hasText ||= Boolean(text.trim());
        await emit(responseChunk([{ text }]));
      }
      if (onPhase && Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
        const named = delta.tool_calls.find(fragment => typeof fragment?.function?.name === 'string' && fragment.function.name);
        onPhase({ phase: 'tool-args', toolName: named?.function.name });
      }
      for (const fragment of delta.tool_calls || []) {
        if (!Number.isInteger(fragment.index) || fragment.index < 0) {
          throw new Error('The model returned a tool call without an index');
        }
        const call = calls.get(fragment.index) || { id: '', name: '', arguments: '' };
        const fields = [fragment.id, fragment.function?.name, fragment.function?.arguments];
        if (fields.some(value => typeof value === 'string' && value.length > 0)) providerIdle.progress();
        if (fragment.id) call.id += fragment.id;
        if (fragment.function?.name) call.name += fragment.function.name;
        if (fragment.function?.arguments) call.arguments += fragment.function.arguments;
        calls.set(fragment.index, call);
      }
      if (choice.finish_reason) {
        if (finished) throw new Error('The model returned multiple finish events');
        if (choice.finish_reason === 'tool_calls' && !calls.size) {
          throw new Error('The model reported tool calls without returning any');
        }
        const finishReason = finishReasonFor(choice.finish_reason);
        const parts = finishReason === 'STOP' ? toolParts(calls) : [];
        emptyStop = finishReason === 'STOP' && !hasText && !parts.length;
        if (!emptyStop) await emit(responseChunk(parts, finishReason));
        finished = true;
      }
    }
    // Providers can report usage after STOP. Count it without sending a successful empty reply.
    if (usage && !emptyStop) await emit({ usageMetadata: usage.metadata });
  }
  signal?.throwIfAborted();
  if (!finished) {
    const error = new Error('The model stream ended before a finish event');
    if (!sawDone) error.transientStream = true;
    throw error;
  }
  if (emptyStop) throw emptyModelOutputError();
  return serviceTier ? { serviceTier } : {};
}

module.exports = { generate, normalizeBaseUrl, requestFor };
