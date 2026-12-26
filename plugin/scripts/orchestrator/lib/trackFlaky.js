// =============================================================
// trackFlaky.js: the flaky check on a track's gate (config().gates.flakyRerun, default true), the same model as the base
// gate's flaky check (lib/baseHealth.js, "The flaky check").
//
// Why: one flaky red on a track's quick gate cost a whole fix round, with a new agent, while nothing was wrong with the
// code. The base gate already reran its failed commands once before it froze the base; a track's gate had nothing.
//
// The flow (the I/O lives in gates.mjs and cli/merge.mjs receiveGates):
//   - gates.mjs --quick/--full runs every gate command. When some were red, ONLY those run once more, on the same commit
//     (rerunPlan): never in the main checkout (a run there is the merge step's or the push's, and the base gate has its
//     own flaky check, baseGate.flakyRerun), never without a known commit and never on a tree with uncommitted tracked
//     changes (a green rerun must be bound to the commit). At most one rerun per gate run: there is no loop.
//   - The outcome (outcome, with lib/baseHealth.js flakyResult): green on the rerun, with HEAD still on the same commit
//     and the tree still clean, is a green run with `flaky` = the commands that were red the first time. The gate row in
//     the time log and the evidence entry (lib/gateEvidence.js) carry `flaky`, and a `flakyGate` row with the track's id
//     goes to the time log (ravenseat cost Flow counts them). Red again, or a moved HEAD or a dirty tree after the rerun:
//     red as before.
//   - A time-out (GT-1) is said as one: a command the budget stopped on the first run is not rerun (rerunPlan), and one
//     stopped on the rerun gives "stopped at the time budget on the rerun", never "red again". Still not green.
//   - ravenseat receive reads `flaky` from the trusted evidence entry for the delivered tip, keeps it in gate_check
//     (`flaky`, and `flaky_times`: how often each command has been flaky on this track, this time included), files a
//     finding per command (the same title as the base gate's, so it is deduplicated on the command and its count goes up)
//     and prints the FLAKY line (summaryLines). The review package gets a section (packageSection). A command that was
//     flaky on the same track before still counts as green: the count says so instead.
//   - The tamper checks (the evidence store and the git surface) cover the rerun too: they compare after the last
//     command, so a rerun can never turn a tampered run green.
//
// The file rerun of a full run (rf1, owner 06.12: "If one test failed, run that test again, not all of them"; settings
// gates.flakyRerunFiles, default true, and gates.flakyRerunMaxFiles, default 10). Four 35-45 minute full runs in a row
// for 1-4 red tests that passed alone: the command rerun above reruns `npm test`, the whole suite, and the main checkout
// had no rerun at all. So a red --full run reruns ONLY its failing test files, once, in the same run, also in the main
// checkout (the push proof's run):
//   - The files are known only by dp1's rule (lib/deltaClass.js failingTestFiles: a plain vitest run whose output
//     accounts for every failure); unknown files, a time-out (GT-1), a dirty tree, an unknown commit, a database guard
//     refusal or more files than the cap (filePlan) leave the full red standing, with one line saying why. The command:
//     the gate command plus the files (fileRerunCommand: `npm test -- a b`, `npx vitest run a b`); vitest only, since only
//     its output names the files. A file name a command line cannot carry plainly gives no rerun.
//   - Green (fileOutcome) needs every rerun to exit 0 AND show each file as passed (a `--passWithNoTests` run that
//     matched nothing exits 0 too), and HEAD on the same commit and the tree clean after it. The run is then green with
//     `flaky` = the commands and `flaky_files` = the FILES in the gate row and the evidence entry; the push proof accepts
//     it, push-check prints a FLAKY line naming them, and an evidence run files a finding per file (deduplicated on the
//     file, its count going up), after the tamper checks.
//   - Red again: red, with every red file named (FR-23: the closing line lists them, "+N more" past ten) and the exact
//     command for only those files. A red rerun counts only when its own output names exactly the files it did not show
//     as passed. The files that passed this time (a partial rerun) are still flaky_files on the red entry, with their
//     FLAKY lines and findings, and a later delta proof on that base names them. The tamper checks run after the rerun.
//   - Only the reporter's own lines count (lib/deltaClass.js reporterLines): a FAIL or check mark line a test printed
//     in its console output never names a file.
//   - In a --full run with the switch on, the file rerun replaces the command rerun (which would rerun the whole suite).
//   - QUICK-FAIL-2: a wrapper around one vitest run (this repo's quick gate `node scripts/test-changed.mjs --gate`)
//     counts as a plain vitest run when its script declares a file flag (declaredWrapper: `// gate-file-rerun: --files`),
//     so its rerun is `<command> --files a b` and a red quick gate reruns only its red files.
// Friction: none added; it turns a flaky red into green with the files named, and costs the rerun of at most the cap's
// files (seconds), never the suite. Off: a red full run stays red (and a track's --full run reruns whole commands again).
//
// Pure; tested in lib/__tests__/trackFlaky.test.ts, __tests__/trackFlakyGate.test.ts and __tests__/fileRerunGate.test.ts.
// =============================================================
'use strict';

