'use strict';

const { MAX_BODY } = require('./http-body.cjs');
const { createIdleDeadline, MODEL_IDLE_MINUTES } = require('./provider-transport.cjs');

const SSE_FIELDS = ['data', 'event', 'id', 'retry'];

function responseFormat(start, done, declaresSse) {
  if (!start) return undefined;
  if (start[0] === '{' || start[0] === '[') return 'JSON';
  if (start[0] === '<') throw new Error('模型服务返回了网页，未收到模型回复（format=HTML）。');
  if (declaresSse || start[0] === ':' || /^(?:data|event|id|retry)[:\r\n]/.test(start)) return 'SSE';
  if (SSE_FIELDS.some(field => field.startsWith(start))) return done ? 'SSE' : undefined;
  throw new Error('模型服务返回了无法识别的回复格式（format=unknown）。');
}

function sseFrame(block) {
  const data = [];
  let event;
  for (const line of block.split(/\r\n|\r|\n/)) {
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    else if (line.startsWith('event:')) event = line.slice(6).replace(/^ /, '');
  }
  if (!data.some(line => line.trim())) return undefined;
  const frame = { format: 'SSE', data: data.join('\n') };
  if (event) frame.event = event;
  return frame;
}

function validateUtf8(decoder, bytes, stream) {
  try {
    decoder.decode(bytes, { stream });
    return true;
  } catch {
    return false;
  }
}

function createSseFramer() {
  let buffer = '';
  let bytes = 0;
  let emptyLine = true;
  let trailingCR = false;

  function append(fragment) {
    bytes += Buffer.byteLength(fragment);
    if (bytes > MAX_BODY) throw new Error('The model response exceeded the proxy size limit (format=SSE)');
    buffer += fragment;
  }

  function take() {
    const frame = buffer ? sseFrame(buffer) : undefined;
    buffer = '';
    bytes = 0;
    return frame;
  }

  function* push(text) {
    if (!text.length) return;
    // A CR ends a line immediately. The following LF, if present, belongs to it.
    let start = trailingCR && text[0] === '\n' ? 1 : 0;
    trailingCR = false;
    const endings = /[\r\n]/g;
    endings.lastIndex = start;
    for (let ending; (ending = endings.exec(text)); ) {
      const fragment = text.slice(start, ending.index);
      if (emptyLine && !fragment.length) {
        const frame = take();
        if (frame) yield frame;
      } else {
        append(fragment + '\n');
        emptyLine = true;
      }
      if (ending[0] === '\r') {
        if (text[endings.lastIndex] === '\n') endings.lastIndex++;
        else if (endings.lastIndex === text.length) trailingCR = true;
      }
      start = endings.lastIndex;
    }
    if (start < text.length) {
      append(text.slice(start));
      emptyLine = false;
    }
  }

  return { push, take };
}

function terminalAtDisconnect(framer, validator, recoverTerminalFrame, error) {
  // Flush the validator so a final partial UTF-8 sequence also prevents recovery.
  if (!validator || !validateUtf8(validator, undefined, false)) return;
  const frame = framer.take();
  if (frame && recoverTerminalFrame(frame, error)) return { ...frame, recoveredTerminal: true };
}

async function readWithIdleTimeout(reader, timeoutMs, signal, trailer) {
  signal?.throwIfAborted();
  const timeoutError = () => Object.assign(new Error(trailer
    ? '等待模型用量信息超时。'
    : `模型服务已连续 ${MODEL_IDLE_MINUTES} 分钟未返回有效数据，已停止等待。`), {
    code: 'MODEL_STREAM_IDLE_TIMEOUT',
  });
  if (timeoutMs <= 0) throw timeoutError();
  let timer;
  let abort;
  const deadline = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => reject(timeoutError()), timeoutMs);
  });
  try {
    return await Promise.race([reader.read(), deadline]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function* readFrames(body, {
  format, declaresSse, signal, recoverTerminalFrame, acceptReadFailure, idleTimeoutMs, awaitingTrailer, providerIdle,
} = {}) {
  const idle = providerIdle ?? createIdleDeadline(idleTimeoutMs);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  // Preserve normal decoding and require valid UTF-8 for an unterminated frame recovered on error.
  let validator = recoverTerminalFrame && new TextDecoder('utf-8', { fatal: true });
  let framer = format === 'SSE' ? createSseFramer() : undefined;
  let buffer = '';
  let partialField = '';
  let bytes = 0;
  let ended = false;
  try {
    for (;;) {
      let read;
      try {
        // Only optional usage metadata may still be missing after a confirmed Chat finish.
        const trailer = awaitingTrailer?.();
        read = await readWithIdleTimeout(reader, idle.remaining(trailer ? 10_000 : undefined), signal, trailer);
      } catch (error) {
        signal?.throwIfAborted();
        const terminal = framer && terminalAtDisconnect(framer, validator, recoverTerminalFrame, error);
        if (terminal) yield terminal;
        else if (!acceptReadFailure?.(error)) throw error;
        return;
      }
      const { value, done } = read;
      ended = done;
      let chunk = decoder.decode(value, { stream: !done });
      if (validator && !validateUtf8(validator, value, !done)) validator = undefined;
      if (!framer) {
        buffer += chunk;
        bytes += value?.byteLength ?? 0;
        if (!format) {
          const start = partialField ? partialField + chunk : chunk.trimStart();
          format = responseFormat(start, done, declaresSse);
          if (!format) partialField = start;
        }
        if (format === 'SSE') {
          framer = createSseFramer();
          chunk = buffer;
          buffer = '';
        } else if (bytes > MAX_BODY) {
          throw new Error(`The model response exceeded the proxy size limit (format=${format ?? 'unknown'})`);
        }
      }
      if (framer) {
        for (const frame of framer.push(chunk)) {
          // Protocol consumers distinguish actual generation events from JSON pings.
          if (!providerIdle) idle.progress();
          yield frame;
        }
        // A full final event is useful even when the provider omits its blank line.
        if (done) {
          const frame = framer.take();
          if (frame) yield frame;
        }
      } else if (format === 'JSON') {
        if (chunk.trim()) idle.progress();
        if (done) yield { format, data: buffer };
      } else if (done) {
        throw new Error('模型服务返回了空回复（format=empty · end=EOF）。');
      }
      if (done) return;
    }
  } finally {
    // Cancel closes pending reads. A transport failure can also reject cleanup.
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function* sseData(body, options) {
  for await (const frame of readFrames(body, { ...options, format: 'SSE' })) yield frame.data;
}

function responseFrames(response, options) {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  return readFrames(response.body, { ...options, declaresSse: contentType === 'text/event-stream' });
}

module.exports = { sseData, responseFrames };
