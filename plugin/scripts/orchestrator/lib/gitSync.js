// =============================================================
// gitSync.js: the pure part of `ravenseat sync` (cli/sync.mjs): bring the base branch up to date when <remote>/<base>
// moved (a colleague, a PR merge on the host, Dependabot) while the base holds unpushed queue merges.
//
// Why (owner 13.12, git-feature review #1): push-check said "origin/main has N commit(s) not in main" and BLOCKED the
// push, but bringing those commits in was left to the user by hand, outside the merge lock, with the base health
// still describing a tip that was no longer the one checked. sync does it under the merge lock and only in the two
// safe ways: a fast-forward when the base has nothing unpushed, or a merge commit when the trial merge
// (git merge-tree) is clean. Otherwise it stops with the conflicting paths and touches nothing. Never a rebase of
// pushed history, never a force.
//
// Here: the plan from the two counts (syncPlan), the trial merge's output (parseMergeTree), the merge commit message
// with the orchestrator trailer (mergeMessage: push-check and external then count the sync merge as the
// orchestrator's, not as work outside the queue), the base health after a sync that changed the base (syncedHealth)
// and the report lines (movedLines, conflictLines).
//
// Used by: cli/sync.mjs. Tested in: tests/orchestrator/lib/__tests__/gitSync.test.ts (pure) and
//   tests/orchestrator/__tests__/queueSync.test.ts (ravenseat sync against temporary repos).
// =============================================================
'use strict';

/** The trailer lib/logic/commits.js hasOrchestratorTrailer reads (push-check, external). */
const { ORCHESTRATOR_TRAILER } = require('./logic/commits.js');
/** The base health history kept, the same as every other base health write. */
const { HISTORY_MAX } = require('./baseHealth.js');
/** The exit code of `ravenseat sync` when the trial merge has conflicts (nothing was changed). */
const EXIT_CONFLICT = 2;

const short = (sha) => String(sha ?? '').slice(0, 12);
const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0);

/**
 * The count from `git rev-list --count <range>`: a whole number, or null when git failed (null output) or printed
 * something else. Never 0 for a failure: a failed count read as 0 would call the base up to date, or plan a
 * fast-forward over unpushed work. Pure.
 * @param {string|null|undefined} out the trimmed output, null when git failed
 * @returns {number|null}
 */
function parseCount(out) {
  if (out == null) return null;
  const s = String(out).trim();
  return /^\d+$/.test(s) ? Number(s) : null;
}

/**
 * What sync does, from `behind` (commits in <remote>/<base> not in <base>) and `ahead` (unpushed commits on <base>).
 *   up-to-date    nothing to bring in (behind 0), whatever is unpushed;
 *   fast-forward  behind and nothing unpushed: the base moves to the remote tip, no new commit;
 *   merge         behind and unpushed work: a trial merge decides (clean: a merge commit, else stop).
 * Pure.
 * @returns {'up-to-date'|'fast-forward'|'merge'}
 */
function syncPlan({ behind = 0, ahead = 0 } = {}) {
  if (!count(behind)) return 'up-to-date';
  return count(ahead) ? 'merge' : 'fast-forward';
}

/**
 * The trial merge's result from `git merge-tree --write-tree --name-only --no-messages -z <base> <remote ref>`:
 * exit 0 = clean (the first field is the merged tree), exit 1 = conflicts (the tree, then one conflicting path per
 * field), any other exit = the trial could not run (git older than 2.38, an unknown ref). Pure.
 * @param {string} stdout the NUL-separated output
 * @param {number|null} status the exit code
 * @returns {{ ok: true, clean: boolean, tree: string, conflicts: string[] } | { ok: false, error: string }}
 */
function parseMergeTree(stdout, status) {
  const fields = String(stdout ?? '')
    .split('\0')
    .map((f) => f.replace(/^\r?\n+|\r?\n+$/g, ''))
    .filter(Boolean);
  const tree = /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(fields[0] ?? '') ? fields[0] : null;
  if ((status === 0 || status === 1) && tree) {
    const conflicts = status === 1 ? [...new Set(fields.slice(1))] : [];
    return { ok: true, clean: status === 0, tree, conflicts };
  }
  return { ok: false, error: `git merge-tree exited ${status ?? 'without a code'}${tree ? '' : ' with no tree'} (git 2.38 or newer is needed for the trial merge)` };
}

