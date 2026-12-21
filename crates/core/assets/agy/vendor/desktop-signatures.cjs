'use strict';

const fs = require('node:fs');

const INSERT_STATE = 'INSERT INTO signature_states (value) VALUES (?)';
const LINK_STATE = 'INSERT INTO signatures (key, state_id) VALUES (?, ?)';
const FIND_STATE = `
  SELECT signatures.state_id AS id, signature_states.value
  FROM signatures LEFT JOIN signature_states ON signatures.state_id = signature_states.id
  WHERE signatures.key = ?
`;

function transact(database, run) {
  database.exec('BEGIN IMMEDIATE');
  try {
    run();
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function migrate(database, oldEntries) {
  database.exec(`
    CREATE TABLE signature_states (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE signatures (key TEXT PRIMARY KEY, state_id INTEGER) WITHOUT ROWID;
    CREATE INDEX signatures_state_id ON signatures (state_id);
  `);
  const save = database.prepare(INSERT_STATE);
  const link = database.prepare(LINK_STATE);
  const ids = new Map();
  for (const [key, value] of oldEntries) {
    if (!key.startsWith('v2:')) continue;
    if (value !== null && !ids.has(value)) ids.set(value, save.run(value).lastInsertRowid);
    link.run(key, value === null ? null : ids.get(value));
  }
}

function writer(database) {
  const find = database.prepare(FIND_STATE);
  const save = database.prepare(INSERT_STATE);
  const link = database.prepare(LINK_STATE);
  const invalidate = database.prepare('UPDATE signatures SET state_id = NULL WHERE key = ?');
  const drop = database.prepare(`
    DELETE FROM signature_states WHERE id = ? AND NOT EXISTS (SELECT 1 FROM signatures WHERE state_id = ?)
  `);
  return ({ keys, value }) => {
    const references = keys.map(key => ({ key, current: find.get(key) }));
    let id = references.find(({ current }) => current?.value === value)?.current.id;
    const invalidated = new Set();
    for (const { key, current } of references) {
      if (!current) {
        id ??= save.run(value).lastInsertRowid;
        link.run(key, id);
      } else if (current.id !== null && current.value !== value) {
        invalidate.run(key);
        invalidated.add(current.id);
      }
    }
    for (const id of invalidated) drop.run(id, id);
  };
}

class DesktopSignatures {
  constructor(legacyFile, readLegacy) {
    this.file = legacyFile + '.sqlite3';
    this.readLegacy = readLegacy;
  }

  initialize(database) {
    const version = database.prepare('PRAGMA user_version');
    if (version.get().user_version !== 0) return;
    transact(database, () => {
      if (version.get().user_version !== 0) return;
      migrate(database, this.readLegacy());
      database.exec('PRAGMA user_version = 1');
    });
  }

  open() {
    const DatabaseSync = process.getBuiltinModule('node:sqlite')?.DatabaseSync;
    if (!DatabaseSync) throw new Error('桌面会话需要带 SQLite 的 Lab 运行环境才能保存或恢复模型签名。');
    fs.closeSync(fs.openSync(this.file, 'a', 0o600));
    const database = new DatabaseSync(this.file);
    try {
      database.exec('PRAGMA busy_timeout = 1000');
      this.initialize(database);
      return database;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  lookup() {
    const database = this.open();
    try {
      database.exec('BEGIN');
      const find = database.prepare(FIND_STATE);
      return { get: key => find.get(key)?.value, close: () => database.close() };
    } catch (error) {
      database.close();
      throw error;
    }
  }

  write(entries) {
    const database = this.open();
    try {
      // Different provider states at one position are permanently ambiguous, including
      // when two windows regenerate the same turn. ID and history keys share one state.
      const save = writer(database);
      transact(database, () => {
        for (const entry of entries) save(entry);
      });
    } finally {
      database.close();
    }
  }
}

module.exports = { DesktopSignatures };
