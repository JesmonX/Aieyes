'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readJson } = require('./json-file.cjs');

// Google-mode CLI supports Node 22 releases that predate built-in SQLite. Its processes
// share the CLI lock for migration and writes, and read only the keys a conversation uses.
class CliSignatures {
  constructor(file, withLock) {
    this.file = file;
    this.withLock = withLock;
    this.directory = file + '.entries';
    this.migrated = path.join(this.directory, 'migrated');
  }

  keyFile(key) {
    const history = /^v2:history:([a-f0-9]{64})$/.exec(key);
    // Call IDs come from the provider; the digest makes them safe, fixed-size filenames.
    const name = history?.[1] ?? createHash('sha256').update(key).digest('hex');
    return path.join(this.directory, name.slice(0, 2), name.slice(2) + '.json');
  }

  store(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + '.tmp';
    // The CLI lock excludes other writers. Atomic replacement also permits readers to
    // finish opening an existing version as a different terminal writes the new one.
    fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(temporary, file);
  }

  initialize() {
    if (fs.existsSync(this.migrated)) return;
    for (const [key, signature] of readJson(this.file) || []) {
      if (key.startsWith('v2:')) this.store(this.keyFile(key), signature);
    }
    // A stopped migration leaves no marker, so each old entry is reinstalled on restart.
    this.store(this.migrated, true);
  }

  prepare() {
    if (!fs.existsSync(this.migrated)) return this.withLock(this.file, () => this.initialize());
  }

  get(key) {
    return readJson(this.keyFile(key));
  }

  write(entries) {
    return this.withLock(this.file, () => {
      this.initialize();
      for (const { keys, value } of entries) {
        const additions = [];
        for (const key of keys) {
          const file = this.keyFile(key);
          const known = readJson(file);
          if (known === undefined) additions.push(file);
          else if (known !== null && known !== value) this.store(file, null);
        }
        // A regenerated reply may create ambiguity at an existing history position.
        // Invalidate before publishing new references and before sending the reply.
        for (const file of additions) this.store(file, value);
      }
    });
  }
}

module.exports = { CliSignatures };
