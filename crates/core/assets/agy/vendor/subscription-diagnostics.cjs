'use strict';

// The desktop proxy has one writer. Keep a small numeric history across restarts,
// separate from the current run's detailed tool catalogue and request inventory.
const fs = require('node:fs');
const path = require('node:path');

const DAY_MS = 86_400_000;
const FILE_BYTES = 2 * 1024 * 1024;
const LOG_NAME = /^(\d{4}-\d{2}-\d{2})(?:\.1)?\.jsonl$/;
const TOKEN_FIELDS = ['promptTokens', 'cachedTokens', 'outputTokens', 'reasoningTokens'];
const COUNTS = [
  'generations', 'postAttempts', 'usageReports', 'unofferedCalls', 'recoveredToolCalls', 'hostKeepalives', 'durationMs',
  'contentsCount', 'matchedPrefixCount', 'systemUpdateBytes', 'unreportedPromptTokens', ...TOKEN_FIELDS,
];
const FLAGS = ['cancelled', 'failed', 'sessionSingleTool', 'recoveredTerminal', 'hostRetryHint'];
const RESETS = new Set(['checkpoint_partial', 'checkpoint_reset', 'rewind_failed', 'large_system_change']);
const STAGES = new Set(['connect', 'awaiting_headers', 'http_response', 'response_stream', 'host_write']);
const RETRIES = new Set(['connect', 'before_response', 'read_reset', 'stream_reset', 'empty_output']);

function counts(row, keys) {
  return Object.fromEntries(keys.filter(key => Number.isSafeInteger(row[key]) && row[key] >= 0)
    .map(key => [key, row[key]]));
}

function record(call) {
  const row = { at: call.at, ...counts(call, COUNTS) };
  for (const flag of FLAGS) if (call[flag] === true) row[flag] = true;
  if (/^[0-9a-f]{8}$/.test(call.session)) row.session = call.session;
  for (const key of ['system', 'tools']) {
    if (/^[0-9a-f]{16}$/.test(call[key])) row[key] = call[key];
  }
  if (/^(?:gpt-\d{1,2}(?:\.\d{1,2})?|o\d)(?:-(?:sol|terra|astra|luna|mini|nano|pro))?$/.test(call.providerModel)) {
    row.model = call.providerModel;
  }
  if (['agent', 'checkpoint'].includes(call.requestType)) row.requestType = call.requestType;
  if (['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes(call.reasoningEffort)) row.effort = call.reasoningEffort;
  if (['priority', 'ultrafast'].includes(call.requestedServiceTier)) row.requestedServiceTier = call.requestedServiceTier;
  if (RESETS.has(call.stabilityResetReason)) row.stabilityResetReason = call.stabilityResetReason;
  if (call.attemptUsage) {
    row.attemptUsage = call.attemptUsage.map(item => counts(item, ['attempt', 'generation', ...TOKEN_FIELDS]));
  }
  if (call.transportFailures) {
    row.failures = call.transportFailures.map(item => ({
      ...counts(item, ['attempt', 'httpStatus']),
      ...(STAGES.has(item.stage) && { stage: item.stage }),
      ...(RETRIES.has(item.retry) && { retry: item.retry }),
    }));
  }
  return row;
}

function subscriptionHistory(directory) {
  const folder = path.join(directory, 'subscription-usage');
  let day;
  function prune(today) {
    if (!fs.lstatSync(folder).isDirectory()) throw new Error('Invalid subscription diagnostics directory');
    const cutoff = new Date(Date.parse(today) - 6 * DAY_MS).toISOString().slice(0, 10);
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const date = LOG_NAME.exec(entry.name)?.[1];
      if (entry.isFile() && date && date < cutoff) fs.unlinkSync(path.join(folder, entry.name));
    }
    day = today;
  }

  function report(error) {
    console.error('无法写入或清理订阅用量诊断：', error.code || 'INTERNAL_ERROR');
  }

  try {
    if (fs.existsSync(folder)) prune(new Date().toISOString().slice(0, 10));
  } catch (error) {
    report(error);
  }

  function append(call) {
    try {
      const today = call.at.slice(0, 10);
      if (day !== today) {
        fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
        prune(today);
      }
      const file = path.join(folder, today + '.jsonl');
      const line = JSON.stringify(record(call)) + '\n';
      const current = fs.lstatSync(file, { throwIfNoEntry: false });
      if (current && !current.isFile()) throw new Error('Invalid subscription diagnostics file');
      if (current && current.size + Buffer.byteLength(line) > FILE_BYTES) {
        fs.renameSync(file, path.join(folder, today + '.1.jsonl'));
      }
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch (error) {
      report(error);
    }
  }

  return { append };
}

module.exports = { subscriptionHistory };
