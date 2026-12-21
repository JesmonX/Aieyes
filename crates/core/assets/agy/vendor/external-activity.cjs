'use strict';

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const VALID_PHASES = new Set(['waiting-model', 'thinking', 'tool-args', 'streaming']);
const NO_ACTIVITY = Object.freeze({ update() {}, end() {} });
const validId = value => typeof value === 'string' && SAFE_ID.test(value);

function extractConversationId(envelope) {
  const request = envelope?.request;
  const values = [envelope?.cascadeId, envelope?.conversationId, request?.cascadeId,
    request?.labels?.cascade_id, envelope?.labels?.cascade_id].filter(value => value != null && value !== '');
  const [id] = values;
  return validId(id) && values.every(value => value === id) ? id : null;
}

function declaredToolNames(request) {
  const names = new Set();
  if (!Array.isArray(request?.tools)) return names;
  for (const group of request.tools) {
    if (!Array.isArray(group?.functionDeclarations)) continue;
    for (const { name } of group.functionDeclarations.filter(Boolean)) {
      if (typeof name === 'string' && name.trim()) names.add(name);
    }
  }
  return names;
}

function createExternalActivityTracker({ now = Date.now } = {}) {
  const active = new Map();
  let sequence = 0;

  function begin({ conversationId, allowedToolNames } = {}) {
    if (!validId(conversationId)) return NO_ACTIVITY;
    const id = ++sequence;
    const startedAtMs = now();
    const entry = {
      conversationId, phase: 'waiting-model', toolName: '', startedAtMs,
      phaseStartedAtMs: startedAtMs, lastActivityAtMs: startedAtMs,
    };
    active.set(id, entry);
    return {
      update({ phase, toolName } = {}) {
        entry.lastActivityAtMs = now();
        if (!VALID_PHASES.has(phase)) return;
        const safeTool = typeof toolName === 'string' && allowedToolNames?.has(toolName) ? toolName : '';
        if (phase !== entry.phase) {
          entry.phase = phase;
          entry.phaseStartedAtMs = entry.lastActivityAtMs;
          entry.toolName = phase === 'tool-args' ? safeTool : '';
        } else if (phase === 'tool-args' && safeTool) {
          entry.toolName = safeTool;
        }
      },
      end() { active.delete(id); },
    };
  }

  function forConversation(conversationId) {
    let match;
    for (const entry of active.values()) {
      if (entry.conversationId === conversationId) match = entry;
    }
    if (!match) return null;
    const { conversationId: _id, ...snapshot } = match;
    return snapshot;
  }

  function fingerprintFor(conversationId) {
    const entry = forConversation(conversationId);
    if (!entry) return '';
    // Phase changes are immediate; repeated deltas need not invalidate the session cache.
    return JSON.stringify([entry.phase, entry.toolName, entry.phaseStartedAtMs, Math.floor(entry.lastActivityAtMs / 5000)]);
  }

  return { begin, forConversation, fingerprintFor };
}

module.exports = { extractConversationId, declaredToolNames, createExternalActivityTracker };
