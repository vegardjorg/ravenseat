// =============================================================
// lib/batchMerge.js: the rules of `ravenseat merge --batch` (BM-2): several review-ready tasks on one staging chain from
// the base head, one gate run, a fast-forward of the base, and on red the culprit isolated so the rest lands.
//
// WHY: with one gate slot, N waiting merges cost N gate runs (each merge gates its own merge commit, and after the first
// one the base has moved, so the next merge cannot reuse the receive gate). One batch costs one run. BM-1's report
// (plans/reports/bm-1-batch-merge.md) measured the case and set the shape; this module follows it:
//   * Eligible (BM-1 section 2 and 3): in review, the receive gate green on the tip, the done command green on it, the
//     review gate and review items clear, no open wiring item but exact-text ones (WIRE-BATCH-1: made in the task's
//     merge commit before the gate, closed with it at done), the merge guard clean on the task's OWN diff, not D+, no
//     migration, no merge.hooks step, not a PARTIAL delivery, no secret, no open owner question. Anything else merges
//     solo with `ravenseat merge <id>`, which has the full flow for it (eligibility). RV-BM2: a receive gate that was
//     deferred (wide) or stopped at its time budget with nothing red goes in too, as receive says (receiveWaived).
//   * Honest verdicts (RV-BM2): the batch gate is read from its exit code and the gate's own output (gateVerdict): a run
//     cut off by its bound, exit 3, 4 or 7, a stall or a budget stop with nothing red is no verdict (nothing lands, no
//     culprit search); the red files come only from the gate's own last "Red test files" line (parseRed). A red-files
//     run is read the same way (filesVerdict). The full-gate culprit search checks the base first (findCulprit).
//   * The solo merge's guards (RV-BM1): every check merge-track.mjs and merge's mergeChecks run on a task's own diff
//     runs here per task too (the git identity, the custom helper paths in the protected paths, the hotspots, what
//     must stay out of git: share and privatePaths, the owner rows), from the same library functions; any refusal
//     sends that task solo with the reason, so a batch never lands what a solo merge would refuse.
//   * Packing (BM-1 6.4): in the given order, each task's merge is computed on top of the chain so far with
//     `git merge-tree --write-tree` (cumulative, not pairwise) and written as a real merge commit with `git commit-tree`
//     (parents: the chain, the task's received tip; the message of merge-track.mjs, messageFor: subject "Merge branch
//     '<prefix><id>'", what pushBatch, external, undo and doctor read, plus the "Refs: #n" issue trailer). A conflict only in an append-only file (unionFiles,
//     default CHANGELOG.md) is resolved as a union of both sides; any other conflict moves the task to the next batch
//     and the batch goes on. The cap (maxSize, default 5) moves the rest to the next batch too. The chain IS the batch:
//     nothing is merged by hand, and the base is never merged into it (BM-1 6.1: that put a base merge on main's
//     first-parent line and hid a task from undo and pushBatch).
//   * Red (BM-1 3 and 6.5): the gate's own file rerun has already taken out a flake. With the red test files and their
//     command known: the command on the base head first (red there: the base, no task is blamed), then the task whose own
//     diff holds a failing file when exactly one does (checked: red on its prefix, green on the one before), else a binary
//     search over the prefixes (base+T1, base+T1+T2, ...) with only the failing files. Unknown files: the same search
//     with full gate runs (bors). The culprit is dropped, the rest is packed again from the base head and gated once more
//     (K-1). A culprit that cannot be isolated leaves the base untouched. BM-2b: a full-gate search that lands on the
//     last task gates the tip again first (its red was one run): green there is a flake, no task is blamed.
//   * Done (BM-2b): the done record of a merge, solo or batch, is written by one function (writeDoneRecord); a resume
//     whose done step stops on a task names the way out (doneStopLines) and `--resume --skip <id>` passes it (skipDone).
//
//   * Cost (MB-1, BM-1 section 2): a task whose quick-gate pick is under MIN_SHARE of the test files merges solo, and
//     the plan's verdict weighs sum(share) x Q (quick gate, full pick) against COST_FACTOR x F (full run) from
//     test-runs.jsonl (pickShare, runTimes, batchCost, verdictLine, batchTrigger for the pulse).
//
//   * Auto batch (AUTO-BATCH, owner 10.12): merge.autoBatch N (0 = off, the default until RV-BM1/RV-BM2 land; the owner then sets 3). When more than N tasks are ready to
//     merge (mergeReady: received, a green gate on the tip, no open block), the pulse starts one run (autoBatchDecision,
//     once per set of tasks on one base head, under the lock file autoLock*) that plans, merges the BATCH verdict as one
//     batch and then the cost-SOLO tasks one by one in delivery order (parsePlan, autoSteps; cli/pulseCheck.mjs runs it).
//     A PARTIAL delivery that a later round has replaced names "receive it first" (partialReason), not PARTIAL.
//   * No clog (BATCH-CLOG-1, owner 22.12: five tasks hit the time limit and were started again at once): every batch run
//     and its end is kept in the auto batch's memory (batchRunTracker). A batch that did not land is not started again on
//     that base head; after a time limit or a stop no batch is, and the pulse names single merges (batchHold). The
//     estimate counts runs that hit the limit (runTimes, batchEstimate), one over the gate's limit is not started
//     (gateLimit, overTimeLimit), a late one is an ACTION (batchProgress), and `merge --batch-stop` ends one (stopBatch).
//
// Pure apart from the git and gate functions it is handed (git(args, { input, env }) -> { code, out, err }; the gate and
// the file runs are callbacks), so the tests drive it against temporary repos. The I/O (the queue, the lock, the copy
// the gate runs in, the fast-forward, done) is in cli/merge.mjs cmdMergeBatch.
// Used by: cli/merge.mjs, cli/merge/mergeChecks.mjs (standingDeferral). Tested in: lib/__tests__/batchMerge.test.ts,
//   lib/__tests__/gateWaiver.test.ts, lib/__tests__/batchClog.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const RH = require('./logic/reviewHold.js');

/** The defaults for config().mergeBatch. */
const DEFAULTS = Object.freeze({ maxSize: 5, minSize: 2, unionFiles: ['CHANGELOG.md'], maxRounds: 3, maxStale: 4 });
const MAX_SIZE_CAP = 6; // BM-1 section 2: the prefix search grows with log2 N; 6 is about 3 file runs

const short = (sha) => String(sha ?? '').slice(0, 12);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/** The batch setup from the configuration, with the defaults for missing or invalid values. Pure. */
function setupOf(cfg = {}) {
  const m = cfg && typeof cfg.mergeBatch === 'object' && cfg.mergeBatch ? cfg.mergeBatch : {};
  const union = Array.isArray(m.unionFiles) ? m.unionFiles.filter((f) => typeof f === 'string' && f.trim()) : null;
  return {
    maxSize: isInt(m.maxSize, 2, MAX_SIZE_CAP) ? m.maxSize : DEFAULTS.maxSize,
    minSize: isInt(m.minSize, 2, MAX_SIZE_CAP) ? m.minSize : DEFAULTS.minSize,
    unionFiles: union ?? [...DEFAULTS.unionFiles],
    maxRounds: isInt(m.maxRounds, 1, 5) ? m.maxRounds : DEFAULTS.maxRounds,
    maxStale: isInt(m.maxStale, 0, MAX_SIZE_CAP) ? m.maxStale : DEFAULTS.maxStale,
  };
}

/** The merge subject, as git writes it for `git merge <prefix><id>` into main/master (merge-track.mjs mergeMessage). */
const subjectFor = (branch, into = 'main') =>
  `Merge branch '${branch}'${['main', 'master'].includes(into) ? '' : ` into ${into}`}`;

/**
 * The whole merge message, as merge-track.mjs writes it (mergeSubject): the subject, plus the local "Refs: #n" trailer
 * for a task linked to a GitHub issue (GH-2, lib/issueLink.js withRefs; issues.refsTrailer false leaves it out). The
 * repo part comes from the stored link and the origin remote, never from issue text. Fail open to the bare subject.
 * @param {{ branch: string, issue?: object|null }} c the task's branch and its stored issue link
 */
function messageFor(c, { into = 'main', originRepo = null, config = {} } = {}) {
  // GITFLOW-2: git.commitStyle conventional gives "<type>(<area>): <title> (<id>)" for a task with a title; a squash
  // (c.squash, merge.strategy squash) gives the task's own subject and the Queue-Tip trailer. Plain merge: as before.
  const conventional = commitStyleOf(config) === 'conventional' && c?.id && c?.title;
  const subject = conventional
    ? conventionalSubject(c)
    : c?.squash
      ? squashSubject(c)
      : subjectFor(c.branch, into);
  let message = subject;
  if (c?.issue) {
    try {
      message = require('./issueLink.js').withRefs(subject, c.issue, { originRepo, config });
    } catch {
      message = subject;
    }
  }
  // GIT-SIGN-1: commits.trailers (e.g. Signed-off-by) on ravenseat's merge commit, after the Refs trailer.
  const out = require('./pushBatch.js').withTaskTrailer(require('./commitSign.js').withTrailers(message, config), c?.id);
  return c?.squash ? withTipTrailer(out, c.tip) : out;
}

// ---- GITFLOW-2: merge.strategy and git.commitStyle ------------------------------------------------------------------
// WHY: a repo with GitHub's "Require linear history" refuses the queue's two-parent merge commits, and many teams want
// one commit per task; a repo with commitlint, semantic-release or release-please refuses a subject that is not
// conventional. Both are opt-in; the defaults (merge, plain) keep every message and every parent exactly as before.
// A squash commit has one parent, so "is the track tip in the base" (git merge-base --is-ancestor) is no longer true;
// the commit carries "Queue-Tip: <the squashed tip>" beside Queue-Task, and squashedInto answers from that trailer.

/** The trailer that names the track tip a squash commit holds (the squash counterpart of the second parent). */
const TIP_TRAILER_KEY = 'Queue-Tip';
const SHA = /^[0-9a-f]{40,64}$/;
/** The conventional types this writes (commitlint's config-conventional type-enum holds all three). */
const CONVENTIONAL_TYPES = Object.freeze(['feat', 'fix', 'chore']);
/** The longest subject this writes (commitlint's default header-max-length is 100; 72 fits git's one-line views). */
const SUBJECT_MAX = 72;

/** merge.strategy: 'squash' only when set so; anything else (unset, a typo) is the default 'merge'. Pure. */
const mergeStrategyOf = (cfg) => (cfg?.merge?.strategy === 'squash' ? 'squash' : 'merge');
/** git.commitStyle: 'conventional' only when set so; anything else is the default 'plain'. Pure. */
const commitStyleOf = (cfg) => (cfg?.git?.commitStyle === 'conventional' ? 'conventional' : 'plain');

/**
 * A documentation-only path for the conventional type "chore": Markdown, reStructuredText or AsciiDoc anywhere, or
 * anything under a top-level docs/. Pure. Not lib/reviewItems.js isDocPath on purpose (cicd-RV77): that one asks "did
 * the task touch the docs the review asked for" (a README* or any docs/ folder, at any depth) and must not count a
 * notes.md beside the code; this one asks "is every changed file documentation", where a notes.md is. The difference
 * is pinned in mergeStrategy.test.ts.
 */
const isDocPath = (p) => {
  const n = norm(p);
  return /^docs\//i.test(n) || /\.(md|mdx|markdown|rst|adoc)$/i.test(n);
};

/**
 * The conventional type of a task: fix for a bug (task kind/type "bug", a title that starts with "fix", or a "Fixed:"
 * line in its changelog fragment), chore when every changed file is documentation, feat otherwise. Pure.
 * @param {{ title?: string, kind?: string, type?: string, files?: string[], fragment?: string|(() => string|null) }} c
 */
function conventionalType(c) {
  const frag = typeof c?.fragment === 'function' ? c.fragment() : c?.fragment;
  const bug = [c?.kind, c?.type].some((v) => String(v ?? '').toLowerCase() === 'bug');
  if (bug || /^\s*fix(e[sd])?\b/i.test(String(c?.title ?? '')) || /^\s*Fixed:/m.test(String(frag ?? ''))) return 'fix';
  const files = Array.isArray(c?.files) ? c.files.filter(Boolean) : [];
  if (files.length && files.every(isDocPath)) return 'chore';
  return 'feat';
}

/** The scope: the task's feature, else its domain, else its project, as lower-case words joined by "-"; '' when none. Pure. */
function conventionalArea(c) {
  for (const v of [c?.feature, c?.domain, c?.project]) {
    const s = String(v ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (s) return s.slice(0, 24).replace(/-+$/, '');
  }
  return '';
}

/**
 * The title as a commit subject: one line, no trailing full stop, a leading "Word" lower-cased, cut so
 * `head + title + tail` fits `max`. Pure. The case rule mirrors commitlint's sentence-case test (the first
 * space-separated word, its first letter upper and the rest lower): a first word that is one capital letter ("A", "I"),
 * a capital with no other capitals after it ("Add", "A,"), or a capital then lower case is lower-cased; an acronym
 * with more capitals ("API", "CI", "I/O") stays, since commitlint does not read it as sentence case.
 */
function subjectTitle(title, room) {
  let t = String(title ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.\s]+$/, '');
  const word = t.split(' ')[0];
  if (/^[A-Z][a-z]/.test(t) || (/^[A-Z]/.test(word) && word.slice(1) === word.slice(1).toLowerCase())) t = t[0].toLowerCase() + t.slice(1);
  if (t.length > room) t = t.slice(0, Math.max(room, 1)).replace(/[\s,;:.-]+$/, '');
  return t || 'update';
}

/**
 * GITFLOW-2: "<type>(<area>): <title> (<id>)", at most SUBJECT_MAX characters (the title is cut, the id is kept);
 * without an area "<type>: <title> (<id>)". Passes commitlint's config-conventional header rules. Pure.
 * @param {{ id: string, title: string, feature?: string, domain?: string, project?: string, files?: string[], fragment?: any }} c
 */
function conventionalSubject(c) {
  const area = conventionalArea(c);
  const head = `${conventionalType(c)}${area ? `(${area})` : ''}: `;
  const tail = c?.id ? ` (${c.id})` : '';
  return `${head}${subjectTitle(c?.title, SUBJECT_MAX - head.length - tail.length)}${tail}`;
}

/** The plain subject of a squash commit: "<title> (<id>)" (cut to SUBJECT_MAX), else "Squash branch '<branch>'". Pure. */
function squashSubject(c) {
  if (!c?.title) return `Squash branch '${c?.branch ?? ''}'`;
  const tail = c?.id ? ` (${c.id})` : '';
  const t = String(c.title).replace(/\s+/g, ' ').trim();
  const room = SUBJECT_MAX - tail.length;
  return `${t.length > room ? t.slice(0, room).trimEnd() : t}${tail}`;
}

/** The message with "Queue-Tip: <tip>" in its trailer block (added once; a tip that is no full sha adds nothing). Pure. */
function withTipTrailer(message, tip) {
  const text = String(message ?? '').replace(/\s+$/, '');
  if (!SHA.test(String(tip ?? ''))) return text;
  const line = `${TIP_TRAILER_KEY}: ${tip}`;
  const para = text.split(/\n\s*\n/);
  const last = para.length > 1 ? para[para.length - 1] : '';
  if (last.split('\n').includes(line)) return text;
  const isTrailers = last && last.split('\n').every((l) => /^[A-Za-z0-9-]+:[ \t]*\S/.test(l));
  return `${text}${isTrailers ? '\n' : '\n\n'}${line}`;
}

