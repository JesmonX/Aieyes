'use strict';

const { isDeepStrictEqual } = require('node:util');
const { isTransientStreamError } = require('./provider-transport.cjs');

// A transport reset can arrive between the final JSON and the SSE blank line.
// Only pass a complete, recognizable terminal event to the normal consumer.
function recoverTerminalFrame(frame, error, callableTools) {
  if (!isTransientStreamError(error)) return false;
  let event;
  try {
    event = JSON.parse(frame.data);
  } catch {
    return false;
  }
  const response = event?.response;
  if (!Array.isArray(response?.output) || response.error || event.error) return false;
  if (frame.event && event.type && frame.event !== event.type) return false;
  const type = event.type ?? frame.event;
  if (type === 'response.completed') {
    if (response.status !== 'completed' || response.incomplete_details != null) return false;
    const calls = response.output.filter(item => item?.type === 'function_call');
    if (!calls.length) return true;
    const names = new Set(callableTools?.map(tool => tool.name));
    return calls.every(item => usableItem(item, names))
      && new Set(calls.map(item => item.call_id)).size === calls.length;
  }
  return type === 'response.incomplete' && response.status === 'incomplete'
    && ['max_output_tokens', 'content_filter'].includes(response.incomplete_details?.reason);
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function usableItem(item, tools) {
  if (item?.status !== undefined && item.status !== 'completed') return false;
  switch (item?.type) {
    case 'function_call':
      // toolParts still parses and validates the JSON object before emitting any calls.
      return nonempty(item.call_id) && nonempty(item.arguments) && tools.has(item.name);
    case 'reasoning':
      return nonempty(item.encrypted_content);
    case 'message':
      return item.role === 'assistant' && Array.isArray(item.content)
        && item.content.every(part => part?.type === 'output_text' && typeof part.text === 'string');
    default:
      return false;
  }
}

// A single HTTP response owns this state. Retain completed items, never construct
// executable calls from argument deltas or incomplete output_item.added records.
function subscriptionToolRecovery(tools) {
  if (!tools?.length) return;
  const names = new Set(tools.map(tool => tool.name));
  const slots = new Map();
  let responseId;
  let invalid = false;

  function observe(type, event) {
    if (invalid) return;
    if (type === 'response.refusal.delta' || type === 'response.refusal.done'
        || ((type === 'response.content_part.added' || type === 'response.content_part.done') && event.part?.type === 'refusal')) {
      invalid = true;
      return;
    }
    const id = event.response_id ?? event.response?.id;
    if (id != null) {
      responseId ??= id;
      if (id !== responseId) invalid = true;
    }
    if (type !== 'response.output_item.added' && type !== 'response.output_item.done'
        && type !== 'response.function_call_arguments.done' && type !== 'response.function_call_arguments.delta') return;
    const index = event.output_index;
    if (!Number.isSafeInteger(index) || index < 0) {
      invalid = true;
      return;
    }
    let slot = slots.get(index);
    if (!slot) {
      slot = {};
      slots.set(index, slot);
    }
    if (type === 'response.function_call_arguments.delta' && slot.type === 'function_call'
        && event.item_id === slot.id) return;
    const item = event.item;
    const expected = {
      id: event.item_id ?? item?.id, type: item?.type ?? 'function_call',
      call_id: item?.call_id, name: item?.name ?? event.name,
      arguments: type === 'response.function_call_arguments.done' ? event.arguments : undefined,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (value == null) continue;
      if (slot[key] !== undefined && slot[key] !== value) invalid = true;
      slot[key] = value;
    }
    if (type !== 'response.output_item.done') return;
    if (!usableItem(item, names) || (slot.done && !isDeepStrictEqual(slot.done, item))) invalid = true;
    slot.done = item;
  }

  function recover(response, event) {
    if (invalid || response.status !== 'completed' || response.incomplete_details != null || response.output?.length !== 0) return;
    if (event.response_id != null && event.response_id !== response.id) return;
    if (responseId !== undefined && response.id !== responseId) return;
    const ids = new Set();
    const calls = new Set();
    const output = [];
    for (let i = 0; i < slots.size; i++) {
      const slot = slots.get(i);
      if (!slot?.done) return;
      const { done, ...expected } = slot;
      if (Object.entries(expected).some(([key, value]) => done[key] !== value)) return;
      if (done.id && ids.has(done.id)) return;
      if (done.id) ids.add(done.id);
      if (done.type === 'function_call') {
        if (calls.has(done.call_id)) return;
        calls.add(done.call_id);
      }
      output.push(done);
    }
    if (calls.size) return output;
  }

  return { observe, recover };
}

module.exports = { recoverTerminalFrame, subscriptionToolRecovery };
