// =============================================================
// guardLog.js: the guards log what they decide (plans/ekstern-saas-vurdering-2026-11-15.md, bolk 6, measurement only).
//
// Why: an override or a denial that leaves no row cannot be measured. The owner decided to measure for two weeks how
// often the guards stop or ask before deciding on approval with presence (bolk 10), and a track that keeps hitting a
// guard is worth a look whatever the reason. So every deny and ask from the push guard (hook-push-guard.mjs), the write
// guard (hook-write-guard.mjs) and the read guard (hook-read-guard.mjs) appends one row to the time log:
//   { time, wave: "guard", track: <task id or null>, event: "guard-deny"|"guard-ask"|"guard-log"|"guard-slow",
//     guard: "push"|"write"|"read"|"secrets"|"prompt-shape"|"owner-first"|"owner-ack"|"track-end", rule, agent_type ("main" for the main session), agent_id?, ms? }
// guard-log is an allowed read of secrets that is logged (guards.secretReads "log", lib/secretReads.js).
// Never the command, a path or a file's content: the rule is a short word the guard sets, cut to [a-z0-9-] here, so a
// command text cannot ride along even by mistake. That is also why the literal redaction of the project's .env values
// (lib/secretLiterals.js) has nothing to remove here: no agent text is in a row.
// Where: the time log (config().timeLog, in the data folder, gitignored), so the rows rotate with it once a month
// (lib/timeLogArchive.js, history.rotateTimeLog) and every reader of the log can count them. A row is about 150 bytes;
// a busy day with a hundred denials adds 15 KB.
// counts() is what doctor (row "guards") and the board's Statistics tab show per track. outsideCli() finds a weakened
// setting that no `setting-weakened` row explains: queue.config.json was edited by hand or by an agent, which receive
// and doctor log once as "config-changed-outside-cli".
// guardLog.enabled false: no deny or ask rows (the override rows force-merged and config-changed-outside-cli stay, like
// the other override rows). Turning it off is a weakened guard: the decisions can no longer be seen afterwards.
// Run time (HOOK-TIMEOUT): the push and write guards put their own run time on every row they write (`ms`, whole
// milliseconds from node's start), and a run that decided nothing but took SLOW_MS or more writes one "guard-slow" row
// (rule "pass"), so a guard slowed down by a loaded machine shows in doctor and on the board before it reaches the hook
// timeout (30 s, hooks/hooks.json). counts().slow sums both kinds; a fast pass writes nothing.
// Pure except record. Tested in lib/__tests__/guardLog.test.ts.
// =============================================================
'use strict';

// GUARD-LOG-2 (GUARD-INVENTORY 4.1): the dialog-shape check (hook-prompt-shape.mjs), OWNER-FIRST and OWNER-ACK
// (hook-owner-first.mjs) and the track-end gate (hook-track-end.mjs) write a guard-deny row too, under their own names.
// They run inside the push guard for shell calls (HOOK-MERGE-1) and as their own hook otherwise; both write the same row.
const GUARDS = new Set(['push', 'write', 'read', 'secrets', 'prompt-shape', 'owner-first', 'owner-ack', 'track-end']);
// guard-log: an allowed decision that is logged on purpose (guard "secrets", lib/secretReads.js: an agent printed a
// secret file or the environment). Not counted as deny or ask; lib/secretReads.js counts it for the Checks tab.
// guard-slow: a run that decided nothing but took SLOW_MS or more (HOOK-TIMEOUT). Not a deny or ask either.
const EVENTS = Object.freeze({ deny: 'guard-deny', ask: 'guard-ask', log: 'guard-log', slow: 'guard-slow' });

// A guard run this long is slow: half the old 10 s hook limit, a fifth of the 25 s budget the guards keep now.
const SLOW_MS = 5000;

/**
 * The slow threshold in ms, or null (off). QUEUE_GUARD_SLOW_MS (a whole number > 0) sets it (the tests). Under vitest
 * with no such value it is off, like the push guard's budget: the many hook tests on a busy gate machine run 8 to 12 s
 * and count the rows they expect, so a slow row there would be noise.
 */