/** The Queue-Tip value of a full commit message's closing trailer block, or null. Pure. */
function squashTipOf(message) {
  const para = String(message ?? '').replace(/\s+$/, '').split(/\r?\n[ \t]*\r?\n/);
  if (para.length < 2) return null;
  for (const l of para[para.length - 1].split(/\r?\n/)) {
    const m = /^Queue-Tip:[ \t]*([0-9a-f]{40,64})[ \t]*$/i.exec(l.trim());
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/**
 * GITFLOW-2: does `ref`'s first-parent line hold a squash commit of `tip` (one parent, the Queue-Tip trailer = tip)?
 * Only with merge.strategy squash (the default never trusts a trailer for ancestry). `read(args)` runs git and gives
 * its stdout, or null on a failure (cli/context.mjs git). Fail closed: anything unreadable is false.
 */
function squashedInto(read, tip, ref, cfg) {
  let k = cfg;
  if (k === undefined) {
    try {
      k = require('./queueConfig.js').config();
    } catch {
      return false; // error-ignored: no config, no squash, the ancestry answer stands
    }
  }
  return squashCommitOf(read, tip, ref, k) != null;
}

/**
 * H5 (review 18.12): the squash commit of `tip` on `ref`'s first-parent line (one parent, Queue-Tip = tip), or null.
 * Only with merge.strategy squash (`cfg` as squashedInto: undefined reads the config). Fail closed.
 */
function squashCommitOf(read, tip, ref, cfg) {
  let k = cfg;
  if (k === undefined) {
    try {
      k = require('./queueConfig.js').config();
    } catch {
      return null; // error-ignored: no config, no squash
    }
  }
  if (mergeStrategyOf(k) !== 'squash' || !SHA.test(String(tip ?? '')) || !ref) return null;
  const out = read(['log', '--first-parent', '-n', '1', '--fixed-strings', `--grep=${TIP_TRAILER_KEY}: ${tip}`, '--format=%H%x00%P%x00%B', String(ref)]);
  if (squashTipAt(out) !== tip) return null;
  return String(out).split('\0')[0].trim();
}

/** Is `ancestor` in `ref`'s history: git's ancestry, or (merge.strategy squash) a squash commit of it. Fail closed. */
function containsVia(read, ancestor, ref, cfg) {
  return !!ancestor && !!ref && (read(['merge-base', '--is-ancestor', ancestor, ref]) !== null || squashedInto(read, ancestor, ref, cfg));
}

/**
 * The commit that brought `tip` into the branch `base` (cli/merge/lock.mjs mergeCommitFor): the first commit on base's
 * first-parent line that descends from the tip (a merge, by hand or a fast-forward: then base IS the tip), or, when git's
 * ancestry says no, the squash commit that holds the tip (H5, review 18.12: the raw tip was returned for a squash, so a
 * resumed squash merge recorded the unmerged tip as its merge commit). null when the tip is not in base.
 */
function mergeCommitOf(read, tip, base, cfg) {
  if (!tip || !base) return null;
  const ref = `refs/heads/${base}`;
  if (read(['merge-base', '--is-ancestor', tip, ref]) === null) return squashCommitOf(read, tip, ref, cfg);
  const list = read(['rev-list', '--first-parent', '--ancestry-path', '--reverse', `${tip}..${ref}`]);
  const first = String(list ?? '').split(/\r?\n/).filter(Boolean)[0];
  return first ?? tip;
}

/**
 * SYNC-BATCH-LOCK-1 / M13 (review 18.12): a manual `ravenseat sync` that changes the base waits for a running batch
 * before the merge lock and once more under it, then checks the checkout again UNDER the lock (`recheck`: HEAD on the
 * base, no git operation in progress, the git surface; it stops the process on a refusal). The first look ran before
 * the wait, so a branch switch or a rebase started meanwhile would otherwise get the fast-forward. A dry run does not
 * wait (it changes nothing). Returns the lock's release.
 * @param {{ dryRun: boolean, waitForBatch: () => void, takeLock: () => () => void, batchBusy: () => unknown, recheck: () => void }} o
 */
function lockOutsideBatch({ dryRun, waitForBatch, takeLock, batchBusy, recheck }) {
  if (!dryRun) waitForBatch();
  let release = takeLock();
  while (!dryRun && batchBusy()) {
    release();
    waitForBatch();
    release = takeLock();
  }
  recheck();
  return release;
}

/**
 * H5 (review 18.12): the merge commit a `merge --resume` works from: the commit the fast-forward retry just landed
 * (`landed`, the tested staged merge), else the recorded one while it is still in base and holds the tip, else the one
 * found (mergeCommitOf). `read` as in squashedInto. The recorded commit must be in base by git's own ancestry: a merge
 * or squash commit always is, while a squashed tip recorded by an older resume is not (so it is never kept).
 */
function resumeMergeCommit({ read, landed = null, recorded = null, tip, base, cfg }) {
  if (landed) return landed;
  const ref = `refs/heads/${base}`;
  if (recorded && read(['merge-base', '--is-ancestor', recorded, ref]) !== null && containsVia(read, tip, recorded, cfg)) return recorded;
  return mergeCommitOf(read, tip, base, cfg);
}

/** The tip of one `%H%x00%P%x00%B` record when the commit has exactly one parent and carries Queue-Tip, else null. Pure. */
function squashTipAt(out) {
  const [sha, parents, body] = String(out ?? '').split('\0');
  if (!SHA.test(String(sha ?? '').trim())) return null;
  if (String(parents ?? '').trim().split(/\s+/).filter(Boolean).length !== 1) return null;
  return squashTipOf(body);
}

/** GITFLOW-2: the tip the commit `sha` squashed (one parent, Queue-Tip), or null. `read` as in squashedInto. */
function squashCommitTip(read, sha) {
  if (!sha) return null;
  return squashTipAt(read(['log', '-1', '--format=%H%x00%P%x00%B', String(sha)]));
}

/**
 * H2 (review 17.12 21:38): is the commit `sha` exactly the merge of the checked `tip`? A merge commit: its second parent
 * is the tip. A squash commit (GITFLOW-2): no second parent, one parent and Queue-Tip = the tip. The staged merge and
 * its fast-forward retry asked only for the second parent, so every squash stopped there. `read` as in squashedInto.
 * Fail closed: anything unreadable is false.
 * M12 (review 18.12): the squash form counts only with merge.strategy squash (`cfg`, the queue config; undefined reads
 * it, as squashedInto does). Under the default strategy a one-parent commit with a Queue-Tip trailer is not the tip's
 * merge: done's ancestry check (containsCommit) would refuse it after the base had moved there.
 */
function mergeOfTip(read, sha, tip, cfg) {
  if (!sha || !SHA.test(String(tip ?? ''))) return false;
  const second = read(['rev-parse', '-q', '--verify', `${sha}^2`]);
  if (second) return second === tip;
  let k = cfg;
  if (k === undefined) {
    try {
      k = require('./queueConfig.js').config();
    } catch {
      return false; // error-ignored: no config, no squash, so a one-parent commit is not the merge
    }
  }
  if (mergeStrategyOf(k) !== 'squash') return false;
  return squashCommitTip(read, sha) === tip;
}

/**
 * GATE-STATE-1 (LOG-9): receive's deferral of the quick gate on exactly this tip that still stands, read in store order
 * (the store is append-only, so a later entry is a newer decision). DEFER-MERGE-1 matches the deferral: ravenseat's own
 * entry (writer orchestrator, kind 'deferred', ran false), this task, this tip, the same gate setup hash and command
 * list. It stands only when no trusted quick/full run on the tip under the same setup and commands came after it: a
 * newer run (a time-out, a red, a green) is the newer decision, so an old deferral never cancels the run merge owes
 * after a newer time-out. An open gate-red block voids it. Security review M1 and B2: never read from gate_check in
 * queue.json (a file a track can write). Solo (cli/merge/mergeChecks.mjs mergeDeferred) and batch merge (receiveWaived)
 * both read it here. Pure.
 * @param {object} o the task
 * @param {string|null} tip its branch tip
 * @param {object[]} entries the evidence store's entries, in store order
 * @param {{ commands: string[], setupHash: string }} q the track's quick commands and the current setup hash
 * @returns {object|null} the deferral entry, or null
 */
function standingDeferral(o, tip, entries, q = {}) {
  return standingReceiveEntry(o, tip, entries, q, 'deferred', 'deferred');
}

/** GATE-WAIT-1: the kind of receive's store entry for a gate whose wait for a slot gave up (receiveChecks.mjs recordWaitGaveUp). */
const WAIT_GAVE_UP_KIND = 'wait-gave-up';

/**
 * GATE-WAIT-1: receive's entry for a quick gate on exactly this tip whose wait for a gate queue slot or the evidence lock
 * gave up (cli/merge/receiveChecks.mjs waitGaveUp, recordWaitGaveUp: kind 'wait-gave-up', state 'timeout', ran false),
 * that still stands: the same match and the same "a newer trusted run decides" rule as standingDeferral. Pure.
 * @returns {object|null} the entry, or null
 */
function standingWaitGaveUp(o, tip, entries, q = {}) {
  return standingReceiveEntry(o, tip, entries, q, WAIT_GAVE_UP_KIND, 'timeout');
}

/**
 * The newest receive entry of `kind` (state `state`, ok null, ran false, writer orchestrator) for this task, tip, setup
 * hash and command list, while no trusted quick/full run on the tip came after it and no gate-red block is open. Pure.
 */
function standingReceiveEntry(o, tip, entries, { commands = [], changed = null, setupHash = null } = {}, kind, state) {
  if (!tip || !o?.id) return null;
  if ((o.blocks ?? []).some((b) => b && b.code === 'gate-red' && !b.to)) return null;
  const GE = require('./gateEvidence.js');
  const list = Array.isArray(entries) ? entries : [];
  // Receive records the command names; the query may hold { cmd, paths } rows (GATE-PATHS-WIRE-1), matched by name.
  const want = require('./gateClass.js').commandsOf(commands).join('\n');
  let at = -1;
  list.forEach((e, i) => {
    if (
      e && e.kind === kind && e.writer === GE.WRITER && e.state === state && e.ok === null && e.ran === false &&
      e.sha === tip && e.task === o.id && e.gate_setup === setupHash && Array.isArray(e.commands) && e.commands.join('\n') === want
    )
      at = i;
  });
  if (at < 0) return null;
  // GATE-STATE-1 review L2: "newer" is any trusted run AFTER the entry in store order, asked of the entries after it, so
  // the rule never rests on GE.latest handing back the same object reference (lastIndexOf did).
  const newer = GE.latest(list.slice(at + 1), { sha: tip, kinds: ['quick', 'full'], commands, changed, setupHash, legacy: false });
  return newer ? null : list[at];
}

/**
 * RV-BM2: a receive gate that was neither green nor red (RCV-1, cli/merge/receiveChecks.mjs) on exactly this tip:
 * 'deferred' (a wide gate deferred to the batch gate) or 'timeout' (stopped at its time budget with no failing test).
 * Receive tells the owner "BATCH GATE DECIDES" (cli/merge/receiveRecord.mjs), so such a task joins a batch, and the
 * batch's full gate on the chain is its verdict. GATE-STATE-1 (B2): read only from ravenseat's evidence store, as solo
 * merge does: the newest trusted quick/full entry on the tip (`known`, the same query as mergeChecks mergeGateKnown)
 * decides when it is green (null here) or red for another reason than the time budget (null); a deferral counts only
 * while it is newer than that entry (standingDeferral), else a time-out-only entry is 'timeout'. GATE-WAIT-1: a wait for a
 * slot that gave up is 'timeout' too, through receive's own store entry for it (standingWaitGaveUp), never through
 * gate_check in queue.json. Pure.
 * @param {object} o the task
 * @param {string|null} tip its branch tip
 * @param {object[]} entries the evidence store's entries
 * @param {{ commands: string[], setupHash: string }} q the track's quick commands and the current setup hash
 * @returns {'deferred'|'timeout'|null}
 */
function receiveWaived(o, tip, entries, { commands = [], changed = null, setupHash = null } = {}) {
  if (!tip) return null;
  const GE = require('./gateEvidence.js');
  const q = { commands, changed, setupHash };
  const known = GE.latest(entries ?? [], { sha: tip, kinds: ['quick', 'full'], commands, changed, setupHash, legacy: false });
  if (known?.ok === true) return null;
  if (known && !require('./baseHealth.js').timeoutOnly({ entry: known }).only && standingDeferral(o, tip, entries, q)?.supersedes !== known.id) return null;
  if (standingDeferral(o, tip, entries, q)) return 'deferred';
  if (known) return 'timeout';
  return standingWaitGaveUp(o, tip, entries, q) ? 'timeout' : null;
}

/**
 * KS-S7-REST-1 (GATE-STATE-1 review L1): receive's closing line for a quick gate that is neither green nor red (state
 * timeout or deferred), or null for any other gate. `joinsBatch` is receiveWaived on the evidence store for the task as
 * receive recorded it: only then does a batch take the task, and the line says BATCH GATE DECIDES. Without it (an open
 * gate-red block, or a waiver receive could not write to the store) batch merge sends the task solo, and the line says
 * so instead of promising a batch. Pure.
 * @param {{ id: string, status?: string, joinsBatch: boolean, soloWhy?: string|null, autoBatch?: number, cli?: string }} p
 * @returns {string|null}
 */
function receiveGateLine({ id, status, joinsBatch, soloWhy = null, autoBatch = 0, cli = 'ravenseat' }) {
  if (status !== 'timeout' && status !== 'deferred') return null;
  const what = status === 'timeout' ? 'stopped at its time budget with no failing test' : 'was deferred (wide)';
  const head = `${id}'s quick gate ${what} at receive, so it is neither green nor red here.`;
  if (!joinsBatch)
    return (
      `MERGE GATE DECIDES: ${head} ${id} merges solo, not in a batch (${soloWhy || 'no waiver in the evidence store'}): ` +
      `${cli} merge ${id} runs its quick gates on the tip, and that run is the verdict.`
    );
  return (
    `BATCH GATE DECIDES: ${head} The batch gate decides: ${cli} merge runs the quick gates once on the ` +
    'tip (merge --batch once for the whole batch), and that run is the verdict.' +
    // REVIEW-PILE 11.12: with merge.autoBatch 0 no batch comes by itself, and AUTO-3b waited 19 h for one.
    (Number(autoBatch) > 0
      ? ''
      : ` merge.autoBatch is off, so no batch starts by itself: run ${cli} merge ${id} when the review is done (pulse-check lists it as IDLE until then).`)
  );
}

/**
 * The auto batch's count only (mergeReady): receive's gate record in queue.json said 'deferred' or 'timeout' on exactly
 * this tip. Not a merge decision: the batch's facts read the evidence store (tipGate, receiveWaived), and solo merge
 * reads it too. Pure. GATE-STATE-1 security review L1 (kept on purpose): a track can write gate_check, so a forged record
 * can raise this count by one; the batch it nominates still reads the store per task (tipGate), so such a task goes
 * solo with its own gate, and nothing merges on the count.
 */
function recordWaived(o, tip) {
  const rc = o?.gate_check;
  if (!rc || typeof rc !== 'object' || !tip || rc.tip !== tip || rc.ok !== null) return false;
  return rc.state === 'deferred' || rc.state === 'timeout';
}

/**
 * The quick-gate fact of a task's tip from the trusted evidence entries (cli/merge.mjs batchFacts): 'green' (the newest
 * trusted entry under the current setup is green), receiveWaived's 'deferred'/'timeout', 'red' (proven red), 'stale'
 * (HF-1, BM-AUDIT-3 part 2: no entry under the current setup, and the newest orchestrator entry on exactly this tip
 * under an older setup hash is green: the batch's full gate is its verdict, as for receiveWaived) or 'missing'. Before,
 * a gates.full change voided every quick entry and such a task needed a serial receive gate first. Pure.
 * @param {object} o the task
 * @param {string|null} tip its branch tip
 * @param {object[]} entries the evidence store's entries
 * GATE-PATHS-WIRE-1 (review 18.12 H3): `commands` may hold { cmd, paths } rows and `changed` the track's changed files
 * (cli/merge/evidence.mjs trackEvidenceQuery, as receive asks), so a row a --quick run skipped for its paths counts as
 * covered when the track touched none of them, and the task's green evidence is 'green', not 'missing'.
 * @param {{ commands: unknown[], changed?: string[]|null, setupHash: string }} q the quick commands and the current setup hash
 * @returns {'green'|'red'|'missing'|'deferred'|'timeout'|'stale'}
 */
function tipGate(o, tip, entries, { commands, changed = null, setupHash }) {
  const GE = require('./gateEvidence.js');
  const kinds = ['quick', 'full'];
  const known = GE.latest(entries, { sha: tip, kinds, commands, changed, setupHash, legacy: false });
  if (known?.ok === true) return 'green';
  const waived = receiveWaived(o, tip, entries, { commands, changed, setupHash });
  if (waived) return waived;
  if (known) return 'red';
  // Any orchestrator entry on the tip that ran gate commands, whatever setup it ran under. Not "every command of today's
  // list": a command added to gates.quick since (the 12.12 case) is exactly what made the old evidence untrusted, and the
  // batch gate runs it on the whole chain anyway.
  const older = GE.latest(entries, { sha: tip, kinds, commands: [], setupHash: null, legacy: false });
  if (!older || !(Array.isArray(older.gates) && older.gates.length)) return 'missing';
  return older.ok === true ? 'stale' : 'red';
}

/**
 * HF-1: the cap on 'stale' tasks (tipGate) in one batch: null while fewer than `max` are taken, else the SOLO reason.
 * Each one adds an untested tip to the batch gate, so a red batch has more to search. Pure.
 */
function staleCap(gate, taken, max = DEFAULTS.maxStale) {
  if (gate !== 'stale' || taken < max) return null;
  return `the batch already has ${max} tasks with green evidence under an older gate setup (mergeBatch.maxStale); receive it first or merge it in the next batch`;
}

/**
 * DELIVERY-STATE-1: the reason a task delivered with `ravenseat deliver` and never received stays out of a batch, or
 * null. One text for eligibility and mergeReady (the same stop as the solo merge's receiveFirstStop). Pure.
 */
function awaitingReceiveReason(o) {
  return require('./logic/pick.js').awaitingReceive(o) ? `delivered but not received yet (ravenseat receive ${o.id} first)` : null;
}

/**
 * The batch plan's guard stop (f.guardStop) from lib/mergeGuard.js assessGuard's result, or null. SAFETY-ALWAYS-ON-1
 * and BM-RV12-RED-1: the plan stops on the guard's violations AND on the protected paths SEC-EASE-2 eased to a warning
 * (guard.eased), so a task that changes a protected path it does not own merges solo, where merge-track.mjs shows the
 * warning (or the stop) for that task alone. Test-folder warnings (warnOnly) stay in the batch. At most three paths. Pure.
 * @param {{ stop?: boolean, violations?: { path: string }[], eased?: string[] }|null|undefined} guard
 * @returns {string|null}
 */
function guardStopText(guard) {
  if (!guard) return null;
  const paths = guard.stop ? (guard.violations ?? []).map((v) => v.path) : (guard.eased ?? []);
  return paths.length ? paths.slice(0, 3).join(', ') : null;
}

/**
 * Whether a task may go in a batch, from the facts the CLI gathered. The first reason that holds wins; each one names
 * why the task merges solo instead. Pure.
 * @param {object} o the task
 * @param {{ tip?: string|null, ahead?: number, gate?: 'green'|'red'|'missing'|'off'|'deferred'|'timeout', done?: 'green'|'red'|'missing'|'off',
 *   guardStop?: string|null, foreign?: string[], migration?: string|null, mergeHooks?: boolean, wiringOpen?: number,
 *   wiringBatch?: object[]|null, wiringWhy?: string|null,
 *   reviewStop?: string|null, ownerWaits?: string[], focus?: number, noTest?: boolean, catalogStop?: boolean,
 *   shareStop?: string|null, pick?: number|null, identityStop?: string|null, hotspots?: string[],
 *   ownerRowsStop?: string|null }} f  (pick: the share of the test files receive's quick gate picked, MB-1)
 *   RV-BM1, the solo merge's own guards: identityStop (lib/gitIdentity.js readIdentity, merge-track.mjs), hotspots
 *   (lib/hotspots.js unagreed, merge-track.mjs), ownerRowsStop (lib/ownerLog.js check, cli/merge/evidence.mjs
 *   stopOnOwnerRows) and shareStop (lib/queueShare.js denyReason, cli/merge/mergeChecks.mjs); the custom helper paths
 *   are in the guard's protected paths (guardStop). A task one of them stops merges solo, where the same check stops it.
 * @returns {{ ok: boolean, reason: string|null }}
 */
function eligibility(o, f = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!o || o.status !== 'review') return no(`status ${o?.status ?? 'unknown'}, not review`);
  if (RH.mergeHeld(o)) return no(`${RH.holdText(o)} (ravenseat continue ${o.id} first)`);
  // PARK-REENTRY-1: back from a park with a conflict with the base (lib/parkReentry.js): its conflict round first, then solo.
  const reentry = require('./parkReentry.js').batchReason(o, { into: f.into ?? 'the base' });
  if (reentry) return no(reentry);
  // DELIVERY-STATE-1: a gate that is off, green or stale on the tip does not stand in for the receive.
  const unreceived = awaitingReceiveReason(o);
  if (unreceived) return no(unreceived);
  if (o.class === 'D+') return no('class D+ always merges solo');
  if (f.identityStop) return no(f.identityStop);
  if (!f.tip) return no('its branch does not exist');
  if (!(f.ahead > 0)) return no('its branch has no commits ahead of the base');
  const partial = partialReason(o, f);
  if (partial) return no(partial);
  if (o.secret_found) return no('receive found a possible secret');
  if (f.blockCode) return no(`an open block (${f.blockCode})`);
  if (o.migr_block || f.migration) return no(`a migration (${f.migration ?? o.migr_block}) merges solo`);
  if (f.mergeHooks) return no('merge.hooks are set up: each merge runs its hooks, so it merges solo');
  if (f.ownerWaits?.length) return no(`held by owner question(s) ${f.ownerWaits.join(', ')}`);
  if (f.gate === 'red') return no('the quick gates were red on its tip');
  if (f.gate === 'missing') return no('no green gate on its tip (receive it first)');
  // RV-BM2: 'deferred' and 'timeout' (receiveWaived) go on: receive said the batch gate decides, and it does. HF-1: so
  // does 'stale' (tipGate: green on exactly this tip under an older setup hash), capped per batch by staleCap.
  if (f.done === 'red') return no('the done command was red on its tip');
  if (f.done === 'missing') return no('the done command has not run green on its tip');
  if (f.guardStop) return no(f.guardEased ? `the merge guard warns on a protected path, so it merges solo: ${f.guardStop}` : `the merge guard stops its own diff: ${f.guardStop}`);
  if (f.foreign?.length) return no(`it changes file(s) another active task owns: ${f.foreign.slice(0, 3).join(', ')}`);
  if (f.hotspots?.length) return no(`it changes hotspot(s) not agreed in its hotspot_patch: ${f.hotspots.slice(0, 3).join(', ')}`);
  if (f.shareStop) return no(f.shareStop);
  if (f.ownerRowsStop) return no(f.ownerRowsStop);
  // WIRE-BATCH-1: open items that are all exact text (wiringApply.js batchWiring, f.wiringBatch) go in: packFrom applies
  // them on the batch's merge tree before the gate. Any other open item (free text, a guard change) keeps the task solo.
  if (f.wiringOpen > 0 && !(f.wiringBatch?.length > 0))
    return no(`${f.wiringOpen} open wiring item(s) (done waits for them)${f.wiringWhy ? `: ${f.wiringWhy}` : ''}`);
  if (f.reviewStop) return no(f.reviewStop);
  if (f.focus > 0) return no(`${f.focus} focus marker(s) in its diff`);
  if (f.noTest) return no('a fix without a proven red test');
  if (f.catalogStop) return no('a catalog stop rule');
  // HF-4 (BM-AUDIT-3 part 3): a light task (pick under MIN_SHARE) is no longer refused here. It rides along in a chain
  // that heavier tasks pay for; batchCost on the whole chain still says SOLO when the chain as a whole does not pay.
  return { ok: true, reason: null };
}

/**
 * `git merge-tree --write-tree --no-messages -z` output: the tree, then one entry per conflicting stage
 * ("<mode> <oid> <stage>\t<path>"). Pure.
 * @returns {{ tree: string|null, stages: { mode: string, oid: string, stage: number, path: string }[], files: string[] }}
 */
function parseMergeTree(out) {
  const parts = String(out ?? '').split('\0');
  const tree = /^[0-9a-f]{40,64}$/.test((parts[0] ?? '').trim()) ? parts[0].trim() : null;
  const stages = [];
  for (const p of parts.slice(1)) {
    if (!p) break;
    const m = /^(\d{6}) ([0-9a-f]{40,64}) (\d)\t([\s\S]+)$/.exec(p);
    if (m) stages.push({ mode: m[1], oid: m[2], stage: Number(m[3]), path: m[4] });
  }
  return { tree, stages, files: [...new Set(stages.map((s) => s.path))] };
}

const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
/** A path counts as append-only when it is listed, or its file name is listed without a folder. Pure. */
function isUnionFile(p, unionFiles = DEFAULTS.unionFiles) {
  const n = norm(p);
  return (unionFiles ?? []).some((u) => {
    const x = norm(u);
    return x.includes('/') ? n === x : n.split('/').pop() === x;
  });
}

/** A temporary index file, removed afterwards. */
function withTempIndex(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-batch-'));
  try {
    return fn(path.join(dir, 'index'));
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // error-ignored: a temp file the OS clears
    }
  }
}

/**
 * The merge of `tip` onto `head` as a tree, without a working tree: clean, or with every conflict in an append-only
 * file resolved as the union of both sides (git merge-file --union). Any other conflict: { conflict: files }.
 */
function mergeTree(git, head, tip, unionFiles) {
  const r = git(['merge-tree', '--write-tree', '--no-messages', '-z', head, tip]);
  const parsed = parseMergeTree(r.out);
  if (r.code === 0 && parsed.tree) return { tree: parsed.tree, union: [] };
  if (r.code !== 1 || !parsed.tree) return { error: (r.err || r.out || `git merge-tree exit ${r.code}`).trim().split('\n')[0] };
  const hard = parsed.files.filter((f) => !isUnionFile(f, unionFiles));
  if (hard.length) return { conflict: parsed.files };
  const resolved = [];
  for (const file of parsed.files) {
    const at = (n) => parsed.stages.find((s) => s.path === file && s.stage === n) ?? null;
    const ours = at(2);
    const theirs = at(3);
    // A delete on one side is not an append: it waits like any other conflict.
    if (!ours || !theirs) return { conflict: parsed.files };
    const baseOid = at(1)?.oid ?? git(['hash-object', '-w', '--stdin'], { input: '' }).out.trim();
    const m = git(['merge-file', '--union', '--object-id', ours.oid, baseOid, theirs.oid]);
    const blob = m.out.trim();
    if (m.code !== 0 || !/^[0-9a-f]{40,64}$/.test(blob)) return { conflict: parsed.files };
    resolved.push({ file, mode: ours.mode, blob });
  }
  const tree = withTempIndex((index) => {
    const env = { GIT_INDEX_FILE: index };
    if (git(['read-tree', parsed.tree], { env }).code !== 0) return null;
    for (const x of resolved) {
      if (git(['update-index', '--add', '--cacheinfo', `${x.mode},${x.blob},${x.file}`], { env }).code !== 0) return null;
    }
    const w = git(['write-tree'], { env });
    return w.code === 0 ? w.out.trim() : null;
  });
  return tree ? { tree, union: resolved.map((x) => x.file) } : { error: 'the union tree could not be written' };
}

/**
 * Packs the candidates onto `base` in order: each merge on top of the chain so far, as a merge commit. A task that
 * conflicts (outside the append-only files) or comes after the cap waits for the next batch.
 * @param {{ git: Function, base: string, candidates: { id: string, branch: string, tip: string }[], maxSize?: number,
 *   unionFiles?: string[], message?: (c) => string }} x
 * @returns {{ head: string, chain: { id: string, branch: string, tip: string, commit: string, union: string[] }[],
 *   waiting: { id: string, reason: string, files?: string[] }[] }}
 */
function pack(x) {
  const first = packFrom(x);
  const list = x.candidates ?? [];
  const maxSize = x.maxSize ?? DEFAULTS.maxSize;
  // HF-4 (BM-AUDIT-3 part 4): when the oldest's chain is short because the oldest conflicts with the rest, try the next
  // start points (at most PACK_STARTS) and keep the longest chain; the oldest start wins a tie. A task that conflicts
  // with the base itself can never start a chain, so it is never tried as a start.
  if (first.chain.length >= Math.min(maxSize, list.length)) return first;
  let best = first;
  const baseConflict = new Set(first.waiting.filter((w) => w.base).map((w) => w.id));
  for (let i = 1; i < Math.min(list.length, PACK_STARTS); i++) {
    if (baseConflict.has(list[i].id)) continue;
    const order = [list[i], ...list.filter((_, j) => j !== i)];
    const r = packFrom({ ...x, candidates: order });
    if (r.chain.length > best.chain.length) best = r;
    if (best.chain.length >= Math.min(maxSize, list.length)) break;
  }
  return best;
}
/** HF-4: how many start points pack() tries at most (each is one trial merge per candidate). */
const PACK_STARTS = 6;

