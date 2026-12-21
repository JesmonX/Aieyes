'use strict';

const { redactErrorText } = require('./error-report.cjs');

const REQUEST_ID_HEADERS = ['x-request-id', 'request-id', 'x-goog-request-id', 'x-ms-request-id', 'x-amzn-requestid'];
const SYSTEM_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

class ModelProviderError extends Error {}

function emptyModelOutputError() {
  return Object.assign(new Error('The model returned no text or tool calls'), { code: 'MODEL_OUTPUT_EMPTY' });
}

function errorText(value, apiKey) {
  if (typeof value !== 'string') return '';
  const text = apiKey ? value.replaceAll(apiKey, '[已隐去]') : value;
  return redactErrorText(text).slice(0, 500);
}

function identifier(value, apiKey) {
  if (Number.isSafeInteger(value)) return String(value);
  if (typeof value !== 'string' || !/^[a-z\d_.:[\]-]{1,128}$/i.test(value) || (apiKey && value.includes(apiKey))) return '';
  return errorText(value, apiKey);
}

function systemCode(value, apiKey) {
  return typeof value === 'string' && SYSTEM_ERROR_CODE.test(value) ? identifier(value, apiKey) : '';
}

function modelFailureMessage(error, apiKey) {
  if (error instanceof ModelProviderError) return error.message;
  const message = errorText(error?.message, apiKey) || '模型请求失败。';
  const cause = error?.cause;
  const parts = [systemCode(error?.code, apiKey), identifier(cause?.code, apiKey), errorText(cause?.message, apiKey)];
  return [message, ...new Set(parts.filter(part => part && !message.includes(part)))].join(' · ');
}

function upstreamProblem(body) {
  let problem = Array.isArray(body) && body.length === 1 ? body[0] : body;
  for (let i = 0; i < 4; i++) {
    const nested = problem?.error ?? problem?.detail ?? problem?.response?.error;
    if (!nested) break;
    problem = nested;
  }
  return problem;
}

function isTransientStreamProviderError(body) {
  const problem = body && typeof body === 'object' ? upstreamProblem(body) : undefined;
  if (!problem || typeof problem !== 'object') return false;
  const code = typeof problem.code === 'string' ? problem.code.trim().toLowerCase() : '';
  const type = typeof problem.type === 'string' ? problem.type.trim().toLowerCase() : '';
  if (code === 'server_error') return !type || type === 'server_error';
  return !code && type === 'server_error';
}

function withProviderDetails(error, response, body, apiKey, diagnostics = []) {
  if (error instanceof ModelProviderError) return error;
  const message = modelFailureMessage(error, apiKey);
  const problem = body && typeof body === 'object' ? upstreamProblem(body) : undefined;
  const requestId = [
    ...REQUEST_ID_HEADERS.map(name => response.headers.get(name)),
    body?.request_id, body?.requestId, body?.response?.request_id, body?.response?.requestId,
    problem?.request_id, problem?.requestId,
  ].map(value => identifier(value, apiKey)).find(Boolean);
  const code = identifier(typeof problem === 'string' ? problem : problem?.code, apiKey);
  const fields = [
    ['code', code],
    ['type', identifier(problem?.type, apiKey)],
    ['status', identifier(problem?.status, apiKey)],
    ['param', identifier(problem?.param, apiKey)],
    ['request_id', requestId],
  ];
  const description = errorText(typeof problem === 'string' && !code ? problem : problem?.message, apiKey);
  const status = response.status && `HTTP ${response.status}`;
  const extras = status && !message.includes(status) ? [status] : [];
  extras.push(...diagnostics);
  for (const [label, value] of fields) {
    if (value) extras.push(`${label}=${value}`);
  }
  if (description && !message.includes(description)) extras.push(description);
  return Object.assign(new ModelProviderError([message, ...extras].join(' · ')), {
    code: error.code,
    ...(error.syscall && { syscall: error.syscall }),
    ...(error.cause && { cause: error.cause }),
    ...(error.transientStream === true && { transientStream: true }),
    ...(error.transientStreamFailure === true && { transientStreamFailure: true }),
    ...(error.downstreamFailure === true && { downstreamFailure: true }),
  });
}

module.exports = { ModelProviderError, emptyModelOutputError, modelFailureMessage, upstreamProblem, isTransientStreamProviderError, withProviderDetails };
