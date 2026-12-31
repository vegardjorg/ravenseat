// =============================================================
// lib/store/families.js: the ONE register of Ravenseat's stored data ("families"), LAGRING-1a step 1
// (plans/lagring-gjennomgang-2026-11-24.md, "Adapter design").
//
// WHY: Ravenseat has no database. Its state is files in the data folder (<dataFolder>, scripts/.queue/ by default) plus
// a few git-tracked files in the project tree. Until now every module kept its own idea of which files exist, how they
// are written, what happens when one is broken, and whether it may be shared. This file says it once, so doctor, the
// sweep and (in later steps) tidy, the share list and the write guard can read the same list.
//
// A family:
//   name       the key callers use (store.path('plans'), store.readJson('ledger'))
//   root       'data' (the data folder) or 'tree' (git-tracked in the project tree)
//   file / dir the path relative to the root for a single-file family (file) or a folder family (dir)
//   match      extra names in the data folder that belong to the family: exact names, or a RegExp on the entry name
//   kind       doc (one JSON document) | collection (one file per record) | log (append-only rows) | blob (files agents
//              read by path) | lock | cache
//   writers    who writes it: main (the main checkout's CLI), track (a track worktree's CLI), hook, board
//   backup     prev (<file>.prev of the last good state), tiers (rolling snapshots), none
//   onCorrupt  what a reader does with a file that does not parse: fail (stop with the restore hint), empty (read as
//              empty, the safe side for that family), broken (the reader reports a broken state and its caller decides),
//              restorePrev (read <file>.prev instead; never written back by itself), skip (not JSON, or not read here)
//   share      never (stays on this machine) | optIn (may be shared when the owner turns sharing on)
//   backend    auto (could move to another backend later) | file-only (stays a file by design: git-tracked or read by
//              agents through a path)
//   idScheme   the id scheme the family hands out with store.nextId (D, G), or null
//   empty      the value a reader gets when the file is missing (doc families)
//   owner      the module that owns the file's format and writes it (null when the note says it)
//   pathSetting the queue.config.json key that moves a tree family's file (treeFileOf reads it), or null
//   lock       the lock a write of the family is made under: 'queue' (<dataFolder>/.lockState, the queue lock
//              cli/context.mjs takes: the queue and what is written with it) or 'store' (<dataFolder>/.storeLock).
//              store.transaction() takes the locks of its families in one fixed order, LOCK_ORDER (step 7)
//   commitFirst true for a family that holds what another family in the same transaction lets go of or records (the
//              queue's archive, the owner log, the handover month files): a transaction's commit renames these first,
//              so a commit that stops part way never leaves a task or a line in neither file (lib/queueArchive.js THE
//              ORDER). The rest follow, by family name
//   trust      who may write the family's files with the file tools (Write, Edit), DATA-GUARD-1. Every data folder family
//              states it; there is no default, so a new family without one fails storeRegister.test.ts:
//                public        a queue agent may write it (caches, cursors, logs, scratch); nothing trusts it as proof
//                track-denied  a queue agent never writes it: lib/writeGuard.js PROTECTED names every file (and folder)
//                              of the family, the test checks it
//                owner-record  the owner's own record, closed to every agent by its owner module's guard. Only two
//                              modules close one: lib/awayMode.js (guardsFile names the file) and lib/approval/spend.js
//                              (its SPENT_DIR, ownerRecordWriteFinding); the test calls that guard for every name, so a
//                              module that only mentions the file does not count
//              Tree families (root 'tree') leave it out: the merge guard's protectedPaths cover them.
//   offsite    true: `ravenseat backup` copies the family to the owner's private backup repo, with keys masked
//              (lib/backup.js). Off by default, so a new family stays on this machine until someone marks it. Not `backup`,
//              which is the copy kept next to the file. A family marked share "never" may carry it: share is the project's
//              own repo, which others read
//
// ADDING A STATE FILE: add a family here with its trust mark (and use lib/store/index.js to read and write it). Doctor
// names any data folder entry this register does not know as an INFO row, so a forgotten family shows up the first time
// it is written, and lib/__tests__/storeRegister.test.ts fails on a path.join(FOLDER | dataFolder(), '<name>') or a
// quoted state file name ('<name>.json', .jsonl, .key, .spent) this register does not know, and on a track-denied file
// lib/writeGuard.js PROTECTED does not deny.
// The owners take their file names from here (family(name).file), never from a literal of their own, and the
// never-share list (lib/queueShare.js) refuses every family marked share "never".
//
// Pure: no I/O, no requires (lib/queueConfig.js reads it while it loads). Used by: lib/store/index.js, cli/store.mjs,
// cli/doctor.mjs, lib/queueShare.js and the owners named below. Tested in: lib/__tests__/store.test.ts and
// lib/__tests__/storeRegister.test.ts.
// =============================================================
'use strict';

/** The id schemes store.nextId hands out. pad 0 = no padding. reserveDeleted: a deleted record never frees its id. */
const ID_SCHEMES = Object.freeze({
  D: Object.freeze({ prefix: 'D-', pad: 4, reserveDeleted: true, family: 'decisions' }),
  G: Object.freeze({ prefix: 'G-', pad: 0, reserveDeleted: true, family: 'guards' }),
});

const MONTH_ARCHIVE = (base) => new RegExp(`^${base}-\\d{4}-\\d{2}(\\.\\d+)?\\.jsonl$`);

/** The defaults every family gets; each entry below states what differs. */
const BASE = Object.freeze({
  root: 'data',
  kind: 'doc',
  writers: ['main'],
  backup: 'none',
  onCorrupt: 'empty',
  share: 'optIn',
  offsite: false,
  backend: 'auto',
  idScheme: null,
  match: [],
  owner: null,
  pathSetting: null,
  lock: 'store',
  commitFirst: false,
});

/** The trust marks a data folder family may carry (see `trust` above). */
const TRUST = Object.freeze(['public', 'track-denied', 'owner-record']);

/** The order transaction() takes the locks in: the queue lock first, then the store lock (lib/store/index.js). */
const LOCK_ORDER = Object.freeze(['queue', 'store']);