const BH = require('./baseHealth.js');
const DC = require('./deltaClass.js');
const { LABEL } = require('./outputTrim.js');

/** gates.flakyRerunMaxFiles's default: more red files than this is "too many to call it flaky". */
const MAX_FILES = 10;
/** A test file name the rerun command may carry: plain path characters only, never a flag, never `..`. */
const SAFE_FILE = /^(?!-)[\w@+./-]+$/;
const safeFile = (f) => typeof f === 'string' && SAFE_FILE.test(f) && !f.split('/').includes('..');

const commandList = (v) => (Array.isArray(v) ? v.filter((g) => typeof g === 'string' && g.trim()).map((g) => g.trim()) : []);
const short = (sha) => String(sha ?? '').slice(0, 12);
const times = (n) => `${n} time${n === 1 ? '' : 's'}`;

/** The switch: gates.flakyRerun, on unless it is false. */
function setup(cfg = {}) {
  return { enabled: cfg?.gates?.flakyRerun !== false };
}

/**
 * Which commands a red run may run once more: the red ones, each once, in their order. None (with the reason) when the
 * switch is off, in the main checkout, without a known commit, when the tree had uncommitted tracked changes at the
 * start, or when a command stopped at the time budget (`timedOut`). Nothing red: nothing to rerun and no reason.
 * @param {{ enabled: boolean, mainTree: boolean|null, failed: string[], startSha: string|null, startClean: boolean|undefined, timedOut?: string[] }} x
 * @returns {{ commands: string[], reason: string|null }}
 */
function rerunPlan({ enabled, mainTree, failed, startSha, startClean, timedOut = [] }) {
  const red = [...new Set(commandList(failed))];
  if (!red.length) return { commands: [], reason: null };
  if (!enabled) return { commands: [], reason: 'gates.flakyRerun is false' };
  // A time-out gets no rerun (GT-1, incident 04.12): the rerun gets a fresh full budget, so under the same load it
  // usually stops again and doubles the wait (900 s, then 902 s, for a run where nothing had failed). The safe choice
  // either way: the run is not green, so skipping the rerun can never turn anything green, it only saves the second
  // budget. Not even the other red commands are rerun: a green rerun of them must not leave the timed-out one behind.
  const stopped = commandList(timedOut);
  if (stopped.length)
    return { commands: [], reason: `${stopped.join(' ; ')} stopped at the time budget, and a rerun with a fresh budget would usually stop again` };
  if (mainTree === true)
    return { commands: [], reason: "a run in the main checkout is the base gate's to rerun (baseGate.flakyRerun)" };
  if (!startSha) return { commands: [], reason: 'the commit the run checked is not known' };
  if (startClean !== true)
    return { commands: [], reason: 'the tree has uncommitted tracked changes, so a green rerun would not be bound to the commit' };
  return { commands: red, reason: null };
}

