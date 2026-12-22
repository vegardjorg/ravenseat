// =============================================================
// gateEvidence.js: the trusted gate evidence, the gate runs `ravenseat receive`, `ravenseat merge` and the push check rely on.
//
// Why: `ravenseat receive` used to trust the track's own RESULT line (`gates=OK`), and the base gate's skip rule trusted the
// `gate` rows in the time log. Both come from the track: it writes the RESULT line itself, and the time log is a plain
// file every agent appends to (hook-time.mjs, gates.mjs run in the track's worktree). A track that wanted to (or text it
// read that told it to) could claim a green gate it never ran, or add a green row for a sha nobody tested. The time log
// stays what it was: measurement. Decisions read only this store.
//
// The rule: an entry is evidence for a commit only when ALL hold:
//   - it was written by gates.mjs (`--quick` or `--full`) when run by the orchestrator's side: `ravenseat receive` and `ravenseat merge`
//     pass `--evidence`, and a run in the MAIN checkout (not a linked worktree: what the orchestrator does before a batch
//     push) records by default. A track's own run in its worktree never records evidence, so it is informational, like
//     its RESULT line;
//   - its writer is the orchestrator: gates.mjs writes `writer: "orchestrator"` from its own process AFTER the gate
//     commands have exited (they are child processes with a scrubbed environment, lib/gateEnv.js, and never get the
//     store's path from gates.mjs). An entry with any other writer is never evidence;
//   - `sha` is the HEAD commit at the start of the run and HEAD did not move during it (gates.mjs leaves sha out then);
//   - `clean` is true: no uncommitted tracked changes when the run started (untracked files are not counted, as for the
//     base gate's skip rule);
//   - it ran every command the caller needs (the quick gates for receive, the full gates for the push);
//   - its `setup_hash` is the hash of the CURRENT control setup (setupHash: the configured quick and full gate
//     commands), when the caller asks for one. A changed gate setup needs a new run on the same sha; the old entries stay
//     in the store as history (the store is append-only, entries are never overwritten).
// The NEWEST entry for a sha and kind decides (a later red run beats an earlier green one).
//
// gateEvidence.mode (owner decision B2, modeOf): own (the default) = receive AND merge read this store for the quick gates
// on the track tip and run them when it has nothing (merge never believes the task's gate_check in queue.json); external
// = also an entry with runner "external-ci" (externalEntry, a green GitHub run of every gateEvidence.external name on
// exactly the sha, written by gates.mjs --full) counts for the full gate, and only there (verdictFor); off = receive and
// merge take the track's gates=OK and gate_check as before. The owner rows those commands rely on are in lib/ownerLog.js.
//
// Legacy entries (written before setup_hash and writer existed, so they have neither field): they count only where they
// counted before, that is for the push check (fullGateVerdict) and for callers that pass no setup hash, and only while
// the caller allows legacy (`legacy: true`, the default). `ravenseat receive` reuses only an entry with the current setup hash
// and writer "orchestrator" (`legacy: false`), so after the upgrade it runs the quick gates once more. An entry that HAS
// a writer other than "orchestrator" is never accepted, by any caller.
//
// Tamper check (recordRun): gates.mjs opens a window before the first gate command starts (openWindow: a snapshot of the
// store in its own memory) and compares when the last one has exited. What changed during the run that no locked writer
// sealed (a gate command wrote to it, or wrote outside the lock) is put back as it was BEFORE the run and the run's own
// entry is appended as RED with `tampered: true`. EVIDENCE-LOCK-1 (see "run windows and run files" below): the lock is
// held only to open the window and to record, so runs of one project run their commands side by side, and another
// run's locked write during the window is no tampering. A process that writes after gates.mjs has exited is not caught
// (no OS isolation, below).
// recordRun also takes a `tamperReason` from the caller (gates.mjs: git hooks or executing config changed during the run,
// lib/gitExecSurface.js): the run is then red with `tampered: true` and `tamper_reason` naming what changed.
// RACE-1: every writer takes the evidence lock (`<store>.lock`, the slot gates.mjs holds for a recording run): append
// waits for it (bounded, withStoreLock) unless its caller says it holds it (`lockHeld`, recordRun's own appends). Before,
// the done command's entry (cli/merge/evidence.mjs) and the external CI entry (gates.mjs) were written without it, so a
// done command at receive or merge that overlapped another track's evidence gate made that run RED tampered and its own
// entry was dropped.
//
// What the evidence covers (coverage, coverageLine): a sha names the commit, but the commands can read more than it. An
// entry says where it ran (`runner`: "local-worktree", or "clean-checkout" with gates.runner clean, lib/gateClean.js) and what it could
// see beyond the commit (`shared_links`, `untracked`, `ignored_present`, read by lib/gateCoverage.js before the first
// command). Same sha, different result is possible with "local-worktree". Untracked files are not forbidden; they are
// shown. These fields do not decide anything yet. Entries from before them stay readable and have no coverage.
//
// Out of the track's reach: the store is a file in the data folder that no track instruction mentions, and the push
// guard (hook-push-guard.mjs) denies a queue agent's shell command that names the store or passes `--evidence` or
// `--cwd` to the gate runner (tamperReason). Limits, on purpose: the agents run as the same OS user. A queue agent's Write/Edit/
// NotebookEdit on the file is denied by hook-write-guard.mjs (lib/writeGuard.js), but a Bash write or a gate run after
// `cd` into the main checkout is not stopped by a hook; the store is a guard
// against claims and casual forgery, not a security boundary against a hostile process.
//
// The file: <dataFolder>/gate-evidence.json, { version: 1, entries: [entry, ...] } (the newest last, at most MAX_ENTRIES).
//   entry = { id, time, by: "gates.mjs", writer: "orchestrator", sha, setup_hash, kind: "quick"|"full", ok, exit, clean,
//             gates: [commands], failed: [commands], flaky?: [commands], timed_out?, tampered?, tamper_reason?, track?,
//             branch?, main_tree, runner, shared_links?: [{ path, lock_hash?, target_lock_hash? }], untracked?: count,
//             ignored_present?: count, clean_copy?: { copy, dependencies } (runner clean-checkout only) }
//   flaky = the commands that were red, then green on a rerun on the same commit (lib/trackFlaky.js); the entry is then
//   green with `failed` empty. A full run whose file rerun was green (rf1, lib/trackFlaky.js filePlan) has the commands
//   in `flaky` too, and the test FILES that were red, then green on a rerun of only them, in `flaky_files`; the push
//   proof accepts it and push-check names them. On a red full entry, flaky_files are the files that passed on the rerun
//   while others stayed red (failing_files); a delta proof on that base names them.
//   failing_files (dp1 r1 #8, a red full entry only): the test files its vitest output named as failing, when that output
//   accounted for every failure (lib/deltaClass.js failingTestFiles); deltaPlan accepts such a red base for a delta run
//   whose change includes every one of them.
//   legacy entry = the same without id, writer, setup_hash and runner.
//   done entry (kind "done", doneEntry below): the done command's own evidence; the gate readers never count it.
//   delta entry (kind "delta", DP-1, `gates.mjs --delta`): the quick gate commands run on the tip T against `base` A (the
//   newest ancestor with a green full run, QUEUE_GATE_BASE=A, so test-changed runs the changed tests), with
//   `clean_after` (the tree, untracked files included, and HEAD unchanged by the run), `tests_seen`, `changed` (the
//   paths A..T) and `ran_files` (dp1 r2 #3: the test files vitest showed as passed, which must hold every changed test
//   and so every failing file of a red base). latest() and the quick/full readers never see it (their kinds), so it never stands in for a quick gate.
//
// The push proof (pushProof, DP-1, setting gates.deltaProof, default on): the push check and the push guard accept the
// tip T when the full gate is green on T itself (as before), OR when all of these hold: the newest delta entry on T is
// green, trusted (writer orchestrator, current setup_hash), ran every quick gate command, saw more than 0 tests and left
// the tree clean; its base A is the newest commit on T's first-parent line with a trusted full entry (deltaPlan,
// strictFullVerdict: current setup_hash, no legacy entries; a red run there is never stepped over to an older green
// one, dp1 r1 #11) and that entry is green; and git's own diff A..T is tests and docs only (lib/deltaClass.js
// readDelta, read again at push time, never taken from the entry). The words say what was proven: "full GREEN at A, only tests/docs since
// (delta GREEN at T, n tests)". Friction: none added; it accepts a narrower proof that still ran every changed test
// (and the doc readers) on T, and a red full run on T still wins.
// The repair proof (RP-1, FR-52) is the same rule on a red A: its entry names every failing test file (failing_files,
// from the vitest output, or vitest's own results cache when the output alone cannot confirm them), git's diff A..T
// touches every one of them with tests and docs only, and the green delta run on T showed it ran them. push-check says
// "full RED at A repaired: delta GREEN at T, files ..." (repairText), and before the delta run it names `gates --delta`
// (repairableText). A red A with unknown failing files, a failing file the change did not touch, or any code change
// since A is no proof: that still needs a full run.
//
// DP-5, the CI proof (ciProof, setting push.ciProof, OFF by default; turning it on needs the owner's confirmation):
// when neither a full run on T nor a delta proof holds, the push check and the push guard accept T when every workflow
// in push.ciProofWorkflows has, per workflow file and per event (push or pull_request only), its newest run on exactly T
// completed with conclusion success, and at least one push run (ciCheck; dp5b L3: a pull_request run tested T merged
// into a target branch gh does not name, so it never proves T, but a red one still stops it), read with one `gh run list --commit T --repo <push remote's repo>` (the
// CI watch's call, lib/ciWatch.js runListArgs) through a runner the caller passes. A red local full or delta run on T
// stops it first. No gh, not logged in, a remote that is not plainly a GitHub repo, a pending run, another sha, skipped
// or neutral: no proof, and `ciWhy` says why in one line. It never
// waits for CI, so it fits a commit CI already ran on a remote branch (a PR branch), not a fresh local commit. Words:
// "CI GREEN at T (CI), a run that already finished on exactly this commit". Friction: none added (it removes a local
// full run where CI already proved the tip); one gh call per push-check and per guarded base push while it is on and
// the tip has no local proof. Off by default because it trusts the remote CI setup in place of the local gates.
// Pure except readStoreText/readStore/writeStore/append/withStoreLock/recordRun/openWindow/prepareWindow/pruneWindows/
// watchWindow (a worker thread, runWatch)/extendWindow/closeWindow/liveWindows/pushProof (one small file and the run
// folder beside it, written atomically; git through an injected runner; a sealed write and a window's check ask the OS
// through lib/evidenceWitness.js).
// Tested in lib/__tests__/gateEvidence.test.ts, __tests__/queueGateEvidence.test.ts and __tests__/queueBaseGate.test.ts;
// the lock in lib/__tests__/gateEvidenceAppendLock.test.ts; the run windows and run files (EVIDENCE-LOCK-1) and their
// forgery red team (review r1) in __tests__/gateEvidenceRunFiles.test.ts.
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
// The 'gate-evidence' family of the storage layer (lib/store/families.js): written through FileBackend.
const FB = require('./store/fileBackend.js');
const path = require('node:path');
const { CLI_PATTERN } = require('./productNames.js');

/** The store's file name in the data folder. */
const FILE_NAME = 'gate-evidence.json';
/** Entries kept (the oldest dropped first). */
const MAX_ENTRIES = 200;
/** The kinds that can be evidence (a precheck runs only some checks on some files, never evidence). */
const KINDS = new Set(['quick', 'full', 'delta']);
/** The only writer whose entries are evidence. */
const WRITER = 'orchestrator';
/** Where a run happens today: in a working tree on this machine, as the same user, with what that tree holds. */
const RUNNER_LOCAL = 'local-worktree';
/**
 * An external CI result (gateEvidence.mode external, owner decision B2): green runs of the listed GitHub check names on
 * exactly this sha, read with `gh` by gates.mjs --full. Evidence only for the full gate, only in mode external and only
 * for the names it was recorded with; never for receive's quick gates.
 */
