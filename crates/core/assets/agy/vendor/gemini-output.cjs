'use strict';

const { randomUUID } = require('node:crypto');
const { usageTracker } = require('./provider-usage.cjs');
const { responseFrames, responseChunk, responseMetadataTracker, isPlainObject } = require('./provider-wire.cjs');
const {
  emptyModelOutputError, isTransientStreamProviderError, withProviderDetails, ModelProviderError,
} = require('./model-provider-error.cjs');
const { isTransientStreamError } = require('./provider-transport.cjs');

const SIGNATURE_PREFIX = 'agy-gemini-thought-v1:';
const TRANSIENT_STATUSES = new Set(['UNAVAILABLE', 'INTERNAL', 'DEADLINE_EXCEEDED']);
const TRANSIENT_CODES = new Set([500, 502, 503, 504]);
const SAFETY_REASONS = new Set([
  'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'MODEL_ARMOR',
]);

function geminiSignatureFor(thoughtSignature) {
  if (typeof thoughtSignature !== 'string' || !thoughtSignature) return undefined;
  return Buffer.from(SIGNATURE_PREFIX + thoughtSignature).toString('base64');
}

function geminiSignatureFrom(signature) {
  if (typeof signature !== 'string' || !signature) return undefined;
  try {
    const decoded = Buffer.from(signature, 'base64').toString();
    if (!decoded.startsWith(SIGNATURE_PREFIX)) return undefined;
    const value = decoded.slice(SIGNATURE_PREFIX.length);
    return value || undefined;
  } catch {
    return undefined;
  }
}

function normalizeGeminiUsage(usageMetadata, output = {}) {
  if (!isPlainObject(usageMetadata)) return undefined;
  // Gemini may update just one cumulative counter in a later frame.
  const hasCandidates = Number.isSafeInteger(usageMetadata.candidatesTokenCount) && usageMetadata.candidatesTokenCount >= 0;
  const hasThoughts = Number.isSafeInteger(usageMetadata.thoughtsTokenCount) && usageMetadata.thoughtsTokenCount >= 0;
  if (hasCandidates) output.candidates = usageMetadata.candidatesTokenCount;
  if (hasThoughts) output.thoughts = usageMetadata.thoughtsTokenCount;
  const outputTokens = hasCandidates || hasThoughts
    ? (output.candidates ?? 0) + (output.thoughts ?? 0)
    : undefined;
  return {
    ...(usageMetadata.promptTokenCount !== undefined && { prompt_tokens: usageMetadata.promptTokenCount }),
    ...(outputTokens !== undefined && { completion_tokens: outputTokens }),
    ...(usageMetadata.totalTokenCount !== undefined && { total_tokens: usageMetadata.totalTokenCount }),
    ...(usageMetadata.cachedContentTokenCount !== undefined && {
      prompt_tokens_details: { cached_tokens: usageMetadata.cachedContentTokenCount },
    }),
    ...(hasThoughts && { completion_tokens_details: { reasoning_tokens: usageMetadata.thoughtsTokenCount } }),
  };
}

function finishReasonFor(reason) {
  if (reason == null || reason === '' || reason === 'FINISH_REASON_UNSPECIFIED') return undefined;
  if (reason === 'STOP') return 'STOP';
  if (reason === 'MAX_TOKENS') return 'MAX_TOKENS';
  if (SAFETY_REASONS.has(reason)) return 'SAFETY';
  if (reason === 'MALFORMED_FUNCTION_CALL' || reason === 'UNEXPECTED_TOOL_CALL') {
    throw new Error(`The model provider failed tool generation: ${reason}`);
  }
  throw new Error(`Unsupported model finish reason: ${reason}`);
}

function eventIsTransient(event, problem) {
  const status = problem?.status ?? event?.error?.status;
  const code = problem?.code ?? event?.error?.code;
  if (TRANSIENT_STATUSES.has(status) || TRANSIENT_CODES.has(Number(code))) return true;
  return isTransientStreamProviderError(event) || isTransientStreamProviderError(problem);
}

function parseToolCall(part) {
  const call = part.functionCall;
  if (!call || typeof call !== 'object' || typeof call.name !== 'string' || !call.name) {
    throw new Error('The model returned a tool call without a name');
  }
  const args = call.args == null ? {} : call.args;
  if (!isPlainObject(args)) throw new Error(`The model returned non-object arguments for tool ${call.name}`);
  const result = { functionCall: { id: call.id || `call_${randomUUID()}`, name: call.name, args } };
  if (typeof part.thoughtSignature === 'string' && part.thoughtSignature) {
    result.thoughtSignature = geminiSignatureFor(part.thoughtSignature);
  }
  return result;
}

function extractChunkParts(candidate, onPhase, providerIdle) {
  const textParts = [];
  const callParts = [];
  const parts = candidate?.content?.parts || [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.functionCall) {
      providerIdle?.progress();
      const callPart = parseToolCall(part);
      onPhase?.({ phase: 'tool-args', toolName: callPart.functionCall.name });
      callParts.push(callPart);
      continue;
    }
    if (typeof part.text !== 'string' || !part.text.length) continue;
    providerIdle?.progress();
    if (part.thought) {
      onPhase?.({ phase: 'thinking' });
      textParts.push({ text: part.text, thought: true });
    } else {
      onPhase?.({ phase: 'streaming' });
      textParts.push({ text: part.text });
    }
  }
  return { textParts, callParts };
}

