'use strict';

// Tool definitions keep their first-seen order within each conversation lane; the host still
// controls which tools can be called on each step, and instruction changes stay per conversation.
const { isDeepStrictEqual } = require('node:util');
const { SEARCH_TOOL } = require('./native-web-search.cjs');
const { contentHashes, commonPrefixLength, prepareInstructions } = require('./prompt-history.cjs');

const TOOL_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 100;

function sameToolSchema(left, right) {
  return isDeepStrictEqual(left.parameters, right.parameters)
    && isDeepStrictEqual(left.parametersJsonSchema, right.parametersJsonSchema);
}

function updateTools(catalog, declarations, now, { freezeDescription = false } = {}) {
  for (const declaration of declarations) {
    const entry = catalog.find(item => item.declaration.name === declaration.name);
    if (!entry) {
      catalog.push({ declaration, seenAt: now });
      continue;
    }
    if (!isDeepStrictEqual(entry.declaration, declaration)) {
      if (!freezeDescription || !sameToolSchema(entry.declaration, declaration)) {
        entry.declaration = declaration;
      }
    }
    entry.seenAt = now;
  }
  return catalog.filter(item => now - item.seenAt <= TOOL_TTL_MS);
}

function allowsCheckpointTools(warmTools, callableTools) {
  if (!warmTools?.length) return false;
  if (!callableTools.length) return true;
  const byName = new Map(warmTools.map(tool => [tool.name, tool]));
  return callableTools.every(tool => {
    const warm = byName.get(tool.name);
    return warm && sameToolSchema(warm, tool);
  });
}

function withoutToolNameFilter(toolConfig, mode) {
  const { allowedFunctionNames, ...calling } = toolConfig?.functionCallingConfig || {};
  return { ...toolConfig, functionCallingConfig: { ...calling, mode } };
}

class PromptStability {
  constructor() {
    this.sessions = new Map();
  }

  // Rewrites a Gemini-format request for prefix caching and returns what the provider
  // request needs: the tool names AGY offered and the optional instruction updates.
  apply(connectionId, request, {
    describeUnavailable = false, ignorePlainThoughts = false, sessionId = request.sessionId, requestType,
  } = {}) {
    const offered = (request.tools || []).flatMap(group => group.functionDeclarations || []);
    if ((request.tools || []).some(group => !Array.isArray(group.functionDeclarations))) return { request };
    // Let the wire adapter reject this batch without caching it for subsequent turns.
    if (offered.some(tool => !tool?.name)) return { request };
    const calling = request.toolConfig?.functionCallingConfig;
    const mode = calling?.mode;
    const requested = new Set(calling?.allowedFunctionNames);
    const callableTools = mode === 'NONE' ? [] : offered.filter(tool => !requested.size || requested.has(tool.name));
    const plain = mode === 'NONE' ? {
      request: { ...request, toolConfig: withoutToolNameFilter(request.toolConfig, mode) },
      allowedTools: [],
      ...(describeUnavailable && { offered: new Set() }),
    } : { request };
    if (mode !== 'NONE' && requested.size && !callableTools.length) return plain;

    const allowed = new Set(callableTools.map(tool => tool.name));
    // Lab screens unoffered calls locally for gateways without server-enforced tool allowlists.
    let toolConfig = describeUnavailable && requested.size
      ? withoutToolNameFilter(request.toolConfig, mode) : plain.request.toolConfig;
    const fallback = () => describeUnavailable && requested.size && mode !== 'NONE'
      ? {
          request: { ...request, tools: [{ functionDeclarations: callableTools }], toolConfig },
          allowedTools: [...allowed], offered: allowed,
        }
      : plain;
    if (!sessionId) return fallback();

    const planTools = offered.some(tool => tool.name === 'enter_plan_mode' || tool.name === 'exit_plan_mode');
    // Isolate plan workflows, regular tool conversations, and tool-less auxiliary calls
    // even when they share a host session ID.
    const isCheckpoint = requestType === 'checkpoint';
    const lane = planTools ? 'plan' : offered.length ? 'tools' : 'plain';
    let session, hashes;
    if (isCheckpoint) {
      if (!offered.length && mode && mode !== 'AUTO' && mode !== 'NONE') return plain;
      const prepared = this.checkpointHistoryFor(connectionId, sessionId, lane, request.contents, ignorePlainThoughts, callableTools);
      if (!prepared) return fallback();
      ({ session, hashes } = prepared);
      if (!offered.length) toolConfig = withoutToolNameFilter(toolConfig, 'NONE');
    } else {
      if (describeUnavailable && !offered.length) return plain;
      session = this.sessionFor(connectionId, sessionId, lane);
    }

    let tools, unavailable;
    const stable = prepareInstructions(session, request, {
      planTools, ignorePlainThoughts, isCheckpoint, hashes,
      unavailableFor: freezeDescription => {
        tools = isCheckpoint ? session.lastTools
          : this.updateSessionTools(session, offered, freezeDescription);
        unavailable = describeUnavailable ? tools.map(tool => tool.name).filter(name => !allowed.has(name)) : [];
        // A cached tool table must not advertise a different client's search.
        // Keep the unavailable list above so stale calls are still screened.
        if (!allowed.has(SEARCH_TOOL)) tools = tools.filter(tool => tool.name !== SEARCH_TOOL);
        return unavailable;
      },
    });
    return {
      request: {
        ...request, systemInstruction: stable.systemInstruction, toolConfig,
        tools: tools.length ? [{ functionDeclarations: tools }] : undefined,
      },
      allowedTools: [...allowed], historyUpdates: stable.historyUpdates,
      offered: describeUnavailable && (planTools || unavailable.length) ? allowed : undefined,
      diagnostics: stable.diagnostics,
    };
  }

  updateSessionTools(session, offered, freezeDescription) {
    const entries = updateTools(session.tools || [], offered, Date.now(), { freezeDescription });
    session.tools = entries;
    const tools = entries.map(item => item.declaration);
    if (offered.length) session.lastTools = tools;
    return tools;
  }

  checkpointHistoryFor(connectionId, sessionId, preferredLane, contents = [], ignorePlainThoughts, callableTools) {
    if (!sessionId) return;
    // Tool-less auxiliary calls (including title generation) use a separate history.
    const lanes = new Map(['plan', 'tools'].map(lane => [JSON.stringify([connectionId, sessionId, lane]), lane]));
    let best, hashes, bestLane, bestPrefix = -1;
    for (const [key, session] of this.sessions) {
      const lane = lanes.get(key);
      if (!lane || !session.history || !allowsCheckpointTools(session.lastTools, callableTools)) continue;
      hashes ??= contentHashes(contents, ignorePlainThoughts);
      const prefix = commonPrefixLength(session.lastHashes, hashes);
      if (prefix < bestPrefix || (prefix === bestPrefix && bestLane === preferredLane && lane !== preferredLane)) continue;
      best = session;
      bestLane = lane;
      bestPrefix = prefix;
    }
    if (best) return { session: best, hashes };
  }

  sessionFor(connectionId, sessionId, lane) {
    if (!sessionId) return;
    const key = JSON.stringify([connectionId, sessionId, lane]);
    const session = this.sessions.get(key) || {};
    this.sessions.delete(key);
    this.sessions.set(key, session);
    if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value);
    return session;
  }
}

module.exports = { PromptStability };