const RUNNER_EXTERNAL = 'external-ci';
/** A fresh copy of exactly the commit (gates.runner clean, lib/gateClean.js): no untracked or ignored file of the worktree. */
const RUNNER_CLEAN = 'clean-checkout';
/** gateEvidence.mode: own (the default), external, off. */
const MODES = ['own', 'external', 'off'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const commandList = (v) => (Array.isArray(v) ? v.filter((g) => typeof g === 'string' && g.trim()).map((g) => g.trim()) : []);
/**
 * GATE-PATHS-OBJ-1 (review 18.12 H2): a configured gate list (gates.quick, gates.full, a class list) as { cmd, paths }
 * rows, through the one normaliser lib/gateClass.js shares (gateRows), so an ECO-4 object row { cmd, paths } is never
 * dropped. commandList stays for the lists an entry stores (always strings).
 */
const gateRowList = (v) => require('./gateClass.js').gateRows(v);
const gateCommands = (v) => gateRowList(v).map((r) => r.cmd);
/** The zero-test hits of a run as stored in an entry (lib/zeroTests.js): { command, runner, signal }, short strings. */
const zeroTestsList = (v) =>
  (Array.isArray(v) ? v : [])
    .filter((z) => z && typeof z.command === 'string' && z.command.trim() && typeof z.signal === 'string' && z.signal.trim())
    .map((z) => ({ command: z.command.trim(), runner: String(z.runner ?? '?').slice(0, 40), signal: z.signal.trim().slice(0, 80) }));

/**
 * The hash of the control setup: the configured quick and full gate commands (config().gates), trimmed, in order. The
 * same commands in the same order give the same hash; any change (a command added, removed, edited or moved, in quick
 * or in full) gives another. Both lists go in, so a quick entry and a full entry from the same setup share the hash
 * (receive accepts a full run that covered the quick gates). Pure.
 * HF-1 (BM-AUDIT-3 part 1): `<v1>.q<quick>.f<full>`: the v1 hash of both lists (sha256 hex, what entries carried before,
 * and still first, so a reader that takes its first characters sees the same value), then one hash per list (32 hex).
 * trusted() compares an entry by its own kind's list (setupMatches): a change to gates.full alone no longer voids every
 * quick entry, and an old v1-only entry still matches while the whole setup is the same.
 * @param {{ quick?: unknown, full?: unknown } | null | undefined} gates
 */
function setupHash(gates) {
  const sha = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
  // GATE-PATHS-OBJ-1: a string row hashes as before (so a string-only setup keeps its hash); an object row with paths
  // hashes with them, so a changed paths list is another setup.
  const hashRows = (list) => gateRowList(list).map((r) => (r.paths ? { cmd: r.cmd, paths: r.paths } : r.cmd));
  const quick = hashRows(gates?.quick);
  const full = hashRows(gates?.full);
  const v1 = sha({ v: 1, quick, full });
  return `${v1}.q${sha({ v: 2, quick }).slice(0, 32)}.f${sha({ v: 2, full }).slice(0, 32)}`;
}

/** A setup hash split in its parts: { v1, q, f } (q and f null for an old v1-only hash); null when it is neither. Pure. */
function parseSetup(h) {
  const m = /^([0-9a-f]{64})(?:\.q([0-9a-f]{32})\.f([0-9a-f]{32}))?$/.exec(String(h ?? ''));
  return m ? { v1: m[1], q: m[2] ?? null, f: m[3] ?? null } : null;
}

/**
 * Does an entry's setup hash speak for the one asked for (HF-1)? The same text always. With both per-list parts: a
 * quick or delta entry needs the same quick list, a full entry the same full list (covers() still checks every command
 * the caller needs ran). An old v1-only hash on either side: the whole setup must be the same (the v1 parts). Pure.
 */
function setupMatches(have, want, kind) {
  if (have === want) return true;
  const h = parseSetup(have);
  const w = parseSetup(want);
  if (!h || !w) return false;
  if (h.q && w.q) {
    if (kind === 'quick' || kind === 'delta') return h.q === w.q;
    if (kind === 'full') return h.f === w.f;
    return false;
  }
  return h.v1 === w.v1;
}

/** A new entry id (random, so two runs in the same millisecond differ). */
function newId() {
  return `ge-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

/** The store file in a data folder. */
function storeFile(folder) {
  return path.join(folder, FILE_NAME);
}

/**
 * The value gates.mjs gives its gate commands in QUEUE_EVIDENCE_LOCK: it holds the evidence lock of exactly this store.
 * A hash of the store's path, not the path: the scrubbed gate environment (lib/gateEnv.js) does not name the store.
 * Why per store (GN-1): a plain "held" was inherited by every nested run, so a gate command whose tests run ravenseat on
 * a project of their own (a second store) skipped that store's lock, and two such runs read each other as tampering.
 * The folder goes through realpath (junctions, links, subst and 8.3 names): one store spelled two ways would make a
 * nested run wait for its own parent's lock until its time limit. A folder that does not exist yet keeps path.resolve.
 * Reads the file system (realpath) only.
 */
function lockToken(file) {
  let abs = path.resolve(String(file));
  // Resolve the nearest folder that exists and keep the rest as written (CI-9d0df67): a parent takes its token before
  // the store folder is made, its nested run after, and both must get the same spelling (8.3 names, junctions).
  const rest = [path.basename(abs)];
  let dir = path.dirname(abs);
  for (;;) {
    try {
      abs = path.join(fs.realpathSync.native(dir), ...rest);
      break;
    } catch {
      // error-ignored: this folder is not made yet; try its parent, and at the root keep the resolved path
      const up = path.dirname(dir);
      if (up === dir) break;
      rest.unshift(path.basename(dir));
      dir = up;
    }
  }
  const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
  return `held:${crypto.createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

/** Does the parent process hold the evidence lock of `file` (QUEUE_EVIDENCE_LOCK is its lockToken)? */
function lockHeldByParent(env, file) {
  return !!file && env?.QUEUE_EVIDENCE_LOCK === lockToken(file);
}

/** The store from the file's text (null: no file); an empty store when it is missing or broken. Pure. */
function parseStore(text) {
  try {
    const s = JSON.parse(String(text));
    if (isObject(s) && Array.isArray(s.entries)) return { version: 1, entries: s.entries.filter(isObject) };
  } catch {
    // missing or broken: no evidence, so the caller runs the gate or asks
  }
  return { version: 1, entries: [] };
}

/** The compacted store file's raw text, or null when it cannot be read. */
function readRaw(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * The store's whole state as one text, for a whole-store compare (recordRun with a text `before`): the compacted file's
 * raw text, null when there is neither it nor a run file; with run files (EVIDENCE-LOCK-1) a JSON text of the entries a
 * reader sees plus every file of the run folder by name and hash, so any write anywhere in the store changes it.
 */
function readStoreText(file) {
  const raw = readRaw(file);
  const dir = readRunDir(file);
  if (!Object.keys(dir.files).length && !dir.sealedText) return raw;
  const files = Object.entries(dir.files).map(([n, t]) => `${n}:${textHash(t)}`);
  return JSON.stringify({ version: 1, entries: [...parseStore(raw).entries, ...sealedEntries(dir)], run_files: files, sealed: dir.sealedText });
}

/**
 * The store's content: the compacted file's entries, then the sealed run files' entries in the order they were written
 * (EVIDENCE-LOCK-1). An empty store when nothing can be read (missing evidence is the safe direction).
 */
function readStore(file) {
  // AUD-B2-3 (claim 1): the run folder first, the compacted file second, and a run entry whose id is already in the
  // compacted file is dropped. Compaction (writeLocked) writes the file, then clears the folder, without a reader lock: in
  // the other order a reader between those two steps saw [S, e, S], and latest() took the old S over the newer e.
  const dir = readRunDir(file);
  const store = parseStore(readRaw(file));
  if (!Object.keys(dir.sealed).length) return store;
  const ids = new Set(store.entries.map((x) => x.id).filter((id) => id != null));
  return { version: 1, entries: [...store.entries, ...sealedEntries(dir).filter((x) => x.id == null || !ids.has(x.id))] };
}

/**
 * Writes the store atomically (lib/store/fileBackend.js: a unique tmp file and a rename, the tmp removed on any
 * failure), so a reader never sees half a file and a full disk leaves nothing behind.
 */
function writeStore(file, store) {
  FB.writeJson(file, store);
}

/**
 * One entry from a gates.mjs run, or null when the run cannot be evidence (another kind, no sha, cleanliness unknown).
 * The writer is always "orchestrator": only gates.mjs's own process calls this, after the gate commands have exited.
 * `setupHash` (setupHash(config().gates)) is left out only by old callers; such an entry is then trusted as legacy is.
 * `tampered` (recordRun) makes the entry red whatever the exit code.
 * @param {{ id?: string, time?: string, sha?: string|null, setupHash?: string|null, kind: string, exit: number,
 *   clean?: boolean, gates?: string[], failed?: string[], timedOut?: boolean, tampered?: boolean, track?: string|null,
 *   branch?: string|null, mainTree?: boolean,
 *   coverage?: { sharedLinks?: object[], untracked?: number|null, ignoredPresent?: number|null } }} r
 */
function entry(r) {
  if (!KINDS.has(r?.kind)) return null;
  if (typeof r.sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(r.sha)) return null;
  if (typeof r.clean !== 'boolean') return null;
  // A delta run (DP-1) is evidence only against a named full commit.
  if (r.kind === 'delta' && (typeof r.base !== 'string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(r.base))) return null;
  const e = {
    id: r.id ?? newId(),
    time: r.time ?? new Date().toISOString(),
    by: 'gates.mjs',
    writer: WRITER,
    sha: r.sha,
  };
  if (typeof r.setupHash === 'string' && r.setupHash) e.setup_hash = r.setupHash;
  Object.assign(e, {
    kind: r.kind,
    ok: r.exit === 0 && r.tampered !== true,
    exit: r.exit,
    clean: r.clean,
    gates: commandList(r.gates),
    failed: commandList(r.failed),
  });
  // dp1 r1 #8: a red full run's failing test files (lib/deltaClass.js failingTestFiles), when its output accounted for
  // every failure; a delta run may then fix exactly those (deltaPlan). dp1 r2 #1: more than 200 keeps none (a cut list
  // would let deltaPlan miss a failing file), so the red base is refused.
  const failingFiles = commandList(r.failingFiles);
  if (r.kind === 'full' && !e.ok && failingFiles.length && failingFiles.length <= 200) e.failing_files = failingFiles;
  if (r.kind === 'quick' && commandList(r.pathSkipped).length) e.path_skipped = commandList(r.pathSkipped);
  if (r.kind === 'delta') {
    e.base = r.base;
    e.clean_after = r.cleanAfter === true;
    e.changed = commandList(r.changed).slice(0, 100);
    // dp1 r2 #3: the test files the run showed as passed (lib/deltaClass.js ranTestFiles); none past 1000, never cut.
    const ran = commandList(r.ranFiles);
    if (ran.length && ran.length <= 1000) e.ran_files = ran;
  }
  if (r.timedOut) e.timed_out = true;
  if (r.timedOut && commandList(r.timedOutGates).length) e.timed_out_gates = commandList(r.timedOutGates);
  // RV-GWD: commands gates.mjs did not start after a stall. They stay in failed (flakyRecheck reruns them) and
  // lib/baseHealth.js timeoutOnly does not count them red. Only on a stalled run, and only names that are in failed.
  const notStarted = r.timedOut ? commandList(r.notStarted).filter((c) => e.failed.includes(c)) : [];
  if (notStarted.length) e.not_started = notStarted;
  // Red, then green on a rerun on the same commit (lib/trackFlaky.js): only on a green entry.
  if (e.ok && commandList(r.flaky).length) e.flaky = commandList(r.flaky);
  // rf1: the test files a full run's file rerun found flaky (red, then green alone on the same commit). On a green entry
  // all of them; on a red one the files that passed while others stayed red. Kept apart from `flaky` (commands).
  const flakyFiles = commandList(r.flakyFiles);
  if (r.kind === 'full' && flakyFiles.length && flakyFiles.length <= 200) e.flaky_files = flakyFiles;
  if (e.ok && commandList(r.quarantined).length) e.quarantined = commandList(r.quarantined).slice(0, 200); // FLAKY-Q: green only with these quarantined files (or load-note commands) red, lib/quarantine.js
  // Green, but no tests ran (lib/zeroTests.js, GS-1): which green command, which runner and which fixed signal. A caveat
  // for receive and the board, never part of the verdict; only on a green entry.
  const zero = zeroTestsList(r.zeroTests);
  if (e.ok && zero.length) e.zero_tests = zero;
  // LR-1: how many tests the green commands showed (lib/zeroTests.js testsSeen), only on a green entry and only when a
  // runner's count was recognised; absent is read as null (unknown), which keeps the light review on.
  if (e.ok && Number.isInteger(r.testsSeen) && r.testsSeen >= 0) e.tests_seen = r.testsSeen;
  if (r.tampered) e.tampered = true;
  if (r.track) e.track = String(r.track);
  if (r.branch) e.branch = String(r.branch);
  e.main_tree = r.mainTree === true;
  e.runner = r.runner === 'clean' ? RUNNER_CLEAN : RUNNER_LOCAL;
  // How the clean copy was made (lib/gateClean.js): git worktree or archive, dependencies linked or installed.
  if (e.runner === RUNNER_CLEAN && r.cleanCopy)
    e.clean_copy = { copy: String(r.cleanCopy.copy ?? 'worktree'), dependencies: String(r.cleanCopy.dependencies ?? 'link') };
  const c = r.coverage;
  if (Array.isArray(c?.sharedLinks)) e.shared_links = c.sharedLinks;
  if (Number.isInteger(c?.untracked)) e.untracked = c.untracked;
  if (Number.isInteger(c?.ignoredPresent)) e.ignored_present = c.ignoredPresent;
  return e;
}

/** Full entries kept apart from the cap, so ~50 tasks' quick and done rows never push out the push evidence (audit P0-6). */
const KEEP_FULL = 20;

/**
 * The store with the entry appended. Over MAX_ENTRIES the oldest entries go, except the newest KEEP_FULL full ones,
 * which stay (the push check reads them). Order is kept. Pure.
 */
function add(store, e) {
  if (!e) return store;
  const all = [...(store?.entries ?? []), e];
  if (all.length <= MAX_ENTRIES) return { version: 1, entries: all };
  const fullIdx = [];
  for (let i = all.length - 1; i >= 0 && fullIdx.length < KEEP_FULL; i -= 1) if (all[i]?.kind === 'full') fullIdx.push(i);
  const keepFull = new Set(fullIdx);
  const drop = all.length - MAX_ENTRIES;
  let dropped = 0;
  const entries = all.filter((x, i) => {
    if (dropped < drop && !keepFull.has(i)) {
      dropped += 1;
      return false;
    }
    return true;
  });
  return { version: 1, entries };
}

/** The evidence lock's folder for a store (the gate queue's slot mechanism, lib/gateQueue.js; gates.mjs takes the same). */
function lockRoot(file) {
  return `${file}.lock`;
}
/** How long append waits for the evidence lock by default: the gate queue's own ceiling (gateQueue.maxWaitMin). */
const LOCK_WAIT_MS = 30 * 60_000;
/** RACE-1b: the evidence-lock wait for a project, from gateQueue.maxWaitMin (minutes, default 30). */
function lockWaitMs(config) {
  const m = Number(config?.gateQueue?.maxWaitMin);
  return Number.isFinite(m) && m > 0 ? m * 60_000 : LOCK_WAIT_MS;
}
/** How often append looks at the lock again while it waits. */
const LOCK_POLL_MS = 200;
/** FLAKE-FR-1: how often a recording run's write waits for the lock in all (recordWindow), and each retry's wait. */
const WRITE_TRIES = 3;
const WRITE_RETRY_WAIT_MS = 30_000;
/** A waiter goes on without the lock (fail open, as the gate queue) after this many rounds of only file errors. */
const LOCK_FAILED_ROUNDS = 3;
const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));

/**
 * Runs `fn` while this process holds the evidence lock of `file` (RACE-1). The same lock and protocol as gates.mjs's
 * recording run (one slot under `<store>.lock`, lib/gateQueue.js tryAcquire; a dead holder is taken over), so a writer
 * outside a gate run (the done command's entry, cli/merge/evidence.mjs; the external CI entry, gates.mjs) waits for a
 * recording gate run to end instead of changing the store between its before-snapshot and its compare (recordRun), which
 * made that run RED tampered and dropped the writer's entry.
 * No wait, and `fn` runs at once: `lockHeld` (the caller holds the lock: recordRun's caller, gates.mjs), or an ancestor
 * gate run holds this store's lock (QUEUE_EVIDENCE_LOCK or the run mark, as gates.mjs nestedInStore): waiting for the
 * parent would only end at the time limit, and the parent's tamper check sees the write, as before. A lock folder that
 * cannot be used runs `fn` without it (fail open, as the gate queue). The wait is bounded (`waitMs`): past it `fn` never
 * runs and the result is { ran: false, gaveUp: true } (no entry is the safe direction: the caller runs again or asks).
 * Synchronous (the callers are); `onWait` gets the holders once, when the wait starts.
 * NOT for a caller that holds the lock in this same process without saying so: the gate queue reads a slot with this
 * process's pid as a leftover and takes it over.
 * @returns {{ ran: boolean, value?: unknown, gaveUp?: boolean, waitedMs: number }}
 */
function withStoreLock(file, fn, { lockHeld = false, waitMs = LOCK_WAIT_MS, pollMs = LOCK_POLL_MS, env = process.env, onWait = defaultOnWait } = {}) {
  const t0 = Date.now();
  const done = (value) => ({ ran: true, value, waitedMs: Date.now() - t0 });
  const GQ = require('./gateQueue.js');
  if (lockHeld || isNested(env, file)) return done(fn());
  const root = lockRoot(file);
  let failedRounds = 0;
  let announced = false;
  for (;;) {
    const r = GQ.tryAcquire({ root, slots: 1, who: { kind: 'evidence-append' } });
    if (r.ok) {
      try {
        return done(fn());
      } finally {
        GQ.release(r.slot);
      }
    }
    failedRounds = r.failed && !r.holders.length ? failedRounds + 1 : 0;
    if (failedRounds >= LOCK_FAILED_ROUNDS) return done(fn());
    if (!announced && r.holders.length) {
      announced = true;
      try {
        onWait(r.holders, { file, waitMs });
      } catch {
        // error-ignored: the line is information only
      }
    }
    const left = t0 + waitMs - Date.now();
    if (left <= 0) return { ran: false, gaveUp: true, holders: r.holders, waitedMs: Date.now() - t0 };
    pauseSync(Math.min(pollMs, left));
  }
}

/** The one line a waiting append prints (stderr, so a caller's parsed stdout stays as it was). */
function defaultOnWait(holders, { waitMs }) {
  const who = holders.map((h) => `${h.track ?? h.kind ?? '?'}, pid ${h.pid ?? '?'}`).join('; ');
  console.error(
    `EVIDENCE: a gate run is recording evidence (${who}); this entry waits for it (at most ${Math.round(waitMs / 60_000)} min), ` +
      'so neither reads the other as tampering.',
  );
}

/**
 * Appends one entry to the store file, under the evidence lock (withStoreLock; `o.lockHeld` when the caller holds it).
 * Never throws: false when it could not be written, or the lock wait ended first (no evidence then).
 * @param {{ lockHeld?: boolean, waitMs?: number, pollMs?: number, env?: object, onWait?: Function }} [o]
 */
function append(file, e, o = {}) {
  try {
    if (!file || !e) return false;
    // EVIDENCE-LOCK-1: a write inside a gate run that has a window open on this store (QUEUE_EVIDENCE_LOCK or the run
    // mark) goes into the compacted file without the lock and unsealed, as before, so that run's tamper check sees it.
    if (!o.lockHeld && isNested(o.env ?? process.env, file)) {
      writeStore(file, add(parseStore(readRaw(file)), e));
      return true;
    }
    // Review r2 L3: this process's OS start time is read before the lock (once; a sealed line names it).
    if (liveWindows(file).length) require('./evidenceWitness.js').selfStartMs();
    const r = withStoreLock(file, () => ({ pending: writeLocked(file, e) }), o);
    // A sealed write waits, with the lock back, until the other windows' OS checks have seen it (review r1).
    if (r.ran) awaitChecks(file, r.value?.pending ?? null, { ackWaitMs: o.ackWaitMs });
    return r.ran === true;
  } catch {
    return false; // error-ignored: missing evidence makes the caller run the gate again or ask, never pass
  }
}

// ---- EVIDENCE-LOCK-1: run windows and run files ----
// Measured 13.12: one merge's full run held the evidence lock for 1,605 s while three receives (plans of 30-120 s) waited
// 20-30 min each. Now a recording run holds the lock only to open its window and to record (milliseconds):
//   - openWindow (under the lock, before the first gate command): registers the run's window in <data>/gate-evidence.d/
//     windows/<id>.json (pid, until) and keeps a snapshot IN THIS PROCESS's memory: the compacted file's text, every run
//     file's text and the sealed list. Nothing a gate command can write is ever read back as "this was mine".
//   - a locked write (writeLocked: recordRun, append) while another live window is open goes into a run file of its own,
//     <data>/gate-evidence.d/<seq>-<id>.json, and its name and hash into the sealed list (sealed.json), both under the
//     lock; with no other live window open it compacts: the compacted file gets the sealed entries and the new one, and
//     the run folder is emptied (so the compacted file never changes while a window is open).
//   - recordWindow (recordRun with a window, under the lock): tampered when the compacted file changed, a run file or a
//     sealed line from before the window changed or went, or a run file appeared that no locked writer sealed. Those are
//     put back (the window's snapshot) or removed, and the run's entry is red tampered, as before. A file another run
//     sealed under the lock during the window stays and is no tampering.
// Readers (readStore) see the compacted entries, then the sealed run files in the order they were written; an unsealed
// file is never read. A window whose pid is gone or whose `until` passed is not live (a run that died leaves none that
// counts); openWindow removes such windows, and those whose pid now runs another process (pid and start time from the OS).
// Who wrote a sealed file (review r1, owner 13.12, OS writer check: never env): the sealed line names the writer's pid
// and OS start time, and the writer keeps a witness child naming the file alive until every other live window has
// checked it (lib/evidenceWitness.js judge: also a known writer by its OS command line, never an orphan). A window checks
// each new sealed name while its commands run (watchWindow: a worker thread, so a busy or blocked main thread of the run,
// such as the clean copy's setup or the wait for the lock to record, never stops it) and again under the lock when it
// records; that run's watch is stopped only there, after the check.
// Review r2, each window's own check decides (owner 13.12, F-M1): a run is red tampered for what IT saw: its compacted
// file or its old run files changed, an unsealed new file, a sealed name whose writer runs inside THIS run's tree, or one
// the OS cannot tie to any run (writer gone, no witness, an orphan, not a known writer). A sealed name whose writer runs
// inside ANOTHER window's tree is removed without making this run red: that window's own watch saw it (its verdict names
// itself as the owner) and that run goes red. A tamper note (notes.json) is only a warning for the other windows.
// A process list that cannot be read gives no verdict and is asked again (F-H1); a run that still has an unchecked
// sealed name at its record records no evidence and says to run the gate again, never "tampered". Review r3 M1: the
// same for a writer found gone when this window may not have checked while it waited (the list failed for the name
// before, or the watch did not beat), and for a writer whose relative script the OS gives no folder for. Such a file
// leaves the run folder: no window confirmed its writer, and a file left there would stay read as evidence (and compacted
// later). HF2-GATE (B2b): it is moved to <run folder>/unverified/ (keepUnverified), never read, instead of deleted.
// Limits (all same-user, on purpose): the acks and notes are plain files, so a gate command can forge an ack (a writer
// then stops waiting early and its file is refused: that run's evidence is lost and its gate runs again, never green
// for a forger) or delete a note (only a warning); a write removed within one watch tick (WATCH_MS) by another window's
// record is not seen by the run it came from, which then stays green with a warning; lib/evidenceWitness.js header.
const RUN_DIR = 'gate-evidence.d';
const SEALED_NAME = 'sealed.json';
const WINDOWS_NAME = 'windows';
const NOTES_NAME = 'notes.json';
const ACKS_NAME = 'acks';
/**
 * HF2-GATE (B2b): the folder an unverified run file is moved to (never read as evidence, never compacted), so a process
 * list that could not be read never deletes another run's file; at most UNVERIFIED_KEEP files, the oldest go first.
 */
const UNVERIFIED_NAME = 'unverified';
const UNVERIFIED_KEEP = 50;
/** A window file's hand-over marker (the fast lane's capped run reran itself in the normal lane), beside <id>.json. */
const HANDED_OVER = '.closed';
/** The longest a window counts as live, whatever its run asked for. */
const WINDOW_MAX_SEC = 24 * 3600;
/**
 * How long a sealed writer waits at most for the other windows' checks (each normally answers in about a second; the
 * watch runs in a worker thread, so only a process list that keeps failing makes it longer).
 */
const ACK_WAIT_MS = 120_000;
/** A window whose watch has not beaten for this long is not waited for (its process hangs or is gone). */
const BEAT_STALE_MS = 15_000;
/** How often the record asks the OS again for its process list when it cannot be read (review r2 F-H1). */
const TABLE_TRIES = 3;
/** How often a window looks for new sealed names while its commands run. */
const WATCH_MS = 500;
const textHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
/** A run file's name: not the sealed list, the windows, the notes or the acks, not a tmp file of an atomic write. */
const isRunFileName = (n) => ![SEALED_NAME, WINDOWS_NAME, NOTES_NAME, ACKS_NAME, UNVERIFIED_NAME].includes(n) && !n.endsWith('.tmp') && !n.startsWith('.');
/** The names this process sealed itself, with their hashes (in memory only: nothing another process can write). */
const WROTE = new Map();

/** The run folder of a store (EVIDENCE-LOCK-1). */
function runDir(file) {
  return path.join(path.dirname(path.resolve(String(file))), RUN_DIR);
}
/** The folder of the open run windows of a store. */
function windowsDir(file) {
  return path.join(runDir(file), WINDOWS_NAME);
}

/**
 * The run folder now: { files: { name: text }, sealed: { name: hash }, seals: { name: { hash, pid, start } }, sealedText }.
 * Missing: all empty.
 */
function readRunDir(file) {
  const dir = runDir(file);
  const out = { files: {}, sealed: {}, seals: {}, sealedText: null };
  let names;
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return out; // no run folder: nothing written while a window was open
  }
  for (const n of names) {
    if (!isRunFileName(n)) continue;
    try {
      out.files[n] = fs.readFileSync(path.join(dir, n), 'utf8');
    } catch {
      // error-ignored: a folder or a file that went: not a run file
    }
  }
  out.sealedText = readRaw(path.join(dir, SEALED_NAME));
  try {
    const s = JSON.parse(String(out.sealedText));
    if (isObject(s)) {
      for (const [n, v] of Object.entries(s)) {
        if (!isObject(v) || typeof v.hash !== 'string') continue;
        out.sealed[n] = v.hash;
        out.seals[n] = v;
      }
    }
  } catch {
    // error-ignored: no list or a broken one: nothing is sealed
  }
  return out;
}

/** The entries of the sealed run files whose text still has the sealed hash, in name (= write) order. Pure. */
function sealedEntries(dir) {
  const out = [];
  for (const n of Object.keys(dir.files).sort()) {
    if (dir.sealed[n] !== textHash(dir.files[n])) continue;
    try {
      const e = JSON.parse(dir.files[n]);
      if (isObject(e)) out.push(e);
    } catch {
      // error-ignored: not an entry
    }
  }
  return out;
}

/** Is an ancestor gate run of this process holding a window (or, before EVIDENCE-LOCK-1, the lock) on this store? */
function isNested(env, file) {
  if (lockHeldByParent(env, file)) return true;
  const mark = require('./gateQueue.js').parentMark(env);
  return !!mark?.locks.includes(lockToken(file));
}

/** The live windows of a store other than `except`: the pid runs and `until` has not passed. */
function liveWindows(file, { except = null, now = Date.now() } = {}) {
  const { pidAlive } = require('./mergeLock.js');
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(windowsDir(file));
  } catch {
    return out;
  }
  for (const n of names) {
    if (!n.endsWith('.json') || n === `${except}.json`) continue;
    try {
      const w = JSON.parse(fs.readFileSync(path.join(windowsDir(file), n), 'utf8'));
      const until = Date.parse(w?.until);
      if (Number.isInteger(w?.pid) && Number.isFinite(until) && until > now && pidAlive(w.pid)) out.push({ id: n.slice(0, -5), ...w });
    } catch {
      // error-ignored: a broken or vanished window is not live
    }
  }
  return out;
}

/** Removes every run file and the sealed list (the windows stay). Caller holds the lock. */
function clearRunFiles(file) {
  const dir = runDir(file);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) if (n !== WINDOWS_NAME && n !== UNVERIFIED_NAME) fs.rmSync(path.join(dir, n), { force: true, recursive: true });
}

/**
 * HF2-GATE (B2b): moves an unverified run file (no window could confirm its writer: the process list could not be read,
 * or the writer was gone before a check) out of the run folder into <run folder>/unverified/, with its sealed line in
 * <name>.seal.json beside it. Out of the run folder it is never read as evidence and never compacted, so the tamper
 * check stays as strict as before; the file is kept for a person to look at instead of deleted. Caller holds the lock.
 * A move that fails removes the file, as before (fail closed). Keeps the newest UNVERIFIED_KEEP files.
 */
function keepUnverified(dir, name, seal) {
  const to = path.join(dir, UNVERIFIED_NAME);
  try {
    fs.mkdirSync(to, { recursive: true });
    require('./stateFile.js').renameWithRetry(path.join(dir, name), path.join(to, name));
    if (seal) FB.writeJson(path.join(to, `${name}.seal.json`), seal);
    const kept = fs.readdirSync(to).filter((n) => !n.endsWith('.seal.json') && !n.endsWith('.tmp')).sort();
    for (const n of kept.slice(0, Math.max(0, kept.length - UNVERIFIED_KEEP))) {
      fs.rmSync(path.join(to, n), { force: true });
      fs.rmSync(path.join(to, `${n}.seal.json`), { force: true });
    }
  } catch {
    fs.rmSync(path.join(dir, name), { force: true, recursive: true }); // error-ignored: not moved: removed, as before
  }
}

/**
 * Writes one entry while this process holds the lock (EVIDENCE-LOCK-1): into a sealed run file of its own while another
 * live window is open (`except`: the caller's own window), else compacted with the sealed run files into the store file.
 * A sealed write names this process (pid, start time) and starts its witness (lib/evidenceWitness.js) when a window of
 * another process will check it. Returns what the caller waits for after the lock is back (awaitChecks), or null.
 */
function writeLocked(file, e, { except = null } = {}) {
  const live = liveWindows(file, { except });
  if (live.length) {
    const W = require('./evidenceWitness.js');
    const dir = readRunDir(file);
    const seqs = Object.keys(dir.files).map((n) => Number(/^(\d{12})-/.exec(n)?.[1] ?? 0));
    const seq = String(Math.max(0, ...seqs) + 1).padStart(12, '0');
    const name = `${seq}-${String(e.id ?? newId()).replace(/[^A-Za-z0-9_-]/g, '')}.json`;
    const text = JSON.stringify(e);
    const hash = textHash(text);
    // A window of this same process needs no witness: it knows the name from WROTE.
    const waitFor = live.filter((w) => w.pid !== process.pid);
    const witness = waitFor.length ? W.startWitness(name, hash) : null;
    WROTE.set(name, hash);
    FB.writeText(path.join(runDir(file), name), text);
    FB.writeJson(path.join(runDir(file), SEALED_NAME), { ...dir.seals, [name]: { hash, pid: process.pid, start: W.selfStartMs() } });
    return { name, waitFor, witness };
  }
  const dir = readRunDir(file);
  let store = parseStore(readRaw(file));
  for (const s of sealedEntries(dir)) store = add(store, s);
  writeStore(file, add(store, e));
  if (Object.keys(dir.files).length || dir.sealedText != null || fs.existsSync(path.join(runDir(file), NOTES_NAME))) clearRunFiles(file);
  return null;
}

const ackFile = (file, name, windowId) => path.join(runDir(file), ACKS_NAME, `${name}@${windowId}`);
const beatFile = (file, windowId) => path.join(runDir(file), ACKS_NAME, `${windowId}.beat`);

/** Does window `w` still check (its file is there, its pid runs, its watch beat lately)? */
function stillChecking(file, w, now = Date.now()) {
  const { pidAlive } = require('./mergeLock.js');
  if (!fs.existsSync(path.join(windowsDir(file), `${w.id}.json`)) || !pidAlive(w.pid)) return false;
  let at = Date.parse(w.started);
  try {
    at = fs.statSync(beatFile(file, w.id)).mtimeMs;
  } catch {
    // error-ignored: no beat yet; the window's opening counts
  }
  return Number.isFinite(at) && now - at <= BEAT_STALE_MS;
}

/**
 * After a sealed write, with the lock back: waits (bounded) until every other window that checks has checked the name
 * (its ack), then ends the witness. A window that stops checking (its file gone, its process gone or hung) is not
 * waited for. The watch beats from a worker thread (watchWindow), so a run busy on its main thread is still waited for.
 */
function awaitChecks(file, pending, { ackWaitMs = ACK_WAIT_MS, pollMs = 100 } = {}) {
  if (!pending) return;
  const end = Date.now() + ackWaitMs;
  try {
    for (;;) {
      const open = pending.waitFor.filter((w) => !fs.existsSync(ackFile(file, pending.name, w.id)) && stillChecking(file, w));
      if (!open.length || Date.now() >= end) return;
      pauseSync(pollMs);
    }
  } finally {
    pending.witness?.stop();
  }
}

/**
 * Writes an empty file in the acks folder, making the folder first. general-RV2 (review AUD-B2-3 security#1 L1): another
 * process's closeWindow may rmdir the empty folder between the mkdir and the write; that ENOENT makes the folder again
 * and writes once more, so the ack or beat is not lost for a round. Throws any other error. `f`: the file system (tests).
 */
function writeInAcks(file, target, f = fs) {
  for (let i = 0; ; i++) {
    f.mkdirSync(path.join(runDir(file), ACKS_NAME), { recursive: true });
    try {
      f.writeFileSync(target, '');
      return;
    } catch (e) {
      if (e?.code !== 'ENOENT' || i >= 2) throw e;
    }
  }
}

/** Writes this window's ack for each name (the writers waiting in awaitChecks go on). Any error: they stop at the time limit. */
function ackNames(file, windowId, names) {
  try {
    if (!names.length) return;
    for (const n of names) writeInAcks(file, ackFile(file, n, windowId));
  } catch {
    // error-ignored: the writer waits until ACK_WAIT_MS and the window checks again when it records
  }
}

/** The tamper notes ({ windowId: text }), {} when none. Warnings only (review r2 F-M1). */
function readNotes(file) {
  try {
    const n = JSON.parse(fs.readFileSync(path.join(runDir(file), NOTES_NAME), 'utf8'));
    return isObject(n) ? n : {};
  } catch {
    return {};
  }
}

/** This process as a window owner: its pid and OS start time. */
function selfOwner() {
  return { pid: process.pid, start: require('./evidenceWitness.js').selfStartMs() };
}

/**
 * The window owners a writer must not run under: every window file of the store, every owner this window saw before
 * (a window file a gate command removed still counts) and this window's own process. { pid, start, handedOver? }:
 * handedOver when the owner left a hand-over marker (the fast lane's capped run, closeWindow).
 */
function windowOwners(file, win) {
  const seen = new Map(win.owners ?? []);
  let names = [];
  try {
    names = fs.readdirSync(windowsDir(file));
  } catch {
    // error-ignored: no window files
  }
  for (const n of names) {
    const handedOver = n.endsWith(HANDED_OVER);
    if (!handedOver && !n.endsWith('.json')) continue;
    try {
      const w = JSON.parse(fs.readFileSync(path.join(windowsDir(file), n), 'utf8'));
      if (!Number.isInteger(w?.pid)) continue;
      const start = Number.isFinite(w.pidStart) ? w.pidStart : null;
      const k = `${w.pid}:${start ?? ''}`;
      seen.set(k, { pid: w.pid, start, ...(handedOver || seen.get(k)?.handedOver ? { handedOver: true } : {}) });
    } catch {
      // error-ignored: a broken window file names nobody
    }
  }
  const self = win.self ?? selfOwner();
  seen.set(`${self.pid}:${self.start ?? ''}`, { pid: self.pid, start: self.start });
  if (win.owners) for (const [k, v] of seen) win.owners.set(k, v);
  return [...seen.values()];
}

/**
 * The new sealed names (not in the window's snapshot, hash as sealed) that still need the OS check: not sealed by this
 * process (WROTE), not already judged with this hash.
 */
function unjudged(win, dir) {
  return Object.keys(dir.files).filter((n) => !(n in win.files) && dir.sealed[n] === textHash(dir.files[n]) && WROTE.get(n) !== dir.sealed[n] && win.judged?.get(n)?.hash !== dir.sealed[n]);
}

/**
 * Judges `names` against one process list and keeps the verdicts on the window; returns them. A list that could not be
 * read gives no verdict at all (review r2 F-H1): the name stays unjudged, is marked `missed` and is asked again, never
 * stored as refused. Review r3 M1: a writer (or its witness) found gone is `unverified` (no evidence, run again; never
 * red) when this window may not have checked while the writer waited: the list failed for the name before, or the
 * window's watch was not beating (`win.stalled`), so the writer stopped waiting for it. A writer whose script cannot be
 * told (`unsure`) is unverified too.
 */
function judgeNames(file, win, dir, names, table) {
  const W = require('./evidenceWitness.js');
  if (!Array.isArray(table)) {
    for (const n of names) win.missed?.add(n);
    return [];
  }
  const owners = windowOwners(file, win);
  const out = [];
  for (const n of names) {
    const v = W.judge({ table, name: n, seal: dir.seals[n], owners, ...(win.writers ? { writers: win.writers } : {}) });
    if (v.retry) continue;
    const late = v.gone === true && v.owner == null && (win.missed?.has(n) || win.stalled === true);
    const j = { hash: dir.sealed[n], ok: !v.why, why: v.why, owner: v.owner, ...(late || v.unsure ? { unverified: true } : {}) };
    win.judged?.set(n, j);
    out.push({ name: n, ...j });
  }
  return out;
}

/** What changed since the window's snapshot in what was there before it: the compacted file, old run files, old sealed lines. Pure. */
function oldChanged(win, now) {
  return {
    changedRaw: now.raw !== win.raw,
    // A file another window removed (it refused its writer) is not a change here: only a file that is there and differs.
    changedOld: Object.keys(win.files).filter((n) => n in now.files && now.files[n] !== win.files[n]),
    changedSealed: Object.keys(win.sealed).filter((n) => n in now.files && now.sealed[n] !== win.sealed[n]),
  };
}

/**
 * Checks new sealed names while this window's commands run (gates.mjs, review r1; review r2 F-H2 and M2: in a WORKER
 * THREAD, so the run's main thread may block, as in the clean copy's setup or the wait for the lock to record, and the
 * watch still beats and answers). Every `everyMs` the worker beats; it looks for a change in what was there before the
 * window and judges the new sealed names with one asynchronous process list, then acks them, so a writer waits about a
 * second. Its verdicts reach this window's memory through a message port the main thread reads synchronously (drain),
 * never through a file. `tableFrom`: a module path whose processTable replaces the OS query (tests only; gates.mjs never
 * passes it). Returns { drain, stop }; stop drains first. Never throws (no watch: the record checks under the lock).
 */
function watchWindow(win, { everyMs = WATCH_MS, tableFrom = null } = {}) {
  const none = { drain() {}, stop() {}, lastBeat: () => 0 };
  if (!win?.id || !win.judged) return none;
  try {
    const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
    const { port1, port2 } = new MessageChannel();
    // The worker's last beat (epoch ms), shared memory: the record reads whether its watch was beating (review r3 M1).
    const beatBuf = new SharedArrayBuffer(8);
    const beatAt = new BigInt64Array(beatBuf);
    const worker = new Worker(`require(${JSON.stringify(__filename)}).runWatch(require('node:worker_threads').workerData)`, {
      eval: true,
      workerData: { port: port2, beatBuf, file: win.file, id: win.id, self: win.self ?? null, raw: win.raw, files: win.files, sealed: win.sealed, owners: [...(win.owners?.values() ?? [])], writers: win.writers ?? null, everyMs, tableFrom },
      transferList: [port2],
    });
    worker.on('error', () => {}); // error-ignored: no watch; the record checks under the lock
    worker.unref();
    let stopped = false;
    const drain = () => {
      for (let m = receiveMessageOnPort(port1); m; m = receiveMessageOnPort(port1)) {
        const x = m.message;
        if (x?.type === 'judged' && typeof x.name === 'string') win.judged.set(x.name, { hash: x.hash, ok: x.ok === true, why: x.why ?? null, owner: x.owner ?? null, ...(x.unverified === true ? { unverified: true } : {}) });
        else if (x?.type === 'missed' && typeof x.name === 'string') win.missed?.add(x.name);
        else if (x?.type === 'changed' && !win.changedSeen) win.changedSeen = String(x.why);
      }
    };
    const watch = {
      drain,
      lastBeat: () => Number(Atomics.load(beatAt, 0)),
      stop() {
        if (stopped) return;
        stopped = true;
        drain();
        worker.terminate().catch(() => {}); // error-ignored: it has ended already
        port1.close();
      },
    };
    win.watch = watch;
    return watch;
  } catch {
    return none; // error-ignored: no worker: the record checks under the lock
  }
}

/** The watch's worker thread (watchWindow). Not for other callers. */
function runWatch(d) {
  const W = require('./evidenceWitness.js');
  // test-pick: computed load of the worker's process-table seam d.tableFrom (a test hands its fake table module, the product never sets it)
  const table = d.tableFrom ? require(d.tableFrom).processTable : W.processTable;
  const win = { file: d.file, id: d.id, self: d.self, raw: d.raw, files: d.files, sealed: d.sealed, writers: d.writers ?? null, judged: new Map(), missed: new Set(), stalled: false, owners: new Map((d.owners ?? []).map((o) => [`${o.pid}:${o.start ?? ''}`, o])) };
  const beatAt = d.beatBuf ? new BigInt64Array(d.beatBuf) : null;
  let last = 0;
  let stalls = 0;
  // Review r3 M1: a gap in the beat (this thread stood still) let writers stop waiting: what the next scan finds gone
  // may have been honest (judgeNames: unverified, not refused).
  const gap = (t) => {
    if (last && t - last > BEAT_STALE_MS) {
      win.stalled = true;
      stalls += 1;
    }
  };
  const beat = () => {
    const t = Date.now();
    gap(t);
    last = t;
    if (beatAt) Atomics.store(beatAt, 0, BigInt(t));
    try {
      writeInAcks(win.file, beatFile(win.file, win.id));
    } catch {
      // error-ignored: a writer stops waiting for this window once its beat is stale
    }
  };
  beat();
  // The beat has its own timer: a slow process list (up to 20 s under load) never stops it.
  setInterval(beat, d.everyMs);
  let told = false;
  const tick = async () => {
    gap(Date.now());
    const seen = stalls;
    try {
      const dir = readRunDir(win.file);
      if (!told) {
        const c = oldChanged(win, { raw: readRaw(win.file), files: dir.files, sealed: dir.sealed });
        if (c.changedRaw || c.changedOld.length || c.changedSealed.length) {
          told = true;
          d.port.postMessage({ type: 'changed', why: 'the evidence store changed during the run' });
        }
      }
      const names = unjudged(win, dir);
      let read = true;
      if (names.length) {
        const list = await table();
        read = Array.isArray(list);
        if (!read) for (const n of names) d.port.postMessage({ type: 'missed', name: n });
        const done = judgeNames(win.file, win, dir, names, list);
        for (const v of done) d.port.postMessage({ type: 'judged', ...v });
        ackNames(win.file, win.id, done.map((v) => v.name));
      }
      // Every name written during a stall was judged in this scan: the next ones are judged as usual.
      if (read && stalls === seen) win.stalled = false;
    } catch {
      // error-ignored: the next tick, and the record under the lock, check again
    }
    setTimeout(tick, d.everyMs);
  };
  tick();
}

/** What a window keeps in memory: the compacted file's text, the run files' texts and the sealed list. */
function stateNow(file) {
  const dir = readRunDir(file);
  return { raw: readRaw(file), files: dir.files, sealed: dir.sealed, seals: dir.seals };
}

/**
 * Removes the window files (and hand-over markers) of runs that are gone (review r1 L): the pid does not run, or runs a
 * process that started at another time than the window's owner (a reused pid), or its `until` passed. Review r2 F-L1:
 * needs no lock and runs only when a window file exists, so the OS query never holds the lock. A window opened after the
 * list was read counts by its pid only. `table` (tests): the list to use; left out, one OS query.
 */
function pruneWindows(file, { table, now = Date.now() } = {}) {
  const W = require('./evidenceWitness.js');
  const { pidAlive } = require('./mergeLock.js');
  let names = [];
  try {
    names = fs.readdirSync(windowsDir(file)).filter((n) => n.endsWith('.json') || n.endsWith(HANDED_OVER));
  } catch {
    return;
  }
  if (!names.length) return;
  const at = Date.now();
  const list = table !== undefined ? table : W.processTableSync();
  for (const n of names) {
    const f = path.join(windowsDir(file), n);
    try {
      const w = JSON.parse(fs.readFileSync(f, 'utf8'));
      // A broken time: `started` counts as newer (only the pid then), `until` as passed.
      const started = Date.parse(w?.started);
      const until = Date.parse(w?.until);
      const newer = !Number.isFinite(started) || started >= at - 2000;
      const byOs = Array.isArray(list) && !newer && Number.isFinite(w?.pidStart) ? W.liveOwners(list, [{ pid: w.pid, start: w.pidStart }]).length > 0 : pidAlive(w?.pid);
      if (!Number.isFinite(until) || until <= now || !byOs) fs.rmSync(f, { force: true });
    } catch {
      // error-ignored: a broken window is not live anyway (liveWindows)
    }
  }
}

/**
 * What a run does before it takes the evidence lock to open its window (review r2 F-L1, L3): reads its own OS start time
 * once and removes the windows of runs that are gone, so neither OS query is ever made while the lock is held. Never throws.
 */
function prepareWindow(file) {
  try {
    require('./evidenceWitness.js').selfStartMs();
    pruneWindows(file);
  } catch {
    // error-ignored: openWindow still opens; a gone window is only not pruned
  }
}

/**
 * Opens a run's window before its first gate command (EVIDENCE-LOCK-1): under the lock (or `lockHeld`), registers the
 * window (pid, OS start time, until = now + ceilingSec, at most WINDOW_MAX_SEC; 0 = the most) and takes the snapshot
 * recordRun compares. The OS queries (prepareWindow) run before the lock; `prune: false` when the caller made them.
 * Bounded wait as append. Never throws: { opened: false, gaveUp?, holders?, waitedMs? } when it could not.
 * `writers` (tests only; gates.mjs never passes it): the known writers' script paths the OS check accepts, instead of
 * this install's gates.mjs and ravenseat.mjs (lib/evidenceWitness.js writerOf).
 * @returns {{ opened: boolean, window?: object, gaveUp?: boolean, holders?: object[], waitedMs?: number }}
 */
function openWindow(file, { ceilingSec = 0, lockHeld = false, waitMs = LOCK_WAIT_MS, pollMs = LOCK_POLL_MS, env = process.env, onWait = defaultOnWait, now = Date.now(), prune = true, writers = null } = {}) {
  try {
    const id = `gw-${now.toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
    const sec = ceilingSec > 0 ? Math.min(ceilingSec, WINDOW_MAX_SEC) : WINDOW_MAX_SEC;
    if (prune) prepareWindow(file);
    const self = selfOwner();
    const r = withStoreLock(
      file,
      () => {
        FB.writeJson(path.join(windowsDir(file), `${id}.json`), { pid: self.pid, pidStart: self.start, started: new Date(now).toISOString(), until: new Date(now + sec * 1000).toISOString(), ceilingSec: sec });
        return stateNow(file);
      },
      { lockHeld, waitMs, pollMs, env, onWait },
    );
    if (!r.ran) return { opened: false, gaveUp: r.gaveUp === true, holders: r.holders ?? [], waitedMs: r.waitedMs };
    // judged, owners, changedSeen and watch live in this process only (watchWindow and the record fill them).
    const win = { kind: 'window', id, file, self, ...r.value, openedAt: Date.now(), writers: Array.isArray(writers) ? writers.map(String) : null, judged: new Map(), missed: new Set(), stalled: false, owners: new Map(), changedSeen: null, watch: null };
    windowOwners(file, win);
    return { opened: true, waitedMs: r.waitedMs, window: win };
  } catch {
    return { opened: false }; // error-ignored: no window means no evidence for this run (the safe direction)
  }
}

/** Raises a window's `until` to now + ceilingSec (only up). Any error leaves it as it was. */
function extendWindow(win, ceilingSec) {
  try {
    if (!win?.id || !(ceilingSec > 0)) return false;
    const f = path.join(windowsDir(win.file), `${win.id}.json`);
    const w = JSON.parse(fs.readFileSync(f, 'utf8'));
    const until = Date.now() + Math.min(ceilingSec, WINDOW_MAX_SEC) * 1000;
    const was = Date.parse(w.until);
    if (Number.isFinite(was) && until <= was) return false;
    FB.writeJson(f, { ...w, until: new Date(until).toISOString(), ceilingSec: Math.min(ceilingSec, WINDOW_MAX_SEC) });
    return true;
  } catch {
    return false; // error-ignored: the window keeps its old until
  }
}

/**
 * Closes a window (its watch stops, its file goes); idempotent. `handOver` (review r2 F-H3, the fast lane's cap: this
 * run reruns itself in the normal lane and waits for it): leaves a marker <id>.closed with the same owner, so the other
 * windows no longer count this process as an owner above the gates.mjs rerun it starts itself (lib/evidenceWitness.js
 * judge). The marker goes with the process (pruneWindows). A marker for a window that still records makes that run red.
 */
function closeWindow(win, { handOver = false } = {}) {
  try {
    win?.watch?.stop();
    if (!win?.id) return;
    const f = path.join(windowsDir(win.file), `${win.id}.json`);
    if (handOver) {
      const w = JSON.parse(fs.readFileSync(f, 'utf8'));
      FB.writeJson(path.join(windowsDir(win.file), `${win.id}${HANDED_OVER}`), w);
    }
    fs.rmSync(f, { force: true });
    // AUD-B2-3 (claim 10c): this window's watch beat goes with it, and the acks folder when nothing else is in it (rmdir
    // of a folder that is not empty fails, so another window's beat or ack stays).
    fs.rmSync(beatFile(win.file, win.id), { force: true });
    try {
      fs.rmdirSync(path.join(runDir(win.file), ACKS_NAME));
    } catch {
      // error-ignored: not empty, or not there
    }
  } catch {
    // error-ignored: a window left behind is not live once its pid is gone
  }
}

/**
 * The tamper check for a window (EVIDENCE-LOCK-1), under the lock, with this window's own memory (review r2 F-M1: each
 * window's own check decides). Returns { reason, warning, unverified }:
 *   reason      (red tampered) the compacted file, an old run file or an old sealed line changed (now or as the watch
 *               saw it), an unsealed new file, a sealed name whose writer runs inside this run's tree or that the OS
 *               ties to no run, or this window's file went or was handed over by someone else;
 *   warning     another window's tamper note for this one (never red by itself);
 *   unverified  no reason, but a new sealed name could not be checked (the process list could not be read, TABLE_TRIES
 *               times): this run records no evidence and runs again (F-H1).
 * Puts the store back: the compacted file and the old run files as they were, every unsealed, refused or unchecked new
 * file removed (a name refused because its writer runs inside ANOTHER window's tree too, with a warning note for that
 * window, but it does not make this run red); confirmed sealed new files stay.
 */
function windowTamper(file, win, { tableSync = null } = {}) {
  const W = require('./evidenceWitness.js');
  const dirNow = readRunDir(file);
  const now = { raw: readRaw(file), files: dirNow.files, sealed: dirNow.sealed, seals: dirNow.seals };
  const { changedRaw, changedOld, changedSealed } = oldChanged(win, now);
  const isNew = (n) => !(n in win.files);
  const unsealed = Object.keys(now.files).filter((n) => isNew(n) && now.sealed[n] !== textHash(now.files[n]));
  const fresh = Object.keys(now.files).filter((n) => isNew(n) && !unsealed.includes(n));
  // Review r1 H: a new sealed name counts only when the OS confirmed its writer (the watch, or here). r2 F-H1: a list
  // that cannot be read is asked again, and a name still unchecked then is no verdict.
  let pending = win.judged ? unjudged(win, dirNow) : [];
  if (pending.length) markStalled(win);
  for (let i = 0; pending.length && i < TABLE_TRIES; i++) {
    if (i) pauseSync(500);
    judgeNames(file, win, dirNow, pending, (tableSync ?? W.processTableSync)());
    pending = unjudged(win, dirNow);
  }
  const self = win.self?.pid ?? process.pid;
  const verdict = (n) => win.judged?.get(n);
  const check = win.judged ? fresh.filter((n) => WROTE.get(n) !== now.sealed[n] && verdict(n)?.ok !== true) : [];
  // Review r3 M1: a name no list could judge, or judged gone after its writer may have stopped waiting, is unverified.
  const unverified = check.filter((n) => pending.includes(n) || verdict(n)?.unverified === true);
  const refused = check.filter((n) => !unverified.includes(n));
  const others = refused.filter((n) => verdict(n).owner != null && verdict(n).owner !== self);
  const ownOrNobody = refused.filter((n) => !others.includes(n));
  // A write from this run's own tree the watch saw, that another window's record removed since: still this run's.
  const seenOwn = win.judged ? [...win.judged.entries()].filter(([n, j]) => !j.ok && j.owner === self && !(n in now.files)).map(([n]) => n) : [];
  ackNames(file, win.id, fresh.filter((n) => !unverified.includes(n)));
  const notes = readNotes(file);
  const warning = notes[win.id] != null ? String(notes[win.id]) : null;
  const ownGone = win.judged ? !fs.existsSync(path.join(windowsDir(file), `${win.id}.json`)) : false;
  const handedAway = win.judged ? fs.existsSync(path.join(windowsDir(file), `${win.id}${HANDED_OVER}`)) : false;
  const reasons = [];
  if (changedRaw || changedOld.length || changedSealed.length || unsealed.length || win.changedSeen) reasons.push('the evidence store changed during the run');
  const firstWhy = [...ownOrNobody, ...seenOwn].map((n) => verdict(n)?.why).find(Boolean);
  if (ownOrNobody.length || seenOwn.length) reasons.push(`a run file whose writer the OS did not confirm (${firstWhy ?? 'not checked'})`);
  if (ownGone || handedAway) reasons.push("this run's window file went during the run");
  if (warning != null) {
    delete notes[win.id];
    writeNotes(file, notes);
  }
  const dir = runDir(file);
  const remove = [...unsealed, ...refused, ...unverified];
  if (reasons.length && changedRaw) {
    if (win.raw == null) fs.rmSync(file, { force: true });
    else FB.writeText(file, win.raw);
  }
  if (reasons.length) for (const n of changedOld) FB.writeText(path.join(dir, n), win.files[n]);
  // HF2-GATE (B2b): an unverified name (no verdict) is moved aside, never deleted; unsealed and refused ones go.
  for (const n of remove) {
    if (unverified.includes(n)) keepUnverified(dir, n, now.seals[n]);
    else fs.rmSync(path.join(dir, n), { force: true, recursive: true });
  }
  if (remove.length || (reasons.length && (changedOld.length || changedSealed.length))) {
    const seals = {};
    for (const n of Object.keys(now.files)) {
      if (remove.includes(n)) continue;
      const s = isNew(n) ? now.seals[n] : (win.seals?.[n] ?? now.seals[n]);
      if (s) seals[n] = s;
    }
    if (Object.keys(seals).length) FB.writeJson(path.join(dir, SEALED_NAME), seals);
    else fs.rmSync(path.join(dir, SEALED_NAME), { force: true });
  }
  // Warnings for the other live windows (F-M1: a note never makes a window red; its own check does).
  const live = liveWindows(file, { except: win.id });
  const add = {};
  if (reasons.length) for (const w of live) add[w.id] = `another run found: ${reasons[0]}`;
  for (const n of others) {
    const w = live.find((x) => x.pid === verdict(n).owner);
    if (w) add[w.id] = `another run removed a run file a process of this run wrote (${verdict(n).why})`;
  }
  if (Object.keys(add).length) writeNotes(file, { ...readNotes(file), ...add });
  return {
    reason: reasons.length ? reasons.join('; ') : null,
    warning,
    unverified: !reasons.length && unverified.length ? `another run's sealed write could not be checked (${unverified.map((n) => verdict(n)?.why).find(Boolean) ?? 'the OS process list could not be read'}; kept aside in ${path.join(RUN_DIR, UNVERIFIED_NAME)}, not read as evidence)` : null,
  };
}

/**
 * Review r3 M1: before this process judges names itself (the record), notes whether its watch was beating: no beat for
 * BEAT_STALE_MS (the worker never started or stood still; without a watch, since the window opened) means a writer may
 * have stopped waiting for this window, so a writer found gone is unverified, not refused.
 */
function markStalled(win, now = Date.now()) {
  const beat = Number(win.watch?.lastBeat?.() ?? 0);
  const at = beat > 0 ? beat : Number(win.openedAt);
  if (Number.isFinite(at) && now - at > BEAT_STALE_MS) win.stalled = true;
}

/**
 * Review r3 L1: judges the new sealed names already there BEFORE the record takes the lock (one OS query), so the lock
 * waits for a query only for a name written since. Never throws; a failed query only marks the names missed.
 */
function judgeBeforeLock(file, win, tableSync) {
  try {
    if (!win?.judged) return;
    win.watch?.drain();
    const dir = readRunDir(file);
    const names = unjudged(win, dir);
    if (!names.length) return;
    markStalled(win);
    judgeNames(file, win, dir, names, (tableSync ?? require('./evidenceWitness.js').processTableSync)());
  } catch {
    // error-ignored: the record judges them under the lock
  }
}

/** Writes the tamper notes (an empty set removes the file). Caller holds the lock. */
function writeNotes(file, notes) {
  const f = path.join(runDir(file), NOTES_NAME);
  if (Object.keys(notes).length) FB.writeJson(f, notes);
  else fs.rmSync(f, { force: true });
}

/**
 * recordRun with a window (EVIDENCE-LOCK-1): the lock only for the compare and the write, then the window closes.
 * Review r2 F-H2: the window's watch beats (and answers writers) until this run's own check under the lock is done.
 */
function recordWindow({ file, win, entry: e, tamperReason, waitMs, pollMs, env, onWait, ackWaitMs, tableSync, writeTries = WRITE_TRIES }) {
  let r;
  judgeBeforeLock(file, win, tableSync);
  try {
    // FLAKE-FR-1 (FR-111/FR-113): a write whose wait for the lock ended does not drop the run at once: the window stays
    // open and the write waits again (each retry at most WRITE_RETRY_WAIT_MS, inside receive's GATE_CHILD_MARGIN_SEC).
    const write = () => {
      win.watch?.drain();
      const t = windowTamper(file, win, { tableSync });
      win.watch?.stop();
      const warn = t.warning ? { warning: t.warning } : {};
      if (t.unverified) {
        closeWindow(win);
        return { pending: null, result: { recorded: false, tampered: false, unverified: true, reason: `${t.unverified}; no evidence recorded, run the gate again`, ...warn } };
      }
      const reason = [t.reason, tamperReason].filter(Boolean).join('; ');
      const pending = writeLocked(file, reason ? { ...e, ok: false, tampered: true, tamper_reason: reason } : e, { except: win.id });
      closeWindow(win);
      const plain = !tamperReason && t.reason === 'the evidence store changed during the run';
      return { pending, result: reason ? { recorded: true, tampered: true, ...(plain ? {} : { reason }), ...warn } : { recorded: true, tampered: false, ...warn } };
    };
    for (let i = 1; i <= Math.max(1, writeTries); i++) {
      r = withStoreLock(file, write, { waitMs: i === 1 ? waitMs : Math.min(waitMs, WRITE_RETRY_WAIT_MS), pollMs, env, onWait });
      if (r.ran) break;
    }
  } finally {
    closeWindow(win);
  }
  if (!r.ran) return { recorded: false, tampered: false, gaveUp: r.gaveUp === true };
  awaitChecks(file, r.value.pending, { ackWaitMs });
  return r.value.result;
}

/**
 * Records a finished run (gates.mjs, in its own process after every gate command has exited). `before` is a window from
 * openWindow (EVIDENCE-LOCK-1: the lock is taken here, only for the compare and the write; see recordWindow), or, as
 * before, the store's text from readStoreText before the first gate command started, with the caller holding the lock
 * for the whole run. Text: when it is the same now, the entry is appended; when it changed during the run, the store is
 * put back to `before` and the entry is appended as RED with `tampered: true` (the tamper check at the top). A
 * `tamperReason` from the caller also makes the entry red and tampered (the store stays as it is unless it changed too);
 * `tamper_reason` then names both, and so does `reason` in the result. Never throws. With a window: `unverified` (no
 * entry, run again; review r2 F-H1) and `warning` (another window's tamper note) as windowTamper says; `tableSync`
 * replaces the OS query (tests only).
 * @param {{ file: string, before: string|null|object, entry: object|null, tamperReason?: string|null, waitMs?: number,
 *   pollMs?: number, env?: object, onWait?: Function, ackWaitMs?: number, tableSync?: Function|null, writeTries?: number }} r
 * `writeTries` (FLAKE-FR-1, a window only): how often the write waits for the lock before the run records nothing.
 * @returns {{ recorded: boolean, tampered: boolean, reason?: string, gaveUp?: boolean, unverified?: boolean, warning?: string }}
 */
function recordRun({ file, before, entry: e, tamperReason = null, waitMs = LOCK_WAIT_MS, pollMs = LOCK_POLL_MS, env = process.env, onWait = defaultOnWait, ackWaitMs = ACK_WAIT_MS, tableSync = null, writeTries = WRITE_TRIES }) {
  try {
    if (before?.kind === 'window' && !e) closeWindow(before);
    if (!file || !e) return { recorded: false, tampered: false };
    if (before?.kind === 'window') return recordWindow({ file, win: before, entry: e, tamperReason, waitMs, pollMs, env, onWait, ackWaitMs, tableSync, writeTries });
    const storeChanged = readStoreText(file) !== before;
    // The caller holds the evidence lock (gates.mjs), so the appends here never wait for it (withStoreLock).
    if (!storeChanged && !tamperReason) return { recorded: append(file, e, { lockHeld: true }), tampered: false };
    const reason = [storeChanged ? 'the evidence store changed during the run' : null, tamperReason].filter(Boolean).join('; ');
    const red = { ...e, ok: false, tampered: true, tamper_reason: reason };
    if (storeChanged) {
      // `before` holds every entry a reader saw then (readStoreText), so the run folder goes with the rest of the change.
      writeStore(file, add(parseStore(before), red));
      clearRunFiles(file);
    }
    const recorded = storeChanged ? true : append(file, red, { lockHeld: true });
    return { recorded, tampered: true, ...(tamperReason ? { reason } : {}) };
  } catch {
    if (before?.kind === 'window') closeWindow(before);
    return { recorded: false, tampered: false }; // error-ignored: no evidence is the safe direction
  }
}

/**
 * gateEvidence.mode from the config: own (the default; receive and merge run the gates themselves and confirm owner rows
 * against the owner log), external (a green external CI check on the same sha counts as evidence for the full gate),
 * off (receive and merge take the track's word and do not check owner rows). An unknown value reads as own. Pure.
 */
function modeOf(cfg) {
  const m = cfg?.gateEvidence?.mode;
  return MODES.includes(m) ? m : 'own';
}

/** gateEvidence.external: the check names that count in mode external, trimmed, empty ones left out. Pure. */
function externalNames(cfg) {
  return commandList(cfg?.gateEvidence?.external);
}

/**
 * Does the GitHub runs list (`gh run list --commit <sha> --json databaseId,name,workflowName,status,conclusion,headSha`)
 * show every listed check green on exactly `sha`? A run counts for a name when its workflowName or name equals it and
 * its headSha equals the full sha. The newest run of a name (the highest databaseId) decides, and it must be completed
 * with conclusion success (skipped and neutral are not a test run). An empty list counts nothing. Pure.
 * @returns {{ ok: boolean, reason: string, checks: { name: string, id: number }[] }}
 */
function externalCheck(runs, { sha, names }) {
  const want = commandList(names);
  if (!want.length)
    return { ok: false, reason: 'gateEvidence.external is empty, so no external check counts; the full gate runs here', checks: [] };
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/i.test(sha)) return { ok: false, reason: 'no full commit sha to ask about', checks: [] };
  const list = (Array.isArray(runs) ? runs : []).filter(
    (r) => isObject(r) && String(r.headSha ?? '').toLowerCase() === sha.toLowerCase(),
  );
  const checks = [];
  for (const name of want) {
    const mine = list.filter((r) => r.workflowName === name || r.name === name);
    if (!mine.length) return { ok: false, reason: `no run of ${name} on ${sha.slice(0, 12)}`, checks: [] };
    const newest = mine.reduce((a, b) => (Number(b.databaseId) > Number(a.databaseId) ? b : a));
    if (newest.status !== 'completed')
      return { ok: false, reason: `${name} on ${sha.slice(0, 12)} is not done (${newest.status})`, checks: [] };
    if (newest.conclusion !== 'success')
      return { ok: false, reason: `${name} on ${sha.slice(0, 12)} is ${newest.conclusion || 'without a result'}`, checks: [] };
    checks.push({ name, id: Number(newest.databaseId) || 0 });
  }
  return { ok: true, reason: `${want.join(', ')} green on ${sha.slice(0, 12)}`, checks };
}