async function emitTextParts(textParts, emit, state) {
  if (!textParts.length) return;
  if (textParts.some(part => !part.thought && part.text.trim())) state.hasTextBroadcast = true;
  await emit(responseChunk(textParts));
}

async function readGemini(response, onChunk, { onUsage, apiKey, onPhase, fallbackModel, signal, providerIdle }) {
  const observeUsage = usageTracker(onUsage);
  const outputCounts = {};
  const meta = responseMetadataTracker(fallbackModel);
  const emit = chunk => onChunk(meta.attach(chunk));
  const state = { hasTextBroadcast: false };
  let pendingCalls = [];
  let hasFinish = false;
  let finished = false;
  let emptyStop = false;
  let usage;
  let promptBlockReason;
  let problem;
  let format;
  let sawDone = false;

  async function handleEvent(event) {
    if (!isPlainObject(event)) throw new Error('The model provider returned invalid stream data');
    const wasFinished = finished;
    const target = event.response ?? event;
    meta.observe({
      model: target.modelVersion ?? event.modelVersion ?? target.model,
      id: target.responseId ?? event.responseId ?? target.id,
    });
    if (event.error || target.error) {
      problem = event;
      const error = new Error('The model provider reported a stream error');
      if (format === 'SSE' && eventIsTransient(event, event.error ?? target.error)) error.transientStream = true;
      throw error;
    }
    const rawUsage = event.usageMetadata ?? target.usageMetadata;
    if (rawUsage) {
      const report = observeUsage(normalizeGeminiUsage(rawUsage, outputCounts));
      if (report) {
        usage = report;
        if (report.advanced) providerIdle?.progress();
      }
    }
    const blockReason = target.promptFeedback?.blockReason ?? event.promptFeedback?.blockReason;
    if (blockReason) promptBlockReason = blockReason;
    const candidates = target.candidates;
    const candidate = Array.isArray(candidates) && candidates.length
      ? (candidates.find(item => item?.index === 0 || item?.index == null) ?? candidates[0])
      : undefined;
    if (candidate) {
      if (hasFinish || wasFinished) throw new Error('The model returned multiple finish events');
      const { textParts, callParts } = extractChunkParts(candidate, onPhase, providerIdle);
      if (textParts.length) await emitTextParts(textParts, emit, state);
      if (callParts.length) pendingCalls.push(...callParts);
      const finishReason = finishReasonFor(candidate.finishReason);
      if (finishReason) {
        providerIdle?.progress();
        hasFinish = true;
        const parts = finishReason === 'STOP' ? pendingCalls : [];
        pendingCalls = [];
        emptyStop = finishReason === 'STOP' && !state.hasTextBroadcast && !parts.length;
        if (!emptyStop) {
          const terminalChunk = responseChunk(parts, finishReason);
          if (usage) terminalChunk.usageMetadata = usage.metadata;
          await emit(terminalChunk);
        }
        finished = true;
        return;
      }
    }
    if (wasFinished && !emptyStop && rawUsage && usage) await emit({ usageMetadata: usage.metadata });
  }

  function acceptReadFailure(error) {
    return finished && !emptyStop &&
      (isTransientStreamError(error) || error?.code === 'MODEL_STREAM_IDLE_TIMEOUT');
  }

  function recoverTerminalFrame(frame, error) {
    if (!acceptReadFailure(error)) return false;
    if (frame.data === '[DONE]') return true;
    try {
      const parsed = JSON.parse(frame.data);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list.length > 0 && list.every(item => {
        if (!isPlainObject(item)) return false;
        const target = item.response ?? item;
        if (item.error || target.error) return true;
        const candidates = target.candidates;
        return Boolean(item.usageMetadata ?? target.usageMetadata) &&
          !(Array.isArray(candidates) && candidates.length);
      });
    } catch {
      return false;
    }
  }

  const frameOptions = {
    signal, providerIdle, acceptReadFailure, recoverTerminalFrame, awaitingTrailer: () => finished,
  };
  try {
    for await (const frame of responseFrames(response, frameOptions)) {
      format = frame.format;
      if (format === 'SSE' && frame.data === '[DONE]') {
        sawDone = true;
        break;
      }
      let parsed;
      try {
        parsed = JSON.parse(frame.data);
      } catch {
        throw new Error(format === 'JSON' ? 'The model provider returned invalid JSON' : 'The model provider returned invalid stream data');
      }
      const events = Array.isArray(parsed) ? parsed : [parsed];
      for (const event of events) await handleEvent(event);
    }
    signal?.throwIfAborted();
    if (!finished && promptBlockReason) {
      await emit(responseChunk([], 'SAFETY'));
      finished = true;
    }
    if (!finished) {
      const error = new Error('The model stream ended before a finish event');
      if (!sawDone) error.transientStream = true;
      throw error;
    }
    if (emptyStop) throw emptyModelOutputError();
    return {};
  } catch (error) {
    signal?.throwIfAborted();
    if (!format || error instanceof ModelProviderError) throw error;
    const details = [`format=${format}`];
    throw withProviderDetails(error, response, problem, apiKey, details);
  }
}

module.exports = { readGemini, geminiSignatureFor, geminiSignatureFrom, normalizeGeminiUsage, finishReasonFor };
