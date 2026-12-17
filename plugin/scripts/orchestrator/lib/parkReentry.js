// =============================================================
// parkReentry.js: a parked task comes back on an up-to-date branch (PARK-REENTRY-1, plan PL-PARK-REENTRY-1).
//
// Why (owner 16.12): a parked task A releases its files (PARK-RELEASE-1). Task B then changes and merges one of them.
// When A came back (fill's reclaim, `continue`, auto-continue or `resume`), its next agent built on a branch without B's
// change, and a straight merge or `merge --batch` met the text conflict only in the merge step. Now:
//   - one re-entry check (reentryCheck): the files the base changed since the branch forked that the branch changed
//     too, and the trial merge (git merge-tree, parsed by gitSync.js parseMergeTree; no third copy of the parser):
//     `up-to-date` (no overlap), `clean` (overlap, the trial merge is clean) or `conflict` (the paths);
//   - clean: the base is merged into the branch (syncBranch) as a merge commit made from the trial tree, never a rebase,
//     a force or a push. A branch no worktree holds moves by update-ref (with the old tip as the guard); a branch held
//     by a clean worktree moves by `git merge --ff-only` there, so its files follow. A worktree with uncommitted changes
//     (untracked files too) is never touched. HF2-PARK: outside resume a task in review is checked only (`deferred`),
//     never synced, so its recorded review and green gate stay on its tip;
//   - conflict: merge_conflict on the task (the same record a stopped merge writes, conflictPredict.js
//     mergeConflictContext) with `source: 'reentry'`, so the fix round brief names the paths (logic/resume.js
//     fixWorkLines) and `merge --batch` leaves the task out with the reason (batchMerge.js eligibility, batchReason).
// The marker `reentry` ({ at, by }) is set by logic/focus.js when a park is lifted (proceed, reclaimReady) and cleared
// here once the branch is up to date or synced.
//
// Used by: cli/run.mjs (resume, fill's reclaim), lib/logic/focus.js (markReentry), lib/batchMerge.js (batchReason).
// Tested in: tests/orchestrator/lib/__tests__/parkReentry.test.ts (temporary git repos).
// =============================================================
'use strict';

const GS = require('./gitSync.js');
const CP = require('./conflictPredict.js');