/**
 * The merge commit message: what came in, and the orchestrator trailer so push-check and external count the commit as
 * the orchestrator's (its second parent's commits are already on the remote, so they are never in the push). Pure.
 */
function mergeMessage({ remoteRef, base, behind = 0, ahead = 0 }) {
  return (
    `Merge ${remoteRef} into ${base} (ravenseat sync)\n\n` +
    `${remoteRef} had ${count(behind)} commit(s) not in ${base}; ${base} had ${count(ahead)} unpushed. ` +
    'The trial merge (git merge-tree) was clean.\n\n' +
    `${ORCHESTRATOR_TRAILER}\n`
  );
}

/**
 * The base health state after a sync that moved the base from `from` to `to`. The recorded verdict was for a tip that
 * is no longer the base, so it is reset: `current` becomes null (`ravenseat show` says "not checked yet", and the next
 * `ravenseat merge` runs the base gate first), and one `synced` entry goes into the history so the reset can be read
 * back. A red verdict is kept as `current`: the merge that made the base red is still in the new tip, and the guard
 * before a merge keeps an open red (with its fix task) until a check on the new tip settles it; only a check, never a
 * sync, may clear a red. The green entries stay in the history, so the next check still diffs from the last green
 * ancestor (lib/baseHealth.js greenBase). Pure.
 * @param {{ current: object|null, history: object[] }} state lib/baseHealth.js readState
 * @param {{ from: string, to: string, branch: string, mode: string, remoteRef: string, at?: string }} x
 * @returns {{ current: object|null, history: object[] }}
 */
function syncedHealth(state, { from, to, branch, mode, remoteRef, at = new Date().toISOString() }) {
  const before = state?.current && typeof state.current === 'object' ? state.current : null;
  const keptRed = before?.status === 'red' ? before : null;
  const entry = {
    tip: to,
    branch,
    status: 'synced',
    at,
    synced_from: from,
    mode,
    remote_ref: remoteRef,
    ...(before ? { was: { tip: before.tip ?? null, status: before.status ?? null } } : {}),
    note: keptRed
      ? `ravenseat sync moved ${branch} ${short(from)} -> ${short(to)} (${mode}); the red verdict is kept until a check on the new tip`
      : `ravenseat sync moved ${branch} ${short(from)} -> ${short(to)} (${mode}); base health reset, the next merge checks first`,
  };
  const history = [...(Array.isArray(state?.history) ? state.history : []), entry].slice(-HISTORY_MAX);
  return { current: keptRed, history };
}

/** The one line about base health after a sync (what syncedHealth recorded). Pure. */
function healthResetLine({ state, branch, ravenseat = 'ravenseat' }) {
  const red = state?.current?.status === 'red' ? state.current : null;
  if (red)
    return (
      `BASE: ${branch} was red${red.fix_task ? ` (fix task ${red.fix_task})` : ''}; still red until a check on the new tip ` +
      `(${ravenseat} base --recheck, or the next ${ravenseat} merge).`
    );
  return `BASE: health reset for the new ${branch} tip; the next ${ravenseat} merge runs the base gate first (or ${ravenseat} base --recheck now).`;
}

/**
 * The report of what moved on the remote: the fetch line, then the commits and files it brings in. `commits`:
 * [{ sha, subject }] newest first; `files`: paths changed on the remote side since the merge base. Pure.
 */
function movedLines({ remoteRef, base, before = null, after, behind = 0, ahead = 0, commits = [], files = [], max = 10 }) {
  const out = [
    before && before !== after
      ? `Fetched ${remoteRef}: ${short(before)} -> ${short(after)}.`
      : `Fetched ${remoteRef}: ${before ? 'unchanged' : 'now known'} at ${short(after)}.`,
    `${remoteRef} has ${count(behind)} commit(s) not in ${base}; ${base} has ${count(ahead)} not pushed.`,
  ];
  if (count(behind)) {
    for (const c of commits.slice(0, max)) out.push(`  ${short(c.sha).slice(0, 8)}  ${c.subject ?? ''}`);
    if (commits.length > max) out.push(`  ... and ${commits.length - max} more`);
    if (files.length)
      out.push(`  files: ${files.slice(0, 8).join(', ')}${files.length > 8 ? ` (+${files.length - 8})` : ''}`);
  }
  return out;
}

