'use strict';

const { createHash } = require('node:crypto');
const {
  normalizeBaseUrl, messagesFor, toolsFor, requestProviderStream, clientHeaders, generationSession,
  latestToolBatchUnpaired, toolCallSignature, isUnpairedToolHistory, parseDataImageUrl, isPlainObject,
} = require('./provider-wire.cjs');
const { orderedJsonValue } = require('./canonical-json.cjs');
const { isClaudeAdaptiveModel } = require('./reasoning.cjs');
const { readAnthropic, anthropicSignatureFrom } = require('./anthropic-output.cjs');

const ANTHROPIC_VERSION = '2023-06-01';
const CACHE_CONTROL = Object.freeze({ type: 'ephemeral' });
const TOOL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const BUDGET_TOKENS = Object.freeze({
  minimal: 1024, low: 4096, medium: 10240, high: 24576, xhigh: 32768, max: 49152,
});

function anthropicBaseUrl(baseUrl) {
  const normalized = normalizeBaseUrl(baseUrl);
  const { pathname } = new URL(normalized);
  return /\/v1$/i.test(pathname) ? normalized : `${normalized}/v1`;
}

function normalizedModel(model) {
  return String(model || '').toLowerCase().split('/').pop();
}

function defaultMaxTokens(model) {
  const name = normalizedModel(model);
  if (/^claude-3[-.]5(?:[-.]|$)/.test(name)) return 8192;
  if (/^claude-3(?:[-.]0)?-(?:opus|sonnet|haiku)(?:[-.]|$)/.test(name)) return 4096;
  return 16384;
}

function isClaude46(model) {
  const name = normalizedModel(model);
  return /^claude-(?:opus|sonnet|haiku)-4[.-]6(?:[-.]|$)/.test(name) ||
    /^claude-4[.-]6[.-](?:opus|sonnet|haiku)(?:[-.]|$)/.test(name);
}

function sanitizeToolId(id) {
  const raw = typeof id === 'string' ? id : '';
  if (TOOL_ID_PATTERN.test(raw)) return raw;
  return 'toolu_' + createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

function clonePrefix(prefix) {
  return prefix.map(item => ({ ...item }));
}

function contentBlocksForAssistant(message, callIds) {
  const blocks = [];
  const calls = message.tool_calls || [];
  if (isUnpairedToolHistory(message)) {
    if (typeof message.content === 'string' && message.content.length) {
      blocks.push({ type: 'text', text: message.content });
    }
    return blocks;
  }
  const firstPrefix = calls.length ? anthropicSignatureFrom(toolCallSignature(calls[0]))?.prefix : undefined;
  if (firstPrefix?.length) blocks.push(...clonePrefix(firstPrefix));
  if (typeof message.content === 'string' && message.content.length > 0) {
    blocks.push({ type: 'text', text: message.content });
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part?.type === 'text' && typeof part.text === 'string' && part.text.length) {
        blocks.push({ type: 'text', text: part.text });
      }
    }
  }
  for (const [index, call] of calls.entries()) {
    const meta = anthropicSignatureFrom(toolCallSignature(call));
    if (index > 0 && meta?.prefix?.length) {
      blocks.push(...clonePrefix(meta.prefix));
    }
    const toolUseId = sanitizeToolId(meta?.callId || call.id);
    callIds.set(call.id, toolUseId);
    if (!call.function?.name) throw new Error('A tool call in the conversation has no name');
    let input;
    try {
      input = JSON.parse(call.function.arguments || '{}');
    } catch {
      input = {};
    }
    blocks.push({
      type: 'tool_use', id: toolUseId, name: call.function.name,
      input: isPlainObject(input) ? input : {},
    });
  }
  return blocks;
}

function userContentBlocks(content) {
  if (typeof content === 'string') return content.length ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string' && part.text.length) {
      blocks.push({ type: 'text', text: part.text });
    } else if (part?.type === 'image_url') {
      const parsed = parseDataImageUrl(part.image_url?.url);
      if (!parsed) throw new Error('The selected provider does not support this message attachment');
      blocks.push({ type: 'image', source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data } });
    }
  }
  return blocks;
}

function convertMessages(rawMessages) {
  let system;
  const messages = [];
  const callIds = new Map();
  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = messages.at(-1);
    if (last && last.role === role) last.content.push(...blocks);
    else messages.push({ role, content: [...blocks] });
  };
  for (const message of rawMessages) {
    if (message.role === 'system') {
      if (typeof message.content === 'string' && message.content.length) {
        system = [{ type: 'text', text: message.content }];
      }
      continue;
    }
    if (message.role === 'assistant') {
      push('assistant', contentBlocksForAssistant(message, callIds));
    } else if (message.role === 'tool') {
      const toolUseId = callIds.get(message.tool_call_id) ?? sanitizeToolId(message.tool_call_id);
      const block = { type: 'tool_result', tool_use_id: toolUseId };
      if (typeof message.content === 'string' && message.content.length) block.content = message.content;
      push('user', [block]);
    } else {
      push('user', userContentBlocks(message.content));
    }
  }
  return { system, messages };
}

