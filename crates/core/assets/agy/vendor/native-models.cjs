'use strict';

// Registers saved external connections in the language server's model catalogue.
// Each family has one model per reasoning effort, bound to a placeholder enum. Bindings
// are persisted so the same selection keeps its enum across restarts.
const { OPENAI_ICON_DETAILS, iconDetailsFor } = require('./native-model-icons.cjs');
const { SlotTable, placeholderNumber } = require('./native-model-slots.cjs');
const { effortsFor } = require('./reasoning.cjs');
const { speedsFor } = require('./subscription-speed.cjs');
const {
  HOST_OUTPUT_RESERVE, MAX_CONTEXT_TOKENS, executionLimit, executionWindows, plannerLimits,
} = require('./execution-context.cjs');

// Declare only formats the wire adapters can encode. Undeclared PDF, audio and video
// stay on the host's native file-path fallback.
const TEXT_MIME_TYPES = Object.freeze({
  'text/*': true,
  'text/plain': true,
  'text/csv': true,
  'text/markdown': true,
  'text/html': true,
  'text/css': true,
  'text/javascript': true,
  'text/x-typescript': true,
  'text/x-python': true,
  'text/xml': true,
  'application/json': true,
});
const SUPPORTED_MIME_TYPES = Object.freeze({
  ...TEXT_MIME_TYPES,
  'image/png': true,
  'image/jpeg': true,
  'image/gif': true,
  'image/webp': true,
  'image/svg+xml': true,
});

const MODEL_PREFIX = 'agy-ext-';
// Double hyphen avoids colliding with any regular connection group id (which strips hyphens).
const ORCHESTRATOR_EXEC_PREFIX = 'agy-ext--exec-';
// A connection's context size is the point where the language server compacts the history.
// The host compacts at maxTokens - max(maxOutputTokens, HOST_OUTPUT_RESERVE), so the catalogue
// declares that much more. The macOS build lifts the host's 256K cap (scripts/bundle_context.py).
const DEFAULT_CONTEXT_TOKENS = 512000;
const MIN_CONTEXT_TOKENS = 8000;
const OUTPUT_TOKENS = 32768;
// OpenAI lists 128K output for GPT-5 and later (GPT-6.2 Sol/Astra checked 2026-11-26).
const GPT_OUTPUT_TOKENS = 128000;

function outputTokensFor(connection, contextTokens) {
  const name = String(connection.model || '').toLowerCase().split('/').pop();
  if (connection.wireApi === 'anthropic') {
    if (/^claude-3[-.]5(?:[-.]|$)/.test(name)) return Math.min(8192, Math.floor(contextTokens / 2));
    if (/^claude-3(?:[-.]0)?-(?:opus|sonnet|haiku)(?:[-.]|$)/.test(name)) {
      return Math.min(4096, Math.floor(contextTokens / 2));
    }
  }
  const limit = /^gpt-([5-9]|\d{2,})/i.test(connection.model) ? GPT_OUTPUT_TOKENS : OUTPUT_TOKENS;
  return Math.min(limit, Math.floor(contextTokens / 2));
}

function groupId(connection) {
  return MODEL_PREFIX + connection.id.replace(/-/g, '').slice(0, 12);
}