/** The stop on a conflicting trial merge: the paths and how to go on by hand. Nothing was changed. Pure. */
function conflictLines({ remoteRef, base, tip, conflicts, max = 30 }) {
  return [
    `STOP: merging ${remoteRef} into ${base} has conflicts in ${conflicts.length} path(s) (trial merge, git merge-tree):`,
    ...conflicts.slice(0, max).map((p) => `  ${p}`),
    ...(conflicts.length > max ? [`  ... and ${conflicts.length - max} more`] : []),
    `${base} is unchanged at ${short(tip)}; nothing was merged and the working tree was not touched.`,
    `Next: merge by hand in the main checkout (git merge ${remoteRef}, resolve, commit), never a rebase of pushed history ` +
      'or a force push. Then push-check shows the remote as no longer ahead.',
  ];
}

// ---- GITFLOW-3: the pulse keeps the base current by itself ------------------------------------------------------------
// WHY: sync brings the base up to date only when someone runs it, so after a colleague's push new tracks start from an
// old base. The one safe case (nothing unpushed, so a pure fast-forward) runs by itself from the pulse
// (cli/sync.mjs pulseAutoSync, at most one fetch per AUTO_FETCH_EVERY_MS) and from `ravenseat sync --auto`. Every other
// case changes nothing and gives one line that names `ravenseat sync`. Never a rebase, a merge commit, a force or a
// push: the only git commands are fetch (no "+", so git refuses a rewritten remote), rev-parse, rev-list and
// `merge --ff-only` (git's own fast-forward, which refuses to overwrite uncommitted files).

/** At most one fetch from the pulse per this many milliseconds. */
const AUTO_FETCH_EVERY_MS = 10 * 60 * 1000;

/** Is a fetch due? Never fetched, an unreadable time or one in the future: due. Pure. */
function autoFetchDue(lastFetchAt, now = Date.now(), every = AUTO_FETCH_EVERY_MS) {
  const t = lastFetchAt == null ? NaN : Date.parse(String(lastFetchAt));
  if (!Number.isFinite(t) || t > now) return true;
  return now - t >= every;
}

const firstErr = (s) => String(s ?? '').trim().split(/\r?\n/).filter(Boolean)[0] ?? '';

/**
 * One pulse round of the automatic sync. All I/O is handed in, so the rules are tested without a repo.
 *   git(args) -> { status, stdout, stderr } in the main checkout; gitRemote(args) the same for the fetch, and it must
 *   carry a time limit (cli/sync.mjs gitTimed with AUTO_GIT_TIMEOUT_MS; local/no-unbounded-spawn); default git;
 *   checkout() -> { head: the checked-out branch, busy: [{ kind }] git operations in progress };
 *   takeLock() -> { ok, release() } the merge lock (never waits);
 *   record({ from, to, behind, ahead, mode, remoteRef }) after the base moved (the git-sync row, the health reset);
 *   surfaceOk() -> false when the git hooks or config differ from the accepted baseline (a fast-forward runs hooks).
 * state: no-remote | throttled | fetch-failed | rewritten | up-to-date | hint | synced | failed.
 * `fetched` true: a fetch ran (the caller keeps the time for the throttle). `line`: one line or null.
 * @returns {{ state: string, fetched: boolean, changed: boolean, line: string|null }}
 */
