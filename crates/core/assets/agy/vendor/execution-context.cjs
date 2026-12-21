'use strict';

// AGY holds one immutable ModelInfo per catalogue slot. A conversation can change
// planners while another conversation uses the same executor at a different limit.
const HOST_OUTPUT_RESERVE = 40000;
const MAX_CONTEXT_TOKENS = 10000000;
const CHECKPOINTER = 'CASCADE_USE_EXPERIMENT_CHECKPOINTER';

function positiveTokens(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function nativePlannerLimit(model) {
  const experiments = model.modelExperiments?.experiments;
  const variant = experiments?.['checkpoint-variant']?.stringValue;
  const override = (variant && experiments[CHECKPOINTER + '/' + variant]) || experiments?.[CHECKPOINTER];
  if (override?.stringValue) {
    try {
      const config = JSON.parse(override.stringValue);
      const limit = positiveTokens(config?.maxTokenLimit ?? config?.max_token_limit);
      if (limit) return limit;
    } catch {
      // Experiment values need not be JSON. Only a known numeric limit overrides ModelInfo.
    }
  }
  const total = positiveTokens(model.maxTokens);
  const output = positiveTokens(model.maxOutputTokens) ?? 0;
  return positiveTokens(total - Math.max(output, HOST_OUTPUT_RESERVE));
}

function plannerLimits(catalogue, variants) {
  const limits = new Map();
  const ids = new Set((catalogue.agentModelSorts ?? []).flatMap(sort =>
    (sort.groups ?? []).flatMap(group => group.modelIds ?? [])));
  for (const [id, model] of Object.entries(catalogue.models ?? {})) {
    if (ids.size && !ids.has(id)) continue;
    if (model.disabled || /^gemini-pro-(?:coordinator$|orchestrator(?:-|$))/.test(id)) continue;
    const tokens = nativePlannerLimit(model);
    if (tokens) limits.set(id, tokens);
  }
  for (const variant of variants) limits.set(variant.id, variant.contextTokens);
  return limits;
}

function executionLimit(connection, plannerTokens) {
  if (connection.orchestratorContextTokens != null) return connection.orchestratorContextTokens;
  const ceiling = connection.providerContextTokens ?? MAX_CONTEXT_TOKENS;
  return Math.min(ceiling, MAX_CONTEXT_TOKENS, plannerTokens);
}

// Only the private base companion carries this table. It stays with its own
// catalogue, including remote workspaces. Equal budgets share one extra slot.
function executionWindows(connection, ordinaryTokens, planners) {
  const base = executionLimit(connection, ordinaryTokens);
  if (connection.orchestratorContextTokens != null) return { base, extra: [] };
  const targets = Object.create(null);
  const extra = new Set();
  for (const [id, tokens] of planners) {
    const limit = executionLimit(connection, tokens);
    if (limit === base) continue;
    targets[id] = limit;
    extra.add(limit);
  }
  const tagDescription = extra.size ? 'agy-lab:planner:' + JSON.stringify(targets) : undefined;
  // Host JSON map order may differ on the next fetch.
  return { base, extra: [...extra].sort((a, b) => a - b), tagDescription };
}

module.exports = { HOST_OUTPUT_RESERVE, MAX_CONTEXT_TOKENS, executionLimit, executionWindows, plannerLimits };