function packFrom({ git, base, candidates, maxSize = DEFAULTS.maxSize, unionFiles = DEFAULTS.unionFiles, into = 'main', message, strategy = 'merge' }) {
  // GITFLOW-2: merge.strategy squash writes each task as one commit with one parent (the chain) and the Queue-Tip
  // trailer; the default keeps the two-parent merge commit.
  const squash = strategy === 'squash';
  let head = base;
  const chain = [];
  const waiting = [];
  for (const c of candidates ?? []) {
    if (chain.length >= maxSize) {
      waiting.push({ id: c.id, reason: `the batch is full (${maxSize})` });
      continue;
    }
    const m = mergeTree(git, head, c.tip, unionFiles);
    if (m.conflict) {
      // HF-4 (BM-AUDIT-3 part 5): a conflict with the base itself is not a "next batch" case: it needs a conflict round.
      const onBase = head === base ? m : mergeTree(git, base, c.tip, unionFiles);
      if (onBase.conflict) {
        waiting.push({ id: c.id, reason: `CONFLICT MAIN: it conflicts with ${into} itself in ${onBase.conflict.slice(0, 3).join(', ')} (a conflict round first, no batch can take it)`, files: onBase.conflict, base: true });
        continue;
      }
      waiting.push({ id: c.id, reason: `a conflict with the batch so far in ${m.conflict.slice(0, 3).join(', ')}`, files: m.conflict });
      continue;
    }
    if (m.error) {
      waiting.push({ id: c.id, reason: `the trial merge failed: ${m.error}` });
      continue;
    }
    // GITFLOW-2: the changelog fragment and the files feed a conventional subject's type; read only when asked.
    const mc = { ...c, fragment: () => fragmentText(git, c.tip, c.id), ...(squash ? { squash: true } : {}) };
    const subject = message ? message(mc) : squash ? messageFor(mc, { into }) : subjectFor(c.branch, into);
    // P1-4 (review 13.12): the task's own changelog fragment folded into CHANGELOG.md in its merge commit, as the solo merge does.
    const f = foldFragment(git, { tree: m.tree, tip: c.tip, id: c.id });
    // WIRE-BATCH-1: the task's exact-text wiring made on its merge tree, so the batch gate tests it and the merge commit
    // holds it. A refusal (an anchor missing or twice, a secret) keeps the task out: it merges solo.
    const w = c.wiring?.length ? wireTree(git, { tree: f.tree ?? m.tree, items: c.wiring }) : null;
    if (w?.error) {
      waiting.push({ id: c.id, reason: `its wiring could not be applied on the batch (${w.error}); merge it solo`, wiring: true });
      continue;
    }
    const parents = squash ? ['-p', head] : ['-p', head, '-p', c.tip];
    const text = squash ? withTipTrailer(subject, c.tip) : subject;
    const r = git(['commit-tree', w?.tree ?? f.tree ?? m.tree, ...parents, '-F', '-'], { input: `${text}\n` });
    const commit = r.out.trim();
    if (r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(commit)) {
      waiting.push({ id: c.id, reason: `the merge commit could not be written: ${(r.err || '').trim().split('\n')[0]}` });
      continue;
    }
    chain.push({ ...c, commit, union: m.union, ...(f.line ? { changelog: f.line } : {}), ...(w ? { wired: w.applied, wiredFiles: w.files } : {}) });
    head = commit;
  }
  return { head, chain, waiting };
}

/**
 * P1-4 (review 13.12, CHANGELOG-FRAG-1 for merge --batch): the merged `tree` with this task's own fragment
 * (changelog.d/<id>.md, lib/changelogFrag.js) folded into CHANGELOG.md under `## Unreleased` and the fragment removed,
 * the rules of merge-track.mjs foldChangelog: only the fragment named after this task, read from the received `tip`
 * (never a working tree), only as a regular file (a symlink, mode 120000, is refused), and only while the merged tree
 * still holds it (a merge whose base already folded and removed it never folds it twice). A fragment in another form,
 * or a CHANGELOG.md that is no regular file, leaves the tree as it is with a NOT FOLDED line.
 * @returns {{ tree: string|null, line: string|null }} tree null: unchanged
 */
/** GITFLOW-2: the text of the task's changelog fragment at `tip` (changelog.d/<id>.md), or null. */
function fragmentText(git, tip, id) {
  if (!id || !tip) return null;
  const r = git(['show', `${tip}:changelog.d/${id}.md`]);
  return r?.code === 0 ? String(r.out ?? '') : null;
}

function foldFragment(git, { tree, tip, id }) {
  const CF = require('./changelogFrag.js');
  const none = { tree: null, line: null };
  const f = `${CF.FOLDER}/${id}.md`;
  if (!id || !CF.isFragment(f)) return none;
  const entryAt = (ref, p) => {
    const r = git(['ls-tree', '-z', ref, '--', p]);
    if (r.code !== 0) return null;
    const row = String(r.out ?? '').split('\0').find((l) => l.endsWith(`\t${p}`));
    if (!row) return null;
    const [mode, type, oid] = row.slice(0, row.indexOf('\t')).split(' ');
    return { mode, type, oid };
  };
  const regular = (e) => e.type === 'blob' && (e.mode === '100644' || e.mode === '100755');
  const atTip = entryAt(tip, f);
  if (!atTip || !entryAt(tree, f)) return none;
  const no = (why) => ({ tree: null, line: `CHANGELOG NOT FOLDED ${id}: ${why}. The fragment stays in ${CF.FOLDER}/.` });
  if (!regular(atTip)) return no(`${f}: mode ${atTip.mode}${atTip.mode === '120000' ? ' (a symlink)' : ''}, not a regular file`);
  const shown = git(['cat-file', 'blob', atTip.oid]);
  if (shown.code !== 0) return no(`${f}: not readable at ${short(tip)}`);
  const p = CF.parseFragment(shown.out);
  if (p.errors.length) return no(`${f}: ${p.errors.slice(0, 3).join('; ')}`);
  // CHANGELOG-FRAG-2: task ids stripped; a fragment that looks internal stays for the release step.
  const cur = CF.curate(p.entries);
  if (cur.internal.length) return { tree: null, line: CF.flaggedLine(f, cur.internal) };
  p.entries = cur.entries;
  const log = entryAt(tree, CF.FILE);
  if (log && !regular(log)) return no(`${CF.FILE} is not a regular file`);
  const before = log ? git(['cat-file', 'blob', log.oid]) : { code: 0, out: '# Changelog\n' };
  if (before.code !== 0) return no(`${CF.FILE} could not be read`);
  const blob = git(['hash-object', '-w', '--stdin'], { input: CF.fold(before.out, p.entries) }).out.trim();
  if (!/^[0-9a-f]{40,64}$/.test(blob)) return no('the folded CHANGELOG.md could not be written');
  const out = withTempIndex((index) => {
    const env = { GIT_INDEX_FILE: index };
    if (git(['read-tree', tree], { env }).code !== 0) return null;
    if (git(['update-index', '--add', '--cacheinfo', `${log?.mode ?? '100644'},${blob},${CF.FILE}`], { env }).code !== 0) return null;
    if (git(['update-index', '--force-remove', '--', f], { env }).code !== 0) return null;
    const w = git(['write-tree'], { env });
    return w.code === 0 ? w.out.trim() : null;
  });
  if (!out) return no('the folded tree could not be written');
  return { tree: out, line: `CHANGELOG FOLDED ${id}: ${p.entries.length} line(s) from ${f} into ${CF.FILE} under ${CF.OPEN}; the fragment removed.` };
}

/**
 * WIRE-BATCH-1: a candidate's exact-text wiring items ({ id, file, full }, wiringApply.js batchWiring) made on `tree`
 * (wiringApply.js applyToTree: the --apply rules and its secret check).
 * @returns {{ tree: string, applied: string[], files: string[] } | { error: string }}
 */
function wireTree(git, { tree, items }) {
  const WA = require('./wiringApply.js');
  const { redact } = require('./askBundle.js');
  return WA.applyToTree(git, { tree, items, hits: (text) => redact(text).count, withTempIndex });
}

/** The commit after the first k merges of the chain (0 = the base). Pure. */
const prefixAt = (base, chain, k) => (k <= 0 ? base : chain[k - 1].commit);

/**
 * The first k in (lo, hi] where red(k) holds, given red(hi) and not red(lo): a binary search. Pure apart from red().
 * red(k) is three-way: true (red), false (green) or null (no verdict: the run did not complete). A null ends the search
 * without an answer (notRun), so a run that did not complete is never read as red or as green.
 * @returns {{ k: number|null, runs: number, notRun?: boolean }}
 */
function firstRed(lo, hi, red) {
  let runs = 0;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    runs++;
    const r = red(mid);
    if (r == null) return { k: null, runs, notRun: true };
    if (r) hi = mid;
    else lo = mid;
  }
  return { k: hi, runs };
}

/** The tasks whose own diff holds one of the failing files. Pure. */
function mapFailing(failing, chain, filesOf) {
  const want = new Set((failing ?? []).map(norm));
  if (!want.size) return [];
  return chain.filter((c) => (filesOf(c) ?? []).some((f) => want.has(norm(f)))).map((c) => c.id);
}

/**
 * The red lines of a gates.mjs --full run: "Red test files (N): a, b." and "Run only them: <cmd> ; <cmd>". Pure.
 * RV-BM2: only the gate's OWN summary counts. gates.mjs writes it as the last "Red test files" line of a red full run
 * (the count form, or "Red test files: unknown ..." when the output did not account for every failure), after every
 * command's output; so only the LAST line that starts with "Red test files" is read, and only in the count form. An
 * earlier such line (a test's own stdout, which the log holds) is never read as the gate's verdict.
 * @returns {{ files: string[], complete: boolean, commands: string[] }}
 */
function parseRed(out) {
  const lines = String(out ?? '').split(/\r?\n/).filter((l) => l.startsWith('Red test files'));
  const last = lines.length ? lines[lines.length - 1].trimEnd() : '';
  const f = /^Red test files \((\d+)\): (.*?)\.(?: Run only them: (.*))?$/.exec(last);
  if (!f) return { files: [], complete: false, commands: [] };
  const more = /\(\+\d+ more\)$/.test(f[2]);
  const files = f[2].replace(/ \(\+\d+ more\)$/, '').split(', ').map((s) => s.trim()).filter(Boolean);
  const commands = (f[3] ?? '').split(' ; ').map((s) => s.trim()).filter(Boolean);
  return { files, complete: !more && files.length === Number(f[1]), commands };
}

/**
 * gates.mjs exit codes that are no verdict, neither green nor red (RV-BM2): 2 a usage stop (r1), 3 not completed (a wait for a slot or the
 * evidence lock gave up, a hold was lost), 4 NOT RUN, 7 the disk under loadGuard.minFreeDiskGb (the run never started).
 */
const NO_VERDICT_EXITS = Object.freeze({
  2: 'a usage stop, the run did not start',
  3: 'not completed',
  4: 'not run',
  7: 'the disk is under the free-disk floor, the run did not start',
});
/**
 * The exit codes of one red-files run (through `ravenseat heavy`, cli/heavy.mjs) that are no verdict: 2 a usage error or
 * a line too long to start, 124 the lane's time cap, 127 a program that is not there, 130 a signal; and gates.mjs's own.
 */