/** @type {object[]} */
const LIST = [
  { name: 'diagnostics', trust: 'public', kind: 'blob', backend: 'file-only', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'cli/doctorBundle.mjs', match: [/^diagnostics-\d{4}-\d{2}-\d{2}\.json$/], note: 'doctor --bundle: one redacted diagnostics file the owner attaches to a GitHub issue (cli/doctorBundle.mjs, DX-2)' },
  // ---- The queue and what is written with it ----------------------------------------------------------------------
  { name: 'queue', trust: 'track-denied', offsite: true, file: 'queue.json', writers: ['main', 'track', 'board'], backup: 'tiers', onCorrupt: 'fail', lock: 'queue', note: 'the queue (cli/context.mjs read/write, lib/stateFile.js)' },
  { name: 'queue-snapshots', trust: 'public', dir: 'snapshots', kind: 'collection', note: 'rolling copies of queue.json (lib/stateSnapshots.js)' },
  // ARCHIVE-SHARDS-1: the commit goes by name within commitFirst, so the month files and the kept old archive land before
  // the marker that says the tasks are in them: a commit that stops part way never hides a task.
  { name: 'archive-months', trust: 'public', offsite: true, dir: 'queue-archive', kind: 'collection', writers: ['main'], backup: 'prev', onCorrupt: 'broken', owner: 'lib/queueArchive.js', lock: 'queue', commitFirst: true, note: 'done tasks moved out of the queue, one file per month of archived_at, <YYYY-MM>.json or undated.json (lib/queueArchive.js)' },
  { name: 'archive-old', trust: 'public', file: 'queue-archive-before-months.json', writers: ['main'], backup: 'prev', onCorrupt: 'broken', owner: 'lib/queueArchive.js', lock: 'queue', commitFirst: true, note: 'the archive as it was in one file, kept when it was split into months; nothing reads it (lib/queueArchive.js)' },
  { name: 'queue-archive', trust: 'public', offsite: true, file: 'queue-archive.json', writers: ['main'], onCorrupt: 'broken', lock: 'queue', commitFirst: true, note: 'the format marker of the archive (version 2: the tasks are in queue-archive/), or the whole archive before the split (lib/queueArchive.js)' },
  { name: 'plans', trust: 'public', offsite: true, file: 'plans.json', writers: ['main', 'track', 'board'], backup: 'prev', onCorrupt: 'fail', empty: null, lock: 'queue', note: 'the plan register (cli/context.mjs readPlans/writePlans)' },
  { name: 'follow', trust: 'public', offsite: true, file: 'follow.json', writers: ['main'], onCorrupt: 'fail', lock: 'queue', note: 'follow up entries (lib/queueFollow.js)' },
  { name: 'follow-reports', trust: 'public', offsite: true, dir: 'follow', kind: 'blob', backend: 'file-only', note: 'follow up reports' },
  { name: 'missions', trust: 'public', offsite: true, dir: 'mission', kind: 'blob', backend: 'file-only', writers: ['main'], share: 'never', note: 'long missions, <id>.md (agents read them by path)' },
  { name: 'missions-legacy', trust: 'public', dir: 'missions', kind: 'blob', backend: 'file-only', share: 'never', note: 'the older folder name of mission/ (naming drift, plan part 2 point 11)' },
  { name: 'owner-log', trust: 'track-denied', offsite: true, file: 'owner-log.json', writers: ['main'], onCorrupt: 'broken', share: 'never', owner: 'lib/ownerLog.js', lock: 'queue', commitFirst: true, note: 'owner rows the queue recorded (lib/ownerLog.js)' },
  { name: 'owner-mark-key', trust: 'track-denied', file: 'owner-mark.key', kind: 'cache', onCorrupt: 'skip', share: 'never', owner: 'lib/ownerMark.js', note: 'the key of the owner mark (lib/ownerMark.js)' },
  // BOARD-KEY-1: the board's access key with board.key persistent (the default), kept so open tabs survive a restart.
  { name: 'board-key', trust: 'track-denied', file: 'board.key', kind: 'cache', onCorrupt: 'skip', writers: ['board'], share: 'never', owner: 'lib/boardKey.js', note: "the board's access key with board.key persistent (lib/boardKey.js); a written key would give its writer the owner's actions on the board" },
  // ---- Catalog, ids and guards ---------------------------------------------------------------------------------------
  { name: 'ledger', trust: 'track-denied', offsite: true, file: 'catalog-accepted.json', writers: ['main', 'board'], backup: 'prev', onCorrupt: 'empty', empty: { version: 1, decisions: {} }, commitFirst: true, note: "the owner's record of accepted design choices (cli/catalog.mjs)" },
  { name: 'direction-approved', trust: 'track-denied', offsite: true, file: 'direction-approved.json', writers: ['main', 'board'], backup: 'prev', onCorrupt: 'empty', empty: { version: 1, approved: null, settled: {} }, share: 'never', owner: 'lib/projectDirection.js', note: "the project direction the owner approved, the text itself, and the proposed changes already answered; unreadable: nothing is approved (lib/projectDirection.js)" },
  { name: 'catalog-index', trust: 'track-denied', file: 'catalog-index.json', kind: 'cache', writers: ['main', 'track'], note: 'the code index (lib/catalogIndex.js)' },
  { name: 'claim-cache', trust: 'track-denied', file: 'claim-cache.json', kind: 'cache', writers: ['main', 'track', 'hook'], share: 'never', owner: 'lib/logic/conflicts.js', note: "the claim readers' disk cache of git answers (lib/logic/conflicts.js, CLAIM-SSOT-1)" },
  { name: 'id-reservations', trust: 'public', offsite: true, file: 'id-reservations.json', writers: ['main', 'track'], backup: 'prev', onCorrupt: 'restorePrev', empty: { version: 1, ids: {} }, note: 'the highest id each scheme handed out (store.nextId), so a deleted record never frees its id' },
  { name: 'decisions', root: 'tree', dir: 'docs/queue/catalog/decisions', kind: 'collection', backend: 'file-only', idScheme: 'D', onCorrupt: 'skip', note: 'design choices D-NNNN-<slug>.md, git-tracked' },
  // The default places; lib/projectDirection.js puts them in the docs folder the project uses.
  { name: 'direction', root: 'tree', file: 'docs/queue/direction.md', writers: ['main', 'board'], backend: 'file-only', onCorrupt: 'fail', owner: 'lib/projectDirection.js', note: "the project direction, the owner's text, git-tracked" },
  { name: 'direction-proposal', root: 'tree', file: 'docs/queue/direction-proposal.md', writers: ['track'], backend: 'file-only', onCorrupt: 'skip', owner: 'lib/projectDirection.js', note: 'the changes a mapping task proposes to it, git-tracked' },
  // The default place; inspection.registryFile moves it (treeFileOf). lib/guardRegistry.js and lib/queueConfig.js read it.
  { name: 'guards', root: 'tree', file: '.ravenseat/guards.json', writers: ['main', 'track'], backend: 'file-only', idScheme: 'G', onCorrupt: 'fail', owner: 'lib/guardRegistry.js', pathSetting: 'inspection.registryFile', note: 'the guard registry, git-tracked (lib/guardRegistry.js)' },
  // ---- Gates, merge and receive -----------------------------------------------------------------------------------
  { name: 'gate-evidence', trust: 'track-denied', file: 'gate-evidence.json', writers: ['main'], share: 'never', note: 'gate runs bound to a sha (lib/gateEvidence.js)' },
  { name: 'gate-evidence-runs', trust: 'track-denied', dir: 'gate-evidence.d', kind: 'collection', writers: ['main'], onCorrupt: 'broken', share: 'never', owner: 'lib/gateEvidence.js', note: 'the gate run files next to the gate evidence store, their sealed list and tamper notes (lib/gateEvidence.js RUN_DIR, EVIDENCE-LOCK-1)' },
  { name: 'prepush-evidence', trust: 'track-denied', file: 'prepush-evidence.json', writers: ['main'], onCorrupt: 'broken', share: 'never', owner: 'lib/prepushEvidence.js', note: 'the pre-push record, written only by ravenseat prepush (lib/prepushEvidence.js, PREPUSH-1)' },
  { name: 'gate-budget', trust: 'track-denied', file: 'gate-budget-runs.jsonl', kind: 'log', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/gateBudget.js', note: 'the gate budget history gates.mjs measured itself (lib/gateBudget.js BUDGET_LOG, BATCH-S5)' },
  { name: 'quarantine', trust: 'track-denied', file: 'quarantine.json', writers: ['main'], onCorrupt: 'broken', share: 'never', owner: 'lib/quarantine.js', note: "the owner's test quarantine list: an entry changes what a gate proves (lib/quarantine.js)" },
  { name: 'merge-state', trust: 'public', match: [/^merge-state-.+\.json$/], kind: 'collection', writers: ['main'], onCorrupt: 'broken', note: 'a merge in progress, per task (lib/mergeLock.js)' },
  { name: 'cloud-packages', trust: 'public', dir: 'cloud-packages', kind: 'blob', backend: 'file-only', share: 'never', note: 'packages for cloud-mode launches (cli/cloud.mjs, SEAM-5)' },
  { name: 'run-once', trust: 'public', dir: 'run-once', kind: 'cache', share: 'never', note: 'left by an older ravenseat run --once, which used it as its default scratch; nothing makes it now' },
  { name: 'collect', trust: 'public', dir: 'collect', kind: 'blob', backend: 'file-only', note: 'cloud track results, per task' },
  { name: 'clean-gate', trust: 'public', dir: 'clean-gate', kind: 'cache', note: 'clean copies for the gate (lib/gateClean.js)' },
  { name: 'gate-logs', trust: 'public', dir: 'gate-logs', kind: 'collection', share: 'never', note: 'gate command logs <run>-<n>.log (gates.mjs, keep rule lib/gateLogKeep.js) and the batch gate logs merge-batch-gates-<n>[.stdout].log, rewritten per batch (lib/batchMerge.js batchGateLogs, GATE-LOGS-TIDY-1)' },
  { name: 'base-health', trust: 'track-denied', file: 'base-health.json', kind: 'cache', note: 'the base branch health (lib/baseHealth.js)' },
  { name: 'base-health-reports', trust: 'public', kind: 'cache', match: [/^base-health-.+\.md$/], note: 'the base gate output next to the base health, base-health-<x>.md (lib/baseHealth.js)' },
  { name: 'ci-health', trust: 'track-denied', file: 'ci-health.json', kind: 'cache', note: 'the CI verdict after a push (lib/baseHealth.js CI_FILE, JAM-2)' },
  { name: 'git-surface', trust: 'track-denied', file: 'git-surface.json', kind: 'cache', onCorrupt: 'empty', share: 'never', owner: 'lib/gitSurfaceBaseline.js', note: 'the accepted git baseline; only the owner changes it (lib/gitSurfaceBaseline.js)' },
  // KS-S56 (RV92 3B): public until lib/writeGuard.js PROTECTED denies git-surface-watched.json (storeRegister.test.ts
  // keeps the two lists equal); then track-denied, together. Until then watch.finish writes back names a run took out.
  { name: 'git-surface-watched', trust: 'track-denied', file: 'git-surface-watched.json', kind: 'cache', onCorrupt: 'broken', share: 'never', owner: 'lib/gitSurfaceBaseline.js', note: 'the hook and config names a gate or track run wrote, names only (SEC-EASE-3B); unreadable reads as the whole surface; a run that shrinks it gets the names written back' },
  { name: 'permissions-managed', trust: 'track-denied', file: 'permissions-managed.json', share: 'never', owner: 'lib/permissionSync.js', note: 'the record of the permission rules Ravenseat wrote (lib/permissionSync.js RECORD_NAME, PERM-5)' },
  { name: 'permissions-deny-managed', trust: 'track-denied', file: 'permissions-deny-managed.json', share: 'never', owner: 'setup.mjs', note: 'the record of the deny rules setup added (setup.mjs denyRecordFile, HOOK-FAILCLOSED-1)' },
  { name: 'away-loop', trust: 'public', file: 'away-loop.json', writers: ['main', 'hook'], share: 'never', owner: 'lib/ownerWait.js', note: 'the away loop: its --until, tick count and why it ended (pulse-check --until, hook-context.mjs, FL-5)' },
  { name: 'owner-active', trust: 'public', file: 'owner-active.json', writers: ['hook'], share: 'never', owner: 'lib/morningBrief.js', note: 'the last owner message time, for the one-time morning brief on the owner return (hook-context.mjs, BRIEF-1)' },
  { name: 'rescue-pulse', trust: 'public', file: 'rescue-pulse.json', writers: ['main', 'hook'], share: 'never', owner: 'lib/rescuePulse.js', note: 'the rescue pulse: the loop marker (RESCUE-1; the stall offer is folded into the stuck sweep, GUARD-FOLD-B2)' },
  { name: 'away-state', trust: 'owner-record', file: 'away.json', writers: ['main'], onCorrupt: 'empty', empty: { on: false }, share: 'never', owner: 'lib/awayMode.js', note: 'the away switch (ravenseat away on|off, AUTO-2); only ravenseat away writes it, under the store lock' },
  { name: 'queued-asks', trust: 'owner-record', file: 'queued-asks.json', writers: ['main', 'hook'], backup: 'prev', onCorrupt: 'restorePrev', empty: {}, share: 'never', owner: 'lib/awayMode.js', note: 'main-session guard asks queued while the owner is away, ask-<n> bound to the exact line (lib/awayMode.js, under the store lock)' },
  { name: 'away-bind-key', trust: 'owner-record', file: 'away-bind.key', kind: 'cache', onCorrupt: 'skip', writers: ['main', 'hook'], share: 'never', owner: 'lib/awayMode.js', note: 'the key of the away-mode bind (HMAC of each queued ask, AUTO-2c); made once, never shared' },
  { name: 'away-bind-spent', trust: 'owner-record', file: 'away-bind.spent', writers: ['main', 'hook'], onCorrupt: 'broken', share: 'never', owner: 'lib/awayMode.js', note: 'the ids away apply claimed, sealed with the bind key (AUTO-2d); no .prev copy; a missing or broken one spends every known id' },
  { name: 'owner-said-spent', trust: 'owner-record', dir: 'owner-said-spent', kind: 'collection', writers: ['main', 'hook'], onCorrupt: 'skip', share: 'never', owner: 'lib/approval/spend.js', note: 'the owner chat lines a guard pass has used, one file each, so none is used twice (lib/approval/spend.js SPENT_DIR, PERM-12B); and secret-<code>.json, the false-alarm answer to one held secret check, for the background push (lib/pushBatch.js recordSecretYes)' },
  { name: 'owner-said-auto', trust: 'public', file: 'owner-said-auto.jsonl', kind: 'log', writers: ['hook'], onCorrupt: 'skip', share: 'never', owner: 'lib/approval/spend.js', note: 'the owner lines the push guard took for --by owner calls with no --owner-said, redacted; a record for the owner, never proof of an answer (lib/approval/spend.js AUTO_SAID_FILE, LOCK-GUARD-1)' },
  { name: 'guard-asks', trust: 'public', file: 'guard-asks.json', writers: ['hook'], share: 'never', owner: 'lib/guardLog.js', note: 'guard asks per session and pattern, command shape only (askHint, guards.askRepeatHint, FL-9)' },
  { name: 'held-line', trust: 'public', file: 'held-line.json', kind: 'cache', note: 'the tip the held-push line was last said for, so it comes once per new tip (cli/baseHealth.mjs, IN-20 FL-4)' },
  { name: 'waiting-line', trust: 'public', file: 'waiting-line.json', kind: 'cache', writers: ['main', 'hook'], share: 'never', owner: 'lib/ownerWait.js', note: 'the open-question ids the waiting-on-you line was last printed for, per session, so pulse and receive repeat it only when the set changes (lib/ownerWait.js quietSays, OQ-QUIET)' },
  { name: 'autonomy-state', trust: 'public', file: 'auto-transitions.json', writers: ['main'], onCorrupt: 'fail', share: 'never', owner: 'lib/autonomy.js', note: 'the automatic steps taken, keyed by task, tip and kind, so none runs twice; does not parse: every automatic step stops (lib/autonomy.js STATE_FILE)' },
  { name: 'autonomy-log', trust: 'public', file: 'auto-transitions.log.jsonl', kind: 'log', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/autonomyLog.js', note: 'one row per automatic step (lib/autonomyLog.js LOG_FILE)' },
  // ---- Logs -------------------------------------------------------------------------------------------------------
  { name: 'time-log', trust: 'public', file: 'times.jsonl', kind: 'log', writers: ['main', 'track', 'hook'], onCorrupt: 'skip', share: 'never', match: [MONTH_ARCHIVE('times')], note: 'the time log and its monthly archives (lib/timeLogArchive.js)' },
  { name: 'findings', trust: 'public', offsite: true, file: 'findings.jsonl', kind: 'log', writers: ['main', 'track'], onCorrupt: 'skip', match: [MONTH_ARCHIVE('findings')], note: 'the finding log and its monthly archives (lib/findingLog.js)' },
  { name: 'log-index', trust: 'public', kind: 'cache', writers: ['main', 'track', 'hook'], onCorrupt: 'skip', share: 'never', match: [/\.jsonl\.[a-z]+\.idx$/], note: 'sidecar indexes of the logs (lib/store/logBackend.js): rebuilt from the log when missing or stale' },
  { name: 'changelog-archive', trust: 'public', file: 'changelog-archive.jsonl', kind: 'log', writers: ['main'], onCorrupt: 'skip', share: 'never', match: [MONTH_ARCHIVE('changelog-archive')], owner: 'lib/changelogArchive.js', note: 'queue changelog entries past the last 20 (lib/logic/edit.js), array fields as { added, removed, changed: [{ after, was, new }] }, and its monthly archives; old months are removed after 90 days or over a size cap (lib/changelogArchive.js)' },
  { name: 'test-runs', trust: 'public', file: 'test-runs.jsonl', kind: 'log', writers: ['main', 'track'], onCorrupt: 'skip', note: 'test run rows (cut at 512 KB)' },
  { name: 'small-logs', trust: 'public', kind: 'log', onCorrupt: 'skip', share: 'never', match: ['cleanup-log.jsonl', 'stall-idle-ok.log.jsonl'], note: 'small append-only logs: the cleanup sweep (cli/cleanupSweep.mjs LOG) and the idle-ok marks (lib/stallFingerprint.js IDLE_LOG)' },
  // ---- User hooks (lib/userHooks.js, lib/lifecycle.js, HOOKS-1) -------------------------------------------------------
  { name: 'hooks-log', trust: 'public', file: 'hooks.log', kind: 'log', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/userHooks.js', note: 'one row per user hook run: event, hook, exit, time, quoted note; the last 500 rows (lib/userHooks.js LOG_FILE)' },
  { name: 'hooks-pending', trust: 'public', dir: 'hooks-pending', kind: 'collection', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/userHooks.js', note: 'one payload file per detached hook run, removed by the runner; the payload of a hook names no command (the runner reads it from the config); commands a plugin returned are run only when they match the seal their process was given (lib/userHooks.js PENDING_DIR)' },
  { name: 'hooks-state', trust: 'public', file: 'hooks-state.json', kind: 'cache', writers: ['main'], onCorrupt: 'empty', share: 'never', owner: 'lib/lifecycle.js', note: 'what the user hooks last fired for: pushed shas, the owner.needed hour, the idle period (lib/lifecycle.js)' },
  // ---- GitHub writes (cli/ghWrite.mjs, lib/ghOutbound.js) ------------------------------------------------------------
  { name: 'gh-write-ledger', trust: 'public', offsite: true, file: 'issue-reports.json', writers: ['main'], share: 'never', owner: 'cli/ghWrite.mjs', note: 'the GitHub write log: which issue reports were posted, so none is posted twice (cli/ghWrite.mjs)' },
  { name: 'gh-outbound-preview', trust: 'track-denied', file: 'outbound-preview.json', writers: ['main'], kind: 'cache', share: 'never', owner: 'lib/ghOutbound.js', note: 'the preview of a GitHub post awaiting --post (lib/ghOutbound.js)' },
  // ---- Secrets ------------------------------------------------------------------------------------------------------
  { name: 'secret-scan', trust: 'public', file: 'secret-scan.json', share: 'never', note: 'the last secret scan (lib/repoSecretScan.js)' },
  // Its salt goes in the backup too: without it no hash in the list fits a value again. The values stand in the project's own code.
  { name: 'secret-scan-ignore', trust: 'track-denied', offsite: true, file: 'secret-scan-ignore.json', share: 'never', note: "the owner's ignores for the secret scan" },
  { name: 'secrets-backup', trust: 'public', dir: 'secrets-backup', kind: 'blob', backend: 'file-only', share: 'never', note: 'backups made before a secrets clean (hold keys)' },
  // ---- Processes, hooks, waits --------------------------------------------------------------------------------------
  { name: 'processes', trust: 'public', dir: 'processes', kind: 'collection', writers: ['main', 'track'], share: 'never', note: 'one file per guarded process (lib/processGuard.js)' },
  { name: 'approval-waits', trust: 'public', file: 'approval-waits.json', writers: ['hook'], share: 'never', note: 'agents waiting on a permission prompt (lib/approvalWait.js)' },
  { name: 'dialog-waits', trust: 'public', dir: 'dialog-waits', kind: 'collection', writers: ['hook'], share: 'never', owner: 'lib/dialogAlert.js', note: 'one file per transcript waiting on an open dialog, <key>.json (hook-dialog-alert.mjs, lib/dialogAlert.js, AUTO-3)' },
  { name: 'silent-snapshots', trust: 'public', dir: 'silent-snapshots', kind: 'collection', share: 'never', note: 'silent track snapshots (keep 20)' },
  { name: 'wait-runs', trust: 'public', dir: 'runs', kind: 'collection', share: 'never', note: 'wait mode runs: output, done files, key pointers and their locks (lib/waitMode.js)' },
  // ---- Handover, release notes, ask ---------------------------------------------------------------------------------
  { name: 'handover', trust: 'public', offsite: true, file: 'handover-ongoing.md', kind: 'blob', backend: 'file-only', onCorrupt: 'skip', share: 'never', match: ['handover.md'], note: 'the ongoing handover note (lib/queueHandover.js)' },
  { name: 'handover-archive', trust: 'public', offsite: true, dir: 'handover-archive', kind: 'blob', backend: 'file-only', share: 'never', commitFirst: true, note: 'monthly handover archives' },
  { name: 'handover-json', trust: 'public', offsite: true, file: 'handover.json', writers: ['main'], onCorrupt: 'skip', lock: 'queue', share: 'never', note: 'the lean handover: owner rules and notes (lib/queueHandover.js, HANDOVER-PRUNE-1)' },
  { name: 'compact-snapshot', trust: 'public', file: 'compact-snapshot.json', kind: 'cache', writers: ['hook'], share: 'never', owner: 'lib/compactRestore.js', note: 'per session: branch, git status, active runs and last commits written at PreCompact and read back after the compaction (hook-after-compact.mjs, U5); newest 10 sessions' },
  { name: 'wave-active', trust: 'public', file: 'wave-active', kind: 'cache', onCorrupt: 'skip', share: 'never', note: 'the wave id the orchestrator set at wave start, one line of text (hook-time.mjs, hook-track-context.mjs)' },
  { name: 'changelog-frag-migrated', trust: 'public', file: 'changelog-frag-migrated', kind: 'cache', onCorrupt: 'skip', share: 'never', owner: 'cli/tasks.mjs', note: 'the one-time marker that the CHANGELOG-FRAG-1 migration of the queued tasks ran (cli/tasks.mjs add); one line of text, only its presence counts' },
  { name: 'instructions-plan', trust: 'public', file: 'instructions-plan.md', kind: 'blob', backend: 'file-only', onCorrupt: 'skip', share: 'never', owner: 'cli/instructions.mjs', note: 'the instruction file plan ravenseat instructions --plan saves for the owner to read and hand to Claude (cli/instructions.mjs PLAN_FILE); nothing trusts it' },
  { name: 'release-notes', trust: 'public', dir:'release-notes', kind: 'blob', backend: 'file-only', note: 'release notes drafts' },
  { name: 'ask', trust: 'public', dir: 'ask', kind: 'blob', backend: 'file-only', note: 'ask bundles per task' },
  { name: 'xreview', trust: 'public', dir: 'xreview', kind: 'blob', backend: 'file-only', writers: ['main'], share: 'never', note: 'change packages for a review run by hand, <id>-<sha12>.md (cli/xreview.mjs)' },
  { name: 'adv-review', trust: 'track-denied', file: 'adv-review.json', dir: 'adv-review', writers: ['main'], onCorrupt: 'broken', share: 'never', owner: 'lib/advReview.js', note: 'the adversarial review (ADV-REVIEW-1): the last reviewed commit, the running review and its claim, the last result; the folder holds the packages, the answers and the joint lists of the newest five. Unreadable: no review starts and one line says so' },
  // FIX-ISSUES-POLL-1 H3: written by the main session only (cli/issues.mjs refuses on a queue branch) and never shared.
  // The poll file is read as data (lib/githubIssues.js parseStore rebuilds every field, failureLine words a failure from
  // a fixed table, the link is built from the repo and the number). track-denied (ISSUES-POLL-GUARD-1): lib/writeGuard.js
  // PROTECTED denies the issues folder directly under the data folder (storeRegister.test.ts keeps the two lists equal).
  // poll.json goes in the backup too: it holds the owner's marks as long as there is no issue-store.json (issueStore.js readStore).
  { name: 'issues', trust: 'track-denied', offsite: true, dir: 'issues', kind: 'blob', backend: 'file-only', writers: ['main'], share: 'never', note: 'issue bodies (issues import --with-body) the issue store issue-store.json and the old timer file poll.json (cli/issues.mjs)' },
  { name: 'suggestions', trust: 'public', offsite: true, dir: 'suggestions', kind: 'collection', note: 'suggestions' },
  { name: 'setup-base', trust: 'public', dir: 'setup-base', kind: 'blob', backend: 'file-only', share: 'never', owner: 'lib/setupMerge.js', note: 'the plugin text setup last wrote per copy, the base of the three-way merge of setup --update (lib/setupMerge.js)' },
  { name: 'setup-merge', trust: 'public', dir: 'setup-merge', kind: 'blob', backend: 'file-only', share: 'never', owner: 'lib/setupMerge.js', note: 'merges with conflict markers saved for the owner by setup --update (lib/setupMerge.js)' },
  { name: 'audit', trust: 'public', dir: 'audit', kind: 'collection', share: 'never', note: 'audit runs, one folder each: run.json, units.json, findings.json, log.jsonl, report.md (cli/audit.mjs auditDir); any session may write them, so the board shows what they say and nothing trusts them' },
  { name: 'demo', trust: 'public', dir: 'demo', kind: 'collection', share: 'never', note: 'the demo board, a data folder of its own (lib/demoMode.js)' },
  // ---- The transaction journal (step 7) ------------------------------------------------------------------------------
  { name: 'journal', trust: 'public', dir: '.journal', kind: 'collection', share: 'never', onCorrupt: 'skip', owner: 'lib/store/index.js', note: 'a commit of store.transaction() in progress, <txid>.json; one left behind is recovered (lib/store/index.js)' },
  // ---- Locks ------------------------------------------------------------------------------------------------------
  { name: 'locks', trust: 'public', kind: 'lock', share: 'never', onCorrupt: 'skip', match: ['.lockState', '.storeLock', '.mergeLock', '.waitLock', '.pushLock', 'merge.lock', 'wait.lock', /\.lock$/], note: 'locks: lib/queueLock.js folders (queue, store, merge, waiter), the background push lock .pushLock (lib/autoPush.js LOCK_NAME, apart from .mergeLock), the plugin event reader plugin-events.lock (lib/pluginPump.js) and the lock files of older versions' },
  { name: 'receive-claims', trust: 'public', dir: 'receive-claims', kind: 'lock', share: 'never', onCorrupt: 'skip', owner: 'cli/merge/receiveChecks.mjs', note: 'one receive per track: <project>--<id>.json with pid and start time, removed when that receive ends (HF-8b)' },
  { name: 'statusline-run', trust: 'track-denied', file: 'statusline-run.mjs', kind: 'cache', writers: ['main'], share: 'never', owner: 'lib/upgradeFlow.js', note: "the status line trampoline the statusLine setting runs; it picks the active plugin install (lib/upgradeFlow.js TRAMPOLINE, B7-UPGRADE-SIMPLIFY); runs as code in the owner's session, so tracks may not write it" },
  { name: 'queue-counts', trust: 'public', file: 'queue-counts.json', kind: 'cache', share: 'never', onCorrupt: 'empty', owner: 'cli/context.mjs', note: 'track counts keyed by queue.json mtime and size, read by the status line (OWNER-KEYS-READ); rebuilt when stale' },
  // ---- Small state files and caches (one family each would be noise; they hold one small JSON each) ------------------
  {
    name: 'small-state',
    trust: 'public',
    kind: 'cache',
    onCorrupt: 'empty',
    share: 'never',
    match: [
      'orchestrator.json', 'setup.json', 'effort.json', 'inspection.json', 'seen.json',
      'statusline.json', 'queue-session.json', 'session-cost.json', 'rate-limits.json', 'tool-trouble.json', 'usage-limit.json',
      'demo-offer.json', 'demo.json', 'update-check.json', 'version-drift.json', 'checks-report.json',
      'branch-protection.json', 'deps-audit.json', 'instruction-size.json', 'repo-visibility.json', 'conflict-predict.json',
      'cloud-check.json', 'compact-count.json', 'push-seen.json', 'wait-heartbeat.json', 'wait-tracks-seen.json', 'wait-pulse-seen.json',
      'wait-handover.json', 'pulse-check-said.json', 'setup-tips.json', 'mascot-phrases.json', 'ownership-files.json', 'queue-fill.json', 'ravenseat-version.json',
      'recipes.json', 'categories.json', 'holder.json', 'queue-statusline-count.json',
      // DATA-GUARD-1: written in the data folder before the register knew them (the quoted-name scan found them).
      'auto-batch.json', 'cleanup-sweep.json', 'decide-last-list.json', 'decide-seen.json', 'machine-measured.json', 'pulse-check-shown.json',
      'session-usage.json', 'stall-fingerprint.json', 'stall-watch.json', 'stuck-sweep.json', 'tidy-auto.json', 'tidy-sweep.json',
      // QUEUE-SWEEP-1: the last pulse run of the queue sweep (cli/sweep.mjs STAMP_FILE).
      'queue-sweep.json',
      // CLEAR-WINDOW-1: the last base push and the clear window offer (lib/clearWindow.js STATE_FILE).
      'clear-window.json',
      // CLEAR-WINDOW-3: the session that typed /clear, from SessionEnd(clear), used once (lib/clearHolder.js CLEAR_END_FILE).
      'clear-end.json',
      // SESSION-SIZE-WARN-1: the day the session log size warning was last shown (lib/sessionLogSize.js STATE_FILE).
      'session-log-warn.json',
      // OUTPUT-REPEAT-1: what `edit` last warned about per task (cli/taskEdit.mjs EDIT_WARNED_FILE), and the large foreign
      // skills already named per session after a compaction (lib/contextGuard.js SKILL_NOTICE_FILE).
      'edit-warned.json', 'skill-notice.json',
      // REPORT-JOIN-1: the reviewer reports held until the last one of their round is in (lib/reportJoin.js STATE_FILE).
      'report-join.json',
      // PROJECTS-GLANCE-1: the port and pid of the running board, no key (lib/projectsGlance.js PORT_FILE).
      'board-port.json',
      // AGY-HOST-1: the Antigravity conversations told to run takeover (lib/clients/antigravity/takeoverReminder.js STATE_FILE).
      'antigravity-takeover.json',
      // CLIENT-QUOTA-1: the last answer of agy's usage command, percentages and times (lib/clients/antigravity/quota.js FILE).
      'antigravity-quota.json',
      // CI-SCHEDULED-1: the red scheduled CI runs and which were told; it stops nothing (lib/ciWatch.js SCHEDULED_FILE).
      'ci-scheduled.json',
    ],
    note: 'one small JSON each: cursors, caches and per-feature state',
  },
  // ---- APPLY-UNDO-1 ---------------------------------------------------------------------------------------------------
  { name: 'changelog-groups', trust: 'public', dir: 'changelog-groups', kind: 'collection', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/changelogGroups.js', note: 'one file per ravenseat apply batch, <group>.jsonl: every changelog entry of the batch, so undo has the ones past the last 20 in queue.json; pruned when the group has left the changelog (lib/changelogGroups.js)' },
  // ---- PUSH-CHAT-1 ----------------------------------------------------------------------------------------------------
  { name: 'push-chat-word', trust: 'track-denied', file: 'push-chat-word.json', writers: ['hook'], onCorrupt: 'skip', share: 'never', owner: 'lib/pushBatch.js', note: "where the owner's active chat push word sits in the transcript, and the spent keys; a read hint, the word is always read back (lib/pushBatch.js CHAT_WORD_FILE)" },
  // ---- PPM-1 ----------------------------------------------------------------------------------------------------------
  { name: 'push-async', trust: 'public', file: 'push-async.json', kind: 'cache', onCorrupt: 'skip', share: 'never', owner: 'lib/autoPush.js', note: 'the background push of push mode per-merge: status (pushing, ok, failed, blocked), sha, attempts, the pending tip; display only, every push decision is read again (lib/autoPush.js STATUS_FILE)' },
  // ---- GITFLOW-3 ------------------------------------------------------------------------------------------------------
  { name: 'git-sync-auto', trust: 'public', file: 'git-sync-auto.json', kind: 'cache', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'cli/sync.mjs', note: "the pulse's fetch throttle for the automatic fast-forward sync: the last fetch time and its state; a throttle only, every sync decision reads git again (cli/sync.mjs AUTO_STATE, GITFLOW-3)" },
  // ---- PR-FLOW-3 ------------------------------------------------------------------------------------------------------
  { name: 'pr-follow', trust: 'public', file: 'pr-follow.json', kind: 'cache', writers: ['main'], onCorrupt: 'empty', share: 'never', owner: 'cli/prFollow.mjs', note: 'when GitHub was last asked about the open pull requests, since when it gave no answer, and what the pulse is to tell for a day; what was seen is on the task (cli/prFollow.mjs STATE_FILE)' },
  { name: 'pull-requests', trust: 'public', dir: 'pull-requests', kind: 'collection', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'cli/prFollow.mjs', note: "one file per task, <id>.md: what its pull request needs, with check names and review text from GitHub as quoted data; read into the fix round, never trusted (cli/prFollow.mjs FINDINGS_DIR)" },
  // ---- AG-HOST-SETUP-1 ------------------------------------------------------------------------------------------------
  { name: 'antigravity-package', trust: 'track-denied', dir: 'antigravity', kind: 'blob', backend: 'file-only', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/clients/antigravity/packageBuild.js', note: 'ravenseat setup --client antigravity: the built plugin package (build/<name>/, with PORT-NOTES.md; an agent with --dry builds it again) and the install backups (backups/<id>/install.json and previous/); undo re-checks the install folder and needs --apply (lib/clients/antigravity/packageBuild.js)' },
  // ---- CODEX-HOST-SETUP-1 ---------------------------------------------------------------------------------------------
  { name: 'codex-setup', trust: 'track-denied', dir: 'codex', kind: 'blob', backend: 'file-only', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/clients/codex/setupApply.js', note: "ravenseat setup --client codex --apply: the backups of the files it changes in the user's Codex folder: the hook file (backups/<id>/previous), the instruction file (previous-agents or previous-override) and our rule file (previous-rules), and the apply record undo reads (backups/<id>/apply.json); undo restores only from here and needs --apply (lib/clients/codex/setupApply.js)" },
  // ---- CONTROL-FILE-DIFF-1 --------------------------------------------------------------------------------------------
  { name: 'control-copies', trust: 'public', dir: 'control-copies', kind: 'blob', backend: 'file-only', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/controlCopy.js', note: 'the gitignored control files at track start, one file per content hash (the newest 40), for the line diff of CONTROL FILES CHANGED; read back only when the content matches the hash on the task, never a file with a secret-like value (lib/controlCopy.js)' },
  // ---- PLUGIN-EVENTS-1 ------------------------------------------------------------------------------------------------
  { name: 'plugin-events', trust: 'public', dir: 'plugin-events', kind: 'collection', writers: ['main', 'track', 'board'], onCorrupt: 'empty', share: 'never', owner: 'lib/pluginPump.js', note: 'one file per plugin that watches the time log, <name>.json: how far it has read, its failed batches and why it is paused; unreadable: the plugin starts from now. The reader holds plugin-events.lock (family locks) (lib/pluginPump.js STATE_DIR)' },
  // ---- PLUGIN-INBOX-1 -------------------------------------------------------------------------------------------------
  { name: 'plugin-inbox', trust: 'track-denied', file: 'plugin-inbox.json', writers: ['main', 'board'], onCorrupt: 'broken', share: 'never', owner: 'lib/pluginInbox.js', note: "per plugin that takes messages from a chat: the paired user's id, a hash of the pair code, the codes of open questions, the used message ids. A paired user counts as the owner, so tracks may not write it; unreadable: no message is accepted until the next plugins pair" },
  // ---- TYPE-TRIGGER-1 -------------------------------------------------------------------------------------------------
  { name: 'type-triggers', trust: 'track-denied', file: 'type-triggers.json', writers: ['main', 'board'], onCorrupt: 'broken', share: 'never', owner: 'lib/typeTriggers.js', note: "when each trigger of a task type ran last and what it made, the merges read, and a hash of each type whose tasks the owner lets start by themselves; a track that wrote it could start its own task. Unreadable: no trigger makes a task and one line says so" },
  // ---- PLAN-COPY-1 ----------------------------------------------------------------------------------------------------
  { name: 'plans-copied', trust: 'track-denied', dir: 'plans-copied', kind: 'collection', writers: ['main'], share: 'never', owner: 'lib/planCopy.js', note: "one file per class U task, <id>.json: the plan files receive copied to the main tree's plans/ and the hash of each text; a corrected plan replaces only a copy named here, unchanged. Missing or unreadable: no copy is replaced (lib/planCopy.js copiesOf)" },
  // ---- QUEUE-BACKUP-1 -------------------------------------------------------------------------------------------------
  { name: 'backup-choice', trust: 'track-denied', file: 'backup.json', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/backup.js', note: "the owner's backup choice: on, the repo, how often, the folder names there; unreadable: no backup runs and status says so (lib/backup.js)" },
  { name: 'backup-state', trust: 'track-denied', file: 'backup-state.json', kind: 'cache', writers: ['main'], share: 'never', owner: 'lib/backup.js', note: 'the last backup: when, how it went, the size, what was masked or left out, and what has been said; unreadable: one is due (lib/backup.js)' },
  { name: 'backup-repo', trust: 'track-denied', dir: 'backup-repo', kind: 'blob', backend: 'file-only', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/backup.js', note: 'the clone of the backup repo; made again from the repo when it is damaged. The backup runs under backup.lock (family locks) (lib/backup.js)' },
  // ---- QUEUE-BACKUP-3 -------------------------------------------------------------------------------------------------
  { name: 'before-restore', trust: 'public', dir: 'before-restore', kind: 'collection', writers: ['main'], onCorrupt: 'skip', share: 'never', owner: 'lib/backupRestore.js', note: 'the queue files that were here before ravenseat backup restore replaced them, one folder per restore; never read by code and never backed up (lib/backupRestore.js)' },
];

const FAMILIES = LIST.map((f) => Object.freeze({ ...BASE, ...f, writers: Object.freeze([...(f.writers ?? BASE.writers)]), match: Object.freeze([...(f.match ?? [])]) }));
const BY_NAME = new Map(FAMILIES.map((f) => [f.name, f]));

/** Every family (frozen). */
const all = () => FAMILIES;

/** One family by name; throws for an unknown name (a typo in a caller must not read or write somewhere new). */
function family(name) {
  const f = BY_NAME.get(name);
  if (!f) throw new Error(`no storage family "${name}" (lib/store/families.js)`);
  return f;
}

/**
 * Is this entry name a temporary file of an atomic write? `<name>.<pid>.tmp` (the older form) or
 * `<name>.<pid>.<hex>.tmp` (FileBackend's unique name). Returns the pid, or null when it is not one.
 */
function tmpPid(name) {
  const m = /\.(\d+)(?:\.[0-9a-f]{4,})?\.tmp$/.exec(String(name));
  return m ? Number(m[1]) : null;
}
const isTmpName = (name) => tmpPid(name) != null;

/** Does a matcher (exact name or RegExp) take this entry name? */
const takes = (m, name) => (m instanceof RegExp ? m.test(name) : m === name);

/**
 * The data folder family an entry belongs to, or null when the register does not know it. A tmp file of a write is
 * never a family (it is listed apart). `<file>.prev` belongs to the family of <file>.
 * @param {string} name the entry's name at the top of the data folder
 * @param {boolean} isDir whether it is a folder
 */
function classify(name, isDir) {
  if (isTmpName(name)) return null;
  for (const f of FAMILIES) {
    if (f.root !== 'data') continue;
    if (isDir && f.dir && f.dir === name) return f;
    if (!isDir && f.file && (f.file === name || `${f.file}.prev` === name)) return f;
    if (f.match.some((m) => takes(m, name))) return f;
  }
  return null;
}

/**
 * The project-relative file of a tree family: the configured path when the family has a pathSetting and the
 * configuration sets it to a non-empty text, else the register's default.
 * @param {string} name the family
 * @param {object} [cfg] the configuration (queueConfig.config())
 */
function treeFileOf(name, cfg = {}) {
  const f = family(name);
  if (f.pathSetting) {
    let v = cfg;
    for (const k of f.pathSetting.split('.')) v = v && typeof v === 'object' ? v[k] : undefined;
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return f.file ?? f.dir ?? null;
}

/** The text an id scheme formats a number as (D-0007, G-7). */
function formatId(scheme, n) {
  const s = ID_SCHEMES[scheme];
  if (!s) throw new Error(`no id scheme "${scheme}" (lib/store/families.js ID_SCHEMES)`);
  return `${s.prefix}${s.pad ? String(n).padStart(s.pad, '0') : String(n)}`;
}

module.exports = { ID_SCHEMES, LOCK_ORDER, TRUST, all, family, classify, treeFileOf, isTmpName, tmpPid, formatId };
