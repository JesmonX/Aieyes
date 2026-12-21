'use strict';

const { groupsFor, MODEL_PREFIX } = require('./native-models.cjs');

const ROLE_FLAG = 'orchestrator-model-roles';
const ROLE_SELECTION_FLAG = 'enable-orchestrator-model-selection';
const EFFORT_SUFFIX = /-(?:low|medium|high|xhigh|max)(?:-effort)?$/;
const ORCHESTRATOR_ROW = /^(?:gemini-pro-coordinator$|gemini-pro-orchestrator(?:-|$))/;
const CUSTOM_PROVIDERS = new Set(['Custom', 'MODEL_PROVIDER_CUSTOM']);
const INELIGIBLE_MODELS = new Set(['MODEL_UNSPECIFIED', 'MODEL_GOOGLE_GEMINI_INTERNAL_BYOM']);
// Keep Lab's desktop and CLI language services on the Cloud Code transport so the local
// proxy sees experiment polls and generations. Desktop role selection stays in the renderer.
const AICODE_ROUTING = new Set([
  'use-aicode-mendel', 'shadow-call-aicode-mendel', 'use-aicode-jetski-endpoint',
  'use-aicode-preprod-endpoint', 'enable-inference-traffic-migration', 'shadow-call-aicode-models',
]);

function disableAicodeRouting(document) {
  for (const item of document?.flags ?? []) {
    if (AICODE_ROUTING.has(item?.name) && item.boolValue === true) item.boolValue = false;
  }
  return document;
}

function labModelNames(connections) {
  return connections.flatMap(groupsFor).flatMap(({ group, variants }) => [group, ...variants.map(variant => variant.id)]);
}

function nativeModelNames(catalogue) {
  const { agentModelSorts = [], models = {} } = catalogue;
  // The CLI builds its normal model choices from the Agent sorts, including their later groups.
  const ids = agentModelSorts.flatMap(sort => (sort.groups ?? []).flatMap(group => group.modelIds ?? []));
  return ids.filter(id => {
    if (id.startsWith(MODEL_PREFIX) || ORCHESTRATOR_ROW.test(id)) return false;
    const entry = Object.hasOwn(models, id) && models[id];
    return entry?.model && !entry.disabled && !INELIGIBLE_MODELS.has(entry.model) && !CUSTOM_PROVIDERS.has(entry.modelProvider);
  }).map(id => id.replace(EFFORT_SUFFIX, ''));
}

function catalogueFailureReason(error) {
  if (error.code === 'CLOUD_CATALOGUE_PROJECT_MISSING') return '缺少 Google 项目';
  if (error.name === 'TimeoutError') return '读取超时';
  if (Number.isInteger(error.statusCode)) return `HTTP ${error.statusCode}`;
  if (error instanceof SyntaxError) return '响应格式无效';
  if (error.code === 'ERR_BUFFER_TOO_LARGE') return '响应过大';
  return '连接或读取失败';
}

async function allowLabRoles(document, connections, fetchCatalogue) {
  disableAicodeRouting(document);
  const flag = document?.flags?.find(item => item?.name === ROLE_FLAG && typeof item.stringValue === 'string');
  if (!flag) return document;
  const roles = JSON.parse(flag.stringValue);
  const roleKeys = ['orchestrators', 'executors'];
  if (!roleKeys.every(key => Array.isArray(roles?.[key]) && roles[key].every(name => typeof name === 'string'))) {
    throw new Error(`Unsupported ${ROLE_FLAG} flag`);
  }
  const names = labModelNames(connections);
  if (fetchCatalogue && document.flags.some(item => item?.name === ROLE_SELECTION_FLAG && item.boolValue === true)) {
    try {
      names.push(...nativeModelNames(await fetchCatalogue()));
    } catch (error) {
      console.error(`无法读取 Orchestrator 的 Google 模型目录（${catalogueFailureReason(error)}），已保留原有角色候选和第三方模型。`);
    }
  }
  for (const key of roleKeys) {
    roles[key] = [...new Set([...roles[key], ...names])];
  }
  flag.stringValue = JSON.stringify(roles);
  return document;
}

module.exports = { allowLabRoles, disableAicodeRouting };
