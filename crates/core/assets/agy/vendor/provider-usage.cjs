'use strict';

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

// Providers can send cumulative snapshots containing different subsets of the fields.
// Keep the provider's total output for accounting; Gemini reports candidates and thoughts separately.
const SPLIT_INPUT_FIELDS = [
  ['input', 'input_tokens'], ['read', 'cache_read_input_tokens'], ['write', 'cache_creation_input_tokens'],
];

function usageTracker(onUsage) {
  const latest = {};
  const peaks = {};
  const splitPrompt = { input: undefined, read: undefined, write: undefined };
  return usage => {
    if (!usage) return;
    const hasPromptTotal = usage.prompt_tokens !== undefined ||
      usage.input_tokens_details !== undefined || usage.prompt_tokens_details !== undefined;
    let promptTokenCount;
    if (hasPromptTotal) {
      promptTokenCount = usage.prompt_tokens ?? usage.input_tokens;
      splitPrompt.input = splitPrompt.read = splitPrompt.write = undefined;
    } else if (SPLIT_INPUT_FIELDS.some(([, field]) => safeCount(usage[field]))) {
      // Anthropic reports uncached input separately from cache reads and writes. Keep the raw
      // components cumulative and recompute the total so partial or repeated snapshots cannot double count.
      for (const [key, field] of SPLIT_INPUT_FIELDS) {
        if (safeCount(usage[field])) splitPrompt[key] = usage[field];
      }
      if (splitPrompt.input !== undefined) {
        promptTokenCount = splitPrompt.input + (splitPrompt.read ?? 0) + (splitPrompt.write ?? 0);
      }
    }
    const fields = {
      promptTokenCount,
      outputTokenCount: usage.output_tokens ?? usage.completion_tokens,
      totalTokenCount: usage.total_tokens,
      cachedContentTokenCount: usage.input_tokens_details?.cached_tokens ??
        usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ??
        usage.cache_read_input_tokens,
      thoughtsTokenCount: usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens,
      cacheWriteTokens: usage.input_tokens_details?.cache_write_tokens ??
        usage.prompt_tokens_details?.cache_write_tokens ?? usage.cache_creation_input_tokens,
    };
    let reported = false;
    let advanced = false;
    for (const [key, value] of Object.entries(fields)) {
      if (!safeCount(value)) continue;
      // Keep corrections for accounting. Replaying an earlier count cannot extend the wait.
      if (value > (peaks[key] ?? 0)) {
        peaks[key] = value;
        advanced = true;
      }
      latest[key] = value;
      reported = true;
    }
    if (!reported) return;
    const { cacheWriteTokens, ...counts } = latest;
    onUsage?.(counts, cacheWriteTokens);
    const { outputTokenCount, ...gemini } = counts;
    if (outputTokenCount !== undefined) {
      gemini.candidatesTokenCount = Math.max(0, outputTokenCount - (gemini.thoughtsTokenCount ?? 0));
    }
    return { metadata: gemini, cacheWriteTokens, counts, advanced };
  };
}

function cacheSample(usage) {
  if (usage?.promptTokenCount === undefined || usage.cachedContentTokenCount === undefined) return;
  return { promptTokens: usage.promptTokenCount, cachedTokens: usage.cachedContentTokenCount };
}

module.exports = { usageTracker, cacheSample };
