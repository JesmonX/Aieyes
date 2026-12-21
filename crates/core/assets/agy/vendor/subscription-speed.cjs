'use strict';

// Standard omits service_tier. Ultra Fast is subscription-only.
const SUBSCRIPTION_SPEEDS = [
  { id: 'fast', field: 'fastMode', label: 'Fast', requestTier: 'priority' },
  { id: 'ultrafast', field: 'ultraFastMode', label: 'Ultra Fast', requestTier: 'ultrafast' },
];

function subscriptionSpeed(id) {
  return SUBSCRIPTION_SPEEDS.find(speed => speed.id === id);
}

// A model code can follow a relay label, but an arbitrary GPT substring is not enough.
const GPT_MODEL_PATTERN = /(?<![a-z0-9])(?:chat)?gpt[-.\s_]*(?:[4-9]|[1-9]\d)|(?:^|[\/\]\)】:\s])o[1-9](?:[-.\s_](?:mini|pro|preview|deep-research|\d{4}-\d{2}-\d{2})|$)|(?<![a-z0-9])codex[-.\s_]*(?:mini|\d)/i;
const RESPONSE_SERVICE_TIERS = new Set(['auto', 'default', 'flex', 'scale', 'fast', 'priority', 'ultrafast']);
const API_SPEEDS = SUBSCRIPTION_SPEEDS.slice(0, 1);

function isGptSpeedConnection(connection) {
  return GPT_MODEL_PATTERN.test(String(connection?.model || '').trim());
}

function speedsFor(connection) {
  if (connection?.wireApi === 'anthropic' || connection?.wireApi === 'gemini') return [];
  if (connection?.authType === 'siwc') return SUBSCRIPTION_SPEEDS;
  return isGptSpeedConnection(connection) ? API_SPEEDS : [];
}

function supportsSpeed(connection, selectionOrField) {
  return speedsFor(connection).some(speed => speed.id === selectionOrField || speed.field === selectionOrField);
}

function requestServiceTier(connection, selection) {
  if (!selection || !supportsSpeed(connection, selection)) return undefined;
  return subscriptionSpeed(selection)?.requestTier;
}

module.exports = { SUBSCRIPTION_SPEEDS, RESPONSE_SERVICE_TIERS, subscriptionSpeed, speedsFor, supportsSpeed, requestServiceTier };