function slowMs(env = process.env) {
  const v = Number(env.QUEUE_GUARD_SLOW_MS);
  if (Number.isInteger(v) && v > 0) return v;
  return env.VITEST ? null : SLOW_MS;
}

/** Whole milliseconds since `start` (ms since the epoch; default node's own start, performance.timeOrigin). */
function elapsedMs(start = performance.timeOrigin, now = Date.now()) {
  const s = Number.isFinite(start) ? start : now;
  return Math.max(0, Math.round(now - s));
}

/** A short word: lower case, [a-z0-9-] only, at most 40 characters. Anything else becomes "other". */
function word(x) {
  const s = String(x ?? '')
    .toLowerCase()
    .trim();
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(s) ? s : 'other';
}

const bareType = (t) => (typeof t === 'string' && t ? t.replace(/^[^:]+:/, '') : null);

/**
 * GUARD-LOG-2: a fixed label (a dialog shape's kind, a queue step) as a rule word: lower case, every run of other
 * characters one "-", at most 40 characters ("command substitution" -> "command-substitution", "batch pack" ->
 * "batch-pack"). Only for labels the guard itself sets, never agent text; word() still checks the result.
 */
function ruleWord(text) {
  const s = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return word(s);
}

/** The rule of a dialog-shape deny (hook-prompt-shape.mjs): the shape's kind as a word. */
const promptShapeRule = (kind) => ruleWord(kind);

/**
 * The rule of an OWNER-FIRST deny (hook-owner-first.mjs): the queue step held back ("fill", "batch-pack"), or for an
 * agent start "agent-" and its bare type ("Starting ravenseat:track" -> "agent-track").
 */
function ownerFirstRule(step) {
  const m = /^Starting\s+(.+)$/.exec(String(step ?? ''));
  return m ? ruleWord(`agent-${bareType(m[1])}`) : ruleWord(step);
}

/** The rule of a track-end block (hook-track-end.mjs): a track that stopped with no own commit and no end line. */
const TRACK_END_RULE = 'no-commit-no-result';

/**
 * The guard name on a row. OWNER-ACK is decided by the owner-first check (rule "owner-ack", and the push guard writes
 * its folded denies under "owner-first"), so its row is named "owner-ack" here, in one place for both paths.
 */
function guardName(guard, rule) {
  if (guard === 'owner-first' && rule === 'owner-ack') return 'owner-ack';
  return GUARDS.has(guard) ? guard : 'other';
}

/**
 * One row. decision "deny" or "ask"; agentType null = the main session.
 * pkg (tc1 item 5): the npm package name of an npx-unknown decision, kept only when it is an npm name
 * (lib/pushGuard.js agentPackagesOf) and only on that rule, never command text.
 * ms (HOOK-TIMEOUT): the hook's own run time so far, kept as whole milliseconds when it is a number from 0 up.
 * decision "slow": a guard-slow row (a run that decided nothing but took SLOW_MS or more).
 * @param {{ guard: string, rule: string, decision: string, agentType?: string|null, agentId?: string|null, task?: string|null, pkg?: string|null, ms?: number|null, now?: Date }} x
 */
function row({ guard, rule, decision, agentType = null, agentId = null, task = null, pkg = null, ms = null, now = new Date() }) {
  const r = {
    schema_v: 1,
    time: now.toISOString(),
    wave: 'guard',
    track: typeof task === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(task) ? task : null,
    event: EVENTS[decision] ?? EVENTS.deny,
    guard: guardName(guard, word(rule)),
    rule: word(rule),
    agent_type: word(bareType(agentType) ?? 'main'),
  };
  if (typeof agentId === 'string' && /^[\w.-]{1,80}$/.test(agentId)) r.agent_id = agentId;
  if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) r.ms = Math.round(ms);
  if (r.rule === 'npx-unknown' && pkg != null) {
    const [name] = require('./pushGuard.js').agentPackagesOf([pkg]).names;
    if (name) r.package = name;
  }
  return r;
}

