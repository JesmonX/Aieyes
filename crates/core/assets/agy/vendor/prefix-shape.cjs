'use strict';

// Describes the cacheable prefix of an external request without keeping its text: the system
// prompt as one short hash per paragraph and each tool as its name plus a definition hash.
// Comparing two shapes shows which paragraphs or tools changed between calls.
const { createHash } = require('node:crypto');
const { orderedJsonValue } = require('./canonical-json.cjs');
const { plainSystemInstructionText } = require('./provider-wire.cjs');

const SECTION_LABELS = new Set(['<identity>', '# Task Context']);

function digest(...values) {
  const hash = createHash('sha256');
  for (const value of values) hash.update(JSON.stringify(value ?? null)).update('\0');
  return hash.digest('hex').slice(0, 16);
}

function labelOf(paragraph) {
  const first = paragraph.trimStart().split('\n', 1)[0].trim();
  return SECTION_LABELS.has(first) ? first : undefined;
}

function systemText(systemInstruction) {
  const parts = systemInstruction?.parts || [];
  return plainSystemInstructionText(parts) ?? parts.map(part => part.text || '').join('\n\n');
}

function systemSections(systemInstruction) {
  const text = systemText(systemInstruction);
  return text.split(/\n\s*\n/).filter(paragraph => paragraph.trim()).map(paragraph => {
    const section = { hash: digest(paragraph).slice(0, 8), length: paragraph.length };
    const label = labelOf(paragraph);
    if (label) section.label = label;
    return section;
  });
}

function toolList(tools) {
  return (tools || []).flatMap(group => group.functionDeclarations || [])
    .map(declaration => ({ name: declaration.name, hash: digest(orderedJsonValue(declaration)).slice(0, 8) }));
}

function prefixShape(request) {
  return {
    system: digest(systemText(request.systemInstruction)),
    tools: digest(orderedJsonValue(request.tools)),
    systemSections: systemSections(request.systemInstruction),
    toolList: toolList(request.tools),
  };
}

module.exports = { prefixShape, digest };