/**
 * The evidence entry for a green external CI result (externalCheck ok). It names the full gate commands it stands for
 * (so covers() holds), the current setup hash, the runner external-ci and the check names. Written by gates.mjs's own
 * process, like a local run.
 * @param {{ sha: string, setupHash: string, gates: string[], checks: { name: string, id: number }[], branch?: string|null }} r
 */
function externalEntry({ sha, setupHash: hash, gates, checks, branch = null }) {
  const e = {
    id: newId(),
    time: new Date().toISOString(),
    by: 'gates.mjs',
    writer: WRITER,
    sha,
    setup_hash: hash,
    kind: 'full',
    ok: true,
    exit: 0,
    clean: true,
    gates: gateCommands(gates),
    failed: [],
    main_tree: true,
    runner: RUNNER_EXTERNAL,
    external_checks: (checks ?? []).map((c) => String(c.name)),
    external_runs: (checks ?? []).map((c) => Number(c.id) || 0),
  };
  if (branch) e.branch = String(branch);
  return e;
}

/** Is the entry from before writer and setup_hash existed (it has neither field)? */
function isLegacy(e) {
  return isObject(e) && !('writer' in e) && !('setup_hash' in e);
}

/**
 * May the entry speak for the caller's setup? Never when it has a writer other than the orchestrator. With
 * `legacy: false`: the writer must be the orchestrator and, when a setup hash is asked for, setup_hash must equal it.
 * With `legacy: true` (the default) an entry WITHOUT the field in question (no writer, or no setup_hash) passes that
 * check, as it did before the fields existed; a setup_hash that is present must still equal the one asked for. Pure.
 * @param {object} e
 * @param {{ setupHash?: string|null, legacy?: boolean }} [q]
 */