/** Is the guard log on (guardLog.enabled, default true)? */
const enabled = (cfg) => cfg?.guardLog?.enabled !== false;

/**
 * GUARD-MSG-1: a test run (VITEST set, which a spawned hook inherits) with no log of its own: no explicit o.log, no
 * QUEUE_TIME_LOG and no QUEUE_ROOT. Then config().timeLog is the project's real log (the root comes from the cwd or the
 * script's place), and a hook test's deny rows would count as agent denials there: 168 queue-command rows with no agent
 * id, up to 8 a second, 07.12-09.12. Such a run writes no row. Pure.
 * @param {{ log?: string }} [o]
 * @param {NodeJS.ProcessEnv} [env]
 */
function testRunWithoutLog(o = {}, env = process.env) {
  return Boolean(env?.VITEST) && o?.log == null && !env.QUEUE_TIME_LOG && !env.QUEUE_ROOT;
}

/**
 * Appends the row to the time log. Never throws: a guard must never stop because its log failed.
 * @param {object} x the row's fields (row())
 * @param {{ log?: string, cfg?: object, env?: NodeJS.ProcessEnv }} [o] the log file (default config().timeLog), the
 *   config and the environment (default process.env; testRunWithoutLog)
 */
function record(x, o = {}) {
  try {
    if (testRunWithoutLog(o, o.env ?? process.env)) return false;
    const cfg = o.cfg ?? require('./queueConfig.js').config();
    if (!enabled(cfg)) return false;
    // TEST-PROD-BUGS-1: the log follows the env and config this call got, as the skip decision above does.
    const log = o.log ?? require('./queueConfig.js').timeLog(o.env ?? process.env, cfg);
    require('./timeLogArchive.js').appendText(log, `${JSON.stringify(row(x))}\n`);
    return true;
  } catch {
    return false; // error-ignored: the log is measurement; the decision stands without it
  }
}

/**
 * The task a hook payload's subagent works on: from the mission at the top of its own transcript (the same rule as the
 * time log, lib/timeCost.js trackFromText). null for the main session or when it cannot be read.
 * @param {{ agent: { id?: string|null, type?: string|null } }} input the payload in the core's names
 */
function taskFor(input) {
  try {
    if (!input?.agent?.id) return null;
    const TG = require('./trackGuard.js');
    const tp = TG.subagentTranscript(input);
    const id = tp ? require('./timeCost.js').trackFromText(TG.readHeader(tp)) : null;
    return id ? id.replace(/-(?:r|round)\d+$/i, '') : null;
  } catch {
    return null;
  }
}

/** A hook's decision as a row: the payload gives the agent and the task; ms is the hook's run time. Never throws. */
function recordHook({ guard, rule, decision, input, pkg = null, ms = null }, o = {}) {
  try {
    return record(
      { guard, rule, decision, agentType: input?.agent?.type ?? null, agentId: input?.agent?.id ?? null, task: taskFor(input), pkg, ms },
      o,
    );
  } catch {
    return false; // error-ignored: measurement only
  }
}

/**
 * A guard run that decided nothing (no row of its own) but took `ms` >= the slow threshold (slowMs): one guard-slow row
 * with rule "pass" and the run time. Below the threshold, or with the threshold off, nothing. Never throws.
 * @param {{ guard: string, ms: number, input?: object|null }} x
 * @param {{ log?: string, cfg?: object, env?: object }} [o]
 */
function recordSlow({ guard, ms, input = null }, o = {}) {
  try {
    const limit = slowMs(o.env ?? process.env);
    if (limit == null || !(ms >= limit)) return false;
    return recordHook({ guard, rule: 'pass', decision: 'slow', input, ms }, o);
  } catch {
    return false; // error-ignored: measurement only
  }
}

// ---- tc1 item 5: a package agents keep asking for (learning.packageSuggestAt) ----