const FILES_NO_VERDICT_EXITS = Object.freeze([2, 3, 4, 7, 124, 127, 130]);
/** gates.mjs's closing line of a run in which a command stalled (GATE-WD): "STALLED: ..." or "RED: ... and <cmd> stalled (...)". */
const STALL_LINE = /^(?:STALLED: |RED: .* stalled \(no output for gates\.noProgressMin\))/;
/** gates.mjs's closing line of a run that only stopped at its time budget, nothing red (GT-1). */
const TIMEOUT_ONLY_LINE = /^TIMEOUT: \d+ of \d+ gate\(s\) --\w+ stopped at /;
/** gates.mjs's closing line of a red run with an overload stop (cli/gates/overload.mjs overloadClosing): the second in a row on the same code, or one beside a real red. */
const OVERLOAD_LINE = /^RED: .* stopped itself on an overloaded machine \(/;
/** A stall or overload line when another gate was red too (its first number: how many). */
const STOP_BESIDE_RED = /^RED: ([1-9]\d*) of \d+ gate\(s\) --\w+ failed,? and /;
/** gates.mjs's result line of a red command (lib/orchestratorHelp.js resultLine): its name. */
const RED_COMMAND_LINE = /^(\S.*?) +RED \d+ s(?::|$)/;

/**
 * The one rule for a gate run that is no green proof: why, or null. Its commands changed tracked files (gates.mjs prints
 * a NOT CLEAN line that names them, whatever its exit code), or its evidence `entry` has `clean` false (also when the
 * checkout had uncommitted changes from the start). Such a run never moves the base and is never green; a red one stays
 * red, and only its output tells (gateEvidence.js asStored keeps `clean` on a red entry). An entry without the field
 * says nothing. Read by the merge steps, the resume, the batch, the wiring and the background push. Pure.
 */
const notCleanWhy = (out, entry = null) =>
  /^NOT CLEAN: .*$/m.exec(String(out ?? ''))?.[0].trim() ??
  (entry?.clean === false ? 'NOT CLEAN: the checkout had uncommitted changes in tracked files, or the gates made them.' : null);

/**
 * The verdict of one batch gate run (RV-BM2), from its exit code and the gate's OWN output (gates.mjs's stdout, which
 * never holds a command's output: that goes to the log). Green on exit 0 without a NOT CLEAN line. No verdict
 * (notRun: nothing lands, nothing is blamed, no culprit search) on that line, on a run cut off by its bound (no exit code), on exit 3, 4 or 7, on a stall, and on a run
 * that only stopped at its time budget (`timeout`: a time limit ended it, so the same run would end the same way).
 * BATCH-LOCK-TIDY-1: nor on a red overload stop: no red file is known, so the search would run the whole gate per step on
 * the overloaded machine. The tasks are held out of a new batch on this base head (batchHold), and their single merges tell.
 * OVERLOAD-RED-1, and PL-FINDING-70 for a stall: only when nothing else was red. A red gate beside the stop is a red, and
 * `failed` names it (empty when the result lines do not add up to the closing line's count, as after a rerun: no guess).
 * Anything else is red, with the gate's own red files (parseRed). Pure.
 * @returns {{ ok: true } | { ok: false, notRun: string, timeout?: true } | { ok: false, failed?: string[], files: string[], complete: boolean, commands: string[] }}
 */
function gateVerdict({ code, out }) {
  if (code === 0) return notCleanWhy(out) ? { ok: false, notRun: notCleanWhy(out) } : { ok: true };
  if (code == null) return { ok: false, notRun: 'gates.mjs was cut off by its time bound (no exit code, no verdict)', timeout: true };
  const lines = String(out ?? '').split(/\r?\n/);
  if (NO_VERDICT_EXITS[code]) {
    const cut = lines.some((l) => l.startsWith('BATCH GATE CUT OFF: ')); // the tee's own bound (batchGateTee)
    return { ok: false, notRun: `gates.mjs exit ${code}: ${NO_VERDICT_EXITS[code]} (no verdict)`, ...(cut ? { timeout: true } : {}) };
  }
  const stall = lines.find((l) => STALL_LINE.test(l));
  const overload = lines.find((l) => OVERLOAD_LINE.test(l));
  const besideRed = STOP_BESIDE_RED.exec(stall ?? overload ?? '');
  if (besideRed) {
    const red = [...new Set(lines.map((l) => RED_COMMAND_LINE.exec(l)?.[1]).filter(Boolean))];
    return { ok: false, failed: red.length === Number(besideRed[1]) ? red : [], ...parseRed(out) };
  }
  if (stall)
    return { ok: false, notRun: 'a gate command stalled (no output for gates.noProgressMin): not completed (no verdict)' };
  if (overload)
    return { ok: false, notRun: 'a gate command stopped itself on an overloaded machine again: no red file is known, so no culprit is searched for (no verdict); merge these tasks one at a time' };
  if (lines.some((l) => TIMEOUT_ONLY_LINE.test(l)))
    return { ok: false, notRun: 'the gate stopped at its time budget with nothing red (no verdict)', timeout: true };
  return { ok: false, ...parseRed(out) };
}

/**
 * The tee the batch gate runs under (RV-BM2 r1). gates.mjs's stdout is passed on live (the console, or a wait-mode run's
 * <id>.out, so its "still running" lines keep the pulse's quiet-time check fed) AND written to a file of its own, which
 * gateVerdict reads (the commands' output never reaches gates.mjs's stdout). Started as `node -e` with teeArgs, so it is
 * plain CommonJS and uses nothing from this module's scope. gates.mjs runs under lib/treeRun.js's guard (its tree ends
 * when the tee dies). At `maxMs` the tree is ended, a BATCH GATE CUT OFF line written, and the tee exits 3 (not
 * completed: no verdict, as gates.mjs's own exit 3); a gate that ended without an exit code is exit 3 too.
 * r2: a spawn that fails (Node fires 'error', then 'close' with a negative code) ends once, with BATCH GATE NOT STARTED
 * and exit 3: whatever comes after the first end does nothing, so the file is closed once and the exit code stays 3.
 * argv: <outFile> <maxMs> <treeRun.js> <program (node)> <node args of the gate...>
 */
function batchGateTee() {
  const fs = require('node:fs');
  const { spawn } = require('node:child_process');
  const [outFile, maxMs, treeRun, program, ...gateArgs] = process.argv.slice(1);
  // test-pick: computed load of the treeRun.js path on argv (batchMerge's own tee spawn passes it, never a repo module the pick misses)
  const TR = require(treeRun);
  const fd = fs.openSync(outFile, 'w');
  let ended = false;
  const both = (chunk) => {
    process.stdout.write(chunk);
    if (!ended) fs.writeSync(fd, chunk);
  };
  /** Ends the tee once: its last line, the file closed, the exit code. */
  const end = (line, code) => {
    if (ended) return;
    if (line) both(line);
    ended = true;
    fs.closeSync(fd);
    process.exitCode = code;
  };
  let cut = false;
  let exited = false; // at the bound: the gate itself was gone already
  let timer = null;
  const child = spawn(program, TR.guardExecArgs(gateArgs), {
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
  child.on('error', (e) => {
    clearTimeout(timer);
    end(`BATCH GATE NOT STARTED: ${e.message} (no verdict)\n`, 3);
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    const how = exited ? 'it had exited, but something it started held its output; nothing was ended' : 'its tree was ended';
    if (cut) end(`BATCH GATE CUT OFF: the gate ran past its bound of ${Math.round(Number(maxMs) / 1000)} s; ${how} (no verdict)\n`, 3);
    else end(null, Number.isInteger(code) && code >= 0 ? code : 3);
  });
  if (child.stdout) child.stdout.on('data', both);
  timer = setTimeout(() => {
    cut = true;
    // Only while it runs: once it has exited its number can be another program's. What it started then still holds the
    // output, so the pipe is closed here ('close' comes) and the tee does not wait for it.
    exited = child.exitCode != null || child.signalCode != null;
    if (exited) child.stdout.destroy();
    else if (child.pid) TR.killTree(child.pid);
  }, Number(maxMs));
}

/**
 * The node argv that runs `gateArgs` (node arguments: the script and its options) under batchGateTee. `program` is the
 * node the gate runs on (process.execPath; a test names a missing one to see a failed spawn). Pure.
 */
const teeArgs = ({ outFile, maxMs, gateArgs, program = process.execPath }) => [
  '-e', `(${batchGateTee.toString()})()`, '--', outFile, String(maxMs), path.join(__dirname, 'treeRun.js'), program, ...gateArgs,
];

/** GATE-LOGS-TIDY-1: the folder in the data folder the gate logs go to (the one gates.mjs and cleanupSweep use). */
const GATE_LOG_DIR = 'gate-logs';
/** A batch gate log's name: merge-batch-gates-<n>.log, or .stdout.log for the tee's copy of gates.mjs's stdout. */
const BATCH_LOG_NAME = /^merge-batch-gates-\d+(?:\.stdout)?\.log$/;

/**
 * GATE-LOGS-TIDY-1 (owner 17.12): batch gate logs that earlier versions wrote loose in the data folder go into
 * gate-logs/. A log already there under the same name is newer (it was written since), so the loose one is removed.
 * Housekeeping, fail open: never throws. Returns the names moved or removed.
 * @param {string} folder the data folder
 * @returns {string[]}
 */
function tidyLooseBatchLogs(folder) {
  const done = [];
  let names;
  try {
    names = fs.readdirSync(folder);
  } catch {
    return done; // error-ignored: no data folder, nothing loose
  }
  for (const name of names.filter((n) => BATCH_LOG_NAME.test(n))) {
    const from = path.join(folder, name);
    const to = path.join(folder, GATE_LOG_DIR, name);
    try {
      if (!fs.lstatSync(from).isFile()) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.existsSync(to)) fs.rmSync(from, { force: true });
      else require('./stateFile.js').renameWithRetry(from, to);
      done.push(name);
    } catch {
      // error-ignored: housekeeping; the next batch tries again
    }
  }
  return done;
}

/**
 * GATE-LOGS-TIDY-1: the two files of batch gate run `n` (cli/merge.mjs runBatchGated): the gates.mjs --log file and the
 * tee's stdout copy, both under <folder>/gate-logs/ (made here), not loose in the data folder. Loose ones from earlier
 * versions are moved there first (tidyLooseBatchLogs). The names are fixed per run number, so they never pile up, and
 * the gate-logs keep rule (lib/gateLogKeep.js, run-id names only) leaves them alone.
 * @param {string} folder the data folder
 * @param {number} n the gate run's number in this batch (from 1)
 * @returns {{ logFile: string, outFile: string }}
 */
function batchGateLogs(folder, n) {
  tidyLooseBatchLogs(folder);
  const dir = path.join(folder, GATE_LOG_DIR);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // error-ignored: gates.mjs reports a log it cannot write; the verdict does not depend on it
  }
  return { logFile: path.join(dir, `merge-batch-gates-${n}.log`), outFile: path.join(dir, `merge-batch-gates-${n}.stdout.log`) };
}

/**
 * The verdict of one red-files run from its exit code: false green (0), null no verdict (no exit code: cut off or not
 * started; or one of FILES_NO_VERDICT_EXITS), true red. Pure.
 */
function filesVerdict(code) {
  if (code === 0) return false;
  if (code == null || FILES_NO_VERDICT_EXITS.includes(code)) return null;
  return true;
}

/**
 * Finds the task that turned the batch red. `filesRed(sha)` runs only the failing files on a commit; null when the
 * files are not known, then `gateRed(sha)` (a full run) is the test. Both are three-way: true (red), false (green), null
 * (no verdict: the run did not complete, the gate queue gave up, a time budget). Never blames on a red base, on a tip
 * where the failing files are green when run alone (a flake the gate's own rerun missed), or on a run without a verdict.
 * baseGreen (RV-BM2): the caller knows the base is green under the full gate (trusted evidence, or an earlier round's
 * check); else the full-gate search runs the gate on the base first. baseChecked: this search ran that check, green.
 * @returns {{ id: string|null, index: number, how: string, runs: number, fullRuns: number, notRun?: boolean, baseChecked?: boolean }}
 */
function findCulprit({ base, chain, failing = [], filesRed = null, gateRed, filesOf = () => [], baseGreen = false }) {
  const n = chain.length;
  if (!n) return { id: null, index: -1, how: 'an empty batch', runs: 0, fullRuns: 0 };
  const noVerdict = (where, runs, fullRuns) => ({
    id: null, index: -1, how: `a check on ${where} did not complete (no verdict), so no task is blamed`, runs, fullRuns, notRun: true,
  });
  if (filesRed) {
    let runs = 1;
    const tip = prefixAt(base, chain, n);
    // The red must hold on the batch tip itself before anything is blamed: green there is a flake, not a culprit.
    const atTip = filesRed(tip);
    if (atTip == null) return noVerdict(`the batch tip ${short(tip)}`, runs, 0);
    if (!atTip)
      return {
        id: null, index: -1, how: `the failing files are green on the batch tip ${short(tip)} when run alone: a flake, no task is blamed`,
        runs, fullRuns: 0,
      };
    runs++;
    const atBase = filesRed(base);
    if (atBase == null) return noVerdict(`the base ${short(base)}`, runs, 0);
    if (atBase)
      return { id: null, index: -1, how: `the failing files are red on the base ${short(base)} too: the base, not a task`, runs, fullRuns: 0, atBase: true };
    if (n === 1) return { id: chain[0].id, index: 0, how: 'the only task in the batch (red on it, green on the base)', runs, fullRuns: 0 };
    const mapped = mapFailing(failing, chain, filesOf);
    // BM-AUDIT-2 (P1-3): what the mapped check proved narrows the search. Red is known on the tip (k = n) and green on the
    // base (k = 0); green on the prefix up to the mapped task moves lo there, red before it moves hi there.
    let lo = 0;
    let hi = n;
    if (mapped.length === 1) {
      const i = chain.findIndex((c) => c.id === mapped[0]);
      // Red on the tip (k = n) and green on the base (k = 0) are known already.
      let redAt = true;
      if (i + 1 < n) {
        runs++;
        redAt = filesRed(prefixAt(base, chain, i + 1));
        if (redAt == null) return noVerdict(`the prefix up to ${chain[i].id}`, runs, 0);
      }
      let greenBefore = i === 0;
      if (redAt && !greenBefore) {
        runs++;
        const before = filesRed(prefixAt(base, chain, i));
        if (before == null) return noVerdict(`the prefix before ${chain[i].id}`, runs, 0);
        greenBefore = !before;
      }
      if (redAt && greenBefore) return { id: chain[i].id, index: i, how: 'its own diff holds a failing test file, checked on its prefix', runs, fullRuns: 0 };
      if (!redAt) lo = i + 1;
      else hi = i;
    }
    const s = firstRed(lo, hi, (k) => filesRed(prefixAt(base, chain, k)));
    if (s.notRun) return noVerdict('a prefix of the batch', runs + s.runs, 0);
    return { id: chain[s.k - 1].id, index: s.k - 1, how: 'the first prefix on which the failing files are red', runs: runs + s.runs, fullRuns: 0 };
  }
  // RV-BM2: the full-gate search assumes the base is green (firstRed's lo = 0). That is checked first, with a full run on
  // the base, unless trusted evidence already holds it green (baseGreen): red there is the base, no task is blamed.
  let fullRuns = 0;
  let baseChecked = false;
  if (!baseGreen) {
    fullRuns++;
    const atBase = gateRed(base);
    if (atBase == null) return noVerdict(`the base ${short(base)} (the batch gate)`, 0, fullRuns);
    if (atBase)
      return { id: null, index: -1, how: `the batch gate is red on the base ${short(base)} too: the base, not a task`, runs: 0, fullRuns, atBase: true };
    baseChecked = true;
  }
  // BM-2b L3: the red on the batch tip is one run (the batch gate), and firstRed never runs the tip itself. When the
  // search lands on the last task (every prefix before it green, or a batch of one), that single red is all the blame
  // would rest on, so the tip is gated again first: green there is a flake (no task is blamed), null is no verdict.
  const lastTask = (how, runsSoFar) => {
    const tip = prefixAt(base, chain, n);
    const runs = runsSoFar + 1;
    const again = gateRed(tip);
    if (again == null) return { ...noVerdict(`the batch tip ${short(tip)} (the batch gate, run again)`, 0, runs), baseChecked };
    if (!again)
      return {
        id: null, index: -1, runs: 0, fullRuns: runs, baseChecked,
        how: `the batch gate is green on the batch tip ${short(tip)} when run again, with every prefix before it green: a flake, no task is blamed`,
      };
    return { id: chain[n - 1].id, index: n - 1, how: `${how}, red again on the batch tip`, runs: 0, fullRuns: runs, baseChecked };
  };
  if (n === 1) return lastTask('the only task in the batch (red on it, green on the base)', fullRuns);
  const s = firstRed(0, n, (k) => gateRed(prefixAt(base, chain, k)));
  if (s.notRun) return { ...noVerdict('a prefix of the batch (the batch gate)', 0, fullRuns + s.runs), baseChecked };
  if (s.k === n) return lastTask('the first prefix on which the batch gate is red', fullRuns + s.runs);
  return { id: chain[s.k - 1].id, index: s.k - 1, how: 'the first prefix on which the batch gate is red', runs: 0, fullRuns: fullRuns + s.runs, baseChecked };
}

/**
 * The whole batch: pack, gate, and on red isolate the culprit and gate the rest again, at most maxRounds gates.
 * @param {{ git: Function, base: string, candidates: object[], setup?: object,
 *   gate: (sha: string) => { ok: boolean, files?: string[], complete?: boolean, commands?: string[] },
 *   filesRun?: (sha: string, commands: string[]) => boolean, filesOf?: (c) => string[], log?: (line: string) => void }} x
 *   filesRun returns true when the files are red on that commit, false when green, null when the run gave no verdict.
 *   message(c) is the merge message for a task (messageFor; default the bare subject).
 *   baseGreen: trusted evidence holds the base green under the full gate, so a full-gate culprit search skips its base run.
 *   onPacked(ids) is called before each round's gate with the tasks in it (batchRunTracker).
 *   reuse(prev, c) is the single merge's reuse rule for one task on the chain before it (chainReuse), or null: no reuse.
 *   Only in the first round: after a red the rest is always gated. gate(sha, from): `from` is the commit the gate picks
 *   its tests from when some tasks are reused (null: the base head, as in the culprit search).
 *   start: the older green commit every gate of this batch picks its tests from (gateStartOf), or null: the base head.
 * @returns {{ landed: object[], tip: string|null, waiting: object[], culprits: object[], gateRuns: number, fileRuns: number,
 *   stop: string|null, noVerdict?: true, reused?: object[], gateStart?: string, gateWhy?: string }} noVerdict: the gate or
 *   the culprit search did not complete; reused: the batch landed on its tasks' own green gates; reusedPart: those of its
 *   tasks that did, when the gate ran only for the others; gateStart: the commit the
 *   green gate picked its tests from (batchBaseVerdict); gateWhy: why no gate ran, or why one did
 */
function runBatch({ git, base, into = 'main', candidates, setup = setupOf({}), gate, filesRun = null, filesOf = () => [], log = () => {}, message, baseGreen = false, strategy = 'merge', onPacked = () => {}, reuse = null, start = null }) {
  let gateWhy = null;
  let pool = [...(candidates ?? [])];
  let baseKnownGreen = Boolean(baseGreen);
  const culprits = [];
  let waiting = [];
  let gateRuns = 0;
  let fileRuns = 0;
  const baseMemo = new Map(); // BISECT-BASE-1: one base check per batch
  for (let round = 1; round <= setup.maxRounds; round++) {
    const packIn = (list) => pack({ git, base, candidates: list, maxSize: setup.maxSize, unionFiles: setup.unionFiles, into, message, strategy });
    let packed = packIn(pool);
    // The tasks that wait for the next batch: those of this packing (a culprit's absence can free a conflict).
    waiting = packed.waiting;
    // BATCH-FAST-1: some tasks may land on their own gate, others not: the first go first in the chain, and the gate then
    // picks tests from what the others change on top of them (`from`), as it would if they merged one at a time. The rule
    // stays true in the new order: each reused task has the same or fewer changes before it. A new order that does not
    // pack the same way keeps the chain, and the gate picks from the whole batch.
    const own = reuse && round === 1 && packed.chain.length ? chainReuse({ base, chain: packed.chain, reuse }) : null;
    let from = null;
    if (own && !own.all && own.reused.length) {
      const late = new Set(own.missed);
      const order = [...packed.chain.filter((c) => !late.has(c.id)), ...packed.chain.filter((c) => late.has(c.id))].map((c) => c.id);
      const same = (chain) => chain.length === order.length && chain.every((c, i) => c.id === order[i]);
      const next = same(packed.chain) ? packed : packIn(order.map((id) => pool.find((c) => c.id === id)));
      if (same(next.chain)) {
        packed = next;
        from = prefixAt(base, packed.chain, own.reused.length);
      }
    }
    const ids = packed.chain.map((c) => c.id);
    if (!packed.chain.length)
      return { landed: [], tip: null, waiting, culprits, gateRuns, fileRuns, stop: 'nothing left to merge in this batch' };
    for (const c of packed.chain) if (c.union.length) log(`UNION ${c.id}: ${c.union.join(', ')} merged as the union of both sides (append-only)`);
    for (const c of packed.chain) if (c.changelog) log(c.changelog);
    for (const c of packed.chain)
      if (c.wired?.length) log(`WIRED ${c.id}: ${c.wired.join(', ')} applied in its merge commit on the batch (${c.wiredFiles.join(', ')}), before the gate`);
    onPacked(ids);
    if (own?.all) {
      log(`BATCH ${ids.join(' ')} on ${short(base)}: tip ${short(packed.head)}, no gate run: ${own.why}`);
      return { landed: packed.chain, tip: packed.head, waiting, culprits, gateRuns, fileRuns, stop: null, reused: own.reused, gateWhy: own.why };
    }
    gateWhy = round > 1 ? 'the rest is gated again without the culprit' : (own?.why ?? null);
    if (from) gateWhy += `; the green gates of ${own.reused.map((x) => x.id).join(', ')} are reused, so the tests are picked from the changes of ${own.missed.join(', ')}`;
    log(`BATCH ${ids.join(' ')} on ${short(base)}: tip ${short(packed.head)}, one gate run (round ${round})${gateWhy ? `: ${gateWhy}` : ''}`);
    const g = gate(packed.head, from);
    gateRuns++;
    if (g.ok) return { landed: packed.chain, tip: packed.head, waiting, culprits, gateRuns, fileRuns, stop: null, gateStart: from ?? start ?? base, ...(gateWhy ? { gateWhy } : {}), ...(from ? { reusedPart: own.reused } : {}) };
    // Not run (the gate queue gave up, a time budget with nothing red): no verdict either way, so nothing lands or is blamed.
    if (g.notRun)
      return {
        landed: [], tip: null, culprits, gateRuns, fileRuns, noVerdict: true,
        waiting: [...packed.chain.map((x) => ({ id: x.id, reason: 'the batch gate did not complete' })), ...waiting],
        stop: `the gate did not complete: ${g.notRun}`,
      };
    // Only a complete list of red files may stand for the whole red (audit P0-9): a partial list searches with full runs.
    const known = filesRun && g.complete === true && g.files?.length && g.commands?.length;
    log(
      `RED batch tip ${short(packed.head)}${g.failed?.length ? ` (red gate: ${g.failed.join(' ; ')})` : ''}${known ? `: ${g.files.length} red test file(s) after the gate's own rerun; ` +
        'searching with only those' : ': the red files are not known; searching with runs of the batch\'s own gate'}`,
    );
    // BISECT-BASE-1: the red-files search already ran the files on the base (atBase), so only a full-gate culprit gets
    // the extra base check; on the files path it would rerun the whole gate for nothing.
    const found = findCulprit({
      base,
      chain: packed.chain,
      failing: g.files ?? [],
      filesRed: known ? (sha) => filesRun(sha, g.commands) : null,
      // Three-way: a full run without a verdict (gateVerdict: cut off, exit 3, 4 or 7, a stall) is null, never red.
      gateRed: (sha) => {
        const r = gate(sha);
        return r.ok ? false : r.notRun ? null : true;
      },
      filesOf,
      baseGreen: baseKnownGreen,
    });
    const c = known ? found : require('./bisect.js').confirmOnBase(found, { base, gate, tipFiles: g.files ?? [], memo: baseMemo, log });
    if (c.baseChecked) baseKnownGreen = true;
    fileRuns += c.runs;
    gateRuns += c.fullRuns;
    if (!c.id) {
      const why = c.notRun ? 'the culprit search did not complete' : 'the batch was red';
      // BM-AUDIT-1 (P0-4): a red proven on the base itself goes back to the caller, which records the base red.
      const baseRed = c.atBase ? { how: c.how, files: g.files ?? [], commands: g.commands ?? [] } : null;
      return {
        landed: [], tip: null, waiting: [...packed.chain.map((x) => ({ id: x.id, reason: why })), ...waiting], culprits, gateRuns, fileRuns, stop: c.how,
        ...(baseRed ? { baseRed } : {}), ...(c.notRun ? { noVerdict: true } : {}),
      };
    }
    log(`CULPRIT ${c.id}: ${c.how}`);
    culprits.push({ id: c.id, how: c.how, files: g.files ?? [], commands: g.commands ?? [], tip: packed.chain[c.index].tip });
    pool = pool.filter((x) => x.id !== c.id);
  }
  return {
    landed: [], tip: null, culprits, gateRuns, fileRuns,
    // `waiting` is part of `pool`: each id once, with its own reason when it has one (two NEXT BATCH lines; audit 11.12).
    waiting: [
      ...waiting,
      ...pool.filter((x) => !waiting.some((w) => w.id === x.id)).map((x) => ({ id: x.id, reason: 'the batch was still red' })),
    ],
    stop: `still red after ${setup.maxRounds} gate round(s)`,
  };
}

// ---- The done record and the done step of a resume (BM-2b) -------------------------------------------------------------

/**
 * BM-2b L2 (PL-FINDING-25): the done record a merge writes on the task, the ONE writer for the solo merge
 * (cli/merge/afterMerge.mjs) and the batch (cli/merge.mjs doneBatchTask), so the two cannot drift apart. Mutates `ox`
 * (the task inside the queue edit) and returns it: verification (with the merge commit as its sha), t_merge (fresh on a
 * first run, kept on a resume so a second run does not move the merge time), merge_commit (when known), merge_batch (a
 * batch only, at that t_merge), diff_lines and changed_files (when measured), t_review (the first reviewer start, never
 * replaced), the open block closed and merge_conflict gone. Pure apart from `reviewStart(ox)` (the caller's time log
 * read; a value works too).
 * @param {object} ox the task
 * @param {{ verified: object, commit?: string|null, resume?: boolean, now?: number, diffLines?: number|null,
 *   name?: string|null, reviewStart?: Function|string|null, batch?: { tip: string, base: string, tasks: string[] }|null }} x
 */
function writeDoneRecord(ox, { verified, commit = null, resume = false, now = Date.now(), diffLines = null, name = null, reviewStart = null, batch = null }) {
  const at = new Date(now).toISOString();
  ox.verification = { ...verified, sha: commit ?? null };
  if (resume) ox.t_merge ??= at;
  else ox.t_merge = at;
  if (commit) ox.merge_commit = commit;
  if (batch) ox.merge_batch = { tip: batch.tip, base: batch.base, tasks: [...(batch.tasks ?? [])], at: ox.t_merge };
  if (diffLines != null) ox.diff_lines = diffLines;
  if (diffLines != null) { const r = require('./taskSize.js').linesPerContentMin(ox); if (r != null) ox.lines_per_content_min = r; }
  // The files the task actually changed (lib/ownershipHints.js): `add` uses them to suggest owned_files for new tasks.
  if (name != null) ox.changed_files = require('./ownershipHints.js').changedFilesOf(String(name).split(/\r?\n/));
  const tReview = typeof reviewStart === 'function' ? reviewStart(ox) : reviewStart;
  if (tReview && !ox.t_review) ox.t_review = tReview;
  // The merge went through: an open blocker (merge-conflict, gate-red or one set by hand) is closed.
  require('./queueLogic.js').closeBlock(ox, { now });
  delete ox.merge_conflict;
  return ox;
}

/**
 * BM-2b L4: the lines of a batch whose done step stopped on a task (doneBatchTask's error: the task removed from the
 * queue, or `set <id> done` refusing). A plain resume runs into the same stop every time and the merge state keeps new
 * batches waiting, so besides the resume the lines name the way out: `--resume --skip <id>` (skipDone). Pure.
 * @returns {string[]}
 */
function doneStopLines({ id, err, base, tip, cli }) {
  return [
    `STOP in the step done for ${id}: ${err}. ${base} holds the batch at ${short(tip)}.`,
    `RESUME: when the cause is fixed, ${cli} merge --batch --resume runs the steps that are left.`,
    `WAY OUT: when ${id} cannot be set done (it was removed from the queue, or set done keeps refusing it), ` +
      `${cli} merge --batch --resume --skip ${id} finishes the batch without ${id}'s done record. ${id} stays merged on ${base}; ` +
      'new batches wait until this one is finished.',
  ];
}

/**
 * BM-2b L4: `merge --batch --resume --skip <id>`: the done step passes over a landed task whose done record cannot be
 * written. The task counts as through the done step (done_ids) and is named in `skipped` with the time; its merge on the
 * base stands. Refused (ok false, the state untouched) for a missing id or one that is not in this batch; a task whose
 * done step already ran is a no-op. Mutates `state`. Pure.
 * @returns {{ ok: boolean, lines: string[] }}
 */
function skipDone(state, id, { now = Date.now() } = {}) {
  const ids = (state?.landed ?? []).map((c) => c.id);
  if (typeof id !== 'string' || !id.trim())
    return { ok: false, lines: [`NOT SKIPPED: --skip takes the id of a task in the batch (${ids.join(', ')}). Nothing was done.`] };
  if (!ids.includes(id)) return { ok: false, lines: [`NOT SKIPPED: ${id} is not in this batch (${ids.join(', ')}). Nothing was done.`] };
  if ((state.steps_done ?? []).includes('done') || (state.done_ids ?? []).includes(id))
    return { ok: true, lines: [`SKIP ${id}: its done step already ran, nothing to skip.`] };
  state.done_ids = [...(state.done_ids ?? []), id];
  state.skipped = [...(state.skipped ?? []), { id, at: new Date(now).toISOString() }];
  return {
    ok: true,
    lines: [
      `SKIP ${id}: no done record is written for it; it stays merged on ${state.base ?? 'the base'} at ${short(state.tip)}. ` +
        `If ${id} is still in the queue, set it done by hand.`,
    ],
  };
}

// ---- The cost verdict (MB-1, BM-1 section 2) ---------------------------------------------------------------------------
//
// A batch replaces N quick gates on the tips (each runs its own test pick, share s of the suite, at Q for a full pick)
// with one full gate on the chain (F). It pays when sum(s) x Q >= COST_FACTOR x F; the factor leaves room for the culprit
// search a red batch costs. A task whose own pick is under MIN_SHARE is cheaper solo in any case. The shares come from
// receive's quick-gate log on the task (pickShare), Q and F from the local test run log test-runs.jsonl (runTimes).

/** Under this share of the test files a task's quick gate is cheaper than its part of a full batch gate. */
const MIN_SHARE = 0.2;
/** The batch pays when the solo quick gates cost at least this many full runs. */
const COST_FACTOR = 1.5;
/** Q and F are the median of at most this many newest rows. */
const RUN_ROWS = 5;

const mins = (sec) => `${(sec / 60).toFixed(1)} min`;

// The same lines cli/merge/receiveChecks.mjs reads (WIDE_LINE, PICK_LINE): scripts/test-changed.mjs prints
// `test:changed: FULL: <why>` or `test:changed: <n> of <total> test files (...)`.
const WIDE_PICK = /^(?:[\w.-]+:\s*)*FULL\b/;
const SOME_PICK = /^(?:[\w.-]+:\s*)*(\d+) of (\d+) test files\b/;

/**
 * The share of the test files a quick gate picked, from its log: a FULL line is 1, `<n> of <total> test files` is
 * n/total; the last pick line wins (a rerun prints its own). null when the log has no pick line. Pure.
 */
function pickShare(text) {
  let share = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (WIDE_PICK.test(line)) share = 1;
    else {
      const m = SOME_PICK.exec(line);
      if (m && Number(m[2]) > 0) share = Math.min(1, Number(m[1]) / Number(m[2]));
    }
  }
  return share;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * BM-AUDIT-1 (P0-1): the seconds of each full gate command, from the time log's gate rows (event gate, kind full,
 * oldest first): per command the median of its `durations` in the newest RUN_ROWS rows that ran it, apart for the runs
 * where it was green (`green`) and all of them (`any`). A command never measured is { green: null, any: null }. Pure.
 * @returns {Record<string, { green: number|null, any: number|null }>}
 */
function fullGateSec(gateRows, commands) {
  const rows = (gateRows ?? []).filter((r) => r && r.event === 'gate' && r.kind === 'full' && r.durations && typeof r.durations === 'object');
  const out = {};
  for (const c of commands ?? []) {
    const ran = rows.filter((r) => Number.isFinite(r.durations[c]) && r.durations[c] >= 0 && !(Array.isArray(r.not_run) && r.not_run.includes(c)));
    const green = ran.filter((r) => !(Array.isArray(r.failed) && r.failed.includes(c)));
    out[c] = {
      green: median(green.slice(-RUN_ROWS).map((r) => r.durations[c])),
      any: median(ran.slice(-RUN_ROWS).map((r) => r.durations[c])),
    };
  }
  return out;
}

