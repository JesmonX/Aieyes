'use strict';

// Serves language-server generation requests for external models. The request is rebuilt
// from the inner Gemini-format body only: the Cloud Code wrapper (project, labels, user agent)
// and every incoming header are dropped, and the provider is called with its own credential.
const { createHash, randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { createNativeStream, writeError } = require('./native-stream.cjs');
const { MODEL_PREFIX, injectCatalogue, resolveVariant } = require('./native-models.cjs');
const { prefixShape, digest } = require('./prefix-shape.cjs');
const { usesResponses, usesAnthropic, usesGemini, isOfficialOpenAI } = require('./reasoning.cjs');
const { screenReply } = require('./unoffered-tools.cjs');
const { modelFailureMessage } = require('./model-provider-error.cjs');
const { requestServiceTier } = require('./subscription-speed.cjs');
const { LIMIT_EXCEEDED_CODES } = require('./chatgpt-quota.cjs');
const { cacheSample } = require('./provider-usage.cjs');
const { extractConversationId, declaredToolNames } = require('./external-activity.cjs');
const { normalizeBaseUrl } = require('./provider-wire.cjs');
const { adaptHistoryAttachments } = require('./history-attachments.cjs');

const MAX_HOST_STREAM_RETRIES = 2;
const HOST_RETRY_WINDOW_MS = 120_000;
const MAX_TRACKED_RETRY_KEYS = 256;

// Public slots can outlive an account or endpoint change. Scope private state to
// the resolved provider while keeping subscription state stable across token refreshes.
function connectionScope(connection) {
  if (connection.authType === 'siwc') {
    return connection.siwcAccountId ? `siwc:${connection.id}:${connection.siwcAccountId}` : connection.id;
  }
  const identity = [connection.id, normalizeBaseUrl(connection.baseUrl), connection.model, connection.apiKey || ''];
  if (usesAnthropic(connection) || usesGemini(connection)) identity.push(connection.wireApi);
  return `api:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
}

function addReportedUsage(result, usage) {
  if (!usage) return;
  result.usageReports++;
  if (result.subscription) {
    (result.attemptUsage ??= []).push({
      attempt: result.postAttempts, generation: result.generations,
      promptTokens: usage.promptTokenCount, cachedTokens: usage.cachedContentTokenCount,
      outputTokens: usage.outputTokenCount, reasoningTokens: usage.thoughtsTokenCount,
    });
  }
  const totals = result.usage ??= {};
  for (const [field, value] of Object.entries(usage)) {
    if (Number.isFinite(value)) totals[field] = (totals[field] ?? 0) + value;
  }
  const sample = cacheSample(usage);
  if (sample) {
    result.cacheUsage.promptTokens += sample.promptTokens;
    result.cacheUsage.cachedTokens += sample.cachedTokens;
  }
}

async function generateWithOfferedTools(generate, options, createReply, stream, result) {
  // Each correction replays the conversation and can consume subscription quota.
  const maxGenerations = options.connection.authType === 'siwc' ? 2 : 3;
  let request = options.request;
  for (;;) {
    // A screened-out tool call can finish without forwarding any payload.
    // Don't start a billable correction behind a blocked heartbeat.
    if (stream.draining) await stream.draining;
    options.signal.throwIfAborted();
    let reply = createReply();
    let usage, cacheWriteTokens;
    const flushAttemptUsage = () => {
      addReportedUsage(result, usage);
      if (Number.isFinite(cacheWriteTokens)) {
        result.cacheWriteTokens = (result.cacheWriteTokens ?? 0) + cacheWriteTokens;
      }
      usage = undefined;
      cacheWriteTokens = undefined;
    };
    result.generations++;
    try {
      const outcome = await generate({
        ...options, request,
        canRetryStream: () => !reply.blocked && stream.canRetryStream(),
        onPost: () => {
          flushAttemptUsage();
          result.postAttempts++;
          // A failed attempt may have held an unoffered tool call without forwarding it.
          if (reply.rejected.length || reply.dropped) reply = createReply();
        },
        onTransportFailure: ({ stage, elapsedMs, code, syscall, httpStatus, retry }) => {
          (result.transportFailures ??= []).push({
            attempt: result.postAttempts || undefined, stage, elapsedMs, code, syscall, httpStatus, retry,
          });
        },
        onUsage: (report, written) => {
          usage = report;
          cacheWriteTokens = written;
        },
        onChunk: async chunk => {
          const screened = reply.screen(chunk);
          if (!screened) return;
          if (result.firstChunkAt === undefined && screened.candidates?.length) {
            result.firstChunkAt = performance.now();
          }
          await stream.forward(screened);
        },
      });
      if (outcome?.serviceTier) result.serviceTier = outcome.serviceTier;
      if (outcome?.singleToolCall) result.sessionSingleTool = true;
      if (outcome?.recoveredTerminal) result.recoveredTerminal = true;
      if (outcome?.recoveredToolCalls) {
        result.recoveredToolCalls = (result.recoveredToolCalls ?? 0) + outcome.recoveredToolCalls;
      }
    } finally {
      // Stream usage is cumulative within a POST; count its last report once.
      flushAttemptUsage();
      const unoffered = reply.rejected.length + reply.dropped;
      if (unoffered) result.unofferedCalls = (result.unofferedCalls || 0) + unoffered;
    }
    if (reply.blocked) throw new Error('模型只返回了本轮未提供的工具，已停止执行。');
    if (!reply.rejected.length) return;
    if (result.generations >= maxGenerations) throw new Error('模型多次调用本轮未提供的工具，已停止自动续写。');
    request = reply.continued(request);
  }
}

function callableToolNames(request) {
  const calling = request.toolConfig?.functionCallingConfig;
  if (calling?.mode === 'NONE') return new Set();
  if (request.tools == null && !calling?.allowedFunctionNames?.length) return undefined;
  const names = declaredToolNames(request);
  if (!calling?.allowedFunctionNames?.length) return names;
  const requested = new Set(calling.allowedFunctionNames);
  return new Set([...names].filter(name => requested.has(name)));
}

// Sends a stable per-session tool list and system prompt, stating changes after the history.
// Official OpenAI Responses limits callable tools with `allowed_tools`; other providers are
// told which tools are unavailable, and `offered` lets the route screen calls to them.
async function cacheFor(connection, request, effort, stability, scope, requestType) {
  const { connectionId, stabilityId, sessionId } = scope;
  // Some providers route a conversation's calls to one cache only by a session header
  // (`provider-wire.clientHeaders`); scoping `prompt_cache_key` to the session as well avoids
  // single-key spillover on OpenAI and single-account pinning on relay pools.
  const session = sessionId ? `agy-lab-${digest(connectionId, connection.model, sessionId)}` : undefined;
  const key = session ?? `agy-lab-${digest(connectionId, connection.model)}`;
  const plain = { request, cache: { key, session } };
  if (!stability) return plain;
  const subscription = connection.authType === 'siwc';
  const responses = usesResponses(connection, request, effort);
  const ignorePlainThoughts = responses || usesAnthropic(connection) || usesGemini(connection);
  const serverLimitsTools = !subscription && isOfficialOpenAI(connection) && responses;
  // A request without tools would be handed the whole list with nothing to restrict it,
  // unless a warm checkpoint reuses the active session's tool table with mode NONE.
  if (!serverLimitsTools && !request.tools?.length && requestType !== 'checkpoint') return plain;
  const stable = await stability.apply(stabilityId, request, {
    sessionId, requestType, describeUnavailable: !serverLimitsTools, ignorePlainThoughts,
  });
  if (!stable.allowedTools) return plain;
  return {
    request: stable.request,
    cache: { key, session, allowedTools: serverLimitsTools ? stable.allowedTools : undefined,
      historyUpdates: stable.historyUpdates },
    offered: stable.offered,
    diagnostics: stable.diagnostics,
  };
}

function createNativeRoute({
  listConnections, getConnection, generate, slotTable, signatures, stability,
  onCatalogueSkipped, activity, onSiwcGeneration, onGenerationUsage, includeOrchestratorExec = false,
}) {
  const hostStreamRetries = new Map();

  function allowHostStreamRetry(fingerprint) {
    const now = performance.now();
    for (const [key, record] of hostStreamRetries) {
      if (record.expiresAt <= now) hostStreamRetries.delete(key);
    }
    const record = hostStreamRetries.get(fingerprint);
    if (record) {
      if (record.count >= MAX_HOST_STREAM_RETRIES) return false;
      record.count++;
      return true;
    }
    if (hostStreamRetries.size >= MAX_TRACKED_RETRY_KEYS) return false;
    hostStreamRetries.set(fingerprint, { count: 1, expiresAt: now + HOST_RETRY_WINDOW_MS });
    return true;
  }

  function matches(model) {
    // The host keeps its catalogue until restart. Removed Lab IDs still belong to this route.
    return typeof model === 'string' && model.startsWith(MODEL_PREFIX);
  }

  // Resolves with the provider's token usage and the shape of the cacheable prefix, for diagnosis.
  async function handle(envelope, response, { geminiRest = false, cacheSessionId, cliReferences = geminiRest } = {}) {
    if (response.destroyed || response.writableEnded || response.socket?.destroyed) return;
    const controller = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) controller.abort();
    });
    let variant, connection, connectionId;
    try {
      variant = resolveVariant(envelope.model, listConnections());
      if (!variant) throw new Error('该模型选项已不可用，请重新选择模型。');
      connection = await getConnection(variant.connectionId, controller.signal);
      connectionId = connectionScope(connection);
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = modelFailureMessage(error, connection?.apiKey);
      writeError(response, 400, variant ? `外部模型 ${variant.label} 无法连接：${reason}` : reason);
      return;
    }
    if (controller.signal.aborted) return;
    const provider = `${connection.model}（${connection.authType === 'siwc' ? 'ChatGPT 订阅' : new URL(connection.baseUrl).host}）`;
    const original = structuredClone(envelope.request || {});
    const sessionId = geminiRest ? cacheSessionId : original.sessionId;
    // CLI and desktop expose different tool sets even when they use the same connection.
    const cacheScope = variant.orchestratorExec && includeOrchestratorExec ? `executor:${connectionId}` : connectionId;
    const stabilityId = cliReferences ? `cli:${connectionId}` : cacheScope;
    const retryFingerprint = () => digest(stabilityId, connection.model, variant.effort || '',
      variant.serviceTier || '', sessionId || '', original.contents || []);
    let signatureContext, prepared;
    try {
      signatureContext = await signatures.track({
        connectionId, sessionId: cliReferences ? original.sessionId : sessionId, cliReferences,
      }, original.contents);
      adaptHistoryAttachments(original.contents, variant.supportsImages === true);
      prepared = await cacheFor(connection, original, variant.effort, stability,
        { connectionId: cacheScope, stabilityId, sessionId }, envelope.requestType);
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = error instanceof SyntaxError ? '状态文件不是有效的 JSON' : modelFailureMessage(error, connection.apiKey);
      writeError(response, 500, `无法读取本机模型状态：${reason}`);
      return;
    }
    if (controller.signal.aborted) return;
    const { request, offered, diagnostics, cache } = prepared;
    const lastUpdate = cache.historyUpdates?.at(-1);
    const systemUpdate = lastUpdate?.after === (request.contents?.length ?? 0);
    const result = {
      subscription: connection.authType === 'siwc',
      sessionSingleTool: false,
      // A hashed session marker shows whether Orchestrator sub-calls share one conversation key.
      session: sessionId ? digest(sessionId).slice(0, 8) : null,
      providerModel: connection.model,
      reasoningEffort: variant.effort,
      requestType: envelope.requestType,
      // User messages that carry text, which maps each call to the user turn it serves.
      userTurns: (request.contents || []).filter(content => content.role === 'user' &&
        (content.parts || []).some(part => typeof part.text === 'string')).length,
      contentsCount: diagnostics?.contentsCount ?? (original.contents?.length ?? 0),
      ...(diagnostics?.matchedPrefixCount !== undefined ? { matchedPrefixCount: diagnostics.matchedPrefixCount } : {}),
      ...(diagnostics?.stabilityResetReason ? { stabilityResetReason: diagnostics.stabilityResetReason } : {}),
      shape: prefixShape(request),
      systemUpdate,
      ...(systemUpdate ? { systemUpdateBytes: Buffer.byteLength(lastUpdate.text) } : {}),
      requestedServiceTier: requestServiceTier(connection, variant.serviceTier),
      generations: 0, postAttempts: 0, usageReports: 0,
      cacheUsage: { promptTokens: 0, cachedTokens: 0 },
    };
    const startedAt = performance.now();
    const startedAtMs = Date.now();
    const rawConversationId = extractConversationId(envelope);
    const conversationId = activity && rawConversationId;
    const allowed = offered ?? callableToolNames(original);
    const phaseTools = {};
    const createReply = () => screenReply(allowed, { mayCorrect: Boolean(offered), phaseTools });
    const liveActivity = conversationId && activity.begin({ conversationId, allowedToolNames: allowed });
    const stream = createNativeStream(response, { geminiRest, signatureContext, controller });
    let responseHeaders;
    let limitHit = false;
    try {
      await generateWithOfferedTools(generate, {
        connection, request, reasoningEffort: variant.effort, serviceTier: variant.serviceTier,
        signal: controller.signal, cache, onPhase: liveActivity?.update,
        onResponseHeaders: headers => { responseHeaders = headers; },
      }, createReply, stream, result);
      if (stream.draining) await stream.draining;
      controller.signal.throwIfAborted();
      response.end();
      if (hostStreamRetries.size) hostStreamRetries.delete(retryFingerprint());
    } catch (error) {
      if (LIMIT_EXCEEDED_CODES.has(error?.code)) limitHit = true;
      if (stream.draining) await stream.draining;
      if (controller.signal.aborted) {
        const { code, elapsedMs } = controller.signal.reason;
        if (code === 'HOST_WRITE_TIMEOUT' || code === 'HOST_WRITE_ERROR') {
          result.failed = true;
          (result.transportFailures ??= []).push({ attempt: result.postAttempts, stage: 'host_write', code, elapsedMs });
        } else result.cancelled = true;
        return result;
      }
      result.failed = true;
      const message = `外部模型 ${provider} 调用失败：${modelFailureMessage(error, connection.apiKey)}`;
      const retryable = stream.canSuggestHostRetry() && error?.transientStreamFailure === true
        && allowHostStreamRetry(retryFingerprint());
      if (retryable) result.hostRetryHint = true;
      writeError(response, retryable ? 503 : 400, message, geminiRest);
    } finally {
      const endedAt = performance.now();
      const endedAtMs = Date.now();
      const keepalives = stream.close();
      if (Object.keys(phaseTools).length) result.phaseTools = phaseTools;
      if (keepalives) result.hostKeepalives = keepalives;
      if (keepalives || result.cancelled || result.transportFailures) {
        result.durationMs = Math.round(endedAt - startedAt);
      }
      liveActivity?.end();
      const connectFailures = result.transportFailures?.filter(failure => failure.stage === 'connect').length ?? 0;
      const mightHaveSent = result.postAttempts > connectFailures;
      if (onGenerationUsage && result.usage) {
        try {
          const u = result.usage;
          const cacheRead = Number.isFinite(u.cachedContentTokenCount) ? Math.max(0, Math.floor(u.cachedContentTokenCount)) : 0;
          const cacheWrite = Number.isFinite(result.cacheWriteTokens) ? Math.max(0, Math.floor(result.cacheWriteTokens)) : 0;
          const promptTotal = Number.isFinite(u.promptTokenCount) ? Math.max(0, Math.floor(u.promptTokenCount)) : 0;
          const input = Math.max(0, promptTotal - cacheRead - cacheWrite);
          const output = Number.isFinite(u.outputTokenCount) ? Math.max(0, Math.floor(u.outputTokenCount)) : 0;
          const reasoning = Math.min(output, Number.isFinite(u.thoughtsTokenCount) ? Math.max(0, Math.floor(u.thoughtsTokenCount)) : 0);
          if (input + output + cacheRead + cacheWrite > 0) {
            const durationMs = Math.max(0, Math.round(endedAt - startedAt));
            const ttftMs = result.firstChunkAt !== undefined ? Math.max(0, Math.round(result.firstChunkAt - startedAt)) : undefined;
            const streamMs = result.firstChunkAt !== undefined ? Math.max(0, Math.round(endedAt - result.firstChunkAt)) : undefined;
            let providerHost;
            if (connection.authType !== 'siwc' && connection.baseUrl) {
              try { providerHost = new URL(connection.baseUrl).host; } catch {}
            }
            await onGenerationUsage({
              id: randomUUID(),
              sessionId: rawConversationId || sessionId || 'agy-orchestrator',
              timestamp: Math.floor(endedAtMs / 1000),
              timestampMs: endedAtMs,
              intervalStart: Math.floor(startedAtMs / 1000),
              durationMs,
              ...(ttftMs !== undefined && ttftMs <= durationMs ? { ttftMs } : {}),
              ...(streamMs !== undefined && streamMs > 0 && streamMs <= durationMs ? { streamMs } : {}),
              kind: connection.authType === 'siwc' ? 'codex-siwc' : 'api',
              model: connection.model,
              effort: variant.effort || '',
              wireApi: connection.wireApi,
              ...(connection.subscriptionId ? { subscriptionId: connection.subscriptionId } : {}),
              ...(connection.codexAccountId ? { codexAccountId: connection.codexAccountId } : {}),
              ...(connection.codexSourceId ? { codexSourceId: connection.codexSourceId } : {}),
              ...(connection.codexIdentityKey ? { codexIdentityKey: connection.codexIdentityKey } : {}),
              ...(connection.providerId ? { providerId: connection.providerId } : {}),
              ...(providerHost ? { providerHost } : {}),
              tokens: { input, output, cacheRead, cacheWrite, reasoning },
            });
          }
        } catch { /* Usage recording must never disrupt model traffic. */ }
      }
      if (connection.authType === 'siwc' && onSiwcGeneration && (mightHaveSent || result.usage || responseHeaders || limitHit)) {
        try {
          await onSiwcGeneration({
            accountId: connection.siwcAccountId,
            email: connection.siwcAccountEmail,
            usage: result.usage,
            serviceTier: variant.serviceTier,
            headers: responseHeaders,
            limitHit,
          });
        } catch { /* Quota recording must never disrupt model traffic. */ }
      }
    }
    return result;
  }

  function rewriteCatalogue(catalogue) {
    const result = injectCatalogue(catalogue, listConnections(), slotTable, { includeOrchestratorExec });
    onCatalogueSkipped?.(result.skipped);
    return result.catalogue;
  }

  return { matches, handle, rewriteCatalogue, modelPrefix: MODEL_PREFIX };
}

module.exports = { createNativeRoute };