/** learning.packageSuggestAt: the number of asks that makes a suggestion (default 3; 0 or a bad value = off). */
function packageSuggestAt(cfg) {
  const n = cfg?.learning?.packageSuggestAt;
  if (n === undefined) return 3;
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * The packages queue agents tried to npx at least `min` times from `from` (ms) on: the npx-unknown rows with a package
 * name (deny or ask), most asked first. min 0 = none. A suggestion only; nothing here installs anything.
 * @returns {{ name: string, count: number }[]}
 */
function packageSuggestions(rows, { from = null, min = 3, known = null } = {}) {
  if (!(min > 0)) return [];
  // known (fix round 1, item 2): the project's own lookup (lib/pushGuard.js knownPackageIn); a package it already has
  // was a false deny, never a reason to install.
  const has = typeof known === 'function' ? known : () => false;
  const per = new Map();
  for (const r of rows ?? []) {
    if (r?.rule !== 'npx-unknown' || typeof r.package !== 'string') continue;
    if (r.event !== EVENTS.deny && r.event !== EVENTS.ask) continue;
    const t = Date.parse(r.time ?? '');
    if (from != null && !(t >= from)) continue;
    per.set(r.package, (per.get(r.package) ?? 0) + 1);
  }
  return [...per.entries()]
    .filter(([name, count]) => count >= min && !has(name))
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Doctor's line for one suggestion. The name is checked again, so the printed command is always a plain npm name. */
function packageSuggestionText({ name, count }, days) {
  const [safe] = require('./pushGuard.js').agentPackagesOf([name]).names;
  if (!safe) return `agents asked ${count} times in the last ${days} days for a package with a name that is not an npm name`;
  return `agents asked for ${safe} ${count} times in the last ${days} days: install it as a devDependency? \`npm i -D ${safe}\` ` +
    '(a suggestion; nothing is installed)';
}

/** The override events counted next to the guard decisions. */
const OVERRIDES = ['force-merged', 'config-changed-outside-cli', 'guard-overridden', 'secret-overridden', 'gate-red-overridden', 'base-red-overridden', 'partial-overridden', 'focus-overridden', 'unreviewed-overridden', 'no-test-overridden', 'catalog-overridden', 'setting-weakened'];

/**
 * Deny and ask per track (the main session as "main"), from `from` (ms) on, with the rules seen; and the override
 * events in the same window. Sorted: most denials first, then by name.
 * slow (HOOK-TIMEOUT): the guard runs that took `slowAt` ms or more (a guard-slow row, or a deny or ask row whose `ms`
 * says so): how many, the slowest, and per guard. count 0 when none.
 */
function counts(rows, { from = null, slowAt = SLOW_MS } = {}) {
  const per = new Map();
  const total = { deny: 0, ask: 0 };
  const over = new Map();
  const slow = { count: 0, maxMs: 0, thresholdMs: slowAt, byGuard: {} };
  for (const r of rows ?? []) {
    const t = Date.parse(r?.time ?? '');
    if (from != null && !(t >= from)) continue;
    if (OVERRIDES.includes(r?.event)) {
      over.set(r.event, (over.get(r.event) ?? 0) + 1);
      continue;
    }
    const ms = typeof r?.ms === 'number' && Number.isFinite(r.ms) ? r.ms : null;
    if ((r?.event === EVENTS.slow || r?.event === EVENTS.deny || r?.event === EVENTS.ask) && ms != null && ms >= slowAt) {
      slow.count++;
      slow.maxMs = Math.max(slow.maxMs, ms);
      const g = GUARDS.has(r.guard) ? r.guard : 'other';
      slow.byGuard[g] = (slow.byGuard[g] ?? 0) + 1;
    }
    const kind = r?.event === EVENTS.deny ? 'deny' : r?.event === EVENTS.ask ? 'ask' : null;
    if (!kind) continue;
    const track = r.track || 'main';
    const x = per.get(track) ?? { track, deny: 0, ask: 0, rules: new Set() };
    x[kind]++;
    total[kind]++;
    if (r.rule) x.rules.add(r.rule);
    per.set(track, x);
  }
  const byTrack = [...per.values()]
    .map((x) => ({ ...x, rules: [...x.rules].sort() }))
    .sort((a, b) => (a.track === 'main') - (b.track === 'main') || b.deny + b.ask - (a.deny + a.ask) || a.track.localeCompare(b.track));
  const overrides = [...over.entries()].map(([event, count]) => ({ event, count })).sort((a, b) => b.count - a.count || a.event.localeCompare(b.event));
  return { total, byTrack, overrides, slow };
}

/** "3.2 s" for milliseconds (one decimal). */
const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

/**
 * The slow guard runs as one clause ("2 slow guard runs (5 s or more; push 2), the slowest 12.4 s"), or '' when none.
 * Also the board's remark under "Guard decisions last 7 days".
 */
function slowText(c) {
  const s = c?.slow;
  if (!s?.count) return '';
  const by = Object.entries(s.byGuard ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([g, n]) => `${g} ${n}`)
    .join(', ');
  return `${s.count} slow guard run${s.count === 1 ? '' : 's'} (${seconds(s.thresholdMs)} or more; ${by}), the slowest ${seconds(s.maxMs)}`;
}

/** doctor's sentence for the counts (`days` = the window); the slow runs (slowText) after it when there are any. */
function doctorText(c, days) {
  const n = c.total.deny + c.total.ask;
  const slow = slowText(c);
  const tail = slow ? `; ${slow}` : '';
  if (!n) return `no guard decisions logged in the last ${days} days${tail}`;
  const list = c.byTrack
    .slice(0, 8)
    .map((x) => `${x.track} ${x.deny + x.ask}`)
    .join(', ');
  const more = c.byTrack.length > 8 ? ` and ${c.byTrack.length - 8} more` : '';
  return `${c.total.deny} denied and ${c.total.ask} asked in the last ${days} days: ${list}${more}${tail}`;
}

/**
 * The weakened settings no setting-weakened row explains, and none already reported (config-changed-outside-cli with
 * the same value). `weakened` = [{ key, value }] (lib/settingsView.js settingsView().weakened).
 */
function outsideCli(weakened, rows, { own } = {}) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // cicd-RV79: a command key's row holds a hash of the value (outsideCliRow); an older row its plain `to`.
  const matches = (r, value) => (typeof r.to_sha256 === 'string' ? r.to_sha256 === valueHash(value) : same(r.to, value));
  const seen = (key, value) =>
    (rows ?? []).some((r) => (r?.event === 'setting-weakened' || r?.event === 'config-changed-outside-cli') && r.key === key && matches(r, value));
  // B7-SETTINGS-PRUNE-PERMS (audit 2.4): a key whose value is resolved against the plugin's defaults (protectedPaths) is
  // compared as the file writes it too, so a new default path in a plugin update is no change outside the CLI.
  return (weakened ?? [])
    .filter((w) => {
      if (seen(w.key, w.value)) return false;
      const raw = rawValueOf(w.key, own);
      return raw === undefined || !seen(w.key, raw);
    })
    .map((w) => w.key);
}

/** Keys the resolved config fills from the plugin's defaults; outsideCli also compares them as written in the file. */
const RAW_COMPARE_KEYS = Object.freeze(['protectedPaths']);

/** The value the file itself writes for a RAW_COMPARE_KEYS key (undefined for any other key, or when unset). */
function rawValueOf(key, own) {
  if (!RAW_COMPARE_KEYS.includes(key) || !own || typeof own !== 'object') return undefined;
  return own[key];
}

/**
 * Everything changed outside `ravenseat settings` that no row explains yet, for receive and doctor (audit 2.4): the
 * weakened settings and the command-bearing keys, each once. `value` is what to log as `to`: the file's own value for a
 * RAW_COMPARE_KEYS key, so the next plugin default does not report it again.
 * @param {{ weakened?: {key: string, value: unknown}[], cfg?: object, own?: object, rows?: object[] }} o
 * @returns {{ key: string, value: unknown }[]}
 */
function outsideCliFindings({ weakened = [], cfg = {}, own, rows = [] } = {}) {
  const out = [];
  const add = (list, keys) => {
    for (const key of keys) {
      if (out.some((x) => x.key === key)) continue;
      const w = list.find((x) => x.key === key);
      const raw = rawValueOf(key, own);
      out.push({ key, value: raw === undefined ? w.value : raw });
    }
  };
  add(weakened, outsideCli(weakened, rows, { own }));
  const commands = commandConfigEntries(cfg);
  add(commands, outsideCli(commands, rows));
  return out;
}

/**
 * The receive line for findings of outsideCliFindings (none = null). A command key (COMMAND_CONFIG_KEYS) is edited in
 * queue.config.json only, so it gets no `settings set` hint (audit 2.4: that command always refuses it).
 */
function outsideCliText(keys, cli = 'ravenseat') {
  if (!keys?.length) return null;
  return (
    `CONFIG CHANGED OUTSIDE THE CLI: ${keys.join(', ')} ${keys.length === 1 ? 'was' : 'were'} changed with no setting-weakened row ` +
    `(queue.config.json was edited by hand or by an agent). Logged as config-changed-outside-cli. If you did not do it, ` +
    `look at queue.config.json; ${outsideCliFix(keys, cli)}.`
  );
}

/**
 * The fix for keys changed outside the CLI (doctor's config-cli row and receive): `settings set` logs a weakening, but
 * a command key and protectedPaths are edited in queue.config.json by hand; the next receive logs that change once.
 */
function outsideCliFix(keys, cli = 'ravenseat') {
  const fileOnly = (keys ?? []).filter((k) => isCommandKey(k) || RAW_COMPARE_KEYS.includes(k));
  const settable = (keys ?? []).filter((k) => !fileOnly.includes(k));
  const parts = [];
  if (settable.length) parts.push(`${cli} settings set <key> <value> --i-understand --by owner is the way that logs it`);
  if (fileOnly.length)
    parts.push(`${fileOnly.join(', ')} ${fileOnly.length === 1 ? 'is' : 'are'} edited in queue.config.json by hand (settings set refuses ${fileOnly.length === 1 ? 'it' : 'them'}); once the value is checked, the next ${cli} receive logs it and the warning stops`);
  return parts.join('; ');
}

/** Command-bearing config keys audited like weakened settings when changed outside ravenseat settings (rule 4). */
const COMMAND_CONFIG_KEYS = Object.freeze([
  'merge.hooks.preGate',
  'merge.hooks.postGate',
  'merge.hooks.postPush',
  'tracks.launch',
  'capacity.providerCommand',
  'events.onEventCommand',
  // The shell command `ravenseat prepush` runs (B7-SETTINGS-PRUNE-PERMS made it a known key).
  'push.prepush',
  // The program of an agent the user added, and the launcher command of any client, for every id (isCommandKey).
  'clients.*.acp',
  'clients.*.launch',
]);

/** Is this a key of COMMAND_CONFIG_KEYS? A "*" there stands for any one name, also one with a dot in it. */
function isCommandKey(key) {
  const k = String(key);
  return COMMAND_CONFIG_KEYS.some((c) => {
    const [start, end] = c.split('*');
    return end === undefined ? c === k : k.length > start.length + end.length && k.startsWith(start) && k.endsWith(end);
  });
}

/** Configured (non-null) command-bearing entries from a resolved config object: [{ key, value }]. */
function commandConfigEntries(cfg) {
  const out = [];
  const walk = (at, parts, key) => {
    if (!parts.length) {
      if (at != null && (!Array.isArray(at) || at.length > 0)) out.push({ key: key.join('.'), value: at });
      return;
    }
    if (!at || typeof at !== 'object') return;
    for (const name of parts[0] === '*' ? Object.keys(at) : [parts[0]]) walk(at[name], parts.slice(1), [...key, name]);
  };
  for (const key of COMMAND_CONFIG_KEYS) walk(cfg, key.split('.'), []);
  return out;
}

/** Command-bearing config keys set outside the CLI (not yet explained by a setting-weakened or outside-cli row). */
function outsideCliCommands(cfg, rows) {
  return outsideCli(commandConfigEntries(cfg), rows);
}

/** The hash a command key's row keeps instead of its value (cicd-RV79). */
function valueHash(value) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex');
}

