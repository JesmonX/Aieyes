'use strict';

const MAX_DEPTH = 24;
const MAX_VALUES = 64;
const SENSITIVE_KEY = /project|email|user|account|secret|password|credential|cookie|session|^auth|(?:access|refresh|id|auth|bearer|oauth)_?token|(?:api|private|access)_?key/i;
const ROLE_VALUE = new Set(['user', 'model', 'function', 'system', 'tool']);
const ROLE_PATHS = new Set(['.request.contents[].role', '.request.systemInstruction.role', '.response.candidates[].content.role']);
const ENUM_PATHS = new Set(['.request.toolConfig.functionCallingConfig.mode', '.response.candidates[].finishReason']);
const TOOL_PATHS = new Set([
  '.request.tools[].functionDeclarations[].name',
  '.request.contents[].parts[].functionCall.name', '.request.contents[].parts[].functionResponse.name',
  '.response.candidates[].content.parts[].functionCall.name',
]);
const MODEL_FIELDS = /^\.models\..+\.(?:displayName|model|apiProvider|modelProvider|maxTokens|maxOutputTokens|supportsImages|supportsThinking|recommended)$/;

// Keys of user-defined maps can themselves be paths, addresses or conversation text.
const OPAQUE = /\.(?:functionCall\.(?:args|arguments)|functionResponse\.response|parameters(?:JsonSchema)?|response(?:Json)?Schema|labels|metadata|properties)$/i;

function newShape() {
  return { types: new Set(), values: new Map(), fields: new Map(), items: undefined };
}

function keepValue(context, value) {
  if (context.sensitive) return false;
  if (context.catalogue && MODEL_FIELDS.test(context.path)) {
    return typeof value !== 'string' || value.length <= 200;
  }
  if (typeof value !== 'string') return false;
  if (ROLE_PATHS.has(context.path)) return ROLE_VALUE.has(value);
  if (ENUM_PATHS.has(context.path)) return /^[A-Z][A-Z0-9_]{1,63}$/.test(value);
  return TOOL_PATHS.has(context.path);
}

function addShape(shape, value, context) {
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  shape.types.add(type);
  if (context.depth >= MAX_DEPTH || OPAQUE.test(context.path)) return;
  if (type === 'array') {
    shape.items ??= newShape();
    for (const item of value) addShape(shape.items, item, { ...context, path: context.path + '[]', depth: context.depth + 1 });
    return;
  }
  if (type === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (!shape.fields.has(key)) shape.fields.set(key, newShape());
      addShape(shape.fields.get(key), child, {
        ...context, path: `${context.path}.${key}`, depth: context.depth + 1,
        sensitive: context.sensitive || SENSITIVE_KEY.test(key),
      });
    }
    return;
  }
  if (type === 'null' || !keepValue(context, value)) return;
  if (!shape.values.has(type)) shape.values.set(type, new Set());
  const values = shape.values.get(type);
  if (values.size < MAX_VALUES) values.add(value);
}

function serializeShape(shape) {
  const type = [...shape.types].sort().join('|');
  if (!shape.values.size && !shape.fields.size && !shape.items) return type;
  const out = { type };
  if (shape.values.size) out.values = Object.fromEntries([...shape.values].map(([name, set]) => [name, [...set]]));
  if (shape.fields.size) out.fields = Object.fromEntries([...shape.fields].map(([key, child]) => [key, serializeShape(child)]));
  if (shape.items) out.items = serializeShape(shape.items);
  return out;
}

// Older CLI runs may already have stored a detailed shape. Filter the in-memory
// export copy only, leaving the source inventory and any active writer alone.
function redactStoredShape(shape, path = '', depth = 0) {
  if (!shape || typeof shape !== 'object') return shape;
  if (depth >= MAX_DEPTH || OPAQUE.test(path)) return shape.type;
  if (shape.items) shape.items = redactStoredShape(shape.items, path + '[]', depth + 1);
  for (const [key, child] of Object.entries(shape.fields || {})) {
    shape.fields[key] = redactStoredShape(child, path + '.' + key, depth + 1);
  }
  return shape;
}

module.exports = { newShape, addShape, serializeShape, redactStoredShape };
