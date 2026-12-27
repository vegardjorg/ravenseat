// =============================================================
// baseHealth.js: the base gate, a health check of the base branch itself after `ravenseat merge` (config().baseGate).
//
// Why: each track's gates run on its own branch. Two tracks can each be green and still break the base branch together
// (a semantic conflict: one renames a function, the other adds a new call to the old name; git merges both without a
// textual conflict). Until now nothing remembered that the base was red, so every later merge built on a red base and
// the next track's red gate looked like that track's fault. The base gate records the base branch's health per tip and
// `ravenseat merge` refuses to merge another track while the recorded health for the current tip is red.
//
// The flow (the I/O lives in cli/baseHealth.mjs and cli/merge.mjs):
//   - Before a merge: the recorded verdict for the base tip. Green: merge. Red: refused (exit 9), except for the base fix
//     task itself or with --force-red-base (logged). Unknown (no record, or the tip moved since the last check, e.g. a
//     commit by hand): the check runs first, in the main checkout, on the current tip.
//   - After the merge: the quick gates already run on the new tip in the main checkout (the merge step's `gates`). When
//     the base gate commands are the quick gates (the default), that run IS the base check, so nothing runs twice. With
//     other commands (`baseGate.commands`, e.g. the full gate) a `base-gate` step runs them after the quick gates.
//   - Red after a merge: the merge stays (no automatic revert), a fix task `<id>-BASE<n>` (value 10, `fixes` the merged
//     task, `done_when` = the base gate commands) is added, and the next merge is refused until a check is green again.
//   - The skip rule (skipEvidence): the merge commit has exactly the tree of the track tip, and a TRUSTED gate run (ravenseat's
//     own, from the gate evidence store, lib/gateEvidence.js; normally the one `ravenseat receive` ran) was green on that commit
//     with the base gate commands: the check would run the same commands on the same files, so green is recorded
//     without running them. The track's own runs and the time log's gate rows are never used: a track can write those.
//   - The flaky check (baseGate.flakyRerun, default true): before a red check freezes the base, only the failed
//     commands run once more on the same sha in the main checkout (afterFailed, flakyResult). Green on the rerun: the
//     verdict is green with `flaky` = those commands, a finding is filed (ravenseat finding, deduplicated on the command) and a
//     `flakyGate` row goes to the time log (ravenseat cost Flow counts them); nothing is frozen. Red twice: frozen as above.
//   - CI (cli/ciWatch.mjs, the optional CI watch after a push) records its own verdict in CI_FILE (JAM-2, see the end of
//     this file): a CI red stops the next push, not the merges. Only with push.ciRedBlocksMerge true does it also mark
//     the tip red here, with its own fix task CI-<sha7>.
//   - Unverified (JAM-1, owner 07.12: "one stopped task must not stop the rest"): a check or a quick gates run that was
//     stopped only by its time budget (no red command before it and no failed test in its output) proves nothing either
//     way. It records `status: "unverified"` with `timed_out: true`, adds no fix task and freezes nothing: mergeAllowed
//     lets it through, and the guard before a merge does not check that tip again (it would only stop at the budget
//     again). A later green run on the same or a newer tip replaces it. A real failure in the same run stays red, and an
//     unverified run on a base already known red keeps it red (cli/baseHealth.mjs recordVerdict). timeoutOnly and
//     runTimeoutOnly decide what "only by the time budget" is, from gates.mjs's own record of the stopped commands
//     (timed_out_gates), never from output. Never twice in a row (repeatedTimeout): when the run before (the same track's,
//     the base branch's, or the base verdict) stopped at the budget on the same command, the second stop is red.
//     RV-GWD: a command gates.mjs's no-progress watchdog stopped (STALLED) is in timed_out_gates too, so a stall is
//     unverified on the same terms (and red the second time in a row); the ones not started after it are in failed (a
//     flaky rerun runs them) and not_started, never in timed_out_gates (a later stop on one of them is a first stop).
//
// Where the check runs: the main checkout (config root / QUEUE_GIT), which `ravenseat merge` already requires to be on the base
// branch and where the merge and the quick gates run. A separate worktree would need the shared links (node_modules) to
// run the project's gates, and creating and removing such worktrees is the known hazard cleanup-worktree.mjs handles.
// The check never writes to the checkout itself; when a gate leaves tracked files changed, the caller warns.
//
// Secrets: as for the done command (lib/doneCheck.js), only the TAIL of the output is kept (tailLines, each line cut),
// and the tail goes only to a report file next to the merge log. The fix task's mission names that file and never holds
// the output itself (queue.json is read by every track and the board).
//
// The state file: <dataFolder>/base-health.json, { current: entry, history: [entry, ...] } with
//   entry = { tip, branch, status: "green"|"red"|"unverified", at, commands, skipped?, made_red_by?: { task, merge_commit },
//             fix_task?, tail_file?, failed?, exit?, timed_out?, timed_out_gates?: [commands], flaky?: [commands], note? }
// The history keeps the last HISTORY_MAX entries (the newest last).
//
// Pure except readState/writeState (one small file) and runBaseGate (it runs the commands; `spawn` can be swapped).
// Tested in lib/__tests__/baseHealth.test.ts and __tests__/queueBaseGate.test.ts (ravenseat merge against temporary repos).
// =============================================================
'use strict';

const fs = require('node:fs');
const DC = require('./doneCheck.js');
const GE = require('./gateEvidence.js');