/**
 * The row for a weakened or command-bearing setting found outside the CLI; the value is kept so the same value is
 * reported once. cicd-RV79 (review KS-S42, security L1): a command key (COMMAND_CONFIG_KEYS) can carry a token inline,
 * so its row keeps `to_sha256` (a hash of the value) and never the value; outsideCli compares the hash. Other keys keep
 * `to` (a mode, a flag, a path list: no secret, and views show it).
 */
function outsideCliRow(key, value, { now = new Date(), where = null } = {}) {
  const kept = isCommandKey(key) ? { to_sha256: valueHash(value) } : { to: value };
  return { schema_v: 1, time: now.toISOString(), event: 'config-changed-outside-cli', key, ...kept, ...(where ? { where } : {}) };
}

/** The line for a check of config changed outside the CLI that could not run: named, never silent (review M1). */
function outsideCliFailedText(e) {
  return `Note: the check for config changed outside the CLI did not run (${e?.message ?? e}).`;
}

/**
 * receive's check for config changed outside the CLI (cli/merge/receiveChecks.mjs outsideCliLines), with its inputs
 * passed in so the whole flow is unit tested (KS-S42): `load()` gives { weakened, cfg, own, rows } for
 * outsideCliFindings, `append(row)` writes one config-changed-outside-cli row per finding. Returns the lines to print:
 * none, the CONFIG CHANGED line, or a Note when the check failed. Never throws: a check, never a stop.
 */
