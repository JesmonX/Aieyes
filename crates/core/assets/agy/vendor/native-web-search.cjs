'use strict';

// search_web is executed by AGY, not the external provider. The CLI's local
// Gemini client has only a loopback key and no native Google search backend.
const SEARCH_TOOL = 'search_web';
const LOCAL_SEARCH_HINT = '当前 CLI 处于 local 模式。请运行 agy-lab mode google 后重新启动会话，可继续选择 GPT。';

// Only modify the fresh, local CLI request. Do not change an earlier tool call
// or result in contents, an MCP tool, or the desktop's native Gemini key mode.
function prepareLocalTools(request) {
  if (!Array.isArray(request.tools)) return;
  let removed = false;
  let remaining = 0;
  for (const group of request.tools) {
    const tools = group?.functionDeclarations;
    if (!Array.isArray(tools)) continue;
    const kept = tools.filter(tool => tool?.name !== SEARCH_TOOL);
    if (kept.length !== tools.length) {
      group.functionDeclarations = kept;
      removed = true;
    }
    remaining += kept.length;
  }
  if (!removed) return;

  const config = request.toolConfig?.functionCallingConfig;
  const allowed = config?.allowedFunctionNames;
  if (Array.isArray(allowed) && allowed.includes(SEARCH_TOOL)) {
    config.allowedFunctionNames = allowed.filter(name => name !== SEARCH_TOOL);
    // An empty allowlist normally means every tool. Never widen a restricted turn.
    if (!config.allowedFunctionNames.length) remaining = 0;
  }
  if (!remaining && config?.mode === 'ANY') return LOCAL_SEARCH_HINT;
  if (!remaining && config) config.mode = 'NONE';
}

module.exports = { SEARCH_TOOL, LOCAL_SEARCH_HINT, prepareLocalTools };