/**
 * The outcome of the rerun. `first`: the first run's red commands and duration; `rerun`: the commands still red on the
 * rerun (`failed`), those of them the time budget stopped (`timedOut`) and its duration; `after`: HEAD and the cleanliness after the rerun (`after.unbound`: why it cannot be read at all). Green only when nothing is red any more AND
 * HEAD is still `startSha` AND the tree is clean. Uses lib/baseHealth.js flakyResult for the verdict.
 * @returns {{ ok: boolean, flaky?: string[], durationSec: number, reason: string|null }}
 */
function outcome({ first, rerun, startSha, after }) {
  const stillRed = commandList(rerun?.failed);
  // A command the budget stopped on the rerun timed out; it did not fail again (GT-1): the reason says which.
  const stopped = commandList(rerun?.timedOut).filter((c) => stillRed.includes(c));
  const red = stillRed.filter((c) => !stopped.includes(c));
  let reason = null;
  if (stillRed.length)
    reason = [
      red.length ? `red again on the rerun: ${red.join(' ; ')}` : null,
      stopped.length ? `stopped at the time budget on the rerun: ${stopped.join(' ; ')}` : null,
    ]
      .filter(Boolean)
      .join('; ');
  // rf1-L1: `after.unbound` (a clean archive copy, no git to read) says why the rerun cannot be bound to the commit.
  else if (after?.unbound) reason = String(after.unbound);
  else if (!after?.sha || after.sha !== startSha) reason = 'the commit moved during the rerun, so the rerun proves nothing about it';
  else if (after.clean !== true) reason = 'the rerun left uncommitted tracked changes, so it is not bound to the commit';
  const r = BH.flakyResult({
    first: { durationSec: first?.durationSec ?? 0 },
    rerun: { ok: reason === null, failed: stillRed[0] ?? null, exit: reason === null ? 0 : 1, durationSec: rerun?.durationSec ?? 0, tail: [] },
    firstFailed: commandList(first?.failed),
  });
  return { ok: r.ok, ...(r.ok ? { flaky: r.flaky } : {}), durationSec: r.durationSec, reason };
}

/**
 * How many trusted evidence entries (writer orchestrator) of `track` name `command` as flaky. The caller adds the
 * current run when its entry is not in `entries` yet.
 */
function timesOnTrack(entries, { track, command }) {
  return (entries ?? []).filter(
    (e) => e && e.writer === 'orchestrator' && e.track === track && Array.isArray(e.flaky) && e.flaky.includes(command),
  ).length;
}

/** The receive lines: one FLAKY line per command; [] when the record has none. `finding`: the finding id, when filed. */
function summaryLines(id, record, { finding = null } = {}) {
  const list = commandList(record?.flaky);
  return list.map((c) => {
    const n = record?.flaky_times?.[c] ?? 1;
    return (
      `FLAKY ${id}: \`${c}\` was red, then green on a rerun on the same commit ${short(record?.tip)}; counted as green ` +
      `(${times(n)} on this track).${finding ? ` Finding ${finding}.` : ''}`
    );
  });
}

/** The "Flaky gate commands" section of 00-package.md, as lines; [] when nothing was flaky. */
function packageSection(record) {
  const list = commandList(record?.flaky);
  if (!list.length) return [];
  return [
    '',
    '## Flaky gate commands',
    '',
    `The quick gates were green on ${short(record?.tip)} only after a rerun on the same commit:`,
    ...list.map((c) => `- \`${c}\`: red, then green on a rerun (${times(record?.flaky_times?.[c] ?? 1)} on this track)`),
    '',
    'A flaky command can hide a real race or an order dependency. Check that the change does not touch what it tests.',
  ];
}

// ---- The file rerun of a full run (rf1) ----------------------------------------------------------------------------

/** The file rerun's switch and cap: gates.flakyRerunFiles (on unless false), gates.flakyRerunMaxFiles (an integer >= 1, else 10). */
function fileSetup(cfg = {}) {
  const n = cfg?.gates?.flakyRerunMaxFiles;
  return { enabled: cfg?.gates?.flakyRerunFiles !== false, maxFiles: Number.isInteger(n) && n >= 1 ? n : MAX_FILES };
}

