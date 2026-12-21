'use strict';

const { isDeepStrictEqual } = require('node:util');
const { normalizeBaseUrl, messagesFor, toolsFor, requestProviderStream, clientHeaders, generationSession,
  latestToolBatchUnpaired, toolCallSignature, isUnpairedToolHistory, isOpencodeUrl } = require('./provider-wire.cjs');
const { isOpenAIModel } = require('./reasoning.cjs');
const { SIWC_RESOURCE_URL, formatSiwcError } = require('./siwc.cjs');
const { requestServiceTier } = require('./subscription-speed.cjs');
const { readResponses, signatureFrom } = require('./responses-output.cjs');

// Only connections to providers other than OpenAI can choose Responses, so the choice marks them.
function isCompatible(connection) {
  return connection.wireApi === 'responses';
}

function signatureForCall(call) {
  try {
    const metadata = signatureFrom(toolCallSignature(call));
    if (metadata?.call.name !== call.function.name) return;
    if (isDeepStrictEqual(JSON.parse(metadata.call.arguments || '{}'), JSON.parse(call.function.arguments))) return metadata;
  } catch {
    // Archived provider metadata may no longer describe the call as recorded by AGY.
    // Keep the visible pair and omit private reasoning we cannot verify.
  }
}

function inputContent(content) {
  if (typeof content === 'string') return content;
  return content.map(part => {
    if (part.type === 'text') return { type: 'input_text', text: part.text };
    return { type: 'input_image', image_url: part.image_url.url, detail: 'auto' };
  });
}

function prefixMessageParts(messages) {
  const parts = [];
  for (const message of messages) {
    if (!Array.isArray(message.content)) return null;
    for (const part of message.content) {
      let text;
      if (part?.type === 'output_text') text = part.text;
      else if (part?.type === 'refusal') text = part.refusal;
      if (typeof text !== 'string') return null;
      parts.push(text);
    }
  }
  return parts;
}

function collapseWhitespace(text) {
  let normalized = '';
  const starts = [];
  let space = -1;
  for (let index = 0; index < text.length; index++) {
    if (/\s/.test(text[index])) {
      if (normalized && space < 0) space = index;
      continue;
    }
    if (space >= 0) {
      normalized += ' ';
      starts.push(space);
      space = -1;
    }
    normalized += text[index];
    starts.push(index);
  }
  return { normalized, starts };
}

function matchPrefixSuffix(actual, expected, candidates) {
  if (actual.endsWith(expected)) return actual.length - expected.length;
  const { normalized, starts } = collapseWhitespace(actual);
  for (const candidate of candidates) {
    if (normalized.endsWith(candidate)) return starts[normalized.length - candidate.length];
  }
  return -1;
}

function originalTextOffset(input, start, offset) {
  // The match was measured with one extra newline at each host message boundary.
  let originalOffset = offset;
  for (let index = start; index < input.length && offset > input[index].content.length; index++) {
    offset -= input[index].content.length + 1;
    originalOffset--;
  }
  return originalOffset;
}

function consumePrefixText(input, content, messages) {
  if (!messages.length || (content && typeof content !== 'string')) return false;
  const parts = prefixMessageParts(messages);
  if (!parts) return false;
  const expected = parts.join('');
  if (!expected.trim()) return !content?.trim();

  const candidates = [...new Set([expected, parts.join(' ')].map(text => collapseWhitespace(text).normalized))];
  let start = input.length;
  let actual = content || '';
  let spaced = actual;
  let match = matchPrefixSuffix(actual, expected, candidates);
  // A continued reply can contain earlier commentary, and the host may split its text across turns.
  while (match < 0 && input[start - 1]?.role === 'assistant' && typeof input[start - 1].content === 'string' &&
      !isUnpairedToolHistory(input[start - 1])) {
    const previous = input[--start].content;
    actual = previous + actual;
    spaced = spaced ? `${previous}\n${spaced}` : previous;
    match = matchPrefixSuffix(actual, expected, candidates);
    if (match < 0) {
      const spacedMatch = matchPrefixSuffix(spaced, expected, candidates);
      if (spacedMatch >= 0) match = originalTextOffset(input, start, spacedMatch);
    }
  }
  if (match < 0) return false;
  input.length = start;
  const earlier = actual.slice(0, match);
  if (earlier) input.push({ role: 'assistant', content: earlier });
  return true;
}

