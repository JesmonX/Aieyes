'use strict';

const { randomUUID } = require('node:crypto');
const { usageTracker } = require('./provider-usage.cjs');
const { responseFrames, responseChunk, responseMetadataTracker, isPlainObject } = require('./provider-wire.cjs');
const {
  emptyModelOutputError, isTransientStreamProviderError, withProviderDetails, ModelProviderError,
} = require('./model-provider-error.cjs');

const SIGNATURE_PREFIX = 'agy-anthropic-thinking-v1:';
const TRANSIENT_ANTHROPIC_ERRORS = new Set(['overloaded_error', 'api_error']);

function validPrefix(prefix) {
  if (!Array.isArray(prefix)) return false;
  return prefix.every(item => {
    if (!isPlainObject(item)) return false;
    if (item.type === 'thinking') {
      return typeof item.thinking === 'string' && typeof item.signature === 'string' && item.signature.length > 0;
    }
    if (item.type === 'redacted_thinking') {
      return typeof item.data === 'string' && item.data.length > 0;
    }
    return false;
  });
}

function anthropicSignatureFor(prefix, callId) {
  if (!validPrefix(prefix)) throw new Error('The model returned an incomplete thinking block');
  const payload = { prefix, ...(callId ? { callId } : {}) };
  return Buffer.from(SIGNATURE_PREFIX + JSON.stringify(payload)).toString('base64');
}

function anthropicSignatureFrom(signature) {
  if (!signature) return undefined;
  let decoded;
  try {
    decoded = Buffer.from(signature, 'base64').toString();
  } catch {
    return undefined;
  }
  if (!decoded.startsWith(SIGNATURE_PREFIX)) return undefined;
  let metadata;
  try {
    metadata = JSON.parse(decoded.slice(SIGNATURE_PREFIX.length));
  } catch {
    throw new Error('The conversation contains invalid encrypted reasoning');
  }
  if (!isPlainObject(metadata) || !validPrefix(metadata.prefix) ||
      (metadata.callId !== undefined && typeof metadata.callId !== 'string')) {
    throw new Error('The conversation contains invalid encrypted reasoning');
  }
  return metadata;
}

function finishReasonFor(reason) {
  if (reason == null || reason === 'end_turn' || reason === 'stop_sequence' ||
      reason === 'tool_use' || reason === 'pause_turn') return 'STOP';
  if (reason === 'max_tokens' || reason === 'model_context_window_exceeded') return 'MAX_TOKENS';
  if (reason === 'refusal') return 'SAFETY';
  throw new Error(`Unsupported model finish reason: ${reason}`);
}

function finalizeCalls(calls) {
  const parts = [];
  for (const call of calls) {
    if (!call.name) throw new Error('The model returned a tool call without a name');
    const args = parseToolInput(call.rawJson, call.input, call.name);
    const part = { functionCall: { id: call.id || `call_${randomUUID()}`, name: call.name, args } };
    if (call.prefix.length) part.thoughtSignature = anthropicSignatureFor(call.prefix, part.functionCall.id);
    parts.push(part);
  }
  return parts;
}

function parseToolInput(rawJson, initialInput, name) {
  if (rawJson.trim()) {
    let args;
    try {
      args = JSON.parse(rawJson);
    } catch {
      throw new Error(`The model returned invalid JSON arguments for tool ${name || 'unknown'}`);
    }
    if (!isPlainObject(args)) throw new Error(`The model returned non-object arguments for tool ${name || 'unknown'}`);
    return args;
  }
  if (initialInput === undefined) return {};
  if (!isPlainObject(initialInput)) throw new Error(`The model returned non-object arguments for tool ${name || 'unknown'}`);
  return initialInput;
}

function errorIsTransient(event, problem) {
  const type = problem?.type ?? event?.type;
  return TRANSIENT_ANTHROPIC_ERRORS.has(type) ||
    isTransientStreamProviderError(event) || isTransientStreamProviderError(problem);
}