function trusted(e, { setupHash: want = null, legacy = true, external = null } = {}) {
  if (!isObject(e)) return false;
  if ('writer' in e ? e.writer !== WRITER : !legacy) return false;
  // An external CI entry speaks only when the caller passes the external check names (mode external, the full gate)
  // and the entry was recorded with every one of them.
  if (e.runner === RUNNER_EXTERNAL) {
    const want = commandList(external);
    const had = new Set(commandList(e.external_checks));
    if (!want.length || !want.every((n) => had.has(n))) return false;
  }
  if (!want) return true;
  if ('setup_hash' in e) return setupMatches(e.setup_hash, want, e.kind);
  return legacy;
}

/**
 * What an entry says it covered, in a form for a reader (the receive line below, and the board's panel when it comes):
 * where it ran and what it could see beyond the commit. null for an entry from before these fields. A count is null when
 * the entry does not have it. Pure.
 * @returns {null | { runner: string, mainTree: boolean, sharedLinks: { path: string, lockHash: string|null, lockDiffers: boolean }[],
 *   untracked: number|null, ignored: number|null }}
 */
function coverage(e) {
  if (!isObject(e) || typeof e.runner !== 'string') return null;
  const count = (v) => (Number.isInteger(v) ? v : null);
  return {
    runner: e.runner,
    mainTree: e.main_tree === true,
    sharedLinks: (Array.isArray(e.shared_links) ? e.shared_links : [])
      .filter((l) => isObject(l) && typeof l.path === 'string')
      .map((l) => ({ path: l.path, lockHash: l.lock_hash ?? null, lockDiffers: typeof l.target_lock_hash === 'string' })),
    untracked: count(e.untracked),
    ignored: count(e.ignored_present),
  };
}