function replayPrefix(input, content, prefix) {
  if (consumePrefixText(input, content, prefix.filter(item => item.type === 'message'))) {
    input.push(...prefix);
    return;
  }
  if (content) input.push({ role: 'assistant', content: inputContent(content) });
  input.push(...prefix.filter(item => item.type !== 'message'));
}

function consumeMergedPrefix(input, content, signatures) {
  // The host presents the visible text for a generation before its batch of tool calls.
  // Match the entire signed text before replaying commentary at each original call boundary.
  if (signatures.length < 2 || signatures.some(metadata => !metadata)) return false;
  if (!signatures.slice(1).some(({ prefix }) => prefix.some(item => item.type === 'message'))) return false;
  const messages = signatures.flatMap(({ prefix }) => prefix.filter(item => item.type === 'message'));
  return consumePrefixText(input, content, messages);
}

function inputFor(messages) {
  const originalCallIds = new Map();
  const input = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: originalCallIds.get(message.tool_call_id) || message.tool_call_id,
        output: message.content,
      });
      originalCallIds.delete(message.tool_call_id);
      continue;
    }
    if (message.role !== 'assistant' || isUnpairedToolHistory(message)) {
      // Preserve the identity of tool history notes so replay cannot consume them as commentary.
      message.content = inputContent(message.content);
      input.push(message);
      continue;
    }
    let content = message.content;
    const calls = message.tool_calls || [];
    const metadataByCall = calls.map(signatureForCall);
    const merged = consumeMergedPrefix(input, content, metadataByCall);
    for (const [index, call] of calls.entries()) {
      const metadata = metadataByCall[index];
      if (metadata) {
        if (merged) input.push(...metadata.prefix);
        else replayPrefix(input, content, metadata.prefix);
        input.push(metadata.call);
        originalCallIds.set(call.id, metadata.call.call_id);
      } else {
        if (content) input.push({ role: 'assistant', content: inputContent(content) });
        input.push({
          type: 'function_call', call_id: call.id,
          name: call.function.name, arguments: call.function.arguments,
        });
      }
      content = null;
    }
    if (content) input.push({ role: 'assistant', content: inputContent(content) });
  }
  return input;
}

// Builds the tool fields. With `allowedTools`, `request.tools` is the stable list for the
// prompt cache and only the named tools may be called, as OpenAI recommends for caching.
function toolFields(request, allowedTools) {
  const calling = request.toolConfig?.functionCallingConfig;
  if (calling?.mode && !['AUTO', 'ANY', 'NONE'].includes(calling.mode)) {
    throw new Error(`Unsupported tool calling mode: ${calling.mode}`);
  }
  const tools = toolsFor(request).map(({ function: fn }) => ({ type: 'function', ...fn, strict: false }));
  let callable = allowedTools ?? tools.map(tool => tool.name);
  if (calling?.allowedFunctionNames?.length) {
    callable = callable.filter(name => calling.allowedFunctionNames.includes(name));
    if (!callable.length) throw new Error('No requested tool is available for this model');
  }
  if (!tools.length) return {};
  if (calling?.mode === 'NONE' || !callable.length) {
    if (calling?.mode === 'ANY') throw new Error('No requested tool is available for this model');
    return { tools, tool_choice: 'none' };
  }
  const mode = calling?.mode === 'ANY' ? 'required' : 'auto';
  if (callable.length === tools.length) return mode === 'required' ? { tools, tool_choice: mode } : { tools };
  return {
    tools,
    tool_choice: {
      type: 'allowed_tools', mode, tools: callable.map(name => ({ type: 'function', name })),
    },
  };
}

