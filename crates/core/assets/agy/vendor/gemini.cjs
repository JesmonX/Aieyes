'use strict';

const {
  normalizeBaseUrl, messagesFor, clientHeaders, generationSession, toolCallSignature,
  toolResultRecord, isUnpairedToolHistory, parseDataImageUrl, isPlainObject, requestProviderStream,
} = require('./provider-wire.cjs');
const { needsGeminiThoughtSignature, usesGeminiThinkingBudget } = require('./reasoning.cjs');
const { readGemini, geminiSignatureFrom } = require('./gemini-output.cjs');
const { PLACEHOLDER_SIGNATURE } = require('./native-signatures.cjs');
const { orderedJsonValue } = require('./canonical-json.cjs');

const GEMINI_THINKING_BUDGETS = Object.freeze({
  minimal: 1024, low: 4096, medium: 10240, high: 24576, xhigh: 32768, max: 32768,
});

function geminiBaseUrl(baseUrl) {
  const normalized = normalizeBaseUrl(baseUrl);
  const { pathname } = new URL(normalized);
  return /\/(?:v1|v1beta|v1alpha)$/i.test(pathname) ? normalized : `${normalized}/v1beta`;
}

function geminiModelPath(model) {
  if (typeof model !== 'string' || !model.trim()) throw new Error('A model name is required');
  const stripped = model.trim().replace(/^models\//, '');
  const segments = stripped.split('/');
  if (!segments.length || segments.some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error('Invalid model name');
  }
  return segments.map(encodeURIComponent).join('/');
}

function normalizedModelName(model) {
  return String(model || '').toLowerCase().split('/').pop().replace(/^models\//, '');
}

function isGeminiFlash(model) {
  return /^gemini-.*flash/i.test(normalizedModelName(model));
}

function supportsGeminiMinimal(model) {
  return /^gemini-(?:.*flash|(?:4-)?helium(?:-|$))/i.test(normalizedModelName(model));
}

function thinkingConfigFor(model, effort) {
  if (effort === 'none') {
    if (usesGeminiThinkingBudget(model) && !/pro/i.test(model)) {
      return { thinkingBudget: 0 };
    }
    return undefined;
  }
  if (effort === undefined) return undefined;
  if (usesGeminiThinkingBudget(model)) {
    const cap = isGeminiFlash(model) ? 24576 : 32768;
    return {
      thinkingBudget: Math.min(GEMINI_THINKING_BUDGETS[effort] ?? GEMINI_THINKING_BUDGETS.low, cap),
      includeThoughts: true,
    };
  }
  const base = normalizedModelName(model);
  let level;
  if (effort === 'minimal') level = supportsGeminiMinimal(model) ? 'MINIMAL' : 'LOW';
  else if (effort === 'low') level = 'LOW';
  else if (effort === 'medium') level = /^gemini-3(?:\.0)?-pro(?:[-.]|$)/.test(base) ? 'HIGH' : 'MEDIUM';
  else if (effort === 'high') level = 'HIGH';
  else {
    const highOnly = /^gemini-3(?:[.-]|$)/.test(base) || /^gemini-4-(carbon|argon)/.test(base);
    level = highOnly ? 'HIGH' : 'XHIGH';
  }
  return { thinkingLevel: level, includeThoughts: true };
}

function convertUserParts(parts) {
  const result = [];
  if (!Array.isArray(parts)) return result;
  for (const part of parts) {
    if (part?.type === 'text' && typeof part.text === 'string' && part.text.length) {
      result.push({ text: part.text });
    } else if (part?.type === 'image_url') {
      const decoded = parseDataImageUrl(part.image_url?.url);
      if (!decoded) throw new Error('The selected provider does not support this message attachment');
      result.push({ inlineData: { mimeType: decoded.mimeType, data: decoded.data } });
    }
  }
  return result;
}

function closedToolResponse(response) {
  if (isPlainObject(response)) return orderedJsonValue(response);
  return { result: orderedJsonValue(response ?? '') };
}

function parseObjectArgs(argumentsValue) {
  if (argumentsValue && typeof argumentsValue === 'object' && !Array.isArray(argumentsValue) && isPlainObject(argumentsValue)) {
    return argumentsValue;
  }
  try {
    const parsed = JSON.parse(argumentsValue || '{}');
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function* orderedToolResults(messages) {
  // Gemini has no call IDs, so its parallel results rely on call order.
  let index = 0;
  while (index < messages.length) {
    const message = messages[index++];
    yield message;
    if (message.role !== 'assistant' || !(message.tool_calls?.length > 1) || messages[index]?.role !== 'tool') continue;
    const batch = [];
    while (messages[index]?.role === 'tool') batch.push(messages[index++]);
    const positions = new Map(message.tool_calls.map((call, i) => [call.id, i]));
    yield* batch.sort((left, right) => positions.get(left.tool_call_id) - positions.get(right.tool_call_id));
  }
}

function toGeminiContents(rawMessages, connection) {
  let systemInstruction;
  const contents = [];
  const toolNames = new Map();
  const push = (role, parts) => {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  };
  for (const message of orderedToolResults(rawMessages)) {
    if (message.role === 'system') {
      if (typeof message.content === 'string' && message.content.length) {
        systemInstruction = { parts: [{ text: message.content }] };
      }
      continue;
    }
    if (message.role === 'tool') {
      const recorded = toolResultRecord(message);
      let name = recorded?.name;
      let response = recorded?.response;
      if (!name) {
        const key = message.tool_call_id;
        if (key && toolNames.has(key)) name = toolNames.get(key);
      }
      if (!name) throw new Error('A tool result in the conversation has no matching tool name');
      if (response === undefined) {
        try { response = JSON.parse(message.content); } catch { response = message.content; }
      }
      push('user', [{ functionResponse: { name, response: closedToolResponse(response) } }]);
      continue;
    }
    if (message.role === 'assistant') {
      if (isUnpairedToolHistory(message)) {
        if (typeof message.content === 'string' && message.content.length) push('model', [{ text: message.content }]);
        continue;
      }
      const calls = message.tool_calls || [];
      const textParts = [];
      if (typeof message.content === 'string' && message.content.length) {
        textParts.push({ text: message.content });
      } else if (Array.isArray(message.content)) {
        textParts.push(...convertUserParts(message.content));
      }
      const callParts = [];
      for (const call of calls) {
        if (!call.function?.name) throw new Error('A tool call in the conversation has no name');
        if (call.id) toolNames.set(call.id, call.function.name);
        const part = {
          functionCall: { name: call.function.name, args: parseObjectArgs(call.function.arguments) },
        };
        const sig = geminiSignatureFrom(toolCallSignature(call));
        if (sig) part.thoughtSignature = sig;
        callParts.push(part);
      }
      if (callParts.length && !callParts[0].thoughtSignature && needsGeminiThoughtSignature(connection.model)) {
        callParts[0].thoughtSignature = PLACEHOLDER_SIGNATURE;
      }
      push('model', [...textParts, ...callParts]);
      continue;
    }
    push('user', convertUserParts(typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content));
  }
  return { systemInstruction, contents };
}

function isEmptyGeminiObjectSchema(schema) {
  return isPlainObject(schema) &&
    String(schema.type || '').toUpperCase() === 'OBJECT' &&
    (!schema.properties || (isPlainObject(schema.properties) && Object.keys(schema.properties).length === 0));
}

function buildTools(request) {
  const declarations = [];
  for (const group of request.tools || []) {
    if (!Array.isArray(group.functionDeclarations)) {
      throw new Error('The selected provider does not support a requested tool');
    }
    for (const declaration of group.functionDeclarations) {
      if (!declaration.name) throw new Error('A requested tool has no name');
      const entry = { name: declaration.name };
      if (declaration.description) entry.description = declaration.description;
      if (declaration.parametersJsonSchema !== undefined) {
        entry.parametersJsonSchema = orderedJsonValue(declaration.parametersJsonSchema);
      } else if (declaration.parameters !== undefined && !isEmptyGeminiObjectSchema(declaration.parameters)) {
        entry.parameters = orderedJsonValue(declaration.parameters);
      }
      declarations.push(entry);
    }
  }
  const calling = request.toolConfig?.functionCallingConfig;
  const mode = calling?.mode;
  if (mode && !['AUTO', 'ANY', 'NONE'].includes(mode)) {
    throw new Error(`Unsupported tool calling mode: ${mode}`);
  }
  let kept = declarations;
  let toolConfig;
  if (calling?.mode !== 'NONE' && calling?.allowedFunctionNames?.length) {
    const allowed = new Set(calling.allowedFunctionNames);
    if (mode === 'ANY') {
      const names = declarations.filter(item => allowed.has(item.name)).map(item => item.name);
      if (!names.length) throw new Error('No requested tool is available for this model');
      toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: names } };
    } else {
      kept = declarations.filter(item => allowed.has(item.name));
      if (!kept.length) throw new Error('No requested tool is available for this model');
      if (mode) toolConfig = { functionCallingConfig: { mode } };
    }
  } else if (mode) {
    toolConfig = { functionCallingConfig: { mode } };
  }
  return {
    tools: kept.length ? [{ functionDeclarations: kept }] : undefined,
    toolConfig: kept.length ? toolConfig : undefined,
  };
}

function requestFor(connection, request, reasoningEffort, cache = {}) {
  if (!connection?.model) throw new Error('A model name is required');
  const config = request.generationConfig || {};
  if (config.responseMimeType && config.responseMimeType !== 'text/plain') {
    throw new Error('The selected provider does not support this response format');
  }
  const rawMessages = messagesFor(request, cache.historyUpdates, 'user', { ignorePlainThoughts: true });
  const { systemInstruction, contents } = toGeminiContents(rawMessages, connection);
  const payload = { contents };
  if (systemInstruction) payload.systemInstruction = systemInstruction;

  const { tools, toolConfig } = buildTools(request);
  if (tools) payload.tools = tools;
  if (toolConfig) payload.toolConfig = toolConfig;

  const generationConfig = {};
  if (config.temperature != null) generationConfig.temperature = config.temperature;
  if (config.topP != null) generationConfig.topP = config.topP;
  if (config.maxOutputTokens != null) generationConfig.maxOutputTokens = config.maxOutputTokens;
  if (config.stopSequences?.length) generationConfig.stopSequences = config.stopSequences;
  const thinkingConfig = thinkingConfigFor(connection.model, reasoningEffort);
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;
  if (Object.keys(generationConfig).length) payload.generationConfig = generationConfig;
  return payload;
}

async function generateGemini({
  connection, request, signal, onChunk, onPost, onTransportFailure, onResponseHeaders, onUsage, onPhase,
  reasoningEffort, cache, canRetryStream, streamRetries, streamRetryDelay,
}) {
  const url = `${geminiBaseUrl(connection?.baseUrl)}/models/${geminiModelPath(connection.model)}:streamGenerateContent?alt=sse`;
  const payload = requestFor(connection, request, reasoningEffort, cache);
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...clientHeaders(connection, generationSession(connection, cache?.session)),
  };
  if (connection.apiKey) headers['x-goog-api-key'] = connection.apiKey;
  return requestProviderStream(url, {
    method: 'POST', headers, body: JSON.stringify(payload), signal, redirect: 'error',
  }, {
    apiKey: connection.apiKey, onPost, onTransportFailure, onResponseHeaders,
    onChunk, canRetryStream, streamRetries, streamRetryDelay,
  }, (response, emitChunk, providerIdle) => readGemini(response, emitChunk, {
    onUsage, apiKey: connection.apiKey, onPhase, fallbackModel: connection.model, signal, providerIdle,
  }));
}

module.exports = { geminiBaseUrl, geminiModelPath, requestFor, generateGemini };