/**
 * Q and F in seconds from test-runs.jsonl rows (oldest first, as the log appends): Q = the median run_s of the newest
 * RUN_ROWS quick gate runs with a full pick (via test:changed, gate true, mode full, not a --list); F = the median of the
 * newest RUN_ROWS whole-suite runs (via vitest, or via test-phases with phase main; mode full). null when there is no
 * such row.
 * BM-AUDIT-1 (P0-1): F is the batch gate, which runs every command of gates.full (`commands`), not the suite alone. With
 * the time log's full gate rows (`gateRows`), the other commands (lint, redteam) are added to the suite's time: the
 * suite command is the test-phases command, else the one that takes the most time in those rows (its own time comes
 * from test-runs.jsonl, which a red full gate still measures); each other command adds its median green time (else its
 * median time). Without a suite row
 * F is the sum of the commands' green times when every one has one, else null.
 * BATCH-CLOG-1: a row that names its file count (`picked`, `total`) is scaled to the number of test files now, and a full
 * gate that hit its time limit counts (a gate row with timed_out; the suite writes no row then). Such a run is a lower
 * bound: it never makes the estimate lower, and F is at least its time until a whole run completes after it or a day has
 * passed (LIMIT_KEEP_MS, as in batchEstimate: with no batch started, nothing else would ever measure it anew). Pure.
 * @param {object[]} rows test-runs.jsonl rows
 * @param {{ gateRows?: object[], commands?: string[], now?: number }} [x]
 */
function runTimes(rows, { gateRows = null, commands = null, now = Date.now() } = {}) {
  const all = (rows ?? []).filter((r) => r && typeof r === 'object');
  const ms = (r) => {
    const t = Date.parse(r?.time ?? '');
    return Number.isFinite(t) ? t : -Infinity; // a row with no time is an old one
  };
  // HF-2: the whole suite runs through scripts/test-phases.mjs now, which logs via 'test-phases' with phase 'main'
  // (mode full); only the old direct vitest rows said via 'vitest'. Without them F went stale or null.
  const isPhases = (r) => r.via === 'test-phases' && r.phase === 'main' && r.mode === 'full';
  // The size of the suite: the total test:changed counts, or a whole test-phases run. Not a direct vitest row: a run of a
  // few named files was logged as mode full too.
  const sizes = all
    .map((r) => ({ t: ms(r), n: r.via === 'test:changed' ? r.total : isPhases(r) ? r.picked : null }))
    .filter((x) => x.n > 0);
  const filesNow = sizes.at(-1)?.n ?? null;
  const scaled = (sec, files) => (filesNow && files > 0 && files !== filesNow ? Math.round((sec * filesNow * 10) / files) / 10 : sec);
  /** The rows that count, each { t, s }; one with under half the files now is not a run of the whole suite. */
  const times = (pred) =>
    all
      .filter((r) => Number.isFinite(r.run_s) && r.run_s > 0 && r.mode === 'full' && pred(r))
      .map((r) => ({ t: ms(r), s: r.run_s, files: r.picked || r.total || null }))
      .filter((x) => !(x.files && filesNow && x.files < filesNow / 2))
      .map((x) => ({ t: x.t, s: scaled(x.s, x.files) }));
  const mid = (list) => median(list.slice(-RUN_ROWS).map((x) => x.s));
  const Q = mid(times((r) => r.via === 'test:changed' && r.gate === true && !r.list));
  const whole = times((r) => r.via === 'vitest' || isPhases(r));
  const suite = mid(whole);
  const list = (commands ?? []).filter((c) => typeof c === 'string' && c);
  if (!list.length || !gateRows?.length) return { Q, F: suite };
  const per = fullGateSec(gateRows, list);
  const cuts = gateRows
    .filter((r) => r?.event === 'gate' && r.kind === 'full' && r.timed_out === true && r.duration_s > 0 && now - ms(r) < LIMIT_KEEP_MS)
    .map((r) => ({ t: ms(r), s: scaled(r.duration_s, sizes.filter((x) => x.t <= ms(r)).at(-1)?.n) }))
    .sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
  const lastCut = cuts.at(-1) ?? null;
  if (suite == null) {
    const green = list.map((c) => per[c].green);
    const sum = green.every((s) => s != null) ? green.reduce((t, s) => t + s, 0) : null;
    return { Q, F: lastCut ? Math.max(sum ?? 0, lastCut.s) : sum };
  }
  // The suite's time is the test-phases rows': its command is the one that runs scripts/test-phases.mjs (review L1: by
  // name, so a suite with no gate-row times never makes redteam the suite and drops it from F); else the longest one.
  const measured = list.filter((c) => per[c].any != null);
  const suiteCmd = list.find((c) => /\btest-phases(?:\.mjs)?\b/.test(c)) ??
    (measured.length ? measured.reduce((m, c) => (per[c].any > per[m].any ? c : m)) : null);
  const rest = list.filter((c) => c !== suiteCmd).reduce((t, c) => t + (per[c].green ?? per[c].any ?? 0), 0);
  if (!lastCut) return { Q, F: Math.round((suite + rest) * 10) / 10 };
  // The suite's part of a run that hit the limit, never under what completed runs say (it was not done yet).
  const order = [...whole, ...cuts.map((c) => ({ t: c.t, s: Math.max(c.s - rest, suite) }))].sort((x, y) => (x.t < y.t ? -1 : x.t > y.t ? 1 : 0));
  const F = Math.round((mid(order) + rest) * 10) / 10;
  return { Q, F: whole.some((x) => x.t > lastCut.t) ? F : Math.max(F, lastCut.s) };
}

/** BATCH-CLOG-1: how long a time limit a batch hit counts in the estimate of the next one: a day, then it is measured anew. */
const LIMIT_KEEP_MS = 24 * 60 * 60 * 1000;

/** BATCH-CLOG-1: ms since a run began; Infinity for a time that does not parse (so never counted as recent). Pure. */
function ranFor(run, now) {
  const t = Date.parse(run?.started);
  return Number.isFinite(t) ? now - t : Infinity;
}

/**
 * BATCH-CLOG-1: how long one gate run of a batch takes, in seconds, or null when nothing was measured. A full gate: F. A
 * quick one: Q for the part of the test files the batch picks (an unknown share is a full pick). A batch of the same gate
 * kind and at most this size that hit the time limit in the last day (the memory's `runs`, on any base head) is the
 * floor, so a batch that did not fit is not tried again an hour later on the next head. Pure.
 * @param {{ kind: 'quick'|'full', shares: (number|null)[], Q: number|null, F: number|null, memory?: object|null, now?: number }} x
 */
function batchEstimate({ kind, shares = [], Q, F, memory = null, now = Date.now() }) {
  const picks = Math.min(1, shares.reduce((t, s) => t + (s ?? 1), 0));
  const measured = kind === 'quick' ? (Q > 0 ? Q * picks : null) : F > 0 ? F : null;
  const hit = batchRuns(memory)
    .filter((r) => r.end === 'timeout' && r.kind === kind && r.gate_s > 0 && r.ids.length <= shares.length && ranFor(r, now) < LIMIT_KEEP_MS)
    .map((r) => r.gate_s);
  return hit.length ? Math.max(measured ?? 0, ...hit) : measured;
}

/**
 * BATCH-CLOG-1: the longest time gates.mjs gives a batch's gate run, and the setting that says so. The batch passes no
 * --timeout-sec and runs outside the main checkout, so it is the fallback gates.mjs uses itself (lib/gateBudget.js
 * ownBudgetOf; 0: no limit). A quick gate's budget grows with its pick up to the ceiling (applies, capSec), unless
 * gates.timeoutSec is set. The pick is known only when the gate runs, so the ceiling is the upper bound here: a batch is
 * held back only when no pick could make it fit. Pure.
 * @returns {{ limitSec: number, setting: string }}
 */
function gateLimit(config, kind) {
  const GBUD = require('./gateBudget.js');
  const { sec: limitSec, source: setting } = GBUD.ownBudgetOf(config);
  if (kind === 'quick' && GBUD.applies({ setup: GBUD.setupFrom(config), floorSec: limitSec, source: setting, timeoutOption: null, dynamicFlag: false })) {
    const cap = GBUD.capSec(config, limitSec);
    if (cap > limitSec) return { limitSec: cap, setting: 'gates.budgetCeilingSec' };
  }
  return { limitSec, setting };
}

/**
 * BATCH-CLOG-1: why a batch cannot fit in the gate's time limit (gateLimit), or null when it can or either is not known
 * (0 and null are no limit). An estimate at the limit is over it: a run that hit the limit measured just that. Pure.
 */
function overTimeLimit({ estSec, limitSec, setting = 'gates.timeoutSec' }) {
  if (!(limitSec > 0) || !(estSec > 0) || estSec < limitSec) return null;
  return `one gate run takes about ${mins(estSec)}, and ${setting} stops it at ${mins(limitSec)}`;
}

/**
 * BM-AUDIT-1 (P0-4): does a green batch gate (every command of gates.full ran, fail-fast stops only on red) stand for
 * the base gate on its tip? Only when each base gate command is one of the full gate's commands (trimmed, inner spaces
 * folded); otherwise the base gate's own commands did not run and the tip is not green under the base gate. Pure.
 * @returns {{ covered: boolean, missing: string[] }}
 */
function baseCovered(baseCommands, gateCommands) {
  const key = (c) => String(c ?? '').trim().replace(/\s+/g, ' ');
  const ran = new Set((gateCommands ?? []).map(key).filter(Boolean));
  const want = (baseCommands ?? []).map(key).filter(Boolean);
  const missing = want.filter((c) => !ran.has(c));
  return { covered: want.length > 0 && !missing.length, missing };
}

/**
 * BM-AUDIT-1 (P0-4, review M1): is a red the culprit search proved on the base (runBatch baseRed) a red of the base
 * gate? The same coverage rule as baseCovered, the other way: yes when every red command it names is a base gate command
 * (a red lint, gates.mjs's RED_COMMANDS_ONLY line), or when the base gate runs every full gate command (then any red of
 * the full gate is one of the base gate). Else the red is in a command the base gate never runs (redteam, a suite file
 * the base gate does not reach): recorded red, the base fix task's own base check would go green without a fix. Pure.
 * @returns {{ covered: boolean, red: string[] }} red: the red commands as named, for the note
 */
function baseRedCovered(baseRed, baseCommands, gateCommands) {
  const red = (baseRed?.commands ?? []).filter((c) => typeof c === 'string' && c.trim());
  if (red.length && baseCovered(red, baseCommands).covered) return { covered: true, red };
  return { covered: baseCovered(gateCommands, baseCommands).covered, red };
}

/** BATCH-QUICK-1: the classes whose own gate is a quick one, lightest first (D+ is never one). */
const QUICK_CLASSES = Object.freeze(['U', 'K', 'D']);

/**
 * BATCH-QUICK-1 and BATCH-FAST-1 (owner 12.12 and 22.12: tests once at merge, once in full before push): which gate set a
 * batch runs when it must run one, on its tip and in its culprit search alike. 'quick' (gates.mjs --quick with
 * --track-base = the base head, so test-changed picks from every file the batch touches) for tasks of class U, K and D,
 * whatever push.ciProof says: a quick batch is never a proof for a push (push-check asks for the full gate or CI). A
 * task raised to D+ by a raise path makes it the D+ list (`cls` D+), the list a single merge of that task runs. `cls` is
 * the heaviest class of the batch (gates.mjs --class; gates.quick without gates.byClass). 'full' for a class D+ task, a
 * migration (both merge solo before this, eligibility) and a class not known (fail closed). Pure.
 * @param {{ id: string, class?: string|null, migr_block?: string|null, raised?: string|null }[]} tasks
 * @returns {{ kind: 'quick'|'full', cls: string|null, why: string }}
 */
function gateKindFor(tasks) {
  const full = (why) => ({ kind: 'full', cls: null, why });
  let top = -1;
  let raised = null;
  for (const t of tasks ?? []) {
    const cls = typeof t?.class === 'string' ? t.class.trim() : '';
    if (cls === 'D+') return full(`${t.id} is class D+`);
    if (t?.migr_block != null && t.migr_block !== '') return full(`${t.id} has a migration (${t.migr_block})`);
    const i = QUICK_CLASSES.indexOf(cls);
    if (i < 0) return full(`${t?.id ?? '?'} has no known class (${cls || 'none'})`);
    if (t?.raised) raised ??= `${t.id} is raised to D+ by ${t.raised}, so the gate for D+ runs, as in its single merge`;
    top = Math.max(top, i);
  }
  if (top < 0) return full('no task in the batch');
  if (raised) return { kind: 'quick', cls: 'D+', why: `${raised}; the full run before push stays` };
  return { kind: 'quick', cls: QUICK_CLASSES[top], why: `every task's own class gate is quick (up to ${QUICK_CLASSES[top]}); the full run before push stays` };
}

/**
 * BATCH-FAST-1: what the single merge's own reuse rule said of one task, read from merge-track.mjs's output (gateReuseLine
 * there; the same lines cli/merge/mergeSteps.mjs reads). `ok` only on a REUSED line for exactly this tip and exit 0;
 * anything else is a miss with the rule's reason, so a merge that stopped or a line that is not there runs the gate. Pure.
 * @param {{ code: number|null, out: string }} run
 * @returns {{ ok: boolean, layer?: 'reuseReceive'|'reuseTip', why: string }}
 */
function reuseVerdict({ code, out } = {}, tip) {
  if (code !== 0) return { ok: false, why: `its trial merge on the batch did not finish (exit ${code ?? 'none'})` };
  const hit = /^REUSED (RECEIVE|TIP) EVIDENCE (\S+) \| (.*)$/m.exec(String(out ?? ''));
  if (hit && tip && hit[2] === tip) return { ok: true, layer: hit[1] === 'TIP' ? 'reuseTip' : 'reuseReceive', why: hit[3].trim() };
  const miss = String(out ?? '').split(/\r?\n/).find((l) => REUSE_MISS.some((p) => l.startsWith(p)) && l.includes(' | '));
  return { ok: false, why: miss ? miss.slice(miss.indexOf(' | ') + 3).trim() : 'the merge gave no word on its gate evidence' };
}
/** The two lines merge-track.mjs gateReuseLine prints when the gate must run (its output, never a report's known-bug line). */
const REUSE_MISS = Object.freeze(['GATE SCOPE base-delta ', 'GATE EVIDENCE none ']);

/**
 * BATCH-FAST-1: which tasks of the chain may land on the green gate they have? Each is asked in order, on the chain
 * before it, as if it were merged alone there (`reuse(prev, c)`: reuseVerdict of the single merge's rule), so a file it
 * shares with the base or an earlier task is a miss. `all`: every one may, so no gate runs; else one gate runs for the
 * missed (runBatch). A gate that is not green on exactly this tip (missing, deferred, a time limit, an older setup) and
 * wiring made in the merge commit (never tested on the tip) are a miss without asking. Pure apart from `reuse`.
 * @returns {{ all: boolean, why: string, missed: string[], reused: { id: string, tip: string, layer: string, why: string }[] }}
 */
function chainReuse({ base, chain, reuse }) {
  const reused = [];
  const misses = [];
  for (const [i, c] of (chain ?? []).entries()) {
    const miss = (why) => misses.push({ id: c.id, why });
    if (c.gate !== 'green') miss(`no green quick gate on its tip to reuse (${c.gate ?? 'unknown'})`);
    else if (c.wired?.length) miss('its wiring is made in its merge commit, which no gate has tested');
    else {
      const r = reuse(prefixAt(base, chain, i), c);
      if (r?.ok === true) reused.push({ id: c.id, tip: c.tip, layer: r.layer, why: r.why });
      else miss(r?.why ?? 'the reuse rule gave no answer');
    }
  }
  const missed = misses.map((x) => x.id);
  if (misses.length) return { all: false, why: misses.map((x) => `${x.id}: ${x.why}`).join('; '), missed, reused };
  if (!reused.length) return { all: false, why: 'no task in the batch', missed, reused };
  return { all: true, missed, why: `the green quick gates of ${reused.map((x) => x.id).join(', ')} hold, no file is shared with each other or with the base since`, reused };
}

/**
 * BATCH-FAST-1: what a landed batch says of the base gate on its tip. A quick gate tests only what changed since its start
 * (`gate_start`: the last reused commit, or the head the batch was packed on), so its green holds for the tip only when
 * that start is itself recorded green in base-health.json (`health`; the newest record of a commit counts). A reused
 * batch, and a quick one from any other start, leave the tip 'unverified'; a gate that did not run every base gate command
 * says nothing ('unchecked'). A full gate tests everything. Pure.
 * @param {{ state: object, setup: { commands?: string[], sameAsQuick?: boolean }, health: object, fullCommands?: string[] }} x
 * @returns {{ status: 'green'|'unverified'|'unchecked', missing: string[], why: string|null }}
 */
function batchBaseVerdict({ state, setup, health, fullCommands = [] }) {
  const kind = state.gate_kind ?? 'full';
  const { covered, missing } = baseCovered(setup.commands, state.gate_commands ?? fullCommands);
  if (kind === 'reused' && setup.sameAsQuick)
    return { status: 'unverified', missing, why: 'the batch reused its tasks\' green gates, so the tip itself has no gate verdict' };
  if (!covered) return { status: 'unchecked', missing, why: null };
  if (kind === 'full') return { status: 'green', missing, why: null };
  const start = state.gate_start ?? state.base_before;
  const last = [health?.current, ...[...(health?.history ?? [])].reverse()].find((e) => e?.tip && e.tip === start);
  if (last?.status === 'green') return { status: 'green', missing, why: null };
  return { status: 'unverified', missing, why: `the quick gate tested only what changed since ${short(start)}, which is not recorded green` };
}

/**
 * BATCH-LOCK-TIDY-1: the commit a batch gate picks its tests from when the base head is unverified because it was never
 * tested as a whole (a reused batch or merge): the newest green commit before it (lib/baseHealth.js greenBase, the base
 * check's own rule). Its green then covers everything since that commit, so the base is green again (batchBaseVerdict)
 * and the next batch may reuse gates. null (the base head) for any other verdict, with no green commit to start from, and
 * when a check since that commit stopped at its time budget: the wider run would stop there too. Pure apart from isAncestor.
 * @returns {string|null}
 */
function gateStartOf({ health, head, isAncestor }) {
  const now = health?.current;
  if (!head || now?.tip !== head || now.status !== 'unverified' || now.timed_out) return null;
  const green = require('./baseHealth.js').greenBase(health, head, isAncestor);
  if (!green || health.history.slice(health.history.indexOf(green)).some((e) => e?.timed_out)) return null;
  return green.tip;
}

/**
 * BATCH-FAST-1: the first line of a plan. Green gates may be reused, which only the run itself asks; `canReuse` false (a
 * full gate set, gate evidence off, a before.merge hook: cli/merge.mjs reuseOff) says one gate run instead. Pure.
 */
const planLine = ({ ids, base, head, canReuse = true }) =>
  `BATCH ${ids.join(' ') || '(none)'} on ${base} ${short(head)}: ` +
  (canReuse ? `at most one gate run for ${ids.length} merge(s), none when their green gates can be reused.` : `one gate run for ${ids.length} merge(s).`);

/** BATCH-FAST-1: the closing words on the gate of a landed batch: which one, how long, why. An older state has no `sec`. Pure. */
function gateUsedText({ gate_runs: runs, gate_kind: kind = 'full', gate_sec: sec = null, gate_why: why = null } = {}) {
  const took = sec == null ? '' : ` in ${sec < 90 ? `${sec} s` : mins(sec)}`;
  const what = kind === 'reused' ? 'no new gate run (reused the tasks\' green quick gates)' : `${runs ?? '?'} ${kind} gate run(s)`;
  return `${what}${took}${why ? `: ${why}` : ''}`;
}

/**
 * The cost rule for a chain: sum(share) x Q against COST_FACTOR x F. A share that is not known counts as a full pick (1).
 * pays: true, false, or null when Q or F is not known (the rule is not checked then). BATCH-FAST-1: a batch whose gate is
 * quick (`kind`) runs at most one quick gate over the picks of all, never more than one per task, so it always pays. Pure.
 * @param {{ shares: (number|null)[], Q: number|null, F: number|null, kind?: 'quick'|'full' }} x
 */
function batchCost({ shares, Q, F, kind = 'full' }) {
  const sum = (shares ?? []).reduce((t, s) => t + (s == null ? 1 : s), 0);
  if (kind === 'quick') {
    if (!(Q > 0)) return { sum, solo: null, batch: null, pays: true, text: 'at most one quick gate run for the whole batch' };
    const [solo, batch] = [sum * Q, Math.min(1, sum) * Q];
    return { sum, solo, batch, pays: true, text: `picks ${sum.toFixed(2)} x quick ${mins(Q)} = ${mins(solo)} one at a time, at most ${mins(batch)} in one quick gate` };
  }
  if (!(Q > 0) || !(F > 0)) return { sum, solo: null, batch: null, pays: null, text: 'no quick or full run times in test-runs.jsonl: the cost rule was not checked' };
  const solo = sum * Q;
  const batch = COST_FACTOR * F;
  const pays = solo >= batch;
  return {
    sum, solo, batch, pays,
    text: `picks ${sum.toFixed(2)} x quick ${mins(Q)} = ${mins(solo)} ${pays ? '>=' : '<'} ${COST_FACTOR} x full ${mins(F)} = ${mins(batch)}`,
  };
}

/**
 * The one verdict line of a plan: `BATCH <ids> (<why>)` or `SOLO <ids> (<why>)`. SOLO when the chain is under minSize or
 * the cost rule says the solo quick gates are cheaper, or when the batch gate cannot fit in its time limit (`over`,
 * overTimeLimit); BATCH otherwise (also when the rule could not be checked). Pure.
 */
function verdictLine({ ids, cost, minSize = DEFAULTS.minSize, over = null }) {
  const list = (ids ?? []).join(' ') || '(none)';
  if ((ids ?? []).length < minSize) return `SOLO ${list} (a batch needs ${minSize} in the chain)`;
  if (over) return `SOLO ${list} (${over})`;
  if (cost?.pays === false) return `SOLO ${list} (${cost.text}: solo quick gates are cheaper)`;
  if (cost?.pays === true) return `BATCH ${list} (${cost.text})`;
  return `BATCH ${list} (one gate run for ${ids.length}; ${cost?.text ?? 'the cost rule was not checked'})`;
}

/**
 * The pulse trigger (BM-1 section 2): eligible >= 3, or >= 2 with the review column at maxReview, and the cost rule
 * holds (not just unknown). Pure.
 */
function batchTrigger({ eligible, review, maxReview, cost }) {
  const enough = eligible >= 3 || (eligible >= 2 && maxReview != null && review >= maxReview);
  return Boolean(enough && cost?.pays === true);
}

// ---- Auto batch (AUTO-BATCH) -------------------------------------------------------------------------------------------
//
// The owner (10.12): when merges pile up, the pulse should start the batch merge itself, as a setting with a value.
// merge.autoBatch N: more than N tasks ready to merge starts one run; 0 turns it off. The run is the CLI's own flow
// (merge --batch --plan, merge --batch, merge <id>), so every check of a merge still holds; this part only decides when
// to start, keeps two runs apart (the lock file) and starts once per set of ready tasks on one base head (the memory).
// Kept apart from the batch rules above, so changes to those merge cleanly.