// `cache` carries the prompt-cache key, callable tools for a stable tool superset,
// and checkpointed instruction updates to insert at history boundaries.
function requestFor(connection, request, effort, cache = {}, serviceTier) {
  if (!connection?.model) throw new Error('A model name is required');
  if (request.generationConfig?.responseMimeType &&
      request.generationConfig.responseMimeType !== 'text/plain') {
    throw new Error('The selected provider does not support this response format');
  }
  // Other providers may not accept developer messages after the history.
  const updateRole = isCompatible(connection) ? 'user' : 'developer';
  const isSiwc = connection.authType === 'siwc';
  const messages = messagesFor(request, cache.historyUpdates, updateRole, { ignorePlainThoughts: true });
  const input = inputFor(messages);
  const tools = toolFields(request, cache.allowedTools);
  const singleToolCall = Boolean(tools.tools) && tools.tool_choice !== 'none' && latestToolBatchUnpaired(messages);
  if (isSiwc) return subscriptionRequest(connection, input, effort, tools, cache.key, serviceTier, singleToolCall);
  const payload = {
    model: connection.model,
    input,
    store: false,
    stream: true,
  };
  if (singleToolCall && !isCompatible(connection)) payload.parallel_tool_calls = false;
  const tier = requestServiceTier(connection, serviceTier);
  if (tier) payload.service_tier = tier;
  // Compatible gateways may reject OpenAI's optional request fields. OpenAI/Codex models on
  // third-party Responses relays still receive `prompt_cache_key` for sticky caching; any
  // encrypted reasoning they return is still replayed with the corresponding tool call.
  if (!isCompatible(connection)) {
    payload.include = ['reasoning.encrypted_content'];
    if (cache.key) payload.prompt_cache_key = cache.key;
  } else if (cache.key && isOpenAIModel(connection.model)) {
    payload.prompt_cache_key = cache.key;
  } else if (cache.session && isOpencodeUrl(connection.baseUrl)) {
    payload.prompt_cache_key = cache.session;
  }
  if (effort) payload.reasoning = { effort };
  if (request.generationConfig?.maxOutputTokens != null) {
    payload.max_output_tokens = request.generationConfig.maxOutputTokens;
  }
  return { ...payload, ...tools };
}

// The ChatGPT subscription endpoint rejects system-role items, an output-token limit and
// `prompt_cache_options` (tested 2026-11-26); reasoning replay applies only when tools are
// sent. The system prompt goes in a leading developer message: from GPT-6.2 on, top-level
// `instructions` follow the input and are never cached.
function subscriptionRequest(connection, input, effort, tools, cacheKey, serviceTier, singleToolCall) {
  if (input[0]?.role === 'system') input[0] = { ...input[0], role: 'developer' };
  const payload = { model: connection.model, input, store: false, stream: true };
  const tier = requestServiceTier(connection, serviceTier);
  if (tier) payload.service_tier = tier;
  if (effort) payload.reasoning = { effort };
  if (cacheKey) payload.prompt_cache_key = cacheKey;
  if (tools.tools) {
    if (singleToolCall) payload.parallel_tool_calls = false;
    payload.include = ['reasoning.encrypted_content'];
  }
  return { ...payload, ...tools };
}

// Also returns subscription service-tier and cache-write metadata outside the Gemini stream.
async function generateResponses({
  connection, request, signal, onChunk, onPost, onTransportFailure, onResponseHeaders, onUsage, onPhase, reasoningEffort, serviceTier, cache,
  canRetryStream, streamRetries, streamRetryDelay,
}) {
  const isSiwc = connection?.authType === 'siwc';
  const openai = !isCompatible(connection);
  const url = (isSiwc ? SIWC_RESOURCE_URL : normalizeBaseUrl(connection?.baseUrl)) + '/responses';
  const payload = requestFor(connection, request, reasoningEffort, cache, serviceTier);
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...clientHeaders(connection, generationSession(connection, cache?.session)),
  };
  if (connection.apiKey) headers.authorization = `Bearer ${connection.apiKey}`;
  const formatError = isSiwc ? (body, status) => formatSiwcError(body, status, serviceTier) : undefined;
  const outcome = await requestProviderStream(url, {
    method: 'POST', headers, body: JSON.stringify(payload), signal, redirect: 'error',
  }, {
    apiKey: connection.apiKey, formatError, avoidReplay: isSiwc, onPost, onTransportFailure, onResponseHeaders,
    onChunk, canRetryStream, streamRetries, streamRetryDelay,
  }, (response, emitChunk, providerIdle) => readResponses(response, emitChunk, {
    openai, formatError, apiKey: connection.apiKey, signal, onUsage, onPhase, fallbackModel: connection.model,
    subscription: isSiwc, providerIdle,
    callableTools: payload.tool_choice === 'none' ? undefined : payload.tool_choice?.tools ?? payload.tools,
  }));
  return isSiwc && payload.parallel_tool_calls === false ? { ...outcome, singleToolCall: true } : outcome;
}

module.exports = { generateResponses, requestFor };