/** The defaults for config().baseGate. A full gate can take long; the budget is for the whole list. */
const DEFAULT_TIMEOUT_SEC = 900;
/** Entries kept in the state file's history. */
const HISTORY_MAX = 20;
/** The exit code of `ravenseat merge` when the base is red. */
const EXIT_RED_BASE = 9;
/** The longest done_when (lib/doneCheck.js); the fix task gets the base gate commands as its done command when they fit. */
const DONE_WHEN_MAX = DC.DONE_WHEN_MAX;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** The gate rows of a list, { cmd, paths }: strings and rows alike (gateClass.js, the one reader of the gate lists). */
const rowList = (v) => require('./gateClass.js').gateRows(v);
const commandList = (v) => rowList(v).map((r) => r.cmd);
const positiveInt = (v, standard) => (Number.isInteger(v) && v > 0 ? v : standard);

/**
 * The base gate setup from the configuration.
 *   enabled: false turns the feature off; true or "auto" (the default) turns it on when there are commands. Lite mode
 *   (lib/liteMode.js) has no rule of its own: a lite project usually has no gates, and then the base gate is off; once
 *   `gates.quick` has a command it is on there too, since a red base costs a beginner the most.
 *   commands: config().baseGate.commands, else the quick gates (what tracks run before delivery).
 *   rows: the same commands as { cmd, paths } rows, for the skip rule (skipEvidence).
 *   sameAsQuick: the commands are exactly the quick gates, so the merge step's own gates run is the base check.
 *   flakyRerun: config().baseGate.flakyRerun (default true): a red check reruns only the failed commands once on the
 *   same sha before the base is frozen (see "The flaky check" at the top).
 * @returns {{ enabled: boolean, commands: string[], rows: { cmd: string, paths: string[]|null }[], sameAsQuick: boolean, timeoutSec: number, tailLines: number,
 *   flakyRerun: boolean, reason: string }}
 */
function baseGateSetup(cfg = {}) {
  const own = isObject(cfg?.baseGate) ? cfg.baseGate : {};
  const quick = rowList(cfg?.gates?.quick);
  const rows = Array.isArray(own.commands) ? rowList(own.commands) : quick;
  const commands = rows.map((r) => r.cmd);
  // The paths too: the quick gates may skip a row the base gate always runs.
  const sameAsQuick = JSON.stringify(rows) === JSON.stringify(quick);
  const timeoutSec = positiveInt(own.timeoutSec, DEFAULT_TIMEOUT_SEC);
  const tailLines = DC.DEFAULT_TAIL_LINES; // SETTINGS-CUT-B: baseGate.tailLines and doneCheck.tailLines retired
  let enabled = commands.length > 0;
  let reason = enabled ? 'on' : 'off: no base gate commands (baseGate.commands or gates.quick)';
  if (own.enabled === false) {
    enabled = false;
    reason = 'off: baseGate.enabled is false';
  }
  return { enabled, commands, rows, sameAsQuick, timeoutSec, tailLines, flakyRerun: own.flakyRerun !== false, reason };
}

/**
 * The commands a flaky rerun runs after a red runBaseGate (which stops at the first red command): the red one and
 * the ones after it that never ran. The ones before it were green and are not run again.
 */
function afterFailed(commands, failed) {
  const list = commandList(commands);
  const i = list.indexOf(failed);
  return i >= 0 ? list.slice(i) : list;
}

/**
 * The outcome of the flaky check: the first (red) run and the rerun of `rerunCommands` on the same sha.
 * Green on the rerun: a green run with `flaky` = the commands that were red the first time (`firstFailed`) and the
 * rerun's tail. Red again: the rerun's red result with `rerun: true` (its fresh tail). Pure.
 */
function flakyResult({ first, rerun, firstFailed }) {
  const durationSec = Math.round(((first?.durationSec ?? 0) + (rerun?.durationSec ?? 0)) * 10) / 10;
  if (rerun?.ok) return { ...rerun, ok: true, failed: null, exit: 0, durationSec, flaky: commandList(firstFailed) };
  return { ...rerun, ok: false, durationSec, rerun: true };
}

/** The state file's content, or an empty state when it is missing or broken (a broken file is never fatal: unknown). */
function readState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isObject(s)) return { current: isObject(s.current) ? s.current : null, history: Array.isArray(s.history) ? s.history : [] };
  } catch {
    // missing or broken: no record, so the next merge checks first
  }
  return { current: null, history: [] };
}

/** Writes the state atomically (a temporary file and a rename), so a reader never sees half a file. */
function writeState(file, state) {
  require('./store/fileBackend.js').writeText(file, `${JSON.stringify(state, null, 2)}\n`, { mkdir: false });
}

/** The state with `entry` as the current record and appended to the history (the oldest dropped). Pure. */
function record(state, entry) {
  const history = [...(state?.history ?? []), entry].slice(-HISTORY_MAX);
  return { current: entry, history };
}

/** The verdict for the base tip: the recorded status when the record is for this tip, else "unknown". */
function verdict(state, tip) {
  const c = state?.current;
  if (!c || !tip || c.tip !== tip) return 'unknown';
  return ['green', 'red', 'unverified'].includes(c.status) ? c.status : 'unknown';
}

/**
 * IN-10b #53: the green record for this base tip, or for a tip with the same tree (the current record only, so an older
 * green never hides a newer red). `merge --resume` reads it when the first run settled the base before it stopped, so
 * it does not say "not checked yet" about a tip the first run called green. treeOf(sha) -> tree sha or null. Pure.
 * @returns {object|null} the record ({ tip, at, skipped? }) or null
 */