/** merge.autoBatch when it is missing or not a whole number from 0 to AUTO_MAX. */
const AUTO_DEFAULT = 0; // off until the batch path guards (RV-BM1, RV-BM2) are on main; the owner then sets 3
const AUTO_MAX = 50;
/** One gate run of the batch (cli/merge.mjs BATCH_TIMEOUT_MS.gate). */
const AUTO_GATE_MS = 3 * 60 * 60 * 1000;
/**
 * How long one auto step may run: maxRounds gates and one more for the culprit search, plus half an hour. Before, a
 * fixed 3 h killed a batch step part-way (audit 11.12).
 */
function autoStepMs(cfg = {}) {
  return AUTO_GATE_MS * (setupOf(cfg).maxRounds + 1) + 30 * 60 * 1000;
}
/**
 * A lock older than this is stale even when its pid is alive (a reused pid). It is refreshed per step, so it must be
 * above the longest step (maxRounds at most 5): 3 h × 6 + 1 h.
 */
const AUTO_STALE_MS = AUTO_GATE_MS * 6 + 60 * 60 * 1000;
/** A lock file that cannot be read yet (just created, not written) counts as held for this long. */
const AUTO_FRESH_MS = 60 * 1000;
const AUTO_LOCK = 'auto-batch.lock';
const AUTO_MEMORY = 'auto-batch.json';
/**
 * cicd-RV9 (BM-LOCK-SHORT-1 review): one `merge --batch` at a time packs, gates and lands. The merge lock is held only
 * at the fast-forward now, so without this two batch runs could overlap and overwrite each other's
 * merge-batch-gates-N.log, which the gate verdict reads. A solo merge never takes it.
 */
const BATCH_RUN_LOCK = 'batch-run.lock';

/** The stop text for a `merge --batch` while another batch run holds BATCH_RUN_LOCK (`held` from takeAutoLock). Pure. */
function batchRunHeldText(held, { cli = 'ravenseat' } = {}) {
  const who = held?.pid ? `pid ${held.pid}${held.at ? `, since ${held.at}` : ''}` : 'a run that is just starting';
  return `Another merge --batch is running (${who}): one batch at a time packs, gates and lands. Wait for it, then run ${cli} merge --batch again. Nothing was done.`;
}

/** The threshold: merge.autoBatch as a whole number from 0 (off) to AUTO_MAX, else the default 0 (off). Pure. */
function autoBatchOf(cfg = {}) {
  const v = cfg?.merge?.autoBatch;
  return isInt(v, 0, AUTO_MAX) ? v : AUTO_DEFAULT;
}

/** The tip receive last read for a task: the newest attempt's delivered_sha, else the tip of its gate record. Pure. */
function receivedTip(o) {
  const att = [...(o?.attempts ?? [])].reverse().find((x) => x && typeof x.delivered_sha === 'string' && x.delivered_sha);
  return att?.delivered_sha ?? (typeof o?.gate_check?.tip === 'string' ? o.gate_check.tip : null);
}

/**
 * Why a PARTIAL delivery keeps a task out of a batch, or null when the last delivery was not PARTIAL. A later round that
 * delivered (f.unreceived: the status of its report, not received yet) or moved the branch past the tip receive read
 * is named "receive it first": the PARTIAL verdict is stale then, and receive decides anew. Pure.
 * @param {object} o the task
 * @param {{ tip?: string|null, unreceived?: string|null }} f
 */
function partialReason(o, f = {}) {
  if (!o?.delivered_partial) return null;
  if (f.unreceived) return `a later round delivered ${f.unreceived} after the PARTIAL one and is not received yet (receive it first)`;
  const read = receivedTip(o);
  if (read && f.tip && f.tip !== read)
    return `its branch moved past the PARTIAL delivery receive read (${short(read)}): a later round is not received yet (receive it first)`;
  return 'the last delivery was PARTIAL';
}

/**
 * Whether a task counts as ready to merge for the auto batch: in review, received (no newer delivery waiting, not a
 * PARTIAL), the quick gate green on exactly its branch tip, and no open block. The merge itself checks everything else
 * (eligibility, the solo merge's checks); this is only the count that starts a run. Pure.
 * @param {object} o the task
 * @param {{ tip?: string|null, unreceived?: string|null, blockCode?: string|null, gate?: string|null }} f
 *   gate: tipGate's fact for the tip from the evidence store (null or left out when evidence is off).
 * @returns {{ ok: boolean, reason: string|null }}
 */
function mergeReady(o, f = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!o || o.status !== 'review') return no(`status ${o?.status ?? 'unknown'}, not review`);
  if (RH.mergeHeld(o)) return no(`${RH.holdText(o)} (ravenseat continue ${o.id} first)`);
  const unreceived = awaitingReceiveReason(o);
  if (unreceived) return no(unreceived);
  if (!f.tip) return no('its branch does not exist');
  if (f.unreceived) return no(`a delivery (${f.unreceived}) is not received yet`);
  const partial = partialReason(o, f);
  if (partial) return no(partial);
  if (f.blockCode) return no(`an open block (${f.blockCode})`);
  // RV-BM2: a receive gate deferred or stopped at its budget on this tip counts too (the batch gate decides it).
  if ((o.gate_check?.ok !== true || o.gate_check.tip !== f.tip) && !recordWaived(o, f.tip)) return no('no green quick gate on its tip');
  // BM-AUDIT-2 (P1-4.1): the evidence store has the last word over receive's record (tipGate on the store, as batchFacts
  // reads it): a red entry on the tip after a deferred or timed-out receive gate is not ready, so no run starts for it.
  if (f.gate === 'red') return no('the gate evidence on its tip is red');
  return { ok: true, reason: null };
}

/** The once-key of a run: the ready ids (sorted) and the base head. Pure. */
const autoKey = (ids, base) => `${[...(ids ?? [])].sort().join(',')}@${short(base) || '-'}`;

/** BATCH-CLOG-1: the memory's `runs` (batchRunTracker), only the entries with the shape the rules below read. Pure. */
const batchRuns = (memory) =>
  (Array.isArray(memory?.runs) ? memory.runs : []).filter((r) => r && typeof r === 'object' && typeof r.base === 'string' && Array.isArray(r.ids));

/**
 * BATCH-CLOG-1: what the batches that ran on this base head and did not land there hold back. The once-key names every
 * ready task, so one more ready task made a new key and the same packed five ran again; this goes by the packed tasks.
 *   * all: why no batch starts on this head at all (one hit the time limit, or was stopped): single merges next.
 *   * out: the tasks that are not batched again on this head. Every task of a run with no verdict (also one whose process
 *     died), and the tasks of a red run while all of them are still ready (a culprit taken out makes it another batch).
 *   * noVerdict: whether a task that is ready now was in a run with no verdict. Pure.
 * @returns {{ all: string|null, out: Set<string>, noVerdict: boolean }}
 */
function batchHold(memory, base, ready = []) {
  const here = batchRuns(memory).filter((r) => r.base === (short(base) || '-'));
  const names = (r) => (r.ids.length ? `the batch of ${r.ids.join(' ')}` : 'a batch');
  const whole = here.find((r) => r.end === 'timeout' || r.end === 'stopped');
  const all = !whole ? null : whole.end === 'timeout' ? `${names(whole)} hit the gate's time limit on this base head` : `${names(whole)} was stopped on this base head`;
  const red = here.filter((r) => r.end === 'red' && r.ids.every((id) => ready.includes(id)));
  const open = here.filter((r) => r.end !== 'red');
  return { all, out: new Set([...red, ...open].flatMap((r) => r.ids)), noVerdict: open.some((r) => r.ids.some((id) => ready.includes(id))) };
}

/** The reason of the 'single' state for tasks held out of a new batch (batchHold `out`). Pure. */
const heldOutWhy = (ids) => `${ids.join(' ')} ran in a batch that did not land on this base head`;

/**
 * Whether the pulse starts an auto batch run now. `ids` is set when the run takes fewer than every ready task. A set
 * started before on this base head (the memory's key, or one it tried earlier) is not started again. Pure.
 * @param {{ threshold: number, ready: string[], lock?: object|null, memory?: { key?: string, tried?: string[], runs?: object[] }|null, base?: string|null }} x
 * @returns {{ start: boolean, key: string|null, state: 'off'|'below'|'running'|'single'|'once'|'start', why: string, ids?: string[] }}
 */
function autoBatchDecision({ threshold, ready = [], lock = null, memory = null, base = null }) {
  if (!(threshold > 0)) return { start: false, key: null, state: 'off', why: 'merge.autoBatch is 0 (off)' };
  const hold = batchHold(memory, base, ready);
  if (hold.all && ready.length && !lock) return { start: false, key: null, state: 'single', why: hold.all, ids: [...ready] };
  if (ready.length <= threshold)
    return { start: false, key: null, state: 'below', why: `${ready.length} ready to merge, a run starts above ${threshold}` };
  const key = autoKey(ready, base);
  if (lock) return { start: false, key, state: 'running', why: `a run is going (pid ${lock.pid ?? '?'} since ${lock.at ?? '?'})` };
  const started = (k) => memory?.key === k || (Array.isArray(memory?.tried) && memory.tried.includes(k));
  if (started(key) && !hold.noVerdict) return { start: false, key, state: 'once', why: 'a run was started once already for these tasks on this base head' };
  const held = ready.filter((id) => hold.out.has(id));
  if (!held.length) return { start: true, key, state: 'start', why: `${ready.length} ready to merge, over merge.autoBatch ${threshold}` };
  const fresh = ready.filter((id) => !hold.out.has(id));
  if (fresh.length <= threshold) return { start: false, key: null, state: 'single', why: heldOutWhy(held), ids: held };
  const next = autoKey(fresh, base);
  if (started(next)) return { start: false, key: next, state: 'once', why: 'a run was started once already for these tasks on this base head', ids: fresh };
  return { start: true, key: next, state: 'start', why: `${fresh.length} ready to merge, over merge.autoBatch ${threshold}`, ids: fresh };
}

/** BATCH-CLOG-1: the pulse's line when no batch may start: why, and the single merges in delivery order. Pure. */
function singleMergesLine({ ready, why, cli = 'ravenseat' }) {
  const [first, ...rest] = ready;
  return `NO NEW BATCH: ${why}. Next, one at a time: ${cli} merge ${first} --wait${rest.length ? `, then the same for ${rest.join(' ')}` : ''}.`;
}

// ---- Auto merge of one (AUTO-MERGE-ONE-1, owner review 16.12) --------------------------------------------------------
//
// At or below merge.autoBatch the batch waits, and a clean receive used to wake the orchestrator only to type
// `merge <id> --wait`. Under autonomy.transitions safe or full the pulse merges one such task itself, through the auto
// batch's own run (`merge --auto-batch-run <id>`: its lock, its once-memory with the tried keys of HF2-GATE B2f, the
// plan, then `merge <id> --without-fill`), and only a task that passes the guards below. Anything else keeps the wake.

/**
 * Why one ready task must not be merged by the pulse alone, or null when it may. Stricter than mergeReady: a green quick
 * gate on exactly its tip (receive's record, and the evidence store green when it has a word: a deferred, timed-out or
 * stale gate leaves the merge to a person), no open review item, no open wiring item, no merge hold, no open block, not
 * D+ and not PARTIAL. AUTO-MERGE-REVIEW-1: with chosen reviewers, each has reported on this tip (lib/autonomy.js
 * mergeDoubt) and no report holds an open finding, registered or not. Pure.
 * @param {object} o the task
 * @param {{ tip?: string|null, gate?: string|null, blockCode?: string|null, reports?: object[]|null, launched?: string|null }} f
 *   gate: tipGate's fact (null: evidence off); reports: the reviewer reports (null or left out: not read, a refusal with
 *   chosen reviewers); launched: why a task a launcher started waits for a merge by hand (cli/pulse/act.mjs withReports)
 */
function autoOneRefusal(o, f = {}) {
  if (!o || o.status !== 'review') return `status ${o?.status ?? 'unknown'}, not review`;
  if (RH.mergeHeld(o)) return `${RH.holdText(o)}: a merge hold`;
  if (o.class === 'D+') return 'class D+ is merged by a person';
  if (o.delivered_partial) return 'the last delivery was PARTIAL';
  if (f.blockCode) return `an open block (${f.blockCode})`;
  if (f.receiving) return f.receiving;
  if (f.launched) return f.launched;
  if (!f.tip) return 'its branch does not exist';
  const open = (list) => (Array.isArray(list) ? list : []).filter((x) => x?.status === 'open').length;
  const review = open(o.review_items);
  if (review) return `${review} open review item(s)`;
  const wiring = open(o.wiring);
  if (wiring) return `${wiring} open wiring item(s)`;
  if (o.gate_check?.ok !== true || o.gate_check.tip !== f.tip) return 'no green quick gate proof on its tip';
  if (f.gate != null && f.gate !== 'green') return `the gate evidence on its tip is ${f.gate}, not green`;
  const AU = require('./autonomy.js');
  const doubt = AU.mergeDoubt(o, f);
  if (doubt) return doubt;
  // A merge registers the findings only after the pulse decided, so a finding still only in a report counts as open here.
  if (o.review_reviewers?.length) {
    const found = open(AU.itemsAfterRegistration(o, f.reports));
    if (found) return `${found} open review item(s) in the reviewer reports`;
  }
  return null;
}

/**
 * AUTO-MERGE-REVIEW-1: the ready tasks (cli/pulse/collect.mjs autoReadyFacts, with `reports`) the automatic batch may
 * count and run: `facts` without those whose receive still runs (the fact `receiving`, BATCH-SAFE-PACK-1), those a launcher
 * started (the fact `launched`, PLUGIN-DECIDE-2) or whose chosen reviewers have not all reported on the tip
 * (lib/autonomy.js mergeDoubt), and those as `left`, each with its reason. Pure.
 * @returns {{ facts: object[], left: { id: string, tip: string|null, reason: string }[] }}
 */
function autoReviewed(facts) {
  const out = { facts: [], left: [] };
  for (const c of Array.isArray(facts) ? facts : []) {
    const reason = c?.receiving ?? c?.launched ?? require('./autonomy.js').mergeDoubt(c?.task, c ?? {});
    if (reason) out.left.push({ id: c.id, tip: c.tip ?? null, reason });
    else out.facts.push(c);
  }
  return out;
}

/**
 * Whether the pulse merges one task by itself now, and which one. `candidates` are the tasks ready to merge (mergeReady),
 * oldest delivery first, each { id, task, tip, gate, blockCode }; `batch` is the auto batch decision's state: only
 * 'below' (at or under merge.autoBatch) and 'single' (no new batch on this base head) leave room, any other state is the
 * batch's own. The first candidate that passes
 * autoOneRefusal and was not started once on this base head (the memory's key or its tried keys) is the one. Pure.
 * @returns {{ start: boolean, id: string|null, tip: string|null, key: string|null, state: 'off'|'batch'|'running'|'once'|'none'|'start', why: string, skips: { id: string, tip: string|null, reason: string }[] }}
 */
function autoOneDecision({ mode = 'off', batch = 'off', maxTracks = 0, candidates = [], lock = null, memory = null, base = null }) {
  const out = (state, why, extra = {}) => ({ start: false, id: null, tip: null, key: null, state, why, skips: [], ...extra });
  if (mode !== 'safe' && mode !== 'full') return out('off', 'autonomy.transitions is off');
  if (maxTracks > 0) return out('batch', 'merge.maxTracks decides the batches');
  if (batch !== 'below' && batch !== 'single') return out('batch', `the auto batch decides (${batch})`);
  if (lock) return out('running', `a run is going (pid ${lock.pid ?? '?'} since ${lock.at ?? '?'})`);
  const tried = new Set([memory?.key, ...(Array.isArray(memory?.tried) ? memory.tried : [])].filter(Boolean));
  const skips = [];
  let once = null;
  for (const c of Array.isArray(candidates) ? candidates : []) {
    const reason = autoOneRefusal(c?.task, c ?? {});
    if (reason) {
      skips.push({ id: c?.id ?? c?.task?.id ?? '?', tip: c?.tip ?? null, reason });
      continue;
    }
    const key = autoKey([c.id], base);
    if (tried.has(key)) {
      once ??= c.id;
      continue;
    }
    return { start: true, id: c.id, tip: c.tip ?? null, key, state: 'start', why: `one clean task ready to merge, autonomy.transitions ${mode}`, skips };
  }
  if (once) return out('once', `a merge of ${once} was started once already on this base head and did not land`, { skips, id: once });
  return out('none', 'no task passes the auto merge guards', { skips });
}

/**
 * The autonomy log row (lib/autonomyLog.js, step 'merge') for the end of an auto merge of one, so `ravenseat autonomy`
 * counts it (AUTONOMY-FINISH-1 counters): 'completed' on a green merge, 'failed' on any other exit, a 'skip' with the
 * plan's reason when the plan left the task to a person. null when the run was not a merge of one. Pure.
 * @param {{ one?: boolean, ids?: string[], tip?: string|null }|null} memory the run's memory (writeAutoMemory)
 * @param {{ steps: { command: string, code: number }[], left: { id: string, reason: string }[] }} result
 */
function autoOneEndRow(memory, { steps = [], left = [] } = {}) {
  if (!memory?.one || !Array.isArray(memory.ids) || memory.ids.length !== 1) return null;
  const id = memory.ids[0];
  const head = memory.tip ?? null;
  const step = steps.find((s) => String(s?.command ?? '').startsWith(`merge ${id} `));
  if (step) return { step: 'merge', task: id, head, kind: step.code === 0 ? 'completed' : 'failed', outcome: `merge ${id} exit ${step.code}` };
  const l = left.find((x) => x?.id === id);
  return { step: 'merge', task: id, head, kind: 'skip', reason: l?.reason ?? 'the plan merged nothing' };
}

/** A task id as the run takes it: a letter or digit first (never a dash, so never a flag), then letters, digits, _ . -. */
const TASK_ID = /^[A-Za-z0-9][\w.-]*$/;

/** The ids of `--auto-batch-run a,b,c`, or null when one is missing, empty or not a task id shape. Pure. */
function autoRunIds(value) {
  if (typeof value !== 'string' || !value) return null;
  const ids = value.split(',');
  return ids.length && ids.every((id) => TASK_ID.test(id)) ? ids : null;
}

/**
 * Why a run (merge --auto-batch-run) must not merge, or null. It merges only what the pulse decided: merge.autoBatch is
 * on, every id is a known task, the set is exactly the one the pulse started (the memory key, on the current base head),
 * and every task is still ready to merge (mergeReady, read again now) with every chosen reviewer reported (autoReviewed
 * on the facts). A merge of one (the memory's `one`, autoOneStep)
 * also re-checks what the pulse decided it on (KS-S35, autonomi-RV2 security L1): autonomy.transitions is still safe or
 * full and each task still passes autoOneRefusal (open review or wiring items, a merge hold, D+, PARTIAL, the proof on
 * its tip) on the facts read now. No facts for a run of one refuses (fail closed). Pure.
 * @param {{ ids: string[], threshold: number, known: string[], ready: string[], memory?: { key?: string, one?: boolean }|null,
 *   base?: string|null, mode?: string|null, facts?: { id: string, task: object, tip: string|null, gate?: string|null, blockCode?: string|null }[]|null }} x
 */
function autoRunRefusal({ ids, threshold, known = [], ready = [], memory = null, base = null, mode = null, facts = null }) {
  if (!Array.isArray(ids) || !ids.length || ids.some((id) => !TASK_ID.test(String(id)))) return 'the ids are not task ids';
  if (!(threshold > 0)) return 'merge.autoBatch is 0 (off)';
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length) return `unknown task(s) ${unknown.join(', ')}`;
  if (!memory?.key || memory.key !== autoKey(ids, base))
    return 'these ids on this base head are not the set the pulse started (auto-batch.json)';
  const waiting = ids.filter((id) => !ready.includes(id));
  if (waiting.length) return `not ready to merge any more: ${waiting.join(', ')}`;
  // BATCH-SAFE-PACK-1: a receive that started after the pulse chose the set refuses no run of several: merge --batch asks
  // for it again per task and leaves only that one out. A merge of one is refused below (autoOneRefusal).
  const unreviewed = autoReviewed((Array.isArray(facts) ? facts : []).map((c) => ({ ...c, receiving: null }))).left.find((x) => ids.includes(x.id));
  if (unreviewed) return `${unreviewed.id} may not merge by itself: ${unreviewed.reason}`;
  if (memory.one === true) {
    if (mode !== 'safe' && mode !== 'full') return `autonomy.transitions is ${mode ?? 'unknown'} now; a merge of one needs safe or full`;
    for (const id of ids) {
      const c = (Array.isArray(facts) ? facts : []).find((x) => x?.id === id);
      if (!c) return `the auto merge guards could not be read again for ${id}`;
      const reason = autoOneRefusal(c.task, c);
      if (reason) return `${id} no longer passes the auto merge guards: ${reason}`;
    }
  }
  return null;
}

/**
 * What runAutoBatch hands autoRunRefusal from the pulse's facts (cli/pulseCheck.mjs autoReadyFacts): the ready ids, the
 * facts themselves (for a merge of one) and the autonomy mode now. Pure.
 * @param {{ id: string }[]} facts
 * @param {string|null} mode lib/autonomy.js modeOf
 */
function autoRunFacts(facts, mode) {
  const list = Array.isArray(facts) ? facts : [];
  return { ready: list.map((c) => c?.id).filter(Boolean), facts: list, mode: mode ?? null };
}

/**
 * Whether the pulse runs the auto batch in its own process instead of starting it detached: only the tests' seam
 * RAVENSEAT_AUTO_BATCH=inline, and only under the test runner (VITEST set). Outside it the variable is ignored, so an
 * inherited value can never turn the read-only pulse-check into a process that merges. Pure.
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} env
 */
function autoInline(env) {
  const vitest = String(env?.VITEST ?? '').trim().toLowerCase();
  return env?.RAVENSEAT_AUTO_BATCH === 'inline' && vitest !== '' && vitest !== 'false' && vitest !== '0';
}

/**
 * Whether a process id is alive: lib/pidIdentity.js pidAlive (signal 0; ESRCH dead, any other error alive, so an
 * unclear answer never takes a lock over).
 */
const pidAlive = (pid) => require('./pidIdentity.js').pidAlive(pid);