/** QUICK-FAIL-2: the declaration line a wrapper script carries: `// gate-file-rerun: --files` (its own flag). */
const WRAPPER_MARKER = /^\/\/[ \t]*gate-file-rerun:[ \t]*(--[a-z][\w-]*)[ \t]*$/m;
/** `node <script> [plain words]`: a repo-relative .js/.mjs/.cjs script, words of plain characters only (no shell text). */
const WRAPPER_COMMAND = /^node\s+((?!-)[\w@+./-]+\.(?:mjs|cjs|js))((?:\s+[\w@+./=-]+)*)$/;

/**
 * QUICK-FAIL-2 (load review 10.12): a gate command that is a declared wrapper around one vitest run, as this repo's
 * `node scripts/test-changed.mjs --gate`, which bareVitest does not follow. Gives the wrapper's file flag, or null.
 * Declared means: the command is `node <script> [words]` (a repo-relative script, plain words only, never `..`, an
 * absolute path or shell text) and the script, read where the commands ran (`readFile(relPath)`, the committed text),
 * has a line `// gate-file-rerun: --<flag>`. By that line the script promises what bareVitest checks for a plain run:
 * at most one vitest run, no bail, reporter, coverage or shard flags, nothing printed after it, and with `--<flag> a b`
 * one such run of exactly those files. gates.mjs then records its failing files as for a plain vitest run (the config
 * bail check still applies) and fileRerunCommand gives `<command> --<flag> a b`. Pure apart from `readFile`.
 * @param {string} command
 * @param {(relPath: string) => string|null} readFile
 * @returns {string|null}
 */