function addRollingCacheControl(payload) {
  if (payload.tools?.length) payload.tools.at(-1).cache_control = CACHE_CONTROL;
  if (payload.system?.length) payload.system.at(-1).cache_control = CACHE_CONTROL;
  let userTurns = 0;
  for (let index = payload.messages.length - 1; index >= 0 && userTurns < 2; index--) {
    const message = payload.messages[index];
    if (message.role !== 'user') continue;
    userTurns++;
    for (let blockIndex = message.content.length - 1; blockIndex >= 0; blockIndex--) {
      const block = message.content[blockIndex];
      if (block.type === 'thinking' || block.type === 'redacted_thinking') continue;
      block.cache_control = CACHE_CONTROL;
      break;
    }
  }
}

function requestFor(connection, request, reasoningEffort, cache = {}) {
  if (!connection?.model) throw new Error('A model name is required');
  const config = request.generationConfig || {};
  if (config.responseMimeType && config.responseMimeType !== 'text/plain') {
    throw new Error('The selected provider does not support this response format');
  }
  const rawMessages = messagesFor(request, cache.historyUpdates, 'user', { ignorePlainThoughts: true });
  const { system, messages } = convertMessages(rawMessages);

  let tools = toolsFor(request);
  const calling = request.toolConfig?.functionCallingConfig;
  if (calling?.mode && !['AUTO', 'ANY', 'NONE'].includes(calling.mode)) {
    throw new Error(`Unsupported tool calling mode: ${calling.mode}`);
  }
  if (calling?.mode !== 'NONE' && calling?.allowedFunctionNames?.length) {
    const allowed = new Set(calling.allowedFunctionNames);
    tools = tools.filter(tool => allowed.has(tool.function.name));
    if (!tools.length) throw new Error('No requested tool is available for this model');
  }

  const payload = {
    model: connection.model,
    max_tokens: config.maxOutputTokens ?? defaultMaxTokens(connection.model),
    messages,
    stream: true,
  };
  if (system?.length) payload.system = system;

  if (tools.length) {
    payload.tools = tools.map(({ function: fn }) => ({
      name: fn.name,
      ...(fn.description ? { description: fn.description } : {}),
      input_schema: isPlainObject(fn.parameters)
        ? (fn.parameters.type ? fn.parameters : orderedJsonValue({ type: 'object', ...fn.parameters }))
        : { type: 'object' },
    }));
    const singleToolCall = latestToolBatchUnpaired(rawMessages);
    if (calling?.mode === 'NONE') {
      payload.tool_choice = { type: 'none' };
    } else if (calling?.mode === 'ANY') {
      payload.tool_choice = { type: 'any', ...(singleToolCall ? { disable_parallel_tool_use: true } : {}) };
    } else if (singleToolCall) {
      payload.tool_choice = { type: 'auto', disable_parallel_tool_use: true };
    }
  }

  if (reasoningEffort !== undefined && reasoningEffort !== 'none' && calling?.mode !== 'ANY') {
    if (isClaudeAdaptiveModel(connection.model)) {
      payload.thinking = { type: 'adaptive', display: 'summarized' };
      let effort = reasoningEffort === 'minimal' ? 'low' : reasoningEffort;
      if (effort === 'xhigh' && isClaude46(connection.model)) effort = 'high';
      payload.output_config = { effort };
    } else {
      const budget = BUDGET_TOKENS[reasoningEffort] ?? BUDGET_TOKENS.low;
      if (config.maxOutputTokens == null && payload.max_tokens <= budget) {
        payload.max_tokens = budget + 8192;
      }
      if (payload.max_tokens > 1024) {
        payload.thinking = {
          type: 'enabled',
          budget_tokens: Math.max(1024, Math.min(budget, payload.max_tokens - 1024)),
        };
      }
    }
  }

  if (!payload.thinking) {
    if (config.temperature != null) payload.temperature = config.temperature;
    else if (config.topP != null) payload.top_p = config.topP;
  }
  if (config.stopSequences?.length) payload.stop_sequences = config.stopSequences;

  addRollingCacheControl(payload);
  return payload;
}

async function generateAnthropic({
  connection, request, signal, onChunk, onPost, onTransportFailure, onResponseHeaders, onUsage, onPhase,
  reasoningEffort, cache, canRetryStream, streamRetries, streamRetryDelay,
}) {
  const url = `${anthropicBaseUrl(connection?.baseUrl)}/messages`;
  const payload = requestFor(connection, request, reasoningEffort, cache);
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'anthropic-version': ANTHROPIC_VERSION,
    ...clientHeaders(connection, generationSession(connection, cache?.session)),
  };
  if (connection.apiKey) headers['x-api-key'] = connection.apiKey;
  return requestProviderStream(url, {
    method: 'POST', headers, body: JSON.stringify(payload), signal, redirect: 'error',
  }, {
    apiKey: connection.apiKey, onPost, onTransportFailure, onResponseHeaders,
    onChunk, canRetryStream, streamRetries, streamRetryDelay,
  }, (response, emitChunk, providerIdle) => readAnthropic(response, emitChunk, {
    onUsage, apiKey: connection.apiKey, onPhase, fallbackModel: connection.model, signal, providerIdle,
  }));
}

module.exports = { ANTHROPIC_VERSION, anthropicBaseUrl, requestFor, generateAnthropic };