function recordedGreen(state, tip, treeOf = null) {
  const c = state?.current;
  if (!c || !tip || c.status !== 'green' || !c.tip) return null;
  if (c.tip === tip) return c;
  if (typeof treeOf !== 'function') return null;
  const t = treeOf(tip);
  return t && treeOf(c.tip) === t ? c : null;
}

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

/**
 * JAM-5: the base the check diffs from. The newest record in the history whose tip is green and an ancestor of `tip`
 * (isAncestor(a, b): `git merge-base --is-ancestor a b`), or null. Per tip only its NEWEST record counts, so a tip that
 * was green and later red (a recheck) is no base. The tip itself is never its own base. Without one the check runs as
 * before JAM-5 (the commands pick their own base). Pure apart from isAncestor.
 * @returns {object|null} the history entry ({ tip, at, ... })
 */
function greenBase(state, tip, isAncestor) {
  if (!tip || typeof isAncestor !== 'function') return null;
  const seen = new Set();
  const history = Array.isArray(state?.history) ? state.history : [];
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i];
    if (!isObject(e) || typeof e.tip !== 'string' || seen.has(e.tip)) continue;
    seen.add(e.tip);
    if (e.status !== 'green' || e.tip === tip || !FULL_SHA.test(e.tip)) continue;
    if (isAncestor(e.tip, tip)) return e;
  }
  return null;
}

/**
 * JAM-5: how the check runs, with the one line it prints first. `green`: greenBase's entry or null. `cls`: the class of
 * green..tip (lib/deltaClass.js readDelta) or null. `delta`: { ok, why } for the delta proof (gates.mjs --delta), or
 * null when it is not possible here. Modes:
 *   own       no green base: the commands as before (test-changed.mjs then picks its own base, often the whole suite);
 *   targeted  QUEUE_GATE_BASE = the green tip, so a targeted gate runs only the reach of the change since;
 *   delta     only tests and docs changed since the green tip and the delta proof can run: gates.mjs --delta instead.
 * Pure.
 * @returns {{ mode: 'own'|'targeted'|'delta', base: string|null, line: string }}
 */
function checkPlan({ green, tip, branch = 'the base branch', cls = null, delta = null }) {
  if (!green?.tip)
    return {
      mode: 'own',
      base: null,
      line: `BASE GATE base: no green tip in the base health history is an ancestor of ${short(tip)}, so the commands pick their own base (as before).`,
    };
  const from = `${short(green.tip)}, the newest green ${branch} tip before ${short(tip)}${green.at ? ` (checked ${green.at})` : ''}`;
  const what = cls ? (cls.kind === 'delta' ? `only ${cls.tests.length} test file(s) and ${cls.docs.length} doc(s) changed since` : 'code changed since') : 'the change since could not be classified';
  if (cls?.kind === 'delta' && delta?.ok)
    return { mode: 'delta', base: green.tip, line: `BASE GATE base: ${from}; ${what}, so the delta proof runs (gates.mjs --delta) instead of the commands.` };
  const why = cls?.kind === 'delta' && delta?.why ? ` (no delta proof: ${delta.why})` : '';
  return {
    mode: 'targeted',
    base: green.tip,
    line: `BASE GATE base: ${from}; ${what}${why}, so the commands get QUEUE_GATE_BASE=${short(green.tip)} and run the reach of that change.`,
  };
}

/**
 * May `ravenseat merge <id>` go on? Only after the verdict is known (the caller runs the check first when it is unknown).
 * Allowed: green; unverified (stopped only by the time budget: no proof of red, JAM-1); red for the open base fix task itself (it is what makes the base green again); red with --force-red-base.
 * @returns {{ allow: boolean, forced: boolean, fixTask: string|null }}
 */
function mergeAllowed({ state, tip, id, force = false }) {
  const v = verdict(state, tip);
  const fixTask = state?.current?.fix_task ?? null;
  if (v !== 'red') return { allow: true, forced: false, fixTask };
  if (fixTask && fixTask === id) return { allow: true, forced: false, fixTask };
  if (force) return { allow: true, forced: true, fixTask };
  return { allow: false, forced: false, fixTask };
}

/** The gate rows in the time log text (event "gate"), broken lines skipped. */
function gateRows(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"gate"')) continue;
    try {
      const r = JSON.parse(line);
      if (r?.event === 'gate') out.push(r);
    } catch {
      // not a row
    }
  }
  return out;
}

/**
 * The skip rule: may the check record green without running? Yes only when BOTH hold:
 *   1. the new base tip has exactly the tree of the track tip (`git merge --no-ff` of a branch that already contains the
 *      base gives a merge commit with the track's own tree; a fast-forward gives the track tip itself), so the check
 *      would see exactly the files the track tested;
 *   2. a trusted gate run was green on exactly that track tip, in a clean worktree (no uncommitted tracked changes,
 *      which a green run could have depended on), and ran every base gate command (a quick or full entry with `sha` =
 *      the track tip). The NEWEST such run decides (GE.latest): a later red or tampered run beats an earlier green one.
 *      `rows` are the gate evidence entries (lib/gateEvidence.js, written by gates.mjs for ravenseat receive and ravenseat merge) the
 *      caller has already filtered with GE.trusted (cli/baseHealth.mjs gateRowsNow), never the time log's gate rows (any
 *      agent can append one there).
 * Anything less (another tree, a dirty or older run, a row without sha) runs the check.
 * `commands` may hold { cmd, paths } rows, `changed` the track's changed files: a row the quick run skipped for its paths
 * counts only when none of them is under those paths (GE.covers); without `changed` the check runs.
 * @param {{ newTip: string, trackTip: string, treeOf: (sha: string) => string|null, rows: object[], commands: (string|object)[], changed?: string[]|null }} x
 * @returns {{ skip: boolean, reason: string }}
 */
