'use strict';

const fs = require('node:fs');

// Missing files read as undefined; unreadable or malformed files still fail.
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  return JSON.parse(text);
}

module.exports = { readJson };