/**
 * The short honest phrase for an entry, e.g. "ran locally in the track's worktree, 2 untracked, shared node_modules".
 * Counts of zero are left out. '' for an entry from before these fields. Pure.
 */
function coverageLine(e) {
  const c = coverage(e);
  if (!c) return '';
  const parts = [
    c.runner === RUNNER_LOCAL
      ? `ran locally in ${c.mainTree ? 'the main checkout' : "the track's worktree"}`
      : c.runner === RUNNER_CLEAN
        ? `ran in a clean copy of ${String(e.sha ?? '?').slice(0, 12)}, dependencies ${e.clean_copy?.dependencies === 'install' ? 'installed' : 'linked'}`
        : `ran in ${c.runner}`,
  ];
  if (c.untracked) parts.push(`${c.untracked} untracked`);
  if (c.ignored) parts.push(`${c.ignored} ignored`);
  for (const l of c.sharedLinks)
    parts.push(`shared ${l.path}${l.lockDiffers ? " (its lockfile differs from the commit's)" : ''}`);
  return parts.join(', ');
}

/**
 * Did the entry run every one of `commands`? `commands` holds strings or { cmd, paths } rows (gateClass gateRows); an
 * object row is never dropped (GATE-PATHS-OBJ-1, review 18.12 H2).
 * H3: a row a --quick run skipped for its paths (the entry's path_skipped) counts as covered only when the row itself
 * carries its paths, the caller passes the changed files of the commit (`changed`, the real git diff against the base)
 * and none of them matches those paths (lib/gatePaths.js fileMatches, the rule the skip itself used). A plain string,
 * an unknown changed list (null) or a changed file under the paths: not covered, so the gate runs. Pure.
 * GATE-PATHS-WIRE-1 (review 18.12 security L1, L2): an empty list counts as unknown too (a diff that failed or came
 * back empty must never read as "nothing under the paths"). The names must be relative to the project root, as the
 * config's paths are: the caller passes null when the root is not at the top of its checkout (lib/gatePaths.js sameRoot;
 * cli/merge/evidence.mjs trackChanged).
 * @param {object} e
 * @param {unknown[]} commands
 * @param {{ changed?: string[]|null }} [o]
 */
function covers(e, commands, { changed = null } = {}) {
  const ran = new Set(commandList(e?.gates));
  // H6 (review 18.12): only a --quick run skips rows for their paths; a full or delta entry's path_skipped is never read.
  const skipped = new Set(e?.kind === 'quick' ? commandList(e?.path_skipped) : []);
  const files = Array.isArray(changed) ? changed.filter((f) => typeof f === 'string') : null;
  const untouched = (paths) => {
    if (!files || !files.length || files.length !== changed.length) return false;
    const GP = require('./gatePaths.js');
    return !files.some((f) => GP.fileMatches(paths, f));
  };
  return gateRowList(commands).every((r) => ran.has(r.cmd) || (Array.isArray(r.paths) && skipped.has(r.cmd) && untouched(r.paths)));
}

/**
 * The newest entry that speaks for `sha`: the same sha, a clean run, one of `kinds`, every one of `commands` ran, and
 * it is trusted for the caller's setup (trusted: the writer, `setupHash`, `legacy`). Green or red: the newest decides.
 * null when there is none.
 * @param {object[]} entries
 * `commands` may hold { cmd, paths } rows and `changed` the commit's changed files (covers: a path-skipped row).
 * @param {{ sha: string|null, kinds?: string[], commands?: unknown[], changed?: string[]|null, setupHash?: string|null, legacy?: boolean }} q
 */
function latest(entries, { sha, kinds = ['quick', 'full'], commands = [], changed = null, setupHash: want = null, legacy = true, external = null }) {
  if (!sha) return null;
  const list = (entries ?? []).filter(
    (e) =>
      isObject(e) &&
      e.sha === sha &&
      e.clean === true &&
      kinds.includes(e.kind) &&
      covers(e, commands, { changed }) &&
      trusted(e, { setupHash: want, legacy, external }),
  );
  return list.length ? list[list.length - 1] : null;
}

/**
 * The verdict for a commit: "green" (the newest matching entry is green), "red" (it is red) or "missing" (none).
 * "off" when there are no commands to require (no gates set up of that kind). The query is latest's.
 */
function verdict(entries, { sha, kinds = ['quick', 'full'], commands = [], changed = null, setupHash: want = null, legacy = true, external = null }) {
  if (!gateRowList(commands).length) return 'off';
  const e = latest(entries, { sha, kinds, commands, changed, setupHash: want, legacy, external });
  if (!e) return 'missing';
  return e.ok === true ? 'green' : 'red';
}

/**
 * The full-gate verdict for a tip from the data folder (the push check and the push guard), for the current control
 * setup (setupHash(cfg.gates)); legacy entries count as they did before. Never throws.
 */
function fullGateVerdict({ folder, sha, cfg }) {
  try {
    return verdictFor(readStore(storeFile(folder)).entries, { sha, cfg });
  } catch {
    return 'missing';
  }
}

/**
 * The full-gate verdict from entries for the config ('off' in gateEvidence.mode off): the full commands, the current
 * setup hash, legacy allowed, and in mode external an external CI entry with every name of gateEvidence.external counts as well (never in own or off, never
 * with an empty list). Pure.
 */
function verdictFor(entries, { sha, cfg }) {
  const commands = gateCommands(cfg?.gates?.full);
  // Mode off (the track's word counts) requires no full gate either: 'off', so the push guard's question and push-check's
  // BLOCKED no longer come from a missing entry (off switches, owner request 02.12.2026).
  if (!commands.length || modeOf(cfg) === 'off') return 'off';
  return verdict(entries, {
    sha,
    kinds: ['full'],
    commands,
    setupHash: setupHash(cfg?.gates),
    external: modeOf(cfg) === 'external' ? externalNames(cfg) : null,
  });
}

/**
 * The full-gate verdict for a sha as a BASE for something else (DP-2 test-changed's ref, DP-1 the delta proof): as
 * verdictFor, but legacy entries never count, so only an orchestrator run with the current setup hash speaks. Pure.
 */
function strictFullVerdict(entries, { sha, cfg }) {
  const commands = gateCommands(cfg?.gates?.full);
  if (!commands.length || modeOf(cfg) === 'off') return 'off';
  return verdict(entries, {
    sha,
    kinds: ['full'],
    commands,
    setupHash: setupHash(cfg?.gates),
    legacy: false,
    external: modeOf(cfg) === 'external' ? externalNames(cfg) : null,
  });
}

/**
 * The newest full run among the ancestors (dp1 r1 #11): the first sha of `ancestors` (newest first, as `git rev-list`
 * gives them) with a trusted full entry under strictFullVerdict, green or red, with its index in the list (`back`) and,
 * for a red one, the test files its entry recorded as failing (`failing`, null when it recorded none). An untrusted
 * entry (legacy, another setup, a dirty tree) is no stop. A red run is never stepped over to an older green one: the
 * newest evidence decides. Pure.
 * @param {object[]} entries
 * @param {{ ancestors: string[], cfg: object }} q
 * @returns {{ sha: string, back: number, verdict: 'green'|'red', failing: string[]|null } | null}
 */
function newestFullBase(entries, { ancestors, cfg }) {
  // Only shas with some full entry are worth the verdict (the store holds at most MAX_ENTRIES).
  const withFull = new Set((entries ?? []).filter((x) => isObject(x) && x.kind === 'full').map((x) => x.sha));
  const list = Array.isArray(ancestors) ? ancestors : [];
  for (let i = 0; i < list.length; i++) {
    if (!withFull.has(list[i])) continue;
    const v = strictFullVerdict(entries, { sha: list[i], cfg });
    if (v === 'green') return { sha: list[i], back: i, verdict: 'green', failing: null };
    if (v === 'red') {
      const e = latest(entries, { sha: list[i], kinds: ['full'], commands: gateCommands(cfg?.gates?.full), setupHash: setupHash(cfg?.gates), legacy: false });
      const failing = Array.isArray(e?.failing_files) && e.failing_files.length ? e.failing_files.map(String) : null;
      // rf1 SEC-M2: the files its file rerun found flaky (green alone while the others stayed red).
      const flaky = Array.isArray(e?.flaky_files) && e.flaky_files.length ? e.flaky_files.map(String) : null;
      return { sha: list[i], back: i, verdict: 'red', failing, ...(flaky ? { flaky } : {}) };
    }
  }
  return null;
}

/**
 * The newest proven ancestor (DP-2): newestFullBase when that run is green, else null (a red newest run is no base
 * for test-changed's pick). Pure.
 * @returns {{ sha: string, back: number } | null}
 */
function newestGreenFull(entries, { ancestors, cfg }) {
  const r = newestFullBase(entries, { ancestors, cfg });
  return r && r.verdict === 'green' ? { sha: r.sha, back: r.back } : null;
}

/**
 * The delta base for a tip (DP-1; gates.mjs --delta before its run, deltaCheck at push time): the newest full run on
 * the tip's first-parent line (newestFullBase), and git's class of base..tip (lib/deltaClass.js readDelta). `git` takes
 * an argument list and gives stdout or null. ok when the class is delta and the base is green, or red with every
 * failing test file recorded and changed since (dp1 r1 #8: those files run in the delta run). `onTip` when the newest
 * full run is on the tip itself.
 * @returns {{ ok: true, base: string, back: number, cls: object, red: string[]|null } |
 *   { ok: false, why: string, onTip?: 'green'|'red', base?: string, back?: number }}
 */
function deltaPlan(entries, { sha, cfg, git, max = 1000 }) {
  const at = String(sha ?? '').slice(0, 7);
  let out = null;
  try {
    out = git(['rev-list', '--first-parent', `--max-count=${max}`, String(sha)]);
  } catch {
    out = null;
  }
  const ancestors = String(out ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!ancestors.length) return { ok: false, why: `git cannot list the commits before ${at}` };
  const found = newestFullBase(entries, { ancestors, cfg });
  if (!found) return { ok: false, why: `no full gate run on an ancestor of ${at} (the last ${max} first-parent commits); run ravenseat gates --full` };
  const b7 = found.sha.slice(0, 7);
  if (found.back === 0 || found.sha === sha) return { ok: false, onTip: found.verdict, why: `the newest full gate run is on ${at} itself (${found.verdict})` };
  const DC = require('./deltaClass.js');
  const cls = DC.readDelta({ git, base: found.sha, tip: sha });
  if (cls.kind !== 'delta') return { ok: false, base: found.sha, back: found.back, why: `more than tests and docs changed since ${b7}: ${DC.summary(cls)}` };
  if (found.verdict === 'red') {
    if (!found.failing)
      return { ok: false, base: found.sha, back: found.back, why: `the newest full gate run on an ancestor, at ${b7}, is red and recorded no failing test files; run ravenseat gates --full` };
    const unfixed = found.failing.filter((f) => !cls.tests.includes(f));
    if (unfixed.length)
      return {
        ok: false,
        base: found.sha,
        back: found.back,
        why: `the newest full gate run on an ancestor, at ${b7}, is red, and not every failing test file changed since (${unfixed.slice(0, 3).join(', ')}${unfixed.length > 3 ? ', ...' : ''})`,
      };
  }
  return {
    ok: true,
    base: found.sha,
    back: found.back,
    cls,
    red: found.verdict === 'red' ? found.failing : null,
    ...(found.verdict === 'red' && found.flaky ? { flaky: found.flaky } : {}),
  };
}

/** gates.deltaProof (DP-1): may a delta entry stand in for a full run on the tip? Default true. */
function deltaProofOn(cfg) {
  return cfg?.gates?.deltaProof !== false;
}

/**
 * Does the newest delta entry on `sha` prove it (the rule at the top, "The push proof")? `git` takes an argument list
 * and gives stdout, or null on a failed command. Every check is made here, from the store and git: nothing in the
 * entry but its base and its own run is believed.
 * @returns {{ ok: true, base: string, tests: number, changed: { tests: string[], docs: string[] } } | { ok: false, why: string }}
 */
function deltaCheck(entries, { sha, cfg, git }) {
  const at = String(sha ?? '').slice(0, 7);
  const quick = gateCommands(cfg?.gates?.quick);
  if (!quick.length) return { ok: false, why: 'no quick gates are set up, so there is no delta run' };
  const d = latest(entries, { sha, kinds: ['delta'], commands: quick, setupHash: setupHash(cfg?.gates), legacy: false });
  // dp1 item 15 (owner decision): a change that is only plain docs (the root allow list, no test file) since a GREEN full
  // run reuses that run, with no delta run: there is no test to run. A red base is never reused this way (nothing in
  // the change fixed it). A delta run on the tip, if there is one, still counts when red.
  const docsPlan = deltaPlan(entries, { sha, cfg, git });
  const docsOnly = docsPlan.ok && !docsPlan.red && !docsPlan.cls.tests.length && docsPlan.cls.docs.length > 0;
  const docsProof = () => ({ ok: true, base: docsPlan.base, tests: 0, docsOnly: true, changed: { tests: [], docs: docsPlan.cls.docs }, red: null });
  if (!d) {
    if (docsOnly) return docsProof();
    // dp1 r1 #9: when the change would be a delta, only the delta run is missing, and the hint says so (`ready`).
    // RP-1: on a red base, with its failing files (all changed since), so push-check can say what the run would repair.
    return {
      ok: false,
      why: `no delta run on ${at}`,
      ready: docsPlan.ok ? docsPlan.base : null,
      ...(docsPlan.ok && docsPlan.red ? { readyRed: docsPlan.red } : {}),
    };
  }
  if (d.ok !== true) return { ok: false, why: `the delta run on ${at} is red` };
  if (docsOnly) return docsProof();
  if (d.clean_after !== true) return { ok: false, why: `the delta run on ${at} changed the working tree` };
  if (!(Number.isInteger(d.tests_seen) && d.tests_seen > 0)) return { ok: false, why: `the delta run on ${at} ran no tests` };
  // The base is read again from the store and git (deltaPlan), never taken from the entry: it must be the newest full
  // run on the tip's first-parent line (dp1 r1 #11), and the change since it tests and docs only.
  const plan = deltaPlan(entries, { sha, cfg, git });
  if (!plan.ok) return { ok: false, why: plan.why };
  const base = String(d.base ?? '');
  if (base !== plan.base)
    return {
      ok: false,
      ready: plan.base,
      ...(plan.red ? { readyRed: plan.red } : {}),
      why: `the delta run on ${at} ran against ${base.slice(0, 7)}, but the newest full gate run on an ancestor is at ${plan.base.slice(0, 7)}; run ravenseat gates --delta again`,
    };
  // dp1 r2 #3: the run must show it ran every changed test, and so every failing file of a red base (all of which
  // changed, deltaPlan). A count alone ("3 passed") says nothing about which tests those were.
  const ran = Array.isArray(d.ran_files) ? d.ran_files.map(String) : [];
  const unseen = [...new Set([...plan.cls.tests, ...(plan.red ?? [])])].filter((t) => !ran.includes(t));
  if (unseen.length)
    return {
      ok: false,
      why: `the delta run on ${at} did not show that it ran ${unseen.slice(0, 3).join(', ')}${unseen.length > 3 ? ', ...' : ''} (it needs vitest's per-file lines for every changed test)`,
    };
  return { ok: true, base, tests: d.tests_seen, changed: { tests: plan.cls.tests, docs: plan.cls.docs }, red: plan.red, ...(plan.flaky ? { flaky: plan.flaky } : {}) };
}