function skipEvidence({ newTip, trackTip, treeOf, rows, commands, changed = null }) {
  if (!newTip || !trackTip) return { skip: false, reason: 'the tips are not known' };
  if (newTip !== trackTip) {
    const a = treeOf(newTip);
    const b = treeOf(trackTip);
    if (!a || !b || a !== b) return { skip: false, reason: 'the merge has files the track did not test' };
  }
  const newest = GE.latest(rows, { sha: trackTip, commands, changed });
  const hit = newest?.ok === true ? newest : null;
  if (!hit) return { skip: false, reason: `no green, clean gate run of the base gate commands on ${short(trackTip)}` };
  // EVIDENCE-SIMPLIFY-2: only a merge of one task asks this, so its rule for sealed entries applies.
  if (!GE.mergeMayUse(hit)) return { skip: false, reason: `the green run on ${short(trackTip)} was recorded while another gate run was open` };
  return {
    skip: true,
    reason: `same tree as the track tip ${short(trackTip)}, where ravenseat's own ${hit.kind} gate run was green at ${hit.time ?? '?'}`,
  };
}

/**
 * Runs the base gate commands in `cwd` one after the other, stopping at the first red one. One time budget for the whole
 * list: each command gets what is left. The tail is the red command's (or, when all are green, the last command's).
 * `guard(command)`: a line that refuses the command (lib/dbGuard.js, dbGuard.localOnly), or null. A refused command is
 * not run and is red with that line as its tail. `processGuard`: passed on to runDoneWhen (lib/processGuard.js).
 * @returns {{ ok: boolean, failed: string|null, exit: number|null, timedOut: boolean, durationSec: number, tail: string[] }}
 */
function runBaseGate({ commands, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC, tailLines = DC.DEFAULT_TAIL_LINES, spawn = null, guard = null, processGuard = null }) {
  const t0 = Date.now();
  let last = { ok: true, exit: 0, timedOut: false, tail: [] };
  for (const command of commands) {
    const refused = guard ? guard(command) : null;
    if (refused) return { ok: false, failed: command, exit: 1, timedOut: false, durationSec: secSince(t0), tail: [refused], refused: true };
    const left = Math.max(1, Math.round(timeoutSec - (Date.now() - t0) / 1000));
    last = DC.runDoneWhen({ command, cwd, timeoutSec: left, tailLines, spawn, processGuard });
    if (!last.ok) {
      const tail = last.tail.map((l) => l.replace('settings set doneCheck.timeoutSec', 'settings set baseGate.timeoutSec'));
      return { ok: false, failed: command, exit: last.exit, timedOut: last.timedOut, durationSec: secSince(t0), tail };
    }
  }
  return { ok: true, failed: null, exit: 0, timedOut: false, durationSec: secSince(t0), tail: last.tail };
}

/**
 * The line gates.mjs adds to a command's output when the time budget stopped it (`(stopped after the time budget of 5 s`),
 * and the one runDoneWhen (lib/doneCheck.js) adds (`(stopped at the time limit (timeout) of 5 s`). Read only for the
 * number shown in the UNVERIFIED line: it never decides a verdict (test output can print it too).
 */