function outsideCliReport({ load, append, where = null, cli = 'ravenseat' } = {}) {
  try {
    const found = outsideCliFindings(load());
    if (!found.length) return [];
    for (const f of found) append(outsideCliRow(f.key, f.value, { where }));
    return [outsideCliText(found.map((f) => f.key), cli)];
  } catch (e) {
    return [outsideCliFailedText(e)];
  }
}

// ---- FL-9: a hint when the same guard question repeats in one session ----
// Why: in one owner's session the guards asked the same kind of question again and again (nine dialogs on three
// tracks, none stopped anything dangerous). A guard that asks the same thing a third time should instead say once how
// to stop asking. askHint counts the asks per session and per pattern (guard, rule, command shape) in a small state
// file in the data folder (guard-asks.json, gitignored with it) and returns one line on the Nth ask of a pattern
// (guards.askRepeatHint, default 3, 0 = off): what repeated, how often, and the smallest fix. A permissions.allow rule
// in .claude/settings.local.json never stops a hook's own ask (Claude Code shows it anyway), so the hint never offers
// one: that would only widen the owner's permissions for nothing. It names the guard's own settings
// (`ravenseat settings`) for a step that is expected, and "queue a fix" for a false alarm; a question from a line the
// guard cannot read gets only "queue a fix". Once per pattern per session.
// Friction: none added. It only adds a line to an ask that already happens and costs no tokens; the guard still asks
// and nothing is allowed by it. So it is on by default.
// The stored pattern holds the command shape (at most the program and one plain subcommand word), never more of the
// command, so a key typed in a command cannot land in the file.