/** At most `max` paths of a list, joined, with "+N more" after them. */
const someFiles = (files, max = 10) => {
  const list = commandList(files);
  return `${list.slice(0, max).join(', ')}${list.length > max ? ` +${list.length - max} more` : ''}`;
};

/**
 * RP-1 (FR-52): the repair proof's own words: a red full run on `base` whose failing test files (`files`) a
 * tests/docs-only change fixed, proven by a green delta run on `sha`. Pure.
 */
function repairText({ base, sha, files }) {
  return `full RED at ${String(base).slice(0, 7)} repaired: delta GREEN at ${String(sha).slice(0, 7)}, files ${someFiles(files)}`;
}

/**
 * RP-1 (FR-52): the hint before the delta run: the newest full run on an ancestor is red in known files, and the
 * change since is tests and docs only and touches every one of them. Pure.
 */
function repairableText({ base, files }) {
  const list = commandList(files);
  return (
    `the full gate at ${String(base).slice(0, 7)} was red in ${list.length} test file(s) (${someFiles(list)}), and only tests and docs ` +
    'changed since, touching all of them: a green delta run on the tip repairs it, no second full run'
  );
}

/** dp1 item 15: the one text for a docs-only change since a green full run (pushProof, and gates --delta's line). */
const docsOnlyText = (base) => `full GREEN at ${String(base).slice(0, 7)}, only docs since (no tests to run)`;

/**
 * DP-5 (fix round 1 L2): the events whose runs the CI proof reads; a run started by hand, a schedule or a dispatch never
 * counts. Only push proves the tip (dp5b L3, ciCheck); pull_request can only stop it.
 */
const CI_EVENTS = new Set(['push', 'pull_request']);

/**
 * DP-5: do the runs (`gh run list --json`, lib/ciWatch.js runListArgs) show every workflow in `names` green on exactly
 * `sha`? Only runs on that full sha from a push or pull_request event count (L2), matched by workflowName only (a run's
 * name can come from a workflow's run-name, which may hold a commit title). They are grouped by workflow file
 * (workflowDatabaseId: two files may share a name, M3) and event (a newer pull_request run must not hide a red push
 * run); the newest run (highest databaseId) of EVERY group must be completed with conclusion success. Skipped,
 * neutral, pending, a failure, no run or a run without a workflow id is no proof. dp5b (re-review L3): a pull_request
 * run tested `sha` merged into the PR's target branch, and gh run list does not say which branch that is (it may not
 * be the base), so it never proves `sha`: every name needs a green push run, and only push runs are in `checks`. A red
 * or pending pull_request run still stops the proof (it may target the base). Friction: a workflow that runs only on
 * pull_request for the branch gives no CI proof any more; the local full gate still does. Pure.
 * @returns {{ ok: boolean, reason: string, checks: { name: string, id: number }[] }}
 */
function ciCheck(runs, { sha, names }) {
  const want = commandList(names);
  if (!want.length) return { ok: false, reason: 'push.ciProofWorkflows is empty, so no CI run counts', checks: [] };
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/i.test(sha)) return { ok: false, reason: 'no full commit sha to ask about', checks: [] };
  const at = sha.slice(0, 12);
  const list = (Array.isArray(runs) ? runs : []).filter(
    (r) => isObject(r) && String(r.headSha ?? '').toLowerCase() === sha.toLowerCase() && CI_EVENTS.has(r.event),
  );
  const checks = [];
  for (const name of want) {
    const mine = list.filter((r) => r.workflowName === name);
    if (!mine.length) return { ok: false, reason: `no push run of ${name} on ${at}`, checks: [] };
    const newest = new Map();
    for (const r of mine) {
      const id = Number(r.workflowDatabaseId);
      if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, reason: `a run of ${name} on ${at} has no workflow id`, checks: [] };
      const key = `${id}:${r.event}`;
      const had = newest.get(key);
      if (!had || Number(r.databaseId) > Number(had.databaseId)) newest.set(key, r);
    }
    const pushed = [];
    for (const r of newest.values()) {
      if (r.status !== 'completed') return { ok: false, reason: `${name} on ${at} is not done (${r.status})`, checks: [] };
      if (r.conclusion !== 'success') return { ok: false, reason: `${name} on ${at} is ${r.conclusion || 'without a result'}`, checks: [] };
      if (r.event === 'push') pushed.push({ name, id: Number(r.databaseId) || 0 });
    }
    if (!pushed.length) {
      // Only pull_request runs: name the PR's head branch when it is a plain branch name (gh's text, kept to one line).
      const head = mine.map((r) => r.headBranch).find((b) => typeof b === 'string' && /^[\w./-]{1,100}$/.test(b));
      const from = head ? ` (from ${head})` : '';
      return { ok: false, reason: `no push run of ${name} on ${at}: a pull_request run${from} never counts, since gh does not say which branch it targets`, checks: [] };
    }
    checks.push(...pushed);
  }
  return { ok: true, reason: `${want.join(', ')} green on ${at}`, checks };
}

/**
 * DP-5, the CI proof (push.ciProof, off by default): did every workflow in push.ciProofWorkflows finish green on
 * exactly `sha`? One `gh run list` on the push remote's repo (L1: `git remote get-url <remote>`, lib/ciWatch.js repoOf;
 * a remote it cannot read is no proof) through `gh` (args => { missing, code, out, timedOut }, cli/ghRun.mjs's answer),
 * judged by ciCheck. CIPROOF-PREPUSH-1 (owner 16.12): a red local run on the tip no longer stops it (fix round 1 M2 is
 * reversed): with push.ciProof on, a green CI run on exactly the tip is the proof, so one local load timeout cannot
 * outvote it. Never waits. null when the setting is off. Never throws. An `entries` field from older callers is ignored.
 * @returns {null | { ok: true, names: string[], checks: { name: string, id: number }[] } | { ok: false, why: string }}
 */
function ciProof({ sha, cfg, gh, git = null }) {
  const CW = require('./ciWatch.js');
  const s = CW.ciProofSetup(cfg);
  if (!s.enabled) return null;
  if (!s.workflows.length) return { ok: false, why: 'push.ciProofWorkflows is empty, so no CI run counts' };
  const remote = typeof cfg?.remote === 'string' && cfg.remote ? cfg.remote : 'origin';
  let url = null;
  try {
    url = typeof git === 'function' ? git(['remote', 'get-url', '--push', remote]) : null;
  } catch {
    url = null;
  }
  const repo = CW.repoOf(url);
  if (!repo) return { ok: false, why: `cannot tell the GitHub repo of ${remote} from its URL, so gh is not asked` };
  let r = null;
  try {
    r = gh(CW.runListArgs(sha, repo));
  } catch {
    r = { code: null };
  }
  const problem = CW.ghProblem(r);
  if (problem) return { ok: false, why: problem };
  const runs = CW.parseRuns(r.out);
  // dp5b L1: a full page may have cut off an older red run of a required workflow, so it proves nothing.
  if (runs.length >= CW.RUN_LIMIT)
    return { ok: false, why: `gh returned ${runs.length} runs for ${String(sha).slice(0, 7)}, the limit (${CW.RUN_LIMIT}), so an older red run may be missing` };
  const c = ciCheck(runs, { sha, names: s.workflows });
  return c.ok ? { ok: true, names: s.workflows, checks: c.checks } : { ok: false, why: c.reason };
}

/**
 * The push proof for a tip (the push check and the push guard): fullGateVerdict, and when that is "missing", the delta
 * proof (deltaCheck) under gates.deltaProof, then DP-5's CI proof (ciProof) under push.ciProof when a `gh` runner is
 * given. `verdict` is what the push readers act on (lib/pushBatch.js); `text` says what was proven for a delta or by CI.
 * `why` is the reason a delta did not count (null when none was tried), `ciWhy` the reason CI did not (null when it was
 * not asked). `deltaBase` (dp1 r1 #9) is the base when the change is a delta and only the delta run (on that base) is
 * missing, so the hint can say `gates --delta`. Never throws. The board (queue-board/data/tracks.mjs) and ghWrite read
 * it too (dp1 r1 #10), without `gh`, so they never ask GitHub.
 * @param {{ folder: string, sha: string, cfg: object, git?: ((args: string[]) => string|null) | null,
 *   gh?: ((args: string[]) => { missing?: boolean, code: number|null, out: string, timedOut?: boolean }) | null }} q
 * @returns {{ verdict: 'green'|'red'|'missing'|'off', proof: 'full'|'delta'|'ci'|null, base?: string, tests?: number,
 *   text: string|null, why: string|null, ciWhy: string|null, checks?: object[], deltaBase?: string|null,
 *   flaky?: string[], failing?: string[], repaired?: { base: string, files: string[], line: string },
 *   repairable?: { base: string, files: string[] } }}  flaky: the full run's test files that were green only on the file
 *   rerun (rf1, the entry's flaky_files; on a red run the ones that passed while others stayed red), or a red delta
 *   base's; failing: a red full run's failing test files; repaired (RP-1): a delta proof on a red base, its failing files
 *   and repairText's line; repairable (RP-1): only the delta run is missing, on a red base whose failing files all changed
 */
function pushProof({ folder, sha, cfg, git = null, gh = null }) {
  try {
    const entries = readStore(storeFile(folder)).entries;
    const v = verdictFor(entries, { sha, cfg });
    if (v !== 'missing') {
      // rf1: what the full run on the tip says beyond its verdict. Green after a file rerun (lib/trackFlaky.js): the
      // flaky test files, so push-check names them (a FLAKY line), never hides them. Red: its failing test files, so
      // the hint names them and the narrow next step instead of a bare "run gates --full".
      // SEC-L1: the same entry verdictFor decided on (the same external names; legacy allowed, as there).
      const e =
        v === 'green' || v === 'red'
          ? latest(entries, {
              sha,
              kinds: ['full'],
              commands: gateCommands(cfg?.gates?.full),
              setupHash: setupHash(cfg?.gates),
              external: modeOf(cfg) === 'external' ? externalNames(cfg) : null,
            })
          : null;
      // REV-L2: the files are in `flaky_files` (`flaky` is the commands). A red entry's flaky files are named too
      // (SEC-M2: a partial rerun), beside the files still failing.
      const flaky = Array.isArray(e?.flaky_files) ? commandList(e.flaky_files) : [];
      const failing = v === 'red' && Array.isArray(e?.failing_files) ? commandList(e.failing_files) : [];
      // CIPROOF-PREPUSH-1: red local must not beat green CI on the same tip. With push.ciProof on (and a gh runner), a
      // green CI run on exactly this commit is the proof; a green local full stays the proof without asking gh.
      const ci = v === 'red' && typeof gh === 'function' ? ciProof({ sha, cfg, gh, git }) : null;
      if (ci?.ok)
        return {
          verdict: 'green',
          proof: 'ci',
          text: `CI GREEN at ${String(sha).slice(0, 7)} (${ci.names.join(', ')}), a run that already finished on exactly this commit; the local full run there was red`,
          checks: ci.checks,
          why: null,
          ciWhy: null,
          ...(failing.length ? { failing } : {}),
        };
      return {
        verdict: v,
        proof: v === 'green' ? 'full' : null,
        text: null,
        why: null,
        ciWhy: ci ? ci.why : null,
        ...(flaky.length ? { flaky } : {}),
        ...(failing.length ? { failing } : {}),
      };
    }
    const d = git && deltaProofOn(cfg) ? deltaCheck(entries, { sha, cfg, git }) : null;
    if (!d?.ok) {
      const none = {
        verdict: 'missing',
        proof: null,
        text: null,
        why: d?.why ?? null,
        ciWhy: null,
        ...(d ? { deltaBase: d.ready ?? null } : {}),
        // RP-1: the newest full run is red, its failing files are known and the change since touches every one of
        // them with tests and docs only: a green delta run on the tip repairs it, no second full run.
        ...(d?.ready && d.readyRed?.length ? { repairable: { base: d.ready, files: d.readyRed } } : {}),
      };
      const ci = typeof gh === 'function' ? ciProof({ sha, cfg, gh, git }) : null;
      if (!ci) return none;
      if (!ci.ok) return { ...none, ciWhy: ci.why };
      return {
        verdict: 'green',
        proof: 'ci',
        text: `CI GREEN at ${String(sha).slice(0, 7)} (${ci.names.join(', ')}), a run that already finished on exactly this commit`,
        checks: ci.checks,
        why: null,
        ciWhy: null,
      };
    }
    return {
      verdict: 'green',
      proof: 'delta',
      base: d.base,
      tests: d.tests,
      text: d.docsOnly
        ? docsOnlyText(d.base)
        : `${d.red ? `full RED at ${d.base.slice(0, 7)} only in ${d.red.length} test file(s) changed since` : `full GREEN at ${d.base.slice(0, 7)}`}, only tests/docs since (delta GREEN at ${String(sha).slice(0, 7)}, ${d.tests} tests)`,
      why: null,
      ciWhy: null,
      // SEC-M2: a red base whose file rerun found some files flaky: the delta proof names them, as a green full run does.
      ...(d.flaky?.length ? { flaky: d.flaky } : {}),
      // RP-1 (FR-52): a red full run repaired by a tests/docs-only change, proven by the green delta run on the tip.
      ...(d.red?.length ? { repaired: { base: d.base, files: d.red, line: repairText({ base: d.base, sha, files: d.red }) } } : {}),
    };
  } catch {
    return { verdict: 'missing', proof: null, text: null, why: null, ciWhy: null };
  }
}

/**
 * The push guard's reason to deny a queue agent's shell command that could forge evidence, or null: it names the store
 * file, or it passes `--evidence` or `--cwd` to the gate runner (`ravenseat gates`, `gates.mjs`). A track runs its own gates
 * without either flag; only the orchestrator's side records evidence.
 * AUD-B3-6 (B17): the checks read the command without its text (withoutTextArgs): a search (`grep "gate-evidence"`) and
 * a message (`git commit -m "fix owner-log"`) name no file they write.
 * SHELL-DENY-FAMILIES-1: the state files and folders a shell write may not touch come from the register
 * (lib/store/families.js, every track-denied family: files and dirs), so a new family needs no second list here.
 * @param {string} command
 * @param {{ dataFolder?: string|null, families?: object[] }} [o] dataFolder: the data folder (default: QUEUE_FOLDER or
 *   the dataFolder setting); families: a register list in its place (tests)
 */
function tamperReason(command, o = {}) {
  const c = withoutTextArgs(String(command ?? ''));
  // Read the names as the shell does (review 2026-11-11, S3): lower case (Windows and macOS file names), without quotes
  // and PowerShell backticks (`gate-"evidence".json` is the same word), and with each backslash both dropped (a Bash
  // escape, `gate\-evidence`) and read as a path separator (`scripts\.queue\queue.json`).
  const forms = shellForms(c);
  const names = (word) => forms.some((f) => f.includes(word));
  if (names(FILE_NAME.replace('.json', '')))
    return `the gate evidence (${FILE_NAME}) is written only by the orchestrator's gate runs; a queue agent may not touch it`;
  // The accepted git baseline (lib/gitSurfaceBaseline.js): removing it would make the next first use accept a planted hook.
  // The owner log (lib/ownerLog.js): the owner rows receive and merge confirm; writing it would let a forged row pass.
  if (names('owner-log'))
    return "the owner log (owner-log.json) records the owner's own queue writes; a queue agent may not touch it";
  if (names('git-surface'))
    return "the accepted git baseline (git-surface.json) is the owner's (ravenseat surface accept --by owner); a queue agent may not touch it";
  // The owner's record of the accepted design choices (lib/catalog.js): writing it would make a track's own choice count.
  if (names('catalog-accepted'))
    return "the record of accepted design choices (catalog-accepted.json) is the owner's (ravenseat catalog accept --by owner); a queue agent may not touch it";
  // The code index cache (lib/catalogIndex.js): a forged entry would put rows in other missions and review packages.
  if (names('catalog-index'))
    return 'the code index (catalog-index.json) is built by the queue (ravenseat catalog find); a queue agent may not touch it';
  // The claim cache (lib/logic/conflicts.js, CLAIM-SSOT-1): a forged entry would make a task hold no files.
  if (names('claim-cache'))
    return 'the claim cache (claim-cache.json) is written by the queue (lib/logic/conflicts.js); a queue agent may not touch it';
  if (names('prepush-evidence')) return 'the pre-push record (prepush-evidence.json) is written only by ravenseat prepush; a queue agent may not touch it';
  // The gate runner itself (gates.mjs, `ravenseat gates`, `queue.mjs gates`), not any command that mentions the word.
  const gateRun = /\bgates\.mjs\b/.test(c) || new RegExp(`\\b((?:${CLI_PATTERN})(?:\\.mjs|\\.cmd)?|queue\\.mjs)["']?\\s+gates\\b`).test(c);
  // The flags as the shell passes them: a quoted "--evidence" is the flag too.
  if (gateRun && forms.some((f) => /(^|\s)--(evidence|cwd|in)\b/.test(f)))
    return (
      'a queue agent runs its gates without --evidence, --cwd and --in (the evidence comes from ravenseat receive and ravenseat merge, ' +
      'not from the track); run `ravenseat gates --precheck` in your own worktree'
    );
  const denied = o.families ? deniedOf(o.families) : registerDenied();
  const state = stateWrite(forms, denied.nameRe);
  const folder = o.dataFolder === undefined ? dataFolderSetting() : o.dataFolder;
  const dir = state ? null : dirWrite(forms, denied.dirs, folder);
  if ((state || dir) && readsApart(command, folder, o)) return null;
  if (state)
    return (
      `${state} is the queue's trusted state; a queue agent changes it only through the ravenseat commands, never with a ` +
      "shell write (queue.config.json is the owner's). Reading it is fine"
    );
  if (dir?.dir)
    return (
      `the ${dir.dir}/ folder of the data folder is the queue's trusted state; a queue agent changes it only through the ravenseat ` +
      'commands, never with a shell write. Reading it is fine'
    );
  if (dir?.unread)
    return (
      `a shell write under the data folder through a path part the guard cannot read (${dir.unread}) may reach a track-denied ` +
      `folder (${denied.dirs.map((d) => `${d}/`).join(', ')}); a queue agent changes them only through the ravenseat commands. ` +
      'Name the path plainly, or write outside the data folder'
    );
  return null;
}