const BUDGET_LINE = /\(stopped (?:after the time budget|at the time limit \(timeout\)) of (\d+) s\b/;

/**
 * A failed test in a runner's output (vitest, jest, node:test, mocha), seen before the budget stopped it: a FAIL line, a
 * file line with failures, a failed-test mark or a summary with failures. Generous on purpose: a line a test printed
 * itself can only make the run red (as every time-out was before JAM-1), never green. Pure.
 */
function failedTestSeen(lines) {
  return (lines ?? []).some((raw) => {
    const l = String(raw).replace(/\u001b\[[0-9;]*m/g, '');
    return (
      /^\s*FAIL\s+\S/.test(l) ||
      /\(\d+ tests?\b[^)]*\|\s*[1-9]\d* failed\b/.test(l) ||
      /^\s*(?:Test Files|Tests)\s+[1-9]\d* failed\b/.test(l) ||
      /^\s*[×✗✕]\s+\S/.test(l) ||
      /^\s*not ok\b/.test(l) ||
      /^\s*[1-9]\d* (?:failing|failed)\b/.test(l)
    );
  });
}

/** The budget in seconds the last budget line in `text` names, or null. Display only (see BUDGET_LINE). Pure. */
function budgetShown(text) {
  let sec = null;
  for (const l of String(text ?? '').split(/\r?\n/)) {
    const m = BUDGET_LINE.exec(l);
    if (m) sec = Number(m[1]);
  }
  return sec;
}

/**
 * The commands an entry says were stopped by the time budget: a gate evidence entry's `timed_out_gates` (gates.mjs's own
 * timedOutGates set, first run only, written by the orchestrator's process), or a base health entry's (cli/baseHealth.mjs
 * recordVerdict). Never read from output. Pure.
 */
function stoppedCommands(entry) {
  return commandList(entry?.timed_out_gates);
}

/**
 * JAM-1: was a quick gates run red ONLY because its time budget stopped it? `entry` is its gate evidence entry
 * (lib/gateEvidence.js: ok, timed_out, timed_out_gates, tampered, failed), `log` the text of its output (optional).
 * Yes when the entry is red, not tampered, timed_out, names the stopped commands (timed_out_gates, gates.mjs's own record)
 * and every failed command is one of them (a command red on its first run, or red and then stopped on its flaky rerun, is
 * not in timed_out_gates). The log is read only for a failed test, which can only make the run red, and for the budget
 * shown. An entry without timed_out_gates (a gates.mjs before JAM-1) is never unverified.
 * @returns {{ only: boolean, budgetSec: number|null, reason: string, commands: string[] }}
 */
function timeoutOnly({ entry = null, log = null } = {}) {
  const no = (reason) => ({ only: false, budgetSec: null, reason, commands: [] });
  if (!entry) return no('no evidence entry');
  if (entry.ok === true) return no('green');
  if (entry.tampered) return no('tampered');
  if (entry.timed_out !== true) return no('red without a time-out');
  const stopped = stoppedCommands(entry);
  if (!stopped.length) return no('the evidence entry does not name the stopped commands');
  // RV-GWD r2: a command gates.mjs did not start after a stall is in failed (so a flaky rerun runs it) and in
  // not_started; it is not a real red. An entry without not_started counts every failed command, as before.
  const notStarted = commandList(entry.not_started);
  const realRed = commandList(entry.failed).find((c) => !stopped.includes(c) && !notStarted.includes(c));
  if (realRed) return no(`\`${realRed}\` was red before the budget`);
  const text = typeof log === 'string' ? log : '';
  const lines = text.split(/\r?\n/);
  if (failedTestSeen(lines)) return no('a failed test showed before the budget stopped the run');
  const q = (list) => list.map((c) => `\`${c}\``).join(', ');
  // RV-GWD: gates.mjs names a command its no-progress watchdog stopped (STALLED) in timed_out_gates too (the ones not
  // started after it in neither list); the log's STALLED line tells a stall from a budget stop, for the reason only.
  const stalled = stopped.filter((c) => lines.some((l) => l.startsWith(c) && /^\s+STALLED\s/.test(l.slice(c.length))));
  const rest = stopped.filter((c) => !stalled.includes(c));
  const reason = stalled.length
    ? `${q(stalled)} stalled (no output and no child CPU for gates.noProgressMin)${rest.length ? `; ${q(rest)} stopped at the time budget` : ''}`
    : `${q(stopped)} stopped at the time budget`;
  return { only: true, budgetSec: budgetShown(text), reason, commands: stopped };
}

/**
 * JAM-1 (M1): "unverified" is no lasting way past the gate. Did `previous` (the run before this one: a gate evidence
 * entry of the same track or branch, or the base health entry) stop at the budget on one of the same `commands` too?
 * Then the second stop is red. `previous` counts when it is a base health entry with status unverified, or a gate
 * evidence entry that was timeoutOnly. Returns the shared command, or null. Pure.
 */
function repeatedTimeout({ commands, previous }) {
  if (!previous) return null;
  const before = previous.status === 'unverified' ? stoppedCommands(previous) : timeoutOnly({ entry: previous }).commands;
  return commandList(commands).find((c) => before.includes(c)) ?? null;
}

/**
 * The run before `entry` in the gate evidence `entries`: the newest other entry not newer than it that `same` accepts
 * (the same track, or the base branch's own runs). Null when there is none. Pure.
 */
function previousEntry(entries, entry, same) {
  const t = Date.parse(entry?.time);
  let best = null;
  for (const e of entries ?? []) {
    if (!e || e === entry || (entry?.id && e.id === entry.id) || !same(e)) continue;
    const te = Date.parse(e.time);
    if (!(te <= t)) continue;
    if (!best || te >= Date.parse(best.time)) best = e;
  }
  return best;
}

/**
 * JAM-1: was a runBaseGate result red only because of the time budget? runBaseGate stops at the first red command, so
 * the timed-out command is the red one and every command before it was green. Not when it was refused or tampered, or
 * when its tail shows a failed test. Pure.
 */
function runTimeoutOnly(run) {
  return !!run && run.ok === false && run.timedOut === true && !run.refused && !run.tampered && !failedTestSeen(run.tail);
}

const secSince = (t0) => Math.round((Date.now() - t0) / 100) / 10;
const short = (sha) => String(sha ?? '').slice(0, 12);

/** The report file for a check (overwritten per tip): markdown with the verdict, the commands and the tail. */
function baseReport({ branch, tip, run, commands, cause = null, cwd }) {
  const verdictText = run.ok ? 'GREEN' : run.unverified ? 'UNVERIFIED (stopped by the time budget, no failed test)' : run.timedOut ? 'RED (time budget)' : `RED (exit ${run.exit ?? '?'})`;
  return [
    `# Base gate for ${branch} at ${short(tip)}: ${verdictText}`,
    '',
    `- Commands: ${commands.map((c) => `\`${c}\``).join(', ')}`,
    `- Where: ${cwd} (the main checkout, on ${branch})`,
    ...(cause ? [`- Made red by: the merge of ${cause.task} (merge commit ${short(cause.merge_commit)})`] : []),
    ...(run.failed ? [`- The red command: \`${run.failed}\``] : []),
    `- Time: ${run.durationSec ?? '?'} s`,
    '',
    `The last ${run.tail.length} line(s) of the output (only the tail is kept, never the full output):`,
    '',
    '~~~~',
    ...run.tail,
    '~~~~',
    '',
  ].join('\n');
}

/**
 * The id for a new base fix task: `<root>-BASE<n>`, where root is the merged task without an earlier -BASE<n> (a fix
 * task that leaves the base red numbers on: A-BASE1 -> A-BASE2), or `BASE-<sha7>` when no merge is to blame. Kept within
 * the 41-character id rule.
 */