function title(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function connectionLabel(connection) {
  const provider = connection.authType === 'siwc' ? 'ChatGPT 订阅' : new URL(connection.baseUrl).host;
  return `${connection.model} · ${provider}`;
}

function groupsFor(connection) {
  const group = groupId(connection);
  const label = connection.label ?? connectionLabel(connection);
  const efforts = effortsFor(connection);
  const contextTokens = connection.contextTokens || DEFAULT_CONTEXT_TOKENS;
  const iconDetails = iconDetailsFor(connection);
  const base = {
    connectionId: connection.id,
    contextTokens,
    outputTokens: outputTokensFor(connection, contextTokens),
    ...(connection.supportsImages === true && { supportsImages: true }),
    ...(iconDetails ? { iconDetails } : {}),
  };

  // Keep the effort suffix last so the host can match its variant to the family.
  function family(group, label, serviceTier) {
    const model = serviceTier ? { ...base, serviceTier } : base;
    const variants = efforts.length ? efforts.map(effort => ({
      id: `${group}-${effort}`, label: `${label} (${title(effort)})`, ...model, effort,
    })) : [{ id: group, label, ...model }];
    return { group, label, variants };
  }

  const groups = [family(group, label)];
  for (const speed of speedsFor(connection)) {
    if (connection[speed.field] === true) groups.push(family(`${group}-${speed.id}`, `${label} ${speed.label}`, speed.id));
  }
  return groups;
}

function variantsFor(connection) {
  return groupsFor(connection).flatMap(group => group.variants);
}

function executorVariant(connection, variant, contextTokens, alternate = false) {
  const base = ORCHESTRATOR_EXEC_PREFIX + variant.id.slice(MODEL_PREFIX.length);
  return {
    ...variant,
    id: alternate ? base + '--ctx' + contextTokens : base,
    contextTokens,
    outputTokens: outputTokensFor(connection, contextTokens),
    orchestratorExec: true,
  };
}

function executorVariants(catalogue, connections, variants) {
  const planners = plannerLimits(catalogue, variants);
  const byConnection = new Map(connections.map(row => [row.id, row]));
  const windows = new Map();
  const base = [], extra = [];
  for (const variant of variants) {
    const row = byConnection.get(variant.connectionId);
    if (!windows.has(row.id)) windows.set(row.id, executionWindows(row, variant.contextTokens, planners));
    const limits = windows.get(row.id);
    const companion = executorVariant(row, variant, limits.base);
    if (limits.tagDescription) companion.tagDescription = limits.tagDescription;
    base.push(companion);
    for (const [index, tokens] of limits.extra.entries()) {
      const item = executorVariant(row, variant, tokens, true);
      // A budget edit must not retire a new enum. A slot never changes model, effort or speed.
      item.binding = companion.id + '--window' + index;
      extra.push(item);
    }
  }
  return base.concat(extra).filter(item => !Object.hasOwn(catalogue.models ?? {}, item.id));
}

function catalogueEntry(variant, slot) {
  const supportsImages = variant.supportsImages === true;
  return {
    displayName: variant.label,
    model: `MODEL_PLACEHOLDER_M${slot}`,
    apiProvider: 'API_PROVIDER_GOOGLE_GEMINI',
    modelProvider: 'MODEL_PROVIDER_GOOGLE',
    supportsImages,
    supportedMimeTypes: { ...(supportsImages ? SUPPORTED_MIME_TYPES : TEXT_MIME_TYPES) },
    supportsThinking: Boolean(variant.effort),
    recommended: true,
    ...(variant.tagDescription && { tagDescription: variant.tagDescription }),
    maxTokens: variant.contextTokens + Math.max(variant.outputTokens, HOST_OUTPUT_RESERVE),
    maxOutputTokens: variant.outputTokens,
    quotaInfo: { remainingFraction: 1 },
    ...(variant.iconDetails ? { iconDetails: variant.iconDetails } : {}),
  };
}

// One effort can have several execution budgets. Report it only once per connection.
function skippedLevels(variants) {
  const regular = new Set(), execution = new Set();
  for (const variant of variants) {
    const levels = variant.orchestratorExec ? execution : regular;
    levels.add(variant.label);
  }
  return { regular: regular.size, execution: execution.size };
}

// Adds the external models to a fetchAvailableModels response. Families whose ids clash
// with official models are skipped rather than overriding the official entry.
function injectCatalogue(catalogue, connections, slotTable, { includeOrchestratorExec = false } = {}) {
  const official = catalogue.models || {};
  const reserved = Object.values(official).map(entry => placeholderNumber(entry.model)).filter(Number.isInteger);
  const groups = connections.flatMap(groupsFor).filter(group => {
    const clash = group.variants.some(variant => variant.id in official) || group.group in (catalogue.groupedModels || {});
    if (clash) console.error(`外部模型 ${group.label} 与官方模型重名，已跳过。`);
    return !clash;
  });
  const regularVariants = groups.flatMap(group => group.variants);
  let companions = [];
  const binding = variant => variant.binding ?? variant.id;
  const slots = slotTable.assign(regularVariants.map(binding), reserved, active => {
    if (!includeOrchestratorExec) return [];
    // Only published choices can participate in a handoff, on either side.
    const loaded = regularVariants.filter(variant => Object.hasOwn(active, variant.id));
    companions = executorVariants(catalogue, connections, loaded);
    return companions.map(binding);
  });
  const requested = regularVariants.concat(companions);
  const variants = requested.filter(variant => Object.hasOwn(slots, binding(variant)));
  const skipped = requested.filter(variant => !Object.hasOwn(slots, binding(variant)));
  if (skipped.length) {
    console.error(`外部模型编号已用完，已跳过：${skipped.map(({ id, label }) => `${label} [${id}]`).join('、')}`);
  }
  const ids = variants.map(variant => variant.id);
  if (!variants.length) return { catalogue, variants: new Map(), skipped };
  const models = { ...official };
  for (const variant of variants) models[variant.id] = catalogueEntry(variant, slots[binding(variant)]);
  const groupedModels = { ...catalogue.groupedModels };
  for (const group of groups) {
    const efforts = group.variants.filter(variant => variant.effort && Object.hasOwn(slots, variant.id))
      .map(variant => variant.effort);
    if (efforts.length) {
      groupedModels[group.group] = {
        displayName: group.label,
        supportedThinkingLevels: efforts.map(effort => ({ thinkingSuffix: effort, thinkingDisplayName: title(effort) })),
      };
    }
  }
  // The picker shows only the first group of the Recommended sort. Orchestrator-only models
  // and hidden execution-context companions go into a trailing group.
  const orchestratorOnly = new Set(connections.filter(item => item.orchestratorOnly).map(item => item.id));
  const hiddenIds = variants
    .filter(item => item.orchestratorExec || orchestratorOnly.has(item.connectionId))
    .map(item => item.id);
  const listedIds = ids.filter(id => !hiddenIds.includes(id));
  const hiddenGroups = hiddenIds.length ? [{ modelIds: hiddenIds }] : [];
  const agentModelSorts = (catalogue.agentModelSorts || []).map(sort => {
    const [first, ...rest] = sort.groups || [];
    return { ...sort, groups: [{ ...first, modelIds: [...(first?.modelIds || []), ...listedIds] }, ...rest, ...hiddenGroups] };
  });
  return {
    catalogue: { ...catalogue, models, groupedModels, agentModelSorts },
    variants: new Map(variants.map(variant => [variant.id, variant])),
    skipped,
  };
}

function resolveVariant(modelId, connections) {
  if (!modelId?.startsWith(MODEL_PREFIX)) return undefined;
  const isExec = modelId.startsWith(ORCHESTRATOR_EXEC_PREFIX);
  const suffix = isExec && /--ctx([1-9]\d{0,7})$/.exec(modelId);
  const base = suffix ? modelId.slice(0, suffix.index) : modelId;
  const regularId = isExec ? MODEL_PREFIX + base.slice(ORCHESTRATOR_EXEC_PREFIX.length) : base;
  for (const connection of connections) {
    const variant = variantsFor(connection).find(item => item.id === regularId);
    if (!variant) continue;
    if (!isExec) return variant;
    const tokens = suffix ? Number(suffix[1]) : variant.contextTokens;
    if (tokens > MAX_CONTEXT_TOKENS) return undefined;
    return executorVariant(connection, variant, executionLimit(connection, tokens), Boolean(suffix));
  }
  return undefined;
}

// Returns a usable context size, or undefined when `value` is not one.
function contextTokensOf(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= MIN_CONTEXT_TOKENS && number <= MAX_CONTEXT_TOKENS ? number : undefined;
}

module.exports = {
  DEFAULT_CONTEXT_TOKENS, MODEL_PREFIX, OPENAI_ICON_DETAILS,
  ORCHESTRATOR_EXEC_PREFIX, SUPPORTED_MIME_TYPES, SlotTable, connectionLabel, contextTokensOf, groupsFor, iconDetailsFor,
  injectCatalogue, resolveVariant, skippedLevels, variantsFor,
};