/**
 * AUD-B6-3 (audit bolk 6, 2.6): whether the run a lock names is still that run: lib/pidIdentity.js holderAlive with
 * the lock's `started` (its take time; an older lock without it: `at`, which only moves forward on a refresh by the
 * holder itself). A live pid that started after it (a reused pid, read where that is cheap) or a holder from before the
 * last boot is dead, so the lock is taken over without waiting AUTO_STALE_MS. No lock (a temp file's pid): the pid only.
 * `identity`: holderAlive's injected options (tests).
 */
function lockAlive(pid, lock = null, identity = {}) {
  return require('./pidIdentity.js').holderAlive({ pid, started: lock?.started ?? lock?.at ?? null }, identity);
}

/** The alive(pid, lock) a lock reader uses: the caller's own (tests), else lockAlive with `identity`. */
const aliveOf = (alive, identity) => (typeof alive === 'function' ? alive : (pid, lock) => lockAlive(pid, lock, identity ?? {}));

/**
 * The lock file: the auto batch's (AUTO_LOCK) by default; `name` BATCH_RUN_LOCK is the one-batch-at-a-time lock of
 * `merge --batch` itself (cicd-RV9), with the same create, stale and release rules.
 */
const autoLockFile = (folder, name = AUTO_LOCK) => path.join(folder, name);

/** The holder a lock file's text names, or null when it is stale (see readAutoLock). Pure apart from alive(). */
function lockHolder(text, mtime, { now, alive }) {
  let lock = null;
  try {
    lock = JSON.parse(text);
  } catch {
    lock = null;
  }
  if (!lock || typeof lock !== 'object') return now - mtime < AUTO_FRESH_MS ? { pid: null, at: null, key: null } : null;
  const at = Date.parse(lock.at ?? '');
  if (!Number.isFinite(at) || now - at > AUTO_STALE_MS) return null;
  return alive(lock.pid, lock) ? { pid: lock.pid, at: lock.at, key: lock.key ?? null } : null;
}

/**
 * The lock of a run that holds it, or null: no file, a dead pid, or older than AUTO_STALE_MS. A file that cannot be read
 * yet counts as held while it is under AUTO_FRESH_MS old (a run that has just created it). AUD-B6-3: alive is
 * lockAlive (pid and start time) unless the caller gives `alive(pid, lock)`.
 * @returns {{ pid: number|null, at: string|null, key?: string|null }|null}
 */
function readAutoLock(folder, { now = Date.now(), alive = null, identity = null, name = AUTO_LOCK } = {}) {
  const file = autoLockFile(folder, name);
  try {
    return lockHolder(fs.readFileSync(file, 'utf8'), fs.statSync(file).mtimeMs, { now, alive: aliveOf(alive, { now, ...identity }) });
  } catch {
    return null; // no lock
  }
}

/**
 * Moves a stale lock out of the way: a rename to a name of its own (atomic, so of two runs that both found it stale only
 * one moves it), then a second look at what was moved. A lock that turned live in between (another run took it over
 * first) is put back with a link that never overwrites, and reported as held. Returns the holder or null (moved).
 */
function moveStaleLock(file, { pid, now, alive }) {
  const aside = `${file}.stale-${pid}-${now}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    // Through stateFile.js renameWithRetry (a Windows lock retried; ENOENT, the lock gone already, is not).
    require('./stateFile.js').renameWithRetry(file, aside);
  } catch {
    return null; // gone already: the next create decides
  }
  let holder = null;
  try {
    holder = lockHolder(fs.readFileSync(aside, 'utf8'), fs.statSync(aside).mtimeMs, { now, alive });
    if (holder) fs.linkSync(aside, file);
  } catch {
    // error-ignored: a link that finds a new lock in place leaves that one; its holder sees the change on its refresh
  }
  try {
    fs.rmSync(aside, { force: true });
  } catch {
    // error-ignored: a leftover aside file is never read as the lock
  }
  return holder;
}

/** A temp file of its own next to `file` (pid, time and a random part, so two writers never share one). */
const tempOf = (file) => `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * BM-AUDIT-2 (P1-4.3): writes `text` whole to a temp file, then puts it in place with a rename (lib/stateFile.js
 * renameWithRetry: a Windows lock is retried), so a reader sees the old file or the new one, never half of one. The
 * temp file is removed on any failure. `rename` (tests): renameWithRetry's options.
 */
function writeWhole(file, text, rename) {
  const tmp = tempOf(file);
  try {
    fs.writeFileSync(tmp, text);
    require('./stateFile.js').renameWithRetry(tmp, file, rename);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * BM-AUDIT-2 (P1-4.3): an exclusive create of `file` with `text` that is whole from the first moment: the temp file is
 * written first, then hard-linked to the name (a link never overwrites: EEXIST when the file is there, as the 'wx' flag).
 * Where links are not supported, the 'wx' create as before.
 */
function createWhole(file, text) {
  const tmp = tempOf(file);
  try {
    fs.writeFileSync(tmp, text);
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if (e?.code === 'EEXIST') throw e;
      fs.writeFileSync(file, text, { flag: 'wx' }); // no hard links on this file system
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * BM-AUDIT-2 review L2: the temp files a writer killed between its write and its clean-up left next to `names`
 * (writeWhole and createWhole name them `<name>.tmp-<pid>-...`), removed when that pid is no longer alive. A live
 * writer's temp file (this process's too) is left alone. Returns how many were removed. Never throws.
 */
function sweepTemps(folder, names, { alive = pidAlive } = {}) {
  let list;
  try {
    list = fs.readdirSync(folder);
  } catch {
    return 0; // error-ignored: no folder, nothing left behind
  }
  let removed = 0;
  for (const f of list) {
    const base = names.find((x) => f.startsWith(`${x}.tmp-`));
    if (!base) continue;
    const pid = Number(/^(\d+)-/.exec(f.slice(base.length + '.tmp-'.length))?.[1]);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || alive(pid)) continue;
    try {
      fs.rmSync(path.join(folder, f), { force: true });
      removed++;
    } catch {
      // error-ignored: a temp file still in use is tried again on the next take
    }
  }
  return removed;
}

/**
 * Takes the lock for one run (an exclusive create, so two runs never both get it). A stale lock (readAutoLock null) is
 * moved aside (moveStaleLock) and the create tried once more. The run checks it still holds the lock before each step
 * (refreshAutoLock), so a takeover race costs at most the step under way. Temp files a killed run left are swept first.
 * @returns {{ ok: true }|{ ok: false, held: object|null, error?: string }}
 */
function takeAutoLock(folder, { pid = process.pid, now = Date.now(), key = null, alive: given = null, identity = null, name = AUTO_LOCK } = {}) {
  const file = autoLockFile(folder, name);
  const alive = aliveOf(given, { now, ...identity });
  // AUD-B6-3: `started` stays as taken (refreshAutoLock moves only `at`), the start time lockAlive checks a pid against.
  const stamp = new Date(now).toISOString();
  const body = JSON.stringify({ pid, at: stamp, started: stamp, key });
  sweepTemps(folder, [name, AUTO_MEMORY], { alive });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(folder, { recursive: true });
      createWhole(file, body);
      return { ok: true };
    } catch (e) {
      if (e?.code !== 'EEXIST') return { ok: false, held: null, error: String(e?.message ?? e) };
    }
    const held = readAutoLock(folder, { now, alive, name });
    if (held) return { ok: false, held };
    const back = moveStaleLock(file, { pid, now, alive });
    if (back) return { ok: false, held: back };
  }
  return { ok: false, held: readAutoLock(folder, { now, alive, name }) };
}

/** Removes the lock, only when this pid holds it (a stale lock another run took over is left alone). */
function releaseAutoLock(folder, { pid = process.pid, name = AUTO_LOCK } = {}) {
  const file = autoLockFile(folder, name);
  try {
    const lock = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (lock?.pid !== pid) return false;
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false; // error-ignored: no lock, or not readable: nothing of ours to remove
  }
}

/**
 * Moves the lock's time to now, only when this pid holds it (a long run stays under AUTO_STALE_MS per step), and says
 * how it went (BATCH-LOCK-REFRESH-1: a lock file that was busy for a moment read as a lost lock and stopped the batch):
 *   renewed: written. lost: no lock file, another pid's, or no lock in it.
 *   kept: the write failed (`code`), and a fresh read still names this pid within AUTO_STALE_MS, so no run may take it.
 *   stale: as kept, but its old time is past AUTO_STALE_MS (or no time), so another run may take it over.
 *   unreadable: the file is there and cannot be read (`code`), so whose it is is not known.
 * `rename` (tests): renameWithRetry's options. Never throws.
 * @returns {{ state: 'renewed'|'lost'|'kept'|'stale'|'unreadable', code: string|null }}
 */
function renewAutoLock(folder, { pid = process.pid, now = Date.now(), name = AUTO_LOCK, rename } = {}) {
  const file = autoLockFile(folder, name);
  /** { lock } when it is this pid's, else { stop }: the answer to give. */
  const own = () => {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      return { stop: e?.code === 'ENOENT' ? { state: 'lost', code: null } : { state: 'unreadable', code: e?.code ?? null } };
    }
    try {
      const lock = JSON.parse(text);
      if (lock?.pid === pid) return { lock };
    } catch {
      // error-ignored: no lock in the file is not this pid's lock
    }
    return { stop: { state: 'lost', code: null } };
  };
  const before = own();
  if (before.stop) return before.stop;
  try {
    writeWhole(file, JSON.stringify({ ...before.lock, at: new Date(now).toISOString() }), rename);
    return { state: 'renewed', code: null };
  } catch (e) {
    const after = own();
    if (after.stop) return after.stop;
    const at = Date.parse(after.lock.at ?? '');
    const fresh = Number.isFinite(at) && now - at <= AUTO_STALE_MS; // lockHolder's own rule
    return { state: fresh ? 'kept' : 'stale', code: e?.code ?? null };
  }
}

/** renewAutoLock as true (written) or false, for a caller that needs no more. */
const refreshAutoLock = (folder, o) => renewAutoLock(folder, o).state === 'renewed';

/**
 * AUD-B6-3 (audit bolk 6, 2.6): releases this pid's lock when the process exits (process.exit, a die, the end of the
 * event loop), not only in a `finally` a process.exit skips, so the next run never waits on a lock nobody holds.
 * releaseAutoLock removes only this pid's lock and never throws. Returns the off switch (removes the listener).
 * `proc` (tests): an emitter with on/off, default process.
 */
function releaseOnExit(folder, { pid = process.pid, name = AUTO_LOCK, proc = process } = {}) {
  const release = () => releaseAutoLock(folder, { pid, name });
  proc.on('exit', release);
  return () => proc.off('exit', release);
}

/**
 * AUD-B6-3 (audit bolk 6, 2.2): the merge guard stop of a task whose tip raises a ratchet baseline (lib/ratchetMerge.js
 * raises), or null. The task merges solo, where the solo merge's own check asks as today: no new refusal. Pure.
 * @param {{ path: string }[]} raised
 */
function baselineStop(raised) {
  if (!Array.isArray(raised) || !raised.length) return null;
  return `it raises a ratchet baseline (${raised.slice(0, 3).map((r) => r.path).join(', ')}${raised.length > 3 ? ', ...' : ''}), the owner's call`;
}

/**
 * AUD-B6-3 (audit bolk 6, 2.8): lands a green batch tip on the base. With the base checked out, through the shared
 * fast-forward (cli/merge/mergeChecks.mjs fastForward: a time limit, and a retry on a lock or a busy index); else an
 * update-ref from the base the batch was packed on (never over a moved base). { ok, why } (why: git's first line).
 * @param {{ onBase: boolean, tip: string, baseRef: string, baseBefore: string }} x
 * @param {{ fastForward: (sha: string) => { ok: boolean, why: string|null },
 *   updateRef: (ref: string, sha: string, old: string) => { code: number, out?: string, err?: string } }} io
 */
function landBatchTip({ onBase, tip, baseRef, baseBefore }, { fastForward, updateRef }) {
  if (onBase) {
    const ff = fastForward(tip);
    return { ok: ff?.ok === true, why: ff?.ok === true ? null : String(ff?.why ?? 'the fast-forward failed') };
  }
  const r = updateRef(baseRef, tip, baseBefore);
  return { ok: r?.code === 0, why: r?.code === 0 ? null : String(r?.err || r?.out || 'update-ref failed').trim().split('\n')[0] };
}

/** The memory of the last start ({ key, at, ids }), or null. */
function readAutoMemory(folder) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(folder, AUTO_MEMORY), 'utf8'));
    return m && typeof m === 'object' ? m : null;
  } catch {
    return null;
  }
}

/** How many earlier keys on one base head the memory keeps (HF2-GATE B2f: `tried`). */
const AUTO_TRIED_KEEP = 20;

/**
 * HF2-GATE (B2f): the keys started before on the same base head as `key`: the earlier memory's tried list and key, when
 * they are on that base head (autoKey ends in @<base>). A new base head starts an empty list. Pure.
 */
function triedKeys(prev, key) {
  const list = [...(Array.isArray(prev?.tried) ? prev.tried : []), prev?.key].filter((k) => k !== key && sameBase(k, key));
  return [...new Set(list)].slice(-AUTO_TRIED_KEEP);
}

/** Whether two keys (autoKey) are on one base head: the part from the last @. A key without one never matches. Pure. */
function sameBase(x, y) {
  const baseOf = (k) => (typeof k === 'string' && k.lastIndexOf('@') >= 0 ? k.slice(k.lastIndexOf('@')) : null);
  return baseOf(x) != null && baseOf(x) === baseOf(y);
}

/** BATCH-RETRY-GIVEBACK-1: how many times a start whose plan failed is given back for one key; the next one counts as made. */
const PLAN_RETRIES = 3;

/** How many plans failed for this key (the memory's `plan_fails`: { <key>: n }). Pure. */
function planFails(memory, key) {
  const n = memory?.plan_fails?.[key];
  return isInt(n, 1, Number.MAX_SAFE_INTEGER) ? n : 0;
}

/** The memory's failed plans on the base head of `key` (as triedKeys: a new base head starts anew), with one more for `add`. Pure. */
function planFailsOn(prev, key, add = null) {
  const kept = Object.keys(prev?.plan_fails ?? {}).filter((k) => k !== add && sameBase(k, key)).map((k) => [k, planFails(prev, k)]);
  return Object.fromEntries([...kept, ...(add != null ? [[add, planFails(prev, add) + 1]] : [])].slice(-AUTO_TRIED_KEEP));
}

/** How long a write of the memory waits for its lock, as the other small state files (lib/awayMode.js). */
const MEMORY_LOCK_WAIT_MS = 2000;

/**
 * BATCH-SAFE-PACK-1: runs fn (a read, change and write of AUTO_MEMORY) under the store lock (lib/store/index.js, re-entrant
 * in this process), so the pulse and a batch run never lose each other's rows. Throws when it is held longer than waitMs.
 */
function withMemoryLock(folder, fn, waitMs) {
  return require('./store/index.js').openStore({ folder, lockWaitMs: waitMs }).withLock(fn);
}

/**
 * Saves the memory of a start; false when it could not be written. HF2-GATE (B2f): it also keeps `tried`, the keys
 * started before on the same base head, so merge.maxTracks can pass over a batch that was run once and start the next
 * full one (lib/batchSlots.js decide) without going back and forth between two of them.
 * BATCH-CLOG-1: `runs` (batchRunTracker) stays through every write that does not bring its own, a memory given back too.
 * cicd-RV127: with `takesBack` (the key of a start) the write takes that start back, so the next pulse may make it again:
 * `memory` was read before the start, so its `runs` are old and the file's stay; a file that holds another key is another
 * start's and is left as it is (true). On false the start still counts as made (againText).
 * BATCH-RETRY-GIVEBACK-1: an empty `memory` given back keeps the file's tried list (without the key taken back), so an
 * earlier batch never runs again on this base head. `planFailed`: the start is taken back because its plan failed, which
 * counts one in `plan_fails` (planFails); the counts stay through every write on that base head.
 */
function writeAutoMemory(folder, memory, { waitMs = MEMORY_LOCK_WAIT_MS, takesBack = null, planFailed = false } = {}) {
  try {
    fs.mkdirSync(folder, { recursive: true });
    return withMemoryLock(folder, () => {
      // A memory given with its own tried list, or one going back to a key the last one had tried (the pulse's forget,
      // which writes the memory from before its start), is written as it is: a start that was taken back is not a try.
      const prev = readAutoMemory(folder);
      if (takesBack != null && prev?.key !== takesBack) return true;
      const back = Array.isArray(prev?.tried) && prev.tried.includes(memory?.key);
      const emptied = takesBack != null && memory?.key == null && !Array.isArray(memory?.tried);
      const tried = emptied
        ? (Array.isArray(prev.tried) ? prev.tried : []).filter((k) => k !== takesBack)
        : Array.isArray(memory?.tried) || back ? (memory?.tried ?? []) : triedKeys(prev, memory?.key);
      const { runs: own, plan_fails: ownFails, ...rest } = memory;
      const runs = (takesBack == null ? own : null) ?? batchRuns(prev);
      const fails = (takesBack == null ? ownFails : null) ?? planFailsOn(prev, takesBack ?? memory?.key, planFailed ? takesBack : null);
      const out = {
        ...rest, ...(tried.length ? { tried } : {}), ...(Object.keys(fails).length ? { plan_fails: fails } : {}), ...(runs.length ? { runs } : {}),
      };
      writeWhole(path.join(folder, AUTO_MEMORY), `${JSON.stringify(out, null, 2)}\n`);
      return true;
    }, waitMs);
  } catch {
    return false;
  }
}

/**
 * BATCH-CLOG-1: saves the memory of a start and reads it back. false when either fails: the pulse then starts nothing,
 * since a start nobody remembers would be made again by every pulse.
 */
function startMemory(folder, memory, { read = readAutoMemory } = {}) {
  return writeAutoMemory(folder, memory) && read(folder)?.key === memory.key;
}

/** What a run says about the next try after writeAutoMemory with takesBack: `again`, or that the start still counts. Pure. */
function againText(given, again) {
  return given ? again : `this start could not be taken back in ${AUTO_MEMORY} (its lock was held, or a file error), so the pulse starts these tasks again only when the set or the base changes`;
}

/** How many batch runs the memory keeps. */
const BATCH_RUNS_KEEP = 20;

/**
 * Puts `entry` in the memory's `runs` (in place of the one with its pid and start), and drops what no rule reads any more.
 * false when it could not be written, also when the lock (withMemoryLock) is not free in time.
 */
function saveBatchRun(folder, entry, { now = Date.now(), drop = () => false, waitMs = MEMORY_LOCK_WAIT_MS } = {}) {
  const same = (r) => r.pid === entry.pid && r.started === entry.started;
  const keep = (r) => r.base === entry.base || (r.end === 'timeout' && ranFor(r, now) < LIMIT_KEEP_MS);
  try {
    return withMemoryLock(folder, () => {
      const prev = readAutoMemory(folder) ?? {};
      const runs = [...batchRuns(prev).filter((r) => !same(r) && keep(r)), entry].filter((r) => !drop(r));
      return writeAutoMemory(folder, { ...prev, runs: runs.slice(-BATCH_RUNS_KEEP) }, { waitMs });
    }, waitMs);
  } catch {
    return false; // error-ignored: the caller says that the row is not there (batchRunTracker, stopBatch)
  }
}

/**
 * BATCH-CLOG-1: `merge --batch` writes its own run in the auto batch's memory, by hand or from the pulse: { base, ids (the
 * tasks packed now), end, kind, pid, started, gates (gate runs begun), est_s (one gate run), gate_s (a run at the limit) }.
 * It is written when the run begins (the tasks it may take) and before each gate run, with end 'running', so a run whose
 * process died is known too. `end`: 'timeout', 'no-verdict' (also when nothing came to a gate), 'red', or 'not-landed' (a green gate that did not land); `landed` removes the entry, and with it the
 * time limits earlier batches of that gate kind hit (this one fit).
 */
function batchRunTracker(folder, { base, kind, estSec = null, pid = process.pid, now = Date.now, waitMs = MEMORY_LOCK_WAIT_MS, say = (l) => console.log(l) }) {
  const entry = { base: short(base) || '-', ids: [], end: 'running', kind, pid, started: new Date(now()).toISOString(), gates: 0, est_s: estSec };
  let gateAt = null;
  let said = false;
  // A row that cannot be written never stops the batch: one line for the whole run.
  const save = (x = {}) => {
    const ok = saveBatchRun(folder, entry, { now: now(), waitMs, ...x });
    if (!ok && !said) {
      said = true;
      say(`BATCH ROW NOT SAVED: ${AUTO_MEMORY} could not be written (its lock was held, or a file error). The batch goes on without it.`);
    }
    return ok;
  };
  return {
    begin: (ids) => {
      entry.ids = [...ids];
      return save();
    },
    packed: (ids) => { entry.ids = [...ids]; },
    gateStarts: () => {
      gateAt = now();
      entry.gates++;
      return save();
    },
    gateEnded: (verdict) => {
      if (verdict?.timeout) entry.gate_s = Math.round((now() - gateAt) / 1000);
    },
    end: ({ landed = [], noVerdict = false }) => {
      entry.end = landed.length ? 'not-landed' : !noVerdict && entry.gates ? 'red' : entry.gate_s != null ? 'timeout' : 'no-verdict';
      return save();
    },
    landed: () => save({ drop: (r) => (r.pid === entry.pid && r.started === entry.started) || (entry.gates > 0 && r.end === 'timeout' && r.kind === kind) }),
  };
}

/** BATCH-CLOG-1: a batch that has gone over this many times its estimate is an ACTION in the pulse. */
const BATCH_LATE_FACTOR = 1.5;

/**
 * BATCH-CLOG-1: how long the batch that holds `lock` (BATCH_RUN_LOCK) has gone against its estimate: one estimate per gate
 * run it has begun, so a culprit search is not late for being a search. null without a lock or before the run is written. Pure.
 * @returns {{ text: string, action: string|null }|null}
 */
function batchProgress({ lock, memory, now = Date.now(), cli = 'ravenseat' }) {
  const run = lock ? batchRuns(memory).find((r) => r.pid === lock.pid && r.end === 'running') : null;
  const gone = ranFor(run, now);
  if (!run || !Number.isFinite(gone)) return null;
  const min = (ms) => `${Math.round(ms / 60_000)} min`;
  const est = run.est_s > 0 ? run.est_s * 1000 * Math.max(1, run.gates ?? 1) : null;
  const gates = run.gates > 1 ? ` for ${run.gates} gate runs` : '';
  const text = `the batch of ${run.ids.join(' ')} has gone ${min(gone)} against ${est ? `an estimate of ${min(est)}${gates}` : 'no estimate (no run was measured yet)'}`;
  const late = est != null && gone > BATCH_LATE_FACTOR * est;
  return {
    text,
    action: late ? `ACTION BATCH LATE: ${text}, over ${BATCH_LATE_FACTOR} times it. Look at its gate log, or stop it: ${cli} merge --batch-stop, then merge one at a time.` : null,
  };
}