const lines = (s) =>
  String(s ?? '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
const short = (sha) => String(sha ?? '').slice(0, 12);

/** The marker a lifted park leaves (logic/focus.js proceed and reclaimReady). Mutates the task. */
function markReentry(o, { at = new Date().toISOString(), by = 'continue' } = {}) {
  if (o && typeof o === 'object') o.reentry = { at, by };
  return o;
}

/**
 * Does this task come back from a park or a release, so a resume checks its branch first? The marker (a lifted park),
 * a park still set, or files released now (conflicts.js releasedNow: parked, or an idle merged partial).
 */
function needsReentry(o, now = Date.now()) {
  if (!o) return false;
  if (o.reentry || o.parked) return true;
  // AUD-B6-2: a recorded re-entry conflict is checked again, so fill's catch-up clears it (applyOutcome) once the
  // branch merges cleanly. An auto park's lift (run.mjs liftParkOnResume) leaves no marker, so it stayed for good.
  if (o.merge_conflict?.source === 'reentry') return true;
  try {
    return !!require('./logic/conflicts.js').releasedNow(o, now);
  } catch {
    return false;
  }
}

/**
 * The worktree that has `branch` checked out (from `git worktree list --porcelain`), or null when none has.
 * HF2-PARK: fail closed. A list that cannot be read throws, so no caller takes "unknown" for "not checked out" and
 * moves the ref of a branch a worktree holds (update-ref under a checked-out worktree).
 * @param {(args: string[]) => { code: number|null, stdout: string }} run conflictPredict.js makeRunner
 */
function holderOf(run, branch) {
  const r = run(['-c', 'core.quotepath=off', 'worktree', 'list', '--porcelain']);
  if (r.code !== 0) throw new Error('git worktree list failed, so the worktree that holds the branch is unknown');
  for (const block of String(r.stdout ?? '').split(/\r?\n\r?\n/)) {
    const rows = block.split(/\r?\n/);
    if (rows.includes(`branch refs/heads/${branch}`)) return (rows[0] ?? '').replace(/^worktree /, '') || null;
  }
  return null;
}

/**
 * The re-entry check. Never changes anything (merge-tree writes objects only).
 * @param {{ run: Function, base: string, branch: string }} x
 * @returns {{ state: 'up-to-date'|'clean'|'conflict'|'error', error?: string, baseSha?: string, tipSha?: string,
 *   fork?: string, overlap?: string[], conflicts?: string[], tree?: string }}
 */
function reentryCheck({ run, base, branch }) {
  const sha = (ref) => {
    const r = run(['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
    return r.code === 0 ? String(r.stdout).trim() : null;
  };
  const baseSha = sha(base);
  const tipSha = sha(`refs/heads/${branch}`);
  if (!baseSha) return { state: 'error', error: `no base branch ${base}` };
  if (!tipSha) return { state: 'error', error: `no branch ${branch}` };
  const mb = run(['merge-base', baseSha, tipSha]);
  if (mb.code !== 0) return { state: 'error', error: 'no merge base' };
  const fork = String(mb.stdout).trim();
  const done = { baseSha, tipSha, fork };
  if (fork === baseSha) return { state: 'up-to-date', ...done, overlap: [] };
  const onBase = run(['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', fork, baseSha]);
  const onBranch = run(['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', fork, tipSha]);
  if (onBase.code !== 0 || onBranch.code !== 0) return { state: 'error', error: 'git diff failed', ...done };
  const mine = new Set(lines(onBranch.stdout));
  const overlap = lines(onBase.stdout).filter((f) => mine.has(f)).sort();
  if (!overlap.length) return { state: 'up-to-date', ...done, overlap };
  const t = run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', tipSha, baseSha]);
  const parsed = GS.parseMergeTree(t.stdout, t.code);
  if (!parsed.ok) return { state: 'error', error: parsed.error, ...done, overlap };
  if (!parsed.clean) return { state: 'conflict', ...done, overlap, conflicts: [...parsed.conflicts].sort() };
  return { state: 'clean', ...done, overlap, tree: parsed.tree };
}

/** The merge commit message: what came in, with the orchestrator trailer. Pure. */
function syncMessage({ id, base, branch, overlap = [] }) {
  return (
    `Merge ${base} into ${branch} (${id} back from a park)\n\n` +
    `${base} changed ${overlap.length} file(s) this branch changes too since they forked; the trial merge ` +
    '(git merge-tree) was clean.\n\n' +
    `${GS.ORCHESTRATOR_TRAILER}\n`
  );
}

/**
 * Brings the branch up to date after a clean check: a merge commit from the trial tree. Changes nothing when the
 * worktree that holds the branch has uncommitted changes, or the branch moved since the check.
 * @returns {{ synced: true, sha: string } | { synced: false, skipped: 'dirty'|'failed', worktree?: string, dirty?: number, error?: string }}
 */
function syncBranch({ run, check, id, base, branch, worktree = null }) {
  if (check?.state !== 'clean') return { synced: false, skipped: 'failed', error: 'the check was not clean' };
  if (worktree) {
    const st = run(['-C', worktree, '-c', 'core.quotepath=off', 'status', '--porcelain']);
    if (st.code !== 0) return { synced: false, skipped: 'failed', worktree, error: 'git status failed in the worktree' };
    // HF-FLOW-B: an untracked file on tidy.js IGNORE_UNTRACKED (the track's own track-result.md) is not work, so it does
    // not hold the sync; `merge --ff-only` refuses by itself if the incoming tree would overwrite it.
    const ignore = new Set(require('./tidy.js').IGNORE_UNTRACKED);
    const harmless = (l) => l.startsWith('?? ') && ignore.has(l.slice(3).trim().replace(/^"|"$/g, '').replace(/\\/g, '/'));
    const dirty = String(st.stdout ?? '')
      .split(/\r?\n/)
      .filter((l) => l.trim() && !harmless(l)).length;
    if (dirty) return { synced: false, skipped: 'dirty', worktree, dirty };
  }
  const c = run(['commit-tree', check.tree, '-p', check.tipSha, '-p', check.baseSha, '-m', syncMessage({ id, base, branch, overlap: check.overlap })]);
  const sha = c.code === 0 ? String(c.stdout).trim() : '';
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return { synced: false, skipped: 'failed', error: 'git commit-tree failed' };
  const moved = worktree
    ? run(['-C', worktree, 'merge', '--ff-only', '-q', sha])
    : run(['update-ref', '-m', `ravenseat: ${id} back from a park`, `refs/heads/${branch}`, sha, check.tipSha]);
  if (moved.code !== 0) return { synced: false, skipped: 'failed', ...(worktree ? { worktree } : {}), error: worktree ? 'git merge --ff-only failed' : 'git update-ref failed' };
  return { synced: true, sha };
}

/**
 * The merge_conflict record for a conflicting check: the shape a stopped merge writes (conflictPredict.js
 * mergeConflictContext: per file the tasks and commits on the base that touched it), with `source: 'reentry'`.
 */
function conflictRecord({ run, check, task, tasks = [], base, branch, prefix = 'queue/', now = new Date() }) {
  const out = ['MUST BE RESOLVED BY HAND', ...(check.conflicts ?? []).map((f) => `  ${f}: changed on both sides`)].join('\n');
  let mc;
  try {
    mc = CP.mergeConflictContext({ out, task, tasks, run, base, branch, prefix, now });
  } catch {
    mc = { at: now.toISOString(), files: (check.conflicts ?? []).map((file) => ({ file, tasks: [], commits: [] })) };
  }
  return { ...mc, source: 'reentry', base_sha: check.baseSha, tip_sha: check.tipSha };
}

/**
 * The whole re-entry for one task: the check, then the sync (clean) or the conflict record. Changes the branch only on
 * a clean check and a clean (or no) worktree; the queue is changed by the caller with applyOutcome.
 * HF2-PARK (A3): `sync: false` checks only. A clean check is then `deferred`: the branch is left as it is and the merge
 * takes the base in (its trial merge is clean). cli/run.mjs passes it for a task in review outside resume: a sync
 * commit there made the recorded review (review_sha) and the green gate (gate_check.tip) stale with no new delivery to
 * receive, so the task could neither merge nor come back by itself. Resume syncs, as its round is received anew.
 * @returns {{ id: string, state: string, lines: string[], check: object, sync?: object, conflict?: object }}
 */
function reenter({ run, task, tasks = [], base, branch, worktree, prefix = 'queue/', now = new Date(), cli = 'ravenseat', sync: move = true }) {
  const id = task.id;
  const check = reentryCheck({ run, base, branch });
  if (check.state === 'error')
    return { id, state: 'error', check, lines: [`NOTE ${id}: the re-entry check could not run (${check.error}); the branch is left as it is.`] };
  if (check.state === 'up-to-date') return { id, state: 'up-to-date', check, lines: [] };
  if (check.state === 'conflict') {
    const conflict = conflictRecord({ run, check, task, tasks, base, branch, prefix, now });
    const shown = check.conflicts.slice(0, 5).join(', ') + (check.conflicts.length > 5 ? ` (+${check.conflicts.length - 5})` : '');
    return {
      id,
      state: 'conflict',
      check,
      conflict,
      lines: [
        `CONFLICT ${id}: ${base} changed its file(s) since it was parked, and the trial merge conflicts in ${shown}. ` +
          `The branch is left as it is; the next round merges ${base} and solves them first (${cli} resume ${id} --reason fix), ` +
          'and merge --batch leaves it out until then.',
      ],
    };
  }
  if (!move)
    return {
      id,
      state: 'deferred',
      check,
      lines: [
        `CHECKED ${id}: ${base} changed ${check.overlap.length} of its file(s) since it was parked; the trial merge is clean, ` +
          `so the merge takes them in. The reviewed branch is left as it is (a sync commit would make its review stale).`,
      ],
    };
  let wt;
  try {
    wt = worktree === undefined ? holderOf(run, branch) : worktree;
  } catch (e) {
    return { id, state: 'error', check, lines: [`NOTE ${id}: ${e?.message ?? e}; the branch is left as it is.`] };
  }
  const sync = syncBranch({ run, check, id, base, branch, worktree: wt });
  if (sync.synced)
    return { id, state: 'synced', check, sync, lines: [`SYNCED ${id}: ${check.overlap.length} file(s) from ${base} (merge commit ${short(sync.sha)} on ${branch}).`] };
  if (sync.skipped === 'dirty')
    return {
      id,
      state: 'dirty',
      check,
      sync,
      lines: [
        `NOT SYNCED ${id}: ${sync.worktree} has ${sync.dirty} uncommitted change(s), so it is not touched; ${base} changed ` +
          `${check.overlap.length} of its file(s) (the trial merge is clean). Commit the work there (never track-result.md), ` +
          `then git merge ${base} on ${branch}.`,
      ],
    };
  return { id, state: 'error', check, sync, lines: [`NOTE ${id}: the sync from ${base} failed (${sync.error}); the branch is left as it is.`] };
}

/**
 * Writes the outcome on the task (inside the caller's queue edit). Up to date, synced or deferred (a clean check left to
 * the merge): the marker and a re-entry conflict record are cleared. Conflict: the record replaces a re-entry one (a
 * conflict a real merge recorded is kept), and a re-entry record keeps or sets the marker. Dirty or an error: the marker stays (the next resume checks again), with the
 * outcome noted on it (noteOutcome) so fill does not print it again for the same tips. Mutates `x`.
 */
function applyOutcome(x, outcome) {
  if (!x || !outcome) return x;
  if (outcome.state === 'up-to-date' || outcome.state === 'synced' || outcome.state === 'deferred') {
    delete x.reentry;
    if (x.merge_conflict?.source === 'reentry') delete x.merge_conflict;
  } else if (outcome.state === 'conflict' && outcome.conflict) {
    if (!x.merge_conflict || x.merge_conflict.source === 'reentry') x.merge_conflict = outcome.conflict;
    // AUD-B6-2: the marker stays (or is set: an auto park's lift leaves none), so fill's catch-up checks the branch again
    // once its tip moves and clears the record when the conflict is fixed (the same-tips skip keeps it quiet till then).
    if (x.merge_conflict?.source === 'reentry' && !x.reentry) markReentry(x, { by: 'conflict' });
  } else if (outcome.state === 'dirty' || outcome.state === 'error') {
    noteOutcome(x, outcome.state, outcome.check?.tipSha, outcome.check?.baseSha);
  }
  return x;
}

/**
 * cicd-RV49 (PARK-REENTRY-1 review gap#2 L1): fill's catch-up of marked tasks printed the same NOT SYNCED (dirty), NOTE
 * (error) or on-main line on every fill, since those outcomes leave the marker. The marker now notes the outcome with the
 * branch tip and base tip it was seen at; alreadyNoted lets fill skip the task until either tip moves. Resume never
 * skips (it checks again). Without both tips nothing is noted. Mutates `x`.
 */
function noteOutcome(x, state, tipSha, baseSha) {
  if (!x || !x.reentry || typeof x.reentry !== 'object' || !tipSha || !baseSha) return x;
  x.reentry = { ...x.reentry, noted: { state, tip_sha: tipSha, base_sha: baseSha } };
  return x;
}

/** Has fill already printed this task's outcome for the same branch tip and base tip (noteOutcome)? Pure. */
function alreadyNoted(o, tipSha, baseSha) {
  const n = o?.reentry?.noted;
  return !!n && !!tipSha && !!baseSha && n.tip_sha === tipSha && n.base_sha === baseSha;
}

/** The lines a context round's prompt gets for a re-entry conflict (a fix round's brief has them via fixWorkLines). */
function promptLines(o, { base = 'main', branch }) {
  if (o?.merge_conflict?.source !== 'reentry') return [];
  return ['', '## Back from a park: merge the base first', '', ...CP.briefLines(o.merge_conflict, { base, branch })];
}

/** Why `merge --batch` leaves the task out: a re-entry conflict not solved yet (one line), or null. Pure. */
function batchReason(o, { into = 'main', cli = 'ravenseat' } = {}) {
  const mc = o?.merge_conflict;
  if (mc?.source !== 'reentry' || !mc.files?.length) return null;
  const files = mc.files.map((f) => f.file);
  return (
    `back from a park with a conflict with ${into} in ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` (+${files.length - 3})` : ''}: ` +
    `it merges alone after its conflict round (${cli} resume ${o.id} --reason fix)`
  );
}

module.exports = {
  markReentry,
  needsReentry,
  holderOf,
  reentryCheck,
  syncMessage,
  syncBranch,
  conflictRecord,
  reenter,
  applyOutcome,
  noteOutcome,
  alreadyNoted,
  promptLines,
  batchReason,
};
