'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Native enum MODEL_PLACEHOLDER_M<n> has numeric value 1000 + n.
// Preserve the original picker range and steer new execution windows into
// the extension first. Its lowest 64 slots stay available for future picks
// even if the old range is already full of permanent bindings.
const FIRST = 800;
const EXEC_FIRST = FIRST + 64;
const LEGACY_FIRST = 1200;
const LAST = 1650;

function placeholderNumber(value) {
  if (Number.isInteger(value)) return value - 1000;
  const match = /^MODEL_PLACEHOLDER_M(\d+)$/.exec(value || '');
  return match ? Number(match[1]) : undefined;
}

function freeSlots(taken) {
  let normal = LEGACY_FIRST, reserve = EXEC_FIRST - 1, shared = LEGACY_FIRST - 1;
  function picker() {
    while (normal <= LAST && taken.has(normal)) normal++;
    if (normal <= LAST) return normal++;
  }
  function overflow() {
    while (shared >= EXEC_FIRST && taken.has(shared)) shared--;
    if (shared >= EXEC_FIRST) return shared--;
  }
  function standby() {
    while (reserve >= FIRST && taken.has(reserve)) reserve--;
    if (reserve >= FIRST) return reserve--;
  }
  return {
    regular: () => picker() ?? standby() ?? overflow(),
    executor: () => overflow() ?? picker(),
  };
}

class SlotTable {
  constructor(file) {
    this.file = file;
    this.state = {};
  }

  readState() {
    if (!this.file) return this.state;
    return fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
  }

  saveState(state) {
    if (!this.file) {
      this.state = state;
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  assign(ids, reserved, companionsFor) {
    const { officialSlots = [], ...bindings } = this.readState();
    const official = new Set(officialSlots);
    for (const slot of reserved) {
      if (slot >= FIRST && slot <= LAST) official.add(slot);
    }
    // Native preferences store enums, so retired slots must not point to a different Lab variant.
    const free = freeSlots(new Set([...official, ...Object.values(bindings)]));
    const active = {};
    let changed = official.size !== officialSlots.length;

    function bind(id, next) {
      const saved = bindings[id];
      if (saved !== undefined && !official.has(saved)) {
        active[id] = saved;
        return;
      }
      const slot = next();
      if (slot === undefined) return;
      active[id] = bindings[id] = slot;
      changed = true;
    }

    for (const id of ids) bind(id, free.regular);
    if (companionsFor) {
      for (const id of companionsFor(active)) bind(id, free.executor);
    }
    if (changed) this.saveState({ ...bindings, officialSlots: [...official] });
    return active;
  }
}

module.exports = { SlotTable, placeholderNumber };