/** The lock file as it is, whatever its age: null (none), { broken, fresh } or the holder. */
function rawLock(folder, name, now) {
  const file = autoLockFile(folder, name);
  let mtime;
  try {
    mtime = fs.statSync(file).mtimeMs;
    const l = require('./stateFile.js').parseJson(fs.readFileSync(file, 'utf8'));
    if (Number.isInteger(l?.pid) && l.pid > 0) return { ...l, name };
  } catch {
    // error-ignored: no lock file, or one that does not parse (decided below by its time)
  }
  return mtime == null ? null : { name, pid: null, fresh: now - mtime < AUTO_FRESH_MS };
}

/**
 * BATCH-CLOG-1: `merge --batch-stop`: ends the running batch and frees its locks (AUTO_LOCK, the pulse's run, and
 * BATCH_RUN_LOCK, the batch in it or one started by hand). Only the pids those locks name, each with its own children
 * (lib/waitMode.js killRunTree), and only when the pid still is that run: lockAlive with the process's start time, asked
 * again right before the kill. A start time that cannot be read stops nothing. A holder that is gone: its lock is cleared.
 * The locks are read once more under the merge lock, so a batch that started or ended while it was taken is seen.
 * The merge lock is held around the stop, so the batch cannot begin to land meanwhile; when a merge holds it (the batch
 * lands now), or a batch waits half landed (`readState`), nothing is ended. The base and the tasks are never touched.
 * I/O is handed in (cli/merge.mjs cmdBatchStop): takeMerge() -> { release } or { held: <who> }, readState() -> the batch's
 * merge state or null, startTimeOf(pid) -> ms or NaN, kill(pid, { stillOurs }), pause(ms).
 * @returns {{ code: number, lines: string[] }}
 */
function stopBatch({ folder, takeMerge, readState, startTimeOf, kill, pause, now = Date.now(), identity = {}, cli = 'ravenseat', base = 'the base branch', goneMs = 15_000 }) {
  const ours = (l) => l.pid != null && lockAlive(l.pid, l, { now, ...identity, startTimeOf });
  const lines = [];
  // The batch locks as they are now: { locks, live }, or { stop } with why nothing may be ended. A dead holder's is cleared.
  const look = () => {
    const locks = [AUTO_LOCK, BATCH_RUN_LOCK].map((name) => rawLock(folder, name, now)).filter(Boolean);
    if (locks.some((l) => l.pid == null && l.fresh)) return { stop: `NOT STOPPED: a batch is just starting (its lock is not written yet). Run ${cli} merge --batch-stop again in a minute.` };
    const live = [];
    for (const l of locks) {
      if (ours(l)) live.push(l);
      else {
        // Only while the file still names that holder: a run that took the lock over meanwhile keeps it.
        if (l.pid != null) releaseAutoLock(folder, { pid: l.pid, name: l.name });
        else fs.rmSync(autoLockFile(folder, l.name), { force: true });
        lines.push(`CLEARED: the batch run of pid ${l.pid ?? '?'} no longer runs; its lock ${l.name} was left behind and is cleared.`);
      }
    }
    const unknown = live.find((l) => !Number.isFinite(startTimeOf(l.pid)));
    if (unknown) return { stop: `NOT STOPPED: the start time of pid ${unknown.pid} could not be read, so it is not sure that it still is the batch. Nothing was ended; run it again.` };
    return { locks, live };
  };
  const first = look();
  if (first.stop) return { code: 1, lines: [...lines, first.stop] };
  if (!first.locks.length) return { code: 0, lines: ['No batch is running (no batch lock). Nothing was done.'] };
  if (!first.live.length) return { code: 0, lines };
  const merge = takeMerge();
  if (merge.held) return { code: 1, lines: [...lines, `NOT STOPPED: ${merge.held} holds the merge lock, so a merge is landing now. Nothing was ended; run it again when that merge is done.`] };
  try {
    if (readState()) return { code: 1, lines: [...lines, `NOT STOPPED: a green batch is part way into ${base}. Nothing was ended; finish it with ${cli} merge --batch --resume.`] };
    // BATCH-SAFE-PACK-1: read again under the merge lock: the pulse's run may have started its batch meanwhile, or ended.
    const { stop, live } = look();
    if (stop) return { code: 1, lines: [...lines, stop] };
    if (!live.length) return { code: 0, lines: [...lines, `The batch (pid ${first.live.map((l) => l.pid).join(', ')}) ended by itself before the stop. Nothing was ended.`] };
    for (const l of live) kill(l.pid, { stillOurs: () => ours(l) });
    // The start time was checked above; from here a pid that is gone is enough (and cheap to ask).
    const runs = () => live.filter((l) => lockAlive(l.pid, l, { now, ...identity }));
    const until = Date.now() + goneMs;
    while (runs().length && Date.now() < until) pause(100);
    const left = runs();
    if (left.length) return { code: 1, lines: [...lines, `NOT STOPPED: pid ${left.map((l) => l.pid).join(', ')} still runs after the stop; its lock stays. Run it again.`] };
    for (const l of live) releaseAutoLock(folder, { pid: l.pid, name: l.name });
    const noted = noteStopped(folder, live, now);
    lines.push(`STOPPED the batch (pid ${live.map((l) => l.pid).join(', ')}) and its own processes; its locks are free. ${base} is as it was, and the tasks stay in review.`);
    const held = noted ? `No new batch starts by itself on this ${base} head.` : 'The stop could not be noted, so the pulse may start a batch again.';
    lines.push(`${held} Next, one at a time: ${cli} merge <id> --wait.`);
    return { code: 0, lines };
  } finally {
    merge.release();
  }
}

/** The stopped run in the memory: the batch's own entry, else (not written yet) one from the pulse's lock key. false: not noted. */
function noteStopped(folder, live, now) {
  const run = batchRuns(readAutoMemory(folder)).find((r) => r.end === 'running' && live.some((l) => l.pid === r.pid));
  const key = String(live.find((l) => l.name === AUTO_LOCK)?.key ?? '');
  const cut = key.lastIndexOf('@');
  const entry = run ?? (cut < 0 ? null : { base: key.slice(cut + 1), ids: key.slice(0, cut).split(',').filter(Boolean), kind: null, pid: live[0].pid, started: new Date(now).toISOString() });
  return entry ? saveBatchRun(folder, { ...entry, end: 'stopped' }, { now }) : false;
}

/**
 * cicd-RV9 (DELIVERY-STATE-1 review): the plan's line for a task that merges solo. The `(<cli> merge <id>)` hint only
 * when the reason names no step to take first: after "(ravenseat receive A first)" a merge hint contradicts it, and the
 * merge would refuse anyway. parsePlan reads both forms. Pure.
 */
function soloLine({ id, reason }, cli = 'ravenseat') {
  const text = String(reason ?? '');
  return /\bfirst\)$/.test(text) ? `SOLO ${id}: ${text}` : `SOLO ${id}: ${text} (${cli} merge ${id})`;
}

/**
 * The lines of `merge --batch --plan` the run acts on: the VERDICT (BATCH or SOLO with the chain's ids), the SOLO
 * <id>: <reason> lines and the NEXT BATCH <id>: <reason> lines. Pure.
 * @returns {{ verdict: 'BATCH'|'SOLO'|null, chain: string[], solo: { id: string, reason: string }[], next: { id: string, reason: string }[] }}
 */
function parsePlan(text) {
  const out = { verdict: null, chain: [], solo: [], next: [] };
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const v = /^VERDICT: (BATCH|SOLO) (.*?) \(/.exec(line);
    if (v) {
      out.verdict = v[1];
      out.chain = v[2] === '(none)' ? [] : v[2].split(' ').filter(Boolean);
      continue;
    }
    const s = /^SOLO ([^\s:]+): (.*?)(?: \([^()]* merge \S+\))?$/.exec(line);
    if (s) {
      out.solo.push({ id: s[1], reason: s[2] });
      continue;
    }
    const n = /^NEXT BATCH ([^\s:]+): (.*)$/.exec(line);
    if (n) out.next.push({ id: n[1], reason: n[2] });
  }
  return out;
}

/**
 * BM-AUDIT-2 (P1-4.2): the plan of `merge --batch --plan --json` (cli/merge.mjs cmdMergeBatch), in parsePlan's shape. The
 * JSON object is the last line of stdout that parses to an object with a verdict and a chain; anything printed before
 * it (a warning, a note) is never read as a task id. null when there is no such line. Pure.
 * @returns {{ verdict: 'BATCH'|'SOLO'|null, chain: string[], solo: { id: string, reason: string }[], next: { id: string, reason: string }[], lines: string[] }|null}
 */
function planFromJson(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{'));
  const pairs = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((x) => x && typeof x.id === 'string' && TASK_ID.test(x.id))
      .map((x) => ({ id: x.id, reason: String(x.reason ?? '') }));
  for (let i = lines.length - 1; i >= 0; i--) {
    let p;
    try {
      p = JSON.parse(lines[i]);
    } catch {
      continue; // error-ignored: not the plan's line
    }
    if (!p || typeof p !== 'object' || !Array.isArray(p.chain) || !('verdict' in p)) continue;
    return {
      verdict: p.verdict === 'BATCH' || p.verdict === 'SOLO' ? p.verdict : null,
      chain: p.chain.filter((id) => typeof id === 'string' && TASK_ID.test(id)),
      solo: pairs(p.solo),
      next: pairs(p.next),
      lines: (Array.isArray(p.lines) ? p.lines : []).map(String),
    };
  }
  return null;
}

/**
 * BM-AUDIT-2 (P1-1): `read` called at most once, on the first call, its value (or its error) kept for every later call:
 * a pulse reads queue.json and the evidence store once, however many tasks are in review. A read that is never needed
 * is never made.
 */
function readOnce(read) {
  let state = null;
  return () => {
    if (!state) {
      try {
        state = { value: read() };
      } catch (e) {
        state = { error: e };
      }
    }
    if (state.error) throw state.error;
    return state.value;
  };
}

/** The verdict word of verdictLine's text ('BATCH' or 'SOLO'). Pure. */
const verdictOf = (line) => (String(line ?? '').startsWith('BATCH ') ? 'BATCH' : 'SOLO');

/**
 * BM-AUDIT-2 (P1-1): the files a task adds or changes (git diff --diff-filter=ACMR --name-only) from its name-status
 * changes (lib/mergeGuard.js readDiff), so no second git diff is run: the new path of a rename or a copy. Pure.
 * @param {{ status: string, paths: string[] }[]} changes
 */
function addedFiles(changes) {
  const out = [];
  for (const c of changes ?? []) {
    const s = String(c?.status ?? '').charAt(0);
    if (!s || !'ACMR'.includes(s)) continue;
    const p = Array.isArray(c.paths) ? c.paths[c.paths.length - 1] : null;
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * MERGE-GIT-ONCE-1: every path a task's changes touch, once: both names of a rename, only the new one of a copy (its
 * source is not changed, audit 11.12). The same list as git diff --name-only --no-renames. Pure.
 * @param {{ status: string, paths: string[] }[]} changes
 */
const touchedPaths = (changes) => [...new Set((changes ?? []).flatMap((c) => (c.status === 'C' ? c.paths.slice(1) : c.paths)))];

/** MERGE-GIT-ONCE-1: the files a merge of the task writes or removes (git diff --name-only): a rename or copy by its new name. Pure. */
const changedNames = (changes) => [...new Set((changes ?? []).map((c) => c.paths[c.paths.length - 1]))];

/**
 * MERGE-GIT-ONCE-1: where the base is and whether the checkout `git` runs in has it checked out, in one git call. Never
 * kept: each phase asks anew (before the packing, under the merge lock, right before the fast-forward). sha null: no such
 * branch, or git failed; the callers stop on it as they did on a failed rev-parse.
 * @returns {{ sha: string|null, onBase: boolean }}
 */
function baseNow(git, ref) {
  const r = git(['for-each-ref', '--format=%(objectname) %(HEAD)', ref]);
  const m = r.code === 0 ? /^([0-9a-f]{40,64}) ([* ]?)\s*$/.exec(String(r.out).split(/\r?\n/)[0]) : null;
  return { sha: m ? m[1] : null, onBase: m?.[2] === '*' };
}

/**
 * MERGE-GIT-ONCE-1: the commits the branches are at now, in one git call: Map(branch -> sha). A branch that is missing
 * here (gone, or git failed) has no entry, so the caller asks for it alone and gets that call's own answer.
 */
function tipsNow(git, branches) {
  const out = new Map();
  const r = git(['for-each-ref', '--format=%(objectname) %(refname)', ...branches.map((b) => `refs/heads/${b}`)]);
  if (r.code !== 0) return out;
  for (const line of String(r.out).split(/\r?\n/)) {
    const m = /^([0-9a-f]{40,64}) refs\/heads\/(.+)$/.exec(line);
    if (m && branches.includes(m[2])) out.set(m[2], m[1]);
  }
  return out;
}

/**
 * MERGE-GIT-ONCE-1: what the batch's choice of tasks asks git about the branches, each read once for the whole choice (a
 * task in review is read for itself and as the sibling of every other task). One object per choice: it is made before the
 * first task and never used after the packing starts, so nothing here crosses the gate, the merge lock or the
 * fast-forward (stoppedNow and baseNow read the branches and the base anew there).
 *   tipOf(branch): { tip, ahead }. The commits ahead of the base, newest first, so one call gives both; with none ahead,
 *     or a call that failed, the tip is asked for alone (a missing branch: tip null).
 *   changesOf(tip): { ok, changes } the name-status diff base...tip (mergeGuard.js readDiff). ok false: git failed, never
 *     read as "no changes".
 *   changedOf(branch): the paths the branch changed (touchedPaths), null when git cannot say (mergeGuard.js foreignOwners
 *     then holds the task's whole owned list, as with branchChangedOf).
 *   forget(branch): the next tipOf asks git again. A run reads each task's queue record anew at its own turn, so its tip,
 *     maybe read before that as another task's sibling, is read anew after it (one call; the diff is kept per tip).
 * @param {{ git: Function, baseRef: string, readDiff: (text: string) => { status: string, paths: string[] }[] }} x
 */
function branchReads({ git, baseRef, readDiff }) {
  const tips = new Map();
  const diffs = new Map();
  const tipOf = (branch) => {
    if (!tips.has(branch)) {
      const ref = `refs/heads/${branch}`;
      const r = git(['rev-list', `${baseRef}..${ref}`]);
      const ahead = r.code === 0 ? String(r.out).split(/\r?\n/).filter(Boolean) : [];
      const one = ahead.length ? null : git(['rev-parse', '-q', '--verify', ref]);
      tips.set(branch, { tip: ahead[0] ?? (one.code === 0 ? one.out.trim() || null : null), ahead: ahead.length });
    }
    return tips.get(branch);
  };
  const changesOf = (tip) => {
    if (!diffs.has(tip)) {
      const r = git(['diff', '--name-status', '-z', '-M', `${baseRef}...${tip}`]);
      diffs.set(tip, { ok: r.code === 0, changes: r.code === 0 ? readDiff(r.out) : [] });
    }
    return diffs.get(tip);
  };
  const changedOf = (branch) => {
    const { tip } = tipOf(branch);
    const d = tip ? changesOf(tip) : null;
    return d?.ok ? touchedPaths(d.changes) : null;
  };
  return { tipOf, changesOf, changedOf, forget: (branch) => void tips.delete(branch) };
}

/**
 * MERGE-GIT-ONCE-1: mergeGuard.js foreignOwners with a sibling's diff read only when it can change the answer. What a
 * branch changed only narrows its task's owned_files, so a sibling whose whole list holds none of `touched` is no owner
 * whatever its diff says: it is asked with the whole list first (no git), and `changedOf(sibling)` runs only on a hit.
 */
function foreignOwnersOf({ foreignOwners, touched, task, tasks, sharedPatchCollides, changedOf }) {
  const holds = (x) => foreignOwners(touched, task, [x], { sharedPatchCollides, changedOf: () => x.owned_files ?? [] }).length > 0;
  return foreignOwners(touched, task, tasks, { sharedPatchCollides, changedOf: (x) => (holds(x) ? changedOf(x) : []) });
}

/**
 * BM-AUDIT-2 (P1-3.2): the environment of a culprit search's red-files run, as gates.mjs gave the batch gate's commands:
 * QUEUE_GATE_BASE is the base head (gates.mjs --track-base) and QUEUE_GATE_RUN 'evidence' (lib/trackDiff.js
 * gateRunKind for a run that records evidence), never the caller's values. The temp folder is the heavy run's own
 * (cli/heavy.mjs, FR-22). Pure: returns a new object.
 */
function filesRunEnv(env, { base }) {
  const TD = require('./trackDiff.js');
  const out = { ...(env ?? {}) };
  delete out.QUEUE_GATE_BASE;
  if (base) out.QUEUE_GATE_BASE = base;
  out[TD.GATE_RUN_ENV] = TD.gateRunKind({ wanted: true, mainTree: false });
  return out;
}

/** Whether a SOLO reason is the cost rule's (a pick under MIN_SHARE): such a task is ready, only cheaper alone. Pure. */
const costSolo = (reason) => String(reason ?? '').startsWith('its test pick is ');

/**
 * The steps of one run from its plan: the batch when the verdict is BATCH, then the solo merges in delivery order (the
 * order of `order`): the chain when the verdict is SOLO, and the tasks the cost rule put solo. Every other SOLO (a
 * migration, D+, an owner question, a review stop ...) and NEXT BATCH is left to the orchestrator and the next run. Pure.
 * @returns {{ steps: { args: string[], ids: string[] }[], left: { id: string, reason: string }[] }}
 */
function autoSteps(plan, order = []) {
  const steps = [];
  const at = (id) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  if (plan?.verdict === 'BATCH' && plan.chain.length >= 2) steps.push({ args: ['merge', '--batch', ...plan.chain], ids: [...plan.chain] });
  const solo = [
    ...(plan?.verdict === 'SOLO' ? plan.chain : []),
    ...(plan?.solo ?? []).filter((s) => costSolo(s.reason)).map((s) => s.id),
  ];
  // HF2-GATE (B1a): the run is detached and nobody reads its log, so a solo merge never runs fill there (fill marks
  // tracks running that no agent starts). The orchestrator's own fill starts them, as after the batch step.
  for (const id of [...new Set(solo)].sort((x, y) => at(x) - at(y))) steps.push({ args: ['merge', id, '--without-fill'], ids: [id] });
  const left = [...(plan?.solo ?? []).filter((s) => !costSolo(s.reason)), ...(plan?.next ?? [])];
  return { steps, left };
}

module.exports = {
  MIN_SHARE,
  COST_FACTOR,
  pickShare,
  runTimes,
  fullGateSec,
  baseCovered,
  baseRedCovered,
  QUICK_CLASSES,
  gateKindFor,
  reuseVerdict,
  chainReuse,
  gateUsedText,
  batchBaseVerdict,
  gateStartOf,
  planLine,
  foldFragment,
  batchCost,
  verdictLine,
  batchTrigger,
  DEFAULTS,
  MAX_SIZE_CAP,
  setupOf,
  subjectFor,
  messageFor,
  TIP_TRAILER_KEY,
  CONVENTIONAL_TYPES,
  SUBJECT_MAX,
  mergeStrategyOf,
  commitStyleOf,
  conventionalType,
  isDocPath,
  conventionalArea,
  conventionalSubject,
  squashSubject,
  withTipTrailer,
  squashTipOf,
  squashedInto,
  squashCommitOf,
  containsVia,
  mergeCommitOf,
  resumeMergeCommit,
  lockOutsideBatch,
  squashCommitTip,
  mergeOfTip,
  eligibility,
  guardStopText,
  parseMergeTree,
  isUnionFile,
  mergeTree,
  pack,
  prefixAt,
  firstRed,
  mapFailing,
  parseRed,
  // RV-BM2: honest verdicts of the batch gate and the red-files runs
  NO_VERDICT_EXITS,
  FILES_NO_VERDICT_EXITS,
  gateVerdict,
  notCleanWhy,
  filesVerdict,
  teeArgs,
  GATE_LOG_DIR,
  batchGateLogs,
  tidyLooseBatchLogs,
  receiveWaived,
  receiveGateLine,
  standingDeferral,
  standingWaitGaveUp,
  WAIT_GAVE_UP_KIND,
  recordWaived,
  tipGate,
  staleCap,
  findCulprit,
  runBatch,
  // BM-2b: the one done record writer (solo and batch), the done step's way out on a resume
  writeDoneRecord,
  doneStopLines,
  skipDone,
  // AUTO-BATCH: the auto batch of the pulse
  AUTO_DEFAULT,
  AUTO_STALE_MS,
  autoStepMs,
  autoBatchOf,
  receivedTip,
  partialReason,
  mergeReady,
  autoKey,
  autoBatchDecision,
  // AUTO-MERGE-ONE-1: the pulse merges one clean task under autonomy safe or full
  autoOneRefusal,
  autoReviewed,
  autoOneDecision,
  autoOneEndRow,
  pidAlive,
  readAutoLock,
  takeAutoLock,
  releaseAutoLock,
  renewAutoLock,
  refreshAutoLock,
  // AUD-B6-3: the lock holder's identity, the release on exit, the baseline stop and the landing of the tip
  lockAlive,
  releaseOnExit,
  baselineStop,
  landBatchTip,
  readAutoMemory,
  writeAutoMemory,
  // BATCH-RETRY-GIVEBACK-1: the failed plans of a start that was given back
  PLAN_RETRIES,
  planFails,
  // BATCH-CLOG-1: the runs that did not land, the estimate against the time limit, the running batch, the stop
  batchEstimate,
  gateLimit,
  overTimeLimit,
  noteStopped,
  batchHold,
  heldOutWhy,
  singleMergesLine,
  startMemory,
  againText,
  batchRunTracker,
  batchProgress,
  stopBatch,
  parsePlan,
  soloLine,
  awaitingReceiveReason,
  BATCH_RUN_LOCK,
  batchRunHeldText,
  costSolo,
  autoSteps,
  autoRunIds,
  autoRunRefusal,
  autoRunFacts,
  autoInline,
  // BM-AUDIT-2: one read per pulse, the plan as JSON, the added files from name-status, the red-files run's environment
  readOnce,
  planFromJson,
  verdictOf,
  addedFiles,
  touchedPaths,
  changedNames,
  baseNow,
  tipsNow,
  branchReads,
  foreignOwnersOf,
  filesRunEnv,
  sweepTemps,
};
