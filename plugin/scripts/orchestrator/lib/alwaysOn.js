// =============================================================
// alwaysOn.js: the six safety guards that are always on in the code, whatever queue.config.json says
// (SAFETY-ALWAYS-ON-1, owner 14.12, SETTINGS-PRUNE-1 section 3).
//
// Why: each of these was a switch a config could set off, and off was a weakened guard. Now the readers no longer look
// at the key: a config that still sets one off keeps loading, the guard still acts, and doctor names the keys in one
// INFO line (infoLine) so the owner can take them out. `settings set` refuses the off value (refusal).
//
// The readers (each on its own, each with its own test):
//   agentPushBlock.enabled    lib/agentPushBlock.js enabledIn (fill, start, resume, prepare-track, doctor)
//   controlFiles.guard        hook-write-guard.mjs controlAnswer (the file tools)
//   controlFiles.fingerprint  cli/tracks.mjs recordControlFp (start, fill); cli/merge/receive.mjs compares it
//   guards.stateFiles         hook-write-guard.mjs (the state file rule and the gate budget log)
//   mergeGuard.mode           cli/merge.mjs batch plan (the guard stop sends the task solo)
//   share.trackingGuard       cli/merge/mergeChecks.mjs and the batch plan in cli/merge.mjs (a merge that carries a
//                             private file stops)
// Still read elsewhere (SAFETY-ALWAYS-ON-1 round 1 did not own them): hook-push-guard.mjs (controlFiles.guard for a
// shell write, share.trackingGuard for a push, through lib/pushGuard.js) and merge-track.mjs (mergeGuard.mode).
//
// Pure: no I/O. Tested in tests/orchestrator/lib/__tests__/alwaysOnGuards.test.ts.
// =============================================================
'use strict';

/** The keys, the value that used to switch each one off (any other value never weakened it) and the value in force. */
const ALWAYS_ON = Object.freeze([
  Object.freeze({ key: 'agentPushBlock.enabled', off: false, on: true }),
  Object.freeze({ key: 'controlFiles.guard', off: false, on: true }),
  Object.freeze({ key: 'controlFiles.fingerprint', off: false, on: true }),
  Object.freeze({ key: 'guards.stateFiles', off: false, on: true }),
  Object.freeze({ key: 'mergeGuard.mode', off: 'warn', on: 'stop' }),
  Object.freeze({ key: 'share.trackingGuard', off: 'warn', on: 'stop' }),
]);

const KEYS = Object.freeze(ALWAYS_ON.map((x) => x.key));

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The value at a dotted key, or undefined. */
function valueAt(config, key) {
  let at = config;
  for (const part of key.split('.')) {
    if (!isObject(at)) return undefined;
    at = at[part];
  }
  return at;
}

/** Is `key` one of the six? */
const isAlwaysOn = (key) => KEYS.includes(key);

/** The keys this config still sets off, in the order of ALWAYS_ON. */
function offKeys(config) {
  return ALWAYS_ON.filter((x) => valueAt(config, x.key) === x.off).map((x) => x.key);
}

/** A copy of `config` where each off value of the six is dropped (`set` false) or set to its on value. */
function replaceOff(config, set) {
  if (!isObject(config)) return config;
  const out = { ...config };
  for (const x of ALWAYS_ON) {
    const [top, leaf] = x.key.split('.');
    if (isObject(out[top]) && out[top][leaf] === x.off) {
      const { [leaf]: _dropped, ...rest } = out[top];
      out[top] = set ? { ...rest, [leaf]: x.on } : rest;
    }
  }
  return out;
}

/**
 * The parsed queue.config.json without the off values of the six, so the internal settings line does not name a key
 * the code ignores (infoLine names it instead). The input is never changed.
 */
const withoutOff = (own) => replaceOff(own, false);

/**
 * The config in force (defaults merged) with the six at their on value, as the code reads them, so a view of the
 * settings (doctor's weakened lines) does not call a guard weakened that the code keeps on. The input is never changed.
 */
const inForce = (config) => replaceOff(config, true);

/**
 * The `settings set` refusal for an off value of one of the six, or null when the value is allowed (any other key, or the
 * on value).
 */
function refusal(key, value, cli = 'ravenseat') {
  const x = ALWAYS_ON.find((r) => r.key === key);
  if (!x || value !== x.off) return null;
  return (
    `settings set: ${key} is always on (SAFETY-ALWAYS-ON-1): the code ignores ${JSON.stringify(x.off)}, so it cannot be ` +
    `switched off. Nothing was changed. See ${cli} doctor.`
  );
}

/** Doctor's one INFO line when the config still sets one of the six off, or null. */
function infoLine(config, cli = 'ravenseat') {
  const keys = offKeys(config);
  if (!keys.length) return null;
  const one = keys.length === 1;
  return {
    status: 'INFO',
    message:
      `${keys.join(', ')} ${one ? 'is' : 'are'} set off in queue.config.json, but ${one ? 'this guard is' : 'these guards are'} ` +
      'always on: the value is ignored',
    fix: `take ${one ? 'the key' : 'the keys'} out of queue.config.json; ${cli} doctor then no longer names ${one ? 'it' : 'them'}`,
  };
}

module.exports = { ALWAYS_ON, KEYS, valueAt, isAlwaysOn, offKeys, withoutOff, inForce, refusal, infoLine };