function declaredWrapper(command, readFile) {
  const m = WRAPPER_COMMAND.exec(String(command ?? '').trim());
  if (!m || typeof readFile !== 'function') return null;
  const script = m[1].replace(/^\.\//, '');
  if (script.startsWith('/') || script.split('/').includes('..')) return null;
  const flag = WRAPPER_MARKER.exec(String(readFile(script) ?? ''))?.[1] ?? null;
  // The command must not already carry the flag (its files would mix with the rerun's).
  if (!flag || m[2].split(/\s+/).includes(flag)) return null;
  return flag;
}

/**
 * The command that runs only `files` of a gate command, or null: a plain vitest run (lib/deltaClass.js bareVitest, the
 * rule failingTestFiles needs) with the files added, `npm test -- a b` / `npm run x -- a b` through npm (pnpm and yarn
 * pass them on without `--`), `npx vitest run a b` directly. `{base}` is left out, as a full run leaves it out. Null for
 * any other runner, no files or a file name that is not plain path characters (it goes into a shell command line).
 * @param {string} command  the configured gate command
 * @param {string[]} files
 * @param {Record<string, string> | null} [scripts] package.json scripts (bareVitest follows them)
 * @param {((relPath: string) => string|null) | null} [readFile] reads a file where the commands ran; with it, a declared
 *   wrapper (declaredWrapper, QUICK-FAIL-2) gives `<command> --<flag> a b`
 */
function fileRerunCommand(command, files, scripts = null, readFile = null) {
  const list = commandList(files);
  if (!list.length || !list.every(safeFile)) return null;
  // QUICK-FAIL-2: a declared wrapper (declaredWrapper) takes the files after its own flag.
  const flag = typeof readFile === 'function' ? declaredWrapper(command, readFile) : null;
  if (flag) return `${String(command).trim()} ${flag} ${list.join(' ')}`;
  if (!DC.bareVitest(command, scripts)) return null;
  const plain = DC.fillBase(command, null).command;
  if (plain == null) return null;
  const c = plain.trim();
  return /^npm\s/.test(c) ? `${c} -- ${list.join(' ')}` : `${c} ${list.join(' ')}`;
}

/**
 * Which files a red --full run reruns, by command (rf1): every red command's failing test files, each command's rerun
 * command, all files once. None (with the reason, said on one line; the full red stands) when the switch is off, a
 * command was refused by the database guard, one stopped at the time budget (GT-1: a fresh budget usually stops again),
 * the commit is not known, the tree had uncommitted tracked changes, a red command's failing files are not known (not a
 * plain vitest run, or its output did not account for every failure), they are more than `maxFiles`, or a command has no
 * file rerun command. Nothing red: nothing to rerun and no reason. The main checkout is allowed (the push proof's run).
 * @param {{ enabled: boolean, maxFiles: number, failed: string[], filesOf: (command: string) => string[]|null,
 *   commandFor: (command: string, files: string[]) => string|null, startSha: string|null, startClean: boolean|undefined,
 *   timedOut?: string[], refused?: boolean }} x
 * @returns {{ runs: { command: string, files: string[], rerun: string }[], files: string[], reason: string|null }}
 */
function filePlan({ enabled, maxFiles, failed, filesOf, commandFor, startSha, startClean, timedOut = [], refused = false }) {
  const red = [...new Set(commandList(failed))];
  const none = (reason) => ({ runs: [], files: [], reason });
  if (!red.length) return none(null);
  if (!enabled) return none('gates.flakyRerunFiles is false');
  if (refused) return none('the database guard refused a gate command, and it would refuse it again');
  const stopped = commandList(timedOut);
  if (stopped.length) return none(`${stopped.join(' ; ')} stopped at the time budget, and a rerun with a fresh budget would usually stop again`);
  if (!startSha) return none('the commit the run checked is not known');
  if (startClean !== true) return none('the tree has uncommitted tracked changes, so a green rerun would not be bound to the commit');
  const runs = [];
  const all = [];
  for (const command of red) {
    const files = filesOf(command);
    if (!Array.isArray(files) || !files.length)
      return none(
        `the failing test files of \`${command}\` are not known (only a plain vitest run whose output accounts for every failure names them)`,
      );
    for (const f of files) if (!all.includes(f)) all.push(f);
    runs.push({ command, files: [...files] });
  }
  if (all.length > maxFiles)
    return none(`${all.length} red test files, more than gates.flakyRerunMaxFiles (${maxFiles}): too many red files to call it flaky`);
  for (const run of runs) {
    run.rerun = commandFor(run.command, run.files);
    if (!run.rerun)
      return none(`\`${run.command}\` has no command for only its files (a runner other than vitest, or a file name that is not plain path characters)`);
  }
  return { runs, files: all, reason: null };
}

/** A passed file line, with or without a project label (lib/outputTrim.js LABEL). */
const PASSED_FILE = new RegExp(String.raw`^\s*[✓√]\s+${LABEL}(\S+)\s+\(\d+ tests?\b`);

/**
 * The test files a vitest run's output shows as passed (" ✓ path (n tests) 5ms", the check mark or √), once each. Only
 * the reporter's own lines count (lib/deltaClass.js reporterLines: a test's console output is left out). Pure.
 */
function passedFiles(output) {
  const files = [];
  for (const line of DC.reporterLines(output)) {
    const m = PASSED_FILE.exec(line);
    if (!m) continue;
    const p = m[1].replace(/\\/g, '/').replace(/^\.\//, '');
    if (!files.includes(p)) files.push(p);
  }
  return files;
}

/**
 * Is one rerun ({ status, timedOut, stalled, overflow } from gates.mjs runShell) green? Exit 0 by itself only: a run
 * stopped at the budget, by the no-progress watchdog or for too much output is never green, whatever its exit code
 * (AUD-B2-3: the kill races the child's own exit). Pure.
 */
function runGreen(r) {
  return r?.status === 0 && !r.timedOut && !r.stalled && !r.overflow;
}

/**
 * The outcome of the file rerun. `results[i]` ({ status, out, timedOut }) is the run of `runs[i]`. A file is green only
 * when its run showed it as passed; a run that exits 0 without showing a file leaves it red (a `--passWithNoTests` run
 * that matched nothing), and a run that is red while every named file passed is red outside them. Then outcome() above:
 * green only with nothing red, HEAD on `startSha` and a clean tree. `red`: the files still red (every file when the run
 * was red outside them); `accounted`: whether `red` is exact (each file passed or still red, nothing red outside them),
 * so the evidence may record only those as failing; never when the rerun moved HEAD or left the tree dirty (fix round
 * 2: then nothing it showed is bound to the commit). A red rerun is exact only when its own output names exactly the
 * files it did not show as passed (REV-M1). `passed`: on a red outcome that is exact, on the same commit with a clean
 * tree, the files that passed this time (SEC-M2: flaky even though the run stays red); else none.
 * @returns {{ ok: boolean, flaky?: string[], reason: string|null, red: string[], accounted: boolean, stopped: string[], passed: string[] }}
 */
function fileOutcome({ runs, results, startSha, after, firstSec = 0, rerunSec = 0 }) {
  const all = [];
  const red = [];
  const stopped = [];
  const notes = [];
  let outside = false;
  (runs ?? []).forEach((run, i) => {
    const r = results?.[i] ?? { status: null, out: '', timedOut: false };
    for (const f of run.files) if (!all.includes(f)) all.push(f);
    // AUD-B2-3: a rerun stopped by the watchdog or for too much output proves nothing, as one stopped at the budget.
    if (r.timedOut || r.stalled || r.overflow) {
      red.push(...run.files);
      stopped.push(...run.files);
      return;
    }
    const shown = passedFiles(r.out);
    const notShown = run.files.filter((f) => !shown.includes(f));
    red.push(...notShown);
    if (r.status === 0 && notShown.length) notes.push(`\`${run.rerun}\` exited 0 but did not show ${notShown.join(', ')} as passed`);
    if (r.status !== 0 && !notShown.length) {
      outside = true;
      notes.push(`\`${run.rerun}\` was red outside the files it was given`);
    } else if (r.status !== 0) {
      // REV-M1: a red rerun accounts for its files only when its own output names exactly the ones it did not show
      // as passed (lib/deltaClass.js failingTestFiles); anything else (a failure it cannot place) leaves all red.
      const failing = DC.failingTestFiles(r.out);
      const exact = Array.isArray(failing) && failing.length === notShown.length && failing.every((f) => notShown.includes(f));
      if (!exact) {
        outside = true;
        notes.push(`\`${run.rerun}\` was red, and its output does not account for which files failed`);
      }
    }
  });
  const stillRed = [...new Set(red)];
  const o = outcome({ first: { failed: all, durationSec: firstSec }, rerun: { failed: stillRed, timedOut: stopped, durationSec: rerunSec }, startSha, after });
  // Fix round 2: a rerun proves which files are still red only when it stayed bound to the commit (HEAD the same, the
  // tree clean). One that moved HEAD or dirtied the tree accounts for nothing, so the caller keeps every first-run file
  // as failing (else a later --delta changing only the file red again would prove files that never passed bound).
  const bound = !after?.unbound && after?.sha === startSha && after?.clean === true;
  if (stillRed.length && !bound)
    notes.push(
      after?.unbound
        ? `${after.unbound}, so it proves nothing about which files are red`
        : 'the rerun moved HEAD or left uncommitted tracked changes, so it proves nothing about which files are red',
    );
  const reason = [o.reason, ...notes].filter(Boolean).join('; ') || null;
  if (outside) return { ok: false, reason, red: all, accounted: false, stopped, passed: [] };
  const accounted = !stopped.length && bound;
  // SEC-M2: a partial rerun (a and b green, c red again) still proves a and b flaky, when the rerun accounted for every
  // file (so also bound); `passed` names them so the red entry and the findings carry them.
  const passed = !o.ok && accounted ? all.filter((f) => !stillRed.includes(f)) : [];
  return { ok: o.ok, ...(o.ok ? { flaky: o.flaky } : {}), reason: o.ok ? null : reason, red: stillRed, accounted, stopped, passed };
}

// FLK-2 (owner 07.12, hormesis review idea D): a flaky test file the track itself changed is named as such. Prevents: a
// test the track just changed waved through as flaky after a green rerun, though the change made it unstable. Still
// green (no block); the line only says a fix round should look at it. Remove when: never (cheap, one line).
const normPath = (f) => String(f ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');

/** The files of `files` that are in `changed` (the track's diff against its base), in the order of `files`. Pure. */
function changedByTrack(files, changed) {
  const own = new Set(commandList(changed).map(normPath));
  return commandList(files).filter((f) => own.has(normPath(f)));
}

/**
 * The FLAKY line of one test file of a file rerun (rf1). `at`: the short commit; `partial`: other files stayed red, so
 * the run stays red; `changed`: the track's diff against its base (gates.mjs changedFiles), when known. A file in it
 * gets "(changed by this track)" and the note that a fix round should look at it.
 */
function fileFlakyLine(file, { at = '', partial = false, changed = null } = {}) {
  const own = changedByTrack([file], changed).length > 0;
  return (
    `FLAKY: ${file}${own ? ' (changed by this track)' : ''} was red, then green on a rerun of only the red files on the same commit ${at}; ` +
    `${partial ? 'the run stays red for the other files' : 'counted as green'}.` +
    (own ? ' This track changed the file, so the change may have made it unstable: a fix round should look at it.' : '')
  );
}

// FIXUSER-5 (FR-112, FR-55): load is not code. Under load (parallel tracks, a merge's full run) a test file can fail in
// one run and another file in the next run of the SAME commit, each passing alone. A fix round on that costs a session for
// nothing, and the plateau then reads the unmoved tip as "stuck". So two red runs of one commit whose failing test files
// are both known and share no file are load (gate-infra): the caller reruns the failing files once (fileOutcome) and,
// when they pass, defers the verdict to the batch gate instead of a fix round. A file red in both runs (an assertion that
// fails twice) stays a code red. Unknown files on either side (an output that did not account for every failure) or two
// commits: no verdict, the red stands as before.

/**
 * Two red runs: load or code? `before` and `now` are { sha, files } (files: lib/deltaClass.js failingTestFiles of each
 * run's output, null when not known). Pure.
 * @returns {{ load: boolean, files: string[], reason: string }}
 */
function loadRedVerdict({ before, now } = {}) {
  const a = commandList(before?.files).map(normPath);
  const b = commandList(now?.files).map(normPath);
  const files = [...new Set([...a, ...b])];
  if (!before?.sha || !now?.sha || before.sha !== now.sha) return { load: false, files, reason: 'the two red runs are not on the same commit' };
  if (!a.length || !b.length) return { load: false, files, reason: 'the failing test files of one run are not known' };
  const both = a.filter((f) => b.includes(f));
  if (both.length) return { load: false, files, reason: `${filesText(both)} failed in both runs of the same commit: a code red` };
  return { load: true, files, reason: `two runs of ${short(now.sha)} failed on different test files (${filesText(a)}; then ${filesText(b)})` };
}

/** A command section of a gates.mjs --log file: `===== <command> (exit N, S s) =====` or `(rerun, exit N, ...)`. */
const LOG_SECTION = /^===== (.+?) \((rerun, )?exit (\S+?)(?:,[^)]*)?\) =====$/;
const ANY_SECTION = /^===== .* =====$/;
/**
 * GATE-LOWS-S24-1: the lines gates.mjs itself appends after its rerun loop (the command rerun's or the file rerun's
 * `Not flaky: ...`, or `AFTER THE FILE RERUN: ...` before the commands a fail-fast run skipped). A green rerun section
 * of a red run is always followed by one of them before any other section.
 */
const RERUN_TRAILER = /^(Not flaky: .*The run stays red\.|AFTER THE FILE RERUN: )/;

/**
 * FIXUSER-5 fix round 3: the failing test files of a red gates.mjs run, read from its --log file, or null when not known.
 * gates.mjs writes one section per command (and per rerun) and appends its own lines after them (the FLAKY verdict, the
 * red gate digest), so the log as a whole never ends in a vitest summary. Per command the LAST section counts (a file
 * rerun names the files still red); a red one gives its files by lib/deltaClass.js failingTestFiles on its output cut
 * after the summary's Duration line. A red command whose files are not known makes the whole answer null. Pure.
 */
function logFailingFiles(log, { commands = null } = {}) {
  const lines = String(log ?? '').split(/\r?\n/);
  const last = new Map();
  // FIXUSER-5 review (security#4 L1): the headers come from the same stream as the tests' own output, so a test can
  // print a fake one. gates.mjs writes each command's section once and at most one rerun of it: a second header for
  // the same command, a second rerun, a rerun of a command not seen, or (with `commands`, the run's gate commands) a
  // header for a command the run does not have makes the answer unknown (null), so the red stands.
  const known = commandList(commands);
  const reruns = new Set();
  // GATE-LOWS-S24-1: a `(rerun, exit 0)` header is trusted only when gates.mjs's own trailer (RERUN_TRAILER) follows it
  // before any other kind of section, and no rerun header comes after that trailer (gates.mjs ends its rerun loop with
  // it). A forged green rerun header in a test's output (followed by that test output, the next command's section or
  // nothing) makes the answer unknown, so it can never hide a red command's files.
  let greenPending = false;
  let trailerSeen = false;
  let cur = null;
  for (const raw of lines) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '');
    const m = LOG_SECTION.exec(line);
    if (m && m[2] && trailerSeen) return null;
    if ((m && !m[2]) || (!m && ANY_SECTION.test(line))) {
      if (greenPending) return null;
    }
    if (!m && RERUN_TRAILER.test(line)) {
      greenPending = false;
      trailerSeen = true;
    }
    if (m) {
      if (m[2] && m[3] === '0') greenPending = true;
      cur = { exit: m[3], body: [] };
      // A rerun's header is the command plus its files (fileRerunCommand): it stands in for that command's section.
      const key = m[2] ? [...last.keys()].reverse().find((k) => m[1].startsWith(`${k} `)) ?? null : m[1];
      if (key == null) return null;
      if (m[2] ? reruns.has(key) : last.has(key)) return null;
      if (!m[2] && known.length && !known.includes(key)) return null;
      if (m[2]) reruns.add(key);
      last.set(key, cur);
      continue;
    }
    if (ANY_SECTION.test(line)) {
      cur = null;
      continue;
    }
    if (cur) cur.body.push(raw);
  }
  if (greenPending) return null;
  const files = [];
  let red = 0;
  for (const s of last.values()) {
    if (s.exit === '0') continue;
    red++;
    const body = s.body.map((l) => l.replace(/\u001b\[[0-9;]*m/g, ''));
    const end = body.map((l) => /^\s*Duration\s/.test(l)).lastIndexOf(true);
    const found = end < 0 ? null : DC.failingTestFiles(body.slice(0, end + 1).join('\n'));
    if (!Array.isArray(found) || !found.length) return null;
    for (const f of found) if (!files.includes(f)) files.push(f);
  }
  return red ? files : null;
}

/** The LOAD line receive prints when the rerun of the failing files passed (loadRedVerdict, fileOutcome). */
function loadLine(id, verdict, sha) {
  return (
    `LOAD: ${id}'s quick gate is red from load, not code: ${verdict.reason}, and a rerun of only those files on ${short(sha)} ` +
    'passed. No fix round is written and no plateau counts it; the batch gate decides.'
  );
}

/** "a, b, c (+N more)": every file up to `max`, then the count of the rest (FR-23: never only the first). */
function filesText(files, max = 10) {
  const list = commandList(files);
  return `${list.slice(0, max).join(', ')}${list.length > max ? ` (+${list.length - max} more)` : ''}`;
}

module.exports = {
  setup,
  rerunPlan,
  outcome,
  timesOnTrack,
  summaryLines,
  packageSection,
  MAX_FILES,
  fileSetup,
  fileRerunCommand,
  declaredWrapper,
  filePlan,
  passedFiles,
  fileOutcome,
  runGreen,
  filesText,
  changedByTrack,
  fileFlakyLine,
  loadRedVerdict,
  loadLine,
  logFailingFiles,
};