function fixTaskId(tasks, { cause = null, tip }) {
  const ids = new Set((tasks ?? []).map((t) => t.id));
  if (!cause) {
    let id = `BASE-${String(tip).slice(0, 7)}`;
    for (let n = 2; ids.has(id); n++) id = `BASE-${String(tip).slice(0, 7)}-${n}`;
    return id;
  }
  const root = String(cause).replace(/-BASE\d+$/, '');
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}-BASE(\\d+)$`);
  let n = 1;
  for (const id of ids) {
    const m = pattern.exec(id);
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  const suffix = `-BASE${n}`;
  return `${root.slice(0, 41 - suffix.length)}${suffix}`;
}

/**
 * The base fix task (not yet validated or added): K, value 10 (the highest priority, the whole queue waits on it),
 * `fixes` the merged task when one is to blame, the base gate commands as its done command when they fit on one line,
 * and a mission that names the merge commit and the report file with the tail.
 * @returns {object}
 */
function fixTask({ tasks, causeTask = null, tip, branch, commands, tailFile, failed = null, project = null }) {
  const id = fixTaskId(tasks, { cause: causeTask?.id ?? null, tip });
  const doneWhen = commands.join(' && ');
  const blame = causeTask
    ? `The merge of ${causeTask.id} ("${causeTask.title ?? ''}") made it red: merge commit ${tip}. ${causeTask.id}'s own ` +
      'gates were green on its branch, so the break is most likely the combination with what was merged before it.'
    : `The tip ${tip} is red, and no merge through ravenseat merge is known to have caused it (a commit made by hand, or a merge ` +
      'whose check did not run).';
  return {
    id,
    title: causeTask ? `Make ${branch} green again after the merge of ${causeTask.id}` : `Make ${branch} green again at ${short(tip)}`,
    domain: causeTask?.domain ?? 'general',
    class: 'K',
    ...(project ? { project } : {}),
    ...(typeof causeTask?.feature === 'string' && causeTask.feature ? { feature: causeTask.feature } : {}),
    mission:
      `The base branch ${branch} is red. ${blame}\n\n` +
      `The base gate: ${commands.map((c) => `\`${c}\``).join(', ')}${failed ? `; the red command is \`${failed}\`` : ''}. ` +
      `The tail of its output is in ${tailFile} (read it first).\n\n` +
      `Make the base gate green on top of ${branch} as it is now (branch from its tip, which has the merge), with the ` +
      'smallest change that keeps both sides\' intent. Do not revert the merged work unless that is the only fix; say so ' +
      'in the report if you do. ravenseat merge refuses every other track until this task is merged and the base is green.',
    value: 10,
    content_min: 30,
    migr_tens: 0,
    depends_on: [],
    waiting_on: [],
    owned_files: [],
    owner_db: [],
    shared_patch: [],
    ...(doneWhen.length <= DONE_WHEN_MAX && !/[\u0000-\u001f\u007f]/.test(doneWhen) ? { done_when: doneWhen } : {}),
    source: `base gate ${short(tip)}`,
    added_by: 'base gate',
    ...(causeTask ? { fixes: [causeTask.id] } : {}),
  };
}

/**
 * The lines of the tail shown on screen (at most `max`): the first lines that look like the error (a stack trace puts
 * the message far above its last lines), then the last lines. The full tail stays in the report file.
 */
function excerpt(tail, max = 10) {
  const lines = (tail ?? []).filter((l) => String(l).trim());
  if (lines.length <= max) return lines;
  // No \b before "error": TypeError, AssertionError.
  const error = /(error\b|\bfail(ed|ure|s)?\b|\bassert|\bexpected\b|\bnot ok\b)/i;
  const hits = lines.map((l, i) => ({ l, i })).filter((x) => error.test(x.l)).slice(0, Math.floor(max / 2));
  const rest = max - hits.length;
  const last = lines.map((l, i) => ({ l, i })).slice(-rest).filter((x) => !hits.some((h) => h.i === x.i));
  const keep = [...hits, ...last].sort((x, y) => x.i - y.i);
  const out = [];
  keep.forEach((x, k) => {
    if (k > 0 && x.i !== keep[k - 1].i + 1) out.push('…');
    out.push(x.l);
  });
  return out;
}

/** How long ago, short (min / h / d). */
function ago(at, now = Date.now()) {
  const ms = now - Date.parse(at ?? '');
  if (!Number.isFinite(ms)) return '?';
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} d`;
}

/**
 * BASE-REUSE-1: why an unverified record has no verdict. `reused`: a merge or a batch took the tasks' own green gates, so
 * the merge commit itself had no run (the note cli/merge/mergeSteps.mjs and cli/merge.mjs record). `not-completed`: any
 * other record without a run (a wait that ran out, a gate deferred at receive). `time-budget`: a run that was stopped. Pure.
 * @returns {{ kind: 'reused'|'not-completed'|'time-budget', text: string }}
 */
function unverifiedWhy(entry) {
  if (entry?.not_completed !== true) return { kind: 'time-budget', text: 'stopped only by its time budget' };
  const note = /^unverified: (?:merge --batch: )?(.*)$/s.exec(String(entry.note ?? ''))?.[1] ?? '';
  if (/^(?:the batch )?reused /.test(note))
    return { kind: 'reused', text: 'the merge reused the green gate of the track, so the merge commit has no run of its own' };
  return { kind: 'not-completed', text: note && !note.startsWith('not completed') ? note : 'the check did not complete (a wait for the gate queue ran out)' };
}

