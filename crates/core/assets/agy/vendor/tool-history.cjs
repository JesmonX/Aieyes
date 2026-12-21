'use strict';

function matchToolResults(calls, results) {
  const callsById = Map.groupBy(calls.filter(call => call.hostId), call => call.hostId);
  const resultsById = Map.groupBy(results.filter(result => result.id), result => result.id);
  const matches = new Array(results.length);
  const unresolved = new Map();
  for (const [index, result] of results.entries()) {
    const candidates = callsById.get(result.id);
    if (candidates) {
      if (candidates.length === 1 && resultsById.get(result.id).length === 1 &&
          (!result.name || result.name === candidates[0].name)) matches[index] = candidates[0];
      continue;
    }
    if (!unresolved.has(result.name)) unresolved.set(result.name, []);
    unresolved.get(result.name).push(index);
  }
  if (!unresolved.size) return matches;
  const available = calls.filter(call => !call.hostId ||
    (callsById.get(call.hostId).length === 1 && !resultsById.has(call.hostId)));
  const byName = Map.groupBy(available, call => call.name);
  for (const [name, indexes] of unresolved) {
    const group = byName.get(name) ?? [];
    // Extra results make inference unsafe, including when only one of them carries an ID.
    if (indexes.length > group.length) continue;
    const identified = indexes.filter(i => results[i].id);
    const anonymous = group.filter(call => !call.hostId);
    if (identified.length > anonymous.length || identified.some(i => resultsById.get(results[i].id).length !== 1)) continue;
    if (identified.length === 1 && anonymous.length === 1) matches[identified[0]] = anonymous[0];
    // An identified result can only consume a call with a missing ID. If all such
    // calls are reserved, a single remaining named call can still be paired.
    const remaining = identified.length === anonymous.length ? group.filter(call => call.hostId) : group;
    if (remaining.length !== 1 || indexes.length - identified.length !== 1) continue;
    matches[indexes.find(i => !results[i].id)] = remaining[0];
  }
  return matches;
}

module.exports = { matchToolResults };