function autoSync({
  git,
  gitRemote = git,
  remote,
  base,
  cli = 'ravenseat',
  hasRemote = true,
  checkout = () => ({ head: base, busy: [] }),
  takeLock = () => ({ ok: false }),
  record = () => {},
  surfaceOk = () => true,
  now = Date.now(),
  lastFetchAt = null,
  every = AUTO_FETCH_EVERY_MS,
}) {
  const res = (state, line = null, x = {}) => ({ state, fetched: false, changed: false, line, ...x });
  // A name that starts with "-" would be read by git as an option; sync itself refuses it with its own message.
  if ([remote, base].some((n) => !n || String(n).startsWith('-'))) return res('no-remote');
  if (!hasRemote) return res('no-remote');
  if (!autoFetchDue(lastFetchAt, now, every)) return res('throttled');
  const remoteRef = `${remote}/${base}`;
  const f = gitRemote(['fetch', '--no-tags', remote, `refs/heads/${base}:refs/remotes/${remoteRef}`]);
  if (f.status !== 0) {
    if (/non-fast-forward|\[rejected\]/i.test(String(f.stderr ?? '')))
      return res(
        'rewritten',
        `SYNC: ${remoteRef} was rewritten on ${remote} (not a fast-forward of the last fetched tip); nothing was changed. ` +
          `Look at it by hand; ${cli} sync never follows rewritten history.`,
        { fetched: true },
      );
    // Offline, no access: no line every round (the next due fetch tries again); push-check says it when it matters.
    return res('fetch-failed', null, { fetched: true });
  }
  const tip = (ref) => {
    const r = git(['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
    const s = r.status === 0 ? String(r.stdout ?? '').trim() : '';
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(s) ? s : null;
  };
  const countOf = (range) => {
    const r = git(['rev-list', '--count', range]);
    return parseCount(r.status === 0 ? r.stdout : null);
  };
  const remoteTip = tip(`refs/remotes/${remoteRef}`);
  const baseTip = tip(`refs/heads/${base}`);
  if (!remoteTip || !baseTip) return res('fetch-failed', null, { fetched: true });
  const behind = countOf(`${baseTip}..${remoteTip}`);
  const ahead = behind ? countOf(`${remoteTip}..${baseTip}`) : 0;
  const hint = (why, state = 'hint') =>
    res(state, `SYNC: ${remoteRef} has ${behind ?? 'an unknown number of'} new commit(s); not brought in by itself: ${why}. ${cli} sync brings them in.`, { fetched: true });
  if (behind === null || ahead === null) return hint('git could not count the commits either way', 'failed');
  if (behind === 0) return res('up-to-date', null, { fetched: true });
  if (ahead > 0) return hint(`${base} has ${ahead} unpushed commit(s), so it needs a merge`);
  const co = checkout() ?? {};
  if (co.head !== base) return hint(`the main checkout is on ${co.head ?? 'an unknown branch'}, not ${base}`);
  if (co.busy?.length) return hint(`a git ${co.busy[0].kind ?? 'operation'} is in progress in the main checkout`);
  if (!surfaceOk()) return hint('the git hooks or config differ from the accepted baseline');
  const lock = takeLock() ?? { ok: false };
  if (!lock.ok) return hint('a merge is running (the merge lock is held)');
  try {
    if (tip(`refs/heads/${base}`) !== baseTip) return hint(`${base} moved while this was checked`);
    const m = git(['merge', '--ff-only', '-q', remoteTip]);
    const after = tip(`refs/heads/${base}`);
    if (m.status === 0 && after === remoteTip) {
      record({ from: baseTip, to: remoteTip, behind, ahead, mode: 'fast-forward', remoteRef });
      return res(
        'synced',
        `SYNCED (auto): ${base} fast-forwarded ${short(baseTip)} -> ${short(remoteTip)} (${behind} commit(s) from ${remoteRef}).`,
        { fetched: true, changed: true },
      );
    }
    if (after !== baseTip)
      return res('failed', `SYNC: the automatic fast-forward of ${base} stopped at ${short(after)}; check it before the next merge (${cli} sync).`, {
        fetched: true,
        changed: true,
      });
    const err = String(m.stderr ?? '');
    return hint(
      /overwritten|untracked working tree|local changes/i.test(err)
        ? 'uncommitted files in the main checkout are in the way'
        : `git refused the fast-forward (${firstErr(err) || `exit ${m.status}`})`,
    );
  } finally {
    try {
      lock.release?.();
    } catch {
      /* error-ignored: a lock left behind is taken over as stale by the next merge (its pid is gone) */
    }
  }
}

module.exports = {
  AUTO_FETCH_EVERY_MS,
  autoFetchDue,
  autoSync,
  ORCHESTRATOR_TRAILER,
  HISTORY_MAX,
  EXIT_CONFLICT,
  parseCount,
  syncPlan,
  parseMergeTree,
  mergeMessage,
  syncedHealth,
  healthResetLine,
  movedLines,
  conflictLines,
};