/**
 * BASE-REUSE-1: the state as the status lines show it (show, the pulse, the board): an unverified record is green when a
 * full gate with trusted evidence (GE.strictFullVerdict) ended green on exactly that commit after the record, with no
 * run that was not green on it since. A red record never changes. Only for what is shown: the file is not written, and
 * the merge and push rules read the record itself. Evidence that cannot be read clears nothing.
 */
function withFullGate(state, { folder, cfg }) {
  const c = state?.current;
  if (c?.status !== 'unverified' || !c.tip) return state;
  try {
    const { entries } = GE.readStore(GE.storeFile(folder));
    if (GE.strictFullVerdict(entries, { sha: c.tip, cfg }) !== 'green') return state;
    const runs = entries.filter((e) => e?.sha === c.tip);
    const last = runs.at(-1);
    const full = runs.filter((e) => e.kind === 'full').at(-1);
    const [ended, recorded] = [Date.parse(full?.time), Date.parse(c.at)];
    if (last?.ok !== true || !full.clean || !Number.isFinite(ended) || !Number.isFinite(recorded) || ended < recorded) return state;
    return { ...state, current: { ...c, status: 'green', at: full.time, full_gate: true } };
  } catch {
    return state; // error-ignored: no evidence that can be read, so still unverified
  }
}

/**
 * The one line for `ravenseat show` and the orchestrator pulse. null when the feature is off.
 * @param {{ state: object, tip: string|null, setup: object, branch: string, ravenseat?: string, now?: number }} x
 */
function healthLine({ state, tip, setup, branch, ravenseat = 'ravenseat', now = Date.now() }) {
  if (!setup?.enabled) return null;
  const c = state?.current;
  const v = verdict(state, tip);
  if (v === 'green')
    return `BASE ${branch}: GREEN at ${short(tip)} (checked ${ago(c.at, now)} ago${c.skipped ? ', the track\'s own run' : c.full_gate ? ', the full gate' : ''}).`;
  if (v === 'red') {
    const by = c.made_red_by ? ` by the merge of ${c.made_red_by.task}` : '';
    const fix = c.fix_task ? `; fix task ${c.fix_task} (${ravenseat} merge ${c.fix_task} is allowed)` : '';
    return `BASE ${branch}: RED at ${short(tip)}${by} (${ago(c.at, now)} ago)${fix}. ${ravenseat} merge refuses other tracks.`;
  }
  const why = v === 'unverified' ? unverifiedWhy(c) : null;
  if (why && why.kind !== 'time-budget')
    return (
      `BASE ${branch}: unverified at ${short(tip)} (${why.kind === 'reused' ? 'reused gate' : 'no verdict'}). Recorded ${ago(c.at, now)} ago: ${why.text}. ` +
      `Merges go on, and ${why.kind === 'reused' ? 'no new run is needed now: the gate before a push' : 'the next green run'} or CI decides.`
    );
  if (why)
    return (
      `BASE ${branch}: unverified at ${short(tip)} (time budget). Stopped by its time budget ${ago(c.at, now)} ago with no ` +
      'failed test; merges go on, and the next green run or CI decides.'
    );
  if (!c) return `BASE ${branch}: not checked yet; the next ${ravenseat} merge runs the base gate first.`;
  return (
    `BASE ${branch}: unknown at ${short(tip)} (the last check was ${c.status} at ${short(c.tip)}); ` +
    `the next ${ravenseat} merge runs the base gate first.`
  );
}

/** The short form for the board header: { status, tip, text } or null when off. */
function boardHealth({ state, tip, setup, branch, now = Date.now() }) {
  const text = healthLine({ state, tip, setup, branch, now });
  if (!text) return null;
  return { status: verdict(state, tip), tip: short(tip), fixTask: state?.current?.fix_task ?? null, text };
}

// ---- JAM-2: the CI verdict, apart from the local base verdict ----
//
// Why (owner 07.12, FR-28): a red CI run (often a flaky test on one runner) used to write a red base verdict here, and
// mergeAllowed then refused every merge until someone ran the watch again or the owner passed --force-red-base (11.5 h
// on 07.12). As in HMS (scripts/lib/ciVakt.js), a red CI now stops the next PUSH of the base branch, not the merges: the
// CI watch writes its verdict to its own file, CI_FILE, with the same { current, history } shape and readState,
// writeState and record as base-health.json. A separate file, not a `source: "ci"` entry in base-health.json: the
// local base gate rewrites `current` after every merge, so a CI red kept there would be overwritten by the next green
// merge and never reach push-check. push.ciRedBlocksMerge true keeps the old behaviour as well (the watch also records
// red here). A red local base verdict (a failed test after a merge) still refuses merges as before.
//
// The CI file's entry: { sha, status: "red"|"green", at, fix_task?, report?, workflows?: [names], note? }.

/** The CI verdict file in the data folder (cli/ciWatch.mjs writes it; push-check and the push guard read it). */
const CI_FILE = 'ci-health.json';
/** Conclusions that make a run red. Cancelled, skipped, neutral and stale are not red (a cancelled run alone is not red). */
const CI_RED_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const CI_GREEN_CONCLUSIONS = new Set(['success', 'skipped', 'neutral']);

/** push.ciRedBlocksMerge (default false): true makes a CI red refuse `ravenseat merge` too, as before JAM-2. */
function ciRedBlocksMerge(cfg = {}) {
  return cfg?.push?.ciRedBlocksMerge === true;
}

/**
 * The newest run per workflow (by workflowName, else name, else databaseId): a rerun of the same workflow on the same
 * commit replaces the older run. Newer = later createdAt when both have one, else the higher databaseId, else the
 * higher attempt (a rerun keeps its databaseId and raises attempt). Pure.
 * @returns {object[]} the runs kept, in the order first seen
 */