const STANDARD_ASK_REPEAT = 3;
// The questions that come from a line the push guard cannot read: asked again and again, they are most likely a form
// the reading should learn (a fix in Ravenseat), not something the owner should allow.
const FALSE_ALARM_RULES = new Set(['unread-push', 'unread-encoded', 'unread-command', 'git-unread-subcommand', 'push-unread-form']);
// The sessions kept in the state file: the newest ones, so the file stays small.
const KEEP_SESSIONS = 20;

/** guards.askRepeatHint: a whole number from 0 (off); anything else is the default 3. */
function askRepeatEvery(cfg) {
  const v = cfg?.guards?.askRepeatHint;
  return Number.isInteger(v) && v >= 0 ? v : STANDARD_ASK_REPEAT;
}

/**
 * The command shape of a shell line: the program and at most one plain subcommand word after it, lower case
 * ("git push", "vercel deploy", "npx"), or "*" when the line does not start with a plain program name (an assignment, a
 * quoted path, a variable). Never more of the command: an argument can be a key.
 */
function askShape(command) {
  const t = String(command ?? '').trim().split(/\s+/);
  if (!/^[a-z][a-z0-9._-]{0,30}$/i.test(t[0] ?? '')) return '*';
  const out = [t[0].toLowerCase()];
  if (/^[a-z][a-z-]{0,23}$/i.test(t[1] ?? '')) out.push(t[1].toLowerCase());
  return out.join(' ');
}