function createBlockState(index, contentBlock) {
  const base = { index, type: contentBlock?.type, started: true };
  switch (contentBlock?.type) {
    case 'text': return { ...base, text: contentBlock.text || '' };
    case 'thinking': return { ...base, thinking: contentBlock.thinking || '', signature: contentBlock.signature || '' };
    case 'redacted_thinking': return { ...base, data: contentBlock.data || '' };
    case 'tool_use': return {
      ...base, id: contentBlock.id || '', name: contentBlock.name || '',
      input: contentBlock.input, inputJson: '', prefix: [],
    };
    default: return { ...base, raw: contentBlock };
  }
}

async function readAnthropic(response, onChunk, { onUsage, apiKey, onPhase, fallbackModel, signal, providerIdle }) {
  const observeUsage = usageTracker(onUsage);
  const meta = responseMetadataTracker(fallbackModel);
  const emit = chunk => onChunk(meta.attach(chunk));
  const blocks = new Map();
  const calls = [];
  let pendingPrefix = [];
  let stopReason;
  let usage;
  let format;
  let finished = false;
  let hasText = false;
  let hasFinish = false;
  let sawDone = false;
  let problem;
  let messageDone = false;

  function appendPrefix(block) {
    if (block.type === 'thinking') {
      if (block.signature) pendingPrefix.push({ type: 'thinking', thinking: block.thinking, signature: block.signature });
    } else if (block.type === 'redacted_thinking') {
      if (block.data) pendingPrefix.push({ type: 'redacted_thinking', data: block.data });
    }
  }

  async function finishStream() {
    if (finished) return;
    if (hasFinish) throw new Error('The model returned multiple finish events');
    hasFinish = true;
    const finishReason = finishReasonFor(stopReason);
    if (finishReason === 'STOP' && stopReason === 'tool_use' && !calls.length) {
      throw new Error('The model reported tool use without returning any');
    }
    const parts = finishReason === 'STOP' ? finalizeCalls(calls) : [];
    if (finishReason === 'STOP' && !hasText && !parts.length) throw emptyModelOutputError();
    const terminalChunk = responseChunk(parts, finishReason);
    if (usage) terminalChunk.usageMetadata = usage.metadata;
    await emit(terminalChunk);
    finished = true;
  }

  async function handleJsonMessage(event, type) {
    messageDone = true;
    if (type !== 'message') {
      throw new Error('The model provider returned an unsupported JSON response');
    }
    meta.observe(event);
    usage = observeUsage(event.usage) ?? usage;
    providerIdle?.progress();
    if (!Array.isArray(event.content)) {
      throw new Error('The model provider returned a response without valid content');
    }
    for (const block of event.content) {
      if (!isPlainObject(block)) continue;
      if (block.type === 'text' && typeof block.text === 'string') {
        if (block.text) {
          onPhase?.({ phase: 'streaming' });
          if (block.text.trim()) hasText = true;
          await emit(responseChunk([{ text: block.text }]));
        }
      } else if (block.type === 'thinking') {
        if (block.thinking) {
          onPhase?.({ phase: 'thinking' });
          await emit(responseChunk([{ text: block.thinking, thought: true }]));
        }
        appendPrefix({ type: 'thinking', thinking: block.thinking || '', signature: block.signature || '' });
      } else if (block.type === 'redacted_thinking') {
        appendPrefix({ type: 'redacted_thinking', data: block.data || '' });
      } else if (block.type === 'tool_use') {
        if (!block.name) throw new Error('The model returned a tool call without a name');
        calls.push({
          name: block.name, id: block.id || '',
          rawJson: '', input: block.input, prefix: pendingPrefix,
        });
        pendingPrefix = [];
      }
    }
    stopReason = event.stop_reason;
    await finishStream();
    return { cacheWriteTokens: usage?.cacheWriteTokens };
  }

  try {
    for await (const frame of responseFrames(response, { signal, providerIdle })) {
      format = frame.format;
      if (format === 'SSE' && frame.data === '[DONE]') {
        sawDone = true;
        break;
      }
      let event;
      try {
        event = JSON.parse(frame.data);
      } catch {
        throw new Error(format === 'JSON' ? 'The model provider returned invalid JSON' : 'The model provider returned invalid stream data');
      }
      if (!isPlainObject(event)) throw new Error('The model provider returned invalid stream data');
      const type = event.type ?? frame.event;
      if (type === 'error' || event.error) {
        problem = event;
        const error = new Error('The model provider reported a stream error');
        if (format === 'SSE' && errorIsTransient(event, event.error)) error.transientStream = true;
        throw error;
      }
      if (format === 'JSON') return await handleJsonMessage(event, type);

      if (type === 'ping') continue;
      if (type === 'message_start') {
        const message = event.message;
        meta.observe(message);
        usage = observeUsage(message?.usage) ?? usage;
        providerIdle?.progress();
        continue;
      }
      if (type === 'content_block_start') {
        const block = createBlockState(event.index, event.content_block);
        blocks.set(event.index, block);
        providerIdle?.progress();
        if (block.type === 'tool_use') {
          block.prefix = pendingPrefix;
          pendingPrefix = [];
          onPhase?.({ phase: 'tool-args', toolName: block.name });
        } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
          onPhase?.({ phase: 'thinking' });
          if (block.thinking) await emit(responseChunk([{ text: block.thinking, thought: true }]));
        } else if (block.type === 'text') {
          if (block.text) {
            onPhase?.({ phase: 'streaming' });
            if (block.text.trim()) hasText = true;
            await emit(responseChunk([{ text: block.text }]));
          }
        }
        continue;
      }
      if (type === 'content_block_delta') {
        const block = blocks.get(event.index);
        const delta = event.delta;
        if (!block || !isPlainObject(delta)) continue;
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          if (delta.text) {
            providerIdle?.progress();
            onPhase?.({ phase: 'streaming' });
            if (delta.text.trim()) hasText = true;
            await emit(responseChunk([{ text: delta.text }]));
          }
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          if (delta.thinking) {
            providerIdle?.progress();
            block.thinking += delta.thinking;
            onPhase?.({ phase: 'thinking' });
            await emit(responseChunk([{ text: delta.thinking, thought: true }]));
          }
        } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
          if (delta.signature) {
            providerIdle?.progress();
            block.signature += delta.signature;
          }
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          if (delta.partial_json) {
            providerIdle?.progress();
            block.inputJson += delta.partial_json;
          }
        }
        continue;
      }
      if (type === 'content_block_stop') {
        const block = blocks.get(event.index);
        if (!block) continue;
        providerIdle?.progress();
        if (block.type === 'thinking' || block.type === 'redacted_thinking') {
          appendPrefix(block);
        } else if (block.type === 'tool_use') {
          if (!block.name) throw new Error('The model returned a tool call without a name');
          calls.push({
            name: block.name, id: block.id,
            rawJson: block.inputJson, input: block.input, prefix: block.prefix,
          });
        }
        blocks.delete(event.index);
        continue;
      }
      if (type === 'message_delta') {
        if (event.delta?.stop_reason !== undefined) {
          stopReason = event.delta.stop_reason;
          providerIdle?.progress();
        }
        const report = observeUsage(event.usage);
        if (report) {
          usage = report;
          if (report.advanced) providerIdle?.progress();
        }
        continue;
      }
      if (type === 'message_stop') {
        messageDone = true;
        providerIdle?.progress();
        await finishStream();
        return { cacheWriteTokens: usage?.cacheWriteTokens };
      }
    }
    signal?.throwIfAborted();
    if (!finished && !messageDone) {
      const error = new Error('The model stream ended before a finish event');
      if (!sawDone && (!format || format === 'SSE')) error.transientStream = true;
      throw withProviderDetails(error, response, problem, apiKey);
    }
    if (!finished) await finishStream();
  } catch (error) {
    signal?.throwIfAborted();
    if (signal?.aborted || !format || error instanceof ModelProviderError) throw error;
    const details = [`format=${format}`];
    throw withProviderDetails(error, response, problem, apiKey, details);
  }
  return { cacheWriteTokens: usage?.cacheWriteTokens };
}

module.exports = { readAnthropic, anthropicSignatureFor, anthropicSignatureFrom, finishReasonFor };
