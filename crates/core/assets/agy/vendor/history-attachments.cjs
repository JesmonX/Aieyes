'use strict';

const { classifyInlineAttachment } = require('./provider-wire.cjs');

// A single prompt can span adjacent user entries. Tool results may have either
// role and belong to the preceding call, not a new prompt.
function completedEnd(contents) {
  let awaitingPrompt = false;
  for (let i = contents.length - 1; i >= 0; i--) {
    const { role, parts } = contents[i];
    if (role === 'model' || (parts?.length && parts.every(part => part.functionResponse))) {
      if (awaitingPrompt) return i + 1;
    } else if ((!role || role === 'user') && parts?.length) {
      awaitingPrompt = true;
    }
  }
  return 0;
}

function adaptParts(parts, supportsImages) {
  if (!parts) return;
  for (const [index, part] of parts.entries()) {
    if (part.functionResponse) {
      adaptParts(part.functionResponse.parts, supportsImages);
      continue;
    }
    if (!part.fileData && !part.inlineData) continue;
    if (part.inlineData) {
      const { kind } = classifyInlineAttachment(part.inlineData.mimeType);
      if (kind === 'text' || (kind === 'image' && supportsImages)) continue;
    }
    parts[index] = { text: '\n[Earlier attachment omitted: unavailable to the selected model.]\n' };
  }
}

// Only called on the route's private copy after signature restoration. Neither
// the host history nor the current prompt is rewritten.
function adaptHistoryAttachments(contents, supportsImages) {
  if (!contents?.length) return;
  const end = completedEnd(contents);
  for (let i = 0; i < end; i++) adaptParts(contents[i].parts, supportsImages);
  // The last result may share a user entry with the new prompt. Its nested
  // attachments still belong to the preceding call, unlike direct uploads.
  if (!end) return;
  for (const part of contents[end].parts || []) {
    if (part.functionResponse) adaptParts(part.functionResponse.parts, supportsImages);
  }
}

module.exports = { adaptHistoryAttachments };