function newestPerWorkflow(runs) {
  const list = (Array.isArray(runs) ? runs : []).filter(isObject);
  const key = (r) => String(r.workflowName ?? r.name ?? r.databaseId ?? '?');
  const time = (r) => Date.parse(r.createdAt ?? '') || 0;
  const newer = (a, b) => {
    if (time(a) && time(b) && time(a) !== time(b)) return time(a) > time(b);
    const ia = Number(a.databaseId) || 0;
    const ib = Number(b.databaseId) || 0;
    if (ia !== ib) return ia > ib;
    return (Number(a.attempt) || 1) >= (Number(b.attempt) || 1);
  };
  const kept = new Map();
  for (const r of list) {
    const k = key(r);
    const was = kept.get(k);
    if (!was || newer(r, was)) kept.set(k, r);
  }
  return [...kept.values()];
}

/**
 * Where the CI runs of one commit stand by the newest run per workflow (newestPerWorkflow):
 *   none      no run;
 *   pending   one is not completed;
 *   red       one finished red (CI_RED_CONCLUSIONS);
 *   cancelled none red, but one cancelled or stale (no proof either way, never red);
 *   green     every one finished green (success, skipped or neutral).
 * Pure.
 * @returns {{ verdict: 'none'|'pending'|'red'|'cancelled'|'green', runs: object[], red: object[] }}
 */
function ciRunsVerdict(runs) {
  const kept = newestPerWorkflow(runs);
  if (!kept.length) return { verdict: 'none', runs: kept, red: [] };
  if (kept.some((r) => r.status !== 'completed')) return { verdict: 'pending', runs: kept, red: [] };
  const red = kept.filter((r) => CI_RED_CONCLUSIONS.has(String(r.conclusion ?? '')));
  if (red.length) return { verdict: 'red', runs: kept, red };
  if (kept.every((r) => CI_GREEN_CONCLUSIONS.has(String(r.conclusion ?? '')))) return { verdict: 'green', runs: kept, red: [] };
  return { verdict: 'cancelled', runs: kept, red: [] };
}

/** The open CI red (the CI file's current entry when it is red), or null. Pure. */
function ciRedOpen(state) {
  const c = state?.current;
  return isObject(c) && c.status === 'red' && typeof c.sha === 'string' && c.sha ? c : null;
}

/**
 * Does the open CI red stop the next push of the base branch? Yes while it is open and its fix task is not done (as
 * HMS: once the CI fix is merged, the push that carries it may go out, and the watch on that push decides). `tasks`:
 * the queue's tasks (an unknown fix task counts as open). Pure.
 * @returns {{ sha: string, fixTask: string|null, text: string }|null}
 */
function ciPushBlock({ state, tasks = [] }) {
  const red = ciRedOpen(state);
  if (!red) return null;
  const fixTask = typeof red.fix_task === 'string' ? red.fix_task : null;
  const task = fixTask ? (Array.isArray(tasks) ? tasks : []).find((t) => t?.id === fixTask) : null;
  if (task && task.status === 'done') return null;
  const names = Array.isArray(red.workflows) && red.workflows.length ? ` (${red.workflows.join(', ')})` : '';
  return {
    sha: red.sha,
    fixTask,
    text: `CI is red at ${short(red.sha).slice(0, 7)}${names}: merge ${fixTask ?? 'the CI fix'} first, or rerun the failed jobs (a newer green run of the same workflow clears it)`,
  };
}

/** The CI file's state in a data folder (readState: an empty state when it is missing or broken). */
function readCiState(folder) {
  return readState(require('node:path').join(String(folder ?? '.'), CI_FILE));
}

/** ciPushBlock for a data folder: reads the CI file and queue.json there. Never throws (null on any error). */
function ciPushBlockIn(folder) {
  try {
    const state = readCiState(folder);
    if (!ciRedOpen(state)) return null;
    let tasks = [];
    try {
      tasks = JSON.parse(fs.readFileSync(require('node:path').join(String(folder), 'queue.json'), 'utf8'))?.tasks ?? [];
    } catch {
      tasks = []; // no queue: the fix task is unknown, so the red stays open
    }
    return ciPushBlock({ state, tasks });
  } catch {
    return null;
  }
}

/** Is a CI red open in this data folder (the pulse's cheap test before it starts a recheck)? Never throws. */
function ciRedOpenIn(folder) {
  try {
    return ciRedOpen(readCiState(folder)) !== null;
  } catch {
    return false;
  }
}

module.exports = {
  CI_FILE,
  ciRedBlocksMerge,
  newestPerWorkflow,
  ciRunsVerdict,
  ciRedOpen,
  ciPushBlock,
  readCiState,
  ciPushBlockIn,
  ciRedOpenIn,
  DEFAULT_TIMEOUT_SEC,
  HISTORY_MAX,
  EXIT_RED_BASE,
  baseGateSetup,
  afterFailed,
  flakyResult,
  readState,
  writeState,
  record,
  verdict,
  recordedGreen,
  greenBase,
  checkPlan,
  mergeAllowed,
  gateRows,
  skipEvidence,
  runBaseGate,
  failedTestSeen,
  timeoutOnly,
  repeatedTimeout,
  previousEntry,
  runTimeoutOnly,
  baseReport,
  fixTaskId,
  fixTask,
  excerpt,
  unverifiedWhy,
  withFullGate,
  healthLine,
  boardHealth,
};