const PLAIN_LINE = /^[\w ./:*?;&-]+$/;
const PLAIN_READER = /^(?:ls|cat|head|tail|wc|stat)$/;
const PLAIN_WRITER = /^(?:rm|cp|mv|touch|mkdir)$/;

/**
 * STATE-GUARD-SEGMENTS-1: is a line refused as a whole only because an unrelated write stands beside a read of a queue
 * file (`rm -f tmp.txt && ls .queue/issues`)? True only when the line is two or more commands joined by && or ;, has
 * no other character than plain names, paths and globs (so no quote, pipe, redirect, variable or escape), each command
 * starts with a plain reader or write word, no write command names the data folder or holds a glob (which can name it
 * unseen), and tamperReason passes each command alone. Anything else keeps the refusal. No cd and no shell parsing.
 * Limit: a write to a folder ABOVE the data folder (`rm -rf scripts`) passes here, as it does when run alone.
 */
function readsApart(command, folder, o) {
  const line = String(command ?? '');
  if (!PLAIN_LINE.test(line)) return false;
  const parts = line.split(/&&|;/).map((p) => p.trim());
  if (parts.length < 2) return false;
  const data = new RegExp(dataFolderForms(folder).join('|'));
  return parts.every((p) => {
    const first = p.split(' ')[0];
    if (p.includes('&') || !(PLAIN_READER.test(first) || PLAIN_WRITER.test(first))) return false;
    if (PLAIN_WRITER.test(first) && (/[*?]/.test(p) || data.test(normalPaths(p.toLowerCase())))) return false;
    return tamperReason(p, o) === null;
  });
}

/**
 * AUD-B3-6 (B17, 71 state-file refusals in the time log): a simple command's words, or null when the command is a
 * search that writes nothing. A search (grep, egrep, fgrep, rg, findstr, Select-String, git grep, git log) is left out
 * only when searchOnly reads every flag as read-only (an allow-list, AUD-B3-6F). The value of a text flag becomes q:
 * git commit, tag, merge and stash -m/--message, vitest and jest -t/--testNamePattern, and the queue CLI's text flags.
 * A value that holds a redirect or starts with "-" stays (it may be a flag or a write).
 */
const CLI_TEXT_FLAG = /^--(?:detail|text|context|title|if-yes|if-no|recommendation|choice|reason)$/i;
const unquotedPart = (w) => w.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '');
const baseName = (w) => String(w ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|mjs)$/, '');

/**
 * AUD-B3-6F (sec M1 round 3: the skip trusted a deny-list of writing flags): an ALLOW-list per search program. Only the
 * flags listed here (they read and print, none writes a file or runs a program of the caller's choosing) keep a search
 * skippable; any other flag (rg --pre and --hostname-bin, git log --output, --ext-diff, --textconv and --show-signature,
 * git grep -O, a flag no list knows) keeps the words, which are then checked. A flag's value after = is not read here.
 */
const longFlags = (names) => new RegExp(`^--(?:${names})(?:=|$)`);
const GREP_LONG = longFlags(
  'extended-regexp|fixed-strings|basic-regexp|perl-regexp|regexp|file|ignore-case|no-ignore-case|word-regexp|line-regexp|null-data|' +
    'no-messages|invert-match|max-count|byte-offset|line-number|no-line-number|line-buffered|with-filename|no-filename|label|only-matching|' +
    'quiet|silent|binary-files|text|directories|devices|recursive|dereference-recursive|include|exclude|exclude-from|exclude-dir|' +
    'files-without-match|files-with-matches|count|initial-tab|null|before-context|after-context|context|colou?r|no-group-separator|' +
    'group-separator|help|version',
);
const RG_LONG = longFlags(
  'regexp|file|after-context|before-context|context|case-sensitive|ignore-case|smart-case|count|count-matches|colou?r|colors|column|' +
    'no-column|heading|no-heading|with-filename|no-filename|line-number|no-line-number|files|files-with-matches|files-without-match|' +
    'fixed-strings|no-fixed-strings|glob|iglob|glob-case-insensitive|hidden|no-hidden|no-ignore|no-ignore-vcs|no-ignore-dot|' +
    'no-ignore-parent|no-ignore-global|no-ignore-exclude|no-ignore-files|ignore-file|ignore-file-case-insensitive|follow|invert-match|' +
    'json|max-count|max-depth|max-columns|max-columns-preview|max-filesize|multiline|multiline-dotall|only-matching|passthru|pcre2|' +
    'engine|quiet|replace|sort|sortr|stats|text|binary|threads|type|type-not|type-list|type-add|unrestricted|vimgrep|word-regexp|' +
    'line-regexp|trim|null|null-data|no-messages|byte-offset|no-config|encoding|crlf|one-file-system|pretty|path-separator|' +
    'field-match-separator|field-context-separator|context-separator|no-context-separator|search-zip|include-zero|no-require-git|' +
    'block-buffered|line-buffered|mmap|no-mmap|no-unicode|help|version',
);
const GIT_GREP_LONG = longFlags(
  'cached|no-index|untracked|no-exclude-standard|exclude-standard|recurse-submodules|text|no-textconv|ignore-case|max-depth|recursive|' +
    'no-recursive|word-regexp|invert-match|full-name|extended-regexp|basic-regexp|perl-regexp|fixed-strings|line-number|column|' +
    'files-with-matches|name-only|files-without-match|null|only-matching|count|colou?r|no-colou?r|break|heading|show-function|' +
    'function-context|threads|and|or|not|all-match|quiet|after-context|before-context|context|max-count',
);
const GIT_LOG_LONG = longFlags(
  'oneline|format|pretty|abbrev-commit|no-abbrev-commit|abbrev|no-abbrev|stat|shortstat|numstat|name-only|name-status|patch|no-patch|' +
    'graph|decorate|no-decorate|decorate-refs|decorate-refs-exclude|all|branches|tags|remotes|since|after|until|before|author|committer|' +
    'grep|all-match|invert-grep|regexp-ignore-case|extended-regexp|basic-regexp|fixed-strings|perl-regexp|max-count|skip|merges|' +
    'no-merges|min-parents|max-parents|first-parent|reverse|date|follow|diff-filter|colou?r|no-colou?r|no-ext-diff|no-textconv|' +
    'full-history|simplify-merges|simplify-by-decoration|ancestry-path|topo-order|date-order|author-date-order|left-right|left-only|' +
    'right-only|cherry|cherry-pick|cherry-mark|boundary|relative-date|parents|children|source|word-diff|word-diff-regex|color-words|' +
    'unified|ignore-all-space|ignore-space-change|ignore-space-at-eol|ignore-blank-lines|function-context|find-renames|find-copies|' +
    'find-copies-harder|no-renames|raw|summary|compact-summary|dirstat|full-index|no-walk|walk-reflogs|encoding|notes|no-notes|' +
    'show-notes|log-size|pickaxe-all|pickaxe-regex|minimal|patience|histogram|diff-algorithm|src-prefix|dst-prefix|no-prefix|relative|' +
    'text|exit-code|stat-width|stat-count|mailmap|use-mailmap|no-mailmap|single-worktree|reflog|exclude|glob|not',
);
const GIT_DIFF_LONG = longFlags(
  'stat|shortstat|numstat|name-only|name-status|cached|staged|patch|no-patch|raw|summary|compact-summary|dirstat|' +
    'check|colou?r|no-colou?r|no-ext-diff|no-textconv|word-diff|word-diff-regex|color-words|unified|ignore-all-space|' +
    'ignore-space-change|ignore-space-at-eol|ignore-blank-lines|function-context|find-renames|find-copies|' +
    'find-copies-harder|no-renames|full-index|minimal|patience|histogram|diff-algorithm|src-prefix|dst-prefix|' +
    'no-prefix|relative|text|exit-code|stat-width|stat-count|diff-filter|merge-base|quiet|no-index|abbrev|no-abbrev',
);
const GIT_SHOW_LONG = longFlags(
  'oneline|format|pretty|abbrev-commit|no-abbrev-commit|abbrev|no-abbrev|stat|shortstat|numstat|name-only|name-status|' +
    'patch|no-patch|date|diff-filter|colou?r|no-colou?r|no-ext-diff|no-textconv|word-diff|word-diff-regex|color-words|' +
    'unified|ignore-all-space|ignore-space-change|ignore-space-at-eol|ignore-blank-lines|function-context|find-renames|' +
    'find-copies|find-copies-harder|no-renames|raw|summary|compact-summary|dirstat|full-index|encoding|notes|no-notes|' +
    'show-notes|minimal|patience|histogram|diff-algorithm|src-prefix|dst-prefix|no-prefix|relative|text|stat-width|' +
    'stat-count|quiet',
);
/** Select-String's read-only parameters (PowerShell lets a parameter be cut short, and -Name:value is one word). */
const SLS_PARAMS = [
  'pattern', 'path', 'literalpath', 'simplematch', 'casesensitive', 'context', 'notmatch', 'allmatches', 'list', 'quiet', 'raw',
  'encoding', 'include', 'exclude', 'noemphasis', 'culture', 'inputobject', 'erroraction', 'warningaction', 'verbose', 'debug',
];
const slsParam = (w) => {
  const name = w.slice(1).split(':')[0].toLowerCase();
  return name.length > 0 && SLS_PARAMS.some((p) => p.startsWith(name));
};
/** Per search program: is this flag word on the allow-list (a short cluster by its letters, a long flag by its name)? */
const SEARCH_FLAG = {
  grep: (w) => (w.startsWith('--') ? GREP_LONG.test(w) : /^-[A-Za-z0-9]/.test(w)),
  rg: (w) => (w.startsWith('--') ? RG_LONG.test(w) : /^-[A-Za-z0-9]/.test(w)),
  // git grep -O (--open-files-in-pager) runs a program: a short cluster that holds O keeps the words.
  'git grep': (w) => (w.startsWith('--') ? GIT_GREP_LONG.test(w) : /^-[A-Za-z0-9]/.test(w) && !/O/.test(w)),
  // git log -O<file> only reads, but the cluster rule stays as git grep's: one rule for both git searches.
  'git log': (w) => (w.startsWith('--') ? GIT_LOG_LONG.test(w) : /^-[A-Za-z0-9]/.test(w) && !/O/.test(w)),
  // HOOK-SAFE-TRIM-1: git diff / git show with strict read-only flag allow-lists (never --output, --ext-diff, --textconv).
  'git diff': (w) => (w.startsWith('--') ? GIT_DIFF_LONG.test(w) : /^-[A-Za-z0-9]/.test(w) && !/O/.test(w)),
  'git show': (w) => (w.startsWith('--') ? GIT_SHOW_LONG.test(w) : /^-[A-Za-z0-9]/.test(w) && !/O/.test(w)),
  // findstr's options are /X words and none writes; a "-x" word is its search text.
  findstr: () => true,
  'select-string': slsParam,
};
const SEARCH_PROGRAM = new Map([
  ['grep', 'grep'],
  ['egrep', 'grep'],
  ['fgrep', 'grep'],
  ['rg', 'rg'],
  ['findstr', 'findstr'],
  ['select-string', 'select-string'],
  ['sls', 'select-string'],
]);
const GIT_READ_SUBS = new Set(['grep', 'log', 'diff', 'show']);
/** git's global options a skippable search may carry (-C <dir> takes the next word); -c, --exec-path, --git-dir and the rest keep it. */
const GIT_GLOBAL_OK = /^(?:-C|--no-pager|-P|--no-optional-locks|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-replace-objects)$/;

/** Is there a redirect other than 2>&1 or one to the null device? Fail closed: any other > form (>&f, &>, >|, 2>f) is one. */
function wordsRedirect(words) {
  const t = words.map(unquotedPart).join(' ');
  return />/.test(t.replace(/(?:^|\s)\d?>>?\s*(?:\/dev\/null|nul|\$null)(?=\s|$)|(?:^|\s)2>&1(?=\s|$)/gi, ' '));
}

/**
 * AUD-B3-6F: may this simple command be skipped as a search that writes nothing? Only a search program run directly
 * (no NAME= prefix: an env value can name a program, as GIT_EXTERNAL_DIFF or GIT_PAGER), git with allowed global
 * options only, every flag before `--` on the program's allow-list, and no redirect but 2>&1 or the null device.
 * Anything it cannot read this way is not skipped (it is checked).
 */