/** The state file: { sessions: { <id>: { at, asks: { <pattern>: count } } } }. A broken file starts over. */
function readAsks(file) {
  try {
    const s = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
    return s && typeof s.sessions === 'object' && s.sessions ? s : { sessions: {} };
  } catch {
    return { sessions: {} };
  }
}

/**
 * Counts this ask and returns the hint line on the Nth ask of its pattern in the session, else null. Never throws:
 * the ask stands without the line.
 * @param {{ guard: string, rule: string, shape?: string, session?: string, cfg?: object, file?: string, now?: Date }} x
 */
function askHint({ guard, rule, shape = '*', session, cfg, file, now = new Date() }) {
  try {
    const every = askRepeatEvery(cfg ?? require('./queueConfig.js').config());
    if (every === 0 || typeof session !== 'string' || !session) return null;
    const f = file ?? require('node:path').join(require('./queueConfig.js').dataFolder(), require('./store/families.js').family('guard-asks').file);
    const g = GUARDS.has(guard) ? guard : 'other';
    const r = word(rule);
    const pattern = `${g}|${r}|${shape}`;
    const state = readAsks(f);
    const mine = state.sessions[session] ?? { at: null, asks: {} };
    mine.at = now.toISOString();
    mine.asks[pattern] = (mine.asks[pattern] ?? 0) + 1;
    state.sessions[session] = mine;
    const keep = Object.entries(state.sessions)
      .sort((a, b) => String(b[1]?.at).localeCompare(String(a[1]?.at)))
      .slice(0, KEEP_SESSIONS);
    state.sessions = Object.fromEntries(keep);
    // Through the store (temp file, rename with retry), so two guards writing at once never leave a half file.
    require('./store/fileBackend.js').writeJson(f, state);
    const count = mine.asks[pattern];
    if (count !== every) return null;
    const what = `Asked ${count} times this session: the ${g} guard, rule ${r}${shape && shape !== '*' ? `, on \`${shape}\`` : ''}.`;
    const fix = `queue a fix: the ${g} guard's rule ${r} keeps asking on this form.`;
    if (FALSE_ALARM_RULES.has(r)) return `${what} If this is a false alarm, ${fix}`;
    return (
      `${what} An allow rule in settings does not stop a guard's question; if the step is expected here, ` +
      `change the guard's setting (\`ravenseat settings\`), and if it is a false alarm, ${fix}`
    );
  } catch {
    return null; // error-ignored: a hint only; the guard's ask stands without it
  }
}

module.exports = {
  EVENTS,
  OVERRIDES,
  row,
  ruleWord,
  promptShapeRule,
  ownerFirstRule,
  TRACK_END_RULE,
  record,
  testRunWithoutLog,
  taskFor,
  recordHook,
  recordSlow,
  SLOW_MS,
  slowMs,
  elapsedMs,
  enabled,
  counts,
  slowText,
  doctorText,
  COMMAND_CONFIG_KEYS,
  valueHash,
  commandConfigEntries,
  outsideCli,
  outsideCliCommands,
  outsideCliRow,
  outsideCliFindings,
  outsideCliText,
  outsideCliFix,
  outsideCliReport,
  outsideCliFailedText,
  STANDARD_ASK_REPEAT,
  askRepeatEvery,
  askShape,
  askHint,
  packageSuggestAt,
  packageSuggestions,
  packageSuggestionText,
};
