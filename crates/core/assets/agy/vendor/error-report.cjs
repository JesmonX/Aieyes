'use strict';

const MAX_INPUT_CHARS = 32_768;
const MAX_TEXT_CHARS = 6_000;
const HIDDEN = '[已隐去]';
const HIDDEN_DUMP = '[已隐去原始内容]';
const TRUNCATED = '[内容已截断]';
const ERROR_CODE = /^[\w.:-]{1,64}$/;
const REQUEST_ID = /^[\w.:-]{1,128}$/;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

const RAW_DUMP = /(?<line>^[ \t]*(?:tool[-_ ]+(?:result|output)|prompt|messages|contents|input)[ \t]*[:=])|\b(?:raw[-_ ]+(?:request|response)(?:[-_ ]+(?:headers|body|payload))?|(?:request|response)[-_ ]+(?:headers|body|payload))\s*[:=]|\b(?<parameter>(?:tool[-_ ]+(?:result|output)|prompt|messages|contents|input)\s*[:=])\s*["'{\[]|<(?:!doctype\s+html|html|head|body)\b|\{\s*"[^"\r\n]{1,128}"\s*:/im;
const SHERLOG_HEADERS = /^Sherlog:[ \t]*\nTraceID:[ \t]*(?:0x)?[\da-f]*[ \t]*\nHeaders:[ \t]*(?=\{)/im;
const SECRET = /(\b(?:proxy[-_ ]?authorization|authorization|(?:(?:x[-_])?(?:goog[-_]|openai[-_]|anthropic[-_])?)api[-_ ]?key(?: provided)?|(?:access|refresh|id|oauth|bearer)[-_ ]?token|client[-_ ]?secret|password)\b["']?[ \t]*(?:[:=][ \t]*|\bis[ \t]+))(?:(?:Bearer|Basic)[ \t]+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|\[已隐去\]|[^\s,;)\]}>]+)/gi;
const TOKEN = /\b(?:sk-[\w-]{8,}|(?:gsk_|sess-|xai-)[\w-]{8,}|ya29\.[\w.-]{8,}|AIza[\w-]{25,}|1\/\/[\w-]{8,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,})/g;

function redactUrl(value) {
  try {
    const url = new URL(value);
    // Query strings and fragments may contain signed URLs or auth callbacks.
    return url.origin + url.pathname;
  } catch {
    return '[已隐去网址]';
  }
}

const DATA_URL = /\b(data:[^\s<>"'()[\]{},;]*(?:;[^\s<>"'()[\]{},;]+)*,)(?!\[已隐去\])[^\s<>"'()[\]{}]+/gi;

function redactSummary(value) {
  return value.trim()
    .replace(DATA_URL, '$1' + HIDDEN)
    .replace(/https?:\/\/(?:\[[\da-f:.]+\]|[^\s<>"'()[\]{}])+/gi, redactUrl)
    .replace(/(\b(?:cookie|set-cookie)\b["']?[ \t]*[:=][ \t]*)[^\n]*/gi, '$1' + HIDDEN)
    .replace(SECRET, '$1' + HIDDEN)
    .replace(/\b(?:Bearer[ \t]+[A-Za-z0-9._~+/=-]{8,}|Basic[ \t]+[A-Za-z0-9+/=]{12,})/gi, HIDDEN)
    .replace(TOKEN, HIDDEN)
    .replace(/\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, HIDDEN);
}

function sherlogEnvelope(raw) {
  const headerEnd = raw.indexOf('\n');
  if (headerEnd === -1) return '';
  try {
    JSON.parse(raw.slice(0, headerEnd));
  } catch {
    return '';
  }
  return raw.slice(headerEnd + 1).trimStart();
}

function splitErrorText(value) {
  const input = value.slice(0, MAX_INPUT_CHARS).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  const dump = RAW_DUMP.exec(input);
  const sherlog = SHERLOG_HEADERS.exec(input);
  // The language server puts its headers on a separate line before the provider error.
  if (sherlog && (!dump || sherlog.index < dump.index)) {
    const headerStart = sherlog.index + sherlog[0].length;
    const summaryEnd = sherlog.index + sherlog[0].lastIndexOf('\n');
    return { summary: redactSummary(input.slice(0, summaryEnd)), hasDump: true,
      envelope: sherlogEnvelope(input.slice(headerStart)) };
  }
  const summary = redactSummary(dump ? input.slice(0, dump.index + (dump.groups.line?.length ?? dump.groups.parameter?.length ?? 0)) : input);
  return { summary, hasDump: Boolean(dump), envelope: dump ? input.slice(dump.index) : '' };
}

function diagnosticTag(value, pattern) {
  const tag = Number.isSafeInteger(value) ? String(value) : value;
  if (typeof tag !== 'string' || !pattern.test(tag)) return '';
  return redactSummary(tag) === tag ? tag : '';
}

function formatFields(fields) {
  return fields.filter(([, value]) => value).map(([label, value]) => label + '：' + value);
}

function envelopeDetails(dump) {
  if (!dump.startsWith('{')) return [];
  let payload;
  try {
    payload = JSON.parse(dump);
  } catch {
    return [];
  }
  const error = payload?.error;
  if (!error || typeof error !== 'object') return [];

  const fields = formatFields([
    ['错误码', diagnosticTag(error.code, ERROR_CODE)],
    ['状态', diagnosticTag(error.status, ERROR_CODE)],
    ['请求编号', diagnosticTag(error.request_id ?? error.requestId ?? payload.request_id ?? payload.requestId, REQUEST_ID)],
  ]);
  const message = typeof error.message === 'string' ? splitErrorText(error.message).summary : '';
  return [...fields, message];
}

function redactErrorText(value) {
  if (typeof value !== 'string') return '';
  // Provider errors occasionally append a complete response or request. Retain only known
  // error fields from a JSON envelope; the rest can include echoed prompts and headers.
  const { summary, hasDump, envelope } = splitErrorText(value);
  const sanitized = hasDump ? [summary, ...envelopeDetails(envelope), HIDDEN_DUMP].filter(Boolean).join('\n') : summary;
  if (sanitized.length <= MAX_TEXT_CHARS && (hasDump || value.length <= MAX_INPUT_CHARS)) return sanitized;
  return sanitized.slice(0, MAX_TEXT_CHARS - TRUNCATED.length - 1).trimEnd() + '\n' + TRUNCATED;
}

function reportTime(value) {
  if (!(value instanceof Date) && (typeof value !== 'string' || !ISO_TIME.test(value))) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function reportLabel(value) {
  return redactErrorText(value).split('\n', 1)[0].slice(0, 160);
}

function conversationGroupId(record) {
  return record.rootConversationId || record.parentConversationId || record.conversationId;
}

function errorScopes(records, currentId) {
  const groups = new Map();
  let current = currentId;
  for (const record of records) {
    const id = conversationGroupId(record);
    if (record.conversationId === currentId || record.parentConversationId === currentId) current = id;
    if (!groups.has(id)) {
      groups.set(id, { id, count: 0, latest: record.occurredAt ?? record.observedAt });
    }
    groups.get(id).count++;
  }
  return { current, groups: [...groups.values()] };
}

function isUsefulErrorText(message) {
  return Boolean(message && message !== HIDDEN_DUMP && message !== HIDDEN);
}

function hasErrorDetails({ errorCode, userErrorMessage, shortError, fullError }) {
  return Number.isSafeInteger(errorCode) || (typeof errorCode === 'string' && ERROR_CODE.test(errorCode))
    || [userErrorMessage, shortError, fullError].some(isUsefulErrorText);
}

function formatRecord(record, groupId) {
  const { conversationId, trajectoryId, errorCode, userErrorMessage, shortError, fullError, model, stepIndex } = record;
  const code = diagnosticTag(errorCode, ERROR_CODE);
  const messages = [...new Set([userErrorMessage, shortError, fullError].map(redactErrorText))]
    .filter(isUsefulErrorText);
  if (!code && !messages.length) return '';

  const time = reportTime(record.occurredAt);
  const timeLabel = record.timeSource === 'summary' ? '会话更新时间' : '出错时间';
  const fields = formatFields([
    [time ? timeLabel : '首次记录时间', time || reportTime(record.observedAt)],
    ['步骤记录的模型', reportLabel(model)],
    ['子会话 ID', conversationId !== groupId ? conversationId : ''],
    ['轨迹 ID', trajectoryId !== conversationId ? trajectoryId : ''],
    ['步骤编号', Number.isSafeInteger(stepIndex) && stepIndex >= 0 ? String(stepIndex) : ''],
    ['错误码', code],
  ]);
  const details = messages.length ? ['', '错误详情：', messages.join('\n\n')] : [];
  return [...fields, ...details].join('\n').trimStart();
}

function formatErrorReport(records, { exportedAt, appVersion, platform } = {}) {
  if (!records?.length) return '';
  const groups = new Map();
  for (const record of records) {
    const groupId = conversationGroupId(record);
    const entry = formatRecord(record, groupId);
    if (!groupId || !entry) continue;
    const group = groups.get(groupId);
    if (group) group.push(entry);
    else groups.set(groupId, [entry]);
  }
  if (!groups.size) return '';

  const fields = formatFields([
    ['导出时间', reportTime(exportedAt)],
    ['应用版本', reportLabel(appVersion)],
    ['平台', reportLabel(platform)],
  ]);
  const header = ['Antigravity Lab 错误报告', ...fields].join('\n');
  const sections = Array.from(groups, ([id, entries]) => ['会话 ID：' + id, ...entries].join('\n\n'));
  return [header, ...sections].join('\n\n') + '\n';
}

module.exports = { redactErrorText, formatErrorReport, conversationGroupId, errorScopes, hasErrorDetails };