function searchOnly(words) {
  const first = baseName(words[0]);
  let program = SEARCH_PROGRAM.get(first);
  let from = 1;
  if (first === 'git') {
    let j = 1;
    while (j < words.length && words[j].replace(/["'\\]/g, '').startsWith('-')) {
      if (!GIT_GLOBAL_OK.test(words[j])) return false;
      j += words[j] === '-C' ? 2 : 1;
    }
    const sub = (words[j] ?? '').toLowerCase();
    program = GIT_READ_SUBS.has(sub) ? `git ${sub}` : undefined;
    from = j + 1;
  }
  if (!program || wordsRedirect(words)) return false;
  const flagOk = SEARCH_FLAG[program];
  for (let j = from; j < words.length; j++) {
    // The word as the shell passes it: "--pre" and \-\-pre are the flag too.
    const w = words[j].replace(/["'\\]/g, '');
    if (w === '--') break;
    // A word that starts with a variable ("$OPT") can be any flag once expanded: it is not read, so not skipped.
    if (/^\$/.test(w)) return false;
    // autonomi-RV12 (sec M1): a word whose unquoted part holds a glob or brace (* ? [ { }) can expand into a flag
    // (`--{pre,x}`, a file named -O…) or is a PowerShell script block: not read, so not skipped. findstr is exempt: its
    // options are /X words and it reads every other word as search text or a file.
    if (program !== 'findstr' && /[*?[{}]/.test(unquotedPart(words[j]))) return false;
    if (w.startsWith('-') && w !== '-' && !flagOk(w)) return false;
  }
  return true;
}

function textArgsOf(words) {
  let k = 0;
  while (k < words.length && /^[A-Za-z_]\w*=/.test(words[k])) k++;
  const cmd = baseName(words[k]);
  let sub = null;
  if (cmd === 'git') {
    let j = k + 1;
    while (j < words.length && words[j].startsWith('-')) j += /^-[Cc]$/.test(words[j]) ? 2 : 1;
    sub = (words[j] ?? '').toLowerCase();
  }
  // AUD-B3-6F (sec M1): a search is skipped only when searchOnly reads all of it as read-only; an env prefix (NAME=)
  // is never skipped (k > 0), since its value can name a program the search runs.
  const search = SEARCH_PROGRAM.has(cmd) || (cmd === 'git' && GIT_READ_SUBS.has(sub));
  if (search) return k === 0 && searchOnly(words) ? null : words;
  const names = words.map(baseName);
  const cli = new RegExp(`^(?:${CLI_PATTERN}|queue)$`);
  const gitMessage = cmd === 'git' && /^(?:commit|tag|merge|stash)$/.test(sub);
  const flag = gitMessage
    ? /^(?:-[a-z]*m|--message)$/
    : names.some((n) => n === 'vitest' || n === 'jest')
      ? /^(?:-t|--testnamepattern)$/i
      : names.some((n) => cli.test(n))
        ? CLI_TEXT_FLAG
        : null;
  if (!flag) return words;
  // Fix round 2 (sec M2), AUD-B3-6F (tests L3): a value is hidden only when every shell reads it as the same one word:
  // a plain word, a "…" span or a '…' span. An apostrophe inside "…" and a backslash (a Windows path) are fine; what
  // is not hidden is a \" (bash reads it as a quote inside, PowerShell and cmd.exe as the end of the span), a quote of
  // the other kind inside '…', a backslash before anything but a letter, digit, _ . or - in a plain word, a < or >
  // outside quotes, and a value that starts with "-" (it may be a flag). Anything else stays and is checked.
  const SAFE_VALUE = /^(?:"(?:[^"\\]|\\\\|\\(?!["\\]))*"|'[^'"]*'|(?:[^"'\\]|\\[\w.-])*)$/;
  const safe = (v) => v !== undefined && SAFE_VALUE.test(v) && !/[<>]/.test(unquotedPart(v)) && !v.replace(/["']/g, '').startsWith('-');
  const out = [];
  for (let j = 0; j < words.length; j++) {
    const x = words[j];
    const eq = x.indexOf('=');
    if (x.startsWith('-') && eq > 0 && flag.test(x.slice(0, eq)) && safe(x.slice(eq + 1))) out.push(`${x.slice(0, eq)}=q`);
    else if (gitMessage && /^-m[^=]/.test(x) && safe(x.slice(2))) out.push('-mq');
    else {
      out.push(x);
      if (flag.test(x) && safe(words[j + 1])) {
        out.push('q');
        j++;
      }
    }
  }
  return out;
}

/**
 * The command as simple commands (split at ; & | ( ) and newlines outside quotes), each [words], with a word's quotes
 * kept; null on an unclosed quote. A > or < keeps a following & in its word (2>&1 is one word).
 */
function shellSegments(c) {
  const segs = [];
  let words = [];
  let w = null;
  let q = null;
  const flush = () => {
    if (w !== null) words.push(w);
    w = null;
  };
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q) {
      w += ch;
      if (ch === '\\' && q === '"' && i + 1 < c.length) w += c[++i];
      else if (ch === q) q = null;
      continue;
    }
    if (ch === '\\' && i + 1 < c.length) {
      w = (w ?? '') + ch + c[++i];
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      w = (w ?? '') + ch;
      continue;
    }
    if (ch === '>' || ch === '<') {
      w = (w ?? '') + ch;
      if (c[i + 1] === '&') w += c[++i];
      continue;
    }
    if (/[;&|()\n]/.test(ch)) {
      flush();
      segs.push(words);
      words = [];
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    w = (w ?? '') + ch;
  }
  if (q) return null;
  flush();
  segs.push(words);
  return segs;
}

/**
 * AUD-B3-6 (B17): the command without the text a name check must not read (textArgsOf), its simple commands joined by
 * " ; ". Unchanged (fail closed) when it holds a substitution ($(, a backtick, <( or >(), an ANSI-C $'…' quote or an
 * unclosed quote: their text can run or name anything.
 */
function withoutTextArgs(command) {
  const c = String(command ?? '');
  if (/\$\(|\$'|`|[<>]\(/.test(c)) return c;
  const segs = shellSegments(c);
  if (!segs) return c;
  return segs
    .map(textArgsOf)
    .filter((w) => w && w.length)
    .map((w) => w.join(' '))
    .join(' ; ');
}

/** The command text in the forms tamperReason searches: lower case, no quotes or backticks, backslashes dropped or as "/". */
function shellForms(command) {
  const t = String(command ?? '').toLowerCase().replace(/["'`]/g, '');
  return [t.replace(/\\/g, ''), t.replace(/\\/g, '/')];
}

/**
 * The queue's state files a shell write is checked for (lib/writeGuard.js covers the file tools), and its folders.
 * SHELL-DENY-FAMILIES-1 (ISSUES-POLL-GUARD-1 review M1): no list of its own any more. The names are every file of a
 * track-denied family in the register (lib/store/families.js: its file, the .prev copy when it keeps one, its exact
 * match names), plus queue.config.json (the owner's config, no data folder family); the folders are their dirs. So a
 * family marked track-denied is refused to a shell write the day it is added; reading it stays fine. Among them: queue.json,
 * base-health.json, permissions-managed.json (PLF-28), owner-mark.key, gate-budget-runs.jsonl and the issues/ folder.
 */
const { escapeRe: escRe } = require('./escapeRe.js');
const SHELL_ONLY_NAMES = ['queue.config.json'];

/**
 * The shell side's denied set of a register list: `nameRe` (the whole name is the capture, the longest name first so a
 * .prev copy is captured whole) and `dirs` (lower case). Pure. A RegExp match in a track-denied family cannot be read as
 * a name: storeRegister.test.ts refuses such a family.
 */
function deniedOf(list) {
  const files = new Set(SHELL_ONLY_NAMES);
  const dirs = new Set();
  for (const f of list ?? []) {
    if (f?.root !== 'data' || f.trust !== 'track-denied') continue;
    if (f.file) files.add(f.file.toLowerCase());
    if (f.file && f.backup === 'prev') files.add(`${f.file}.prev`.toLowerCase());
    for (const m of f.match ?? []) if (typeof m === 'string') files.add(m.toLowerCase());
    if (f.dir) dirs.add(f.dir.toLowerCase());
  }
  const names = [...files].sort((a, b) => b.length - a.length).map(escRe);
  return { nameRe: `(${names.join('|')})`, dirs: [...dirs] };
}
let registerDeniedMemo = null;
/** The register's denied set (lib/store/families.js is pure and requires nothing: no cycle). */
function registerDenied() {
  registerDeniedMemo ??= deniedOf(require('./store/families.js').all());
  return registerDeniedMemo;
}

/**
 * The name as a word of its own (after a space, a path separator, = : ( , or the start), not my-queue.json; and a
 * redirection (>, >>, >|, also &>, *> and one with a file descriptor: 1>, 2>>) whose target is one of them; => is not,
 * and >&2 targets no file. A digit before > used to pass (`echo {} 1> queue.json`; audit P0-5, as awayMode.js B3).
 */
const stateWordRe = (name) => new RegExp(`(?:^|[\\s/=:(,;|&<>])${name}`);
const stateRedirectRe = (name) => new RegExp(`(?:^|[^=>-])(?:&|\\*)?>>?\\|?\\s*(?:\\S*[/=:(])?${name}`);
/** Commands and calls that write, move, copy over or remove a file (sh, cmd, PowerShell, node, git). */
const WRITE_WORDS = [
  'tee', 'cp', 'mv', 'rm', 'ln', 'dd', 'touch', 'truncate', 'install', 'sponge', 'del', 'erase', 'copy', 'move', 'ren', 'rename',
  'set-content', 'add-content', 'out-file', 'clear-content', 'remove-item', 'move-item', 'copy-item', 'new-item',
  'rename-item', 'writefile(?:sync)?', 'appendfile(?:sync)?', 'writealltext', 'rmsync', 'unlink(?:sync)?', 'renamesync',
  'copyfile(?:sync)?',
  // SHELLWRITES-PREFIX-1 (outside audit 18.12): cmd's folder removal.
  'rmdir',
];
/**
 * SHELLWRITES-PREFIX-1: PowerShell's short write aliases and cmd's rd. WRITE-WORDS-ALIAS-FP-1 (pre-push audit 18.12):
 * they count only where a command starts (line start, after ; & | ( { or a new line), so a script variable named RI,
 * sc or mi inside node -e text is no write; ri on a queue file as a command still is.
 */
const ALIAS_WRITE_WORDS = ['ri', 'rd', 'sc', 'ac', 'ni', 'mi', 'cpi', 'rni', 'clc'];
const ALIAS_WRITES = new RegExp(`(?:^|[;&|({\\n])\\s*(?:${ALIAS_WRITE_WORDS.join('|')})(?=\\s|$)`, 'i');
const WRITES_WORDS = new RegExp(
  `\\b(?:${WRITE_WORDS.join('|')})\\b|\\bsed\\s+(?:-[a-z]*i|--in-place)|\\bperl\\s+-[a-z]*i|\\bgit\\s+(?:checkout|restore|rm|mv)\\b`,
);
const WRITES = { test: (s) => WRITES_WORDS.test(s) || ALIAS_WRITES.test(s) };

/**
 * The state file a shell command writes, or null: the name in a redirection target, or the name next to a writing
 * command or call. Text only, like the rest of tamperReason: a write it cannot read (a script file, an encoded name) goes
 * through, and a project's own file with the same name elsewhere counts too (see decision B2 in plans/review-2026-11-11.md).
 */
function stateWrite(forms, nameRe) {
  const redirect = stateRedirectRe(nameRe);
  const word = stateWordRe(nameRe);
  for (const f of forms) {
    const r = redirect.exec(f);
    if (r) return r[1];
    const w = word.exec(f);
    if (w && WRITES.test(f)) return w[1];
  }
  return null;
}

/** The data folder setting (QUEUE_FOLDER, else queue.config.json dataFolder), or null when it cannot be read. */
function dataFolderSetting() {
  try {
    return process.env.QUEUE_FOLDER || require('./queueConfig.js').config().dataFolder || null;
  } catch {
    return null; // error-ignored: the default name .queue and the QUEUE_FOLDER variable forms are still checked
  }
}

/**
 * The data folder as the text of a command can name it (lower case, "/" separators), as RegExp sources: the default
 * name .queue, the QUEUE_FOLDER variable ($QUEUE_FOLDER, ${QUEUE_FOLDER}, $env:QUEUE_FOLDER, %QUEUE_FOLDER%) and the
 * configured folder (a relative setting as written, an absolute one by its last two folders). Pure.
 */
function dataFolderForms(folder) {
  const out = ['\\.queue', '\\$\\{?(?:env:)?queue_folder\\}?', '%queue_folder%'];
  const p = String(folder ?? '').toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '').replace(/^(?:\.\/)+/, '');
  const segs = p.split('/').filter(Boolean);
  const tail = /^(?:[a-z]:)?\//.test(p) ? segs.slice(-2) : segs;
  if (tail.length && !tail.some((s) => s === '..' || s === '.')) out.push(tail.map(escRe).join('/'));
  return out;
}

/** Writes in a command: a redirect to a file (not to the null device, not >&2), or a writing command or call. */
const ANY_REDIRECT = /(?:^|[^=>-])(?:&|\*)?>>?\|?\s*(?!\/dev\/null(?:\s|$)|nul(?:\s|$)|\$null(?:\s|$)|&)\S/;
/**
 * A folder of the data folder entered by cd, pushd, Set-Location, chdir() and the like: the target, or each one.
 * SHELLWRITES-PREFIX-1: options before it are skipped (-L, -LiteralPath, cmd's /d), and a PowerShell value joined to its
 * parameter by a colon (-Path:.queue) is read as the target.
 */
const ENTER = /(?:^|[\s;&|(])(?:cd|pushd|chdir|set-location|push-location|sl)[\s(]+(?:(?:-[^\s:]+|\/d)\s+)*(?:-[^\s:]+:)?(\S+)/gi;

/**
 * SHELL-DENY-FAMILIES-1: the track-denied folder (a dir family of the register) a shell command writes in, or null. A
 * folder family denies a write target under <data>/<dir>/ at any depth, and the folder itself (rm -r): the path names
 * the data folder (dataFolderForms) and then the folder, in a redirect target or next to a writing command or call,
 * also as joined words (path.join(QUEUE_FOLDER, 'issues', ...), Join-Path $env:QUEUE_FOLDER issues). A command that
 * enters the data folder (cd) is read with the folder relative to it, and one that enters the folder itself counts any
 * write. A folder of the same name elsewhere (a project's own issues/) stays free. Text only, as stateWrite.
 * Fix round 2: fail closed on a path part right after the data folder that is no plain name (a glob or brace: * ? [ ] { },
 * or a name that ends in a dot or, before a separator, a space: Windows drops those), and every cd target is joined onto
 * the folder entered before it (cd .queue/runs; cd ../issues), with the relative words read from there.
 * Fix round 3: one plain rule instead of a list of odd characters. In a written path (a redirect target, or a word next
 * to a writing command), in a path rebased after a cd and in the cd target itself, every part after the data folder must
 * be a plain name ([a-z0-9._-], not ending in a dot); any other part, a .. left after normalPaths included, fails closed.
 * While the folder entered lies in the data folder, a relative word naming the folder after = : ( or a space
 * (dd of=issues/x, -Path:issues/x, writeFileSync('issues/x')) counts too, as in fix round 1.
 * @returns {{ dir: string } | { unread: string } | null}
 */
function dirWrite(forms, dirs, folder) {
  if (!dirs?.length) return null;
  const segs = dataFolderForms(folder);
  const SEG = `(?:${segs.join('|')})`;
  const DIR = `(${dirs.map(escRe).join('|')})`;
  const END = '(?=/|\\s|$|[;|&)>,])';
  // A tail after <data>/ as a word of its own (index 0, with a writing command) and as a redirect target (index 1).
  const at = (tail, flags = '') => [
    new RegExp(`(?:^|[\\s/=:(,;|&<>])${SEG}/${tail}`, flags),
    new RegExp(`(?:^|[^=>-])(?:&|\\*)?>>?\\|?\\s*(?:\\S*[/=:(])?${SEG}/${tail}`, flags),
  ];
  const named = at(`${DIR}${END}`);
  const written = at('([^\\s;|&<>(),]*)', 'g');
  // process.env.QUEUE_FOLDER reads as env.queue_folder: the bare variable name counts as the folder here. A PowerShell
  // parameter name between the two (Join-Path -Path .queue -ChildPath issues, -ChildPath:issues) is read past.
  const joined = new RegExp(`(?:^|[\\s/=:(,;|&<>.])(?:${SEG}|queue_folder)\\)?\\s*[,\\s]\\s*(?:-[a-z]+(?::|\\s+))?${DIR}(?=[\\s,/)]|$)`);
  const relWord = new RegExp(`(?:^|[\\s=:(,;|&<>])${DIR}${END}`);
  const relRedirect = new RegExp(`(?:^|[^=>-])(?:&|\\*)?>>?\\|?\\s*${DIR}${END}`);
  const inData = new RegExp(`(?:^|/)${SEG}(?:/|$)`);
  const inDir = new RegExp(`(?:^|/)${SEG}/${DIR}(?:/|$)`);
  const afterData = new RegExp(`(?:^|/)${SEG}/(.*)$`);
  const check = (f) => {
    const writes = WRITES.test(f);
    const hit = (pair) => pair[1].exec(f) ?? (writes ? pair[0].exec(f) : null);
    const n = hit(named) ?? (writes ? joined.exec(f) : null);
    if (n) return { dir: n[1] };
    for (const re of writes ? written : written.slice(1)) {
      for (const m of f.matchAll(re)) {
        const u = oddPart(m[1]);
        if (u) return { unread: u };
      }
    }
    return null;
  };
  for (const f of forms.map(normalPaths)) {
    const found = check(f);
    if (found) return found;
    const writes = WRITES.test(f) || ANY_REDIRECT.test(f);
    // Each cd target joined onto the folder entered before it, then read as the file system would (normalPaths).
    let cwd = '';
    for (const m of f.matchAll(ENTER)) {
      const target = m[1].replace(/[);,]+$/, '');
      cwd = normalPaths(ABSOLUTE.test(target) || !cwd ? target : `${cwd}/${target}`).replace(/\/+$/, '');
      const d = inDir.exec(cwd);
      if (d && writes) return { dir: d[1] };
      if (!inData.test(cwd)) continue;
      const odd = writes ? oddPart(afterData.exec(cwd)?.[1] ?? '') : null;
      if (odd) return { unread: odd };
      const rel = relRedirect.exec(f) ?? (WRITES.test(f) ? relWord.exec(f) : null);
      if (rel) return { dir: rel[1] };
      const r = check(rebased(f, cwd));
      if (r) return r;
    }
  }
  return null;
}

/** The first part of a path tail (a/b/c) that is no plain name ([a-z0-9._-], not ending in a dot), or null. Pure. */
function oddPart(tail) {
  return String(tail).split('/').find((p) => p !== '' && (!/^[a-z0-9._-]+$/i.test(p) || p.endsWith('.'))) ?? null;
}

/** A path word that does not depend on the current folder: /x, C:/x, a variable ($X, %X%) or the home folder (~). */
const ABSOLUTE = /^(?:\/|[a-z]:|\$|%|~)/;

/** The command form with every relative word read from the folder `cwd` (a redirect's > kept in front). Pure. */
function rebased(f, cwd) {
  return f
    .split(/(\s+)/)
    .map((tok) => {
      const [, op = '', p] = /^((?:\d|&|\*)?>>?\|?)?(.*)$/s.exec(tok);
      // A flag, an fd target (2>&1), a separator or a bare {} (echo {} > x) is no path.
      if (!p || /^\s/.test(tok) || ABSOLUTE.test(p) || /^[-&]/.test(p) || /^[;|()]+$/.test(p) || p === '{}') return tok;
      return op + normalPaths(`${cwd}/${p}`);
    })
    .join('');
}

/**
 * Fix round 1 (review M1): the path words of a command form as the file system reads them, so a path the folder check
 * must see is not hidden by its spelling: repeated separators collapsed (.queue//issues, .queue\\issues), ./ parts
 * dropped (.queue/./issues, ./issues), and name/.. resolved (.queue/x/../issues) until the text stops changing (fix
 * round 2: no cap on the passes; each pass makes the text shorter, so it ends). Only ever adds matches (fail closed).
 * Pure.
 */
function normalPaths(f) {
  let t = String(f).replace(/\/{2,}/g, '/').replace(/(^|[\s/=:(,;|&<>])(?:\.\/)+/g, '$1');
  const up = /(^|[\s/=:(,;|&<>])(?!\.\.(?:\/|\s|$))[^/\s=:(,;|&<>]+\/\.\.(?:\/|(?=\s|$))/g;
  for (let next = t.replace(up, '$1'); next !== t; next = t.replace(up, '$1')) t = next;
  return t;
}

/**
 * Does the last receive stop the merge? Only a recorded red counts: a task with no record (no quick gates, or a picked
 * task that never went through receive) goes on, as before.
 * @returns {null | 'same-tip' | 'moved'} same-tip: red on this exact commit. moved: red, and the commits after it are unchecked.
 */
function mergeStop(gateCheck, tip) {
  if (gateCheck?.ok !== false) return null;
  return gateCheck.tip === tip ? 'same-tip' : 'moved';
}

// ---- The done command's evidence (B2 follow-up) ---------------------------------------------------------------------
//
// The merge used to skip the done command when the task's done_check in queue.json said green on the same tip and
// command. queue.json is a file a track can write, so a forged done_check skipped the command entirely. Under
// gateEvidence.mode own (and external) the skip now rests on an entry ravenseat wrote itself: cli/merge.mjs appends
// one after every done command it runs (receive and merge), and the merge skips only when the NEWEST done entry for the
// tip and the command is green. Under off, the done_check rule stays as it was.
//
// A done entry has kind "done", which is not in KINDS: latest, verdict and the gate readers never see it (they filter
// on the gate kinds), and it has no setup_hash, so gateRowsNow and the other legacy: false readers skip it too. It
// has no `track` field either, so gatesTamperReason (which reads the newest entry with the task's track) is unchanged.
//   done entry = { id, time, by: "merge.mjs", writer: "orchestrator", sha, kind: "done", ok, exit, clean, task,
//                  command_hash, step: "receive"|"merge", timed_out?, tampered? }
// The command is kept as its hash (the done_when text is in queue.json and in done-<id>.md already).

/** The hash a done entry keeps of the command (sha256 hex of the trimmed text). Pure. */
function doneCommandHash(command) {
  return crypto.createHash('sha256').update(String(command ?? '').trim()).digest('hex');
}

/**
 * One done entry from a done command run, or null when it cannot be evidence (no sha, no command, cleanliness unknown).
 * `clean` = the worktree had no uncommitted tracked changes (a run that also saw them proves more than the branch has).
 * A tampered run is red. Pure apart from the id and time.
 * @param {{ sha: string, command: string, ok: boolean, exit?: number|null, clean: boolean, step: string, task: string,
 *   timedOut?: boolean, tampered?: boolean, time?: string, id?: string }} r
 */
function doneEntry(r) {
  if (typeof r?.sha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(r.sha)) return null;
  if (typeof r.command !== 'string' || !r.command.trim()) return null;
  if (typeof r.clean !== 'boolean') return null;
  const e = {
    id: r.id ?? newId(),
    time: r.time ?? new Date().toISOString(),
    by: 'merge.mjs',
    writer: WRITER,
    sha: r.sha,
    kind: 'done',
    ok: r.ok === true && r.tampered !== true,
    exit: Number.isInteger(r.exit) ? r.exit : null,
    clean: r.clean,
    task: String(r.task ?? ''),
    command_hash: doneCommandHash(r.command),
    step: String(r.step ?? ''),
  };
  if (r.timedOut) e.timed_out = true;
  if (r.tampered) e.tampered = true;
  return e;
}

/**
 * The newest done entry for this sha and command that ravenseat wrote (writer orchestrator) on a clean worktree, or
 * null. Green or red: the newest decides (a later red run beats an earlier green one). Pure.
 * @param {object[]} entries
 * @param {{ sha: string|null, command: string, task?: string|null }} q
 */
function latestDone(entries, { sha, command, task = null }) {
  if (!sha || typeof command !== 'string' || !command.trim()) return null;
  const hash = doneCommandHash(command);
  const list = (entries ?? []).filter(
    (e) =>
      isObject(e) &&
      e.kind === 'done' &&
      e.writer === WRITER &&
      e.sha === sha &&
      e.clean === true &&
      e.command_hash === hash &&
      (task == null || e.task === task),
  );
  return list.length ? list[list.length - 1] : null;
}

module.exports = {
  doneCommandHash,
  doneEntry,
  latestDone,
  mergeStop,
  FILE_NAME,
  MAX_ENTRIES,
  WRITER,
  RUNNER_LOCAL,
  RUNNER_EXTERNAL,
  RUNNER_CLEAN,
  MODES,
  modeOf,
  externalNames,
  externalCheck,
  externalEntry,
  verdictFor,
  setupHash,
  parseSetup,
  setupMatches,
  storeFile,
  lockToken,
  lockHeldByParent,
  parseStore,
  readStoreText,
  readStore,
  writeStore,
  entry,
  add,
  append,
  withStoreLock,
  lockRoot,
  lockWaitMs,
  recordRun,
  runDir,
  windowsDir,
  openWindow,
  watchWindow,
  runWatch,
  prepareWindow,
  pruneWindows,
  extendWindow,
  closeWindow,
  liveWindows,
  isLegacy,
  trusted,
  coverage,
  coverageLine,
  covers,
  latest,
  verdict,
  fullGateVerdict,
  strictFullVerdict,
  newestGreenFull,
  newestFullBase,
  deltaPlan,
  docsOnlyText,
  repairText,
  repairableText,
  deltaProofOn,
  deltaCheck,
  pushProof,
  ciProof,
  ciCheck,
  tamperReason,
  writeInAcks,
};
